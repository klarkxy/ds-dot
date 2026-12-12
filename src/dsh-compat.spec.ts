import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { dotDocumentTool, dotNativeToolRoot, hostToolEntries, modelCatalogReader } from './dsh-compat.ts'
import { bindHost } from './host.ts'
import { sealChildSession } from './peer.ts'
import { restrictInheritedTools } from './tool-scope.ts'
import { credentialToolGuard, DOT_INHERITED_ALLOW } from './tools.ts'

describe('DSH release-candidate compatibility', () => {
  it('reads the rc.1 model controller and keeps the rc.5 catalog path', async () => {
    const catalog = { default: { provider: 'provider-a', model: 'a' }, groups: [{ id: 'provider-a', models: [{ id: 'a', name: 'Example' }] }] }
    const sessionController = { modelCatalog: vi.fn(async () => catalog) }
    const modelController = { catalog: vi.fn(async () => catalog) }
    const modern = bindHost(name => ({ modelController, sessionController })[name as 'modelController' | 'sessionController'])
    expect(await modern.listModels()).toEqual({
      fallback: { provider: 'provider-a', model: 'a' }, models: [{ provider: 'provider-a', model: 'a', name: 'Example' }],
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
})
