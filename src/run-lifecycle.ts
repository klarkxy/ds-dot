import type { RawEvent } from './chat.ts'
import { activeSubagentTree, QuietWaitTracker, runningJobs, subscribeJobsEvents, type BackgroundJobView, type JobsEndOutcome, type ServiceGetter } from './background.ts'
import { RetryHealth, type RetryStatus } from './retry-health.ts'

const FAKE_RUNNING_MS = 15 * 60_000
const FAKE_RUNNING_TOOL_GRACE_MS = 60 * 60_000
const FAKE_RUNNING_JOB_CACHE_MS = 60_000
interface FakeRunningRunInput {
  readonly runId: string
  readonly changeId: string
  readonly sessionId: string
  readonly startedAt: number
}

export interface FakeRunningCandidate {
  readonly runId: string
  readonly changeId: string
  readonly sessionId: string
  readonly lastActivityAt: number
  readonly silentMs: number
  readonly silentMinutes: number
  readonly deductedWaitMs: number
  readonly deductedWaitMinutes: number
  readonly hasTimedOutOpenToolCall: boolean
}

interface WaitIntervalLike {
  readonly start: number
  readonly end: number
}
interface SessionActivity {
  seq: number
  lastActivityAt?: number
  readonly openToolCalls: Map<string, { readonly startedAt: number }>
  readonly jobs: Map<string, string>
  jobsProbedAt?: number
  jobsProbeSubscribed?: boolean
  subagentsActive?: boolean
  subagentsProbedAt?: number
}

interface JobsSettledWaiter {
  readonly except?: ReadonlySet<string>
  readonly done: (result: JobsEndOutcome) => void
}
function eventSeq(event: RawEvent): number | undefined {
  return typeof event.seq === 'number' && Number.isInteger(event.seq) && event.seq >= 0 ? event.seq : undefined
}
function eventTime(event: RawEvent, fallback: number): number {
  return typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : fallback
}
function toolCallId(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined
  const row = data as { callId?: unknown; message?: unknown }
  if (typeof row.callId === 'string' && row.callId) return row.callId
  const message = row.message && typeof row.message === 'object' ? row.message as { toolCallId?: unknown } : undefined
  return typeof message?.toolCallId === 'string' && message.toolCallId ? message.toolCallId : undefined
}
function unionMs(intervals: readonly WaitIntervalLike[], since: number, now: number): number {
  const clipped = intervals.map(row => ({ start: Math.max(row.start, since), end: Math.min(row.end, now) })).filter(row => row.end > row.start).sort((a, b) => a.start - b.start || a.end - b.end)
  let total = 0, curStart: number | undefined, curEnd = 0
  for (const row of clipped) {
    if (curStart === undefined || row.start > curEnd) {
      if (curStart !== undefined) total += curEnd - curStart
      curStart = row.start; curEnd = row.end
    } else if (row.end > curEnd) curEnd = row.end
  }
  if (curStart !== undefined) total += curEnd - curStart
  return total
}

function probeSubagents(get: ServiceGetter | undefined, sessionId: string): boolean | Promise<boolean> {
  let subagents: unknown
  try { subagents = get?.('subagents') } catch { subagents = undefined }
  if (!subagents || typeof subagents !== 'object' || typeof (subagents as { listDescendants?: unknown }).listDescendants !== 'function') return false
  return activeSubagentTree(get, sessionId)
}

interface RunLifecycleTrackerOptions {
  readonly getService?: ServiceGetter
  readonly isClosing?: () => boolean
  /** Whether a jobs event owner belongs to a live WorkBook run. */
  readonly shouldHandleJobOwner?: (owner: string) => boolean
  /** Hook for the service-level consequence of a relevant jobs event. */
  readonly onJobsActivity?: () => void
  readonly activeRuns?: () => readonly FakeRunningRunInput[]
  readonly isSessionRunning?: (sessionId: string) => boolean
  readonly pendingWaitIntervals?: (sessionId: string, now: number) => readonly WaitIntervalLike[]
  readonly hasOpenPending?: (sessionId: string) => boolean
  readonly hasActiveSubagentTree?: (sessionId: string) => boolean | Promise<boolean>
  readonly now?: () => number
}

/**
 * Single ingress for run-lifecycle facts. Retry wait windows are opened only
 * from RetryHealth's structured active state, never from raw `llm/retry`
 * events.
 */
export class RunLifecycleTracker {
  private readonly retryHealth = new RetryHealth()
  private readonly quietWaits = new QuietWaitTracker()

  private readonly listeners = new Set<() => void>()
  private readonly retryListeners = new Set<() => void>()
  private readonly backgroundJobsListeners = new Set<() => void>()
  private readonly activity = new Map<string, SessionActivity>()
  private backgroundJobsUnsub?: () => void
  private backgroundJobsSubscribedTo?: unknown
  private readonly jobsSettledWaiters = new Map<string, Set<JobsSettledWaiter>>()

  constructor(private readonly options: RunLifecycleTrackerOptions = {}) {
    this.retryHealth.onChange(() => {
      for (const listener of [...this.retryListeners]) {
        try { listener() } catch { /* observer only */ }
      }
      this.emitChange()
    })
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  onRetryChange(listener: () => void): () => void {
    this.retryListeners.add(listener)
    return () => { this.retryListeners.delete(listener) }
  }

  observeSessionEvent(sessionId: string, event: RawEvent): void {
    this.retryHealth.observe(sessionId, event)
    this.observeLiveActivity(sessionId, event)
  }

  restoreSession(sessionId: string, status: 'idle' | 'running', events: readonly RawEvent[]): void {
    this.retryHealth.restore(sessionId, events)
    if (status === 'idle') this.retryHealth.clear(sessionId)
    for (const event of events) this.observeRestoredActivity(sessionId, event)
  }

  clearRetry(sessionId: string): void {
    this.retryHealth.clear(sessionId)
  }

  removeSession(sessionId: string, now = this.now()): void {
    this.abortJobsSettledWaiters(sessionId)
    this.retryHealth.remove(sessionId)
    this.quietWaits.remove(sessionId, now)
    this.activity.delete(sessionId)
    this.emitChange()
  }

  clearAll(now = this.now()): void {
    this.abortJobsSettledWaiters()
    this.retryHealth.clearAll()
    this.quietWaits.clearAll(now)
    this.activity.clear()
    this.emitChange()
  }

  retryStatus(sessionId: string): RetryStatus | undefined {
    return this.retryHealth.get(sessionId)
  }

  listRetryStatus(): readonly RetryStatus[] {
    return this.retryHealth.list()
  }

  retryAccumulatedWaitMs(sessionId: string, now?: number): number {
    return this.retryHealth.accumulatedWaitMs(sessionId, now)
  }

  retryingSessionIds(): ReadonlySet<string> {
    return new Set(this.retryHealth.list().map(row => row.sessionId))
  }

  hasQuietWait(sessionId: string): boolean {
    return this.quietWaits.has(sessionId)
  }

  activeQuietWaitSessionIds(): readonly string[] {
    return this.quietWaits.activeSessionIds()
  }

  quietWaitMs(sessionId: string, now = this.now()): number {
    return this.quietWaits.quietWaitMs(sessionId, now)
  }

  beginQuietWait(sessionId: string, now = this.now()): AbortController {
    const controller = this.quietWaits.begin(sessionId, now)
    this.emitChange()
    return controller
  }

  endQuietWait(sessionId: string, controller: AbortController, now = this.now()): void {
    this.quietWaits.end(sessionId, controller, now)
    this.emitChange()
  }

  abortQuietWait(sessionId: string, now = this.now(), reason?: string, clearAbandoned = false): boolean {
    const aborted = this.quietWaits.abort(sessionId, now, reason)
    if (clearAbandoned) this.quietWaits.clearAbandoned(sessionId)
    if (aborted) this.emitChange()
    return aborted
  }

  abortAllQuietWaits(now = this.now(), reason?: string): void {
    for (const sessionId of this.quietWaits.activeSessionIds()) {
      this.abortQuietWait(sessionId, now, reason)
    }
  }

  markQuietWaitAbandoned(sessionId: string): void {
    this.quietWaits.markAbandoned(sessionId)
  }

  clearQuietWaitAbandoned(sessionId: string): void {
    this.quietWaits.clearAbandoned(sessionId)
  }

  isQuietWaitAbandoned(sessionId: string): boolean {
    return this.quietWaits.isAbandoned(sessionId)
  }

  onBackgroundJobsChange(listener: () => void): () => void {
    this.backgroundJobsListeners.add(listener)
    this.ensureBackgroundJobsSubscription()
    return () => { this.backgroundJobsListeners.delete(listener) }
  }

  ensureBackgroundJobsSubscription(): void {
    if (this.options.isClosing?.()) return
    let jobsObj: unknown
    try { jobsObj = this.options.getService?.('jobs') } catch { jobsObj = undefined }
    if (jobsObj === this.backgroundJobsSubscribedTo && this.backgroundJobsUnsub !== undefined) return
    try { this.backgroundJobsUnsub?.() } catch { /* best effort */ }
    this.backgroundJobsUnsub = undefined
    this.backgroundJobsSubscribedTo = jobsObj
    if (jobsObj && typeof jobsObj === 'object') {
      this.backgroundJobsUnsub = subscribeJobsEvents(this.options.getService, { owners: 'all' }, event => {
        if (this.options.isClosing?.()) return
        if (!event || (event.type !== 'registered' && event.type !== 'settled' && event.type !== 'removed' && event.type !== 'output')) return
        const owner = event.job?.owner ?? event.owner
        if ((event.type === 'settled' || event.type === 'removed') && typeof owner === 'string') this.checkJobsSettledWaiters(owner)
        if (typeof owner !== 'string' || this.options.shouldHandleJobOwner?.(owner) !== true) return
        this.observeJobActivity(owner, event)
        this.options.onJobsActivity?.()
        if (event.type !== 'output') {
          for (const listener of [...this.backgroundJobsListeners]) {
            try { listener() } catch { /* observer only */ }
          }
        }
      })
    }
    if (this.backgroundJobsUnsub === undefined) {
      this.resolveJobsSettledWaiters('degraded')
      return
    }
    for (const owner of [...this.jobsSettledWaiters.keys()]) this.checkJobsSettledWaiters(owner)
  }

  waitForJobsSettled(sessionId: string, signal: AbortSignal, except?: ReadonlySet<string>): Promise<JobsEndOutcome> {
    if (signal.aborted || this.options.isClosing?.()) return Promise.resolve('aborted')
    let jobsObj: unknown
    try { jobsObj = this.options.getService?.('jobs') } catch { jobsObj = undefined }
    if (!jobsObj || typeof jobsObj !== 'object') return Promise.resolve('empty')
    const initialLive = this.confirmedOwnedLiveJobs(sessionId, except)
    if (initialLive === undefined) return Promise.resolve('degraded')
    if (initialLive.length === 0) return Promise.resolve('empty')

    this.ensureBackgroundJobsSubscription()
    if (this.backgroundJobsUnsub === undefined) return Promise.resolve('degraded')

    return new Promise<JobsEndOutcome>(resolve => {
      let settled = false
      const waiter = {
        except,
        done: (result: JobsEndOutcome) => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onAbort)
          const waiters = this.jobsSettledWaiters.get(sessionId)
          if (waiters) {
            waiters.delete(waiter)
            if (waiters.size === 0) this.jobsSettledWaiters.delete(sessionId)
          }
          resolve(result)
        },
      } satisfies JobsSettledWaiter
      const onAbort = () => waiter.done('aborted')
      signal.addEventListener('abort', onAbort, { once: true })
      const waiters = this.jobsSettledWaiters.get(sessionId) ?? new Set<JobsSettledWaiter>()
      waiters.add(waiter)
      this.jobsSettledWaiters.set(sessionId, waiters)
      const live = this.confirmedOwnedLiveJobs(sessionId, except)
      if (live === undefined) waiter.done('degraded')
      else if (live.length === 0) waiter.done('waited')
    })
  }

  noteRunProgress(sessionId: string, at = this.now()): void {
    const state = this.activityState(sessionId)
    state.lastActivityAt = Math.max(state.lastActivityAt ?? 0, at)
    this.emitChange()
  }

  lastActivityAt(sessionId: string): number | undefined {
    return this.activity.get(sessionId)?.lastActivityAt
  }

  openToolCallCount(sessionId: string): number {
    return this.activity.get(sessionId)?.openToolCalls.size ?? 0
  }

  fakeRunningCandidates(now = this.now()): readonly FakeRunningCandidate[] | Promise<readonly FakeRunningCandidate[]> {
    const runs = this.options.activeRuns?.() ?? []
    const out: FakeRunningCandidate[] = []
    const scan = (index: number): readonly FakeRunningCandidate[] | Promise<readonly FakeRunningCandidate[]> => {
      if (index >= runs.length) return out
      const run = runs[index]!
      const next = () => scan(index + 1)
      const sessionId = run.sessionId
      if (this.options.isSessionRunning?.(sessionId) !== true) return next()
      const activity = this.activityState(sessionId)
      let oldestTool: number | undefined
      for (const call of activity.openToolCalls.values()) oldestTool = oldestTool === undefined ? call.startedAt : Math.min(oldestTool, call.startedAt)
      const timedOutTool = oldestTool !== undefined && now - oldestTool >= FAKE_RUNNING_TOOL_GRACE_MS
      if (oldestTool !== undefined && !timedOutTool) return next()

      this.refreshJobs(sessionId, activity, now)
      if (this.hasRunningJob(activity)) return next()

      const finish = (activeSubagents: boolean) => {
        activity.subagentsActive = activeSubagents
        activity.subagentsProbedAt = now
        if (activeSubagents) return next()
        if (this.retryHealth.waitStartedAt(sessionId) !== undefined) return next()
        if (this.quietWaits.has(sessionId)) return next()
        if (this.options.hasOpenPending?.(sessionId) === true) return next()

        const lastActivityAt = Math.max(run.startedAt, activity.lastActivityAt ?? 0)
        const intervals: WaitIntervalLike[] = [
          ...this.retryHealth.waitIntervals(sessionId, now),
          ...this.quietWaits.waitIntervals(sessionId, now),
          ...(this.options.pendingWaitIntervals?.(sessionId, now) ?? []),
        ]
        const deductedWaitMs = unionMs(intervals, lastActivityAt, now)
        const silentMs = Math.max(0, now - lastActivityAt - deductedWaitMs)
        if (silentMs >= FAKE_RUNNING_MS) {
          out.push({
            runId: run.runId, changeId: run.changeId, sessionId, lastActivityAt,
            silentMs, silentMinutes: Math.floor(silentMs / 60_000),
            deductedWaitMs, deductedWaitMinutes: Math.floor(deductedWaitMs / 60_000),
            hasTimedOutOpenToolCall: timedOutTool,
          })
        }
        return next()
      }
      const probe = this.options.hasActiveSubagentTree ? this.options.hasActiveSubagentTree(sessionId) : probeSubagents(this.options.getService, sessionId)
      if (typeof (probe as Promise<boolean>).then === 'function') return (probe as Promise<boolean>).then(finish)
      return finish(probe as boolean)
    }
    return scan(0)
  }

  /** Earliest time at which an active run can become fake-running if nothing else happens. */
  nextFakeRunningDueAt(now = this.now(), reported?: ReadonlyMap<string, number>): number | undefined {
    let best: number | undefined
    for (const run of this.options.activeRuns?.() ?? []) {
      const sessionId = run.sessionId
      if (this.options.isSessionRunning?.(sessionId) !== true) continue
      const subagents = this.options.hasActiveSubagentTree?.(sessionId)
      if (subagents === true) continue
      const activity = this.activityState(sessionId)
      const lastActivityAt = Math.max(run.startedAt, activity.lastActivityAt ?? 0)
      if (reported?.get(run.runId) === lastActivityAt) continue
      this.refreshJobs(sessionId, activity, now)

      let due: number | undefined
      if (this.hasRunningJob(activity)) {
        // Subscription-owned job state changes through events. A fallback list
        // snapshot expires, so that path gets one conservative re-check instead.
        if (this.backgroundJobsUnsub !== undefined && activity.jobsProbeSubscribed === true) continue
        due = (activity.jobsProbedAt ?? now) + FAKE_RUNNING_JOB_CACHE_MS
      } else {
        if (this.retryHealth.waitStartedAt(sessionId) !== undefined) continue
        if (this.quietWaits.has(sessionId)) continue
        if (this.options.hasOpenPending?.(sessionId) === true) continue

        const intervals: WaitIntervalLike[] = [
          ...this.retryHealth.waitIntervals(sessionId, now),
          ...this.quietWaits.waitIntervals(sessionId, now),
          ...(this.options.pendingWaitIntervals?.(sessionId, now) ?? []),
        ]
        const deductedWaitMs = unionMs(intervals, lastActivityAt, now)
        const silentMs = Math.max(0, now - lastActivityAt - deductedWaitMs)
        due = now + Math.max(0, FAKE_RUNNING_MS - silentMs)

        let oldestTool: number | undefined
        for (const call of activity.openToolCalls.values()) oldestTool = oldestTool === undefined ? call.startedAt : Math.min(oldestTool, call.startedAt)
        if (oldestTool !== undefined && now - oldestTool < FAKE_RUNNING_TOOL_GRACE_MS) {
          due = Math.max(due, oldestTool + FAKE_RUNNING_TOOL_GRACE_MS)
        }
        if (activity.subagentsActive === true) {
          due = Math.max(due, (activity.subagentsProbedAt ?? now) + 60_000)
        }
      }
      if (due !== undefined) best = best === undefined ? due : Math.min(best, due)
    }
    return best
  }

  dispose(now = this.now()): void {
    this.abortJobsSettledWaiters()
    this.retryHealth.clearAll()
    this.quietWaits.clearAll(now)
    try { this.backgroundJobsUnsub?.() } catch { /* best effort */ }
    this.backgroundJobsUnsub = undefined
    this.backgroundJobsSubscribedTo = undefined
    this.backgroundJobsListeners.clear()
    this.listeners.clear()
    this.retryListeners.clear()
  }

  private checkJobsSettledWaiters(owner: string): void {
    const waiters = this.jobsSettledWaiters.get(owner)
    if (!waiters || waiters.size === 0) return
    for (const waiter of [...waiters]) {
      const live = this.confirmedOwnedLiveJobs(owner, waiter.except)
      if (live === undefined) waiter.done('degraded')
      else if (live.length === 0) waiter.done('waited')
    }
  }

  /** Read the current jobs registry without turning a read failure into an empty ownership set. */
  private confirmedOwnedLiveJobs(owner: string, except?: ReadonlySet<string>): BackgroundJobView[] | undefined {
    let jobsObj: unknown
    try { jobsObj = this.options.getService?.('jobs') } catch { return undefined }
    if (!jobsObj || typeof jobsObj !== 'object') return undefined
    let list: unknown
    try { list = (jobsObj as { list?: unknown }).list } catch { return undefined }
    if (typeof list !== 'function') return undefined
    try {
      const rows = (list as (caller?: string) => unknown).call(jobsObj, owner)
      if (!Array.isArray(rows)) return undefined
      return rows.filter((job): job is BackgroundJobView => {
        if (!job || typeof job !== 'object') return false
        const row = job as Partial<BackgroundJobView>
        return typeof row.id === 'string'
          && row.owner === owner
          && (row.status === 'running' || row.status === 'stopping')
          && !except?.has(row.id)
      })
    } catch {
      return undefined
    }
  }

  private resolveJobsSettledWaiters(result: JobsEndOutcome): void {
    for (const waiters of [...this.jobsSettledWaiters.values()]) {
      for (const waiter of [...waiters]) waiter.done(result)
    }
    this.jobsSettledWaiters.clear()
  }

  private abortJobsSettledWaiters(sessionId?: string): void {
    if (sessionId !== undefined) {
      const waiters = this.jobsSettledWaiters.get(sessionId)
      if (!waiters) return
      for (const waiter of [...waiters]) waiter.done('aborted')
      return
    }
    this.resolveJobsSettledWaiters('aborted')
  }

  private activityState(sessionId: string): SessionActivity {
    let state = this.activity.get(sessionId)
    if (!state) {
      state = { seq: -1, openToolCalls: new Map(), jobs: new Map() }
      this.activity.set(sessionId, state)
    }
    return state
  }

  private observeLiveActivity(sessionId: string, event: RawEvent): void {
    const seq = eventSeq(event)
    if (seq === undefined) return
    const state = this.activityState(sessionId)
    if (seq <= state.seq) return
    state.seq = seq
    state.lastActivityAt = Math.max(state.lastActivityAt ?? 0, eventTime(event, this.now()))
    this.observeToolActivity(state, event)
  }

  private observeRestoredActivity(sessionId: string, event: RawEvent): void {
    const seq = eventSeq(event)
    if (seq === undefined) return
    const state = this.activityState(sessionId)
    if (seq > state.seq) state.seq = seq
    this.observeToolActivity(state, event)
  }

  private observeToolActivity(state: SessionActivity, event: RawEvent): void {
    if (event.type === 'tool/call') {
      const callId = toolCallId(event.data)
      if (callId) state.openToolCalls.set(callId, { startedAt: eventTime(event, this.now()) })
    } else if (event.type === 'tool/result') {
      const callId = toolCallId(event.data)
      if (callId) state.openToolCalls.delete(callId)
    }
  }

  private refreshJobs(sessionId: string, state: SessionActivity, now: number): void {
    const subscribed = this.backgroundJobsUnsub !== undefined
    if (subscribed) {
      if (state.jobsProbeSubscribed === true) return
    } else if (state.jobsProbedAt !== undefined && now - state.jobsProbedAt < FAKE_RUNNING_JOB_CACHE_MS) {
      return
    }
    const live = runningJobs(this.options.getService, sessionId)
    state.jobs.clear()
    for (const job of live) state.jobs.set(job.id, 'running')
    state.jobsProbedAt = now
    state.jobsProbeSubscribed = subscribed
  }

  private hasRunningJob(state: SessionActivity): boolean {
    for (const status of state.jobs.values()) {
      if (status === 'running' || status === 'stopping') return true
    }
    return false
  }

  private observeJobActivity(owner: string, event: { readonly type: string; readonly job?: { readonly id?: string; readonly status?: string }; readonly id?: string }): void {
    const state = this.activityState(owner)
    state.jobsProbedAt = this.now()
    state.jobsProbeSubscribed = true
    state.lastActivityAt = Math.max(state.lastActivityAt ?? 0, this.now())
    const id = event.job?.id ?? event.id
    if (!id) return
    if (event.type === 'settled' || event.type === 'removed') state.jobs.delete(id)
    else state.jobs.set(id, event.job?.status ?? 'running')
  }

  private emitChange(): void {
    for (const listener of [...this.listeners]) {
      try { listener() } catch { /* observer only */ }
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }
}
