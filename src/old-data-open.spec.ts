/**
 * A pre-cleanup data directory must still open: read schemas strip keys they
 * no longer declare, the removed `tickets` table is never read, and proposals
 * naming a retired field are dropped on load. Nothing is migrated or written
 * back; retired data is simply invisible to the current code.
 */
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { openCompatibleDomain } from '@klarkxy/dsh-plugin-kit/domain'
import { STATE_KEY, dotDomain, parseWatchdogStoredEntry } from './storage.ts'
import { DotStore, MAX_STORED_CARDS } from './store.ts'
import { COGNITION_HISTORY_MAX } from './contracts.ts'
import { MAX_PAST_SEGMENTS } from './segments.ts'
import type { DotCardRecord } from './card-state.ts'
import { GithubPollCursorStore } from './github-poll/cursor-store.ts'

describe('old data directory', () => {
  it('opens a 0.3.0-shaped home with retired fields and a tickets table', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dot-old-open-'))
    const backend = new JsonStorageBackend(root)
    const facility = new DomainFacility({
      storage: { backend: { get: (name: string) => {
        if (name !== 'json') throw new Error('unexpected backend')
        return backend
      } } }, logger: { error() {}, warn() {} }, emit() {},
    } as never, { backend: 'json' })
    const oldDocument = {
      unit: { name: 'klarkxy_dsh_dot', version: 5 },
      global: null,
      tables: {
        state: {
          [STATE_KEY]: {
            ticketSequence: 9,
            ticketsMigrated: true,
            memory: 'free-form notes of the old model',
            memoryUndo: 'older notes',
            knowledgeMigrated: true,
            dotSessionId: 'dot-1',
            agreements: '- keep this',
            segment: {
              sessionId: 'dot-1',
              startedAt: 1,
              persona: 'persona text',
              memory: 'pre-split notes',
              memorySeen: 'pre-split notes',
              openCard: 'card-7',
              agreements: '- keep this',
            },
          },
        },
        tasks: {
          's-1': {
            sessionId: 's-1',
            ticketId: 'ticket-3',
            role: 'worker',
            origin: 'watched',
            title: 'Old task',
            goal: 'goal',
            cwd: 'H:\\shared',
            status: 'idle',
            unseenTurns: 0,
          },
        },
        proposals: {
          'prop-old': { id: 'prop-old', field: 'policy', before: null, after: 'x', reason: 'written before the cleanup', createdAt: 1 },
          'prop-gone': { id: 'prop-gone', field: 'memory', before: null, after: 'x', reason: 'old name of agreements', createdAt: 2 },
          'prop-ok': { id: 'prop-ok', field: 'model', before: null, after: { provider: 'p', model: 'm' }, reason: 'still a field', createdAt: 3 },
        },
        tickets: {
          'ticket-3': { title: 'retired row the current domain never reads', status: 'done' },
        },
      },
    }
    await writeFile(join(root, 'klarkxy_dsh_dot.json'), JSON.stringify(oldDocument), 'utf8')
    try {
      const domain = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store = new DotStore(domain)
      // Retired keys are stripped on read; current data survives untouched.
      const stateRow = domain.table('state').get(STATE_KEY) as Record<string, unknown>
      expect(stateRow.dotSessionId).toBe('dot-1')
      expect(stateRow.agreements).toBe('- keep this')
      for (const key of ['ticketSequence', 'ticketsMigrated', 'memory', 'memoryUndo', 'knowledgeMigrated']) {
        expect(key in stateRow, key).toBe(false)
      }
      const segmentRow = stateRow.segment as Record<string, unknown>
      for (const key of ['memory', 'memorySeen', 'openCard']) expect(key in segmentRow, key).toBe(false)
      expect(store.agreementEntries.map(entry => entry.text)).toEqual(['keep this'])
      // The task ledger opens; the oldest rows still default their timestamps.
      const task = store.task('s-1')!
      expect(task.status).toBe('idle')
      expect(task.createdAt).toBe(0)
      expect('ticketId' in task).toBe(false)
      expect('role' in task).toBe(false)
      // Proposals for retired fields never reach the human.
      expect(store.proposals.map(proposal => proposal.id)).toEqual(['prop-ok'])
      await domain.close()
    } finally {
      await facility.closeAll()
      await backend.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('opens a v9 directory holding a links row, then writes and rereads a recipe proposal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dot-v9-open-'))
    const backend = new JsonStorageBackend(root)
    const facility = new DomainFacility({
      storage: { backend: { get: (name: string) => {
        if (name !== 'json') throw new Error('unexpected backend')
        return backend
      } } }, logger: { error() {}, warn() {} }, emit() {},
    } as never, { backend: 'json' })
    const v9Document = {
      unit: { name: 'klarkxy_dsh_dot', version: 9 },
      global: null,
      tables: {
        state: { [STATE_KEY]: { dotSessionId: 'dot-1' } },
        links: {
          'lnk-1': { id: 'lnk-1', changeId: 'chg-1', repo: 'org/repo', number: 7, origin: 'auto', state: 'open', addedAt: 1 },
        },
        recipes: {
          'rcp-1': {
            id: 'rcp-1', name: 'weekly', revision: 1, goal: 'weekly report', requirements: [],
            requirementsFromGoal: true, history: [], outcomes: [], createdAt: 1, updatedAt: 1,
          },
        },
      },
    }
    await writeFile(join(root, 'klarkxy_dsh_dot.json'), JSON.stringify(v9Document), 'utf8')
    try {
      const domain = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store = new DotStore(domain)
      expect(store.link('lnk-1')).toMatchObject({ changeId: 'chg-1', repo: 'org/repo', number: 7 })
      await store.putProposal({
        id: 'rpp-1', source: 'detector',
        target: { kind: 'recipe', recipeId: 'rcp-1', baseRevision: 1, action: 'restore', regression: 'acceptance' },
        before: null, after: { targetRevision: 1 },
        reason: 'rev 1: 1/4 accepted; rev 2 better', status: 'pending', createdAt: 2,
      })
      await domain.close()
      // Reopen over the same directory: both tables read back under v10.
      const again = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store2 = new DotStore(again)
      expect(store2.link('lnk-1')).toMatchObject({ repo: 'org/repo', number: 7 })
      expect(store2.proposal('rpp-1')).toMatchObject({ target: { recipeId: 'rcp-1', regression: 'acceptance' }, status: 'pending' })
      await again.close()
    } finally {
      await facility.closeAll()
      await backend.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('opens a v10 directory cleanly under v11 and persists github_poll KV records', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dot-v10-open-'))
    const backend = new JsonStorageBackend(root)
    const facility = new DomainFacility({
      storage: { backend: { get: (name: string) => {
        if (name !== 'json') throw new Error('unexpected backend')
        return backend
      } } }, logger: { error() {}, warn() {} }, emit() {},
    } as never, { backend: 'json' })
    const v10Document = {
      unit: { name: 'klarkxy_dsh_dot', version: 10 },
      global: null,
      tables: {
        state: { [STATE_KEY]: { dotSessionId: 'dot-1' } },
      },
    }
    await writeFile(join(root, 'klarkxy_dsh_dot.json'), JSON.stringify(v10Document), 'utf8')
    try {
      const domain = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store = new DotStore(domain)
      const pollTable = store.githubPollTable()
      expect(pollTable).toBeDefined()
      const cursorStore = new GithubPollCursorStore(pollTable)
      await cursorStore.recordDelivery('Acme/Widgets', 'poll', 1234)
      await domain.close()

      const again = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store2 = new DotStore(again)
      const cursorStore2 = new GithubPollCursorStore(store2.githubPollTable())
      expect(cursorStore2.getRepoState('acme/widgets')).toMatchObject({ kind: 'repo', repo: 'acme/widgets', lastDeliveredAt: 1234, lastMode: 'poll' })
      await again.close()
    } finally {
      await facility.closeAll()
      await backend.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('opens a v11 directory cleanly under v12 and persists watchdog KV records', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dot-v11-open-'))
    const backend = new JsonStorageBackend(root)
    const facility = new DomainFacility({
      storage: { backend: { get: (name: string) => {
        if (name !== 'json') throw new Error('unexpected backend')
        return backend
      } } }, logger: { error() {}, warn() {} }, emit() {},
    } as never, { backend: 'json' })
    const v11Document = {
      unit: { name: 'klarkxy_dsh_dot', version: 11 },
      global: null,
      tables: {
        state: { [STATE_KEY]: { dotSessionId: 'dot-1' } },
      },
    }
    await writeFile(join(root, 'klarkxy_dsh_dot.json'), JSON.stringify(v11Document), 'utf8')
    try {
      const domain = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store = new DotStore(domain)
      const wdTable = store.watchdogTable()
      expect(wdTable).toBeDefined()
      await wdTable!.put('meta', { kind: 'meta', watchdogStops: 3 })
      await domain.close()

      const again = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store2 = new DotStore(again)
      expect(store2.watchdogTable()!.get('meta')).toEqual({ kind: 'meta', watchdogStops: 3 })
      expect(parseWatchdogStoredEntry(store2.watchdogTable()!.get('meta'))).toEqual({ kind: 'meta', watchdogStops: 3 })
      await again.close()
    } finally {
      await facility.closeAll()
      await backend.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('opens a v12 state row under v13, splits its large fields, and rereads them from the new tables', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dot-v12-open-'))
    const backend = new JsonStorageBackend(root)
    const facility = new DomainFacility({
      storage: { backend: { get: (name: string) => {
        if (name !== 'json') throw new Error('unexpected backend')
        return backend
      } } }, logger: { error() {}, warn() {} }, emit() {},
    } as never, { backend: 'json' })
    const cardOne = {
      id: 'dot-card-1', number: 1, sessionId: 'dot-old', callId: 'call-1', title: 'First card',
      view: { type: 'confirm', id: 'ok' }, expired: true,
    }
    const cardTwo = {
      id: 'dot-card-2', number: 2, sessionId: 'dot-live', callId: 'call-2', title: 'Second card',
      view: { type: 'options', id: 'choice', options: [{ label: 'A' }] }, expired: false,
    }
    const cognitionLive = [{ id: 'c3', text: 'live understanding', createdAt: 3, updatedAt: 3, seenAt: 3 }]
    const cognitionOld = [{ id: 'c2', text: 'older understanding', createdAt: 2, updatedAt: 2, seenAt: 2 }]
    const v12Document = {
      unit: { name: 'klarkxy_dsh_dot', version: 12 },
      global: null,
      tables: {
        state: { [STATE_KEY]: {
          dotSessionId: 'dot-live',
          cardSequence: 2,
          knowledgeIdSeq: { a: 0, c: 3 },
          segment: { sessionId: 'dot-live', startedAt: 30, persona: 'persona' },
          cards: [cardOne, cardTwo],
          pastSegments: [{ sessionId: 'dot-old', startedAt: 10, endedAt: 20, reason: 'manual' }],
          cognitionEntries: cognitionLive,
          cognitionEntryHistory: [{ at: 25, entries: cognitionOld }],
        } },
      },
    }
    await writeFile(join(root, 'klarkxy_dsh_dot.json'), JSON.stringify(v12Document), 'utf8')
    try {
      const domain = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store = new DotStore(domain)
      expect(store.cards.map(row => row.id)).toEqual(['dot-card-1', 'dot-card-2'])
      expect(store.pastSegments).toEqual([{ sessionId: 'dot-old', startedAt: 10, endedAt: 20, reason: 'manual' }])
      expect(store.cognitionEntries).toEqual(cognitionLive)
      expect(store.cognitionEntryHistory).toEqual([{ at: 25, entries: cognitionOld }])

      await store.flush()
      const stripped = domain.table('state').get(STATE_KEY) as Record<string, unknown>
      for (const key of ['cards', 'pastSegments', 'cognitionEntries', 'cognitionEntryHistory']) {
        expect(key in stripped, key).toBe(false)
      }
      await domain.close()

      const again = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store2 = new DotStore(again)
      expect(store2.cards.map(row => row.id)).toEqual(['dot-card-1', 'dot-card-2'])
      expect(store2.pastSegments).toEqual([{ sessionId: 'dot-old', startedAt: 10, endedAt: 20, reason: 'manual' }])
      expect(store2.cognitionEntries).toEqual(cognitionLive)
      expect(store2.cognitionEntryHistory).toEqual([{ at: 25, entries: cognitionOld }])
      expect(again.table('cards').get('dot-card-2')).toMatchObject({ title: 'Second card' })
      expect(again.table('cognition').get(STATE_KEY)).toEqual({ entries: cognitionLive })
      await again.close()
    } finally {
      await facility.closeAll()
      await backend.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('opens v13 legacy proposal rows under v14, migrates them, and stays stable on reopen', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dot-v13-proposals-'))
    const backend = new JsonStorageBackend(root)
    const facility = new DomainFacility({
      storage: { backend: { get: (name: string) => {
        if (name !== 'json') throw new Error('unexpected backend')
        return backend
      } } }, logger: { error() {}, warn() {} }, emit() {},
    } as never, { backend: 'json' })
    const v13Document = {
      unit: { name: 'klarkxy_dsh_dot', version: 13 },
      global: null,
      tables: {
        state: { [STATE_KEY]: { dotSessionId: 'dot-1' } },
        proposals: {
          'set-legacy': { id: 'set-legacy', field: 'scope', before: 'tracked', after: 'all', reason: 'watch more', createdAt: 1 },
        },
        recipe_proposals: {
          'rpp-pending': { id: 'rpp-pending', recipeId: 'rcp-1', baseRevision: 2, kind: 'revise', patch: { goal: 'better' }, reason: 'improve', origin: 'reflection', status: 'pending', createdAt: 2 },
          'rpp-dismissed': { id: 'rpp-dismissed', recipeId: 'rcp-1', baseRevision: 1, kind: 'restore', targetRevision: 1, reason: 'old', origin: 'reflection', status: 'dismissed', createdAt: 3, decidedAt: 4 },
          'rpp-detector': { id: 'rpp-detector', recipeId: 'rcp-2', baseRevision: 4, kind: 'restore', targetRevision: 3, reason: 'regressed', origin: 'detector', regression: 'acceptance', status: 'pending', createdAt: 5 },
        },
      },
    }
    await writeFile(join(root, 'klarkxy_dsh_dot.json'), JSON.stringify(v13Document), 'utf8')
    try {
      expect(dotDomain.version).toBe(14)
      const domain = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store = new DotStore(domain)
      expect(store.proposal('set-legacy')).toMatchObject({ source: 'dot', target: { kind: 'setting', field: 'scope' }, status: 'pending' })
      expect(store.proposal('rpp-pending')).toMatchObject({ source: 'reflection', target: { kind: 'recipe', action: 'revise' }, after: { goal: 'better' }, status: 'pending' })
      expect(store.proposal('rpp-dismissed')).toMatchObject({ status: 'declined', decidedAt: 4, after: { targetRevision: 1 } })
      expect(store.proposal('rpp-detector')).toMatchObject({ source: 'detector', target: { regression: 'acceptance' } })
      await store.flush()
      expect([...domain.table('recipe_proposals').entries()]).toEqual([])
      expect(domain.table('proposals').get('set-legacy')).toMatchObject({ target: { kind: 'setting', field: 'scope' } })
      expect(domain.table('proposals').get('rpp-pending')).toMatchObject({ target: { kind: 'recipe', action: 'revise' } })
      await domain.close()

      const again = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const reopened = new DotStore(again)
      expect(reopened.proposals.map(row => row.id)).toEqual(store.proposals.map(row => row.id))
      expect([...again.table('recipe_proposals').entries()]).toEqual([])
      await again.close()
    } finally {
      await facility.closeAll()
      await backend.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('applies decided-proposal retention while opening v13 legacy recipe rows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dot-v13-proposal-retention-'))
    const backend = new JsonStorageBackend(root)
    const facility = new DomainFacility({
      storage: { backend: { get: (name: string) => {
        if (name !== 'json') throw new Error('unexpected backend')
        return backend
      } } }, logger: { error() {}, warn() {} }, emit() {},
    } as never, { backend: 'json' })
    const recipeProposals: Record<string, unknown> = {}
    for (let n = 1; n <= 55; n += 1) {
      recipeProposals[`rpp-old-${n}`] = {
        id: `rpp-old-${n}`, recipeId: 'rcp-1', baseRevision: 1, kind: 'restore', targetRevision: 1,
        reason: `old ${n}`, origin: 'reflection', status: 'dismissed', createdAt: n, decidedAt: n,
      }
    }
    recipeProposals['rpp-pending'] = {
      id: 'rpp-pending', recipeId: 'rcp-1', baseRevision: 1, kind: 'restore', targetRevision: 1,
      reason: 'pending', origin: 'reflection', status: 'pending', createdAt: 100,
    }
    await writeFile(join(root, 'klarkxy_dsh_dot.json'), JSON.stringify({
      unit: { name: 'klarkxy_dsh_dot', version: 13 },
      global: null,
      tables: { state: { [STATE_KEY]: { dotSessionId: 'dot-1' } }, recipe_proposals: recipeProposals },
    }), 'utf8')
    try {
      const domain = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store = new DotStore(domain)
      await store.flush()
      expect(store.proposals.filter(row => row.status === 'pending')).toHaveLength(1)
      expect(store.proposals.filter(row => row.status !== 'pending')).toHaveLength(50)
      expect(store.proposal('rpp-old-1')).toBeUndefined()
      expect(store.proposal('rpp-old-5')).toBeUndefined()
      expect(store.proposal('rpp-old-6')).toMatchObject({ status: 'declined' })
      expect(store.proposal('rpp-old-55')).toMatchObject({ status: 'declined' })
      expect([...domain.table('recipe_proposals').entries()]).toEqual([])
      expect([...domain.table('proposals').entries()]).toHaveLength(51)
      expect(domain.table('proposals').get('rpp-old-1')).toBeUndefined()
      expect(domain.table('proposals').get('rpp-pending')).toMatchObject({ status: 'pending' })
      await domain.close()

      const again = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const reopened = new DotStore(again)
      expect(reopened.proposals).toHaveLength(51)
      expect([...again.table('recipe_proposals').entries()]).toEqual([])
      await again.close()
    } finally {
      await facility.closeAll()
      await backend.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps the per-record state document small after ordinary writes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dot-split-write-size-'))
    const backend = new JsonStorageBackend(root)
    const facility = new DomainFacility({
      storage: { backend: { get: (name: string) => {
        if (name !== 'json') throw new Error('unexpected backend')
        return backend
      } } }, logger: { error() {}, warn() {} }, emit() {},
    } as never, { backend: 'json' })
    const splitCard = (number: number): DotCardRecord => ({
      id: `dot-card-${number}`,
      number,
      sessionId: `s${MAX_PAST_SEGMENTS}`,
      callId: `call-${number}`,
      title: `Card ${number} ${'x'.repeat(1100)}`,
      view: { type: 'options' as const, id: 'choice', options: [{ label: 'A' }] },
      expired: false,
    })
    try {
      const domain = await openCompatibleDomain(spec => facility.open(spec), dotDomain)
      const store = new DotStore(domain)
      await store.beginSegment({ sessionId: 's0', startedAt: 0, persona: 'p' })
      for (let index = 1; index <= MAX_PAST_SEGMENTS; index++) {
        await store.beginSegment({ sessionId: `s${index}`, startedAt: index, persona: 'p' })
      }
      for (let number = 1; number <= MAX_STORED_CARDS; number++) await store.addCard(splitCard(number))
      for (let index = 1; index <= COGNITION_HISTORY_MAX; index++) {
        await store.setCognitionEntries([{ id: `c${index}`, text: `cognition version ${index}`, createdAt: index, updatedAt: index, seenAt: index }], index * 10)
      }
      await store.flush()

      await store.noteConversation(123456)
      await store.flush()

      const unitDir = join(root, 'klarkxy_dsh_dot')
      const stateSize = (await stat(join(unitDir, 'state', 'current.json'))).size
      let splitSize = 0
      for (const table of ['cards', 'past_segments', 'cognition', 'cognition_history']) {
        const dir = join(unitDir, table)
        for (const file of await readdir(dir)) {
          if (file.endsWith('.json')) splitSize += (await stat(join(dir, file))).size
        }
      }
      expect(stateSize).toBeLessThan(8 * 1024)
      expect(splitSize).toBeGreaterThan(100 * 1024)
      await domain.close()
    } finally {
      await facility.closeAll()
      await backend.close()
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})
