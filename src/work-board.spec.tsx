import { act } from 'react'
import { Simulate } from 'react-dom/test-utils'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from './contracts.ts'
import { DotService } from './service.ts'
import { DotStore } from './store.ts'
import { boardCss } from './board.tsx'
import { WorkBoard, WorkBoardPanel } from './work-board.tsx'
import type { WorkBoardItem, WorkReadRequest } from './work-board.ts'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://local.test' })
vi.stubGlobal('window', dom.window)
vi.stubGlobal('document', dom.window.document)
vi.stubGlobal('navigator', dom.window.navigator)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let createRoot: typeof import('react-dom/client').createRoot
beforeAll(async () => { createRoot = (await import('react-dom/client')).createRoot })
afterEach(() => { document.body.innerHTML = '<div id="root"></div>' })

const item: WorkBoardItem = {
  id: 'c-1', title: 'Ship', priority: 2, revision: 4, inputRef: 'in-4', control: 'open', status: 'review',
  runs: [{ id: 'run-2', kind: 'review', phase: 'settling', cwd: 'H:/repo' }],
  blockers: ['run-2'],
  verification: { id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4 },
  oversight: { requested: true, inputRef: 'in-4', inputRevision: 4 },
  humanAction: { action: 'accept', expectedInputRef: 'in-4', expectedInputRevision: 4, expectedVerificationId: 'v-3', expectedSubjectKey: 'subject-key-long' },
}

const click = (text: string) => act(async () => {
  const button = [...document.querySelectorAll('button')].find(node => node.textContent === text)
  button?.click()
})

const buttonIncluding = (text: string) => [...document.querySelectorAll('button')].find(node => (node.textContent ?? '').includes(text))

/** Open every card's details the way a click does; sources are read only after that. */
async function openDetails() {
  await act(async () => {
    for (const node of document.querySelectorAll<HTMLDetailsElement>('details.dsh-dot-work-facts')) {
      if (node.open) continue
      node.open = true
      node.dispatchEvent(new dom.window.Event('toggle'))
    }
    await Promise.resolve(); await Promise.resolve()
  })
}

const longBody = (head: string, tail: string, size = 80_000) => `${head}${'a'.repeat(size)}${tail}`

describe('WorkBoard', () => {
  it('keeps only the groups of the drawer filter', async () => {
    const running: WorkBoardItem = { ...item, id: 'c-2', title: 'Still going', status: 'running', humanAction: undefined }
    const root = createRoot(document.getElementById('root')!)
    const sections = () => [...document.querySelectorAll('section[aria-label]')].map(node => node.getAttribute('aria-label'))
    const props = { locale: 'en' as const, items: [item, running], pending: [], onAccept: vi.fn(), onReject: vi.fn(), onAnswer: vi.fn(), onResume: vi.fn() }
    await act(async () => root.render(<WorkBoard {...props} filter="waiting" />))
    expect(sections()).toEqual(['Needs you'])
    await act(async () => root.render(<WorkBoard {...props} filter="active" />))
    expect(sections()).toEqual(['In progress'])
    await act(async () => root.render(<WorkBoard {...props} />))
    expect(sections()).toEqual(['Needs you', 'In progress'])
    await act(async () => root.unmount())
  })

  it('labels the dispatch message status, hides it once accepted, and asks twice before releasing', async () => {
    vi.useFakeTimers()
    try {
      const onForceRelease = vi.fn()
      const cancelled: WorkBoardItem = {
        ...item, id: 'c-9', title: 'Gone', status: 'cancelled', blockers: ['run-9'], verification: undefined, oversight: undefined, humanAction: undefined,
        runs: [{ id: 'run-9', kind: 'work', phase: 'stopped', cwd: 'H:/repo', deliveries: [{ id: 'd-1', kind: 'dispatch', status: 'unknown', contentRef: 'r-1' }] }],
      }
      const root = createRoot(document.getElementById('root')!)
      await act(async () => root.render(
        <WorkBoard locale="en" items={[cancelled]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onForceRelease={onForceRelease} />,
      ))
      await click('Finished · 1')
      expect(document.body.textContent).toContain('Dispatch: unknown')
      expect(document.body.textContent).not.toContain('Delivery Unknown')
      await click('Release lock')
      expect(onForceRelease).not.toHaveBeenCalled()
      expect(buttonIncluding('Confirm release')).toBeTruthy()
      await act(async () => { vi.advanceTimersByTime(6_000) })
      expect(buttonIncluding('Confirm release')).toBeUndefined()
      await click('Release lock')
      await click('Confirm release')
      expect(onForceRelease).toHaveBeenCalledWith({ id: 'c-9' })

      const delivered: WorkBoardItem = {
        ...cancelled, id: 'c-10', blockers: [],
        runs: [{ id: 'run-10', kind: 'work', phase: 'completed', cwd: 'H:/repo', deliveries: [{ id: 'd-2', kind: 'dispatch', status: 'accepted', contentRef: 'r-2' }] }],
      }
      await act(async () => root.render(
        <WorkBoard locale="en" items={[delivered]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onForceRelease={onForceRelease} />,
      ))
      await click('Finished · 1')
      expect(document.body.textContent).not.toContain('Dispatch:')
      await act(async () => root.unmount())
    } finally {
      vi.useRealTimers()
    }
  })


  it('sends the versions on the projection and does not claim a withdrawn look succeeded', async () => {
    const onAccept = vi.fn()
    const onAnswer = vi.fn()
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(
      <WorkBoard locale="en" items={[item]} pending={[]} notice="The look request was withdrawn or is gone. No decision was recorded." onAccept={onAccept} onReject={vi.fn()} onAnswer={onAnswer} onResume={vi.fn()} />,
    ))
    expect(document.body.textContent).toContain('Version 4')
    await act(async () => { document.querySelector<HTMLDetailsElement>('details.dsh-dot-work-facts')!.open = true })
    expect(document.body.textContent).toContain('v-3')
    expect(document.body.textContent).toContain('Acceptable')
    expect(document.body.textContent).toContain('No decision was recorded')
    expect(document.body.textContent).not.toContain('Looks good')
    await click('Accept')
    expect(onAccept).toHaveBeenCalledWith({
      id: 'c-1', verificationId: 'v-3', expectedInputRef: 'in-4', expectedInputRevision: 4, expectedSubjectKey: 'subject-key-long',
    })
    expect(onAnswer).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })

  it('renders the parent board.work as it is: a background update with an unchanged pending set redraws the card', async () => {
    const running = {
      ...item, title: 'Version 1', revision: 1, status: 'running' as const,
      runs: [{ id: 'run-1', kind: 'work', phase: 'active', cwd: 'H:/repo' }],
      blockers: ['run-1'], verification: undefined, oversight: undefined, humanAction: undefined,
    }
    const finishing = { ...running, title: 'Version 2', revision: 2, runs: [{ id: 'run-1', kind: 'work', phase: 'settling', cwd: 'H:/repo' }] }
    const done = { ...finishing, title: 'Version 3', revision: 3, status: 'done' as const, blockers: [] }
    const api = { workAccept: async () => {}, workReject: async () => {}, workAnswer: async () => {}, workResume: async () => {} }
    const pending = [{ id: 'p-2', kind: 'approval' }]
    const onChanged = vi.fn()
    const draw = (items: readonly WorkBoardItem[]) => root.render(<WorkBoardPanel locale="en" api={api} items={items} pending={pending} onChanged={onChanged} />)
    const root = createRoot(document.getElementById('root')!)
    await act(async () => draw([running]))
    expect(document.body.textContent).toContain('Version 1')
    await act(async () => draw([finishing]))
    expect(document.body.textContent).toContain('Version 2')
    expect(document.body.textContent).not.toContain('Version 1')
    await act(async () => draw([done]))
    expect(document.body.textContent).not.toContain('Version 2')
    await act(async () => { buttonIncluding('Finished · 1')!.click() })
    expect(document.body.textContent).toContain('Version 3')
    await act(async () => root.unmount())
  })

  it('asks the parent to refresh after an action, also when it is refused', async () => {
    const onChanged = vi.fn()
    let refuse = false
    const api = {
      workAccept: async () => { if (refuse) throw new Error('stale version') },
      workReject: async () => {}, workAnswer: async () => {}, workResume: async () => {},
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WorkBoardPanel locale="en" api={api} items={[item]} pending={[]} onChanged={onChanged} />))
    await click('Accept')
    expect(onChanged).toHaveBeenCalledTimes(1)
    refuse = true
    await click('Accept')
    expect(onChanged).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('refused')
    await act(async () => root.unmount())
  })
  it('shows scope, delivery and evidence in Chinese without painting a refusal as done', async () => {
    const detailed: WorkBoardItem = {
      ...item, status: 'running', title: 'Ship', summary: 'land the fix',
      runs: [{
        id: 'run-1', kind: 'work', phase: 'active', cwd: 'H:/repo',
        writeScope: { kind: 'paths', paths: [{ path: 'src/a.ts', type: 'file' }] },
        deliveries: [{ id: 'del-1', kind: 'initial', status: 'unknown', contentRef: 'write result.txt', evidence: 'not confirmed' }],
      }],
      verification: {
        id: 'v-3', verdict: 'unverified', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        checks: [{ requirementRef: 'goal', verdict: 'fail', evidenceRefs: ['log-1'], note: 'build failed' }],
        changes: [{ path: 'src/a.ts', kind: 'modified' }],
      },
      humanAction: undefined,
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(
      <WorkBoard locale="zh" items={[detailed]} pending={[]} notice="这是旧版本，已拒绝。请看刷新后的工作。" onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} />,
    ))
    const text = document.body.textContent ?? ''
    expect(text).toContain('执行中')
    expect(text).toContain('执行')
    expect(text).toContain('进行中')
    expect(text).toContain('src/a.ts')
    expect(text).toContain('修改')
    expect(text).not.toContain('modified')
    expect(text).toContain('write result.txt')
    expect(text).toContain('未知')
    expect(text).toContain('log-1')
    expect(text).toContain('build failed')
    expect(text).toContain('未通过')
    expect(text).toContain('未验证')
    expect(text).not.toContain('已完成')
    expect(text).toContain('已拒绝')
    await act(async () => root.unmount())
  })

  it('shows a uniquely marked evidence body from the service and a failure for a missing read', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-evidence-home-'))
    const project = mkdtempSync(join(tmpdir(), 'dot-evidence-proj-'))
    const store = new DotStore(undefined)
    void store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
    const service = new DotService({
      host: { isRunning: () => false, listSessions: async () => [], readEvents: async () => [], listModels: async () => ({ fallback: { provider: 'p', model: 'ok' }, models: [] }), listPresets: async () => ({ fallback: 'standard', presets: [] }) } as never,
      store, homeDir: home, notes: { path: '/dot/memory.md', text: '', cognition: '', read: async () => '', readCognition: async () => '' },
      approvalGraceMs: 0,
      timer: { set: (cb, ms) => setTimeout(cb, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>), now: () => Date.now() },
      now: () => 1000,
    })
    const marker = 'FINAL_C_EVIDENCE_BODY_7C: npm check exit=0, both A and B verified'
    try {
      const change = await service.createWorkChange({ title: 'Ship', cwd: project, goal: 'land it', requirements: [{ requirementRef: 'r1', text: 'edits', required: true }], at: 1 })
      const current = store.work.change(change.id)!
      mkdirSync(join(home, 'artifacts', 'evidence'), { recursive: true })
      writeFileSync(join(home, 'artifacts', 'evidence', 'run-1.md'), marker)
      const recorded = await service.recordWorkVerification(change.id, [
        { requirementRef: 'r1', applicability: 'applicable', verdict: 'pass', evidenceRefs: ['run:run-1'], note: marker },
      ], [], { inputRef: current.currentInputRef, inputRevision: current.currentRevision })
      if (!('id' in recorded)) throw new Error(recorded.message)
      const view = service.workBoard(change.id)
      if (!view) throw new Error('missing projection')
      const read = (request: WorkReadRequest) => {
        const result = service.readWorkSource(request.id, request.kind, request.ref, {
          verificationId: request.verificationId, inputRef: request.inputRef, inputRevision: request.inputRevision,
        })
        if (!result.ok) throw new Error(result.message)
        return Promise.resolve({ source: result.source, body: result.body })
      }
      const root = createRoot(document.getElementById('root')!)
      await act(async () => { root.render(<WorkBoard locale="zh" items={[view]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={read} />); await Promise.resolve(); await Promise.resolve() })
      await openDetails()
      const text = document.body.textContent ?? ''
      expect(document.querySelectorAll('a[data-evidence-ref]')).toHaveLength(1)
      expect(text).toContain(marker)
      expect(service.readWorkSource(change.id, 'evidence', 'run:run-9', {
        verificationId: view.verification?.id ?? '', inputRef: view.verification?.inputRef ?? '', inputRevision: view.verification?.inputRevision ?? 0,
      })).toMatchObject({ ok: false, code: 'stale' })
      await act(async () => root.unmount())
      const failed = createRoot(document.getElementById('root')!)
      await act(async () => {
        failed.render(<WorkBoard locale="zh" items={[view]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={() => Promise.reject(new Error('run report run-1 is missing'))} />)
        await Promise.resolve()
        await Promise.resolve()
      })
      await openDetails()
      expect(document.body.textContent).toContain('证据不存在或内容为空')
      expect(document.body.textContent).not.toContain('已完成')
      expect(document.querySelector('[data-evidence-body]')).toBeNull()
      await act(async () => failed.unmount())
    } finally {
      rmSync(project, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('hides the previous body when the verification changes and does not apply a late response', async () => {
    const checks = [{ requirementRef: 'r1', verdict: 'pass', evidenceRefs: ['log-1'] }]
    const changes = [{ path: 'a.ts', kind: 'modified' }]
    const first: WorkBoardItem = {
      ...item, revision: 1, inputRef: 'in-1', title: 'Version 1',
      verification: { id: 'v-old', verdict: 'accept', subjectKey: 'subject-old', inputRef: 'in-1', inputRevision: 1, checks, changes },
    }
    const second: WorkBoardItem = {
      ...first, revision: 2, inputRef: 'in-2', title: 'Version 2',
      verification: { id: 'v-new', verdict: 'accept', subjectKey: 'subject-new', inputRef: 'in-2', inputRevision: 2, checks, changes },
    }
    const calls: string[] = []
    const late: Array<(value: { source: string; body: string }) => void> = []
    const onRead = (request: WorkReadRequest) => {
      calls.push(`${request.verificationId}:${request.kind}:${request.ref}`)
      if (request.verificationId === 'v-old') return new Promise<{ source: string; body: string }>(resolve => { late.push(resolve) })
      return Promise.resolve({ source: `${request.kind}:${request.ref}`, body: `NEW:${request.ref}` })
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="en" items={[first]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve() })
    await openDetails()
    expect(calls).toEqual(['v-old:evidence:log-1', 'v-old:change:a.ts'])
    await act(async () => {
      late.splice(0).forEach(resolve => resolve({ source: 'evidence:log-1', body: 'OLD_MARKED_BODY' }))
      await Promise.resolve()
    })
    expect(document.body.textContent).toContain('OLD_MARKED_BODY')
    const seen = calls.length
    await act(async () => { root.render(<WorkBoard locale="en" items={[second]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    await openDetails()
    expect(document.body.textContent).toContain('Version 2')
    expect(document.body.textContent).not.toContain('OLD_MARKED_BODY')
    expect(calls.length).toBeGreaterThan(seen)
    expect(calls).toContain('v-new:evidence:log-1')
    await act(async () => {
      late.splice(0).forEach(resolve => resolve({ source: 'evidence:log-1', body: 'OLD_MARKED_BODY' }))
      await Promise.resolve()
    })
    expect(document.body.textContent).not.toContain('OLD_MARKED_BODY')
    expect(document.body.textContent).toContain('NEW:log-1')
    await act(async () => root.unmount())
  })

  it('hides a loaded body as soon as only the change input moves on', async () => {
    const checks = [{ requirementRef: 'r1', verdict: 'pass', evidenceRefs: ['log-1'] }]
    const changes = [{ path: 'a.ts', kind: 'modified' }]
    const verification = { id: 'v-1', verdict: 'accept' as const, subjectKey: 'subject-old', inputRef: 'in-1', inputRevision: 1, checks, changes }
    const first: WorkBoardItem = { ...item, revision: 1, inputRef: 'in-1', title: 'Version 1', verification }
    const bumped: WorkBoardItem = { ...first, revision: 2, inputRef: 'in-2', title: 'Version 2' }
    let hang = false
    const onRead = () => {
      if (!hang) return Promise.resolve({ source: 'evidence:log-1', body: 'OLD_MARKED_BODY' })
      return new Promise<{ source: string; body: string }>(() => undefined)
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="en" items={[first]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    await openDetails()
    expect(document.body.textContent).toContain('OLD_MARKED_BODY')
    expect(document.querySelectorAll('[data-evidence-body],[data-diff-body]')).toHaveLength(2)
    hang = true
    await act(async () => { root.render(<WorkBoard locale="en" items={[bumped]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve() })
    await openDetails()
    expect(document.body.textContent).toContain('Version 2')
    expect(document.body.textContent).toContain('v-1')
    expect(document.body.textContent).not.toContain('OLD_MARKED_BODY')
    expect(document.querySelectorAll('[data-evidence-body],[data-diff-body]')).toHaveLength(0)
    await act(async () => root.unmount())
  })

  it('does not restore the old body when that read resolves after only the input moves on', async () => {
    const checks = [{ requirementRef: 'r1', verdict: 'pass', evidenceRefs: ['log-1'] }]
    const changes = [{ path: 'a.ts', kind: 'modified' }]
    const verification = { id: 'v-1', verdict: 'accept' as const, subjectKey: 'subject-old', inputRef: 'in-1', inputRevision: 1, checks, changes }
    const first: WorkBoardItem = { ...item, revision: 1, inputRef: 'in-1', title: 'Version 1', verification }
    const bumped: WorkBoardItem = { ...first, revision: 2, inputRef: 'in-2', title: 'Version 2' }
    const calls: number[] = []
    const early: Array<(value: { source: string; body: string }) => void> = []
    const onRead = () => {
      const wave = calls.length < 2 ? 0 : 1
      calls.push(wave)
      if (wave === 0) return new Promise<{ source: string; body: string }>(resolve => { early.push(resolve) })
      return new Promise<{ source: string; body: string }>(() => undefined)
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="en" items={[first]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve() })
    await openDetails()
    expect(calls).toEqual([0, 0])
    await act(async () => { root.render(<WorkBoard locale="en" items={[bumped]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve() })
    await openDetails()
    expect(document.body.textContent).toContain('Version 2')
    expect(document.querySelectorAll('[data-evidence-body],[data-diff-body]')).toHaveLength(0)
    expect(calls.filter(wave => wave === 1).length).toBeGreaterThan(0)
    await act(async () => {
      early.splice(0).forEach(resolve => resolve({ source: 'evidence:log-1', body: 'OLD_MARKED_BODY' }))
      await Promise.resolve()
    })
    expect(document.body.textContent).not.toContain('OLD_MARKED_BODY')
    expect(document.querySelectorAll('[data-evidence-body],[data-diff-body]')).toHaveLength(0)
    await act(async () => root.unmount())
  })

  it('shows a short preview when the backend truncates above 256KiB and the full tail after forceFull', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-evidence-full-'))
    const project = mkdtempSync(join(tmpdir(), 'dot-evidence-full-proj-'))
    const store = new DotStore(undefined)
    void store.setSettings({ ...DEFAULT_SETTINGS, reflection: false, idleCheckMinutes: 0 })
    const service = new DotService({
      host: { isRunning: () => false, listSessions: async () => [], readEvents: async () => [], listModels: async () => ({ fallback: { provider: 'p', model: 'ok' }, models: [] }), listPresets: async () => ({ fallback: 'standard', presets: [] }) } as never,
      store, homeDir: home, notes: { path: '/dot/memory.md', text: '', cognition: '', read: async () => '', readCognition: async () => '' },
      approvalGraceMs: 0,
      timer: { set: (cb, ms) => setTimeout(cb, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>), now: () => Date.now() },
      now: () => 1000,
    })
    const tail = 'TAIL_MARK_AFTER_256K'
    const body = `${'x'.repeat(262_145)}${tail}`
    try {
      const change = await service.createWorkChange({ title: 'Ship', cwd: project, goal: 'land it', requirements: [{ requirementRef: 'r1', text: 'edits', required: true }], at: 1 })
      const current = store.work.change(change.id)!
      mkdirSync(join(home, 'artifacts', 'evidence'), { recursive: true })
      writeFileSync(join(home, 'artifacts', 'evidence', 'run-1.md'), body)
      const recorded = await service.recordWorkVerification(change.id, [
        { requirementRef: 'r1', applicability: 'applicable', verdict: 'pass', evidenceRefs: ['run:run-1'], note: 'long report' },
      ], [], { inputRef: current.currentInputRef, inputRevision: current.currentRevision })
      if (!('id' in recorded)) throw new Error(recorded.message)
      const view = service.workBoard(change.id)
      if (!view) throw new Error('missing projection')
      const read = (request: WorkReadRequest) => {
        const result = service.readWorkSource(request.id, request.kind, request.ref, {
          verificationId: request.verificationId, inputRef: request.inputRef, inputRevision: request.inputRevision,
        }, { forceFull: request.forceFull === true })
        if (!result.ok) throw new Error(result.message)
        return Promise.resolve({ source: result.source, body: result.body, truncated: result.truncated, totalBytes: result.totalBytes })
      }
      const root = createRoot(document.getElementById('root')!)
      await act(async () => { root.render(<WorkBoard locale="en" items={[view]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={read} />); await Promise.resolve(); await Promise.resolve() })
      await openDetails()
      const preview = document.querySelector('[data-evidence-body="evidence:run:run-1"]')?.textContent ?? ''
      expect(preview).not.toContain(tail)
      expect(preview.length).toBeLessThan(70_000)
      expect(preview).toContain('[truncated]')
      await act(async () => { buttonIncluding('View full content')?.click(); await Promise.resolve(); await Promise.resolve() })
      const shown = document.querySelector('[data-evidence-body="evidence:run:run-1"]')?.textContent ?? ''
      expect(shown.endsWith(tail)).toBe(true)
      expect(buttonIncluding('View full content')).toBeUndefined()
      await act(async () => root.unmount())
    } finally {
      rmSync(project, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('does not mistake UTF-8 byte counts for a truncated short Chinese source', async () => {
    const body = '验收通过，证据完整。'
    const row: WorkBoardItem = {
      ...item,
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        checks: [{ requirementRef: 'r1', verdict: 'pass', evidenceRefs: ['log-1'] }],
      },
    }
    const onRead = async () => ({ source: 'evidence:log-1', body, truncated: false, totalBytes: Buffer.byteLength(body) })
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="zh" items={[row]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    await openDetails()
    expect(document.querySelector('[data-evidence-body="evidence:log-1"]')?.textContent).toBe(body)
    expect(buttonIncluding('查看全文')).toBeUndefined()
    await act(async () => root.unmount())
  })

  it('keeps a 64KiB preview when the server reports truncated false and expands the unmarked full body', async () => {
    const tail = 'END_MARK_64'
    const body = longBody('HEAD64_', tail)
    const checks = [{ requirementRef: 'r1', verdict: 'pass', evidenceRefs: ['log-1'] }]
    const row: WorkBoardItem = {
      ...item,
      verification: { id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4, checks },
    }
    const calls: boolean[] = []
    const onRead = (request: WorkReadRequest) => {
      calls.push(request.forceFull === true)
      if (request.forceFull === true) return Promise.resolve({ source: 'evidence:log-1', body })
      return Promise.resolve({ source: 'evidence:log-1', body, truncated: false, totalBytes: body.length })
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="en" items={[row]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    await openDetails()
    const preview = document.querySelector('[data-evidence-body="evidence:log-1"]')?.textContent ?? ''
    expect(preview.startsWith('HEAD64_')).toBe(true)
    expect(preview).not.toContain(tail)
    expect(preview).toContain('[truncated]')
    expect(calls).toEqual([false])
    await act(async () => { buttonIncluding('View full content')?.click(); await Promise.resolve() })
    const shown = document.querySelector('[data-evidence-body="evidence:log-1"]')?.textContent ?? ''
    expect(shown).toContain(tail)
    expect(shown).not.toContain('[truncated]')
    expect(calls).toEqual([false, true])
    await act(async () => root.unmount())
  })

  it('retries a failed preview without reloading the board', async () => {
    const row: WorkBoardItem = {
      ...item,
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        checks: [{ requirementRef: 'r1', verdict: 'pass', evidenceRefs: ['log-1'] }],
      },
    }
    let attempts = 0
    const onRead = async () => {
      attempts += 1
      if (attempts === 1) throw new Error('preview temporarily unavailable')
      return { source: 'evidence:log-1', body: 'PREVIEW_RECOVERED', truncated: false }
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="en" items={[row]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    await openDetails()
    expect(document.body.textContent).toContain('preview temporarily unavailable')
    await act(async () => { buttonIncluding('Retry')?.click(); await Promise.resolve() })
    expect(attempts).toBe(2)
    expect(document.querySelector('[data-evidence-body="evidence:log-1"]')?.textContent).toBe('PREVIEW_RECOVERED')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await act(async () => root.unmount())
  })

  it('keeps the preview when a full read fails and shows the tail after retry', async () => {
    const tail = 'RETRY_TAIL'
    const body = longBody('KEEP_PREVIEW_', tail)
    const checks = [{ requirementRef: 'r1', verdict: 'pass', evidenceRefs: ['log-1'] }]
    const row: WorkBoardItem = {
      ...item,
      verification: { id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4, checks },
    }
    let fail = true
    let fullCalls = 0
    const onRead = (request: WorkReadRequest) => {
      if (request.forceFull !== true) return Promise.resolve({ source: 'evidence:log-1', body, truncated: false, totalBytes: body.length })
      fullCalls += 1
      if (fail) return Promise.reject(new Error('read broke'))
      return Promise.resolve({ source: 'evidence:log-1', body })
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="en" items={[row]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    await openDetails()
    expect(document.body.textContent).toContain('KEEP_PREVIEW_')
    expect(document.body.textContent).not.toContain(tail)
    await act(async () => { buttonIncluding('View full content')?.click(); await Promise.resolve() })
    expect(document.body.textContent).toContain('KEEP_PREVIEW_')
    expect(document.body.textContent).not.toContain(tail)
    expect(document.body.textContent).toContain('Could not be read: read broke')
    expect(fullCalls).toBe(1)
    fail = false
    await act(async () => { buttonIncluding('Retry')?.click(); await Promise.resolve() })
    expect(document.body.textContent).toContain(tail)
    expect(fullCalls).toBe(2)
    await act(async () => root.unmount())
  })

  it('does not send a second full read while one is in flight', async () => {
    const tail = 'LATE_TAIL'
    const body = longBody('HEAD_KEEP_', tail)
    const checks = [{ requirementRef: 'r1', verdict: 'pass', evidenceRefs: ['log-1'] }]
    const row: WorkBoardItem = {
      ...item,
      verification: { id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4, checks },
    }
    let fullCalls = 0
    let release: (value: { source: string; body: string }) => void = () => undefined
    const onRead = (request: WorkReadRequest) => {
      if (request.forceFull !== true) return Promise.resolve({ source: 'evidence:log-1', body, truncated: false, totalBytes: body.length })
      fullCalls += 1
      return new Promise<{ source: string; body: string }>(resolve => { release = resolve })
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="en" items={[row]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    await openDetails()
    await act(async () => {
      const open = buttonIncluding('View full content')
      open?.click()
      open?.click()
    })
    expect(fullCalls).toBe(1)
    const busy = buttonIncluding('Loading') as HTMLButtonElement | undefined
    expect(busy?.disabled).toBe(true)
    expect(document.body.textContent).toContain('HEAD_KEEP_')
    expect(document.body.textContent).not.toContain(tail)
    await act(async () => { busy?.click() })
    expect(fullCalls).toBe(1)
    await act(async () => { release({ source: 'evidence:log-1', body }); await Promise.resolve() })
    expect(document.body.textContent).toContain(tail)
    expect(fullCalls).toBe(1)
    await act(async () => root.unmount())
  })

  it('does not apply a pending full read after the input version changes', async () => {
    const filler = 'd'.repeat(70_000)
    const checks = [{ requirementRef: 'r1', verdict: 'pass', evidenceRefs: ['log-1'] }]
    const first: WorkBoardItem = {
      ...item, revision: 1, inputRef: 'in-1', title: 'Version 1',
      verification: { id: 'v-old', verdict: 'accept', subjectKey: 'subject-old', inputRef: 'in-1', inputRevision: 1, checks },
    }
    const second: WorkBoardItem = {
      ...first, revision: 2, inputRef: 'in-2', title: 'Version 2',
      verification: { id: 'v-new', verdict: 'accept', subjectKey: 'subject-new', inputRef: 'in-2', inputRevision: 2, checks },
    }
    let resolveFull: ((value: { source: string; body: string }) => void) | undefined
    const onRead = (request: WorkReadRequest) => {
      if (request.forceFull === true) return new Promise<{ source: string; body: string }>(resolve => { resolveFull = resolve })
      const head = request.verificationId === 'v-old' ? 'OLD_PREVIEW_HEAD' : 'NEW_PREVIEW_HEAD'
      return Promise.resolve({ source: 'evidence:log-1', body: `${head}${filler}`, truncated: false, totalBytes: head.length + filler.length })
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="en" items={[first]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    await openDetails()
    expect(document.body.textContent).toContain('OLD_PREVIEW_HEAD')
    await act(async () => { buttonIncluding('View full content')?.click() })
    expect(buttonIncluding('Loading')).toBeTruthy()
    await act(async () => { root.render(<WorkBoard locale="en" items={[second]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    await openDetails()
    expect(document.body.textContent).toContain('Version 2')
    expect(document.body.textContent).toContain('NEW_PREVIEW_HEAD')
    expect(document.body.textContent).not.toContain('OLD_PREVIEW_HEAD')
    expect(document.body.textContent).not.toContain('OLD_FULL_BODY_MARK')
    await act(async () => { resolveFull?.({ source: 'evidence:log-1', body: `OLD_FULL_BODY_MARK${filler}` }); await Promise.resolve() })
    expect(document.body.textContent).not.toContain('OLD_FULL_BODY_MARK')
    expect(document.body.textContent).toContain('NEW_PREVIEW_HEAD')
    await act(async () => root.unmount())
  })

  it('shows localized exclusion reasons inside the current details', async () => {
    const detailed: WorkBoardItem = {
      ...item,
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        checks: [{ requirementRef: 'goal', verdict: 'pass', evidenceRefs: [] }],
        exclusions: [
          { path: 'node_modules', reason: 'ignored directory' },
          { path: 'tmp/skip.log', reason: 'ignored file' },
          { path: 'src/vendor', reason: 'symlink:D:/outside/vendor' },
          { path: 'src/bare-link', reason: 'symlink' },
        ],
      },
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WorkBoard locale="zh" items={[detailed]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} />))
    const details = document.querySelector('details')?.textContent ?? ''
    expect(details).toContain('详情')
    expect(details).toContain('未纳入快照')
    expect(details).toContain('node_modules')
    expect(details).toContain('忽略的目录')
    expect(details).toContain('tmp/skip.log')
    expect(details).toContain('忽略的文件')
    expect(details).toContain('src/vendor')
    expect(details).toContain('符号链接 → D:/outside/vendor')
    expect(details).toContain('src/bare-link')
    expect(details).toContain('符号链接)')
    expect(details).not.toContain('ignored directory')
    expect(details).not.toContain('ignored file')
    expect(details).not.toContain('symlink')
    await act(async () => root.unmount())
  })

  it('reads nothing while details are closed, then every listed source without an 8-item cap once opened', async () => {
    const refs = Array.from({ length: 9 }, (_, index) => `log-${index}`)
    const calls: string[] = []
    const onRead = (request: WorkReadRequest) => {
      calls.push(`${request.kind}:${request.ref}:${request.forceFull === true}`)
      return Promise.resolve({ source: request.ref, body: `BODY_${request.ref}` })
    }
    const row: WorkBoardItem = {
      ...item,
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        checks: [{ requirementRef: 'goal', verdict: 'pass', evidenceRefs: refs }],
      },
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<WorkBoard locale="en" items={[row]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />); await Promise.resolve(); await Promise.resolve() })
    expect(calls).toEqual([])
    await openDetails()
    expect(calls).toEqual(refs.map(ref => `evidence:${ref}:false`))
    for (const ref of refs) expect(document.body.textContent).toContain(`BODY_${ref}`)
    // Closing and reopening keeps what was read instead of asking again.
    await act(async () => { const node = document.querySelector<HTMLDetailsElement>('details')!; node.open = false; node.dispatchEvent(new dom.window.Event('toggle')) })
    await openDetails()
    expect(calls).toHaveLength(refs.length)
    await act(async () => root.unmount())
  })

  it('collects an optional reject note, jumps to the bound run session, and auto-folds secondary changed files', async () => {
    const onReject = vi.fn()
    const onOpenSession = vi.fn()
    const multi: WorkBoardItem = {
      ...item,
      runs: [{ id: 'run-2', kind: 'review', phase: 'settling', cwd: 'H:/repo', sessionId: 'sess-review-2' }],
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        changes: [
          { path: 'src/first.ts', kind: 'modified' },
          { path: 'src/second.ts', kind: 'added' },
        ],
      },
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(
        <WorkBoard
          locale="zh"
          items={[multi]}
          pending={[]}
          onAccept={vi.fn()}
          onReject={onReject}
          onAnswer={vi.fn()}
          onResume={vi.fn()}
          onOpenSession={onOpenSession}
          onRead={req => Promise.resolve({ source: req.ref, body: `FILE_${req.ref}` })}
        />,
      )
    })

    await act(async () => { buttonIncluding('打开会话')?.click() })
    expect(onOpenSession).toHaveBeenCalledWith('sess-review-2')

    await click('退回')
    const input = document.querySelector<HTMLInputElement>('.dsh-dot-work-reject-input input, input.dsh-dot-work-reject-input')!
    // react-dom is initialized before this spec stubs the JSDOM globals, so its
    // input/change listener support is off; drive the controlled field through
    // React's own event path instead of a raw DOM event.
    await act(async () => {
      Simulate.change(input, { target: { value: '请补充边界单测' } } as never)
    })
    await click('确认退回')
    expect(onReject).toHaveBeenCalledWith({
      id: 'c-1', reviewRunId: 'run-2', expectedInputRevision: 4, note: '请补充边界单测',
    })

    await openDetails()
    const bodies = [...document.querySelectorAll<HTMLElement>('.dsh-dot-work-source-body')]
    expect(bodies).toHaveLength(2)
    expect(bodies[0]!.hasAttribute('data-collapsed')).toBe(false)
    expect(bodies[1]!.hasAttribute('data-collapsed')).toBe(true)
    await click('全部展开')
    expect(bodies[1]!.hasAttribute('data-collapsed')).toBe(false)

    await act(async () => root.unmount())
  })

  it('opens a folded changed file on the first click while its preview is still pending', async () => {
    const pending: Array<(error: Error) => void> = []
    const onRead = (request: WorkReadRequest) => {
      if (request.ref !== 'src/second.ts') return Promise.resolve({ source: request.ref, body: `FILE_${request.ref}` })
      return new Promise<never>((_resolve, reject) => { pending.push(reject) })
    }
    const multi: WorkBoardItem = {
      ...item,
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        changes: [
          { path: 'src/first.ts', kind: 'modified' },
          { path: 'src/second.ts', kind: 'added' },
        ],
      },
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="zh" items={[multi]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />)
    })
    await openDetails()
    const head = document.querySelector<HTMLAnchorElement>('a[data-change-path="src/second.ts"]')!
    const body = head.parentElement!.querySelector<HTMLElement>('.dsh-dot-work-source-body')!
    expect(body.hasAttribute('data-collapsed')).toBe(true)
    expect(pending.length).toBeGreaterThan(0)
    await act(async () => { head.click() })
    expect(body.hasAttribute('data-collapsed')).toBe(false)
    await act(async () => {
      for (const reject of [...pending]) reject(new Error('preview unavailable'))
      await Promise.resolve()
    })
    expect(body.hasAttribute('data-collapsed')).toBe(false)
    expect(body.textContent).toContain('读取失败')
    expect(body.textContent).toContain('preview unavailable')
    await act(async () => root.unmount())
  })

  it('shows the cost of each run and the total over the change', async () => {
    const costed: WorkBoardItem = {
      ...item, id: 'c-11', title: 'Metered', status: 'done', blockers: [], verification: undefined, oversight: undefined, humanAction: undefined,
      tokens: 128_000, wallMs: 252_000,
      runs: [
        { id: 'run-1', kind: 'work', phase: 'completed', cwd: 'H:/repo', usage: { input: 1_000, cacheRead: 126_000, cacheWrite: 0, output: 1_000 }, wallMs: 250_000 },
        { id: 'run-2', kind: 'work', phase: 'active', cwd: 'H:/repo', startedAt: Date.now() - 180_000 },
      ],
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WorkBoard locale="en" items={[costed]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} />))
    await click('Finished · 1')
    const text = document.body.textContent ?? ''
    // Change header sums finished runs; the finished run shows its own cost with the breakdown on hover.
    expect(text).toContain('128K tok · 4m 12s')
    expect(text).toContain('128K tok · 4m 10s')
    // The live run shows elapsed time instead.
    expect(text).toContain('Running 3m 00s')
    await act(async () => root.unmount())
  })

  const diffed: WorkBoardItem = {
    ...item, id: 'c-diff',
    verification: {
      id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
      changes: [
        { path: 'a.ts', kind: 'modified' },
        { path: 'new.ts', kind: 'added' },
        { path: 'gone.ts', kind: 'deleted' },
      ],
    },
  }
  const DIFF_BODIES: Record<string, string> = {
    'a.ts': '===================================================================\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,4 @@\n line alpha\n-line beta\n+line beta edited\n line gamma\n+line delta\n',
    'new.ts': '===================================================================\n--- a/new.ts\n+++ b/new.ts\n@@ -0,0 +1 @@\n+fresh body\n',
    'gone.ts': '===================================================================\n--- a/gone.ts\n+++ b/gone.ts\n@@ -1 +0,0 @@\n-line gone\n',
  }
  const diffRead = (request: WorkReadRequest) => request.view === 'diff'
    ? Promise.resolve({ source: `diff:${request.ref}`, body: DIFF_BODIES[request.ref] ?? '' })
    : Promise.resolve({ source: `change:${request.ref}`, body: `FULL_${request.ref}` })
  const rowToggle = (path: string) => document.querySelector(`a[data-change-path="${path}"]`)?.parentElement?.querySelector('.dsh-dot-work-view')

  it('shows the baseline diff by default and switches a row to the full body', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[diffed]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={diffRead} />)
      await Promise.resolve(); await Promise.resolve()
    })
    await openDetails()
    // Default view is the diff; only the expanded row mounts its diff DOM.
    expect(document.querySelectorAll('[data-diff-body]')).toHaveLength(1)
    await click('Expand all')
    expect(document.querySelectorAll('[data-diff-body]')).toHaveLength(3)
    const rendered = document.querySelector('[data-diff-body="gone.ts"]')
    expect(rendered?.textContent).toContain('-line gone')
    const goneToggle = rowToggle('gone.ts')!
    expect(goneToggle.querySelectorAll('button')[1]!.disabled).toBe(true)
    const addLine = document.querySelector('[data-diff-body="a.ts"] .dsh-dot-work-diff-line[data-sign="add"]')!
    expect(addLine.textContent).toContain('line beta edited')
    expect(addLine.querySelectorAll('.dsh-dot-work-diff-no')[1]!.textContent).toBe('2')
    expect(document.querySelector('[data-diff-body="a.ts"]')!.textContent).toContain('@@ -1,3 +1,4 @@')

    // Full switches the row to the delivered body.
    const aToggle = rowToggle('a.ts')!
    await act(async () => { aToggle.querySelectorAll('button')[1]!.click(); await Promise.resolve(); await Promise.resolve() })
    expect(document.querySelector('[data-diff-body="a.ts"]')).toBeNull()
    expect(document.querySelector('[data-evidence-body="change:a.ts"]')?.textContent).toContain('FULL_a.ts')
    await act(async () => root.unmount())
  })

  it('falls back to the full view when the diff read refuses', async () => {
    const onRead = (request: WorkReadRequest) => {
      if (request.view === 'diff') {
        const failure = new Error('a.ts is binary or larger than 256 KiB; open the full file') as Error & { code?: string }
        failure.code = 'dot/invalid'
        return Promise.reject(failure)
      }
      return Promise.resolve({ source: `change:${request.ref}`, body: `FULL_${request.ref}` })
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[diffed]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />)
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    await openDetails()
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(document.querySelectorAll('[data-diff-body]')).toHaveLength(0)
    expect(document.querySelector('[data-evidence-body="change:a.ts"]')?.textContent).toContain('FULL_a.ts')
    expect(document.body.textContent).toContain('open the full file')
    await act(async () => root.unmount())
  })

  it('quotes a diff line into the send-back note only when a send-back action exists', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[diffed]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={diffRead} />)
      await Promise.resolve(); await Promise.resolve()
    })
    await openDetails()
    const quote = document.querySelector<HTMLButtonElement>('[data-diff-body="a.ts"] .dsh-dot-work-diff-line[data-sign="add"] .dsh-dot-work-diff-quote')!
    await act(async () => { quote.click(); await Promise.resolve() })
    const input = document.querySelector<HTMLInputElement>('.dsh-dot-work-reject-input input, input.dsh-dot-work-reject-input')!
    expect(input.value).toBe('a.ts:2 line beta edited')

    const quiet: WorkBoardItem = { ...diffed, id: 'c-quiet', runs: [], humanAction: undefined, oversight: undefined }
    await act(async () => { root.unmount() })
    const silent = createRoot(document.getElementById('root')!)
    await act(async () => {
      silent.render(<WorkBoard locale="en" items={[quiet]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={diffRead} />)
      await Promise.resolve(); await Promise.resolve()
    })
    await openDetails()
    await click('Expand all')
    expect(document.querySelectorAll('[data-diff-body]')).toHaveLength(3)
    expect(document.querySelectorAll('.dsh-dot-work-diff-quote')).toHaveLength(0)
    await act(async () => silent.unmount())
  })

  it('renders header-shaped hunk lines as content with correct numbers', async () => {
    // A removed '-- text' line renders '--- text' and an added '++ text' line
    // '+++ text'; inside a hunk they are content, not file headers.
    const tricky: WorkBoardItem = {
      ...item, id: 'c-tricky',
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        changes: [{ path: 'tricky.ts', kind: 'modified' }],
      },
    }
    const body = '===\n--- a/tricky.ts\n+++ b/tricky.ts\n@@ -1,3 +1,3 @@\n context a\n--- content gone\n+++ content new\n context z\n'
    const onRead = (request: WorkReadRequest) => Promise.resolve({ source: `diff:${request.ref}`, body })
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[tricky]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />)
      await Promise.resolve(); await Promise.resolve()
    })
    await openDetails()
    const view = document.querySelector('[data-diff-body="tricky.ts"]')!
    const del = view.querySelector('.dsh-dot-work-diff-line[data-sign="del"]')!
    expect(del.textContent).toContain('-- content gone')
    expect(del.querySelectorAll('.dsh-dot-work-diff-no')[0]!.textContent).toBe('2')
    const add = view.querySelector('.dsh-dot-work-diff-line[data-sign="add"]')!
    expect(add.textContent).toContain('++ content new')
    expect(add.querySelectorAll('.dsh-dot-work-diff-no')[1]!.textContent).toBe('2')
    const ctx = [...view.querySelectorAll('.dsh-dot-work-diff-line[data-sign="ctx"]')].find(node => node.textContent?.includes('context z'))!
    expect(ctx.textContent).toContain('context z')
    expect(ctx.querySelectorAll('.dsh-dot-work-diff-no')[0]!.textContent).toBe('3')
    expect(ctx.querySelectorAll('.dsh-dot-work-diff-no')[1]!.textContent).toBe('3')
    await act(async () => root.unmount())
  })

  it('shows a long diff body in full instead of the preview cap', async () => {
    const big: WorkBoardItem = {
      ...item, id: 'c-big',
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        changes: [{ path: 'big.ts', kind: 'modified' }],
      },
    }
    const body = `===\n--- a/big.ts\n+++ b/big.ts\n@@ -1,5000 +1,5001 @@\n${' context row\n'.repeat(6000)}+tail marker row\n`
    expect(body.length).toBeGreaterThan(65_536)
    const onRead = (request: WorkReadRequest) => Promise.resolve({ source: `diff:${request.ref}`, body })
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[big]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />)
      await Promise.resolve(); await Promise.resolve()
    })
    await openDetails()
    const rendered = document.querySelector('[data-diff-body="big.ts"]')!
    // Past the 2,000-line render cap the tail mounts on demand, not up front.
    expect(rendered.textContent).not.toContain('tail marker row')
    // The truncation bar sits outside the scroll area: it must exist even
    // before any scrolling, with the shown/total counts.
    const truncBar = document.querySelector('.dsh-dot-work-diff-trunc')!
    expect(truncBar).toBeTruthy()
    expect(truncBar.parentElement!.className).not.toBe('dsh-dot-work-diff')
    // Rendered rows only: hunk header + content lines, no file header lines.
    expect(truncBar.textContent).toContain('2000')
    expect(truncBar.textContent).toContain('6002')
    const showAll = buttonIncluding('Show all')!
    await act(async () => { showAll.click(); await Promise.resolve() })
    expect(rendered.textContent).toContain('tail marker row')
    expect(document.querySelector('.dsh-dot-work-diff-trunc')).toBeNull()
    await act(async () => root.unmount())
  })

  it('keeps refused-diff full fallbacks inside the bounded read queue', async () => {
    const paths = ['f1.ts', 'f2.ts', 'f3.ts', 'f4.ts', 'f5.ts', 'f6.ts', 'f7.ts', 'f8.ts']
    const many: WorkBoardItem = {
      ...item, id: 'c-many',
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        changes: paths.map(path => ({ path, kind: 'modified' as const })),
      },
    }
    let inFlight = 0
    let maxInFlight = 0
    const onRead = (request: WorkReadRequest) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          inFlight -= 1
          if (request.view === 'diff') {
            const failure = new Error('binary or larger than 256 KiB; open the full file') as Error & { code?: string }
            failure.code = 'dot/invalid'
            reject(failure)
          } else {
            resolve({ source: `change:${request.ref}`, body: `FULL_${request.ref}` })
          }
        }, 2)
      })
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[many]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />)
      await Promise.resolve(); await Promise.resolve()
    })
    await openDetails()
    await act(async () => { await new Promise(done => setTimeout(done, 250)) })
    expect(maxInFlight).toBeLessThanOrEqual(4)
    await click('Expand all')
    for (const path of paths) {
      expect(document.querySelector(`[data-evidence-body="change:${path}"]`)?.textContent).toContain(`FULL_${path}`)
    }
    await act(async () => root.unmount())
  })

  it('renders at most 2,000 diff lines and expands the rest on demand', async () => {
    const huge: WorkBoardItem = {
      ...item, id: 'c-huge',
      verification: {
        id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4,
        changes: [{ path: 'huge.csv', kind: 'added' }],
      },
    }
    const body = `===\n--- a/huge.csv\n+++ b/huge.csv\n@@ -0,0 +1,2500 @@\n${'+row,1\n'.repeat(2500)}`
    const onRead = (request: WorkReadRequest) => Promise.resolve({ source: `diff:${request.ref}`, body })
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[huge]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onRead={onRead} />)
      await Promise.resolve(); await Promise.resolve()
    })
    await openDetails()
    const lines = () => document.querySelectorAll('.dsh-dot-work-diff-line').length
    expect(lines()).toBeLessThanOrEqual(2_000)
    const truncBar = document.querySelector('.dsh-dot-work-diff-trunc')
    expect(truncBar?.textContent).toContain('2000')
    expect(truncBar?.textContent).toContain('2501')
    const showAll = buttonIncluding('Show all')
    expect(showAll).toBeTruthy()
    await act(async () => { showAll!.click(); await Promise.resolve() })
    expect(lines()).toBeGreaterThan(2_000)
    expect(document.querySelector('[data-diff-body="huge.csv"]')!.textContent).toContain('row,1')
    await act(async () => root.unmount())
  })

it('tags an isolated change and offers the three integrate actions after acceptance', async () => {
    const isolated: WorkBoardItem = {
      ...item, id: 'c-iso', status: 'done', humanAction: undefined,
      closeout: { verificationId: 'v-3', source: 'run report' },
      isolation: { kind: 'worktree', repoRoot: 'H:/repo', worktree: 'H:/home/worktrees/ab12cd', branch: 'dot/task-ab12cd', baseSha: 'sha', state: 'active' },
    }
    const onIntegrate = vi.fn(async () => {})
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[isolated]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onIntegrate={onIntegrate} />)
      await Promise.resolve()
    })
    await click('Finished · 1')
    expect(document.body.textContent).toContain('worktree · dot/task-ab12cd')
    expect(buttonIncluding('Merge into checkout')).toBeTruthy()
    expect(buttonIncluding('Keep branch')).toBeTruthy()
    expect(buttonIncluding('Discard')).toBeTruthy()

    // Discard arms before it fires; merge and keep fire straight away.
    await click('Discard')
    expect(onIntegrate).not.toHaveBeenCalled()
    await click('Discard branch?')
    expect(onIntegrate).toHaveBeenCalledWith({ id: 'c-iso', mode: 'discard' })
    await click('Merge into checkout')
    expect(onIntegrate).toHaveBeenCalledWith({ id: 'c-iso', mode: 'merge' })
    await click('Keep branch')
    expect(onIntegrate).toHaveBeenCalledWith({ id: 'c-iso', mode: 'keep' })
    await act(async () => root.unmount())
  })

  it('shows a refusal inline and hides integrate buttons for settled or plain changes', async () => {
    const failing = vi.fn(async () => { throw new Error('merge of dot/task-ab12cd conflicted and was aborted: a.ts') })
    const refused: WorkBoardItem = {
      ...item, id: 'c-iso', status: 'done', humanAction: undefined,
      closeout: { verificationId: 'v-3', source: 'run report' },
      isolation: { kind: 'worktree', repoRoot: 'H:/repo', worktree: 'H:/home/worktrees/ab12cd', branch: 'dot/task-ab12cd', baseSha: 'sha', state: 'active' },
    }
    const merged: WorkBoardItem = {
      ...refused, id: 'c-merged', title: 'Merged',
      isolation: { ...refused.isolation!, state: 'merged', mergedInto: 'main' },
    }
    const running: WorkBoardItem = {
      ...refused, id: 'c-run', title: 'Running', status: 'running', closeout: undefined,
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[refused, merged, running]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onIntegrate={failing} />)
      await Promise.resolve()
    })
    await click('Finished · 2')
    // Terminal isolation states are labelled; only the accepted active one has buttons.
    expect(document.body.textContent).toContain('worktree · dot/task-ab12cd · merged')
    await click('Merge into checkout')
    expect(failing).toHaveBeenCalledWith({ id: 'c-iso', mode: 'merge' })
    await act(async () => { await Promise.resolve() })
    expect(document.body.textContent).toContain('conflicted and was aborted: a.ts')
    const mergeButtons = [...document.querySelectorAll('button')].filter(node => (node.textContent ?? '').includes('Merge into checkout'))
    expect(mergeButtons).toHaveLength(1)
    await act(async () => root.unmount())
  })

  it('hides Merge into checkout when the isolated branch was cut from a base_ref', async () => {
    const based: WorkBoardItem = {
      ...item, id: 'c-base', status: 'done', humanAction: undefined,
      closeout: { verificationId: 'v-4', source: 'run report' },
      isolation: {
        kind: 'worktree', repoRoot: 'H:/repo', worktree: 'H:/home/worktrees/ab12cd',
        branch: 'dot/task-ab12cd', baseSha: 'sha', base: { ref: 'refs/pull/12/head', remote: 'upstream' }, state: 'active',
      },
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<WorkBoard locale="en" items={[based]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} onIntegrate={vi.fn(async () => {})} />)
      await Promise.resolve()
    })
    await click('Finished · 1')
    expect(buttonIncluding('Merge into checkout')).toBeUndefined()
    expect(buttonIncluding('Keep branch')).toBeTruthy()
    expect(buttonIncluding('Discard')).toBeTruthy()
    await act(async () => root.unmount())
  })
})

describe('WorkBoard link chips', () => {
  it('renders bound targets with the newest event, state tag, and URL', async () => {
    const linked: WorkBoardItem = {
      ...item, id: 'c-9', title: 'Linked task', status: 'running', humanAction: undefined,
      links: [
        { repo: 'acme/widgets', number: 12, url: 'https://gh/acme/widgets/pull/12', state: 'open', lastEvent: { type: 'workflow_run.completed', title: 'CI failure', summary: 's', at: Date.now() - 180_000, count: 1 } },
        { repo: 'acme/widgets', number: 13, state: 'merged' },
      ],
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WorkBoard locale="en" items={[linked]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} />))
    const text = document.body.textContent ?? ''
    expect(text).toContain('acme/widgets#12')
    expect(text).toContain('CI failure')
    expect(text).toContain('ago')
    expect(text).toContain('acme/widgets#13')
    expect(text).toContain('merged')
    const anchor = [...document.querySelectorAll<HTMLAnchorElement>('a.dsh-dot-work-link')].find(node => node.href === 'https://gh/acme/widgets/pull/12')
    expect(anchor).toBeTruthy()
    // A branch link without a URL renders as a span.
    const branch: WorkBoardItem = { ...linked, id: 'c-10', links: [{ repo: 'acme/widgets', branch: 'feature/x', state: 'closed' }] }
    await act(async () => root.render(<WorkBoard locale="en" items={[branch]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} />))
    expect(document.body.textContent).toContain('acme/widgets@feature/x')
    expect(document.body.textContent).toContain('closed')
    expect(document.querySelector('span.dsh-dot-work-link')).toBeTruthy()
    await act(async () => root.unmount())
  })
})

describe('WorkBoard retry badge', () => {
  const retryBase: WorkBoardItem = {
    ...item, id: 'c-retry', title: 'Retry task', status: 'running',
    verification: undefined, oversight: undefined, humanAction: undefined,
  }
  const renderBoard = async (root: ReturnType<typeof createRoot>, locale: 'en' | 'zh', row: WorkBoardItem) => {
    await act(async () => root.render(
      <WorkBoard locale={locale} items={[row]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} />,
    ))
  }

  it('stays silent on the card header for transient first retry (attempts: 1)', async () => {
    const row: WorkBoardItem = {
      ...retryBase,
      runs: [{
        id: 'run-t1', kind: 'work', phase: 'active', cwd: 'H:/repo',
        retryStatus: { kind: 'transient', attempts: 1, since: '2026-11-26T10:00:00.000Z', accumulatedMs: 0 },
      }],
    }
    const root = createRoot(document.getElementById('root')!)
    await renderBoard(root, 'en', row)
    expect(document.querySelector('.dsh-dot-work-retry')).toBeNull()
    expect(document.body.textContent).not.toContain('Model retrying')
    await renderBoard(root, 'zh', row)
    expect(document.querySelector('.dsh-dot-work-retry')).toBeNull()
    expect(document.body.textContent).not.toContain('模型重试中')
    await act(async () => root.unmount())
  })

  it('renders a warning fault badge when transient retries reach attempts >= 2 in zh and en', async () => {
    const twice: WorkBoardItem = {
      ...retryBase,
      runs: [{
        id: 'run-t2', kind: 'work', phase: 'active', cwd: 'H:/repo',
        retryStatus: { kind: 'transient', attempts: 2, since: '2026-11-26T10:00:00.000Z', accumulatedMs: 1_500 },
      }],
    }
    const root = createRoot(document.getElementById('root')!)
    await renderBoard(root, 'zh', twice)
    const zhBadge = document.querySelector<HTMLElement>('.dsh-dot-work-meta .dsh-dot-work-retry')
    expect(zhBadge).toBeTruthy()
    expect(zhBadge?.textContent).toBe('模型重试中 ×2')
    expect(zhBadge?.getAttribute('data-tone')).toBe('warning')

    await renderBoard(root, 'en', twice)
    const enBadge = document.querySelector<HTMLElement>('.dsh-dot-work-meta .dsh-dot-work-retry')
    expect(enBadge).toBeTruthy()
    expect(enBadge?.textContent).toBe('Model retrying ×2')
    expect(enBadge?.getAttribute('data-tone')).toBe('warning')

    const thrice: WorkBoardItem = {
      ...retryBase,
      runs: [{
        id: 'run-t3', kind: 'work', phase: 'active', cwd: 'H:/repo',
        retryStatus: { kind: 'transient', attempts: 3, since: '2026-11-26T10:00:00.000Z', accumulatedMs: 4_500 },
      }],
    }
    await renderBoard(root, 'en', thrice)
    const badge3 = document.querySelector<HTMLElement>('.dsh-dot-work-meta .dsh-dot-work-retry')
    expect(badge3?.textContent).toBe('Model retrying ×3')
    expect(badge3?.getAttribute('data-tone')).toBe('warning')
    await act(async () => root.unmount())
  })

  it('renders a danger fault badge immediately on first budget retry (attempts: 1)', async () => {
    const budget: WorkBoardItem = {
      ...retryBase,
      runs: [{
        id: 'run-b1', kind: 'work', phase: 'active', cwd: 'H:/repo',
        retryStatus: { kind: 'budget', attempts: 1, since: '2026-11-26T10:00:00.000Z', accumulatedMs: 0 },
      }],
    }
    const root = createRoot(document.getElementById('root')!)
    await renderBoard(root, 'en', budget)
    const badge = document.querySelector<HTMLElement>('.dsh-dot-work-meta .dsh-dot-work-retry')
    expect(badge).toBeTruthy()
    expect(badge?.textContent).toBe('Model retrying ×1')
    expect(badge?.getAttribute('data-tone')).toBe('danger')

    await renderBoard(root, 'zh', budget)
    expect(document.querySelector('.dsh-dot-work-retry')?.textContent).toBe('模型重试中 ×1')
    await act(async () => root.unmount())
  })

  it('removes the badge once retryStatus is cleared', async () => {
    const retrying: WorkBoardItem = {
      ...retryBase,
      runs: [{
        id: 'run-clear', kind: 'work', phase: 'active', cwd: 'H:/repo',
        retryStatus: { kind: 'budget', attempts: 2, since: '2026-11-26T10:00:00.000Z', accumulatedMs: 2_000 },
      }],
    }
    const cleared: WorkBoardItem = {
      ...retryBase,
      runs: [{ id: 'run-clear', kind: 'work', phase: 'active', cwd: 'H:/repo' }],
    }
    const root = createRoot(document.getElementById('root')!)
    await renderBoard(root, 'en', retrying)
    expect(document.querySelector('.dsh-dot-work-retry')).toBeTruthy()
    await renderBoard(root, 'en', cleared)
    expect(document.querySelector('.dsh-dot-work-retry')).toBeNull()
    expect(document.body.textContent).not.toContain('Model retrying')
    await act(async () => root.unmount())
  })

  it('selects the highest-severity highlighted retry across multiple runs (budget over transient, then highest attempts)', async () => {
    const root = createRoot(document.getElementById('root')!)

    // transient x1 + transient x3 -> transient x3 (warning)
    await renderBoard(root, 'en', {
      ...retryBase,
      runs: [
        { id: 'r-1', kind: 'work', phase: 'active', cwd: 'H:/repo', retryStatus: { kind: 'transient', attempts: 1, since: '2026-11-26T10:00:00.000Z', accumulatedMs: 0 } },
        { id: 'r-2', kind: 'review', phase: 'active', cwd: 'H:/repo', retryStatus: { kind: 'transient', attempts: 3, since: '2026-11-26T10:01:00.000Z', accumulatedMs: 2_000 } },
      ],
    })
    let badge = document.querySelector<HTMLElement>('.dsh-dot-work-retry')
    expect(badge?.textContent).toBe('Model retrying ×3')
    expect(badge?.getAttribute('data-tone')).toBe('warning')

    // transient x4 + budget x1 -> budget x1 (danger)
    await renderBoard(root, 'en', {
      ...retryBase,
      runs: [
        { id: 'r-1', kind: 'work', phase: 'active', cwd: 'H:/repo', retryStatus: { kind: 'transient', attempts: 4, since: '2026-11-26T10:00:00.000Z', accumulatedMs: 5_000 } },
        { id: 'r-2', kind: 'review', phase: 'active', cwd: 'H:/repo', retryStatus: { kind: 'budget', attempts: 1, since: '2026-11-26T10:02:00.000Z', accumulatedMs: 0 } },
      ],
    })
    badge = document.querySelector<HTMLElement>('.dsh-dot-work-retry')
    expect(badge?.textContent).toBe('Model retrying ×1')
    expect(badge?.getAttribute('data-tone')).toBe('danger')

    // budget x1 + budget x3 -> budget x3 (danger)
    await renderBoard(root, 'en', {
      ...retryBase,
      runs: [
        { id: 'r-1', kind: 'work', phase: 'active', cwd: 'H:/repo', retryStatus: { kind: 'budget', attempts: 1, since: '2026-11-26T10:00:00.000Z', accumulatedMs: 0 } },
        { id: 'r-2', kind: 'review', phase: 'active', cwd: 'H:/repo', retryStatus: { kind: 'budget', attempts: 3, since: '2026-11-26T10:02:00.000Z', accumulatedMs: 3_000 } },
      ],
    })
    badge = document.querySelector<HTMLElement>('.dsh-dot-work-retry')
    expect(badge?.textContent).toBe('Model retrying ×3')
    expect(badge?.getAttribute('data-tone')).toBe('danger')
    await act(async () => root.unmount())
  })

  it('scopes the retry badge style strictly under .dsh-dot-board', () => {
    const retryLines = boardCss.split('\n').filter(line => line.includes('dsh-dot-work-retry'))
    expect(retryLines.length).toBeGreaterThan(0)
    for (const line of retryLines) {
      expect(line.trim().startsWith('.dsh-dot-board ')).toBe(true)
    }
  })
})

describe('WorkBoard background job badge', () => {
  const jobsBase: WorkBoardItem = {
    ...item, id: 'c-jobs', title: 'Background task', status: 'running',
    verification: undefined, oversight: undefined, humanAction: undefined,
  }
  const renderBoard = async (root: ReturnType<typeof createRoot>, locale: 'en' | 'zh', row: WorkBoardItem) => {
    await act(async () => root.render(
      <WorkBoard locale={locale} items={[row]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} />,
    ))
  }

  it('renders subtle quiet badge in zh and en when backgroundJobCount > 0 (1, 3, multi-run sum)', async () => {
    const oneJob: WorkBoardItem = {
      ...jobsBase,
      runs: [{ id: 'run-j1', kind: 'work', phase: 'active', cwd: 'H:/repo', backgroundJobCount: 1 }],
    }
    const root = createRoot(document.getElementById('root')!)
    await renderBoard(root, 'zh', oneJob)
    const zhOne = document.querySelector<HTMLElement>('.dsh-dot-work-meta .dsh-dot-work-jobs')
    expect(zhOne).toBeTruthy()
    expect(zhOne?.textContent).toBe('后台 1 个 job')
    expect(zhOne?.getAttribute('data-tone')).toBe('quiet')
    expect(zhOne?.getAttribute('data-tone')).not.toBe('danger')
    expect(zhOne?.getAttribute('data-tone')).not.toBe('warning')

    await renderBoard(root, 'en', oneJob)
    const enOne = document.querySelector<HTMLElement>('.dsh-dot-work-meta .dsh-dot-work-jobs')
    expect(enOne).toBeTruthy()
    expect(enOne?.textContent).toBe('1 background job(s)')
    expect(enOne?.getAttribute('data-tone')).toBe('quiet')

    const threeJobs: WorkBoardItem = {
      ...jobsBase,
      runs: [{ id: 'run-j3', kind: 'work', phase: 'active', cwd: 'H:/repo', backgroundJobCount: 3 }],
    }
    await renderBoard(root, 'zh', threeJobs)
    expect(document.querySelector('.dsh-dot-work-meta .dsh-dot-work-jobs')?.textContent).toBe('后台 3 个 job')
    await renderBoard(root, 'en', threeJobs)
    expect(document.querySelector('.dsh-dot-work-meta .dsh-dot-work-jobs')?.textContent).toBe('3 background job(s)')

    const multiRun: WorkBoardItem = {
      ...jobsBase,
      runs: [
        { id: 'run-m1', kind: 'work', phase: 'active', cwd: 'H:/repo', backgroundJobCount: 1 },
        { id: 'run-m2', kind: 'review', phase: 'settling', cwd: 'H:/repo', backgroundJobCount: 2 },
        { id: 'run-m3', kind: 'work', phase: 'completed', cwd: 'H:/repo', backgroundJobCount: 5 },
      ],
    }
    await renderBoard(root, 'en', multiRun)
    const multiBadge = document.querySelector<HTMLElement>('.dsh-dot-work-meta .dsh-dot-work-jobs')
    expect(multiBadge?.textContent).toBe('3 background job(s)')
    expect(multiBadge?.getAttribute('data-tone')).toBe('quiet')
    expect(document.querySelectorAll('.dsh-dot-work-jobs')).toHaveLength(1)
    await act(async () => root.unmount())
  })

  it('silently hides the badge when backgroundJobCount is undefined or 0', async () => {
    const root = createRoot(document.getElementById('root')!)
    await renderBoard(root, 'zh', {
      ...jobsBase,
      runs: [{ id: 'run-none', kind: 'work', phase: 'active', cwd: 'H:/repo' }],
    })
    expect(document.querySelector('.dsh-dot-work-jobs')).toBeNull()
    expect(document.body.textContent).not.toContain('个 job')

    await renderBoard(root, 'en', {
      ...jobsBase,
      runs: [{ id: 'run-zero', kind: 'work', phase: 'active', cwd: 'H:/repo', backgroundJobCount: 0 }],
    })
    expect(document.querySelector('.dsh-dot-work-jobs')).toBeNull()
    expect(document.body.textContent).not.toContain('background job')
    await act(async () => root.unmount())
  })

  it('updates cleanly from 1 to 0 on rerender', async () => {
    const active: WorkBoardItem = {
      ...jobsBase,
      runs: [{ id: 'run-live', kind: 'work', phase: 'active', cwd: 'H:/repo', backgroundJobCount: 1 }],
    }
    const settled: WorkBoardItem = {
      ...jobsBase,
      runs: [{ id: 'run-live', kind: 'work', phase: 'active', cwd: 'H:/repo', backgroundJobCount: 0 }],
    }
    const root = createRoot(document.getElementById('root')!)
    await renderBoard(root, 'zh', active)
    expect(document.querySelector('.dsh-dot-work-meta .dsh-dot-work-jobs')?.textContent).toBe('后台 1 个 job')
    await renderBoard(root, 'zh', settled)
    expect(document.querySelector('.dsh-dot-work-jobs')).toBeNull()
    expect(document.body.textContent).not.toContain('后台')
    await act(async () => root.unmount())
  })

  it('scopes the background jobs badge style strictly under .dsh-dot-board', () => {
    const jobLines = boardCss.split('\n').filter(line => line.includes('dsh-dot-work-jobs'))
    expect(jobLines.length).toBeGreaterThan(0)
    for (const line of jobLines) {
      expect(line.trim().startsWith('.dsh-dot-board ')).toBe(true)
    }
  })
})

describe('WorkBoard evidence chain', () => {
  const evidenceEntries = [
    { at: 1, pointer: 'input:in-4@4', role: 'requested' as const, actor: 'user', inputRef: 'in-4', inputRevision: 4, cites: [], label: 'revision 4' },
    { at: 2, pointer: 'run:run-1', role: 'worked' as const, actor: 'session:s-1', inputRef: 'in-4', inputRevision: 4, cites: [], label: 'work stopped' },
    { at: 3, pointer: 'verification:v-1', role: 'found' as const, actor: 'dot', inputRef: 'in-4', inputRevision: 4, cites: ['run:run-1'], label: '0 pass · 1 fail · 0 unverified' },
    { at: 4, pointer: 'run:run-2', role: 'fixed' as const, actor: 'session:s-2', inputRef: 'in-4', inputRevision: 4, cites: ['run:run-1'], label: 'rework stopped' },
    { at: 5, pointer: 'verification:v-2', role: 'verified' as const, actor: 'dot', inputRef: 'in-4', inputRevision: 4, cites: ['run:run-2'], label: '1 pass · 0 fail · 0 unverified' },
    { at: 6, pointer: 'closeout:v-2', role: 'closed' as const, actor: 'dot', inputRef: 'in-4', inputRevision: 4, cites: ['verification:v-2'], label: 'closed out' },
  ]
  const chained: WorkBoardItem = {
    ...item, humanAction: undefined, oversight: undefined,
    runs: [
      { id: 'run-1', kind: 'work', phase: 'stopped', cwd: 'H:/repo', sessionId: 's-1' },
      { id: 'run-2', kind: 'rework', phase: 'stopped', cwd: 'H:/repo', sessionId: 's-2' },
    ],
    evidence: evidenceEntries,
  }
  const render = async (props: Partial<Parameters<typeof WorkBoard>[0]> = {}) => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(
      <WorkBoard locale="en" items={[chained]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} {...props} />,
    ))
    await openDetails()
    return root
  }

  it('renders the chain in order with localized role chips', async () => {
    const root = await render()
    const rows = [...document.querySelectorAll('.dsh-dot-work-evidence-row')]
    expect(rows.length).toBe(6)
    expect(rows.map(row => row.querySelector('code')?.textContent ?? row.querySelector('button')?.textContent)).toEqual([
      'input:in-4@4', 'run:run-1', 'verification:v-1', 'run:run-2', 'verification:v-2', 'closeout:v-2',
    ])
    const section = document.querySelector('.dsh-dot-work-evidence')
    expect(section?.textContent).toContain('Evidence chain')
    expect(section?.textContent).toContain('Worked')
    expect(section?.textContent).toContain('Found problems')
    expect(section?.textContent).toContain('Verified')
    await act(async () => root.unmount())
  })

  it('opens the session from a session actor pointer and from a run cite', async () => {
    const onOpenSession = vi.fn()
    const root = await render({ onOpenSession })
    const rows = [...document.querySelectorAll('.dsh-dot-work-evidence-row')]
    const pointerButton = rows[1]?.querySelector('button.dsh-dot-work-session-link')
    expect(pointerButton?.textContent).toBe('run:run-1')
    await act(async () => (pointerButton as HTMLButtonElement)?.click())
    expect(onOpenSession).toHaveBeenCalledWith('s-1')
    const citeButtons = rows[2]?.querySelectorAll('button.dsh-dot-work-session-link')
    expect(citeButtons?.length).toBe(1)
    expect(citeButtons?.[0]?.textContent).toBe('run:run-1')
    await act(async () => (citeButtons?.[0] as HTMLButtonElement)?.click())
    expect(onOpenSession).toHaveBeenCalledWith('s-1')
    await act(async () => root.unmount())
  })

  it('collapses beyond the latest six entries and expands on show all', async () => {
    const extra = Array.from({ length: 4 }, (_, index) => ({
      at: 7 + index, pointer: `run:extra-${index}`, role: 'worked' as const, actor: 'dot',
      inputRef: 'in-4', inputRevision: 4, cites: [], label: 'work stopped',
    }))
    const many: WorkBoardItem = { ...chained, evidence: [...evidenceEntries, ...extra] }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(
      <WorkBoard locale="en" items={[many]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} />,
    ))
    await openDetails()
    expect(document.querySelectorAll('.dsh-dot-work-evidence-row').length).toBe(6)
    const toggle = buttonIncluding('Show all (10)')
    expect(toggle).toBeTruthy()
    await act(async () => toggle?.click())
    expect(document.querySelectorAll('.dsh-dot-work-evidence-row').length).toBe(10)
    // The latest entries are the visible ones while collapsed.
    const first = document.querySelector('.dsh-dot-work-evidence-row')
    expect(first?.textContent).toContain('input:in-4@4')
    await act(async () => root.unmount())
  })

  it('renders no chain section when evidence is absent', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(
      <WorkBoard locale="en" items={[{ ...item, humanAction: undefined }]} pending={[]} onAccept={vi.fn()} onReject={vi.fn()} onAnswer={vi.fn()} onResume={vi.fn()} />,
    ))
    await openDetails()
    expect(document.querySelector('.dsh-dot-work-evidence')).toBeNull()
    await act(async () => root.unmount())
  })
})
