import type { RawEvent } from './chat.ts'
import { QuietWaitTracker, subscribeJobsEvents, type ServiceGetter } from './background.ts'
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

export interface RunLifecycleTrackerOptions {
  readonly getService?: ServiceGetter
  readonly isClosing?: () => boolean
  /** Whether a jobs event owner belongs to a live WorkBook run. */
  readonly shouldHandleJobOwner?: (owner: string) => boolean
  /** Hook for the service-level consequence of a relevant jobs event. */
  readonly onJobsActivity?: () => void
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
    this.emitChange()
  }

  clearAll(now = this.now()): void {
    this.retryHealth.clearAll()
    this.quietWaits.clearAll(now)
    this.retrySessions.clear()
    this.retryFingerprints.clear()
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
      if (!event || (event.type !== 'registered' && event.type !== 'settled' && event.type !== 'removed')) return
      const owner = event.job?.owner
      if (typeof owner !== 'string' || this.options.shouldHandleJobOwner?.(owner) !== true) return
      this.options.onJobsActivity?.()
      for (const listener of [...this.backgroundJobsListeners]) {
        try { listener() } catch { /* observer only */ }
      }
    })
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
