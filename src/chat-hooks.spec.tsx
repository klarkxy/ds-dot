import { act } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from './contracts.ts'
import { useLocalEchoes } from './chat-hooks.ts'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://local.test' })
vi.stubGlobal('window', dom.window)
vi.stubGlobal('document', dom.window.document)
vi.stubGlobal('navigator', dom.window.navigator)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let createRoot: typeof import('react-dom/client').createRoot
beforeAll(async () => { createRoot = (await import('react-dom/client')).createRoot })
afterEach(() => { document.body.innerHTML = '<div id="root"></div>' })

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
