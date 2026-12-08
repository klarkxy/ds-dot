/**
 * In-memory ledger mirrored to the storage domain. Writes are serialized so
 * the durable copy follows the in-memory order; reads never wait on disk.
 */
import { APPROVAL_DETAIL_LIMIT } from './approval-risk.ts'
import { COGNITION_HISTORY_MAX, type AgreementEntry, type BoardView, type CognitionEntry, type CognitionVersion, type DotContextUsage, type DotSettings, type DotUsageOffset, type PendingView, type Proposal, type RecipeRecord, type ReflectionRun, type ScheduleRecord, type TaskLink, type TaskRecord } from './contracts.ts'
import { ZERO_USAGE, addUsage } from './context.ts'
import { applyEvent, createTask, ledgerSummary, markSeen, sortTasks, withPending, type LedgerEvent, type NewTask } from './ledger.ts'
import { MAX_PAST_SEGMENTS, type PastSegment, type Segment } from './segments.ts'
import { parseSettings, SELF_MANAGED_FIELDS, SELF_SETTING_APPLIED, SELF_SETTING_SUPERSEDED } from './settings.ts'
import type { DotCoreSettingsSnapshot } from './core-settings.ts'
import { isCopyLocale, type CopyLocale } from './i18n/index.ts'
import { maxEntrySuffix, sameCognitionContent, sameEntries } from './memory.ts'
import { STATE_KEY, parseCardRecord, parseCognitionRow, parseCognitionVersion, parsePastSegment, parseLegacyRecipeProposal, parseProposal, parseRecipeRecord, parseScheduleRecord, parseState, parseTask, parseTaskLink, type DotState, type StoredState } from './storage.ts'
import { ownedSessionIds, sessionIsOwned } from './peer.ts'
import { WorkBook, isUnknownState, type ChangeRecord, type WorkPersist } from './work.ts'
import { projectWorkIdle, projectWorkLedger } from './work-actions.ts'

type TableName = 'state' | 'cards' | 'past_segments' | 'cognition' | 'cognition_history' | 'tasks' | 'schedules' | 'proposals' | 'changes' | 'inputs' | 'runs' | 'verifications' | 'peers' | 'inbox' | 'recipes' | 'links' | 'recipe_proposals' | 'github_poll' | 'watchdog'

export interface DotTable {
  entries(): IterableIterator<[unknown, unknown]>
  get(key: string): unknown
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<unknown>
  update?(key: string, recipe: (current: unknown) => unknown): Promise<unknown>
}

export interface DotDomainHandle {
  table(name: TableName): DotTable
  close(): Promise<void>
}

type CommitStep = (domain: DotDomainHandle) => Promise<unknown>
const SELF_SETTING_INTENT = 'setting:self-apply-intent'

interface SplitLoad {
  readonly migrated: boolean
  readonly puts: readonly CommitStep[]
  readonly deletes: readonly CommitStep[]
}

/** Ledger cap: the oldest archived tasks are forgotten past this size. */
export const MAX_TASKS = 300

/** Reflection runs remembered for the trajectory list. */
const MAX_REFLECTION_RUNS = 30

/** Interactive cards retained in the cards table; older settled/expired cards are evicted. */
export const MAX_STORED_CARDS = 100

/** Decided proposals retained for audit; every pending row is kept regardless of age. */
const DECIDED_PROPOSAL_LIMIT = 50

/** Newest decided rows first; pending rows are never eviction candidates. */
function evictedDecidedProposals(rows: Iterable<Proposal>): readonly Proposal[] {
  const decided = [...rows]
    .filter(row => row.status !== 'pending')
    .sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0) || b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  return decided.slice(DECIDED_PROPOSAL_LIMIT)
}

export class DotStore {
  private state: DotState
  private cardRows: import('./card-state.ts').DotCardRecord[] = []
  private pastRows: PastSegment[] = []
  private cognitionList: CognitionEntry[] = []
  private cognitionHistoryList: CognitionVersion[] = []
  private splitPending = false
  private current: DotSettings
  private localePref: CopyLocale | undefined
  private readonly tasks = new Map<string, TaskRecord>()
  private readonly reminders = new Map<string, ScheduleRecord>()
  private readonly recipeRows = new Map<string, RecipeRecord>()
  private readonly linkRows = new Map<string, TaskLink>()
  private readonly proposalRows = new Map<string, Proposal>()
  private tail: Promise<unknown> = Promise.resolve()
  private cognitionRevision = 0
  get cognitionVersion(): number { return this.cognitionRevision }
  private readonly listeners = new Set<() => void>()
  readonly work: WorkBook

  constructor(private readonly domain: DotDomainHandle | undefined, initialTasks?: readonly TaskRecord[]) {
    const parsed = parseState(domain ? domain.table('state').get(STATE_KEY) : undefined)
    const { cards: _cards, pastSegments: _pastSegments, cognitionEntries: _cognitionEntries, cognitionEntryHistory: _cognitionHistory, ...stripped } = parsed.state
    this.state = stripped
    this.current = parseSettings(this.state.settings)
    const savedLocale = this.state.settings?.uiLocale
    this.localePref = isCopyLocale(savedLocale) ? savedLocale : undefined

    let split = false
    let proposalMigration: SplitLoad = { migrated: false, puts: [], deletes: [] }
    const migrationPuts: CommitStep[] = []
    const migrationDeletes: CommitStep[] = []
    if (domain) {
      const loaded = [
        this.loadCardRows(parsed.split.cards),
        this.loadPastRows(parsed.split.pastSegments),
        this.loadCognitionRows(parsed.split.cognitionEntries),
        this.loadCognitionHistoryRows(parsed.split.cognitionEntryHistory),
      ]
      for (const part of loaded) {
        split ||= part.migrated
        migrationPuts.push(...part.puts)
        migrationDeletes.push(...part.deletes)
      }
      proposalMigration = this.loadProposalRows()
      migrationPuts.push(...proposalMigration.puts)
      migrationDeletes.push(...proposalMigration.deletes)
    }

    // Crash-window guards only repair memory: a row written just before the
    // crash must not resurrect itself as the live segment or reissue an id.
    const currentSession = this.state.dotSessionId
    if (currentSession !== undefined) this.pastRows = this.pastRows.filter(row => row.sessionId !== currentSession)
    const cognitionSeq = maxEntrySuffix('c', [this.cognitionList, ...this.cognitionHistoryList.map(version => version.entries)])
    const knowledgeSeq = this.state.knowledgeIdSeq ?? { a: 0, c: 0 }
    if (cognitionSeq > knowledgeSeq.c) this.state = { ...this.state, knowledgeIdSeq: { ...knowledgeSeq, c: cognitionSeq } }

    if (split || proposalMigration.migrated) {
      // Proposal rewrites/copies precede every legacy-table delete, so a crash
      // or failed put leaves readable legacy rows and the next open retries.
      this.splitPending = split
      const steps: CommitStep[] = [...migrationPuts, ...migrationDeletes]
      if (split) {
        steps.push(async handle => {
          this.splitPending = false
          await handle.table('state').put(STATE_KEY, this.stateRow())
        })
      }
      void this.commit(steps).catch(() => undefined)
    }
    if (!split && parsed.migrated) {
      // A legacy row carried only pre-entry knowledge: persist the migrated shape at once.
      void this.write('state', STATE_KEY, this.state).catch(() => undefined)
    }

    for (const task of initialTasks ?? []) this.tasks.set(task.sessionId, task)
    if (domain) {
      for (const [key, value] of domain.table('tasks').entries()) {
        const task = parseTask(value)
        if (task && task.sessionId === key) this.tasks.set(task.sessionId, task)
      }
      for (const [key, value] of domain.table('schedules').entries()) {
        const record = parseScheduleRecord(value)
        if (record && record.id === key) this.reminders.set(record.id, record)
      }
      for (const [key, value] of domain.table('recipes').entries()) {
        const recipe = parseRecipeRecord(value)
        if (recipe && recipe.id === key) this.recipeRows.set(recipe.id, recipe)
      }
      for (const [key, value] of domain.table('links').entries()) {
        const link = parseTaskLink(value)
        if (link && link.id === key) this.linkRows.set(link.id, link)
      }
    }
    this.work = WorkBook.restore({
      changes: this.loadWork('changes'),
      inputs: this.loadWork('inputs'),
      runs: this.loadWork('runs'),
      verifications: this.loadWork('verifications'),
    }, (table, key, value) => this.persistWork(table, key, value))

  }

  /** Load one split table, or collect the copy steps for its legacy state-row list when that key survived. */
  private loadCardRows(legacy: readonly import('./card-state.ts').DotCardRecord[] | undefined): SplitLoad {
    const table = this.domain!.table('cards')
    if (legacy !== undefined) {
      this.cardRows = [...legacy].sort((a, b) => a.number - b.number)
      const keep = new Set(this.cardRows.map(card => card.id))
      const stale: string[] = []
      for (const [key] of table.entries()) {
        if (!keep.has(String(key))) stale.push(String(key))
      }
      return {
        migrated: true,
        puts: this.cardRows.map(card => this.putStep('cards', card.id, card)),
        deletes: stale.map(key => this.deleteStep('cards', key)),
      }
    }
    const rows: import('./card-state.ts').DotCardRecord[] = []
    for (const [key, value] of table.entries()) {
      const card = parseCardRecord(value)
      if (card && card.id === String(key)) rows.push(card)
    }
    this.cardRows = rows.sort((a, b) => a.number - b.number)
    return { migrated: false, puts: [], deletes: [] }
  }

  /** Load past segments, or collect the copy steps for their legacy state-row list. */
  private loadPastRows(legacy: readonly PastSegment[] | undefined): SplitLoad {
    const table = this.domain!.table('past_segments')
    const byEnded = (a: PastSegment, b: PastSegment) => a.endedAt - b.endedAt || a.startedAt - b.startedAt
    if (legacy !== undefined) {
      this.pastRows = [...legacy].sort(byEnded)
      const keep = new Set(this.pastRows.map(row => row.sessionId))
      const stale: string[] = []
      for (const [key] of table.entries()) {
        if (!keep.has(String(key))) stale.push(String(key))
      }
      return {
        migrated: true,
        puts: this.pastRows.map(row => this.putStep('past_segments', row.sessionId, row)),
        deletes: stale.map(key => this.deleteStep('past_segments', key)),
      }
    }
    const rows: PastSegment[] = []
    for (const [key, value] of table.entries()) {
      const row = parsePastSegment(value)
      if (row && row.sessionId === String(key)) rows.push(row)
    }
    this.pastRows = rows.sort(byEnded)
    return { migrated: false, puts: [], deletes: [] }
  }

  /** Load cognition, or collect the copy step for the legacy state-row entries. */
  private loadCognitionRows(legacy: readonly CognitionEntry[] | undefined): SplitLoad {
    const table = this.domain!.table('cognition')
    if (legacy !== undefined) {
      this.cognitionList = [...legacy]
      const stale: string[] = []
      for (const [key] of table.entries()) {
        if (String(key) !== STATE_KEY) stale.push(String(key))
      }
      return {
        migrated: true,
        puts: [this.putStep('cognition', STATE_KEY, { entries: this.cognitionList })],
        deletes: stale.map(key => this.deleteStep('cognition', key)),
      }
    }
    const row = parseCognitionRow(table.get(STATE_KEY))
    this.cognitionList = [...row?.entries ?? []]
    return { migrated: false, puts: [], deletes: [] }
  }

  /** Load cognition history, or collect the copy steps for the legacy state-row versions. */
  private loadCognitionHistoryRows(legacy: readonly CognitionVersion[] | undefined): SplitLoad {
    const table = this.domain!.table('cognition_history')
    const newestFirst = (a: CognitionVersion, b: CognitionVersion) => b.at - a.at
    if (legacy !== undefined) {
      this.cognitionHistoryList = [...legacy].sort(newestFirst)
      const keep = new Set(this.cognitionHistoryList.map(row => String(row.at)))
      const stale: string[] = []
      for (const [key] of table.entries()) {
        if (!keep.has(String(key))) stale.push(String(key))
      }
      return {
        migrated: true,
        puts: this.cognitionHistoryList.map(row => this.putStep('cognition_history', String(row.at), row)),
        deletes: stale.map(key => this.deleteStep('cognition_history', key)),
      }
    }
    const rows: CognitionVersion[] = []
    for (const [key, value] of table.entries()) {
      const row = parseCognitionVersion(value)
      if (row && String(row.at) === String(key)) rows.push(row)
    }
    this.cognitionHistoryList = rows.sort(newestFirst)
    return { migrated: false, puts: [], deletes: [] }
  }

  /** Load unified proposals and collect the idempotent v14 rewrite/copy/delete migration steps. */
  private loadProposalRows(): SplitLoad {
    const table = this.domain!.table('proposals')
    const proposalKeys = new Set([...table.entries()].map(([key]) => String(key)))
    const legacyTable = this.domain!.table('recipe_proposals')
    const puts: CommitStep[] = []
    const deletes: CommitStep[] = []
    let migrated = false
    for (const [key, value] of table.entries()) {
      let proposal = parseProposal(value)
      if (!proposal || proposal.id !== String(key)) continue
      if (proposal.outcome === SELF_SETTING_INTENT) {
        migrated = true
        const target = proposal.target
        if (target.kind !== 'setting' || !SELF_MANAGED_FIELDS.some(field => field === target.field && this.current[field] === proposal!.after)) {
          deletes.push(this.deleteStep('proposals', proposal.id))
          continue
        }
        proposal = { ...proposal, status: 'approved', outcome: SELF_SETTING_APPLIED, decidedAt: proposal.createdAt }
        puts.push(this.putStep('proposals', proposal.id, proposal))
      }
      this.proposalRows.set(proposal.id, proposal)
      const legacySettingRow = typeof value === 'object' && value !== null && 'field' in value && !('target' in value)
      if (legacySettingRow) {
        migrated = true
        puts.push(this.putStep('proposals', proposal.id, proposal))
      }
    }
    const recipeOnlyPuts = new Map<string, CommitStep>()
    for (const [key, value] of legacyTable.entries()) {
      const proposal = parseLegacyRecipeProposal(value)
      if (!proposal || proposal.id !== String(key)) continue
      migrated = true
      // Crash-window rule: when both tables carry the id, the row already in
      // `proposals` is authoritative; the leftover legacy copy is only deleted.
      if (!this.proposalRows.has(proposal.id)) {
        this.proposalRows.set(proposal.id, proposal)
        recipeOnlyPuts.set(proposal.id, this.putStep('proposals', proposal.id, proposal))
      }
      deletes.push(this.deleteStep('recipe_proposals', proposal.id))
    }
    const evicted = evictedDecidedProposals(this.proposalRows.values())
    if (evicted.length > 0) {
      migrated = true
      const evictedIds = new Set(evicted.map(row => row.id))
      for (const row of evicted) this.proposalRows.delete(row.id)
      deletes.push(...evicted.filter(row => proposalKeys.has(row.id)).map(row => this.deleteStep('proposals', row.id)))
      for (const [id, put] of recipeOnlyPuts) {
        if (!evictedIds.has(id)) puts.push(put)
      }
    } else {
      puts.push(...recipeOnlyPuts.values())
    }
    return { migrated, puts, deletes }
  }

  /** `null` is an unreadable table. An empty array is a table that really has no rows. */
  private loadWork(name: TableName): unknown[] | null {
    if (!this.domain) return []
    try {
      const table = this.domain.table(name)
      if (!table || typeof table.entries !== 'function') return null
      return [...table.entries()].map(([, value]) => value)
    } catch {
      return null
    }
  }

  /**
   * A new key is a put. update is only for a key the table already has,
   * because the real domain rejects a missing key instead of inserting it.
   */
  private async persistWork(table: Parameters<WorkPersist>[0], key: string, value: unknown): Promise<void> {
    if (!this.domain) return
    const handle = this.domain.table(table)
    await this.durable(async () => {
      if (typeof handle.update === 'function' && handle.get(key) !== undefined) {
        await handle.update(key, () => value)
        return
      }
      await handle.put(key, value)
    })
  }

  /** Any shared-domain mutation. An unknown outcome seals scheduling; a definite failure does not. */
  private async durable(work: () => Promise<unknown>): Promise<void> {
    try {
      await work()
    } catch (error) {
      if (isUnknownState(error)) this.work.sealUnknown(error)
      throw error
    }
  }

  get cards(): readonly import('./card-state.ts').DotCardRecord[] { return this.cardRows }
  get approvalDetails(): readonly import('./contracts.ts').ApprovalDetail[] { return this.state.approvalDetails ?? [] }
  saveApprovalDetail(detail: import('./contracts.ts').ApprovalDetail, keepIds?: ReadonlySet<string>): Promise<void> {
    const rest = this.approvalDetails.filter(row => row.requestId !== detail.requestId)
    if (!keepIds) {
      return this.setDot({ approvalDetails: [...rest, detail].slice(-APPROVAL_DETAIL_LIMIT) })
    }
    const openRows = rest.filter(row => keepIds.has(row.requestId))
    const settledRows = rest.filter(row => !keepIds.has(row.requestId))
    if (keepIds.has(detail.requestId)) {
      const keptSettled = APPROVAL_DETAIL_LIMIT > 0 ? settledRows.slice(-APPROVAL_DETAIL_LIMIT) : []
      return this.setDot({ approvalDetails: [...openRows, ...keptSettled, detail] })
    }
    const keptSettled = [...settledRows, detail].slice(-APPROVAL_DETAIL_LIMIT)
    return this.setDot({ approvalDetails: [...openRows, ...keptSettled] })
  }
  replaceApprovalDetails(details: readonly import('./contracts.ts').ApprovalDetail[]): Promise<void> {
    const current = this.approvalDetails
    if (details.length === current.length && details.every((row, index) => row === current[index])) return Promise.resolve()
    return this.setDot({ approvalDetails: [...details] })
  }
  get cardSequence(): number { return this.cards.reduce((max, card) => Math.max(max, card.number), this.state.cardSequence ?? 0) }
  get lastReplyAt(): number | undefined { return this.state.lastReplyAt }
  get lastConversationAt(): number | undefined { return this.state.lastConversationAt }
  get lastFactoryResetAt(): number | undefined { return this.state.lastFactoryResetAt }

  get updateStatus(): import('./auto-update.ts').UpdateStatus | undefined { return this.state.update }
  setUpdateStatus(next: import('./auto-update.ts').UpdateStatus | undefined): Promise<void> {
    return this.setDot({ update: next })
  }

  get selfUpgrade(): import('./self-root.ts').SelfUpgradeMarker | undefined { return this.state.selfUpgrade }
  setSelfUpgrade(next: import('./self-root.ts').SelfUpgradeMarker | undefined): Promise<void> {
    return this.setDot({ selfUpgrade: next })
  }
  get selfBackup(): import('./self-root.ts').SelfBackup | undefined { return this.state.selfBackup }
  setSelfBackup(next: import('./self-root.ts').SelfBackup): Promise<void> {
    return this.setDot({ selfBackup: next })
  }

  /** Replace the card rows, writing only rows whose object identity changed; the state patch, when any, lands after them. */
  private replaceCards(next: readonly import('./card-state.ts').DotCardRecord[], statePatch?: DotState): Promise<void> {
    const rows = [...next].sort((a, b) => a.number - b.number)
    const diff = this.diffRows(this.cardRows, rows, card => card.id)
    if (statePatch) this.state = { ...this.state, ...statePatch }
    this.cardRows = rows
    this.changed()
    return this.commit([
      ...diff.puts.map(row => this.putStep('cards', row.key, row.value)),
      ...(statePatch ? [this.stateStep()] : []),
      ...diff.deletes.map(key => this.deleteStep('cards', key)),
    ])
  }

  addCard(card: import('./card-state.ts').DotCardRecord): Promise<void> {
    const updated = [...this.cards.map(row => row.answer || row.keepAlive || row.expired ? row : { ...row, expired: true }), card]
    if (updated.length <= MAX_STORED_CARDS) {
      return this.replaceCards(updated, { cardSequence: card.number })
    }
    let toDrop = updated.length - MAX_STORED_CARDS
    const pruned = updated.filter(row => {
      if (toDrop <= 0 || row.id === card.id || row.notificationPending || (!row.expired && !row.answer)) return true
      toDrop -= 1
      return false
    })
    return this.replaceCards(pruned, { cardSequence: card.number })
  }

  expireCards(keepId?: string): Promise<void> {
    if (!this.cards.some(card => !card.expired && !card.answer && !card.keepAlive && card.id !== keepId)) return Promise.resolve()
    return this.replaceCards(this.cards.map(card => card.answer || card.keepAlive || card.expired || card.id === keepId ? card : { ...card, expired: true }))
  }

  /** Mark one unanswered card expired — a human request that ended without an answer. */
  expireCard(id: string): Promise<void> {
    if (!this.cards.some(card => card.id === id && !card.expired && !card.answer)) return Promise.resolve()
    return this.replaceCards(this.cards.map(card => card.id === id && !card.answer ? { ...card, expired: true } : card))
  }

  setCardAnswer(id: string, answer: NonNullable<import('./card-state.ts').DotCardRecord['answer']>, notificationPending = false): Promise<void> {
    return this.replaceCards(this.cards.map(card => card.id === id ? { ...card, answer, notificationPending } : card))
  }

  setCardNotificationPending(id: string, notificationPending: boolean): Promise<void> {
    return this.replaceCards(this.cards.map(card => card.id === id ? { ...card, notificationPending } : card))
  }

  noteConversation(at: number, replied = false): Promise<void> {
    return this.setDot({ lastConversationAt: Math.max(this.lastConversationAt ?? 0, at), ...replied ? { lastReplyAt: Math.max(this.lastReplyAt ?? 0, at) } : {} })
  }

  get dotSessionId(): string | undefined { return this.state.dotSessionId }
  get dotWorkspaceId(): string | undefined { return this.state.dotWorkspaceId }

  /** The record of the segment dot is in; undefined until one is written for the current session. */
  get segment(): Segment | undefined {
    const segment = this.state.segment
    return segment && segment.sessionId === this.state.dotSessionId ? segment : undefined
  }

  get pastSegments(): readonly PastSegment[] { return this.pastRows }
  get usageCarry(): DotContextUsage | undefined { return this.state.usageCarry }
  get usageOffset(): DotUsageOffset | undefined { return this.state.usageOffset }

  /** Make `next` dot's session; a different previous session joins the past segments. */
  beginSegment(next: Segment, ended?: Pick<PastSegment, 'reason'>, endedUsage?: DotContextUsage): Promise<void> {
    const previous = this.state.dotSessionId
    const moved = previous !== undefined && previous !== next.sessionId
    const past = !moved
      ? this.pastRows
      : [...this.pastRows, {
          sessionId: previous,
          startedAt: this.segment?.startedAt ?? 0,
          endedAt: next.startedAt,
          ...ended?.reason ? { reason: ended.reason } : {},
        }].slice(-MAX_PAST_SEGMENTS).sort((a, b) => a.endedAt - b.endedAt || a.startedAt - b.startedAt)
    const cards = moved ? this.cardRows.map(card => card.answer || card.keepAlive || card.expired ? card : { ...card, expired: true }) : this.cardRows
    const pastDiff = this.diffRows(this.pastRows, past, row => row.sessionId)
    const cardDiff = this.diffRows(this.cardRows, cards, card => card.id)
    const { usageOffset: _offset, ...rest } = this.state
    const carry = moved && endedUsage ? addUsage(this.state.usageCarry, endedUsage) : this.state.usageCarry
    this.state = {
      ...rest,
      ...(!moved && this.state.usageOffset ? { usageOffset: this.state.usageOffset } : {}),
      ...(carry ? { usageCarry: carry } : {}),
      dotSessionId: next.sessionId,
      segment: next,
    }
    this.pastRows = past
    this.cardRows = cards
    this.changed()
    return this.commit([
      ...pastDiff.puts.map(row => this.putStep('past_segments', row.key, row.value)),
      ...cardDiff.puts.map(row => this.putStep('cards', row.key, row.value)),
      this.stateStep(),
      ...pastDiff.deletes.map(key => this.deleteStep('past_segments', key)),
    ])
  }

  /** Zero cumulative usage now; any usage already accrued in the active segment is subtracted via usageOffset. */
  clearUsage(sessionId: string | undefined, currentRaw: DotContextUsage | undefined): Promise<void> {
    const { usageOffset: _old, ...rest } = this.state
    const hasRaw = Boolean(sessionId && currentRaw && (currentRaw.input > 0 || currentRaw.cacheRead > 0 || currentRaw.cacheWrite > 0 || currentRaw.output > 0))
    this.state = {
      ...rest,
      usageCarry: ZERO_USAGE,
      ...(hasRaw && sessionId && currentRaw ? { usageOffset: { sessionId, ...currentRaw } } : {}),
    }
    this.changed()
    return this.write('state', STATE_KEY, this.state)
  }

  /** Usage of a keepalive ping joins the carried totals: it never appears in any segment's log. */
  addUsageCarry(usage: DotContextUsage): Promise<void> {
    return this.setDot({ usageCarry: addUsage(this.state.usageCarry, usage) })
  }

  /** Refresh the frozen inputs of a segment dot has not replied in yet. */
  refreezeSegment(patch: Pick<Segment, 'persona' | 'model' | 'agreements' | 'cognition' | 'capabilities'>): Promise<void> {
    const segment = this.segment
    if (!segment) return Promise.resolve()
    const { model: _model, agreements: _agreements, agreementsSeen: _aseen, cognition: _cognition, cognitionSeen: _cseen, capabilities: _caps, ...rest } = segment
    return this.setDot({ segment: {
      ...rest,
      persona: patch.persona,
      ...patch.capabilities !== undefined ? { capabilities: patch.capabilities } : {},
      ...patch.model !== undefined ? { model: patch.model } : {},
      ...patch.agreements !== undefined ? { agreements: patch.agreements } : {},
      ...patch.cognition !== undefined ? { cognition: patch.cognition } : {},
    } })
  }

  /** dot changed its own agreements in the current segment: the conversation accounts for them as they read now. */
  noteAgreementsSeen(section: string): Promise<void> {
    const segment = this.segment
    if (!segment) return Promise.resolve()
    return this.setDot({ segment: { ...segment, agreementsSeen: section } })
  }

  /** dot rewrote its own cognition in the current segment: the conversation accounts for it as it reads now. */
  noteCognitionSeen(section: string): Promise<void> {
    const segment = this.segment
    if (!segment) return Promise.resolve()
    return this.setDot({ segment: { ...segment, cognitionSeen: section } })
  }

  // ---- agreements and cognition (DotStore is the authority) --------------

  get agreementEntries(): readonly AgreementEntry[] { return this.state.agreementEntries ?? [] }
  get agreementEntriesUndo(): readonly AgreementEntry[] | undefined { return this.state.agreementEntriesUndo }
  get cognitionEntries(): readonly CognitionEntry[] { return this.cognitionList }
  get cognitionEntryHistory(): readonly CognitionVersion[] { return this.cognitionHistoryList }

  /**
   * The id a new entry gets: the counter only ever moves forward, so a removed
   * entry's id is never handed out again. The bump rides along into the state
   * write that stores the entry (or the next one, when no write happens).
   */
  nextKnowledgeId(kind: 'a' | 'c'): string {
    const seq = this.state.knowledgeIdSeq ?? { a: 0, c: 0 }
    const next = kind === 'a' ? { ...seq, a: seq.a + 1 } : { ...seq, c: seq.c + 1 }
    this.state = { ...this.state, knowledgeIdSeq: next }
    return `${kind}${next[kind]}`
  }

  /** Lift the counter past every id a write stores, so an entry that arrived with the list is never re-issued. */
  private liftKnowledgeSeq(kind: 'a' | 'c', entries: readonly { readonly id: string }[]): void {
    const seq = this.state.knowledgeIdSeq ?? { a: 0, c: 0 }
    const seen = maxEntrySuffix(kind, [entries])
    if (seen <= seq[kind]) return
    this.state = { ...this.state, knowledgeIdSeq: kind === 'a' ? { ...seq, a: seen } : { ...seq, c: seen } }
  }

  /** Replace the agreements; the entries before them are what one undo restores. */
  setAgreementEntries(entries: readonly AgreementEntry[]): Promise<void> {
    const before = this.agreementEntries
    if (sameEntries(entries, before)) return Promise.resolve()
    this.liftKnowledgeSeq('a', entries)
    return this.setDot({ agreementEntries: entries, agreementEntriesUndo: before })
  }

  /** Swap the agreements with the entries the latest change replaced. @returns false when there is nothing to take back. */
  undoAgreements(): Promise<boolean> {
    const undo = this.state.agreementEntriesUndo
    if (undo === undefined) return Promise.resolve(false)
    const current = this.agreementEntries
    this.liftKnowledgeSeq('a', undo)
    return this.setDot({ agreementEntries: undo, agreementEntriesUndo: current }).then(() => true)
  }

  /**
   * Replace cognition, pushing the entries it replaces onto the rollback
   * history (newest first, capped). The entries and the revision bump on any
   * change, but a snapshot is pushed only when the content moved — a confirm
   * that only advances seenAt must not evict real versions.
   */
  setCognitionEntries(entries: readonly CognitionEntry[], now = Date.now()): Promise<void> {
    const before = this.cognitionEntries
    if (sameEntries(entries, before)) return Promise.resolve()
    this.cognitionRevision++
    const history = this.cognitionEntryHistory
    const latest = history[0]?.at ?? 0
    // Strictly increasing timestamps keep every version addressable for restore.
    const at = Math.max(Math.trunc(now), latest + 1)
    const contentMoved = !sameCognitionContent(entries, before)
    const next = contentMoved ? [{ entries: before, at }, ...history].slice(0, COGNITION_HISTORY_MAX) : history
    const historyDiff = this.diffRows(this.cognitionHistoryList, next, row => String(row.at))
    this.liftKnowledgeSeq('c', entries)
    this.cognitionList = [...entries]
    this.cognitionHistoryList = [...next]
    this.changed()
    return this.commit([
      ...historyDiff.puts.map(row => this.putStep('cognition_history', row.key, row.value)),
      this.putStep('cognition', STATE_KEY, { entries: this.cognitionList }),
      this.stateStep(),
      ...historyDiff.deletes.map(key => this.deleteStep('cognition_history', key)),
    ])
  }

  /** Put an earlier cognition entry list back; the list it replaces joins the history too. @returns false for an unknown version. */
  restoreCognition(at: number, now = Date.now()): Promise<boolean> {
    const version = this.cognitionEntryHistory.find(entry => entry.at === at)
    if (!version) return Promise.resolve(false)
    return this.setCognitionEntries(version.entries, now).then(() => true)
  }

  // ---- background reflection -------------------------------------------

  /** When the last successful reflection finished; undefined until the first one. */
  get lastReflectedAt(): number | undefined { return this.state.lastReflectedAt }
  /** When the last reflection attempt started; drives the failure cooldown. */
  get lastReflectionAttemptAt(): number | undefined { return this.state.lastReflectionAttemptAt }
  /** Whether the last reflection attempt failed (stays true until a submission succeeds). */
  get reflectionAttemptFailed(): boolean { return this.state.reflectionAttemptFailed === true }
  /** A one-time agreement note from the reflection pass, until the next human message carries it. */
  get agreementNotes(): string { return this.state.agreementNotes ?? '' }

  /**
   * Record the start of a reflection attempt. Marked failed up front: if the run
   * crashes or never submits, the failure cooldown holds even when the start
   * shares its millisecond with the previous success (a timestamp comparison
   * could not tell them apart).
   */
  beginReflectionAttempt(at: number): Promise<void> {
    return this.setDot({ lastReflectionAttemptAt: at, reflectionAttemptFailed: true })
  }

  /** Mark a reflection pass done: the cognition it wrote is live and the cooldown resets. */
  markReflected(at: number): Promise<void> {
    return this.setDot({ lastReflectedAt: at, reflectionAttemptFailed: false })
  }

  /**
   * Undo any success bookkeeping a failed submission write may have left and
   * keep the attempt marked failed, so the 24h success gate cannot be satisfied
   * by a pass that reported an error to its model. The original attempt start is
   * preserved so the 2h retry cooldown is counted from the real start.
   */
  failReflectionSubmission(attemptAt: number, priorReflectedAt: number | undefined): Promise<void> {
    const { lastReflectedAt: _current, ...rest } = this.state
    this.state = {
      ...rest,
      lastReflectionAttemptAt: attemptAt,
      reflectionAttemptFailed: true,
      ...priorReflectedAt !== undefined ? { lastReflectedAt: priorReflectedAt } : {},
    }
    this.changed()
    return this.write('state', STATE_KEY, this.state)
  }

  /** Replace the pending agreement note; empty text leaves any existing note untouched. */
  setAgreementNotes(text: string): Promise<void> {
    const next = text.trim()
    if (!next) return Promise.resolve()
    return this.setDot({ agreementNotes: next })
  }

  /** Drop the pending agreement note once a human message carried it. */
  clearAgreementNotes(): Promise<void> {
    if (this.state.agreementNotes === undefined) return Promise.resolve()
    const { agreementNotes: _notes, ...rest } = this.state
    this.state = rest
    this.changed()
    return this.write('state', STATE_KEY, this.state)
  }

  /** Reflection passes that ran, oldest first; capped so the trajectory list cannot grow forever. */
  get reflections(): readonly ReflectionRun[] { return this.state.reflections ?? [] }

  /** Remember a reflection session as soon as it exists, so its trajectory survives the archive. */
  addReflectionRun(run: ReflectionRun): Promise<void> {
    const next = [...this.reflections, run].slice(-MAX_REFLECTION_RUNS)
    return this.setDot({ reflections: next })
  }

  /** Record a reflection run's end and whether it produced a result. */
  finishReflectionRun(sessionId: string, endedAt: number, ok: boolean): Promise<void> {
    const runs = this.reflections
    if (!runs.some(run => run.sessionId === sessionId)) return Promise.resolve()
    const next = runs.map(run => run.sessionId === sessionId ? { ...run, endedAt, ok } : run)
    return this.setDot({ reflections: next })
  }

  get settings(): DotSettings { return this.current }
  get uiLocale(): CopyLocale | undefined { return this.localePref }
  get coreSettingsAcknowledged(): DotCoreSettingsSnapshot | undefined { return this.state.coreSettingsAcknowledged }

  setCoreSettingsAcknowledged(snapshot: DotCoreSettingsSnapshot): Promise<void> {
    return this.setDot({ coreSettingsAcknowledged: snapshot })
  }

  setSettings(next: DotSettings): Promise<void> {
    const superseded: Proposal[] = []
    for (const row of this.proposalRows.values()) {
      const target = row.target
      if (row.status !== 'approved' || row.outcome !== SELF_SETTING_APPLIED || target.kind !== 'setting') continue
      if (!SELF_MANAGED_FIELDS.some(field => field === target.field && this.current[field] !== next[field])) continue
      const updated = { ...row, outcome: SELF_SETTING_SUPERSEDED }
      this.proposalRows.set(row.id, updated)
      superseded.push(updated)
    }
    this.current = next
    const settings: Record<string, unknown> = { ...next }
    if (this.localePref !== undefined) settings.uiLocale = this.localePref
    if (!superseded.length) return this.setDot({ settings })
    this.state = { ...this.state, settings }
    this.changed()
    return this.commit([...superseded.map(row => this.putStep('proposals', row.id, row)), this.stateStep()])
  }

  setUiLocale(locale: CopyLocale): Promise<void> {
    if (this.localePref === locale) return Promise.resolve()
    this.localePref = locale
    return this.setDot({ settings: { ...(this.state.settings ?? this.current), uiLocale: locale } })
  }

  /**
   * Wipe Dorothy's durable tables and in-memory ledger. Settings return to
   * defaults. `lastFactoryResetAt` is the surviving audit.
   */
  async factoryReset(now = Date.now()): Promise<void> {
    await this.flush()
    const names: TableName[] = ['tasks', 'schedules', 'recipes', 'links', 'recipe_proposals', 'proposals', 'changes', 'inputs', 'runs', 'verifications', 'peers', 'cards', 'past_segments', 'cognition', 'cognition_history']
    const domain = this.domain
    const op = this.tail.then(async () => {
      if (domain) {
        for (const name of names) {
          const table = domain.table(name)
          const keys = [...table.entries()].map(([key]) => String(key))
          for (const key of keys) await this.durable(() => table.delete(key))
        }
        const pollTable = this.githubPollTable()
        if (pollTable) {
          const keys = [...pollTable.entries()].map(([key]) => String(key))
          for (const key of keys) await this.durable(() => pollTable.delete(key))
        }
        const wdTable = this.watchdogTable()
        if (wdTable) {
          const keys = [...wdTable.entries()].map(([key]) => String(key))
          for (const key of keys) await this.durable(() => wdTable.delete(key))
        }
      }
      this.tasks.clear()
      this.reminders.clear()
      this.recipeRows.clear()
      this.linkRows.clear()
      this.proposalRows.clear()
      this.work.clear()
      this.cardRows = []
      this.pastRows = []
      this.cognitionList = []
      this.cognitionHistoryList = []
      this.localePref = undefined
      this.current = parseSettings(undefined)
      this.cognitionRevision++
      this.splitPending = false
      this.state = { lastFactoryResetAt: now }
      if (domain) await this.durable(() => domain.table('state').put(STATE_KEY, this.stateRow()))
      this.changed()
    })
    this.tail = op.catch(() => undefined)
    await op
  }

  setDot(next: DotState): Promise<void> {
    this.state = { ...this.state, ...next }
    this.changed()
    return this.write('state', STATE_KEY, this.state)
  }

  /** Sessions dot opened. Dot's own session and a merely watched human session are not included. */
  ownsSession(sessionId: string): boolean {
    return sessionIsOwned(sessionId, this.ownedInput())
  }

  ownedSessionIds(): string[] {
    return ownedSessionIds(this.ownedInput())
  }

  private ownedInput() {
    return {
      ...(this.dotSessionId ? { dotSessionId: this.dotSessionId } : {}),
      runs: this.work.listRuns(),
      tasks: this.list(),
    }
  }

  task(sessionId: string): TaskRecord | undefined { return this.tasks.get(sessionId) }
  list(): TaskRecord[] { return sortTasks([...this.tasks.values()]) }
  tracks(sessionId: string): boolean { return this.tasks.has(sessionId) }

  /** Track a session; tracking an existing one keeps its history and refreshes the goal. */
  track(input: NewTask): Promise<TaskRecord> {
    const existing = this.tasks.get(input.sessionId)
    const task = existing
      ? { ...existing, goal: input.goal || existing.goal, status: existing.status === 'archived' ? 'idle' as const : existing.status, updatedAt: input.at }
      : createTask(input)
    return this.put(task).then(() => task)
  }

  /**
   * Drop a watched session from the ledger. A session dot started is left
   * alone, and nothing here archives or edits the host session.
   */
  untrack(sessionId: string): Promise<boolean> {
    const task = this.tasks.get(sessionId)
    if (!task || task.origin !== 'watched') return Promise.resolve(false)
    this.tasks.delete(sessionId)
    this.changed()
    const domain = this.domain
    const op = this.tail.then(async () => {
      if (domain) await this.durable(() => domain.table('tasks').delete(sessionId))
    })
    this.tail = op.catch(() => undefined)
    return op.then(() => true)
  }

  apply(event: LedgerEvent, pending: readonly PendingView[]): Promise<TaskRecord | undefined> {
    const current = this.tasks.get(event.sessionId)
    const blocked = pending.some(item => item.sessionId === event.sessionId)
    const next = applyEvent(current, event, blocked)
    if (next === undefined || next === current) return Promise.resolve(next)
    return this.put(next).then(() => next)
  }

  /** Re-derive blocked flags after the pending set changed. */
  syncPending(pending: readonly PendingView[]): Promise<void> {
    const writes: Promise<void>[] = []
    for (const task of this.tasks.values()) {
      const next = withPending(task, pending)
      if (next !== task) writes.push(this.put(next))
    }
    return Promise.all(writes).then(() => undefined)
  }

  /** dot looked at the ledger: clear unread counters. */
  markAllSeen(): Promise<void> {
    const writes: Promise<void>[] = []
    for (const task of this.tasks.values()) {
      const next = markSeen(task)
      if (next !== task) writes.push(this.put(next))
    }
    return Promise.all(writes).then(() => undefined)
  }

  /** dot read one task: clear its unread counter. */
  markSeen(sessionId: string): Promise<void> {
    const task = this.tasks.get(sessionId)
    if (!task) return Promise.resolve()
    const next = markSeen(task)
    return next === task ? Promise.resolve() : this.put(next)
  }

  /** dot's reminders, the one due first on top. */
  get schedules(): readonly ScheduleRecord[] {
    return [...this.reminders.values()].sort((a, b) => a.nextAt - b.nextAt || a.createdAt - b.createdAt)
  }

  /** All proposals, newest first. */
  get proposals(): readonly Proposal[] {
    return [...this.proposalRows.values()].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  }

  get pendingProposals(): readonly Proposal[] {
    return this.proposals.filter(row => row.status === 'pending')
  }

  proposal(id: string): Proposal | undefined { return this.proposalRows.get(id) }

  pendingProposalWhere(pred: (row: Proposal) => boolean): Proposal | undefined {
    return this.pendingProposals.find(pred)
  }

  putProposal(record: Proposal): Promise<void> {
    this.proposalRows.set(record.id, record)
    const evicted = evictedDecidedProposals(this.proposalRows.values())
    for (const row of evicted) this.proposalRows.delete(row.id)
    this.changed()
    return this.commit([
      this.putStep('proposals', record.id, record),
      ...evicted.map(row => this.deleteStep('proposals', row.id)),
    ])
  }

  async applySelfSetting(next: DotSettings, record: Proposal): Promise<void> {
    const intent = { ...record, status: 'pending', outcome: SELF_SETTING_INTENT }
    await this.commit([this.putStep('proposals', record.id, intent)])
    await this.setSettings(next)
    await this.putProposal(record)
  }

  schedule(id: string): ScheduleRecord | undefined { return this.reminders.get(id) }

  putSchedule(record: ScheduleRecord): Promise<void> {
    this.reminders.set(record.id, record)
    this.changed()
    return this.write('schedules', record.id, record)
  }

  /** @returns false when no reminder has that id. */
  deleteSchedule(id: string): Promise<boolean> {
    if (!this.reminders.delete(id)) return Promise.resolve(false)
    this.changed()
    const domain = this.domain
    if (domain === undefined) return Promise.resolve(true)
    const op = this.tail.then(() => this.durable(() => domain.table('schedules').delete(id)))
    this.tail = op.catch(() => undefined)
    return op.then(() => true)
  }

  /** dot's task recipes, ordered by name. */
  get recipes(): readonly RecipeRecord[] {
    return [...this.recipeRows.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id))
  }

  /** Links between a change and a GitHub target, oldest first. */
  get links(): readonly TaskLink[] {
    return [...this.linkRows.values()].sort((a, b) => a.addedAt - b.addedAt || a.id.localeCompare(b.id))
  }

  /** The board's work row for one change: workView plus its link chips. */
  workViewWithLinks(changeId: string) {
    const row = this.work.workView(changeId)
    if (!row) return undefined
    const links = this.linksFor(changeId)
    return links.length > 0 ? { ...row, links } : row
  }

  /** Work rows that can still enter the board's needs-human set. */
  attentionWork() {
    const open = new Set(this.work.occupying().map(run => run.changeId))
    return this.work.listChanges()
      .filter(change => !this.workChangeTerminal(change, open))
      .map(change => this.workViewWithLinks(change.id))
      .filter((row): row is NonNullable<typeof row> => row !== undefined)
  }

  private workChangeTerminal(change: ChangeRecord, open: ReadonlySet<string>): boolean {
    if (change.control === 'cancelled') return true
    if (!change.closeout) return false
    const verification = this.work.latestVerification(change.id)
    const verdictBlocks = verification?.inputRef === change.currentInputRef && (verification.verdict === 'rework' || verification.verdict === 'unverified')
    const closeoutCurrent = !!change.closeout && verification?.id === change.closeout.verificationId && !verdictBlocks
    return closeoutCurrent && !open.has(change.id)
  }

  linksFor(changeId: string): readonly TaskLink[] {
    return this.links.filter(link => link.changeId === changeId)
  }

  link(id: string): TaskLink | undefined { return this.linkRows.get(id) }

  putLink(record: TaskLink): Promise<void> {
    this.linkRows.set(record.id, record)
    this.changed()
    return this.write('links', record.id, record)
  }

  deleteLink(id: string): Promise<void> {
    if (!this.linkRows.delete(id)) return Promise.resolve()
    this.changed()
    const domain = this.domain
    if (!domain) return Promise.resolve()
    const op = this.tail.then(() => this.durable(() => domain.table('links').delete(id)))
    this.tail = op.catch(() => undefined)
    return op
  }

  /** Drop every link a pruned change owned. */
  async deleteLinksFor(changeId: string): Promise<void> {
    for (const link of this.linksFor(changeId)) await this.deleteLink(link.id)
  }

  /** Look a recipe up by id, or by exact name case-insensitively. */
  recipe(idOrName: string): RecipeRecord | undefined {
    const direct = this.recipeRows.get(idOrName)
    if (direct) return direct
    const folded = idOrName.trim().toLowerCase()
    return [...this.recipeRows.values()].find(row => row.name.toLowerCase() === folded)
  }

  putRecipe(record: RecipeRecord): Promise<void> {
    this.recipeRows.set(record.id, record)
    this.changed()
    return this.write('recipes', record.id, record)
  }

  /** @returns false when no recipe has that id. Its proposals go with it. */
  deleteRecipe(id: string): Promise<boolean> {
    if (!this.recipeRows.delete(id)) return Promise.resolve(false)
    this.changed()
    const domain = this.domain
    const op = this.tail.then(async () => {
      if (domain) await this.durable(() => domain.table('recipes').delete(id))
      for (const proposal of this.proposalRows.values()) {
        if (proposal.target.kind !== 'recipe' || proposal.target.recipeId !== id) continue
        this.proposalRows.delete(proposal.id)
        if (domain) await this.durable(() => domain.table('proposals').delete(proposal.id))
      }
    })
    this.tail = op.catch(() => undefined)
    return op.then(() => true)
  }

  workLedger() { return projectWorkLedger(this.work) }
  workIdle() { return projectWorkIdle(this.work) }

  summary(pending: readonly PendingView[], now = Date.now()): string {
    return ledgerSummary([...this.tasks.values()], pending, now, this.workLedger())
  }

  board(pending: readonly PendingView[]): BoardView {
    const all = this.list()
    const watched = all.filter(task => task.origin === 'watched')
    const started = all.filter(task => task.origin === 'started')
    const work = this.work.listChanges()
      .map(change => this.workViewWithLinks(change.id))
      .filter((row): row is NonNullable<typeof row> => row !== undefined)
    return {
      ...this.state.dotSessionId === undefined ? {} : { dotSessionId: this.state.dotSessionId },
      tasks: watched,
      ...(started.length > 0 ? { startedTasks: started } : {}),
      ...(work.length > 0 ? { work } : {}),
      pending,
      schedules: this.schedules.map(row => {
        const recipe = row.recipe ? this.recipe(row.recipe) : undefined
        return recipe ? { ...row, recipeName: recipe.name } : row
      }),
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** A work-row mutation that bypassed a DotStore write still needs the board signal. */
  workChanged(): void { this.changed() }

  /** Safe accessor for the v11 `github_poll` KV table; returns undefined on legacy minimal mock domains. */
  githubPollTable(): DotTable | undefined {
    if (!this.domain) return undefined
    try {
      const table = this.domain.table('github_poll')
      if (!table || typeof table.entries !== 'function' || typeof table.get !== 'function' || typeof table.put !== 'function') return undefined
      const iter = table.entries()
      if (!iter) return undefined
      return table
    } catch {
      return undefined
    }
  }

  /** Safe accessor for the v12 `watchdog` KV table; returns undefined on legacy minimal mock domains. */
  watchdogTable(): DotTable | undefined {
    if (!this.domain) return undefined
    try {
      const table = this.domain.table('watchdog')
      if (!table || typeof table.entries !== 'function' || typeof table.get !== 'function' || typeof table.put !== 'function') return undefined
      const iter = table.entries()
      if (!iter) return undefined
      return table
    } catch {
      return undefined
    }
  }

  /** Wait for queued writes; used on shutdown and in tests. */
  async flush(): Promise<void> { await this.tail.catch(() => undefined) }

  private put(task: TaskRecord): Promise<void> {
    this.tasks.set(task.sessionId, task)
    this.prune()
    this.changed()
    return this.write('tasks', task.sessionId, task)
  }

  /** Evict oldest terminal WorkBook changes from both memory and durable storage. */
  pruneWorkHistory(maxKeep?: number, beforeRemove?: (change: ChangeRecord, failedRounds: number) => Promise<void>, at = Date.now()): Promise<{ readonly prunedChanges: readonly string[]; readonly keptArtifacts: ReadonlySet<string>; readonly sweptRows: number }> {
    return this.work.pruneCompletedChanges(maxKeep, async (table, key) => {
      const domain = this.domain
      if (!domain) return
      const op = this.tail.then(() => this.durable(() => domain.table(table).delete(key)))
      this.tail = op.catch(() => undefined)
      await op
    }, beforeRemove, at)
  }

  private prune(): void {
    if (this.tasks.size <= MAX_TASKS) return
    const archived = [...this.tasks.values()].filter(task => task.status === 'archived').sort((a, b) => a.updatedAt - b.updatedAt)
    const evicted = archived.slice(0, this.tasks.size - MAX_TASKS)
    for (const task of evicted) this.tasks.delete(task.sessionId)
    const domain = this.domain
    if (domain && evicted.length > 0) {
      const op = this.tail.then(async () => {
        for (const task of evicted) await this.durable(() => domain.table('tasks').delete(task.sessionId))
      })
      this.tail = op.catch(() => undefined)
    }
  }

  /** Rows whose key entered or whose object identity changed, plus keys that left. */
  private diffRows<T>(before: readonly T[], next: readonly T[], keyOf: (row: T) => string): {
    readonly puts: readonly { readonly key: string; readonly value: T }[]
    readonly deletes: readonly string[]
  } {
    const previous = new Map(before.map(row => [keyOf(row), row]))
    const keep = new Set<string>()
    const puts: { key: string; value: T }[] = []
    for (const row of next) {
      const key = keyOf(row)
      keep.add(key)
      if (previous.get(key) !== row) puts.push({ key, value: row })
    }
    const deletes: string[] = []
    for (const key of previous.keys()) {
      if (!keep.has(key)) deletes.push(key)
    }
    return { puts, deletes }
  }

  private putStep(table: TableName, key: string, value: unknown): CommitStep {
    return domain => domain.table(table).put(key, value)
  }

  private deleteStep(table: TableName, key: string): CommitStep {
    return domain => domain.table(table).delete(key)
  }

  private stateStep(): CommitStep {
    return domain => domain.table('state').put(STATE_KEY, this.stateRow())
  }

  /** The state row to persist; while migration is incomplete it keeps the authoritative v12 split fields. */
  private stateRow(): StoredState {
    if (!this.splitPending) return this.state
    return {
      ...this.state,
      cards: this.cardRows,
      pastSegments: this.pastRows,
      cognitionEntries: this.cognitionList,
      cognitionEntryHistory: this.cognitionHistoryList,
    }
  }

  /** Run steps in one queue slot, in order; the first failure skips the rest. */
  private commit(steps: readonly ((domain: DotDomainHandle) => Promise<unknown>)[]): Promise<void> {
    const domain = this.domain
    if (!domain || steps.length === 0) return Promise.resolve()
    const op = this.tail.then(async () => {
      for (const step of steps) await this.durable(() => step(domain))
      if (this.splitPending) await this.durable(() => domain.table('state').put(STATE_KEY, this.stateRow()))
    })
    this.tail = op.catch(() => undefined)
    return op
  }

  private write(table: TableName, key: string, value: unknown): Promise<void> {
    const domain = this.domain
    if (domain === undefined) return Promise.resolve()
    // State is a single document: read the latest in-memory state when the queued
    // slot actually runs, so an older queued snapshot cannot overwrite a change that
    // landed in the meantime.
    const op = this.tail.then(() => this.durable(() => domain.table(table).put(key, table === 'state' ? this.stateRow() : value)))
    this.tail = op.catch(() => undefined)
    return op
  }

  private changed(): void {
    for (const listener of this.listeners) {
      try { listener() } catch { /* listeners are observers */ }
    }
  }
}
