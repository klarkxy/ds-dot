import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { COGNITION_HISTORY_MAX, DEFAULT_SETTINGS, type CognitionEntry, type Proposal } from './contracts.ts'
import type { DotCardRecord } from './card-state.ts'
import { MAX_PAST_SEGMENTS, reasonBeforeDelivery } from './segments.ts'
import { parseProposal, STATE_KEY } from './storage.ts'
import { DotStore, MAX_STORED_CARDS, type DotDomainHandle } from './store.ts'
import { SELF_SETTING_APPLIED } from './settings.ts'

it.each(['before settings write', 'after settings write'] as const)('recovers a self-setting apply interrupted %s', async failure => {
  const row: Proposal = {
    id: 'setting-1', source: 'dot', target: { kind: 'setting', field: 'idleCheckMinutes' },
    before: DEFAULT_SETTINGS.idleCheckMinutes, after: 25, status: 'approved', createdAt: 1, decidedAt: 1,
    outcome: SELF_SETTING_APPLIED, reason: 'reduce interruptions',
  }
  let proposalWrites = 0
  let interrupted = true
  const { domain } = fakeDomain({}, { failPut: table => interrupted && (failure === 'before settings write'
    ? table === 'state' : table === 'proposals' && proposalWrites++ > 0) })
  const store = new DotStore(domain)
  await expect(store.applySelfSetting({ ...DEFAULT_SETTINGS, idleCheckMinutes: 25 }, row)).rejects.toThrow('injected put failure')
  interrupted = false
  const reloaded = new DotStore(domain)
  expect(reloaded.settings.idleCheckMinutes).toBe(failure === 'before settings write' ? DEFAULT_SETTINGS.idleCheckMinutes : 25)
  expect(reloaded.proposal(row.id)).toEqual(failure === 'before settings write' ? undefined : row)
})

function fakeDomain(seed: Record<string, Record<string, unknown>> = {}, options: { failPut?: (table: string, key: string) => boolean } = {}) {
  const tables: Record<string, Map<string, unknown>> = {
    state: new Map(Object.entries(seed.state ?? {})),
    cards: new Map(Object.entries(seed.cards ?? {})),
    past_segments: new Map(Object.entries(seed.past_segments ?? {})),
    cognition: new Map(Object.entries(seed.cognition ?? {})),
    cognition_history: new Map(Object.entries(seed.cognition_history ?? {})),
    tasks: new Map(Object.entries(seed.tasks ?? {})),
    tickets: new Map(Object.entries(seed.tickets ?? {})),
    schedules: new Map(Object.entries(seed.schedules ?? {})),
    recipes: new Map(Object.entries(seed.recipes ?? {})),
    recipe_proposals: new Map(Object.entries(seed.recipe_proposals ?? {})),
    proposals: new Map(Object.entries(seed.proposals ?? {})),
    changes: new Map(Object.entries(seed.changes ?? {})),
    inputs: new Map(Object.entries(seed.inputs ?? {})),
    runs: new Map(Object.entries(seed.runs ?? {})),
    verifications: new Map(Object.entries(seed.verifications ?? {})),
    peers: new Map(Object.entries(seed.peers ?? {})),
    inbox: new Map(Object.entries(seed.inbox ?? {})),
    links: new Map(Object.entries(seed.links ?? {})),
    github_poll: new Map(Object.entries(seed.github_poll ?? {})),
    watchdog: new Map(Object.entries(seed.watchdog ?? {})),
  }
  const puts: string[] = []
  const domain: DotDomainHandle = {
    table: name => ({
      entries: () => tables[name]!.entries(),
      get: key => tables[name]!.get(key),
      put: async (key, value) => {
        if (options.failPut?.(name, key)) throw new Error(`injected put failure: ${name}:${key}`)
        puts.push(`${name}:${key}`)
        tables[name]!.set(key, value)
      },
      delete: async key => { puts.push(`${name}:-${key}`); return tables[name]!.delete(key) },
      update: async (key, recipe) => {
        const rows = tables[name]!
        if (!rows.has(key)) {
          const error = new Error(`domain 'klarkxy_dsh_dot' table '${name}' has no record '${key}' to update`)
          ;(error as { code?: string }).code = 'missing-key'
          throw error
        }
        puts.push(`${name}:update:${key}`)
        const next = recipe(rows.get(key))
        rows.set(key, next)
        return next
      },
    }),
    close: async () => {},
  }
  return { domain, tables, puts }
}

function unknownState(): Error {
  const error = new Error('durable outcome unknown')
  ;(error as { code?: string }).code = 'unknown-state'
  return error
}

function card(number: number, over: Partial<DotCardRecord> = {}): DotCardRecord {
  return {
    id: `dot-card-${number}`,
    number,
    sessionId: 'dot-1',
    callId: `call-${number}`,
    title: `Card ${number}`,
    view: { type: 'options' as const, id: 'choice', options: [{ label: 'A' }] },
    expired: false,
    ...over,
  }
}

function cognitionEntry(id: string, text: string, at = 1): CognitionEntry {
  return { id, text, createdAt: at, updatedAt: at, seenAt: at }
}


describe('DotStore', () => {
  it('round-trips tasks and the dot identity through the domain', async () => {
    const { domain, tables } = fakeDomain()
    const store = new DotStore(domain)
    await store.setDot({ dotSessionId: 'dot', dotWorkspaceId: 'w' })
    await store.track({ sessionId: 's1', origin: 'started', title: 'T', goal: 'G', cwd: '/w', at: 1 })
    await store.apply({ type: 'turn-end', sessionId: 's1', at: 2, note: 'ok' }, [])
    const reloaded = new DotStore(domain)
    expect(reloaded.dotSessionId).toBe('dot')
    expect(reloaded.task('s1')).toMatchObject({ status: 'idle', unseenTurns: 1, lastNote: 'ok' })
    expect(tables.tasks!.size).toBe(1)
  })

  it('skips malformed rows and rows filed under another key', () => {
    const { domain } = fakeDomain({ tasks: { bad: { nope: true }, other: { sessionId: 'x', origin: 'started', title: '', goal: '', cwd: '', status: 'idle', createdAt: 0, updatedAt: 0, unseenTurns: 0 } } })
    expect(new DotStore(domain).list()).toEqual([])
  })

  it('ignores events of untracked sessions without writing', async () => {
    const { domain, puts } = fakeDomain()
    const store = new DotStore(domain)
    await store.apply({ type: 'status', sessionId: 'nobody', status: 'running', at: 1 }, [])
    expect(puts).toEqual([])
  })

  it('re-tracking an archived task revives it and keeps history', async () => {
    const store = new DotStore(undefined)
    await store.track({ sessionId: 's', origin: 'watched', title: 'T', goal: 'first', cwd: '/', at: 1 })
    await store.apply({ type: 'archived', sessionId: 's', at: 2 }, [])
    const again = await store.track({ sessionId: 's', origin: 'watched', title: 'T', goal: '', cwd: '/', at: 3 })
    expect(again).toMatchObject({ status: 'idle', goal: 'first', createdAt: 1 })
  })

  it('syncs blocked flags and clears unread counters', async () => {
    const store = new DotStore(undefined)
    await store.track({ sessionId: 's', origin: 'started', title: 'T', goal: 'G', cwd: '/', at: 1 })
    await store.apply({ type: 'turn-end', sessionId: 's', at: 2 }, [])
    await store.syncPending([{ id: 'ap-1', kind: 'approval', sessionId: 's', createdAt: 2, subject: 'bash' }])
    expect(store.task('s')!.status).toBe('blocked')
    await store.markAllSeen()
    expect(store.task('s')!.unseenTurns).toBe(0)
    expect(store.board([]).tasks).toHaveLength(0)
    await store.track({ sessionId: 'w', origin: 'watched', title: 'W', goal: '', cwd: '/', at: 3 })
    expect(store.board([]).tasks.map(task => task.sessionId)).toEqual(['w'])
  })


  it('round-trips task links and deletes them for good', async () => {
    const { domain, tables, puts } = fakeDomain()
    const store = new DotStore(domain)
    await store.putLink({ id: 'link-a', changeId: 'c-1', repo: 'acme/widgets', number: 12, origin: 'dot', state: 'open', addedAt: 1 })
    await store.putLink({ id: 'link-b', changeId: 'c-1', repo: 'acme/widgets', branch: 'feature/x', url: 'https://gh/x', origin: 'auto', state: 'merged', addedAt: 2, lastEvent: { type: 'workflow_run.completed', title: 'CI failure', summary: 's', url: 'https://gh/ci', at: 5, count: 3 } })
    await store.putLink({ id: 'link-bad', changeId: 'c-1', repo: 'acme/widgets', origin: 'dot', state: 'open', addedAt: 0.5 })
    const reloaded = new DotStore(domain)
    expect(reloaded.links.map(link => link.id)).toEqual(['link-bad', 'link-a', 'link-b'])
    expect(reloaded.linksFor('c-1')).toHaveLength(3)
    expect(reloaded.link('link-b')).toMatchObject({ branch: 'feature/x', state: 'merged', lastEvent: { count: 3 } })
    expect(reloaded.linksFor('c-404')).toEqual([])
    await reloaded.deleteLink('link-a')
    await reloaded.deleteLink('link-a')
    expect(tables.links!.has('link-a')).toBe(false)
    expect(puts.at(-1)).toBe('links:-link-a')
    expect(new DotStore(domain).links.map(link => link.id)).toEqual(['link-bad', 'link-b'])
  })

  it('attaches links to work rows on the board', async () => {
    const { domain } = fakeDomain()
    const store = new DotStore(domain)
    const change = await store.work.createChange({ title: 'Linked', cwd: '/repo', goal: 'g', at: 1 })
    const bare = await store.work.createChange({ title: 'Bare', cwd: '/repo', goal: 'g', at: 2 })
    await store.putLink({ id: 'link-a', changeId: change.id, repo: 'acme/widgets', number: 12, origin: 'dot', state: 'open', addedAt: 1 })
    const board = store.board([])
    const linked = board.work!.find(row => row.id === change.id)!
    expect(linked.links).toHaveLength(1)
    expect(linked.links![0]).toMatchObject({ repo: 'acme/widgets', number: 12, state: 'open' })
    expect(board.work!.find(row => row.id === bare.id)!.links).toBeUndefined()
  })

  it('keeps reminders across a reload, the one due first on top, and deletes them for good', async () => {
    const { domain, tables, puts } = fakeDomain({ schedules: { broken: { id: 'broken' }, moved: { id: 'other', title: 't', prompt: 'p', timing: { kind: 'once', at: 5 }, createdAt: 1, nextAt: 5 } } })
    const store = new DotStore(domain)
    expect(store.schedules).toEqual([])
    await store.putSchedule({ id: 'sch-b', title: 'later', prompt: 'p', timing: { kind: 'daily', time: '09:00', weekdays: [1, 3] }, createdAt: 1, nextAt: 900 })
    await store.putSchedule({ id: 'sch-a', title: 'sooner', prompt: 'p', timing: { kind: 'every', minutes: 30, anchor: 1 }, createdAt: 2, nextAt: 300, lastFiredAt: 100 })
    const reloaded = new DotStore(domain)
    expect(reloaded.schedules.map(record => record.id)).toEqual(['sch-a', 'sch-b'])
    expect(reloaded.schedule('sch-a')).toMatchObject({ lastFiredAt: 100, timing: { kind: 'every', minutes: 30 } })
    expect(reloaded.board([]).schedules).toHaveLength(2)
    expect(await reloaded.deleteSchedule('sch-a')).toBe(true)
    expect(await reloaded.deleteSchedule('sch-a')).toBe(false)
    expect(tables.schedules!.has('sch-a')).toBe(false)
    expect(puts.at(-1)).toBe('schedules:-sch-a')
    expect(new DotStore(domain).schedules.map(record => record.id)).toEqual(['sch-b'])
  })

  it('round-trips a recipe-bound reminder and resolves its name on the board', async () => {
    const { domain } = fakeDomain()
    const store = new DotStore(domain)
    await store.putSchedule({ id: 'sch-r', title: 'bound', prompt: '', timing: { kind: 'every', minutes: 60, anchor: 1 }, createdAt: 3, nextAt: 600, recipe: 'rcp-1' })
    await store.putSchedule({ id: 'sch-p', title: 'plain', prompt: 'p', timing: { kind: 'every', minutes: 30, anchor: 1 }, createdAt: 2, nextAt: 300 })
    const reloaded = new DotStore(domain)
    expect(reloaded.schedule('sch-r')?.recipe).toBe('rcp-1')
    expect(reloaded.schedule('sch-p')?.recipe).toBeUndefined()
    await reloaded.putRecipe({ id: 'rcp-1', name: 'Weekly', revision: 1, history: [], outcomes: [], goal: 'g', requirements: [{ requirementRef: 'g', text: 'g', required: true }], createdAt: 1, updatedAt: 1 })
    expect(reloaded.board([]).schedules.find(row => row.id === 'sch-r')?.recipeName).toBe('Weekly')
    expect(reloaded.board([]).schedules.find(row => row.id === 'sch-p')?.recipeName).toBeUndefined()
  })

  it('keeps a capabilities-changed rollover reason on current and past segments across a reload', async () => {
    const { domain } = fakeDomain()
    const store = new DotStore(domain)
    await store.setDot({ dotSessionId: 'dot-1' })
    await store.beginSegment({ sessionId: 'dot-1', startedAt: 1, persona: 'p' })
    await store.beginSegment(
      { sessionId: 'dot-2', startedAt: 2, persona: 'p', reason: 'capabilities-changed' },
      { reason: 'capabilities-changed' },
    )
    const reloaded = new DotStore(domain)
    expect(reloaded.segment?.sessionId).toBe('dot-2')
    expect(reloaded.segment?.reason).toBe('capabilities-changed')
    expect(reloaded.pastSegments.at(-1)).toMatchObject({ sessionId: 'dot-1', reason: 'capabilities-changed' })
  })

  it('keeps the frozen capabilities signature on the current segment across a reload', async () => {
    const { domain } = fakeDomain()
    const store = new DotStore(domain)
    await store.setDot({ dotSessionId: 'dot-1' })
    const signature = '{"tool:bash":"auto"}'
    await store.beginSegment({ sessionId: 'dot-1', startedAt: 1, persona: 'p', capabilities: signature })
    const reloaded = new DotStore(domain)
    expect(reloaded.segment?.capabilities).toBe(signature)
    expect(reasonBeforeDelivery({
      replied: true,
      now: 10,
      persona: 'p',
      frozenPersona: 'p',
      capabilities: signature,
      frozenCapabilities: reloaded.segment?.capabilities,
    })).toBeUndefined()
  })

  it('serializes writes in call order', async () => {
    const { domain, puts } = fakeDomain()
    const store = new DotStore(domain)
    void store.track({ sessionId: 'a', origin: 'started', title: 'A', goal: '', cwd: '/', at: 1 })
    void store.setDot({ dotSessionId: 'd' })
    void store.track({ sessionId: 'b', origin: 'started', title: 'B', goal: '', cwd: '/', at: 2 })
    await store.flush()
    expect(puts).toEqual(['tasks:a', 'state:current', 'tasks:b'])
  })

  it('loads run-owned baselines without repairing the legacy change mirror', async () => {
    const { domain, tables } = fakeDomain()
    const store = new DotStore(domain)
    const change = await store.work.createChange({ title: 'A', cwd: 'H:\\proj', goal: 'a', at: 1 })
    const reserved = await store.work.reserveRun({ changeId: change.id, cwd: 'H:\\proj\\docs', writeScope: { kind: 'paths', paths: [{ path: 'H:\\proj\\docs\\a.md', type: 'file' }] }, at: 2 })
    if (!reserved.ok) throw new Error(reserved.message)
    const diverged = { ...reserved.run, baselineRefs: [{ workspaceRoot: reserved.run.workspaceRoot, scopeKey: 'stale', artifactRef: 'ghost' }] }
    tables.runs!.set(reserved.run.id, diverged)
    const reloaded = new DotStore(domain)
    expect(reloaded.work.run(reserved.run.id)?.baselineRefs).toEqual(diverged.baselineRefs)
    expect(reloaded.work.dispatchAllowed(reserved.run.id)).toMatchObject({ code: 'baseline' })
    await reloaded.flush()
    expect(tables.runs!.get(reserved.run.id)).toEqual(diverged)
  })

  it('refuses a new reservation when the runs table cannot be read or a core row is illegal', async () => {
    const { domain } = fakeDomain()
    const unreadable: DotDomainHandle = {
      ...domain,
      table: name => {
        if (name === 'runs') throw new Error('runs unreadable')
        return domain.table(name)
      },
    }
    const blocked = new DotStore(unreadable)
    expect(blocked.work.recoveryError).toMatch(/unreadable runs/)
    expect(await blocked.work.reserveRun({ changeId: 'c-1', writeScope: { kind: 'paths', paths: [] } })).toMatchObject({ code: 'recovery' })
    const { domain: illegalDomain, tables } = fakeDomain()
    tables.runs!.set('bad', { id: 'bad' })
    const illegal = new DotStore(illegalDomain)
    expect(illegal.work.recoveryError).toMatch(/illegal runs/)
    expect(await illegal.work.reserveRun({ changeId: 'c-1', writeScope: { kind: 'paths', paths: [] } })).toMatchObject({ code: 'recovery' })
  })


  it('puts the first input and change, then updates the saved change', async () => {
    const { domain, puts, tables } = fakeDomain()
    await expect(domain.table('inputs').update!('input-1', value => value)).rejects.toMatchObject({ code: 'missing-key' })
    const store = new DotStore(domain)
    const change = await store.work.createChange({ title: 'Recipe', cwd: 'H:\\shared', goal: 'land it', at: 1 })
    expect(puts.slice(0, 2)).toEqual(['inputs:input-1', 'changes:c-1'])
    expect(puts.some(op => op.startsWith('inputs:update:') || op.startsWith('changes:update:'))).toBe(false)
    const reserved = await store.work.reserveRun({ changeId: change.id, cwd: 'H:\\shared', writeScope: { kind: 'paths', paths: [] }, at: 2 })
    if (!reserved.ok) throw new Error(reserved.message)
    expect(puts).toContain(`runs:${reserved.run.id}`)
    expect(puts).not.toContain(`runs:update:${reserved.run.id}`)
    const paused = await store.work.setControl(change.id, 'paused', 3)
    expect(paused).toMatchObject({ id: change.id, control: 'paused' })
    expect(puts.at(-1)).toBe(`changes:update:${change.id}`)
    const reloaded = new DotStore(domain)
    expect(reloaded.work.change(change.id)?.control).toBe('paused')
    expect(reloaded.work.input(change.currentInputRef)?.goal).toBe('land it')
    expect(tables.inputs!.has('input-1')).toBe(true)
    expect(tables.changes!.has(change.id)).toBe(true)
  })

  it('seals scheduling when updating an existing work row is unknown', async () => {
    const { domain } = fakeDomain()
    const original = domain.table.bind(domain)
    let unknown = false
    const wrapped: DotDomainHandle = {
      ...domain,
      table: name => {
        const table = original(name)
        return {
          ...table,
          update: async (key, recipe) => {
            if (unknown && name === 'changes') throw unknownState()
            return table.update!(key, recipe)
          },
        }
      },
    }
    const store = new DotStore(wrapped)
    const change = await store.work.createChange({ title: 'A', cwd: 'H:\\proj', goal: 'a', at: 1 })
    unknown = true
    await expect(store.work.setControl(change.id, 'paused', 2)).rejects.toMatchObject({ code: 'unknown-state' })
    expect(store.work.change(change.id)?.control).toBe('open')
    expect(store.work.recoveryError).toMatch(/unknown-state/)
    expect(await store.work.reserveRun({ changeId: change.id, cwd: 'H:\\else', writeScope: { kind: 'paths', paths: [] }, at: 3 })).toMatchObject({ code: 'recovery' })
  })

  it('shows watched sessions in tasks and started sessions under startedTasks', async () => {
    const { domain } = fakeDomain({ tasks: {
      s: { sessionId: 's', origin: 'started', title: 'T', goal: 'G', cwd: '/work', status: 'idle', createdAt: 3, updatedAt: 3, unseenTurns: 0 },
      w: { sessionId: 'w', origin: 'watched', title: 'W', goal: 'G', cwd: '/home', status: 'running', createdAt: 2, updatedAt: 4, unseenTurns: 2 },
    } })
    const store = new DotStore(domain)
    const board = store.board([{ id: 'ap-1', kind: 'approval', sessionId: 's', createdAt: 4, subject: 'bash' }])
    expect(board.tasks.map(task => task.sessionId)).toEqual(['w'])
    expect(board.startedTasks?.map(task => task.sessionId)).toEqual(['s'])
  })

  it('seals scheduling when a schedule delete, proposal delete, or direct state write is unknown', async () => {
    const { domain } = fakeDomain()
    const original = domain.table.bind(domain)
    let mode = 'off'
    const wrapped: DotDomainHandle = {
      ...domain,
      table: name => {
        const table = original(name)
        return {
          ...table,
          put: async (key, value) => {
            await table.put(key, value)
            if (mode === 'state' && name === 'state') throw unknownState()
          },
          delete: async key => {
            if (mode === 'schedule-disk' && name === 'schedules') throw new Error('disk failure')
            const removed = await table.delete(key)
            if (mode === 'schedule' && name === 'schedules') throw unknownState()
            if (mode === 'proposal' && name === 'proposals') throw unknownState()
            return removed
          },
        }
      },
    }
    const store = new DotStore(wrapped)
    const change = await store.work.createChange({ title: 'A', cwd: 'H:\\proj', goal: 'a', maxConcurrentRuns: 4, at: 1 })
    const reserved = await store.work.reserveRun({ changeId: change.id, writeScope: { kind: 'paths', paths: [] }, at: 2 })
    if (!reserved.ok) throw new Error(reserved.message)
    const followUp = { kind: 'context' as const, targetSessionId: reserved.run.requestedSessionId, inputRevision: reserved.run.inputRevision, contentRef: 'c', source: 'dot', status: 'intent' as const }
    await store.putSchedule({ id: 'sch-1', title: 't', prompt: 'p', timing: { kind: 'once', at: 5 }, createdAt: 1, nextAt: 5 })
    mode = 'schedule'
    await expect(store.deleteSchedule('sch-1')).rejects.toMatchObject({ code: 'unknown-state' })
    expect(store.work.recoveryError).toMatch(/unknown-state/)
    expect(store.work.dispatchAllowed(reserved.run.id)).toMatchObject({ code: 'recovery' })
    expect(await store.work.addDelivery(reserved.run.id, followUp)).toMatchObject({ code: 'recovery' })
    expect(await store.work.reserveRun({ changeId: change.id, cwd: 'D:\\else', writeScope: { kind: 'paths', paths: [] }, at: 3 })).toMatchObject({ code: 'recovery' })
    const reopened = new DotStore(domain)
    expect(reopened.work.recoveryError).toBeUndefined()
    expect(reopened.schedule('sch-1')).toBeUndefined()
    expect(reopened.work.dispatchAllowed(reserved.run.id)).toEqual({ ok: true })

    mode = 'off'
    const proposals = new DotStore(wrapped)
    const decided = (id: string, at: number) => ({
      id, source: 'dot' as const, target: { kind: 'setting' as const, field: 'scope' as const }, before: 'all', after: 'tracked',
      reason: 'test', status: 'declined' as const, createdAt: at, decidedAt: at,
    })
    for (let index = 0; index < 50; index += 1) await proposals.putProposal(decided(`old-${index}`, index + 1))
    mode = 'proposal'
    await expect(proposals.putProposal(decided('newest', 100))).rejects.toMatchObject({ code: 'unknown-state' })
    expect(proposals.work.dispatchAllowed(reserved.run.id)).toMatchObject({ code: 'recovery' })
    expect(await proposals.work.addDelivery(reserved.run.id, followUp)).toMatchObject({ code: 'recovery' })
    expect(await proposals.work.reserveRun({ changeId: change.id, cwd: 'D:\else', writeScope: { kind: 'paths', paths: [] }, at: 4 })).toMatchObject({ code: 'recovery' })

    mode = 'off'
    const state = new DotStore(wrapped)
    mode = 'state'
    await expect(state.setAgreementEntries([{ id: 'a1', text: 'a rule', createdAt: 1, updatedAt: 1 }])).rejects.toMatchObject({ code: 'unknown-state' })
    expect(state.work.dispatchAllowed(reserved.run.id)).toMatchObject({ code: 'recovery' })
    expect(await state.work.addDelivery(reserved.run.id, followUp)).toMatchObject({ code: 'recovery' })
    expect(await state.work.reserveRun({ changeId: change.id, cwd: 'D:\\else', writeScope: { kind: 'paths', paths: [] }, at: 5 })).toMatchObject({ code: 'recovery' })

    mode = 'schedule-disk'
    const plain = new DotStore(wrapped)
    await plain.putSchedule({ id: 'sch-2', title: 't', prompt: 'p', timing: { kind: 'once', at: 5 }, createdAt: 1, nextAt: 5 })
    await expect(plain.deleteSchedule('sch-2')).rejects.toThrow('disk failure')
    expect(plain.work.recoveryError).toBeUndefined()
    expect(plain.work.dispatchAllowed(reserved.run.id)).toEqual({ ok: true })
  })
})

describe('DotStore proposals', () => {
  const settingProposal = { id: 'setting-1', source: 'dot' as const, target: { kind: 'setting' as const, field: 'scope' as const }, before: 'all', after: 'tracked', reason: 'test', status: 'pending' as const, createdAt: 1 }

  it('keeps pending decisions across reload and keeps decided rows for audit', async () => {
    const { domain, tables } = fakeDomain()
    const store = new DotStore(domain)
    await store.putProposal(settingProposal)
    expect(new DotStore(domain).proposals).toEqual([settingProposal])
    await store.putProposal({ ...settingProposal, status: 'declined', decidedAt: 2 })
    expect(tables.proposals!.size).toBe(1)
    expect(new DotStore(domain).proposal('setting-1')).toMatchObject({ status: 'declined', decidedAt: 2 })
  })

  it('keeps every pending row but only the fifty newest decided rows', async () => {
    const { domain, tables } = fakeDomain()
    const store = new DotStore(domain)
    const row = (id: string, createdAt: number, status: 'pending' | 'approved', decidedAt?: number) => ({
      ...settingProposal, id, createdAt, status, ...(decidedAt !== undefined ? { decidedAt } : {}),
    })
    for (let index = 0; index < 55; index += 1) await store.putProposal(row(`decided-${index}`, index + 1, 'approved', index + 1))
    for (let index = 0; index < 3; index += 1) await store.putProposal(row(`pending-${index}`, 100 + index, 'pending'))
    expect(store.proposals).toHaveLength(53)
    expect(store.proposals.filter(item => item.status === 'pending')).toHaveLength(3)
    expect(store.proposal('decided-0')).toBeUndefined()
    expect(tables.proposals!.has('decided-0')).toBe(false)
    expect(store.proposal('decided-54')).toBeDefined()
    await store.flush()
    expect(new DotStore(domain).proposals).toHaveLength(53)
  })

  it('migrates a follow-host task-permission proposal baseline on load', () => {
    expect(parseProposal({
      id: 'keep', field: 'taskPermission', before: 'default', after: 'danger-full-access', reason: 'faster', createdAt: 1,
    })).toMatchObject({ target: { kind: 'setting', field: 'taskPermission' }, before: 'workspace-write', after: 'danger-full-access' })
    expect(parseProposal({
      id: 'drop', field: 'taskPermission', before: 'workspace-write', after: 'default', reason: 'follow host', createdAt: 2,
    })).toBeUndefined()
    const { domain } = fakeDomain({
      state: { [STATE_KEY]: { settings: { taskPermission: 'default' } } },
      proposals: {
        keep: { id: 'keep', field: 'taskPermission', before: 'default', after: 'danger-full-access', reason: 'faster', createdAt: 1 },
        drop: { id: 'drop', field: 'taskPermission', before: 'workspace-write', after: 'default', reason: 'follow host', createdAt: 2 },
      },
    })
    const store = new DotStore(domain)
    expect(store.settings.taskPermission).toBe('workspace-write')
    expect(store.proposals.map(row => row.id)).toEqual(['keep'])
    expect(store.proposals[0]).toMatchObject({ target: { kind: 'setting', field: 'taskPermission' }, before: 'workspace-write', after: 'danger-full-access' })
  })

  it('drops a unified setting proposal whose field belongs to a newer build', () => {
    const future = {
      id: 'setting-future', source: 'dot' as const,
      target: { kind: 'setting' as const, field: 'futureSetting' },
      before: null, after: 'on', reason: 'newer build', status: 'pending' as const, createdAt: 1,
    }
    expect(parseProposal(future)).toBeUndefined()
    const { domain } = fakeDomain({ proposals: { 'setting-future': future } })
    const store = new DotStore(domain)
    expect(store.proposals).toEqual([])
  })

  it('migrates legacy setting and recipe proposal rows into the unified table', async () => {
    const { domain, tables } = fakeDomain({
      proposals: {
        'set-legacy': { id: 'set-legacy', field: 'scope', before: 'tracked', after: 'all', reason: 'watch more', createdAt: 1 },
      },
      recipe_proposals: {
        'rpp-pending': { id: 'rpp-pending', recipeId: 'rcp-1', baseRevision: 2, kind: 'revise', patch: { goal: 'better' }, reason: 'improve', origin: 'reflection', status: 'pending', createdAt: 2 },
        'rpp-dismissed': { id: 'rpp-dismissed', recipeId: 'rcp-1', baseRevision: 1, kind: 'restore', targetRevision: 1, reason: 'old', origin: 'reflection', status: 'dismissed', createdAt: 3, decidedAt: 4 },
        'rpp-detector': { id: 'rpp-detector', recipeId: 'rcp-2', baseRevision: 4, kind: 'restore', targetRevision: 3, reason: 'regressed', origin: 'detector', regression: 'acceptance', status: 'pending', createdAt: 5 },
      },
    })
    const store = new DotStore(domain)
    await store.flush()
    expect(store.proposal('set-legacy')).toMatchObject({ source: 'dot', target: { kind: 'setting', field: 'scope' }, status: 'pending' })
    expect(store.proposal('rpp-pending')).toMatchObject({ source: 'reflection', target: { kind: 'recipe', action: 'revise' }, after: { goal: 'better' }, status: 'pending' })
    expect(store.proposal('rpp-dismissed')).toMatchObject({ status: 'declined', decidedAt: 4, after: { targetRevision: 1 } })
    expect(store.proposal('rpp-detector')).toMatchObject({ source: 'detector', target: { regression: 'acceptance' } })
    expect(tables.recipe_proposals!.size).toBe(0)
    expect(tables.proposals!.get('rpp-pending')).toMatchObject({ target: { kind: 'recipe' } })
    expect(tables.proposals!.get('set-legacy')).toMatchObject({ target: { kind: 'setting' } })
    expect(new DotStore(domain).proposals.map(row => row.id)).toEqual(store.proposals.map(row => row.id))
  })

  it('lets a unified row win over a same-id legacy row and deletes the legacy copy', async () => {
    const unified = {
      id: 'rpp-same', source: 'reflection', target: { kind: 'recipe', recipeId: 'rcp-1', baseRevision: 2, action: 'revise' },
      before: null, after: { goal: 'new' }, reason: 'new', status: 'pending', createdAt: 4,
    }
    const { domain, tables } = fakeDomain({
      proposals: { 'rpp-same': unified },
      recipe_proposals: { 'rpp-same': { id: 'rpp-same', recipeId: 'rcp-1', baseRevision: 1, kind: 'restore', targetRevision: 1, reason: 'old', origin: 'reflection', status: 'pending', createdAt: 1 } },
    })
    const store = new DotStore(domain)
    await store.flush()
    expect(store.proposal('rpp-same')).toMatchObject({ after: { goal: 'new' }, createdAt: 4 })
    expect(tables.recipe_proposals!.size).toBe(0)
  })

  it('stops before legacy deletes when a migration put fails, then retries on reopen', async () => {
    const seed = {
      recipe_proposals: {
        'rpp-fail': { id: 'rpp-fail', recipeId: 'rcp-1', baseRevision: 2, kind: 'revise', patch: { goal: 'better' }, reason: 'improve', origin: 'reflection', status: 'pending', createdAt: 2 },
      },
    }
    const first = fakeDomain(seed, { failPut: (table, key) => table === 'proposals' && key === 'rpp-fail' })
    const store = new DotStore(first.domain)
    await store.flush()
    expect(first.puts.some(row => row.startsWith('recipe_proposals:-'))).toBe(false)
    expect(first.tables.recipe_proposals!.has('rpp-fail')).toBe(true)
    const retry = fakeDomain({
      proposals: Object.fromEntries(first.tables.proposals!),
      recipe_proposals: Object.fromEntries(first.tables.recipe_proposals!),
    })
    const reopened = new DotStore(retry.domain)
    await reopened.flush()
    expect(reopened.proposal('rpp-fail')).toMatchObject({ status: 'pending', target: { kind: 'recipe' } })
    expect(retry.tables.recipe_proposals!.size).toBe(0)
  })
  it('applies decided-proposal retention while migrating legacy recipe rows', async () => {
    const legacy: Record<string, unknown> = Object.fromEntries(Array.from({ length: 55 }, (_, index) => {
      const n = index + 1
      return [`rpp-old-${n}`, {
        id: `rpp-old-${n}`, recipeId: 'rcp-1', baseRevision: 1, kind: 'restore', targetRevision: 1,
        reason: `old ${n}`, origin: 'reflection', status: 'dismissed', createdAt: n, decidedAt: n,
      }]
    }))
    legacy['rpp-pending'] = {
      id: 'rpp-pending', recipeId: 'rcp-1', baseRevision: 1, kind: 'restore', targetRevision: 1,
      reason: 'pending', origin: 'reflection', status: 'pending', createdAt: 100,
    }
    const unified = {
      'uni-old': {
        id: 'uni-old', source: 'dot', target: { kind: 'setting', field: 'scope' }, before: 'tracked', after: 'all',
        reason: 'oldest unified', createdAt: 0, status: 'declined', decidedAt: 0,
      },
    }
    const { domain, tables, puts } = fakeDomain({ proposals: unified, recipe_proposals: legacy })
    const store = new DotStore(domain)
    await store.flush()
    expect(store.proposals.filter(row => row.status === 'pending')).toHaveLength(1)
    expect(store.proposals.filter(row => row.status !== 'pending')).toHaveLength(50)
    expect(store.proposal('rpp-old-1')).toBeUndefined()
    expect(store.proposal('rpp-old-5')).toBeUndefined()
    expect(store.proposal('rpp-old-6')).toMatchObject({ status: 'declined' })
    expect(store.proposal('rpp-old-55')).toMatchObject({ status: 'declined' })
    expect(tables.recipe_proposals!.size).toBe(0)
    expect(tables.proposals!.size).toBe(51)
    expect(tables.proposals!.has('rpp-old-1')).toBe(false)
    expect(tables.proposals!.has('rpp-pending')).toBe(true)
    expect(puts).toContain('proposals:-uni-old')
    expect(puts).toContain('recipe_proposals:-rpp-old-1')
    expect(puts).not.toContain('proposals:-rpp-old-1')
    const reopened = new DotStore(domain)
    await reopened.flush()
    expect(reopened.proposals).toHaveLength(51)
    expect(tables.recipe_proposals!.size).toBe(0)
  })
})

describe('DotStore agreements and cognition', () => {

  it('keeps agreements and one undo step across a reload', async () => {
    const { domain } = fakeDomain()
    const store = new DotStore(domain)
    expect(store.agreementEntries).toEqual([])
    expect(store.agreementEntriesUndo).toBeUndefined()
    const first = [{ id: 'a1', text: 'use the standard preset', createdAt: 1, updatedAt: 1 }]
    const second = [{ id: 'a1', text: 'never push to main', createdAt: 2, updatedAt: 2 }]
    await store.setAgreementEntries(first)
    await store.setAgreementEntries(second)
    expect(new DotStore(domain).agreementEntries).toEqual(second)
    expect(store.agreementEntriesUndo).toEqual(first)
    expect(await store.undoAgreements()).toBe(true)
    expect(store.agreementEntries).toEqual(first)
    // One step is kept: taking back again swaps the same two lists.
    expect(store.agreementEntriesUndo).toEqual(second)
    expect(await store.undoAgreements()).toBe(true)
    expect(store.agreementEntries).toEqual(second)
    expect(new DotStore(domain).agreementEntries).toEqual(second)
  })

  it('records each cognition replacement in a capped, strictly increasing history', async () => {
    const store = new DotStore(undefined)
    expect(store.cognitionEntryHistory).toEqual([])
    const entry = (text: string) => [{ id: 'c1', text, createdAt: 1, updatedAt: 1, seenAt: 1 }]
    // Same millisecond writes still get distinct, increasing timestamps.
    for (let index = 0; index < 12; index++) await store.setCognitionEntries(entry(`v${index}`), 1000)
    expect(store.cognitionEntries.map(row => row.text)).toEqual(['v11'])
    expect(store.cognitionEntryHistory).toHaveLength(10)
    // Newest first; the oldest two fell off.
    expect(store.cognitionEntryHistory[0]!.entries[0]!.text).toBe('v10')
    expect(store.cognitionEntryHistory[9]!.entries[0]!.text).toBe('v1')
    const ats = store.cognitionEntryHistory.map(entry => entry.at)
    expect(new Set(ats).size).toBe(ats.length)
    for (let index = 1; index < ats.length; index++) expect(ats[index]!).toBeLessThan(ats[index - 1]!)
  })

  it('writes seenAt-only changes without spending a history version', async () => {
    const store = new DotStore(undefined)
    const base = { id: 'c1', text: 'steady', createdAt: 1, updatedAt: 1, seenAt: 1 }
    await store.setCognitionEntries([base], 10)
    const versions = store.cognitionEntryHistory.length
    // A confirm moves only seenAt: the write and the revision still land…
    const revision = store.cognitionVersion
    await store.setCognitionEntries([{ ...base, seenAt: 20 }], 20)
    expect(store.cognitionEntries[0]!.seenAt).toBe(20)
    expect(store.cognitionVersion).toBeGreaterThan(revision)
    // …but the history does not grow, so real versions are not evicted.
    expect(store.cognitionEntryHistory).toHaveLength(versions)
    // A text change is content: it pushes a version.
    await store.setCognitionEntries([{ ...base, text: 'revised', updatedAt: 30, seenAt: 30 }], 30)
    expect(store.cognitionEntryHistory).toHaveLength(versions + 1)
    expect(store.cognitionEntryHistory[0]!.entries[0]!.seenAt).toBe(20)
    // Pinning is content too.
    await store.setCognitionEntries([{ ...base, text: 'revised', updatedAt: 30, seenAt: 30, pinned: true as const }], 40)
    expect(store.cognitionEntryHistory).toHaveLength(versions + 2)
  })

  it('restores an older cognition entry list and pushes the replaced one back onto the history', async () => {
    const store = new DotStore(undefined)
    const entry = (text: string) => [{ id: 'c1', text, createdAt: 1, updatedAt: 1, seenAt: 1 }]
    await store.setCognitionEntries(entry('first'), 10)
    await store.setCognitionEntries(entry('second'), 20)
    await store.setCognitionEntries(entry('third'), 30)
    const target = store.cognitionEntryHistory.find(entry => entry.entries[0]?.text === 'first')!
    expect(await store.restoreCognition(target.at, 40)).toBe(true)
    expect(store.cognitionEntries.map(row => row.text)).toEqual(['first'])
    // The list it replaced is now the newest history entry.
    expect(store.cognitionEntryHistory[0]!.entries[0]!.text).toBe('third')
    expect(await store.restoreCognition(999, 50)).toBe(false)
  })

  it('lets the empty list be a restorable version', async () => {
    const store = new DotStore(undefined)
    await store.setCognitionEntries([{ id: 'c1', text: 'something', createdAt: 1, updatedAt: 1, seenAt: 1 }], 10)
    const empty = store.cognitionEntryHistory.find(entry => entry.entries.length === 0)!
    expect(empty).toBeDefined()
    expect(await store.restoreCognition(empty.at, 20)).toBe(true)
    expect(store.cognitionEntries).toEqual([])
  })

  it('migrates a legacy state row to entry lists and persists the new shape', async () => {
    const { domain, tables } = fakeDomain({
      state: {
        [STATE_KEY]: {
          agreements: '# 规矩\n- do not push\nfree prose\n\n- keep this',
          agreementsUndo: '- earlier rule',
          cognition: '## 对人类的理解\n- human 1\n- human 2\n- 只归档文件「Release  Notes.md」\n- 缩进\t靠 tab\n## 对自己的理解\n- self 1',
          cognitionHistory: [{ text: '- old idea\n# heading\n- older idea\n- 旧条目  双空格', at: 7 }],
        },
      },
    })
    const store = new DotStore(domain)
    expect(store.agreementEntries.map(entry => entry.text)).toEqual(['# 规矩', 'do not push', 'free prose', 'keep this'])
    expect(store.agreementEntries.map(entry => entry.id)).toEqual(['a1', 'a2', 'a3', 'a4'])
    expect(store.agreementEntriesUndo?.map(entry => entry.text)).toEqual(['earlier rule'])
    expect(store.cognitionEntries.map(entry => entry.text)).toEqual(['human 1', 'human 2', '只归档文件「Release  Notes.md」', '缩进\t靠 tab', 'self 1'])
    expect(store.cognitionEntries.every(entry => entry.seenAt === entry.createdAt && entry.createdAt === entry.updatedAt)).toBe(true)
    // Converted history snapshots keep their text verbatim too, and restoring
    // the version brings the exact spacing back.
    expect(store.cognitionEntryHistory[0]!.entries.map(entry => entry.text)).toEqual(['old idea', 'older idea', '旧条目  双空格'])
    expect(store.cognitionEntryHistory[0]!.at).toBe(7)
    await store.restoreCognition(7)
    expect(store.cognitionEntries.map(entry => entry.text)).toEqual(['old idea', 'older idea', '旧条目  双空格'])
    // The migrated shape is queued to the durable row: legacy keys do not come back.
    await new Promise(resolve => setTimeout(resolve, 0))
    const row = tables.state!.get(STATE_KEY) as Record<string, unknown>
    expect(row.agreements).toBeUndefined()
    expect(row.agreementsUndo).toBeUndefined()
    expect(row.cognition).toBeUndefined()
    expect(row.cognitionHistory).toBeUndefined()
    for (const key of ['cards', 'pastSegments', 'cognitionEntries', 'cognitionEntryHistory']) expect(row).not.toHaveProperty(key)
    expect((row.agreementEntries as { id: string }[]).map(entry => entry.id)).toEqual(['a1', 'a2', 'a3', 'a4'])
    expect((row.agreementEntriesUndo as { id: string }[]).map(entry => entry.id)).toEqual(['a5'])
    expect(tables.cognition_history!.size).toBe(2)
    // Migration seeds the id counters above every entry it handed out.
    expect(row.knowledgeIdSeq).toEqual({ a: 5, c: 8 })
    expect(new DotStore(domain).cognitionEntries.map(entry => entry.text)).toEqual(['old idea', 'older idea', '旧条目  双空格'])
  })

  it('stays readable to an older plugin whose schema only knows the legacy keys', async () => {
    // The dev-era (v10) knowledge fields, exactly as that version declared
    // them: a downgrade must parse the row, not wipe it.
    const legacyKnowledgeFields = {
      agreements: z.string().optional(),
      agreementsUndo: z.string().optional(),
      cognition: z.string().optional(),
      cognitionHistory: z.array(z.object({ text: z.string(), at: z.number() })).optional(),
    }
    const devEraStateSchema = z.object({
      settings: z.record(z.string(), z.unknown()).optional(),
      dotSessionId: z.string().optional(),
      ...legacyKnowledgeFields,
    })
    const { domain, tables } = fakeDomain()
    const store = new DotStore(domain)
    await store.setDot({ settings: { scope: 'all' }, dotSessionId: 'dot-9' })
    // A panel edit, an undo-producing change and a cognition change with history.
    await store.setAgreementEntries([{ id: 'a1', text: 'rule one', createdAt: 1, updatedAt: 1 }])
    await store.setAgreementEntries([{ id: 'a1', text: 'rule one', createdAt: 1, updatedAt: 1 }, { id: 'a2', text: 'rule two', createdAt: 2, updatedAt: 2 }])
    await store.setCognitionEntries([{ id: 'c1', text: 'idea', createdAt: 1, updatedAt: 1, seenAt: 1 }], 10)
    await store.setCognitionEntries([{ id: 'c1', text: 'idea', createdAt: 1, updatedAt: 1, seenAt: 1 }, { id: 'c2', text: 'idea two', createdAt: 2, updatedAt: 2, seenAt: 2 }], 20)
    const row = tables.state!.get(STATE_KEY)
    const parsed = devEraStateSchema.safeParse(row)
    expect(parsed.success).toBe(true)
    expect((parsed as { data: Record<string, unknown> }).data.settings).toEqual({ scope: 'all' })
    expect((parsed as { data: Record<string, unknown> }).data.dotSessionId).toBe('dot-9')
  })

  it('never reuses an entry id, even after the highest one is removed', async () => {
    const { domain, tables } = fakeDomain()
    const store = new DotStore(domain)
    const add = async (text: string) => {
      const id = store.nextKnowledgeId('c')
      await store.setCognitionEntries([...store.cognitionEntries, { id, text, createdAt: 1, updatedAt: 1, seenAt: 1 }], 10)
    }
    await add('one')
    await add('two')
    await add('three')
    expect(store.cognitionEntries.map(entry => entry.id)).toEqual(['c1', 'c2', 'c3'])
    await store.setCognitionEntries(store.cognitionEntries.filter(entry => entry.id !== 'c3'), 20)
    // The removed c3 stays gone for good: the counter already passed it.
    await add('four')
    expect(store.cognitionEntries.map(entry => entry.id)).toEqual(['c1', 'c2', 'c4'])
    // The counter survives a reload; even a direct write of foreign ids lifts it.
    const reloaded = new DotStore(domain)
    await reloaded.setCognitionEntries([{ id: 'c9', text: 'foreign', createdAt: 1, updatedAt: 1, seenAt: 1 }], 30)
    expect(reloaded.nextKnowledgeId('c')).toBe('c10')
    // The lift was persisted with the write; the fresh allocation rides the next one.
    expect((tables.state!.get(STATE_KEY) as { knowledgeIdSeq: { c: number } }).knowledgeIdSeq.c).toBe(9)
  })

  it('seeds missing id counters from entries, undo and history on load', async () => {
    const { domain } = fakeDomain({
      state: {
        [STATE_KEY]: {
          agreementEntries: [{ id: 'a2', text: 'rule', createdAt: 1, updatedAt: 1 }],
          agreementEntriesUndo: [{ id: 'a7', text: 'older', createdAt: 1, updatedAt: 1 }],
          cognitionEntries: [{ id: 'c3', text: 'idea', createdAt: 1, updatedAt: 1, seenAt: 1 }],
          cognitionEntryHistory: [{ at: 5, entries: [{ id: 'c9', text: 'past', createdAt: 1, updatedAt: 1, seenAt: 1 }] }],
        },
      },
    })
    const store = new DotStore(domain)
    expect(store.nextKnowledgeId('a')).toBe('a8')
    expect(store.nextKnowledgeId('c')).toBe('c10')
  })

})


describe('DotStore split row writes', () => {
  const segment = (sessionId: string, startedAt: number) => ({ sessionId, startedAt, persona: 'p' })

  it('keeps ordinary conversation writes to the small state row', async () => {
    const cardSeed = Object.fromEntries(Array.from({ length: MAX_STORED_CARDS }, (_, index) => {
      const row = card(index + 1, { expired: true })
      return [row.id, row]
    }))
    const pastSeed = Object.fromEntries(Array.from({ length: MAX_PAST_SEGMENTS }, (_, index) => [
      `past-${index}`,
      { sessionId: `past-${index}`, startedAt: index * 10, endedAt: index * 10 + 5 },
    ]))
    const historySeed = Object.fromEntries(Array.from({ length: COGNITION_HISTORY_MAX }, (_, index) => {
      const at = index + 1
      return [String(at), { at, entries: [cognitionEntry(`c${at}`, `version ${at}`, at)] }]
    }))
    const { domain, tables, puts } = fakeDomain({
      state: { [STATE_KEY]: { dotSessionId: 'dot-live', cardSequence: MAX_STORED_CARDS, knowledgeIdSeq: { a: 0, c: COGNITION_HISTORY_MAX + 1 } } },
      cards: cardSeed,
      past_segments: pastSeed,
      cognition: { current: { entries: [cognitionEntry(`c${COGNITION_HISTORY_MAX + 1}`, 'live', 20)] } },
      cognition_history: historySeed,
    })
    const store = new DotStore(domain)
    expect(store.cards).toHaveLength(MAX_STORED_CARDS)
    expect(store.pastSegments).toHaveLength(MAX_PAST_SEGMENTS)
    expect(store.cognitionEntryHistory).toHaveLength(COGNITION_HISTORY_MAX)
    await store.flush()
    puts.length = 0

    await store.noteConversation(123)

    expect(puts).toEqual(['state:current'])
    const row = tables.state!.get(STATE_KEY) as Record<string, unknown>
    for (const key of ['cards', 'pastSegments', 'cognitionEntries', 'cognitionEntryHistory']) expect(row).not.toHaveProperty(key)
  })

  it('addCard writes only changed card rows before state and deletes pruned rows', async () => {
    const { domain, puts } = fakeDomain()
    const store = new DotStore(domain)
    await store.addCard(card(1))
    puts.length = 0

    await store.addCard(card(2))

    expect(puts).toEqual(['cards:dot-card-1', 'cards:dot-card-2', 'state:current'])
    for (let number = 3; number <= MAX_STORED_CARDS; number++) await store.addCard(card(number))
    puts.length = 0

    await store.addCard(card(MAX_STORED_CARDS + 1))

    expect(puts).toEqual([
      `cards:dot-card-${MAX_STORED_CARDS}`,
      `cards:dot-card-${MAX_STORED_CARDS + 1}`,
      'state:current',
      'cards:-dot-card-1',
    ])
  })

  it('setCardAnswer writes exactly one card row', async () => {
    const { domain, puts } = fakeDomain()
    const store = new DotStore(domain)
    await store.addCard(card(1))
    puts.length = 0

    await store.setCardAnswer('dot-card-1', { id: 'dot-card-1', action: 'choice', values: { choice: 'A' } })

    expect(puts).toEqual(['cards:dot-card-1'])
  })

  it('beginSegment writes the past row before state and deletes rows past the cap', async () => {
    const { domain, puts } = fakeDomain()
    const store = new DotStore(domain)
    await store.beginSegment(segment('dot-1', 1))
    puts.length = 0

    await store.beginSegment(segment('dot-2', 2))

    expect(puts).toEqual(['past_segments:dot-1', 'state:current'])

    const capped = fakeDomain()
    const cappedStore = new DotStore(capped.domain)
    await cappedStore.beginSegment(segment('s0', 0))
    for (let index = 1; index <= MAX_PAST_SEGMENTS; index++) {
      await cappedStore.beginSegment(segment(`s${index}`, index))
    }
    capped.puts.length = 0

    await cappedStore.beginSegment(segment(`s${MAX_PAST_SEGMENTS + 1}`, MAX_PAST_SEGMENTS + 1))

    expect(capped.puts).toEqual([`past_segments:s${MAX_PAST_SEGMENTS}`, 'state:current', 'past_segments:-s0'])
  })

  it('setCognitionEntries writes history, cognition, then state, caps versions, and skips history for confirm-only changes', async () => {
    const { domain, puts } = fakeDomain()
    const store = new DotStore(domain)
    let current = cognitionEntry('c1', 'v0', 1)
    await store.setCognitionEntries([current], 10)
    expect(puts).toEqual(['cognition_history:10', 'cognition:current', 'state:current'])
    puts.length = 0

    current = { ...current, text: 'v1', updatedAt: 20, seenAt: 20 }
    await store.setCognitionEntries([current], 20)

    expect(puts).toEqual(['cognition_history:20', 'cognition:current', 'state:current'])

    let at = 20
    let version = 1
    while (store.cognitionEntryHistory.length < COGNITION_HISTORY_MAX) {
      at += 10
      version += 1
      current = { ...current, text: `v${version}`, updatedAt: at, seenAt: at }
      await store.setCognitionEntries([current], at)
    }
    const evicted = store.cognitionEntryHistory.at(-1)!.at
    puts.length = 0
    at += 10
    current = { ...current, text: 'evicting', updatedAt: at, seenAt: at }

    await store.setCognitionEntries([current], at)

    expect(puts).toEqual([`cognition_history:${at}`, 'cognition:current', 'state:current', `cognition_history:-${evicted}`])
    puts.length = 0

    await store.setCognitionEntries([{ ...current, seenAt: at + 1 }], at + 10)

    expect(puts).toEqual(['cognition:current', 'state:current'])
  })

  it('reloads split rows in order and restores cognition after reload', async () => {
    const first = card(1, { expired: true })
    const second = card(2)
    const older = { at: 20, entries: [cognitionEntry('c2', 'older', 2)] }
    const newer = { at: 30, entries: [cognitionEntry('c3', 'newer', 3)] }
    const { domain } = fakeDomain({
      state: { [STATE_KEY]: { dotSessionId: 'dot-live', cardSequence: 2, knowledgeIdSeq: { a: 0, c: 4 } } },
      cards: { 'dot-card-2': second, 'dot-card-1': first },
      past_segments: {
        'past-b': { sessionId: 'past-b', startedAt: 8, endedAt: 20 },
        'past-a': { sessionId: 'past-a', startedAt: 1, endedAt: 10 },
      },
      cognition: { current: { entries: [cognitionEntry('c4', 'live', 4)] } },
      cognition_history: { '20': older, '30': newer },
    })

    const store = new DotStore(domain)

    expect(store.cards.map(row => row.id)).toEqual(['dot-card-1', 'dot-card-2'])
    expect(store.pastSegments.map(row => row.sessionId)).toEqual(['past-a', 'past-b'])
    expect(store.cognitionEntries.map(row => row.text)).toEqual(['live'])
    expect(store.cognitionEntryHistory.map(row => row.at)).toEqual([30, 20])
    expect(await store.restoreCognition(20, 40)).toBe(true)
    expect(store.cognitionEntries.map(row => row.text)).toEqual(['older'])
  })

  it('migrates all four legacy state keys into tables before writing the stripped state row', async () => {
    const legacyCard = card(1)
    const legacyPast = { sessionId: 'past-1', startedAt: 1, endedAt: 2, reason: 'manual' as const }
    const legacyCognition = [cognitionEntry('c1', 'live', 1)]
    const legacyHistory = [{ at: 7, entries: [cognitionEntry('c2', 'old', 2)] }]
    const { domain, tables, puts } = fakeDomain({
      state: { [STATE_KEY]: {
        dotSessionId: 'dot-live',
        cardSequence: 1,
        knowledgeIdSeq: { a: 0, c: 2 },
        cards: [legacyCard],
        pastSegments: [legacyPast],
        cognitionEntries: legacyCognition,
        cognitionEntryHistory: legacyHistory,
      } },
      cards: { stale: card(99, { id: 'stale' }) },
    })

    const store = new DotStore(domain)
    await store.flush()

    expect(puts).toEqual([
      'cards:dot-card-1',
      'past_segments:past-1',
      'cognition:current',
      'cognition_history:7',
      'cards:-stale',
      'state:current',
    ])
    expect(tables.cards!.has('stale')).toBe(false)
    expect(tables.cards!.get('dot-card-1')).toMatchObject({ number: 1 })
    expect(tables.past_segments!.get('past-1')).toMatchObject({ endedAt: 2 })
    expect(tables.cognition!.get('current')).toEqual({ entries: legacyCognition })
    expect(tables.cognition_history!.get('7')).toEqual(legacyHistory[0])
    const row = tables.state!.get(STATE_KEY) as Record<string, unknown>
    for (const key of ['cards', 'pastSegments', 'cognitionEntries', 'cognitionEntryHistory']) expect(row).not.toHaveProperty(key)
  })

  it('keeps legacy state keys authoritative when a migration row copy fails', async () => {
    const legacyCard = card(1)
    const legacyPast = { sessionId: 'past-1', startedAt: 1, endedAt: 2, reason: 'manual' as const }
    const legacyCognition = [cognitionEntry('c1', 'live', 1)]
    const legacyHistory = [{ at: 7, entries: [cognitionEntry('c2', 'old', 2)] }]
    let failCognition = true
    const { domain, tables } = fakeDomain({
      state: { [STATE_KEY]: {
        dotSessionId: 'dot-live',
        cardSequence: 1,
        knowledgeIdSeq: { a: 0, c: 2 },
        cards: [legacyCard],
        pastSegments: [legacyPast],
        cognitionEntries: legacyCognition,
        cognitionEntryHistory: legacyHistory,
      } },
    }, { failPut: (table, key) => failCognition && table === 'cognition' && key === STATE_KEY })

    const store = new DotStore(domain)
    await store.flush()

    expect(tables.cognition!.has(STATE_KEY)).toBe(false)
    let row = tables.state!.get(STATE_KEY) as Record<string, unknown>
    for (const key of ['cards', 'pastSegments', 'cognitionEntries', 'cognitionEntryHistory']) expect(row).toHaveProperty(key)

    await store.noteConversation(123)

    row = tables.state!.get(STATE_KEY) as Record<string, unknown>
    expect(row.lastConversationAt).toBe(123)
    for (const key of ['cards', 'pastSegments', 'cognitionEntries', 'cognitionEntryHistory']) expect(row).toHaveProperty(key)

    failCognition = false
    const recovered = new DotStore(domain)
    await recovered.flush()

    row = tables.state!.get(STATE_KEY) as Record<string, unknown>
    for (const key of ['cards', 'pastSegments', 'cognitionEntries', 'cognitionEntryHistory']) expect(row).not.toHaveProperty(key)
    expect(recovered.cards.map(entry => entry.id)).toEqual(['dot-card-1'])
    expect(recovered.pastSegments.map(entry => entry.sessionId)).toEqual(['past-1'])
    expect(recovered.cognitionEntries).toEqual(legacyCognition)
    expect(recovered.cognitionEntryHistory).toEqual(legacyHistory)
    expect(tables.cognition!.get(STATE_KEY)).toEqual({ entries: legacyCognition })
  })

  it('keeps the legacy state row current for split-only writes while migration is pending', async () => {
    const legacyCard = card(1)
    const legacyCognition = [cognitionEntry('c1', 'live', 1)]
    let failCognition = true
    const { domain, tables, puts } = fakeDomain({
      state: { [STATE_KEY]: {
        dotSessionId: 'dot-live',
        cardSequence: 1,
        knowledgeIdSeq: { a: 0, c: 1 },
        cards: [legacyCard],
        cognitionEntries: legacyCognition,
      } },
    }, { failPut: (table, key) => failCognition && table === 'cognition' && key === STATE_KEY })

    const store = new DotStore(domain)
    await store.flush()
    expect(tables.cognition!.has(STATE_KEY)).toBe(false)
    puts.length = 0
    const answer = { id: 'dot-card-1', action: 'choice', values: { choice: 'A' } }

    await store.setCardAnswer('dot-card-1', answer)

    expect(puts).toEqual(['cards:dot-card-1', 'state:current'])
    const pendingRow = tables.state!.get(STATE_KEY) as { cards?: Partial<DotCardRecord>[] }
    expect(pendingRow.cards?.[0]?.answer).toEqual(answer)

    failCognition = false
    const recovered = new DotStore(domain)
    await recovered.flush()

    expect(recovered.cards[0]?.answer).toEqual(answer)
    const strippedRow = tables.state!.get(STATE_KEY) as Record<string, unknown>
    for (const key of ['cards', 'pastSegments', 'cognitionEntries', 'cognitionEntryHistory']) expect(strippedRow).not.toHaveProperty(key)
  })

  it('aborts a capped cognition edit before current, state, or eviction when the history put fails', async () => {
    const live = [cognitionEntry(`c${COGNITION_HISTORY_MAX + 1}`, 'pre-edit', 20)]
    const historySeed = Object.fromEntries(Array.from({ length: COGNITION_HISTORY_MAX }, (_, index) => {
      const at = index + 1
      return [String(at), { at, entries: [cognitionEntry(`c${at}`, `version ${at}`, at)] }]
    }))
    const { domain, tables, puts } = fakeDomain({
      state: { [STATE_KEY]: { dotSessionId: 'dot-live', knowledgeIdSeq: { a: 0, c: COGNITION_HISTORY_MAX + 1 } } },
      cognition: { current: { entries: live } },
      cognition_history: historySeed,
    }, { failPut: (table, key) => table === 'cognition_history' && key === '100' })
    const store = new DotStore(domain)
    await store.flush()
    puts.length = 0
    const edited = { ...live[0]!, text: 'post-edit', updatedAt: 100, seenAt: 100 }

    await expect(store.setCognitionEntries([edited], 100)).rejects.toThrow('injected put failure')

    expect(puts).toEqual([])
    expect(tables.cognition!.get(STATE_KEY)).toEqual({ entries: live })
    expect(tables.cognition_history!.size).toBe(COGNITION_HISTORY_MAX)
    expect(tables.cognition_history!.has('1')).toBe(true)
    const reloaded = new DotStore(domain)
    expect(reloaded.cognitionEntries).toEqual(live)
    expect(reloaded.cognitionEntryHistory).toHaveLength(COGNITION_HISTORY_MAX)
  })

  it('aborts beginSegment before the state row when the past-segment put fails', async () => {
    const { domain, tables, puts } = fakeDomain({}, {
      failPut: (table, key) => table === 'past_segments' && key === 'dot-1',
    })
    const store = new DotStore(domain)
    await store.beginSegment(segment('dot-1', 1))
    puts.length = 0

    await expect(store.beginSegment(segment('dot-2', 2))).rejects.toThrow('injected put failure')

    expect(puts).toEqual([])
    expect(tables.past_segments!.has('dot-1')).toBe(false)
    expect((tables.state!.get(STATE_KEY) as { dotSessionId?: string }).dotSessionId).toBe('dot-1')
    expect(new DotStore(domain).dotSessionId).toBe('dot-1')
  })

  it('lifts the cognition counter over table rows and hides a past row for the live session', () => {
    const { domain } = fakeDomain({
      state: { [STATE_KEY]: { dotSessionId: 'dot-live', knowledgeIdSeq: { a: 0, c: 3 } } },
      cognition: { current: { entries: [cognitionEntry('c2', 'live', 2)] } },
      cognition_history: { '5': { at: 5, entries: [cognitionEntry('c7', 'past', 1)] } },
      past_segments: {
        'dot-live': { sessionId: 'dot-live', startedAt: 1, endedAt: 2 },
        'past-ok': { sessionId: 'past-ok', startedAt: 3, endedAt: 4 },
      },
    })

    const store = new DotStore(domain)

    expect(store.nextKnowledgeId('c')).toBe('c8')
    expect(store.pastSegments.map(row => row.sessionId)).toEqual(['past-ok'])
  })

  it('factoryReset empties the split tables', async () => {
    const { domain, tables } = fakeDomain({
      state: { [STATE_KEY]: { dotSessionId: 'dot-live', knowledgeIdSeq: { a: 0, c: 1 } } },
      cards: { 'dot-card-1': card(1) },
      past_segments: { 'past-1': { sessionId: 'past-1', startedAt: 1, endedAt: 2 } },
      cognition: { current: { entries: [cognitionEntry('c1', 'live', 1)] } },
      cognition_history: { '1': { at: 1, entries: [] } },
    })
    const store = new DotStore(domain)

    await store.factoryReset(10)

    expect(tables.cards!.size).toBe(0)
    expect(tables.past_segments!.size).toBe(0)
    expect(tables.cognition!.size).toBe(0)
    expect(tables.cognition_history!.size).toBe(0)
    expect(store.cards).toEqual([])
    expect(store.pastSegments).toEqual([])
    expect(store.cognitionEntries).toEqual([])
    expect(store.cognitionEntryHistory).toEqual([])
  })
})


describe('factory reset of the store', () => {
  it('wipes tables, restores default settings, and wipes data clean', async () => {
    const { domain, tables } = fakeDomain({
      tasks: { s1: { sessionId: 's1', origin: 'started', title: 't', goal: 'g', cwd: '/w', status: 'idle', createdAt: 1, updatedAt: 1, unseenTurns: 0 } },
      schedules: { sch: { id: 'sch', title: 'ping', prompt: 'check', timing: { kind: 'once', at: 9 }, createdAt: 1, nextAt: 9 } },
      proposals: { p1: { id: 'p1', field: 'scope', before: 'all', after: 'tracked', reason: 'less', createdAt: 1 } },
    })
    const store = new DotStore(domain)
    await store.setSettings({ ...DEFAULT_SETTINGS, scope: 'all', reflection: false })
    await store.setAgreementEntries([{ id: 'a1', text: 'do not push', createdAt: 1, updatedAt: 1 }])
    await store.setCognitionEntries([{ id: 'c1', text: 'short answers', createdAt: 1, updatedAt: 1, seenAt: 1 }])
    expect(store.list()).toHaveLength(1)
    await store.factoryReset(5000)
    expect(store.list()).toEqual([])
    expect(store.schedules).toEqual([])
    expect(store.recipes).toEqual([])
    expect(store.proposals).toEqual([])
    expect(store.agreementEntries).toEqual([])
    expect(store.cognitionEntries).toEqual([])
    expect(store.settings).toEqual(DEFAULT_SETTINGS)
    expect(store.lastFactoryResetAt).toBe(5000)
    expect(store.dotSessionId).toBeUndefined()
    expect([...tables.tasks.keys()]).toEqual([])
    expect([...tables.schedules.keys()]).toEqual([])
    const reloaded = new DotStore(domain)
    expect(reloaded.settings).toEqual(DEFAULT_SETTINGS)
    expect(reloaded.lastFactoryResetAt).toBe(5000)
    expect(reloaded.list()).toEqual([])
  })

})


describe('task recipe storage', () => {
  const recipeRow = {
    id: 'rcp-abc123', name: 'Weekly', revision: 2, reason: 'v2', createdAt: 1, updatedAt: 2,
    goal: 'write the weekly report',
    requirements: [{ requirementRef: 'goal', text: 'write the weekly report', required: true }],
    notes: 'be terse', dir: '/proj', preset: 'cordis', access: 'read' as const,
    history: [{ goal: 'report', requirements: [], revision: 1, name: 'Weekly', reason: 'v1', at: 1 }],
    outcomes: [{ changeId: 'c-1', title: 'Run', revision: 1, result: 'accepted' as const, failedRounds: 0, at: 2 }],
  }

  it('round-trips a recipe, resolves it by id or name, and deletes it', async () => {
    const { domain, tables } = fakeDomain()
    const store = new DotStore(domain)
    await store.putRecipe(recipeRow)
    expect([...tables.recipes.keys()]).toEqual(['rcp-abc123'])
    const reloaded = new DotStore(domain)
    expect(reloaded.recipe('rcp-abc123')).toMatchObject({ name: 'Weekly', revision: 2 })
    expect(reloaded.recipe('weekly')).toMatchObject({ id: 'rcp-abc123' })
    expect(reloaded.recipe('missing')).toBeUndefined()
    expect(await reloaded.deleteRecipe('rcp-abc123')).toBe(true)
    expect(reloaded.recipe('rcp-abc123')).toBeUndefined()
    expect(new DotStore(domain).recipes).toEqual([])
  })

  it('round-trips outcome cost fields while legacy outcomes stay readable', () => {
    const { domain } = fakeDomain({ recipes: { 'rcp-abc123': {
      ...recipeRow,
      outcomes: [
        { changeId: 'c-1', title: 'Run', revision: 2, result: 'accepted', failedRounds: 0, tokens: 12_800, wallMs: 252_000, at: 2 },
        { changeId: 'c-2', title: 'Old', revision: 2, result: 'cancelled', failedRounds: 1, at: 3 },
      ],
    } } })
    const store = new DotStore(domain)
    const outcomes = store.recipe('rcp-abc123')!.outcomes
    expect(outcomes[0]).toMatchObject({ changeId: 'c-1', tokens: 12_800, wallMs: 252_000 })
    expect(outcomes[1]).toMatchObject({ changeId: 'c-2', result: 'cancelled' })
    expect(outcomes[1]).not.toHaveProperty('tokens')
    expect(outcomes[1]).not.toHaveProperty('wallMs')
  })

  it('reads a malformed recipe row as absent', () => {
    const { domain } = fakeDomain({ recipes: {
      'rcp-bad': { id: 'rcp-bad', name: 5 },
      'rcp-stray': { ...recipeRow, id: 'rcp-other' },
      'rcp-abc123': recipeRow,
    } })
    const store = new DotStore(domain)
    expect(store.recipes.map(row => row.id)).toEqual(['rcp-abc123'])
  })

  it('still loads a change row written before the recipe tag existed', () => {
    const { domain } = fakeDomain({ changes: {
      'c-1': {
        id: 'c-1', title: 'Old', cwd: '/w', priority: 2, control: 'open', maxConcurrentRuns: 1,
        currentRevision: 1, currentInputRef: 'input-1', steps: [], createdAt: 1, updatedAt: 1,
      },
    }, inputs: {
      'input-1': { id: 'input-1', changeId: 'c-1', revision: 1, goal: 'g', requirements: [], steps: [], source: 'create', createdAt: 1 },
    } })
    const store = new DotStore(domain)
    const change = store.work.change('c-1')
    expect(change).toMatchObject({ id: 'c-1', title: 'Old' })
    expect(change?.recipe).toBeUndefined()
  })

  it('exposes try/catch-guarded watchdogTable and clears it on factoryReset', async () => {
    const { domain, tables } = fakeDomain()
    const store = new DotStore(domain)
    const table = store.watchdogTable()
    expect(table).toBeDefined()
    await table!.put('meta', { kind: 'meta', watchdogStops: 2 })
    expect(tables.watchdog!.size).toBe(1)
    await store.factoryReset(10)
    expect(tables.watchdog!.size).toBe(0)

    const minimal = new DotStore({
      table: name => {
        if (name === 'watchdog' || name === 'github_poll') throw new Error('missing table')
        return { entries: () => new Map().entries(), get: () => undefined, put: async () => {}, delete: async () => false }
      },
      close: async () => {},
    })
    expect(minimal.watchdogTable()).toBeUndefined()
  })
})
