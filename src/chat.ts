/**
 * Turns dot's session log into the rows its chat draws. Pure over raw events,
 * so the host can rebuild the whole list or fold in one new event the same way.
 */
import type { ChatItem } from './contracts.ts'
import { AGREEMENT_NOTES_HEAD, SETTINGS_UPDATE_HEAD, SETTINGS_UPDATE_TRUST_LINE } from './contracts.ts'
import { cardText } from './cards.ts'
import { parseNotice, toolDisplay, type ParsedNotice, type ToolDisplay } from './chat-format.ts'
import { asRecord as rec, type Rec } from './narrow.ts'

export interface RawEvent {
  readonly type: string
  readonly seq?: number
  readonly time?: number
  readonly data?: unknown
}

const SHOW_VIEW = 'show_view'
const DETAIL_MAX = 1600
const ARG_MAX = 200
const ERROR_PREFIX = /^Error \[([^\]]+)\]:/

/** Native failure state wins; the text fallback reads logs made before it was recorded. */
export function toolResultFailed(data: Rec): boolean {
  const message = rec(data.message)
  if (message?.isError === true) return true
  const detail = textOf(message?.content).trim()
  // Older Dorothy tools returned an Error string as a successful result. New
  // Dorothy successes carry display metadata, so only unmarked old rows use it.
  if (rec(rec(data.meta)?.dshDot)?.display) return false
  const oldError = ERROR_PREFIX.exec(detail)
  if (oldError) return oldError[1] !== 'dot/unknown-request'
  try {
    const value = rec(JSON.parse(detail))
    return value?.status === 'failed' || value?.status === 'error' || value?.ok === false
  } catch { return false }
}

export function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(block => {
    const row = rec(block)
    return row?.type === 'text' && typeof row.text === 'string' ? row.text : ''
  }).join('')
}

function imageNotes(content: unknown): { readonly mediaType: string; readonly name?: string }[] {
  if (!Array.isArray(content)) return []
  const notes: { readonly mediaType: string; readonly name?: string }[] = []
  for (const block of content) {
    const row = rec(block)
    if (row?.type !== 'image') continue
    const attachment = rec(row.attachment)
    const mediaType = typeof attachment?.mediaType === 'string' ? attachment.mediaType : 'image'
    const name = typeof attachment?.name === 'string' ? attachment.name : undefined
    notes.push({ mediaType, ...(name ? { name } : {}) })
  }
  return notes
}

function fileNotes(content: unknown): { readonly name: string; readonly bytes: number }[] {
  if (!Array.isArray(content)) return []
  const notes: { readonly name: string; readonly bytes: number }[] = []
  for (const block of content) {
    const row = rec(block)
    if (row?.type !== 'file') continue
    const attachment = rec(row.attachment)
    const name = typeof attachment?.name === 'string' ? attachment.name : 'file'
    const bytes = typeof attachment?.bytes === 'number' && Number.isFinite(attachment.bytes) ? attachment.bytes : 0
    notes.push({ name, bytes })
  }
  return notes
}

const SETTINGS_UPDATE_VALUE = [
  /^scope: (?:all|tracked)$/,
  /^approvals: (?:dot|human|deny)$/,
  /^questions: (?:dot|human|off)$/,
  /^taskPermission: (?:workspace-write|danger-full-access|safe-auto|auto)$/,
  /^defaultTaskPreset: (?:standard|dot-worker)$/,
  /^reflection: (?:true|false)$/,
  /^idleCheckMinutes: (?:\d{1,4})$/,
  /^watchdogMode: (?:off|observe|auto)$/,
] as const

function validSettingsIdleMinutes(line: string): boolean {
  if (!SETTINGS_UPDATE_VALUE[6].test(line)) return false
  const minutes = Number(line.slice('idleCheckMinutes: '.length))
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440
}

/** Length of one well-formed settings-update block, including the blank-line separator after it. */
function settingsUpdateBlockEnd(text: string): number {
  if (!text.startsWith(SETTINGS_UPDATE_HEAD)) return 0
  const lines: string[] = []
  const ends: number[] = []
  let offset = 0
  for (let index = 0; index < 10; index++) {
    const newline = text.indexOf('\n', offset)
    if (newline === -1) {
      lines.push(text.slice(offset))
      ends.push(text.length)
      offset = text.length
      break
    }
    lines.push(text.slice(offset, newline))
    offset = newline + 1
    ends.push(offset)
    if (offset >= text.length) break
  }
  // Current blocks carry seven values. Historical blocks carried the retired
  // watchdogMode as an eighth value, and both shapes must disappear from old transcripts.
  if (lines.length < 9 || lines[0] !== SETTINGS_UPDATE_HEAD || lines[1] !== SETTINGS_UPDATE_TRUST_LINE) return 0
  for (const [index, pattern] of SETTINGS_UPDATE_VALUE.slice(0, 7).entries()) {
    const line = lines[index + 2]
    if (line === undefined || !pattern.test(line)) return 0
  }
  if (!validSettingsIdleMinutes(lines[8] ?? '')) return 0
  const count = lines[9] !== undefined && SETTINGS_UPDATE_VALUE[7].test(lines[9]) ? 10 : 9
  if (lines.length < count) return 0
  let end = ends[count - 1] ?? 0
  // In a carried prefix the next block is separated by one blank line. The line
  // scan already consumed the first of those two newlines.
  if (text[end] === '\n') end += 1
  return end
}

/** Remove trusted settings context that machinery prepended to a real model-facing message. */
export function stripSettingsUpdateBlock(text: string): string {
  let rest = text
  for (;;) {
    const end = settingsUpdateBlockEnd(rest)
    if (end === 0) return rest
    rest = rest.slice(end)
  }
}

/**
 * A human message can carry held notices into the same model turn. The source
 * stores only their character count; readers split the log text back into the
 * notice and the human's own words, so neither view shows a merged fake message.
 */
export function splitCarriedNotice(source: unknown, content: unknown): { readonly text: string; readonly notice?: string } {
  const count = rec(rec(source)?.dshDot)?.carriedChars
  const full = textOf(content)
  if (rec(source)?.kind !== 'user') return { text: full }
  if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0 || count >= full.length) return { text: full }
  const carried = full.slice(0, count)
  const notice = stripSettingsUpdateBlock(carried)
  const hadSettingsUpdate = notice.length !== carried.length
  // The carried prefix holds batched updates and/or a one-time agreement note;
  // either marks the block as system context rather than the human's own words.
  if (!notice.startsWith('[dot notice]') && !notice.startsWith(AGREEMENT_NOTES_HEAD)) {
    return hadSettingsUpdate ? { text: full.slice(count).trim() } : { text: full }
  }
  return { notice, text: full.slice(count).trim() }
}

function parseArgs(raw: unknown): Rec | undefined {
  if (typeof raw !== 'string') return rec(raw)
  try { return rec(JSON.parse(raw)) } catch { return undefined }
}

function compactValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > ARG_MAX ? value.slice(0, ARG_MAX) + '…' : value
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (depth >= 2) return undefined
  if (Array.isArray(value)) return value.slice(0, 10).map(item => compactValue(item, depth + 1)).filter(item => item !== undefined)
  const row = rec(value)
  if (!row) return undefined
  const out: Rec = {}
  for (const [key, entry] of Object.entries(row).slice(0, 12)) {
    const next = compactValue(entry, depth + 1)
    if (next !== undefined) out[key] = next
  }
  return out
}

function compactArgs(raw: unknown): Rec | undefined {
  const parsed = parseArgs(raw)
  if (!parsed) return undefined
  const compacted = compactValue(parsed) as Rec | undefined
  return compacted && Object.keys(compacted).length > 0 ? compacted : undefined
}

/** Answer facts deep-view stores on the human's reply to a card. */
function viewAnswerOf(source: unknown): { id: string; action: string; values: Record<string, unknown> } | undefined {
  const answer = rec(rec(rec(source)?.deepView)?.answer)
  if (!answer || typeof answer.id !== 'string' || typeof answer.action !== 'string') return undefined
  return { id: answer.id, action: answer.action, values: rec(answer.values) ?? {} }
}

/** Mutable builder: feed events in log order, read items any time. */
export class ChatFold {
  private readonly list: ChatItem[] = []
  private readonly byCall = new Map<string, number>()
  private readonly pendingCards = new Map<string, Extract<ChatItem, { kind: 'view' }>>()
  readonly answers: Record<string, { action: string; values: Record<string, unknown> }> = {}

  private turn?: number
  private trigger: 'human' | 'background' = 'background'
  private inTurn = false

  get items(): readonly ChatItem[] { return this.list }

  private push(item: ChatItem): void {
    this.list.push(this.turn === undefined ? item : { ...item, turn: this.turn, trigger: this.trigger })
  }

  /** @returns whether the visible list changed. */
  add(event: RawEvent): boolean {
    const data = rec(event.data) ?? {}
    const at = typeof event.time === 'number' ? event.time : 0
    const key = String(event.seq ?? this.list.length)
    switch (event.type) {
      case 'turn/start': {
        this.turn = event.seq ?? (this.turn ?? 0) + 1
        this.inTurn = true
        return false
      }
      case 'user/message': {
        const source = rec(data.source)
        if (source?.kind === 'user') {
          this.trigger = 'human'
          if (this.inTurn && this.turn !== undefined) {
            for (let index = this.list.length - 1; index >= 0 && this.list[index]?.turn === this.turn; index--) this.list[index] = { ...this.list[index]!, trigger: 'human' }
          }
        } else if (!this.inTurn) this.trigger = 'background'
        const parts = splitCarriedNotice(source, data.content)
        const text = parts.text.trim()
        const images = source?.kind === 'user' ? imageNotes(data.content) : []
        const files = source?.kind === 'user' ? fileNotes(data.content) : []
        const notice = rec(rec(source?.dshDot)?.notices) as unknown as ParsedNotice | undefined
        if (parts.notice) this.push({ kind: 'notice', key: `${key}:notice`, text: parts.notice, ...notice ? { notice } : {}, at })
        if (!text && images.length === 0 && files.length === 0) return parts.notice !== undefined
        if (source?.kind === 'user') {
          const answer = viewAnswerOf(source)
          if (answer) {
            this.answers[answer.id] = { action: answer.action, values: answer.values }
            this.push({ kind: 'answer', key, text, at })
          } else this.push({ kind: 'user', key, text, at, ...(images.length > 0 ? { images } : {}), ...(files.length > 0 ? { files } : {}) })
          return true
        }
        if (source?.kind === 'agent-message') {
          const visible = stripSettingsUpdateBlock(text).trim()
          if (visible) this.push({ kind: 'notice', key, text: visible, notice: notice ?? parseNotice(visible), at })
          return visible.length > 0
        }
        return false
      }
      case 'assistant/message': {
        const content = rec(data.message)?.content
        let changed = false
        if (Array.isArray(content)) {
          content.forEach((block, index) => {
            const row = rec(block)
            if (row?.type === 'text' && typeof row.text === 'string' && row.text.trim()) {
              this.push({ kind: 'bot', key: `${key}:${index}`, text: row.text, at })
              changed = true
            }
          })
        }
        return changed
      }
      case 'tool/call': {
        const callId = typeof data.callId === 'string' ? data.callId : key
        const name = typeof data.name === 'string' ? data.name : 'tool'
        if (name === SHOW_VIEW) {
          const args = parseArgs(data.arguments)
          // The feed already shows a preparing indicator. Publish the card only
          // after the tool accepts it; a mixed-step draft is never a reply.
          this.pendingCards.set(callId, { kind: 'view', key: callId, title: args?.title, view: args?.view, at })
          return true
        }
        this.byCall.set(callId, this.list.length)
        const args = compactArgs(data.arguments)
        this.push({ kind: 'tool', key: callId, name, status: 'running', ...args ? { args } : {}, at })
        return true
      }
      case 'tool/result': {
        const message = rec(data.message)
        const callId = typeof message?.toolCallId === 'string' ? message.toolCallId : undefined
        if (callId === undefined) return false
        const card = this.pendingCards.get(callId)
        if (card) {
          this.pendingCards.delete(callId)
          const meta = rec(data.meta)
          if (message?.isError !== true && rec(meta?.dshDot)?.showView === 'deferred') return true
          this.push(meta && message?.isError !== true && cardText(meta) !== undefined ? { ...card, presentation: meta } : { ...card, failed: true })
          return true
        }
        const index = this.byCall.get(callId)
        if (index === undefined) return false
        const item = this.list[index]!
        if (item.kind === 'tool') {
          const detail = textOf(message?.content).trim()
          const failed = toolResultFailed(data)
          const saved = rec(rec(data.meta)?.dshDot)?.display as ToolDisplay | undefined
          const error = rec(data.error)
          const display = failed ? toolDisplay(item.name, detail, {
            ...typeof error?.code === 'string' ? { code: error.code } : {},
            message: typeof error?.reason === 'string' ? error.reason : detail.replace(/^Error: /, ''),
          }) : saved ?? toolDisplay(item.name, detail)
          this.list[index] = { ...item, status: failed ? 'error' : 'done', endedAt: at, ...display ? { display } : {}, ...detail ? { detail: detail.length > DETAIL_MAX ? detail.slice(0, DETAIL_MAX) + '…' : detail } : {} }
        }
        return true
      }
      case 'turn/end': {
        this.pendingCards.clear()
        this.inTurn = false
        this.turn = undefined
        this.trigger = 'background'
        const reason = rec(data.reason)
        if (reason?.kind !== 'error') return false
        const error = rec(reason.error)
        const text = typeof error?.message === 'string' ? error.message : 'The turn failed.'
        this.push({ kind: 'error', key, text, at })
        return true
      }
      default:
        return false
    }
  }
}

export function chatItems(events: readonly RawEvent[]): readonly ChatItem[] {
  const fold = new ChatFold()
  for (const event of events) fold.add(event)
  return fold.items
}
