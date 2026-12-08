import { act } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DotSidebarIcon } from './client.tsx'
import type { AttentionSnapshot, AttentionWatcher } from './attention-client.ts'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://local.test' })
vi.stubGlobal('window', dom.window)
vi.stubGlobal('document', dom.window.document)
vi.stubGlobal('navigator', dom.window.navigator)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let createRoot: typeof import('react-dom/client').createRoot
beforeAll(async () => { createRoot = (await import('react-dom/client')).createRoot })
beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})
afterEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  vi.restoreAllMocks()
})

const localeSnapshot = { active: 'zh-CN' }
const locale = { getSnapshot: () => localeSnapshot, subscribe: () => () => {} }

const emptyAttention: AttentionSnapshot = { count: 0, items: [] }

function watcherStub(snapshot: AttentionSnapshot = emptyAttention) {
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    start: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  } satisfies AttentionWatcher
}

describe('DotSidebarIcon attention watcher activity', () => {
  it('pauses while the Dorothy panel is active and attended, and resumes when it closes', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const watcher = watcherStub()
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<DotSidebarIcon active={false} watcher={watcher} locale={locale} />) })
    expect(watcher.resume).not.toHaveBeenCalled()
    expect(watcher.pause).not.toHaveBeenCalled()

    await act(async () => { root.render(<DotSidebarIcon active watcher={watcher} locale={locale} />) })
    expect(watcher.pause).toHaveBeenCalledTimes(1)

    await act(async () => { root.render(<DotSidebarIcon active={false} watcher={watcher} locale={locale} />) })
    expect(watcher.resume).toHaveBeenCalledTimes(1)
    await act(async () => { root.unmount() })
  })

  it('resumes polling for desktop notifications when the window blurs or hides while the panel stays active', async () => {
    let focused = true
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
    const watcher = watcherStub()
    const root = createRoot(document.getElementById('root')!)

    await act(async () => { root.render(<DotSidebarIcon active watcher={watcher} locale={locale} />) })
    expect(watcher.pause).toHaveBeenCalledTimes(1)
    expect(watcher.resume).toHaveBeenCalledTimes(0)

    focused = false
    await act(async () => { window.dispatchEvent(new dom.window.Event('blur')) })
    expect(watcher.resume).toHaveBeenCalledTimes(1)

    focused = true
    await act(async () => { window.dispatchEvent(new dom.window.Event('focus')) })
    expect(watcher.pause).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    expect(watcher.resume).toHaveBeenCalledTimes(2)

    // Unmounting while already resumed should not double-resume.
    await act(async () => { root.unmount() })
    expect(watcher.resume).toHaveBeenCalledTimes(2)
  })

  it('hides the sidebar badge while the panel is active and shows it when closed', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const snapshot: AttentionSnapshot = {
      count: 2,
      items: [
        { id: 'card:1', kind: 'card', title: 'Approve', since: 1 },
        { id: 'card:2', kind: 'card', title: 'Confirm', since: 2 },
      ],
    }
    const watcher = watcherStub(snapshot)
    const root = createRoot(document.getElementById('root')!)

    await act(async () => { root.render(<DotSidebarIcon active={false} watcher={watcher} locale={locale} />) })
    expect(document.body.textContent).toContain('2')

    await act(async () => { root.render(<DotSidebarIcon active watcher={watcher} locale={locale} />) })
    expect(document.body.textContent).not.toContain('2')

    await act(async () => { root.render(<DotSidebarIcon active={false} watcher={watcher} locale={locale} />) })
    expect(document.body.textContent).toContain('2')
    await act(async () => { root.unmount() })
  })
})
