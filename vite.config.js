import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveOrigin, rewriteOrigin } from './scripts/generate-crawler-files.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SITE_ORIGIN = (process.env.SITE_ORIGIN || process.env.VITE_SITE_ORIGIN)
  ? resolveOrigin()
  : null;

/** Use the canonical public origin in the built document head, not just the sitemap. */
function canonicalOriginPlugin() {
  if (!SITE_ORIGIN) return null;
  return {
    name: 'arvdoul-canonical-origin',
    apply: 'build',
    transformIndexHtml(html) {
      return rewriteOrigin(html, SITE_ORIGIN);
    },
  };
}

// Strips console.* statements from production bundles (keeps dev logs).
function stripConsolePlugin() {
  return {
    name: 'strip-console',
    transform(code, id) {
      if (id.includes('node_modules')) return null;
      // Only strip simple calls (no nested parens) — safe against mangling.
      return code.replace(/\bconsole\.(log|debug|info)\([^()\n]*\)\s*;/g, '');
    },
  };
}

/**
 * Transforms source CommonJS (.cjs) modules into ES modules with named and default exports.
 * Essential for shared configuration files consumed by both Vite client and Node Cloud Functions.
 */
function cjsToEsmPlugin() {
  return {
    name: 'arvdoul-cjs-to-esm',
    apply: 'serve',
    transform(code, id) {
      if (id.includes('.cjs')) {
        const exportMatch = code.match(/module\.exports\s*=\s*\{([\s\S]*?)\};?/);
        if (exportMatch) {
          const exportBody = exportMatch[1];
          const exportKeys = exportBody
            .split(',')
            .map((k) => k.trim())
            .filter((k) => k && !k.startsWith('//') && !k.startsWith('/*'))
            .map((k) => k.split(':')[0].trim())
            .filter((k) => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k));

          const transformed = code.replace(
            exportMatch[0],
            `const __cjs_exports = {${exportBody}};\n` +
            `export { ${exportKeys.join(', ')} };\n` +
            `export default __cjs_exports;\n`
          );
          return {
            code: transformed,
            map: null,
          };
        }
      }
      return null;
    },
  };
}

/**
 * Dev-only Prometheus scrape endpoint.
 *
 * Serves the metricsService Prometheus text exposition at GET /metrics so a
 * local Prometheus (see ops/prometheus/prometheus.yml) can scrape the SPA's
 * client-side telemetry (RUM vitals, API latency histograms, error counters)
 * during development and dogfooding.
 *
 * In production, client metrics should be pushed to a pushgateway/OTLP
 * collector instead (see docs/OBSERVABILITY.md) — this plugin is dev-only.
 */
function metricsEndpointPlugin() {
  return {
    name: 'arvdoul-metrics-endpoint',
    configureServer(server) {
      server.middlewares.use('/metrics', async (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        try {
          const { metricsService } = await import('./src/services/metricsService.js');
          // Liveness pulse so a scrape always yields telemetry, even before
          // the first app event is recorded.
          metricsService.incrementCounter('dev_scrape_total', 1);
          metricsService.setGauge('dev_server_uptime_seconds', Math.round(process.uptime()));
          res.end(metricsService.getPrometheusMetrics() + '\n');
        } catch (err) {
          res.statusCode = 500;
          res.end(`# metrics unavailable: ${err.message}\n`);
        }
      });
    },
  };
}


/**
 * Development-only CSP allowance for the local Firebase Emulator Suite.
 * Production HTML keeps the enforced policy in index.html untouched.
 */
function emulatorCspPlugin() {
  const enabled = ['1', 'true'].includes(String(process.env.VITE_FIREBASE_EMULATOR || '').toLowerCase());
  if (!enabled) return null;
  const origins = ' http://127.0.0.1:8080 http://127.0.0.1:9099 http://127.0.0.1:9199 http://127.0.0.1:9000';
  return {
    name: 'arvdoul-emulator-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace("connect-src 'self'", `connect-src 'self'${origins}`);
    },
  };
}

function adsTxtBuildPlugin() {
  return {
    name: 'arvdoul-ads-txt',
    apply: 'build',
    generateBundle() {
      const rawPub = String(process.env.VITE_ADSENSE_PUBLISHER_ID || '').trim();
      const rawClient = String(process.env.VITE_ADSENSE_CLIENT_ID || '').trim();
      const normalized = rawPub.startsWith('ca-pub-')
        ? rawPub.slice(3)
        : rawPub.startsWith('pub-')
          ? rawPub
          : rawClient.startsWith('ca-pub-')
            ? rawClient.slice(3)
            : rawClient.startsWith('pub-')
              ? rawClient
              : /^\d{10,20}$/.test(rawPub)
                ? `pub-${rawPub}`
                : '';
      if (!/^pub-\d{10,20}$/.test(normalized)) return;
      this.emitFile({
        type: 'asset',
        fileName: 'ads.txt',
        source: `google.com, ${normalized}, DIRECT, f08c47fec0942fa0\n`,
      });
    },
  };
}

function serviceWorkerStampPlugin() {
  return {
    name: 'arvdoul-sw-stamp',
    apply: 'build',
    writeBundle(outputOptions) {
      const outDir = outputOptions?.dir ? path.resolve(outputOptions.dir) : path.resolve(__dirname, 'dist');
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const hash = crypto.createHash('sha256');
      const indexPath = path.join(outDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        hash.update(fs.readFileSync(indexPath));
      }
      const assetsDir = path.join(outDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        const files = fs.readdirSync(assetsDir).sort();
        hash.update(files.join('\n'));
      }
      const buildStamp = hash.digest('hex').slice(0, 8);
      const swSrc = fs.readFileSync(swPath, 'utf8');
      const stamped = swSrc.replace(
        /const CACHE_NAME = '(arvdoul-v\d+)'/,
        `const CACHE_NAME = '$1-${buildStamp}'`,
      );
      if (stamped !== swSrc) {
        fs.writeFileSync(swPath, stamped, 'utf8');
      }
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const isBuild = command === 'build' && mode !== 'development';
  if (isBuild) {
    process.env.NODE_ENV = 'production';
  }
  return {
  plugins: [
    cjsToEsmPlugin(),
    canonicalOriginPlugin(),
    emulatorCspPlugin(),
    react(),
    isBuild ? stripConsolePlugin() : null,
    adsTxtBuildPlugin(),
    serviceWorkerStampPlugin(),
    metricsEndpointPlugin(),
  ].filter(Boolean),
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    open: false,
    hmr: false,
    ws: false,
    warmup: {
      clientFiles: [
        './src/layouts/MainLayout.jsx',
        './src/screens/HomeScreen.jsx',
        './src/screens/VideosScreen.jsx',
        './src/screens/MessagingScreen.jsx',
        './src/screens/ChatScreen.jsx',
        './src/screens/NotificationsScreen.jsx',
        './src/screens/Profile/ProfileMyScreen.jsx',
        './src/screens/ExploreScreen.jsx',
        './src/screens/SearchScreen.jsx',
        './src/screens/CoinsScreen.jsx',
      ],
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true
  },
  build: {
    outDir: 'dist',
    // Keep Vite's module graph preload. The entry chunk is a static import
    // graph; without preload hints the browser discovers each dependency only
    // after parsing its parent, which adds serial round trips on slow devices.
    modulePreload: {
      polyfill: false,
      // Preload the shell's real dependency graph, but never the route-only
      // heavyweight vendors. Konva is the image editor's renderer; pulling it
      // into the first paint cost ~286 KiB for a surface most sessions never open.
      resolveDependencies: (_filename, deps) => deps.filter(
        (dep) => !/\/(?:konva-vendor|tiptap-vendor|hls-vendor|stripe-vendor|ImageEditor)-/.test(dep)
      ),
    },
    sourcemap: false,
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/scheduler/') ||
            id.includes('node_modules/react-router')
          ) {
            return 'react-vendor';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'lucide-vendor';
          }
          if (id.includes('node_modules/konva') || id.includes('node_modules/react-konva')) {
            return 'konva-vendor';
          }
          if (id.includes('node_modules/@tiptap') || id.includes('node_modules/prosemirror-')) {
            return 'tiptap-vendor';
          }
          if (
            id.includes('node_modules/marked') ||
            id.includes('node_modules/dompurify')
          ) {
            return 'markdown-vendor';
          }
          if (id.includes('node_modules/@stripe')) {
            return 'stripe-vendor';
          }
          if (id.includes('node_modules/framer-motion')) {
            return 'motion-vendor';
          }
          if (id.includes('node_modules/zustand') || id.includes('node_modules/immer')) {
            return 'state-vendor';
          }
          if (id.includes('node_modules/i18next') || id.includes('node_modules/react-i18next')) {
            return 'i18n-vendor';
          }
          if (id.includes('node_modules/hls.js')) {
            return 'hls-vendor';
          }
          if (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase')) {
            if (id.includes('firestore')) return 'firebase-firestore';
            if (
              id.includes('storage') ||
              id.includes('functions') ||
              id.includes('messaging') ||
              id.includes('database') ||
              id.includes('remote-config') ||
              id.includes('app-check') ||
              id.includes('analytics') ||
              id.includes('installations')
            ) {
              return 'firebase-extras';
            }
            return 'firebase-core';
          }
          return undefined;
        }
      }
    }
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react-router-dom',
      'framer-motion',
      'lucide-react',
      'clsx',
      'tailwind-merge',
      'zustand',
      'zustand/middleware',
      'zustand/middleware/immer',
      'zustand/react/shallow',
      'immer',
      'sonner',
      'date-fns',
      'date-fns/locale',
      'prop-types',
      'use-debounce',
      'uuid',
      'quick-lru',
      'firebase/app',
      'firebase/analytics',
      'firebase/auth',
      'firebase/database',
      'firebase/firestore',
      'firebase/functions',
      'firebase/messaging',
      'firebase/remote-config',
      'firebase/storage',
      'firebase/app-check',
      '@stripe/react-stripe-js',
      '@stripe/stripe-js',
      '@stripe/stripe-js/pure',
      'hls.js',
      'tippy.js',
      '@popperjs/core',
      '@tiptap/core',
      '@tiptap/react',
      '@tiptap/starter-kit',
      '@tiptap/extension-character-count',
      '@tiptap/extension-link',
      '@tiptap/extension-mention',
      '@tiptap/extension-placeholder',
      '@tiptap/extension-underline',
      'prosemirror-state',
      '@dnd-kit/core',
      '@dnd-kit/sortable',
      '@dnd-kit/utilities',
      'algoliasearch/lite',
      'browser-image-compression',
      'dompurify',
      'emoji-picker-react',
      'focus-trap-react',
      'i18next',
      'i18next-browser-languagedetector',
      'react-i18next',
      'idb',
      'jsqr',
      'konva',
      'react-konva',
      'localforage',
      'lodash-es',
      'lodash-es/clamp',
      'marked',
      'react-datepicker',
      'react-dropzone',
      'react-easy-crop',
      'react-icons/fa',
      'react-icons/fa6',
      'react-icons/md',
      'react-intersection-observer',
      'react-swipeable',
      'react-virtuoso',
      'search-insights'
    ]
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom', 'react-router'],
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@components': path.resolve(__dirname, './src/components'),
      '@screens': path.resolve(__dirname, './src/screens'),
      '@context': path.resolve(__dirname, './src/context'),
      '@lib': path.resolve(__dirname, './src/lib'),
      '@hooks': path.resolve(__dirname, './src/hooks'),
      '@data': path.resolve(__dirname, './src/data'),
      '@assets': path.resolve(__dirname, './src/assets'),
      '@app-firebase': path.resolve(__dirname, './src/firebase'),
      '@styles': path.resolve(__dirname, './src/styles'),
      'hls.js': path.resolve(__dirname, 'node_modules/hls.js/dist/hls.light.min.mjs')
    }
  }
};
});
