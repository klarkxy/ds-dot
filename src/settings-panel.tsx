/**
 * Dorothy's settings view, opened from the gear in her panel's header. Every
 * change saves at once; free-text fields save when they lose focus.
 */
import { groupModelMenuChoices, modelMenuShortName, parseModelMenuChoices, type ModelMenuChoice } from '@klarkxy/dsh-plugin-kit/model-menu'
import { type RenderFactorySlot } from '@klarkxy/dsh-plugin-kit/model-picker'
import { Button, Checkbox, IconSearchOutlineRegular, Input, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SettingsSection } from './chat-hooks.ts'
import { CapabilitiesMcpPanel, SegmentedChoice } from './capabilities-mcp-panel.tsx'
import {
  DEFAULT_GITHUB_POLL_SETTINGS,
  type ApprovalMode, type CapabilityCatalogView, type CapabilityGrant,
  type DotMcpListView, type DotSettings, type FactoryResetPreview, type FactoryResetResult, type GithubPollSettings,
  type GithubPollStatusView, type GithubPollTestResult,
  type KeepaliveInfo, type ModelChoice, type ProposalView, type SettingField,
  type TakeoverMode, type TaskModelRule, type TaskPermission,
} from './contracts.ts'
import { DESKTOP_NOTIFY_KEY } from './attention-client.ts'
import type { UpdateResult, UpdateStatus } from './auto-update.ts'
import { factoryResetScope, fillText, formatWhen, t, type CopyLocale, type TextKey } from './ui-copy.ts'
import { HelpTip, IdleCheckInput, InlineField, Field, LocaleContext, ModelPickerInput, PaneSkeleton, taskModelKey } from './settings-fields.tsx'
import { Proposals, useProposals, type ProposalsState } from './settings-proposals.tsx'
import { GithubSettingsSection } from './settings-github.tsx'

/** null on model, persona, address, mcpServers or githubPoll goes back to the default; retired watchdog fields are tolerated but ignored. */
export type SettingsPatch = { readonly [K in keyof DotSettings]?: K extends 'model' ? ModelChoice | null : K extends 'watchdogModel' ? string | ModelChoice | null : K extends 'persona' | 'address' ? string | null : K extends 'mcpServers' | 'githubPoll' ? DotSettings[K] | null : DotSettings[K] }
export type SaveNotice = { readonly kind: 'saved' } | { readonly kind: 'error'; readonly message: string }

export interface SettingsApi {
  setSettings(patch: SettingsPatch): Promise<DotSettings>
  /** The provider/model dot's next request would run on and its cache TTL; absent without keepalive UI. */
  keepalive?(signal: AbortSignal): Promise<KeepaliveInfo | undefined>
  /** Raw host model catalog; parsed here. */
  models(): Promise<unknown>
  proposals(signal: AbortSignal): Promise<ProposalView[]>
  decideProposal(id: string, allow: boolean): Promise<string>
  undoProposal?(id: string): Promise<string>
  /** Extra-capability catalog + what the live segment applied; absent in tests. */
  capabilities?(signal: AbortSignal): Promise<CapabilityCatalogView>
  /** Dot-local MCP servers + recommended catalog; absent in tests. */
  mcpList?(signal: AbortSignal): Promise<DotMcpListView>
  /** Store a server's token in the host credential store; returns only its state. */
  mcpCredentialSet?(server: string, value: string): Promise<{ configured: boolean; masked?: string }>
  mcpCredentialUnset?(server: string): Promise<{ configured: boolean }>
  /** Live task-permission options; absent in tests. */
  taskPermissionOptions?(signal: AbortSignal): Promise<{ options: TaskPermission[] }>
  /** Passive GitHub polling status snapshot; absent in tests. */
  githubPollStatus?(signal: AbortSignal): Promise<GithubPollStatusView>
  /** Interactive `gh` CLI & repo connectivity probe; absent in tests. */
  githubPollTest?(request: { readonly ghPath?: string; readonly hostname?: string; readonly repos?: readonly string[] }): Promise<GithubPollTestResult>
  settings(signal: AbortSignal): Promise<DotSettings>
  previewFactoryReset?(): Promise<FactoryResetPreview>
  confirmFactoryReset?(token: string): Promise<FactoryResetResult>
  updateStatus?(signal: AbortSignal): Promise<UpdateStatus | null>
  updateCheck?(): Promise<UpdateStatus>
}


function useModels(api: SettingsApi): { choices?: ModelMenuChoice[]; failed: boolean } {
  const [state, setState] = useState<{ choices?: ModelMenuChoice[]; failed: boolean }>({ failed: false })
  useEffect(() => {
    let live = true
    api.models().then(
      value => { if (live) setState({ choices: parseModelMenuChoices(value), failed: false }) },
      () => { if (live) setState({ failed: true }) },
    )
    return () => { live = false }
  }, [api])
  return state
}

const UPDATE_RESULT_KEY: Record<UpdateResult['kind'], TextKey> = {
  updated: 'sUpdateResult_updated',
  'up-to-date': 'sUpdateResult_upToDate',
  'not-updatable': 'sUpdateResult_notUpdatable',
  unavailable: 'sUpdateResult_unavailable',
  'restart-required': 'sUpdateResult_restartRequired',
  failed: 'sUpdateResult_failed',
}

/** Last self-update check with its outcome, and a manual check button. */
function AutoUpdateLine({ locale, api }: { locale: CopyLocale; api: SettingsApi }) {
  const [status, setStatus] = useState<UpdateStatus | null>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const life = new AbortController()
    api.updateStatus!(life.signal).then(
      next => { if (!life.signal.aborted) setStatus(next) },
      () => { if (!life.signal.aborted) setStatus(null) },
    )
    return () => life.abort()
  }, [api])
  const check = () => {
    if (busy || !api.updateCheck) return
    setBusy(true)
    api.updateCheck().then(next => { setStatus(next); setBusy(false) }, () => setBusy(false))
  }
  const result = status?.lastResult
  const resultText = status?.pending ? t(locale, 'sUpdatePending').replace('{to}', status.pending.to)
    : result ? t(locale, UPDATE_RESULT_KEY[result.kind]).replace('{from}', result.from ?? '').replace('{to}', result.to ?? '').replace('{message}', result.message ?? '')
    : ''
  const line = status?.lastCheckAt ? `${t(locale, 'sUpdateLastCheck').replace('{at}', formatWhen(status.lastCheckAt))}${resultText ? ` · ${resultText}` : ''}` : resultText
  return (
    <div className="dsh-dot-update">
      {line ? <span className="dsh-ui-meta dsh-dot-update-meta">{line}</span> : <span />}
      <Button variant="ghost" size="sm" disabled={busy || !api.updateCheck} onClick={check}>{busy ? t(locale, 'sUpdateChecking') : t(locale, 'sUpdateCheck')}</Button>
    </div>
  )
}

function FactoryResetField({ locale, api, onSaved }: { locale: CopyLocale; api: SettingsApi; onSaved: (next: DotSettings) => void }) {
  const [preview, setPreview] = useState<FactoryResetPreview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [notice, setNotice] = useState('')
  const load = () => {
    setBusy(true); setError(''); setDone(''); setNotice('')
    api.previewFactoryReset!().then(next => { setPreview(next); setBusy(false) }, failure => {
      setError(failure instanceof Error ? failure.message : String(failure)); setBusy(false)
    })
  }
  const confirm = () => {
    if (!preview) return
    setBusy(true); setError(''); setNotice('')
    api.confirmFactoryReset!(preview.token).then(result => {
      setPreview(undefined)
      if (result.archiveFailed.length > 0) {
        setDone('')
        setError(result.archiveFailed.map(row => `${row.sessionId}: ${row.message}`).join('\n'))
      } else {
        setDone(t(locale, 'sFactoryDone'))
        if (result.credentialsRetained?.length) {
          setNotice(`${t(locale, 'sFactoryCredentialsRetained')} ${result.credentialsRetained.join(', ')}`)
        }
      }
      setBusy(false)
      api.settings(new AbortController().signal).then(onSaved, () => {})
    }, failure => {
      setPreview(undefined)
      setError(failure instanceof Error ? failure.message : String(failure)); setBusy(false)
      api.settings(new AbortController().signal).then(onSaved, () => {})
    })
  }
  return (
    <div className="dsh-dot-pane-section dsh-dot-factory" data-tone="danger">
      <div className="dsh-dot-factory-head">
        <span className="dsh-ui-label">
          <span>{t(locale, 'sFactory')}</span>
          <HelpTip locale={locale} fieldLabel={t(locale, 'sFactory')} text={t(locale, 'sFactoryDesc')} />
        </span>
        {!preview ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={load}>{busy ? t(locale, 'sFactoryBusy') : t(locale, error ? 'sFactoryRetry' : 'sFactoryPreview')}</Button>
        ) : null}
      </div>
      {preview ? (
        <>
          <div className="dsh-dot-factory-preview">
            <div className="dsh-ui-label">{t(locale, 'sFactoryScope')}</div>
            <ul>{factoryResetScope(locale, preview).map(line => <li key={line}>{line}</li>)}</ul>
            <p className="dsh-ui-help">{t(locale, 'sFactoryKeep')}</p>
          </div>
          <div className="dsh-ui-actions">
            <Button variant="primary" size="sm" className="dsh-dot-danger" disabled={busy} onClick={confirm}>{busy ? t(locale, 'sFactoryBusy') : t(locale, 'sFactoryConfirm')}</Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setPreview(undefined); setError(''); setDone(''); setNotice('') }}>{t(locale, 'sFactoryCancel')}</Button>
          </div>
        </>
      ) : null}
      {error ? <div className="dsh-ui-error" role="alert">{t(locale, 'sFactoryFailed')}{error}</div> : null}
      {done ? <div className="dsh-ui-notice" role="status">{done}</div> : null}
      {notice ? <div className="dsh-ui-help dsh-ui-warn" role="status">{notice}</div> : null}
    </div>
  )
}

/**
 * Browser-local desktop-notification switch. The pref lives in localStorage of
 * this browser only — it is not a DotSettings field, so there is no lock and
 * Dorothy cannot propose it. The permission request stays inside the click's
 * user gesture; a non-granted result leaves the switch off with an inline note.
 */
function DesktopNotifyField({ locale }: { locale: CopyLocale }) {
  const supported = typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function'
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(DESKTOP_NOTIFY_KEY) === '1' } catch { return false }
  })
  const [status, setStatus] = useState<'blocked' | 'unsupported'>()
  const shown = status ?? (enabled ? (supported ? (Notification.permission === 'granted' ? undefined : 'blocked') : 'unsupported') : undefined)
  const onChange = (next: boolean) => {
    if (!next) {
      try { localStorage.removeItem(DESKTOP_NOTIFY_KEY) } catch { /* storage may be unavailable */ }
      setEnabled(false)
      setStatus(undefined)
      return
    }
    const ok = typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function'
    if (!ok) { setStatus('unsupported'); return }
    void Notification.requestPermission().then(permission => {
      if (permission !== 'granted') { setStatus('blocked'); return }
      try { localStorage.setItem(DESKTOP_NOTIFY_KEY, '1') } catch { /* storage may be unavailable */ }
      setEnabled(true)
      setStatus(undefined)
    }, () => setStatus('blocked'))
  }
  return (
    <InlineField
      label={t(locale, 'sNotify')}
      tip={t(locale, 'sNotifyDesc')}
      control={<Switch checked={enabled} label={t(locale, 'sNotify')} onChange={onChange} />}
      below={shown ? <span className="dsh-ui-help">{t(locale, shown === 'blocked' ? 'sNotifyBlocked' : 'sNotifyUnsupported')}</span> : null}
    />
  )
}

const LOCK_SETTING_FIELDS: readonly SettingField[] = [
  'model', 'reflection', 'scope', 'approvals', 'questions', 'taskPermission', 'taskModels', 'idleCheckMinutes',
  'capabilities', 'address', 'persona', 'agreements',
  'mcpServers',
]

export function SettingsPanel({ locale, api, settings, section = 'all', proposals, onSaved, onStatusChange, onProposalCount, renderFactorySlot }: {
  locale: CopyLocale
  api: SettingsApi
  settings?: DotSettings
  section?: SettingsSection | 'all'
  proposals?: ProposalsState
  onSaved: (next: DotSettings) => void
  onStatusChange?: (status: SaveNotice | undefined) => void
  onProposalCount?: (count: number) => void
  renderFactorySlot?: RenderFactorySlot
}) {
  const models = useModels(api)
  const [status, setStatus] = useState<SaveNotice>()
  const [modelFilter, setModelFilter] = useState('')
  const [keepalive, setKeepalive] = useState<KeepaliveInfo>()
  const [keepaliveRefresh, setKeepaliveRefresh] = useState(0)
  const [livePermissions, setLivePermissions] = useState<TaskPermission[]>(['workspace-write', 'danger-full-access'])
  const manualOpen = useRef<Record<string, boolean | undefined>>({})
  const manualAuto = useRef<Record<string, boolean | undefined>>({})
  const [, bumpDetails] = useState(0)
  const show = (target: SettingsSection) => section === 'all' || section === target
  const reloadSettings = useCallback(() => {
    api.settings(new AbortController().signal).then(onSaved, () => {})
  }, [api, onSaved])
  const ownProposals = useProposals(api, proposals === undefined && show('proposals'), reloadSettings, onProposalCount)
  const proposalState = proposals ?? ownProposals
  const hasSettings = settings !== undefined
  const modelKey = settings?.model ? `${settings.model.provider}/${settings.model.model}` : ''
  const cacheTtlSig = JSON.stringify(settings?.cacheTtl ?? null)
  useEffect(() => {
    if (!api.keepalive || !hasSettings) return
    const life = new AbortController()
    api.keepalive(life.signal).then(
      info => { if (!life.signal.aborted) setKeepalive(info) },
      () => { if (!life.signal.aborted) setKeepalive(undefined) },
    )
    return () => { life.abort() }
  }, [api, keepaliveRefresh, hasSettings, modelKey, cacheTtlSig, proposalState.revision])
  useEffect(() => {
    if (!api.taskPermissionOptions) return
    if (section !== 'all' && section !== 'dispatch') return
    const life = new AbortController()
    api.taskPermissionOptions(life.signal).then(
      value => { if (!life.signal.aborted && Array.isArray(value?.options)) setLivePermissions(value.options) },
      () => {},
    )
    return () => { life.abort() }
  }, [api, section])
  const reportStatus = useCallback((next: SaveNotice | undefined) => {
    setStatus(next)
    onStatusChange?.(next)
  }, [onStatusChange])
  // Saves are sequenced: only the latest one's response may overwrite state —
  // an older response resolving late is stale and dropped silently, since the
  // newest save carries the authoritative full settings either way.
  const saveSeq = useRef(0)
  const save = useCallback((patch: SettingsPatch) => {
    reportStatus(undefined)
    const seq = ++saveSeq.current
    api.setSettings(patch).then(
      next => {
        if (seq !== saveSeq.current) return
        onSaved(next); reportStatus({ kind: 'saved' }); if ('model' in patch || 'cacheTtl' in patch) setKeepaliveRefresh(value => value + 1)
      },
      failure => {
        if (seq !== saveSeq.current) return
        reportStatus({ kind: 'error', message: failure instanceof Error ? failure.message : String(failure) })
      },
    )
  }, [api, onSaved, reportStatus])

  if (!settings) return <PaneSkeleton label={t(locale, 'settingsLoading')} />

  const chosen = settings.model
  const choices = [...models.choices ?? []]
  if (chosen && !choices.some(choice => choice.provider === chosen.provider && choice.model === chosen.model)) {
    choices.push({ provider: chosen.provider, model: chosen.model, label: `${chosen.provider} / ${chosen.model}`, efforts: [] })
  }
  const approvalModes: readonly [ApprovalMode, ApprovalMode, ApprovalMode] = ['dot', 'human', 'deny']
  const questionModes: readonly [TakeoverMode, TakeoverMode, TakeoverMode] = ['dot', 'human', 'off']
  const permissionModes: readonly [TaskPermission, ...TaskPermission[]] = (livePermissions.includes(settings.taskPermission)
    ? livePermissions
    : [...livePermissions, settings.taskPermission]) as [TaskPermission, ...TaskPermission[]]

  // Models dot may start tasks on: provider-grouped catalog choices, followed by listed entries the catalog no longer has.
  const rule = settings.taskModels
  const catalogChoices = models.choices ?? []
  const catalogKeys = new Set((models.choices ?? []).map(taskModelKey))
  const filteredGroups = groupModelMenuChoices(catalogChoices, modelFilter)
  const needle = modelFilter.trim().toLowerCase()
  const staleKeys = rule.list.filter(key => !catalogKeys.has(key) && (!needle || key.toLowerCase().includes(needle)))
  const toggleTaskModel = (key: string, checked: boolean) => {
    const list = checked ? [...rule.list.filter(item => item !== key), key] : rule.list.filter(item => item !== key)
    save({ taskModels: { mode: rule.mode, list } })
  }
  const toggleTaskGroup = (keys: readonly string[], checked: boolean) => {
    const drop = new Set(keys)
    const list = checked ? [...rule.list, ...keys.filter(key => !rule.list.includes(key))] : rule.list.filter(key => !drop.has(key))
    save({ taskModels: { mode: rule.mode, list } })
  }
  /**
   * Details expansion: automatic answer (searched or has selections) unless the
   * user folded or unfolded the group by hand; that manual answer is forgotten
   * when the automatic answer changes, so the list never sticks open or closed.
   */
  const expandDetails = (id: string, auto: boolean): boolean => {
    if (needle !== '') return auto
    const picked = manualOpen.current[id]
    if (picked === undefined) return auto
    if (manualAuto.current[id] !== auto) {
      delete manualOpen.current[id]
      delete manualAuto.current[id]
      return auto
    }
    return picked
  }
  const onDetailsClick = (id: string, auto: boolean) => (event: React.MouseEvent<HTMLElement>) => {
    const target = event.target as { closest?: (selector: string) => unknown } | null
    if (target && typeof target.closest === 'function' && target.closest('button, a, input, textarea, [role="tab"]')) return
    const details = event.currentTarget.parentElement
    if (!details || details.tagName !== 'DETAILS') return
    manualOpen.current[id] = !(details as HTMLDetailsElement).open
    manualAuto.current[id] = auto
    bumpDetails(rev => rev + 1)
  }
  const emptyAllowList = rule.mode === 'allow' && rule.list.length === 0
  const modelHelp = models.failed ? t(locale, 'sModelFailed')
    : models.choices ? undefined
    : t(locale, 'sModelLoading')
  const taskModelsHelp = rule.mode !== 'all' && models.failed ? t(locale, 'sModelFailed')
    : emptyAllowList ? t(locale, 'sTaskModelsEmpty')
    : undefined
  const approvalHelp = settings.approvals === 'dot' ? t(locale, 'sApprovalsDesc_dot')
    : settings.approvals === 'human' ? t(locale, 'sApprovalsDesc_human')
    : t(locale, 'sApprovalsDesc_deny')
  const allSections = section === 'all'
  const cacheKey = keepalive ? `${keepalive.provider}/${keepalive.model}` : ''
  const saveCapabilityGrant = (selector: string, grant: CapabilityGrant | undefined) => {
    const grants = { ...settings.capabilities?.grants }
    if (grant === undefined) delete grants[selector]
    else grants[selector] = grant
    save({ capabilities: { grants } })
  }

  return (
    <LocaleContext.Provider value={locale}><div className="dsh-dot-pane dsh-dot-settings-pane">
      {!onStatusChange && status?.kind === 'saved' ? <div className="dsh-ui-notice" role="status">{t(locale, 'saved')}</div> : null}
      {!onStatusChange && status?.kind === 'error' ? <div className="dsh-ui-error" role="alert">{t(locale, 'saveFailed')}{status.message}</div> : null}
      {show('proposals') ? <Proposals locale={locale} choices={choices} state={proposalState} showTitle={allSections} /> : null}

      {show('general') ? (
        <>
          <div className="dsh-dot-pane-section">
            <div className="dsh-ui-form">
              <Field label={t(locale, 'sModel')} help={modelHelp} helpTone={models.failed ? 'warn' : undefined}>
                <ModelPickerInput
                  locale={locale}
                  renderFactorySlot={renderFactorySlot}
                  choices={choices}
                  selected={chosen ? { provider: chosen.provider, model: chosen.model } : undefined}
                  onPick={picked => save({ model: { provider: picked.provider, model: picked.model } })}
                  onClear={() => save({ model: null })}
                  followLabel={t(locale, 'sModelFollow')}
                  label={t(locale, 'sModel')}
                />
              </Field>
            </div>
          </div>
          <div className="dsh-dot-pane-section">
            <div className="dsh-ui-form">
              <InlineField
                label={t(locale, 'sReflection')}
                tip={t(locale, 'sReflectionDesc')}
                control={<Switch checked={settings.reflection} label={t(locale, 'sReflection')} onChange={next => save({ reflection: next })} />}
              />
              <DesktopNotifyField locale={locale} />
              <InlineField
                label={t(locale, 'sAutoUpdate')}
                tip={t(locale, 'sAutoUpdateDesc')}
                control={<Switch checked={settings.autoUpdate} label={t(locale, 'sAutoUpdate')} onChange={next => save({ autoUpdate: next })} />}
                below={api.updateStatus ? <AutoUpdateLine locale={locale} api={api} /> : null}
              />
            </div>
          </div>
        </>
      ) : null}

      {show('takeover') ? (
        <div className="dsh-dot-pane-section">
          <div className="dsh-ui-form">
            <Field label={t(locale, 'sScope')} tip={t(locale, 'sScopeDesc')}>
              <SegmentedChoice locale={locale} label={t(locale, 'sScope')} value={settings.scope} options={['all', 'tracked']} labelKeyOf={opt => `sScope_${opt}`} onChange={next => save({ scope: next })} />
            </Field>
            <Field label={t(locale, 'sApprovals')} tip={approvalHelp}>
              <SegmentedChoice locale={locale} label={t(locale, 'sApprovals')} value={settings.approvals} options={approvalModes} labelKeyOf={opt => `sApprovals_${opt}`} onChange={next => save({ approvals: next })} />
            </Field>
            <Field label={t(locale, 'sQuestions')} tip={t(locale, `sQuestionsDesc_${settings.questions}` as TextKey)}>
              <SegmentedChoice locale={locale} label={t(locale, 'sQuestions')} value={settings.questions} options={questionModes} labelKeyOf={opt => `sQuestions_${opt}`} onChange={next => save({ questions: next })} />
            </Field>
          </div>
        </div>
      ) : null}

      {show('dispatch') ? (
        <div className="dsh-dot-pane-section dsh-dot-dispatch">
          <div className="dsh-ui-form dsh-dot-dispatch-stack">
            <Field
              label={t(locale, 'sTaskPermission')}
              tip={t(locale, `sTaskPermissionDesc_${settings.taskPermission}` as TextKey)}
              help={livePermissions.includes(settings.taskPermission) ? undefined : t(locale, 'sTaskPermissionUnavailable').replace('{name}', t(locale, `sTaskPermission_${settings.taskPermission}` as TextKey))}
              helpTone={livePermissions.includes(settings.taskPermission) ? undefined : 'warn'}
            >
              <SegmentedChoice locale={locale} label={t(locale, 'sTaskPermission')} value={settings.taskPermission} options={permissionModes} labelKeyOf={opt => `sTaskPermission_${opt}`} onChange={next => save({ taskPermission: next })} />
            </Field>
            <Field label={t(locale, 'sTaskModels')} help={taskModelsHelp} helpTone={taskModelsHelp ? 'warn' : undefined}>
              <SegmentedChoice locale={locale} label={t(locale, 'sTaskModels')} value={rule.mode} options={['all', 'allow', 'deny']} labelKeyOf={opt => `sTaskModels_${opt}`} onChange={next => save({ taskModels: { mode: next, list: rule.list } })} />
              {rule.mode === 'all' ? null : (
                <div className="dsh-dot-model-picker" role="group" aria-label={t(locale, `sTaskModels_${rule.mode}`)}>
                  <div className="dsh-dot-model-toolbar">
                    <Input
                      className="dsh-dot-model-search"
                      icon={<IconSearchOutlineRegular size={13} />}
                      type="search"
                      aria-label={t(locale, 'sTaskModelsFilter')}
                      placeholder={t(locale, 'sTaskModelsFilter')}
                      value={modelFilter}
                      onChange={event => setModelFilter(event.target.value)}
                    />
                    <div className="dsh-dot-model-summary">
                      <span className="dsh-ui-meta">{t(locale, 'sTaskModelsSelected').replace('{n}', String(rule.list.length))}</span>
                      {rule.list.length > 0 ? (
                        <Button variant="ghost" size="sm" onClick={() => save({ taskModels: { mode: rule.mode, list: [] } })}>{t(locale, 'sTaskModelsClear')}</Button>
                      ) : null}
                    </div>
                  </div>
                  <div className="dsh-dot-model-list">
                    {filteredGroups.length === 0 && staleKeys.length === 0 ? (
                      <div className="dsh-dot-model-empty">{catalogChoices.length === 0 && !models.failed ? t(locale, 'sModelLoading') : t(locale, 'sTaskModelsNoMatch')}</div>
                    ) : null}
                    {filteredGroups.map(group => {
                      const keys = group.items.map(taskModelKey)
                      const selected = keys.filter(key => rule.list.includes(key))
                      const auto = needle !== '' || selected.length > 0
                      return (
                        <details className="dsh-dot-model-group" key={group.provider} open={expandDetails(group.provider, auto)}>
                          <summary className="dsh-dot-model-group-title" onClick={onDetailsClick(group.provider, auto)}>
                            <span className="dsh-dot-model-group-label"><span className="dsh-dot-model-group-name" title={group.name}>{group.name}</span><span className="dsh-dot-model-group-count">{selected.length}/{keys.length}</span></span>
                            <button type="button" className="dsh-dot-model-group-toggle" onClick={event => { event.preventDefault(); event.stopPropagation(); toggleTaskGroup(keys, selected.length !== keys.length) }} onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>{t(locale, selected.length === keys.length ? 'sTaskModelsGroupNone' : 'sTaskModelsGroupAll')}</button>
                          </summary>
                          {group.items.map(choice => {
                            const key = taskModelKey(choice)
                            const on = rule.list.includes(key)
                            return (
                              <Checkbox
                                key={key}
                                className={on ? 'dsh-dot-model-item dsh-dot-model-item--on' : 'dsh-dot-model-item'}
                                checked={on}
                                label={modelMenuShortName(choice)}
                                title={choice.label}
                                onChange={checked => toggleTaskModel(key, checked)}
                              />
                            )
                          })}
                        </details>
                      )
                    })}
                    {staleKeys.length > 0 ? (
                      <div className="dsh-dot-model-group">
                        <div className="dsh-dot-model-group-title">{t(locale, 'sTaskModelsStaleGroup')}</div>
                        {staleKeys.map(key => (
                          <Checkbox
                            key={key}
                            className="dsh-dot-model-item dsh-dot-model-item--on"
                            checked={rule.list.includes(key)}
                            label={`${key} ${t(locale, 'sTaskModelsGone')}`}
                            onChange={checked => toggleTaskModel(key, checked)}
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              )}
            </Field>
            <InlineField
              label={t(locale, 'sIdleCheck')}
              tip={t(locale, 'sIdleCheckDesc')}
              control={<IdleCheckInput locale={locale} value={settings.idleCheckMinutes} onCommit={minutes => save({ idleCheckMinutes: minutes })} />}
            />
          </div>
        </div>
      ) : null}

      {show('github') ? (
        <GithubSettingsSection
          locale={locale}
          api={api}
          settings={settings}
          onSave={next => save({ githubPoll: next })}
        />
      ) : null}

      {show('capabilities') ? (
        <CapabilitiesMcpPanel locale={locale} api={api} settings={settings} onSaved={onSaved} onPick={saveCapabilityGrant} />
      ) : null}

      {show('advanced') ? (
        <>
          <div className="dsh-dot-pane-section">
            <div className="dsh-ui-form">
              {keepalive ? (
                <InlineField
                  label={t(locale, 'sCacheTtl')}
                  tip={t(locale, 'sCacheTtlDesc').replace('{key}', cacheKey).replace('{n}', String(keepalive.defaultMinutes))}
                  control={<IdleCheckInput
                    locale={locale}
                    label={t(locale, 'sCacheTtl')}
                    unit={t(locale, 'sCacheTtlUnit')}
                    value={settings.cacheTtl?.[cacheKey] ?? keepalive.minutes}
                    onCommit={minutes => {
                      const next = { ...settings.cacheTtl }
                      if (minutes === keepalive.defaultMinutes) delete next[cacheKey]
                      else next[cacheKey] = minutes
                      save({ cacheTtl: next })
                    }}
                  />}
                />
              ) : null}
            </div>
          </div>
          <div className="dsh-dot-pane-section">
            <div className="dsh-ui-form">
              <Field label={t(locale, 'sLocks')} tip={t(locale, 'sLocksDesc')}>
                <div className="dsh-dot-lock-grid">
                  {LOCK_SETTING_FIELDS.map(field => {
                    const label = t(locale, `field_${field}` as TextKey)
                    return (
                      <Checkbox
                        key={field}
                        className="dsh-dot-lock-check"
                        checked={settings.locks?.[field] === true}
                        label={label}
                        onChange={checked => save({ locks: { ...settings.locks, [field]: checked } })}
                      />
                    )
                  })}
                </div>
              </Field>
            </div>
          </div>
          {api.previewFactoryReset && api.confirmFactoryReset ? <FactoryResetField locale={locale} api={api} onSaved={onSaved} /> : null}
        </>
      ) : null}
    </div></LocaleContext.Provider>
  )
}

// Selectors spell the root out (.dsh-dot-chat = CHAT_ROOT) so the repository scope check can read them.
