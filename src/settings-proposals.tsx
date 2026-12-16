/**
 * Recipe/setting proposals in the settings drawer: polling, decision and the
 * pending list itself. Shared with the chat header badge through useProposals.
 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { ModelMenuChoice } from '@klarkxy/dsh-plugin-kit/model-menu'
import type { ModelChoice, ProposalView, ProposalSettingField, TaskModelRule } from './contracts.ts'
import { isHumanPendingProposal } from './board-groups.ts'
import { parseWatchdogModelChoice } from './settings.ts'
import { useVisibilityPoll } from './chat-hooks.ts'
import { fillText, t, type CopyLocale, type TextKey } from './ui-copy.ts'
import { taskModelKey } from './settings-fields.tsx'
import { ProposalDiff } from './proposal-diff.tsx'
import type { SettingsApi } from './settings-panel.tsx'

function formatProposalValue(locale: CopyLocale, field: ProposalSettingField, value: unknown, choices: readonly ModelMenuChoice[]): { text: string; block: boolean } {
  if (value === null || value === undefined || value === '') {
    return {
      text: field === 'model' ? t(locale, 'sModelFollow')
        : field === 'watchdogModel' ? t(locale, 'sWatchdogModelFollow')
        : t(locale, 'sProposalDefault'),
      block: false,
    }
  }
  switch (field) {
    case 'model': {
      const route = value as Partial<ModelChoice>
      if (typeof route.provider === 'string' && typeof route.model === 'string') {
        const hit = choices.find(item => item.provider === route.provider && item.model === route.model)
        return { text: hit?.label ?? `${route.provider} / ${route.model}`, block: false }
      }
      break
    }
    case 'watchdogMode':
      if (value === 'off' || value === 'observe' || value === 'auto') return { text: t(locale, `sWatchdogMode_${value}`), block: false }
      break
    case 'watchdogModel': {
      const route = typeof value === 'string' ? parseWatchdogModelChoice(value) : (value as Partial<ModelChoice>)
      if (route && typeof route.provider === 'string' && typeof route.model === 'string') {
        const hit = choices.find(item => item.provider === route.provider && item.model === route.model)
        return { text: hit?.label ?? `${route.provider} / ${route.model}`, block: false }
      }
      break
    }
    case 'scope':
      if (value === 'all' || value === 'tracked') return { text: t(locale, `sScope_${value}`), block: false }
      break
    case 'approvals':
      if (value === 'dot' || value === 'human' || value === 'deny') return { text: t(locale, `sApprovals_${value}`), block: false }
      break
    case 'questions':
      if (value === 'dot' || value === 'human' || value === 'off') return { text: t(locale, `sQuestions_${value}`), block: false }
      break
    case 'taskPermission':
      if (value === 'workspace-write' || value === 'danger-full-access' || value === 'safe-auto' || value === 'auto') return { text: t(locale, `sTaskPermission_${value}`), block: false }
      break
    case 'defaultTaskPreset':
      if (value === 'standard' || value === 'dot-worker') return { text: t(locale, `sDefaultTaskPreset_${value}`), block: false }
      break
    case 'reflection':
      if (typeof value === 'boolean') return { text: t(locale, value ? 'sReflection_on' : 'sReflection_off'), block: false }
      break
    case 'taskModels': {
      const rule = value as Partial<TaskModelRule>
      if (rule.mode === 'all') return { text: t(locale, 'sTaskModels_all'), block: false }
      if (rule.mode === 'allow' || rule.mode === 'deny') {
        const names = (rule.list ?? []).map(key => choices.find(item => taskModelKey(item) === key)?.label ?? key)
        const prefix = t(locale, `sTaskModels_${rule.mode}`)
        const joined = names.length > 0
          ? t(locale, 'sTaskModelsList').replace('{mode}', prefix).replace('{models}', names.join(', '))
          : t(locale, 'sTaskModelsNone').replace('{mode}', prefix).replace('{empty}', t(locale, 'sProposalDefault'))
        return { text: joined, block: joined.length > 56 }
      }
      break
    }
    case 'mcpServers':
      if (typeof value === 'object' && !Array.isArray(value)) {
        const names = Object.keys(value as Record<string, unknown>)
        return { text: names.join(', ') || t(locale, 'sProposalDefault'), block: false }
      }
      break
    default:
      break
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return { text, block: field !== 'address' && (text.includes('\n') || text.length > 56) }
}

export interface ProposalsState {
  readonly rows: readonly ProposalView[]
  readonly error: string
  readonly loaded: boolean
  readonly decide: (id: string, allow: boolean) => void
  readonly undo?: (id: string) => void
  readonly inFlight: ReadonlySet<string>
  readonly revision: number
}

/** Shared polling/decision hook so the settings drawer keeps badge counts live across every view. */
export function useProposals(
  api: Pick<SettingsApi, 'proposals' | 'decideProposal' | 'undoProposal'>,
  enabled: boolean,
  onDecided?: () => void,
  onCountChange?: (count: number) => void,
): ProposalsState {
  const [rows, setRows] = useState<ProposalView[]>([])
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [decidedRev, setDecidedRev] = useState(0)
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(new Set())
  const onDecidedRef = useRef(onDecided)
  onDecidedRef.current = onDecided
  const onCountRef = useRef(onCountChange)
  onCountRef.current = onCountChange
  const appliedSignature = useRef('')

  useVisibilityPoll(async signal => {
    await api.proposals(signal).then(
      next => {
        if (signal.aborted) return
        setRows(next)
        setLoaded(true)
        onCountRef.current?.(next.filter(isHumanPendingProposal).length)
        setError('')
        const signature = JSON.stringify(next.filter(row => row.target.kind === 'setting' && row.status === 'approved').map(row => [row.id, row.undoable === true]))
        if (signature !== (appliedSignature.current || '[]')) onDecidedRef.current?.()
        appliedSignature.current = signature
      },
      failure => { if (!signal.aborted) { setLoaded(true); setError(failure instanceof Error ? failure.message : String(failure)) } },
    )
  }, 5000, enabled, [api, enabled, refresh])

  const respond = useCallback((id: string, action: boolean | 'undo') => {
    setError('')
    setInFlight(current => new Set(current).add(id))
    const request = action === 'undo' ? api.undoProposal!(id) : api.decideProposal(id, action)
    request.then(() => {
      setRows(current => {
        const next = action === 'undo'
          ? current.map(row => {
            if (row.id !== id) return row
            const { undoable: _, ...rest } = row
            return rest
          })
          : current.flatMap(row => {
            if (row.id !== id) return [row]
            return row.source === 'reflection' && row.target.kind === 'recipe'
              ? [{ ...row, status: action ? 'approved' as const : 'declined' as const }]
              : []
          })
        onCountRef.current?.(next.filter(isHumanPendingProposal).length)
        return next
      })
      setRefresh(value => value + 1)
      if (action !== false) setDecidedRev(value => value + 1)
      onDecidedRef.current?.()
    }, failure => setError(failure instanceof Error ? failure.message : String(failure))).finally(() => {
      setInFlight(current => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    })
  }, [api])

  return { rows, error, loaded, decide: (id, allow) => respond(id, allow),
    ...(api.undoProposal ? { undo: (id: string) => respond(id, 'undo') } : {}), inFlight, revision: decidedRev }
}

const isPendingProposal = (row: ProposalView): boolean => (row.status ?? 'pending') === 'pending'

export function Proposals({ locale, choices, state, showTitle }: { locale: CopyLocale; choices: readonly ModelMenuChoice[]; state: ProposalsState; showTitle: boolean }) {
  const { rows, error, decide, undo, inFlight } = state
  if (rows.length === 0 && !error) return null
  return (
    <div className="dsh-dot-pane-section">
      {showTitle ? <h3 className="dsh-dot-pane-section-title">{t(locale, 'sProposals')}</h3> : null}
      {error ? <div className="dsh-ui-error" role="alert">{error}</div> : null}
      <div className="dsh-dot-proposals">
        {rows.map(row => {
          const target = row.target
          const kind = target.kind === 'setting' ? t(locale, 'sProposalKindSetting') : target.kind === 'recipe' ? t(locale, 'sProposalKindRecipe') : t(locale, 'sProposalKindInstall')
          let title = ''
          let body: ReactNode = null
          if (target.kind === 'setting') {
            title = t(locale, `field_${target.field}` as TextKey)
            const before = formatProposalValue(locale, target.field, row.before, choices)
            const after = formatProposalValue(locale, target.field, row.after, choices)
            const block = before.block || after.block
            body = block ? (
              <div className="dsh-dot-proposal-blocks">
                <div><span>{t(locale, 'sProposalBefore')}</span><pre>{before.text}</pre></div>
                <div><span>{t(locale, 'sProposalAfter')}</span><pre>{after.text}</pre></div>
              </div>
            ) : (
              <div className="dsh-dot-proposal-inline">
                <span className="dsh-dot-proposal-chip" title={t(locale, 'sProposalBefore')}>{before.text}</span>
                <span className="dsh-dot-proposal-arrow" aria-hidden="true">→</span>
                <span className="dsh-dot-proposal-chip dsh-dot-proposal-chip--next" title={t(locale, 'sProposalAfter')}>{after.text}</span>
              </div>
            )
          } else if (target.kind === 'recipe') {
            const action = target.action === 'restore' ? t(locale, 'proposalKindRestore') : t(locale, 'proposalKindRevise')
            title = `${row.recipeName ?? target.recipeId} — ${action}`
            const revision = row.recipe?.targetRevision ?? (typeof row.after === 'object' && row.after !== null ? (row.after as { targetRevision?: unknown }).targetRevision : undefined)
            body = (
              <>
                {target.action === 'restore' && typeof revision === 'number' ? <span className="dsh-ui-meta">{fillText(t(locale, 'sProposalRestoreRev'), { n: String(revision) })}</span> : null}
                {target.action === 'revise' && row.recipe ? <ProposalDiff locale={locale} proposal={row.recipe} /> : null}
              </>
            )
          } else {
            title = `${target.name}@${target.version}`
            body = target.description ? <p className="dsh-dot-proposal-reason">{target.description}</p> : null
          }
          const installing = row.installing === true
          const deciding = installing || inFlight.has(row.id)
          return (
            <section className="dsh-dot-proposal" key={row.id}>
              <div className="dsh-dot-proposal-head">
                <span className="dsh-ui-meta">{kind}</span>
                <strong>{title}</strong>
              </div>
              <p className="dsh-dot-proposal-reason">{row.reason}</p>
              {body}
              {installing ? <span className="dsh-ui-meta">{t(locale, 'sProposalInstalling')}</span> : null}
              {isPendingProposal(row) ? <div className="dsh-ui-actions">
                <Button variant="primary" size="sm" disabled={deciding} onClick={() => decide(row.id, true)}>{t(locale, 'sApprove')}</Button>
                <Button variant="ghost" size="sm" disabled={deciding} onClick={() => decide(row.id, false)}>{t(locale, 'sDecline')}</Button>
              </div> : <div className="dsh-ui-actions">
                <span className="dsh-ui-meta">{t(locale, target.kind === 'recipe'
                  ? row.status === 'declined' ? 'decisionDecline' : 'decisionApprove'
                  : 'sProposalApplied')}</span>
                {row.undoable && undo ? <Button variant="ghost" size="sm" disabled={deciding} onClick={() => undo(row.id)}>{t(locale, 'sProposalUndo')}</Button> : null}
              </div>}
            </section>
          )
        })}
      </div>
    </div>
  )
}
