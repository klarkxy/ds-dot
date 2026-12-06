import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const WRAP_SCRIPT = resolve(import.meta.dirname, '..', 'scripts/wrap-client.mjs')

describe('wrap-client script', () => {
  it('wraps lib/client.inner.cjs into lib/client.js, strips orphaned sourceMappingURL, and removes intermediate files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-dot-wrap-client-'))
    try {
      mkdirSync(join(dir, 'lib'), { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'ds-dot' }))
      writeFileSync(
        join(dir, 'lib/client.inner.cjs'),
        'module.exports = { ok: true };\n//# sourceMappingURL=client.inner.cjs.map\n',
      )
      writeFileSync(join(dir, 'lib/client.inner.cjs.map'), '{"version":3}')

      const result = spawnSync(process.execPath, [WRAP_SCRIPT, 'ds-dot'], { cwd: dir, encoding: 'utf8' })
      expect(result.status).toBe(0)

      const wrapped = readFileSync(join(dir, 'lib/client.js'), 'utf8')
      expect(wrapped).toContain('window.__ModuleLoader__.load')
      expect(wrapped).toContain('module.exports = { ok: true };')
      expect(wrapped).not.toContain('sourceMappingURL=client.inner')
      expect(existsSync(join(dir, 'lib/client.inner.cjs'))).toBe(false)
      expect(existsSync(join(dir, 'lib/client.inner.cjs.map'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
