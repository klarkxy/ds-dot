import { DotError, messageOf, type DotService } from './service.ts'
import { SETTINGS_UPDATE_HEAD, SETTINGS_UPDATE_TRUST_LINE, SETTING_FIELDS, TOOL, type CapabilityGroupView, type DotSettings, type Proposal, type SettingField } from './contracts.ts'
import { coreSettingsSnapshot } from './core-settings.ts'
import { type CopyLocale } from './i18n/index.ts'
import { lockedField, patchSettings } from './settings.ts'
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

const equal = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)

export function proposalText(proposal: Proposal): string {
  const field = proposal.target.kind === 'setting' ? proposal.target.field : 'unknown'
  return `${field}\nBefore: ${textOf(proposal.before)}\nAfter: ${textOf(proposal.after)}\nWhy: ${proposal.reason}`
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
    `watchdogMode: ${core.watchdogMode}`,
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
    const fields = SETTING_FIELDS.map(field => `${field}${locks[field] ? ' [locked by the human]' : ''}: ${textOf(valueOf(this.dot.store.settings, field, agreementsText(knowledge.agreements.entries), locale))}`)
    const pending = this.pendingSettingProposals().map(proposal => {
      const field = proposal.target.kind === 'setting' ? proposal.target.field : 'unknown'
      return `${proposal.id} · ${field}: ${proposal.reason}`
    }).join('\n')
    return `${fields.join('\n')}\n\nOnly propose an unlocked field with ${TOOL.settings} (action=propose); the human must approve it. Locks and homeDir are human-only.${pending ? `\n\nWaiting proposals:\n${pending}` : ''}`
  }

  async propose(input: { field: string; value: unknown; reason: string }): Promise<string> {
    return this.dot.serialSettings(() => this.proposeNow(input))
  }

  private async proposeNow(input: { field: string; value: unknown; reason: string }): Promise<string> {
    const field = lockedField(this.dot.store.settings, input.field)!
    if (!input.reason.trim()) throw new DotError('dot/invalid', 'reason must explain why the change helps')
    const locale = this.dot.locale ?? 'zh'
    let before: unknown
    let after: unknown
    if (field === 'agreements') {
      if (input.value !== null && typeof input.value !== 'string') throw new DotError('dot/invalid', 'agreements must be text or null')
      const knowledge = await this.dot.knowledgeView()
      before = agreementsText(knowledge.agreements.entries) || null
      const normalized = input.value === null ? '' : normalizeAgreements(String(input.value))
      after = normalized || null
    } else {
      const patch = { [field]: input.value }
      before = valueOf(this.dot.store.settings, field, '', locale)
      after = valueOf(patchSettings(this.dot.store.settings, patch, locale, await this.capabilityGroups()), field, '', locale)
    }
    if (this.pendingSettingProposals().some(proposal => proposal.target.kind === 'setting' && proposal.target.field === field)) throw new DotError('dot/proposal-exists', `a change to ${field} already waits for the human; ask them to review it before proposing another`)
    if (equal(before, after)) throw new DotError('dot/invalid', `${field} already has this value`)
    const proposal: Proposal = {
      id: `setting-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      source: 'dot',
      target: { kind: 'setting', field },
      before,
      after,
      reason: input.reason.trim(),
      status: 'pending',
      createdAt: Date.now(),
    }
    await this.dot.store.putProposal(proposal)
    return `Proposal ${proposal.id} waits for the human in Settings > Proposed changes. Nothing changed yet.\n${proposalText(proposal)}`
  }

  /** Decide one pending setting proposal. The caller owns the settings serial lane. */
  async decideNow(proposal: Proposal, allow: boolean): Promise<{ message: string; changed: boolean }> {
    if (proposal.target.kind !== 'setting') throw new DotError('dot/invalid', `proposal ${proposal.id} is not a settings proposal`)
    const field = lockedField(this.dot.store.settings, proposal.target.field)!
    const decidedAt = Date.now()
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
      else await this.dot.store.setSettings(patchSettings(this.dot.store.settings, { [field]: proposal.after }, locale, await this.capabilityGroups()))
    } catch (error) {
      throw new DotError('dot/proposal-failed', messageOf(error))
    }
    await this.dot.store.putProposal({ ...proposal, status: 'approved', decidedAt })
    const now = field === 'agreements' ? agreementsText((await this.dot.knowledgeView()).agreements.entries) || null : valueOf(this.dot.store.settings, field, '', locale)
    // Agreements already reach dot before the next message; other fields apply through settingsChanged.
    return { message: `Approved ${proposal.id}; ${field} is now ${textOf(now)}.`, changed: field !== 'agreements' }
  }
}
