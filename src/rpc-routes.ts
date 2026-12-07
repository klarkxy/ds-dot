/**
 * Declarative RPC route dispatch for Dorothy's host RPC channel.
 * Co-locates each route's `passive` flag with its handler so passive-endpoint
 * locale skipping stays a single source of truth instead of a parallel Set.
 */

type RpcResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

type RpcHandler = (payload: unknown, signal: AbortSignal) => RpcResult | Promise<RpcResult>

export interface RpcRoute {
  readonly passive?: true
  readonly handle: RpcHandler
}

interface RpcDispatchOptions {
  readonly syncLocale?: (locale: string) => Promise<unknown>
  readonly hasLocale?: () => boolean
  readonly onError?: (endpoint: string, error: unknown) => void
  readonly formatError: (error: unknown) => { readonly code: string; readonly message: string }
}

function readUiLocale(payload: unknown): string | undefined {
  if (payload === null || typeof payload !== 'object') return undefined
  const value = (payload as Record<string, unknown>).uiLocale
  return typeof value === 'string' && value.trim() ? value : undefined
}

export async function dispatchRpc(
  routes: Readonly<Record<string, RpcRoute>>,
  endpoint: string,
  payload: unknown,
  signal: AbortSignal,
  options: RpcDispatchOptions,
): Promise<RpcResult> {
  try {
    const route = Object.hasOwn(routes, endpoint) ? routes[endpoint] : undefined
    const reqLocale = readUiLocale(payload)
    if (reqLocale && options.syncLocale && (!route?.passive || !options.hasLocale?.())) {
      await options.syncLocale(reqLocale)
    }
    if (!route) return { ok: false, error: { code: 'not-found', message: `unknown endpoint: ${endpoint}` } }
    return await route.handle(payload, signal)
  } catch (error) {
    options.onError?.(endpoint, error)
    return { ok: false, error: options.formatError(error) }
  }
}
