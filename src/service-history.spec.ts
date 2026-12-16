import { describe, expect, it } from 'vitest'
import type { RawEvent } from './chat.ts'
import { SEARCH_TIME_BUDGET_MS } from './history.ts'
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

  it('uses cached rows for a past segment in both search and read', async () => {
    let reads = 0
    const deps = {
      store: {
        dotSessionId: undefined,
        pastSegments: [{ sessionId: 'past', startedAt: 1, endedAt: 100 }],
        list: () => [],
      } as never,
      host: { readEvents: async () => { reads++; return [humanEvent(1, 'remember the flamingo')] } } as never,
    } satisfies HistoryModuleDeps
    const module = new HistoryModule(deps)
    await module.searchHistory({ query: 'flamingo' })
    await module.searchHistory({ query: 'flamingo' })
    await module.readHistory({ sessionId: 'past' })
    expect(reads).toBe(1)
  })

  it('re-reads a task when updatedAt changes and never caches a running task', async () => {
    let reads = 0
    const task = { sessionId: 'task', title: 't', status: 'idle', updatedAt: 2000 }
    const deps = {
      store: { dotSessionId: undefined, pastSegments: [], list: () => [task] } as never,
      host: { readEvents: async () => { reads++; return [humanEvent(1, 'task flamingo')] } } as never,
    } satisfies HistoryModuleDeps
    const module = new HistoryModule(deps)
    await module.searchHistory({ query: 'flamingo' })
    expect(reads).toBe(1)
    task.updatedAt = 3000
    await module.searchHistory({ query: 'flamingo' })
    expect(reads).toBe(2)
    task.status = 'running'
    await module.searchHistory({ query: 'flamingo' })
    await module.searchHistory({ query: 'flamingo' })
    expect(reads).toBe(4)
  })

  it('always re-reads the current dot session', async () => {
    let reads = 0
    const deps = {
      store: { dotSessionId: 'dot', pastSegments: [], list: () => [] } as never,
      host: { readEvents: async () => { reads++; return [humanEvent(1, 'live flamingo')] } } as never,
    } satisfies HistoryModuleDeps
    const module = new HistoryModule(deps)
    await module.searchHistory({ query: 'flamingo' })
    await module.searchHistory({ query: 'flamingo' })
    await module.readHistory({ sessionId: 'dot' })
    expect(reads).toBe(3)
  })

  it('stops at the search time budget and a repeated search continues from cached sessions', async () => {
    let nowValue = 0
    let reads = 0
    const tasks = Array.from({ length: 10 }, (_, index) => ({ sessionId: `sess-${index}`, title: `t${index}`, status: 'idle', updatedAt: 2000 - index }))
    const deps = {
      store: { dotSessionId: undefined, pastSegments: [], list: () => tasks } as never,
      host: {
        readEvents: async (sessionId: string) => {
          reads++
          nowValue = SEARCH_TIME_BUDGET_MS
          return [humanEvent(1, sessionId === 'sess-9' ? 'late flamingo' : 'no match')]
        },
      } as never,
      now: () => nowValue,
    } satisfies HistoryModuleDeps
    const module = new HistoryModule(deps)
    const stopped = await module.searchHistory({ query: 'flamingo' })
    expect(reads).toBe(8)
    expect(stopped).toContain('8 session(s) searched, 2 older one(s) left out')
    expect(stopped).toContain('Search time budget reached; repeat the same search to continue past already-read sessions (they are cached), or narrow with since, scope or session_id.')
    nowValue = 0
    const continued = await module.searchHistory({ query: 'flamingo' })
    expect(reads).toBe(10)
    expect(continued).toContain('sess-9')
    expect(continued).not.toContain('Search time budget reached')
  })
})
