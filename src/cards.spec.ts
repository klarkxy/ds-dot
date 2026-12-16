import { describe, expect, it } from 'vitest'
import { cardPresentation, cardText, legacyCard, validateViewAnswer } from './cards.ts'

const view = (body: Record<string, unknown>) => body
const card = (body: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ owner: 'dsh-deep-view', title: 'Report', interactive: false, awaitReply: false, view: view(body), ...extra })

describe('cardText', () => {
  it('reads display nodes as title plus a readable summary', () => {
    expect(cardText(card({ type: 'text', text: 'All done' }))).toBe('Report — text: All done')
    expect(cardText(card({ type: 'metric', label: 'CPU', value: 42 }))).toBe('Report — metric: CPU=42')
    expect(cardText(card({ type: 'callout', text: 'Heads up' }))).toBe('Report — callout: Heads up')
  })

  it('keeps the columns and every row of a table', () => {
    expect(cardText(card({ type: 'table', columns: [{ key: 'name', label: 'Name' }, { key: 'state', label: 'State' }], rows: [['build', 'ok'], ['test', 'fail']] })))
      .toBe('Report — table: Name/State; rows: build/ok; test/fail')
    const text = cardText(card({ type: 'table', columns: [{ key: 'name', label: 'Name' }, { key: 'state', label: 'State' }], rows: [['build', 'ok'], ['test', 'fail']] }))!
    expect(text).toContain('build')
    expect(text).toContain('fail')
  })

  it('keeps every series and point of a chart', () => {
    expect(cardText(card({ type: 'chart', kind: 'bar', categories: ['Mon', 'Tue'], series: [{ name: 'sales', values: [1, 2] }, { name: 'cost', values: [3, 4] }], unit: 'k' })))
      .toBe('Report — chart: sales: Mon=1 k, Tue=2 k; cost: Mon=3 k, Tue=4 k')
  })

  it('keeps input values and resolves formulas through the view scope', () => {
    const inputs = card({
      type: 'stack',
      children: [
        { type: 'slider', id: 'volume', label: 'Volume', min: 0, max: 100, step: 1, value: 30, unit: '%' },
        { type: 'toggle', id: 'dark', label: 'Dark', value: true },
        { type: 'choice', id: 'mode', label: 'Mode', options: [{ label: 'Fast' }, { label: 'Safe' }] },
      ],
    })
    expect(cardText(inputs)).toContain('slider: Volume=30 %')
    expect(cardText(inputs)).toContain('toggle: Dark=on')
    expect(cardText(inputs)).toContain('choice: Mode=Fast')

    const formula = card({
      type: 'stack',
      let: { total: 'price * qty' },
      children: [
        { type: 'number', id: 'price', label: 'Price', value: 10 },
        { type: 'number', id: 'qty', label: 'Qty', value: 2 },
        { type: 'metric', label: 'Total', value: { '=': 'total' } },
      ],
    })
    expect(cardText(formula)).toContain('metric: Total=20')
  })

  it('keeps every step label, detail and status in history', () => {
    expect(cardText(card({ type: 'steps', items: [
      { label: 'Build', detail: 'Compile sources', status: 'done' },
      { label: 'Test', detail: 'Run suite', status: 'active' },
    ] })))
      .toBe('Report — steps: Build (Compile sources) [done]; Test (Run suite) [active]')
  })

  it('summarizes the new interactive node types with Deep View core', () => {
    expect(cardText(card({ type: 'math', id: 'plot', mathPoints: [{ id: 'p', label: 'P', x: 1, y: 2 }], domain: [-5, 5], range: [-5, 5] })))
      .toBe('Report — math: plot=P=(1, 2)')
    expect(cardText(card({ type: 'flow', id: 'graph', nodes: [{ id: 'a', label: 'Node A', x: 0, y: 0 }], edges: [] })))
      .toBe('Report — flow: graph=No selection')
    expect(cardText(card({ type: 'chart', kind: 'scatter', id: 'points', data: [{ x: 1, y: 2 }], xKey: 'x', yKey: 'y' })))
      .toBe('Report — scatter: points=0 selected')
    expect(cardText(card({ type: 'map', id: 'places', locations: [{ id: 'here', label: 'Here', coordinates: [0, 0] }] })))
      .toBe('Report — map: places=No selection')
  })

  it('keeps option descriptions, text inputs, image and source URLs', () => {
    expect(cardText(card({ type: 'options', id: 'o', options: [{ label: 'A', description: 'fast' }, { label: 'B' }] })))
      .toBe('Report — options: A (fast)/B')
    expect(cardText(card({ type: 'input', id: 'email', label: 'Email', placeholder: 'you@example.com', value: 'ada@example.com' })))
      .toBe('Report — input: Email=ada@example.com')
    expect(cardText(card({ type: 'image', src: 'https://example.test/a.png', alt: 'Build graph' })))
      .toBe('Report — image: Build graph (https://example.test/a.png)')
    expect(cardText(card({ type: 'sources', items: [{ label: 'Docs', url: 'https://example.test/a' }] })))
      .toBe('Report — sources: Docs=https://example.test/a')
  })

  it('walks past the eighth node and never clips long text', () => {
    const many = card({ type: 'stack', children: Array.from({ length: 9 }, (_, index) => ({ type: 'text', text: `n${index + 1}` })) })
    const text = cardText(many)!
    expect(text).toContain('text: n1')
    expect(text).toContain('text: n9')
    const long = 'x'.repeat(200)
    expect(cardText(card({ type: 'text', text: long }))).toContain(long)
  })

  it('prefixes an interactive card with its persistent #N', () => {
    expect(cardText(card({ type: 'options', id: 'o', options: [{ label: 'A' }, { label: 'B' }] }, { title: 'Pick target', interactive: true, awaitReply: true, dotCard: { number: 4 } })))
      .toBe('[#4] Pick target — options: A/B')
    expect(cardText(card({ type: 'stack', children: [{ type: 'input', id: 'email', label: 'Email', value: 'ada' }, { type: 'submit', id: 'go', label: 'Join' }] }, { title: 'Sign up', interactive: true, awaitReply: true, dotCard: { number: 1 } })))
      .toBe('[#1] Sign up — input: Email=ada; submit: Join')
  })

  it('reads every tab panel and its badges', () => {
    expect(cardText(card({ type: 'tabs', children: [
      { type: 'stack', label: 'One', children: [{ type: 'badge', text: 'new' }] },
      { type: 'stack', label: 'Two', children: [{ type: 'text', text: 'second' }] },
    ] }))).toBe('Report — tabs: One/Two; badge: new; text: second')
  })

  it('falls back to a plain heading when the title or number is missing', () => {
    expect(cardText(card({ type: 'callout', text: 'Heads up' }, { title: '' }))).toBe('Card — callout: Heads up')
    expect(cardText(card({ type: 'submit', id: 'go', label: 'Go' }, { title: 'Choose', interactive: true, awaitReply: true }))).toBe('Choose — submit: Go')
  })

  it('keeps a card shown with a component Deep View 0.4 retired as the strings it carried', () => {
    const old = card({ type: 'stack', children: [{ type: 'text', text: 'Ship v2 now?' }, { type: 'confirm', id: 'go', confirmLabel: 'Ship' }] }, { title: 'Release', interactive: true, awaitReply: true, dotCard: { number: 2 } })
    expect(cardText(old)).toBe('[#2] Release — Ship v2 now?')
    expect(legacyCard(old.title, old.view)).toMatchObject({ title: 'Release', types: ['confirm'], summaryLines: ['Ship v2 now?'] })
    expect(legacyCard('Report', { type: 'chart', kind: 'radar', caption: 'Skills' })).toMatchObject({ types: ['chart:radar'], summaryLines: ['Skills'] })
  })

  it('keeps retired form placeholders, chart series and explore selection text', () => {
    expect(cardText(card({ type: 'form', id: 'f', fields: [{ id: 'email', label: 'Email', placeholder: 'you@example.com' }] })))
      .toBe('Report — form: Email (you@example.com)')
    expect(cardText(card({ type: 'chart', kind: 'radar', categories: ['Speed', 'Quality'], series: [{ name: 'now', values: [3, 4] }, { name: 'before', values: [2, 5] }] })))
      .toBe('Report — chart: now: Speed=3, Quality=4; before: Speed=2, Quality=5')
    expect(cardText(card({ type: 'explore', id: 'points', data: [{ x: 1, y: 2 }], xKey: 'x', yKey: 'y' })))
      .toBe('Report — explore: points=0 selected')
    expect(cardText(card({ type: 'explore', id: 'points', select: 'interval' })))
      .toBe('Report — explore: points')
    const unnamedExplore = cardText(card({ type: 'explore' }))
    expect(unnamedExplore).toBe('Report')
    expect(unnamedExplore).not.toContain('explore:')
    expect(unnamedExplore).not.toContain('=')
  })

  it('normalizes mixed-case retired types before extracting their text', () => {
    expect(cardText(card({ type: 'FORM', fields: [{ id: 'email', label: 'Email', placeholder: 'you@example.com' }] })))
      .toBe('Report — form: Email (you@example.com)')
  })

  it('ignores anything that is not a valid show_view card', () => {
    expect(cardText(undefined)).toBeUndefined()
    expect(cardText(null)).toBeUndefined()
    expect(cardText('shown')).toBeUndefined()
    // Another owner's result is not a dot card.
    expect(cardText({ owner: 'someone-else', title: 'T', view: view({ type: 'text', text: 'x' }) })).toBeUndefined()
    // A failed card leaves no presentation meta.
    expect(cardText({ owner: 'dsh-deep-view', status: 'invalid', summary: 'bad view' })).toBeUndefined()
    // A malformed view fails the same check deep-view applies.
    expect(cardText({ owner: 'dsh-deep-view', title: 'T', view: view({ text: 'missing type' }) })).toBeUndefined()
    expect(cardText({ owner: 'dsh-deep-view', title: 'T', view: view({ type: 'nope', text: 'x' }) })).toBeUndefined()
  })
})

describe('cardPresentation', () => {
  const presentation = { owner: 'dsh-deep-view', title: 'Report', view: { type: 'text', text: 'x' }, interactive: false, awaitReply: false }

  it('takes the persisted meta out of a canonical result', () => {
    expect(cardPresentation({ status: 'shown', summary: 'shown', presentation })).toEqual(presentation)
  })

  it('yields nothing when no card was produced', () => {
    expect(cardPresentation({ status: 'invalid', summary: 'bad view' })).toBeUndefined()
    expect(cardPresentation({ status: 'shown', presentation: { owner: 'someone-else' } })).toBeUndefined()
    expect(cardPresentation(undefined)).toBeUndefined()
  })
})

describe('validateViewAnswer re-export', () => {
  it('settles a card answer the same way deep-view does', () => {
    expect(validateViewAnswer({ type: 'options', id: 'pick', options: [{ label: 'A' }, { label: 'B' }] }, 'pick', { selected: ['B'] })).toEqual({ selected: ['B'] })
    expect(validateViewAnswer({ type: 'submit', id: 'go' }, 'go', {})).toEqual({})
  })
})
