import { act } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { TrajectoryView } from './contracts.ts'
import { TrajectoryPanel, type TrajectoryApi } from './trajectory-panel.tsx'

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

const emptyView: TrajectoryView = { turns: [], earlier: 0 }

describe('TrajectoryPanel polling lifecycle', () => {
  it('pauses 3s running polls while hidden and resumes immediately when visible', async () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    const trajectory = vi.fn(async () => emptyView)
    const api: TrajectoryApi = {
      trajectory,
      reflectionRuns: vi.fn(async () => []),
      reflectionTrajectory: vi.fn(async () => emptyView),
    }
    const root = createRoot(document.getElementById('root')!)

    await act(async () => { root.render(<TrajectoryPanel locale="en" api={api} rev={1} running />) })
    await act(async () => { await Promise.resolve() })
    expect(trajectory).toHaveBeenCalledTimes(1)

    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    expect(trajectory).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(trajectory).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { await Promise.resolve() })
    expect(trajectory).toHaveBeenCalledTimes(3)

    await act(async () => root.unmount())
  })

  it('pauses live trajectory polling while inspecting an archived reflection pass', async () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    const trajectory = vi.fn(async () => emptyView)
    const api: TrajectoryApi = {
      trajectory,
      reflectionRuns: vi.fn(async () => [{ sessionId: 'ref-1', startedAt: 1000, endedAt: 2000, ok: true }]),
      reflectionTrajectory: vi.fn(async () => emptyView),
    }
    const root = createRoot(document.getElementById('root')!)

    await act(async () => { root.render(<TrajectoryPanel locale="en" api={api} rev={1} running />) })
    await act(async () => { await Promise.resolve() })
    expect(trajectory).toHaveBeenCalledTimes(1)

    const toggle = document.querySelector<HTMLButtonElement>('.dsh-dot-tr-reflection-toggle')!
    await act(async () => { toggle.click() })
    await act(async () => { await Promise.resolve() })
    const runBtn = document.querySelector<HTMLButtonElement>('.dsh-dot-tr-run')!
    await act(async () => { runBtn.click() })
    await act(async () => { await Promise.resolve() })
    const callsWhenArchived = trajectory.mock.calls.length

    await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
    expect(trajectory).toHaveBeenCalledTimes(callsWhenArchived)

    await act(async () => root.unmount())
  })
})
