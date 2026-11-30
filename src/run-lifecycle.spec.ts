import { describe, expect, it, vi } from 'vitest'
import { RunLifecycleTracker, type LifecycleWatchdogObserver } from './run-lifecycle.ts'
import { SILENT_STALL_MS, WatchdogSignalDetector, unionWaitMs, type RunSignalContext } from './watchdog-signals.ts'
import type { RawEvent } from './chat.ts'

function ctx(overrides: Partial<RunSignalContext> = {}): RunSignalContext {
  return {
    runId: 'run-1', changeId: 'chg-1', inputRef: 'in-1', inputRevision: 1,
    sessionId: 'sess-1', phase: 'active', startedAt: 0,
    ...overrides,
  }
}

function ev(type: string, seq: number, time: number, data: unknown): RawEvent {
  return { type, seq, time, data } as RawEvent
}

function observerFor(detector: WatchdogSignalDetector, run: RunSignalContext, log: string[] = []): LifecycleWatchdogObserver {
  return {
    onSessionEvent(sessionId, event) {
      log.push(`event:${event.type}`)
      detector.observeEvent(run, event, event.time ?? 0)
    },
    onAgentStatus() {},
    observeRestoredEvent(sessionId, event) {
      log.push('restore')
      detector.observeEvent(run, event, event.time ?? 0)
    },
    noteRetryState(sessionId, status, at = 0) {
      log.push(`retry:${status?.kind ?? 'off'}`)
      detector.noteRetryState(run, status, at)
    },
    noteQuietWait(sessionId, active, at = 0) { detector.noteQuietWait(run, active, at) },
    noteSessionDisposed() {},
  }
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

describe('RunLifecycleTracker', () => {
  it('feeds RetryHealth before the watchdog observer for the same event', () => {
    const detector = new WatchdogSignalDetector()
    const run = ctx()
    const log: string[] = []
    const tracker = new RunLifecycleTracker()
    tracker.attachWatchdog(observerFor(detector, run, log))

    for (const event of retrySequence({ status: 429 })) tracker.observeSessionEvent(run.sessionId, event)
    expect(log).toEqual([
      'event:turn/start',
      'event:step/start',
      'retry:transient',
      'event:llm/retry',
    ])
    expect(detector.getState(run.runId, run.inputRevision)?.retryWaitOpenAt).toBeDefined()

    tracker.observeSessionEvent(run.sessionId, ev('llm/retry-started', 4, 2000, { retryId: 'r1', turn: 1, step: 1, retry: 1 }))
    expect(log.at(-2)).toBe('retry:transient')
    expect(log.at(-1)).toBe('event:llm/retry-started')
    expect(detector.getState(run.runId, run.inputRevision)?.retryWaitOpenAt).toBeUndefined()
  })

  it('keeps session event ingestion alive when the watchdog observer throws', () => {
    const detector = new WatchdogSignalDetector()
    const run = ctx()
    const observer = observerFor(detector, run)
    observer.onSessionEvent = () => { throw new Error('observer fault') }
    const tracker = new RunLifecycleTracker()
    tracker.attachWatchdog(observer)
    for (const event of retrySequence({ status: 429 })) {
      expect(() => tracker.observeSessionEvent(run.sessionId, event)).not.toThrow()
    }
    expect(tracker.retryStatus(run.sessionId)?.kind).toBe('transient')
  })

  it('restores the same stream idempotently without doubling detector counts or retry state', () => {
    const detector = new WatchdogSignalDetector()
    const run = ctx()
    const tracker = new RunLifecycleTracker()
    tracker.attachWatchdog(observerFor(detector, run))
    const events = [
      ...retrySequence({ status: 429 }),
      ev('tool/call', 4, 1200, { callId: 'c1', name: 'read_file', arguments: '{}' }),
    ]

    tracker.restoreSession(run.sessionId, 'running', events)
    const firstRetry = tracker.retryStatus(run.sessionId)
    const firstCount = detector.getState(run.runId, run.inputRevision)?.repeatToolCallCount
    tracker.restoreSession(run.sessionId, 'running', events)

    expect(tracker.retryStatus(run.sessionId)).toEqual(firstRetry)
    expect(detector.getState(run.runId, run.inputRevision)?.repeatToolCallCount).toBe(firstCount)
    expect(detector.getState(run.runId, run.inputRevision)?.repeatToolCallCount).toBe(1)
  })

  it('does not reopen a closed restored retry wait when the same stream is restored twice', () => {
    const detector = new WatchdogSignalDetector()
    const run = ctx()
    const tracker = new RunLifecycleTracker()
    tracker.attachWatchdog(observerFor(detector, run))
    const events = [
      ...retrySequence({ status: 429 }),
      ev('llm/retry-started', 4, 2000, { retryId: 'r1', turn: 1, step: 1, retry: 1 }),
    ]

    tracker.restoreSession(run.sessionId, 'running', events)
    const first = detector.getState(run.runId, run.inputRevision)
    expect(first?.retryWaitOpenAt).toBeUndefined()
    expect(first?.retryWaitIntervals).toHaveLength(1)
    tracker.restoreSession(run.sessionId, 'running', events)
    const second = detector.getState(run.runId, run.inputRevision)
    expect(second?.retryWaitOpenAt).toBeUndefined()
    expect(second?.retryWaitIntervals).toHaveLength(1)
  })

  it('clears an unfinished budget retry after an idle restore and suppresses budget-retry-stall', () => {
    const detector = new WatchdogSignalDetector()
    const run = ctx()
    const tracker = new RunLifecycleTracker()
    tracker.attachWatchdog(observerFor(detector, run))
    const events = retrySequence({ message: 'Budget has been exceeded' })
    tracker.restoreSession(run.sessionId, 'idle', events)
    expect(tracker.retryStatus(run.sessionId)).toBeUndefined()
    const state = detector.getState(run.runId, run.inputRevision)
    expect(state?.retryStatus).toBeUndefined()
    expect(state?.retryWaitOpenAt).toBeUndefined()
    const hits = detector.evaluatePatrol({ run, agentStatus: 'idle', now: 1000 + 24 * 60 * 60 * 1000 })
    expect(hits.some(hit => hit.signal === 'budget-retry-stall')).toBe(false)
  })

  it('uses each backoff start rather than the retry chain start for live and restored wait intervals', () => {
    const events = [
      ev('turn/start', 1, 0, { turn: 1 }),
      ev('step/start', 2, 0, { turn: 1, step: 1 }),
      ev('llm/retry', 3, 60_000, { retryId: 'r1', turn: 1, step: 1, provider: 'p', retry: 1, failure: { status: 429 } }),
      ev('llm/retry-started', 4, 120_000, { retryId: 'r1', turn: 1, step: 1, retry: 1 }),
      ev('llm/retry', 5, 300_000, { retryId: 'r1', turn: 1, step: 1, provider: 'p', retry: 2, failure: { status: 429 } }),
      ev('turn/end', 6, 360_000, { turn: 1 }),
    ]
    for (const mode of ['live', 'restore'] as const) {
      const detector = new WatchdogSignalDetector()
      const run = ctx()
      const tracker = new RunLifecycleTracker()
      tracker.attachWatchdog(observerFor(detector, run))
      if (mode === 'live') for (const event of events) tracker.observeSessionEvent(run.sessionId, event)
      else tracker.restoreSession(run.sessionId, 'running', events)
      const state = detector.getState(run.runId, run.inputRevision)
      expect(unionWaitMs(state?.retryWaitIntervals ?? [], 0, 360_000)).toBe(120_000)
    }
  })

  it('reconstructs separated restored backoff intervals before an unfinished second backoff', () => {
    const detector = new WatchdogSignalDetector()
    const run = ctx()
    const tracker = new RunLifecycleTracker()
    tracker.attachWatchdog(observerFor(detector, run))
    tracker.restoreSession(run.sessionId, 'running', [
      ev('turn/start', 1, 0, { turn: 1 }),
      ev('step/start', 2, 0, { turn: 1, step: 1 }),
      ev('llm/retry', 3, 60_000, { retryId: 'r1', turn: 1, step: 1, provider: 'p', retry: 1, failure: { status: 429 } }),
      ev('llm/retry-started', 4, 120_000, { retryId: 'r1', turn: 1, step: 1, retry: 1 }),
      ev('llm/retry', 5, 300_000, { retryId: 'r1', turn: 1, step: 1, provider: 'p', retry: 2, failure: { status: 429 } }),
    ])
    const state = detector.getState(run.runId, run.inputRevision)
    expect(state?.retryWaitIntervals).toEqual([{ start: 60_000, end: 120_000 }])
    expect(state?.retryWaitOpenAt).toBe(300_000)
  })

  it('wraps restored event replay in one watchdog restore scope', () => {
    const detector = new WatchdogSignalDetector()
    const run = ctx()
    const observer = observerFor(detector, run)
    const begin = vi.fn()
    const end = vi.fn()
    observer.beginRestoredEvents = begin
    observer.endRestoredEvents = end
    const tracker = new RunLifecycleTracker()
    tracker.attachWatchdog(observer)
    tracker.restoreSession(run.sessionId, 'running', [
      ...retrySequence({ status: 429 }),
      ev('tool/call', 4, 1200, { callId: 'c1', name: 'read_file', arguments: '{}' }),
    ])
    expect(begin).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledTimes(1)
  })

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

  it('does not open a retry wait for a non-retryable first failure, so silent-stall can still fire', () => {
    const detector = new WatchdogSignalDetector()
    const run = ctx()
    const tracker = new RunLifecycleTracker()
    tracker.attachWatchdog(observerFor(detector, run))
    for (const event of retrySequence({ status: 401, code: 'AUTH' })) tracker.observeSessionEvent(run.sessionId, event)

    const state = detector.getState(run.runId, run.inputRevision)
    expect(tracker.retryStatus(run.sessionId)).toBeUndefined()
    expect(state?.retryWaitOpenAt).toBeUndefined()
    const hits = detector.evaluatePatrol({ run, agentStatus: 'running', now: 1100 + SILENT_STALL_MS })
    expect(hits.some(hit => hit.signal === 'silent-stall')).toBe(true)
  })

  it('opens structured transient retry waits and closes them on retry-started, assistant message, or turn end', () => {
    for (const close of [
      ev('llm/retry-started', 4, 2000, { retryId: 'r1', turn: 1, step: 1, retry: 1 }),
      ev('assistant/message', 4, 2000, { turn: 1, step: 1, message: { source: { kind: 'model', provider: 'p' } } }),
      ev('turn/end', 4, 2000, { turn: 1 }),
    ]) {
      const detector = new WatchdogSignalDetector()
      const run = ctx()
      const tracker = new RunLifecycleTracker()
      tracker.attachWatchdog(observerFor(detector, run))
      for (const event of retrySequence({ status: 429 })) tracker.observeSessionEvent(run.sessionId, event)
      expect(detector.getState(run.runId, run.inputRevision)?.retryWaitOpenAt).toBeDefined()
      tracker.observeSessionEvent(run.sessionId, close)
      expect(detector.getState(run.runId, run.inputRevision)?.retryWaitOpenAt).toBeUndefined()
    }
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

})
