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
import { hostname } from 'node:os'
import path, { dirname, join, relative, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { absoluteScopePath, canonicalPath, scopeWrites, type WriteScope } from './work.ts'

/** Maximum single-file size admitted into a snapshot (64 MiB). */
export const SNAPSHOT_MAX_FILE_BYTES = 64 * 1024 * 1024
const activityHost = createHash('sha256').update(hostname()).digest('hex').slice(0, 16)
const CAS_PRUNE_LEASE_MS = 4000
const CAS_PRUNE_MARKER = /^\.cas-prune-[a-f0-9]{16}-[1-9][0-9]*-[a-f0-9-]{36}$/
const CAS_SAVE_MARKER = /^\.cas-save-([a-f0-9]{16})-([1-9][0-9]*)-[a-f0-9-]{36}$/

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
}

export interface SnapshotExclusion {
  readonly path: string
  readonly reason: string
}

export interface SnapshotManifest {
  readonly root: string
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
}

export interface SnapshotSource {
  readonly path: string
  readonly body?: Uint8Array
  readonly deleted?: boolean
}

export interface SnapshotFile {
  readonly path: string
  readonly source: string
  readonly maxFileBytes: number
}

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

export function sha256(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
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
    const hash = sha256(file.body)
    const target = join(blobs, hash)
    if (!existsSync(target)) {
      writeFileSync(target, file.body, { flag: 'wx' })
    } else if (sha256(readFileSync(target)) !== hash) {
      throw new SnapshotError(`corrupt blob ${file.path}`)
    }
    saved.push({ path: file.path, sha256: hash, bytes: file.body.byteLength })
  }
  const manifest = snapshotManifest(saved, deleted, capture)
  writeFileSync(manifestPath, JSON.stringify(manifest))
  return manifest
}

function snapshotManifest(saved: SnapshotEntry[], deleted: string[], capture?: SnapshotCapture): SnapshotManifest {
  return {
    root: capture?.root ?? '',
    empty: capture?.empty === true,
    saved,
    deleted,
    exclusions: capture?.exclusions ?? [],
    gitIgnored: capture?.gitIgnored,
    gitProtected: capture?.gitProtected,
    gitOpenDirs: capture?.gitOpenDirs,
  }
}

async function digestFile(file: string, rel: string, limit: number, copy?: FileHandle): Promise<{ sha256: string; bytes: number }> {
  if (process.platform === 'win32' && await isLinkAsync(file, process.platform)) {
    throw new SnapshotError(`refusing to follow a link at ${file}`)
  }
  const handle = await open(file, process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new SnapshotError(`${file} is not a file`)
    const checkSize = (size: number) => {
      if (size > limit) throw new SnapshotError(`file ${rel} exceeds snapshot size limit (${size} > ${limit} bytes)`)
    }
    checkSize(info.size)
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(128 * 1024)
    let bytes = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, bytes)
      if (bytesRead === 0) break
      bytes += bytesRead
      checkSize(bytes)
      const chunk = buffer.subarray(0, bytesRead)
      hash.update(chunk)
      if (copy) await copy.writeFile(chunk)
    }
    return { sha256: hash.digest('hex'), bytes }
  } finally {
    await handle.close()
  }
}

async function verifyBlob(target: string, entry: SnapshotEntry): Promise<boolean> {
  let stored: Awaited<ReturnType<typeof digestFile>>
  try { stored = await digestFile(target, entry.path, entry.bytes) } catch (error) {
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
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes(code ?? '')) throw error
    // Both paths are in the same directory. Keep the existence check and
    // atomic rename synchronous so another fallback cannot overwrite ours.
    if (lstatSync(target, { throwIfNoEntry: false })) return false
    renameSync(temporary, target)
    return true
  }
}

async function saveBlob(cas: string, file: SnapshotFile, verified: Set<string>): Promise<SnapshotEntry> {
  const sourceDigest = async (copy?: FileHandle) => {
    try { return await digestFile(file.source, file.path, file.maxFileBytes, copy) } catch (error) {
      throw new SnapshotSourceError(error instanceof Error ? error.message : `could not read ${file.path}`)
    }
  }
  const digest = await sourceDigest()
  const entry = { path: file.path, ...digest }
  const target = join(cas, entry.sha256)
  if (verified.has(entry.sha256)) return entry
  if (!(await verifyBlob(target, entry))) {
    const temporary = join(cas, `.tmp-${randomUUID()}`)
    const copy = await open(temporary, 'wx')
    try {
      let written: typeof digest
      try { written = await sourceDigest(copy) } finally { await copy.close() }
      if (written.sha256 !== entry.sha256 || written.bytes !== entry.bytes) throw new SnapshotSourceError(`file ${entry.path} changed during snapshot`)
      if (!(await publishFile(temporary, target)) && !(await verifyBlob(target, entry))) {
        throw new SnapshotError(`missing blob ${entry.path}`)
      }
    } finally {
      await rm(temporary, { force: true })
    }
  }
  verified.add(entry.sha256)
  return entry
}

/** Publish the manifest only after all its blobs have been committed. */
export async function saveSnapshot(dir: string, files: readonly (SnapshotFile | { readonly path: string; readonly deleted: true })[], failOn?: string, capture?: SnapshotCapture): Promise<SnapshotManifest> {
  const manifestPath = join(dir, 'manifest.json')
  if (existsSync(manifestPath)) throw new SnapshotError(`snapshot ${dir} is immutable`)
  const cas = sharedBlobDir(dir)
  await mkdir(dir, { recursive: true })
  const root = dirname(dir)
  const activity = markActivity(root, 'save')
  try {
    const deadline = performance.now() + CAS_PRUNE_LEASE_MS + 1000
    while (hasActivePrune(root)) {
      if (performance.now() >= deadline) throw new SnapshotError('snapshot cleanup is in progress; retry the capture')
      await delay(25)
    }
    await mkdir(cas, { recursive: true })
    const saved: SnapshotEntry[] = []
    const deleted: string[] = []
    const verified = new Set<string>()
    for (const file of files) {
      if (failOn && file.path === failOn) throw new SnapshotError(`SAVE_ENTRY_FAILED ${file.path}`)
      if ('deleted' in file) deleted.push(file.path)
      else saved.push(await saveBlob(cas, file, verified))
    }
    const manifest = snapshotManifest(saved, deleted, capture)
    const temporary = join(dir, `.manifest-${randomUUID()}`)
    try {
      await writeFile(temporary, JSON.stringify(manifest), { flag: 'wx' })
      if (!(await publishFile(temporary, manifestPath))) throw new SnapshotError(`snapshot ${dir} is immutable`)
    } finally {
      await rm(temporary, { force: true })
    }
    return manifest
  } finally {
    rmSync(activity, { force: true })
  }
}

type SnapshotActivity = 'save' | 'prune'

function markActivity(root: string, kind: SnapshotActivity): string {
  const marker = join(root, `.cas-${kind}-${activityHost}-${process.pid}-${randomUUID()}`)
  writeFileSync(marker, '', { flag: 'wx' })
  return marker
}

function pruneLeaseActive(marker: string): boolean {
  const info = lstatSync(marker, { throwIfNoEntry: false })
  return !!info?.isFile() && Math.abs(Date.now() - info.mtimeMs) < CAS_PRUNE_LEASE_MS
}

function hasActivePrune(root: string): boolean {
  for (const name of readdirSync(root)) {
    if (!CAS_PRUNE_MARKER.test(name)) continue
    const marker = join(root, name)
    if (pruneLeaseActive(marker)) return true
    rmSync(marker, { force: true })
  }
  return false
}

function hasActiveSave(root: string): boolean {
  for (const name of readdirSync(root)) {
    const match = CAS_SAVE_MARKER.exec(name)
    if (!match) continue
    if (match[1] !== activityHost) return true
    try { process.kill(Number(match[2]), 0) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return true
      rmSync(join(root, name), { force: true })
      continue
    }
    return true
  }
  return false
}

/** Remove all snapshots, evidence, subject records, and shared CAS blobs under `homeDir`. */
export function wipeArtifacts(homeDir: string): void {
  rmSync(join(homeDir, 'artifacts'), { recursive: true, force: true })
  rmSync(join(homeDir, 'cas-blobs'), { recursive: true, force: true })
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
      rmSync(dir, { recursive: true, force: true })
      removed += 1
    } catch { /* best-effort GC */ }
  }
  pruneSharedBlobs(root, join(homeDir, 'cas-blobs'))
  return removed
}

function pruneSharedBlobs(root: string, cas: string): void {
  if (!existsSync(cas)) return
  try {
    // Announce before looking for writers; a later writer sees this marker
    // before it can use a blob from the store.
    const activity = markActivity(root, 'prune')
    const deadline = performance.now() + CAS_PRUNE_LEASE_MS
    try {
      if (!hasActiveSave(root)) sweepSharedBlobs(root, cas, () => performance.now() < deadline && pruneLeaseActive(activity))
    } finally {
      rmSync(activity, { force: true })
    }
  } catch { /* best-effort GC */ }
}

function sweepSharedBlobs(root: string, cas: string, canSweep: () => boolean): void {
  const live = new Set<string>()
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!canSweep()) return
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    const manifestPath = join(dir, 'manifest.json')
    if (!existsSync(manifestPath)) continue
    const manifest = parseManifest(JSON.parse(readFileSync(manifestPath, 'utf8')))
    for (const file of manifest.saved) {
      if (!/^[a-f0-9]{64}$/.test(file.sha256)) throw new SnapshotError(`invalid blob hash ${file.path}`)
      if (!existsSync(join(dir, 'blobs', file.sha256))) live.add(file.sha256)
    }
  }
  for (const entry of readdirSync(cas, { withFileTypes: true })) {
    if (entry.isFile() && /^(?:[a-f0-9]{64}|\.tmp-[a-f0-9-]{36})$/.test(entry.name) && !live.has(entry.name)) {
      if (!canSweep()) return
      rmSync(join(cas, entry.name), { force: true })
    }
  }
}

function sharedBlobDir(dir: string): string {
  return join(dirname(dirname(resolve(dir))), 'cas-blobs')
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
  for (const entry of manifest.saved) {
    if (!/^[a-f0-9]{64}$/.test(entry.sha256)) throw new SnapshotError(`invalid blob hash ${entry.path}`)
    const target = resolveBlobPath(dir, entry.sha256)
    let size = -1
    try { size = statSync(target).size } catch { throw new SnapshotError(`missing blob ${entry.path}`) }
    if (size !== entry.bytes) throw new SnapshotError(`corrupt blob ${entry.path}`)
  }
  return manifest
}

/** Read and SHA-256 verify a single file body from a saved snapshot. */
export function readSnapshotEntry(dir: string, relPath: string, platform: NodeJS.Platform = process.platform): Uint8Array | undefined {
  const manifest = parseManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')))
  const entry = manifest.saved.find(item => sameRel(item.path, relPath, platform))
  if (!entry) return undefined
  if (!/^[a-f0-9]{64}$/.test(entry.sha256)) throw new SnapshotError(`invalid blob hash ${entry.path}`)
  const body = readFileSync(resolveBlobPath(dir, entry.sha256))
  if (sha256(body) !== entry.sha256 || body.byteLength !== entry.bytes) throw new SnapshotError(`corrupt blob ${entry.path}`)
  return new Uint8Array(body)
}

export function readSnapshot(dir: string): { readonly manifest: SnapshotManifest; readonly bodies: ReadonlyMap<string, Uint8Array> } {
  const manifest = parseManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')))
  const bodies = new Map<string, Uint8Array>()
  for (const entry of manifest.saved) {
    if (!/^[a-f0-9]{64}$/.test(entry.sha256)) throw new SnapshotError(`invalid blob hash ${entry.path}`)
    const body = readFileSync(resolveBlobPath(dir, entry.sha256))
    if (sha256(body) !== entry.sha256 || body.byteLength !== entry.bytes) throw new SnapshotError(`corrupt blob ${entry.path}`)
    bodies.set(entry.path, body)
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
  const expected = canonicalPath(run.workspaceRoot, platform)
  if (canonicalPath(manifest.root, platform) !== expected) return { ok: false, reason: `snapshot root ${manifest.root} is not ${run.workspaceRoot}` }
  const scopes = run.writeScope.kind === 'workspace-exclusive'
    ? [{ path: run.workspaceRoot, type: 'directory' as const }]
    : run.writeScope.paths
  for (const scope of scopes) {
    let absolute: string
    try {
      absolute = absoluteScope(run.workspaceRoot, scope.path, platform)
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'scope could not be resolved' }
    }
    if (!pathIsInside(expected, canonicalPath(absolute, platform), platform)) return { ok: false, reason: `scope ${scope.path} is outside ${run.workspaceRoot}` }
    let live: readonly string[]
    try {
      live = scanScope(manifest.root, absolute, scope.type, platform, snapshotFilter({ ignored: manifest.gitIgnored, protected: manifest.gitProtected, openDirs: manifest.gitOpenDirs })).files
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'scope could not be read' }
    }
    for (const rel of live) {
      if (manifest.deleted.some(item => sameRel(item, rel, platform))) return { ok: false, reason: `deleted path still exists: ${rel}` }
      const saved = manifest.saved.find(item => sameRel(item.path, rel, platform))
      if (!saved) return { ok: false, reason: `omitted ${rel}` }
      const body = readFileSync(join(manifest.root, ...rel.split('/')))
      if (sha256(body) !== saved.sha256 || body.byteLength !== saved.bytes) return { ok: false, reason: `content mismatch ${rel}` }
    }
    if (live.length === 0) {
      const noted = [
        ...manifest.saved.map(item => item.path),
        ...manifest.deleted,
        ...(manifest.exclusions ?? []).map(item => item.path),
      ].some(item => scopeMentions(absolute, manifest.root, item, platform))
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
    return leafDiffers(target, realpathSync(target), realpathSync(dirname(target)), platform)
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

export interface SnapshotFilter {
  readonly ignored: readonly string[]
  readonly protected: readonly string[]
  readonly openDirs: readonly string[]
}

export function snapshotFilter(parts: {
  readonly ignored?: readonly string[]
  readonly protected?: readonly string[]
  readonly openDirs?: readonly string[]
}): SnapshotFilter {
  return { ignored: parts.ignored ?? [], protected: parts.protected ?? [], openDirs: parts.openDirs ?? [] }
}

interface ActiveSnapshotFilter {
  readonly ignored: ReadonlySet<string>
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
  readonly exclusions: readonly SnapshotExclusion[]
  readonly gitIgnored?: readonly string[]
  readonly gitProtected?: readonly string[]
  readonly gitOpenDirs?: readonly string[]
}

/**
 * Walk one explicit scope and name live files plus top-level exclusions.
 * Does not read file bodies. Child dependency/VCS trees and links are recorded
 * and not traversed. A link at the target is refused; an explicit directory is
 * walked even when its basename is ignored. Omitting `filter` computes the
 * current git-ignore set once; passing a filter uses it verbatim so
 * manifest-controlled rescans cannot drift.
 */
export function scanScope(root: string, scope: string, type: 'file' | 'directory', platform: NodeJS.Platform = process.platform, filter?: SnapshotFilter): ScopeScan {
  if (!existsSync(scope)) return { files: [], exclusions: [] }
  if (isLink(scope, platform)) throw new SnapshotError(`refusing to follow a link at ${scope}`)
  if (type === 'file') {
    if (!lstatSync(scope).isFile()) throw new SnapshotError(`${scope} is not a file`)
    return { files: [relativePath(root, scope)], exclusions: [] }
  }
  const source = filter ?? snapshotFilter({ ignored: gitIgnoredPaths(root) })
  const active = activeSnapshotFilter(source, platform)
  const files: string[] = []
  const exclusions: SnapshotExclusion[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.' || entry.name === '..') continue
      const full = join(dir, entry.name)
      const rel = relativePath(root, full)
      if (entry.isSymbolicLink() || linkAt(full, platform)) {
        exclusions.push({
          path: rel,
          reason: ignoredDirName(entry.name, platform) ? 'ignored directory' : linkReason(full),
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
  walk(scope)
  return { files, exclusions, gitIgnored: source.ignored, gitProtected: source.protected, gitOpenDirs: source.openDirs }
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
  let scopeStat: Awaited<ReturnType<typeof lstatAsync>> | undefined
  try { scopeStat = await lstatAsync(scope) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { files: [], exclusions: [] }
    throw error
  }
  if (await isLinkAsync(scope, platform)) throw new SnapshotError(`refusing to follow a link at ${scope}`)
  if (type === 'file') {
    if (!scopeStat.isFile()) throw new SnapshotError(`${scope} is not a file`)
    return { files: [relativePath(root, scope)], exclusions: [] }
  }
  const source = filter ?? snapshotFilter({ ignored: await gitIgnoredPathsAsync(root) })
  const active = activeSnapshotFilter(source, platform)
  const files: string[] = []
  const exclusions: SnapshotExclusion[] = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdirAsync(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === '.' || entry.name === '..') continue
      const full = join(dir, entry.name)
      const rel = relativePath(root, full)
      if (entry.isSymbolicLink() || await linkAtAsync(full, platform)) {
        exclusions.push({
          path: rel,
          reason: ignoredDirName(entry.name, platform) ? 'ignored directory' : await linkReasonAsync(full),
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
  await walk(scope)
  return { files, exclusions, gitIgnored: source.ignored, gitProtected: source.protected, gitOpenDirs: source.openDirs }
}

function absoluteScope(root: string, scope: string, platform: NodeJS.Platform): string {
  return absoluteScopePath(root, scope, platform)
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
  const record = value as { root?: unknown; empty?: unknown; saved?: unknown; deleted?: unknown; exclusions?: unknown; gitIgnored?: unknown; gitProtected?: unknown; gitOpenDirs?: unknown }
  if (!Array.isArray(record.saved) || !Array.isArray(record.deleted)) throw new SnapshotError('invalid manifest')
  const saved = record.saved.map(entry => {
    if (!entry || typeof entry !== 'object') throw new SnapshotError('invalid manifest')
    const row = entry as { path?: unknown; sha256?: unknown; bytes?: unknown }
    if (typeof row.path !== 'string' || typeof row.sha256 !== 'string' || typeof row.bytes !== 'number') throw new SnapshotError('invalid manifest')
    return { path: row.path, sha256: row.sha256, bytes: row.bytes }
  })
  if (!record.deleted.every(item => typeof item === 'string')) throw new SnapshotError('invalid manifest')
  if (record.root !== undefined && typeof record.root !== 'string') throw new SnapshotError('invalid manifest')
  if (record.empty !== undefined && typeof record.empty !== 'boolean') throw new SnapshotError('invalid manifest')
  if (record.gitIgnored !== undefined && (!Array.isArray(record.gitIgnored) || !record.gitIgnored.every(item => typeof item === 'string'))) throw new SnapshotError('invalid manifest')
  if (record.gitProtected !== undefined && (!Array.isArray(record.gitProtected) || !record.gitProtected.every(item => typeof item === 'string'))) throw new SnapshotError('invalid manifest')
  if (record.gitOpenDirs !== undefined && (!Array.isArray(record.gitOpenDirs) || !record.gitOpenDirs.every(item => typeof item === 'string'))) throw new SnapshotError('invalid manifest')
  const exclusions = parseExclusions(record.exclusions)
  return {
    root: typeof record.root === 'string' ? record.root : '',
    empty: record.empty === true,
    saved,
    deleted: record.deleted,
    ...(exclusions ? { exclusions } : {}),
    ...(Array.isArray(record.gitIgnored) ? { gitIgnored: record.gitIgnored } : {}),
    ...(Array.isArray(record.gitProtected) ? { gitProtected: record.gitProtected } : {}),
    ...(Array.isArray(record.gitOpenDirs) ? { gitOpenDirs: record.gitOpenDirs } : {}),
  }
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
