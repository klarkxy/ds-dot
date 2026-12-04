import { spawn, spawnSync } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, opendir, readdir, realpath, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { credentialLikePath, credentialLikeText } from './approval-risk.ts'
import { pathInsideRoot } from './path-inspect.ts'
import { CREDENTIAL_READ_REFUSAL, dotGlobPatternRefusal, dotReadRefusal, expandHome } from './read-guard.ts'

export const READ_SHELL_TOOL = 'dot_read_shell'
const SYSTEM_BWRAP = '/usr/bin/bwrap'
const WORKSPACE = '/workspace'
const TIMEOUT_MS = 5000
const MAX_OUTPUT = 16 * 1024
const MAX_BYTES = 32 * 1024 * 1024
const MAX_ENTRIES = 4000
const EMPTY_ENV = Object.freeze({})
const FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const PROGRAMS = { ls: '/usr/bin/ls', rg: '/usr/bin/rg', git: '/usr/bin/git', tsc: process.execPath } as const
type Program = keyof typeof PROGRAMS
type Invocation = { readonly program: Program; readonly args: readonly string[]; readonly paths: readonly string[] }
const gitPath = (path: string) => path.split('/').some(part => part.toLowerCase() === '.git')

function safePath(path: string): string {
  if (!path || /[\\\u0000-\u001f]/.test(path) || path.trim() !== path || gitPath(path)) {
    throw new Error('Use a relative workspace path without Git metadata.')
  }
  const refusal = dotGlobPatternRefusal(path)
  if (refusal) throw new Error(refusal)
  return path
}

function invocation(argv: readonly string[]): Invocation {
  const [program, ...args] = argv
  if (program === 'ls' && args.length <= 1) {
    const path = safePath(args[0] ?? '.')
    return { program, args: ['--color=never', '-1A', '--', path], paths: [path] }
  }
  if (program === 'rg' && args.length >= 1 && args.length <= 2 && args[0]) {
    const path = safePath(args[1] ?? '.')
    return { program, args: ['--no-config', '--no-require-git', '--color=never', '--hidden', '--line-number', '--', args[0], path], paths: [path] }
  }
  if (program === 'git') {
    if (args[0] === 'diff' && args[1] === '--no-index' && args.length === 4) {
      const paths = args.slice(2).map(safePath)
      return { program, args: ['--no-pager', 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--', ...paths.map(path => './' + path)], paths }
    }
    if (['log', 'status', 'diff', 'show', 'blame'].includes(args[0] ?? '') && args[1] !== '--no-index') {
      throw new Error('Git history and repository status need the unfiltered Git database, which is outside the guarded view. Dispatch a task, or use git diff --no-index with two workspace paths.')
    }
  }
  if (program === 'tsc' && args[0] === '--noEmit' && (args.length === 1 || (args.length === 3 && args[1] === '-p'))) {
    const project = safePath(args[2] ?? 'tsconfig.json')
    return { program, args: ['/compiler/tsc.js', '--noEmit', '--incremental', '--tsBuildInfoFile', '/dev/null', '--pretty', 'false', '-p', project], paths: [project] }
  }
  throw new Error('Command or arguments are not allowed. Use ls, rg, git diff --no-index, or tsc --noEmit with the documented arguments.')
}

export function readShellInput(input: unknown): { readonly command: Invocation; readonly cwd: string } {
  if (input === null || typeof input !== 'object') throw new Error('Supply argv as a JSON array of strings.')
  const { argv, cwd, ...extra } = input as Record<string, unknown>
  if (Object.keys(extra).length || typeof argv !== 'string' || argv.length > 4096 || (cwd !== undefined && (typeof cwd !== 'string' || !cwd.trim() || /[\u0000-\u001f]/.test(cwd)))) {
    throw new Error('Supply only argv (a JSON array of strings) and an optional workspace cwd.')
  }
  let parsed: unknown
  try { parsed = JSON.parse(argv) } catch { throw new Error('Supply argv as a JSON array of strings.') }
  if (!Array.isArray(parsed) || parsed.some(value => typeof value !== 'string' || /[\u0000-\u001f]/.test(value))) throw new Error('Supply argv as a JSON array of strings without control characters.')
  if ([...parsed, cwd ?? '.'].some(value => credentialLikeText(value) || credentialLikePath(value))) throw new Error(CREDENTIAL_READ_REFUSAL)
  return { command: invocation(parsed), cwd: cwd ?? '.' }
}

function runtimeBinds(binary: string, destination = binary): string[] | undefined {
  const result = spawnSync('/usr/bin/ldd', [binary], { env: EMPTY_ENV, encoding: 'utf8', timeout: 1000, maxBuffer: 8192 })
  const lines = (result.stdout || result.stderr || '').trim().split('\n')
  if (lines.length === 1 && /^(?:not a dynamic executable|statically linked)$/.test(lines[0]!)) return ['--ro-bind', binary, destination]
  if (result.status !== 0) return undefined
  const binds = ['--ro-bind', binary, destination]
  for (const line of lines) {
    if (/^\s*linux-(?:vdso|gate)\.so/.test(line)) continue
    const path = /(?:^\s*|=>\s+)(\/(?:usr\/)?lib(?:32|64)?\/[\w./+\-]+)\s+\(0x[\da-f]+\)\s*$/i.exec(line)?.[1]
    if (!path || path.split('/').includes('..') || credentialLikePath(path)) return undefined
    binds.push('--ro-bind', path, path)
  }
  return binds
}

function bubblewrapArgs(binds: readonly string[], cwd: string, argv: readonly string[]): string[] {
  return ['--unshare-net', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--die-with-parent', '--new-session',
    '--clearenv', '--dev-bind', '/dev/null', '/dev/null', ...binds, '--chdir', cwd, '--remount-ro', '/', '--', ...argv]
}

type Availability = { available: true } | { available: false; reason: string }
export function readShellAvailability(platform: NodeJS.Platform, probe: () => boolean): Availability {
  if (platform !== 'linux') return { available: false, reason: 'This inspection tool requires Linux with Bubblewrap; macOS and Windows are not enabled.' }
  return probe() ? { available: true } : { available: false, reason: 'This inspection tool requires working Bubblewrap with a private network namespace. Landlock is not enabled.' }
}

function probeBubblewrap(bwrap: string): boolean {
  const binds = runtimeBinds('/usr/bin/true')
  return !!binds && spawnSync(bwrap, bubblewrapArgs(binds, '/', ['/usr/bin/true']), { env: EMPTY_ENV, timeout: 1500, stdio: 'ignore' }).status === 0
}

const fdPath = (file: FileHandle, entry?: string) => '/proc/self/fd/' + file.fd + (entry === undefined ? '' : '/' + entry)
const omitted = (path: string) => path.toLowerCase() === '.git' || path.trim() !== path || credentialLikePath(path) || /[\\:\u0000-\u001f]/.test(path)

async function stageWorkspace(source: string, target: string, roots: readonly string[], signal: AbortSignal): Promise<void> {
  const scope = { roots, bases: [source] }
  const canonical = await realpath(source)
  if (source !== canonical || gitPath(canonical) || dotReadRefusal(canonical, scope)) throw new Error('The workspace could not be resolved safely.')
  let entries = 0
  let budget = MAX_BYTES
  const walk = async (directory: FileHandle, from: string, to: string, depth: number): Promise<void> => {
    if (depth > 32) throw new Error('Workspace exceeds the inspection depth limit; narrow cwd.')
    if (await realpath(fdPath(directory)) !== from) throw new Error('Workspace changed while preparing the inspection.')
    for await (const entry of await opendir(fdPath(directory))) {
      signal.throwIfAborted()
      if (++entries > MAX_ENTRIES) throw new Error('Workspace exceeds the inspection entry limit; narrow cwd.')
      const path = join(from, entry.name)
      if (omitted(entry.name) || (!entry.isFile() && !entry.isDirectory()) || dotReadRefusal(path, scope)) continue
      const dest = join(to, entry.name)
      const child = await open(fdPath(directory, entry.name), FLAGS)
      try {
        const info = await child.stat()
        if (await realpath(fdPath(child)) !== path || dotReadRefusal(path, scope)) throw new Error('Workspace changed while preparing the inspection.')
        if (info.isDirectory() && entry.isDirectory()) {
          await mkdir(dest)
          await walk(child, path, dest, depth + 1)
        } else if (info.isFile() && entry.isFile() && info.nlink === 1) {
          if (info.size > budget) throw new Error('Workspace exceeds the inspection byte limit; narrow cwd.')
          const data = Buffer.alloc(info.size)
          let offset = 0
          while (offset < data.length) {
            signal.throwIfAborted()
            const { bytesRead } = await child.read(data, offset, data.length - offset, offset)
            if (!bytesRead) break
            offset += bytesRead
          }
          budget -= offset
          await writeFile(dest, data.subarray(0, offset), { signal })
        }
      } finally {
        await child.close()
      }
    }
  }
  const root = await open(canonical, FLAGS | constants.O_DIRECTORY)
  try { await walk(root, canonical, target, 0) } finally { await root.close() }
}

function run(bwrap: string, binds: readonly string[], argv: readonly string[], signal: AbortSignal): Promise<string> {
  return new Promise((ok, fail) => {
    signal.throwIfAborted()
    const child = spawn(bwrap, bubblewrapArgs(binds, WORKSPACE, argv), { env: EMPTY_ENV, stdio: ['ignore', 'pipe', 'pipe'], killSignal: 'SIGKILL', signal })
    const chunks: Buffer[] = []
    let collected = 0
    let limited = false
    const collect = (chunk: Buffer) => {
      const kept = chunk.subarray(0, Math.max(0, MAX_OUTPUT - collected))
      if (kept.length) chunks.push(kept)
      collected += kept.length
      if (kept.length < chunk.length) {
        limited = true
        child.kill('SIGKILL')
      }
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    let failed = false
    child.once('error', () => { failed = true })
    child.once('close', code => {
      if (signal.aborted) { fail(signal.reason); return }
      if (failed) { fail(new Error('Could not start the Bubblewrap inspection.')); return }
      const output = Buffer.concat(chunks).toString('utf8')
      ok(output + (limited ? '\n[Output limit reached.]' : `\n[Exit code: ${code ?? 'interrupted'}]`))
    })
  })
}

export function createReadShell(bwrap = SYSTEM_BWRAP, programs: Readonly<Record<Program, string>> = PROGRAMS) {
  let cached: Availability | undefined
  const availability = () => cached ??= readShellAvailability(process.platform, () => probeBubblewrap(bwrap))
  return {
    availability,
    supports: (program: Program) => !!runtimeBinds(programs[program]),
    execute: async (input: unknown, baseDir: string, roots: readonly string[], caller?: AbortSignal): Promise<string> => {
      const state = availability()
      if (!state.available) throw new Error(state.reason)
      return readShell(bwrap, programs, input, baseDir, roots, caller)
    },
  }
}

export const localReadShell = createReadShell()

async function readShell(bwrap: string, programs: Readonly<Record<Program, string>>, input: unknown, baseDir: string, roots: readonly string[], caller?: AbortSignal): Promise<string> {
  const { command, cwd } = readShellInput(input)
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout
  signal.throwIfAborted()
  const scope = { bases: [baseDir], roots }
  const refusal = dotReadRefusal(cwd, scope)
  if (refusal) throw new Error(refusal)
  const source = resolve(baseDir, expandHome(cwd))
  const binary = programs[command.program]
  const program = command.program === 'tsc' ? '/runtime/node' : binary
  const binds = runtimeBinds(binary, program)
  if (!binds) throw new Error(`${command.program} is unavailable: the trusted executable at ${binary} or its runtime libraries could not be loaded. Use another guarded command or dispatch a task.`)
  if (command.program === 'tsc') {
    const lib = dirname(createRequire(import.meta.url).resolve('typescript/lib/tsc.js'))
    for (const name of await readdir(lib)) {
      if (name === 'tsc.js' || name === '_tsc.js' || /^lib(?:\.[\w.]+)?\.d\.ts$/.test(name)) {
        binds.push('--ro-bind', join(lib, name), '/compiler/' + name)
      }
    }
  }
  const temp = await realpath(tmpdir())
  if (pathInsideRoot(await realpath(source), temp)) throw new Error('The snapshot staging directory must be outside the workspace.')
  const snapshot = await mkdtemp(join(temp, 'dot-read-shell-'))
  try {
    await stageWorkspace(source, snapshot, roots, signal)
    for (const path of command.paths) {
      if (dotReadRefusal(join(source, path), scope) || !await lstat(join(snapshot, path)).catch(() => undefined)) {
        throw new Error('A requested path is unavailable in the guarded workspace view.')
      }
    }
    return await run(bwrap, [...binds, '--ro-bind', snapshot, WORKSPACE], [program, ...command.args], signal)
  } catch (error) {
    if (timeout.aborted && !caller?.aborted) throw new Error('Read-only inspection timed out after 5 seconds.')
    throw error
  } finally {
    await rm(snapshot, { recursive: true, force: true })
  }
}
