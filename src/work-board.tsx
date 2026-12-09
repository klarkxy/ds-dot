import { Button, Input, SegmentedTabs, StateDot, Tag, Tooltip, type SegmentedTab, type StateDotState, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react'
import { parseEvidenceRef } from './contracts.ts'
import type { EvidenceEntry, EvidenceRole } from './evidence-ledger.ts'
import { BOARD_ROOT } from './board-groups.ts'
import { FINISHED_SHOWN } from './board-groups.ts'
import { totalUsage } from './context.ts'
import { formatAge } from './ledger.ts'
import { fillText, formatDuration, formatTokens, t, type CopyLocale, type TextKey } from './ui-copy.ts'
import {
  acceptPayload, backgroundJobCount, forceReleasePayload, groupWork, highlightedRetry, integrateActions, lookRequest, rejectPayload, resumePayload, scopeText, shortId, workFactKey, workFactTone, workFailure,
  type PendingGlance, type WorkAcceptPayload, type WorkBoardItem, type WorkChangeView, type WorkIntegratePayload, type WorkLinkView, type WorkReadRequest, type WorkRejectPayload, type WorkRunView, type WorkStatus,
} from './work-board.ts'

const STATUS_KEY: Record<WorkStatus, TextKey> = {
  cancelled: 'workStatusCancelled', rework: 'workStatusRework', unverified: 'workStatusUnverified', done: 'workStatusDone',
  review: 'workStatusReview', settling: 'workStatusSettling', running: 'workStatusRunning', waiting: 'workStatusWaiting',
}
const STATUS_TONE: Record<WorkStatus, TagTone> = {
  cancelled: 'quiet', rework: 'danger', unverified: 'warning', done: 'success',
  review: 'warning', settling: 'info', running: 'info', waiting: 'neutral',
}
const ISOLATION_STATE_KEY: Record<'committed' | 'merged' | 'discarded', TextKey> = {
  committed: 'workIsolationCommitted',
  merged: 'workIsolationMerged', discarded: 'workIsolationDiscarded',
}
const FAILURE_KEY: Record<ReturnType<typeof workFailure>, TextKey> = {
  stale: 'workStale', withdrawn: 'workWithdrawn', conflict: 'workConflict', unknown: 'workUnknown',
}
const EVIDENCE_ROLE_KEY: Record<EvidenceRole, TextKey> = {
  requested: 'workEvidenceRole_requested', worked: 'workEvidenceRole_worked', fixed: 'workEvidenceRole_fixed',
  reviewed: 'workEvidenceRole_reviewed', found: 'workEvidenceRole_found', verified: 'workEvidenceRole_verified',
  unverified: 'workEvidenceRole_unverified', decided: 'workEvidenceRole_decided', closed: 'workEvidenceRole_closed',
}
const EVIDENCE_ROLE_TONE: Record<EvidenceRole, TagTone> = {
  requested: 'neutral', worked: 'neutral', fixed: 'neutral', reviewed: 'neutral',
  found: 'warning', verified: 'success', unverified: 'warning', decided: 'neutral', closed: 'success',
}
const EVIDENCE_CHAIN_SHOWN = 6

export interface WorkApi {
  workAccept(payload: WorkAcceptPayload): Promise<void>
  workReject(payload: WorkRejectPayload): Promise<void>
  workAnswer(payload: { readonly id: string; readonly allow: boolean; readonly note?: string }): Promise<void>
  workResume(payload: { readonly id: string }): Promise<void>
  workForceRelease?(payload: { readonly id: string }): Promise<void>
  workIntegrate?(payload: WorkIntegratePayload): Promise<void>
  workRead?(request: WorkReadRequest): Promise<{ readonly source: string; readonly body: string; readonly truncated?: boolean; readonly totalBytes?: number }>
}

type WorkRead = NonNullable<WorkApi['workRead']>

/** Which groups the drawer filter keeps: everything, only what needs the human, or only work in progress. */
type WorkFilter = 'all' | 'waiting' | 'active'

export function WorkBoard({ locale, items, pending, notice, filter = 'all', suppressEmptyHint, onAccept, onReject, onAnswer, onResume, onForceRelease, onIntegrate, onRead, onOpenSession }: {
  readonly locale: CopyLocale
  readonly filter?: WorkFilter
  readonly items: readonly WorkBoardItem[]
  readonly pending: readonly PendingGlance[]
  readonly notice?: string
  readonly suppressEmptyHint?: boolean
  readonly onAccept: (payload: WorkAcceptPayload) => void
  readonly onReject: (payload: WorkRejectPayload) => void
  readonly onAnswer: (payload: { readonly id: string; readonly allow: boolean; readonly note?: string }) => void
  readonly onResume: (payload: { readonly id: string }) => void
  readonly onForceRelease?: (payload: { readonly id: string }) => void
  readonly onIntegrate?: (payload: WorkIntegratePayload) => Promise<void>
  readonly onRead?: WorkRead
  readonly onOpenSession?: (sessionId: string) => void
}) {
  const groups = useMemo(() => groupWork(items, pending), [items, pending])
  // Finished work folds away like finished changes; it would otherwise grow without end.
  const [showDone, setShowDone] = useState(false)
  const section = (title: TextKey, rows: readonly WorkBoardItem[]) => rows.length === 0 ? null : (
    <section className="dsh-ui-stack" aria-label={t(locale, title)}>
      <span className="dsh-ui-meta dsh-dot-section-title">{t(locale, title)} · {rows.length}</span>
      {rows.map(row => <WorkRow key={row.id} locale={locale} item={row} pending={pending} onAccept={onAccept} onReject={onReject} onAnswer={onAnswer} onResume={onResume} {...onForceRelease ? { onForceRelease } : {}} {...onIntegrate ? { onIntegrate } : {}} {...onRead ? { onRead } : {}} {...onOpenSession ? { onOpenSession } : {}} />)}
    </section>
  )
  return (
    <div className={BOARD_ROOT} data-work-board="">
      <div className="dsh-ui-stack">
        {notice ? <div className="dsh-ui-error" role="alert">{notice}</div> : null}
        {!suppressEmptyHint && items.length === 0 && filter === 'all' ? <p className="dsh-ui-hint">{t(locale, 'workEmpty')}</p> : null}
        {filter !== 'active' ? section('workNeedsHuman', groups.needsHuman) : null}
        {filter !== 'waiting' ? section('workActive', groups.active) : null}
        {filter === 'all' && groups.done.length > 0 ? (
          <section className="dsh-ui-stack" aria-label={t(locale, 'workDone')}>
            <Button variant="ghost" size="sm" className="dsh-dot-fold" aria-expanded={showDone} onClick={() => setShowDone(open => !open)}>
              {t(locale, 'workDone')} · {groups.done.length}
            </Button>
            {showDone ? groups.done.slice(0, FINISHED_SHOWN).map(row => <WorkRow key={row.id} locale={locale} item={row} pending={pending} onAccept={onAccept} onReject={onReject} onAnswer={onAnswer} onResume={onResume} {...onForceRelease ? { onForceRelease } : {}} {...onIntegrate ? { onIntegrate } : {}} {...onRead ? { onRead } : {}} {...onOpenSession ? { onOpenSession } : {}} />) : null}
          </section>
        ) : null}
      </div>
    </div>
  )
}

function factLabel(locale: CopyLocale, group: 'kind' | 'phase' | 'verdict' | 'check' | 'delivery' | 'dispatch' | 'change', value: string): string {
  const key = workFactKey(group, value)
  return key ? t(locale, key) : value
}

const PREVIEW_LIMIT = 65_536

type SourceBody = { readonly ok: true; readonly body: string; readonly truncated: boolean; readonly totalBytes?: number } | { readonly ok: false; readonly message: string; readonly code?: string }
type FullBody = { readonly phase: 'loading' } | { readonly phase: 'ready'; readonly body: string } | { readonly phase: 'error'; readonly message: string }
type SourcePane = 'evidence' | 'files'
/** Delivered files default to the baseline diff; 'full' is the whole delivered body. */
type FileView = 'diff' | 'full'
type SourceSlot = { readonly identity: string; readonly loaded: Readonly<Record<string, SourceBody>>; readonly full: Readonly<Record<string, FullBody>>; readonly views: Readonly<Record<string, FileView>>; readonly denied: Readonly<Record<string, string>> }

function previewFrom(result: { readonly body: string; readonly truncated?: boolean; readonly totalBytes?: number }, cap = true): SourceBody {
  const cut = cap && result.body.length > PREVIEW_LIMIT
  const body = cut ? `${result.body.slice(0, PREVIEW_LIMIT)}\n… [truncated]` : result.body
  const truncated = cut || result.truncated === true
  return { ok: true, body, truncated, ...(typeof result.totalBytes === 'number' ? { totalBytes: result.totalBytes } : {}) }
}

function exclusionReason(locale: CopyLocale, reason: string): string {
  if (reason === 'ignored directory') return t(locale, 'workExcludeDir')
  if (reason === 'ignored file') return t(locale, 'workExcludeFile')
  if (reason === 'symlink' || reason.startsWith('symlink:')) {
    const target = reason.startsWith('symlink:') ? reason.slice('symlink:'.length) : ''
    const label = t(locale, 'workExcludeLink')
    return target ? `${label} → ${target}` : label
  }
  return reason
}

function WorkFacts({ locale, item, onRead, onOpenSession, onQuote }: {
  readonly locale: CopyLocale
  readonly item: WorkBoardItem
  readonly onRead?: WorkRead
  readonly onOpenSession?: (sessionId: string) => void
  /** Appends a `path:line text` quote to the shared send-back note; hidden without a send-back action. */
  readonly onQuote?: (line: string) => void
}) {
  const verification = item.verification
  const checks = verification?.checks ?? []
  const changes = verification?.changes ?? []
  const exclusions = verification?.exclusions ?? []
  const outOfScope = verification?.outOfScopePaths ?? []
  const evidence = [...new Set(checks.flatMap(check => check.evidenceRefs))]
  const evidenceKey = evidence.join('\n')
  const changeKey = changes.map(change => `${change.kind}:${change.path}`).join('\n')
  const verificationId = verification?.id ?? ''
  const inputRef = verification?.inputRef ?? ''
  const inputRevision = verification?.inputRevision ?? 0
  const changeInputRef = item.inputRef
  const changeRevision = item.revision
  const identity = verificationId ? `${item.id}|${changeInputRef}|${changeRevision}|${verificationId}|${inputRef}|${inputRevision}` : ''
  const [slot, setSlot] = useState<SourceSlot>({ identity: '', loaded: {}, full: {}, views: {}, denied: {} })
  const [pane, setPane] = useState<SourcePane>('evidence')
  // Sources are read only once the human opens this card's details: a closed card costs no request and no preview text.
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set(
    changes.length > 1 ? changes.slice(1).map(c => `change:${c.path}`) : [],
  ))
  useEffect(() => {
    setCollapsed(new Set(changes.length > 1 ? changes.slice(1).map(c => `change:${c.path}`) : []))
  }, [identity, changeKey, changes.length])
  const toggleSource = useCallback((key: string) => {
    setCollapsed(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key); else next.add(key)
      return next
    })
  }, [])
  const loaded = slot.identity === identity ? slot.loaded : {}
  const fullState = slot.identity === identity ? slot.full : {}
  const views = slot.identity === identity ? slot.views : {}
  const denied = slot.identity === identity ? slot.denied : {}
  const fileView = (path: string, kind?: string): FileView => kind === 'deleted' ? 'diff' : views[path] ?? 'diff'
  const fullFlights = useRef(new Set<string>())
  const slotRef = useRef(slot)
  slotRef.current = slot
  const life = useRef(0)
  useEffect(() => () => { life.current += 1 }, [])
  const loadSource = useCallback((kind: 'evidence' | 'change', ref: string, token: string, view?: 'diff', isCancelled?: () => boolean) => {
    if (!onRead || !verificationId) return
    const key = view === 'diff' ? `diff:${ref}` : `${kind}:${ref}`
    const snapshot = life.current
    void onRead({ id: item.id, kind, ref, verificationId, inputRef, inputRevision, ...(view ? { view } : {}) }).then(result => {
      if (isCancelled?.() || life.current !== snapshot) return
      // Diff bodies stay whole: both sides are already capped server-side.
      const row = previewFrom(result, view !== 'diff')
      setSlot(current => current.identity === token ? { ...current, loaded: { ...current.loaded, [key]: row } } : current)
    }, failure => {
      if (isCancelled?.() || life.current !== snapshot) return
      const message = failure instanceof Error ? failure.message : String(failure)
      const code = typeof (failure as { readonly code?: unknown })?.code === 'string' ? (failure as { readonly code: string }).code : undefined
      setSlot(current => current.identity === token ? { ...current, loaded: { ...current.loaded, [key]: { ok: false, message, ...(code ? { code } : {}) } } } : current)
      // A diff that refuses (binary or too large) falls back to the full body.
      if (view === 'diff' && code === 'dot/invalid') {
        setSlot(current => current.identity === token ? { ...current, views: { ...current.views, [ref]: 'full' }, denied: { ...current.denied, [ref]: message } } : current)
        loadSource(kind, ref, token, undefined, isCancelled)
      }
    })
  }, [onRead, item.id, verificationId, inputRef, inputRevision])
  // A folded row has to open on the first click. Treating "not loaded yet" as
  // "only retry the read" leaves a slow or failed preview inside display:none,
  // so the chevron never expands and the error stays unreachable.
  const onSourceHeadClick = (event: MouseEvent<HTMLAnchorElement>, kind: 'evidence' | 'change', ref: string, key: string, isCollapsed: boolean, view?: 'diff') => {
    event.preventDefault()
    const loadedKey = view === 'diff' ? `diff:${ref}` : `${kind}:${ref}`
    const needsLoad = Boolean(identity) && loaded[loadedKey]?.ok !== true
    if (needsLoad) loadSource(kind, ref, identity, view)
    if (isCollapsed || !needsLoad) toggleSource(key)
  }
  const setFileView = (path: string, view: FileView) => {
    setSlot(current => current.identity === identity ? { ...current, views: { ...current.views, [path]: view } } : current)
    const key = view === 'diff' ? `diff:${path}` : `change:${path}`
    if (loaded[key]?.ok !== true) loadSource('change', path, identity, view === 'diff' ? 'diff' : undefined)
  }
  const loadFull = useCallback((kind: 'evidence' | 'change', ref: string, token: string) => {
    if (!onRead || !verificationId || !token) return
    const key = `${kind}:${ref}`
    const flight = `${token}\0${key}`
    if (fullFlights.current.has(flight)) return
    fullFlights.current.add(flight)
    const snapshot = life.current
    setSlot(current => current.identity === token ? { ...current, full: { ...current.full, [key]: { phase: 'loading' } } } : current)
    void onRead({ id: item.id, kind, ref, verificationId, inputRef, inputRevision, forceFull: true }).then(result => {
      fullFlights.current.delete(flight)
      if (life.current !== snapshot) return
      setSlot(current => current.identity === token ? { ...current, full: { ...current.full, [key]: { phase: 'ready', body: result.body } } } : current)
    }, failure => {
      fullFlights.current.delete(flight)
      if (life.current !== snapshot) return
      const message = failure instanceof Error ? failure.message : String(failure)
      setSlot(current => current.identity === token ? { ...current, full: { ...current.full, [key]: { phase: 'error', message } } } : current)
    })
  }, [onRead, item.id, verificationId, inputRef, inputRevision])
  useEffect(() => {
    if (!open || !onRead || !verificationId) return
    let cancel = false
    const token = identity
    setSlot(current => current.identity === token ? current : { identity: token, loaded: {}, full: {}, views: {}, denied: {} })
    const evidenceJobs = evidenceKey.split('\n').filter(Boolean).map(ref => ({ kind: 'evidence' as const, ref, view: undefined as 'diff' | undefined }))
    const changeJobs = changeKey.split('\n').filter(Boolean).map(row => ({ kind: 'change' as const, ref: row.slice(row.indexOf(':') + 1), view: 'diff' as const }))
    // Reopening keeps what was already read; queue missing sources with bounded concurrency.
    const known = slotRef.current.identity === token ? slotRef.current.loaded : {}
    const pendingJobs = [...evidenceJobs, ...changeJobs].filter(job => known[job.view === 'diff' ? `diff:${job.ref}` : `${job.kind}:${job.ref}`]?.ok !== true)
    let cursor = 0
    // A refused diff's Full fallback read runs inside this same job, so a
    // worker never starts the next file while its fallback is still reading.
    const readJob = async (job: { kind: 'evidence' | 'change'; ref: string; view?: 'diff' }) => {
      const key = job.view === 'diff' ? `diff:${job.ref}` : `${job.kind}:${job.ref}`
      const snapshot = life.current
      try {
        const result = await onRead({ id: item.id, kind: job.kind, ref: job.ref, verificationId, inputRef, inputRevision, ...(job.view ? { view: job.view } : {}) })
        if (cancel || life.current !== snapshot) return
        const row = previewFrom(result, job.view !== 'diff')
        setSlot(current => current.identity === token ? { ...current, loaded: { ...current.loaded, [key]: row } } : current)
      } catch (failure) {
        if (cancel || life.current !== snapshot) return
        const message = failure instanceof Error ? failure.message : String(failure)
        const code = typeof (failure as { readonly code?: unknown })?.code === 'string' ? (failure as { readonly code: string }).code : undefined
        setSlot(current => current.identity === token ? { ...current, loaded: { ...current.loaded, [key]: { ok: false, message, ...(code ? { code } : {}) } } } : current)
        if (job.view === 'diff' && code === 'dot/invalid') {
          setSlot(current => current.identity === token ? { ...current, views: { ...current.views, [job.ref]: 'full' }, denied: { ...current.denied, [job.ref]: message } } : current)
          await readJob({ kind: job.kind, ref: job.ref })
        }
      }
    }
    const pump = async () => {
      while (!cancel && cursor < pendingJobs.length) await readJob(pendingJobs[cursor++]!)
    }
    for (let worker = 0; worker < Math.min(4, pendingJobs.length); worker++) void pump()
    return () => { cancel = true }
  }, [open, onRead, loadSource, evidenceKey, changeKey, identity, verificationId])
  const outcome = (kind: 'evidence' | 'change', ref: string) => {
    const key = `${kind}:${ref}`
    const row = loaded[key]
    if (!row) return null
    if (!row.ok) {
      const stale = /not bound|not a delivered|no current verification/.test(row.message)
      const missing = /missing|empty|deleted/.test(row.message)
      return (
        <div className="dsh-dot-work-source-note">
          <p role="alert">{stale ? t(locale, 'workEvidenceStale') : missing ? t(locale, 'workEvidenceMissing') : `${t(locale, 'workEvidenceFailed')}${row.message}`}</p>
          <Button variant="ghost" size="sm" onClick={() => loadSource(kind, ref, identity)}>{t(locale, 'workEvidenceRetry')}</Button>
        </div>
      )
    }
    if (inputRef !== changeInputRef || inputRevision !== changeRevision) return null
    const full = fullState[key]
    if (full?.phase === 'ready') return <pre className="dsh-dot-work-pre" data-evidence-body={key}>{full.body}</pre>
    const loading = full?.phase === 'loading'
    const failed = full?.phase === 'error'
    const bytes = row.totalBytes === undefined ? '' : ` (${row.totalBytes} bytes)`
    return (
      <>
        <pre className="dsh-dot-work-pre" data-evidence-body={key}>{row.body}</pre>
        {row.truncated || loading || failed ? (
          <Button variant="ghost" size="sm" disabled={loading} aria-busy={loading || undefined} onClick={() => loadFull(kind, ref, identity)}>
            {loading ? t(locale, 'workEvidenceLoading') : failed ? t(locale, 'workEvidenceRetry') : `${t(locale, 'workEvidenceFull')}${bytes}`}
          </Button>
        ) : null}
        {full?.phase === 'error' ? <p role="alert">{`${t(locale, 'workEvidenceFailed')}${full.message}`}</p> : null}
      </>
    )
  }
  const evidenceKeys = evidence.map(ref => `evidence:${ref}`)
  const fileKeys = changes.map(c => `change:${c.path}`)
  const evidenceLabel = (ref: string) => {
    const parsed = parseEvidenceRef(ref)
    if (parsed?.kind === 'run') return parsed.scenario ? `${parsed.runId} report · ${parsed.scenario}` : `${parsed.runId} report`
    if (parsed?.kind === 'file') return parsed.path
    return ref
  }
  const evidencePane = evidence.length === 0 ? null : evidence.map(ref => {
    const key = `evidence:${ref}`
    const isCollapsed = collapsed.has(key)
    return (
      <div key={ref} className="dsh-dot-work-source">
        <a className="dsh-dot-work-source-head" href={`#evidence-${encodeURIComponent(ref)}`} data-evidence-ref={ref} aria-expanded={!isCollapsed} onClick={event => onSourceHeadClick(event, 'evidence', ref, key, isCollapsed)}>
          <span className="dsh-dot-work-chevron" aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
          <FileGlyph />
          <span>{t(locale, 'workEvidence')} {evidenceLabel(ref)}</span>
        </a>
        <div className="dsh-dot-work-source-body" data-collapsed={isCollapsed ? '' : undefined}>{outcome('evidence', ref)}</div>
      </div>
    )
  })
  const fileOutcome = (change: WorkChangeView) => {
    const view = fileView(change.path, change.kind)
    if (view === 'diff') {
      const key = `diff:${change.path}`
      const row = loaded[key]
      if (!row) return null
      if (!row.ok) {
        const stale = /not bound|not a delivered|no current verification/.test(row.message)
        const missing = /missing|empty|deleted/.test(row.message)
        return (
          <div className="dsh-dot-work-source-note">
            <p role="alert">{stale ? t(locale, 'workEvidenceStale') : missing ? t(locale, 'workEvidenceMissing') : `${t(locale, 'workEvidenceFailed')}${row.message}`}</p>
            <Button variant="ghost" size="sm" onClick={() => loadSource('change', change.path, identity, 'diff')}>{t(locale, 'workEvidenceRetry')}</Button>
          </div>
        )
      }
      if (inputRef !== changeInputRef || inputRevision !== changeRevision) return null
      return <DiffView locale={locale} path={change.path} body={row.body} {...onQuote ? { onQuote } : {}} />
    }
    return <>{denied[change.path] ? <p className="dsh-ui-hint">{denied[change.path]}</p> : null}{outcome('change', change.path)}</>
  }
  const filesPane = changes.length === 0 ? null : changes.map(change => {
    const key = `change:${change.path}`
    const isCollapsed = collapsed.has(key)
    const view = fileView(change.path, change.kind)
    return (
      <div key={change.path} className="dsh-dot-work-source">
        <a className="dsh-dot-work-source-head" href={`#change-${encodeURIComponent(change.path)}`} data-change-path={change.path} aria-expanded={!isCollapsed} onClick={event => onSourceHeadClick(event, 'change', change.path, key, isCollapsed, view === 'diff' ? 'diff' : undefined)}>
          <span className="dsh-dot-work-chevron" aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
          <FileGlyph />
          <span>{change.path}</span>
          <Tag tone={change.kind === 'deleted' ? 'danger' : change.kind === 'added' ? 'success' : 'info'}>{factLabel(locale, 'change', change.kind)}</Tag>
        </a>
        <div className="dsh-dot-work-source-body" data-collapsed={isCollapsed ? '' : undefined}>
          <span className="dsh-dot-work-view" role="group" aria-label={t(locale, 'workFileView')}>
            <button type="button" data-active={view === 'diff' ? '' : undefined} onClick={() => setFileView(change.path, 'diff')}>{t(locale, 'workViewDiff')}</button>
            <button type="button" data-active={view === 'full' ? '' : undefined} disabled={change.kind === 'deleted'} onClick={() => setFileView(change.path, 'full')}>{t(locale, 'workViewFull')}</button>
          </span>
          {isCollapsed ? null : fileOutcome(change)}
        </div>
      </div>
    )
  })
  const shownPane = evidencePane && filesPane ? pane : evidencePane ? 'evidence' : 'files'
  const activeKeys = shownPane === 'evidence' ? evidenceKeys : fileKeys
  const anyCollapsed = activeKeys.some(key => collapsed.has(key))
  const toggleAllActive = () => {
    setCollapsed(prev => {
      const next = new Set(prev)
      if (anyCollapsed) { for (const key of activeKeys) next.delete(key) }
      else { for (const key of activeKeys) next.add(key) }
      return next
    })
  }
  const review = item.runs.find(run => run.kind === 'review')
  return (
    <details className="dsh-dot-work-facts" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{t(locale, 'workDetails')}</summary>
      <div className="dsh-dot-work-facts-body">
        {item.summary ? <p className="dsh-dot-work-summary"><span className="dsh-ui-meta">{t(locale, 'workSummary')}</span> {item.summary}</p> : null}
        {checks.length > 0 ? (
          <div className="dsh-dot-work-list">
            {checks.map(check => (
              <div key={check.requirementRef} className="dsh-dot-work-check">
                <span className="dsh-dot-work-check-ref">{check.requirementRef}</span>
                {check.note ? <span className="dsh-dot-work-check-note">{check.note}</span> : <span className="dsh-ui-spacer" />}
                <Tag tone={workFactTone(check.verdict)}>{factLabel(locale, 'check', check.verdict)}</Tag>
              </div>
            ))}
          </div>
        ) : null}
        {item.evidence && item.evidence.length > 0 ? (
          <EvidenceChain locale={locale} entries={item.evidence} runs={item.runs} {...onOpenSession ? { onOpenSession } : {}} />
        ) : null}
        {(evidencePane && filesPane) || activeKeys.length > 1 ? (
          <div className="dsh-dot-work-pane-bar">
            {evidencePane && filesPane ? <SourceTabs locale={locale} value={pane} evidence={evidence.length} files={changes.length} onChange={setPane} /> : (!evidencePane && filesPane ? <span className="dsh-ui-meta">{t(locale, 'workFiles')}</span> : <span />)}
            {activeKeys.length > 1 ? (
              <Button variant="ghost" size="sm" onClick={toggleAllActive}>
                {t(locale, anyCollapsed ? 'workSourceExpandAll' : 'workSourceCollapseAll')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {evidencePane ? <div className="dsh-dot-work-pane" hidden={shownPane !== 'evidence'}>{evidencePane}</div> : null}
        {filesPane ? <div className="dsh-dot-work-pane" hidden={shownPane !== 'files'}>{!evidencePane && activeKeys.length <= 1 ? <span className="dsh-ui-meta">{t(locale, 'workFiles')}</span> : null}{filesPane}</div> : null}
        <details className="dsh-dot-work-diag">
          <summary>{t(locale, 'workDiagnostics')}</summary>
          <div className="dsh-dot-work-list">
            <span className="dsh-dot-work-facts-line">
              {item.id} · {t(locale, 'workRevision').replace('{n}', String(item.revision))} · {t(locale, 'workInput')} {shortId(item.inputRef)}
              {verification ? ` · ${t(locale, 'workVerification')} ${verification.id}` : ''}
              {verification?.subjectKey ? ` · ${t(locale, 'workSubject')} ${shortId(verification.subjectKey)}` : ''}
            </span>
            {item.runs.map(run => <RunFacts key={run.id} locale={locale} run={run} {...onOpenSession ? { onOpenSession } : {}} />)}
            {review ? <span className="dsh-dot-work-facts-line">{t(locale, 'workReview')} {review.id}</span> : null}
            {item.closeout ? <span className="dsh-dot-work-facts-line">{t(locale, 'workCloseout')} {item.closeout.verificationId}</span> : null}
            {item.blockers.length > 0 ? <span className="dsh-dot-work-facts-line">{t(locale, 'workBlockers')} {item.blockers.join(', ')}</span> : null}
            {outOfScope.length > 0 ? <p className="dsh-dot-work-summary"><span className="dsh-ui-meta">{t(locale, 'workOutOfScope')}</span>{outOfScope.map(path => ` · ${path}`)}</p> : null}
            {exclusions.length > 0 ? (
              <p className="dsh-dot-work-summary">
                <span className="dsh-ui-meta">{t(locale, 'workExcluded')}</span>
                {exclusions.map((ex, index) => <span key={`${ex.path}\0${index}`}>{` · ${ex.path} (${exclusionReason(locale, ex.reason)})`}</span>)}
              </p>
            ) : null}
          </div>
        </details>
      </div>
    </details>
  )
}

function SourceTabs({ locale, value, evidence, files, onChange }: { locale: CopyLocale; value: SourcePane; evidence: number; files: number; onChange: (next: SourcePane) => void }) {
  const baseId = useId()
  const items = useMemo(() => ([
    { id: `${baseId}-evidence`, panelId: `${baseId}-evidence-panel`, value: 'evidence', label: `${t(locale, 'workEvidence')} (${evidence})` },
    { id: `${baseId}-files`, panelId: `${baseId}-files-panel`, value: 'files', label: `${t(locale, 'workFiles')} (${files})` },
  ]) as unknown as readonly [SegmentedTab<SourcePane>, ...SegmentedTab<SourcePane>[]], [baseId, locale, evidence, files])
  return <SegmentedTabs<SourcePane> size="sm" label={t(locale, 'workDetails')} items={items} value={value} onChange={onChange} />
}

interface DiffLine {
  readonly kind: 'hunk' | 'line' | 'meta'
  readonly sign?: 'ctx' | 'add' | 'del'
  readonly oldNo?: number
  readonly newNo?: number
  readonly text: string
}

/** Split a unified patch into renderable rows; `old`/`new` numbers fill the gutters. */
function parsePatch(body: string): DiffLine[] {
  const rows: DiffLine[] = []
  let oldNo = 0
  let newNo = 0
  let inHunks = false
  // The patch ends with a newline; its trailing empty split is not a row.
  const lines = body.split('\n')
  if (lines.at(-1) === '') lines.pop()
  for (const raw of lines) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) {
      inHunks = true
      oldNo = Number(hunk[1])
      newNo = Number(hunk[2])
      rows.push({ kind: 'hunk', text: raw })
      continue
    }
    // ---/+++/Index:/=== are file headers only before the first hunk; inside a
    // hunk a removed '-- x' or added '++ x' line must not be swallowed as one.
    if (!inHunks) { rows.push({ kind: 'meta', text: raw }); continue }
    if (raw.startsWith('\\')) { rows.push({ kind: 'hunk', text: raw }); continue }
    if (raw.startsWith('-')) { rows.push({ kind: 'line', sign: 'del', oldNo: oldNo++, text: raw.slice(1) }); continue }
    if (raw.startsWith('+')) { rows.push({ kind: 'line', sign: 'add', newNo: newNo++, text: raw.slice(1) }); continue }
    rows.push({ kind: 'line', sign: 'ctx', oldNo: oldNo++, newNo: newNo++, text: raw.startsWith(' ') ? raw.slice(1) : raw })
  }
  return rows
}

const DIFF_LINE_LIMIT = 2_000

function DiffView({ locale, path, body, onQuote }: { readonly locale: CopyLocale; readonly path: string; readonly body: string; readonly onQuote?: (line: string) => void }) {
  // File header rows (Index:/===/---/+++) never render, so they must not count
  // toward the truncation numbers either.
  const rows = useMemo(() => parsePatch(body).filter(row => row.kind !== 'meta'), [body])
  // A huge delivery would otherwise mount tens of thousands of rows at once.
  const [all, setAll] = useState(false)
  const capped = !all && rows.length > DIFF_LINE_LIMIT
  const shown = capped ? rows.slice(0, DIFF_LINE_LIMIT) : rows
  return (
    <div className="dsh-dot-work-diff-wrap">
    <div className="dsh-dot-work-diff" data-diff-body={path}>
      {shown.map((row, index) => row.kind === 'line' ? (
        <div key={index} className="dsh-dot-work-diff-line" data-sign={row.sign}>
          <span className="dsh-dot-work-diff-no">{row.oldNo ?? ''}</span>
          <span className="dsh-dot-work-diff-no">{row.newNo ?? ''}</span>
          <span className="dsh-dot-work-diff-sign">{row.sign === 'add' ? '+' : row.sign === 'del' ? '-' : ''}</span>
          <span className="dsh-dot-work-diff-text">{row.text}</span>
          {onQuote ? (
            <button
              type="button"
              className="dsh-dot-work-diff-quote"
              title={t(locale, 'workQuoteLine')}
              aria-label={t(locale, 'workQuoteLine')}
              onClick={() => onQuote(`${path}:${row.sign === 'del' ? row.oldNo : row.newNo} ${row.text.slice(0, 200)}`)}
            >“</button>
          ) : null}
        </div>
      ) : row.kind === 'meta' ? null : (
        <div key={index} className="dsh-dot-work-diff-hunk">{row.text}</div>
      ))}
    </div>
    {capped ? (
      <div className="dsh-dot-work-diff-trunc">
        <span className="dsh-dot-work-diff-trunc-text">
          {t(locale, 'workDiffTruncated').replace('{shown}', String(DIFF_LINE_LIMIT)).replace('{total}', String(rows.length))}
        </span>
        <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
          {t(locale, 'workDiffShowAll')}
        </Button>
      </div>
    ) : null}
    </div>
  )
}

function FileGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 1.8H4.2a1 1 0 0 0-1 1v10.4a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.6z" />
      <path d="M9 1.8v3.8h3.8" />
    </svg>
  )
}

/** Tooltip body for a finished run: the usage breakdown the Context panel names. */
function runUsageTip(locale: CopyLocale, usage: NonNullable<WorkRunView['usage']>): string {
  return [
    `${t(locale, 'ctxInput')} ${formatTokens(usage.input)}`,
    `${t(locale, 'ctxCacheRead')} ${formatTokens(usage.cacheRead)}`,
    `${t(locale, 'ctxCacheWrite')} ${formatTokens(usage.cacheWrite)}`,
    `${t(locale, 'ctxOutput')} ${formatTokens(usage.output)}`,
  ].join(' · ')
}

/** Elapsed time of a live run, re-rendered at most once per 30s. */
function LiveElapsed({ startedAt }: { readonly startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const handle = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(handle)
  }, [])
  return <>{formatDuration(Math.max(0, now - startedAt))}</>
}

function EvidenceChain({ locale, entries, runs, onOpenSession }: {
  readonly locale: CopyLocale
  readonly entries: readonly EvidenceEntry[]
  readonly runs: readonly WorkRunView[]
  readonly onOpenSession?: (sessionId: string) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const runSessions = useMemo(() => {
    const map = new Map<string, string>()
    for (const run of runs) if (run.sessionId) map.set(run.id, run.sessionId)
    return map
  }, [runs])
  const hidden = entries.length > EVIDENCE_CHAIN_SHOWN && !showAll ? entries.length - EVIDENCE_CHAIN_SHOWN : 0
  const visible = hidden > 0 ? entries.slice(hidden) : entries
  const citeChip = (cite: string) => {
    const runId = cite.startsWith('run:') ? cite.slice(4).split('#')[0]! : undefined
    const sessionId = runId ? runSessions.get(runId) : undefined
    if (sessionId && onOpenSession) {
      return (
        <button key={cite} type="button" className="dsh-dot-work-session-link" onClick={() => onOpenSession(sessionId)}>
          {cite}
        </button>
      )
    }
    return <code key={cite} className="dsh-dot-work-evidence-cite">{cite}</code>
  }
  return (
    <section className="dsh-dot-work-evidence" aria-label={t(locale, 'workEvidenceChain')}>
      <span className="dsh-ui-meta">{t(locale, 'workEvidenceChain')}</span>
      <ol className="dsh-dot-work-evidence-list">
        {visible.map(entry => {
          const actorSession = entry.actor.startsWith('session:') ? entry.actor.slice('session:'.length) : undefined
          return (
            <li key={entry.pointer} className="dsh-dot-work-evidence-row">
              <Tag tone={EVIDENCE_ROLE_TONE[entry.role]}>{t(locale, EVIDENCE_ROLE_KEY[entry.role])}</Tag>
              {actorSession && onOpenSession ? (
                <button type="button" className="dsh-dot-work-session-link" onClick={() => onOpenSession(actorSession)}>
                  {entry.pointer}
                </button>
              ) : (
                <code className="dsh-dot-work-evidence-pointer">{entry.pointer}</code>
              )}
              <span className="dsh-dot-work-evidence-label">{entry.label}</span>
              {entry.cites.length > 0 ? <span className="dsh-dot-work-evidence-cites">{entry.cites.map(citeChip)}</span> : null}
            </li>
          )
        })}
      </ol>
      {hidden > 0 ? (
        <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
          {fillText(t(locale, 'workEvidenceShowAll'), { count: String(entries.length) })}
        </Button>
      ) : null}
    </section>
  )
}

function RunFacts({ locale, run, onOpenSession }: { readonly locale: CopyLocale; readonly run: WorkRunView; readonly onOpenSession?: (sessionId: string) => void }) {
  const paths = scopeText(run.writeScope)
  const exclusive = run.writeScope?.kind === 'workspace-exclusive'
  const runBgJobs = backgroundJobCount([run])
  return (
    <div className="dsh-dot-work-run">
      <span className="dsh-dot-work-run-line">
        <span className="dsh-dot-work-mono">{run.id}</span> {factLabel(locale, 'kind', run.kind)}/{factLabel(locale, 'phase', run.phase)}
        {run.writeScope ? ` · ${t(locale, 'workScope')} ${exclusive ? t(locale, 'workScopeExclusive') : paths || t(locale, 'workScopeNone')}` : ''}
        {run.usage ? (
          <>
            {' · '}
            <Tooltip label={runUsageTip(locale, run.usage)} side="top">
              <span>{formatTokens(totalUsage(run.usage))} {t(locale, 'workTokens')}{run.wallMs !== undefined ? ` · ${formatDuration(run.wallMs)}` : ''}</span>
            </Tooltip>
          </>
        ) : run.startedAt !== undefined ? (
          <>
            {' · '}
            <span>{t(locale, 'workStatusRunning')} <LiveElapsed startedAt={run.startedAt} /></span>
          </>
        ) : null}
        {runBgJobs > 0 ? (
          <>
            {' · '}
            <span>{fillText(t(locale, 'workBackgroundJobs'), { count: String(runBgJobs) })}</span>
          </>
        ) : null}
        {run.sessionId && onOpenSession ? (
          <>
            {' · '}
            <button type="button" className="dsh-dot-work-session-link" onClick={() => onOpenSession(run.sessionId!)}>
              {t(locale, 'workOpenSession')} ↗
            </button>
          </>
        ) : null}
      </span>
      {(run.deliveries ?? []).map(delivery => (
        <span key={delivery.id} className="dsh-dot-work-run-line">
          <span className="dsh-dot-work-mono">{delivery.id}</span> <Tag tone={workFactTone(delivery.status)}>{factLabel(locale, 'delivery', delivery.status)}</Tag>
          {delivery.contentRef ? ` ${delivery.contentRef}` : ''}
          {delivery.evidence ? ` · ${t(locale, 'workEvidence')} ${delivery.evidence}` : ''}
        </span>
      ))}
    </div>
  )
}

function LinkChip({ locale, link, now }: { readonly locale: CopyLocale; readonly link: WorkLinkView; readonly now: number }) {
  const label = `${link.repo}${link.number !== undefined ? `#${link.number}` : `@${link.branch}`}`
  const event = link.lastEvent
  const inner = <>
    {label}
    {event ? ` · ${event.title || event.type} ${t(locale, 'workLinkAgo').replace('{t}', formatAge(Math.max(0, now - event.at)))}` : ''}
    {link.state === 'merged' ? <Tag tone="success">{t(locale, 'workLinkMerged')}</Tag> : null}
    {link.state === 'closed' ? <Tag tone="quiet">{t(locale, 'workLinkClosed')}</Tag> : null}
  </>
  return link.url
    ? <a className="dsh-dot-work-link" href={link.url} target="_blank" rel="noreferrer">{inner}</a>
    : <span className="dsh-dot-work-link">{inner}</span>
}

function itemDot(item: WorkBoardItem, needsHuman: boolean): StateDotState {
  if (item.status === 'done') return 'done'
  if (item.status === 'cancelled') return 'idle'
  if (item.status === 'rework') return 'error'
  if (needsHuman || item.status === 'unverified' || item.status === 'review') return 'warning'
  if (item.status === 'waiting') return 'idle'
  return 'ongoing'
}

function WorkRow({ locale, item, pending, onAccept, onReject, onAnswer, onResume, onForceRelease, onIntegrate, onRead, onOpenSession }: {
  readonly locale: CopyLocale
  readonly item: WorkBoardItem
  readonly pending: readonly PendingGlance[]
  readonly onAccept: (payload: WorkAcceptPayload) => void
  readonly onReject: (payload: WorkRejectPayload) => void
  readonly onAnswer: (payload: { readonly id: string; readonly allow: boolean; readonly note?: string }) => void
  readonly onResume: (payload: { readonly id: string }) => void
  readonly onForceRelease?: (payload: { readonly id: string }) => void
  readonly onIntegrate?: (payload: WorkIntegratePayload) => Promise<void>
  readonly onRead?: WorkRead
  readonly onOpenSession?: (sessionId: string) => void
}) {
  const [rejectMode, setRejectMode] = useState<'reject' | 'look' | undefined>()
  const [rejectNote, setRejectNote] = useState('')
  const [releaseArmed, setReleaseArmed] = useState(false)
  const [integrateBusy, setIntegrateBusy] = useState(false)
  const [integrateError, setIntegrateError] = useState<string>()
  const [discardArmed, setDiscardArmed] = useState(false)
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const accept = acceptPayload(item)
  const reject = rejectPayload(item)
  const resume = resumePayload(item)
  const forceRelease = onForceRelease ? forceReleasePayload(item) : undefined
  const look = lookRequest(item, pending)
  const lookOpen = Boolean(look && look !== 'stale' && look !== 'withdrawn')
  const latestSessionId = useMemo(() => [...item.runs].reverse().find(run => Boolean(run.sessionId))?.sessionId, [item.runs])
  const integrates = onIntegrate ? integrateActions(item) : []
  const runIntegrate = async (mode: 'merge' | 'keep' | 'discard') => {
    if (!onIntegrate || integrateBusy) return
    setIntegrateBusy(true)
    setIntegrateError(undefined)
    try { await onIntegrate({ id: item.id, mode }) }
    catch (failure) { setIntegrateError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setIntegrateBusy(false); setDiscardArmed(false) }
  }
  const actions = lookOpen || accept || reject || resume || forceRelease || integrates.length > 0 || Boolean(latestSessionId && onOpenSession)
  const delivery = item.runs.flatMap(run => run.deliveries ?? []).at(-1)
  const retry = highlightedRetry(item.runs)
  const bgJobs = backgroundJobCount(item.runs)
  useEffect(() => {
    if (rejectMode === 'reject' && !reject) { setRejectMode(undefined); setRejectNote('') }
    if (rejectMode === 'look' && !lookOpen) { setRejectMode(undefined); setRejectNote('') }
  }, [rejectMode, reject, lookOpen])
  // The force-release arm clears itself on unmount or when the item changes.
  useEffect(() => {
    setReleaseArmed(false)
    return () => { if (releaseTimer.current !== undefined) clearTimeout(releaseTimer.current) }
  }, [item.id])
  const sendBack = Boolean(reject) || lookOpen
  const quoteInNote = sendBack ? (line: string) => {
    setRejectMode(mode => mode ?? (reject ? 'reject' : 'look'))
    setRejectNote(prev => prev ? `${prev}\n${line}` : line)
  } : undefined
  const disarmRelease = () => {
    if (releaseTimer.current !== undefined) { clearTimeout(releaseTimer.current); releaseTimer.current = undefined }
    setReleaseArmed(false)
  }
  const armRelease = () => {
    setReleaseArmed(true)
    if (releaseTimer.current !== undefined) clearTimeout(releaseTimer.current)
    releaseTimer.current = setTimeout(() => { releaseTimer.current = undefined; setReleaseArmed(false) }, 5000)
  }
  const submitReject = () => {
    const note = rejectNote.trim()
    if (rejectMode === 'look' && lookOpen && typeof look === 'object' && look) {
      onAnswer({ id: look.id, allow: false, ...(note ? { note } : {}) })
    } else if (rejectMode === 'reject' && reject) {
      onReject({ ...reject, ...(note ? { note } : {}) })
    }
    setRejectMode(undefined)
    setRejectNote('')
  }
  return (
    <div className="dsh-dot-work" data-work={item.id} data-status={item.status}>
      <div className="dsh-dot-work-head">
        <StateDot state={itemDot(item, Boolean(accept) || lookOpen)} />
        <div className="dsh-dot-work-main">
          <span className="dsh-dot-work-title">{item.title}</span>
          <span className="dsh-dot-work-meta">
            <Tag tone={STATUS_TONE[item.status]}>{t(locale, STATUS_KEY[item.status])}</Tag>
            {item.priority === 3 ? <Tag tone="warning">{t(locale, 'priorityHigh')}</Tag> : null}
            {retry ? <Tag tone={retry.kind === 'budget' ? 'danger' : 'warning'} className="dsh-dot-work-retry">{fillText(t(locale, 'workRetryBadge'), { count: String(retry.attempts) })}</Tag> : null}
            {bgJobs > 0 ? <Tag tone="quiet" className="dsh-dot-work-jobs">{fillText(t(locale, 'workBackgroundJobs'), { count: String(bgJobs) })}</Tag> : null}
            {item.isolation ? <Tag tone="neutral">worktree · {item.isolation.branch}{item.isolation.state !== 'active' ? ` · ${t(locale, ISOLATION_STATE_KEY[item.isolation.state])}` : ''}</Tag> : null}
            {item.tokens !== undefined && item.tokens > 0 ? (
              <Tag tone="neutral">{formatTokens(item.tokens)} {t(locale, 'workTokens')}{item.wallMs !== undefined ? ` · ${formatDuration(item.wallMs)}` : ''}</Tag>
            ) : null}
            {item.verification ? <Tag tone={workFactTone(item.verification.verdict)}>{t(locale, 'workVerification')} {factLabel(locale, 'verdict', item.verification.verdict)}</Tag> : null}
            {delivery && delivery.status !== 'accepted' ? <Tag tone={workFactTone(delivery.status)}>{t(locale, 'workDispatch')}{locale === 'zh' || locale === 'ja' ? '：' : ': '}{factLabel(locale, 'dispatch', delivery.status)}</Tag> : null}
            {item.links?.map(link => <LinkChip key={link.url ?? `${link.repo}${link.number ?? ''}${link.branch ?? ''}`} locale={locale} link={link} now={Date.now()} />)}
          </span>
        </div>
      </div>
      {actions ? (
        <div className="dsh-dot-work-actions">
          {(lookOpen && typeof look === 'object' && look) || accept || reject || integrates.includes('merge') ? (
            <span className="dsh-dot-work-act-group" data-kind="primary">
              {lookOpen && typeof look === 'object' && look ? <Button variant="primary" size="sm" onClick={() => onAnswer({ id: look.id, allow: true })}>{t(locale, 'workLookAccept')}</Button> : null}
              {lookOpen && typeof look === 'object' && look ? <Button variant="ghost" size="sm" aria-expanded={rejectMode === 'look'} onClick={() => setRejectMode(m => m === 'look' ? undefined : 'look')}>{t(locale, 'workLookReject')}</Button> : null}
              {accept ? <Button variant="primary" size="sm" onClick={() => onAccept(accept)}>{t(locale, 'workAccept')}</Button> : null}
              {reject ? <Button variant="ghost" size="sm" aria-expanded={rejectMode === 'reject'} onClick={() => setRejectMode(m => m === 'reject' ? undefined : 'reject')}>{t(locale, 'workReject')}</Button> : null}
              {integrates.includes('merge') ? <Button variant="primary" size="sm" disabled={integrateBusy} onClick={() => void runIntegrate('merge')}>{t(locale, 'workIntegrateMerge')}</Button> : null}
            </span>
          ) : null}
          {resume || integrates.includes('keep') ? (
            <span className="dsh-dot-work-act-group" data-kind="secondary">
              {resume ? <Button variant="ghost" size="sm" onClick={() => onResume(resume)}>{t(locale, 'workResume')}</Button> : null}
              {integrates.includes('keep') ? <Button variant="ghost" size="sm" disabled={integrateBusy} onClick={() => void runIntegrate('keep')}>{t(locale, 'workIntegrateKeep')}</Button> : null}
            </span>
          ) : null}
          {(forceRelease && onForceRelease) || integrates.includes('discard') ? (
            <span className="dsh-dot-work-act-group" data-kind="danger">
              {forceRelease && onForceRelease ? (
                releaseArmed
                  ? <>
                      <Button variant="primary" size="sm" className="dsh-dot-danger" onClick={() => { disarmRelease(); onForceRelease(forceRelease) }}>{t(locale, 'workForceReleaseConfirm')}</Button>
                      <Button variant="ghost" size="sm" onClick={disarmRelease}>{t(locale, 'workRejectCancel')}</Button>
                    </>
                  : <Button variant="ghost" size="sm" onClick={armRelease}>{t(locale, 'workForceRelease')}</Button>
              ) : null}
              {integrates.includes('discard') ? (
                discardArmed
                  ? <>
                      <Button variant="primary" size="sm" className="dsh-dot-danger" disabled={integrateBusy} onClick={() => void runIntegrate('discard')}>{t(locale, 'workIntegrateDiscardConfirm')}</Button>
                      <Button variant="ghost" size="sm" onClick={() => setDiscardArmed(false)}>{t(locale, 'workRejectCancel')}</Button>
                    </>
                  : <Button variant="ghost" size="sm" disabled={integrateBusy} onClick={() => setDiscardArmed(true)}>{t(locale, 'workIntegrateDiscard')}</Button>
              ) : null}
            </span>
          ) : null}
          {latestSessionId && onOpenSession ? (
            <Button variant="ghost" size="sm" className="dsh-dot-work-open" onClick={() => onOpenSession(latestSessionId)}>
              {t(locale, 'workOpenSession')} ↗
            </Button>
          ) : null}
        </div>
      ) : null}
      {integrateError ? <p className="dsh-ui-hint" role="alert">{integrateError}</p> : null}
      {rejectMode ? (
        <div className="dsh-dot-work-reject-box">
          <Input
            className="dsh-dot-work-reject-input"
            aria-label={t(locale, 'workRejectPlaceholder')}
            placeholder={t(locale, 'workRejectPlaceholder')}
            value={rejectNote}
            onChange={event => setRejectNote(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submitReject() }
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setRejectMode(undefined); setRejectNote('') }
            }}
          />
          <Button variant="primary" size="sm" onClick={submitReject}>{t(locale, 'workRejectConfirm')}</Button>
          <Button variant="ghost" size="sm" onClick={() => { setRejectMode(undefined); setRejectNote('') }}>{t(locale, 'workRejectCancel')}</Button>
        </div>
      ) : null}
      {look === 'stale' ? <p className="dsh-ui-hint">{t(locale, 'workLookStale')}</p> : null}
      {look === 'withdrawn' ? <p className="dsh-ui-hint">{t(locale, 'workLookWithdrawn')}</p> : null}
      <WorkFacts locale={locale} item={item} {...onRead ? { onRead } : {}} {...onOpenSession ? { onOpenSession } : {}} {...quoteInNote ? { onQuote: quoteInNote } : {}} />
    </div>
  )
}
/** Renders the board's work and sends versioned actions. A refusal stays on screen; the parent re-reads the board after every action. */
export function WorkBoardPanel({ locale, api, items, pending, filter = 'all', suppressEmptyHint, onChanged, onOpenSession }: {
  readonly locale: CopyLocale
  readonly api: WorkApi
  readonly items: readonly WorkBoardItem[]
  readonly pending: readonly PendingGlance[]
  readonly filter?: WorkFilter
  readonly suppressEmptyHint?: boolean
  readonly onChanged: () => void
  readonly onOpenSession?: (sessionId: string) => void
}) {
  const [notice, setNotice] = useState<string>()
  const run = (work: Promise<unknown>) => {
    setNotice(undefined)
    void work.then(onChanged, failure => {
      const kind = workFailure(failure instanceof Error ? failure.message : String(failure))
      const text = t(locale, FAILURE_KEY[kind])
      setNotice(kind === 'unknown' ? `${text}${failure instanceof Error ? failure.message : String(failure)}` : text)
      onChanged()
    })
  }
  return (
    <WorkBoard
      locale={locale}
      items={items}
      pending={pending}
      filter={filter}
      {...suppressEmptyHint ? { suppressEmptyHint } : {}}
      {...notice === undefined ? {} : { notice }}
      onAccept={payload => run(api.workAccept(payload))}
      onReject={payload => run(api.workReject(payload))}
      onAnswer={payload => run(api.workAnswer(payload))}
      onResume={payload => run(api.workResume(payload))}
      {...api.workForceRelease ? { onForceRelease: payload => run(api.workForceRelease!(payload)) } : {}}
      {...api.workIntegrate ? { onIntegrate: async payload => { try { await api.workIntegrate!(payload) } finally { onChanged() } } } : {}}
      {...api.workRead ? { onRead: api.workRead } : {}}
      {...onOpenSession ? { onOpenSession } : {}}
    />
  )
}