import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { Notice, NoticeBatcher } from './batcher.ts'
import { DotError } from './dot-error.ts'
import {
  goalRequirements, mergeRecipeOutcomes, mergedRecipeBody, recipeBody, recipeRevisionStats, recipeStatsLine,
  recipeVersionAt, requirementsFollowGoal, reviseRecipe as reviseRecipeRecord, sameRecipeBody,
  type LiveRecipeChange,
} from './recipes.ts'
import { STARTER_RECIPES, findStarterRecipe, materializeStarterBody, starterDefaultRole } from './starter-recipes.ts'
import type { DotStore } from './store.ts'
import { formatTokens } from './ui-copy.ts'
import { changeIsTerminal, inputContractError, runCostTotals, type ChangeRecord, type Requirement } from './work.ts'
import { constraintList, requirementList } from './work-actions.ts'
import type { Proposal, RecipeBody, RecipeProposalPatch, RecipeProposalView, RecipeRecord } from './contracts.ts'

export interface RecipeModuleDeps {
  readonly store: Pick<DotStore, 'recipes' | 'recipe' | 'putRecipe' | 'deleteRecipe' | 'proposal' | 'putProposal' | 'pendingProposalWhere' | 'dotSessionId'> & {
    readonly work: Pick<DotStore['work'], 'change' | 'input' | 'listRuns' | 'listChanges' | 'failedRoundsAcrossInputs'>
  }
  readonly now: () => number
  readonly track: <T>(work: () => Promise<T>) => Promise<T>
  readonly serial: <T>(work: () => Promise<T>) => Promise<T>
  readonly batcher: Pick<NoticeBatcher, 'push' | 'hold'>
  readonly captureRunUsage: () => Promise<void>
  readonly decideProposal: (id: string, allow: boolean, actor: 'human' | 'dot') => Promise<string>
  readonly recipeDirFromChange: (change: ChangeRecord) => { dir: string; isolation?: 'worktree' }
}

export class RecipeModule {
  constructor(private readonly deps: RecipeModuleDeps) {}

  private pendingRecipeProposal(recipeId: string): Proposal | undefined {
    return this.deps.store.pendingProposalWhere(row => row.target.kind === 'recipe' && row.target.recipeId === recipeId)
  }

  private recipeProposalPatch(proposal: Proposal): RecipeProposalPatch | undefined {
    if (typeof proposal.after !== 'object' || proposal.after === null) return undefined
    return proposal.after as RecipeProposalPatch
  }

  private recipeProposalTargetRevision(proposal: Proposal): number | undefined {
    if (typeof proposal.after !== 'object' || proposal.after === null) return undefined
    const revision = (proposal.after as { targetRevision?: unknown }).targetRevision
    return typeof revision === 'number' && Number.isInteger(revision) && revision > 0 ? revision : undefined
  }

  /** The pending proposal as the Recipes view renders it, with the base body for the revise diff. */
  recipeProposalView(recipe: RecipeRecord, proposal = this.pendingRecipeProposal(recipe.id)): RecipeProposalView | undefined {
    if (!proposal || proposal.target.kind !== 'recipe') return undefined
    const target = proposal.target
    const version = target.baseRevision === recipe.revision ? recipe : recipeVersionAt(recipe, target.baseRevision)
    const targetRevision = this.recipeProposalTargetRevision(proposal)
    const patch = this.recipeProposalPatch(proposal)
    return {
      id: proposal.id, kind: target.action, origin: proposal.source === 'detector' ? 'detector' : 'reflection',
      baseRevision: target.baseRevision,
      ...(target.action === 'restore' && targetRevision !== undefined ? { targetRevision } : {}),
      ...(target.action === 'revise' && patch ? { patch } : {}),
      ...(version ? { base: {
        goal: version.goal,
        ...(version.notes !== undefined ? { notes: version.notes } : {}),
        requirementsFromGoal: requirementsFollowGoal(version),
        requirements: version.requirements ?? [],
        constraints: version.constraints ?? [],
      } } : {}),
      reason: proposal.reason, createdAt: proposal.createdAt,
    }
  }

  // ---- task recipes: saved, versioned work orders -----------------------

  async manageRecipe(args: Record<string, unknown>): Promise<string> {
    const action = typeof args.action === 'string' ? args.action : ''
    if (action === 'decide') {
      if (typeof args.proposal_id !== 'string' || !args.proposal_id.trim() || typeof args.allow !== 'boolean') {
        throw new DotError('dot/invalid', 'decide requires proposal_id and a boolean allow')
      }
      return this.deps.decideProposal(args.proposal_id.trim(), args.allow, 'dot')
    }
    return this.deps.track(async () => {
      if (action === 'read' || action === 'list') await this.deps.captureRunUsage()
      return this.deps.serial(() => this.manageRecipeAction(args))
    })
  }

  private async manageRecipeAction(args: Record<string, unknown>): Promise<string> {
    const action = typeof args.action === 'string' ? args.action : ''
    if (action === 'list') return this.recipeListText()
    if (action === 'save') return this.recipeSave(args)
    if (action === 'import_starters') return this.recipeImportStarters(args)
    if (action === 'read' || action === 'revise' || action === 'restore' || action === 'remove') {
      const recipe = this.requireRecipe(typeof args.recipe === 'string' ? args.recipe : '')
      if (action === 'read') return this.recipeReadText(recipe)
      if (action === 'remove') {
        await this.deps.store.deleteRecipe(recipe.id)
        return `Removed recipe ${recipe.id} "${recipe.name}".`
      }
      return action === 'revise' ? this.recipeRevise(recipe, args) : this.recipeRestore(recipe, args)
    }
    throw new DotError('dot/invalid', `unknown recipe action ${action}`)
  }

  /** Default dispatch role implied by an official starter recipe, if any. */
  defaultRoleFor(recipe: Pick<RecipeRecord, 'name' | 'notes'> | undefined): 'review' | undefined {
    return starterDefaultRole(recipe)
  }

  private async recipeImportStarters(args: Record<string, unknown>): Promise<string> {
    const dir = typeof args.dir === 'string' ? args.dir.trim() : ''
    if (!dir || !isAbsolute(dir)) {
      throw new DotError('dot/invalid', 'import_starters requires an absolute dir')
    }
    const requested = typeof args.starter === 'string' ? args.starter.trim()
      : typeof args.recipe === 'string' ? args.recipe.trim() : ''
    let targets = STARTER_RECIPES
    if (requested) {
      const spec = findStarterRecipe(requested)
      if (!spec) {
        const known = STARTER_RECIPES.map(row => row.slug).join(', ')
        throw new DotError('dot/invalid', `unknown starter recipe "${requested}"; available starters: ${known}`)
      }
      targets = [spec]
    }
    const now = this.deps.now()
    const imported: string[] = []
    const skipped: string[] = []
    for (const spec of targets) {
      if (this.deps.store.recipe(spec.name)) {
        skipped.push(spec.name)
        continue
      }
      const body = materializeStarterBody(spec, dir)
      const problem = inputContractError(body.requirements, [], body.constraints)
      if (problem) throw new DotError('dot/invalid', problem)
      let id = ''
      do { id = `rcp-${randomUUID().slice(0, 6)}` } while (this.deps.store.recipe(id))
      const record: RecipeRecord = {
        ...body,
        requirementsFromGoal: false,
        dir,
        id,
        name: spec.name,
        revision: 1,
        history: [],
        outcomes: [],
        createdAt: now,
        updatedAt: now,
      }
      await this.deps.store.putRecipe(record)
      imported.push(`${record.id} "${record.name}"`)
    }
    if (imported.length === 0) {
      return `All requested starter recipes already exist (${skipped.join(', ')}).`
    }
    const suffix = skipped.length > 0 ? ` Skipped existing: ${skipped.join(', ')}.` : ''
    return `Imported ${imported.length} starter recipe(s): ${imported.join(', ')}.${suffix}`
  }

  requireRecipe(ref: string): RecipeRecord {
    const recipe = ref ? this.deps.store.recipe(ref) : undefined
    if (!recipe) {
      const known = this.deps.store.recipes.map(row => `${row.id} "${row.name}"`).join(', ')
      throw new DotError('dot/invalid', `unknown recipe ${ref || '(missing recipe)'}; saved recipes: ${known || 'none'}`)
    }
    return recipe
  }

  /**
   * Body fields from tool args over a base body: an absent argument keeps the
   * base field, an explicitly empty string clears it. The result is validated
   * with the same contract a change input must pass, so a stored recipe can
   * never fail a create for shape reasons.
   */
  private recipeArgsBody(base: Partial<RecipeBody> | undefined, args: Record<string, unknown>): Omit<RecipeBody, 'requirements'> & { readonly requirements?: readonly Requirement[] } {
    const raw = (key: string): string | undefined => typeof args[key] === 'string' ? args[key] : undefined
    const text = (key: string, fallback?: string): string | undefined => {
      const given = raw(key)
      return given === undefined ? fallback : given.trim() || undefined
    }
    const goal = text('goal', base?.goal)
    if (!goal?.trim()) throw new DotError('dot/invalid', 'goal must be a non-empty English sentence')
    const requirements = args.requirements === undefined ? base?.requirements : requirementList(args.requirements)
    const constraints = args.constraints === undefined ? base?.constraints : constraintList(args.constraints)
    const dir = text('dir', base?.dir)
    if (dir !== undefined && !isAbsolute(dir)) throw new DotError('dot/invalid', 'dir must be an absolute directory')
    let access = base?.access
    const accessRaw = raw('access')
    if (accessRaw !== undefined) {
      if (accessRaw === 'read' || accessRaw === 'write') access = accessRaw
      else if (!accessRaw.trim()) access = undefined
      else throw new DotError('dot/invalid', 'access must be "read" or "write"')
    }
    let humanReview = base?.humanReview
    if (args.human_review !== undefined) humanReview = args.human_review === true ? true : undefined
    let isolation = base?.isolation
    const isolationRaw = raw('isolation')
    if (isolationRaw !== undefined) {
      if (isolationRaw === 'worktree') isolation = 'worktree'
      else if (isolationRaw === 'none' || !isolationRaw.trim()) isolation = undefined
      else throw new DotError('dot/invalid', 'isolation must be "none" or "worktree"')
    }
    const problem = inputContractError(requirements ?? [], [], constraints)
    if (problem) throw new DotError('dot/invalid', problem)
    const notes = text('notes', base?.notes)
    const deliverableLanguage = text('deliverable_language', base?.deliverableLanguage)
    const preset = text('preset', base?.preset)
    const model = text('model', base?.model)
    return {
      goal,
      ...(requirements !== undefined ? { requirements } : {}),
      ...(constraints && constraints.length > 0 ? { constraints } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(deliverableLanguage !== undefined ? { deliverableLanguage } : {}),
      ...(dir !== undefined ? { dir } : {}),
      ...(preset !== undefined ? { preset } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(access !== undefined ? { access } : {}),
      ...(humanReview !== undefined ? { humanReview } : {}),
      ...(isolation !== undefined ? { isolation } : {}),
    }
  }

  private async recipeSave(args: Record<string, unknown>): Promise<string> {
    const name = (typeof args.name === 'string' ? args.name : '').trim()
    if (!name) throw new DotError('dot/invalid', 'save requires name')
    if (this.deps.store.recipe(name)) throw new DotError('dot/invalid', `a recipe named "${name}" exists already; revise it instead`)
    const fromTask = typeof args.from_task === 'string' ? args.from_task : ''
    let base: RecipeBody | undefined
    if (fromTask) {
      const change = this.deps.store.work.change(fromTask)
      if (!change) throw new DotError('dot/invalid', `unknown change ${fromTask}`)
      const material = this.deps.store.work.input(change.currentInputRef)
      const lastWork = this.deps.store.work.listRuns()
        .filter(run => run.changeId === change.id && run.kind === 'work')
        .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))[0]
      const fromChange = this.deps.recipeDirFromChange(change)
      base = {
        goal: material?.goal ?? '',
        requirements: material?.requirements ?? [],
        ...(material?.requirementsFromGoal !== undefined ? { requirementsFromGoal: material.requirementsFromGoal } : {}),
        ...(material?.constraints ? { constraints: material.constraints } : {}),
        ...(material?.deliverableLanguage ? { deliverableLanguage: material.deliverableLanguage } : {}),
        dir: fromChange.dir,
        ...(fromChange.isolation !== undefined ? { isolation: fromChange.isolation } : {}),
        ...(lastWork?.expectedPreset ? { preset: lastWork.expectedPreset } : {}),
        ...(lastWork?.access ? { access: lastWork.access } : {}),
      }
    }
    const body = this.recipeArgsBody(base, args)
    if (args.requirements !== undefined && body.requirements === undefined) {
      throw new DotError('dot/invalid', 'requirements must be a JSON array')
    }
    const requirementsFromGoal = args.requirements === undefined && (base === undefined || requirementsFollowGoal(base))
    const requirements = requirementsFromGoal ? goalRequirements(body.goal) : body.requirements ?? goalRequirements(body.goal)
    if (!body.dir) throw new DotError('dot/invalid', 'save requires an absolute dir (or from_task)')
    const now = this.deps.now()
    let id = ''
    do { id = `rcp-${randomUUID().slice(0, 6)}` } while (this.deps.store.recipe(id))
    const record: RecipeRecord = { ...body, requirements, requirementsFromGoal, dir: body.dir, id, name, revision: 1, history: [], outcomes: [], createdAt: now, updatedAt: now }
    await this.deps.store.putRecipe(record)
    return `Saved recipe ${record.id} "${record.name}" rev 1.`
  }

  private async recipeRevise(recipe: RecipeRecord, args: Record<string, unknown>): Promise<string> {
    const reason = (typeof args.reason === 'string' ? args.reason : '').trim()
    if (!reason) throw new DotError('dot/invalid', 'revise requires reason naming what changed')
    const body = this.recipeArgsBody(recipe, args)
    const explicitRequirements = args.requirements !== undefined
    if (explicitRequirements && body.requirements === undefined) {
      throw new DotError('dot/invalid', 'requirements must be a JSON array')
    }
    const requirementsFromGoal = !explicitRequirements && requirementsFollowGoal(recipe)
    const requirements = explicitRequirements
      ? body.requirements!
      : requirementsFromGoal ? goalRequirements(body.goal) : recipe.requirements
    const name = (typeof args.name === 'string' && args.name.trim() ? args.name.trim() : recipe.name)
    const clash = this.deps.store.recipe(name)
    if (clash && clash.id !== recipe.id) throw new DotError('dot/invalid', `a recipe named "${name}" exists already`)
    if (sameRecipeBody({ ...body, requirements, requirementsFromGoal, name }, recipe)) {
      throw new DotError('dot/invalid', 'revise changes nothing')
    }
    const next = reviseRecipeRecord(recipe, { ...body, requirements, requirementsFromGoal, name, reason }, this.deps.now())
    await this.deps.store.putRecipe(next)
    return `Revised recipe ${recipe.id} "${name}" → rev ${next.revision}.`
  }

  private async recipeRestore(recipe: RecipeRecord, args: Record<string, unknown>): Promise<string> {
    const reason = (typeof args.reason === 'string' ? args.reason : '').trim()
    if (!reason) throw new DotError('dot/invalid', 'restore requires reason')
    const revision = typeof args.revision === 'number' && Number.isInteger(args.revision) ? args.revision : undefined
    const version = revision === undefined ? undefined : recipeVersionAt(recipe, revision)
    if (revision === undefined || !version) {
      const known = recipe.history.map(row => row.revision).join(', ')
      throw new DotError('dot/invalid', `no revision ${revision ?? '?'} in ${recipe.id} history${known ? ` (recorded: ${known})` : ''}`)
    }
    const clash = this.deps.store.recipe(version.name)
    if (clash && clash.id !== recipe.id) throw new DotError('dot/invalid', `a recipe named "${version.name}" exists already`)
    const next = reviseRecipeRecord(recipe, { ...recipeBody(version), name: version.name, reason }, this.deps.now())
    await this.deps.store.putRecipe(next)
    return `Restored recipe ${recipe.id} "${version.name}" to rev ${revision} content as rev ${next.revision}.`
  }

  // ---- recipe proposals -------------------------------------------------

  /** Persist a pending proposal; at most one pending per recipe. */
  private async newRecipeProposal(input: {
    recipe: RecipeRecord
    kind: 'restore' | 'revise'
    targetRevision?: number
    patch?: RecipeProposalPatch
    reason: string
    origin: 'reflection'
  }): Promise<Proposal | undefined> {
    if (this.pendingRecipeProposal(input.recipe.id)) return undefined
    let id = ''
    do { id = `rpp-${randomUUID().slice(0, 6)}` } while (this.deps.store.proposal(id))
    const proposal: Proposal = {
      id,
      source: input.origin,
      target: {
        kind: 'recipe',
        recipeId: input.recipe.id,
        baseRevision: input.recipe.revision,
        action: input.kind,
      },
      before: null,
      after: input.kind === 'restore'
        ? { ...(input.targetRevision !== undefined ? { targetRevision: input.targetRevision } : {}) }
        : input.patch ?? {},
      reason: input.reason,
      status: 'pending',
      createdAt: this.deps.now(),
    }
    // The recipe may be gone by the write (a reset or a delete raced the sweep);
    // a proposal without its recipe is an orphan that survives restart.
    if (!this.deps.store.recipes.some(row => row.id === input.recipe.id)) return undefined
    await this.deps.store.putProposal(proposal)
    this.queueRecipeNotice(`Recipe proposal ${proposal.id} for ${input.recipe.id} "${input.recipe.name}" (${input.kind}, ${input.origin}): ${input.reason} Review it and decide with dot_recipe action=decide.`, true)
    return proposal
  }

  private queueRecipeNotice(text: string, wake = false): void {
    const kind = 'recipe-proposal'
    const sessionId = this.deps.store.dotSessionId ?? ''
    const notice: Notice = {
      sessionId, kind, text, at: this.deps.now(),
      display: { kind, sessionId, summary: text },
    }
    if (wake) this.deps.batcher.push(notice)
    else this.deps.batcher.hold(notice)
  }

  /**
   * The reflection pass files one recipe proposal. `restore` names an earlier
   * revision; `revise` carries the same fields dot_recipe revise accepts, with
   * requirements/constraints as JSON strings like the tool schema declares.
   */
  async reflectionRecipePropose(args: Record<string, unknown>): Promise<string> {
    return this.deps.track(() => this.deps.serial(async () => {
      const recipe = this.requireRecipe(typeof args.recipe === 'string' ? args.recipe : '')
      const reason = (typeof args.reason === 'string' ? args.reason : '').trim()
      if (!reason) throw new DotError('dot/invalid', 'propose requires reason')
      const action = args.action
      if (action !== 'restore' && action !== 'revise') throw new DotError('dot/invalid', 'action must be "restore" or "revise"')
      if (this.pendingRecipeProposal(recipe.id)) throw new DotError('dot/invalid', `a proposal is already pending for recipe ${recipe.id}`)
      if (action === 'restore') {
        const revision = typeof args.revision === 'number' && Number.isInteger(args.revision) ? args.revision : undefined
        if (revision === undefined || !recipeVersionAt(recipe, revision)) {
          throw new DotError('dot/invalid', `no revision ${revision ?? '?'} in ${recipe.id} history (recorded: ${recipe.history.map(row => row.revision).join(', ') || 'none'})`)
        }
        const proposal = await this.newRecipeProposal({ recipe, kind: 'restore', targetRevision: revision, reason, origin: 'reflection' })
        return `Proposed restoring recipe ${recipe.id} "${recipe.name}" to rev ${revision} content (proposal ${proposal!.id}); Dorothy will review it.`
      }
      const body = this.recipeArgsBody(recipe, args)
      // Parse the JSON-string fields through the same validators a revise
      // uses; requirementList tolerates unparsable strings, so an explicit
      // value that parsed to nothing is rejected like recipeRevise does.
      const patchRequirements = args.requirements !== undefined ? requirementList(args.requirements) : undefined
      if (args.requirements !== undefined && patchRequirements === undefined) {
        throw new DotError('dot/invalid', 'requirements must be a JSON array')
      }
      const patch: RecipeProposalPatch = {
        ...(args.goal !== undefined ? { goal: body.goal } : {}),
        ...(patchRequirements !== undefined ? { requirements: patchRequirements } : {}),
        ...(args.constraints !== undefined ? { constraints: constraintList(args.constraints) ?? [] } : {}),
        ...(args.notes !== undefined ? { notes: body.notes ?? '' } : {}),
      }
      if (Object.keys(patch).length === 0) throw new DotError('dot/invalid', 'revise proposal needs at least one of goal, requirements, constraints, notes')
      // A patch that merges into the current body unchanged is refused at
      // submit, like recipeRevise's 'revise changes nothing'.
      if (sameRecipeBody({ ...mergedRecipeBody(recipe, patch), name: recipe.name }, recipe)) {
        throw new DotError('dot/invalid', 'revise proposal changes nothing')
      }
      const proposal = await this.newRecipeProposal({ recipe, kind: 'revise', patch, reason, origin: 'reflection' })
      return `Proposed revising recipe ${recipe.id} "${recipe.name}" (proposal ${proposal!.id}); Dorothy will review it.`
    }))
  }

  /**
   * Approval applies through the same revise/restore paths dot uses; a recipe
   * that moved past baseRevision marks the proposal stale instead of applying.
   * The caller owns the settings serial lane.
   */
  async decideRecipeProposalNow(proposal: Proposal, allow: boolean, actor: 'human' | 'dot'): Promise<string> {
    if (proposal.target.kind !== 'recipe') throw new DotError('dot/invalid', `proposal ${proposal.id} is not a recipe proposal`)
    const target = proposal.target
    const decidedAt = this.deps.now()
    if (!allow) {
      await this.deps.store.putProposal({ ...proposal, status: 'declined', decidedAt })
      if (actor === 'human') this.queueRecipeNotice(`Recipe proposal ${proposal.id} for ${target.recipeId} was declined by the human.`)
      return `Declined recipe proposal ${proposal.id}.`
    }
    const recipe = this.deps.store.recipes.find(row => row.id === target.recipeId)
    if (!recipe) {
      await this.deps.store.putProposal({ ...proposal, status: 'stale', decidedAt })
      throw new DotError('dot/invalid', `recipe ${target.recipeId} no longer exists`)
    }
    if (recipe.revision !== target.baseRevision) {
      await this.deps.store.putProposal({ ...proposal, status: 'stale', decidedAt })
      throw new DotError('dot/invalid', `recipe ${recipe.id} is now rev ${recipe.revision}; proposal ${proposal.id} was made against rev ${target.baseRevision} and is stale`)
    }
    const reason = `Approved proposal ${proposal.id}: ${proposal.reason}`
    let text: string
    if (target.action === 'restore') {
      text = await this.recipeRestore(recipe, { revision: this.recipeProposalTargetRevision(proposal), reason })
    } else {
      const patch = this.recipeProposalPatch(proposal) ?? {}
      const patchArgs: Record<string, unknown> = { reason }
      if (patch.goal !== undefined) patchArgs.goal = patch.goal
      if (patch.requirements !== undefined) patchArgs.requirements = patch.requirements
      if (patch.constraints !== undefined) patchArgs.constraints = patch.constraints
      if (patch.notes !== undefined) patchArgs.notes = patch.notes
      text = await this.recipeRevise(recipe, patchArgs)
    }
    await this.deps.store.putProposal({ ...proposal, status: 'approved', decidedAt })
    if (actor === 'human') this.queueRecipeNotice(`Recipe proposal ${proposal.id} for ${recipe.id} "${recipe.name}" was approved by the human. ${text}`)
    return `${text} Proposal ${proposal.id} approved.`
  }

  /**
   * The [recipes] section of the reflection instruction: up to three recipes
   * with at least three finished outcomes on the current revision, most recent
   * result first so a recipe with new outcomes is not crowded out, with
   * objective per-revision counts for earlier restorable revisions.
   */
  reflectionRecipeHints(): string {
    const finished = (row: { readonly accepted: number; readonly cancelled: number }) => row.accepted + row.cancelled
    const candidates = this.deps.store.recipes
      .map(recipe => {
        const live = this.liveRecipeChanges(recipe.id)
        return { recipe, live, latest: mergeRecipeOutcomes(recipe.outcomes, live)[0]?.at ?? 0 }
      })
      .sort((a, b) => b.latest - a.latest)
    const rows: string[] = []
    for (const { recipe, live } of candidates) {
      if (rows.length >= 3) break
      const stats = recipeRevisionStats(recipe, live)
      const current = stats.find(row => row.revision === recipe.revision)
      if (!current || finished(current) < 3) continue
      const earlier = stats
        .filter(row => row.revision < recipe.revision && recipeVersionAt(recipe, row.revision) !== undefined && finished(row) >= 1)
        .slice(0, 3)
        .map(row => `  rev ${row.revision}: ${row.accepted} accepted, ${row.cancelled} cancelled, ${(row.failedRounds / finished(row)).toFixed(1)} failed rounds avg${row.avgTokens !== undefined ? `, avg per accepted ${formatTokens(row.avgTokens)} tok` : ''}`)
      rows.push([`- ${recipe.id} "${recipe.name}" rev ${recipe.revision} — ${recipeStatsLine(recipe, live)}`, ...earlier].join('\n'))
    }
    return rows.join('\n')
  }

  /** Live changes tagged with a recipe, reduced to what its stats need. */
  liveRecipeChanges(recipeId: string): LiveRecipeChange[] {
    const runs = this.deps.store.work.listRuns()
    return this.deps.store.work.listChanges().flatMap(change => {
      if (change.recipe?.id !== recipeId) return []
      const own = runs.filter(run => run.changeId === change.id)
      const terminal = changeIsTerminal(change, own)
      return [{
        changeId: change.id,
        title: change.title,
        revision: change.recipe.revision,
        terminal,
        accepted: change.closeout !== undefined,
        failedRounds: terminal ? this.deps.store.work.failedRoundsAcrossInputs(change.id) : 0,
        ...runCostTotals(own),
        at: change.updatedAt,
      }]
    })
  }

  private recipeListText(): string {
    const rows = this.deps.store.recipes
    if (rows.length === 0) return 'No recipes.'
    return rows.map(recipe => `${recipe.id} "${recipe.name}" rev ${recipe.revision} — ${recipeStatsLine(recipe, this.liveRecipeChanges(recipe.id))}`).join('\n')
  }

  private recipeReadText(recipe: RecipeRecord): string {
    const live = this.liveRecipeChanges(recipe.id)
    return JSON.stringify({
      id: recipe.id,
      name: recipe.name,
      revision: recipe.revision,
      ...(recipe.reason !== undefined ? { reason: recipe.reason } : {}),
      goal: recipe.goal,
      requirements: recipe.requirements,
      requirementsFromGoal: requirementsFollowGoal(recipe),
      constraints: recipe.constraints ?? [],
      ...(recipe.notes !== undefined ? { notes: recipe.notes } : {}),
      ...(recipe.deliverableLanguage !== undefined ? { deliverableLanguage: recipe.deliverableLanguage } : {}),
      ...(recipe.dir !== undefined ? { dir: recipe.dir } : {}),
      ...(recipe.preset !== undefined ? { preset: recipe.preset } : {}),
      ...(recipe.model !== undefined ? { model: recipe.model } : {}),
      ...(recipe.access !== undefined ? { access: recipe.access } : {}),
      ...(recipe.humanReview !== undefined ? { humanReview: recipe.humanReview } : {}),
      ...(recipe.isolation !== undefined ? { isolation: recipe.isolation } : {}),
      history: recipe.history.map(row => ({
        ...recipeBody(row), requirementsFromGoal: requirementsFollowGoal(row),
        revision: row.revision, name: row.name, ...(row.reason !== undefined ? { reason: row.reason } : {}), at: row.at,
      })),
      stats: recipeRevisionStats(recipe, live),
      outcomes: mergeRecipeOutcomes(recipe.outcomes, live).slice(0, 10),
      ...(this.pendingRecipeProposal(recipe.id) ? { pendingProposal: this.pendingRecipeProposal(recipe.id) } : {}),
    })
  }

  /** The recipe a change tag names, when that exact recipe still exists. */
  taggedRecipe(change: ChangeRecord | undefined): RecipeRecord | undefined {
    const tag = change?.recipe
    if (!tag) return undefined
    const recipe = this.deps.store.recipe(tag.id)
    return recipe && recipe.id === tag.id ? recipe : undefined
  }
}
