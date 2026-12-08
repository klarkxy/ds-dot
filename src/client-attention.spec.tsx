import { act } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DotSidebarIcon } from './client.tsx'
import type { AttentionWatcher } from './attention-client.ts'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://local.test' })
vi.stubGlobal('window', dom.window)
vi.stubGlobal('document', dom.window.document)
vi.stubGlobal('navigator', dom.window.navigator)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let createRoot: typeof import('react-dom/client').createRoot
beforeAll(async () => { createRoot = (await import('react-dom/client')).createRoot })
afterEach(() => { document.body.innerHTML = '<div id="root"></div>' })

const localeSnapshot = { active: 'zh-CN' }
const locale = { getSnapshot: () => localeSnapshot, subscribe: () => () => {} }

const emptyAttention = { count: 0, items: [] as const }

function watcherStub() {
  return {
    subscribe: () => () => {},
    getSnapshot: () => emptyAttention,
    start: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  } satisfies AttentionWatcher
}

describe('DotSidebarIcon attention watcher activity', () => {
  it('pauses while the Dorothy panel is active and resumes when it closes', async () => {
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
})
