import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

type CatalogEntry = { readonly kind: 'post' | 'recording'; readonly file: string }
type PostEntry = {
  readonly slug: string
  readonly pinned?: boolean
  readonly date: string
  readonly imageAlt: Record<string, unknown>
  readonly caption: Record<string, unknown>
  readonly title: Record<string, unknown>
  readonly excerpt: Record<string, unknown>
  readonly paragraphs: Record<string, unknown>
}
type RecordingEntry = {
  readonly id: string
  readonly post: string
  readonly date: string
  readonly title: Record<string, unknown>
  readonly desc: Record<string, unknown>
}

const docsRoot = fileURLToPath(new URL('../docs', import.meta.url))

function readCatalog(): CatalogEntry[] {
  return readFileSync(join(docsRoot, 'content/catalog.jsonl'), 'utf8')
    .split(/\r?\n/)
    .filter(line => line.trim())
    .map(line => JSON.parse(line) as CatalogEntry)
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(join(docsRoot, file), 'utf8')) as T
}

function expectTrilingual(value: Record<string, unknown>, label: string): void {
  for (const lang of ['zh', 'en', 'ja']) {
    expect(typeof value[lang], `${label}.${lang}`).toBe('string')
    expect(String(value[lang]).trim().length, `${label}.${lang}`).toBeGreaterThan(0)
  }
}

function expectNonIncreasingDates(rows: readonly { readonly date: string }[], label: string): void {
  for (let index = 1; index < rows.length; index += 1) {
    expect(rows[index - 1]!.date >= rows[index]!.date, `${label} order at ${index}`).toBe(true)
  }
}

describe('blog content catalog', () => {
  it('loads every entry with unique names, trilingual content, and valid links', () => {
    const catalog = readCatalog()
    expect(readFileSync(join(docsRoot, '../.gitattributes'), 'utf8').trim().split(/\r?\n/)).toContain('docs/content/catalog.jsonl merge=union')
    expect(catalog.length).toBeGreaterThan(0)
    expect(new Set(catalog.map(row => row.file)).size).toBe(catalog.length)

    const posts: PostEntry[] = []
    const recordings: RecordingEntry[] = []
    for (const row of catalog) {
      expect(row.kind === 'post' || row.kind === 'recording').toBe(true)
      expect(row.file.startsWith(row.kind === 'post' ? 'posts/' : 'recordings/')).toBe(true)
      expect(existsSync(join(docsRoot, row.file)), row.file).toBe(true)
      if (row.kind === 'post') posts.push(readJson<PostEntry>(row.file))
      else recordings.push(readJson<RecordingEntry>(row.file))
    }

    expect(new Set(posts.map(row => row.slug)).size).toBe(posts.length)
    expect(new Set(recordings.map(row => row.id)).size).toBe(recordings.length)
    expect(posts[0]).toMatchObject({ slug: 'welcome', pinned: true })

    const slugs = new Set(posts.map(row => row.slug))
    for (const post of posts) {
      expect(existsSync(join(docsRoot, `posts/${post.slug}.json`)), `post ${post.slug} file name`).toBe(true)
      expectTrilingual(post.imageAlt, `post ${post.slug} imageAlt`)
      expectTrilingual(post.caption, `post ${post.slug} caption`)
      expectTrilingual(post.title, `post ${post.slug} title`)
      expectTrilingual(post.excerpt, `post ${post.slug} excerpt`)
      for (const lang of ['zh', 'en', 'ja']) {
        const paragraphs = post.paragraphs[lang]
        expect(Array.isArray(paragraphs), `post ${post.slug} paragraphs.${lang}`).toBe(true)
        expect((paragraphs as unknown[]).length).toBeGreaterThan(0)
      }
    }
    for (const recording of recordings) {
      expect(existsSync(join(docsRoot, `recordings/${recording.id}.json`)), `recording ${recording.id} file name`).toBe(true)
      expectTrilingual(recording.title, `recording ${recording.id} title`)
      expectTrilingual(recording.desc, `recording ${recording.id} desc`)
      expect(slugs.has(recording.post), `recording ${recording.id} post link`).toBe(true)
    }

    expectNonIncreasingDates(posts.filter(post => post.pinned !== true), 'posts')
  })

  it('uses union merge so independent catalog additions at the same position do not conflict', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsdot-catalog-union-'))
    const git = (args: readonly string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const commit = (message: string): void => {
      git(['-c', 'user.name=Blog Test', '-c', 'user.email=blog-test@example.com', 'commit', '-q', '-m', message])
    }
    const writeCatalog = (lines: readonly string[]): void => {
      writeFileSync(join(dir, 'catalog.jsonl'), `${lines.join('\n')}\n`, 'utf8')
    }
    const base = '{"kind":"post","file":"posts/base.json"}'
    const tail = '{"kind":"post","file":"posts/tail.json"}'
    const left = '{"kind":"post","file":"posts/left.json"}'
    const right = '{"kind":"post","file":"posts/right.json"}'
    try {
      git(['init', '-q', '-b', 'main'])
      writeFileSync(join(dir, '.gitattributes'), 'catalog.jsonl merge=union\n', 'utf8')
      writeCatalog([base, tail])
      git(['add', '.gitattributes', 'catalog.jsonl'])
      commit('base')

      git(['checkout', '-q', '-b', 'left'])
      writeCatalog([base, left, tail])
      git(['add', 'catalog.jsonl'])
      commit('left addition')

      git(['checkout', '-q', 'main'])
      git(['checkout', '-q', '-b', 'right'])
      writeCatalog([base, right, tail])
      git(['add', 'catalog.jsonl'])
      commit('right addition')

      git(['checkout', '-q', 'left'])
      git(['-c', 'user.name=Blog Test', '-c', 'user.email=blog-test@example.com', 'merge', '--no-edit', 'right'])
      const merged = readFileSync(join(dir, 'catalog.jsonl'), 'utf8')
      expect(merged).toContain(left)
      expect(merged).toContain(right)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
