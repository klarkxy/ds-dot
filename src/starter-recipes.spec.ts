import { describe, expect, it } from 'vitest'
import {
  DEBT_COLLECTOR_PATTERN,
  EXTRA_RECIPE_PATTERNS,
  STARTER_RECIPES,
  STARTER_RECIPE_SLUGS,
  findStarterRecipe,
  materializeStarterBody,
  starterDefaultRole,
} from './starter-recipes.ts'
import { inputContractError } from './work.ts'

describe('official starter recipes (#144)', () => {
  it('provides exactly the four official starter recipes', () => {
    expect(STARTER_RECIPE_SLUGS).toEqual(['investigation', 'bug-fix', 'feature', 'review'])
    expect(STARTER_RECIPES.map(r => r.slug)).toEqual(['investigation', 'bug-fix', 'feature', 'review'])
  })

  it('passes inputContractError validation for every starter recipe', () => {
    for (const spec of STARTER_RECIPES) {
      const body = materializeStarterBody(spec, '/tmp/project')
      expect(body.dir).toBe('/tmp/project')
      expect(inputContractError(body.requirements, [], body.constraints)).toBeUndefined()
      expect(body.requirements.length).toBeGreaterThan(0)
      for (const req of body.requirements) {
        expect(req.scenarios?.length ?? 0).toBeGreaterThan(0)
      }
      expect(body.notes?.trim().length ?? 0).toBeGreaterThan(0)
    }
  })

  it('sets read-only access on investigation and review, and defaultRole=review only on review', () => {
    const inv = findStarterRecipe('investigation')!
    const bug = findStarterRecipe('bug-fix')!
    const feat = findStarterRecipe('feature')!
    const rev = findStarterRecipe('review')!

    expect(inv.body.access).toBe('read')
    expect(rev.body.access).toBe('read')
    expect(bug.body.access).toBe('write')
    expect(feat.body.access).toBe('write')

    expect(rev.defaultRole).toBe('review')
    expect(starterDefaultRole({ name: rev.name, notes: rev.body.notes })).toBe('review')
    expect(starterDefaultRole({ name: 'custom-review-copy', notes: rev.body.notes })).toBe('review')
    expect(starterDefaultRole({ name: 'Review', notes: 'Fix review comments' })).toBeUndefined()
    expect(starterDefaultRole({ name: 'custom-fix', notes: 'Do not use default role=review here.' })).toBeUndefined()
    expect(starterDefaultRole({ name: inv.name, notes: inv.body.notes })).toBeUndefined()
    expect(starterDefaultRole({ name: bug.name, notes: bug.body.notes })).toBeUndefined()
    expect(starterDefaultRole({ name: feat.name, notes: feat.body.notes })).toBeUndefined()
    expect(starterDefaultRole(undefined)).toBeUndefined()
  })

  it('resolves starters case-insensitively by slug or canonical name', () => {
    expect(findStarterRecipe('BUG-FIX')?.name).toBe('starter:bug-fix')
    expect(findStarterRecipe('starter:review')?.slug).toBe('review')
    expect(findStarterRecipe('unknown')).toBeUndefined()
    expect(findStarterRecipe('   ')).toBeUndefined()
  })

  it('encodes Foreman [Surface] lock-before-implement on feature and provides opt-in Debt-Collector pattern (#157)', () => {
    const feat = findStarterRecipe('feature')!
    expect(feat.body.notes).toContain('Foreman pattern')
    expect(feat.body.notes).toContain('[Surface]')

    expect(EXTRA_RECIPE_PATTERNS).toContain(DEBT_COLLECTOR_PATTERN)
    expect(STARTER_RECIPES).toHaveLength(4)
    expect(findStarterRecipe('debt-collector')).toBe(DEBT_COLLECTOR_PATTERN)
    expect(findStarterRecipe('starter:debt-collector')).toBe(DEBT_COLLECTOR_PATTERN)
    const body = materializeStarterBody(DEBT_COLLECTOR_PATTERN, '/tmp/project')
    expect(body.access).toBe('write')
    expect(inputContractError(body.requirements, [], body.constraints)).toBeUndefined()
    expect(starterDefaultRole({ name: DEBT_COLLECTOR_PATTERN.name, notes: DEBT_COLLECTOR_PATTERN.body.notes })).toBeUndefined()
  })
})
