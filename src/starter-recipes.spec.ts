import { describe, expect, it } from 'vitest'
import {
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
})
