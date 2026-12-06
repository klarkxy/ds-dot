/**
 * Snapshot default skips, recorded exclusions, link boundaries, and acceptance
 * tree matching. Does not change worktree exclusive locks.
 */
import { execFileSync } from 'node:child_process'
import * as childProcess from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { subjectMaterial, type DeliverySubject, type SubjectLook } from './acceptance.ts'
import {
  baselineCaptures, captureScope, captureScopeAsync, defaultIgnoreCover, deliveryIgnoredPaths, ignoredDirName, pruneSnapshots, readManifest, readSnapshot, readSnapshotEntry, scanScopeAsync, snapshotScopeTarget,
  saveLocalSnapshot as saveSnapshot, saveSnapshot as saveStreamingSnapshot, scanScope, sha256, snapshotFilter, SnapshotError, SnapshotGitIndexError, SNAPSHOT_MAX_FILE_BYTES,
} from './artifacts.ts'
import { DEFAULT_SETTINGS } from './contracts.ts'
import { DotService } from './service.ts'
import { DotStore } from './store.ts'
import type { BaselineRef, RunRecord } from './work.ts'

vi.mock('node:child_process', { spy: true })

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

it('matches a baseline through a root junction without following child links', async () => {
  const base = tmp('dot-baseline-alias-')
  const root = join(base, 'Project')
  const alias = join(base, 'Alias')
  const outside = join(base, 'ProjectBackup')
  try {
    mkdirSync(root)
    mkdirSync(outside)
    writeFileSync(join(root, 'file.txt'), 'body')
    writeFileSync(join(outside, 'file.txt'), 'body')
    const type = process.platform === 'win32' ? 'junction' : 'dir'
    symlinkSync(root, alias, type)
    symlinkSync(outside, join(root, 'escape'), type)
    const body = Buffer.from('body')
    const manifest = { root, saved: [{ path: 'file.txt', sha256: sha256(body), bytes: body.length }], deleted: [] }
    const run = { cwd: alias, workspaceRoot: alias, writeScope: { kind: 'workspace-exclusive' as const } }
    expect(baselineCaptures({ ...run, cwd: outside, workspaceRoot: outside }, manifest).ok).toBe(false)
    expect(baselineCaptures({ ...run, writeScope: { kind: 'paths', paths: [{ path: 'escape/file.txt', type: 'file' }] } }, manifest).ok).toBe(false)
    expect(baselineCaptures(run, manifest)).toEqual({ ok: true })
    expect((await captureScopeAsync(alias, join(alias, 'file.txt'), 'file')).files.map(file => file.path)).toEqual(['file.txt'])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

it('rejects a scope through a link below the workspace boundary', () => {
  const base = tmp('dot-scope-link-boundary-')
  const root = join(base, 'Project')
  const alias = join(base, 'Alias')
  try {
    mkdirSync(root)
    const type = process.platform === 'win32' ? 'junction' : 'dir'
    symlinkSync(root, alias, type)
    expect(snapshotScopeTarget(root, alias)).toBe(root)
    symlinkSync(root, join(root, 'Nested'), type)
    expect(() => snapshotScopeTarget(root, join(alias, 'Nested', 'file.txt'))).toThrow(/refusing to follow a link/)
  } finally { rmSync(base, { recursive: true, force: true }) }
})

const gitAvailable = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch { return false }
})()

const linksAvailable = (() => {
  const root = tmp('dot-link-probe-')
  try {
    mkdirSync(join(root, 'target'))
    symlinkSync(join(root, 'target'), join(root, 'link'), 'junction')
    return true
  } catch { return false } finally {
    rmSync(root, { recursive: true, force: true })
  }
})()

function initGitRepo(): string {
  const root = tmp('dot-excl-git-')
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' })
  return root
}

it.skipIf(!gitAvailable)('reconfirms snapshot leaves against the same workspace through a workspace alias', async () => {
  const root = initGitRepo()
  const home = tmp('dot-excl-reconfirm-')
  const workspaceAlias = join(home, 'workspace')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Initial')
    const head = git('rev-parse', 'HEAD')
    git('config', 'core.symlinks', 'false')
    writeFileSync(join(root, 'alias'), 'target')
    const blob = git('hash-object', '-w', 'alias')
    git('update-index', '--add', '--cacheinfo', `120000,${blob},alias`)
    git('update-index', '--add', '--cacheinfo', `160000,${head},module`)
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Track leaves')
    mkdirSync(join(root, 'module'))
    symlinkSync(root, workspaceAlias, process.platform === 'win32' ? 'junction' : 'dir')
    const manifest = await saveStreamingSnapshot(join(home, 'artifacts', 'base-1'), [
      { path: 'module', body: Buffer.from(head), node: 'gitlink' },
      { path: 'alias', body: Buffer.from('target'), node: 'symlink' },
    ], undefined, {
      root: workspaceAlias,
    }, true)
    const run = { cwd: root, workspaceRoot: root, writeScope: { kind: 'workspace-exclusive' as const } }
    expect(baselineCaptures(run, manifest)).toEqual({ ok: true })
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }) }
})

it.skipIf(!gitAvailable)('fails both scans when Git reports a corrupt index', async () => {
  const root = initGitRepo()
  try {
    writeFileSync(join(root, '.git', 'index'), 'corrupt index')
    vi.stubEnv('GIT_TRACE', '1')
    vi.stubEnv('GIT_TRACE2_EVENT', '1')
    for (const scan of [scanScope, scanScopeAsync]) {
      const result = Promise.resolve().then(() => scan(root, root, 'directory'))
      await expect(result).rejects.toBeInstanceOf(SnapshotError)
      await expect(result).rejects.toMatchObject({
        code: 128,
        stderr: expect.any(Buffer),
        message: expect.stringMatching(/index file smaller than expected; repair the repository$/),
      })
      await expect(result).rejects.toHaveProperty('message', expect.not.stringMatching(/trace:|"event":/))
    }
  } finally { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) }
})

it.skipIf(!gitAvailable)('scans a nonempty plain directory replacing an indexed gitlink', async () => {
  const root = initGitRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Initial')
    git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD')},module`)
    mkdirSync(join(root, 'module'))
    writeFileSync(join(root, 'module', 'file.ts'), 'replacement')
    for (const scan of [scanScope(root, root, 'directory'), await scanScopeAsync(root, root, 'directory')]) {
      expect(scan.files).toEqual(['module/file.ts'])
      expect(scan.nodes?.size ?? 0).toBe(0)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.skipIf(!gitAvailable)('retains the indexed gitlink when an uninitialized directory contains only ignored files', async () => {
  const root = initGitRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Initial')
    const oid = git('rev-parse', 'HEAD')
    git('update-index', '--add', '--cacheinfo', `160000,${oid},module`)
    writeFileSync(join(root, '.git', 'info', 'exclude'), '*.log\n')
    mkdirSync(join(root, 'module', 'nested'), { recursive: true })
    writeFileSync(join(root, 'module', 'nested', 'noise.log'), 'ignored')
    for (const scan of [scanScope(root, root, 'directory'), await scanScopeAsync(root, root, 'directory')]) {
      expect(scan.files).toEqual(['module'])
      expect(scan.nodes?.get('module')).toEqual({ node: 'gitlink', body: Buffer.from(oid) })
    }
    const child = join(root, 'module', 'nested', 'noise.log')
    expect(() => scanScope(root, child, 'file')).toThrow(/refusing to cross a link or gitlink.*finish or discard/)
    await expect(scanScopeAsync(root, child, 'file')).rejects.toThrow(/refusing to cross a link or gitlink.*finish or discard/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.skipIf(!gitAvailable).each(['unborn', 'outer prefix'])('keeps the index gitlink when checkout rev-parse reports %s', async mode => {
  const root = initGitRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Initial')
    const oid = git('rev-parse', 'HEAD')
    git('update-index', '--add', '--cacheinfo', `160000,${oid},module`)
    mkdirSync(join(root, 'module'))
    if (mode === 'unborn') git('-C', 'module', 'init', '-q')
    else mkdirSync(join(root, 'module', '.git'))
    for (const scan of [scanScope(root, root, 'directory'), await scanScopeAsync(root, root, 'directory')]) {
      expect(scan.nodes?.get('module')).toEqual({ node: 'gitlink', body: Buffer.from(oid) })
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.skipIf(!gitAvailable)('reads the initialized gitlink HEAD asynchronously during snapshot scans', async () => {
  const root = initGitRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Initial')
    const initial = git('rev-parse', 'HEAD')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'New HEAD')
    const head = git('rev-parse', 'HEAD')
    git('clone', '-q', root, 'module')
    git('update-index', '--add', '--cacheinfo', `160000,${initial},module`)
    const syncGit = vi.mocked(childProcess.execFileSync)
    syncGit.mockClear()
    const scan = await scanScopeAsync(root, root, 'directory')
    expect(scan.nodes?.get('module')?.body.toString()).toBe(head)
    expect(syncGit).not.toHaveBeenCalled()
    const child = join(root, 'module', 'file.ts')
    expect(() => scanScope(root, child, 'file')).toThrow(/refusing to cross a link or gitlink.*scope the gitlink directory itself/)
    await expect(scanScopeAsync(root, child, 'file')).rejects.toThrow(/refusing to cross a link or gitlink.*scope the gitlink directory itself/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(!gitAvailable)('preserves the index spelling of an absent gitlink on Windows', async () => {
  const root = initGitRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Initial')
    const oid = git('rev-parse', 'HEAD')
    const path = 'Vendor/MixedCase'
    git('update-index', '--add', '--cacheinfo', `160000,${oid},${path}`)
    for (const scan of [scanScope(root, root, 'directory', 'win32'), await scanScopeAsync(root, root, 'directory', 'win32')]) {
      expect(scan.files).toEqual([path])
      expect(scan.nodes?.get(path)).toEqual({ node: 'gitlink', body: Buffer.from(oid) })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(!gitAvailable)('preserves the raw bytes Git stages for a Windows symlink placeholder', async () => {
  const root = initGitRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('config', 'core.symlinks', 'false')
    writeFileSync(join(root, 'alias'), 'src\\target')
    const oid = git('hash-object', '-w', 'alias')
    git('update-index', '--add', '--cacheinfo', `120000,${oid},alias`)
    writeFileSync(join(root, 'alias'), 'src\\other')
    git('add', 'alias')
    const body = git('show', ':alias')
    expect(body).toBe('src\\other')
    for (const scan of [scanScope(root, root, 'directory', 'win32'), await scanScopeAsync(root, root, 'directory', 'win32')]) {
      expect(scan.nodes?.get('alias')?.body.toString()).toBe(body)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(!gitAvailable)('does not capture unresolved gitlinks or symlink placeholders as ordinary files', async () => {
  const root = initGitRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Initial')
    const head = git('rev-parse', 'HEAD')
    git('config', 'core.symlinks', 'false')
    mkdirSync(join(root, 'module'))
    writeFileSync(join(root, 'module', 'body'), 'checkout contents')
    writeFileSync(join(root, 'alias'), 'target')
    const blob = git('hash-object', '-w', 'alias')
    execFileSync('git', ['update-index', '--index-info'], {
      cwd: root, input: `160000 ${head} 2\tmodule\n120000 ${blob} 3\talias\n`,
    })
    for (const scan of [scanScope(root, root, 'directory'), await scanScopeAsync(root, root, 'directory')]) {
      expect(scan.files).toEqual([])
      expect(scan.nodes?.size ?? 0).toBe(0)
      expect(scan.exclusions).toEqual(expect.arrayContaining([
        { path: 'module', reason: 'unmerged gitlink' },
        { path: 'alias', reason: 'unmerged symlink' },
      ]))
    }
    expect(() => scanScope(root, join(root, 'module', 'body'), 'file')).toThrow(/refusing to cross/)
    await expect(scanScopeAsync(root, join(root, 'module', 'body'), 'file')).rejects.toThrow(/refusing to cross/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.skipIf(!gitAvailable)('checks link credentials relative to the repository, not its ancestors', async () => {
  const home = tmp('dot-link-credential-root-')
  const root = join(home, '.aws', 'repo')
  try {
    mkdirSync(root, { recursive: true })
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    git('init', '-q')
    git('config', 'core.symlinks', 'false')
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'safe.ts'), 'safe')
    writeFileSync(join(root, 'alias'), 'src/safe.ts')
    writeFileSync(join(root, 'blocked'), '.ssh')
    for (const name of ['alias', 'blocked']) git('update-index', '--add', '--cacheinfo', `120000,${git('hash-object', '-w', name)},${name}`)
    for (const scan of [scanScope(root, root, 'directory'), await scanScopeAsync(root, root, 'directory')]) {
      expect(scan.nodes?.get('alias')?.body.toString()).toBe('src/safe.ts')
      expect(scan.exclusions).toContainEqual({ path: 'blocked', reason: expect.stringMatching(/^symlink:blocked:/) })
    }
  } finally { rmSync(home, { recursive: true, force: true }) }
})

it.skipIf(!gitAvailable)('keeps an ignored symlink from masking a directory at that path', async () => {
  const root = initGitRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('config', 'core.symlinks', 'false')
    writeFileSync(join(root, 'alias'), 'target')
    const oid = git('hash-object', '-w', 'alias')
    git('update-index', '--add', '--cacheinfo', `120000,${oid},alias`)
    const filter = snapshotFilter({ ignored: ['alias'] })
    for (const scan of [scanScope(root, root, 'directory', process.platform, filter), await scanScopeAsync(root, root, 'directory', process.platform, filter)]) {
      expect(scan.exclusions).toContainEqual({ path: 'alias', reason: 'ignored file' })
    }
    rmSync(join(root, 'alias'))
    mkdirSync(join(root, 'alias'))
    writeFileSync(join(root, 'alias', 'file.txt'), 'replacement')
    const baseline = new Set(filter.ignored)
    const carried = snapshotFilter({ ignored: deliveryIgnoredPaths(root, [], baseline, new Set(['alias'])) })
    for (const scan of [scanScope(root, root, 'directory', process.platform, carried), await scanScopeAsync(root, root, 'directory', process.platform, carried)]) {
      expect(scan.files).toContain('alias/file.txt')
      expect(scan.exclusions).not.toContainEqual({ path: 'alias', reason: 'ignored directory' })
    }
    expect(deliveryIgnoredPaths(root, ['alias'], baseline, new Set(['alias']))).toEqual(['alias'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.skipIf(!gitAvailable || process.platform !== 'win32')('normalizes a native Windows file symlink with a backslash target', ({ skip }) => {
  const root = initGitRepo()
  try {
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'target'), 'body')
    try { symlinkSync('src\\target', join(root, 'alias'), 'file') } catch (error) {
      if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return skip()
      throw error
    }
    expect(scanScope(root, root, 'directory').nodes?.get('alias')?.body.toString()).toBe('src/target')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(!gitAvailable)('excludes absolute directory junctions without walking their targets', async () => {
  const root = initGitRepo()
  try {
    const target = join(root, 'target')
    mkdirSync(target)
    writeFileSync(join(target, 'file'), 'body')
    symlinkSync(target, join(root, 'junction'), process.platform === 'win32' ? 'junction' : 'dir')
    for (const scan of [scanScope(root, root, 'directory'), await scanScopeAsync(root, root, 'directory')]) {
      expect(scan.files).toEqual(['target/file'])
      expect(scan.exclusions).toContainEqual(expect.objectContaining({ path: 'junction' }))
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(!gitAvailable)('keeps scoped Git baseline bytes through edits, checkout removal and Git GC', async () => {
  const h = workHarness()
  const repo = initGitRepo()
  const checkout = join(h.home, 'linked-checkout')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  try {
    git(repo, 'config', 'core.autocrlf', 'false')
    mkdirSync(join(repo, 'src'))
    for (const name of ['clean.txt', 'dirty.txt', 'staged.txt', 'gone.txt', 'hidden.txt']) {
      writeFileSync(join(repo, 'src', name), `initial ${name}\n`)
    }
    writeFileSync(join(repo, 'outside.txt'), 'excluded by scope\n')
    git(repo, 'add', '.')
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial')
    const head = git(repo, 'rev-parse', 'HEAD').trim()
    git(repo, 'worktree', 'add', '--detach', checkout, head)
    const root = join(checkout, 'src')
    writeFileSync(join(root, 'dirty.txt'), 'already dirty\n')
    writeFileSync(join(root, 'staged.txt'), 'already staged\n')
    git(checkout, 'add', 'src/staged.txt')
    git(checkout, 'update-index', '--assume-unchanged', 'src/hidden.txt')
    writeFileSync(join(root, 'hidden.txt'), 'hidden edit\n')
    rmSync(join(root, 'gone.txt'))
    const unusual = process.platform === 'win32' ? 'new file.txt' : 'new\nfile.txt'
    writeFileSync(join(root, unusual), 'already untracked\n')
    const change = await h.service.createWorkChange({ title: 'Git baseline', cwd: root, goal: 'edit a scoped checkout' })
    const reserved = await h.service.reserveWorkRun({
      changeId: change.id, cwd: root, root: { workspaceRoot: root }, writeScope: { kind: 'workspace-exclusive' },
    })
    if (!reserved.ok) throw new Error(reserved.message)
    await expect(h.service.captureWorkBaseline(reserved.run.id, { failOn: 'clean.txt' })).rejects.toThrow(/SAVE_ENTRY_FAILED/)
    expect(git(repo, 'for-each-ref', 'refs/dot/baselines')).toBe('')
    expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })
    const artifactRef = h.store.work.run(reserved.run.id)!.baselineRefs[0]!.artifactRef
    const artifact = join(h.home, 'artifacts', artifactRef)
    const manifest = readManifest(artifact)
    expect(manifest.gitBaseline).toMatchObject({
      head, status: git(checkout, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none'),
    })
    expect(Object.keys(manifest.gitBaseline!.objects)).toEqual(['clean.txt'])
    expect(manifest.saved.map(entry => entry.path).sort()).toEqual(['clean.txt', 'dirty.txt', 'hidden.txt', unusual, 'staged.txt'].sort())
    expect(readdirSync(join(artifact, 'blobs'))).toHaveLength(4)
    expect(git(repo, 'rev-parse', manifest.gitBaseline!.ref).trim()).toBe(head)

    writeFileSync(join(root, 'clean.txt'), 'writer edit\n')
    writeFileSync(join(root, 'dirty.txt'), 'writer edit\n')
    const subject = await h.service.captureWorkSubject(change.id)
    expect(subject.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'modified', path: 'clean.txt' }),
      expect.objectContaining({ kind: 'modified', path: 'dirty.txt' }),
    ]))
    expect(subject.changes).toHaveLength(2)
    git(repo, 'worktree', 'remove', '--force', checkout)
    git(repo, 'checkout', '--orphan', 'unrelated')
    writeFileSync(join(repo, 'src', 'clean.txt'), 'unrelated commit\n')
    git(repo, 'add', '.')
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Unrelated')
    const branches = git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').trim().split(/\r?\n/)
    for (const branch of branches) if (branch !== 'unrelated') git(repo, 'branch', '-D', branch)
    git(repo, 'reflog', 'expire', '--expire=now', '--all')
    git(repo, 'gc', '--prune=now')
    expect(Buffer.from(readSnapshotEntry(artifact, 'clean.txt')!).toString()).toBe('initial clean.txt\n')
    expect(Buffer.from(readSnapshotEntry(artifact, 'dirty.txt')!).toString()).toBe('already dirty\n')
    expect(pruneSnapshots(h.home, new Set())).toBe(2)
    expect(git(repo, 'for-each-ref', 'refs/dot/baselines')).toBe('')
  } finally {
    h.cleanup()
    rmSync(repo, { recursive: true, force: true })
  }
}, 25_000)

it.skipIf(!gitAvailable)('keeps the pre-work body when a shared clone loses its borrowed Git object', async () => {
  const source = initGitRepo()
  const home = tmp('dot-excl-shared-git-')
  const repo = join(home, 'clone')
  const checkout = join(home, 'linked-checkout')
  const artifact = join(home, 'artifacts', 'base-1')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  try {
    git(source, 'config', 'core.autocrlf', 'false')
    writeFileSync(join(source, 'file.txt'), 'before\n')
    git(source, 'add', '.')
    git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Before')
    const branch = git(source, 'symbolic-ref', '--short', 'HEAD').trim()
    const oid = git(source, 'rev-parse', 'HEAD:file.txt').trim()
    git(home, 'clone', '--shared', '--config', 'core.autocrlf=false', source, repo)
    git(repo, 'worktree', 'add', '--detach', checkout)
    const captured = await captureScopeAsync(checkout, checkout, 'directory')
    await saveStreamingSnapshot(artifact, captured.files, undefined, { root: checkout }, true)
    git(source, 'checkout', '--orphan', 'unrelated')
    writeFileSync(join(source, 'file.txt'), 'after\n')
    git(source, 'add', '.')
    git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'After')
    git(source, 'branch', '-D', branch)
    git(source, 'reflog', 'expire', '--expire=now', '--all')
    git(source, 'gc', '--prune=now')
    expect(() => git(repo, 'cat-file', '-e', oid)).toThrow()
    expect(Buffer.from(readSnapshotEntry(artifact, 'file.txt')!).toString()).toBe('before\n')
    expect(readManifest(artifact).gitBaseline).toBeUndefined()
  } finally {
    rmSync(home, { recursive: true, force: true })
    rmSync(source, { recursive: true, force: true })
  }
}, 25_000)

function sparseFile(path: string, bytes: number): void {
  writeFileSync(path, '')
  truncateSync(path, bytes)
}

function lookAt(artifacts: string, liveExtra: readonly string[] = []): SubjectLook {
  return {
    read(ref) {
      try {
        const manifest = readSnapshot(join(artifacts, ref)).manifest
        return { root: manifest.root, saved: manifest.saved, deleted: manifest.deleted, exclusions: manifest.exclusions, gitIgnored: manifest.gitIgnored, gitProtected: manifest.gitProtected, gitOpenDirs: manifest.gitOpenDirs }
      } catch { return undefined }
    },
    live(root, _writeScope, filter) {
      try {
        return [...scanScope(root, root, 'directory', process.platform, filter).files, ...liveExtra]
      } catch { return undefined }
    },
    boundaries(root, _writeScope, filter) {
      try { return [...scanScope(root, root, 'directory', process.platform, filter).exclusions] } catch { return undefined }
    },
    body(root, path) {
      try { return new Uint8Array(readFileSync(join(root, ...path.split('/')))) } catch { return undefined }
    },
  }
}

function writerRun(root: string, artifactRef: string, writeScope: RunRecord['writeScope']): RunRecord {
  return {
    id: 'run-1', changeId: 'c-1', kind: 'work', inputRevision: 1, inputRef: 'in-1', stepRefs: [],
    cwd: root, workspaceRoot: root, exclusiveRoot: root, uncertainBoundary: false, writeScope,
    baselineRefs: [{ workspaceRoot: root, scopeKey: 'k', artifactRef }],
    requestedSessionId: 's-1', creation: 'confirmed', deliveries: [], phase: 'completed',
    createdAt: 1, updatedAt: 1,
  } as RunRecord
}

function subjectOf(root: string, artifactRef: string, patch: Partial<DeliverySubject> = {}): DeliverySubject {
  return {
    workspaceRoot: root, cwd: root,
    baselineRefs: [{ workspaceRoot: root, scopeKey: 'k', artifactRef: 'base-1' } satisfies BaselineRef],
    artifactRef, changes: [], protectedDirty: [], exclusions: [],
    ...patch,
  }
}

function workHarness() {
  const home = tmp('dot-excl-home-')
  const project = tmp('dot-excl-proj-')
  const store = new DotStore(undefined)
  void store.setSettings({ ...DEFAULT_SETTINGS, reflection: false })
  const host = {
    isRunning: () => false,
    listSessions: async () => [],
    titles: async () => new Map<string, string>(),
    latestReply: async () => '',
    readEvents: async () => [],
    cancel: async () => {},
    archive: async () => {},
    modelKey: () => 'p/ok',
    syncModel: () => {},
    createWorkspace: async (path: string, title?: string) => ({ id: 'ws-1', title: title ?? 'proj', path, sessionCount: 0 }),
    listWorkspaces: () => [{ id: 'ws-1', title: 'proj', path: project, sessionCount: 0 }],
    cwdOf: async () => project,
    listModels: async () => ({ fallback: { provider: 'p', model: 'ok' }, models: [{ provider: 'p', model: 'ok', name: 'Ok' }] }),
    listPresets: async () => ({ fallback: 'standard', presets: [{ id: 'standard' }] }),
    selectModel: async () => {},
    setReadOnly: async () => true,
    setWritable: async () => true,
    verifyTaskPermission: async () => true,
    createDot: async () => 'dot-session',
    resumeDot: async () => true,
    releaseDot: async () => {},
    dotContext: async () => ({ live: true, compactions: 0 }),
    summarize: async () => '',
    findSession: async () => undefined,
    createSession: async () => 'session-1',
    prompt: async () => {},
    relay: async () => {},
    stopActivity: async () => ({ cancelAccepted: true, queueCleared: true, idle: true, jobsSettled: true as const }),
  }
  const service = new DotService({
    host: host as never,
    store,
    homeDir: home,
    notes: { path: join(home, 'memory.md'), read: async () => '', readCognition: async () => '' },
    approvalGraceMs: 0,
    timer: { set: () => 1, clear: () => {}, now: () => 1000 },
    now: () => 1000,
  })
  return {
    service, store, home, project,
    cleanup: () => {
      rmSync(project, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    },
  }
}

describe('snapshot default exclusions', () => {
  it('records top-level dependency/VCS trees without walking them, and keeps a file named node_modules', () => {
    const root = tmp('dot-excl-scan-')
    try {
      mkdirSync(join(root, '.git', 'objects'), { recursive: true })
      writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
      mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
      writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'secret')
      mkdirSync(join(root, 'src', 'node_modules'), { recursive: true })
      writeFileSync(join(root, 'src', 'node_modules', 'nested.js'), 'nested')
      writeFileSync(join(root, 'src', 'app.ts'), 'export const x = 1\n')
      mkdirSync(join(root, 'misc'))
      writeFileSync(join(root, 'misc', 'node_modules'), 'not-a-dir')
      writeFileSync(join(root, '.DS_Store'), 'mac')
      writeFileSync(join(root, 'src', '.DS_Store'), 'mac-src')
      writeFileSync(join(root, 'node_modules', '.DS_Store'), 'mac-dep')
      const captured = captureScope(root, root, 'directory')
      expect(captured.files.map(file => file.path).sort()).toEqual(['misc/node_modules', 'src/app.ts'])
      expect(captured.exclusions).toEqual(expect.arrayContaining([
        { path: '.git', reason: 'ignored directory' },
        { path: 'node_modules', reason: 'ignored directory' },
        { path: 'src/node_modules', reason: 'ignored directory' },
        { path: '.DS_Store', reason: 'ignored file' },
        { path: 'src/.DS_Store', reason: 'ignored file' },
      ]))
      expect(captured.exclusions.some(item => item.path.startsWith('node_modules/'))).toBe(false)
      expect(captured.exclusions.some(item => item.path === 'src/node_modules/nested.js')).toBe(false)
      expect(captured.exclusions.some(item => item.path === 'node_modules/.DS_Store')).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('records a source symlink as a boundary without following it, without reading its target', () => {
    const root = tmp('dot-excl-link-')
    const outside = tmp('dot-excl-out-')
    const home = tmp('dot-excl-art-')
    try {
      mkdirSync(join(root, 'src'), { recursive: true })
      writeFileSync(join(root, 'src', 'app.ts'), 'ok')
      writeFileSync(join(outside, 'secret.txt'), 'secret')
      symlinkSync(outside, join(root, 'src', 'vendor'), 'junction')
      const captured = captureScope(root, root, 'directory')
      expect(captured.files.map(file => file.path)).toEqual(['src/app.ts'])
      const vendor = captured.exclusions.find(item => item.path === 'src/vendor')
      expect(vendor?.reason.startsWith('symlink:')).toBe(true)
      expect(captured.files.some(file => file.path.includes('secret'))).toBe(false)
      const snap = join(home, 'artifacts', 'escape')
      saveSnapshot(snap, [{ path: 'src/vendor/pwn.txt', body: new TextEncoder().encode('no') }], undefined, { root, exclusions: captured.exclusions })
      expect(readSnapshot(snap).manifest.exclusions).toEqual(captured.exclusions)
      expect(existsSync(join(outside, 'pwn.txt'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('reads a pre-exclusion manifest and treats missing exclusions as undeclared', () => {
    const root = tmp('dot-excl-old-')
    const dir = join(root, 'snap')
    try {
      const body = new TextEncoder().encode('hello')
      const saved = saveSnapshot(dir, [{ path: 'a.ts', body }], undefined, { root })
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
        root, empty: false, saved: saved.saved, deleted: [],
      }))
      const read = readSnapshot(dir)
      expect(read.manifest.exclusions).toBeUndefined()
      expect(read.manifest.saved[0]?.path).toBe('a.ts')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('folds ignored directory names on Windows only', () => {
    expect(ignoredDirName('Node_Modules', 'win32')).toBe(true)
    expect(ignoredDirName('Node_Modules', 'linux')).toBe(false)
    expect(ignoredDirName('node_modules', 'linux')).toBe(true)
    expect(defaultIgnoreCover('Node_Modules/pkg/index.js', 'win32')).toBe('Node_Modules')
    expect(defaultIgnoreCover('Node_Modules/pkg/index.js', 'linux')).toBeUndefined()
    expect(defaultIgnoreCover('src/app.ts', 'win32')).toBeUndefined()
    expect(defaultIgnoreCover('misc/node_modules', 'win32', 'file')).toBeUndefined()
    expect(defaultIgnoreCover('misc/node_modules', 'linux', 'file')).toBeUndefined()
    expect(defaultIgnoreCover('misc/node_modules', 'linux', 'directory')).toBe('misc/node_modules')
    expect(defaultIgnoreCover('node_modules/pkg/index.js', 'linux', 'file')).toBe('node_modules')
    expect(defaultIgnoreCover('.git', 'linux', 'file')).toBe('.git')
    expect(defaultIgnoreCover('src/.git', 'win32', 'file')).toBe('src/.git')
    expect(defaultIgnoreCover('.DS_Store', 'linux', 'file')).toBe('.DS_Store')
    expect(defaultIgnoreCover('src/.DS_Store', 'win32', 'file')).toBe('src/.DS_Store')
  })
})

describe.skipIf(!gitAvailable)('gitignore snapshot capture', () => {
  it('skips ignored files and directories, including an oversized sparse file', () => {
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n*.log\n')
      mkdirSync(join(root, 'dist'))
      sparseFile(join(root, 'dist', 'big.bin'), SNAPSHOT_MAX_FILE_BYTES + 1)
      sparseFile(join(root, 'debug.log'), SNAPSHOT_MAX_FILE_BYTES + 1)
      writeFileSync(join(root, 'ok.txt'), 'ok')
      const captured = captureScope(root, root, 'directory')
      expect(captured.files.map(file => file.path).sort()).toEqual(['.gitignore', 'ok.txt'])
      expect(captured.gitIgnored).toEqual(expect.arrayContaining(['debug.log', 'dist']))
      expect(captured.exclusions).toEqual(expect.arrayContaining([
        { path: 'debug.log', reason: 'ignored file' },
        { path: 'dist', reason: 'ignored directory' },
      ]))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('still rejects an oversized sparse file that is not ignored', () => {
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      sparseFile(join(root, 'debug.log'), SNAPSHOT_MAX_FILE_BYTES + 1)
      expect(() => captureScope(root, root, 'directory')).toThrow(/exceeds snapshot size limit/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('captures an explicitly scoped directory even when git ignores it', async () => {
    const h = workHarness()
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      mkdirSync(join(root, 'dist'))
      writeFileSync(join(root, 'dist', 'keep.txt'), 'keep')
      const change = await h.service.createWorkChange({
        title: 'Ignored scope', cwd: root, goal: 'capture dist', at: 1,
        requirements: [{ requirementRef: 'r1', text: 'captured', required: true }],
      })
      const reserved = await h.service.reserveWorkRun({
        changeId: change.id, cwd: root, root: { workspaceRoot: root },
        writeScope: { kind: 'paths', paths: [{ path: join(root, 'dist'), type: 'directory' }] }, at: 2,
      })
      if (!reserved.ok) throw new Error(reserved.message)
      expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })
      const run = h.store.work.run(reserved.run.id)!
      const ref = run.baselineRefs[0]!.artifactRef
      const manifest = readSnapshot(join(h.home, 'artifacts', ref)).manifest
      expect(manifest.saved.map(item => item.path)).toContain('dist/keep.txt')
    } finally {
      h.cleanup()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reuses the baseline ignore list after .gitignore changes, so acceptance sees no deletion', async () => {
    const h = workHarness()
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      mkdirSync(join(root, 'dist'))
      writeFileSync(join(root, 'dist', 'ignored.txt'), 'ignored')
      writeFileSync(join(root, 'keep.txt'), 'keep')
      const change = await h.service.createWorkChange({
        title: 'Ignore consistency', cwd: root, goal: 'edit ignore rules', at: 1,
        requirements: [{ requirementRef: 'r1', text: 'consistent', required: true }],
      })
      const reserved = await h.service.reserveWorkRun({
        changeId: change.id, cwd: root, root: { workspaceRoot: root },
        writeScope: { kind: 'workspace-exclusive' }, at: 2,
      })
      if (!reserved.ok) throw new Error(reserved.message)
      expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })
      const baselineRef = h.store.work.run(reserved.run.id)!.baselineRefs[0]!.artifactRef
      expect(readSnapshot(join(h.home, 'artifacts', baselineRef)).manifest.gitIgnored).toEqual(['dist'])

      writeFileSync(join(root, '.gitignore'), 'dist/\nkeep.txt\n')
      const subject = await h.service.captureWorkSubject(change.id)
      expect(subject.changes).toEqual([expect.objectContaining({ path: '.gitignore', kind: 'modified' })])
      expect(subject.changes.some(item => item.path === 'keep.txt')).toBe(false)
      expect(subject.protectedDirty).toContain('keep.txt')
      const manifest = readSnapshot(join(h.home, 'artifacts', subject.artifactRef)).manifest
      expect(manifest.gitIgnored).toEqual(['dist', 'keep.txt'])
      expect(manifest.gitProtected).toEqual(['.gitignore', 'keep.txt'])
      expect(manifest.saved.map(item => item.path)).toContain('keep.txt')

      const look = lookAt(join(h.home, 'artifacts'))
      const current = h.store.work.change(change.id)!
      const runs = h.store.work.listRuns().filter(run => run.changeId === change.id)
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toBeUndefined()
    } finally {
      h.cleanup()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('ignores a large build artifact already present before the baseline', async () => {
    const h = workHarness()
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      mkdirSync(join(root, 'dist'))
      writeFileSync(join(root, 'dist', 'keep.txt'), 'keep')
      sparseFile(join(root, 'dist', 'app.bundle'), SNAPSHOT_MAX_FILE_BYTES + 1)
      const change = await h.service.createWorkChange({
        title: 'Preexisting build', cwd: root, goal: 'avoid build output', at: 1,
        requirements: [{ requirementRef: 'r1', text: 'accepted', required: true }],
      })
      const reserved = await h.service.reserveWorkRun({
        changeId: change.id, cwd: root, root: { workspaceRoot: root },
        writeScope: { kind: 'paths', paths: [
          { path: root, type: 'directory' },
          { path: join(root, 'dist', 'keep.txt'), type: 'file' },
        ] }, at: 2,
      })
      if (!reserved.ok) throw new Error(reserved.message)
      expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })
      const baselineRef = h.store.work.run(reserved.run.id)!.baselineRefs[0]!.artifactRef
      const baseline = readSnapshot(join(h.home, 'artifacts', baselineRef)).manifest
      expect(baseline.gitIgnored).toEqual(['dist'])
      expect(baseline.gitProtected).toEqual(['dist/keep.txt'])
      expect(baseline.saved.map(item => item.path)).toContain('dist/keep.txt')
      expect(baseline.saved.some(item => item.path === 'dist/app.bundle')).toBe(false)
      expect(baseline.exclusions).toContainEqual({ path: 'dist/app.bundle', reason: 'ignored file' })
      expect(baseline.exclusions).not.toContainEqual({ path: 'dist', reason: 'ignored directory' })
    } finally {
      h.cleanup()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('ignores a large build artifact created after a clean baseline', async () => {
    const h = workHarness()
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      mkdirSync(join(root, 'dist'))
      writeFileSync(join(root, 'dist', 'keep.txt'), 'keep')
      const change = await h.service.createWorkChange({
        title: 'Clean build', cwd: root, goal: 'build output', at: 1,
        requirements: [{ requirementRef: 'r1', text: 'accepted', required: true }],
      })
      const reserved = await h.service.reserveWorkRun({
        changeId: change.id, cwd: root, root: { workspaceRoot: root },
        writeScope: { kind: 'paths', paths: [
          { path: root, type: 'directory' },
          { path: join(root, 'dist', 'keep.txt'), type: 'file' },
        ] }, at: 2,
      })
      if (!reserved.ok) throw new Error(reserved.message)
      expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })

      sparseFile(join(root, 'dist', 'app.bundle'), SNAPSHOT_MAX_FILE_BYTES + 1)
      const subject = await h.service.captureWorkSubject(change.id)
      expect(subject.changes).toEqual([])
      const manifest = readSnapshot(join(h.home, 'artifacts', subject.artifactRef)).manifest
      expect(manifest.gitIgnored).toEqual(['dist'])
      expect(manifest.saved.some(item => item.path === 'dist/app.bundle')).toBe(false)
      expect(manifest.saved.map(item => item.path)).toContain('dist/keep.txt')
      expect(manifest.exclusions).toContainEqual({ path: 'dist/app.bundle', reason: 'ignored file' })
      expect(manifest.exclusions).not.toContainEqual({ path: 'dist', reason: 'ignored directory' })

      const look = lookAt(join(h.home, 'artifacts'))
      const current = h.store.work.change(change.id)!
      const runs = h.store.work.listRuns().filter(run => run.changeId === change.id)
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toBeUndefined()
    } finally {
      h.cleanup()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('traverses only the branch to a nested explicitly opened directory', async () => {
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'foo/\n')
      mkdirSync(join(root, 'foo', 'dist'), { recursive: true })
      writeFileSync(join(root, 'foo', 'dist', 'keep.txt'), 'keep')
      mkdirSync(join(root, 'foo', 'other'))
      writeFileSync(join(root, 'foo', 'other', 'secret.txt'), 'secret')
      const scanned = scanScope(root, root, 'directory', process.platform, snapshotFilter({ ignored: ['foo'], openDirs: ['foo/dist'] }))
      expect(scanned.files).toContain('foo/dist/keep.txt')
      expect(scanned.files).not.toContain('foo/other/secret.txt')
      expect(scanned.exclusions).toContainEqual({ path: 'foo/other', reason: 'ignored directory' })
      expect(await scanScopeAsync(root, root, 'directory', process.platform, snapshotFilter({ ignored: ['foo'], openDirs: ['foo/dist'] }))).toEqual(scanned)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('opens an explicitly scoped ignored directory and rejects later modification or deletion', async () => {
    const h = workHarness()
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      mkdirSync(join(root, 'dist'), { recursive: true })
      writeFileSync(join(root, 'dist', 'seed.txt'), 'seed')
      const change = await h.service.createWorkChange({ title: 'Open ignored dir', cwd: root, goal: 'export', at: 1, requirements: [{ requirementRef: 'r1', text: 'export', required: true }] })
      const reserved = await h.service.reserveWorkRun({ changeId: change.id, cwd: root, root: { workspaceRoot: root }, writeScope: { kind: 'paths', paths: [{ path: root, type: 'directory' }, { path: join(root, 'dist'), type: 'directory' }] }, at: 2 })
      if (!reserved.ok) throw new Error(reserved.message)
      expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })
      mkdirSync(join(root, 'dist', 'export'), { recursive: true })
      writeFileSync(join(root, 'dist', 'export', 'result.txt'), 'one')
      const subject = await h.service.captureWorkSubject(change.id)
      const manifest = readSnapshot(join(h.home, 'artifacts', subject.artifactRef)).manifest
      expect(manifest.gitOpenDirs).toEqual(['dist'])
      expect(manifest.saved.filter(item => item.path === 'dist/export/result.txt')).toHaveLength(1)
      expect(subject.changes).toEqual([expect.objectContaining({ path: 'dist/export/result.txt', kind: 'added' })])
      const look = lookAt(join(h.home, 'artifacts'))
      const current = h.store.work.change(change.id)!
      const runs = h.store.work.listRuns().filter(run => run.changeId === change.id)
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toBeUndefined()
      writeFileSync(join(root, 'dist', 'export', 'result.txt'), 'two')
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toBeTruthy()
      writeFileSync(join(root, 'dist', 'export', 'result.txt'), 'one')
      rmSync(join(root, 'dist', 'export', 'result.txt'))
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toBeTruthy()
    } finally { h.cleanup(); rmSync(root, { recursive: true, force: true }) }
  })

  it.skipIf(!linksAvailable)('protects baseline links enough to detect retargeting or deletion after output becomes ignored', async () => {
    const h = workHarness()
    const root = initGitRepo()
    const outsideA = tmp('dot-link-a-')
    const outsideB = tmp('dot-link-b-')
    try {
      mkdirSync(join(root, 'output', 'links'), { recursive: true })
      writeFileSync(join(root, 'output', 'keep.txt'), 'keep')
      symlinkSync(outsideA, join(root, 'output', 'links', 'latest'), 'junction')
      const change = await h.service.createWorkChange({ title: 'Protected link', cwd: root, goal: 'ignore output', at: 1, requirements: [{ requirementRef: 'r1', text: 'link stable', required: true }] })
      const reserved = await h.service.reserveWorkRun({ changeId: change.id, cwd: root, root: { workspaceRoot: root }, writeScope: { kind: 'workspace-exclusive' }, at: 2 })
      if (!reserved.ok) throw new Error(reserved.message)
      expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })
      writeFileSync(join(root, '.gitignore'), 'output/\n')
      const subject = await h.service.captureWorkSubject(change.id)
      const manifest = readSnapshot(join(h.home, 'artifacts', subject.artifactRef)).manifest
      expect(manifest.gitProtected).toEqual(expect.arrayContaining(['output/keep.txt', 'output/links/latest']))
      expect(manifest.exclusions?.some(item => item.path === 'output/links/latest' && item.reason.startsWith('symlink:'))).toBe(true)
      const look = lookAt(join(h.home, 'artifacts'))
      const current = h.store.work.change(change.id)!
      const runs = h.store.work.listRuns().filter(run => run.changeId === change.id)
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toBeUndefined()
      rmSync(join(root, 'output', 'links', 'latest'), { recursive: true, force: true })
      symlinkSync(outsideB, join(root, 'output', 'links', 'latest'), 'junction')
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toMatch(/source link appeared or changed/)
      rmSync(join(root, 'output', 'links', 'latest'), { recursive: true, force: true })
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toMatch(/source link appeared or changed/)
    } finally {
      h.cleanup(); rmSync(root, { recursive: true, force: true }); rmSync(outsideA, { recursive: true, force: true }); rmSync(outsideB, { recursive: true, force: true })
    }
  })

  it('keeps deeper gitignore rules active inside an explicitly opened directory', async () => {
    const h = workHarness()
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      mkdirSync(join(root, 'dist'), { recursive: true })
      writeFileSync(join(root, 'dist', 'keep.txt'), 'keep')
      const change = await h.service.createWorkChange({ title: 'Nested ignore', cwd: root, goal: 'build', at: 1, requirements: [{ requirementRef: 'r1', text: 'build', required: true }] })
      const reserved = await h.service.reserveWorkRun({ changeId: change.id, cwd: root, root: { workspaceRoot: root }, writeScope: { kind: 'paths', paths: [{ path: join(root, '.gitignore'), type: 'file' }, { path: join(root, 'dist'), type: 'directory' }] }, at: 2 })
      if (!reserved.ok) throw new Error(reserved.message)
      expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })
      writeFileSync(join(root, '.gitignore'), 'dist/*.bundle\n')
      sparseFile(join(root, 'dist', 'app.bundle'), SNAPSHOT_MAX_FILE_BYTES + 1)
      const subject = await h.service.captureWorkSubject(change.id)
      const manifest = readSnapshot(join(h.home, 'artifacts', subject.artifactRef)).manifest
      expect(manifest.saved.map(item => item.path)).toContain('dist/keep.txt')
      expect(manifest.saved.some(item => item.path === 'dist/app.bundle')).toBe(false)
      expect(manifest.exclusions).toContainEqual({ path: 'dist/app.bundle', reason: 'ignored file' })
      expect(manifest.exclusions).not.toContainEqual({ path: 'dist', reason: 'ignored directory' })
    } finally { h.cleanup(); rmSync(root, { recursive: true, force: true }) }
  })

  it('keeps a previously baselined file visible after it becomes ignored', async () => {
    const h = workHarness()
    const root = initGitRepo()
    try {
      writeFileSync(join(root, 'local.json'), '{}')
      const change = await h.service.createWorkChange({
        title: 'Late ignore', cwd: root, goal: 'ignore local state', at: 1,
        requirements: [{ requirementRef: 'r1', text: 'accepted', required: true }],
      })
      const first = await h.service.reserveWorkRun({
        changeId: change.id, cwd: root, root: { workspaceRoot: root },
        writeScope: { kind: 'workspace-exclusive' }, at: 2,
      })
      if (!first.ok) throw new Error(first.message)
      expect(await h.service.captureWorkBaseline(first.run.id)).toMatchObject({ applied: true })
      const firstRun = h.store.work.run(first.run.id)!
      expect((await h.store.work.releaseUnsent(first.run.id, firstRun.updatedAt, 3)).ok).toBe(true)

      writeFileSync(join(root, 'other.json'), '{}')
      writeFileSync(join(root, '.gitignore'), 'local.json\nother.json\n')
      const second = await h.service.reserveWorkRun({
        changeId: change.id, cwd: root, root: { workspaceRoot: root },
        writeScope: { kind: 'workspace-exclusive' }, at: 4,
      })
      if (!second.ok) throw new Error(second.message)
      expect(await h.service.captureWorkBaseline(second.run.id)).toMatchObject({ applied: true })
      const secondRef = h.store.work.run(second.run.id)!.baselineRefs[0]!.artifactRef
      const secondBaseline = readSnapshot(join(h.home, 'artifacts', secondRef)).manifest
      expect(secondBaseline.gitIgnored).toEqual(['local.json', 'other.json'])
      expect(secondBaseline.saved.some(item => item.path === 'local.json')).toBe(false)

      const subject = await h.service.captureWorkSubject(change.id)
      expect(subject.changes.some(item => item.path === 'local.json')).toBe(false)
      expect(subject.protectedDirty).toContain('local.json')
      const manifest = readSnapshot(join(h.home, 'artifacts', subject.artifactRef)).manifest
      expect(manifest.gitIgnored).toEqual(['local.json', 'other.json'])
      expect(manifest.gitProtected).toEqual(['.gitignore', 'local.json'])
      expect(manifest.saved.some(item => item.path === 'local.json')).toBe(true)
      expect(manifest.saved.some(item => item.path === 'other.json')).toBe(false)
      expect(manifest.exclusions).toContainEqual({ path: 'other.json', reason: 'ignored file' })

      const look = lookAt(join(h.home, 'artifacts'))
      const current = h.store.work.change(change.id)!
      const runs = h.store.work.listRuns().filter(run => run.changeId === change.id)
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toBeUndefined()
    } finally {
      h.cleanup()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('records deletion of an explicitly scoped file inside an ignored directory', async () => {
    const h = workHarness()
    const root = initGitRepo()
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      mkdirSync(join(root, 'dist'))
      writeFileSync(join(root, 'dist', 'keep.txt'), 'before')
      writeFileSync(join(root, 'dist', 'other.txt'), 'other')
      const change = await h.service.createWorkChange({
        title: 'Explicit ignored file', cwd: root, goal: 'delete keep', at: 1,
        requirements: [{ requirementRef: 'r1', text: 'accepted', required: true }],
      })
      const reserved = await h.service.reserveWorkRun({
        changeId: change.id, cwd: root, root: { workspaceRoot: root },
        writeScope: { kind: 'paths', paths: [
          { path: root, type: 'directory' },
          { path: join(root, 'dist', 'keep.txt'), type: 'file' },
        ] }, at: 2,
      })
      if (!reserved.ok) throw new Error(reserved.message)
      expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })
      const baselineRef = h.store.work.run(reserved.run.id)!.baselineRefs[0]!.artifactRef
      const baseline = readSnapshot(join(h.home, 'artifacts', baselineRef)).manifest
      expect(baseline.saved.map(item => item.path)).toContain('dist/keep.txt')
      expect(baseline.saved.map(item => item.path)).not.toContain('dist/other.txt')
      expect(baseline.gitIgnored).toEqual(['dist'])
      expect(baseline.gitProtected).toEqual(['dist/keep.txt'])
      expect(baseline.exclusions).toContainEqual({ path: 'dist/other.txt', reason: 'ignored file' })

      rmSync(join(root, 'dist', 'keep.txt'))
      const subject = await h.service.captureWorkSubject(change.id)
      expect(subject.changes).toContainEqual({ path: 'dist/keep.txt', kind: 'deleted' })
      const manifest = readSnapshot(join(h.home, 'artifacts', subject.artifactRef)).manifest
      expect(manifest.deleted).toContain('dist/keep.txt')
      expect(manifest.saved.map(item => item.path)).not.toContain('dist/other.txt')
      expect(manifest.exclusions).toContainEqual({ path: 'dist/other.txt', reason: 'ignored file' })

      const look = lookAt(join(h.home, 'artifacts'))
      const current = h.store.work.change(change.id)!
      const runs = h.store.work.listRuns().filter(run => run.changeId === change.id)
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toBeUndefined()

      writeFileSync(join(root, 'dist', 'keep.txt'), 'restored differently')
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toMatch(/deleted dist\/keep\.txt is still in the workspace/)
    } finally {
      h.cleanup()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('ignores nothing when the scan root itself is ignored by a parent repository', () => {
    const outer = initGitRepo()
    const inner = join(outer, 'inner')
    try {
      writeFileSync(join(outer, '.gitignore'), 'inner/\n')
      mkdirSync(inner)
      mkdirSync(join(inner, 'dist'))
      writeFileSync(join(inner, 'dist', 'keep.txt'), 'keep')
      writeFileSync(join(inner, 'ok.txt'), 'ok')
      const captured = captureScope(inner, inner, 'directory')
      expect(captured.files.map(file => file.path).sort()).toEqual(['dist/keep.txt', 'ok.txt'])
      expect(captured.gitIgnored).toEqual([])
    } finally {
      rmSync(outer, { recursive: true, force: true })
    }
  })

  it('parses an old manifest without gitIgnored as an empty ignore list in live scans', () => {
    const root = initGitRepo()
    const dir = tmp('dot-excl-old-git-')
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      mkdirSync(join(root, 'dist'))
      writeFileSync(join(root, 'dist', 'ignored.txt'), 'ignored')
      writeFileSync(join(root, 'ok.txt'), 'ok')
      const captured = captureScope(root, root, 'directory')
      saveSnapshot(dir, captured.files, undefined, { root, exclusions: captured.exclusions, gitIgnored: captured.gitIgnored })
      const manifestPath = join(dir, 'manifest.json')
      const old = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
      delete old.gitIgnored
      writeFileSync(manifestPath, JSON.stringify(old))
      const read = readSnapshot(dir)
      expect(read.manifest.gitIgnored).toBeUndefined()
      const live = scanScope(root, root, 'directory', process.platform, snapshotFilter({ ignored: read.manifest.gitIgnored }))
      expect(live.files).toContain('dist/ignored.txt')
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('snapshot capture without git support', () => {
  it.skipIf(!gitAvailable)('scans a plain directory when its gitfile has no path', async () => {
    const root = tmp('dot-excl-empty-gitfile-')
    try {
      writeFileSync(join(root, '.git'), 'gitdir: \n')
      writeFileSync(join(root, 'keep.txt'), 'keep')
      expect(scanScope(root, root, 'directory').files).toContain('keep.txt')
      expect((await scanScopeAsync(root, root, 'directory')).files).toContain('keep.txt')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it.skipIf(!gitAvailable)('refuses to classify Git symlinks when the global config is unreadable', async () => {
    const { execFileSync: realExec } = await vi.importActual<typeof childProcess>('node:child_process')
    const root = initGitRepo()
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString().trim()
      writeFileSync(join(root, 'alias'), 'target')
      const blob = git('hash-object', '-w', 'alias')
      git('update-index', '--add', '--cacheinfo', `120000,${blob},alias`)
      const stderr = "warning: unable to access 'unreadable-config': Permission denied\n"
      vi.mocked(childProcess.execFileSync).withImplementation((file, args, options) => {
        if (file === 'git' && Array.isArray(args) && args.join(' ') === 'config --bool core.symlinks') {
          throw Object.assign(new Error(stderr), { status: 1, stderr: Buffer.from(stderr) })
        }
        return realExec(file, args as readonly string[], options)
      }, () => {
        expect(() => scanScope(root, root, 'directory')).toThrow(/warning: unable to access .*unreadable-config.*Permission denied/)
        expect(() => scanScope(root, root, 'directory')).toThrow(SnapshotGitIndexError)
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.skipIf(!gitAvailable)('preserves the Git configuration failure from an async scan', async () => {
    const root = initGitRepo()
    try {
      const config = join(root, 'invalid.config')
      writeFileSync(config, '[core]\n\tsymlinks = not-a-boolean\n')
      vi.stubEnv('GIT_CONFIG', config)
      const scan = scanScopeAsync(root, root, 'directory')
      await expect(scan).rejects.toBeInstanceOf(SnapshotGitIndexError)
      await expect(scan).rejects.toMatchObject({
        code: 128,
        stderr: expect.any(Buffer),
        message: expect.stringMatching(/bad boolean config value .* for 'core.symlinks'$/),
      })
    } finally { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) }
  })

  it.skipIf(!gitAvailable).each([false, true])('captures with Git tracing enabled (work tree: %s)', async inWorkTree => {
    const root = inWorkTree ? initGitRepo() : tmp('dot-excl-trace-')
    try {
      if (inWorkTree) {
        const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
        git('config', '--local', 'core.symlinks', 'true')
        git('config', '--local', '--unset-all', 'core.symlinks')
      }
      writeFileSync(join(root, 'keep.txt'), 'keep')
      vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'missing-config'))
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
      vi.stubEnv('GIT_TRACE', '1')
      expect(scanScope(root, root, 'directory').files).toContain('keep.txt')
      expect((await scanScopeAsync(root, root, 'directory')).files).toContain('keep.txt')
    } finally {
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps non-git directory behavior unchanged', () => {
    const root = tmp('dot-excl-nogit-')
    try {
      mkdirSync(join(root, 'dist'))
      writeFileSync(join(root, 'dist', 'keep.txt'), 'keep')
      writeFileSync(join(root, 'ok.txt'), 'ok')
      const captured = captureScope(root, root, 'directory')
      expect(captured.files.map(file => file.path).sort()).toEqual(['dist/keep.txt', 'ok.txt'])
      expect(captured.gitIgnored).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.skipIf(!gitAvailable)('does not fall back when git cannot be executed', async () => {
    const root = initGitRepo()
    const empty = tmp('dot-excl-nopath-')
    const saved = new Map<string, string | undefined>()
    for (const key of Object.keys(process.env)) {
      if (key.toLowerCase() === 'path') saved.set(key, process.env[key])
    }
    if (saved.size === 0) saved.set('PATH', undefined)
    try {
      writeFileSync(join(root, '.gitignore'), 'dist/\n')
      mkdirSync(join(root, 'dist'))
      writeFileSync(join(root, 'dist', 'keep.txt'), 'keep')
      // An unset PATH falls back to the system default on POSIX; an empty directory hides git everywhere.
      for (const key of saved.keys()) process.env[key] = empty
      const refusal = 'Git is required for this workspace (git not found on PATH)'
      expect(() => captureScope(root, root, 'directory')).toThrow(refusal)
      await expect(captureScopeAsync(root, root, 'directory')).rejects.toThrow(refusal)
    } finally {
      for (const key of saved.keys()) delete process.env[key]
      for (const [key, value] of saved) if (value !== undefined) process.env[key] = value
      rmSync(root, { recursive: true, force: true })
      rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('acceptance exclusion trees and source links', () => {
  it('does not reject dependency-tree cache files, and refuses a forged exclusion that would hide new source', () => {
    const project = tmp('dot-excl-acc-')
    const artifacts = tmp('dot-excl-acc-art-')
    try {
      mkdirSync(join(project, 'src'), { recursive: true })
      mkdirSync(join(project, 'node_modules', 'pkg'), { recursive: true })
      const app = new TextEncoder().encode('app')
      writeFileSync(join(project, 'src', 'app.ts'), app)
      writeFileSync(join(project, 'node_modules', 'pkg', 'index.js'), 'cache-1')
      const captured = captureScope(project, project, 'directory')
      saveSnapshot(join(artifacts, 'base-1'), captured.files, undefined, { root: project, exclusions: captured.exclusions })
      saveSnapshot(join(artifacts, 'delivery-1'), captured.files, undefined, { root: project, exclusions: captured.exclusions })
      writeFileSync(join(project, 'node_modules', 'pkg', 'index.js'), 'cache-2')
      const ok = subjectOf(project, 'delivery-1', {
        protectedDirty: ['src/app.ts'],
        exclusions: [...captured.exclusions],
      })
      const run = writerRun(project, 'base-1', { kind: 'paths', paths: [{ path: join(project, 'src', 'app.ts'), type: 'file' }] })
      expect(subjectMaterial(ok, ok.baselineRefs, [run], [], lookAt(artifacts, ['node_modules/pkg/index.js']))).toBeUndefined()

      writeFileSync(join(project, 'src', 'secret.ts'), 'hidden')
      const forged = subjectOf(project, 'delivery-1', {
        protectedDirty: ['src/app.ts'],
        exclusions: [...captured.exclusions, { path: 'src/secret.ts', reason: 'ignored directory' }],
      })
      expect(subjectMaterial(forged, forged.baselineRefs, [run], [], lookAt(artifacts))).toMatch(/exclusions do not match/)
      const listed = subjectMaterial(ok, ok.baselineRefs, [run], [], lookAt(artifacts, ['src/secret.ts']))
      expect(listed).toMatch(/live file src\/secret\.ts/)
    } finally {
      rmSync(project, { recursive: true, force: true })
      rmSync(artifacts, { recursive: true, force: true })
    }
  })

  it('detects a new or retargeted link inside a covered directory, not a pre-existing link outside a file scope', () => {
    const project = tmp('dot-excl-scope-')
    const artifacts = tmp('dot-excl-scope-art-')
    const outside = tmp('dot-excl-scope-out-')
    const other = tmp('dot-excl-scope-other-')
    try {
      mkdirSync(join(project, 'src'), { recursive: true })
      const app = new TextEncoder().encode('app')
      writeFileSync(join(project, 'src', 'app.ts'), app)
      writeFileSync(join(outside, 'lib.txt'), 'lib')
      symlinkSync(outside, join(project, 'src', 'vendor'), 'junction')
      const whole = captureScope(project, project, 'directory')
      saveSnapshot(join(artifacts, 'base-1'), [{ path: 'src/app.ts', body: app }], undefined, { root: project, exclusions: [] })
      saveSnapshot(join(artifacts, 'delivery-1'), [{ path: 'src/app.ts', body: app }], undefined, { root: project, exclusions: whole.exclusions })
      const fileRun = writerRun(project, 'base-1', { kind: 'paths', paths: [{ path: join(project, 'src', 'app.ts'), type: 'file' }] })
      const allowed = subjectOf(project, 'delivery-1', {
        protectedDirty: ['src/app.ts'],
        exclusions: [...whole.exclusions],
      })
      expect(subjectMaterial(allowed, allowed.baselineRefs, [fileRun], [], lookAt(artifacts))).toBeUndefined()

      const dirBase = captureScope(project, join(project, 'src'), 'directory')
      saveSnapshot(join(artifacts, 'base-dir'), dirBase.files, undefined, { root: project, exclusions: dirBase.exclusions })
      writeFileSync(join(other, 'other.txt'), 'other')
      rmSync(join(project, 'src', 'vendor'), { force: true })
      symlinkSync(other, join(project, 'src', 'vendor'), 'junction')
      const after = captureScope(project, project, 'directory')
      saveSnapshot(join(artifacts, 'delivery-dir'), after.files, undefined, { root: project, exclusions: after.exclusions })
      const dirRun = writerRun(project, 'base-dir', { kind: 'paths', paths: [{ path: join(project, 'src'), type: 'directory' }] })
      const changed = subjectOf(project, 'delivery-dir', {
        baselineRefs: [{ workspaceRoot: project, scopeKey: 'k', artifactRef: 'base-dir' }],
        protectedDirty: ['src/app.ts'],
        exclusions: [...after.exclusions],
      })
      expect(subjectMaterial(changed, changed.baselineRefs, [dirRun], [], lookAt(artifacts))).toMatch(/source link appeared or changed/)
    } finally {
      rmSync(project, { recursive: true, force: true })
      rmSync(artifacts, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
      rmSync(other, { recursive: true, force: true })
    }
  })

  it('keeps posix path comparison case-sensitive', () => {
    expect(subjectMaterial(
      subjectOf('/proj', 'delivery-1', { workspaceRoot: '/proj', cwd: '/proj', protectedDirty: ['Foo.ts'] }),
      [{ workspaceRoot: '/proj', scopeKey: 'k', artifactRef: 'base-1' }],
      [],
      [],
      {
        read: ref => ref === 'delivery-1' || ref === 'base-1'
          ? { root: '/proj', saved: [{ path: 'Foo.ts', sha256: 'aa' }], deleted: [], exclusions: [] }
          : undefined,
            live: () => ['foo.ts'],
        boundaries: () => [],
        body: () => new Uint8Array([1]),
      },
      'linux',
    )).toMatch(/live file foo\.ts/)
  })
})

describe('explicit ignored write scopes at baseline', () => {
  it('refuses a file or directory target inside node_modules and still ships a.ts when a pre-existing link sits outside the write scope', async () => {
    const ignored = workHarness()
    try {
      mkdirSync(join(ignored.project, 'node_modules', 'pkg'), { recursive: true })
      writeFileSync(join(ignored.project, 'node_modules', 'pkg', 'index.js'), 'dep')
      writeFileSync(join(ignored.project, 'a.ts'), 'before')
      const change = await ignored.service.createWorkChange({
        title: 'Deps', cwd: ignored.project, goal: 'edit', at: 1,
        requirements: [{ requirementRef: 'r1', text: 'builds', required: true }],
      })
      const fileInside = await ignored.service.reserveWorkRun({
        changeId: change.id, cwd: ignored.project, root: { workspaceRoot: ignored.project },
        writeScope: { kind: 'paths', paths: [{ path: join(ignored.project, 'node_modules', 'pkg', 'index.js'), type: 'file' }] }, at: 2,
      })
      if (!fileInside.ok) throw new Error(fileInside.message)
      await expect(ignored.service.captureWorkBaseline(fileInside.run.id)).rejects.toThrow(/default-ignored path\/file/)

      const dsFile = workHarness()
      try {
        writeFileSync(join(dsFile.project, '.DS_Store'), 'mac')
        mkdirSync(join(dsFile.project, 'src'))
        writeFileSync(join(dsFile.project, 'src', '.DS_Store'), 'mac-src')
        const dsChange = await dsFile.service.createWorkChange({
          title: 'Dots', cwd: dsFile.project, goal: 'skip', at: 1, maxConcurrentRuns: 2,
          requirements: [{ requirementRef: 'r1', text: 'builds', required: true }],
        })
        const dsRoot = await dsFile.service.reserveWorkRun({
          changeId: dsChange.id, cwd: dsFile.project, root: { workspaceRoot: dsFile.project },
          writeScope: { kind: 'paths', paths: [{ path: join(dsFile.project, '.DS_Store'), type: 'file' }] }, at: 2,
        })
        if (!dsRoot.ok) throw new Error(dsRoot.message)
        await expect(dsFile.service.captureWorkBaseline(dsRoot.run.id)).rejects.toThrow(/default-ignored path\/file/)
        const dsNested = await dsFile.service.reserveWorkRun({
          changeId: dsChange.id, cwd: dsFile.project, root: { workspaceRoot: dsFile.project },
          writeScope: { kind: 'paths', paths: [{ path: join(dsFile.project, 'src', '.DS_Store'), type: 'file' }] }, at: 3,
        })
        if (!dsNested.ok) throw new Error(dsNested.message)
        await expect(dsFile.service.captureWorkBaseline(dsNested.run.id)).rejects.toThrow(/default-ignored path\/file/)
      } finally {
        dsFile.cleanup()
      }

      const leafFile = workHarness()
      try {
        mkdirSync(join(leafFile.project, 'misc'))
        writeFileSync(join(leafFile.project, 'misc', 'node_modules'), 'not-a-dir')
        const leafChange = await leafFile.service.createWorkChange({
          title: 'Leaf', cwd: leafFile.project, goal: 'edit', at: 1,
          requirements: [{ requirementRef: 'r1', text: 'builds', required: true }],
        })
        const leaf = await leafFile.service.reserveWorkRun({
          changeId: leafChange.id, cwd: leafFile.project, root: { workspaceRoot: leafFile.project },
          writeScope: { kind: 'paths', paths: [{ path: join(leafFile.project, 'misc', 'node_modules'), type: 'file' }] }, at: 2,
        })
        if (!leaf.ok) throw new Error(leaf.message)
        expect(await leafFile.service.captureWorkBaseline(leaf.run.id)).toMatchObject({ applied: true })
      } finally {
        leafFile.cleanup()
      }
    } finally {
      ignored.cleanup()
    }

    const h = workHarness()
    const outside = tmp('dot-excl-pre-out-')
    try {
      mkdirSync(join(h.project, 'src'), { recursive: true })
      writeFileSync(join(h.project, 'a.ts'), 'before')
      writeFileSync(join(outside, 'lib.txt'), 'lib')
      symlinkSync(outside, join(h.project, 'src', 'vendor'), 'junction')
      const change = await h.service.createWorkChange({
        title: 'Ship', cwd: h.project, goal: 'edit a.ts', at: 1,
        requirements: [{ requirementRef: 'r1', text: 'builds', required: true }],
      })
      const reserved = await h.service.reserveWorkRun({
        changeId: change.id, cwd: h.project, root: { workspaceRoot: h.project },
        writeScope: { kind: 'paths', paths: [{ path: join(h.project, 'a.ts'), type: 'file' }] }, at: 2,
      })
      if (!reserved.ok) throw new Error(reserved.message)
      expect(await h.service.captureWorkBaseline(reserved.run.id)).toMatchObject({ applied: true })
      writeFileSync(join(h.project, 'a.ts'), 'after')
      const subject = await h.service.captureWorkSubject(change.id)
      expect(subject.changes).toEqual([expect.objectContaining({ path: 'a.ts', kind: 'modified', sha256: sha256(new TextEncoder().encode('after')) })])
      expect(subject.exclusions.some(item => item.path === 'src/vendor')).toBe(false)
      expect(subject.outOfScopePaths).toContain('src/vendor')
      expect(subject.exclusions.some(item => item.path === 'a.ts')).toBe(false)
      const look = lookAt(join(h.home, 'artifacts'))
      const current = h.store.work.change(change.id)!
      const runs = h.store.work.listRuns().filter(run => run.changeId === change.id)
      expect(subjectMaterial(subject, current.baselineRefs, runs, [], look)).toBeUndefined()
    } finally {
      h.cleanup()
      rmSync(outside, { recursive: true, force: true })
    }
  })
})
