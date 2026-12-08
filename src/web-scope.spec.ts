import { describe, expect, it } from 'vitest'
import { WebRuntime } from '@deepseek-ai/dsh-web'
import { dotFetchProvider, installDotWeb } from './web-scope.ts'
import type { LookupFetch } from './web-lookup.ts'

const html = '<a class="result__a" href="https://example.com/docs">Example</a>'

function scopeFixture(parent?: object) {
  let isolated: WebRuntime | undefined
  const ctx = {
    ...(parent ? { web: parent } : {}),
    isolate(name: string) {
      expect(name).toBe('web')
      const scoped = {
        web: undefined as WebRuntime | undefined,
        effect(work: () => Iterator<unknown>) {
          const iterator = work()
          if (!iterator || typeof iterator.next !== 'function') return () => {}
          const cleanups: Array<() => void> = []
          let step = iterator.next()
          while (!step.done) {
            if (typeof step.value === 'function') cleanups.push(step.value as () => void)
            step = iterator.next()
          }
          return () => { for (const cleanup of cleanups.reverse()) cleanup() }
        },
        reflect: { provide(_name: string, service: WebRuntime) { scoped.web = service; isolated = service } },
        events: { dispatch() { return [] } },
        systemPrompt: {
          getSectionOrder() { return 50 },
          section() { return () => {} },
        },
        tools: {
          get() { return { name: 'present' } },
          register(definition: { name?: string }) {
            expect(['web_search', 'web_fetch']).toContain(definition.name)
            return () => {}
          },
        },
      }
      return scoped
    },
  }
  return {
    ctx,
    runtime() {
      if (!isolated) throw new Error('web runtime was not installed')
      return isolated
    },
  }
}

async function withPins(search: string | undefined, fetchPin: string | undefined, run: () => Promise<void>): Promise<void> {
  const previousSearch = process.env.DSH_WEB_SEARCH_PROVIDER
  const previousFetch = process.env.DSH_WEB_FETCH_PROVIDER
  if (search === undefined) delete process.env.DSH_WEB_SEARCH_PROVIDER
  else process.env.DSH_WEB_SEARCH_PROVIDER = search
  if (fetchPin === undefined) delete process.env.DSH_WEB_FETCH_PROVIDER
  else process.env.DSH_WEB_FETCH_PROVIDER = fetchPin
  try {
    await run()
  } finally {
    if (previousSearch === undefined) delete process.env.DSH_WEB_SEARCH_PROVIDER
    else process.env.DSH_WEB_SEARCH_PROVIDER = previousSearch
    if (previousFetch === undefined) delete process.env.DSH_WEB_FETCH_PROVIDER
    else process.env.DSH_WEB_FETCH_PROVIDER = previousFetch
  }
}

async function withFetchSpy(run: (calls: string[]) => Promise<void>, body = 'unused'): Promise<void> {
  const calls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } })
  }) as typeof fetch
  try {
    await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

describe('dot web scope', () => {
  it('registers the fallback providers on an isolated web service and leaves the parent registry alone', async () => {
    const parentCalls: string[] = []
    await withPins(undefined, undefined, async () => {
      const { ctx, runtime } = scopeFixture({
        registerSearchProvider() { parentCalls.push('search') },
        registerFetchProvider() { parentCalls.push('fetch') },
        selectSearchProvider() { throw Object.assign(new Error('none'), { code: 'WEB_PROVIDER_UNAVAILABLE' }) },
        selectFetchProvider() { throw Object.assign(new Error('none'), { code: 'WEB_PROVIDER_UNAVAILABLE' }) },
      })
      installDotWeb(ctx as never)
      expect(parentCalls).toEqual([])
      expect(runtime()['selectSearchProvider']().id).toBe('duckduckgo')
      expect(runtime()['selectFetchProvider']().id).toBe('jina')
    })
  })

  it('reports a missing search pin instead of running DuckDuckGo when no parent web service exists', async () => {
    await withPins('configured-but-missing', undefined, async () => {
      await withFetchSpy(async calls => {
        const { ctx, runtime } = scopeFixture()
        installDotWeb(ctx as never)
        await expect(runtime().search({ query: 'example' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' })
        expect(calls).toEqual([])
      })
    })
  })

  it('reports a missing fetch pin instead of running Jina when no parent web service exists', async () => {
    await withPins(undefined, 'configured-but-missing', async () => {
      await withFetchSpy(async calls => {
        const { ctx, runtime } = scopeFixture()
        installDotWeb(ctx as never)
        await expect(runtime().fetch({ url: 'https://example.com' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' })
        expect(calls).toEqual([])
      })
    })
  })

  it('does not replace an explicit pin when the parent has no usable provider', async () => {
    await withPins('configured-but-missing', 'configured-but-missing', async () => {
      await withFetchSpy(async calls => {
        const unavailable = () => { throw Object.assign(new Error('none'), { code: 'WEB_PROVIDER_UNAVAILABLE' }) }
        const { ctx, runtime } = scopeFixture({
          selectSearchProvider: unavailable,
          search: async () => { throw new Error('should not run') },
          selectFetchProvider: unavailable,
          fetch: async () => { throw new Error('should not run') },
        })
        installDotWeb(ctx as never)
        await expect(runtime().search({ query: 'example' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_UNAVAILABLE' })
        await expect(runtime().fetch({ url: 'https://example.com' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_UNAVAILABLE' })
        expect(calls).toEqual([])
      })
    })
  })

  it('delegates an explicit pin to the parent and still falls back only when nothing is pinned', async () => {
    await withPins('configured', 'configured-fetch', async () => {
      await withFetchSpy(async calls => {
        const { ctx, runtime } = scopeFixture({
          selectSearchProvider: () => ({ id: 'configured' }),
          search: async () => ({ sources: [{ url: 'https://example.com', title: 'Parent' }], truncated: false }),
          selectFetchProvider: () => ({ id: 'configured-fetch' }),
          fetch: async () => ({ url: 'https://example.com/page', statusCode: 200, body: { kind: 'text', content: 'parent' }, truncated: false }),
        })
        installDotWeb(ctx as never)
        expect(runtime()['selectSearchProvider']().id).toBe('configured')
        expect(runtime()['selectFetchProvider']().id).toBe('configured-fetch')
        await expect(runtime().search({ query: 'example' })).resolves.toMatchObject({ sources: [{ title: 'Parent' }] })
        await expect(runtime().fetch({ url: 'https://example.com' })).resolves.toMatchObject({ body: { content: 'parent' } })
        expect(calls).toEqual([])
      })
    })
    await withPins(undefined, undefined, async () => {
      await withFetchSpy(async calls => {
        const unavailable = () => { throw Object.assign(new Error('none'), { code: 'WEB_PROVIDER_UNAVAILABLE' }) }
        const { ctx, runtime } = scopeFixture({
          selectSearchProvider: unavailable,
          search: async () => { throw new Error('should not run') },
        })
        installDotWeb(ctx as never)
        await expect(runtime().search({ query: 'example docs' })).resolves.toMatchObject({ sources: [{ url: 'https://example.com/docs' }] })
        expect(calls).toEqual(['https://html.duckduckgo.com/html/?q=example+docs'])
      }, html)
    })
  })

  it('fetches api.github.com directly with compacted JSON and never calls Jina', async () => {
    await withPins(undefined, undefined, async () => {
      const calls: string[] = []
      const original = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        calls.push(url)
        if (url === 'https://api.github.com/repos/o/r/issues/5') {
          return new Response(JSON.stringify({ number: 5, title: 'Bug', node_id: 'I_x', user: { login: 'octo', avatar_url: 'a', type: 'User' } }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response('Title: Jina\n\nMarkdown Content:\nfallback', { status: 200, headers: { 'content-type': 'text/plain' } })
      }) as typeof fetch
      try {
        const unavailable = () => { throw Object.assign(new Error('none'), { code: 'WEB_PROVIDER_UNAVAILABLE' }) }
        const { ctx, runtime } = scopeFixture({
          selectFetchProvider: unavailable,
          fetch: async () => { throw new Error('should not run') },
        })
        installDotWeb(ctx as never)
        const result = await runtime().fetch({ url: 'https://api.github.com/repos/o/r/issues/5' })
        expect(result.url).toBe('https://api.github.com/repos/o/r/issues/5')
        expect(result.body).toEqual({ kind: 'text', content: JSON.stringify({ number: 5, title: 'Bug', user: 'octo' }, null, 1) })
        expect(calls).toEqual(['https://api.github.com/repos/o/r/issues/5'])
      } finally {
        globalThis.fetch = original
      }
    })
  })

  it('does not fall back to Jina when the GitHub API refuses and leaves other hosts untouched', async () => {
    await withPins(undefined, undefined, async () => {
      const calls: string[] = []
      const original = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        calls.push(url)
        if (url.startsWith('https://api.github.com/')) return new Response('rate limited', { status: 403 })
        return new Response('Title: Page\n\nMarkdown Content:\nbody', { status: 200, headers: { 'content-type': 'text/plain' } })
      }) as typeof fetch
      try {
        const parentResult = async (request: { url: string }) => ({ url: request.url, statusCode: 200, body: { kind: 'text' as const, content: 'from-parent' }, truncated: false })
        const delegated = scopeFixture({
          selectFetchProvider: () => ({ id: 'parent-fetch' }),
          fetch: parentResult,
        })
        installDotWeb(delegated.ctx as never)
        const viaParent = await delegated.runtime().fetch({ url: 'https://api.github.com/rate_limit' })
        expect(viaParent.body).toEqual({ kind: 'text', content: 'from-parent' })
        expect(calls).toEqual(['https://api.github.com/rate_limit'])

        calls.length = 0
        const unavailable = () => { throw Object.assign(new Error('none'), { code: 'WEB_PROVIDER_UNAVAILABLE' }) }
        const { ctx, runtime } = scopeFixture({
          selectFetchProvider: unavailable,
          fetch: async () => { throw new Error('should not run') },
        })
        installDotWeb(ctx as never)
        await expect(runtime().fetch({ url: 'https://api.github.com/rate_limit' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
        expect(calls).toEqual(['https://api.github.com/rate_limit'])
        calls.length = 0
        const other = await runtime().fetch({ url: 'https://example.com/page' })
        expect(other.body).toEqual({ kind: 'text', content: 'Title: Page\n\nMarkdown Content:\nbody' })
        expect(calls).toEqual(['https://r.jina.ai/https://example.com/page'])
      } finally {
        globalThis.fetch = original
      }
    })
  })

  it('skips the direct GitHub attempt during the cooldown after a 403, then retries', async () => {
    await withPins(undefined, undefined, async () => {
      let time = 1_000_000
      const calls: string[] = []
      const fetch: LookupFetch = async input => {
        calls.push(input)
        if (input.startsWith('https://api.github.com/')) return new Response('forbidden', { status: 403 })
        return new Response('Title: Page\n\nMarkdown Content:\nbody', { status: 200, headers: { 'content-type': 'text/plain' } })
      }
      const parentCalls: string[] = []
      const parent = {
        selectFetchProvider: () => ({ id: 'parent-fetch' }),
        fetch: async (request: { url: string }) => {
          parentCalls.push(request.url)
          return { url: request.url, statusCode: 200, body: { kind: 'text' as const, content: 'from-parent' }, truncated: false }
        },
      }
      const provider = dotFetchProvider(parent, fetch, () => time)!
      const first = await provider.fetch({ url: 'https://api.github.com/rate_limit' }, undefined)
      expect(first.body).toEqual({ kind: 'text', content: 'from-parent' })
      expect(calls).toEqual(['https://api.github.com/rate_limit'])
      expect(parentCalls).toEqual(['https://api.github.com/rate_limit'])

      calls.length = 0
      const second = await provider.fetch({ url: 'https://api.github.com/cooled' }, undefined)
      expect(second.body).toEqual({ kind: 'text', content: 'from-parent' })
      expect(calls).toEqual([])
      expect(parentCalls).toEqual(['https://api.github.com/rate_limit', 'https://api.github.com/cooled'])

      time += 10 * 60_000 + 1
      calls.length = 0
      await provider.fetch({ url: 'https://api.github.com/again' }, undefined)
      expect(calls[0]).toBe('https://api.github.com/again')
    })
  })

  it('tries the direct GitHub attempt again after a one-off miss like a 404 without using Jina', async () => {
    await withPins(undefined, undefined, async () => {
      const calls: string[] = []
      const fetch: LookupFetch = async input => {
        calls.push(input)
        if (input.startsWith('https://api.github.com/')) return new Response('not found', { status: 404 })
        return new Response('Title: Page\n\nMarkdown Content:\nbody', { status: 200 })
      }
      const provider = dotFetchProvider(undefined, fetch, () => 0)!
      await expect(provider.fetch({ url: 'https://api.github.com/missing' }, undefined)).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
      calls.length = 0
      await expect(provider.fetch({ url: 'https://api.github.com/also-missing' }, undefined)).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
      expect(calls).toEqual(['https://api.github.com/also-missing'])
    })
  })

  it('propagates a caller abort without cooldown or fallback', async () => {
    await withPins(undefined, undefined, async () => {
      const calls: string[] = []
      const fetch: LookupFetch = async input => {
        calls.push(input)
        return new Response('{}')
      }
      const provider = dotFetchProvider(undefined, fetch, () => 0)!
      await expect(provider.fetch({ url: 'https://api.github.com/x' }, AbortSignal.abort())).rejects.toMatchObject({ code: 'WEB_ABORTED' })
      expect(calls).toEqual([])
      // No cooldown was armed: the next call still tries the direct path first.
      await provider.fetch({ url: 'https://api.github.com/y' }, undefined)
      expect(calls[0]).toBe('https://api.github.com/y')
    })
  })

  it('respects an explicit fetch pin for api.github.com across delegation and unavailability', async () => {
    await withPins(undefined, 'configured-fetch', async () => {
      await withFetchSpy(async calls => {
        const delegated = scopeFixture({
          selectFetchProvider: () => ({ id: 'configured-fetch' }),
          fetch: async () => ({ url: 'https://api.github.com/repos/o/r/issues/5', statusCode: 200, body: { kind: 'text', content: 'from-parent' }, truncated: false }),
        })
        installDotWeb(delegated.ctx as never)
        await expect(delegated.runtime().fetch({ url: 'https://api.github.com/repos/o/r/issues/5' })).resolves.toMatchObject({ body: { content: 'from-parent' } })

        const unavailable = scopeFixture({
          selectFetchProvider: () => { throw Object.assign(new Error('none'), { code: 'WEB_PROVIDER_UNAVAILABLE' }) },
          fetch: async () => { throw new Error('should not run') },
        })
        installDotWeb(unavailable.ctx as never)
        await expect(unavailable.runtime().fetch({ url: 'https://api.github.com/repos/o/r/issues/5' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_UNAVAILABLE' })

        const missingParent = scopeFixture()
        installDotWeb(missingParent.ctx as never)
        await expect(missingParent.runtime().fetch({ url: 'https://api.github.com/repos/o/r/issues/5' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' })

        expect(calls).toEqual([])
      })
    })
  })

  it('compacts >200k PR lists via dotFetchProvider without falling back to Jina', async () => {
    await withPins(undefined, undefined, async () => {
      const calls: string[] = []
      const noiseRepo = {
        id: 1, node_id: 'R_1', name: 'r', full_name: 'o/r',
        owner: { login: 'o', avatar_url: 'a', type: 'User' },
        description: 'd'.repeat(3_500),
        pulls_url: 'https://api.github.com/repos/o/r/pulls{/number}',
      }
      const prs = Array.from({ length: 35 }, (_, idx) => ({
        number: idx + 1,
        title: `PR ${idx + 1}`,
        state: 'open',
        url: `https://api.github.com/repos/o/r/pulls/${idx + 1}`,
        html_url: `https://github.com/o/r/pull/${idx + 1}`,
        user: { login: `u${idx + 1}`, avatar_url: 'a', type: 'User' },
        head: { ref: `feat/${idx + 1}`, sha: `s${idx + 1}`, repo: noiseRepo },
        base: { ref: 'dev', sha: 'base', repo: noiseRepo },
      }))
      const raw = JSON.stringify(prs)
      expect(raw.length).toBeGreaterThan(200_000)

      const fetch: LookupFetch = async input => {
        calls.push(input)
        return new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const provider = dotFetchProvider(undefined, fetch, () => 0)!
      const result = await provider.fetch({ url: 'https://api.github.com/repos/o/r/pulls' }, undefined)
      expect(calls).toEqual(['https://api.github.com/repos/o/r/pulls'])
      expect(result.truncated).toBe(false)
      expect(result.body.kind).toBe('text')
      const parsed = JSON.parse((result.body as { content: string }).content) as Array<{ number: number }>
      expect(parsed).toHaveLength(35)
    })
  })
})
