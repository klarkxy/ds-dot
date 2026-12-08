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
