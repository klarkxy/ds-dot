import { describe, expect, it } from 'vitest'
import type { RawEvent } from './chat.ts'
import { NoticeReadLedger, readBatches, readOutcome, type NoticeBatchRef } from './notice-reads.ts'

const refs: readonly NoticeBatchRef[] = [{ kind: 'inbox', id: 'inbox-1' }]
const batchMessage = (id = 'batch-1'): RawEvent => ({
  type: 'user/message', seq: 1, time: 1,
  data: { content: [{ type: 'text', text: 'notice' }], source: { kind: 'agent-message', dshDot: { batch: { id, refs } } } },
})
const steppedTurn = (kind: string, startSeq = 2): RawEvent[] => [
  { type: 'turn/start', seq: startSeq, time: startSeq, data: { turn: 1 } },
  { type: 'step/start', seq: startSeq + 1, time: startSeq + 1, data: { turn: 1 } },
  { type: 'turn/end', seq: startSeq + 2, time: startSeq + 2, data: { turn: 1, reason: { kind } } },
]
const claimedTurn = (kind: string): RawEvent[] => [
  { type: 'turn/start', seq: 2, time: 2, data: { turn: 1 } },
  { type: 'agent/inbox/spliced', seq: 3, time: 3, data: { removedCount: 1, inserted: [] } },
  { type: 'turn/end', seq: 4, time: 4, data: { turn: 1, reason: { kind } } },
]

describe('notice read outcomes', () => {
  it.each(['completed', 'max-tokens', 'blocked'])('reads a batch after a %s turn', kind => {
    const events = [batchMessage(), ...steppedTurn(kind)]
    expect(readOutcome(events, 'batch-1')).toBe('read')
  })

  it('reads a batch spanning a turn with tool steps', () => {
    const events = [
      batchMessage(),
      { type: 'turn/start', seq: 2, time: 2, data: { turn: 1 } },
      { type: 'step/start', seq: 3, time: 3, data: { turn: 1 } },
      { type: 'tool/call', seq: 4, time: 4, data: { toolCallId: 'call-1' } },
      { type: 'tool/result', seq: 5, time: 5, data: { message: { toolCallId: 'call-1', content: 'ok' } } },
      { type: 'turn/end', seq: 6, time: 6, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    expect(readOutcome(events, 'batch-1')).toBe('read')
  })

  it.each(['error', 'interrupted'])('requires a wake after an %s turn', kind => {
    expect(readOutcome([batchMessage(), ...steppedTurn(kind)], 'batch-1')).toBe('unread-wake')
  })

  it('requires a wake when a claimed turn errors before its first step', () => {
    expect(readOutcome([batchMessage(), ...claimedTurn('error')], 'batch-1')).toBe('unread-wake')
  })

  it('holds without a wake after an aborted turn', () => {
    expect(readOutcome([batchMessage(), ...steppedTurn('aborted')], 'batch-1')).toBe('unread-hold')
    expect(readOutcome([batchMessage(), ...claimedTurn('aborted')], 'batch-1')).toBe('unread-hold')
  })

  it('stays pending while the consuming turn has not closed', () => {
    expect(readOutcome([batchMessage(), { type: 'turn/start', seq: 2, time: 2, data: { turn: 1 } }], 'batch-1')).toBe('pending')
    expect(readOutcome([batchMessage()], 'batch-1')).toBe('pending')
  })

  it('wakes when accepted work is dropped unrun', () => {
    const events = [
      batchMessage(),
      { type: 'agent/inbox/spliced', seq: 2, time: 2, data: { removedCount: 1, inserted: [], outcome: 'canceled' } },
    ]
    expect(readOutcome(events, 'batch-1')).toBe('unread-wake')
  })

  it('wakes when the batch message is absent but a later turn ended', () => {
    expect(readOutcome(steppedTurn('completed'), 'batch-1')).toBe('unread-wake')
  })

  it('stays pending when only a turn from before batch registration has ended', () => {
    const events = [
      { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
      { type: 'step/start', seq: 2, time: 2, data: { turn: 1 } },
      { type: 'turn/end', seq: 3, time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    expect(readOutcome(events, 'batch-1', 1000)).toBe('pending')
    expect(readOutcome([...events, { type: 'turn/end', seq: 4, time: 1000, data: { turn: 2, reason: { kind: 'completed' } } }], 'batch-1', 1000)).toBe('unread-wake')
  })

  it('stays pending when the batch message is absent and nothing has closed', () => {
    expect(readOutcome([], 'batch-1')).toBe('pending')
  })

  it('reads a single-step turn in real DSH event order (turn/start -> step/start -> user/message -> turn/end)', () => {
    const events: RawEvent[] = [
      { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
      { type: 'agent/inbox/spliced', seq: 2, time: 2, data: { removedCount: 1, inserted: [] } },
      { type: 'step/start', seq: 3, time: 3, data: { turn: 1 } },
      { ...batchMessage('batch-real'), seq: 4, time: 4 },
      { type: 'turn/end', seq: 5, time: 5, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    expect(readOutcome(events, 'batch-real')).toBe('read')
  })

  it('isolates each batch to its own consuming turn across multi-turn logs', () => {
    const events: RawEvent[] = [
      { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
      { type: 'step/start', seq: 2, time: 2, data: { turn: 1 } },
      { ...batchMessage('batch-err'), seq: 3, time: 3 },
      { type: 'turn/end', seq: 4, time: 4, data: { turn: 1, reason: { kind: 'error' } } },
      { type: 'turn/start', seq: 5, time: 5, data: { turn: 2 } },
      { type: 'step/start', seq: 6, time: 6, data: { turn: 2 } },
      { ...batchMessage('batch-ok'), seq: 7, time: 7 },
      { type: 'turn/end', seq: 8, time: 8, data: { turn: 2, reason: { kind: 'completed' } } },
      { type: 'turn/start', seq: 9, time: 9, data: { turn: 3 } },
      { type: 'step/start', seq: 10, time: 10, data: { turn: 3 } },
      { type: 'turn/end', seq: 11, time: 11, data: { turn: 3, reason: { kind: 'aborted' } } },
    ]
    expect(readOutcome(events, 'batch-err')).toBe('unread-wake')
    expect(readOutcome(events, 'batch-ok')).toBe('read')
  })

  it('holds without waking when a turn aborts before user/message is written', () => {
    const events: RawEvent[] = [
      { type: 'turn/start', seq: 1, time: 10, data: { turn: 1 } },
      { type: 'turn/end', seq: 2, time: 20, data: { turn: 1, reason: { kind: 'aborted' } } },
    ]
    expect(readOutcome(events, 'batch-missing', 5)).toBe('unread-hold')
  })

  it('extracts batch refs from user and relay messages once', () => {
    const events = [batchMessage(), batchMessage(), {
      type: 'user/message', seq: 3, time: 3,
      data: { source: { kind: 'user', dshDot: { batch: { id: 'batch-2', refs: [{ kind: 'decision', key: 'c\u0000v\u0000s\u00001' }] } } } },
    }]
    expect(readBatches(events)).toEqual([
      { id: 'batch-1', refs },
      { id: 'batch-2', refs: [{ kind: 'decision', key: 'c\u0000v\u0000s\u00001' }] },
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
})
