import { act } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DotContextView } from './contracts.ts'
import { ContextPanel, contextCss, type ContextApi } from './context-panel.tsx'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://local.test' })
vi.stubGlobal('window', dom.window)
vi.stubGlobal('document', dom.window.document)
vi.stubGlobal('navigator', dom.window.navigator)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let createRoot: typeof import('react-dom/client').createRoot
beforeAll(async () => { createRoot = (await import('react-dom/client')).createRoot })
afterEach(() => { document.body.innerHTML = '<div id="root"></div>' })

const apiFor = (view: DotContextView): ContextApi => ({
  context: async () => view,
  newSegment: async () => 'dot-2',
})

describe('ContextPanel', () => {
  it('renders the idle empty state without watchdog diagnostics', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<ContextPanel locale="en" api={apiFor({ live: false, compactions: 0 })} />))
    await act(async () => { await Promise.resolve() })

    expect(document.querySelector('.dsh-ui-empty')?.textContent).toContain('first message')
    expect(document.querySelector('.dsh-dot-wd')).toBeNull()
    expect(document.body.textContent).not.toContain('Watchdog')
    expect(document.body.textContent).not.toContain('Stall detection')
    await act(async () => root.unmount())
  })

  it('renders the live context without watchdog diagnostics', async () => {
    const view: DotContextView = {
      live: true,
      provider: 'deepseek',
      model: 'chat',
      contextWindow: 128_000,
      usedTokens: 12_000,
      compactions: 1,
    }
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<ContextPanel locale="zh" api={apiFor(view)} />))
    await act(async () => { await Promise.resolve() })

    expect(document.querySelector('.dsh-dot-context')).not.toBeNull()
    expect(document.querySelector('.dsh-dot-wd')).toBeNull()
    expect(document.body.textContent).not.toContain('Watchdog')
    await act(async () => root.unmount())
  })

  it('preserves .dsh-dot-chat CSS scope', () => {
    const stripped = contextCss.replace(/\/\*[\s\S]*?\*\//g, '')
    const collectSelectors = (css: string): string[] => {
      const out: string[] = []
      let i = 0
      while (i < css.length) {
        while (i < css.length && /\s/.test(css[i]!)) i += 1
        if (i >= css.length) break
        const brace = css.indexOf('{', i)
        if (brace < 0) break
        const prelude = css.slice(i, brace).trim()
        let depth = 1
        let j = brace + 1
        while (j < css.length && depth > 0) {
          if (css[j] === '{') depth += 1
          else if (css[j] === '}') depth -= 1
          j += 1
        }
        const body = css.slice(brace + 1, j - 1)
        if (prelude.startsWith('@media') || prelude.startsWith('@container')) out.push(...collectSelectors(body))
        else if (!prelude.startsWith('@')) out.push(prelude)
        i = j
      }
      return out
    }
    const splitTopLevelCommas = (list: string): string[] => {
      const parts: string[] = []
      let depth = 0
      let start = 0
      for (let i = 0; i < list.length; i += 1) {
        const ch = list[i]
        if (ch === '(' || ch === '[') depth += 1
        else if ((ch === ')' || ch === ']') && depth > 0) depth -= 1
        else if (ch === ',' && depth === 0) {
          const seg = list.slice(start, i).trim()
          if (seg) parts.push(seg)
          start = i + 1
        }
      }
      const tail = list.slice(start).trim()
      if (tail) parts.push(tail)
      return parts
    }
    const nonAtSelectors = collectSelectors(stripped)
    expect(nonAtSelectors.length).toBeGreaterThan(20)
    for (const selectorList of nonAtSelectors) {
      for (const selector of splitTopLevelCommas(selectorList)) {
        expect(selector.startsWith('.dsh-dot-chat'), selector).toBe(true)
      }
    }
  })
})
