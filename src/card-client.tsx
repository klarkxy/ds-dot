/** dot's own answer channel around Deep View's shared renderer. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, MarkdownText, Tag, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import { LegacyViewCard, WidgetCard, type Answer, type ButtonHost } from '@klarkxy/dsh-deep-view/widget'
import type { ViewNode } from '@klarkxy/dsh-deep-view/contracts'
import { checkShownView } from '@klarkxy/dsh-deep-view/core'
import { checkedAnswer } from '@klarkxy/dsh-deep-view/answers'
import { uiEn } from '@klarkxy/dsh-deep-view/copy'
import { cardCopy, copyLocale, t as uiT, type CardTextKey, type CopyLocale } from './ui-copy.ts'
import { approvalDisplay, folderName, permissionLabel } from './chat-format.ts'
import { APPROVAL_FENCE_PREFIX, type ApprovalDetail } from './contracts.ts'
import { approvalDenyLabel } from './approval-card.ts'
import { legacyCard } from './cards.ts'
import type { CardComponent } from './chat-panel.tsx'

interface CardLocale {
  getSnapshot(): { active: string }
  subscribe(listener: () => void): () => void
}
const translationKeys = new Map(Object.entries(uiEn).map(([key, english]) => [english, key as CardTextKey]))

const CardButton: ButtonHost = props => <Button {...props} />

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const APPROVAL_FENCE = new RegExp(`</?${escapeRegExp(APPROVAL_FENCE_PREFIX)}[0-9a-f-]+>`, 'gi')
/** Arguments beyond this size skip JSON parsing; the full text stays in the details panel. */
const APPROVAL_ARGS_PARSE_LIMIT = 100_000

/** The text node of an approval card is a fenced dump for the model; the panel shows it only as a fallback. */
function approvalDumpText(view: ViewNode): string {
  if (!Array.isArray(view.children)) return ''
  return view.children
    .filter(child => child.type === 'text')
    .map(child => typeof child.text === 'string' ? child.text : '')
    .join('\n')
    .replace(APPROVAL_FENCE, '')
    .trim()
}

/** approvalDisplay only reads string commands; a shell argv array is joined for display. */
function approvalCommand(args: unknown, fallback: string | undefined): string | undefined {
  if (fallback || args === null || typeof args !== 'object') return fallback
  const command = (args as Record<string, unknown>).command
  if (Array.isArray(command)) return command.map(part => String(part)).join(' ') || undefined
  return undefined
}

/** justification wins over the request reason; a bare sandbox-escalation prefix is already covered by the meta line. */
function approvalReason(detail: ApprovalDetail | null | undefined, justification: string | undefined): string | undefined {
  const reason = justification ?? detail?.reason?.trim()
  const match = /^escalate sandbox to [a-z0-9_-]+(?::\s*([\s\S]+))?$/i.exec(reason ?? '')
  return match ? match[1]?.trim() || undefined : reason
}

/** Structured summary of a pending approval, parsed from the stored request arguments. */
function ApprovalSummary({ detail, dump, locale }: { detail: ApprovalDetail | null | undefined; dump: string; locale: CopyLocale }) {
  const args = useMemo<unknown>(() => {
    if (detail?.arguments === undefined || detail.arguments.length > APPROVAL_ARGS_PARSE_LIMIT) return undefined
    try { return JSON.parse(detail.arguments) } catch { return undefined }
  }, [detail?.arguments])
  const display = approvalDisplay(args)
  const command = approvalCommand(args, display.command)
  const why = approvalReason(detail, display.reason)
  const dir = display.cwd
  const sandbox = permissionLabel(locale, display.permission)
  const designed = args !== undefined && Boolean(command || display.description || why || dir || sandbox)
  return (
    <div className="dsh-dot-approval-summary">
      <div className="dsh-dot-approval-head">
        <Tag tone="warning">{uiT(locale, 'approvalNeeded')}</Tag>
        {detail?.toolName ? <code className="dsh-dot-code-pill">{detail.toolName}</code> : null}
      </div>
      {designed ? (
        <>
          {display.description ? <p className="dsh-dot-approval-desc">{display.description}</p> : null}
          {why ? <p className="dsh-dot-approval-why">{why}</p> : null}
          {command ? <pre className="dsh-dot-cmd">{command}</pre> : null}
          {dir || sandbox ? (
            <p className="dsh-dot-approval-meta">
              {dir ? <span>{uiT(locale, 'approvalDir')} {folderName(dir) ?? dir}</span> : null}
              {dir && sandbox ? ' · ' : null}
              {sandbox ? <span>{uiT(locale, 'approvalSandbox')} {sandbox}</span> : null}
            </p>
          ) : null}
        </>
      ) : dump ? <p className="dsh-dot-approval-raw">{dump}</p> : null}
    </div>
  )
}

/** A focused key-value row for the approval detail panel. */
function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="dsh-dot-detail-row">
      <span className="dsh-dot-detail-label">{label}</span>
      <span className="dsh-dot-detail-value">{value}</span>
    </div>
  )
}

/** Collapsible approval detail panel rendered outside WidgetCard to avoid 2000-char truncation. */
function ApprovalDetailPanel({ detail, locale, missing }: { detail: ApprovalDetail | null | undefined; locale: CopyLocale; missing: boolean }) {
  const [open, setOpen] = useState(false)
  const c = (key: Parameters<typeof uiT>[1]) => uiT(locale, key)
  if (missing) {
    return (
      <p className="dsh-dot-approval-missing" role="note">
        {c('approvalDetailMissing')}
      </p>
    )
  }
  if (!detail) return null
  return (
    <div className="dsh-dot-approval-detail">
      <button type="button" className="dsh-dot-approval-toggle" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        {open ? c('approvalDetailHide') : c('approvalDetailShow')}
      </button>
      {open && (
        <div className="dsh-dot-approval-body">
          <DetailRow label={c('approvalToolName')} value={detail.toolName} />
          {detail.reason ? <DetailRow label={c('approvalReason')} value={detail.reason} /> : null}
          {detail.requestId ? <DetailRow label={c('approvalRequestId')} value={detail.requestId} /> : null}
          {detail.sessionId ? <DetailRow label={c('approvalSessionId')} value={detail.sessionId} /> : null}
          {detail.callerSessionId ? <DetailRow label={c('approvalCallerSessionId')} value={detail.callerSessionId} /> : null}
          {detail.callId ? <DetailRow label={c('approvalCallId')} value={detail.callId} /> : null}
          {detail.arguments != null ? (
            <div className="dsh-dot-detail-row">
              <span className="dsh-dot-detail-label">{c('approvalArguments')}</span>
              <pre className="dsh-dot-detail-args">{detail.arguments}</pre>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

export function createDotCards(call: (endpoint: string, payload: unknown) => Promise<unknown>, locale?: CardLocale): { Card: CardComponent } {
  const subscribe = (listener: () => void) => locale?.subscribe(listener) ?? (() => {})
  const active = () => locale?.getSnapshot().active ?? 'en'
  const Card: CardComponent = props => {
    const language = useSyncExternalStore(subscribe, active)
    const loc = copyLocale(language)
    const dict = cardCopy(loc)
    const t = useCallback((key: string, params?: Record<string, unknown>) => {
      const text = loc !== 'en' && translationKeys.has(key) ? dict[translationKeys.get(key)!] : key
      return text.replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`))
    }, [loc, dict])
    const labels = useMemo<MarkdownLabels>(() => ({ code: { copyLabel: t('Copy'), copiedLabel: t('Copied') }, footnotes: t('Footnotes') }), [t])
    const meta = props.presentation as { title?: unknown; view?: unknown; viewId?: string; dotCard?: { number?: number; expired?: boolean } } | undefined
    const presentationExpired = meta?.dotCard?.expired === true
    const shown = useMemo(() => checkShownView(meta?.title ?? props.title, meta?.view ?? props.view), [meta?.title, meta?.view, props.title, props.view])
    const valid = !('error' in shown) && !props.failed ? shown : undefined
    // Deep View draws every submit as primary; on an approval card deny stays secondary.
    const denyLabel = valid ? approvalDenyLabel(valid.view) : undefined
    const ApprovalButton = useMemo<ButtonHost>(() => button => <Button {...button} variant={button.children === denyLabel ? 'ghost' : button.variant} />, [denyLabel])
    const id = meta?.viewId
    const restored = useMemo(() => valid ? checkedAnswer(props.answer, id, valid.view) : null, [props.answer, id, valid])
    const [localAnswer, setAnswer] = useState<Answer | null>(null)
    const [loadingDetail, setLoadingDetail] = useState(() => Boolean(valid?.interactive && id))
    const [loadedId, setLoadedId] = useState<string | undefined>(undefined)
    const [pending, setPending] = useState(false)
    const [rpcExpired, setRpcExpired] = useState(false)
    const [busy, setBusy] = useState(false)
    const answering = useRef(false)
    const activeId = useRef<string | undefined>(id)
    activeId.current = id
    const epochRef = useRef(0)
    const mounted = useRef(true)
    useEffect(() => {
      mounted.current = true
      return () => { mounted.current = false }
    }, [])
    const [failed, setFailed] = useState(false)
    const [detailFailed, setDetailFailed] = useState(false)
    const [answerStatus, setAnswerStatus] = useState<'answered' | 'busy'>()
    // Approval detail state: null = not loaded, undefined = not an approval card
    const [approvalDetail, setApprovalDetail] = useState<ApprovalDetail | null | undefined>(undefined)
    const [detailMissing, setDetailMissing] = useState(false)
    // Notification retry state
    const [notifyPending, setNotifyPending] = useState(false)
    const [retryBusy, setRetryBusy] = useState(false)
    const [retryFailed, setRetryFailed] = useState(false)
    // Gate all per-card state on loadedId === id so switching viewId on a mounted
    // Card never flashes stale state from the previous card before the effect resets it.
    const current = Boolean(id && loadedId === id)
    const detailPending = Boolean(valid?.interactive && id && (loadingDetail || !current))
    const effectiveLocalAnswer = localAnswer && id !== undefined && localAnswer.id === id ? localAnswer : null
    const answer = restored ?? effectiveLocalAnswer
    const effectivePending = current && pending
    const effectiveRpcExpired = current && rpcExpired
    const effectiveBusy = current && busy
    const effectiveFailed = current && failed
    const effectiveDetailFailed = current && detailFailed
    const effectiveAnswerStatus = current ? answerStatus : undefined
    const effectiveApprovalDetail = current ? approvalDetail : undefined
    const effectiveDetailMissing = current && detailMissing
    const effectiveNotifyPending = current && notifyPending
    const effectiveRetryBusy = current && retryBusy
    const effectiveRetryFailed = current && retryFailed
    // Derive expiry from either the RPC response or the live presentation metadata.
    // presentationExpired reflects the host snapshot and re-renders immediately when
    // the card transitions from valid to expired without a new RPC round-trip.
    const expired = effectiveRpcExpired || presentationExpired
    useEffect(() => {
      let cancelled = false
      epochRef.current += 1
      answering.current = false
      setBusy(false); setRetryBusy(false)
      setLoadingDetail(Boolean(valid?.interactive && id))
      setPending(false); setRpcExpired(false); setDetailFailed(false); setAnswerStatus(undefined); setFailed(false); setAnswer(null)
      setApprovalDetail(undefined); setDetailMissing(false)
      setNotifyPending(false); setRetryFailed(false)
      if (!valid?.interactive || !id) {
        setLoadedId(undefined)
        return () => { cancelled = true; epochRef.current += 1 }
      }
      // Restore card state from persisted record via card.detail.
      void call('card.detail', { viewId: id }).then(record => {
        if (cancelled) return
        setLoadedId(id)
        setLoadingDetail(false)
        if (record !== null && typeof record === 'object') {
          const rec = record as { id?: unknown; expired?: unknown; approvalId?: unknown; approvalDetail?: unknown; notificationPending?: unknown; answer?: unknown }
          const matched = rec.id === id
          if (!matched) return
          // Always restore approvalDetail and notifyPending regardless of answer state,
          // so a remounted answered card still shows full parameters and the retry UI.
          setNotifyPending(rec.notificationPending === true)
          if (rec.approvalId !== undefined) {
            if (rec.approvalDetail && typeof rec.approvalDetail === 'object') {
              setApprovalDetail(rec.approvalDetail as ApprovalDetail)
            } else {
              // Approval card but no detail stored — explicit missing warning.
              setDetailMissing(true)
            }
          }
          setRpcExpired(rec.expired === true)
          if (rec.answer) {
            setAnswer(checkedAnswer(rec.answer as Answer, id, valid.view))
            setAnswerStatus('answered')
          } else setPending(true)
        } else setDetailFailed(true)
      }, () => { if (!cancelled) { setLoadedId(id); setDetailFailed(true); setLoadingDetail(false) } })
      return () => { cancelled = true; epochRef.current += 1 }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [call, id, valid?.interactive])
    const submit = useCallback((action: string, values: Record<string, unknown>) => {
      if (!id || !effectivePending || detailPending || expired || effectiveBusy || answering.current) return
      const requestId = id
      const requestEpoch = epochRef.current
      const isCurrent = () => mounted.current && epochRef.current === requestEpoch && activeId.current === requestId
      answering.current = true
      setBusy(true); setFailed(false)
      void call('card.answer', { viewId: requestId, action, values }).then(result => {
        if (!isCurrent()) return
        const res = result !== null && typeof result === 'object' ? result as { notificationPending?: unknown } : null
        const np = res?.notificationPending === true
        setAnswer({ id: requestId, action, values }); setPending(false)
        setNotifyPending(np)
      }, async failure => {
        if (!isCurrent()) return
        setPending(false)
        try {
          const record = await call('card.detail', { viewId: requestId })
          if (!isCurrent()) return
          if (!record || typeof record !== 'object' || (record as { id?: unknown }).id !== requestId) {
            setDetailFailed(true)
            return
          }
          const rec = record as { expired?: unknown; answer?: unknown; notificationPending?: unknown }
          setNotifyPending(rec.notificationPending === true)
          if (rec.answer) {
            setAnswer(valid ? checkedAnswer(rec.answer as Answer, requestId, valid.view) : null)
            setAnswerStatus('answered')
          } else if (rec.expired === true) setRpcExpired(true)
          else if (/already being (answered|installed)/.test(String(failure))) setAnswerStatus('busy')
          else if (rec.expired === false && rec.notificationPending !== true) setPending(true)
        } catch {
          if (!isCurrent()) return
          setDetailFailed(true)
        }
        setFailed(true)
      }).finally(() => {
        if (!isCurrent()) return
        answering.current = false
        setBusy(false)
      })
    }, [call, id, effectivePending, detailPending, expired, effectiveBusy, valid])
    const retryNotification = useCallback(() => {
      if (!id || !effectiveNotifyPending || detailPending || effectiveRetryBusy) return
      const requestId = id
      const requestEpoch = epochRef.current
      const isCurrent = () => mounted.current && epochRef.current === requestEpoch && activeId.current === requestId
      setRetryBusy(true); setRetryFailed(false)
      void call('card.retryNotification', { viewId: requestId }).then(() => {
        if (!isCurrent()) return
        setNotifyPending(false)
      }, () => {
        if (!isCurrent()) return
        setRetryFailed(true)
      }).finally(() => {
        if (!isCurrent()) return
        setRetryBusy(false)
      })
    }, [call, id, effectiveNotifyPending, detailPending, effectiveRetryBusy])
    if (!valid) {
      const legacy = props.failed ? undefined : legacyCard(meta?.title ?? props.title, meta?.view ?? props.view)
      return legacy ? <div className="dvui-root"><LegacyViewCard legacy={legacy} t={t} /></div> : <div className="dvui-root" role="alert">{dict.invalid}</div>
    }
    // An expired card is still shown (not settled/hidden) but its submit is disabled.
    const canAnswer = valid.interactive && effectivePending && !detailPending && !expired && answer === null && !effectiveNotifyPending
    // The approval layout requires the shape AND card.detail binding the view to an approval;
    // a model-built lookalike stack keeps the generic layout but still loses fence tags.
    const approvalShape = denyLabel !== undefined
    const approval = approvalShape && (effectiveApprovalDetail !== undefined || effectiveDetailMissing)
    const dump = approval ? approvalDumpText(valid.view) : ''
    // checkedAnswer keeps validating against valid.view; only the widget loses the model dump.
    // For a bound approval card every text child is the server's model-facing fenced
    // dump (see presentCard in src/service.ts), so the widget drops them all and the
    // summary — or the stripped fallback — shows their content instead.
    const shownView = !approvalShape || !Array.isArray(valid.view.children) ? valid.view
      : approval
        ? { ...valid.view, children: valid.view.children.filter(child => child.type !== 'text') }
        : {
            ...valid.view,
            children: valid.view.children.map(child => child.type === 'text' && typeof child.text === 'string'
              ? { ...child, text: child.text.replace(APPROVAL_FENCE, '') }
              : child),
          }
    const localNote = expired && !answer ? uiT(loc, 'cardsHint') : dict.local
    const detailPanel = (effectiveApprovalDetail !== undefined || effectiveDetailMissing) && (
      <ApprovalDetailPanel detail={effectiveApprovalDetail} locale={loc} missing={effectiveDetailMissing} />
    )
    const widget = (
      <WidgetCard title={approval ? '' : valid.title} view={shownView}
        onSubmit={canAnswer ? submit : undefined} busy={effectiveBusy || detailPending} answer={answer}
        settled={answer !== null || (valid.interactive && !detailPending && !effectivePending && answer === null) || effectiveNotifyPending}
        closed={expired && !answer}
        embedded={approval}
        localOnly={valid.interactive && !detailPending && (!effectivePending || expired) && answer === null && !effectiveNotifyPending}
        localNote={localNote} t={t} labels={labels} Markdown={MarkdownText} ButtonComponent={approval ? ApprovalButton : CardButton} />
    )
    return (
      <div className="dvui-root">
        {approval ? (
          <div className="dsh-dot-approval-card" data-expired={expired && !answer ? '' : undefined}>
            <ApprovalSummary detail={effectiveApprovalDetail ?? null} dump={dump} locale={loc} />
            {detailPanel}
            {widget}
          </div>
        ) : (
          <>
            {widget}
            {detailPanel}
          </>
        )}
        {effectiveNotifyPending && (
          <div className="dsh-dot-notify-retry" role="status">
            <span>{uiT(loc, 'notifyPending')}</span>
            <button type="button" className="dsh-dot-retry-btn" disabled={effectiveRetryBusy} onClick={retryNotification}>
              {uiT(loc, 'notifyRetry')}
            </button>
            {effectiveRetryFailed ? <span role="alert">{uiT(loc, 'notifyRetryFailed')}</span> : null}
          </div>
        )}
        {effectiveDetailFailed ? <p className="dsh-dot-card-status" data-tone="error" role="alert">{uiT(loc, 'cardDetailFailed')}</p> : null}
        {expired && !answer && !valid.interactive ? <p className="dsh-dot-card-status" role="status">{uiT(loc, 'cardsHint')}</p> : null}
        {effectiveAnswerStatus ? <p className="dsh-dot-card-status" role="status">{uiT(loc, effectiveAnswerStatus === 'answered' ? 'cardAnswered' : 'cardAnswerBusy')}</p> : null}
        {effectiveFailed && !effectiveNotifyPending && !expired && !effectiveAnswerStatus ? <p className="dsh-dot-card-status" data-tone="error" role="alert">{dict.answerFailed}</p> : null}
      </div>
    )
  }
  return { Card }
}
