import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

function swPrecacheManifestPlugin() {
  let resolvedOutDir = 'dist'
  return {
    name: 'momentum-sw-precache-manifest',
    apply: 'build',
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir || 'dist')
    },
    closeBundle() {
      const swPath = path.join(resolvedOutDir, 'sw.js')
      if (!fs.existsSync(swPath)) return

      const assetsDir = path.join(resolvedOutDir, 'assets')
      const precacheUrls = []
      if (fs.existsSync(assetsDir)) {
        const entries = fs.readdirSync(assetsDir, { withFileTypes: true })
        for (const entry of entries) {
          if (entry.isFile() && /\.(js|css|svg|png|woff2?)$/i.test(entry.name)) {
            precacheUrls.push(`/assets/${entry.name}`)
          }
        }
      }
      precacheUrls.sort()

      const hash = crypto
        .createHash('sha256')
        .update(precacheUrls.join('|') || String(Date.now()))
        .digest('hex')
        .slice(0, 10)

      let swCode = fs.readFileSync(swPath, 'utf8')
      swCode = swCode
        .replace(/__MOMENTUM_SW_CACHE_NAME__/g, `momentum-v3-${hash}`)
        .replace(/\/\*__MOMENTUM_PRECACHE_URLS__\*\/\[\]/, JSON.stringify(precacheUrls))
      fs.writeFileSync(swPath, swCode, 'utf8')
    },
  }
}

const target = process.env.VITE_PROXY_TARGET || 'http://127.0.0.1:3000'
const disableProxy = process.env.VITE_DISABLE_PROXY === 'true'

// Helper to bypass proxy for HTML browser navigation so SPA routes don't loop
const htmlBypass = (req) => {
  if (req.headers && req.headers.accept && req.headers.accept.includes('text/html')) {
    return '/index.html'
  }
}

export default defineConfig({
  plugins: [react(), swPrecacheManifestPlugin()],
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
  optimizeDeps: {
    holdUntilCrawlEnd: false,
    entries: ['index.html', 'src/main.jsx'],
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'vaul',
      'framer-motion',
      'lucide-react',
      'axios',
      'clsx',
      'tailwind-merge',
      'zustand',
      'zustand/middleware',
      'zustand/shallow',
      'zustand/traditional',
      '@radix-ui/react-checkbox',
      '@radix-ui/react-dialog',
      '@radix-ui/react-dropdown-menu',
      '@radix-ui/react-label',
      '@radix-ui/react-progress',
      '@radix-ui/react-slot',
      '@radix-ui/react-switch',
      '@radix-ui/react-tabs',
      '@radix-ui/react-tooltip',
      '@radix-ui/react-visually-hidden',
    ],
  },
  build: {
    minify: 'oxc',
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('/react-dom/') || id.includes('/react/') || id.includes('/scheduler/')) {
            return 'vendor-react'
          }
          if (id.includes('/framer-motion/') || id.includes('/motion-dom/') || id.includes('/motion-utils/')) {
            return 'vendor-motion'
          }
          if (id.includes('/@radix-ui/') || id.includes('/vaul/')) {
            return 'vendor-radix'
          }
          if (id.includes('/lucide-react/')) {
            return 'vendor-icons'
          }
          if (id.includes('/zustand/') || id.includes('/axios/') || id.includes('/clsx/') || id.includes('/tailwind-merge/')) {
            return 'vendor-utils'
          }
          return undefined
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    hmr: false,
    allowedHosts: true,
    proxy: disableProxy ? false : {
      '/paper-engine': { target, ws: true, changeOrigin: true },
      '/api': { target, changeOrigin: true, bypass: htmlBypass },
      '/session': { target, ws: true, changeOrigin: true, bypass: htmlBypass },
      '/settings': { target, changeOrigin: true, bypass: htmlBypass },
      '/monitoring': { target, changeOrigin: true, bypass: htmlBypass },
      '/presets': { target, changeOrigin: true, bypass: htmlBypass },
      '/auth': { target, changeOrigin: true, bypass: htmlBypass },
      '/healthz': { target, changeOrigin: true, bypass: htmlBypass },
      '/health': { target, changeOrigin: true, bypass: htmlBypass },
    },
  },
})

