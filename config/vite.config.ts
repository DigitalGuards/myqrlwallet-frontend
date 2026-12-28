import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react-swc'
import path from 'path'
import nodePolyfills from 'rollup-plugin-node-polyfills'
import { createRequire } from 'module'
import tailwindcss from '@tailwindcss/postcss'
import { nativeNetworkProfile, v3Profile } from '../src/config/deploymentProfile'
import { findForbiddenEnvKeys, findWholeEnvReferences } from '../src/config/envGuard'
import { storageKeyForProfile } from '../src/config/storageKey'
import { buildThemeBootScript } from '../src/theme/bootScript'
import {
  DEFAULT_THEME,
  SHELL_FALLBACK_RESOLVED,
  SHELL_THEME_CACHE_NAME,
  SHELL_THEME_GLOBAL,
  THEME_STORAGE_NAME,
} from '../src/theme/values'
import { createHash } from 'crypto'
import packageJson from '../package.json' with { type: 'json' }

const require = createRequire(import.meta.url)
const resolveNodePolyfill = (name: string) =>
  require.resolve(`rollup-plugin-node-polyfills/polyfills/${name}`)
const localQrlRpcTarget = process.env.LOCAL_QRL_RPC_TARGET

const assertNoBrowserSeed = (mode: string, command: string) => {
  const publicEnv = loadEnv(mode, path.resolve(__dirname, '..'), 'VITE_')
  if (publicEnv.VITE_SEED) {
    throw new Error(
      'VITE_SEED is browser-visible. Remove it from the local environment before starting Vite.'
    )
  }
  const profile = publicEnv.VITE_WALLET_PROFILE || ''
  if (profile && profile !== 'v3-private') throw new Error('Unknown VITE_WALLET_PROFILE')
  // The desktop renderer is a native build: it lists only its own network.
  // config/vite.config.embedded.ts marks the app-embedded document the same way.
  const nativeBuild = process.env.VITE_DESKTOP === '1'
  // Validates the testnet block, the optional mainnet pins and the network
  // choices, so a partial or testnet-equal mainnet pin fails the build here.
  const network = profile === 'v3-private' ? v3Profile(publicEnv, nativeBuild).nativeNetwork : null
  return { define: {
    // Match dropConsole when guarding diagnostic-only argument evaluation.
    __QRL_DIAGNOSTICS__: JSON.stringify(command !== 'build' || mode !== 'production'),
    // False here and overridden to true by config/vite.config.embedded.ts.
    // It is a constant so the minifier folds it and drops the branches it
    // guards, which is how the embedded bundle ends up with no
    // window.location.reload() call rather than merely never reaching one.
    __QRL_EMBEDDED_BUILD__: 'false',
    // Whether the bundle carries the native app bridge. The hosted production
    // build does not: only the app-shipped embedded build runs next to the
    // app. The dev server keeps it so the app's `dev` web source can point at
    // a local frontend. config/vite.config.embedded.ts overrides it to true.
    __QRL_NATIVE_BRIDGE__: command === 'serve' ? 'true' : 'false',
    __QRL_APP_VERSION__: JSON.stringify(packageJson.version),
    __QRL_WALLET_PROFILE__: JSON.stringify(profile),
    __QRL_NATIVE_BUILD__: JSON.stringify(nativeBuild),
    // The identity a native host must advertise: VITE_V3_NATIVE_NETWORK's
    // pins and its capability profile (v3-private or v3-mainnet).
    __QRL_NATIVE_NETWORK__: JSON.stringify(network ? {
      chainId: network.expectedChainId,
      genesisHash: network.genesisHash,
      networkProfile: nativeNetworkProfile(network.id),
    } : null),
  } }
}

/** The theme boot script for the wallet profile a build is made for. */
export const themeBootSource = (
  mode: 'browser' | 'phone',
  isV3: boolean
): string =>
  buildThemeBootScript({
    mode,
    storageKey: storageKeyForProfile(isV3, THEME_STORAGE_NAME),
    cacheKey: storageKeyForProfile(isV3, SHELL_THEME_CACHE_NAME),
    defaultTheme: DEFAULT_THEME,
    shellFallback: SHELL_FALLBACK_RESOLVED,
    shellGlobal: SHELL_THEME_GLOBAL,
  })

/**
 * Set the theme before the first frame. A module script runs after the first
 * paint, so a saved light choice would flash dark. This emits the boot script
 * as one same-origin file with a content hash in its name, and links it from
 * <head> as a classic script, which blocks rendering until it has run. A
 * same-origin file passes every `script-src 'self'` policy, so no inline-script
 * hash changes. config/vite.config.embedded.ts removes this plugin by name and
 * inlines the phone variant, because that document has no origin to load from.
 */
export const THEME_BOOT_PLUGIN = 'theme-boot-script'
const themeBootScript = (isV3: boolean): Plugin => {
  const source = themeBootSource('browser', isV3)
  const digest = createHash('sha256').update(source).digest('hex').slice(0, 10)
  const fileName = `assets/theme-boot-${digest}.js`
  let base = '/'
  return {
    name: THEME_BOOT_PLUGIN,
    configResolved(config) {
      base = config.base
    },
    configureServer(server) {
      server.middlewares.use(`/${fileName}`, (_request, response) => {
        response.setHeader('Content-Type', 'text/javascript')
        response.end(source)
      })
    },
    transformIndexHtml: {
      order: 'post',
      handler: () => [
        { tag: 'script', attrs: { src: `${base}${fileName}` }, injectTo: 'head' },
      ],
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source })
    },
  }
}

/**
 * Refuse to publish the build environment.
 *
 * `assertNoBrowserSeed` below already rejects a VITE_SEED that has a value, but
 * that only covers one key on the machine running Vite. This plugin covers the
 * mechanism: a bare `import.meta.env` makes Vite inline every VITE_ variable
 * into the bundle, so a key added later would be published without anyone
 * touching this file. It runs for the web, desktop and embedded builds, since
 * they all extend this config.
 */
const envExposureGuard = () => ({
  name: 'env-exposure-guard',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (id.includes('node_modules') || !/\.(tsx?|jsx?)($|\?)/.test(id)) return null
    const references = findWholeEnvReferences(code)
    if (references.length > 0) {
      throw new Error(
        `${id}: \`import.meta.env\` is used as a whole object (${references.join(', ')}). ` +
          'Vite then inlines every VITE_ variable into the public bundle. Read each key ' +
          'by name instead, e.g. import.meta.env["VITE_RPC_URL_PRODUCTION"].'
      )
    }
    return null
  },
  generateBundle(_options: unknown, bundle: Record<string, { type: string; code?: string }>) {
    const found = new Set<string>()
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== 'chunk' || typeof chunk.code !== 'string') continue
      for (const key of findForbiddenEnvKeys(chunk.code)) found.add(key)
    }
    if (found.size > 0) {
      throw new Error(
        `The bundle would publish sensitive environment keys: ${[...found].sort().join(', ')}. ` +
          'Everything inlined into a browser bundle is world-readable.'
      )
    }
  },
})

/** Expose build-owned lazy chunk URLs so a failed module fetch can be retried. */
const retryableCatalogUrls = (): Plugin => {
  let split = false;
  return {
    name: 'retryable-catalog-urls',
    configResolved(config) {
      const output = config.build.rolldownOptions.output;
      split = config.command === 'build' &&
        !Array.isArray(output) && output?.codeSplitting !== false;
    },
    transform(_source, id) {
      if (!split || !id.endsWith('/src/i18n/catalogUrls.ts')) return null;
      const entries = ['de', 'es', 'ru', 'zh-CN'].map((language) => {
        const reference = this.emitFile({
          type: 'chunk',
          id: path.resolve(__dirname, `../src/locales/${language}/index.ts`),
          name: language,
          preserveSignature: 'strict',
        });
        return `${JSON.stringify(language)}: import.meta.ROLLUP_FILE_URL_${reference}`;
      });
      return { code: `export const catalogUrls = {${entries.join(',')}};`, map: null };
    },
  };
};

export default defineConfig(({ mode, command }) => ({
  // Run the public-environment assertion before Vite consumes this config.
  ...assertNoBrowserSeed(mode, command),
  // Desktop (Electron) loads the bundle from disk via loadFile (file://), so
  // assets must be referenced relatively. Set VITE_DESKTOP=1 for that build
  // (see myqrlwallet-desktop/scripts/build-renderer.sh). Web builds keep '/'.
  base: process.env.VITE_DESKTOP === '1' ? './' : '/',
  plugins: [
    envExposureGuard(),
    retryableCatalogUrls(),
    themeBootScript(
      loadEnv(mode, path.resolve(__dirname, '..'), 'VITE_').VITE_WALLET_PROFILE === 'v3-private'
    ),
    react(),
    // Remove vendor-qrl-crypto from <link rel="modulepreload">: it is a
    // lazy dynamic import so preloading it competes with critical-path
    // resources (react-dom, main index) without helping first paint.
    {
      name: 'strip-crypto-preload',
      transformIndexHtml(html: string) {
        return html.replace(
          /<link rel="modulepreload"[^>]*vendor-qrl-crypto[^>]*>\n?/g,
          ''
        );
      },
    },
  ],
  css: {
    postcss: {
      plugins: [tailwindcss()],
    },
  },
  // The wallet's network helper appends /testnet or /mainnet to every RPC
  // base URL. A local gqrl JSON-RPC endpoint listens at /, so development
  // sessions can opt into this loopback-only path rewrite.
  server: localQrlRpcTarget
    ? {
        proxy: {
          '/local-qrl-rpc': {
            target: localQrlRpcTarget,
            changeOrigin: false,
            rewrite: (requestPath: string) =>
              requestPath.replace(/^\/local-qrl-rpc\/(?:testnet|mainnet)\/?$/, '/'),
          },
        },
      }
    : undefined,
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '../src'),
      'stream': resolveNodePolyfill('stream'),
      'buffer': resolveNodePolyfill('buffer-es6'),
      'events': resolveNodePolyfill('events'),
      'util': resolveNodePolyfill('util'),
      'process': resolveNodePolyfill('process-es6'),
    },
  },
  build: {
    rolldownOptions: {
      plugins: [nodePolyfills()],
      output: {
        minify: {
          compress: {
            dropConsole: mode === 'production',
            dropDebugger: mode === 'production',
          },
        },
        // Split vendor code into separate chunks so the wallet's first paint
        // doesn't have to parse the entire dependency graph before becoming
        // interactive. Previously everything below shipped in a single
        // ~1.2 MB entry chunk, which was 4–8 s of main-thread blocking on
        // mid-range mobile devices. Now the largest single chunk is the
        // QRL post-quantum crypto package, which the rest of the app can
        // load in parallel.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('@radix-ui')) return 'vendor-radix'
          // Keep ALL post-quantum crypto together. @noble/post-quantum is
          // the underlying ML-DSA implementation pulled in by @theqrl/web3;
          // listing it explicitly stops it from leaking into the main index
          // chunk if anything ever imports it directly.
          if (
            id.includes('@theqrl/web3') ||
            id.includes('@theqrl/wallet.js') ||
            id.includes('@noble/post-quantum')
          )
            return 'vendor-qrl-crypto'
          if (id.includes('node_modules/ethers/')) return 'vendor-ethers'
          if (id.includes('node_modules/mobx') || id.includes('mobx-react-lite')) return 'vendor-mobx'
          if (id.includes('node_modules/socket.io-client')) return 'vendor-socket-io'
          if (id.includes('node_modules/react-dom/')) return 'vendor-react-dom'
          if (id.includes('node_modules/react/')) return 'vendor-react'
          return undefined
        },
      },
    },
    // Do not ship sourcemaps to production: they expose the full
    // un-minified store / RPC paths to anyone who guesses the .map URL.
    sourcemap: mode !== 'production',
    commonjsOptions: {
      include: /node_modules/,
      transformMixedEsModules: true,
      defaultIsModuleExports(id) {
        try {
          const module: unknown = require(id)
          // The same lookup as `module?.default`: one [[Get]] on the module,
          // and a primitive reads through its wrapper with itself as receiver.
          const exportedDefault: unknown =
            module === null || module === undefined
              ? undefined
              : Reflect.get(new Object(module), 'default', module)
          if (exportedDefault) {
            return false
          }
          return 'auto'
        } catch {
          return 'auto'
        }
      },
    },
  },
  optimizeDeps: {
    esbuildOptions: {
      define: {
        global: 'globalThis',
      },
    },
    include: ['buffer', 'process', 'events', 'util', 'cross-fetch', '@theqrl/web3-providers-http'],
  },
}))
