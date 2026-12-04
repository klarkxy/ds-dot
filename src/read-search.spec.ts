import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { lstat, open, opendir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CREDENTIAL_READ_REFUSAL, OUTSIDE_READ_REFUSAL } from './read-guard.ts'
import { readSearch } from './read-search.ts'

vi.mock('node:fs/promises', { spy: true })
const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

let sandbox: string
let home: string
let workspace: string
let outside: string
let roots: string[]

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'dot-read-search-'))
  home = join(sandbox, 'home')
  workspace = join(sandbox, 'workspace')
  outside = join(sandbox, 'outside')
  roots = [home, workspace]
  for (const dir of [...roots, outside]) mkdirSync(dir)
  mkdirSync(join(workspace, 'src'))
  mkdirSync(join(workspace, '.ssh'))
  writeFileSync(join(home, 'home.txt'), 'public fixture\n')
  writeFileSync(join(workspace, 'src', 'public.txt'), 'first\npublic fixture\n')
  for (const name of ['.env', 'credentials.json', '.ssh/id_rsa']) writeFileSync(join(workspace, name), 'public fixture but credential-like filename\n')
  writeFileSync(join(outside, 'elsewhere.txt'), 'public fixture outside readable roots\n')
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(sandbox, { recursive: true, force: true })
})

describe('Dorothy read-only search', () => {
  it('lists safe files without naming hidden or ordinary credential files in a broad glob', async () => {
    const result = await readSearch('glob', { path: workspace, pattern: '**/*' }, home, roots)
    expect(result).toBe(JSON.stringify(join(workspace, 'src', 'public.txt')))
  })

  it('matches safe files in hidden directories without surfacing hidden credentials', async () => {
    const workflows = join(workspace, '.github', 'workflows')
    mkdirSync(workflows, { recursive: true })
    const config = join(workflows, 'ci.yml')
    writeFileSync(config, 'public workflow fixture\n')
    writeFileSync(join(workflows, '.env'), 'excluded fixture\n')
    await expect(readSearch('glob', { path: workspace, pattern: '**/*.yml' }, home, roots)).resolves.toBe(JSON.stringify(config))
    const broad = await readSearch('glob', { path: workspace, pattern: '**/*' }, home, roots)
    expect(broad).toContain(JSON.stringify(config))
    expect(broad).not.toContain('.env')
    await expect(readSearch('grep', { path: workspace, pattern: 'fixture', include: '**/*.yml' }, home, roots)).resolves.toBe(
      `${JSON.stringify(config)}:1: public workflow fixture`,
    )
  })

  it('uses a leading ! to negate a glob character class', async () => {
    for (const name of ['notes.md', '7notes.md', '!notes.md']) writeFileSync(join(workspace, name), 'public note\n')
    const pattern = '[!0-9]*.md'
    const files = await readSearch('glob', { path: workspace, pattern }, home, roots)
    const matches = await readSearch('grep', { path: workspace, pattern: 'note', include: pattern }, home, roots)
    for (const result of [files, matches]) {
      expect(result).toContain(JSON.stringify(join(workspace, 'notes.md')))
      expect(result).toContain(JSON.stringify(join(workspace, '!notes.md')))
      expect(result).not.toContain('7notes.md')
    }
  })

  it('treats brace ranges as literal alternatives, not ranges or character classes', async () => {
    for (const name of ['chapter-1.md', 'chapter-2.md', 'chapter-12.md', 'chapter-1..12.md', 'chapter-{1..12}.md', 'chapter-1[.][.]12.md']) {
      writeFileSync(join(workspace, name), 'public chapter\n')
    }
    const literal = JSON.stringify(join(workspace, 'chapter-1..12.md'))
    const range = 'chapter-{1..12}.md'
    await expect(readSearch('glob', { path: workspace, pattern: range }, home, roots)).resolves.toBe(literal)
    await expect(readSearch('grep', { path: workspace, pattern: 'chapter', include: range }, home, roots)).resolves.toBe(`${literal}:1: public chapter`)
    const mixed = await readSearch('glob', { path: workspace, pattern: 'chapter-{1..12,12}.md' }, home, roots)
    expect(mixed.split('\n').sort()).toEqual([literal, JSON.stringify(join(workspace, 'chapter-12.md'))].sort())
  })

  it('matches literal parentheses in an exact path or a glob with wildcards', async () => {
    for (const folder of ['(marketing)', 'marketing', '@(marketing)']) {
      const dir = join(workspace, 'app', folder)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'page.tsx'), 'public page\n')
    }
    const literal = JSON.stringify(join(workspace, 'app', '(marketing)', 'page.tsx'))
    for (const pattern of ['app/(marketing)/page.tsx', 'app/(marketing)/*.tsx']) {
      await expect(readSearch('glob', { path: workspace, pattern }, home, roots)).resolves.toBe(literal)
      await expect(readSearch('grep', { path: workspace, pattern: 'page', include: pattern }, home, roots)).resolves.toBe(`${literal}:1: public page`)
    }
    await expect(readSearch('glob', { path: workspace, pattern: 'app/@(marketing)/page.tsx' }, home, roots)).resolves.toBe(
      JSON.stringify(join(workspace, 'app', '@(marketing)', 'page.tsx')),
    )
  })

  it('treats pipes as literal glob characters, not alternation that escapes a directory prefix', async () => {
    const docs = join(workspace, 'docs')
    mkdirSync(docs)
    writeFileSync(join(workspace, 'notes (final).md'), 'public note\n')
    writeFileSync(join(docs, '(final).md'), 'public note\n')
    const literal = join(docs, '(draft|almost-final).md')
    const hasLiteral = process.platform !== 'win32'
    if (hasLiteral) writeFileSync(literal, 'public note\n')
    const pattern = 'docs/(draft|*final).md'
    await expect(readSearch('glob', { path: workspace, pattern }, home, roots)).resolves.toBe(hasLiteral ? JSON.stringify(literal) : 'No matches.')
    await expect(readSearch('grep', { path: workspace, pattern: 'note', include: pattern }, home, roots)).resolves.toBe(
      hasLiteral ? `${JSON.stringify(literal)}:1: public note` : 'No matches.',
    )
  })

  it('searches all safe files when grep.include is omitted without reading credential paths', async () => {
    const result = await readSearch('grep', { path: workspace, pattern: 'public f[i]xture' }, home, roots)
    expect(result).toBe(`${JSON.stringify(join(workspace, 'src', 'public.txt'))}:2: public fixture`)
  })

  it('does not read a descriptor whose identity no longer matches the guarded path after open', async () => {
    const candidate = join(workspace, 'src', 'public.txt')
    const replacement = join(outside, 'elsewhere.txt')
    const handle = await fs.open(replacement)
    const read = vi.spyOn(handle, 'read')
    const originalLstat = vi.mocked(lstat)
    originalLstat.mockImplementationOnce(fs.lstat).mockImplementationOnce(() => fs.lstat(replacement))
    vi.mocked(open).mockResolvedValueOnce(handle)
    await expect(readSearch('grep', { path: workspace, pattern: 'fixture' }, home, roots)).resolves.toBe('No matches.')
    expect(lstat).toHaveBeenCalledWith(await fs.realpath(candidate))
    expect(read).not.toHaveBeenCalled()
  })

  it('uses Dorothy home by default and accepts a relative path and an include glob', async () => {
    await expect(readSearch('glob', { pattern: '{home,other}.txt' }, home, roots)).resolves.toBe(JSON.stringify(join(home, 'home.txt')))
    await expect(readSearch('grep', { path: 'src', pattern: 'fixture', include: '*.txt' }, workspace, roots)).resolves.toContain('public fixture')
    await expect(readSearch('grep', { path: workspace, pattern: 'fixture', include: '*.md' }, home, roots)).resolves.toBe('No matches.')
    await expect(readSearch('grep', { path: workspace, pattern: '\\.env' }, home, roots)).resolves.toBe('No matches.')
  })

  it('normalizes leading ./ in glob.pattern and grep.include before matching and guarding', async () => {
    const file = JSON.stringify(join(workspace, 'src', 'public.txt'))
    await expect(readSearch('glob', { path: workspace, pattern: './*.txt' }, home, roots)).resolves.toBe(file)
    await expect(readSearch('grep', { path: workspace, pattern: 'fixture', include: '././*.txt' }, home, roots)).resolves.toBe(`${file}:2: public fixture`)
    await expect(readSearch('glob', { path: workspace, pattern: '././.env' }, home, roots)).rejects.toThrow(CREDENTIAL_READ_REFUSAL)
    await expect(readSearch('grep', { path: workspace, pattern: 'fixture', include: './../*.txt' }, home, roots)).rejects.toThrow(OUTSIDE_READ_REFUSAL)
  })

  it.each(['glob', 'grep'] as const)('rejects unsafe paths and cwd overrides for %s', async tool => {
    const search = (extra: Record<string, unknown>) => readSearch(tool, { pattern: 'fixture', ...extra }, home, roots)
    for (const path of [outside, '../workspace', 'C:\\other', '\\other']) {
      await expect(search({ path })).rejects.toThrow(OUTSIDE_READ_REFUSAL)
    }
    for (const name of ['.env', 'credentials.json', '.ssh']) {
      await expect(search({ path: join(workspace, name) })).rejects.toThrow(CREDENTIAL_READ_REFUSAL)
    }
    await expect(search({ cwd: outside })).rejects.toThrow(/overrides/)
    await expect(search({ path: 3 })).rejects.toThrow(/path must/)
  })

  it.each(['glob', 'grep'] as const)('rejects absolute, parent and credential globs for %s', async tool => {
    const search = (filter: string) => readSearch(tool, tool === 'glob' ? { pattern: filter } : { pattern: 'fixture', include: filter }, home, roots)
    for (const filter of ['/other/*.md', 'C:\\other\\*.md', '\\other\\*.md', '~/other/*.md', '../*.md', 'a\\..\\*.md']) {
      await expect(search(filter)).rejects.toThrow(OUTSIDE_READ_REFUSAL)
    }
    for (const filter of ['**/.env', '**/credentials.json', '**/.ssh/*']) {
      await expect(search(filter)).rejects.toThrow(CREDENTIAL_READ_REFUSAL)
    }
  })

  it.skipIf(process.platform === 'win32')('does not follow credential aliases or directory links outside the roots', async () => {
    symlinkSync(join(workspace, '.env'), join(workspace, 'alias.txt'))
    symlinkSync(outside, join(workspace, 'linked-dir'))
    await expect(readSearch('grep', { path: join(workspace, 'alias.txt'), pattern: 'fixture' }, home, roots)).rejects.toThrow(CREDENTIAL_READ_REFUSAL)
    await expect(readSearch('glob', { path: join(workspace, 'linked-dir'), pattern: '**/*' }, home, roots)).rejects.toThrow(OUTSIDE_READ_REFUSAL)
    await expect(readSearch('grep', { path: workspace, pattern: 'fixture' }, home, roots)).resolves.toBe(`${JSON.stringify(join(workspace, 'src', 'public.txt'))}:2: public fixture`)
  })

  it('caps output by bytes and result count, with an inline truncation notice', async () => {
    for (let i = 0; i < 120; i++) writeFileSync(join(home, `note-${i}.txt`), `match ${'界'.repeat(600)}\n`)
    for (const tool of ['glob', 'grep'] as const) {
      const result = await readSearch(tool, { pattern: tool === 'glob' ? '*.txt' : 'match' }, home, roots)
      expect(result).toContain('Search limited')
      expect(result.split('\n').length).toBeLessThanOrEqual(101)
      expect(Buffer.byteLength(result)).toBeLessThanOrEqual(16 * 1024)
    }
  })

  it('keeps searchable siblings and marks results incomplete when a subdirectory is unreadable', async () => {
    const denied = join(workspace, 'denied')
    mkdirSync(denied)
    writeFileSync(join(denied, 'unreadable.txt'), 'fixture\n')
    const dir = vi.mocked(opendir).mockImplementation((path, options) => {
      if (path === denied) return Promise.reject(Object.assign(new Error('Permission denied'), { code: 'EACCES' }))
      return fs.opendir(path, options)
    })
    try {
      for (const tool of ['glob', 'grep'] as const) {
        const result = await readSearch(tool, { path: workspace, pattern: tool === 'glob' ? '**/*.txt' : 'fixture' }, home, roots)
        expect(result).toContain('public.txt')
        expect(result).not.toContain('unreadable.txt')
        expect(result).toContain('Search limited')
      }
      await expect(readSearch('glob', { path: denied, pattern: '*' }, home, roots)).rejects.toThrow('Permission denied')
    } finally {
      dir.mockReset()
    }
  })

  it('rejects invalid regexes and caller cancellation without returning partial data', async () => {
    await expect(readSearch('grep', { pattern: '(' }, home, roots)).rejects.toThrow('Invalid search pattern')
    await expect(readSearch('glob', { pattern: '*' }, home, roots, AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
  })
})
