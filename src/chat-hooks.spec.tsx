import { act } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BoardView, ChatItem } from './contracts.ts'
import type { ChatApi } from './chat-panel.tsx'
import { useBoard, useLocalEchoes, useProposalCount, useRecipes, useVisibilityPoll, SENT_PREVIEW_MAX } from './chat-hooks.ts'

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

describe('useProposalCount', () => {
  const makeApi = (impl?: () => Promise<readonly never[]>) => {
    const proposals = vi.fn(impl ?? (async () => []))
    return { proposals, api: { proposals } as unknown as ChatApi }
  }
  const renderCount = (api: ChatApi, enabled: boolean) => {
    let count = -1
    function Harness() {
      const [value] = useProposalCount(api, enabled)
      count = value
      return null
    }
    const root = createRoot(document.getElementById('root')!)
    root.render(<Harness />)
    return { root, read: () => count }
  }

  it('polls every 5 seconds while visible and never overlaps a pending request', async () => {
    vi.useFakeTimers()
    const { proposals, api } = makeApi()
    const { root } = renderCount(api, true)
    await act(async () => { await Promise.resolve() })
    expect(proposals).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(proposals).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(proposals).toHaveBeenCalledTimes(3)
    await act(async () => root.unmount())
  })

  it('does not overlap when one request is still pending across 15 seconds', async () => {
    vi.useFakeTimers()
    let release!: (rows: readonly never[]) => void
    const pending = new Promise<readonly never[]>(resolve => { release = resolve })
    const proposals = vi.fn(() => pending)
    const api = { proposals } as unknown as ChatApi
    const { root } = renderCount(api, true)
    await act(async () => { await Promise.resolve() })
    expect(proposals).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(proposals).toHaveBeenCalledTimes(1)
    await act(async () => { release([]); await pending; await Promise.resolve() })
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(proposals).toHaveBeenCalledTimes(2)
    await act(async () => root.unmount())
  })

  it('pauses in a hidden tab and polls immediately on becoming visible', async () => {
    vi.useFakeTimers()
    const { proposals, api } = makeApi()
    const { root } = renderCount(api, true)
    await act(async () => { await Promise.resolve() })
    expect(proposals).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(proposals).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { await Promise.resolve() })
    expect(proposals).toHaveBeenCalledTimes(2)
    await act(async () => root.unmount())
  })

  it('never polls while disabled and stops after unmount', async () => {
    vi.useFakeTimers()
    const { proposals, api } = makeApi()
    const { root } = renderCount(api, false)
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(proposals).toHaveBeenCalledTimes(0)
    await act(async () => root.unmount())

    const second = makeApi()
    const mounted = renderCount(second.api, true)
    await act(async () => { await Promise.resolve() })
    expect(second.proposals).toHaveBeenCalledTimes(1)
    await act(async () => mounted.root.unmount())
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(second.proposals).toHaveBeenCalledTimes(1)
  })
})

describe('useLocalEchoes sent previews', () => {
  const image = (data: string) => [{ mediaType: 'image/png' as const, data, name: 'image.png' }]
  const imageItem = (key: string, text: string, at: number): ChatItem => ({
    kind: 'user', key, text, at, images: [{ mediaType: 'image/png', name: 'image.png' }],
  })

  const setup = async (initial: readonly ChatItem[]) => {
    let api!: ReturnType<typeof useLocalEchoes>
    function Harness({ items }: { items: readonly ChatItem[] }) {
      api = useLocalEchoes(items)
      return null
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => { root.render(<Harness items={initial} />) })
    const rerender = async (items: readonly ChatItem[]) => act(async () => { root.render(<Harness items={items} />); await Promise.resolve() })
    return { api: () => api, root, rerender }
  }

  it('binds identical text+name sends to their own matched item keys with their own data', async () => {
    const { api, root, rerender } = await setup([])
    let echo1!: ReturnType<ReturnType<typeof useLocalEchoes>['pushEcho']>
    let echo2!: ReturnType<ReturnType<typeof useLocalEchoes>['pushEcho']>
    await act(async () => {
      echo1 = api().pushEcho('look', image('AAAA'), [])
      echo2 = api().pushEcho('look', image('BBBB'), [])
      api().acceptEcho(echo1)
      api().acceptEcho(echo2)
    })
    const item1 = imageItem('u-1', 'look', 10)
    const item2 = imageItem('u-2', 'look', 20)
    await rerender([item1, item2])
    expect(api().sentPreviews.get('u-1')).toEqual(['data:image/png;base64,AAAA'])
    expect(api().sentPreviews.get('u-2')).toEqual(['data:image/png;base64,BBBB'])
    await act(async () => root.unmount())
  })

  it('preserves preview binding when two accepted echoes arrive in separate feed updates', async () => {
    const { api, root, rerender } = await setup([])
    let echo1!: ReturnType<ReturnType<typeof useLocalEchoes>['pushEcho']>
    let echo2!: ReturnType<ReturnType<typeof useLocalEchoes>['pushEcho']>
    await act(async () => {
      echo1 = api().pushEcho('look', image('AAAA'), [])
      echo2 = api().pushEcho('look', image('BBBB'), [])
      api().acceptEcho(echo1)
      api().acceptEcho(echo2)
    })
    const item1 = imageItem('u-1', 'look', 10)
    const item2 = imageItem('u-2', 'look', 20)
    // First snapshot claims echo1 and clones echo2 with the updated baselineKeys.
    await rerender([item1])
    expect(api().sentPreviews.get('u-1')).toEqual(['data:image/png;base64,AAAA'])
    // Second snapshot must still recognize echo2 as accepted and bind its preview.
    await rerender([item1, item2])
    expect(api().sentPreviews.get('u-2')).toEqual(['data:image/png;base64,BBBB'])
    await act(async () => root.unmount())
  })

  it('records nothing for a send that was never accepted', async () => {
    const { api, root, rerender } = await setup([])
    await act(async () => { api().pushEcho('look', image('AAAA'), []) })
    await rerender([imageItem('u-1', 'look', 10)])
    expect(api().sentPreviews.size).toBe(0)
    await act(async () => root.unmount())
  })

  it('records whether accept or match happens first', async () => {
    const first = await setup([])
    let echoA!: ReturnType<ReturnType<typeof useLocalEchoes>['pushEcho']>
    await act(async () => { echoA = first.api().pushEcho('one', image('AAAA'), []) })
    await first.rerender([imageItem('u-a', 'one', 10)])
    await act(async () => { first.api().acceptEcho(echoA) })
    expect(first.api().sentPreviews.get('u-a')).toEqual(['data:image/png;base64,AAAA'])
    await act(async () => first.root.unmount())

    const second = await setup([])
    let echoB!: ReturnType<ReturnType<typeof useLocalEchoes>['pushEcho']>
    await act(async () => {
      echoB = second.api().pushEcho('two', image('CCCC'), [])
      second.api().acceptEcho(echoB)
    })
    expect(second.api().sentPreviews.size).toBe(0)
    await second.rerender([imageItem('u-b', 'two', 10)])
    expect(second.api().sentPreviews.get('u-b')).toEqual(['data:image/png;base64,CCCC'])
    await act(async () => second.root.unmount())
  })

  it('evicts the oldest preview beyond the cap', async () => {
    const { api, root, rerender } = await setup([])
    const total = SENT_PREVIEW_MAX + 2
    const echoes: ReturnType<ReturnType<typeof useLocalEchoes>['pushEcho']>[] = []
    await act(async () => {
      for (let index = 0; index < total; index += 1) {
        const echo = api().pushEcho(`m${index}`, image(`D${index}`), [])
        api().acceptEcho(echo)
        echoes.push(echo)
      }
    })
    const items = echoes.map((_, index) => imageItem(`u-${index}`, `m${index}`, index))
    await rerender(items)
    expect(api().sentPreviews.size).toBe(SENT_PREVIEW_MAX)
    expect(api().sentPreviews.has('u-0')).toBe(false)
    expect(api().sentPreviews.has('u-1')).toBe(false)
    expect(api().sentPreviews.get(`u-${total - 1}`)).toEqual([`data:image/png;base64,D${total - 1}`])
    await act(async () => root.unmount())
  })
})

describe('useVisibilityPoll', () => {
  const mount = (run: (signal: AbortSignal) => Promise<unknown>, deps: readonly unknown[], enabled = true) => {
    function Harness({ d, on }: { d: readonly unknown[]; on: boolean }) {
      useVisibilityPoll(run, 5_000, on, d)
      return null
    }
    const root = createRoot(document.getElementById('root')!)
    return { root, Harness }
  }

  it('never overlaps a slow request and pauses while hidden', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = () => new Promise<void>(resolve => { release = resolve })
    const run = vi.fn((_signal: AbortSignal) => gate())
    const { root, Harness } = mount(run, ['a'])
    await act(async () => { root.render(<Harness d={['a']} on />) })
    await act(async () => { await Promise.resolve() })
    expect(run).toHaveBeenCalledTimes(1)
    // 15s pass with the first request still pending: no overlap.
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(run).toHaveBeenCalledTimes(1)
    await act(async () => { release(); await Promise.resolve() })
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(run).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { release(); await Promise.resolve() })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(run).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { await Promise.resolve() })
    expect(run).toHaveBeenCalledTimes(3)
    await act(async () => root.unmount())
  })

  it('restarts when the deps change', async () => {
    vi.useFakeTimers()
    const run = vi.fn(async (_signal: AbortSignal) => {})
    const { root, Harness } = mount(run, ['a'])
    await act(async () => { root.render(<Harness d={['a']} on />) })
    await act(async () => { await Promise.resolve() })
    expect(run).toHaveBeenCalledTimes(1)
    await act(async () => { root.render(<Harness d={['b']} on />) })
    await act(async () => { await Promise.resolve() })
    expect(run).toHaveBeenCalledTimes(2)
    await act(async () => root.unmount())
  })
})
