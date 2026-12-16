import { describe, expect, it } from 'vitest'
import type { RawEvent } from './chat.ts'
import { RunUsageModule, type RunUsageModuleDeps } from './service-run-usage.ts'
import type { RunRecord } from './work.ts'

function fakeTimer() {
  const pending: { at: number; fire: () => void }[] = []
  return {
    pending,
    set(fn: () => void, ms: number) { const h = { at: ms, fire: fn }; pending.push(h); return h },
    clear(h: unknown) { const i = pending.indexOf(h as never); if (i >= 0) pending.splice(i, 1) },
  }
}

function terminalRun(id: string, sessionId: string): RunRecord {
  return {
    id, changeId: 'ch-1', phase: 'completed', sessionId, usage: undefined,
    createdAt: 1000, updatedAt: 2000,
  } as unknown as RunRecord
}

function makeDeps(overrides: Partial<{
  runs: RunRecord[]
  events: RawEvent[]
  readEvents: (sessionId: string) => Promise<RawEvent[]>
  closing: boolean
  log: (message: string) => void
}>) {
  const usageWrites: unknown[] = []
  let changed = 0
  const timer = fakeTimer()
  const store = {
    workChanged() { changed += 1 },
    work: {
      revision: 1,
      listRuns: () => overrides.runs ?? [],
      run: (id: string) => (overrides.runs ?? []).find(r => r.id === id),
      recordRunUsage: async (id: string, usage: unknown, wallMs: number) => {
        usageWrites.push({ id, usage, wallMs })
        const run = (overrides.runs ?? []).find(r => r.id === id)
        if (run) (run as { usage?: unknown }).usage = usage
        return { ok: true }
      },
    },
  }
  const deps: RunUsageModuleDeps = {
    store: store as never,
    host: { readEvents: overrides.readEvents ?? (async () => overrides.events ?? []) } as never,
    timer,
    isClosing: () => overrides.closing ?? false,
    ...overrides.log ? { log: overrides.log } : {},
  }
  return { deps, timer, usageWrites, changed: () => changed }
}

const usageEvents: RawEvent[] = [
  { type: 'assistant/message', time: 1000, data: { usage: { inputTokens: 10, outputTokens: 5 } } } as unknown as RawEvent,
  { type: 'assistant/message', time: 1600, data: { usage: { inputTokens: 12, outputTokens: 6 } } } as unknown as RawEvent,
]

describe('RunUsageModule', () => {
  it('debounces scheduled captures through the timer', async () => {
    const run = terminalRun('run-1', 'sess-1')
    const { deps, timer, usageWrites } = makeDeps({ runs: [run], events: usageEvents })
    const module = new RunUsageModule(deps)
    module.scheduleRunUsage()
    module.scheduleRunUsage()
    expect(timer.pending).toHaveLength(1)
    expect(usageWrites).toHaveLength(0)
    timer.pending.splice(0).forEach(h => h.fire())
    await module.pass
    expect(usageWrites).toHaveLength(1)
  })

  it('records usage from session events for a terminal run', async () => {
    const run = terminalRun('run-1', 'sess-1')
    const { deps, usageWrites, changed } = makeDeps({ runs: [run], events: usageEvents })
    const module = new RunUsageModule(deps)
    expect(await module.captureRunUsageFor('run-1')).toBe(true)
    expect(usageWrites).toHaveLength(1)
    const write = usageWrites[0] as { usage: { input: number }; wallMs: number }
    expect(write.wallMs).toBe(600)
    await module.captureRunUsage()
    expect(changed()).toBe(0) // already recorded; nothing to capture
  })

  it('never reads or logs a terminal run whose session identity was rejected', async () => {
    const rejected = { ...terminalRun('run-1', 'sess-1'), creation: 'rejected' } as RunRecord
    const confirmed = { ...terminalRun('run-2', 'sess-2'), creation: 'confirmed' } as RunRecord
    let reads = 0
    const logs: string[] = []
    const { deps, usageWrites } = makeDeps({
      runs: [rejected, confirmed],
      readEvents: async () => { reads += 1; return usageEvents },
      log: message => logs.push(message),
    })
    const module = new RunUsageModule(deps)
    expect(await module.captureRunUsageFor('run-1')).toBe(false)
    expect(reads).toBe(0)
    await module.captureRunUsage()
    expect(reads).toBe(1)
    expect(usageWrites.map(row => (row as { id: string }).id)).toEqual(['run-2'])
    expect(logs).toEqual([])
  })

  it('a stopped module neither schedules nor captures', async () => {
    const run = terminalRun('run-1', 'sess-1')
    const { deps, timer, usageWrites } = makeDeps({ runs: [run], events: usageEvents })
    const module = new RunUsageModule(deps)
    module.setStopped(true)
    module.scheduleRunUsage()
    expect(timer.pending).toHaveLength(0)
    await module.captureRunUsage()
    expect(usageWrites).toHaveLength(0)
  })

  it('clears seen revision and pending timer on stop so post-reset work at the same revision still schedules', () => {
    const run = terminalRun('run-1', 'sess-1')
    const { deps, timer } = makeDeps({ runs: [run], events: usageEvents })
    const module = new RunUsageModule(deps)
    module.scheduleRunUsage()
    expect(timer.pending).toHaveLength(1)
    module.setStopped(true)
    expect(timer.pending).toHaveLength(0)
    module.setStopped(false)
    // After factory reset work.revision restarts and can match the pre-reset value (1).
    module.scheduleRunUsage()
    expect(timer.pending).toHaveLength(1)
  })

  it('aborts an in-flight capture cleanly when setStopped(true) runs mid-readEvents', async () => {
    const run = terminalRun('run-1', 'sess-1')
    let releaseRead: ((events: RawEvent[]) => void) | undefined
    let readCount = 0
    const { deps, usageWrites, changed } = makeDeps({
      runs: [run],
      readEvents: () => {
        readCount += 1
        if (readCount === 1) {
          return new Promise<RawEvent[]>(resolve => { releaseRead = resolve })
        }
        return Promise.resolve(usageEvents)
      },
    })
    const module = new RunUsageModule(deps)
    const inFlight = module.captureRunUsage()
    // Queue a follow-up while the first pass is in flight, then trigger factory-reset stop.
    void module.captureRunUsage()
    module.setStopped(true)
    releaseRead!(usageEvents)
    await inFlight

    expect(usageWrites).toHaveLength(0)
    expect(changed()).toBe(0)
    expect(readCount).toBe(1)

    // Re-enabling after reset must still capture run-1 (not poisoned in usageFailed).
    module.setStopped(false)
    await module.captureRunUsage()
    expect(usageWrites).toHaveLength(1)
    expect(changed()).toBe(1)
  })
})
