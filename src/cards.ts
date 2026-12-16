/**
 * The durable trace of a dot-scope show_view card.
 *
 * Dot's cards are shown once, by the single reply that ends the turn, and the
 * presentation payload lives only on that tool result. Later segments, the
 * handoff and the history search do not need the widget: they need everything
 * the card actually said. cardText() walks the whole view and renders every
 * node as readable text — text, metric, every table row, every chart series,
 * option descriptions, image and source URLs and input values — so a card
 * stays fully searchable after the conversation moved on. Formulas are
 * resolved against the view's own inputs with deep-view's core helpers, and
 * nothing is clipped: the byte limit already lives in checkShownView. A failed
 * or malformed card contributes nothing. A card shown before Deep View 0.4
 * retired its component (confirm, form, explore, …) contributes the strings it
 * carried, and the panel draws it as a read-only legacy card.
 *
 * ViewPresentation is the metadata shape dsh-deep-view already persists for a
 * shown view; reusing it keeps the two plugins' result meta interchangeable.
 */
import { asText, checkShownView, choiceValue, CONTAINER_TYPES, inputDefault, REMOVED_CHART_KINDS, REMOVED_COMPONENT_TYPES, resolve, viewScope, viewSummary } from '@klarkxy/dsh-deep-view/core'
import { isRecord, VIEW_OWNER, type ViewNode, type ViewPresentation } from '@klarkxy/dsh-deep-view/contracts'

/** What output.presentationMeta stamps on a dot show_view result and the log keeps. */
export interface DotCardMeta extends ViewPresentation {
  /** The persistent card number the human sees as #N; interactive cards only. */
  readonly dotCard?: { readonly number?: number }
}

type Rec = Record<string, unknown>
const str = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
/** One readable field: whitespace flattened, never clipped. */
const flat = (value: unknown): string => str(value).replace(/\s+/g, ' ').trim()

/** A node's current value, resolved through the view's inputs and let names. */
const valueText = (value: unknown, lookup: (name: string) => unknown): string => flat(asText(resolve(value, lookup, '')))

/** The text of one input's current value. */
function inputText(node: Rec, value: unknown): string {
  if (node.type === 'toggle') return value === true ? 'on' : 'off'
  if (node.type === 'choice') {
    const options = Array.isArray(node.options) ? node.options : []
    const picked = options.find(option => isRecord(option) && choiceValue(option as { label?: string; value?: string | number | boolean }) === value)
    if (isRecord(picked) && typeof picked.label === 'string') return flat(picked.label)
    return flat(asText(value))
  }
  const unit = typeof node.unit === 'string' && node.unit ? ` ${node.unit}` : ''
  return `${flat(asText(value))}${unit}`
}

/** Every piece of one component, in a stable readable sentence. */
function componentText(node: Rec, lookup: (name: string) => unknown): string | undefined {
  switch (node.type) {
    case 'text':
      return `text: ${valueText(node.text, lookup)}`
    case 'metric': {
      const caption = node.caption === undefined ? '' : ` (${valueText(node.caption, lookup)})`
      return `metric: ${flat(node.label)}=${valueText(node.value, lookup)}${caption}`
    }
    case 'table': {
      const columns = Array.isArray(node.columns) ? node.columns : []
      const header = columns
        .map(column => isRecord(column) ? flat(column.label ?? column.key) : '')
        .filter(Boolean)
        .join('/')
      const rows = Array.isArray(node.rows) ? node.rows : []
      const body = rows
        .map(cells => Array.isArray(cells) ? cells.map(cell => valueText(cell, lookup)).join('/') : '')
        .filter(Boolean)
        .join('; ')
      return `table: ${header}${body ? `; rows: ${body}` : ''}`
    }
    case 'chart': {
      if (node.kind === 'scatter') return viewSummary(node as unknown as ViewNode)
      const categories = Array.isArray(node.categories) ? node.categories : []
      const unit = typeof node.unit === 'string' && node.unit ? ` ${node.unit}` : ''
      const series = (Array.isArray(node.series) ? node.series : []).filter(isRecord)
      const named = series.length > 1
      const body = series.map(entry => {
        const name = named && typeof entry.name === 'string' ? `${flat(entry.name)}: ` : ''
        const values = Array.isArray(entry.values) ? entry.values : []
        const points = categories.map((category, index) => `${flat(category)}=${valueText(values[index], lookup)}${unit}`)
        return `${name}${points.join(', ')}`
      }).join('; ')
      return `chart: ${body}`
    }
    case 'progress': {
      const max = Number(resolve(node.max, lookup, 0))
      const percent = node.percent !== undefined
        ? Number(resolve(node.percent, lookup, 0))
        : max > 0 ? (Number(resolve(node.value, lookup, 0)) / max) * 100 : 0
      const label = node.label === undefined ? '' : `${valueText(node.label, lookup)} `
      const valueLabel = node.valueLabel === undefined ? '' : ` ${valueText(node.valueLabel, lookup)}`
      return `progress: ${label}${Math.round(percent)}%${valueLabel}`
    }
    case 'callout':
      return `callout: ${valueText(node.text, lookup)}`
    case 'badge':
      return `badge: ${valueText(node.text, lookup)}`
    case 'image':
      return `image: ${flat(node.alt)}${typeof node.src === 'string' && node.src ? ` (${flat(node.src)})` : ''}`
    case 'tabs': {
      const panels = Array.isArray(node.children) ? node.children : []
      return `tabs: ${panels.map(panel => isRecord(panel) ? flat(panel.label) : '').filter(Boolean).join('/')}`
    }
    case 'sources': {
      const items = Array.isArray(node.items) ? node.items : []
      const body = items
        .map(item => isRecord(item) ? `${flat(item.label)}=${flat(item.url)}` : '')
        .filter(Boolean)
        .join(', ')
      return `sources: ${body}`
    }
    case 'steps': {
      const items = Array.isArray(node.items) ? node.items : []
      const body = items
        .map(item => {
          if (!isRecord(item)) return ''
          const label = flat(item.label)
          const detail = typeof item.detail === 'string' ? ` (${flat(item.detail)})` : ''
          const status = typeof item.status === 'string' ? ` [${item.status}]` : ''
          return `${label}${detail}${status}`
        })
        .filter(Boolean)
        .join('; ')
      return `steps: ${body}`
    }
    case 'slider':
    case 'number':
    case 'choice':
    case 'toggle':
    case 'input':
      return `${String(node.type)}: ${flat(node.label)}=${inputText(node, inputDefault(node as ViewNode))}`
    case 'options': {
      const options = Array.isArray(node.options) ? node.options : []
      const body = options
        .map(option => {
          if (!isRecord(option)) return ''
          const label = flat(option.label)
          return typeof option.description === 'string' && option.description ? `${label} (${flat(option.description)})` : label
        })
        .filter(Boolean)
        .join('/')
      return `options: ${body}`
    }
    case 'form': {
      const fields = Array.isArray(node.fields) ? node.fields : []
      const body = fields
        .map(field => {
          if (!isRecord(field)) return ''
          const label = flat(field.label ?? field.id)
          return typeof field.placeholder === 'string' && field.placeholder ? `${label} (${flat(field.placeholder)})` : label
        })
        .filter(Boolean)
        .join('/')
      return `form: ${body}`
    }
    case 'explore': {
      const name = flat(node.label || node.id)
      if (!name) return undefined
      return node.select === 'interval' ? `explore: ${name}` : `explore: ${name}=0 selected`
    }
    case 'submit':
      return `submit: ${flat(node.label ?? 'Send')}`
    case 'math':
    case 'flow':
    case 'map':
      return viewSummary(node as unknown as ViewNode)
    default:
      return undefined
  }
}

/** Walk the whole view: containers add nothing of their own, their children do. */
function collect(node: unknown, lookup: (name: string) => unknown, parts: string[]): void {
  if (!isRecord(node)) return
  const line = componentText(node, lookup)
  if (line !== undefined && line.trim() !== '') parts.push(line)
  if (CONTAINER_TYPES.has(String(node.type)) && Array.isArray(node.children)) {
    for (const child of node.children) collect(child, lookup, parts)
  }
}

/** A card whose view uses a component Deep View 0.4 retired, kept as a read-only summary. */
export interface LegacyCard {
  readonly title: string
  readonly types: readonly string[]
  readonly summaryLines: readonly string[]
  readonly raw: string
}

const RETIRED_TYPES = new Set(REMOVED_COMPONENT_TYPES.map(type => type.toLowerCase()))
const RETIRED_CHARTS = new Set<string>(REMOVED_CHART_KINDS)

/** The retired types and every string of a view that no longer validates, or undefined when nothing in it was retired. */
export function legacyCard(title: unknown, view: unknown): LegacyCard | undefined {
  const types = new Set<string>()
  const lines: string[] = []
  const lookup = viewScope(view as ViewNode)
  const push = (value: unknown): void => {
    const line = flat(value)
    if (line && !lines.includes(line)) lines.push(line)
  }
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!isRecord(node)) return
    const type = str(node.type)
    const lowerType = type.toLowerCase()
    const retiredChart = lowerType === 'chart' && RETIRED_CHARTS.has(str(node.kind).toLowerCase())
    if (RETIRED_TYPES.has(lowerType)) types.add(type)
    else if (retiredChart) types.add(`chart:${str(node.kind)}`)
    for (const key of ['label', 'text', 'caption']) push(node[key])
    let extractedBody = ''
    if (lowerType === 'form' || lowerType === 'explore' || retiredChart) {
      const line = componentText({ ...node, type: lowerType }, lookup)
      const separator = line?.indexOf(':') ?? -1
      extractedBody = separator < 0 ? '' : flat(line!.slice(separator + 1))
      if (extractedBody) push(line)
    }
    for (const key of ['children', 'items', 'fields', 'options']) {
      if (lowerType === 'form' && key === 'fields' && extractedBody) continue
      visit(node[key])
    }
  }
  visit(view)
  if (types.size === 0) return undefined
  const named = flat(title)
  return { title: named, types: [...types], summaryLines: lines.filter(line => line !== named), raw: JSON.stringify(view, null, 2) }
}

/**
 * The persistent meta carried by a canonical show_view result, or undefined
 * when the call did not produce a card. tools.ts exposes this through
 * output.presentationMeta so the host stores it on the tool result.
 */
export function cardPresentation(result: unknown): DotCardMeta | undefined {
  if (!isRecord(result)) return undefined
  if (result.status !== 'shown' && result.status !== 'pending') return undefined
  const presentation = result.presentation
  if (!isRecord(presentation) || presentation.owner !== VIEW_OWNER) return undefined
  return presentation as unknown as DotCardMeta
}

/**
 * The readable text of one card, or undefined when the meta is not a valid
 * show_view card. It re-checks the view with the same validator deep-view uses,
 * so a card that failed never counts as something dot said; a legacy card
 * still does, through its read-only summary.
 */
export function cardText(meta: unknown): string | undefined {
  if (!isRecord(meta) || meta.owner !== VIEW_OWNER) return undefined
  if (meta.status !== undefined && meta.status !== 'shown' && meta.status !== 'pending') return undefined
  const checked = checkShownView(meta.title, meta.view)
  const card = 'error' in checked ? legacyCard(meta.title, meta.view) : { title: checked.title, summaryLines: viewParts(checked.view) }
  if (card === undefined) return undefined
  const title = card.title || 'Card'
  const number = isRecord(meta.dotCard) && typeof meta.dotCard.number === 'number' && Number.isFinite(meta.dotCard.number)
    ? meta.dotCard.number
    : undefined
  const head = number === undefined ? title : `[#${number}] ${title}`
  const summary = card.summaryLines.join('; ')
  return summary ? `${head} — ${summary}` : head
}

function viewParts(view: ViewNode): string[] {
  const parts: string[] = []
  collect(view, viewScope(view), parts)
  return parts
}

// Answers to a dot card are validated by the same code as deep-view's own
// replies; the root service uses this to settle a card's submission.
export { validateViewAnswer } from '@klarkxy/dsh-deep-view/core'
