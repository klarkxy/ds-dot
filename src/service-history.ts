import { READ_ROWS_DEFAULT, READ_ROWS_MAX, SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX, SEARCH_SESSIONS_MAX, SEARCH_TIME_BUDGET_MS, formatRead, formatSearch, historyRows, queryTerms, searchRows, windowRows, type HistoryRow, type SessionHits } from './history.ts'
import { TOOL } from './contracts.ts'
import { DotError } from './dot-error.ts'
import type { DotHost } from './host.ts'
import type { DotStore } from './store.ts'
import { messageOf } from './narrow.ts'
import { stamp } from './transcript.ts'

/** Dot's own lookup tools read as part of the conversation, not as tool noise. */
const LOOKUP_TOOLS: ReadonlySet<string> = new Set([TOOL.searchHistory, TOOL.readHistory])

export interface HistoryModuleDeps {
  readonly store: Pick<DotStore, 'dotSessionId' | 'pastSegments' | 'list'>
  readonly host: Pick<DotHost, 'readEvents'>
  readonly now?: () => number
}

type HistorySession = { sessionId: string; what: string; own: boolean; stamp?: number }

export class HistoryModule {
  constructor(private readonly deps: HistoryModuleDeps) {}

  // ---- history: the record dot looks things up in ----------------------

  /** The sessions a search covers, newest first: dot's own segments, then the sessions on its ledger. */
  private historySessions(scope: 'all' | 'own' | 'tasks', since?: number): HistorySession[] {
    const out: HistorySession[] = []
    if (scope !== 'tasks') {
      const current = this.deps.store.dotSessionId
      if (current) out.push({ sessionId: current, what: 'Your conversation, current session', own: true })
    }
    const rest: { readonly activity: number; readonly row: HistorySession }[] = []
    if (scope !== 'tasks') {
      for (const past of this.deps.store.pastSegments) {
        if (since !== undefined && past.endedAt < since) continue
        const span = past.startedAt > 0 ? ` (${stamp(past.startedAt)} to ${stamp(past.endedAt)})` : ` (until ${stamp(past.endedAt)})`
        rest.push({ activity: past.endedAt, row: { sessionId: past.sessionId, what: `Your conversation, earlier session${span}`, own: true, stamp: past.endedAt } })
      }
    }
    if (scope !== 'own') {
      for (const task of this.deps.store.list()) {
        if (since !== undefined && task.updatedAt < since && task.status === 'idle') continue
        rest.push({ activity: task.updatedAt, row: { sessionId: task.sessionId, what: `Task "${task.title}"${task.status === 'archived' ? ' (archived)' : ''}`, own: false, ...task.status === 'running' ? {} : { stamp: task.updatedAt } } })
      }
    }
    rest.sort((a, b) => b.activity - a.activity)
    return [...out, ...rest.map(item => item.row)]
  }

  /** Recent activity for reflection: stricter than search, so archived old tasks do not count as recent. */
  reflectionSessions(since?: number): { sessionId: string; what: string; own: boolean }[] {
    const out: { sessionId: string; what: string; own: boolean }[] = []
    const current = this.deps.store.dotSessionId
    if (current) out.push({ sessionId: current, what: 'Your conversation, current session', own: true })
    const rest: { readonly activity: number; readonly row: { sessionId: string; what: string; own: boolean } }[] = []
    for (const past of this.deps.store.pastSegments) {
      if (since !== undefined && past.endedAt < since) continue
      const span = past.startedAt > 0 ? ` (${stamp(past.startedAt)} to ${stamp(past.endedAt)})` : ` (until ${stamp(past.endedAt)})`
      rest.push({ activity: past.endedAt, row: { sessionId: past.sessionId, what: `Your conversation, earlier session${span}`, own: true } })
    }
    for (const task of this.deps.store.list()) {
      if (since !== undefined && task.updatedAt < since && task.status !== 'running') continue
      rest.push({ activity: task.updatedAt, row: { sessionId: task.sessionId, what: `Task "${task.title}"${task.status === 'archived' ? ' (archived)' : ''}`, own: false } })
    }
    rest.sort((a, b) => b.activity - a.activity)
    return [...out, ...rest.map(item => item.row)].slice(0, 50)
  }

  describeSession(sessionId: string): HistorySession {
    return this.historySessions('all').find(row => row.sessionId === sessionId) ?? { sessionId, what: 'Session not on your ledger', own: false }
  }

  private readonly rowsCache = new Map<string, { readonly stamp: number; readonly rows: HistoryRow[] }>()

  private cacheKey(sessionId: string, tools: boolean): string { return `${sessionId}|${tools}` }

  private cachedRows(target: HistorySession, tools: boolean): HistoryRow[] | undefined {
    if (target.stamp === undefined) return undefined
    const key = this.cacheKey(target.sessionId, tools)
    const hit = this.rowsCache.get(key)
    if (!hit || hit.stamp !== target.stamp) return undefined
    this.rowsCache.delete(key)
    this.rowsCache.set(key, hit)
    return hit.rows
  }

  private rememberRows(target: HistorySession, tools: boolean, rows: HistoryRow[]): void {
    if (target.stamp === undefined) return
    const key = this.cacheKey(target.sessionId, tools)
    this.rowsCache.delete(key)
    this.rowsCache.set(key, { stamp: target.stamp, rows })
    while (this.rowsCache.size > SEARCH_SESSIONS_MAX) this.rowsCache.delete(this.rowsCache.keys().next().value!)
  }

  private async rowsFor(target: HistorySession, tools: boolean): Promise<HistoryRow[]> {
    const cached = this.cachedRows(target, tools)
    if (cached) return cached
    const events = await this.deps.host.readEvents(target.sessionId)
    const rows = historyRows(events, tools, LOOKUP_TOOLS)
    this.rememberRows(target, tools, rows)
    return rows
  }

  /**
   * Find earlier messages. Every word of the query has to occur in one message;
   * the search reads the session logs themselves, so nothing has to be kept in step.
   */
  async searchHistory(input: { query: string; sessionId?: string; scope?: string; tools?: boolean; limit?: number; since?: string; signal?: AbortSignal }): Promise<string> {
    const terms = queryTerms(input.query)
    if (terms.length === 0) throw new DotError('dot/invalid', 'query must hold at least one word')
    const sinceAt = input.since === undefined ? undefined : Date.parse(input.since)
    if (input.since !== undefined && (!/^\d{4}-\d{2}-\d{2}/.test(input.since) || Number.isNaN(sinceAt))) {
      throw new DotError('dot/invalid', 'since must be an ISO 8601 date or date-time')
    }
    const scope = input.scope === 'own' || input.scope === 'tasks' ? input.scope : 'all'
    const only = input.sessionId?.trim()
    const candidates = only ? [this.describeSession(only)] : this.historySessions(scope, sinceAt)
    const targets = candidates.slice(0, SEARCH_SESSIONS_MAX)
    const limit = Math.max(1, Math.min(Math.trunc(input.limit ?? SEARCH_LIMIT_DEFAULT), SEARCH_LIMIT_MAX))
    const groups: SessionHits[] = []
    let failed = 0
    let processed = 0
    let unread = 0
    let budgetHit = false
    const batchSize = 8
    const now = this.deps.now ?? Date.now
    const startedAt = now()
    for (let start = 0; start < targets.length; start += batchSize) {
      input.signal?.throwIfAborted()
      if (start > 0 && now() - startedAt >= SEARCH_TIME_BUDGET_MS) {
        budgetHit = true
        unread = targets.length - start
        break
      }
      const batch = targets.slice(start, start + batchSize)
      const results = await Promise.all(batch.map(async target => {
        try {
          const rows = await this.rowsFor(target, input.tools === true)
          return { ok: true as const, target, rows }
        } catch (error) {
          return { ok: false as const, target, error }
        }
      }))
      input.signal?.throwIfAborted()
      for (const item of results) {
        processed++
        if (!item.ok) {
          if (only) throw new DotError('dot/unknown-session', `session ${only} could not be read: ${messageOf(item.error)}`)
          failed++
          continue
        }
        const hits = searchRows(sinceAt === undefined ? item.rows : item.rows.filter(row => row.at >= sinceAt), terms).reverse()
        if (hits.length > 0) groups.push({ ...item.target, hits })
      }
    }
    groups.sort((a, b) => b.hits[0]!.at - a.hits[0]!.at)
    return formatSearch({ query: input.query.trim(), groups, limit, searched: processed - failed, skipped: candidates.length - targets.length + unread, failed, readTool: TOOL.readHistory, budgetHit })
  }

  /** Read a stretch of one session word for word: around a position, or its last messages. */
  async readHistory(input: { sessionId: string; seq?: number; before?: number; after?: number; tools?: boolean }): Promise<string> {
    const sessionId = input.sessionId.trim()
    if (!sessionId) throw new DotError('dot/invalid', 'session_id must be non-empty')
    const target = this.describeSession(sessionId)
    let rows
    try { rows = await this.rowsFor(target, input.tools === true) } catch (error) {
      throw new DotError('dot/unknown-session', `session ${sessionId} could not be read: ${messageOf(error)}`)
    }
    const bound = (value: number | undefined) => Math.max(0, Math.min(Math.trunc(value ?? READ_ROWS_DEFAULT), READ_ROWS_MAX))
    const window = windowRows(rows, { ...input.seq === undefined ? {} : { seq: Math.trunc(input.seq) }, before: bound(input.before), after: bound(input.after) })
    return formatRead({ ...target, ...window })
  }
}
