/**
 * Extra capabilities authorization: plugin, MCP and host tool grants as clean
 * group-level rows whose tools stay collapsed until expanded. MCP servers
 * themselves are managed in DSH Plugins › Connectors; a stored legacy row only
 * gets a one-time cleanup banner here.
 */
import { Button, Checkbox, IconChevronRightOutlineRegular, IconCloseOutlineRegular, IconSearchOutlineRegular, Input, SegmentedTabs, type SegmentedTab } from '@deepseek-ai/dsh-client-ui-primitives'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { mcpPrefix, type CapabilityGrant, type CapabilityCatalogView, type CapabilityGroupView, type CapabilityToolView, type DotSettings } from './contracts.ts'
import type { SettingsApi } from './settings-panel.tsx'
import { PaneSkeleton } from './settings-fields.tsx'
import { t, type CopyLocale, type TextKey } from './ui-copy.ts'

const GRANT_MODES: readonly [CapabilityGrant, CapabilityGrant, CapabilityGrant] = ['off', 'ask', 'auto']
const CAPABILITIES_POLL_MS = 30_000

function isPageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

export function SegmentedChoice<T extends string>({ locale, label, value, options, labelKeyOf, titleKeyOf, onChange }: {
  locale: CopyLocale
  label: string
  value: T
  options: readonly [T, ...T[]]
  labelKeyOf: (option: T) => TextKey
  titleKeyOf?: (option: T) => TextKey
  onChange: (next: T) => void
}) {
  const baseId = useId()
  const items = useMemo(() => options.map(option => ({
    id: `${baseId}-${option}`,
    panelId: `${baseId}-${option}-panel`,
    value: option,
    label: <span className="dsh-dot-seg-label" title={t(locale, titleKeyOf === undefined ? labelKeyOf(option) : titleKeyOf(option))}>{t(locale, labelKeyOf(option))}</span>,
  })) as unknown as readonly [SegmentedTab<T>, ...SegmentedTab<T>[]], [baseId, locale, options, labelKeyOf, titleKeyOf])
  return (
    <SegmentedTabs<T>
      size="sm"
      label={label}
      items={items}
      value={value}
      onChange={next => { if (next !== value) onChange(next) }}
    />
  )
}

/** Explicit text reset of one stored grant row. Never an icon, never next to a remove control. */
function GrantReset({ locale, selector, onPick }: {
  locale: CopyLocale
  selector: string
  onPick: (selector: string, grant: CapabilityGrant | undefined) => void
}) {
  return <Button variant="ghost" size="sm" className="dsh-dot-cap-clear" onClick={() => onPick(selector, undefined)}>{t(locale, 'sCapClear')}</Button>
}

/**
 * The off/ask/auto control of one row. A row without its own grant row shows
 * the value it inherits, dimmed; the clear button removes its own override.
 */
function GrantPicker({ locale, label, chain, grants, applied, onPick, hideClear }: {
  locale: CopyLocale
  label: string
  /** Selectors this row answers to, most specific first; the first owns the write. */
  chain: readonly string[]
  grants: Readonly<Record<string, CapabilityGrant>>
  /** Grant the live segment applied to this tool; compared for the next-segment badge. */
  applied?: CapabilityGrant | undefined
  /** Drop the reset slot (managed server rows reset through the override row instead). */
  hideClear?: boolean
  onPick: (selector: string, grant: CapabilityGrant | undefined) => void
}) {
  const own = chain[0]
  let effective: CapabilityGrant = 'off'
  for (const selector of chain) {
    const grant = grants[selector]
    if (grant !== undefined) { effective = grant; break }
  }
  const hasOwn = own !== undefined && grants[own] !== undefined
  return (
    <span className="dsh-dot-cap-grant" data-inherited={hasOwn ? undefined : ''}>
      <SegmentedChoice locale={locale} label={label} value={effective} options={GRANT_MODES} labelKeyOf={option => `sCapShort_${option}` as TextKey} titleKeyOf={option => `sCap_${option}` as TextKey} onChange={next => { if (own !== undefined) onPick(own, next) }} />
      {hideClear === true ? null : (
        <span className="dsh-dot-cap-clear-slot">{hasOwn ? (
          <GrantReset locale={locale} selector={own!} onPick={onPick} />
        ) : null}</span>
      )}
      {applied !== undefined && applied !== effective ? <span className="dsh-dot-cap-badge">{t(locale, 'sCapNext')}</span> : null}
    </span>
  )
}

type PolledViewState<T> = {
  readonly view: T | undefined
  readonly error: string
  readonly refresh: () => void
}

function usePolledView<T>(
  enabled: boolean,
  fetchView: (signal: AbortSignal) => Promise<T>,
  dep: SettingsApi,
  intervalMs: number,
): PolledViewState<T> {
  const [state, setState] = useState<{ readonly view: T | undefined; readonly error: string }>({ view: undefined, error: '' })
  const [round, setRound] = useState(0)
  const lastTextRef = useRef('')
  const fetchRef = useRef(fetchView)
  fetchRef.current = fetchView
  useEffect(() => {
    if (!enabled) return
    const life = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let inFlight = false
    const schedule = () => {
      if (life.signal.aborted || isPageHidden() || inFlight) return
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => { timer = undefined; void load() }, intervalMs)
    }
    const load = () => {
      if (life.signal.aborted || inFlight) return
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      inFlight = true
      return fetchRef.current(life.signal).then(
        next => {
          if (life.signal.aborted) return
          const text = JSON.stringify(next)
          if (text !== lastTextRef.current) {
            lastTextRef.current = text
            setState({ view: next, error: '' })
          } else {
            setState(prev => prev.error === '' ? prev : { ...prev, error: '' })
          }
        },
        failure => {
          if (!life.signal.aborted) setState(prev => ({ ...prev, error: failure instanceof Error ? failure.message : String(failure) }))
        },
      ).finally(() => {
        inFlight = false
        schedule()
      })
    }
    const onVisibility = () => {
      if (isPageHidden()) {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      } else {
        void load()
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    void load()
    return () => {
      life.abort()
      if (timer !== undefined) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, dep, intervalMs, round])
  const refresh = useCallback(() => setRound(value => value + 1), [])
  return { ...state, refresh }
}

function useCapabilityCatalog(api: SettingsApi): PolledViewState<CapabilityCatalogView> {
  return usePolledView(
    api.capabilities !== undefined,
    signal => api.capabilities!(signal),
    api,
    CAPABILITIES_POLL_MS,
  )
}

export function CapabilitiesMcpPanel({ locale, api, settings, onPick, onSaved }: {
  locale: CopyLocale
  api: SettingsApi
  settings: DotSettings
  onPick: (selector: string, grant: CapabilityGrant | undefined) => void
  onSaved: (next: DotSettings) => void
}) {
  const grants = settings.capabilities?.grants ?? {}
  const cap = useCapabilityCatalog(api)
  const [capFilter, setCapFilter] = useState('')
  const [onlyOn, setOnlyOn] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [busy, setBusy] = useState(false)
  // Summary clicks record the user's choice against the automatic answer
  // then showing. Search, and any later change to that automatic answer,
  // drop the override. The native toggle event is ignored: mounting
  // <details open> fires one and would lock the first painted state.
  const manual = useRef<Record<string, boolean>>({})
  const manualAuto = useRef<Record<string, boolean>>({})
  const needleSeen = useRef<string | null>(null)
  const [detailsRev, bumpDetails] = useState(0)

  const legacyServers = Object.entries(settings.mcpServers ?? {})
  if (api.capabilities === undefined && legacyServers.length === 0) return null
  const capPending = api.capabilities !== undefined && cap.view === undefined && cap.error === ''
  if (capPending) return <PaneSkeleton label={t(locale, 'settingsLoading')} />

  const capView = cap.view
  const applied = capView?.applied ?? {}

  /* ---------- shared grant helpers ---------- */
  const effectiveFor = (chain: readonly string[]): CapabilityGrant => {
    for (const selector of chain) { const grant = grants[selector]; if (grant !== undefined) return grant }
    return 'off'
  }

  /* ---------- legacy cleanup ---------- */
  const fail = (failure: unknown) => setSaveError(failure instanceof Error ? failure.message : String(failure))
  const dismissLegacy = async () => {
    if (api.mcpLegacyDismiss === undefined) return
    setBusy(true)
    try {
      const saved = await api.mcpLegacyDismiss()
      setSaveError('')
      onSaved(saved)
      cap.refresh()
    } catch (failure) {
      fail(failure)
    } finally {
      setBusy(false)
    }
  }

  /* ---------- capability catalog helpers ---------- */
  const capNeedle = capFilter.trim().toLowerCase()
  if (needleSeen.current !== capNeedle) {
    if (needleSeen.current !== null) {
      manual.current = {}
      manualAuto.current = {}
    }
    needleSeen.current = capNeedle
  }
  const matchesTool = (tool: CapabilityToolView) => capNeedle === '' || tool.name.toLowerCase().includes(capNeedle) || (tool.description ?? '').toLowerCase().includes(capNeedle)
  const displayedLabel = (group: CapabilityGroupView): string =>
    group.kind === 'host' ? t(locale, 'sCapHostGroup')
    : group.id === 'builtin' ? t(locale, 'sCapBuiltinGroup')
    : group.id.startsWith('builtin:') ? t(locale, `sCapBuiltin_${group.id.slice('builtin:'.length)}` as TextKey) || group.label
    // `bundle / entry` labels and bare entry ids may carry an npm scope; drop it
    // for display (the full id stays on `title`).
    : group.label.split(' / ').map(part => part.startsWith('@') && part.includes('/') ? part.slice(part.indexOf('/') + 1) : part).join(' / ')
  const groupSelfHits = (group: CapabilityGroupView): boolean =>
    capNeedle !== '' && (displayedLabel(group).toLowerCase().includes(capNeedle) || group.id.toLowerCase().includes(capNeedle))
  const groupHits = (group: CapabilityGroupView): boolean =>
    groupSelfHits(group) || group.tools.some(matchesTool) || (group.children ?? []).some(groupHits)
  const countTools = (group: CapabilityGroupView): number =>
    group.tools.length + (group.children ?? []).reduce((sum, child) => sum + countTools(child), 0)
  const countTaskOnly = (group: CapabilityGroupView): number =>
    group.tools.filter(tool => tool.taskOnly === true).length
      + (group.children ?? []).reduce((sum, child) => sum + countTaskOnly(child), 0)
  // A group grant can never apply to task-only tools, so a group whose tools
  // are all task-only has nothing for the picker to do. Empty groups keep it.
  const groupAllTaskOnly = (group: CapabilityGroupView): boolean =>
    countTools(group) > 0 && countTaskOnly(group) === countTools(group)
  const countsTowardGroup = (tool: CapabilityToolView): boolean => tool.taskOnly !== true && tool.missing !== true
  const kindLabel = (group: CapabilityGroupView): string =>
    group.kind === 'mcp' ? t(locale, 'sCapKind_mcp')
    : group.kind === 'builtin' ? t(locale, 'sCapKind_builtin')
    : group.kind === 'plugin' || group.kind === 'entry' ? t(locale, 'sCapKind_plugin')
    : t(locale, 'sCapKind_unknown')
  /** A group counts as "on" when any tool in it resolves to a grant above off. */
  const groupGranted = (group: CapabilityGroupView, parents: readonly string[] = []): boolean => {
    const chain = group.kind === 'host' || group.id === 'builtin' ? parents : [group.id, ...parents]
    return group.tools.some(tool => tool.taskOnly !== true && effectiveFor([`tool:${tool.name}`, ...chain]) !== 'off')
      || (group.tools.length === 0 && (group.children ?? []).length === 0 && group.kind !== 'host' && group.id !== 'builtin' && effectiveFor(chain) !== 'off')
      || (group.children ?? []).some(child => groupGranted(child, chain))
  }

  /**
   * Details expansion: collapsed by default, opening only while searched or
   * while any grant is in effect; a manual toggle wins once, then reverts to
   * the automatic answer so the view never sticks open.
   */
  const expandDetails = (id: string, auto: boolean): boolean => {
    void detailsRev
    if (capNeedle !== '') return auto
    const picked = manual.current[id]
    if (picked === undefined) return auto
    if (manualAuto.current[id] !== auto) {
      delete manual.current[id]
      delete manualAuto.current[id]
      return auto
    }
    return picked
  }
  const onDetailsClick = (id: string, auto: boolean) => (event: MouseEvent<HTMLElement>) => {
    const target = event.target as { closest?: (selector: string) => unknown } | null
    if (target && typeof target.closest === 'function' && target.closest('button, a, input, textarea, [role="tab"]')) return
    const details = event.currentTarget.parentElement
    if (!details || details.tagName !== 'DETAILS') return
    manual.current[id] = !(details as HTMLDetailsElement).open
    manualAuto.current[id] = auto
    bumpDetails(rev => rev + 1)
  }

  /** Compact collapsed row of one tool inside an expanded group body. */
  const toolRow = (group: CapabilityGroupView, tool: CapabilityToolView, chain: readonly string[]): ReactNode => {
    const toolChain = [`tool:${tool.name}`, ...chain]
    // Only a grantable group with exactly one tool has a picker to stand in for this row.
    // Search that leaves a single visible tool must not hide the tool-level control.
    const soloNoOwnGrant = group.kind !== 'host' && group.id !== 'builtin'
      && group.tools.length === 1 && (group.children ?? []).length === 0
      && grants[`tool:${tool.name}`] === undefined
    const toolPrefix = mcpPrefix(group.label)
    const toolLabel = group.kind === 'mcp' && tool.name.startsWith(toolPrefix) ? tool.name.slice(toolPrefix.length) : tool.name
    return (
      <div key={tool.name} className="dsh-dot-cap-row">
        <span className="dsh-dot-cap-name dsh-dot-cap-tool" title={tool.name}>
          <code>{toolLabel}</code>
          {tool.description !== undefined ? <span className="dsh-dot-cap-desc">{tool.description}</span> : null}
        </span>
        {tool.missing === true ? <span className="dsh-dot-cap-badge">{t(locale, 'sCapMissing')}</span> : null}
        {tool.conditional ? <span className="dsh-dot-cap-badge">{t(locale, 'sCapConditional')}</span> : null}
        {tool.taskOnly === true ? <span className="dsh-dot-cap-badge dsh-dot-cap-badge--warn" title={t(locale, 'sCapTaskOnlyHint')}>{t(locale, 'sCapTaskOnly')}</span> : null}
        {tool.taskOnly === true ? (
          grants[`tool:${tool.name}`] !== undefined ? (
            <span className="dsh-dot-cap-grant">
              <GrantReset locale={locale} selector={`tool:${tool.name}`} onPick={onPick} />
            </span>
          ) : null
        ) : soloNoOwnGrant ? null : (
          <GrantPicker locale={locale} label={tool.name} chain={toolChain} grants={grants} applied={tool.missing === true ? undefined : (applied[tool.name] ?? 'off')} onPick={onPick} />
        )}
      </div>
    )
  }

  /**
   * One capability group as a clean group-level row: name, kind tag, tool
   * count and a group grant control. Individual tools stay collapsed in the
   * expandable body and render as compact wrapping rows.
   */
  const groupRows = (group: CapabilityGroupView, parents: readonly string[], showFull = false): ReactNode => {
    // The host and builtin groups are display-only: their tools grant one by one / via children.
    const chain = group.kind === 'host' || group.id === 'builtin' ? parents : [group.id, ...parents]
    const changed = group.tools.some(tool => countsTowardGroup(tool) && (applied[tool.name] ?? 'off') !== effectiveFor([`tool:${tool.name}`, ...chain]))
    const label = displayedLabel(group)
    const selfHit = showFull || groupSelfHits(group)
    if (capNeedle !== '' && !selfHit && !groupHits(group)) return null
    const tools = selfHit || capNeedle === '' ? group.tools : group.tools.filter(matchesTool)
    const displayGrant = group.kind === 'host' || group.id === 'builtin' ? 'off' : effectiveFor(chain)
    // Host/builtin roots always show their tools: they are display-only and
    // collapsing them would hide the only grant controls those tools have.
    const displayOnly = group.kind === 'host' || group.id === 'builtin'
    const autoOpen = displayOnly || capNeedle !== ''
    const open = expandDetails(`group:${group.id}`, autoOpen)
    return (
      <details key={group.id} className="dsh-dot-cap-group" data-grant={displayGrant === 'off' ? 'off' : undefined} open={open}>
        <summary className="dsh-dot-cap-head" onClick={onDetailsClick(`group:${group.id}`, autoOpen)}>
          <IconChevronRightOutlineRegular size={12} className="dsh-dot-cap-chev" />
          <span className="dsh-dot-cap-name" title={group.id}>
            {label}{group.kind === 'builtin' && group.id !== 'builtin' ? null : <span className="dsh-dot-cap-tag">{kindLabel(group)}</span>}
            <span className="dsh-dot-cap-count">{t(locale, 'sCapToolCount').replace('{n}', String(countTools(group)))}</span>
          </span>
          {group.missing === true ? <span className="dsh-dot-cap-badge">{t(locale, 'sCapMissing')}</span> : null}
          {changed ? <span className="dsh-dot-cap-badge">{t(locale, 'sCapNext')}</span> : null}
          {group.kind === 'host' || group.id === 'builtin' ? null : groupAllTaskOnly(group) ? (
            grants[group.id] !== undefined ? (
              <span className="dsh-dot-cap-control" onClick={event => event.preventDefault()}>
                <span className="dsh-dot-cap-grant">
                  <GrantReset locale={locale} selector={group.id} onPick={onPick} />
                </span>
              </span>
            ) : null
          ) : (
            <span className="dsh-dot-cap-control" onClick={event => event.preventDefault()}>
              <GrantPicker locale={locale} label={label} chain={chain} grants={grants} applied={undefined} onPick={onPick} />
            </span>
          )}
        </summary>
        <div className="dsh-dot-cap-body">
          {tools.map(tool => toolRow(group, tool, chain))}
          {(group.children ?? []).map(child => groupRows(child, chain, selfHit))}
        </div>
      </details>
    )
  }

  /* ---------- assembly ---------- */
  const sectionOf = (group: CapabilityGroupView): 'mcp' | 'plugin' | 'host' =>
    group.kind === 'mcp' ? 'mcp' : group.kind === 'plugin' || group.kind === 'entry' ? 'plugin' : 'host'
  const allGroups = capView?.groups ?? []
  const shownGroups = allGroups.filter(group => (capNeedle === '' || groupHits(group)) && (!onlyOn || groupGranted(group)))

  const legacyBanner = legacyServers.length === 0 ? null : (
    <div className="dsh-dot-mcp-legacy" role="alert">
      {saveError !== '' ? (
        <div className="dsh-ui-error" role="alert">
          {saveError}
          <Button variant="ghost" size="sm" aria-label={t(locale, 'dismissError')} title={t(locale, 'dismissError')} onClick={() => setSaveError('')}><IconCloseOutlineRegular size={12} /></Button>
        </div>
      ) : null}
      <div className="dsh-dot-mcp-legacy-title">{t(locale, 'sMcpLegacyTitle')}</div>
      <div className="dsh-dot-mcp-legacy-list">
        {legacyServers.map(([name, server]) => <div key={name} className="dsh-dot-mcp-legacy-row"><code>{name}</code> — {server.url}</div>)}
      </div>
      <p className="dsh-dot-mcp-legacy-note">{t(locale, 'sMcpLegacyNote')}</p>
      <Button variant="primary" size="sm" disabled={busy || api.mcpLegacyDismiss === undefined} onClick={() => void dismissLegacy()}>{t(locale, 'sMcpLegacyClear')}</Button>
    </div>
  )

  const capHalf = api.capabilities === undefined ? null : (
    <div className="dsh-dot-caps">
      <div className="dsh-dot-cap-section dsh-dot-cap-section--main">{t(locale, 'sCapGrants')}</div>
      <div className="dsh-dot-cap-toolbar">
        <Input
          className="dsh-dot-cap-search"
          icon={<IconSearchOutlineRegular size={13} />}
          type="search"
          aria-label={t(locale, 'sCapFilter')}
          placeholder={t(locale, 'sCapFilter')}
          value={capFilter}
          onChange={event => setCapFilter(event.target.value)}
        />
        <Checkbox checked={onlyOn} label={t(locale, 'sCapOnlyOn')} onChange={next => setOnlyOn(next)} />
      </div>
      {cap.error ? <div className="dsh-ui-error" role="alert">{cap.error}</div> : null}
      {capView === undefined ? null : (
        <>
          {capView.groups.length === 0 ? <div className="dsh-dot-model-empty">{t(locale, 'sCapEmpty')}</div> : null}
          {(['mcp', 'plugin', 'host'] as const).map(section => {
            const rows = shownGroups.filter(group => sectionOf(group) === section)
            if (rows.length === 0) return null
            return (
              <div key={section} className="dsh-dot-cap-section-wrap">
                <div className="dsh-dot-cap-section">{t(locale, `sCapSec_${section}` as TextKey)}</div>
                {rows.map(group => groupRows(group, []))}
              </div>
            )
          })}
          <details className="dsh-dot-cap-group dsh-dot-cap-group--locked">
            <summary className="dsh-dot-cap-head">
              <span className="dsh-dot-cap-name">{t(locale, 'sCapLockedTitle')}<span className="dsh-dot-cap-count">{t(locale, 'sCapToolCount').replace('{n}', String(capView.locked.length))}</span></span>
              <span className="dsh-dot-cap-badge dsh-dot-cap-badge--on">{t(locale, 'sCapAlways')}</span>
            </summary>
            <div className="dsh-dot-cap-body dsh-dot-cap-locked">{capView.locked.map(name => <span key={name} className="dsh-dot-cap-locked-name">{name}</span>)}</div>
          </details>
        </>
      )}
    </div>
  )

  return (
    <div className="dsh-dot-capmcp">
      <p className="dsh-dot-cap-intro">{t(locale, 'sCapIntro')}</p>
      {legacyBanner}
      {capHalf}
    </div>
  )
}
