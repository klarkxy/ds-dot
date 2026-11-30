import type { RawEvent } from './chat.ts'
import { activeSubagentTree, QuietWaitTracker, runningJobs, subscribeJobsEvents, type ServiceGetter } from './background.ts'
import { RetryHealth, type RetryStatus } from './retry-health.ts'

/** The watchdog surface the lifecycle tracker feeds after RetryHealth. */
export interface LifecycleWatchdogObserver {
  onSessionEvent(sessionId: string, event: RawEvent): void
  onAgentStatus?(sessionId: string, status: 'idle' | 'running'): void
  observeRestoredEvent(sessionId: string, event: RawEvent): void
  beginRestoredEvents?(sessionId: string): void
  endRestoredEvents?(sessionId: string): void
  noteRetryState(sessionId: string, status: { readonly kind: 'budget' | 'transient'; readonly since: string; readonly waitStartedAt?: number | null } | undefined, at?: number): void
  noteQuietWait(sessionId: string, active: boolean, at?: number): void
  noteSessionDisposed(sessionId: string): void
}


export const FAKE_RUNNING_MS = 15 * 60_000
export const FAKE_RUNNING_TOOL_GRACE_MS = 60 * 60_000
export const FAKE_RUNNING_JOB_CACHE_MS = 60_000
export interface FakeRunningRunInput {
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

export interface RunLifecycleTrackerOptions {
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
 * Single ingress for run-lifecycle facts. Session events always reach
 * RetryHealth first and the watchdog observer second; retry wait windows are
 * opened only from RetryHealth's structured active state, never from raw
 * `llm/retry` events.
 */
export class RunLifecycleTracker {
  private readonly retryHealth = new RetryHealth()
  private readonly quietWaits = new QuietWaitTracker()

  private readonly listeners = new Set<() => void>()
  private readonly retryListeners = new Set<() => void>()
  private readonly backgroundJobsListeners = new Set<() => void>()
  private readonly retrySessions = new Set<string>()
  private readonly activity = new Map<string, SessionActivity>()
  private readonly retryFingerprints = new Map<string, string>()
  private watchdog?: LifecycleWatchdogObserver
  private backgroundJobsUnsub?: () => void
  private backgroundJobsSubscribedTo?: unknown
  private liveEvent: { readonly sessionId: string; readonly time?: number } | undefined
  private suppressRetryMirror = 0

  constructor(private readonly options: RunLifecycleTrackerOptions = {}) {
    this.retryHealth.onChange(() => {
      if (this.suppressRetryMirror === 0) this.syncRetryStates()
      for (const listener of [...this.retryListeners]) {
        try { listener() } catch { /* observer only */ }
      }
      this.emitChange()
    })
  }

  attachWatchdog(watchdog: LifecycleWatchdogObserver): void {
    this.watchdog = watchdog
    for (const sessionId of this.retrySessions) this.syncRetryState(sessionId, true)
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
    this.retrySessions.add(sessionId)
    this.liveEvent = {
      sessionId,
      time: typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : undefined,
    }
    try {
      this.retryHealth.observe(sessionId, event)
    } finally {
      this.liveEvent = undefined
    }
    this.observeLiveActivity(sessionId, event)
    // RetryHealth emits synchronously above, so any opened/closed retry window
    // has already been mirrored before the detector observes this event.
    try { this.watchdog?.onSessionEvent(sessionId, event) } catch { /* observer only */ }
  }

  restoreSession(sessionId: string, status: 'idle' | 'running', events: readonly RawEvent[]): void {
    this.retrySessions.add(sessionId)
    this.watchdog?.onAgentStatus?.(sessionId, status)
    // Replay through a temporary RetryHealth so structured retry transitions
    // reach the detector before the corresponding restored event, while the
    // detector's seq watermark keeps a repeated restore idempotent.
    const alreadyThrough = this.retryHealth.lastSeq(sessionId)
    this.watchdog?.beginRestoredEvents?.(sessionId)
    try {
      this.suppressRetryMirror += 1
      try {
        this.retryHealth.restore(sessionId, events)
        if (status === 'idle') this.retryHealth.clear(sessionId)
      } finally {
        this.suppressRetryMirror -= 1
      }
      const replay = new RetryHealth()
      let currentSeq: number | undefined
      let currentTime: number | undefined
      let lastTime: number | undefined
      const mirror = (source: RetryHealth, at?: number) => {
        const status = source.get(sessionId)
        this.watchdog?.noteRetryState(sessionId, status ? { ...status, waitStartedAt: source.waitStartedAt(sessionId) ?? null } : undefined, at ?? this.now())
      }
      replay.onChange(() => {
        if (currentSeq !== undefined && currentSeq <= alreadyThrough) return
        mirror(replay, currentTime)
      })
      for (const event of events) {
        currentSeq = typeof event.seq === 'number' && Number.isInteger(event.seq) && event.seq > 0 ? event.seq : undefined
        currentTime = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : undefined
        if (currentTime !== undefined) lastTime = currentTime
        replay.observe(sessionId, event)
        currentSeq = undefined
        currentTime = undefined
        this.observeRestoredActivity(sessionId, event)
        try { this.watchdog?.observeRestoredEvent(sessionId, event) } catch { /* observer only */ }
      }
      this.syncRetryState(sessionId, true, lastTime)
    } finally {
      this.watchdog?.endRestoredEvents?.(sessionId)
    }
  }

  clearRetry(sessionId: string): void {
    this.retrySessions.add(sessionId)
    this.retryHealth.clear(sessionId)
  }

  removeSession(sessionId: string, now = this.now()): void {
    this.retrySessions.add(sessionId)
    this.retryHealth.remove(sessionId)
    this.quietWaits.remove(sessionId, now)
    this.watchdog?.noteQuietWait(sessionId, false, now)
    this.watchdog?.noteRetryState(sessionId, undefined, now)
    this.watchdog?.noteSessionDisposed(sessionId)
    this.retrySessions.delete(sessionId)
    this.retryFingerprints.delete(sessionId)
    this.activity.delete(sessionId)
    this.emitChange()
  }

  clearAll(now = this.now()): void {
    this.retryHealth.clearAll()
    this.quietWaits.clearAll(now)
    this.retrySessions.clear()
    this.retryFingerprints.clear()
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
    this.watchdog?.noteQuietWait(sessionId, true, now)
    this.emitChange()
    return controller
  }

  endQuietWait(sessionId: string, controller: AbortController, now = this.now()): void {
    this.quietWaits.end(sessionId, controller, now)
    this.watchdog?.noteQuietWait(sessionId, false, now)
    this.emitChange()
  }

  abortQuietWait(sessionId: string, now = this.now(), reason?: string, clearAbandoned = false): boolean {
    const aborted = this.quietWaits.abort(sessionId, now, reason)
    if (clearAbandoned) this.quietWaits.clearAbandoned(sessionId)
    if (aborted) {
      this.watchdog?.noteQuietWait(sessionId, false, now)
      this.emitChange()
    }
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
    if (jobsObj === undefined && this.backgroundJobsSubscribedTo === undefined) return
    try { this.backgroundJobsUnsub?.() } catch { /* best effort */ }
    this.backgroundJobsUnsub = undefined
    this.backgroundJobsSubscribedTo = jobsObj
    if (!jobsObj || typeof jobsObj !== 'object') return
    this.backgroundJobsUnsub = subscribeJobsEvents(this.options.getService, { owners: 'all' }, event => {
      if (this.options.isClosing?.()) return
      if (!event || (event.type !== 'registered' && event.type !== 'settled' && event.type !== 'removed' && event.type !== 'output')) return
      const owner = event.job?.owner ?? event.owner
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
    this.retryHealth.clearAll()
    this.quietWaits.clearAll(now)
    try { this.backgroundJobsUnsub?.() } catch { /* best effort */ }
    this.backgroundJobsUnsub = undefined
    this.backgroundJobsSubscribedTo = undefined
    this.backgroundJobsListeners.clear()
    this.listeners.clear()
    this.retryListeners.clear()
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

  private syncRetryStates(): void {
    for (const sessionId of [...this.retrySessions]) {
      this.syncRetryState(sessionId, false, sessionId === this.liveEvent?.sessionId ? this.liveEvent.time : undefined)
    }
  }

  private syncRetryState(sessionId: string, force = false, at = this.now()): void {
    const status = this.retryHealth.get(sessionId)
    const fingerprint = status
      ? `${status.kind}:${status.attempts}:${status.since}:${status.lastAt}:${status.accumulatedMs}:${status.provider}`
      : undefined
    if (!force && fingerprint === this.retryFingerprints.get(sessionId)) return
    if (fingerprint === undefined) this.retryFingerprints.delete(sessionId)
    else this.retryFingerprints.set(sessionId, fingerprint)
    this.watchdog?.noteRetryState(sessionId, status ? { ...status, waitStartedAt: this.retryHealth.waitStartedAt(sessionId) ?? null } : undefined, at)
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
