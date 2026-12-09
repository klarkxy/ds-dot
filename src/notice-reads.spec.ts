/**
 * Read accounting fixtures follow the host's real order: a turn opens, claims
 * its inbox input, opens a step, writes the step system message and only then
 * the user message carrying the batch metadata.
 */
import { describe, expect, it } from 'vitest'
import type { RawEvent } from './chat.ts'
import { NoticeReadLedger, readBatches, readOutcome, type NoticeBatchRef } from './notice-reads.ts'

const refs: readonly NoticeBatchRef[] = [{ kind: 'inbox', id: 'inbox-1', count: 1 }]

function event(type: string, seq: number, data: unknown): RawEvent {
  return { type, seq, time: seq, data } as RawEvent
}

function renumber(events: RawEvent[]): RawEvent[] {
  return events.map((row, index) => ({ ...row, seq: index + 1, time: index + 1 }))
}

function batchMessage(id: string, turn: number, seq: number): RawEvent {
  return event('user/message', seq, {
    turn, step: 1,
    content: [{ type: 'text', text: 'notice' }],
    source: { kind: 'agent-message', dshDot: { batch: { id, refs } } },
  })
}

function consumingTurn(id: string, kind: string, turn = 1): RawEvent[] {
  return renumber([
    event('turn/start', 1, { turn }),
    event('agent/inbox/spliced', 2, { removedCount: 1, inserted: [] }),
    event('step/start', 3, { turn, step: 1 }),
    event('system/message', 4, { turn, step: 1 }),
    batchMessage(id, turn, 5),
    event('step/end', 6, { turn, step: 1 }),
    event('turn/end', 7, { turn, reason: { kind } }),
  ])
}

describe('notice read outcomes', () => {
  it.each(['completed', 'max-tokens', 'blocked'])('reads a single-step batch after a %s turn', kind => {
    expect(readOutcome(consumingTurn('batch-1', kind), 'batch-1')).toBe('read')
  })

  it('reads a batch spanning a turn with tool steps', () => {
    const events = renumber([
      event('turn/start', 1, { turn: 1 }),
      event('agent/inbox/spliced', 2, { removedCount: 1, inserted: [] }),
      event('step/start', 3, { turn: 1, step: 1 }),
      event('system/message', 4, { turn: 1, step: 1 }),
      batchMessage('batch-1', 1, 5),
      event('tool/call', 6, { toolCallId: 'call-1' }),
      event('tool/result', 7, { message: { toolCallId: 'call-1', content: 'ok' } }),
      event('step/end', 8, { turn: 1, step: 1 }),
      event('turn/end', 9, { turn: 1, reason: { kind: 'completed' } }),
    ])
    expect(readOutcome(events, 'batch-1')).toBe('read')
  })

  it.each(['error', 'interrupted'])('requires a wake after an %s consuming turn', kind => {
    expect(readOutcome(consumingTurn('batch-1', kind), 'batch-1')).toBe('unread-wake')
  })

  it('holds without a wake after an aborted consuming turn', () => {
    expect(readOutcome(consumingTurn('batch-1', 'aborted'), 'batch-1')).toBe('unread-hold')
  })

  it('stays pending while the consuming turn has not closed', () => {
    const events = consumingTurn('batch-1', 'completed').filter(row => row.type !== 'turn/end')
    expect(readOutcome(events, 'batch-1')).toBe('pending')
  })

  it('classifies consecutive batches by their own turns: error then completed', () => {
    const events = [...consumingTurn('batch-error', 'error', 1), ...consumingTurn('batch-done', 'completed', 2)]
    expect(readOutcome(events, 'batch-error')).toBe('unread-wake')
    expect(readOutcome(events, 'batch-done')).toBe('read')
  })

  it('classifies consecutive batches by their own turns: completed then error', () => {
    const events = [...consumingTurn('batch-done', 'completed', 1), ...consumingTurn('batch-error', 'error', 2)]
    expect(readOutcome(events, 'batch-done')).toBe('read')
    expect(readOutcome(events, 'batch-error')).toBe('unread-wake')
  })

  it('keeps an absent batch pending when a later turn aborts or completes', () => {
    expect(readOutcome(consumingTurn('other', 'aborted'), 'batch-1')).toBe('pending')
    expect(readOutcome(consumingTurn('other', 'completed'), 'batch-1')).toBe('pending')
  })

  it('wakes an absent batch only when the host dropped accepted work unrun', () => {
    const events = renumber([
      event('turn/start', 1, { turn: 1 }),
      event('agent/inbox/spliced', 2, { removedCount: 1, inserted: [], outcome: 'canceled' }),
      event('turn/end', 3, { turn: 1, reason: { kind: 'aborted' } }),
    ])
    expect(readOutcome(events, 'batch-1')).toBe('unread-wake')
  })

  it('reads a batch whose message appears in a later completed turn', () => {
    const events = [...consumingTurn('other', 'aborted', 1), ...consumingTurn('batch-1', 'completed', 2)]
    expect(readOutcome(events, 'batch-1')).toBe('read')
  })

  it('ignores pre-registration events while checking an absent batch for dropped work', () => {
    const events = renumber([
      event('turn/start', 1, { turn: 1 }),
      event('agent/inbox/spliced', 2, { removedCount: 1, inserted: [], outcome: 'canceled' }),
      event('turn/end', 3, { turn: 1, reason: { kind: 'aborted' } }),
    ])
    expect(readOutcome(events, 'batch-1', 1000)).toBe('pending')
  })

  it('reads a single-step turn in real DSH event order (turn/start -> step/start -> user/message -> turn/end)', () => {
    const events = renumber([
      event('turn/start', 1, { turn: 1 }),
      event('agent/inbox/spliced', 2, { removedCount: 1, inserted: [] }),
      event('step/start', 3, { turn: 1, step: 1 }),
      batchMessage('batch-real', 1, 4),
      event('turn/end', 5, { turn: 1, reason: { kind: 'completed' } }),
    ])
    expect(readOutcome(events, 'batch-real')).toBe('read')
  })

  it('isolates each batch to its own consuming turn across multi-turn logs', () => {
    const events = renumber([
      ...consumingTurn('batch-err', 'error', 1),
      ...consumingTurn('batch-ok', 'completed', 2),
      event('turn/start', 1, { turn: 3 }),
      event('step/start', 2, { turn: 3, step: 1 }),
      event('turn/end', 3, { turn: 3, reason: { kind: 'aborted' } }),
    ])
    expect(readOutcome(events, 'batch-err')).toBe('unread-wake')
    expect(readOutcome(events, 'batch-ok')).toBe('read')
  })

  it('keeps a pre-step aborted batch pending because the host returned its claim to the queue', () => {
    const events: RawEvent[] = [
      { type: 'turn/start', seq: 1, time: 10, data: { turn: 1 } },
      { type: 'turn/end', seq: 2, time: 20, data: { turn: 1, reason: { kind: 'aborted' } } },
    ]
    expect(readOutcome(events, 'batch-missing', 5)).toBe('pending')
  })

  it('reads a legacy-order batch from the first consuming turn only', () => {
    const events = renumber([
      batchMessage('batch-1', 1, 1),
      event('turn/start', 2, { turn: 1 }),
      event('step/start', 3, { turn: 1, step: 1 }),
      event('turn/end', 4, { turn: 1, reason: { kind: 'completed' } }),
      event('turn/start', 5, { turn: 2 }),
      event('step/start', 6, { turn: 2, step: 1 }),
      event('turn/end', 7, { turn: 2, reason: { kind: 'error' } }),
    ])
    expect(readOutcome(events, 'batch-1')).toBe('read')
  })

  it('extracts batch refs from user and relay messages once', () => {
    const secondRefs = [{ kind: 'decision' as const, key: 'c\u0000v\u0000s\u00001' }]
    const first = consumingTurn('batch-1', 'completed', 1)
    const second = consumingTurn('batch-1', 'completed', 2)
    const third = consumingTurn('batch-2', 'completed', 3)
    const batch2 = third.find(row => row.type === 'user/message')!
    ;(batch2.data as { source: { dshDot: { batch: { refs: unknown } } } }).source.dshDot.batch.refs = secondRefs
    expect(readBatches([...first, ...second, ...third])).toEqual([
      { id: 'batch-1', refs },
      { id: 'batch-2', refs: secondRefs },
    ])
  })
})

describe('NoticeReadLedger', () => {
  it('tracks in-flight refs by session and removes settled batches', () => {
    const ledger = new NoticeReadLedger()
    ledger.register({ id: 'batch-1', dotSessionId: 'dot', kind: 'relay', refs, notices: [], at: 1 })
    expect(ledger.forSession('dot')).toHaveLength(1)
    expect(ledger.carriesInbox('inbox-1')).toBe(true)
    ledger.delete('batch-1')
    expect(ledger.forSession('dot')).toEqual([])
    expect(ledger.carriesInbox('inbox-1')).toBe(false)
  })

  it('tracks in-flight decision refs by key', () => {
    const ledger = new NoticeReadLedger()
    const key = 'c-1\u0000v-1\u0000subject-1\u00001000'
    ledger.register({ id: 'batch-1', dotSessionId: 'dot', kind: 'relay', refs: [{ kind: 'decision', key }], notices: [], at: 1 })
    expect(ledger.carriesDecision(key)).toBe(true)
    expect(ledger.carriesDecision('c-2\u0000v-1\u0000subject-1\u00001000')).toBe(false)
    ledger.delete('batch-1')
    expect(ledger.carriesDecision(key)).toBe(false)
  })

  it('clears batches and retry attempts together', () => {
    const ledger = new NoticeReadLedger()
    const notice = { sessionId: 'dot', kind: 'inbox' as const, wakeKey: 'inbox-1', text: 'inbox', at: 1 }
    ledger.register({ id: 'batch-1', dotSessionId: 'dot', kind: 'relay', refs, notices: [notice], at: 1 })
    expect(ledger.fail(notice)).toBe(1)
    ledger.clear()
    expect(ledger.forSession('dot')).toEqual([])
    expect(ledger.fail(notice)).toBe(1)
  })
})
