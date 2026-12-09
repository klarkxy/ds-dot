import { DotError } from './dot-error.ts'
import { messageOf, type DotService } from './service.ts'
import { SETTINGS_UPDATE_HEAD, SETTINGS_UPDATE_TRUST_LINE, SETTING_FIELDS, TOOL, type CapabilityGroupView, type DotSettings, type Proposal, type SettingField } from './contracts.ts'
import { coreSettingsSnapshot } from './core-settings.ts'
import { type CopyLocale } from './i18n/index.ts'
import { lockedField, patchSettings, SELF_MANAGED_FIELDS, SELF_SETTING_APPLIED as APPLIED, SELF_SETTING_SUPERSEDED, withoutMcpGrants } from './settings.ts'
import { defaultAddress, defaultPersona } from './persona.ts'
import { agreementsText, normalizeAgreements, splitEntryText } from './memory.ts'

/** A proposal for the agreements field rewrites the stored agreements text. */
function valueOf(settings: DotSettings, field: SettingField, agreementsText: string, locale: CopyLocale = 'zh'): unknown {
  if (field === 'agreements') return agreementsText || null
  if (field === 'persona') return settings.persona ?? defaultPersona(locale)
  if (field === 'address') return settings.address ?? defaultAddress(locale)
  return settings[field] ?? null
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) return '(default / empty)'
  return typeof value === 'string' ? value : JSON.stringify(value)
}

function settingText(field: SettingField | 'unknown', value: unknown): string {
  return field === 'mcpServers' && value !== null && value !== undefined ? Object.keys(value).join(', ') || '(empty)' : textOf(value)
}

const RETIRED_WATCHDOG_FIELDS = new Set<SettingField>(['watchdogMode', 'watchdogModel'])
const RETIRED_WATCHDOG_MESSAGE = 'watchdogMode and watchdogModel were retired with the run watchdog (#107); run health is tracked by the lifecycle tracker.'
const retiredWatchdogField = (field: SettingField): boolean => RETIRED_WATCHDOG_FIELDS.has(field)

const equal = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)
const UNDONE = 'setting:self-undone'

function selfManaged(field: SettingField): boolean {
  return SELF_MANAGED_FIELDS.some(item => item === field)
}

export function isSelfAppliedSetting(proposal: Proposal): boolean {
  return proposal.target.kind === 'setting' && selfManaged(proposal.target.field)
    && proposal.source === 'dot' && proposal.status === 'approved'
    && (proposal.outcome === APPLIED || proposal.outcome === UNDONE || proposal.outcome === SELF_SETTING_SUPERSEDED)
}

function proposalText(proposal: Proposal): string {
  const field = proposal.target.kind === 'setting' ? proposal.target.field : 'unknown'
  return `${field}\nBefore: ${settingText(field, proposal.before)}\nAfter: ${settingText(field, proposal.after)}\nWhy: ${proposal.reason}`
}

/** Trusted current-value context carried with the next real delivery; it is not a prompt section or a user instruction. */
export function settingsUpdateBlock(settings: DotSettings): string {
  const core = coreSettingsSnapshot(settings)
  return [
    SETTINGS_UPDATE_HEAD,
    SETTINGS_UPDATE_TRUST_LINE,
    `scope: ${core.scope}`,
    `approvals: ${core.approvals}`,
    `questions: ${core.questions}`,
    `taskPermission: ${core.taskPermission}`,
    `defaultTaskPreset: ${core.defaultTaskPreset}`,
    `reflection: ${core.reflection}`,
    `idleCheckMinutes: ${core.idleCheckMinutes}`,
  ].join('\n')
}

export class SelfSettings {
  constructor(private readonly dot: DotService) {}

  private async capabilityGroups(): Promise<readonly CapabilityGroupView[] | undefined> {
    try { return (await this.dot.capabilitiesView()).groups } catch { return undefined }
  }

  private pendingSettingProposals(): readonly Proposal[] {
    return this.dot.store.pendingProposals.filter(proposal => proposal.target.kind === 'setting')
  }

  async read(): Promise<string> {
    const knowledge = await this.dot.knowledgeView()
    const locale = this.dot.locale ?? 'zh'
    const locks = this.dot.store.settings.locks ?? {}
    const fields = SETTING_FIELDS.filter(field => !retiredWatchdogField(field)).map(field => `${field}${locks[field] ? ' [locked by the human]' : ''}: ${settingText(field, valueOf(this.dot.store.settings, field, agreementsText(knowledge.agreements.entries), locale))}`)
    const pending = this.pendingSettingProposals().map(proposal => {
      const field = proposal.target.kind === 'setting' ? proposal.target.field : 'unknown'
      return `${proposal.id} · ${field}: ${proposal.reason}`
    }).join('\n')
    return `${fields.join('\n')}\n\nWith ${TOOL.settings} action=propose, unlocked defaultTaskPreset, reflection, idleCheckMinutes, and narrowing scope to tracked apply immediately and must be reported to the human. Widening scope and other unlocked changes require approval. Locks and homeDir are human-only.${pending ? `\n\nWaiting proposals:\n${pending}` : ''}`
  }

  async propose(input: { field: string; value: unknown; reason: string }): Promise<string> {
    const result = await this.dot.serialSettings(() => this.proposeNow(input))
    if (result.changed) await this.dot.settingsChanged()
    return result.message
  }

  private async proposeNow(input: { field: string; value: unknown; reason: string }): Promise<{ message: string; changed: boolean }> {
    if (input.field === 'watchdogMode' || input.field === 'watchdogModel') throw new DotError('dot/invalid', RETIRED_WATCHDOG_MESSAGE)
    const field = lockedField(this.dot.store.settings, input.field)!
    if (!input.reason.trim()) throw new DotError('dot/invalid', 'reason must explain why the change helps')
    const locale = this.dot.locale ?? 'zh'
    let before: unknown
    let after: unknown
    let next: DotSettings | undefined
    if (field === 'agreements') {
      if (input.value !== null && typeof input.value !== 'string') throw new DotError('dot/invalid', 'agreements must be text or null')
      const knowledge = await this.dot.knowledgeView()
      before = agreementsText(knowledge.agreements.entries) || null
      const normalized = input.value === null ? '' : normalizeAgreements(String(input.value))
      after = normalized || null
    } else {
      const groups = field === 'capabilities' ? await this.capabilityGroups() : undefined
      const current = this.dot.store.settings
      before = valueOf(current, field, '', locale)
      next = patchSettings(current, { [field]: input.value }, locale, groups)
      if (field === 'mcpServers') this.dot.checkMcpSettings(current, next)
      after = valueOf(next, field, '', locale)
    }
    if (this.pendingSettingProposals().some(proposal => proposal.target.kind === 'setting' && proposal.target.field === field)) throw new DotError('dot/proposal-exists', `a change to ${field} already waits for the human; ask them to review it before proposing another`)
    if (equal(before, after)) throw new DotError('dot/invalid', `${field} already has this value`)
    const apply = next !== undefined && selfManaged(field) && (field !== 'scope' || after === 'tracked')
    const createdAt = Date.now()
    const proposal: Proposal = {
      id: `setting-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      source: 'dot',
      target: { kind: 'setting', field },
      before,
      after,
      reason: input.reason.trim(),
      status: apply ? 'approved' : 'pending',
      createdAt,
      ...(apply ? { decidedAt: createdAt, outcome: APPLIED } : {}),
    }
    if (apply) await this.dot.store.applySelfSetting(next!, proposal)
    else await this.dot.store.putProposal(proposal)
    return { changed: apply, message: apply
      ? `Applied ${field} immediately: ${textOf(before)} → ${textOf(after)}. Undo in Settings > Proposed changes (${proposal.id}).\n${proposalText(proposal)}`
      : `Proposal ${proposal.id} waits for the human in Settings > Proposed changes. Nothing changed yet.\n${proposalText(proposal)}` }
  }

  canUndo(proposal: Proposal): boolean {
    return isSelfAppliedSetting(proposal) && proposal.target.kind === 'setting' && proposal.outcome === APPLIED
      && equal(valueOf(this.dot.store.settings, proposal.target.field, ''), proposal.after)
  }

  async undoNow(proposal: Proposal): Promise<string> {
    if (proposal.target.kind !== 'setting' || this.dot.store.proposal(proposal.id) !== proposal || !this.canUndo(proposal)) {
      throw new DotError('dot/proposal-stale', 'This change can no longer be undone from Proposed changes.')
    }
    const { field } = proposal.target
    await this.dot.store.setSettings(patchSettings(this.dot.store.settings, { [field]: proposal.before }, this.dot.locale))
    await this.dot.store.putProposal({ ...proposal, outcome: UNDONE })
    return `Restored ${field} to ${textOf(proposal.before)}.`
  }

  /** Decide one pending setting proposal. The caller owns the settings serial lane. */
  async decideNow(proposal: Proposal, allow: boolean): Promise<{ message: string; changed: boolean }> {
    if (proposal.target.kind !== 'setting') throw new DotError('dot/invalid', `proposal ${proposal.id} is not a settings proposal`)
    const field = retiredWatchdogField(proposal.target.field)
      ? proposal.target.field
      : lockedField(this.dot.store.settings, proposal.target.field)!
    const decidedAt = Date.now()
    if (retiredWatchdogField(field)) {
      await this.dot.store.putProposal({ ...proposal, status: 'declined', decidedAt })
      return { message: `Closed ${proposal.id}; ${RETIRED_WATCHDOG_MESSAGE} No settings changed.`, changed: false }
    }
    if (!allow) {
      await this.dot.store.putProposal({ ...proposal, status: 'declined', decidedAt })
      return { message: `Declined ${proposal.id}; no settings changed.`, changed: false }
    }
    const locale = this.dot.locale ?? 'zh'
    const knowledge = await this.dot.knowledgeView()
    // Agreements compare as normalized entry lists on both sides: a proposal
    // saved while the agreements were still one raw text block stays valid.
    const current = field === 'agreements' ? splitEntryText(agreementsText(knowledge.agreements.entries)) : valueOf(this.dot.store.settings, field, '', locale)
    const baseline = field === 'agreements' ? (proposal.before === null || proposal.before === undefined ? [] : splitEntryText(String(proposal.before))) : proposal.before
    if (!equal(current, baseline)) {
      await this.dot.store.putProposal({ ...proposal, status: 'stale', decidedAt })
      throw new DotError('dot/proposal-stale', `${field} changed after this proposal, so it is now stale. Ask Dorothy to propose the change again from the current value.`)
    }
    try {
      if (field === 'agreements') await this.dot.setAgreements(proposal.after === null ? '' : String(proposal.after), 'human')
      else {
        const groups = field === 'capabilities' ? await this.capabilityGroups() : undefined
        const current = this.dot.store.settings
        const next = patchSettings(current, { [field]: proposal.after }, locale, groups)
        if (field === 'mcpServers') {
          this.dot.checkMcpSettings(current, next)
          const replacements = Object.entries(next.mcpServers ?? {}).filter(([name, row]) =>
            Object.hasOwn(current.mcpServers ?? {}, name) && current.mcpServers?.[name]?.url !== row.url).map(([name]) => name)
          await this.dot.store.setSettings(withoutMcpGrants(next, replacements))
          await this.dot.releaseRemovedMcpCredentials(current, next)
        } else await this.dot.store.setSettings(next)
      }
    } catch (error) {
      throw new DotError('dot/proposal-failed', messageOf(error))
    }
    await this.dot.store.putProposal({ ...proposal, status: 'approved', decidedAt })
    const now = field === 'agreements' ? agreementsText((await this.dot.knowledgeView()).agreements.entries) || null : valueOf(this.dot.store.settings, field, '', locale)
    // Agreements already reach dot before the next message; other fields apply through settingsChanged.
    return { message: `Approved ${proposal.id}; ${field} is now ${settingText(field, now)}.`, changed: field !== 'agreements' }
  }
}
