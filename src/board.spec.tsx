import { act } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Board, boardCounts, type BoardProps } from './board.tsx'
import type { BoardView } from './contracts.ts'
import { t } from './ui-copy.ts'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://local.test' })
vi.stubGlobal('window', dom.window)
vi.stubGlobal('document', dom.window.document)
vi.stubGlobal('navigator', dom.window.navigator)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let createRoot: typeof import('react-dom/client').createRoot
beforeAll(async () => { createRoot = (await import('react-dom/client')).createRoot })
afterEach(() => { document.body.innerHTML = '<div id="root"></div>' })

function handlers() {
  return { onOpen: vi.fn(), onRetry: vi.fn(), onRemoveSchedule: vi.fn() }
}

async function render(view: BoardView | undefined, patch: Partial<BoardProps> = {}, locale: 'en' | 'zh' = 'en') {
  const props = handlers()
  const root = createRoot(document.getElementById('root')!)
  await act(async () => root.render(<Board locale={locale} view={view} {...props} {...patch} />))
  return { props, root }
}

const full: BoardView = {
  pending: [{ id: 'ap-1', kind: 'approval', sessionId: 's-req', createdAt: 1, subject: 'pwsh' }],
  tasks: [{ sessionId: 'w-1', origin: 'watched', title: 'Watched one', goal: '', cwd: '/w', status: 'idle', createdAt: 1, updatedAt: 1, unseenTurns: 2 }],
  schedules: [{ id: 'sch-1', title: 'Nightly', prompt: 'p', timing: { kind: 'daily', time: '09:00' }, createdAt: 1, nextAt: 5_000_000_000_000 }],
}

const labels = () => [...document.querySelectorAll('section[aria-label]')].map(node => node.getAttribute('aria-label'))
const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>('button')]
const click = (element: Element) => act(async () => { (element as HTMLElement).click() })
const named = (scope: ParentNode, text: string) => buttons(scope).find(button => button.textContent === text)!

describe('Board', () => {
  it('counts only requests, work and watched sessions', async () => {
    expect(boardCounts(full)).toEqual({ waiting: 1, active: 0, watch: 2 })
    expect(boardCounts({ ...full, tasks: [{ ...full.tasks[0]!, status: 'running' }] })).toEqual({ waiting: 1, active: 1, watch: 2 })
    const waiting = await render(full, { filter: 'waiting' })
    expect(labels()).toEqual(['Needs you'])
    await act(async () => waiting.root.unmount())
    const watch = await render(full, { filter: 'watch' })
    expect(labels()).toEqual(['Watched sessions', 'Reminders'])
    await act(async () => watch.root.unmount())
    const empty = await render({ ...full, tasks: [], schedules: [] }, { filter: 'watch' })
    expect(document.body.textContent).toContain('No tasks yet.')
    await act(async () => empty.root.unmount())
  })

  it('keeps the last snapshot visible and offers retry after a later read fails', async () => {
    const { root, props } = await render(full, { error: 'offline' })
    expect(document.body.textContent).toContain('offline')
    expect(document.body.textContent).toContain('Watched one')
    await click(named(document, 'Retry'))
    expect(props.onRetry).toHaveBeenCalledOnce()
    await act(async () => root.unmount())
  })

  it('draws requests, watched sessions and reminders in order', async () => {
    const { root } = await render(full)
    expect(labels()).toEqual(['Needs you', 'Watched sessions', 'Reminders'])
    const waiting = document.querySelector('section[aria-label="Needs you"]')!
    expect(waiting.textContent).toContain('Needs you · 1')
    await act(async () => root.unmount())
  })

  it('keeps watched sessions as they were and removes a reminder', async () => {
    const { props, root } = await render(full)
    const watched = document.querySelector('section[aria-label="Watched sessions"]')!
    expect(watched.textContent).toContain('Watched one')
    expect(watched.textContent).toContain('2 unread')
    await click(watched.querySelector('button')!)
    expect(props.onOpen).toHaveBeenCalledWith('w-1')
    const reminders = document.querySelector('section[aria-label="Reminders"]')!
    expect(reminders.textContent).toContain('Nightly')
    await click(named(reminders, 'Remove'))
    expect(props.onRemoveSchedule).toHaveBeenCalledWith('sch-1')
    await click(document.querySelector('section[aria-label="Needs you"] > button')!)
    expect(props.onOpen).toHaveBeenCalledWith('s-req')
    await act(async () => root.unmount())
  })

  it('shows an empty note and a load failure', async () => {
    const empty = await render({ tasks: [], pending: [], schedules: [] })
    expect(document.body.textContent).toContain('No tasks yet.')
    expect(labels()).toEqual([])
    await act(async () => empty.root.unmount())
    const broken = await render(undefined, { error: 'offline' })
    expect(document.body.textContent).toContain('Could not reach Dorothy')
    await click(named(document, t('en', 'retry')))
    expect(broken.props.onRetry).toHaveBeenCalled()
    await act(async () => broken.root.unmount())
  })

  it('draws the Chinese copy for the groups and states', async () => {
    const { root } = await render(full, {}, 'zh')
    expect(labels()).toEqual(['待处理', '关注会话', '提醒'])
    expect(document.querySelector('button.dsh-dot-watch-close')?.getAttribute('aria-label')).toBe('取消关注')
    await act(async () => root.unmount())
  })

  it('closes a watched session with X without opening it or removing a reminder', async () => {
    const onUnwatch = vi.fn()
    const { props, root } = await render(full, { onUnwatch })
    const watched = document.querySelector('section[aria-label="Watched sessions"]')!
    const close = watched.querySelector('button.dsh-dot-watch-close')!
    expect(close.getAttribute('aria-label')).toBe('Stop watching')
    expect(close.textContent).toBe('×')
    expect(close.textContent).not.toBe('Remove')
    await click(close)
    expect(onUnwatch).toHaveBeenCalledWith('w-1')
    expect(props.onOpen).not.toHaveBeenCalled()
    expect(props.onRemoveSchedule).not.toHaveBeenCalled()
    await click(watched.querySelector('button.dsh-dot-watch-open')!)
    expect(props.onOpen).toHaveBeenCalledWith('w-1')
    await act(async () => root.unmount())
  })
})

describe('merged work board', () => {
  const workItem = {
    id: 'c-1', title: 'Ship', priority: 2, revision: 4, inputRef: 'in-4', control: 'open', status: 'review',
    runs: [{ id: 'run-2', kind: 'review', phase: 'settling', cwd: 'H:/repo' }],
    blockers: ['run-2'],
    verification: { id: 'v-3', verdict: 'accept', subjectKey: 'subject-key-long', inputRef: 'in-4', inputRevision: 4 },
    oversight: { requested: true, inputRef: 'in-4', inputRevision: 4 },
    humanAction: { action: 'accept', expectedInputRef: 'in-4', expectedInputRevision: 4, expectedVerificationId: 'v-3', expectedSubjectKey: 'subject-key-long' },
  } as const
  const workApi = () => ({
    workAccept: vi.fn(async () => {}), workReject: vi.fn(async () => {}),
    workAnswer: vi.fn(async () => {}), workResume: vi.fn(async () => {}),
  })
  const hints = () => [...document.querySelectorAll('p.dsh-ui-hint')].length
  const emptyView = { tasks: [], pending: [], schedules: [] }

  it('shows exactly one empty hint per filter when the merged tab is empty', async () => {
    for (const filter of ['all', 'waiting', 'active', 'watch'] as const) {
      const { root } = await render(emptyView, { filter, work: { api: workApi() } })
      expect(hints(), `filter ${filter}`).toBe(1)
      expect(document.body.textContent).toContain('No tasks yet.')
      expect(document.body.textContent).not.toContain('No open changes yet.')
      await act(async () => root.unmount())
    }
  })

  it('shows exactly one error row for the whole tab', async () => {
    const { root } = await render(full, { error: 'offline', work: { api: workApi() } })
    expect([...document.querySelectorAll('.dsh-ui-error')].length).toBe(1)
    expect(document.body.textContent).toContain('offline')
    await act(async () => root.unmount())
  })

  it('renders work changes and watched sessions together under all', async () => {
    const withWork: BoardView = { ...full, work: [workItem] as never }
    const { root } = await render(withWork, { work: { api: workApi() } })
    expect(document.querySelector('[data-work-board]')).not.toBeNull()
    expect(document.body.textContent).toContain('Ship')
    expect(document.body.textContent).toContain('Watched one')
    expect(document.body.textContent).toContain('Nightly')
    expect(document.body.textContent).not.toContain('No tasks yet.')
    expect(document.body.textContent).not.toContain('No open changes yet.')
    await act(async () => root.unmount())
  })

  it('hides the work section under the watch filter', async () => {
    const withWork: BoardView = { ...full, work: [workItem] as never }
    const { root } = await render(withWork, { filter: 'watch', work: { api: workApi() } })
    expect(document.querySelector('[data-work-board]')).toBeNull()
    expect(document.body.textContent).not.toContain('Ship')
    expect(document.body.textContent).toContain('Watched one')
    await act(async () => root.unmount())
  })

  it('keeps the hint hidden when work rows are visible even if requests are empty', async () => {
    const onlyWork: BoardView = { tasks: [], pending: [], schedules: [], work: [workItem] as never }
    const { root } = await render(onlyWork, { work: { api: workApi() } })
    expect(document.body.textContent).not.toContain('No tasks yet.')
    await act(async () => root.unmount())
  })

  it('without a work prop the empty hint appears when nothing renders', async () => {
    const { root } = await render(emptyView)
    expect(hints()).toBe(1)
    await act(async () => root.unmount())
  })
})
