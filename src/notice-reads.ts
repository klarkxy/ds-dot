/**
 * Read accounting for notice batches carried in dot's session log. A batch is
 * read only when the turn that consumed it accounts for that work; this module
 * is server-only because it folds host events with dsh-agent.
 */
import { foldConsumedWork } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { Notice } from './batcher.ts'
import type { RawEvent } from './chat.ts'
import { asRecord as rec } from './narrow.ts'

export type NoticeBatchRef =
  | { readonly kind: 'inbox'; readonly id: string }
  | { readonly kind: 'decision'; readonly key: string }

export interface NoticeBatch {
  readonly id: string
  readonly dotSessionId: string
  readonly notices: readonly Notice[]
  readonly refs: readonly NoticeBatchRef[]
  readonly kind: 'relay' | 'say' | 'remind'
  /** Service clock time at registration; used only to ignore turn endings from before this batch. */
  readonly at: number
}

export type NoticeReadOutcome = 'read' | 'unread-wake' | 'unread-hold' | 'pending'

function batchOf(event: RawEvent): { readonly id: string; readonly refs: readonly NoticeBatchRef[] } | undefined {
  if (event.type !== 'user/message') return undefined
  const batch = rec(rec(rec(rec(event.data)?.source)?.dshDot)?.batch)
  if (typeof batch?.id !== 'string' || !Array.isArray(batch.refs)) return undefined
  const refs: NoticeBatchRef[] = []
  for (const value of batch.refs as unknown[]) {
    const row = rec(value)
    if (row?.kind === 'inbox' && typeof row.id === 'string') refs.push({ kind: 'inbox', id: row.id })
    else if (row?.kind === 'decision' && typeof row.key === 'string') refs.push({ kind: 'decision', key: row.key })
  }
  return { id: batch.id as string, refs }
}

/** Notice batch facts recorded in one log, oldest first and deduplicated by id. */
export function readBatches(events: readonly RawEvent[]): readonly { readonly id: string; readonly refs: readonly NoticeBatchRef[] }[] {
  const seen = new Set<string>()
  const rows: Array<{ readonly id: string; readonly refs: readonly NoticeBatchRef[] }> = []
  for (const event of events) {
    const batch = batchOf(event)
    if (!batch || seen.has(batch.id)) continue
    seen.add(batch.id)
    rows.push(batch)
  }
  return rows
}

function folded(events: readonly RawEvent[]): ReturnType<typeof foldConsumedWork> {
  return foldConsumedWork(events as unknown as readonly SessionEvent[])
}

/**
 * Fold the events after one batch's message into its read state. `unread-wake`
 * means the work was never consumed and dot should be woken once more;
 * `unread-hold` means a deliberate stop consumed no input and must not wake her.
 */
export function readOutcome(events: readonly RawEvent[], batchId: string, at = Number.NEGATIVE_INFINITY): NoticeReadOutcome {
  const index = events.findIndex(event => batchOf(event)?.id === batchId)
  if (index < 0) {
    // Without the message there is no position to compare against. Only a
    // turn ending after this batch was registered can have overtaken it; an
    // older turn must not make a stale idle callback re-send a live followup.
    const later = events.filter(event => (event.time ?? Number.POSITIVE_INFINITY) >= at)
    if (later.some(event => event.type === 'turn/end') || folded(later).droppedUnrun) return 'unread-wake'
    return 'pending'
  }
  const result = folded(events.slice(index))
  const reason = result.end?.data.reason
  if (reason) {
    switch (reason.kind) {
      case 'completed':
      case 'max-tokens':
      case 'blocked':
        return 'read'
      case 'error':
      case 'interrupted':
        return 'unread-wake'
      case 'aborted':
        return 'unread-hold'
      default:
        return 'unread-wake'
    }
  }
  if (result.droppedUnrun) return 'unread-wake'
  return 'pending'
}

function noticeIdentity(notice: Notice): string {
  if (notice.wakeKey !== undefined) return `wake\u0000${notice.kind}\u0000${notice.wakeKey}`
  if (notice.requestId !== undefined) return `request\u0000${notice.requestId}`
  return `notice\u0000${notice.kind}\u0000${notice.sessionId}\u0000${notice.changeId ?? ''}\u0000${notice.at}\u0000${notice.text}`
}

/**
 * In-memory batches whose durable refs must not be recovered as fresh work yet.
 * Non-durable notices are protected only while this service process lives: a
 * restart cannot reconstruct their payload from batch refs, so recovery makes
 * no restart guarantee for them.
 */
export class NoticeReadLedger {
  private readonly batches = new Map<string, NoticeBatch>()
  private readonly attempts = new Map<string, number>()

  register(batch: NoticeBatch): void {
    this.batches.set(batch.id, batch)
  }

  delete(id: string): void {
    this.batches.delete(id)
  }

  forSession(sessionId: string): NoticeBatch[] {
    return [...this.batches.values()].filter(batch => batch.dotSessionId === sessionId)
  }

  carriesInbox(id: string): boolean {
    return [...this.batches.values()].some(batch => batch.refs.some(ref => ref.kind === 'inbox' && ref.id === id))
  }

  /** Count one unread turn for this notice lineage; the first unread retry is immediate. */
  fail(notice: Notice): number {
    const key = noticeIdentity(notice)
    const attempt = (this.attempts.get(key) ?? 0) + 1
    this.attempts.set(key, attempt)
    return attempt
  }

  /** A proven read ends the retry lineage for every notice the batch carried. */
  clearAttempts(notices: readonly Notice[]): void {
    for (const notice of notices) this.attempts.delete(noticeIdentity(notice))
  }

  clear(): void {
    this.batches.clear()
    this.attempts.clear()
  }
}
