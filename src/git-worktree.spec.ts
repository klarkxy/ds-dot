import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sha256 } from './artifacts.ts'
import {
  TASK_BRANCH_PREFIX, TASK_WORKTREES_DIR, commitAll, commitDelivery, createTaskWorktree, GitWorktreeError, hasCommitsBeyond, listTaskWorktrees,
  mergeInto, removeCleanDeliveryWorktree, removeSettledTaskWorktree, removeTaskWorktree, runGit, sanitizeRemoteDisplay, taskWorktreeRoot, type GitRunner,
} from './git-worktree.ts'

let gitAvailable = true
try { execFileSync('git', ['--version'], { stdio: 'ignore' }) } catch { gitAvailable = false }

function makeRepo(): { repo: string; home: string; cleanup: () => void } {
  // git reports the long physical path; resolve 8.3 short names (Windows CI) up front.
  const repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'dot-wt-repo-')))
  const home = mkdtempSync(join(tmpdir(), 'dot-wt-home-'))
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'dot@spec.local'], { stdio: 'ignore' })
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'dot spec'], { stdio: 'ignore' })
  writeFileSync(join(repo, 'a.txt'), 'base')
  mkdirSync(join(repo, 'sub'))
  writeFileSync(join(repo, 'sub', 'b.txt'), 'sub')
  execFileSync('git', ['-C', repo, 'add', '-A'], { stdio: 'ignore' })
  execFileSync('git', ['-C', repo, 'commit', '-m', 'init'], { stdio: 'ignore' })
  return { repo, home, cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }) } }
}

describe.skipIf(!gitAvailable)('git worktrees (real git)', { timeout: 30_000 }, () => {
  it('proves ownership of a settled worktree through a directory alias', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const { branch, worktree, baseSha } = await createTaskWorktree({ dir: repo, homeDir: home })
      const alias = join(home, 'Worktree Alias')
      const type = process.platform === 'win32' ? 'junction' : 'dir'
      symlinkSync(realpathSync.native(worktree), alias, type)
      expect(taskWorktreeRoot(join(alias, 'sub'), home)).toBe(worktree)
      const input = { repoRoot: repo, homeDir: home, branch, commitSha: baseSha, mergedInto: 'main' }
      const other = join(home, branch.slice(TASK_BRANCH_PREFIX.length))
      mkdirSync(other)
      expect(await removeSettledTaskWorktree({ ...input, worktree: other }, runGit, () => true)).toBe(false)
      expect(await removeSettledTaskWorktree({ ...input, worktree: alias }, runGit, () => true)).toBe(true)
      expect(existsSync(worktree)).toBe(false)
    } finally { cleanup() }
  })

  it('checks for hidden files without buffering a large tracked-file listing', async () => {
    const { repo, cleanup } = makeRepo()
    try {
      const blob = await runGit(['rev-parse', 'HEAD:a.txt'], repo)
      const entries = Array.from({ length: 36_000 }, (_, index) =>
        `100644 ${blob}\t${'a'.repeat(230)}${index}\n`).join('')
      await runGit(['update-index', '--index-info'], repo, { input: Buffer.from(entries) })
      // Isolate the index probe from the unrelated checkout and removal operations.
      const git: GitRunner = async (args, cwd, opts) => {
        if (args[0] === 'ls-files') return runGit(args, cwd, opts)
        if (args[0] === 'branch') return 'task'
        if (args[0] === 'rev-parse') return 'commit'
        return ''
      }
      expect(await removeCleanDeliveryWorktree(repo, repo, 'task', 'commit', git)).toBe(true)
      await runGit(['update-index', '--assume-unchanged', 'sub/b.txt'], repo)
      expect(await removeCleanDeliveryWorktree(repo, repo, 'task', 'commit', git)).toBe(false)
    } finally { cleanup() }
  })

  it('creates a worktree from the repo root with a dot/task-* branch', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      expect(created.repoRoot.replace(/\\/g, '/')).toBe(repo.replace(/\\/g, '/'))
      expect(created.branch).toMatch(new RegExp(`^${TASK_BRANCH_PREFIX.replace('/', '\\/')}`))
      expect(created.cwd).toBe(created.worktree)
      expect(created.baseSha).toBe(await runGit(['rev-parse', 'HEAD'], repo))
      expect(existsSync(join(created.worktree, 'a.txt'))).toBe(true)
      expect(listTaskWorktrees(home)).toEqual([join(home, TASK_WORKTREES_DIR, created.branch.slice(TASK_BRANCH_PREFIX.length))])
      expect(await runGit(['branch', '--show-current'], created.worktree)).toBe(created.branch)
    } finally { cleanup() }
  })

  it('maps a subdirectory cwd into the worktree', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: join(repo, 'sub'), homeDir: home })
      expect(created.cwd).toBe(join(created.worktree, 'sub'))
      expect(existsSync(join(created.cwd, 'b.txt'))).toBe(true)
    } finally { cleanup() }
  })

  it('refuses a directory outside git and an unborn HEAD', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dot-wt-home-'))
    const plain = mkdtempSync(join(tmpdir(), 'dot-wt-plain-'))
    const unborn = mkdtempSync(join(tmpdir(), 'dot-wt-unborn-'))
    try {
      execFileSync('git', ['init'], { cwd: unborn, stdio: 'ignore' })
      await expect(createTaskWorktree({ dir: plain, homeDir: home })).rejects.toThrow(/git checkout/)
      await expect(createTaskWorktree({ dir: unborn, homeDir: home })).rejects.toThrow(/no HEAD/)
    } finally { rmSync(home, { recursive: true, force: true }); rmSync(plain, { recursive: true, force: true }); rmSync(unborn, { recursive: true, force: true }) }
  })

  it('commits work, merges it, and reports a clean result', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(created.worktree, 'made.txt'), 'made')
      const sha = await commitAll(created.worktree, 'task commit')
      expect(sha).toBeTruthy()
      expect(await hasCommitsBeyond(repo, created.baseSha, created.branch)).toBe(true)
      const merged = await mergeInto({ repoRoot: repo, branch: created.branch })
      expect(merged).toMatchObject({ ok: true, mergedInto: 'main' })
      expect(readFileSync(join(repo, 'made.txt'), 'utf-8')).toBe('made')
      await removeTaskWorktree({ repoRoot: repo, worktree: created.worktree, branch: created.branch, baseSha: created.baseSha })
      expect(existsSync(created.worktree)).toBe(false)
      // The merged branch delets cleanly with -d.
      expect(await runGit(['branch', '--list', created.branch], repo)).toBe('')
    } finally { cleanup() }
  })

  it('commitAll returns undefined when the tree is clean', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      expect(await commitAll(created.worktree, 'nothing')).toBeUndefined()
    } finally { cleanup() }
  })

  it('aborts a conflicting merge and reports the conflicting files', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(created.worktree, 'a.txt'), 'task side')
      await commitAll(created.worktree, 'task commit')
      writeFileSync(join(repo, 'a.txt'), 'checkout side')
      await runGit(['add', 'a.txt'], repo)
      await runGit(['commit', '-m', 'checkout side'], repo)
      const merged = await mergeInto({ repoRoot: repo, branch: created.branch })
      expect(merged.ok).toBe(false)
      expect(merged.conflicts).toEqual(['a.txt'])
      expect(readFileSync(join(repo, 'a.txt'), 'utf-8')).toBe('checkout side')
      expect(await runGit(['status', '--porcelain'], repo)).toBe('')
    } finally { cleanup() }
  })

  it('refuses a merge when delivered paths are dirty in the checkout', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(created.worktree, 'a.txt'), 'task side')
      await commitAll(created.worktree, 'task commit')
      writeFileSync(join(repo, 'a.txt'), 'unsaved edit')
      const merged = await mergeInto({ repoRoot: repo, branch: created.branch, deliveredPaths: ['a.txt'] })
      expect(merged.ok).toBe(false)
      expect(merged.message).toMatch(/uncommitted changes.*a\.txt/)
      expect(readFileSync(join(repo, 'a.txt'), 'utf-8')).toBe('unsaved edit')
    } finally { cleanup() }
  })

  it('refuses a merge over a dirty path with spaces or a rename', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(created.worktree, 'a.txt'), 'task side')
      await commitAll(created.worktree, 'task commit')
      execFileSync('git', ['-C', repo, 'mv', 'a.txt', 'a renamed.txt'], { stdio: 'ignore' })
      let merged = await mergeInto({ repoRoot: repo, branch: created.branch, deliveredPaths: ['a.txt'] })
      expect(merged.ok).toBe(false)
      expect(merged.message).toMatch(/uncommitted changes.*a\.txt/)
      merged = await mergeInto({ repoRoot: repo, branch: created.branch, deliveredPaths: ['a renamed.txt'] })
      expect(merged.ok).toBe(false)
      expect(merged.message).toMatch(/uncommitted changes.*a renamed\.txt/)
      execFileSync('git', ['-C', repo, 'reset', '--hard', 'HEAD'], { stdio: 'ignore' })
      writeFileSync(join(repo, 'new file.txt'), 'unsaved')
      merged = await mergeInto({ repoRoot: repo, branch: created.branch, deliveredPaths: ['new file.txt'] })
      expect(merged.ok).toBe(false)
      expect(merged.message).toMatch(/uncommitted changes.*new file\.txt/)
    } finally { cleanup() }
  })

  it('merges anyway when the dirty file is outside the delivery', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(created.worktree, 'made.txt'), 'made')
      await commitAll(created.worktree, 'task commit')
      writeFileSync(join(repo, 'unrelated.txt'), 'unsaved')
      const merged = await mergeInto({ repoRoot: repo, branch: created.branch, deliveredPaths: ['made.txt'] })
      expect(merged.ok).toBe(true)
    } finally { cleanup() }
  })

  it('removeTaskWorktree keeps a branch with commits, deletes one without', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const withWork = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(withWork.worktree, 'made.txt'), 'made')
      await commitAll(withWork.worktree, 'task commit')
      await removeTaskWorktree({ repoRoot: repo, worktree: withWork.worktree, branch: withWork.branch, baseSha: withWork.baseSha })
      expect(await runGit(['branch', '--list', withWork.branch], repo)).toBe(withWork.branch)

      const empty = await createTaskWorktree({ dir: repo, homeDir: home })
      await removeTaskWorktree({ repoRoot: repo, worktree: empty.worktree, branch: empty.branch, baseSha: empty.baseSha })
      expect(await runGit(['branch', '--list', empty.branch], repo)).toBe('')

      const forced = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(forced.worktree, 'made.txt'), 'made')
      await commitAll(forced.worktree, 'task commit')
      await removeTaskWorktree({ repoRoot: repo, worktree: forced.worktree, branch: forced.branch, force: true })
      expect(await runGit(['branch', '--list', forced.branch], repo)).toBe('')
    } finally { cleanup() }
  })

  it('commitDelivery commits exactly the delivery, even an ignored file', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      // A .gitignore that hides the delivered file: -f staging still commits it.
      writeFileSync(join(repo, '.gitignore'), 'made.log\n')
      await runGit(['add', '-A'], repo)
      await runGit(['commit', '-m', 'ignore log files'], repo)
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(created.worktree, 'made.log'), 'made')
      const files = [{ path: 'made.log', kind: 'added' as const, sha256: sha256(new TextEncoder().encode('made')) }]
      const committed = await commitDelivery({ worktree: created.worktree, files, message: 'deliver' })
      expect(committed).toMatchObject({ ok: true })
      expect(await runGit(['ls-tree', '-r', '--name-only', created.branch], repo)).toContain('made.log')
      // Nothing left to commit: a second call returns the same verified commit.
      expect(await commitDelivery({ worktree: created.worktree, files, message: 'deliver' })).toEqual(committed)
    } finally { cleanup() }
  })

  it('commits a delivery without staging dirt inside an initialized submodule', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const oid = await runGit(['rev-parse', 'HEAD'], repo)
      await runGit(['update-index', '--add', '--cacheinfo', `160000,${oid},module`], repo)
      await runGit(['commit', '-m', 'Track module'], repo)
      const { worktree } = await createTaskWorktree({ dir: repo, homeDir: home })
      await runGit(['clone', '--no-checkout', repo, 'module'], worktree)
      const module = join(worktree, 'module')
      await runGit(['checkout', '--detach', oid], module)
      writeFileSync(join(module, 'a.txt'), 'dirty')
      writeFileSync(join(module, 'output'), 'untracked')
      writeFileSync(join(worktree, 'a.txt'), 'delivery')
      await expect(commitDelivery({
        worktree, files: [{ path: 'a.txt', kind: 'modified' }], message: 'deliver',
      })).resolves.toMatchObject({ ok: true })
      expect(await runGit(['ls-tree', 'HEAD', 'module'], worktree)).toBe(`160000 commit ${oid}\tmodule`)
      expect(readFileSync(join(module, 'a.txt'), 'utf8')).toBe('dirty')
    } finally { cleanup() }
  })

  it('merges unrelated deliveries without syncing a lagging submodule, but gives a sync hint on overlap', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const old = await runGit(['rev-parse', 'HEAD'], repo)
      await runGit(['commit', '--allow-empty', '-m', 'New module revision'], repo)
      const current = await runGit(['rev-parse', 'HEAD'], repo)
      await runGit(['update-index', '--add', '--cacheinfo', `160000,${current},module`], repo)
      await runGit(['commit', '-m', 'Record the new revision'], repo)
      await runGit(['clone', '--no-checkout', repo, 'module'], repo)
      const module = join(repo, 'module')
      await runGit(['checkout', '--detach', old], module)
      await runGit(['config', 'submodule.recurse', 'true'], repo)
      const { worktree, branch } = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(worktree, 'a.txt'), 'delivery')
      await commitAll(worktree, 'deliver')
      await expect(mergeInto({ repoRoot: repo, branch, deliveredPaths: ['module'] })).resolves.toMatchObject({
        ok: false, message: expect.stringMatching(/sync.*module|module.*sync/i),
      })
      await expect(mergeInto({ repoRoot: repo, branch, deliveredPaths: ['a.txt'] })).resolves.toMatchObject({ ok: true })
      expect(await runGit(['rev-parse', 'HEAD'], module)).toBe(old)
    } finally { cleanup() }
  })

  it('refuses a staging mismatch before committing and restores the exact index', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const { worktree } = await createTaskWorktree({ dir: repo, homeDir: home })
      const head = await runGit(['rev-parse', 'HEAD'], worktree)
      const index = await runGit(['rev-parse', '--path-format=absolute', '--git-path', 'index'], worktree)
      writeFileSync(join(worktree, 'a.txt'), 'accepted')
      const git: GitRunner = async (args, cwd, options) => {
        if (args.includes('add') && args.includes('-f')) {
          const oid = await runGit(['hash-object', '-w', '--stdin'], cwd, { input: Buffer.from('different') })
          await runGit(['update-index', '--cacheinfo', `100644,${oid},a.txt`], cwd)
          return ''
        }
        return runGit(args, cwd, options)
      }
      await runGit(['status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=dirty'], worktree)
      const indexBefore = readFileSync(index)
      await expect(commitDelivery({ worktree, files: [{ path: 'a.txt', kind: 'modified' }], message: 'deliver' }, git))
        .resolves.toMatchObject({ ok: false, message: expect.stringContaining('differs from acceptance') })
      expect(await runGit(['rev-parse', 'HEAD'], worktree)).toBe(head)
      expect(readFileSync(index)).toEqual(indexBefore)
    } finally { cleanup() }
  })

  it('commitDelivery refuses edits, missing delivered files and anything extra', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      const files = [
        { path: 'made.txt', kind: 'added' as const, sha256: sha256(new TextEncoder().encode('made')) },
        { path: 'gone.txt', kind: 'deleted' as const },
      ]
      // The delivered file itself must match the acceptance bytes.
      writeFileSync(join(created.worktree, 'made.txt'), 'made')
      writeFileSync(join(created.worktree, 'stray.txt'), 'not delivered')
      let result = await commitDelivery({ worktree: created.worktree, files, message: 'deliver' })
      expect(result).toMatchObject({ ok: false })
      expect(result.ok ? '' : result.message).toMatch(/changed since acceptance.*stray\.txt/)
      rmSync(join(created.worktree, 'stray.txt'))
      // A restored deleted file refuses too.
      writeFileSync(join(created.worktree, 'gone.txt'), 'back')
      result = await commitDelivery({ worktree: created.worktree, files, message: 'deliver' })
      expect(result.ok ? '' : result.message).toMatch(/changed since acceptance.*gone\.txt/)
      rmSync(join(created.worktree, 'gone.txt'))
      writeFileSync(join(created.worktree, 'made.txt'), 'edited later')
      result = await commitDelivery({ worktree: created.worktree, files, message: 'deliver' })
      expect(result.ok ? '' : result.message).toMatch(/changed since acceptance.*made\.txt/)
      // Restoring the exact bytes unblocks the commit.
      writeFileSync(join(created.worktree, 'made.txt'), 'made')
      result = await commitDelivery({ worktree: created.worktree, files, message: 'deliver' })
      expect(result).toMatchObject({ ok: true })
    } finally { cleanup() }
  })

  it('commitDelivery handles [id] pathspecs and files inside new directories', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      mkdirSync(join(repo, 'app', 'i'), { recursive: true })
      writeFileSync(join(repo, 'app', 'i', 'page.tsx'), 'look-alike')
      await runGit(['add', '-A'], repo)
      await runGit(['commit', '-m', 'look-alike page'], repo)
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      mkdirSync(join(created.worktree, 'app', '[id]'), { recursive: true })
      writeFileSync(join(created.worktree, 'app', '[id]', 'page.tsx'), 'made')
      mkdirSync(join(created.worktree, 'newdir'), { recursive: true })
      writeFileSync(join(created.worktree, 'newdir', 'a.txt'), 'inside new dir')
      const files = [
        { path: 'app/[id]/page.tsx', kind: 'added' as const, sha256: sha256(new TextEncoder().encode('made')) },
        { path: 'newdir/a.txt', kind: 'added' as const, sha256: sha256(new TextEncoder().encode('inside new dir')) },
      ]
      const committed = await commitDelivery({ worktree: created.worktree, files, message: 'deliver' })
      expect(committed).toMatchObject({ ok: true })
      const names = await runGit(['show', '--name-only', '--format=', 'HEAD'], created.worktree)
      expect(names.split('\n').sort()).toEqual(['app/[id]/page.tsx', 'newdir/a.txt'])
      // The glob look-alike was not staged or modified by the delivery.
      expect(await runGit(['diff', 'HEAD', '--', 'app/i/page.tsx'], created.worktree)).toBe('')
    } finally { cleanup() }
  })

  it('commitDelivery accepts clean task commits within delivery and refuses unaccepted committed files or mismatched HEAD blobs', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      // Branch 1: run committed only the accepted file; tree is clean.
      const okWt = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(okWt.worktree, 'a.txt'), 'accepted')
      await commitAll(okWt.worktree, 'agent committed accepted change')
      const headBefore = await runGit(['rev-parse', 'HEAD'], okWt.worktree)
      const okFiles = [{ path: 'a.txt', kind: 'modified' as const, sha256: sha256(new TextEncoder().encode('accepted')) }]
      expect(await commitDelivery({ worktree: okWt.worktree, files: okFiles, baseSha: okWt.baseSha, branch: okWt.branch, message: 'deliver' })).toEqual({ ok: true, commitSha: headBefore })
      expect(await runGit(['rev-parse', 'HEAD'], okWt.worktree)).toBe(headBefore)
      expect(await mergeInto({ repoRoot: repo, branch: okWt.branch, deliveredPaths: ['a.txt'] })).toMatchObject({ ok: true })

      // Branch 2: run committed both accepted a.txt and unaccepted sub/b.txt; tree is clean.
      const badWt = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(badWt.worktree, 'a.txt'), 'accepted')
      writeFileSync(join(badWt.worktree, 'sub', 'b.txt'), 'unaccepted')
      await commitAll(badWt.worktree, 'agent committed extra file')
      const badHeadBefore = await runGit(['rev-parse', 'HEAD'], badWt.worktree)
      const refusedExtra = await commitDelivery({ worktree: badWt.worktree, files: okFiles, baseSha: badWt.baseSha, branch: badWt.branch, message: 'deliver' })
      expect(refusedExtra).toMatchObject({ ok: false })
      expect(refusedExtra.ok ? '' : refusedExtra.message).toMatch(/unexpected committed changes outside the delivery.*sub\/b\.txt/)
      expect(await runGit(['rev-parse', 'HEAD'], badWt.worktree)).toBe(badHeadBefore)

      // Branch 3: HEAD blob differs from accepted disk content while git status hides it (--assume-unchanged).
      const staleWt = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(staleWt.worktree, 'a.txt'), 'stale in head')
      await commitAll(staleWt.worktree, 'stale commit')
      await runGit(['update-index', '--assume-unchanged', 'a.txt'], staleWt.worktree)
      writeFileSync(join(staleWt.worktree, 'a.txt'), 'accepted')
      const refusedStale = await commitDelivery({ worktree: staleWt.worktree, files: okFiles, baseSha: staleWt.baseSha, branch: staleWt.branch, message: 'deliver' })
      expect(refusedStale).toMatchObject({ ok: false })
      expect(refusedStale.ok ? '' : refusedStale.message).toMatch(/committed content differs from acceptance/)

      // Branch 4: worktree switched away from the task branch.
      await runGit(['checkout', '--detach'], okWt.worktree)
      const refusedBranch = await commitDelivery({ worktree: okWt.worktree, files: okFiles, baseSha: okWt.baseSha, branch: okWt.branch, message: 'deliver' })
      expect(refusedBranch).toMatchObject({ ok: false })
      expect(refusedBranch.ok ? '' : refusedBranch.message).toMatch(/expected branch/)
    } finally { cleanup() }
  })

  it('mergeInto refuses while the checkout has an operation in progress', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(created.worktree, 'made.txt'), 'made')
      await commitAll(created.worktree, 'task commit')
      // Park the human's own conflicting merge in the checkout.
      writeFileSync(join(repo, 'a.txt'), 'other')
      await runGit(['checkout', '-b', 'other'], repo)
      await runGit(['add', 'a.txt'], repo)
      await runGit(['commit', '-m', 'other side'], repo)
      await runGit(['checkout', 'main'], repo)
      writeFileSync(join(repo, 'a.txt'), 'main side')
      await runGit(['add', 'a.txt'], repo)
      await runGit(['commit', '-m', 'main side'], repo)
      await runGit(['merge', 'other'], repo).catch(() => undefined)
      // The in-progress merge is the human's: dot's mergeInto refuses before touching it.
      const refused = await mergeInto({ repoRoot: repo, branch: created.branch })
      expect(refused.ok).toBe(false)
      expect(refused.message).toMatch(/merge in progress/)
      // Cleaning up the human merge restores mergeability.
      await runGit(['merge', '--abort'], repo)
      const merged = await mergeInto({ repoRoot: repo, branch: created.branch })
      expect(merged).toMatchObject({ ok: true, mergedInto: 'main' })
    } finally { cleanup() }
  })

  it('mergeInto refuses to overwrite an untracked or ignored file the delivery adds', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home })
      writeFileSync(join(created.worktree, 'new.txt'), 'from the task')
      await commitAll(created.worktree, 'task commit')
      // An untracked file on the delivered path is refused too (when the
      // delivered-paths dirty check also fires, its message lands first).
      writeFileSync(join(repo, 'new.txt'), 'human draft')
      let merged = await mergeInto({ repoRoot: repo, branch: created.branch, addedPaths: ['new.txt'] })
      expect(merged.ok).toBe(false)
      expect(merged.message).toMatch(/untracked files.*new\.txt/)
      rmSync(join(repo, 'new.txt'))
      // Same for a file ignored in the checkout.
      writeFileSync(join(repo, '.gitignore'), 'new.txt\n')
      await runGit(['add', '.gitignore'], repo)
      await runGit(['commit', '-m', 'ignore it'], repo)
      writeFileSync(join(repo, 'new.txt'), 'ignored draft')
      merged = await mergeInto({ repoRoot: repo, branch: created.branch, addedPaths: ['new.txt'] })
      expect(merged.ok).toBe(false)
      expect(merged.message).toMatch(/untracked files.*new\.txt/)
      // Once the path is clear the merge applies.
      rmSync(join(repo, 'new.txt'))
      merged = await mergeInto({ repoRoot: repo, branch: created.branch, addedPaths: ['new.txt'] })
      expect(merged).toMatchObject({ ok: true })
      expect(readFileSync(join(repo, 'new.txt'), 'utf-8')).toBe('from the task')
    } finally { cleanup() }
  })

  it('cuts the task branch from a local ref instead of HEAD', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      writeFileSync(join(repo, 'pr.txt'), 'on the pr branch')
      await runGit(['add', 'pr.txt'], repo)
      await runGit(['commit', '-m', 'pr head'], repo)
      const prSha = await runGit(['rev-parse', 'HEAD'], repo)
      await runGit(['branch', 'pr-branch', prSha], repo)
      // Put the checkout back on the earlier commit so HEAD ≠ base.
      await runGit(['reset', '--hard', 'HEAD~1'], repo)
      const created = await createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'pr-branch' } })
      expect(created.baseSha).toBe(prSha)
      expect(readFileSync(join(created.worktree, 'pr.txt'), 'utf-8')).toBe('on the pr branch')
      expect(await runGit(['branch', '--show-current'], created.worktree)).toBe(created.branch)
    } finally { cleanup() }
  })

  it('fetches a remote ref into a temp ref, cuts from it, and leaves no fetch residue or remote-tracking updates', async () => {
    const { repo, home, cleanup } = makeRepo()
    const upstream = makeRepo()
    try {
      const initialUpSha = (await runGit(['rev-parse', 'HEAD'], upstream.repo)).trim()
      execFileSync('git', ['-C', repo, 'remote', 'add', 'upstream', upstream.repo], { stdio: 'ignore' })
      execFileSync('git', ['-C', repo, 'fetch', '--no-write-fetch-head', 'upstream'], { stdio: 'ignore' })
      expect(await runGit(['rev-parse', 'refs/remotes/upstream/main'], repo)).toBe(initialUpSha)

      writeFileSync(join(upstream.repo, 'up.txt'), 'upstream head')
      execFileSync('git', ['-C', upstream.repo, 'add', 'up.txt'], { stdio: 'ignore' })
      execFileSync('git', ['-C', upstream.repo, 'commit', '-m', 'pr head'], { stdio: 'ignore' })
      const upSha = (await runGit(['rev-parse', 'HEAD'], upstream.repo)).trim()
      const created = await createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'main', remote: 'upstream' } })
      expect(created.baseSha).toBe(upSha)
      expect(readFileSync(join(created.worktree, 'up.txt'), 'utf-8')).toBe('upstream head')
      // The temp ref is gone, --no-write-fetch-head left no FETCH_HEAD, and --refmap= left refs/remotes/upstream/main untouched.
      expect(await runGit(['for-each-ref', 'refs/dot/base/'], repo)).toBe('')
      expect(existsSync(join(repo, '.git', 'FETCH_HEAD'))).toBe(false)
      expect(await runGit(['rev-parse', 'refs/remotes/upstream/main'], repo)).toBe(initialUpSha)
    } finally { cleanup(); upstream.cleanup() }
  })

  it('cleans up worktree and branch when mapped subdir is missing or not a directory in base_ref', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      // Branch without sub/ and branch where sub is a regular file.
      await runGit(['checkout', '-b', 'no-sub'], repo)
      await runGit(['rm', '-r', 'sub'], repo)
      await runGit(['commit', '-m', 'drop sub'], repo)
      await runGit(['checkout', '-b', 'file-sub'], repo)
      writeFileSync(join(repo, 'sub'), 'regular file')
      await runGit(['add', 'sub'], repo)
      await runGit(['commit', '-m', 'sub as file'], repo)
      await runGit(['checkout', 'main'], repo)

      for (const branchRef of ['no-sub', 'file-sub']) {
        await expect(createTaskWorktree({ dir: join(repo, 'sub'), homeDir: home, base: { ref: branchRef } })).rejects.toThrow(/does not exist as a directory/)
        expect(listTaskWorktrees(home)).toEqual([])
        expect(await runGit(['branch', '--list', `${TASK_BRANCH_PREFIX}*`], repo)).toBe('')
      }
    } finally { cleanup() }
  })

  it('removeTaskWorktree deletes an unmodified branch even when baseSha is unmerged into HEAD, and keeps one with commits', async () => {
    const { repo, home, cleanup } = makeRepo()
    try {
      await runGit(['checkout', '-b', 'pr-branch'], repo)
      writeFileSync(join(repo, 'pr.txt'), 'on pr branch')
      await runGit(['add', 'pr.txt'], repo)
      await runGit(['commit', '-m', 'pr commit'], repo)
      await runGit(['checkout', 'main'], repo)

      // Unmodified task branch cut from unmerged pr-branch: deleted cleanly on remove.
      const unmodified = await createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'pr-branch' } })
      await removeTaskWorktree({ repoRoot: repo, worktree: unmodified.worktree, branch: unmodified.branch, baseSha: unmodified.baseSha })
      expect(await runGit(['branch', '--list', unmodified.branch], repo)).toBe('')

      // Task branch with an additional commit: still kept when not forced.
      const committed = await createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'pr-branch' } })
      writeFileSync(join(committed.worktree, 'extra.txt'), 'task commit')
      await commitAll(committed.worktree, 'task commit')
      await removeTaskWorktree({ repoRoot: repo, worktree: committed.worktree, branch: committed.branch, baseSha: committed.baseSha })
      expect(await runGit(['branch', '--list', committed.branch], repo)).toBe(committed.branch)
    } finally { cleanup() }
  })
})

describe('createTaskWorktree base plumbing (fake git)', () => {
  const makeDir = (prefix: string) => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))

  it('records the fetch refspec and resolves then deletes the temp ref', async () => {
    const repo = makeDir('dot-wt-repo-')
    const home = makeDir('dot-wt-home-')
    const calls: string[][] = []
    const git: GitRunner = async (args) => {
      calls.push([...args])
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return repo
      if (args[0] === 'remote') return 'origin\nupstream'
      if (args[0] === 'rev-parse') return 'deadbeefcafe'
      return ''
    }
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'refs/pull/12/head', remote: 'upstream' } }, git)
      const fetch = calls.find(args => args[0] === 'fetch')
      const tempRef = /\+refs\/pull\/12\/head:(refs\/dot\/base\/[0-9a-f]+)/.exec(fetch?.join(' ') ?? '')?.[1]
      expect(tempRef).toBeTruthy()
      expect(fetch?.slice(0, 4)).toEqual(['fetch', '--no-tags', '--no-write-fetch-head', '--refmap='])
      expect(fetch).toContain('upstream')
      expect(calls.some(args => args[0] === 'rev-parse' && args.includes(`${tempRef}^{commit}`))).toBe(true)
      expect(calls.some(args => args[0] === 'update-ref' && args[1] === '-d' && args[2] === tempRef)).toBe(true)
      const added = calls.find(args => args[0] === 'worktree' && args[1] === 'add')
      expect(added?.at(-1)).toBe('deadbeefcafe')
      expect(created.baseSha).toBe('deadbeefcafe')
    } finally { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }) }
  })

  it('deletes the temp ref even when worktree add fails', async () => {
    const repo = makeDir('dot-wt-repo-')
    const home = makeDir('dot-wt-home-')
    const calls: string[][] = []
    const git: GitRunner = async (args) => {
      calls.push([...args])
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return repo
      if (args[0] === 'remote') return 'origin'
      if (args[0] === 'rev-parse') return 'abc1234'
      if (args[0] === 'worktree') throw new GitWorktreeError('worktree add exploded')
      return ''
    }
    try {
      await expect(createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'pr', remote: 'origin' } }, git)).rejects.toThrow(/exploded/)
      const tempRef = /\+pr:(refs\/dot\/base\/[0-9a-f]+)/.exec(calls.find(args => args[0] === 'fetch')?.join(' ') ?? '')?.[1]
      expect(calls.some(args => args[0] === 'update-ref' && args[1] === '-d' && args[2] === tempRef)).toBe(true)
    } finally { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }) }
  })

  it('resolves a local ref without fetching and refuses unsafe base values', async () => {
    const repo = makeDir('dot-wt-repo-')
    const home = makeDir('dot-wt-home-')
    const calls: string[][] = []
    const git: GitRunner = async (args) => {
      calls.push([...args])
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return repo
      if (args[0] === 'remote') return 'origin'
      if (args[0] === 'rev-parse') return 'beadfeed'
      return ''
    }
    try {
      const created = await createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'v1.2.3' } }, git)
      expect(created.baseSha).toBe('beadfeed')
      expect(calls.some(args => args[0] === 'rev-parse' && args.includes('v1.2.3^{commit}'))).toBe(true)
      expect(calls.some(args => args[0] === 'fetch')).toBe(false)
      for (const bad of ['', '  ', '--mirror', 'bad ref', 'bad\tref']) {
        await expect(createTaskWorktree({ dir: repo, homeDir: home, base: { ref: bad } }, git)).rejects.toThrow(/invalid base ref/)
      }
      // An https URL without inline credentials is allowed; credentials in URLs are rejected without echoing secrets.
      await expect(createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'pr', remote: 'not-a-remote' } }, git)).rejects.toThrow(/not a configured remote/)
      await expect(createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'pr', remote: 'ssh://git@x' } }, git)).rejects.toThrow(/not a configured remote/)
      for (const secretUrl of [
        'https://x-access-token:ghp_secret123@github.com/org/repo.git',
        'https://user@github.com/org/repo.git',
        'https://@github.com/org/repo.git',
      ]) {
        let message = ''
        try {
          await createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'pr', remote: secretUrl } }, git)
        } catch (err) {
          message = err instanceof Error ? err.message : String(err)
        }
        expect(message).toMatch(/must not contain credentials/)
        expect(message).not.toContain('ghp_secret123')
        expect(message).not.toContain('x-access-token')
      }
      expect(sanitizeRemoteDisplay('https://x-access-token:ghp_secret123@github.com/org/repo.git')).toBe('https://github.com/org/repo.git')
      calls.length = 0
      await createTaskWorktree({ dir: repo, homeDir: home, base: { ref: 'pr', remote: 'https://example.com/repo.git' } }, git)
      expect(calls.some(args => args[0] === 'fetch' && args.includes('https://example.com/repo.git'))).toBe(true)
    } finally { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }) }
  })
})

describe('taskWorktreeRoot', () => {
  it('maps a managed cwd to its worktree row and ignores others', () => {
    const home = join(tmpdir(), 'dot-wt-root-home')
    expect(taskWorktreeRoot(join(home, 'worktrees', 'abc123', 'sub', 'dir'), home)).toBe(join(home, 'worktrees', 'abc123'))
    expect(taskWorktreeRoot(join(home, 'worktrees', 'abc123'), home)).toBe(join(home, 'worktrees', 'abc123'))
    expect(taskWorktreeRoot(join(home, 'worktrees'), home)).toBeUndefined()
    expect(taskWorktreeRoot(join(home, 'other', 'abc123'), home)).toBeUndefined()
    expect(taskWorktreeRoot('C:\\somewhere\\else', home)).toBeUndefined()
  })

  it('folds case on win32 but stays case-sensitive elsewhere', () => {
    // The managed-row match must survive drive-letter and name casing on
    // Windows, and must NOT merge distinct rows on case-sensitive systems.
    expect(taskWorktreeRoot('c:\\Home\\Worktrees\\AbC\\sub', 'C:\\HOME', 'win32')).toBe('C:\\HOME\\worktrees\\abc')
    expect(taskWorktreeRoot('/home/x/worktrees/AbC/sub', '/home/x', 'linux')).toBe('/home/x/worktrees/AbC')
    expect(taskWorktreeRoot('/Home/x/worktrees/abc', '/home/x', 'linux')).toBeUndefined()
    expect(taskWorktreeRoot('/home/x/Worktrees/abc', '/home/x', 'linux')).toBeUndefined()
    expect(taskWorktreeRoot('/home/x/worktrees', '/home/x', 'linux')).toBeUndefined()
    expect(taskWorktreeRoot('/home/x/worktrees-other/abc', '/home/x', 'linux')).toBeUndefined()
  })
})
