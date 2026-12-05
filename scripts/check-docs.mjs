import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const errors = []

const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const forbiddenInPack = [
  /^\.agents(\/|$)/,
  /^docs\/(app\.js|index\.html|styles\.css|favicon\.svg)$/,
  /^docs\/images\/chibi-/,
]
for (const entry of pkg.files ?? []) {
  if (forbiddenInPack.some((re) => re.test(entry))) {
    errors.push(`package.json files must not include site/agent asset: ${entry}`)
  }
}

const appJs = readFileSync(resolve(root, 'docs/app.js'), 'utf8')
const postSlugs = new Set([...appJs.matchAll(/slug:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]))
const recBlockMatch = appJs.match(/const\s+RECORDINGS\s*=\s*\[([\s\S]*?)\n\]/)
if (recBlockMatch) {
  for (const m of recBlockMatch[1].matchAll(/post:\s*['"]([^'"]+)['"]/g)) {
    if (!postSlugs.has(m[1])) {
      errors.push(`docs/app.js RECORDINGS references unknown post slug: ${m[1]}`)
    }
  }
}
for (const m of appJs.matchAll(/date:\s*['"]([^'"]+)['"]/g)) {
  if (!/^\d{4}\.\d{2}\.\d{2}$/.test(m[1])) {
    errors.push(`docs/app.js date must use YYYY.MM.DD format, found: ${m[1]}`)
  }
}

const docFiles = [
  'README.md',
  'CONTRIBUTING.md',
  'docs/README.zh-CN.md',
  'docs/README.ja.md',
  'docs/reference.md',
  'docs/releasing.md',
  'docs/model-arena.md',
]
const linkRe = /\[[^\]]*\]\(([^)]+)\)/g
for (const rel of docFiles) {
  const full = resolve(root, rel)
  if (!existsSync(full)) {
    errors.push(`Missing expected doc file: ${rel}`)
    continue
  }
  const text = readFileSync(full, 'utf8')
  const stripped = text.replace(/```[\s\S]*?```/g, '')
  for (const m of stripped.matchAll(linkRe)) {
    const raw = m[1].trim().split(/\s+/)[0]
    if (/^(https?:|mailto:|#)/.test(raw)) continue
    const targetPath = raw.split('#')[0]
    if (!targetPath) continue
    const resolved = resolve(dirname(full), targetPath)
    if (!existsSync(resolved)) {
      errors.push(`${rel}: broken relative link -> ${raw}`)
    }
  }
}

if (errors.length > 0) {
  console.error('check-docs failed:\n' + errors.map((e) => `  - ${e}`).join('\n'))
  process.exit(1)
}
console.log(`check-docs OK (${docFiles.length} docs, ${postSlugs.size} blog posts verified)`)
