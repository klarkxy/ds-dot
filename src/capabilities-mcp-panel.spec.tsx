import { act, useState } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type CapabilityCatalogView, type DotSettings } from './contracts.ts'
import { SettingsPanel } from './settings-panel.tsx'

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

function type(element: HTMLInputElement, value: string): void {
  element.value = value
  const propsKey = Object.keys(element).find(key => key.startsWith('__reactProps'))
  const props = propsKey ? (element as unknown as Record<string, { onChange?: (event: { target: HTMLElement }) => void }>)[propsKey] : undefined
  props?.onChange?.({ target: element })
}

const catalogGroups = [
  { id: 'mcp:deepwiki', kind: 'mcp' as const, label: 'deepwiki', tools: [{ name: 'mcp__deepwiki__read_wiki_structure', conditional: false }] },
  { id: 'mcp:exa', kind: 'mcp' as const, label: 'exa', tools: [{ name: 'mcp__exa__search', conditional: false }] },
  { id: 'plugin:p', kind: 'plugin' as const, label: 'p', tools: [{ name: 'pt_tool', conditional: false }] },
]
const capabilitiesView = (): CapabilityCatalogView => ({ locked: ['dot_overview'], groups: catalogGroups, grants: {}, applied: {} })

function apiStub(over: Record<string, unknown> = {}) {
  return {
    models: async () => ({ groups: [] }),
    settings: async () => DEFAULT_SETTINGS,
    proposals: async () => [],
    decideProposal: async () => 'ok',
    setSettings: async () => DEFAULT_SETTINGS,
    ...over,
  }
}

async function renderPanel(root: ReturnType<typeof createRoot>, api: unknown, section: 'capabilities', settings: DotSettings = DEFAULT_SETTINGS) {
  await act(async () => root.render(<SettingsPanel locale="en" section={section} api={api as never} settings={settings} onSaved={() => {}} />))
  await act(async () => { await Promise.resolve() })
}

describe('capabilities grants panel', () => {
  it('renders global MCP and plugin grants without connection management UI', async () => {
    const api = apiStub({ capabilities: async () => capabilitiesView() })
    const root = createRoot(document.getElementById('root')!)
    await renderPanel(root, api, 'capabilities')
    const text = document.body.textContent ?? ''

    expect(text).toContain('Choose which extra tools (MCP servers and plugins) she can use')
    expect(text).toContain('Plugins › Connectors')
    expect(text).toContain('MCP servers')
    expect(text).toContain('Plugins')
    expect(document.querySelector('.dsh-dot-caps')).not.toBeNull()
    expect(text).not.toContain('Recommended')
    expect(text).not.toContain('Custom')
    expect(document.querySelector('.dsh-dot-mcp-custom-body')).toBeNull()
    expect(document.querySelector('.dsh-dot-mcp-row')).toBeNull()
    await act(async () => root.unmount())
  })

  it('keeps capability groups collapsed by default even when granted', async () => {
    const api = apiStub({ capabilities: async () => capabilitiesView() })
    const settings: DotSettings = { ...DEFAULT_SETTINGS, capabilities: { grants: { 'plugin:p': 'auto' } } }
    const root = createRoot(document.getElementById('root')!)
    await renderPanel(root, api, 'capabilities', settings)

    const groups = [...document.querySelectorAll<HTMLDetailsElement>('.dsh-dot-cap-group')]
    const plugin = groups.find(group => group.querySelector(':scope > summary')?.textContent?.includes('p'))!
    expect(plugin.open).toBe(false)
    const exa = groups.find(group => group.querySelector(':scope > summary')?.textContent?.includes('exa'))!
    expect(exa.open).toBe(false)
    expect(exa.querySelector('.dsh-dot-cap-row')).not.toBeNull()
    await act(async () => root.unmount())
  })

  it('expands a collapsed group on click and shows its compact tool rows', async () => {
    const api = apiStub({ capabilities: async () => capabilitiesView() })
    const root = createRoot(document.getElementById('root')!)
    await renderPanel(root, api, 'capabilities')
    const server = [...document.querySelectorAll<HTMLDetailsElement>('.dsh-dot-cap-group')]
      .find(row => row.querySelector(':scope > summary')?.textContent?.includes('deepwiki'))!
    expect(server.open).toBe(false)
    await act(async () => server.querySelector(':scope > summary')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    expect(server.open).toBe(true)
    const row = server.querySelector('.dsh-dot-cap-row')!
    expect(row.querySelector('code')?.textContent).toBe('read_wiki_structure')
    await act(async () => root.unmount())
  })

  it('reopens a manually collapsed group when the search matches it', async () => {
    const api = apiStub({ capabilities: async () => capabilitiesView() })
    const root = createRoot(document.getElementById('root')!)
    await renderPanel(root, api, 'capabilities')
    const plugin = [...document.querySelectorAll<HTMLDetailsElement>('.dsh-dot-cap-group')]
      .find(group => group.querySelector(':scope > summary')?.textContent?.includes('p'))!
    expect(plugin.open).toBe(false)
    await act(async () => plugin.querySelector(':scope > summary')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    expect(plugin.open).toBe(true)
    await act(async () => plugin.querySelector(':scope > summary')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    expect(plugin.open).toBe(false)
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => type(search, 'pt_tool'))
    const matched = [...document.querySelectorAll<HTMLDetailsElement>('.dsh-dot-cap-group')]
      .find(group => group.querySelector(':scope > summary')?.textContent?.includes('pt_tool') || group.querySelector(':scope > summary')?.textContent?.includes('p'))!
    expect(matched.open).toBe(true)
    await act(async () => root.unmount())
  })

  it('resets a group override through the explicit text button', async () => {
    let current: DotSettings = { ...DEFAULT_SETTINGS, capabilities: { grants: { 'mcp:deepwiki': 'auto' } } }
    const api = apiStub({
      capabilities: async () => capabilitiesView(),
      setSettings: async (patch: Record<string, unknown>) => { current = { ...current, ...patch } as DotSettings; return current },
    })
    const Harness = () => {
      const [settings, setSettings] = useState<DotSettings>(current)
      return <SettingsPanel locale="en" section="capabilities" api={api as never} settings={settings} onSaved={next => { current = next; setSettings(next) }} />
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<Harness />))
    await act(async () => { await Promise.resolve() })

    const group = [...document.querySelectorAll<HTMLDetailsElement>('.dsh-dot-cap-group')]
      .find(row => row.querySelector(':scope > summary')?.textContent?.includes('deepwiki'))!
    const reset = group.querySelector<HTMLButtonElement>('.dsh-dot-cap-clear')!
    expect(reset.textContent).toBe('Reset')
    await act(async () => reset.click())
    await act(async () => { await Promise.resolve() })
    expect(current.capabilities.grants['mcp:deepwiki']).toBeUndefined()
    await act(async () => root.unmount())
  })

  it('shows legacy servers as name — url only and clears them through the RPC round-trip', async () => {
    let current: DotSettings = {
      ...DEFAULT_SETTINGS,
      mcpServers: {
        legacy: {
          url: 'https://legacy.example/mcp',
          headers: { Authorization: 'Bearer ${credential:DOT_MCP_LEGACY_TOKEN}' },
          enabled: true,
        },
      },
      capabilities: { grants: { 'mcp:legacy': 'auto' } },
    }
    const dismiss = vi.fn(async () => {
      current = { ...current, mcpServers: undefined }
      return current
    })
    const api = apiStub({ capabilities: async () => capabilitiesView(), mcpLegacyDismiss: dismiss })
    const Harness = () => {
      const [settings, setSettings] = useState<DotSettings>(current)
      return <SettingsPanel locale="en" section="capabilities" api={api as never} settings={settings} onSaved={next => { current = next; setSettings(next) }} />
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<Harness />))
    await act(async () => { await Promise.resolve() })

    const banner = document.querySelector('.dsh-dot-mcp-legacy')!
    expect(banner.textContent).toContain('These MCP servers are no longer managed by Dorothy')
    expect(banner.textContent).toContain('legacy — https://legacy.example/mcp')
    expect(banner.textContent).not.toContain('Authorization')
    expect(banner.textContent).not.toContain('DOT_MCP_LEGACY_TOKEN')
    expect(banner.textContent).not.toContain('${credential:')
    const clear = [...banner.querySelectorAll('button')].find(button => button.textContent === 'Got it, clear')!
    await act(async () => clear.click())
    await act(async () => { await Promise.resolve() })
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.dsh-dot-mcp-legacy')).toBeNull()
    expect(current.capabilities.grants['mcp:legacy']).toBe('auto')
    await act(async () => root.unmount())
  })

  it('backs off capabilities polling to 30s and pauses it while the tab is hidden', async () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    const capabilities = vi.fn(async () => capabilitiesView())
    const api = apiStub({ capabilities })
    const root = createRoot(document.getElementById('root')!)

    await renderPanel(root, api, 'capabilities')
    expect(capabilities).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(capabilities).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(25_000) })
    expect(capabilities).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(capabilities).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')) })
    await act(async () => { await Promise.resolve() })
    expect(capabilities).toHaveBeenCalledTimes(3)

    await act(async () => root.unmount())
  })
})
