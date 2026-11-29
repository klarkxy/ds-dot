import { describe, expect, it } from 'vitest'
import { IDLE_MIN_TOKENS, IDLE_ROLLOVER_MS, handoffTokens, openingText, reasonAfterTurn, reasonBeforeDelivery, type DeliveryCheck } from './segments.ts'

const base: DeliveryCheck = { replied: true, now: 10 * IDLE_ROLLOVER_MS, persona: 'p', frozenPersona: 'p', model: 'a/b@', frozenModel: 'a/b@' }

describe('reasonBeforeDelivery', () => {
  it('keeps a segment whose inputs did not move', () => {
    expect(reasonBeforeDelivery(base)).toBeUndefined()
    expect(reasonBeforeDelivery({ ...base, lastReplyAt: base.now - 60_000, usedTokens: 500_000 })).toBeUndefined()
  })

  it('ends it when the model or the persona changed', () => {
    expect(reasonBeforeDelivery({ ...base, model: 'a/c@' })).toBe('model-switch')
    expect(reasonBeforeDelivery({ ...base, persona: 'q' })).toBe('prompt-changed')
    expect(reasonBeforeDelivery({ ...base, model: 'a/c@', persona: 'q' })).toBe('model-switch')
  })

  it('ends it when the agreements or the cognition changed under it', () => {
    expect(reasonBeforeDelivery({ ...base, agreements: 'new', seenAgreements: 'old' })).toBe('prompt-changed')
    expect(reasonBeforeDelivery({ ...base, cognition: 'new', seenCognition: 'old' })).toBe('prompt-changed')
    // Each layer is compared on its own: a change in one does not hide a change in the other.
    expect(reasonBeforeDelivery({ ...base, agreements: 'A', seenAgreements: 'A', cognition: 'C', seenCognition: 'old' })).toBe('prompt-changed')
    expect(reasonBeforeDelivery({ ...base, agreements: 'A', seenAgreements: 'A', cognition: 'C', seenCognition: 'C' })).toBeUndefined()
  })

  it('never ends a segment dot has not replied in', () => {
    expect(reasonBeforeDelivery({ ...base, replied: false, model: 'a/c@', persona: 'q' })).toBeUndefined()
  })

  it('ends a long-idle segment only when it is large', () => {
    const idle = { ...base, lastReplyAt: base.now - IDLE_ROLLOVER_MS }
    expect(reasonBeforeDelivery({ ...idle, usedTokens: IDLE_MIN_TOKENS })).toBe('idle-expired')
    expect(reasonBeforeDelivery({ ...idle, usedTokens: IDLE_MIN_TOKENS - 1 })).toBeUndefined()
    expect(reasonBeforeDelivery(idle)).toBeUndefined()
  })
})

describe('reasonAfterTurn', () => {
  it('ends the segment at the rollover line', () => {
    expect(reasonAfterTurn({ usedTokens: 70, rolloverAt: 70 })).toBe('context-full')
    expect(reasonAfterTurn({ usedTokens: 69, rolloverAt: 70 })).toBeUndefined()
    expect(reasonAfterTurn({ usedTokens: 70 })).toBeUndefined()
    expect(reasonAfterTurn({})).toBeUndefined()
  })

  it('does not roll over when the fixed prompt is already half the line', () => {
    const blocked = { usedTokens: 80, rolloverAt: 70, breakdown: { system: 30, tools: 5, messages: 45 } }
    expect(reasonAfterTurn(blocked)).toBeUndefined()
    expect(reasonAfterTurn({ ...blocked, breakdown: { system: 20, tools: 10, messages: 50 } })).toBe('context-full')
    expect(reasonAfterTurn({ usedTokens: 80, rolloverAt: 70 })).toBe('context-full')
  })

  it('excludes the replaceable handoff from the fixed prompt check', () => {
    const opening = 'x'.repeat(39)
    expect(handoffTokens(undefined)).toBe(0)
    expect(handoffTokens(opening)).toBe(10)
    const blocked = { usedTokens: 80, rolloverAt: 70, breakdown: { system: 30, tools: 5, messages: 45 } }
    expect(reasonAfterTurn(blocked, handoffTokens(opening))).toBe('context-full')
    expect(reasonAfterTurn(blocked, 0)).toBeUndefined()
  })
})

describe('openingText', () => {
  it('explains the handoff and carries the note, the rows and the ledger', () => {
    const text = openingText({
      reason: 'context-full',
      handoff: { tier: 'summary', summary: 'release 1.2 is the goal', rows: [{ role: 'human', text: 'any news?', at: 0 }] },
      ledger: '[ledger]\n- s1 RUNNING "build"',
      at: Date.UTC(2026, 0, 2, 12),
    })
    expect(text.startsWith('[conversation handoff]')).toBe(true)
    expect(text).toContain('had grown long')
    expect(text).toContain('release 1.2 is the goal')
    expect(text).toContain('Human: any news?')
    expect(text).toContain('dot_overview shows the current state:\n[ledger]')
  })

  it('says so when nothing could be carried', () => {
    const text = openingText({ reason: 'lost', at: 0 })
    expect(text).toContain('could not be reopened')
    expect(text).toContain('Nothing was carried over')
    expect(text).not.toContain('Task ledger')
  })

  it('treats legacy open cards as asynchronous rather than holding the old segment open', () => {
    const text = openingText({
      reason: 'context-full',
      previous: 'dot-prev',
      openCard: 'Deploy target',
      at: 0,
    })
    expect(text).not.toContain('is still open')
    expect(text).toContain('Earlier unanswered cards may be answered late')
    expect(text).toContain('dot_search_history')
  })
})
