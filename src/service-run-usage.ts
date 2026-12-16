import { ZERO_USAGE, usageFromEvents } from './context.ts'
import type { Timer } from './batcher.ts'
import type { DotHost } from './host.ts'
import type { DotStore } from './store.ts'
import { messageOf } from './narrow.ts'
import { runIsTerminal } from './work.ts'

export interface RunUsageModuleDeps {
  readonly store: { readonly work: Pick<DotStore['work'], 'listRuns' | 'run' | 'recordRunUsage' | 'revision'> } & Pick<DotStore, 'workChanged'>
  readonly host: Pick<DotHost, 'readEvents'>
  readonly timer: Pick<Timer, 'set' | 'clear'>
  readonly isClosing: () => boolean
  readonly log?: (message: string) => void
}

export class RunUsageModule {
  constructor(private readonly deps: RunUsageModuleDeps) {}

  /** The in-flight capture pass, for lifecycle drains that must outwait it. */
  get pass(): Promise<void> | undefined { return this.usagePass }

  /** Cancel a debounced pass that has not fired yet. */
  cancelTimer(): void {
    if (this.usageHandle !== undefined) { this.deps.timer.clear(this.usageHandle); this.usageHandle = undefined }
  }

  /** The factory-reset gate: a stopped usage book neither schedules nor captures and resets prior revision/failure state. */
  setStopped(stopped: boolean): void {
    this.usageStopped = stopped
    if (stopped) {
      this.cancelTimer()
      this.usageWanted = false
      this.usageSeenRevision = -1
      this.usageFailed.clear()
    }
  }

  // ---- run usage: cost recorded after a run settles ---------------------

  private usageHandle: unknown
  private usagePass: Promise<void> | undefined
  private usageWanted = false
  private usageSeenRevision = -1
  /** Runs that failed to read during the current drain; cleared when it ends. */
  private readonly usageFailed = new Set<string>()
  /** Set while a factory reset wipes the book: no pass may start or commit. */
  private usageStopped = false

  /**
   * Debounced capture re-armed whenever the work revision moved since the last
   * board read. Usage is metadata and does not move the revision, so no extra
   * pass is scheduled by a capture itself.
   */
  scheduleRunUsage(): void {
    if (this.deps.isClosing() || this.usageStopped || this.usageSeenRevision === this.deps.store.work.revision) return
    this.usageSeenRevision = this.deps.store.work.revision
    if (this.usageHandle !== undefined) this.deps.timer.clear(this.usageHandle)
    this.usageHandle = this.deps.timer.set(() => {
      this.usageHandle = undefined
      void this.captureRunUsage()
    }, 2000)
  }

  /** At most one pass at a time; another request during it queues one follow-up. */
  captureRunUsage(): Promise<void> {
    if (this.usageStopped || this.deps.isClosing()) return Promise.resolve()
    if (this.usagePass) {
      this.usageWanted = true
      return this.usagePass
    }
    this.usageWanted = false
    const pass = this.captureRunUsageNow()
      .catch(error => this.deps.log?.(`dsh-dot: run usage capture failed: ${messageOf(error)}`))
      .finally(() => {
        this.usagePass = undefined
        if (this.usageWanted && !this.deps.isClosing() && !this.usageStopped) void this.captureRunUsage()
      })
    this.usagePass = pass
    return pass
  }

  /**
   * Backfill bounded per pass: terminal runs whose session still exists and
   * whose usage was never committed. A read or write failure skips the run so
   * the next pass retries it.
   */
  private async captureRunUsageNow(): Promise<void> {
    const candidates = this.deps.store.work.listRuns()
      .filter(run => runIsTerminal(run) && run.creation !== 'rejected' && run.sessionId !== undefined && run.usage === undefined && !this.usageFailed.has(run.id))
      .slice(0, 20)
    let recorded = 0
    for (const run of candidates) {
      if (this.deps.isClosing() || this.usageStopped) return
      const ok = await this.captureRunUsageFor(run.id)
      if (this.deps.isClosing() || this.usageStopped) return
      if (ok) recorded += 1
      else this.usageFailed.add(run.id)
    }
    if (this.deps.isClosing() || this.usageStopped) return
    // Usage does not move the work revision, so the panel needs the store's
    // change signal (the same one other writes use) to fetch the new numbers.
    if (recorded > 0) this.deps.store.workChanged()
    // A full batch means the backlog continues: chain a follow-up pass through
    // the shared usageWanted slot. Runs that already failed in this drain are
    // skipped so one unreadable session cannot loop the chain; a non-full
    // pass ends the drain and they become eligible again on the next trigger.
    if (candidates.length === 20) this.usageWanted = true
    else this.usageFailed.clear()
  }

  /** Read one terminal run's session events and persist its cost. Returns true when usage is now recorded. */
  async captureRunUsageFor(runId: string): Promise<boolean> {
    if (this.usageStopped || this.deps.isClosing()) return false
    const run = this.deps.store.work.run(runId)
    const sessionId = run?.sessionId
    if (!run || !runIsTerminal(run) || run.usage !== undefined || sessionId === undefined) return run?.usage !== undefined
    if (run.creation === 'rejected') return false
    try {
      const events = await this.deps.host.readEvents(sessionId)
      if (this.usageStopped || this.deps.isClosing()) return false
      let firstAt: number | undefined
      let lastAt: number | undefined
      for (const event of events) {
        if (typeof event.time !== 'number') continue
        firstAt ??= event.time
        lastAt = event.time
      }
      const wallMs = Math.max(0, firstAt !== undefined && lastAt !== undefined ? lastAt - firstAt : run.updatedAt - run.createdAt)
      const recorded = await this.deps.store.work.recordRunUsage(run.id, usageFromEvents(events) ?? ZERO_USAGE, wallMs)
      return !('code' in recorded)
    } catch (error) {
      this.deps.log?.(`dsh-dot: usage for run ${run.id} was not captured: ${messageOf(error)}`)
      return false
    }
  }
}
