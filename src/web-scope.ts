/**
 * Dot's own web capability. `ctx.isolate('web')` keeps the agent scope, so the
 * official `web_search` / `web_fetch` tools registered here shadow the global
 * ones for Dorothy only. Providers are registered on that isolated service,
 * never on the deployment web service.
 */
import type { Context } from '@deepseek-ai/cordis'
import { applyWebFetchTool, applyWebSearchTool, inject as toolWebServices } from '@deepseek-ai/dsh-tool-web'
import { WebError, WebRuntime, type WebFetchProvider, type WebSearchProvider } from '@deepseek-ai/dsh-web'
import { usesToolRegistry } from './dsh-compat.ts'
import {
  duckDuckGoSearch, fetchReady, fetchWithFallback, gitHubApiFetch, isolatedProviderId, isGitHubApiUrl, jinaFetch, searchReady, searchWithFallback,
  type LookupFetch, type ParentWeb,
} from './web-lookup.ts'

const SEARCH_TIMEOUT_MS = 30_000
const FETCH_TIMEOUT_MS = 30_000
const SEARCH_MAX_RESULTS = 8
const SEARCH_MAX_QUERIES = 4
const SEARCH_SUMMARY_MAX = 800
const FETCH_MAX_CHARS = 200_000
const GITHUB_COOLDOWN_MS = 10 * 60_000

function parentWeb(ctx: Context): ParentWeb | undefined {
  try {
    const web = typeof ctx.get === 'function'
      ? ctx.get('web' as never) as ParentWeb | undefined
      : (ctx as Context & { web?: ParentWeb }).web
    return web && typeof web === 'object' ? web : undefined
  } catch {
    return undefined
  }
}

function canDelegateSearch(parent: ParentWeb | undefined): boolean {
  return typeof parent?.selectSearchProvider === 'function' && typeof parent.search === 'function'
}

function canDelegateFetch(parent: ParentWeb | undefined): boolean {
  return typeof parent?.selectFetchProvider === 'function' && typeof parent.fetch === 'function'
}

function dotSearchProvider(parent: ParentWeb | undefined, fetch: LookupFetch = globalThis.fetch.bind(globalThis)): WebSearchProvider | undefined {
  const pinned = process.env.DSH_WEB_SEARCH_PROVIDER?.trim() || undefined
  const id = isolatedProviderId(pinned, 'duckduckgo', canDelegateSearch(parent))
  if (!id) return undefined
  return {
    id,
    available: () => true,
    ready: llmProvider => searchReady(parent, llmProvider),
    search: (request, signal) => searchWithFallback(parent, request, signal, () => duckDuckGoSearch(request.query, {
      fetch, signal, timeoutMs: SEARCH_TIMEOUT_MS, maxResults: request.maxResults,
    }), pinned),
  }
}

export function dotFetchProvider(parent: ParentWeb | undefined, fetch: LookupFetch = globalThis.fetch.bind(globalThis), now: () => number = Date.now): WebFetchProvider | undefined {
  const pinned = process.env.DSH_WEB_FETCH_PROVIDER?.trim() || undefined
  const id = isolatedProviderId(pinned, 'jina', canDelegateFetch(parent))
  if (!id) return undefined
  let githubCooldownUntil = 0
  return {
    id,
    available: () => true,
    ready: llmProvider => fetchReady(parent, llmProvider),
    fetch: async (request, signal) => {
      if (!pinned && isGitHubApiUrl(request.url)) {
        let directError: WebError
        if (now() < githubCooldownUntil) {
          directError = new WebError('GitHub API requests are cooling down after a forbidden or rate-limited response', 'WEB_PROVIDER_ERROR')
        } else {
          const direct = await gitHubApiFetch(request.url, { fetch, signal, maxChars: FETCH_MAX_CHARS })
          if (direct?.ok) return direct.result
          if (direct?.cooldown) githubCooldownUntil = now() + GITHUB_COOLDOWN_MS
          directError = new WebError(direct?.message ?? 'GitHub API URL must not carry credentials', 'WEB_PROVIDER_ERROR')
        }
        return fetchWithFallback(parent, request, signal, () => { throw directError }, pinned)
      }
      return fetchWithFallback(parent, request, signal, () => jinaFetch(request.url, {
        fetch, signal, timeoutMs: FETCH_TIMEOUT_MS, maxChars: FETCH_MAX_CHARS,
      }), pinned)
    },
  }
}

/** Start Dorothy's web tools. No-op outside a Cordis context, so unit fixtures that only compile schemas stay quiet. */
export function installDotWeb(ctx: Context): void {
  if (typeof ctx.isolate !== 'function') return
  const parent = parentWeb(ctx)
  const scoped = ctx.isolate('web')
  new WebRuntime(scoped, {
    searchProvider: { get: () => undefined },
    fetchProvider: { get: () => undefined },
  } as never)
  const search = dotSearchProvider(parent)
  const fetchProvider = dotFetchProvider(parent)
  if (search) scoped.web.registerSearchProvider(search)
  if (fetchProvider) scoped.web.registerFetchProvider(fetchProvider)
  let fetchTools: { get?(name: string, scope?: unknown): unknown } | undefined
  const fetchOffered = usesToolRegistry((scoped as Context & { tools?: unknown }).tools as never) || (Array.isArray(toolWebServices) && toolWebServices.includes('agents'))
    ? ((scope: unknown) => fetchTools?.get?.('web_fetch', scope) !== undefined)
    : true
  applyWebSearchTool(scoped, SEARCH_MAX_RESULTS, SEARCH_MAX_QUERIES, SEARCH_SUMMARY_MAX, SEARCH_TIMEOUT_MS, fetchOffered as never)
  fetchTools = applyWebFetchTool(scoped, FETCH_TIMEOUT_MS, FETCH_MAX_CHARS) as typeof fetchTools
}
