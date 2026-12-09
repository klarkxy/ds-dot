import { describe, expect, it } from 'vitest'
import { RecipeModule, type RecipeModuleDeps } from './service-recipes.ts'
import type { Notice } from './batcher.ts'
import type { RecipeRecord } from './contracts.ts'

function makeDeps() {
  const recipes: RecipeRecord[] = []
  const notices: { tier: string; kind: string }[] = []
  const deps: RecipeModuleDeps = {
    store: {
      recipes,
      recipe: (ref: string) => recipes.find(r => r.id === ref || r.name === ref),
      putRecipe: async (record: RecipeRecord) => {
        const i = recipes.findIndex(r => r.id === record.id)
        if (i >= 0) recipes[i] = record
        else recipes.push(record)
      },
      deleteRecipe: async (id: string) => {
        const i = recipes.findIndex(r => r.id === id)
        if (i >= 0) recipes.splice(i, 1)
      },
      proposal: () => undefined,
      putProposal: async () => undefined,
      pendingProposalWhere: () => undefined,
      dotSessionId: 'sess-dot',
      work: {
        change: () => undefined,
        input: () => undefined,
        listRuns: () => [],
        listChanges: () => [],
        failedRoundsAcrossInputs: () => 0,
      },
    } as never,
    now: () => 5000,
    track: work => work(),
    serial: work => work(),
    batcher: {
      push: (notice: Notice) => { notices.push({ tier: 'push', kind: notice.kind }) },
      hold: (notice: Notice) => { notices.push({ tier: 'hold', kind: notice.kind }) },
    } as never,
    captureRunUsage: async () => undefined,
    decideProposal: async () => 'decided',
    recipeDirFromChange: () => ({ dir: '/tmp' }),
  }
  return { deps, recipes, notices }
}

describe('RecipeModule', () => {
  it('saves a recipe and lists it', async () => {
    const { deps, recipes } = makeDeps()
    const module = new RecipeModule(deps)
    const saved = await module.manageRecipe({ action: 'save', name: 'sweep', goal: 'Sweep the floors nightly.', dir: '/tmp' })
    expect(saved).toContain('Saved recipe')
    expect(recipes).toHaveLength(1)
    expect(recipes[0].name).toBe('sweep')
    expect(recipes[0].revision).toBe(1)
    const list = await module.manageRecipe({ action: 'list' })
    expect(list).toContain('sweep')
  })

  it('rejects a duplicate save and removes a recipe by name', async () => {
    const { deps, recipes } = makeDeps()
    const module = new RecipeModule(deps)
    await module.manageRecipe({ action: 'save', name: 'sweep', goal: 'Sweep the floors nightly.', dir: '/tmp' })
    await expect(module.manageRecipe({ action: 'save', name: 'sweep', goal: 'Again sweep nightly.', dir: '/tmp' })).rejects.toThrow('exists already')
    const removed = await module.manageRecipe({ action: 'remove', recipe: 'sweep' })
    expect(removed).toContain('Removed recipe')
    expect(recipes).toHaveLength(0)
  })

  it('imports all four official starter recipes idempotently and supports single-starter import', async () => {
    const { deps, recipes } = makeDeps()
    const module = new RecipeModule(deps)

    const single = await module.manageRecipe({ action: 'import_starters', starter: 'review', dir: '/tmp' })
    expect(single).toContain('Imported 1 starter recipe(s)')
    expect(single).toContain('starter:review')
    expect(recipes).toHaveLength(1)
    expect(module.defaultRoleFor(recipes[0])).toBe('review')

    const rest = await module.manageRecipe({ action: 'import_starters', dir: '/tmp' })
    expect(rest).toContain('Imported 3 starter recipe(s)')
    expect(rest).toContain('Skipped existing: starter:review')
    expect(recipes).toHaveLength(4)
    expect(recipes.map(r => r.name).sort()).toEqual([
      'starter:bug-fix',
      'starter:feature',
      'starter:investigation',
      'starter:review',
    ])

    const again = await module.manageRecipe({ action: 'import_starters', dir: '/tmp' })
    expect(again).toContain('already exist')
    expect(recipes).toHaveLength(4)
  })

  it('rejects import_starters with missing/relative dir or unknown starter slug', async () => {
    const { deps } = makeDeps()
    const module = new RecipeModule(deps)
    await expect(module.manageRecipe({ action: 'import_starters', dir: 'relative/path' })).rejects.toThrow('absolute dir')
    await expect(module.manageRecipe({ action: 'import_starters', dir: '/tmp', starter: 'nope' })).rejects.toThrow('unknown starter recipe')
  })
})
