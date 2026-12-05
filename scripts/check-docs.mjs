import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATE_RE = /^\d{4}\.\d{2}\.\d{2}$/;
const ALLOWED_DOC_FILES = new Set([
  'docs/README.zh-CN.md',
  'docs/README.ja.md',
  'docs/reference.md',
  'docs/images/dot-arrival.png',
]);

const errors = [];

function stripCode(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let fence = null;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!fence) {
      const m = trimmed.match(/^(`{3,}|~{3,})/);
      if (m) {
        fence = m[1][0].repeat(m[1].length);
        out.push('');
        continue;
      }
      out.push(line.replace(/`+[^`]*`+/g, ''));
    } else {
      if (trimmed.startsWith(fence) && trimmed.slice(fence.length).trim() === '') {
        fence = null;
      }
      out.push('');
    }
  }
  return out.join('\n');
}

function extractTargets(md) {
  const cleaned = stripCode(md);
  const targets = [];
  // Nested image links: [![alt](img)](url)
  for (const m of cleaned.matchAll(/\[!\[[^\]]*\]\(([^)]+)\)\]\(([^)]+)\)/g)) {
    targets.push(m[1], m[2]);
  }
  // Regular markdown links/images: [text](target) or ![alt](target)
  const withoutNested = cleaned.replace(/\[!\[[^\]]*\]\([^)]+\)\]\([^)]+\)/g, '');
  for (const m of withoutNested.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    targets.push(m[1]);
  }
  // Reference-style link definitions: [id]: target
  for (const m of cleaned.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)) {
    targets.push(m[1]);
  }
  return targets;
}

function normalizeTarget(raw) {
  let t = raw.trim();
  if (t.startsWith('<') && t.endsWith('>')) t = t.slice(1, -1).trim();
  const spaceIdx = t.search(/\s/);
  if (spaceIdx !== -1) t = t.slice(0, spaceIdx);
  return t;
}

function checkLinks(relFile) {
  const absFile = join(ROOT, relFile);
  if (!existsSync(absFile)) {
    errors.push(`Missing doc file: ${relFile}`);
    return;
  }
  const content = readFileSync(absFile, 'utf8');
  for (const raw of extractTargets(content)) {
    const target = normalizeTarget(raw);
    if (!target || target.startsWith('#') || /^(?:https?:|mailto:|tel:|data:)/i.test(target)) continue;
    const pathPart = target.split('#')[0].split('?')[0];
    if (!pathPart) continue;
    let decoded;
    try {
      decoded = decodeURIComponent(pathPart);
    } catch {
      errors.push(`${relFile}: invalid URL encoding in link "${target}"`);
      continue;
    }
    const resolved = resolve(dirname(absFile), decoded);
    if (!existsSync(resolved)) {
      errors.push(`${relFile}: broken relative link "${target}"`);
    }
  }
}

// 1. Verify docs/content/catalog.jsonl <-> docs/posts/*.json & docs/recordings/*.json
const catalogPath = join(ROOT, 'docs/content/catalog.jsonl');
if (!existsSync(catalogPath)) {
  errors.push('Missing docs/content/catalog.jsonl');
} else {
  const catalogLines = readFileSync(catalogPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const catalogPosts = new Set();
  const catalogRecordings = new Set();

  for (let i = 0; i < catalogLines.length; i++) {
    let entry;
    try {
      entry = JSON.parse(catalogLines[i]);
    } catch (err) {
      errors.push(`docs/content/catalog.jsonl:${i + 1}: invalid JSON (${err.message})`);
      continue;
    }
    if (!entry || (entry.kind !== 'post' && entry.kind !== 'recording') || typeof entry.file !== 'string') {
      errors.push(`docs/content/catalog.jsonl:${i + 1}: expected {kind: "post"|"recording", file: string}`);
      continue;
    }
    const set = entry.kind === 'post' ? catalogPosts : catalogRecordings;
    if (set.has(entry.file)) {
      errors.push(`docs/content/catalog.jsonl:${i + 1}: duplicate entry "${entry.file}"`);
    }
    set.add(entry.file);
    const full = join(ROOT, 'docs', entry.file);
    if (!existsSync(full)) {
      errors.push(`docs/content/catalog.jsonl:${i + 1}: referenced file does not exist: docs/${entry.file}`);
    }
  }

  const postsDir = join(ROOT, 'docs/posts');
  const recordingsDir = join(ROOT, 'docs/recordings');
  const diskPosts = existsSync(postsDir)
    ? readdirSync(postsDir).filter((f) => f.endsWith('.json')).map((f) => `posts/${f}`)
    : [];
  const diskRecordings = existsSync(recordingsDir)
    ? readdirSync(recordingsDir).filter((f) => f.endsWith('.json')).map((f) => `recordings/${f}`)
    : [];

  for (const f of diskPosts) {
    if (!catalogPosts.has(f)) errors.push(`docs/${f}: not listed in docs/content/catalog.jsonl`);
  }
  for (const f of diskRecordings) {
    if (!catalogRecordings.has(f)) errors.push(`docs/${f}: not listed in docs/content/catalog.jsonl`);
  }

  const postSlugs = new Set();
  for (const f of diskPosts) {
    const abs = join(ROOT, 'docs', f);
    try {
      const data = JSON.parse(readFileSync(abs, 'utf8'));
      const expectedSlug = f.slice('posts/'.length, -'.json'.length);
      if (typeof data.slug !== 'string' || data.slug !== expectedSlug) {
        errors.push(`docs/${f}: slug "${data.slug}" does not match filename "${expectedSlug}"`);
      } else {
        postSlugs.add(data.slug);
      }
      if (typeof data.date !== 'string' || !DATE_RE.test(data.date)) {
        errors.push(`docs/${f}: invalid date "${data.date}" (expected YYYY.MM.DD)`);
      }
    } catch (err) {
      errors.push(`docs/${f}: invalid JSON (${err.message})`);
    }
  }

  const recordingIds = new Set();
  for (const f of diskRecordings) {
    const abs = join(ROOT, 'docs', f);
    try {
      const data = JSON.parse(readFileSync(abs, 'utf8'));
      if (typeof data.id !== 'string' || !data.id) {
        errors.push(`docs/${f}: missing recording id`);
      } else if (recordingIds.has(data.id)) {
        errors.push(`docs/${f}: duplicate recording id "${data.id}"`);
      } else {
        recordingIds.add(data.id);
      }
      if (typeof data.date !== 'string' || !DATE_RE.test(data.date)) {
        errors.push(`docs/${f}: invalid date "${data.date}" (expected YYYY.MM.DD)`);
      }
      if (typeof data.post !== 'string' || !postSlugs.has(data.post)) {
        errors.push(`docs/${f}: post "${data.post}" not found in docs/posts/*.json`);
      }
      if (typeof data.file !== 'string' || !data.file) {
        errors.push(`docs/${f}: missing recording media filename`);
      }
    } catch (err) {
      errors.push(`docs/${f}: invalid JSON (${err.message})`);
    }
  }

  if (postSlugs.size === 0) errors.push('docs/posts: expected at least one post JSON file');
  if (recordingIds.size === 0) errors.push('docs/recordings: expected at least one recording JSON file');
}

// 2. Verify package.json files whitelist for docs/ and .agents/
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const pkgFiles = Array.isArray(pkg.files) ? pkg.files : [];
for (const entry of pkgFiles) {
  const norm = String(entry).replace(/^\.\//, '').replace(/\/$/, '');
  if (norm === '.agents' || norm.startsWith('.agents/')) {
    errors.push(`package.json files must not include agent files: "${entry}"`);
  }
  if (norm === 'docs' || norm.startsWith('docs/')) {
    if (!ALLOWED_DOC_FILES.has(norm)) {
      errors.push(`package.json files contains disallowed docs entry: "${entry}"`);
    }
  }
}
for (const allowed of ALLOWED_DOC_FILES) {
  if (!existsSync(join(ROOT, allowed))) {
    errors.push(`Whitelisted doc asset missing on disk: ${allowed}`);
  }
}

// 3. Check relative links in key markdown docs
const docsToCheck = [
  'README.md',
  'CONTRIBUTING.md',
  'docs/README.zh-CN.md',
  'docs/README.ja.md',
  'docs/reference.md',
  'docs/releasing.md',
  '.agents/skills/ds-dot-blog/SKILL.md',
  '.agents/skills/dsh-web-acceptance/SKILL.md',
  '.agents/skills/dsh-web-acceptance/references/ds-dot-recipes.md',
];
const planDir = join(ROOT, 'plan');
if (existsSync(planDir)) {
  for (const name of readdirSync(planDir)) {
    if (name.endsWith('.md')) docsToCheck.push(`plan/${name}`);
  }
}
for (const rel of docsToCheck) {
  if (existsSync(join(ROOT, rel))) checkLinks(rel);
}

if (errors.length > 0) {
  console.error('check-docs failed:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}
console.log(`check-docs passed (${docsToCheck.length} markdown files, catalog + package.json whitelist verified).`);
