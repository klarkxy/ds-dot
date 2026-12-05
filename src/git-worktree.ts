/**
 * Git worktrees for isolated writer tasks (phase 1). Every dot-managed
 * worktree lives under `<homeDir>/worktrees/<slug>` on a `dot/task-<slug>`
 * branch cut from the checkout's current HEAD. The human integrates the
 * delivery from the panel; nothing here touches a checkout dot did not create.
 */
import { execFile, spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path, { isAbsolute, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { ignoredDirName, ignoredFileName, readSnapshotNode, readSnapshotRegular, snapshotDigest, type SnapshotNode } from './artifacts.ts'
import { canonicalPath } from './work.ts'

export const TASK_WORKTREES_DIR = 'worktrees'
export const TASK_BRANCH_PREFIX = 'dot/task-'

export class GitWorktreeError extends HarnessError {
  constructor(message: string) { super(message, 'dot/invalid') }
}

export type GitRunner = (args: readonly string[], cwd: string, opts?: { readonly timeoutMs?: number; readonly raw?: boolean; readonly input?: Uint8Array; readonly stdoutLineMatch?: (line: string) => boolean }) => Promise<string>

const matchGitOutputLine = (args: readonly string[], cwd: string, match: (line: string) => boolean, timeout: number): Promise<string> =>
  new Promise((resolvePromise, reject) => {
    const child = spawn('git', ['-C', cwd, ...args], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], signal: AbortSignal.timeout(timeout),
    })
    let firstMatch = ''
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', line => {
      if (firstMatch === '' && match(line)) firstMatch = line
    })
    lines.once('error', reject)
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0) resolvePromise(firstMatch)
      else reject(new GitWorktreeError(`git ${args.map(sanitizeRemoteDisplay).join(' ')} failed (exit ${code})`))
    })
  })

/** Capture stdout, or stream it to return only the first matching line. Pass `raw` to keep captured stdout untrimmed. */
export const runGit: GitRunner = (args, cwd, opts = {}) =>
  opts.stdoutLineMatch !== undefined ? matchGitOutputLine(args, cwd, opts.stdoutLineMatch, opts.timeoutMs ?? 60_000) : new Promise((resolvePromise, reject) => {
    const child = execFile('git', ['-C', cwd, ...args], { timeout: opts.timeoutMs ?? 60_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = (typeof stderr === 'string' ? stderr : '').trim() || error.message
        reject(new GitWorktreeError(`git ${args.map(sanitizeRemoteDisplay).join(' ')} failed: ${detail}`))
        return
      }
      resolvePromise(opts.raw === true ? stdout : stdout.trim())
    })
    if (opts.input !== undefined) {
      child.stdin?.on('error', reject)
      child.stdin?.end(opts.input)
    }
  })

export interface TaskWorktree {
  readonly repoRoot: string
  readonly worktree: string
  /** The worktree-side counterpart of the requested dir. */
  readonly cwd: string
  readonly branch: string
  readonly baseSha: string
}

const slug = (): string => randomBytes(3).toString('hex')

/** Strip inline userinfo from an http(s) URL so credentials are never persisted, logged, or rendered. */
export function sanitizeRemoteDisplay(remote: string): string {
  if (!/^https?:\/\//i.test(remote)) return remote
  try {
    const parsed = new URL(remote)
    if (!parsed.username && !parsed.password && !/^https?:\/\/[^/?#]*@/i.test(remote)) return remote
    parsed.username = ''
    parsed.password = ''
    return parsed.toString()
  } catch {
    return remote.replace(/^(https?:\/\/)[^/?#]*@/i, '$1')
  }
}

/** A `base` ref or remote value is a refspec operand: never empty, never an option, never whitespace-bearing. */
const checkRefToken = (value: string, what: string): string => {
  const trimmed = value.trim()
  if (trimmed === '' || trimmed !== value || trimmed.startsWith('-') || /[\s\x00]/.test(trimmed)) {
    throw new GitWorktreeError(`invalid ${what} ${JSON.stringify(sanitizeRemoteDisplay(value))}`)
  }
  return trimmed
}

/**
 * Cut a `dot/task-<slug>` worktree for `dir` off the repo's current HEAD — or
 * off `base.ref`, optionally fetched from `base.remote` into a temporary
 * `refs/dot/base/<slug>` first (for example a pull request head on the
 * upstream remote). Refuses when `dir` is not inside a git checkout or HEAD
 * is unborn, so the caller can fall back to a plain change instead of leaving
 * half a worktree.
 */
export async function createTaskWorktree(input: { readonly dir: string; readonly homeDir: string; readonly base?: { readonly ref: string; readonly remote?: string } }, git: GitRunner = runGit): Promise<TaskWorktree> {
  // git reports the physical path (8.3 names expanded, symlinks resolved), so
  // both sides of the inside check go through realpath before comparing.
  const dir = realpathSync.native(resolve(input.dir))
  const repoRoot = await git(['rev-parse', '--show-toplevel'], dir).catch(failure => {
    throw new GitWorktreeError(`worktree isolation needs a git checkout: ${failure instanceof Error ? failure.message : String(failure)}`)
  })
  const root = join(resolve(input.homeDir), TASK_WORKTREES_DIR)
  mkdirSync(root, { recursive: true })
  // Branch, directory and fetch-side temp ref share one slug; a collision
  // retries with a new one.
  let name = slug()
  let baseSha: string
  const ref = input.base === undefined ? undefined : checkRefToken(input.base.ref, 'base ref')
  const remote = input.base?.remote === undefined ? undefined : checkRefToken(input.base.remote, 'base remote')
  if (ref === undefined) {
    baseSha = await git(['rev-parse', '--verify', 'HEAD'], repoRoot).catch(() => {
      throw new GitWorktreeError('worktree isolation needs a commit to branch from (the checkout has no HEAD yet)')
    })
  } else if (remote === undefined) {
    baseSha = await git(['rev-parse', '--verify', `${ref}^{commit}`], repoRoot).catch(failure => {
      throw new GitWorktreeError(`base ref ${ref} does not resolve to a commit: ${failure instanceof Error ? failure.message : String(failure)}`)
    })
  } else {
    const remotes = new Set((await git(['remote'], repoRoot)).split('\n').map(line => line.trim()).filter(Boolean))
    if (!remotes.has(remote)) {
      if (!/^https:\/\//i.test(remote)) {
        throw new GitWorktreeError(`base remote ${sanitizeRemoteDisplay(remote)} is not a configured remote or an https URL`)
      }
      let parsed: URL
      try {
        parsed = new URL(remote)
      } catch {
        throw new GitWorktreeError(`invalid base remote ${sanitizeRemoteDisplay(remote)}`)
      }
      if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || /^https:\/\/[^/?#]*@/i.test(remote)) {
        throw new GitWorktreeError('base remote https URL must not contain credentials; use a configured git remote or credential helper instead')
      }
    }
    const tempRef = `refs/dot/base/${name}`
    await git(['fetch', '--no-tags', '--no-write-fetch-head', '--refmap=', remote, `+${ref}:${tempRef}`], repoRoot, { timeoutMs: 120_000 })
    try {
      baseSha = await git(['rev-parse', '--verify', `${tempRef}^{commit}`], repoRoot)
    } finally {
      // The sha is already in the object store; the temp ref is bookkeeping.
      await git(['update-ref', '-d', tempRef], repoRoot).catch(() => '')
    }
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const branch = `${TASK_BRANCH_PREFIX}${name}`
    const worktree = join(root, name)
    try {
      await git(['worktree', 'add', '-b', branch, worktree, baseSha], repoRoot)
    } catch (failure) {
      if (attempt < 4 && /already exists/i.test(failure instanceof Error ? failure.message : '')) { name = slug(); continue }
      throw failure
    }
    // git reports forward slashes, expanded 8.3 names and resolved symlinks,
    // so compute the in-repo subdir with path.relative on real paths instead
    // of slicing the repoRoot prefix off the raw string.
    const inside = relative(realpathSync.native(repoRoot), dir)
    if (inside === '..' || inside.startsWith(`..${path.sep}`) || isAbsolute(inside)) {
      await removeTaskWorktree({ repoRoot, worktree, branch, baseSha }, git).catch(() => undefined)
      throw new GitWorktreeError(`${input.dir} resolves outside ${repoRoot}`)
    }
    const cwd = inside ? join(worktree, inside) : worktree
    if (inside || existsSync(worktree)) {
      let isDir = false
      try { isDir = statSync(cwd).isDirectory() } catch { isDir = false }
      if (!isDir) {
        await removeTaskWorktree({ repoRoot, worktree, branch, baseSha }, git).catch(() => undefined)
        throw new GitWorktreeError(`directory ${inside.replaceAll('\\', '/')} does not exist as a directory in the target worktree; create the task from the repository root instead`)
      }
    }
    return { repoRoot, worktree, cwd, branch, baseSha }
  }
  throw new GitWorktreeError('could not allocate a unique task worktree name')
}

/** Commit every change in the worktree; returns the new sha, or undefined when the tree was clean. */
export async function commitAll(worktree: string, message: string, git: GitRunner = runGit): Promise<string | undefined> {
  await git(['add', '-A'], worktree)
  const dirty = await git(['status', '--porcelain'], worktree)
  if (dirty === '') return undefined
  await git(['commit', '-m', message], worktree)
  return git(['rev-parse', 'HEAD'], worktree)
}

/** One file the accepted delivery recorded: present content (added/modified) or an expected absence (deleted). */
export interface DeliveredFile {
  readonly path: string
  readonly kind: 'added' | 'modified' | 'deleted'
  readonly sha256?: string
  readonly node?: SnapshotNode
}

/** Paths a `git status --porcelain -z` stream reports, including both sides of a rename. */
const porcelainPaths = (status: string, skipUntracked?: (path: string) => boolean): string[] => {
  const fields = status.split('\0').filter(field => field !== '')
  const paths: string[] = []
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]
    const name = field.slice(3)
    if (field.startsWith('?? ') && skipUntracked?.(name)) continue
    if (name) paths.push(name)
    if (field[0] === 'R' || field[0] === 'C' || field[1] === 'R' || field[1] === 'C') {
      index += 1
      const original = fields[index]
      if (original) paths.push(original)
    }
  }
  return paths
}

const nulPaths = (raw: string): string[] => raw.split('\0').filter(name => name !== '')

function checkoutEntry(target: string) {
  try { return lstatSync(target, { throwIfNoEntry: false }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error
    return undefined
  }
}

function deliveryEntry(root: string, rel: string) {
  const parts = rel.split('/')
  let dir = root
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part)
    const parent = checkoutEntry(dir)
    if (!parent?.isDirectory() || parent.isSymbolicLink()) return undefined
  }
  return checkoutEntry(join(dir, parts.at(-1)!))
}

const treeEntries = async (worktree: string, commit: string, paths: readonly string[], git: GitRunner): Promise<Map<string, { readonly mode: string; readonly type: string; readonly oid: string }>> => {
  const entries = new Map<string, { readonly mode: string; readonly type: string; readonly oid: string }>()
  if (paths.length === 0) return entries
  const output = await git(['--literal-pathspecs', 'ls-tree', '-z', commit, '--', ...paths], worktree, { raw: true })
  for (const record of nulPaths(output)) {
    const tab = record.indexOf('\t')
    if (tab === -1) continue
    const meta = record.slice(0, tab).split(' ')
    const name = record.slice(tab + 1)
    if (meta[0] && meta[1] && meta[2]) entries.set(name, { mode: meta[0], type: meta[1], oid: meta[2] })
  }
  return entries
}

/**
 * Commit exactly the accepted delivery in the worktree — nothing a stray write
 * added afterwards, and no unaccepted commits already landed on the branch.
 * Delivered files must match the acceptance snapshot byte for byte, delivered
 * deleted files must be gone, git must report no other modified or untracked
 * path (apart from untracked snapshot exclusions), and when `baseSha` is given
 * `baseSha..HEAD` must contain only delivered paths whose committed blobs match acceptance. Anything else refuses with
 * `worktree changed since acceptance`, leaving the tree untouched for retry.
 */
export async function commitDelivery(input: {
  readonly worktree: string
  readonly files: readonly DeliveredFile[]
  readonly message: string
  readonly baseSha?: string
  readonly branch?: string
}, git: GitRunner = runGit): Promise<{ readonly ok: true; readonly commitSha: string } | { readonly ok: false; readonly message: string }> {
  const worktree = input.worktree
  if (input.branch !== undefined) {
    const currentBranch = await git(['branch', '--show-current'], worktree)
    if (currentBranch !== input.branch) {
      return { ok: false, message: `worktree changed since acceptance: expected branch ${input.branch}, found ${currentBranch || 'detached HEAD'}` }
    }
  }
  const touched = new Set(input.files.map(file => file.path))
  const expectedOids = new Map<string, string>()
  for (const file of input.files) {
    if (file.kind === 'deleted') {
      const existing = deliveryEntry(worktree, file.path)
      if (existing && !existing.isDirectory()) {
        return { ok: false, message: `worktree changed since acceptance: ${file.path} was restored` }
      }
      continue
    }
    const bytes = file.node ? readSnapshotNode(worktree, file.path, file.node) : readSnapshotRegular(worktree, file.path)
    if (!bytes) return { ok: false, message: `worktree changed since acceptance: ${file.path} is missing` }
    if (file.sha256 !== undefined && snapshotDigest(bytes, file.node) !== file.sha256) {
      return { ok: false, message: `worktree changed since acceptance: ${file.path} was edited` }
    }
    const oid = file.node === 'gitlink' ? Buffer.from(bytes).toString()
      : await git(file.node === 'symlink' ? ['hash-object', '-w', '--stdin'] : ['hash-object', '--path', file.path, '--stdin'], worktree, { input: Buffer.from(bytes) })
    expectedOids.set(file.path, oid)
  }
  // -uall lists each new file inside an untracked directory instead of just the
  // dir name, so a delivered newdir/a.txt is not read as an extra path.
  const status = await git(['status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=dirty'], worktree, { raw: true })
  const extra = porcelainPaths(status, name => {
    const parts = name.split('/')
    const file = parts.pop()!
    return ignoredFileName(file) || parts.some(part => ignoredDirName(part))
  }).filter(name => !touched.has(name))
  if (extra.length > 0) {
    return { ok: false, message: `worktree changed since acceptance: unexpected changes outside the delivery (${extra.join(', ')})` }
  }
  const before = await git(['rev-parse', 'HEAD'], worktree)
  if (input.baseSha && !await git(['merge-base', '--is-ancestor', input.baseSha, before], worktree).then(() => true, () => false)) {
    return { ok: false, message: 'worktree changed since acceptance: HEAD does not descend from the task base' }
  }
  const unexpectedCommitted = async (commit: string): Promise<string[]> => {
    if (!input.baseSha) return []
    const diff = await git(['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=none', input.baseSha, commit], worktree, { raw: true })
    return nulPaths(diff).filter(name => !touched.has(name))
  }
  const extraCommittedBefore = await unexpectedCommitted(before)
  if (extraCommittedBefore.length > 0) {
    return { ok: false, message: `worktree changed since acceptance: unexpected committed changes outside the delivery (${extraCommittedBefore.join(', ')})` }
  }
  const present = input.files.filter(file => file.kind !== 'deleted' && !file.node).map(file => file.path)
  const nodes = input.files.filter(file => file.kind !== 'deleted' && file.node)
  const deleted = input.files.filter(file => file.kind === 'deleted').map(file => file.path)
  if (deleted.length > 0) {
    const sparse = await git(['--literal-pathspecs', 'ls-files', '-t', '--', ...deleted], worktree, { stdoutLineMatch: row => row.startsWith('S ') })
    if (sparse) return { ok: false, message: `worktree changed since acceptance: ${sparse.slice(2)} has skip-worktree set; restore the full checkout before verifying deletions` }
  }
  // Remove exact index entries before adding files that may replace them
  // with directories. -f so an ignored-but-delivered file is staged.
  // --literal-pathspecs keeps names like app/[id]/page.tsx exact, never globs.
  const indexPath = await git(['rev-parse', '--path-format=absolute', '--git-path', 'index'], worktree)
  const indexBefore = existsSync(indexPath) ? readFileSync(indexPath) : undefined
  const restoreIndex = () => {
    if (indexBefore) writeFileSync(indexPath, indexBefore)
    else rmSync(indexPath, { force: true })
  }
  const verifyTree = async (tree: string): Promise<string | undefined> => {
    const extraPaths = await unexpectedCommitted(tree)
    if (extraPaths.length > 0) return `unexpected committed changes outside the delivery (${extraPaths.join(', ')})`
    const entries = await treeEntries(worktree, tree, input.files.map(file => file.path), git)
    for (const file of input.files) {
      const entry = entries.get(file.path)
      if (file.kind === 'deleted') {
        if (entry && entry.type !== 'tree') return `${file.path} is still present in the delivery tree`
        continue
      }
      if (!entry || (file.node === 'gitlink' ? entry.mode !== '160000'
        : file.node === 'symlink' ? entry.mode !== '120000' : !/^100(?:644|755)$/.test(entry.mode))) {
        return `${file.path} is missing from the delivery tree or has the wrong mode`
      }
      if (entry.oid !== expectedOids.get(file.path)) {
        return `${file.path} committed content differs from acceptance`
      }
    }
  }
  try {
    if (deleted.length > 0) await git(['update-index', '--force-remove', '--', ...deleted], worktree)
    if (present.length > 0) await git(['--literal-pathspecs', 'add', '-f', '--', ...present], worktree)
    for (const file of nodes) {
      const mode = file.node === 'symlink' ? '120000' : '160000'
      await git(['update-index', '--add', '--cacheinfo', `${mode},${expectedOids.get(file.path)},${file.path}`], worktree)
    }
    const tree = await git(['write-tree'], worktree)
    const mismatch = await verifyTree(tree)
    if (mismatch) {
      restoreIndex()
      return { ok: false, message: `worktree changed since acceptance: ${mismatch}` }
    }
    const clean = tree === await git(['rev-parse', 'HEAD^{tree}'], worktree)
    if (!clean) await git(['commit', '-m', input.message], worktree)
  } catch (error) {
    restoreIndex()
    throw error
  }
  const commitSha = await git(['rev-parse', 'HEAD'], worktree)
  const mismatch = await verifyTree(commitSha)
  return mismatch ? { ok: false, message: `worktree changed since acceptance: ${mismatch}` } : { ok: true, commitSha }
}

export const deliveryRef = (branch: string): string => `refs/dot/deliveries/${branch}`

export async function committedDeliveryPaths(repoRoot: string, baseSha: string, commitSha: string, git: GitRunner): Promise<{ deliveredPaths: string[]; addedPaths: string[] }> {
  const fields = nulPaths(await git(['diff', '--name-status', '-z', '--no-renames', '--ignore-submodules=none', baseSha, commitSha], repoRoot, { raw: true }))
  const deliveredPaths: string[] = []
  const addedPaths: string[] = []
  for (let index = 0; index < fields.length; index += 2) {
    deliveredPaths.push(fields[index + 1]!)
    if (fields[index] === 'A') addedPaths.push(fields[index + 1]!)
  }
  return { deliveredPaths, addedPaths }
}

/** True when `ref` (a branch) contains commits the base does not. */
export async function hasCommitsBeyond(repoRoot: string, baseSha: string, ref: string, git: GitRunner = runGit): Promise<boolean> {
  const ahead = await git(['rev-list', '--count', `${baseSha}..${ref}`], repoRoot).catch(() => '0')
  return Number(ahead.trim() || '0') > 0
}

export interface MergeResult {
  readonly ok: boolean
  /** Conflicting paths when the merge was aborted. */
  readonly conflicts?: readonly string[]
  /** Branch the task branch merged into. */
  readonly mergedInto?: string
  readonly message?: string
}

/** The ref a `git rev-parse --verify` names, or '' when it does not exist. */
const refAt = async (repoRoot: string, ref: string, git: GitRunner): Promise<string> =>
  git(['rev-parse', '--verify', ref], repoRoot).catch(() => '')

/** An in-progress merge/cherry-pick/revert/rebase makes this checkout unsafe to touch. */
const operationInProgress = async (repoRoot: string, git: GitRunner): Promise<string | undefined> => {
  const [merge, pick, revert, rebaseMerge, rebaseApply] = await Promise.all([
    refAt(repoRoot, 'MERGE_HEAD', git),
    refAt(repoRoot, 'CHERRY_PICK_HEAD', git),
    refAt(repoRoot, 'REVERT_HEAD', git),
    git(['rev-parse', '--git-path', 'rebase-merge'], repoRoot).catch(() => ''),
    git(['rev-parse', '--git-path', 'rebase-apply'], repoRoot).catch(() => ''),
  ])
  if (merge) return 'a merge'
  if (pick) return 'a cherry-pick'
  if (revert) return 'a revert'
  if ((rebaseMerge && existsSync(resolve(repoRoot, rebaseMerge))) || (rebaseApply && existsSync(resolve(repoRoot, rebaseApply)))) return 'a rebase'
  return undefined
}

/**
 * Merge the task branch into `repoRoot`'s current branch with --no-ff.
 * Refuses on a detached HEAD, an in-progress merge/cherry-pick/rebase,
 * uncommitted changes in any of `deliveredPaths`, or an untracked file in the
 * checkout sitting on a path the delivery adds (the merge would silently
 * overwrite it). A conflict aborts only the merge this call started — the
 * human's own MERGE_HEAD is never touched.
 */
export async function mergeInto(input: { readonly repoRoot: string; readonly branch: string; readonly commitSha?: string; readonly deliveredPaths?: readonly string[]; readonly addedPaths?: readonly string[] }, git: GitRunner = runGit): Promise<MergeResult> {
  const current = await git(['branch', '--show-current'], input.repoRoot)
  if (!current) return { ok: false, message: `${input.repoRoot} is on a detached HEAD; check out a branch first` }
  const busy = await operationInProgress(input.repoRoot, git)
  if (busy) return { ok: false, message: `${input.repoRoot} has ${busy} in progress; finish or abort it first` }
  const target = input.commitSha ?? input.branch
  if (input.commitSha && await git(['merge-base', '--is-ancestor', target, 'HEAD'], input.repoRoot).then(() => true, () => false)) {
    return { ok: true, mergedInto: current }
  }
  const status = await git(['status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none'], input.repoRoot, { raw: true })
  // -z keeps paths verbatim (spaces stay unquoted); a rename/copy entry is
  // `XY <new>` followed by a bare `<old>` field, which also counts as dirty.
  const dirty = porcelainPaths(status)
  const blocking = (input.deliveredPaths ?? []).filter(path => dirty.some(row => row === path || row.startsWith(`${path}/`)))
  if (blocking.length > 0) {
    const entries = await git(['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...blocking], input.repoRoot, { raw: true })
    const submodules = nulPaths(entries).filter(row => row.startsWith('160000 ')).map(row => row.slice(row.indexOf('\t') + 1))
    const hint = submodules.length ? `; preserve local submodule changes and sync the checkout before retrying: ${submodules.join(', ')}` : ''
    return { ok: false, message: `uncommitted changes in the checkout overlap the delivery: ${blocking.join(', ')}${hint}` }
  }
  // An added delivery path landing on an existing ignored file is an overwrite
  // git performs quietly (untracked files are already dirty-blocked above); a
  // tracked file merges or conflicts and is handled below.
  const addedPaths = input.addedPaths ?? []
  const present = addedPaths.filter(path => checkoutEntry(join(input.repoRoot, path)))
  if (present.length > 0) {
    const listed = await git(['--literal-pathspecs', 'ls-files', '-z', '--', ...present], input.repoRoot, { raw: true })
    const tracked = new Set(listed.split('\0').filter(name => name !== ''))
    const overwritten = present.filter(path => !tracked.has(path))
    if (overwritten.length > 0) {
      return { ok: false, message: `the checkout already has untracked files the delivery would overwrite: ${overwritten.join(', ')}` }
    }
  }
  try {
    await git(['-c', 'submodule.recurse=false', 'merge', '--no-ff', '--no-edit', target], input.repoRoot)
  } catch (failure) {
    const conflicts = await git(['diff', '--name-only', '--diff-filter=U'], input.repoRoot).catch(() => '')
    // Abort only when the failed merge is this one — MERGE_HEAD pinned to the
    // task branch tip. Another operation's state is left exactly as found.
    const head = await refAt(input.repoRoot, 'MERGE_HEAD', git)
    if (head !== '' && head === await refAt(input.repoRoot, target, git)) {
      await git(['merge', '--abort'], input.repoRoot).catch(() => undefined)
    }
    return {
      ok: false,
      ...(conflicts ? { conflicts: conflicts.split('\n').filter(Boolean) } : {}),
      message: `merge of ${input.branch} conflicted and was aborted: ${failure instanceof Error ? failure.message : String(failure)}`,
    }
  }
  return { ok: true, mergedInto: current }
}

export async function removeCleanDeliveryWorktree(repoRoot: string, worktree: string, branch: string, commitSha: string, git: GitRunner, canRemove = () => true): Promise<boolean> {
  try {
    if (await git(['branch', '--show-current'], worktree) !== branch || await refAt(worktree, 'HEAD', git) !== commitSha) return false
    const hidden = await git(['ls-files', '-v'], worktree, { stdoutLineMatch: row => /^[a-zS] /.test(row) })
    if (hidden !== '') return false
    if (await git(['status', '--porcelain', '--untracked-files=all', '--ignored', '--ignore-submodules=none'], worktree) !== '') return false
    if (!canRemove()) return false
    await git(['worktree', 'remove', worktree], repoRoot)
    return true
  } catch { return false }
}

export async function removeSettledTaskWorktree(input: {
  readonly homeDir: string
  readonly repoRoot: string
  readonly worktree: string
  readonly branch: string
  readonly commitSha: string
  readonly mergedInto?: string
}, git: GitRunner, canRemove: () => boolean): Promise<boolean> {
  try {
    const { repoRoot, branch, commitSha, mergedInto } = input
    if (!branch.startsWith(TASK_BRANCH_PREFIX) || !/^[\da-f]{40}(?:[\da-f]{24})?$/.test(commitSha)) return false
    const slug = branch.slice(TASK_BRANCH_PREFIX.length)
    if (!/^[\da-f]{6}$/.test(slug)) return false
    const expected = join(resolve(input.homeDir), TASK_WORKTREES_DIR, slug)
    if (canonicalPath(input.worktree) !== canonicalPath(expected)) return false
    if (!(await lstat(input.worktree)).isDirectory()) return false
    const worktree = await realpath(input.worktree)
    if (canonicalPath(worktree) !== canonicalPath(join(await realpath(input.homeDir), TASK_WORKTREES_DIR, slug))) return false
    if (canonicalPath(worktree) === canonicalPath(await realpath(repoRoot))) return false
    const registered = (await git(['worktree', 'list', '--porcelain', '-z'], repoRoot, { raw: true })).split('\0\0')
    const ref = `refs/heads/${branch}`
    const matching = registered.map(row => row.split('\0')).filter(row =>
      row[0]?.startsWith('worktree ') && canonicalPath(row[0].slice(9)) === canonicalPath(worktree))
    if (matching.length !== 1) return false
    const [entry] = matching
    if (!entry!.includes(`branch ${ref}`) || !entry!.includes(`HEAD ${commitSha}`) || entry!.some(field => /^(locked|prunable)( |$)/.test(field))) return false
    const commonDir = ['rev-parse', '--path-format=absolute', '--git-common-dir']
    if (canonicalPath(await realpath(await git(commonDir, repoRoot))) !== canonicalPath(await realpath(await git(commonDir, worktree)))) return false
    if (mergedInto !== undefined) {
      await git(['merge-base', '--is-ancestor', commitSha, `refs/heads/${mergedInto}`], repoRoot)
    } else if (await git(['for-each-ref', '--format=%(refname)', deliveryRef(branch)], repoRoot) !== '') return false
    const gitDir = await realpath(await git(['rev-parse', '--absolute-git-dir'], worktree))
    const pending = await Promise.all(
      ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'sequencer', 'rebase-merge', 'rebase-apply']
        .map(name => lstat(join(gitDir, name)).then(() => true, (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return false
          throw error
        })),
    )
    if (pending.some(Boolean)) return false
    return removeCleanDeliveryWorktree(repoRoot, worktree, branch, commitSha, git, canRemove)
  } catch { return false }
}

/**
 * Remove the worktree and optionally its branch. `git branch -d` refuses
 * unmerged work, so the default path can never drop delivered commits — a
 * branch that was never committed (or was already merged) deletes cleanly,
 * anything else stays for the human. `force` uses -D for explicit discards.
 */
export async function removeTaskWorktree(input: { readonly repoRoot: string; readonly worktree: string; readonly branch?: string; readonly baseSha?: string; readonly force?: boolean }, git: GitRunner = runGit): Promise<void> {
  const removed = await git(['worktree', 'remove', '--force', input.worktree], input.repoRoot).then(() => true, () => {
    // The dir may already be gone (a removed entry is not an error worth surfacing).
    rmSync(input.worktree, { recursive: true, force: true })
    return git(['worktree', 'prune'], input.repoRoot).then(() => true, () => false)
  })
  if (!input.branch) return
  if (input.force) {
    await git(['branch', '-D', input.branch], input.repoRoot).catch(() => undefined)
    return
  }
  if (removed && input.baseSha) {
    const ref = `refs/heads/${input.branch}`
    const listed = await git(['worktree', 'list', '--porcelain'], input.repoRoot).catch(() => undefined)
    const checkedOutElsewhere = listed === undefined || listed.split(/\r?\n/).some(line => line === `branch ${ref}`)
    if (!checkedOutElsewhere && await refAt(input.repoRoot, ref, git) === input.baseSha) {
      const deleted = await git(['update-ref', '-d', ref, input.baseSha], input.repoRoot).then(() => true, () => false)
      if (deleted) return
    }
  }
  await git(['branch', '-d', input.branch], input.repoRoot).catch(() => undefined)
}

/** The `<homeDir>/worktrees` row this cwd belongs to, or undefined. */
export function taskWorktreeRoot(cwd: string, homeDir: string, platform: NodeJS.Platform = process.platform): string | undefined {
  // Stored cwds are canonicalized like WorkBook paths (case-folded on win32
  // only), so compare through canonicalPath — a `C:` vs `c:` mismatch must not
  // silently miss rows, and Linux/macOS stay case-sensitive.
  const api = platform === 'win32' ? path.win32 : path.posix
  const root = api.join(api.resolve(homeDir), TASK_WORKTREES_DIR)
  const inside = api.relative(canonicalPath(root, platform), canonicalPath(cwd, platform))
  if (inside === '' || inside === '..' || inside.startsWith(`..${api.sep}`) || api.isAbsolute(inside)) return undefined
  const first = inside.split(api.sep)[0]
  return first ? api.join(root, first) : undefined
}

/** Directory names dot currently manages under `<homeDir>/worktrees` (for reset preview/cleanup). */
export function listTaskWorktrees(homeDir: string): readonly string[] {
  const root = join(resolve(homeDir), TASK_WORKTREES_DIR)
  try {
    return readdirSync(root, { withFileTypes: true }).filter(row => row.isDirectory()).map(row => join(root, row.name))
  } catch {
    return []
  }
}
