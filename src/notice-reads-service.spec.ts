/** Service-level read accounting: durable inbox/decision rows are acked only after the consuming turn closes. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Notice } from './batcher.ts'
import type { RawEvent } from './chat.ts'
import { DEFAULT_SETTINGS, type InboxEventInput } from './contracts.ts'
import { InboxLedger } from './inbox.ts'
import { DotService } from './service.ts'
import { parseInboxRecord } from './storage.ts'
import { DotStore, type DotDomainHandle } from './store.ts'

type BatchMeta = { readonly id: string; readonly refs: readonly unknown[] }

function memoryDomain() {
  const names = ['state', 'cards', 'past_segments', 'cognition', 'cognition_history', 'tasks', 'tickets', 'schedules', 'proposals', 'recipes', 'links', 'recipe_proposals', 'changes', 'inputs', 'runs', 'verifications', 'peers', 'inbox']
  const tables: Record<string, Map<string, unknown>> = {}
  for (const name of names) tables[name] = new Map()
  const domain: DotDomainHandle = {
    table: name => ({
      entries: () => tables[name]!.entries(),
      get: key => tables[name]!.get(key),
      put: async (key, value) => { tables[name]!.set(key, value) },
      delete: async key => tables[name]!.delete(key),
      update: async (key, recipe) => {
        const rows = tables[name]!
        const next = recipe(rows.get(key))
        rows.set(key, next)
        return next
      },
    }),
    close: async () => {},
  }
  return domain
}

function harness(domain: DotDomainHandle, home: string, events: Map<string, RawEvent[]>) {
  const relayed: Array<{ target: string; text: string; batch?: BatchMeta }> = []
  const logs: string[] = []
  const said: Array<{ text: string; carriedNotices?: string; batch?: BatchMeta }> = []
  let turn = 0
  let now = 1000
  let dots = 0
  let context: unknown = { live: true, compactions: 0, contextWindow: 128_000, usedTokens: 0, rolloverAt: 70_000 }
  const append = (target: string, type: string, data: unknown) => {
    const rows = events.get(target) ?? []
    rows.push({ type, seq: rows.length + 1, time: rows.length + 1, data } as RawEvent)
    events.set(target, rows)
  }
  const message = (target: string, text: string, source: Record<string, unknown>) => append(target, 'user/message', { content: [{ type: 'text', text }], source })
  const closeTurn = (target: string, kind: string) => {
    turn += 1
    const rows = events.get(target) ?? []
    const lastEnd = rows.map((row, index) => row.type === 'turn/end' ? index : -1).reduce((a, b) => Math.max(a, b), -1)
    let messageIndex = -1
    for (let i = rows.length - 1; i > lastEnd; i--) {
      if (rows[i]!.type === 'user/message') { messageIndex = i; break }
    }
    const open: RawEvent[] = [
      { type: 'turn/start', seq: 0, time: 0, data: { turn } } as RawEvent,
      { type: 'step/start', seq: 0, time: 0, data: { turn, step: 1 } } as RawEvent,
      { type: 'system/message', seq: 0, time: 0, data: { turn, step: 1 } } as RawEvent,
    ]
    if (messageIndex >= 0) rows.splice(messageIndex, 0, ...open)
    else rows.push(...open)
    rows.push(
      { type: 'step/end', seq: 0, time: 0, data: { turn, step: 1 } } as RawEvent,
      { type: 'turn/end', seq: 0, time: 0, data: { turn, reason: { kind } } } as RawEvent,
    )
    events.set(target, rows.map((row, index) => ({ ...row, seq: index + 1, time: index + 1 })))
  }
  const host = {
    isRunning: () => false,
    listSessions: async () => [],
    readEvents: async (id: string) => events.get(id) ?? [],
    listWorkspaces: () => [],
    createWorkspace: async () => ({ id: 'home', path: home, title: 'Dorothy', sessionCount: 0 }),
    createDot: async () => `dot-${++dots}`,
    resumeDot: async (id: string) => /^dot-\d+$/.test(id),
    createSession: async () => 'session-1',
    createInternal: async () => 'internal-1',
    prompt: async () => {},
    relay: async (target: string, _sender: string, text: string, _deliveryId?: string, _confirm?: () => boolean, _notice?: unknown, batch?: BatchMeta) => {
      relayed.push({ target, text, ...(batch ? { batch } : {}) })
      if (batch) message(target, text, { kind: 'agent-message', form: 'relay', dshDot: { batch } })
    },
    say: async (target: string, text: string, carriedNotices?: string, _answer?: unknown, _images?: unknown, _notice?: unknown, _files?: unknown, batch?: BatchMeta) => {
      said.push({ text, ...(carriedNotices ? { carriedNotices } : {}), ...(batch ? { batch } : {}) })
      if (batch) message(target, `${carriedNotices ?? ''}\n\n${text}`, { kind: 'user', dshDot: { batch } })
    },
    archive: async () => {},
    stopActivity: async () => ({ cancelAccepted: true, queueCleared: true, idle: true, jobsSettled: true }),
    dotContext: async () => context,
    summarize: async () => 'summary',
    modelKey: () => undefined,
    syncModel: () => {},
  }
  const store = new DotStore(domain)
  const inbox = new InboxLedger(domain.table('inbox'), parseInboxRecord)
  const service = new DotService({
    host: host as never, store, homeDir: home, inbox, approvalGraceMs: 0,
    timer: { set: () => 1, clear() {}, now: () => now },
    now: () => now,
    log: message => logs.push(message),
  })
  return { service, store, inbox, relayed, said, closeTurn, host, logs, advance: (ms: number) => { now += ms }, setContext: (next: unknown) => { context = next } }
}

function inboxEvent(over: Partial<InboxEventInput> = {}): InboxEventInput {
  return {
    source: 'github', sourceId: 'primary', deliveryId: `d-${Math.random().toString(36).slice(2)}`,
    type: 'pull_request.opened', subject: 'acme/widgets#12', title: 'Add feature', summary: 'opened', receivedAt: 900,
    ...over,
  }
}

async function decisionWake(service: DotService, changeId: string, revision: number) {
  const asked = await service.manageTask({
    action: 'decide', task_id: changeId, verification_id: 'v-1',
    expected_input_revision: revision, expected_subject_key: 'subject-1',
  })
  await service.answerWorkReview(/pending (\S+)/.exec(asked)![1]!, true)
}

describe('notice read accounting in DotService', () => {
  it('acks relayed inbox and decision refs only after a completed consuming turn, and settling twice is a no-op', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-ack-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      const change = await h.service.createWorkChange({ title: 'Look', cwd: home, goal: 'see', at: 1 })
      await decisionWake(h.service, change.id, change.currentRevision)
      await h.service.submitInbox(inboxEvent())
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)
      expect(h.relayed[0]!.batch?.id).toMatch(/^notice-batch-/)
      expect(h.inbox.list()[0]!.status).toBe('pending')
      expect(h.store.work.change(change.id)?.oversight?.decision?.notifiedAt).toBeUndefined()

      h.closeTurn('dot-1', 'completed')
      await h.service.onDotIdle('dot-1')
      expect(h.inbox.list()[0]!.status).toBe('delivered')
      expect(h.store.work.change(change.id)?.oversight?.decision?.notifiedAt).toBe(1000)
      await h.service.onDotIdle('dot-1')
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('re-delivers an unread batch once after an error turn and acks only the later read', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-error-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      await h.service.submitInbox(inboxEvent())
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)
      h.closeTurn('dot-1', 'error')
      await h.service.onDotIdle('dot-1')
      expect(h.inbox.list()[0]!.status).toBe('pending')
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(2)
      h.closeTurn('dot-1', 'completed')
      await h.service.onDotIdle('dot-1')
      expect(h.inbox.list()[0]!.status).toBe('delivered')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('holds an aborted batch without waking and carries it with the next human say', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-abort-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      await h.service.submitInbox(inboxEvent())
      await h.service.flushNotices()
      h.closeTurn('dot-1', 'aborted')
      await h.service.onDotIdle('dot-1')
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)
      expect(h.inbox.list()[0]!.status).toBe('pending')

      await h.service.say('hello')
 
      expect(h.said).toHaveLength(1)
      expect(h.said[0]!.carriedNotices).toContain('External events:')
      expect(h.said[0]!.batch?.id).toMatch(/^notice-batch-/)
      expect(h.relayed).toHaveLength(1)
      h.closeTurn('dot-1', 'completed')
      await h.service.onDotIdle('dot-1')
      expect(h.inbox.list()[0]!.status).toBe('delivered')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('requeues an interrupted unread batch after restart', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-interrupted-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const first = harness(domain, home, events)
    try {
      await first.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await first.service.ensureDot()
      await first.service.submitInbox(inboxEvent())
      await first.service.flushNotices()
      first.closeTurn('dot-1', 'interrupted')
      expect(first.inbox.list()[0]!.status).toBe('pending')

      const second = harness(domain, home, events)
      await second.service.reconcile()
      await second.service.flushNotices()
      expect(second.relayed).toHaveLength(1)
      expect(second.inbox.list()[0]!.status).toBe('pending')
      second.closeTurn('dot-1', 'completed')
      await second.service.onDotIdle('dot-1')
      expect(second.inbox.list()[0]!.status).toBe('delivered')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('acks a completed read during restart recovery and does not re-deliver it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-restart-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const first = harness(domain, home, events)
    try {
      await first.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await first.service.ensureDot()
      await first.service.submitInbox(inboxEvent())
      await first.service.flushNotices()
      first.closeTurn('dot-1', 'completed')
      expect(first.inbox.list()[0]!.status).toBe('pending')

      const second = harness(domain, home, events)
      await second.service.reconcile()
      await second.service.flushNotices()
      expect(second.relayed).toEqual([])
      expect(second.inbox.list()[0]!.status).toBe('delivered')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('backs off repeated unread wake attempts and then holds them', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-backoff-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      await h.service.submitInbox(inboxEvent())
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)

      h.closeTurn('dot-1', 'error')
      await h.service.onDotIdle('dot-1')
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(2)

      h.closeTurn('dot-1', 'error')
      await h.service.onDotIdle('dot-1')
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(2)
      h.advance(60_000)
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(3)

      h.closeTurn('dot-1', 'error')
      await h.service.onDotIdle('dot-1')
      h.advance(60_000)
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(3)
      expect(h.inbox.list()[0]!.status).toBe('pending')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })


  it('stores a new pending row when the same subject arrives while its batch is in flight', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-merge-race-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      await h.service.submitInbox(inboxEvent({ deliveryId: 'd-1', title: 'First' }))
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)
      const firstId = h.inbox.list()[0]!.id
      expect(h.relayed[0]!.batch?.refs).toEqual([{ kind: 'inbox', id: firstId, count: 1 }])

      expect(await h.service.submitInbox(inboxEvent({ deliveryId: 'd-2', title: 'Second' }))).toBe('stored')
      expect(h.inbox.list()).toHaveLength(2)
      expect(h.inbox.get(firstId)).toMatchObject({ count: 1, title: 'First', status: 'pending' })
      const secondId = h.inbox.list().find(row => row.id !== firstId)!.id
      expect(h.inbox.get(secondId)).toMatchObject({ count: 1, title: 'Second', status: 'pending', deliveryIds: ['d-2'] })

      h.closeTurn('dot-1', 'completed')
      await h.service.onDotIdle('dot-1')
      expect(h.inbox.get(firstId)?.status).toBe('delivered')
      expect(h.inbox.get(secondId)?.status).toBe('pending')

      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(2)
      expect(h.relayed[1]!.text).toContain('"Second"')
      expect(h.relayed[1]!.text).not.toContain('×2')
      h.closeTurn('dot-1', 'completed')
      await h.service.onDotIdle('dot-1')
      expect(h.inbox.get(firstId)?.status).toBe('delivered')
      expect(h.inbox.get(secondId)?.status).toBe('delivered')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('keeps a restart-merged row pending when its read batch carried the older count', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-restart-count-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const first = harness(domain, home, events)
    try {
      await first.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await first.service.ensureDot()
      await first.service.submitInbox(inboxEvent({ deliveryId: 'd-1', title: 'First' }))
      await first.service.flushNotices()
      expect(first.relayed).toHaveLength(1)
      expect(first.relayed[0]!.batch?.refs).toEqual([{ kind: 'inbox', id: first.inbox.list()[0]!.id, count: 1 }])

      const second = harness(domain, home, events)
      expect(await second.service.submitInbox(inboxEvent({ deliveryId: 'd-2', title: 'Merged latest' }))).toBe('merged')
      expect(second.inbox.list()[0]!.count).toBe(2)
      second.closeTurn('dot-1', 'completed')
      await second.service.reconcile()
      expect(second.inbox.list()[0]).toMatchObject({ status: 'pending', count: 2, title: 'Merged latest' })
      await second.service.flushNotices()
      expect(second.relayed).toHaveLength(1)
      expect(second.relayed[0]!.text).toContain('×2')
      expect(second.relayed[0]!.text).toContain('"Merged latest"')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('still requeues a pending inbox row when open-time read recovery fails', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-open-recovery-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const first = harness(domain, home, events)
    try {
      await first.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await first.service.ensureDot()
      await first.service.submitInbox(inboxEvent({ deliveryId: 'd-1', title: 'First' }))

      const second = harness(domain, home, events)
      const readEvents = second.host.readEvents
      let failed = false
      second.host.readEvents = async (id: string) => {
        if (!failed) { failed = true; throw new Error('events offline') }
        return readEvents(id)
      }
      await second.service.ensureDot()
      await second.service.serialSettings(async () => {})
      expect(second.logs).toContain('dsh-dot: notice read recovery failed: events offline')
      await second.service.flushNotices()
      expect(second.relayed).toHaveLength(1)
      expect(second.relayed[0]!.text).toContain('"First"')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('restart recovery classifies two batches by their own consecutive turns', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-two-turn-recovery-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const first = harness(domain, home, events)
    try {
      await first.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await first.service.ensureDot()
      await first.service.submitInbox(inboxEvent({ deliveryId: 'd-error', subject: 'acme/widgets#error', title: 'Error batch' }))
      await first.service.flushNotices()
      first.closeTurn('dot-1', 'error')
      await first.service.submitInbox(inboxEvent({ deliveryId: 'd-done', subject: 'acme/widgets#done', title: 'Done batch' }))
      await first.service.flushNotices()
      first.closeTurn('dot-1', 'completed')
      expect(first.inbox.list().map(row => row.status)).toEqual(['pending', 'pending'])

      const second = harness(domain, home, events)
      await second.service.reconcile()
      const rows = second.inbox.list()
      expect(rows.find(row => row.subject === 'acme/widgets#error')?.status).toBe('pending')
      expect(rows.find(row => row.subject === 'acme/widgets#done')?.status).toBe('delivered')
      await second.service.flushNotices()
      expect(second.relayed).toHaveLength(1)
      expect(second.relayed[0]!.text).toContain('acme/widgets#error')
      expect(second.relayed[0]!.text).not.toContain('acme/widgets#done')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('keeps a quiet inbox notice quiet when repeated unread turns hold it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-quiet-hold-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      await h.service.submitInbox(inboxEvent({ deliveryId: 'quiet-1', subject: 'acme/widgets#quiet', quiet: true }))
      await h.service.submitInbox(inboxEvent({ deliveryId: 'loud-1', subject: 'acme/widgets#loud' }))
      const batcher = h.service as unknown as { batcher: { size: number; waking: number; pendingNonQuiet: number } }
      expect(batcher.batcher.pendingNonQuiet).toBe(1)

      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)
      for (const phase of ['error', 'error', 'error']) {
        h.closeTurn('dot-1', phase)
        await h.service.onDotIdle('dot-1')
        h.advance(60_000)
        await h.service.flushNotices()
      }
      expect(h.relayed).toHaveLength(3)
      expect(batcher.batcher.size).toBe(2)
      expect(batcher.batcher.waking).toBe(0)
      expect(batcher.batcher.pendingNonQuiet).toBe(1)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('re-delivers non-durable turn-end and approval notices after an error turn', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-transient-error-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      const approval = h.service.pending.open({ kind: 'approval', sessionId: 'task-1', subject: 'write file' })
      const settledApproval = h.service.pending.open({ kind: 'approval', sessionId: 'task-1', subject: 'delete file' })
      const api = h.service as unknown as { notify(notice: Notice, urgent?: boolean): void }
      api.notify({ sessionId: 'task-1', kind: 'turn-end', text: 'task finished', at: 1000, changeId: 'c-1' })
      api.notify({ sessionId: 'task-1', kind: 'approval', text: 'approval needed', at: 1000, requestId: approval.id })
      api.notify({ sessionId: 'task-1', kind: 'approval', text: 'settled approval', at: 1000, requestId: settledApproval.id })
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)
      expect(h.relayed[0]!.batch?.refs).toEqual([])
      expect(h.relayed[0]!.text).toContain('task finished')
      expect(h.relayed[0]!.text).toContain('approval needed')
      expect(h.relayed[0]!.text).toContain('settled approval')

      h.service.pending.answer(settledApproval.id, { kind: 'approval', allow: true })
      h.closeTurn('dot-1', 'error')
      await h.service.onDotIdle('dot-1')
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(2)
      expect(h.relayed[1]!.text).toContain('task finished')
      expect(h.relayed[1]!.text).toContain('approval needed')
      expect(h.relayed[1]!.text).not.toContain('settled approval')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('holds non-durable notices after an aborted turn and carries them with the next human say', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-transient-abort-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      const approval = h.service.pending.open({ kind: 'approval', sessionId: 'task-1', subject: 'write file' })
      const api = h.service as unknown as { notify(notice: Notice, urgent?: boolean): void }
      api.notify({ sessionId: 'task-1', kind: 'turn-end', text: 'task finished', at: 1000, changeId: 'c-1' })
      api.notify({ sessionId: 'task-1', kind: 'approval', text: 'approval needed', at: 1000, requestId: approval.id })
      await h.service.flushNotices()
      h.closeTurn('dot-1', 'aborted')
      await h.service.onDotIdle('dot-1')
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)

      await h.service.say('continue')
      expect(h.said).toHaveLength(1)
      expect(h.said[0]!.batch?.refs).toEqual([])
      expect(h.said[0]!.carriedNotices).toContain('task finished')
      expect(h.said[0]!.carriedNotices).toContain('approval needed')
      h.closeTurn('dot-1', 'completed')
      await h.service.onDotIdle('dot-1')
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(1)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('carries a pending batch into the next segment instead of leaking it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-rollover-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      await h.service.submitInbox(inboxEvent())
      await h.service.flushNotices()
      expect(h.relayed[0]!.target).toBe('dot-1')
      h.setContext({ live: true, compactions: 0, contextWindow: 128_000, usedTokens: 80_000, rolloverAt: 70_000 })

      await h.service.onDotIdle('dot-1')
      expect(h.store.dotSessionId).toBe('dot-2')
      expect(h.inbox.list()[0]!.status).toBe('pending')
      await h.service.flushNotices()
      expect(h.relayed).toHaveLength(2)
      expect(h.relayed[1]!.target).toBe('dot-2')
      h.closeTurn('dot-2', 'completed')
      await h.service.onDotIdle('dot-2')
      expect(h.inbox.list()[0]!.status).toBe('delivered')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('applies the same read rule to notices carried by a reminder', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-remind-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      await h.service.submitInbox(inboxEvent())
      await (h.service as unknown as { remind(text: string, entries: readonly never[]): Promise<void> }).remind('[reminder] check inbox', [])
      expect(h.relayed).toHaveLength(1)
      expect(h.relayed[0]!.batch?.id).toMatch(/^notice-batch-/)
      expect(h.inbox.list()[0]!.status).toBe('pending')
      h.closeTurn('dot-1', 'completed')
      await h.service.onDotIdle('dot-1')
      expect(h.inbox.list()[0]!.status).toBe('delivered')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('applies the same read rule to notices carried by a human say', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-read-say-'))
    const domain = memoryDomain()
    const events = new Map<string, RawEvent[]>()
    const h = harness(domain, home, events)
    try {
      await h.store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
      await h.service.ensureDot()
      await h.service.submitInbox(inboxEvent())
      await h.service.say('please look')
      expect(h.said).toHaveLength(1)
      expect(h.said[0]!.carriedNotices).toContain('External events:')
      expect(h.relayed).toEqual([])
      expect(h.inbox.list()[0]!.status).toBe('pending')
      h.closeTurn('dot-1', 'completed')
      await h.service.onDotIdle('dot-1')
      expect(h.inbox.list()[0]!.status).toBe('delivered')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})
