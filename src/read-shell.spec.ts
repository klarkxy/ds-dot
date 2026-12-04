import { link, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createReadShell, readShellAvailability, readShellInput } from './read-shell.ts'

const input = (argv: readonly string[], cwd?: string) => ({ argv: JSON.stringify(argv), ...(cwd === undefined ? {} : { cwd }) })
const fixtures: string[] = []
async function fixture() {
  const path = await mkdtemp(join(tmpdir(), 'dot-shell-test-'))
  fixtures.push(path)
  return path
}
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(fixtures.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('read-shell allowlist', () => {
  it.each([
    ['rm', 'notes.txt'], ['git', 'checkout'], ['git', 'push'], ['curl', 'example.test'],
    ['gh', 'status'], ['npm', 'install'], ['ls', '.', '&'], ['rg', 'word', '.', '|', 'ls'],
    ['tsc', '--build'], ['git', 'diff', '--no-index', 'one', 'two', '--output=out'],
  ].map(argv => [argv]))('rejects commands or arguments outside its grammar: %j', (argv) => {
    expect(() => readShellInput(input(argv))).toThrow(/not allowed/)
  })

  it.each([['ls', '.env'], ['rg', 'x', 'private/credentials.json'], ['ls', 'key.pem'], ['rg', '-----BEGIN PRIVATE KEY-----']].map(argv => [argv]))('refuses credential-like inputs: %j', argv => {
    expect(() => readShellInput(input(argv))).toThrow(/credential/)
  })

  it('refuses external paths, unguarded repository history, and shell execution controls', () => {
    for (const path of ['/etc/passwd', '../outside', '.git/config']) {
      expect(() => readShellInput(input(['ls', path]))).toThrow()
    }
    for (const command of ['log', 'status', 'show', 'blame', 'diff']) {
      expect(() => readShellInput(input(['git', command]))).toThrow(/outside the guarded view/)
    }
    expect(() => readShellInput({ ...input(['ls']), background: true })).toThrow(/Supply only argv/)
    expect(readShellInput(input(['rg', 'TODO|FIXME'])).command.args).toContain('TODO|FIXME')
  })

  it('fails closed without an isolated Bubblewrap runner', async () => {
    const probe = vi.fn(() => false)
    for (const platform of ['darwin', 'win32'] as const) {
      expect(readShellAvailability(platform, probe)).toMatchObject({ available: false, reason: expect.stringMatching(/Linux/) })
    }
    expect(probe).not.toHaveBeenCalled()
    expect(readShellAvailability('linux', probe)).toMatchObject({ available: false, reason: expect.stringMatching(/Landlock/) })
    const invalid = createReadShell('/missing/bwrap')
    await expect(invalid.execute(input(['ls']), '/does-not-exist', [])).rejects.toThrow(/Bubblewrap/)
  })
})

describe.skipIf(process.platform !== 'linux')('read-shell process boundary', () => {
  it('requests an empty environment and a read-only private network namespace', async () => {
    const root = await fixture()
    const runtime = await fixture()
    const runner = join(runtime, 'runner')
    await writeFile(runner, '#!/bin/sh\n[ -z "${GH_TOKEN}${GITHUB_TOKEN}${OTHER_API_KEY}" ] || exit 11\nprintf "%s\\n" "$@"\n', { mode: 0o700 })
    vi.stubEnv('GH_TOKEN', 'fixture')
    vi.stubEnv('GITHUB_TOKEN', 'fixture')
    vi.stubEnv('OTHER_API_KEY', 'fixture')
    const output = await createReadShell(runner).execute(input(['ls']), root, [root])
    expect(output).toContain('--unshare-net\n')
    expect(output).toContain('--clearenv\n')
    expect(output).toContain('--remount-ro\n/\n')
    expect(output).toContain('[Exit code: 0]')
    const withoutRg = createReadShell(runner, { ls: '/usr/bin/ls', rg: '/missing/rg', git: '/usr/bin/git', tsc: process.execPath })
    await expect(withoutRg.execute(input(['rg', 'probe']), root, [root])).rejects.toThrow(/rg is unavailable: the trusted executable at \/missing\/rg/)
    await expect(withoutRg.execute(input(['ls']), root, [root])).resolves.toContain('[Exit code: 0]')
    vi.stubEnv('TMPDIR', root)
    await expect(createReadShell(runner).execute(input(['ls']), root, [root])).rejects.toThrow(/outside the workspace/)
    expect(await readdir(root)).toEqual([])
  })

  it('kills a command when the inspection deadline expires', async () => {
    const root = await fixture()
    const runtime = await fixture()
    const runner = join(runtime, 'runner')
    await writeFile(runner, '#!/bin/sh\ncase "$*" in *"/usr/bin/true") exit 0;; esac\nexec /bin/sleep 30\n', { mode: 0o700 })
    await expect(createReadShell(runner).execute(input(['ls']), root, [root])).rejects.toThrow(/timed out after 5 seconds/)
  }, 8_000)
})

const realShell = createReadShell(process.env.DOT_TEST_BWRAP)
describe.skipIf(!realShell.availability().available)('Bubblewrap inspection', () => {
  it('lists, searches and compares only guarded snapshot inputs', async () => {
    const root = await fixture()
    const outside = await fixture()
    await mkdir(join(root, '.git'))
    await Promise.all([
      writeFile(join(root, 'notes.txt'), 'probe safe\n'),
      writeFile(join(root, 'old.txt'), 'old\n'),
      writeFile(join(root, '.gitignore'), 'build.txt\n'),
      writeFile(join(root, 'build.txt'), 'probe ignored build output\n'),
      writeFile(join(root, '.env'), 'probe hidden\n'),
      writeFile(join(root, 'credentials.json'), 'probe credentials\n'),
      writeFile(join(root, '.git', 'config'), 'probe git metadata\n'),
      writeFile(join(outside, 'outside.txt'), 'probe outside\n'),
      symlink(outside, join(root, 'linked')),
    ])
    await link(join(outside, 'outside.txt'), join(root, 'linked-file'))
    const run = (argv: string[], cwd?: string) => realShell.execute(input(argv, cwd), root, [root])
    expect(await run(['ls'])).toBe('.gitignore\nbuild.txt\nnotes.txt\nold.txt\n\n[Exit code: 0]')
    if (realShell.supports('rg')) {
      expect(await run(['rg', 'probe'])).toBe('./notes.txt:1:probe safe\n\n[Exit code: 0]')
    } else {
      await expect(run(['rg', 'probe'])).rejects.toThrow(/rg is unavailable: the trusted executable at \/usr\/bin\/rg/)
    }
    expect(await run(['git', 'diff', '--no-index', 'old.txt', 'notes.txt'])).toContain('+probe safe')
    await expect(run(['ls'], outside)).rejects.toThrow(/outside Dorothy/)
    await expect(run(['ls'], join(root, '.git'))).rejects.toThrow(/resolved safely/)
    await expect(run(['ls', 'linked'])).rejects.toThrow(/unavailable/)
  })

  it('typechecks in the guarded view without emitting files', async () => {
    const root = await fixture()
    const outside = await fixture()
    const shared = join(outside, 'private.ts')
    await Promise.all([
      writeFile(join(root, 'tsconfig.json'), JSON.stringify({ include: ['*.ts'], compilerOptions: { incremental: true } })),
      writeFile(join(root, 'type.ts'), 'const item: string = 1\n'),
      writeFile(shared, 'export const item = 1\n'),
      writeFile(join(root, 'import.ts'), `import { item } from ${JSON.stringify(shared)}; console.log(item)\n`),
    ])
    const output = await realShell.execute(input(['tsc', '--noEmit']), root, [root])
    expect(output).toContain('TS2322')
    expect(output).toContain('TS2307')
    expect(output).not.toContain('Could not write file')
    expect(await readdir(root)).toHaveLength(3)
  })

  it('reports files missing from a composite project without writing build info', async () => {
    const root = await fixture()
    await Promise.all([
      writeFile(join(root, 'tsconfig.json'), JSON.stringify({ files: ['entry.ts'], compilerOptions: { composite: true } })),
      writeFile(join(root, 'entry.ts'), "import './unlisted'\n"),
      writeFile(join(root, 'unlisted.ts'), 'export {}\n'),
    ])
    const output = await realShell.execute(input(['tsc', '--noEmit']), root, [root])
    expect(output).toContain('TS6307')
    expect(output).not.toContain('Could not write file')
    expect(await readdir(root)).toHaveLength(3)
  })
})
