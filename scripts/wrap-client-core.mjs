// Pure multi-chunk transform for the ds-dot client bundle. See wrap-client.mjs
// for the CLI. The host serves package-local files named client.<name>.js and
// expects them to register via window.__ModuleLoader__.load with a `chunk` key;
// the main entry keeps a tiny local registry so rolldown's static cross-chunk
// requires keep resolving synchronously inside one package.

const DYNAMIC_RE = /Promise\.resolve\(\)\.then\(\(\) => require\("(\.\/client\.[A-Za-z0-9][A-Za-z0-9._-]*)\.cjs"\)\)/g
const STATIC_RE = /require\("(\.\/client\.[A-Za-z0-9][A-Za-z0-9._-]*)\.cjs"\)/g
const ANY_CHUNK_RE = /client\.[A-Za-z0-9][A-Za-z0-9._-]*\.cjs/
const SOURCEMAP_RE = /\n?\/\/#\s*sourceMappingURL=[^\s]+\s*$/
const HOST_NAME_RE = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/

function stripSourcemap(body) {
  return body.replace(SOURCEMAP_RE, '')
}

function scanBody(body, label) {
  const dynamic = []
  const dynamicSpans = []
  let text = body
  text = text.replace(DYNAMIC_RE, (whole, spec, offset) => {
    dynamic.push(spec + '.cjs')
    dynamicSpans.push([offset, offset + whole.length])
    return whole
  })
  const inDynamic = index => dynamicSpans.some(([start, end]) => index >= start && index < end)
  const statically = []
  for (const match of text.matchAll(STATIC_RE)) {
    if (!inDynamic(match.index)) statically.push(match[1] + '.cjs')
  }
  // Every mention of a client chunk file must be one of the two forms above;
  // anything else means rolldown changed shape and the rewrite would corrupt.
  const scrubbed = text.replace(DYNAMIC_RE, '').replace(STATIC_RE, '')
  if (ANY_CHUNK_RE.test(scrubbed)) {
    throw new Error(`wrap-client: ${label} references a client chunk in an unknown require form`)
  }
  return { dynamic, statically }
}

function rewriteDynamic(body) {
  return body.replace(DYNAMIC_RE, (_whole, spec) => `Promise.resolve().then(() => require.async(${JSON.stringify(spec + '.js')}))`)
}

function staticClosure(start, edges) {
  const seen = new Set()
  const queue = [start]
  while (queue.length) {
    const spec = queue.shift()
    for (const next of edges.get(spec) ?? []) {
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return seen
}

/**
 * @param {{ pkg: string, entry: { spec: string, body: string }, chunks: Array<{ spec: string, body: string }> }} input
 *   specs look like './client.math.cjs'; the entry spec is './client.inner.cjs'.
 * @returns {{ files: Record<string, string> }} files keyed by output file name.
 */
export function wrapClientBundle({ pkg, entry, chunks }) {
  const bodies = new Map()
  bodies.set(entry.spec, stripSourcemap(entry.body))
  for (const chunk of chunks) bodies.set(chunk.spec, stripSourcemap(chunk.body))

  const scans = new Map()
  const staticEdges = new Map()
  for (const [spec, body] of bodies) {
    const scan = scanBody(body, spec)
    scans.set(spec, scan)
    staticEdges.set(spec, scan.statically)
  }

  const eager = staticClosure(entry.spec, staticEdges)
  const lazyRoots = []
  for (const scan of scans.values()) {
    for (const spec of scan.dynamic) {
      if (!bodies.has(spec)) throw new Error(`wrap-client: dynamic import of unknown chunk ${spec}`)
      if (!lazyRoots.includes(spec)) lazyRoots.push(spec)
    }
  }

  const define = (spec, indent) => {
    const body = rewriteDynamic(bodies.get(spec))
    return `${indent}define(${JSON.stringify(spec)}, function (require, module, exports) {\n${body}\n${indent}});`
  }

  // Main entry: eager chunk defs + the entry body share one local registry.
  const eagerDefs = [...eager].map(spec => define(spec, '    ')).join('\n')
  const entryBody = rewriteDynamic(bodies.get(entry.spec))
  const main = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(pkg)},
  factory: (dshRequire) => {
    var defs = Object.create(null);
    var cache = Object.create(null);
    function localRequire(spec) {
      if (spec.slice(0, 9) === './client.' && spec.slice(-4) === '.cjs') {
        if (cache[spec]) return cache[spec].exports;
        var factory = defs[spec];
        if (!factory) throw new Error('client chunk not registered: ' + spec);
        var module = { exports: {} };
        cache[spec] = module;
        try {
          factory(localRequire, module, module.exports);
        } catch (err) {
          delete cache[spec];
          throw err;
        }
        return module.exports;
      }
      return dshRequire(spec);
    }
    localRequire.async = function (spec) {
      if (typeof dshRequire.async !== 'function') {
        return Promise.reject(new Error('host does not support async client chunk loading: ' + spec));
      }
      return dshRequire.async(spec);
    };
    localRequire.asset = function (spec) {
      if (typeof dshRequire.asset !== 'function') {
        throw new Error('host does not support client asset resolution: ' + spec);
      }
      return dshRequire.asset(spec);
    };
    function define(spec, factory) { if (!defs[spec]) defs[spec] = factory; }
${eagerDefs ? eagerDefs + '\n' : ''}    var require = localRequire;
    var module = { exports: {} };
    var exports = module.exports;
${entryBody}
    Object.defineProperty(module.exports, '__dsDotChunks', { value: { define: define, require: localRequire }, enumerable: false });
    return module.exports;
  }
});
`

  const files = { 'client.js': main }
  for (const root of lazyRoots) {
    const reachable = staticClosure(root, staticEdges)
    const bundle = [root, ...[...reachable].filter(spec => spec !== root && !eager.has(spec))]
    const servedName = root.slice('./'.length, -'.cjs'.length) + '.js'
    if (!HOST_NAME_RE.test(servedName) || servedName.startsWith('client.node.')) {
      throw new Error(`wrap-client: chunk file name ${servedName} does not match the host contract`)
    }
    const defs = bundle.map(spec => define(spec, '    ')).join('\n')
    files[servedName] = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(pkg)},
  chunk: ${JSON.stringify(servedName)},
  factory: (dshRequire) => {
    var reg = dshRequire(${JSON.stringify(pkg)}).__dsDotChunks;
    var define = reg.define;
${defs}
    return reg.require(${JSON.stringify(root)});
  }
});
`
  }
  return { files }
}
