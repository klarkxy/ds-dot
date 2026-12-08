import { describe, expect, it, vi } from 'vitest'
import { RunLifecycleTracker } from './run-lifecycle.ts'
import type { RawEvent } from './chat.ts'

function ev(type: string, seq: number, time: number, data: unknown): RawEvent {
  return { type, seq, time, data } as RawEvent
}

function retrySequence(failure: unknown): RawEvent[] {
  return [
    ev('turn/start', 1, 1000, { turn: 1 }),
    ev('step/start', 2, 1000, { turn: 1, step: 1 }),
    ev('llm/retry', 3, 1100, { retryId: 'r1', turn: 1, step: 1, provider: 'p', retry: 1, failure }),
  ]
}

function fakeRunningTracker(now: () => number, runs = [{ runId: 'run-1', changeId: 'chg-1', sessionId: 'sess-1', startedAt: 0 }], running = true) {
  return new RunLifecycleTracker({
    now,
    activeRuns: () => runs,
    isSessionRunning: () => running,
    hasActiveSubagentTree: () => false,
    hasOpenPending: () => false,
    pendingWaitIntervals: () => [],
  })
}

function createJobsHarness(rows = new Map<string, { id: string; owner?: string; status: string }>()) {
  const listeners = new Set<(event: { type: string; job?: { id: string; owner?: string; status: string }; owner?: string }) => void>()
  const listCalls: Array<string | undefined> = []
  let subscribeCalls = 0
  const service = {
    events: {
      subscribe(_filter: unknown, listener: (event: { type: string; job?: { id: string; owner?: string; status: string }; owner?: string }) => void) {
        subscribeCalls += 1
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    list(caller?: string) {
      listCalls.push(caller)
      return [...rows.values()].filter(job => job.owner === undefined || job.owner === caller).map(job => ({ ...job }))
    },
  }
  return {
    service,
    rows,
    listCalls,
    get subscribeCalls() { return subscribeCalls },
    start(id: string, owner: string | undefined, status = 'running') {
      rows.set(id, { id, owner, status })
      this.emit({ type: 'registered', job: { id, owner, status } })
    },
    settle(id: string) {
      const job = rows.get(id)
      if (!job) return
      job.status = 'completed'
      this.emit({ type: 'settled', job: { ...job } })
    },
    remove(id: string) {
      const job = rows.get(id)
      if (!job) return
      rows.delete(id)
      this.emit({ type: 'removed', job: { ...job } })
    },
    emit(event: { type: string; job?: { id: string; owner?: string; status: string }; owner?: string }) {
      for (const listener of [...listeners]) listener(event)
    },
  }
}

describe('RunLifecycleTracker', () => {
  it('keeps one global jobs events subscription and forwards only lifecycle job events', () => {
    let subscribes = 0
    let listener: ((event: { type: string; job?: { owner?: string } }) => void) | undefined
    const jobs = {
      events: {
        subscribe(_filter: unknown, next: typeof listener) {
          subscribes += 1
          listener = next
          return () => {}
        },
      },
    }
    const activity = vi.fn()
    const seen = vi.fn()
    const tracker = new RunLifecycleTracker({
      getService: name => name === 'jobs' ? jobs : undefined,
      shouldHandleJobOwner: owner => owner === 'sess-1',
      onJobsActivity: activity,
    })
    tracker.onBackgroundJobsChange(seen)
    tracker.ensureBackgroundJobsSubscription()
    expect(subscribes).toBe(1)

    listener?.({ type: 'output', job: { owner: 'sess-1' } })
    expect(activity).toHaveBeenCalledTimes(1)
    expect(seen).not.toHaveBeenCalled()
    listener?.({ type: 'registered', job: { owner: 'other' } })
    expect(activity).toHaveBeenCalledTimes(1)
    expect(seen).not.toHaveBeenCalled()
    for (const type of ['registered', 'settled', 'removed']) listener?.({ type, job: { owner: 'sess-1' } })
    expect(activity).toHaveBeenCalledTimes(4)
    expect(seen).toHaveBeenCalledTimes(3)
  })

  it('restores the same stream idempotently without duplicating retry state', () => {
    const tracker = new RunLifecycleTracker()
    const events = retrySequence({ status: 429 })

    tracker.restoreSession('sess-1', 'running', events)
    const firstRetry = tracker.retryStatus('sess-1')
    tracker.restoreSession('sess-1', 'running', events)

    expect(firstRetry).toBeDefined()
    expect(tracker.retryStatus('sess-1')).toEqual(firstRetry)
  })

  it('clears an unfinished retry after an idle restore', () => {
    const tracker = new RunLifecycleTracker()
    tracker.restoreSession('sess-1', 'idle', retrySequence({ message: 'Budget has been exceeded' }))
    expect(tracker.retryStatus('sess-1')).toBeUndefined()
  })

  it('does not open retry health for a non-retryable first failure', () => {
    const run = { sessionId: 'sess-1' }
    const tracker = new RunLifecycleTracker()
    for (const event of retrySequence({ status: 401, code: 'AUTH' })) tracker.observeSessionEvent(run.sessionId, event)
    expect(tracker.retryStatus(run.sessionId)).toBeUndefined()
  })

  it('flags a running session after fifteen silent minutes and skips a session the host is not running', async () => {
    let now = 15 * 60_000
    const tracker = fakeRunningTracker(() => now, undefined, false)
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    const running = new RunLifecycleTracker({
      now: () => now,
      activeRuns: () => [{ runId: 'run-1', changeId: 'chg-1', sessionId: 'sess-1', startedAt: 0 }],
      isSessionRunning: () => true,
      hasActiveSubagentTree: () => false,
    })
    const candidates = await running.fakeRunningCandidates(now)
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({ runId: 'run-1', changeId: 'chg-1', sessionId: 'sess-1', lastActivityAt: 0, silentMinutes: 15, deductedWaitMinutes: 0, hasTimedOutOpenToolCall: false })
  })

  it('resets fake-running activity on new events and noteRunProgress but not duplicate sequence numbers', async () => {
    let now = 0
    const tracker = fakeRunningTracker(() => now)
    tracker.observeSessionEvent('sess-1', ev('assistant/message', 1, 0, { turn: 1, step: 1 }))
    tracker.observeSessionEvent('sess-1', ev('assistant/message', 1, 8 * 60_000, { turn: 1, step: 1 }))
    now = 15 * 60_000
    expect(await tracker.fakeRunningCandidates(now)).toHaveLength(1)
    tracker.observeSessionEvent('sess-1', ev('assistant/message', 2, now, { turn: 1, step: 1 }))
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    now += 10 * 60_000
    tracker.noteRunProgress('sess-1', now)
    now += 14 * 60_000 + 59_999
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    now += 1
    expect(await tracker.fakeRunningCandidates(now)).toHaveLength(1)
  })

  it('suppresses foreground tool calls for one hour then reports the timed-out open call', async () => {
    let now = 15 * 60_000
    const tracker = fakeRunningTracker(() => now)
    tracker.observeSessionEvent('sess-1', ev('tool/call', 1, 0, { callId: 'c1', name: 'write_file', arguments: '{}' }))
    expect(tracker.openToolCallCount('sess-1')).toBe(1)
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    now = 60 * 60_000
    const candidates = await tracker.fakeRunningCandidates(now)
    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.hasTimedOutOpenToolCall).toBe(true)

    tracker.observeSessionEvent('sess-1', ev('tool/result', 2, now, { message: { toolCallId: 'c1', content: [] } }))
    expect(tracker.openToolCallCount('sess-1')).toBe(0)
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
  })

  it('deducts retry, quiet, and pending wait intervals from the silent elapsed time', async () => {
    let now = 0
    const tracker = new RunLifecycleTracker({
      now: () => now,
      activeRuns: () => [{ runId: 'run-1', changeId: 'chg-1', sessionId: 'sess-1', startedAt: 0 }],
      isSessionRunning: () => true,
      hasActiveSubagentTree: () => false,
      hasOpenPending: () => false,
      pendingWaitIntervals: () => [{ start: 25 * 60_000, end: 30 * 60_000 }],
    })
    for (const event of retrySequence({ status: 429 })) tracker.observeSessionEvent('sess-1', event)
    now = 10 * 60_000
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    tracker.observeSessionEvent('sess-1', ev('llm/retry-started', 4, 10 * 60_000, { retryId: 'r1', turn: 1, step: 1, retry: 1 }))
    const quiet = tracker.beginQuietWait('sess-1', 10 * 60_000)
    tracker.endQuietWait('sess-1', quiet, 25 * 60_000)
    now = 40 * 60_000
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    now = 45 * 60_000
    const candidates = await tracker.fakeRunningCandidates(now)
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({ deductedWaitMs: 20 * 60_000, silentMs: 15 * 60_000 })
  })

  it('does not treat restored events as new activity', async () => {
    const now = 15 * 60_000
    const tracker = fakeRunningTracker(() => now)
    tracker.restoreSession('sess-1', 'running', [ev('assistant/message', 1, 14 * 60_000, { turn: 1, step: 1 })])
    expect(await tracker.fakeRunningCandidates(now)).toHaveLength(1)
    expect(tracker.lastActivityAt('sess-1')).toBeUndefined()
  })


  it('keeps fake-running quiet while job output continues and while a pending request is open', async () => {
    let now = 0
    let listener: ((event: { type: string; id?: string; owner?: string; job?: { id?: string; owner?: string; status?: string } }) => void) | undefined
    const jobs = { events: { subscribe(_f: unknown, next: typeof listener) { listener = next; return () => {} } }, list: () => [{ id: 'j1', owner: 'sess-1', status: 'running' }] }
    let pending = false
    const tracker = new RunLifecycleTracker({
      now: () => now,
      getService: name => name === 'jobs' ? jobs : undefined,
      shouldHandleJobOwner: owner => owner === 'sess-1',
      activeRuns: () => [{ runId: 'run-1', changeId: 'chg-1', sessionId: 'sess-1', startedAt: 0 }],
      isSessionRunning: () => true,
      hasActiveSubagentTree: () => false,
      hasOpenPending: () => pending,
    })
    tracker.ensureBackgroundJobsSubscription()
    now = 10 * 60_000
    listener?.({ type: 'registered', id: 'j1', owner: 'sess-1', job: { id: 'j1', owner: 'sess-1', status: 'running' } })
    now = 20 * 60_000
    listener?.({ type: 'output', id: 'j1', owner: 'sess-1' })
    now = 30 * 60_000
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    listener?.({ type: 'settled', id: 'j1', owner: 'sess-1', job: { id: 'j1', owner: 'sess-1', status: 'completed' } })
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    pending = true
    now += 15 * 60_000
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
  })


  it('treats an active subagent tree as legitimate work and reuses a fresh fallback job probe', async () => {
    let now = 15 * 60_000
    let lists = 0
    const jobs = { list: () => { lists += 1; return [] } }
    const tracker = new RunLifecycleTracker({
      now: () => now,
      getService: name => name === 'jobs' ? jobs : undefined,
      activeRuns: () => [{ runId: 'run-1', changeId: 'chg-1', sessionId: 'sess-1', startedAt: 0 }],
      isSessionRunning: () => true,
      hasActiveSubagentTree: () => true,
    })
    expect(tracker.nextFakeRunningDueAt(now)).toBeUndefined()
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    expect(lists).toBe(1)
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    expect(lists).toBe(1)
  })


  it('computes the next fake-running due time from silence, closed waits, and tool grace', () => {
    let now = 0
    let pending = false
    const tracker = new RunLifecycleTracker({
      now: () => now,
      activeRuns: () => [{ runId: 'run-1', changeId: 'chg-1', sessionId: 'sess-1', startedAt: 0 }],
      isSessionRunning: () => true,
      hasActiveSubagentTree: () => false,
      hasOpenPending: () => pending,
      pendingWaitIntervals: () => [],
    })
    expect(tracker.nextFakeRunningDueAt(now)).toBe(15 * 60_000)
    const quiet = tracker.beginQuietWait('sess-1', 2 * 60_000)
    tracker.endQuietWait('sess-1', quiet, 7 * 60_000)
    now = 10 * 60_000
    expect(tracker.nextFakeRunningDueAt(now)).toBe(20 * 60_000)

    pending = true
    expect(tracker.nextFakeRunningDueAt(now)).toBeUndefined()
    pending = false

    tracker.observeSessionEvent('sess-1', ev('tool/call', 1, 10 * 60_000, { callId: 'c1', name: 'write_file', arguments: '{}' }))
    expect(tracker.nextFakeRunningDueAt(now)).toBe(70 * 60_000)
  })

  it('expires fallback job probes after sixty seconds when the jobs subscription is unavailable', async () => {
    let now = 15 * 60_000
    let live = true
    let lists = 0
    const jobs = { list: () => { lists += 1; return live ? [{ id: 'j1', owner: 'sess-1', status: 'running' }] : [] } }
    const tracker = new RunLifecycleTracker({
      now: () => now,
      getService: name => name === 'jobs' ? jobs : undefined,
      activeRuns: () => [{ runId: 'run-1', changeId: 'chg-1', sessionId: 'sess-1', startedAt: 0 }],
      isSessionRunning: () => true,
      hasActiveSubagentTree: () => false,
    })
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    expect(lists).toBe(1)
    expect(tracker.nextFakeRunningDueAt(now)).toBe(now + 60_000)
    expect(lists).toBe(1)

    live = false
    now += 30_000
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    expect(lists).toBe(1)

    now += 31_000
    expect(await tracker.fakeRunningCandidates(now)).toHaveLength(1)
    expect(lists).toBe(2)
  })


  it('omits already reported runs from due calculation until new activity arrives', () => {
    let now = 0
    const tracker = fakeRunningTracker(() => now)
    expect(tracker.nextFakeRunningDueAt(now, new Map([['run-1', 0]]))).toBeUndefined()
    tracker.noteRunProgress('sess-1', 60_000)
    now = 60_000
    expect(tracker.nextFakeRunningDueAt(now, new Map([['run-1', 0]]))).toBe(16 * 60_000)
  })


  it('uses a fresh active subagent probe as the next conservative fake-running recheck', async () => {
    let now = 15 * 60_000
    const tracker = new RunLifecycleTracker({
      now: () => now,
      activeRuns: () => [{ runId: 'run-1', changeId: 'chg-1', sessionId: 'sess-1', startedAt: 0 }],
      isSessionRunning: () => true,
      getService: () => ({ listDescendants: async () => [{ kind: 'child', id: 'child-1', activity: 'running', parentId: 'sess-1', depth: 1 }] }),
    })
    expect(await tracker.fakeRunningCandidates(now)).toEqual([])
    expect(tracker.nextFakeRunningDueAt(now)).toBe(16 * 60_000)
  })


  it('reuses the tracker jobs subscription across concurrent settled waits', async () => {
    const h = createJobsHarness()
    h.start('j1', 'sess-1')
    h.start('j2', 'sess-2')
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? h.service : undefined })

    const waits = [
      tracker.waitForJobsSettled('sess-1', new AbortController().signal),
      tracker.waitForJobsSettled('sess-1', new AbortController().signal),
      tracker.waitForJobsSettled('sess-2', new AbortController().signal),
    ]
    expect(h.subscribeCalls).toBe(1)
    tracker.dispose()
    expect(await Promise.all(waits)).toEqual(['aborted', 'aborted', 'aborted'])
  })

  it('resolves waited only after the last owned non-except job settles', async () => {
    const h = createJobsHarness()
    h.start('j1', 'sess-1')
    h.start('j-except', 'sess-1')
    h.start('j-other', 'sess-2')
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? h.service : undefined })
    const wait = tracker.waitForJobsSettled('sess-1', new AbortController().signal, new Set(['j-except']))
    let resolved = false
    void wait.then(() => { resolved = true })

    h.settle('j-other')
    await Promise.resolve()
    expect(resolved).toBe(false)
    h.settle('j1')
    expect(await wait).toBe('waited')
  })

  it('removes an aborted jobs-settled waiter before later events', async () => {
    const h = createJobsHarness()
    h.start('j1', 'sess-1')
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? h.service : undefined })
    const control = new AbortController()
    const wait = tracker.waitForJobsSettled('sess-1', control.signal)
    control.abort()
    expect(await wait).toBe('aborted')

    h.listCalls.length = 0
    h.settle('j1')
    expect(h.listCalls).toEqual([])
  })

  it('aborts pending jobs-settled waiters on dispose', async () => {
    const h = createJobsHarness()
    h.start('j1', 'sess-1')
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? h.service : undefined })
    const wait = tracker.waitForJobsSettled('sess-1', new AbortController().signal)
    tracker.dispose()
    expect(await wait).toBe('aborted')
  })

  it('keeps a jobs-settled waiter working after the jobs service is swapped and resubscribed', async () => {
    const shared = new Map<string, { id: string; owner?: string; status: string }>()
    const first = createJobsHarness(shared)
    const second = createJobsHarness(shared)
    let current = first
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? current.service : undefined })
    first.start('j1', 'sess-1')
    const wait = tracker.waitForJobsSettled('sess-1', new AbortController().signal)
    expect(first.subscribeCalls).toBe(1)

    current = second
    tracker.ensureBackgroundJobsSubscription()
    expect(second.subscribeCalls).toBe(1)
    second.settle('j1')
    expect(await wait).toBe('waited')
  })

  it('reports degraded without events.subscribe and empty without a jobs service or live jobs', async () => {
    const missing = new RunLifecycleTracker({ getService: () => undefined })
    expect(await missing.waitForJobsSettled('sess-1', new AbortController().signal)).toBe('empty')

    const idleJobs = createJobsHarness()
    const idleTracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? idleJobs.service : undefined })
    expect(await idleTracker.waitForJobsSettled('sess-1', new AbortController().signal)).toBe('empty')
    expect(idleJobs.subscribeCalls).toBe(0)

    const noEvents = { list: () => [{ id: 'j1', owner: 'sess-1', status: 'running' }] }
    const degraded = new RunLifecycleTracker({ getService: name => name === 'jobs' ? noEvents : undefined })
    expect(await degraded.waitForJobsSettled('sess-1', new AbortController().signal)).toBe('degraded')
  })

  it('resolves waiters even when the lifecycle owner filter rejects the event owner', async () => {
    const h = createJobsHarness()
    h.start('j1', 'sess-1')
    const tracker = new RunLifecycleTracker({
      getService: name => name === 'jobs' ? h.service : undefined,
      shouldHandleJobOwner: () => false,
    })
    const wait = tracker.waitForJobsSettled('sess-1', new AbortController().signal)
    h.settle('j1')
    expect(await wait).toBe('waited')
  })

  it('settles a waiter when a swap recheck finds an empty new jobs registry', async () => {
    const first = createJobsHarness()
    const second = createJobsHarness()
    let current: unknown = first.service
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? current : undefined })
    first.start('j1', 'sess-1')
    const wait = tracker.waitForJobsSettled('sess-1', new AbortController().signal)

    current = second.service
    tracker.ensureBackgroundJobsSubscription()

    expect(second.subscribeCalls).toBe(1)
    expect(await wait).toBe('waited')
  })

  it('settles a waiter when its job ended in the gap before a service swap finished', async () => {
    const shared = new Map<string, { id: string; owner?: string; status: string }>()
    const first = createJobsHarness(shared)
    const second = createJobsHarness(shared)
    let current: unknown = first.service
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? current : undefined })
    first.start('j1', 'sess-1')
    const wait = tracker.waitForJobsSettled('sess-1', new AbortController().signal)

    shared.get('j1')!.status = 'completed'
    current = second.service
    tracker.ensureBackgroundJobsSubscription()

    expect(await wait).toBe('waited')
  })

  it('degrades a pending waiter when the jobs service is removed', async () => {
    const first = createJobsHarness()
    let current: unknown = first.service
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? current : undefined })
    first.start('j1', 'sess-1')
    const wait = tracker.waitForJobsSettled('sess-1', new AbortController().signal)

    current = undefined
    tracker.ensureBackgroundJobsSubscription()

    expect(await wait).toBe('degraded')
  })

  it('degrades pending waiters when the replacement jobs service cannot publish events', async () => {
    const first = createJobsHarness()
    let current: unknown = first.service
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? current : undefined })
    first.start('j1', 'sess-1')
    const wait = tracker.waitForJobsSettled('sess-1', new AbortController().signal)

    current = { list: (caller?: string) => first.service.list(caller) }
    tracker.ensureBackgroundJobsSubscription()

    expect(await wait).toBe('degraded')
  })

  it('degrades a waiter instead of reporting waited when reading jobs for a settled event throws', async () => {
    const h = createJobsHarness()
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? h.service : undefined })
    h.start('j1', 'sess-1')
    const wait = tracker.waitForJobsSettled('sess-1', new AbortController().signal)
    h.service.list = () => { throw new Error('registry offline') }

    h.settle('j1')

    expect(await wait).toBe('degraded')
  })

  it('returns aborted for a jobs-settled wait while the service is closing', async () => {
    const h = createJobsHarness()
    h.start('j1', 'sess-1')
    const tracker = new RunLifecycleTracker({
      getService: name => name === 'jobs' ? h.service : undefined,
      isClosing: () => true,
    })

    expect(await tracker.waitForJobsSettled('sess-1', new AbortController().signal)).toBe('aborted')
    expect(h.subscribeCalls).toBe(0)
  })

  it('removeSession aborts only waiters for that session', async () => {
    const h = createJobsHarness()
    h.start('j1', 'sess-1')
    h.start('j2', 'sess-2')
    const tracker = new RunLifecycleTracker({ getService: name => name === 'jobs' ? h.service : undefined })
    const first = tracker.waitForJobsSettled('sess-1', new AbortController().signal)
    const second = tracker.waitForJobsSettled('sess-2', new AbortController().signal)

    tracker.removeSession('sess-1')

    expect(await first).toBe('aborted')
    h.settle('j2')
    expect(await second).toBe('waited')
  })

})
