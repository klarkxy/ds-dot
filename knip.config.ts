import type { KnipConfig } from 'knip'

// Entry points mirror the build: the five host bundles and the client bundle
// come from tsdown.config.ts, which knip cannot read by itself.
const config: KnipConfig = {
  entry: [
    // Spawned by tsdown.config.ts's wrapClient plugin after the client build.
    'scripts/wrap-client.mjs',
    // vitest.config.ts aliases @deepseek-ai/dsh-client-ui-primitives to this stub.
    'scripts/ui-primitives-stub.tsx',
  ],
  project: ['src/**/*.{ts,tsx}', 'scripts/**/*.{ts,tsx,mjs}'],
  // `@inferred` marks exports no module imports directly that must stay
  // exported because declaration emit names them through inferred public API.
  tags: ['-inferred'],
  ignoreDependencies: [
    // read-search.ts resolves picomatch at runtime and passes the absolute
    // path into a worker thread that require()s it there.
    'picomatch',
    // src/read-shell.ts resolves TypeScript's tsc runtime files at runtime.
    'typescript',
    // approval-safe-auto.spec.ts path-joins into node_modules to load the real
    // plugin source for overlay-contract assertions.
    '@klarkxy/dsh-safe-auto',
    // Optional peer resolved with require.resolve when the host provides it
    // (dev-index-scope.ts); it must stay an optional peer, not a dependency.
    '@klarkxy/dsh-dev-index',
  ],
}

export default config
