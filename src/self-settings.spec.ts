import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type AgreementEntry } from './contracts.ts'
import { SelfSettings } from './self-settings.ts'
import { agreementEntriesFromText } from './memory.ts'
import { parseProposal } from './storage.ts'
import { DotStore } from './store.ts'

function setup() {
  const store = new DotStore(undefined)
  const state = { entries: [] as AgreementEntry[], writes: [] as string[], nextId: 0, updates: 0 }
  const view = async () => ({
    agreements: { entries: state.entries, canUndo: false },
    cognition: { entries: [] as unknown[], history: [] },
  })
  const service = {
    store,
    knowledgeView: view,
    setAgreements: async (text: string) => { state.entries = agreementEntriesFromText(text, state.entries, 1, () => `a${++state.nextId}`); state.writes.push(text); return view() },
    settingsChanged: async () => { state.updates++ },
    serialSettings: async <T>(work: () => Promise<T>) => work(),
  }
  const self = new SelfSettings(service as never)
  const decide = async (id: string, allow: boolean) => {
    const proposal = store.proposal(id)
    if (!proposal) throw new Error(`missing proposal ${id}`)
    const result = await self.decideNow(proposal, allow)
    if (result.changed) await service.settingsChanged()
    return result.message
  }
  return { store, state, self: Object.assign(self, { decide }) }
}

describe('Dorothy self settings', () => {
  it('rejects new mcpServers proposals and closes an already-stored legacy one without writes', async () => {
    const h = setup()
    const row = { url: 'https://example.com/mcp', enabled: true }
    await expect(h.self.propose({ field: 'mcpServers', value: { docs: row }, reason: 'replace docs endpoint' })).rejects.toThrow(/retired with Dorothy-managed MCP/)
    expect(h.store.proposals).toEqual([])

    const before = { ...DEFAULT_SETTINGS, mcpServers: { docs: row }, capabilities: { grants: { 'mcp:docs': 'auto' as const } } }
    await h.store.setSettings(before)
    await h.store.putProposal(parseProposal({
      id: 'legacy-mcp', field: 'mcpServers',
      before: { docs: row },
      after: { docs: { ...row, url: 'https://example.org/mcp' } },
      reason: 'stored before retirement', createdAt: 1,
    })!)
    const message = await h.self.decide('legacy-mcp', true)
    expect(message).toContain('Closed legacy-mcp')
    expect(message).toContain('No settings changed')
    expect(h.store.settings).toEqual(before)
    expect(h.store.proposal('legacy-mcp')).toMatchObject({ status: 'declined' })
  })

  it('applies an unlocked routine change immediately and leaves an undoable approval record', async () => {
    const h = setup()
    expect(await h.self.read()).toContain('scope: tracked')
    await h.store.setSettings({ ...h.store.settings, scope: 'all' })
    const result = await h.self.propose({ field: 'scope', value: 'tracked', reason: 'watch only tracked sessions' })
    expect(result).toContain('Applied scope immediately')
    const id = h.store.proposals[0]!.id
    expect(h.store.settings.scope).toBe('tracked')
    const applied = h.store.proposals[0]!
    expect(applied).toMatchObject({ source: 'dot', status: 'approved', before: 'all', after: 'tracked' })
    expect(h.state.updates).toBe(1)
    expect(h.self.canUndo(applied)).toBe(true)
    await expect(h.self.undoNow(applied)).resolves.toContain('Restored scope to all')
    expect(h.store.settings.scope).toBe('all')
    expect(h.self.canUndo(h.store.proposal(id)!)).toBe(false)
  })

  it.each([
    ['approvals', 'deny'],
  ] as const)('keeps %s pending for the human', async (field, value) => {
    const h = setup()
    const before = h.store.settings
    await expect(h.self.propose({ field, value, reason: 'test' })).resolves.toContain('Nothing changed yet')
    expect(h.store.settings).toBe(before)
    expect(h.store.proposals[0]).toMatchObject({ status: 'pending', target: { kind: 'setting', field }, after: value })
    expect(h.state.updates).toBe(0)
  })

  it('does not overwrite a newer human edit when undoing a direct change', async () => {
    const h = setup()
    await h.self.propose({ field: 'idleCheckMinutes', value: 8, reason: 'less noise' })
    await h.store.setSettings({ ...h.store.settings, idleCheckMinutes: 11 })
    await expect(h.self.undoNow(h.store.proposals[0]!)).rejects.toMatchObject({ code: 'dot/proposal-stale' })
    expect(h.store.settings.idleCheckMinutes).toBe(11)
    await h.store.setSettings({ ...h.store.settings, idleCheckMinutes: 8 })
    const old = h.store.proposals[0]!
    expect(h.self.canUndo(old)).toBe(false)
    await expect(h.self.undoNow(old)).rejects.toMatchObject({ code: 'dot/proposal-stale' })
  })

  it('honours locks for proposals, existing requests and the agreements field', async () => {
    const h = setup()
    await h.store.setSettings({ ...DEFAULT_SETTINGS, locks: { scope: true, agreements: true } })
    await expect(h.self.propose({ field: 'scope', value: 'tracked', reason: 'test' })).rejects.toThrow(/locked by the human/)
    await expect(h.self.propose({ field: 'locks', value: {}, reason: 'unlock' })).rejects.toThrow(/unknown setting/)
    await expect(h.self.propose({ field: 'agreements', value: '- note', reason: 'test' })).rejects.toThrow(/locked by the human/)
  })

  it('keeps a stale proposal instead of overwriting a newer human edit', async () => {
    const h = setup()
    await h.self.propose({ field: 'taskPermission', value: 'danger-full-access', reason: 'faster' })
    await h.store.setSettings({ ...DEFAULT_SETTINGS, taskPermission: 'safe-auto' })
    const id = h.store.proposals[0]!.id
    await expect(h.self.decide(id, true)).rejects.toMatchObject({ code: 'dot/proposal-stale' })
    expect(h.store.settings.taskPermission).toBe('safe-auto')
    expect(h.store.proposals).toHaveLength(1)
    expect(await h.self.decide(id, false)).toContain('no settings changed')
  })

  it('approves a follow-host baseline proposal after the upgrade migration', async () => {
    const h = setup()
    const proposal = parseProposal({
      id: 'setting-upgrade', field: 'taskPermission', before: 'default', after: 'danger-full-access', reason: 'faster', createdAt: 1,
    })
    expect(proposal?.before).toBe('workspace-write')
    await h.store.putProposal(proposal!)
    expect(await h.self.decide(proposal!.id, true)).toContain('danger-full-access')
    expect(h.store.settings.taskPermission).toBe('danger-full-access')
    expect(h.store.proposals[0]?.status).toBe('approved')
  })

  it('refuses to propose anything but a real setting field', async () => {
    const h = setup()
    await expect(h.self.propose({ field: 'policy', value: 'ask before push', reason: 'safer' })).rejects.toThrow(/unknown setting/)
    expect(h.store.proposals).toHaveLength(0)
  })

  it('rewrites the agreements only after approval', async () => {
    const h = setup()
    await h.self.propose({ field: 'agreements', value: '- likes tea', reason: 'remember this' })
    expect(h.state.writes).toEqual([])
    await h.self.decide(h.store.proposals[0]!.id, true)
    expect(h.state.writes).toEqual(['- likes tea\n'])
    expect(h.state.entries.map(entry => entry.text)).toEqual(['likes tea'])
  })

  it('reuses entry ids for unchanged lines and accepts a proposal of any size', async () => {
    const h = setup()
    h.state.entries = agreementEntriesFromText('- keep me\n- drop me\n', [], 1, () => `a${++h.state.nextId}`)
    const long = 'x'.repeat(5000)
    await h.self.propose({ field: 'agreements', value: `- keep me\n- ${long}`, reason: 'remember' })
    await h.self.decide(h.store.proposals[0]!.id, true)
    expect(h.state.entries.map(entry => entry.id)).toEqual(['a1', 'a3'])
    expect(h.state.entries[1]!.text).toBe(long)
  })

  it('approves an agreements proposal saved before the entry-list migration', async () => {
    const h = setup()
    // A proposal from the string era stores its baseline as raw text; the
    // current entries compare as normalized lines, so it is not stale.
    h.state.entries = agreementEntriesFromText('- 先给结论\n', [], 1, () => `a${++h.state.nextId}`)
    await h.store.putProposal(parseProposal({
      id: 'setting-legacy', field: 'agreements', before: '* 先给结论\n', after: '- 先给结论\n- 改完先跑测试\n', reason: 'add a rule', createdAt: 1,
    })!)
    expect(await h.self.decide('setting-legacy', true)).toContain('Approved')
    expect(h.state.entries.map(entry => entry.text)).toEqual(['先给结论', '改完先跑测试'])
  })

  it('still refuses an agreements proposal when the entries moved meanwhile', async () => {
    const h = setup()
    h.state.entries = agreementEntriesFromText('- 先给结论\n- 新规矩\n', [], 1, () => `a${++h.state.nextId}`)
    await h.store.putProposal(parseProposal({
      id: 'setting-legacy', field: 'agreements', before: '* 先给结论\n', after: '- 先给结论\n- 改完先跑测试\n', reason: 'add a rule', createdAt: 1,
    })!)
    await expect(h.self.decide('setting-legacy', true)).rejects.toMatchObject({ code: 'dot/proposal-stale' })
    expect(h.state.entries.map(entry => entry.text)).toEqual(['先给结论', '新规矩'])
  })

  it('treats an inside-spacing difference as a real change, not a formatting one', async () => {
    const h = setup()
    h.state.entries = agreementEntriesFromText('- 先给 结论\n', [], 1, () => `a${++h.state.nextId}`)
    await h.store.putProposal(parseProposal({
      id: 'setting-legacy', field: 'agreements', before: '- 先给  结论\n', after: '- 先给  结论\n- 新规矩\n', reason: 'add a rule', createdAt: 1,
    })!)
    await expect(h.self.decide('setting-legacy', true)).rejects.toMatchObject({ code: 'dot/proposal-stale' })
  })

  it('keeps internal whitespace verbatim when a bulk proposal is approved', async () => {
    const h = setup()
    await h.self.propose({ field: 'agreements', value: '- keep  me\n- tab\tline\n', reason: 'remember' })
    await h.self.decide(h.store.proposals[0]!.id, true)
    expect(h.state.entries.map(entry => entry.text)).toEqual(['keep  me', 'tab\tline'])
  })

  it('refuses an old proposal after the human locks it, including the agreements field', async () => {
    const h = setup()
    await h.self.propose({ field: 'agreements', value: '- old', reason: 'old' })
    await h.store.setSettings({ ...DEFAULT_SETTINGS, locks: { agreements: true } })
    const id = h.store.proposals[0]!.id
    await expect(h.self.decide(id, true)).rejects.toThrow(/locked by the human/)
    expect(h.state.writes).toEqual([])
    expect(h.store.proposals).toHaveLength(1)
  })

  it('normalizes an agreements proposal so approval does not cause a spurious change', async () => {
    const h = setup()
    await h.self.propose({ field: 'agreements', value: '- likes tea\r\n', reason: 'remember' })
    expect(h.store.proposals[0]!.after).toBe('- likes tea\n')
  })

  it('reads, applies, and enforces locks on defaultTaskPreset', async () => {
    const h = setup()
    expect(await h.self.read()).toContain('defaultTaskPreset: standard')

    await expect(h.self.propose({ field: 'defaultTaskPreset', value: 'dot-worker', reason: 'prefer 15s auto-promote' })).resolves.toContain('Applied defaultTaskPreset immediately')
    const proposal = h.store.proposals[0]!
    expect(proposal).toMatchObject({ target: { kind: 'setting', field: 'defaultTaskPreset' }, before: 'standard', after: 'dot-worker' })
    expect(parseProposal(proposal)).toMatchObject({ target: { kind: 'setting', field: 'defaultTaskPreset' }, after: 'dot-worker' })

    expect(h.store.settings.defaultTaskPreset).toBe('dot-worker')

    await h.store.setSettings({ ...h.store.settings, locks: { defaultTaskPreset: true } })
    await expect(h.self.propose({ field: 'defaultTaskPreset', value: 'standard', reason: 'revert' })).rejects.toThrow(/locked by the human/)
  })

  it('rejects retired watchdog changes and resolves already-stored legacy proposals without writes', async () => {
    const h = setup()
    const readback = await h.self.read()
    expect(readback).not.toContain('watchdogMode:')
    expect(readback).not.toContain('watchdogModel:')

    const before = h.store.settings
    for (const [field, value] of [['watchdogMode', 'auto'], ['watchdogModel', 'openai/gpt-4o']] as const) {
      await expect(h.self.propose({ field, value, reason: 'retired feature' })).rejects.toThrow(/retired with the run watchdog \(#107\)/)
    }
    expect(h.store.settings).toBe(before)
    expect(h.store.proposals).toEqual([])

    await h.store.putProposal({
      id: 'legacy-wd-mode',
      source: 'dot',
      target: { kind: 'setting', field: 'watchdogMode' },
      before: 'observe',
      after: 'auto',
      reason: 'stored before retirement',
      status: 'pending',
      createdAt: 1,
    })
    await h.store.putProposal({
      id: 'legacy-wd-model',
      source: 'dot',
      target: { kind: 'setting', field: 'watchdogModel' },
      before: null,
      after: 'openai/gpt-4o',
      reason: 'stored before retirement',
      status: 'pending',
      createdAt: 2,
    })
    await h.store.setSettings({ ...h.store.settings, locks: { ...h.store.settings.locks, watchdogMode: true } })
    const frozen = h.store.settings
    const message = await h.self.decide('legacy-wd-mode', true)
    expect(message).toContain('Closed legacy-wd-mode')
    expect(message).toContain('No settings changed')
    const modelMessage = await h.self.decide('legacy-wd-model', false)
    expect(modelMessage).toContain('Closed legacy-wd-model')
    expect(h.store.settings).toBe(frozen)
    expect(h.store.proposal('legacy-wd-mode')).toMatchObject({ status: 'declined' })
    expect(h.store.proposal('legacy-wd-model')).toMatchObject({ status: 'declined' })
  })

})
