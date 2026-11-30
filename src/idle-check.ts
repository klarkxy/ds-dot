import type { PendingView, TaskRecord } from './contracts.ts'
import { realTimer, type Timer } from './batcher.ts'

export interface WorkIdleItem {
  readonly id: string
  readonly title: string
  readonly cwd: string
  readonly priority: 1 | 2 | 3
  readonly control: string
  readonly status: string
  readonly sessionIds: readonly string[]
  readonly awaitingHumanOversight?: boolean
  readonly readyToAccept?: boolean
}

export interface IdleCandidate {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly reason: string
  readonly dedupeKey?: string
  /** Transient alerts are pre-filtered by the caller; their disappearance does not reset the stable fingerprint. */
  readonly ephemeral?: boolean
  readonly fakeRunning?: { readonly runId: string; readonly lastActivityAt: number }
}

export function idleCandidates(
  tasks: readonly TaskRecord[],
  pending: readonly PendingView[],
  changes: readonly WorkIdleItem[] = [],
  retryingSessionIds?: ReadonlySet<string>,
  backgroundBusySessionIds?: ReadonlySet<string>,
): IdleCandidate[] {
  const out: IdleCandidate[] = []
  for (const change of changes) {
    if (change.control !== 'open' || change.status === 'done' || change.status === 'cancelled') continue
    const running = change.sessionIds.some(sessionId => tasks.some(task => task.sessionId === sessionId && task.status === 'running'))
    const waiting = change.sessionIds.some(sessionId => pending.some(item => item.sessionId === sessionId))
    const retrying = retryingSessionIds !== undefined && change.sessionIds.some(sessionId => retryingSessionIds.has(sessionId))
    const backgroundBusy = backgroundBusySessionIds !== undefined && change.sessionIds.some(sessionId => backgroundBusySessionIds.has(sessionId))
    if (running || waiting || retrying || backgroundBusy || change.awaitingHumanOversight) continue
    let reason: string | undefined
    if (change.readyToAccept) reason = 'verified delivery ready to close out'
    else if (change.status === 'rework' || change.status === 'unverified') reason = `${change.status} needs follow-up`
    else if (change.status === 'waiting') reason = 'open change has no active run'
    if (!reason) continue
    const mappedStatus = change.readyToAccept ? 'review' : change.status === 'waiting' ? 'todo' : 'active'
    out.push({ id: change.id, title: change.title, status: mappedStatus, reason })
  }
  return out
}

export function idleFingerprint(candidates: readonly IdleCandidate[]): string {
  return candidates.map(row => row.dedupeKey ?? `${row.id}:${row.status}:${row.reason}`).sort().join('|')
}

export type IdleCheckMode = 'all' | 'fake-running'

export class IdleChecker {
  private handle: unknown
  private previous = ''
  constructor(private readonly check: (mode: IdleCheckMode) => readonly IdleCandidate[] | Promise<readonly IdleCandidate[]>, private readonly notify: (candidates: readonly IdleCandidate[]) => void, private readonly timer: Timer = realTimer, private readonly onRepeat?: () => void) {}
  cancel(): void { if (this.handle !== undefined) this.timer.clear(this.handle); this.handle = undefined }
  arm(minutes: number, elapsedMs = 0): void {
    this.cancel()
    if (minutes <= 0) return
    this.handle = this.timer.set(() => { this.handle = undefined; this.run() }, Math.max(0, minutes * 60_000 - elapsedMs))
  }
  run(): void | Promise<void> {
    return this.runMode('all')
  }

  /** Ephemeral-only supplemental pass: never reads or updates the stable idle fingerprint. */
  runFakeRunningOnly(): void | Promise<void> {
    return this.runMode('fake-running')
  }

  private runMode(mode: IdleCheckMode): void | Promise<void> {
    const checked = this.check(mode)
    if (typeof (checked as Promise<readonly IdleCandidate[]>).then === 'function') {
      return (checked as Promise<readonly IdleCandidate[]>).then(candidates => this.finish(candidates, mode)).catch(() => undefined)
    }
    this.finish(checked as readonly IdleCandidate[], mode)
  }

  private finish(candidates: readonly IdleCandidate[], mode: IdleCheckMode): void {
    if (mode === 'fake-running') {
      const ephemeral = candidates.filter(row => row.ephemeral === true)
      if (ephemeral.length > 0) this.notify(ephemeral)
      return
    }
    const stable = idleFingerprint(candidates.filter(row => row.ephemeral !== true))
    const ephemeral = idleFingerprint(candidates.filter(row => row.ephemeral === true))
    if (!stable && !ephemeral) return
    if (!ephemeral && stable === this.previous) {
      if (stable) this.onRepeat?.()
      return
    }
    this.previous = stable
    this.notify(candidates)
  }
}
