import { act } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BoardView, ChatItem } from './contracts.ts'
import type { ChatApi } from './chat-panel.tsx'
import { useBoard, useLocalEchoes, useRecipes } from './chat-hooks.ts'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://local.test' })
vi.stubGlobal('window', dom.window)
vi.stubGlobal('document', dom.window.document)
vi.stubGlobal('navigator', dom.window.navigator)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let createRoot: typeof import('react-dom/client').createRoot
beforeAll(async () => { createRoot = (await import('react-dom/client')).createRoot })
afterEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  vi.useRealTimers()
})

function userItem(key: string, text: string, at: number): ChatItem {
  return { kind: 'user', key, text, at }
}

describe('useLocalEchoes', () => {
  it('does not drop a repeated message against an older item sent within 5 seconds', async () => {
    let api!: ReturnType<typeof useLocalEchoes>
    function Harness({ items }: { items: readonly ChatItem[] }) {
      api = useLocalEchoes(items)
      return null
    }
    const root = createRoot(document.getElementById('root')!)
    const now = Date.now()
    const first = userItem('u-1', 'ok', now - 1_000)

    await act(async () => { root.render(<Harness items={[first]} />) })
    await act(async () => { api.pushEcho('ok', [], []) })
    expect(api.pendingEchoes).toHaveLength(1)

    const second = userItem('u-2', 'ok', now + 50)
    await act(async () => { root.render(<Harness items={[first, second]} />) })
    expect(api.pendingEchoes).toHaveLength(0)
    await act(async () => root.unmount())
  })

  it('matches back-to-back identical sends 1-to-1 as server items arrive', async () => {
    let api!: ReturnType<typeof useLocalEchoes>
    function Harness({ items }: { items: readonly ChatItem[] }) {
      api = useLocalEchoes(items)
      return null
    }
    const root = createRoot(document.getElementById('root')!)
    const now = Date.now()
    const existing = userItem('u-0', 'ping', now - 2_000)

    await act(async () => { root.render(<Harness items={[existing]} />) })
    await act(async () => {
      api.pushEcho('ping', [], [])
      api.pushEcho('ping', [], [])
    })
    expect(api.pendingEchoes).toHaveLength(2)

    const arrival1 = userItem('u-1', 'ping', now + 10)
    await act(async () => { root.render(<Harness items={[existing, arrival1]} />) })
    expect(api.pendingEchoes).toHaveLength(1)

    const arrival2 = userItem('u-2', 'ping', now + 20)
    await act(async () => { root.render(<Harness items={[existing, arrival1, arrival2]} />) })
    expect(api.pendingEchoes).toHaveLength(0)
    await act(async () => root.unmount())
  })

  it('resolves echoes cleanly despite server clock skew and supports removeEcho on send failure', async () => {
    let api!: ReturnType<typeof useLocalEchoes>
    function Harness({ items }: { items: readonly ChatItem[] }) {
      api = useLocalEchoes(items)
      return null
    }
    const root = createRoot(document.getElementById('root')!)

    await act(async () => { root.render(<Harness items={[]} />) })
    let failedEcho!: ReturnType<ReturnType<typeof useLocalEchoes>['pushEcho']>
    await act(async () => {
      api.pushEcho('hello', [], [])
      failedEcho = api.pushEcho('will-fail', [], [])
    })
    expect(api.pendingEchoes).toHaveLength(2)

    await act(async () => { api.removeEcho(failedEcho) })
    expect(api.pendingEchoes).toHaveLength(1)

    // Even if the server timestamp is far behind the browser clock, the new key still matches.
    await act(async () => { root.render(<Harness items={[userItem('u-skew', 'hello', 1)]} />) })
    expect(api.pendingEchoes).toHaveLength(0)
    await act(async () => root.unmount())
  })
})

describe('useBoard & useRecipes visibility-aware polling', () => {
  it('pauses board and recipe polling while hidden, backs recipes off to 30s, and resumes on visible', async () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    const board = vi.fn(async () => ({ pending: [], tasks: [], schedules: [], watches: [], work: [] } as unknown as BoardView))
    const recipes = vi.fn(async () => [])
    const api = { board, recipes } as unknown as ChatApi
    function Harness({ rev }: { rev: number }) {
      useBoard(api, rev)
      useRecipes(api, rev)
      return null
    }
    const root = createRoot(document.getElementById('root')!)

    await act(async () => { root.render(<Harness rev={1} />) })
    await act(async () => { await Promise.resolve() })
    expect(board).toHaveBeenCalledTimes(1)
    expect(recipes).toHaveBeenCalledTimes(1)

    // Both stay idle at 10s (30s fallback cadence) and refresh at 30s.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(board).toHaveBeenCalledTimes(1)
    expect(recipes).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(board).toHaveBeenCalledTimes(2)
    expect(recipes).toHaveBeenCalledTimes(2)

    // Hidden tab pauses both pollers; becoming visible refreshes immediately.
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(board).toHaveBeenCalledTimes(2)
    expect(recipes).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { await Promise.resolve() })
    expect(board).toHaveBeenCalledTimes(3)
    expect(recipes).toHaveBeenCalledTimes(3)

    await act(async () => root.unmount())
  })
})
