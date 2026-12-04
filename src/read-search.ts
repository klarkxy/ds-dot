import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { Worker } from 'node:worker_threads'
import { dotGlobPatternRefusal, dotReadRefusal, expandHome, OUTSIDE_READ_REFUSAL, UNRESOLVABLE_READ_REFUSAL } from './read-guard.ts'

export const READ_SEARCH_TOOLS = ['glob', 'grep'] as const
export type ReadSearchTool = (typeof READ_SEARCH_TOOLS)[number]

const MAX_RESULTS = 100
const MAX_OUTPUT_BYTES = 16 * 1024
const MAX_ENTRIES = 10_000
const MAX_DEPTH = 32
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_SEARCH_BYTES = 8 * 1024 * 1024
const MAX_SEARCH_FILES = 512
const MAX_PATTERN_CHARS = 512
const MAX_PREVIEW_CHARS = 500
const EXCLUDED_DIRS = new Set(['.git', '.svn', '.hg', '.bzr', '.jj', '.sl'])
const GLOB_MATCHER = createRequire(import.meta.url).resolve('picomatch')

// Keep model-supplied matchers off the host event loop, including pathological regexes.
const MATCH_WORKER = `
  const { parentPort, workerData } = require('node:worker_threads')
  const { basename } = require('node:path')
  const { filter, globMatcher, paths, pattern, bodies, limit, previewChars } = workerData
  try {
    const matches = []
    if (paths) {
      const matchBase = filter && !filter.includes('/')
      const match = filter && require(globMatcher).makeRe(filter, { dot: true, nonegate: true, posix: true, literalBrackets: false })
      for (let i = 0; i < paths.length; i++) {
        if (!match || match.test(matchBase ? basename(paths[i]) : paths[i])) matches.push(i)
        if (matches.length === limit) break
      }
    } else {
      const regex = new RegExp(pattern, 'u')
      outer: for (let file = 0; file < bodies.length; file++) {
        const body = bodies[file]
        for (let start = 0, line = 1; start < body.length; line++) {
          const next = body.indexOf('\\n', start)
          const end = next === -1 ? body.length : next
          const value = body.slice(start, body[end - 1] === '\\r' ? end - 1 : end)
          start = end + 1
          if (regex.test(value)) matches.push([file, line, value.slice(0, previewChars) + (value.length > previewChars ? '…' : '')])
          if (matches.length === limit) break outer
        }
      }
    }
    parentPort.postMessage(matches)
  } catch {
    parentPort.postMessage(null)
  }
`

async function runMatcher<T>(input: object, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  const worker = new Worker(MATCH_WORKER, {
    eval: true, workerData: input, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 96 },
  })
  let abort: () => void = () => {}
  try {
    return await new Promise<T>((resolveResult, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      worker.once('message', value => value === null ? reject(new Error('Invalid search pattern.')) : resolveResult(value as T))
      worker.once('error', () => reject(new Error('The search pattern could not be evaluated safely.')))
      worker.once('exit', () => reject(new Error('The search matcher stopped unexpectedly.')))
    })
  } finally {
    signal.removeEventListener('abort', abort)
    await worker.terminate()
  }
}

function searchInput(tool: ReadSearchTool, args: unknown, baseDir: string, roots: readonly string[]) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Search requires a pattern.')
  const { pattern, path, include } = args as Record<string, unknown>
  if (Object.keys(args).some(key => key !== 'path' && key !== 'pattern' && !(tool === 'grep' && key === 'include'))) {
    throw new Error('Use path to select the search root; other path overrides are not supported.')
  }
  if (typeof pattern !== 'string' || !(tool === 'glob' ? pattern.trim() : pattern) || pattern.length > MAX_PATTERN_CHARS) {
    throw new Error(`pattern must be a non-empty string of at most ${MAX_PATTERN_CHARS} characters.`)
  }
  if (path !== undefined && (typeof path !== 'string' || !path.trim())) throw new Error('path must be a non-empty string when given.')
  if (include !== undefined && (typeof include !== 'string' || include.length > MAX_PATTERN_CHARS || (include && !include.trim()))) {
    throw new Error(`include must be one glob of at most ${MAX_PATTERN_CHARS} characters.`)
  }
  const filter = (tool === 'glob' ? pattern : include || undefined)?.replace(/^(?:\.\/)+/, '')
  if (filter !== undefined) {
    if (!filter) throw new Error('Use a non-empty search glob.')
    if (filter.startsWith('!')) throw new Error('Use a positive search glob.')
    const refusal = dotGlobPatternRefusal(filter)
    if (refusal) throw new Error(refusal)
  }
  const target = typeof path === 'string' ? path.trim() : '.'
  if (!isAbsolute(target) && (win32.isAbsolute(target) || /^[a-z]:/i.test(target))) throw new Error(OUTSIDE_READ_REFUSAL)
  const scope = { bases: [baseDir], roots }
  const refusal = dotReadRefusal(target, scope)
  if (refusal) throw new Error(refusal)
  return { pattern, filter, root: resolve(baseDir, expandHome(target)), scope }
}

function stockGlobPattern(filter: string): string {
  const frames: Array<{ open: number; hasComma: boolean; hasDots: boolean }> = []
  const parts: string[] = []
  // Ripgrep uses braces and commas for alternatives; regex grouping tokens are literal.
  for (const part of filter.match(/\\.|\[(?:\\.|\[:[^:\]]+:\]|[^\]\\])*\]|\.\.|./gs) ?? []) {
    const frame = frames.at(-1)
    if (part === '{') frames.push({ open: parts.length, hasComma: false, hasDots: false })
    if (frame && part === ',') frame.hasComma = true
    if (frame && part === '..') {
      frame.hasDots = true
      parts.push('[.][.]')
      continue
    }
    if (part === '}') {
      frames.pop()
      if (frame?.hasDots && !frame.hasComma) {
        parts[frame.open] = ''
        continue
      }
    }
    parts.push(/^[()|]$/.test(part) ? `\\${part}` : part)
  }
  return parts.join('')
}

async function searchFiles(root: string, scope: Parameters<typeof dotReadRefusal>[1], signal: AbortSignal) {
  const files: string[] = []
  let truncated = false
  let seen = 0
  const checked = (file: string) => file === file.trim() && !dotReadRefusal(file, scope)
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (!checked(dir)) return
    if (depth > MAX_DEPTH) { truncated = true; return }
    try {
      for await (const entry of await opendir(dir)) {
        signal.throwIfAborted()
        if (++seen > MAX_ENTRIES) { truncated = true; return }
        const file = join(dir, entry.name)
        if (entry.isDirectory() && !EXCLUDED_DIRS.has(entry.name.toLowerCase())) await walk(file, depth + 1)
        else if (entry.isFile() && checked(file)) files.push(file)
        if (seen > MAX_ENTRIES) return
      }
    } catch (error) {
      signal.throwIfAborted()
      const code = (error as NodeJS.ErrnoException).code
      if (depth === 0 || (code !== 'EACCES' && code !== 'EPERM')) throw error
      truncated = true
    }
  }
  signal.throwIfAborted()
  const info = await lstat(root)
  if (info.isDirectory()) await walk(root, 0)
  else if (info.isFile() && checked(root)) files.push(root)
  else throw new Error(UNRESOLVABLE_READ_REFUSAL)
  return { files, truncated }
}

function boundedResult(lines: readonly string[], partial: boolean): string {
  const notice = '[Search limited; narrow the path or pattern for more results.]'
  const out: string[] = []
  let bytes = Buffer.byteLength(notice) + 1
  for (const line of lines) {
    bytes += Buffer.byteLength(line) + 1
    if (out.length === MAX_RESULTS || bytes > MAX_OUTPUT_BYTES) { partial = true; break }
    out.push(line)
  }
  if (!out.length) out.push('No matches.')
  if (partial) out.push(notice)
  return out.join('\n')
}

async function readCandidate(file: string, scope: Parameters<typeof dotReadRefusal>[1], maxBytes: number, signal: AbortSignal) {
  const real = await realpath(file)
  if (dotReadRefusal(file, scope) || dotReadRefusal(real, scope)) return undefined
  const info = await lstat(real)
  if (!info.isFile()) return undefined
  if (info.size > maxBytes) return { truncated: true } as const
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const handle = await open(real, flags)
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino ||
      await realpath(file) !== real) return undefined
    const guarded = await lstat(real)
    if (!guarded.isFile() || opened.dev !== guarded.dev || opened.ino !== guarded.ino ||
      dotReadRefusal(file, scope) || dotReadRefusal(real, scope)) return undefined
    if (opened.size > maxBytes) return { truncated: true } as const
    signal.throwIfAborted()
    const buffer = Buffer.alloc(opened.size + 1)
    let count = 0
    while (count < buffer.length) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, count, buffer.length - count, count)
      if (!bytesRead) break
      count += bytesRead
    }
    const data = buffer.subarray(0, Math.min(count, opened.size))
    return { data, truncated: count > opened.size }
  } finally {
    await handle.close()
  }
}

export async function readSearch(tool: ReadSearchTool, args: unknown, baseDir: string, roots: readonly string[], signal?: AbortSignal): Promise<string> {
  const deadline = AbortSignal.timeout(8_000)
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline
  const { root, scope, pattern, filter } = searchInput(tool, args, baseDir, roots)
  const { files, truncated } = await searchFiles(root, scope, active)
  const paths = files.map(file => relative(root, file).split(sep).join('/') || basename(file))
  const selected = await runMatcher<number[]>({
    filter: filter && stockGlobPattern(filter), globMatcher: GLOB_MATCHER, paths,
    limit: tool === 'glob' ? MAX_RESULTS + 1 : MAX_SEARCH_FILES + 1,
  }, active)
  if (tool === 'glob') {
    return boundedResult(selected.flatMap(i => {
      const file = files[i]!
      return dotReadRefusal(file, scope) ? [] : [JSON.stringify(file)]
    }), truncated)
  }

  let partial = truncated || selected.length > MAX_SEARCH_FILES
  let bytes = 0
  const texts: Array<{ path: string; body: string }> = []
  for (const i of selected.slice(0, MAX_SEARCH_FILES)) {
    active.throwIfAborted()
    const file = files[i]!
    try {
      if (bytes >= MAX_SEARCH_BYTES) { partial = true; break }
      const read = await readCandidate(file, scope, Math.min(MAX_FILE_BYTES, MAX_SEARCH_BYTES - bytes), active)
      if (!read) continue
      partial ||= read.truncated
      if (!read.data) continue
      bytes += read.data.length
      if (!read.data.length || read.data.includes(0)) continue
      texts.push({ path: file, body: read.data.toString('utf8') })
    } catch (error) {
      active.throwIfAborted()
      if (file === root) throw error
    }
  }
  const matches = await runMatcher<Array<[number, number, string]>>({
    pattern, bodies: texts.map(text => text.body), limit: MAX_RESULTS + 1, previewChars: MAX_PREVIEW_CHARS,
  }, active)
  return boundedResult(matches.map(([file, line, value]) => `${JSON.stringify(texts[file]!.path)}:${line}: ${value}`), partial)
}
