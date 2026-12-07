import { describe, expect, it, vi } from 'vitest'
import { dispatchRpc, type RpcRoute } from './rpc-routes.ts'

describe('dispatchRpc', () => {
  const signal = new AbortController().signal
  const formatError = (error: unknown) => ({
    code: error instanceof Error && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : 'dot/failed',
    message: error instanceof Error ? error.message : String(error),
  })

  it('dispatches active routes and syncs uiLocale before calling the handler', async () => {
    const order: string[] = []
    const routes: Record<string, RpcRoute> = {
      'chat': {
        handle: async payload => {
          order.push(`handle:${(payload as { x?: number }).x}`)
          return { ok: true, value: 'ok' }
        },
      },
    }
    const result = await dispatchRpc(routes, 'chat', { uiLocale: 'ja', x: 1 }, signal, {
      hasLocale: () => true,
      syncLocale: async locale => { order.push(`locale:${locale}`) },
      formatError,
    })
    expect(result).toEqual({ ok: true, value: 'ok' })
    expect(order).toEqual(['locale:ja', 'handle:1'])
  })

  it('skips uiLocale sync for passive routes when locale is already set, but syncs when unset', async () => {
    const synced: string[] = []
    let localeSet = true
    const routes: Record<string, RpcRoute> = {
      'board': {
        passive: true,
        handle: () => ({ ok: true, value: 'board' }),
      },
    }
    await dispatchRpc(routes, 'board', { uiLocale: 'zh' }, signal, {
      hasLocale: () => localeSet,
      syncLocale: async locale => { synced.push(locale) },
      formatError,
    })
    expect(synced).toEqual([])

    localeSet = false
    await dispatchRpc(routes, 'board', { uiLocale: 'zh' }, signal, {
      hasLocale: () => localeSet,
      syncLocale: async locale => { synced.push(locale) },
      formatError,
    })
    expect(synced).toEqual(['zh'])
  })

  it('returns not-found for unknown endpoints and Object.prototype keys', async () => {
    const routes: Record<string, RpcRoute> = {
      'ping': { handle: () => ({ ok: true, value: 'pong' }) },
    }
    for (const bad of ['missing', 'toString', 'constructor', '__proto__']) {
      expect(await dispatchRpc(routes, bad, {}, signal, { formatError })).toEqual({
        ok: false,
        error: { code: 'not-found', message: `unknown endpoint: ${bad}` },
      })
    }
  })

  it('catches handler errors, calls onError, and formats the error payload', async () => {
    const onError = vi.fn()
    const customError = Object.assign(new Error('boom'), { code: 'dot/custom' })
    const routes: Record<string, RpcRoute> = {
      'fail': { handle: () => { throw customError } },
    }
    const result = await dispatchRpc(routes, 'fail', {}, signal, { onError, formatError })
    expect(result).toEqual({ ok: false, error: { code: 'dot/custom', message: 'boom' } })
    expect(onError).toHaveBeenCalledWith('fail', customError)
  })
})
