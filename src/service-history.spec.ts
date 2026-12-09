import { describe, expect, it } from 'vitest'
import type { RawEvent } from './chat.ts'
import { HistoryModule, type HistoryModuleDeps } from './service-history.ts'

function humanEvent(seq: number, text: string, time = 1000 + seq): RawEvent {
  return { type: 'user/message', seq, time, data: { source: { kind: 'user' }, content: text } } as unknown as RawEvent
}

function dotEvent(seq: number, text: string, time = 1000 + seq): RawEvent {
  return { type: 'assistant/message', seq, time, data: { message: { content: text } } } as unknown as RawEvent
}

function makeDeps(eventsBySession: Record<string, RawEvent[]>, own?: string): HistoryModuleDeps {
  return {
    store: {
      dotSessionId: own,
      pastSegments: [],
      list: () => Object.keys(eventsBySession)
        .filter(id => id !== own)
        .map(sessionId => ({ sessionId, title: `t-${sessionId}`, status: 'idle', updatedAt: 2000 })),
    } as never,
    host: { readEvents: async (sessionId: string) => eventsBySession[sessionId] ?? [] } as never,
  }
}

describe('HistoryModule', () => {
  it('search finds literal terms in a task session and reports anchors', async () => {
    const module = new HistoryModule(makeDeps({
      'sess-task': [humanEvent(1, 'please investigate the flamingo regression'), dotEvent(2, 'the flamingo fix is in')],
    }))
    const out = await module.searchHistory({ query: 'flamingo' })
    expect(out).toContain('sess-task')
    expect(out.toLowerCase()).toContain('flamingo')
  })

  it('read returns verbatim rows for dot own current session', async () => {
    const module = new HistoryModule(makeDeps({
      'sess-dot': [humanEvent(1, 'hello there'), dotEvent(2, 'hi human')],
    }, 'sess-dot'))
    const out = await module.readHistory({ sessionId: 'sess-dot' })
    expect(out).toContain('hello there')
    expect(out).toContain('hi human')
    const missing = await module.readHistory({ sessionId: 'nope' })
    expect(missing).toContain('Session not on your ledger')
  })
})
