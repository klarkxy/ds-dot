/**
 * Small reusable settings controls: the model picker, labelled fields with
 * help tips, the idle-check minutes input and the pane loading skeleton.
 */
import { groupModelMenuChoices, modelMenuEffortLabel, modelMenuEffortOptions, type ModelMenuChoice } from '@klarkxy/dsh-plugin-kit/model-menu'
import { renderModelPicker, type RenderFactorySlot } from '@klarkxy/dsh-plugin-kit/model-picker'
import { IconInfoOutlineRegular, Input, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { ModelChoice } from './contracts.ts'
import { t, type CopyLocale } from './ui-copy.ts'

export const LocaleContext = createContext<CopyLocale>('zh')

const FOLLOW = ''
const keyOf = (choice: { provider: string; model: string }) => JSON.stringify([choice.provider, choice.model])
/** Entry of the task model list; the host side builds the same key (task-models.ts). */
export const taskModelKey = (choice: { provider: string; model: string }) => `${choice.provider}/${choice.model}`

/** Shared trigger for the main and review-model pickers; the optional factory upgrades the same write path when installed. */
export function ModelPickerInput({ locale, renderFactorySlot, choices, selected, onPick, onClear, followLabel, label }: {
  locale: CopyLocale
  renderFactorySlot: RenderFactorySlot | undefined
  choices: readonly ModelMenuChoice[]
  selected: ModelChoice | undefined
  onPick: (choice: ModelChoice) => void
  onClear: () => void
  followLabel: string
  label: string
}) {
  const groups = groupModelMenuChoices(choices, '')
  const selectedChoice = selected ? choices.find(item => item.provider === selected.provider && item.model === selected.model) : undefined
  const efforts = modelMenuEffortOptions(selectedChoice, selected?.reasoningEffort)
  const route = (choice: { provider: string; model: string }, effort: string | undefined): ModelChoice => ({
    provider: choice.provider,
    model: choice.model,
    ...(effort ? { reasoningEffort: effort } : {}),
  })
  const pickRoute = (picked: { provider: string; model: string }) => {
    const effort = selected?.reasoningEffort
    const choice = choices.find(item => item.provider === picked.provider && item.model === picked.model)
    onPick(route(picked, effort && choice?.efforts.some(item => item.id === effort) ? effort : undefined))
  }
  const pickKey = (key: string) => {
    if (key === FOLLOW) { onClear(); return }
    const choice = choices.find(item => keyOf(item) === key)
    if (choice) pickRoute(choice)
  }
  const selectedEffort = selected?.reasoningEffort
  const effortRow = selectedEffort ? efforts.find(item => item.id === selectedEffort) ?? { id: selectedEffort, name: selectedEffort } : undefined
  return renderModelPicker(renderFactorySlot, {
    locale,
    choices,
    selected: selected ? { provider: selected.provider, model: selected.model } : undefined,
    onPick: pickRoute,
    onPickWithEffort: (picked, effort) => onPick(route(picked, effort)),
    leading: [{ id: 'follow', label: followLabel, selected: selected === undefined }],
    onPickLeading: onClear,
    efforts,
    selectedEffort: selectedEffort ?? '',
    onPickEffort: effort => { if (selected) onPick(route(selected, effort)) },
    triggerLabel: selected ? (selectedChoice?.label ?? `${selected.provider} / ${selected.model}`) : followLabel,
    triggerEffortLabel: effortRow ? modelMenuEffortLabel(effortRow, locale) : undefined,
    modelLabel: label,
    effortLabel: t(locale, 'sModelEffort'),
    defaultEffortLabel: t(locale, 'sModelEffortDefault'),
    searchPlaceholder: t(locale, 'sTaskModelsFilter'),
    emptyLabel: t(locale, 'sTaskModelsNoMatch'),
    clearSearchLabel: t(locale, 'sTaskModelsClear'),
    retryLabel: t(locale, 'retry'),
    listClassName: 'dsh-dot-chat',
  }, {
    fallback: (
      <div className="dsh-dot-model-selects">
        <select className="dsh-ui-select" aria-label={label} value={selected ? keyOf(selected) : FOLLOW} onChange={event => pickKey(event.target.value)}>
          <option value={FOLLOW}>{followLabel}</option>
          {groups.map(group => (
            <optgroup key={group.provider} label={group.name}>
              {group.items.map(choice => <option key={keyOf(choice)} value={keyOf(choice)}>{choice.label}</option>)}
            </optgroup>
          ))}
        </select>
        {selected && efforts.length > 0 ? (
          <select
            className="dsh-ui-select"
            aria-label={t(locale, 'sModelEffort')}
            value={selected.reasoningEffort ?? ''}
            onChange={event => onPick(route(selected, event.target.value || undefined))}
          >
            <option value="">{t(locale, 'sModelEffortDefault')}</option>
            {efforts.map(effort => <option key={effort.id} value={effort.id}>{modelMenuEffortLabel(effort, locale)}</option>)}
          </select>
        ) : null}
      </div>
    ),
  })
}

/** Info icon button that shows field guidance on hover/focus and pins it on click or tap. */
export function HelpTip({ locale, fieldLabel, text }: { locale: CopyLocale; fieldLabel: string; text: string }) {
  return (
    <Tooltip label={text} side="top" portal maxWidth={260} openOnClick>
      <button
        type="button"
        className="dsh-dot-help-tip"
        aria-label={t(locale, 'sHelpTip').replace('{field}', fieldLabel)}
      >
        <IconInfoOutlineRegular size={13} />
      </button>
    </Tooltip>
  )
}

export function Field({ label, tip, help, helpTone, children }: {
  label: string
  tip?: string | undefined
  help?: string | undefined
  helpTone?: 'warn' | undefined
  children: ReactNode
}) {
  const locale = useContext(LocaleContext)
  return (
    <div className="dsh-ui-field">
      <div className="dsh-dot-setting-head">
        <span className="dsh-ui-label">
          <span>{label}</span>
          {tip ? <HelpTip locale={locale} fieldLabel={label} text={tip} /> : null}
        </span>
      </div>
      {children}
      {help ? <span className={helpTone === 'warn' ? 'dsh-ui-help dsh-ui-warn' : 'dsh-ui-help'}>{help}</span> : null}
    </div>
  )
}

/** Single-row setting for boolean switches and compact numeric inputs. */
export function InlineField({ label, tip, control, below }: {
  label: string
  tip?: string | undefined
  control: ReactNode
  below?: ReactNode
}) {
  const locale = useContext(LocaleContext)
  return (
    <div className="dsh-ui-field">
      <div className="dsh-dot-inline-row">
        <span className="dsh-ui-label dsh-dot-inline-label">
          <span>{label}</span>
          {tip ? <HelpTip locale={locale} fieldLabel={label} text={tip} /> : null}
        </span>
        <div className="dsh-dot-inline-control">{control}</div>
      </div>
      {below}
    </div>
  )
}

/** The longest routine-check interval the host accepts, in minutes; 0 turns the check off. */
const IDLE_CHECK_MAX = 1440

/** Minutes between routine checks; saved when the field loses focus, and a value the host would refuse goes back to the saved one. */
export function IdleCheckInput({ locale, value, onCommit, label, unit }: { locale: CopyLocale; value: number; onCommit: (minutes: number) => void; label?: string; unit?: string }) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => { setDraft(String(value)) }, [value])
  const commit = () => {
    const text = draft.trim()
    const minutes = Number(text)
    if (text === '' || !Number.isInteger(minutes) || minutes < 0 || minutes > IDLE_CHECK_MAX) { setDraft(String(value)); return }
    if (minutes !== value) onCommit(minutes)
  }
  return (
    <div className="dsh-dot-idle-check">
      <Input
        className="dsh-dot-idle-input"
        type="number"
        inputMode="numeric"
        min={0}
        max={IDLE_CHECK_MAX}
        step={1}
        aria-label={label ?? t(locale, 'sIdleCheck')}
        value={draft}
        onChange={event => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
      />
      <span className="dsh-ui-meta">{unit ?? t(locale, 'sIdleCheckUnit')}</span>
    </div>
  )
}

/** Placeholder blocks while a drawer page reads its data; the label stays for screen readers. */
export function PaneSkeleton({ label, rows = 4 }: { label: string; rows?: number }) {
  return (
    <div className="dsh-dot-skeleton" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="dsh-dot-skeleton-card" aria-hidden="true">
          <span className="dsh-dot-skeleton-bar" data-w="title" />
          <span className="dsh-dot-skeleton-bar" data-w="field" />
          <span className="dsh-dot-skeleton-bar" data-w="line" />
        </div>
      ))}
    </div>
  )
}
