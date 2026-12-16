import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { inject as toolWebInject } from '@deepseek-ai/dsh-tool-web'
import { apply as applyDeepView } from '@klarkxy/dsh-deep-view'
import { describe, expect, it, vi } from 'vitest'
import { DotCapabilities } from './capabilities.ts'
import * as clientPlugin from './client.tsx'
import { DEFAULT_SETTINGS } from './contracts.ts'
import { dotDocumentTool, dotNativeToolRoot, hostToolEntries, modelCatalogReader } from './dsh-compat.ts'
import { bindHost } from './host.ts'
import { sealChildSession } from './peer.ts'
import { restrictInheritedTools } from './tool-scope.ts'
import { credentialToolGuard, DOT_INHERITED_ALLOW, inject as toolsInject } from './tools.ts'
import { installDotWeb } from './web-scope.ts'

describe('DSH release-candidate compatibility', () => {
  it('starts the Deep View the bundle mounts on an rc.2 host whose unscoped tool lookup throws', async () => {
    // With no unscoped root selected, rc.2 dsh-tools throws on an unscoped get() while register() still works.
    const unavailable = () => { throw Object.assign(new Error('No tool registry root is selected'), { code: 'TOOL_REGISTRY_UNAVAILABLE' }) }
    const tools = new Map<string, unknown>()
    const host = {
      agents: { get: () => undefined, list: () => [], roots: () => [] },
      sessionController: { resolveAgent: async () => ({}) },
      sessions: { flush: async () => true },
      logger: { warn() {} },
      tools: { get: unavailable, register: (tool: { name: string }) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
      skills: { register: () => () => {} },
      webServer: { register: () => () => {} },
      systemPrompt: { section: () => () => {}, context: () => () => {} },
      effect: (setup: () => unknown) => { setup() },
      provide() {},
      on: () => () => {},
    }
    await applyDeepView(host as never)
    expect([...tools.keys()]).toEqual(expect.arrayContaining(['show_view', 'ask_view', 'show_canvas']))
  })

  it('reads the rc.1 model controller and keeps the rc.5 catalog path', async () => {
    const catalog = { default: { provider: 'provider-a', model: 'a' }, groups: [{ id: 'provider-a', models: [{ id: 'a', name: 'Example', reasoning: { efforts: [{ id: 'low' }, { id: '' }, { id: 7 }, { id: 'high' }], defaultEffort: 'high' } }] }] }
    const sessionController = { modelCatalog: vi.fn(async () => catalog) }
    const modelController = { catalog: vi.fn(async () => catalog) }
    const modern = bindHost(name => ({ modelController, sessionController })[name as 'modelController' | 'sessionController'])
    expect(await modern.listModels()).toEqual({
      fallback: { provider: 'provider-a', model: 'a' }, models: [{ provider: 'provider-a', model: 'a', name: 'Example', efforts: ['low', 'high'], defaultEffort: 'high' }],
    })
    expect(sessionController.modelCatalog).not.toHaveBeenCalled()
    expect(modelController.catalog).toHaveBeenCalledOnce()
    const legacy = bindHost(name => name === 'sessionController' ? sessionController : undefined)
    expect(await legacy.listModels()).toEqual(await modern.listModels())
    expect(sessionController.modelCatalog).toHaveBeenCalledOnce()
    modelController.catalog.mockRejectedValueOnce(Error('permission denied'))
    await expect(modern.listModels()).rejects.toThrow('permission denied')
    expect(sessionController.modelCatalog).toHaveBeenCalledOnce()
    const browser = { marker: 'remote.models', async catalog() { return this.marker } }
    expect(await modelCatalogReader(browser, { modelCatalog: async () => 'legacy' })?.()).toBe('remote.models')
  })

  it('forwards a reasoning effort to session model selection', async () => {
    const selectModel = vi.fn(async () => undefined)
    const host = bindHost(name => name === 'sessionController' ? { selectModel } : undefined)
    await host.selectModel('session-1', { provider: 'provider-a', model: 'a', reasoningEffort: 'low' })
    expect(selectModel).toHaveBeenLastCalledWith({ sessionId: 'session-1', provider: 'provider-a', model: 'a', reasoningEffort: 'low' })
    await host.selectModel('session-1', { provider: 'provider-a', model: 'a' })
    expect(selectModel).toHaveBeenLastCalledWith({ sessionId: 'session-1', provider: 'provider-a', model: 'a' })
  })

  it.each(['native', 'ptc'] as const)('preserves an exact inherited allow mask on a %s rc.1 root', mode => {
    const layers = new Set<readonly string[]>()
    const known = new Set(['read', 'write', 'document_convert'])
    const tools = {
      setRoot() {},
      getAll: vi.fn(() => (mode === 'ptc' ? ['run_code'] : [...known]).map(name => ({ name }))),
      restrict({ allow }: { allow: readonly string[] }) {
        if (allow.some(name => !known.has(name))) throw Error('unknown inherited tool')
        layers.add(allow)
        expect(allow.includes('write')).toBe(false)
        if (allow.length === 1) expect([...layers].some(layer => layer.length === 0)).toBe(true)
        return () => { layers.delete(allow) }
      },
    }
    const release = restrictInheritedTools({ tools }, ['read', 'document_convert', 'absent', 'run_code'], {})
    expect([...layers]).toEqual([['read', 'document_convert']])
    expect(tools.getAll).not.toHaveBeenCalled()
    expect(hostToolEntries(tools).some(tool => tool.name === 'run_code')).toBe(false)
    release()
    expect([...layers]).toEqual([])
  })

  it('keeps child-session restrictions even when root declarations only show run_code', () => {
    const restrict = vi.fn(() => () => {})
    const childGuard = vi.fn()
    const guard = vi.fn((fn: (exec: { name: string }) => string | undefined) => { childGuard.mockImplementation(fn); return () => {} })
    const agent = {
      session: { id: 'worker' },
      ctx: {
        tools: { setRoot() {}, getAll: () => [{ name: 'run_code' }], restrict, guard, register: vi.fn(() => () => {}) },
        on: vi.fn(() => () => {}),
        systemPrompt: { section: vi.fn(() => () => {}) },
      },
    }
    expect(sealChildSession(agent, async () => 'sent', new Set()).applied).toBe(true)
    expect(restrict).toHaveBeenCalledWith({ deny: expect.arrayContaining(['subagent', 'workflow']) })
    expect(childGuard({ name: 'workflow' })).toContain('cannot spawn')
    expect(childGuard({ name: 'read' })).toBeUndefined()
  })

  it('selects matching preset rows and keeps approved document reads and safety checks coherent', () => {
    const modern = { setRoot() {}, getAll: () => [] }
    expect(dotDocumentTool(modern).name).toBe('@deepseek-ai/dsh-tool-document')
    expect(dotDocumentTool(undefined).name).toBe('@deepseek-ai/dsh-tool-office')
    expect(dotNativeToolRoot(modern)).toHaveLength(1)
    expect(dotNativeToolRoot(undefined)).toEqual([])
    expect(DOT_INHERITED_ALLOW).toEqual(expect.arrayContaining(['office_convert', 'office_render', 'document_convert', 'document_render']))
    expect(DOT_INHERITED_ALLOW).not.toContain('document_recalculate')
    const root = process.cwd()
    for (const name of ['office_render', 'office_convert', 'document_render', 'document_convert', 'document_recalculate']) {
      expect(credentialToolGuard({ name, arguments: { input: join(root, 'README.md') } }, root, [root])).toBeUndefined()
      expect(credentialToolGuard({ name, arguments: { input: join(root, '.env') } }, root, [root])).toBeDefined()
    }
  })

  it.each(['rc1', 'rc5'] as const)('reads %s client model catalog through Cordis without uninjected remote sub-service throws', async mode => {
    const ctx = new Context()
    let renderMain: ((props: Record<string, unknown>) => { props: { api: { models(): Promise<unknown> } } }) | undefined
    const slots = {
      inject: (_key: string, cb: () => (() => void) | void) => cb() ?? (() => {}),
      register: (spec: Record<string, unknown>, render: unknown) => {
        if (spec.name === 'main') renderMain = render as typeof renderMain
        return () => {}
      },
    }
    const fibers = [
      ctx.plugin({
        name: 'host-services',
        apply(host) {
          host.provide('slots' as never, slots as never)
          host.provide('locale' as never, { getSnapshot: () => ({ active: 'en' }), subscribe: () => () => {} } as never)
          host.provide('uiWorkspace' as never, { openSession: () => {} } as never)
          host.provide('connection' as never, { rpc: { call: async () => ({ ok: true, value: undefined }) } } as never)
          host.provide('remote' as never, {} as never)
        },
      }, undefined),
      ctx.plugin({
        name: 'remote-subservice',
        apply(host) {
          if (mode === 'rc1') {
            host.provide('remote.models' as never, { catalog: async () => ({ source: 'remote.models' }) } as never)
          } else {
            host.provide('remote.session' as never, { modelCatalog: async () => ({ source: 'remote.session' }) } as never)
          }
        },
      }, undefined),
      ctx.plugin(clientPlugin as never, undefined as never),
    ]
    await Promise.all(fibers)
    try {
      expect(renderMain).toBeTypeOf('function')
      const api = renderMain!({}).props.api
      await expect(api.models()).resolves.toEqual({ source: mode === 'rc1' ? 'remote.models' : 'remote.session' })
    } finally {
      await Promise.all(fibers.reverse().map(fiber => fiber.dispose()))
    }
  })

  it('keeps global MCP and plugin capabilities visible and grantable on a PTC-default rc.1 host', async () => {
    const tools = {
      setRoot() {},
      getAll: (scope?: unknown) => scope === undefined
        ? [{ name: 'run_code' }]
        : [
          { name: 'read', description: 'Read a file' },
          { name: 'schedule_list', description: 'List schedules' },
          { name: 'schedule_create', description: 'Create schedule' },
          { name: 'skill', description: 'Run skill' },
          { name: 'mcp__exa__search', description: 'Search via Exa' },
          { name: 'custom_plugin_tool', description: 'Third-party plugin tool' },
          { name: 'mcp__github__repo_info', description: 'Dot-local GitHub' },
        ],
      get: () => undefined,
      register: () => () => {},
      restrict: vi.fn(() => () => {}),
    }
    const caps = new DotCapabilities({
      tools: () => tools as never,
      mcpManager: () => ({ list: () => [{ name: 'exa' }] }),
      pluginManager: () => undefined,
      settings: () => ({
        ...DEFAULT_SETTINGS,
        mcpServers: { github: { url: 'https://mcp.example/github', enabled: true } },
        capabilities: { grants: { 'mcp:exa': 'auto', 'tool:custom_plugin_tool': 'auto' } },
      }),
      locked: ['read'],
      presetDefs: async () => hostToolEntries(tools, { preset: 'dot' }),
    })
    const { groups } = await caps.catalog()
    const exa = groups.find(g => g.id === 'mcp:exa')
    expect(exa?.missing).toBeUndefined()
    expect(exa?.tools.map(t => t.name)).toEqual(['mcp__exa__search'])
    const github = groups.find(g => g.id === 'mcp:github')
    expect(github?.scope).toBe('dot')
    expect(github?.tools.map(t => t.name)).toEqual(['mcp__github__repo_info'])
    // Preset built-ins (schedule_*, skill) stay exclusively in builtin:* groups, never duplicated as extras.
    const flatGroups = (list: typeof groups): typeof groups => list.flatMap(g => [g, ...flatGroups(g.children ?? [])])
    const scheduleOccurrences = flatGroups(groups).filter(g => g.tools.some(t => t.name === 'schedule_list'))
    expect(scheduleOccurrences.map(g => g.id)).toEqual(['builtin:schedule'])
    expect(scheduleOccurrences[0]?.tools.find(t => t.name === 'schedule_list')?.description).toBe('List schedules')
    const resolved = await caps.resolve()
    expect(resolved.has('mcp__exa__search')).toBe(true)
    expect(resolved.has('custom_plugin_tool')).toBe(true)
    const applied = await caps.applyToAgent({ tools, on: () => () => {} }, { session: { id: 'dot-seg-1' } })
    expect(applied.has('mcp__exa__search')).toBe(true)
    expect(applied.has('custom_plugin_tool')).toBe(true)
  })

  it('propagates non-web dsh-tool-web inject services and reads parent web via ctx.get in Cordis', async () => {
    const expected = (Array.isArray(toolWebInject) ? toolWebInject : []).filter(svc => svc !== 'web')
    for (const svc of expected) expect(toolsInject).toContain(svc)
    expect(toolsInject).not.toContain('web')

    const ctx = new Context()
    const parentSearch = vi.fn(async () => ({ sources: [], truncated: false }))
    const parentWeb = {
      selectSearchProvider: () => ({ id: 'parent', available: () => true, search: parentSearch }),
      searchReady: async () => true,
      search: parentSearch,
    }
    let runWebSearch: ((args: { queries: string[] }, exec: { signal: AbortSignal }) => Promise<unknown>) | undefined
    const fibers = [
      ctx.plugin({
        name: 'parent-web-host',
        apply(host) {
          host.provide('web' as never, parentWeb as never)
          host.provide('tools' as never, {
            get: () => undefined,
            register: (def: { name: string; execute?: typeof runWebSearch }) => {
              if (def.name === 'web_search') runWebSearch = def.execute
              return () => {}
            },
          } as never)
          host.provide('systemPrompt' as never, { getSectionOrder: () => 50, section: () => () => {} } as never)
        },
      }, undefined),
      ctx.plugin({
        name: 'dot-tools-probe',
        inject: ['tools', 'systemPrompt'],
        apply(host) {
          installDotWeb(host)
        },
      }, undefined),
    ]
    await Promise.all(fibers)
    try {
      expect(runWebSearch).toBeTypeOf('function')
      await runWebSearch!({ queries: ['cordis'] }, { signal: new AbortController().signal })
      expect(parentSearch).toHaveBeenCalledOnce()
    } finally {
      await Promise.all(fibers.reverse().map(fiber => fiber.dispose()))
    }
  })
})
