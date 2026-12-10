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

import { wrapClientBundle } from '../scripts/wrap-client-core.mjs'

describe('wrapClientBundle multi-chunk transform', () => {
  // Synthetic graph: entry -> (static) shared-eager; entry dyn-> a, b;
  // a -> (static) dep-lazy; b -> (static) dep-lazy; dep-lazy -> (static) shared-eager.
  const pkg = 'ds-dot'
  const make = () => wrapClientBundle({
    pkg,
    entry: {
      spec: './client.inner.cjs',
      body: [
        'var shared = require("./client.shared-eager.cjs");',
        'var lazyA = Promise.resolve().then(() => require("./client.a.cjs"));',
        'var lazyB = Promise.resolve().then(() => require("./client.b.cjs"));',
        'module.exports = { shared: shared.value, lazyA: lazyA, lazyB: lazyB };',
      ].join('\n'),
    },
    chunks: [
      { spec: './client.shared-eager.cjs', body: 'module.exports = { value: "eager" };' },
      { spec: './client.a.cjs', body: 'var dep = require("./client.dep-lazy.cjs"); module.exports = { a: dep.mark };' },
      { spec: './client.b.cjs', body: 'var dep = require("./client.dep-lazy.cjs"); module.exports = { b: dep.mark };' },
      { spec: './client.dep-lazy.cjs', body: 'var eager = require("./client.shared-eager.cjs"); module.exports = { mark: { eager: eager.value } };' },
    ],
  })

  it('emits client.js plus one file per lazy root with host-conformant names', () => {
    const { files } = make()
    expect(Object.keys(files).sort()).toEqual(['client.a.js', 'client.b.js', 'client.js'])
    for (const name of Object.keys(files)) { if (name !== 'client.js') expect(name).toMatch(/^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/); }
    expect(files['client.js']).toContain('define("./client.shared-eager.cjs"')
    expect(files['client.js']).not.toContain('define("./client.a.cjs"')
    expect(files['client.a.js']).toContain('chunk: "client.a.js"')
    expect(files['client.a.js']).toContain('define("./client.dep-lazy.cjs"')
    // shared lazy dep embedded in both lazy files
    expect(files['client.b.js']).toContain('define("./client.dep-lazy.cjs"')
    // dynamic imports rewritten to require.async of the served .js name
    expect(files['client.js']).toContain('require.async("./client.a.js")')
    expect(files['client.js']).not.toContain('client.a.cjs")')
  })

  it('runs end to end in a simulated host: eager deps work, lazy chunks materialize once', async () => {
    const { files } = make()
    type Reg = { id: string; chunk?: string; factory: (req: (spec: string) => unknown) => unknown; materialized?: unknown }
    const registered: Reg[] = []
    const exportsByOwner = new Map()
    const jsdomWindow = {
      __ModuleLoader__: {
        load(reg: Reg) { registered.push(reg) },
      },
    }
    const runFile = (text: string) => {
      const fn = new Function('window', text)
      fn(jsdomWindow)
    }
    const dshRequire = (spec: string): unknown => {
      if (spec === pkg) {
        if (!exportsByOwner.has(pkg)) throw new Error('owner not materialized yet')
        return exportsByOwner.get(pkg)
      }
      throw new Error('unknown sync require ' + spec)
    }
    const materialize = (reg: Reg) => {
      if (reg.materialized) return reg.materialized
      const result = reg.factory(dshRequire)
      reg.materialized = result
      return result
    }
    const dshRequireAsync = async (spec: string) => {
      const file = spec.slice('./'.length)
      if (!files[file]) throw new Error('host 404 for ' + spec)
      runFile(files[file])
      const reg = registered.find(r => r.chunk === file)
      return materialize(reg!)
    }
    Object.assign(dshRequire, { async: dshRequireAsync })
    // load main entry
    runFile(files['client.js'])
    const entryReg = registered.find(r => r.id === pkg && !r.chunk)
    const entryExports = materialize(entryReg!) as { shared: string; lazyA: Promise<{ a: { eager: string } }>; lazyB: Promise<{ b: { eager: string } }>; __dsDotChunks?: unknown }
    exportsByOwner.set(pkg, entryExports)
    expect(entryExports.shared).toBe('eager')
    expect(entryExports.__dsDotChunks).toBeTruthy()
    expect(Object.keys(entryExports)).not.toContain('__dsDotChunks')

    const [a, b] = await Promise.all([entryExports.lazyA, entryExports.lazyB])
    expect(a).toEqual({ a: { eager: 'eager' } })
    expect(b).toEqual({ b: { eager: 'eager' } })
    // the shared lazy dep materialized once: both roots got the same object identity
    expect(a.a).toBe(b.b)
  })

  it('fails loudly on an unknown chunk reference form', () => {
    expect(() => wrapClientBundle({
      pkg,
      entry: { spec: './client.inner.cjs', body: 'module.exports = 1' },
      chunks: [{ spec: './client.a.cjs', body: 'const x = require( "./client.b.cjs" ); module.exports = x' }],
    })).toThrow(/unknown require form/)
  })

  it('wraps a chunk-free entry exactly like the single-file build', () => {
    const { files } = wrapClientBundle({ pkg, entry: { spec: './client.inner.cjs', body: 'module.exports = { ok: true };' }, chunks: [] })
    expect(Object.keys(files)).toEqual(['client.js'])
    expect(files['client.js']).toContain('module.exports = { ok: true };')
  })

  it('evicts failed chunk evaluations from cache and rejects cleanly when host lacks require.async', async () => {
    const { files } = wrapClientBundle({
      pkg,
      entry: {
        spec: './client.inner.cjs',
        body: [
          'var lazy = function () { return Promise.resolve().then(() => require("./client.flaky.cjs")); };',
          'module.exports = { lazy: lazy };',
        ].join('\n'),
      },
      chunks: [
        {
          spec: './client.flaky.cjs',
          body: 'if (!globalThis.__flakyReady) { throw new Error("boom"); } module.exports = { ok: 42 };',
        },
      ],
    })
    type Reg = { id: string; chunk?: string; factory: (req: (spec: string) => unknown) => unknown }
    const registered: Reg[] = []
    const jsdomWindow = { __ModuleLoader__: { load(reg: Reg) { registered.push(reg) } } }
    new Function('window', files['client.js'])(jsdomWindow)
    const entryReg = registered.find(r => r.id === pkg && !r.chunk)!
    const noAsyncRequire = () => { throw new Error('unexpected sync require') }
    const entryExports = entryReg.factory(noAsyncRequire) as {
      lazy(): Promise<unknown>
      __dsDotChunks: { define(spec: string, factory: (...args: unknown[]) => void): void; require(spec: string): unknown }
    }
    await expect(entryExports.lazy()).rejects.toThrow(/host does not support async client chunk loading/)

    new Function('window', files['client.flaky.js'])(jsdomWindow)
    const flakyReg = registered.find(r => r.chunk === 'client.flaky.js')!
    const ownerRequire = (spec: string) => {
      if (spec === pkg) return entryExports
      throw new Error('unexpected ' + spec)
    }
    delete (globalThis as Record<string, unknown>).__flakyReady
    expect(() => flakyReg.factory(ownerRequire)).toThrow('boom')
    ;(globalThis as Record<string, unknown>).__flakyReady = true
    try {
      expect(flakyReg.factory(ownerRequire)).toEqual({ ok: 42 })
    } finally {
      delete (globalThis as Record<string, unknown>).__flakyReady
    }
  })
})
