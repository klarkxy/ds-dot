/**
 * Immutable content snapshots for a baseline or a delivery subject.
 * A saved manifest is never overwritten. Bodies are written first; a failure
 * leaves no manifest and does not delete one that already exists.
 * Directory walks skip dependency/VCS trees and record those paths plus source
 * link boundaries in `exclusions` without following them.
 */
import { createHash, randomUUID } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { link, lstat as lstatAsync, mkdir, open, readdir as readdirAsync, readlink as readlinkAsync, realpath as realpathAsync, rm, stat as statAsync, writeFile, type FileHandle } from 'node:fs/promises'
import path, { basename, dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { credentialLikePath } from './approval-risk.ts'
import { absoluteScopePath, canonicalPath, isSameOrChildPath, onDiskPath, physicalPath, samePhysicalPath, scopeWrites, type WriteScope } from './work.ts'

/** Maximum single-file size admitted into a snapshot (64 MiB). */
export const SNAPSHOT_MAX_FILE_BYTES = 64 * 1024 * 1024
const BLOB_HASH = /^[a-f0-9]{64}$/
const GIT_OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const GIT_BASELINE_REF = /^refs\/dot\/baselines\/[a-f0-9-]{36}$/
const gitExec = promisify(execFile)
const gitOptions = { timeout: 30_000, maxBuffer: 128 * 1024 * 1024, encoding: 'buffer' } as const
const ORPHAN_BLOB_TEMP = /^\.tmp-[a-f0-9-]{36}$/
const ORPHAN_BLOB_TEMP_AGE_MS = 24 * 60 * 60 * 1000

/**
 * Dependency, VCS, and transient build caches skipped during directory walks.
 * Explicit `type: 'file'` scopes still read the named file directly.
 */
export const SNAPSHOT_IGNORED_DIRS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  '.pnpm-store',
  '.venv',
  '__pycache__',
  '.turbo',
  '.next',
  '.nuxt',
  '.cache',
  '.pytest_cache',
  '.svelte-kit',
  '.parcel-cache',
  '.vite',
  '.gradle',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
])

const SNAPSHOT_IGNORED_FILES: ReadonlySet<string> = new Set([
  '.DS_Store',
])

export interface SnapshotEntry {
  readonly path: string
  readonly sha256: string
  readonly bytes: number
  readonly deleted?: boolean
  readonly node?: SnapshotNode
}

export type SnapshotNode = 'symlink' | 'gitlink'
interface SnapshotNodeBody { readonly node: SnapshotNode; readonly body: Uint8Array }

export interface SnapshotExclusion {
  readonly path: string
  readonly reason: string
}

export interface SnapshotManifest {
  readonly root: string
  readonly recordsGitlinks?: true
  /** True only when the collector scanned the scope and found no files. */
  readonly empty: boolean
  readonly saved: readonly SnapshotEntry[]
  readonly deleted: readonly string[]
  /**
   * Top-level skipped trees and link boundaries. Omitted on pre-exclusion
   * manifests; an empty array means the scan declared none.
   */
  readonly exclusions?: readonly SnapshotExclusion[]
  readonly gitIgnored?: readonly string[]
  readonly gitProtected?: readonly string[]
  readonly gitOpenDirs?: readonly string[]
  readonly gitBaseline?: GitBaseline
}

interface GitBaseline {
  readonly commonDir: string
  readonly head: string
  readonly status: string
  readonly ref: string
  readonly objects: Readonly<Record<string, string>>
}

export interface SnapshotSource {
  readonly path: string
  readonly body?: Uint8Array
  readonly deleted?: boolean
  readonly node?: SnapshotNode
}

export type SnapshotFile = {
  readonly path: string
  readonly source: string
  readonly maxFileBytes: number
} | ({ readonly path: string } & SnapshotNodeBody)

export interface SnapshotCapture {
  readonly root: string
  readonly empty?: boolean
  readonly exclusions?: readonly SnapshotExclusion[]
  readonly gitIgnored?: readonly string[]
  readonly gitProtected?: readonly string[]
  readonly gitOpenDirs?: readonly string[]
}

export interface ScopeCapture<File = SnapshotSource> {
  readonly files: File[]
  readonly empty: boolean
  readonly exclusions: readonly SnapshotExclusion[]
  readonly gitIgnored?: readonly string[]
  readonly gitProtected?: readonly string[]
  readonly gitOpenDirs?: readonly string[]
}

export class SnapshotError extends Error {
  constructor(message: string) { super(message); this.name = 'SnapshotError' }
}

export class SnapshotSourceError extends SnapshotError {}
export class SnapshotScopeLinkError extends SnapshotError {}

export function sha256(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
}

export function snapshotDigest(body: Uint8Array, node?: SnapshotNode): string {
  return snapshotHasher(node).update(body).digest('hex')
}

function snapshotHasher(node?: SnapshotNode) {
  const hash = createHash('sha256')
  return node ? hash.update(`${node}\0`) : hash
}

/** Write the legacy local-blob layout for fixture snapshots. */
export function saveLocalSnapshot(dir: string, files: readonly SnapshotSource[], failOn?: string, capture?: SnapshotCapture): SnapshotManifest {
  const manifestPath = join(dir, 'manifest.json')
  if (existsSync(manifestPath)) throw new SnapshotError(`snapshot ${dir} is immutable`)
  const blobs = join(dir, 'blobs')
  mkdirSync(blobs, { recursive: true })
  const saved: SnapshotEntry[] = []
  const deleted: string[] = []
  for (const file of files) {
    if (failOn && file.path === failOn) throw new SnapshotError(`SAVE_ENTRY_FAILED ${file.path}`)
    if (file.deleted) {
      deleted.push(file.path)
      continue
    }
    if (!file.body) throw new SnapshotError(`missing body for ${file.path}`)
    const hash = snapshotDigest(file.body, file.node)
    const target = join(blobs, hash)
    if (!existsSync(target)) {
      writeFileSync(target, file.body, { flag: 'wx' })
    } else if (snapshotDigest(readFileSync(target), file.node) !== hash) {
      throw new SnapshotError(`corrupt blob ${file.path}`)
    }
    saved.push({ path: file.path, sha256: hash, bytes: file.body.byteLength, ...(file.node ? { node: file.node } : {}) })
  }
  const manifest = snapshotManifest(saved, deleted, capture)
  writeFileSync(manifestPath, JSON.stringify(manifest))
  return manifest
}

function snapshotManifest(saved: SnapshotEntry[], deleted: string[], capture?: SnapshotCapture, gitBaseline?: GitBaseline): SnapshotManifest {
  return {
    root: capture?.root ?? '',
    recordsGitlinks: true,
    empty: capture?.empty === true,
    saved,
    deleted,
    exclusions: capture?.exclusions ?? [],
    gitIgnored: capture?.gitIgnored,
    gitProtected: capture?.gitProtected,
    gitOpenDirs: capture?.gitOpenDirs,
    ...(gitBaseline ? { gitBaseline } : {}),
  }
}

async function digestFile(file: string, rel: string, limit: number, copy?: FileHandle, expectedBytes?: number, gitHash?: 'sha1' | 'sha256', node?: SnapshotNode): Promise<{ sha256: string; bytes: number; oid?: string }> {
  if (process.platform === 'win32' && await isLinkAsync(file, process.platform)) {
    throw new SnapshotError(`refusing to follow a link at ${file}`)
  }
  const handle = await open(file, process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new SnapshotError(`${file} is not a file`)
    const checkSize = (size: number) => {
      if (expectedBytes !== undefined && size > expectedBytes) throw new SnapshotError(`corrupt blob ${rel}`)
      if (size > limit) throw new SnapshotError(`file ${rel} exceeds snapshot size limit (${size} > ${limit} bytes)`)
    }
    if (expectedBytes !== undefined && info.size !== expectedBytes) throw new SnapshotError(`corrupt blob ${rel}`)
    checkSize(info.size)
    const hash = snapshotHasher(node)
    const object = gitHash && createHash(gitHash).update(`blob ${info.size}\0`)
    const buffer = Buffer.allocUnsafe(128 * 1024)
    let bytes = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, bytes)
      if (bytesRead === 0) break
      bytes += bytesRead
      checkSize(bytes)
      const chunk = buffer.subarray(0, bytesRead)
      hash.update(chunk)
      if (object) object.update(chunk)
      if (copy) await copy.writeFile(chunk)
    }
    return { sha256: hash.digest('hex'), bytes, ...(object && bytes === info.size ? { oid: object.digest('hex') } : {}) }
  } finally {
    await handle.close()
  }
}

async function verifyBlob(target: string, entry: SnapshotEntry): Promise<boolean> {
  let stored: Awaited<ReturnType<typeof digestFile>>
  try { stored = await digestFile(target, entry.path, entry.bytes, undefined, entry.bytes, undefined, entry.node) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (stored.sha256 !== entry.sha256 || stored.bytes !== entry.bytes) throw new SnapshotError(`corrupt blob ${entry.path}`)
  return true
}

async function publishFile(temporary: string, target: string): Promise<boolean> {
  try {
    await link(temporary, target)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return false
    if (!unsupportedLink(code)) throw error
    // No await between the check and the atomic rename in the fallback.
    if (lstatSync(target, { throwIfNoEntry: false })) return false
    try { renameSync(temporary, target) } catch (error) {
      const renameCode = (error as NodeJS.ErrnoException).code
      if (renameCode && ['EPERM', 'EACCES', 'EEXIST'].includes(renameCode) &&
          lstatSync(target, { throwIfNoEntry: false })) return false
      throw error
    }
    return true
  }
}

function unsupportedLink(code: string | undefined): boolean {
  return code !== undefined && ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EMLINK'].includes(code)
}

async function pinBlob(source: string, local: string, entry: SnapshotEntry): Promise<boolean> {
  try { await link(source, local) } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || unsupportedLink(code)) return false
    if (code === 'EEXIST' && await verifyBlob(local, entry)) return true
    throw error
  }
  try {
    if (!(await verifyBlob(local, entry))) throw new SnapshotError(`missing blob ${entry.path}`)
  } catch (error) {
    await rm(local, { force: true })
    throw error
  }
  return true
}

interface GitObjectCandidate {
  readonly oid: string
  readonly algorithm: 'sha1' | 'sha256'
}

async function saveBlob(cas: string, blobs: string, file: SnapshotFile, verified: Set<string>, candidate?: GitObjectCandidate, fromGit?: Map<string, string>): Promise<SnapshotEntry> {
  const sourceDigest = async (copy?: FileHandle) => {
    if ('node' in file) {
      if (copy) await copy.writeFile(file.body)
      return { sha256: snapshotDigest(file.body, file.node), bytes: file.body.byteLength, oid: undefined }
    }
    try { return await digestFile(file.source, file.path, file.maxFileBytes, copy, undefined, copy ? undefined : candidate?.algorithm) } catch (error) {
      throw new SnapshotSourceError(error instanceof Error ? error.message : `could not read ${file.path}`)
    }
  }
  const digest = await sourceDigest()
  const entry = { path: file.path, sha256: digest.sha256, bytes: digest.bytes, ...('node' in file ? { node: file.node } : {}) }
  if (candidate && digest.oid === candidate.oid && fromGit) {
    fromGit.set(file.path, candidate.oid)
    return entry
  }
  if (verified.has(entry.sha256)) return entry
  const linked = join(cas, 'linked', entry.sha256)
  const local = join(blobs, entry.sha256)
  if (!(await verifyBlob(local, entry)) && !(await pinBlob(linked, local, entry))) {
    const temporary = join(blobs, `.tmp-${randomUUID()}`)
    const copy = await open(temporary, 'wx')
    try {
      let written: typeof digest
      try { written = await sourceDigest(copy) } finally { await copy.close() }
      if (written.sha256 !== entry.sha256 || written.bytes !== entry.bytes) throw new SnapshotSourceError(`file ${entry.path} changed during snapshot`)
      try { await link(temporary, linked) } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST' && !unsupportedLink(code)) throw error
      }
      if (!(await pinBlob(linked, local, entry)) &&
          !(await publishFile(temporary, local)) && !(await verifyBlob(local, entry))) {
        throw new SnapshotError(`missing blob ${entry.path}`)
      }
    } finally {
      await rm(temporary, { force: true })
    }
  }
  verified.add(entry.sha256)
  return entry
}

interface GitBaselinePlan {
  readonly commonDir: string
  readonly head: string
  readonly status: string
  readonly candidates: ReadonlyMap<string, GitObjectCandidate>
}

async function planGitBaseline(root: string): Promise<GitBaselinePlan | undefined> {
  if (process.env.GIT_OBJECT_DIRECTORY || process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES) return undefined
  const git = async (...args: string[]) => (await gitExec('git', ['--no-optional-locks', '--no-replace-objects', ...args], { ...gitOptions, cwd: root })).stdout
  try {
    const head = (await git('rev-parse', '--verify', 'HEAD^{commit}')).toString().trim()
    if (!GIT_OID.test(head)) return undefined
    const [common, prefix, porcelain, tree] = await Promise.all([
      git('rev-parse', '--path-format=absolute', '--git-common-dir'),
      git('rev-parse', '--show-prefix'),
      git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none'),
      git('ls-tree', '-r', '-z', '--full-tree', head),
    ])
    const line = (value: Buffer) => value.toString('utf8').replace(/\r?\n$/, '')
    const commonDir = line(common)
    if (!path.isAbsolute(commonDir)) return undefined
    if (lstatSync(join(commonDir, 'objects', 'info', 'alternates'), { throwIfNoEntry: false })) return undefined
    try {
      await git('config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor)$')
      return undefined
    } catch (error) {
      if ((error as { code?: unknown }).code !== 1) return undefined
    }
    const pathPrefix = line(prefix)
    const status = porcelain.toString('utf8')
    if (!Buffer.from(status).equals(porcelain)) return undefined
    const dirty = new Set(status.split('\0').filter(Boolean).map(item => foldRel(item.slice(3))))
    const algorithm = head.length === 40 ? 'sha1' : 'sha256'
    const candidates = new Map<string, GitObjectCandidate>()
    for (const row of tree.toString('utf8').split('\0')) {
      const match = /^100(?:644|755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(row)
      if (!match || match[1]!.length !== head.length || !match[2]!.startsWith(pathPrefix) || dirty.has(foldRel(match[2]!))) continue
      candidates.set(foldRel(match[2]!.slice(pathPrefix.length)), { oid: match[1]!, algorithm })
    }
    return { commonDir, head, status, candidates }
  } catch { return undefined }
}

function gitObjectArgs(commonDir: string): string[] {
  return ['--no-replace-objects', `--git-dir=${commonDir}`]
}

function gitPinArgs(commonDir: string): string[] {
  return [...gitObjectArgs(commonDir), '-c', 'core.hooksPath=/dev/null', 'update-ref']
}

async function saveGitBaseline(dir: string, files: readonly (SnapshotFile | { readonly path: string; readonly deleted: true })[], failOn: string | undefined, capture: SnapshotCapture): Promise<SnapshotManifest> {
  const plan = await planGitBaseline(capture.root)
  if (!plan) return writeSnapshot(dir, files, failOn, capture)
  try {
    return await writeSnapshot(dir, files, failOn, capture, plan)
  } catch (error) {
    if (error instanceof GitPinError) return writeSnapshot(dir, files, failOn, capture)
    throw error
  }
}

class GitPinError extends SnapshotError {}

function dropGitPin(git: Pick<GitBaseline, 'commonDir' | 'ref' | 'head'>): void {
  try {
    execFileSync('git', [...gitPinArgs(git.commonDir), '-d', git.ref, git.head], { ...gitOptions, stdio: 'ignore' })
  } catch { /* best-effort GC */ }
}

/** Publish the manifest only after all its blobs have been committed. */
export async function saveSnapshot(dir: string, files: readonly (SnapshotFile | { readonly path: string; readonly deleted: true })[], failOn?: string, capture?: SnapshotCapture, gitBaseline = false): Promise<SnapshotManifest> {
  return gitBaseline && capture ? saveGitBaseline(dir, files, failOn, capture) : writeSnapshot(dir, files, failOn, capture)
}

async function writeSnapshot(dir: string, files: readonly (SnapshotFile | { readonly path: string; readonly deleted: true })[], failOn?: string, capture?: SnapshotCapture, git?: GitBaselinePlan): Promise<SnapshotManifest> {
  const manifestPath = join(dir, 'manifest.json')
  if (existsSync(manifestPath)) throw new SnapshotError(`snapshot ${dir} is immutable`)
  const cas = sharedBlobDir(dir)
  const blobs = join(dir, 'blobs')
  await mkdir(blobs, { recursive: true })
  await mkdir(join(cas, 'linked'), { recursive: true })
  const saved: SnapshotEntry[] = []
  const deleted: string[] = []
  const verified = new Set<string>()
  const objects = new Map<string, string>()
  for (const file of files) {
    if (failOn && file.path === failOn) throw new SnapshotError(`SAVE_ENTRY_FAILED ${file.path}`)
    if ('deleted' in file) deleted.push(file.path)
    else saved.push(await saveBlob(cas, blobs, file, verified, git?.candidates.get(foldRel(file.path)), objects))
  }
  const baseline = git && {
    commonDir: git.commonDir, head: git.head, status: git.status,
    ref: `refs/dot/baselines/${randomUUID()}`, objects: Object.fromEntries(objects),
  }
  const manifest = snapshotManifest(saved, deleted, capture, baseline)
  const temporary = join(dir, `.manifest-${randomUUID()}`)
  let pinned = false
  try {
    await writeFile(temporary, JSON.stringify(manifest), { flag: 'wx' })
    if (baseline) {
      try {
        await gitExec('git', [...gitPinArgs(baseline.commonDir), baseline.ref, baseline.head, '0'.repeat(baseline.head.length)], gitOptions)
        pinned = true
      } catch { throw new GitPinError('could not retain the baseline Git commit') }
    }
    if (!(await publishFile(temporary, manifestPath))) throw new SnapshotError(`snapshot ${dir} is immutable`)
  } catch (error) {
    if (pinned && baseline) dropGitPin(baseline)
    throw error
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
  return manifest
}

/** Remove all snapshots, evidence, subject records, and shared CAS blobs under `homeDir`. */
export function wipeArtifacts(homeDir: string): void {
  const root = join(homeDir, 'artifacts')
  const pins = existsSync(root) ? readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('base-'))
    .flatMap(entry => {
      const pin = readGitPin(join(root, entry.name))
      return pin ? [pin] : []
    }) : []
  rmSync(root, { recursive: true, force: true })
  for (const pin of pins) dropGitPin(pin)
  rmSync(join(homeDir, 'cas-blobs'), { recursive: true, force: true })
}

function readGitPin(dir: string): GitBaseline | undefined {
  try { return parseManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))).gitBaseline } catch { return undefined }
}

/** Prune completed baseline/subject snapshot directories not present in `keepRefs`. */
export function pruneSnapshots(homeDir: string, keepRefs: ReadonlySet<string>): number {
  const root = join(homeDir, 'artifacts')
  if (!existsSync(root)) return 0
  let removed = 0
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (!/^(?:base|sub)-/.test(entry.name) || keepRefs.has(entry.name)) continue
    const dir = join(root, entry.name)
    if (!existsSync(join(dir, 'manifest.json'))) continue
    try {
      const pin = entry.name.startsWith('base-') ? readGitPin(dir) : undefined
      rmSync(dir, { recursive: true, force: true })
      if (pin) dropGitPin(pin)
      removed += 1
    } catch { /* best-effort GC */ }
  }
  pruneSharedBlobs(join(homeDir, 'cas-blobs'))
  return removed
}

function pruneSharedBlobs(cas: string): void {
  if (!existsSync(cas)) return
  try {
    const cutoff = Date.now() - ORPHAN_BLOB_TEMP_AGE_MS
    for (const entry of readdirSync(cas, { withFileTypes: true })) {
      if (!entry.isFile() || !ORPHAN_BLOB_TEMP.test(entry.name)) continue
      const target = join(cas, entry.name)
      const info = lstatSync(target, { throwIfNoEntry: false })
      if (info?.isFile() && info.mtimeMs < cutoff) rmSync(target, { force: true })
    }
  } catch { /* best-effort GC */ }
  const linked = join(cas, 'linked')
  if (!existsSync(linked)) return
  try {
    // Snapshots pin the inode before publishing. An unlink racing with a new
    // pin either leaves its inode readable or forces the writer to restage it.
    for (const entry of readdirSync(linked, { withFileTypes: true })) {
      if (!entry.isFile() || !BLOB_HASH.test(entry.name)) continue
      const target = join(linked, entry.name)
      if (lstatSync(target, { throwIfNoEntry: false })?.nlink === 1) rmSync(target, { force: true })
    }
  } catch { /* best-effort GC */ }
}

function sharedBlobDir(dir: string): string {
  const artifacts = dirname(resolve(dir))
  if (basename(artifacts) !== 'artifacts') throw new SnapshotError(`snapshot ${dir} is not inside an artifacts directory`)
  return join(dirname(artifacts), 'cas-blobs')
}

function resolveBlobPath(dir: string, hash: string): string {
  const local = join(dir, 'blobs', hash)
  if (existsSync(local)) return local
  return join(sharedBlobDir(dir), hash)
}

/** Read the live scope into local snapshot sources. */
export function captureScope(root: string, scope: string, type: 'file' | 'directory', platform: NodeJS.Platform = process.platform, maxFileBytes = SNAPSHOT_MAX_FILE_BYTES, filter?: SnapshotFilter): ScopeCapture {
  const scanned = scanScope(root, scope, type, platform, filter)
  const files: SnapshotSource[] = scanned.files.map(rel => {
    const node = scanned.nodes?.get(rel)
    if (node) return { path: rel, ...node }
    const full = join(root, ...rel.split('/'))
    const size = statSync(full).size
    if (size > maxFileBytes) {
      throw new SnapshotError(`file ${rel} exceeds snapshot size limit (${size} > ${maxFileBytes} bytes)`)
    }
    return { path: rel, body: new Uint8Array(readFileSync(full)) }
  })
  return { files, empty: scanned.files.length === 0, exclusions: scanned.exclusions, gitIgnored: scanned.gitIgnored, gitProtected: scanned.gitProtected, gitOpenDirs: scanned.gitOpenDirs }
}

/** Collect file descriptors; saveSnapshot opens and streams each body. */
export async function captureScopeAsync(root: string, scope: string, type: 'file' | 'directory', platform: NodeJS.Platform = process.platform, maxFileBytes = SNAPSHOT_MAX_FILE_BYTES, filter?: SnapshotFilter): Promise<ScopeCapture<SnapshotFile>> {
  const scanned = await scanScopeAsync(root, scope, type, platform, filter)
  const files = []
  for (const rel of scanned.files) {
    const node = scanned.nodes?.get(rel)
    if (node) { files.push({ path: rel, ...node }); continue }
    const source = join(root, ...rel.split('/'))
    const info = await statAsync(source)
    if (info.size > maxFileBytes) throw new SnapshotError(`file ${rel} exceeds snapshot size limit (${info.size} > ${maxFileBytes} bytes)`)
    files.push({ path: rel, source, maxFileBytes })
  }
  return { files, empty: scanned.files.length === 0, exclusions: scanned.exclusions, gitIgnored: scanned.gitIgnored, gitProtected: scanned.gitProtected, gitOpenDirs: scanned.gitOpenDirs }
}

/**
 * Read and verify a snapshot manifest and blob presence/byte-lengths without
 * reading every blob body into memory. Use when only metadata/hashes are needed.
 */
export function readManifest(dir: string): SnapshotManifest {
  const manifest = parseManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')))
  const git = manifest.gitBaseline
  const gitEntries = git && manifest.saved.filter(entry => Object.hasOwn(git.objects, entry.path))
  for (const entry of manifest.saved) {
    if (!/^[a-f0-9]{64}$/.test(entry.sha256)) throw new SnapshotError(`invalid blob hash ${entry.path}`)
    if (git && Object.hasOwn(git.objects, entry.path)) continue
    const target = resolveBlobPath(dir, entry.sha256)
    let size = -1
    try { size = statSync(target).size } catch { throw new SnapshotError(`missing blob ${entry.path}`) }
    if (size !== entry.bytes) throw new SnapshotError(`corrupt blob ${entry.path}`)
  }
  if (git && gitEntries?.length) {
    let objects: string[]
    try {
      const input = Buffer.from(gitEntries.map(entry => git.objects[entry.path]).join('\n') + '\n')
      objects = execFileSync('git', [...gitObjectArgs(git.commonDir), 'cat-file', '--batch-check'], { ...gitOptions, input, stdio: ['pipe', 'pipe', 'ignore'] }).toString().split('\n')
    } catch { throw new SnapshotError('baseline Git objects are unavailable') }
    for (const [i, entry] of gitEntries.entries()) {
      if (objects[i] !== `${git.objects[entry.path]} blob ${entry.bytes}`) throw new SnapshotError(`missing or corrupt Git blob ${entry.path}`)
    }
  }
  return manifest
}

function readSavedBody(dir: string, manifest: SnapshotManifest, entry: SnapshotEntry): Buffer {
  if (!BLOB_HASH.test(entry.sha256)) throw new SnapshotError(`invalid blob hash ${entry.path}`)
  const git = manifest.gitBaseline
  const body = git && Object.hasOwn(git.objects, entry.path)
    ? execFileSync('git', [...gitObjectArgs(git.commonDir), 'cat-file', 'blob', git.objects[entry.path]!], { ...gitOptions, stdio: ['ignore', 'pipe', 'ignore'] })
    : readFileSync(resolveBlobPath(dir, entry.sha256))
  if (snapshotDigest(body, entry.node) !== entry.sha256 || body.byteLength !== entry.bytes) throw new SnapshotError(`corrupt blob ${entry.path}`)
  return body
}

/** Read and SHA-256 verify a single file body from a saved snapshot. */
export function readSnapshotEntry(dir: string, relPath: string, platform: NodeJS.Platform = process.platform): Uint8Array | undefined {
  return readSnapshotFile(dir, relPath, platform)?.body
}

export function readSnapshotFile(dir: string, relPath: string, platform: NodeJS.Platform = process.platform): { body: Uint8Array; node?: SnapshotNode } | undefined {
  const manifest = parseManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')))
  const entry = manifest.saved.find(item => sameRel(item.path, relPath, platform))
  if (!entry) return undefined
  return { body: new Uint8Array(readSavedBody(dir, manifest, entry)), node: entry.node }
}

export function readSnapshot(dir: string): { readonly manifest: SnapshotManifest; readonly bodies: ReadonlyMap<string, Uint8Array> } {
  const manifest = parseManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')))
  const bodies = new Map<string, Uint8Array>()
  for (const entry of manifest.saved) {
    bodies.set(entry.path, readSavedBody(dir, manifest, entry))
  }
  return { manifest, bodies }
}

/**
 * A baseline covers a write scope only when its root matches and every live
 * file in that scope was saved with the same bytes. A declared cover list is
 * not evidence. An empty scope is valid only when the snapshot says it was
 * scanned empty and the directory still has no files.
 */
export function baselineCaptures(run: { readonly cwd: string; readonly workspaceRoot: string; readonly writeScope: WriteScope }, manifest: SnapshotManifest, platform: NodeJS.Platform = process.platform): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (!scopeWrites(run.writeScope)) return { ok: true }
  if (!manifest.root) return { ok: false, reason: 'snapshot has no captured root' }
  if (!samePhysicalPath(manifest.root, run.workspaceRoot, platform)) return { ok: false, reason: `snapshot root ${manifest.root} is not ${run.workspaceRoot}` }
  const scopes = run.writeScope.kind === 'workspace-exclusive'
    ? [{ path: run.workspaceRoot, type: 'directory' as const }]
    : run.writeScope.paths
  let legacySymlinks: ReadonlySet<string> | undefined
  for (const scope of scopes) {
    let absolute: string
    let liveRoot: string
    try {
      liveRoot = platform === process.platform && existsSync(manifest.root) ? physicalPath(manifest.root) : manifest.root
      absolute = snapshotScopeTarget(run.workspaceRoot, scope.path, platform, liveRoot)
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'scope could not be resolved' }
    }
    let live: ScopeScan
    try {
      live = scanScope(liveRoot, absolute, scope.type, platform, snapshotFilter({
        ignored: manifest.gitIgnored, protected: manifest.gitProtected, openDirs: manifest.gitOpenDirs,
        legacyLinks: manifest.exclusions?.filter(item => isLinkReason(item.reason)),
      }))
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'scope could not be read' }
    }
    const conflict = live.exclusions.find(item => isUnmergedLinkReason(item.reason))
      ?? manifest.exclusions?.find(item => isUnmergedLinkReason(item.reason) && scopeMentions(absolute, liveRoot, item.path, platform))
    if (conflict) return { ok: false, reason: `${conflict.reason} at ${conflict.path}; resolve the Git conflict before capturing a baseline` }
    for (const rel of live.files) {
      if (manifest.deleted.some(item => sameRel(item, rel, platform))) return { ok: false, reason: `deleted path still exists: ${rel}` }
      const saved = manifest.saved.find(item => sameRel(item.path, rel, platform))
      const node = live.nodes?.get(rel)
      if (!saved) return { ok: false, reason: `omitted ${rel}` }
      const legacyPlaceholder = !manifest.recordsGitlinks && !saved.node && node?.node === 'symlink'
        && (legacySymlinks ??= legacyBaselineSymlinks(manifest, platform)).has(foldRel(saved.path, platform))
        && snapshotPlaceholderHash(liveRoot, rel, snapshotDigest(node.body, 'symlink')) === saved.sha256
      if (node?.node !== saved.node && !legacyPlaceholder) return { ok: false, reason: `content mismatch ${rel}` }
      const body = node?.body ?? readSnapshotRegular(liveRoot, rel)
      if (!body || snapshotDigest(body, saved.node) !== saved.sha256 || body.byteLength !== saved.bytes) return { ok: false, reason: `content mismatch ${rel}` }
    }
    if (live.files.length === 0) {
      const noted = [
        ...manifest.saved.map(item => item.path),
        ...manifest.deleted,
        ...(manifest.exclusions ?? []).map(item => item.path),
      ].some(item => scopeMentions(absolute, liveRoot, item, platform))
      if (!noted && !manifest.empty) return { ok: false, reason: `empty scope ${scope.path} has no capture evidence` }
    }
  }
  return { ok: true }
}

export function relativePath(root: string, file: string): string {
  return relative(root, file).replaceAll('\\', '/')
}

/** Slash-normalized relative path; case-folded only on Windows. */
export function foldRel(value: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = value.replaceAll('\\', '/')
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function ignoredDirName(name: string, platform: NodeJS.Platform = process.platform): boolean {
  if (SNAPSHOT_IGNORED_DIRS.has(name)) return true
  if (platform !== 'win32') return false
  const lower = name.toLowerCase()
  for (const item of SNAPSHOT_IGNORED_DIRS) if (item.toLowerCase() === lower) return true
  return false
}

export function ignoredFileName(name: string, platform: NodeJS.Platform = process.platform): boolean {
  if (SNAPSHOT_IGNORED_FILES.has(name)) return true
  if (platform !== 'win32') return false
  const lower = name.toLowerCase()
  for (const item of SNAPSHOT_IGNORED_FILES) if (item.toLowerCase() === lower) return true
  return false
}

/**
 * First default-ignored directory prefix of `rel`, using the path's own
 * component spelling. A `type: 'file'` leaf named like a dependency dir is
 * allowed (scan captures that ordinary file); a `.git` gitfile is still
 * refused. Directory targets and any ancestor ignored directory refuse.
 */
export function defaultIgnoreCover(rel: string, platform: NodeJS.Platform = process.platform, type: 'file' | 'directory' = 'directory'): string | undefined {
  const parts = rel.replaceAll('\\', '/').split('/').filter(Boolean)
  const built: string[] = []
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!
    built.push(part)
    const last = i === parts.length - 1
    if (last && type === 'file') {
      if (foldRel(part, platform) === '.git' || ignoredFileName(part, platform)) return built.join('/')
      continue
    }
    if (ignoredDirName(part, platform)) return built.join('/')
  }
  return undefined
}

export function relUnder(parent: string, child: string, platform: NodeJS.Platform = process.platform): boolean {
  const folder = foldRel(parent, platform).replace(/\/+$/, '')
  const rel = foldRel(child, platform)
  return rel === folder || rel.startsWith(`${folder}/`)
}

export function isIgnoredDirectoryReason(reason: string): boolean {
  return reason === 'ignored directory'
}

export function isLinkReason(reason: string): boolean {
  return reason === 'symlink' || reason.startsWith('symlink:')
}

export function isUnmergedLinkReason(reason: string): boolean {
  return reason === 'unmerged gitlink' || reason === 'unmerged symlink'
}

/** True when `rel` sits at or under a recorded ignored-directory tree. */
export function ignoreCovered(exclusions: readonly SnapshotExclusion[], rel: string, platform: NodeJS.Platform = process.platform): boolean {
  return exclusions.some(item => isIgnoredDirectoryReason(item.reason) && relUnder(item.path, rel, platform))
}

/**
 * Whether the leaf of `target` resolves somewhere other than the resolved
 * directory that holds it. Comparing against the resolved parent, rather than
 * `resolve(target)`, keeps a path that only passes through a link, a junction,
 * or a Windows 8.3 short name (`RUNNER~1`) from reading as a link at the target
 * itself, while a link or junction *at* the target still differs.
 */
function leafDiffers(target: string, actual: string, parent: string, platform: NodeJS.Platform): boolean {
  const api = platform === 'win32' ? path.win32 : path.posix
  const expected = api.join(unwrap(parent), api.basename(target))
  return canonicalPath(unwrap(actual), platform) !== canonicalPath(expected, platform)
}

function isLink(target: string, platform: NodeJS.Platform = process.platform): boolean {
  const stat = lstatSync(target)
  if (stat.isSymbolicLink()) return true
  try {
    return leafDiffers(target, physicalPath(target), physicalPath(dirname(target)), platform)
  } catch {
    return true
  }
}

function unwrap(value: string): string {
  return value.replace(/^\\\\\?\\/, '')
}

function linkReason(target: string): string {
  try {
    return `symlink:${readlinkSync(target, 'utf8').replaceAll('\\', '/')}`
  } catch {
    return 'symlink'
  }
}

function linkAt(target: string, platform: NodeJS.Platform = process.platform): boolean {
  try { return isLink(target, platform) } catch { return true }
}

/** Git-exclude-standard ignored paths, slash-normalized relative to the scan root. */
function parseGitIgnored(out: string): readonly string[] {
  const items = out.split('\0').filter(Boolean).map(item => {
    let text = item.replaceAll('\\', '/')
    while (text.endsWith('/')) text = text.slice(0, -1)
    if (text.startsWith('./')) text = text.slice(2)
    return text === '.' ? '' : text
  }).sort()
  return items.includes('') ? [] : items
}

export function gitIgnoredPaths(root: string): readonly string[] {
  try {
    const out = execFileSync('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd: root, encoding: 'buffer', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }) as Buffer
    return parseGitIgnored(out.toString('utf8'))
  } catch { return [] }
}

export async function gitIgnoredPathsAsync(root: string): Promise<readonly string[]> {
  return await new Promise(resolvePromise => {
    execFile('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd: root, timeout: 10_000, encoding: 'buffer' }, (error, stdout) => {
      if (error) resolvePromise([])
      else resolvePromise(parseGitIgnored(stdout.toString('utf8')))
    })
  })
}

export function deliveryIgnoredPaths(
  root: string,
  current: readonly string[],
  baseline: ReadonlySet<string>,
  baselineFiles: ReadonlySet<string>,
): readonly string[] {
  const ignored = new Set(current)
  const currentKeys = new Set(current.map(item => foldRel(item)))
  for (const rel of baseline) {
    const key = foldRel(rel)
    if (currentKeys.has(key)) continue
    if (baselineFiles.has(key)) {
      const target = join(root, rel)
      try {
        if (lstatSync(target, { throwIfNoEntry: false })?.isDirectory() && !linkAt(target)) continue
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error
      }
    }
    ignored.add(rel)
  }
  return [...ignored].sort()
}

export interface SnapshotFilter {
  readonly ignored: readonly string[]
  readonly protected: readonly string[]
  readonly openDirs: readonly string[]
  readonly legacyLinks?: readonly SnapshotExclusion[]
}

export function snapshotFilter(parts: {
  readonly ignored?: readonly string[]
  readonly protected?: readonly string[]
  readonly openDirs?: readonly string[]
  readonly legacyLinks?: readonly SnapshotExclusion[]
}): SnapshotFilter {
  return { ignored: parts.ignored ?? [], protected: parts.protected ?? [], openDirs: parts.openDirs ?? [], legacyLinks: parts.legacyLinks }
}

interface ActiveSnapshotFilter {
  readonly ignored: Set<string>
  readonly openDirs: ReadonlySet<string>
  readonly openBranches: ReadonlySet<string>
  readonly protectedExact: ReadonlySet<string>
  readonly protectedBranches: ReadonlySet<string>
}

function activeSnapshotFilter(filter: SnapshotFilter, platform: NodeJS.Platform): ActiveSnapshotFilter {
  const ignored = new Set(filter.ignored.map(item => foldedIgnorePath(item, platform)).filter(Boolean))
  const openDirs = new Set(filter.openDirs.map(item => foldedIgnorePath(item, platform)).filter(Boolean))
  const protectedExact = new Set(filter.protected.map(item => foldedIgnorePath(item, platform)).filter(Boolean))
  const openBranches = new Set<string>()
  for (const rel of openDirs) addPathAndAncestors(openBranches, rel, platform)
  const protectedBranches = new Set<string>()
  for (const rel of protectedExact) addPathAndAncestors(protectedBranches, rel, platform)
  return { ignored, openDirs, openBranches, protectedExact, protectedBranches }
}

function pathPrefixes(rel: string, platform: NodeJS.Platform): string[] {
  const folded = foldRel(rel, platform).replace(/\/+$/, '')
  const out = folded ? [folded] : []
  for (let index = folded.indexOf('/'); index !== -1; index = folded.indexOf('/', index + 1)) out.push(folded.slice(0, index))
  return out.sort((a, b) => b.length - a.length)
}

function ignoredCovers(active: ActiveSnapshotFilter, rel: string, platform: NodeJS.Platform): boolean {
  const prefixes = pathPrefixes(rel, platform)
  const covers = prefixes.filter(item => active.ignored.has(item))
  if (covers.length === 0) return false
  const open = prefixes.find(item => active.openDirs.has(item))
  if (!open) return true
  return covers.some(item => item.length > open.length && item.startsWith(open + '/'))
}

function foldedIgnorePath(value: string, platform: NodeJS.Platform): string {
  return foldRel(value, platform).replace(/\/+$/, '')
}

function addPathAndAncestors(paths: Set<string>, rel: string, platform: NodeJS.Platform): void {
  const folded = foldedIgnorePath(rel, platform)
  if (!folded) return
  paths.add(folded)
  for (let index = folded.indexOf('/'); index !== -1; index = folded.indexOf('/', index + 1)) {
    paths.add(folded.slice(0, index))
  }
}

export interface ScopeScan {
  readonly files: readonly string[]
  readonly nodes?: ReadonlyMap<string, SnapshotNodeBody>
  readonly exclusions: readonly SnapshotExclusion[]
  readonly gitIgnored?: readonly string[]
  readonly gitProtected?: readonly string[]
  readonly gitOpenDirs?: readonly string[]
}

interface SnapshotGitIndex {
  readonly root: string
  readonly gitlinks: ReadonlyMap<string, { readonly path: string; readonly oid: string }>
  readonly placeholders: ReadonlySet<string>
  readonly conflicts: ReadonlyMap<string, 'gitlink' | 'symlink'>
}

function snapshotGitIndex(root: Buffer, index: Buffer, symlinks: boolean, platform: NodeJS.Platform): SnapshotGitIndex {
  const gitlinks = new Map<string, { readonly path: string; readonly oid: string }>()
  const placeholders = new Set<string>()
  const conflicts = new Map<string, 'gitlink' | 'symlink'>()
  for (const record of index.toString().split('\0')) {
    const row = /^(160000|120000) ([a-f0-9]+) ([0-3])\t([\s\S]+)$/.exec(record)
    if (!row || !GIT_OID.test(row[2]!)) continue
    const path = row[4]!
    const name = foldRel(path, platform)
    if (row[3] !== '0') {
      if (row[1] === '160000' || !conflicts.has(name)) conflicts.set(name, row[1] === '160000' ? 'gitlink' : 'symlink')
    } else if (row[1] === '160000') gitlinks.set(name, { path, oid: row[2]! })
    else if (!symlinks) placeholders.add(name)
  }
  return { root: root.toString().replace(/\r?\n$/, ''), gitlinks, placeholders, conflicts }
}

function readSnapshotGitIndex(root: string, platform: NodeJS.Platform): SnapshotGitIndex | undefined {
  try {
    const git = (...args: string[]) => execFileSync('git', args, { ...gitOptions, cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
    const top = git('rev-parse', '--show-toplevel')
    let symlinks = true
    try { symlinks = git('config', '--bool', 'core.symlinks').toString().trim() !== 'false' } catch { /* unset */ }
    return snapshotGitIndex(top, git('ls-files', '--stage', '-z'), symlinks, platform)
  } catch { return undefined }
}

export function snapshotRepoPrefix(root: string): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', '--show-prefix'], { ...gitOptions, cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().replace(/\r?\n$/, '')
  } catch { return undefined }
}

export function isSnapshotSymlinkPlaceholder(root: string, target: string): boolean {
  const index = readSnapshotGitIndex(root, process.platform)
  return index?.placeholders.has(foldRel(relativePath(index.root, target))) ?? false
}

export function snapshotPlaceholderHash(root: string, rel: string, symlinkHash: string): string | undefined {
  try {
    const body = readSnapshotRegular(root, rel)
    if (body && snapshotDigest(body, 'symlink') === symlinkHash && isSnapshotSymlinkPlaceholder(root, join(root, rel))) return sha256(body)
  } catch { /* placeholder is no longer readable */ }
}

export function legacyBaselineSymlinks(manifest: SnapshotManifest, platform: NodeJS.Platform = process.platform): ReadonlySet<string> {
  const baseline = manifest.gitBaseline
  if (!baseline || !manifest.root || manifest.recordsGitlinks || !manifest.saved.some(entry => !entry.node)) return new Set()
  try {
    const prefix = snapshotRepoPrefix(manifest.root)
    if (prefix === undefined) return new Set()
    const dirty = new Set(baseline.status.split('\0').filter(Boolean).map(row => foldRel(row.slice(3), platform)))
    const tree = execFileSync('git', [...gitObjectArgs(baseline.commonDir), 'ls-tree', '-r', '-z', '--full-tree', baseline.head], { ...gitOptions, stdio: ['ignore', 'pipe', 'ignore'] })
    const symlinks = new Set<string>()
    for (const row of tree.toString().split('\0')) {
      if (!row.startsWith('120000 blob ')) continue
      const name = foldRel(row.slice(row.indexOf('\t') + 1), platform)
      if (name.startsWith(foldRel(prefix, platform)) && !dirty.has(name)) symlinks.add(name.slice(prefix.length))
    }
    return symlinks
  } catch { return new Set() }
}

export function snapshotGitlinkPaths(root: string): ReadonlySet<string> {
  return new Set(readSnapshotGitIndex(root, process.platform)?.gitlinks.keys())
}

function linkBody(root: string, target: string, body: Buffer, platform: NodeJS.Platform): Buffer | undefined {
  try {
    const boundary = unwrap(realpathSync.native(root))
    const parent = unwrap(realpathSync.native(dirname(target)))
    if (!pathIsInside(boundary, parent, platform)) return undefined
    const api = platform === 'win32' ? path.win32 : path.posix
    let remaining = 40
    const resolveTarget = (initial: string, bytes: Buffer): string | undefined => {
      const raw = bytes.toString()
      if (--remaining < 0 || !raw || raw.includes('\0') || !Buffer.from(raw).equals(bytes)
        || path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw) || /^[a-z]:/i.test(raw)
        || (platform !== 'win32' && raw.includes('\\'))) return undefined
      let current = initial
      for (const part of raw.split(platform === 'win32' ? /[/\\]/ : '/')) {
        if (part === '' || part === '.') continue
        current = part === '..' ? dirname(current) : join(current, part)
        if (!pathIsInside(boundary, current, platform) || credentialLikePath(relativePath(boundary, current)) || foldRel(api.basename(current), platform) === '.git') return undefined
        const stat = lstatSync(current, { throwIfNoEntry: false })
        if (stat?.isSymbolicLink()) {
          const next = resolveTarget(dirname(current), readlinkSync(current, { encoding: 'buffer' }))
          if (!next) return undefined
          current = next
        } else if (stat && linkAt(current, platform)) return undefined
      }
      return current
    }
    return resolveTarget(parent, body) ? body : undefined
  } catch { return undefined }
}

function scopeParentClear(root: string, target: string, index: SnapshotGitIndex | undefined, platform: NodeJS.Platform): boolean {
  if (!pathIsInside(root, target, platform)) return false
  const rel = relativePath(root, target)
  let current = root
  for (const component of rel.split('/').slice(0, -1)) {
    current = join(current, component)
    const key = foldRel(relativePath(root, current), platform)
    if (index?.conflicts.has(key)) return false
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (stat && (!stat.isDirectory() || linkAt(current, platform))) return false
    if (stat && index?.gitlinks.has(key) && existsSync(join(current, '.git'))) return false
  }
  return true
}

function gitlinkLeafPaths(root: string, dir: string, platform: NodeJS.Platform, active: ActiveSnapshotFilter): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const target = join(dir, entry.name)
    const rel = relativePath(root, target)
    if (!gitlinkCandidate(entry, rel, platform, active)) return []
    return entry.isDirectory() && !linkAt(target, platform) ? gitlinkLeafPaths(root, target, platform, active) : [rel]
  })
}

async function gitlinkLeafPathsAsync(root: string, dir: string, platform: NodeJS.Platform, active: ActiveSnapshotFilter): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdirAsync(dir, { withFileTypes: true })) {
    const target = join(dir, entry.name)
    const rel = relativePath(root, target)
    if (!gitlinkCandidate(entry, rel, platform, active)) continue
    if (entry.isDirectory() && !await linkAtAsync(target, platform)) {
      for (const file of await gitlinkLeafPathsAsync(root, target, platform, active)) files.push(file)
    } else files.push(rel)
  }
  return files
}

function gitlinkCandidate(entry: { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }, rel: string, platform: NodeJS.Platform, active: ActiveSnapshotFilter): boolean {
  const key = foldRel(rel, platform)
  if (entry.isDirectory()) return active.protectedBranches.has(key) || (!ignoredDirName(entry.name, platform) && (active.openBranches.has(key) || !ignoredCovers(active, rel, platform)))
  return (entry.isFile() || entry.isSymbolicLink()) && (active.protectedExact.has(key) || (!ignoredFileName(entry.name, platform) && !ignoredCovers(active, rel, platform)))
}

const checkIgnoreArgs = ['check-ignore', '--no-index', '--stdin', '-z']

function gitlinkHasContent(paths: string[], ignored: Buffer, active: ActiveSnapshotFilter, platform: NodeJS.Platform): boolean {
  const excluded = new Set(ignored.toString().split('\0').map(rel => foldRel(rel, platform)))
  for (const rel of excluded) if (rel) active.ignored.add(rel)
  return paths.some(rel => {
    const key = foldRel(rel, platform)
    return active.protectedExact.has(key) || !excluded.has(key)
  })
}

function plainGitlinkDirectory(root: string, target: string, platform: NodeJS.Platform, active: ActiveSnapshotFilter): boolean {
  const paths = gitlinkLeafPaths(root, target, platform, active)
  if (!paths.length) return false
  try {
    const ignored = execFileSync('git', checkIgnoreArgs, { ...gitOptions, cwd: root, input: Buffer.from(paths.join('\0') + '\0'), stdio: ['pipe', 'pipe', 'ignore'] })
    return gitlinkHasContent(paths, ignored, active, platform)
  } catch (error) {
    if ((error as { status?: number }).status === 1) return true
    throw error
  }
}

async function plainGitlinkDirectoryAsync(root: string, target: string, platform: NodeJS.Platform, active: ActiveSnapshotFilter): Promise<boolean> {
  const paths = await gitlinkLeafPathsAsync(root, target, platform, active)
  if (!paths.length) return false
  const ignored = await new Promise<Buffer>((resolvePromise, reject) => {
    const child = execFile('git', checkIgnoreArgs, { ...gitOptions, cwd: root }, (error, stdout) => {
      if (error && error.code !== 1) reject(error)
      else resolvePromise(stdout)
    })
    child.stdin?.on('error', reject)
    child.stdin?.end(paths.join('\0') + '\0')
  })
  return gitlinkHasContent(paths, ignored, active, platform)
}

function gitlinkBody(root: string, target: string, indexOid: string, platform: NodeJS.Platform, active: ActiveSnapshotFilter): Buffer | undefined {
  if (!existsSync(join(target, '.git'))) return plainGitlinkDirectory(root, target, platform, active) ? undefined : Buffer.from(indexOid)
  const git = (...args: string[]) => execFileSync('git', ['--no-replace-objects', ...args], { ...gitOptions, cwd: target, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  try {
    if (git('rev-parse', '--show-prefix') === '') {
      const head = git('rev-parse', '--verify', 'HEAD^{commit}')
      if (GIT_OID.test(head)) return Buffer.from(head)
    }
  } catch { /* unreadable checkout */ }
  return Buffer.from(indexOid)
}

async function gitlinkBodyAsync(root: string, target: string, indexOid: string, platform: NodeJS.Platform, active: ActiveSnapshotFilter): Promise<Buffer | undefined> {
  try { await lstatAsync(join(target, '.git')) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return await plainGitlinkDirectoryAsync(root, target, platform, active) ? undefined : Buffer.from(indexOid)
    throw error
  }
  const git = async (...args: string[]) => (await gitExec('git', ['--no-replace-objects', ...args], { ...gitOptions, cwd: target })).stdout.toString().trim()
  try {
    if (await git('rev-parse', '--show-prefix') === '') {
      const head = await git('rev-parse', '--verify', 'HEAD^{commit}')
      if (GIT_OID.test(head)) return Buffer.from(head)
    }
  } catch { /* unreadable checkout */ }
  return Buffer.from(indexOid)
}

function scanNode(root: string, target: string, index: SnapshotGitIndex | undefined, linked: boolean, platform: NodeJS.Platform, active?: ActiveSnapshotFilter): SnapshotNodeBody | SnapshotExclusion | undefined {
  const rel = relativePath(root, target)
  const key = foldRel(rel, platform)
  const conflict = index?.conflicts.get(key)
  if (conflict) return { path: rel, reason: `unmerged ${conflict}` }
  const oid = index?.gitlinks.get(key)?.oid
  if (oid) {
    const stat = lstatSync(target, { throwIfNoEntry: false })
    if (!stat || (stat.isDirectory() && !linked)) {
      const body = stat ? gitlinkBody(root, target, oid, platform, active ?? activeSnapshotFilter(snapshotFilter({ ignored: gitIgnoredPaths(root) }), platform)) : Buffer.from(oid)
      if (body) return { node: 'gitlink', body }
    }
  }
  return scanLink(root, target, index, linked, platform, rel, key)
}

async function scanNodeAsync(root: string, target: string, index: SnapshotGitIndex | undefined, linked: boolean, directory: boolean | undefined, platform: NodeJS.Platform, active: ActiveSnapshotFilter): Promise<SnapshotNodeBody | SnapshotExclusion | undefined> {
  const rel = relativePath(root, target)
  const key = foldRel(rel, platform)
  const conflict = index?.conflicts.get(key)
  if (conflict) return { path: rel, reason: `unmerged ${conflict}` }
  const oid = index?.gitlinks.get(key)?.oid
  if (oid && !linked && directory !== false) {
    const body = directory ? await gitlinkBodyAsync(root, target, oid, platform, active) : Buffer.from(oid)
    if (body) return { node: 'gitlink', body }
  }
  return scanLink(root, target, index, linked, platform, rel, key)
}

function scanLink(root: string, target: string, index: SnapshotGitIndex | undefined, linked: boolean, platform: NodeJS.Platform, rel: string, key: string): SnapshotNodeBody | SnapshotExclusion | undefined {
  if (index) {
    const placeholder = !linked && index.placeholders.has(key)
    const raw = placeholder ? readSnapshotRegular(root, rel) : linked ? readLinkBytes(target) : undefined
    if (raw) {
      const body = credentialLikePath(relativePath(index.root, target)) ? undefined : linkBody(index.root, target, raw, platform)
      if (body) return { node: 'symlink', body: linked && platform === 'win32' ? Buffer.from(body.toString().replaceAll('\\', '/')) : body }
      if (placeholder) return { path: rel, reason: `symlink:blocked:${sha256(raw)}` }
    }
  }
  return undefined
}

function readLinkBytes(target: string): Buffer | undefined {
  try { return readlinkSync(target, { encoding: 'buffer' }) } catch { return undefined }
}

function legacyLink(filter: SnapshotFilter | undefined, rel: string, node: SnapshotNodeBody | undefined, platform: NodeJS.Platform): SnapshotExclusion | undefined {
  if (node?.node !== 'symlink') return undefined
  const reason = `symlink:${Buffer.from(node.body).toString().replaceAll('\\', '/')}`
  return filter?.legacyLinks?.some(item => sameRel(item.path, rel, platform) && item.reason === reason) ? { path: rel, reason } : undefined
}

export function readSnapshotNode(root: string, rel: string, node: SnapshotNode): Uint8Array | undefined {
  const target = join(root, ...rel.split('/'))
  const index = readSnapshotGitIndex(root, process.platform)
  if (!scopeParentClear(root, target, index, process.platform)) return undefined
  const actual = scanNode(root, target, index, linkAt(target), process.platform)
  return actual && 'node' in actual && actual.node === node ? actual.body : undefined
}

export function gitlinkOverBaselineFiles(manifest: SnapshotManifest): string | undefined {
  if (!manifest.root || !manifest.saved.some(entry => !entry.node && entry.path.includes('/'))) return undefined
  const root = physicalPath(manifest.root)
  const index = readSnapshotGitIndex(root, process.platform)
  if (!index?.gitlinks.size) return undefined
  const checked = new Set<string>()
  for (const entry of manifest.saved) {
    if (entry.node) continue
    for (let slash = entry.path.lastIndexOf('/'); slash > 0; slash = entry.path.lastIndexOf('/', slash - 1)) {
      const parent = entry.path.slice(0, slash)
      const key = foldRel(parent)
      if (!index.gitlinks.has(key) || checked.has(key)) continue
      checked.add(key)
      const target = join(root, parent)
      if (!scopeParentClear(root, target, index, process.platform)) continue
      const node = scanNode(root, target, index, linkAt(target), process.platform)
      if (node && 'node' in node && node.node === 'gitlink') return parent
    }
  }
  return undefined
}

export function omittedBaselineGitlink(manifest: SnapshotManifest, scope: WriteScope, scopeRoot: string): string | undefined {
  const baseline = manifest.gitBaseline
  if (!baseline || !manifest.root || manifest.recordsGitlinks) return undefined
  const root = physicalPath(manifest.root)
  const scopes = scope.kind === 'workspace-exclusive'
    ? [root] : scope.paths.map(item => snapshotScopeTarget(scopeRoot, item.path, process.platform, root))
  const git = (...args: string[]) => execFileSync('git', args, { ...gitOptions, cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString()
  const prefix = git('rev-parse', '--show-prefix').replace(/\r?\n$/, '')
  const recorded = new Set([...manifest.saved.map(file => file.path), ...manifest.deleted].map(rel => foldRel(rel)))
  const active = activeSnapshotFilter(snapshotFilter({ ignored: manifest.gitIgnored, protected: manifest.gitProtected, openDirs: manifest.gitOpenDirs }), process.platform)
  const tree = git(...gitObjectArgs(baseline.commonDir), 'ls-tree', '-r', '-z', '--full-tree', baseline.head)
  for (const row of tree.split('\0')) {
    if (!row.startsWith('160000 commit ')) continue
    const name = row.slice(row.indexOf('\t') + 1)
    if (!foldRel(name).startsWith(foldRel(prefix))) continue
    const rel = name.slice(prefix.length)
    if (recorded.has(foldRel(rel)) || ignoreCovered(manifest.exclusions ?? [], rel)) continue
    const target = join(root, ...rel.split('/'))
    if (!scopes.some(scope => isSameOrChildPath(scope, target) || isSameOrChildPath(target, scope))) continue
    if (!active.protectedExact.has(foldRel(rel)) && (ignoredCovers(active, rel, process.platform)
      || defaultIgnoreCover(rel, process.platform, 'directory') || ignoredFileName(basename(rel)))) continue
    return rel
  }
  return undefined
}

export function readSnapshotRegular(root: string, rel: string): Buffer | undefined {
  const target = join(root, ...rel.split('/'))
  if (!scopeParentClear(root, target, undefined, process.platform) || !lstatSync(target, { throwIfNoEntry: false })?.isFile() || linkAt(target)) return undefined
  return readFileSync(target, { flag: process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK })
}

function appendAbsentGitlinks(root: string, scope: string, index: SnapshotGitIndex | undefined, platform: NodeJS.Platform, active: ActiveSnapshotFilter, files: string[], nodes: Map<string, SnapshotNodeBody>): void {
  if (!index) return
  for (const { path: rel, oid } of index.gitlinks.values()) {
    const target = join(root, ...rel.split('/'))
    if (!pathIsInside(scope, target, platform) || nodes.has(rel) || ignoredCovers(active, rel, platform)
      || rel.split('/').some(part => ignoredDirName(part, platform)) || !scopeParentClear(root, target, index, platform)
      || lstatSync(target, { throwIfNoEntry: false })) continue
    files.push(rel)
    nodes.set(rel, { node: 'gitlink', body: Buffer.from(oid) })
  }
}

function appendUnmergedLinks(root: string, scope: string, index: SnapshotGitIndex | undefined, platform: NodeJS.Platform, exclusions: SnapshotExclusion[]): void {
  if (!index?.conflicts.size) return
  const recorded = new Set(exclusions.filter(item => isUnmergedLinkReason(item.reason)).map(item => foldRel(item.path, platform)))
  for (const [rel, conflict] of index.conflicts) {
    if (!recorded.has(rel) && pathIsInside(scope, join(root, ...rel.split('/')), platform)) {
      exclusions.push({ path: rel, reason: `unmerged ${conflict}` })
    }
  }
}

/** Rebase at an alias of the workspace root, not at a link below it. */
export function snapshotScopeTarget(root: string, scope: string, platform: NodeJS.Platform = process.platform, outputRoot = root): string {
  const absolute = absoluteScopePath(root, scope, platform)
  const api = platform === 'win32' ? path.win32 : path.posix
  if (platform !== process.platform) {
    if (isSameOrChildPath(root, absolute, platform)) return absolute
    throw new SnapshotError(`scope ${scope} is outside ${root}`)
  }
  let cursor = api.resolve(absolute)
  let boundary: string | undefined
  for (;;) {
    if (samePhysicalPath(root, cursor, platform)) {
      boundary = cursor
      if (canonicalPath(root, platform) === canonicalPath(cursor, platform)) break
    }
    const parent = api.dirname(cursor)
    if (cursor === parent) break
    cursor = parent
  }
  if (boundary === undefined) throw new SnapshotError(`scope ${scope} is outside ${root}`)
  cursor = api.resolve(absolute)
  const leaf = cursor
  const parts: string[] = []
  while (cursor !== boundary) {
    const parent = api.dirname(cursor)
    const spelling = platform === 'win32' ? onDiskPath(cursor, platform) : cursor
    let stat: ReturnType<typeof lstatSync> | undefined
    try { stat = lstatSync(spelling, { throwIfNoEntry: false }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error
    }
    if (stat && linkAt(spelling, platform)) {
      const hint = cursor === leaf ? "; scope the link's parent directory instead" : ''
      throw new SnapshotScopeLinkError(`refusing to follow a link at ${cursor}${hint}`)
    }
    parts.unshift(api.basename(spelling))
    cursor = parent
  }
  return api.join(outputRoot, ...parts)
}
/**
 * Walk one explicit scope and name live files plus top-level exclusions.
 * Does not read file bodies. Child dependency/VCS trees and external links
 * are excluded. Internal links and gitlinks are leaves. An explicit directory is
 * walked even when its basename is ignored. Omitting `filter` computes the
 * current git-ignore set once; passing a filter uses it verbatim so
 * manifest-controlled rescans cannot drift.
 */
export function scanScope(root: string, scope: string, type: 'file' | 'directory', platform: NodeJS.Platform = process.platform, filter?: SnapshotFilter): ScopeScan {
  const index = readSnapshotGitIndex(root, platform)
  if (!scopeParentClear(root, scope, index, platform)) throw new SnapshotError(`refusing to cross a link or gitlink at ${scope}`)
  const stat = lstatSync(scope, { throwIfNoEntry: false })
  const linked = !!stat && isLink(scope, platform)
  const source = filter ?? snapshotFilter({ ignored: type === 'directory' || stat?.isDirectory() ? gitIgnoredPaths(root) : [] })
  const active = activeSnapshotFilter(source, platform)
  const node = scanNode(root, scope, index, linked, platform, active)
  const rel = relativePath(root, scope)
  const scopeRel = stat ? rel : index?.gitlinks.get(foldRel(rel, platform))?.path ?? rel
  if (node && 'reason' in node) throw new SnapshotError(`refusing to follow a link at ${scope}`)
  const legacy = legacyLink(filter, scopeRel, node, platform)
  if (legacy) return { files: [], exclusions: [legacy] }
  if (node) return { files: [scopeRel], nodes: new Map([[scopeRel, node]]), exclusions: [] }
  if (linked) throw new SnapshotError(`refusing to follow a link at ${scope}`)
  if (type === 'file') {
    if (stat && !stat.isFile()) throw new SnapshotError(`${scope} is not a file`)
    return { files: stat ? [scopeRel] : [], exclusions: [] }
  }
  const files: string[] = []
  const exclusions: SnapshotExclusion[] = []
  const nodes = new Map<string, SnapshotNodeBody>()
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.' || entry.name === '..') continue
      const full = join(dir, entry.name)
      const rel = relativePath(root, full)
      const link = entry.isSymbolicLink() || linkAt(full, platform)
      const special = scanNode(root, full, index, link, platform, active)
      if (special && 'reason' in special) { exclusions.push(special); continue }
      const legacy = legacyLink(filter, rel, special, platform)
      if (legacy) { exclusions.push(legacy); continue }
      if (special && (active.protectedExact.has(foldRel(rel, platform)) || (!ignoredDirName(entry.name, platform) && !ignoredFileName(entry.name, platform) && !ignoredCovers(active, rel, platform)))) {
        files.push(rel)
        nodes.set(rel, special)
        continue
      }
      if (link || special) {
        exclusions.push({
          path: rel,
          reason: special ? 'ignored file' : ignoredDirName(entry.name, platform) ? 'ignored directory' : linkReason(full),
        })
        continue
      }
      if (entry.isDirectory()) {
        if (active.protectedBranches.has(foldRel(rel, platform))) {
          walk(full)
          continue
        }
        if (ignoredDirName(entry.name, platform)) {
          exclusions.push({ path: rel, reason: 'ignored directory' })
          continue
        }
        if (active.openBranches.has(foldRel(rel, platform))) {
          walk(full)
          continue
        }
        if (ignoredCovers(active, rel, platform)) {
          exclusions.push({ path: rel, reason: 'ignored directory' })
          continue
        }
        walk(full)
      } else if (entry.isFile()) {
        if (!active.protectedExact.has(foldRel(rel, platform)) && (ignoredFileName(entry.name, platform) || ignoredCovers(active, rel, platform))) {
          exclusions.push({ path: rel, reason: 'ignored file' })
          continue
        }
        if (foldRel(entry.name, platform) === '.git') {
          exclusions.push({ path: rel, reason: 'ignored directory' })
          continue
        }
        files.push(rel)
      }
    }
  }
  if (stat) walk(scope)
  appendAbsentGitlinks(root, scope, index, platform, active, files, nodes)
  appendUnmergedLinks(root, scope, index, platform, exclusions)
  return { files, ...(nodes.size ? { nodes } : {}), exclusions, gitIgnored: source.ignored, gitProtected: source.protected, gitOpenDirs: source.openDirs }
}

async function isLinkAsync(target: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const stat = await lstatAsync(target)
  if (stat.isSymbolicLink()) return true
  try {
    const [actual, parent] = await Promise.all([realpathAsync(target), realpathAsync(dirname(target))])
    return leafDiffers(target, actual, parent, platform)
  } catch {
    return true
  }
}

async function linkAtAsync(target: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  try { return await isLinkAsync(target, platform) } catch { return true }
}

async function linkReasonAsync(target: string): Promise<string> {
  try {
    return `symlink:${(await readlinkAsync(target, 'utf8')).replaceAll('\\', '/')}`
  } catch {
    return 'symlink'
  }
}

/** Non-blocking async directory walk matching {@link scanScope} semantics. */
export async function scanScopeAsync(root: string, scope: string, type: 'file' | 'directory', platform: NodeJS.Platform = process.platform, filter?: SnapshotFilter): Promise<ScopeScan> {
  let index: SnapshotGitIndex | undefined
  try {
    const git = async (...args: string[]) => (await gitExec('git', args, { ...gitOptions, cwd: root })).stdout
    const top = await git('rev-parse', '--show-toplevel')
    const [stage, symlinks] = await Promise.all([git('ls-files', '--stage', '-z'), git('config', '--bool', 'core.symlinks').then(value => value.toString().trim() !== 'false', () => true)])
    index = snapshotGitIndex(top, stage, symlinks, platform)
  } catch { /* non-Git workspace */ }
  if (!scopeParentClear(root, scope, index, platform)) throw new SnapshotError(`refusing to cross a link or gitlink at ${scope}`)
  let scopeStat: Awaited<ReturnType<typeof lstatAsync>> | undefined
  try { scopeStat = await lstatAsync(scope) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const linked = !!scopeStat && await isLinkAsync(scope, platform)
  const source = filter ?? snapshotFilter({ ignored: type === 'directory' || scopeStat?.isDirectory() ? await gitIgnoredPathsAsync(root) : [] })
  const active = activeSnapshotFilter(source, platform)
  const node = await scanNodeAsync(root, scope, index, linked, scopeStat?.isDirectory(), platform, active)
  const rel = relativePath(root, scope)
  const scopeRel = scopeStat ? rel : index?.gitlinks.get(foldRel(rel, platform))?.path ?? rel
  if (node && 'reason' in node) throw new SnapshotError(`refusing to follow a link at ${scope}`)
  const legacy = legacyLink(filter, scopeRel, node, platform)
  if (legacy) return { files: [], exclusions: [legacy] }
  if (node) return { files: [scopeRel], nodes: new Map([[scopeRel, node]]), exclusions: [] }
  if (linked) throw new SnapshotError(`refusing to follow a link at ${scope}`)
  if (type === 'file') {
    if (scopeStat && !scopeStat.isFile()) throw new SnapshotError(`${scope} is not a file`)
    return { files: scopeStat ? [scopeRel] : [], exclusions: [] }
  }
  const files: string[] = []
  const exclusions: SnapshotExclusion[] = []
  const nodes = new Map<string, SnapshotNodeBody>()
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdirAsync(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === '.' || entry.name === '..') continue
      const full = join(dir, entry.name)
      const rel = relativePath(root, full)
      const link = entry.isSymbolicLink() || await linkAtAsync(full, platform)
      const special = await scanNodeAsync(root, full, index, link, entry.isDirectory(), platform, active)
      if (special && 'reason' in special) { exclusions.push(special); continue }
      const legacy = legacyLink(filter, rel, special, platform)
      if (legacy) { exclusions.push(legacy); continue }
      if (special && (active.protectedExact.has(foldRel(rel, platform)) || (!ignoredDirName(entry.name, platform) && !ignoredFileName(entry.name, platform) && !ignoredCovers(active, rel, platform)))) {
        files.push(rel)
        nodes.set(rel, special)
        continue
      }
      if (link || special) {
        exclusions.push({
          path: rel,
          reason: special ? 'ignored file' : ignoredDirName(entry.name, platform) ? 'ignored directory' : await linkReasonAsync(full),
        })
        continue
      }
      if (entry.isDirectory()) {
        if (active.protectedBranches.has(foldRel(rel, platform))) {
          await walk(full)
          continue
        }
        if (ignoredDirName(entry.name, platform)) {
          exclusions.push({ path: rel, reason: 'ignored directory' })
          continue
        }
        if (active.openBranches.has(foldRel(rel, platform))) {
          await walk(full)
          continue
        }
        if (ignoredCovers(active, rel, platform)) {
          exclusions.push({ path: rel, reason: 'ignored directory' })
          continue
        }
        await walk(full)
      } else if (entry.isFile()) {
        if (!active.protectedExact.has(foldRel(rel, platform)) && (ignoredFileName(entry.name, platform) || ignoredCovers(active, rel, platform))) {
          exclusions.push({ path: rel, reason: 'ignored file' })
          continue
        }
        if (foldRel(entry.name, platform) === '.git') {
          exclusions.push({ path: rel, reason: 'ignored directory' })
          continue
        }
        files.push(rel)
      }
    }
  }
  if (scopeStat) await walk(scope)
  appendAbsentGitlinks(root, scope, index, platform, active, files, nodes)
  appendUnmergedLinks(root, scope, index, platform, exclusions)
  return { files, ...(nodes.size ? { nodes } : {}), exclusions, gitIgnored: source.ignored, gitProtected: source.protected, gitOpenDirs: source.openDirs }
}

function pathIsInside(parent: string, child: string, platform: NodeJS.Platform): boolean {
  const api = platform === 'win32' ? path.win32 : path.posix
  const rel = api.relative(parent, child)
  const folded = platform === 'win32' ? rel.toLowerCase() : rel
  return folded === '' || (folded !== '..' && !folded.startsWith(`..${api.sep}`) && !folded.startsWith('../') && !api.isAbsolute(rel))
}

function sameRel(left: string, right: string, platform: NodeJS.Platform): boolean {
  const fold = (value: string) => value.replaceAll('\\', '/')
  return platform === 'win32' ? fold(left).toLowerCase() === fold(right).toLowerCase() : fold(left) === fold(right)
}

function scopeMentions(scope: string, root: string, entry: string, platform: NodeJS.Platform): boolean {
  const api = platform === 'win32' ? path.win32 : path.posix
  const absolute = api.isAbsolute(root) ? api.resolve(root, entry) : resolve(root, entry)
  return pathIsInside(canonicalPath(scope, platform), canonicalPath(absolute, platform), platform)
}

function parseManifest(value: unknown): SnapshotManifest {
  if (!value || typeof value !== 'object') throw new SnapshotError('invalid manifest')
  const record = value as { root?: unknown; recordsGitlinks?: unknown; empty?: unknown; saved?: unknown; deleted?: unknown; exclusions?: unknown; gitIgnored?: unknown; gitProtected?: unknown; gitOpenDirs?: unknown; gitBaseline?: unknown }
  if (!Array.isArray(record.saved) || !Array.isArray(record.deleted)) throw new SnapshotError('invalid manifest')
  const saved = record.saved.map((entry): SnapshotEntry => {
    if (!entry || typeof entry !== 'object') throw new SnapshotError('invalid manifest')
    const row = entry as { path?: unknown; sha256?: unknown; bytes?: unknown; node?: unknown }
    if (typeof row.path !== 'string' || typeof row.sha256 !== 'string' || typeof row.bytes !== 'number') throw new SnapshotError('invalid manifest')
    if (row.node !== undefined && row.node !== 'symlink' && row.node !== 'gitlink') throw new SnapshotError('invalid snapshot node')
    return { path: row.path, sha256: row.sha256, bytes: row.bytes, ...(row.node ? { node: row.node } : {}) }
  })
  if (!record.deleted.every(item => typeof item === 'string')) throw new SnapshotError('invalid manifest')
  if (record.root !== undefined && typeof record.root !== 'string') throw new SnapshotError('invalid manifest')
  if (record.empty !== undefined && typeof record.empty !== 'boolean') throw new SnapshotError('invalid manifest')
  if (record.gitIgnored !== undefined && (!Array.isArray(record.gitIgnored) || !record.gitIgnored.every(item => typeof item === 'string'))) throw new SnapshotError('invalid manifest')
  if (record.gitProtected !== undefined && (!Array.isArray(record.gitProtected) || !record.gitProtected.every(item => typeof item === 'string'))) throw new SnapshotError('invalid manifest')
  if (record.gitOpenDirs !== undefined && (!Array.isArray(record.gitOpenDirs) || !record.gitOpenDirs.every(item => typeof item === 'string'))) throw new SnapshotError('invalid manifest')
  const exclusions = parseExclusions(record.exclusions)
  const gitBaseline = parseGitBaseline(record.gitBaseline)
  return {
    root: typeof record.root === 'string' ? record.root : '',
    ...(record.recordsGitlinks === true ? { recordsGitlinks: true } : {}),
    empty: record.empty === true,
    saved,
    deleted: record.deleted,
    ...(exclusions ? { exclusions } : {}),
    ...(Array.isArray(record.gitIgnored) ? { gitIgnored: record.gitIgnored } : {}),
    ...(Array.isArray(record.gitProtected) ? { gitProtected: record.gitProtected } : {}),
    ...(Array.isArray(record.gitOpenDirs) ? { gitOpenDirs: record.gitOpenDirs } : {}),
    ...(gitBaseline ? { gitBaseline } : {}),
  }
}

function parseGitBaseline(value: unknown): GitBaseline | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object') throw new SnapshotError('invalid Git baseline')
  const { commonDir, head, status, ref, objects } = value as Partial<GitBaseline>
  if (typeof commonDir !== 'string' || !path.isAbsolute(commonDir) ||
    typeof head !== 'string' || !GIT_OID.test(head) ||
    typeof status !== 'string' || (status !== '' && !status.endsWith('\0')) ||
    typeof ref !== 'string' || !GIT_BASELINE_REF.test(ref) ||
    !objects || typeof objects !== 'object' || Array.isArray(objects) ||
    !Object.values(objects).every(oid => typeof oid === 'string' && GIT_OID.test(oid) && oid.length === head.length)) {
    throw new SnapshotError('invalid Git baseline')
  }
  return { commonDir, head, status, ref, objects }
}

function parseExclusions(value: unknown): SnapshotExclusion[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new SnapshotError('invalid manifest')
  return value.map(item => {
    if (!item || typeof item !== 'object') throw new SnapshotError('invalid manifest')
    const row = item as { path?: unknown; reason?: unknown }
    if (typeof row.path !== 'string' || row.path.length === 0 || typeof row.reason !== 'string' || row.reason.length === 0) {
      throw new SnapshotError('invalid manifest')
    }
    return { path: row.path, reason: row.reason }
  })
}
