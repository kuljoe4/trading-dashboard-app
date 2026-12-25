// Build-time placeholders replaced by Vite plugin during `vite build`; safe defaults for dev mode
const RAW_CACHE_NAME = '__MOMENTUM_SW_CACHE_NAME__';
const CACHE_NAME = RAW_CACHE_NAME.startsWith('__') ? 'momentum-v3-dev' : RAW_CACHE_NAME;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon.svg',
  '/icons/pwa-192x192.png',
  '/icons/pwa-512x512.png',
  '/icons/pwa-maskable-512x512.png',
  '/icons/apple-touch-icon.png',
];

const BUILD_PRECACHE_ASSETS = /*__MOMENTUM_PRECACHE_URLS__*/[];

const NAVIGATE_TIMEOUT_MS = 4500;

const API_PREFIXES = [
  '/session',
  '/settings',
  '/monitoring',
  '/presets',
  '/auth',
  '/health',
  '/healthz',
  '/paper-engine',
  '/binance',
  '/startup-checklist',
];

const OFFLINE_FALLBACK_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Momentum Engine — Offline</title>
    <style>
      body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#080b12;color:#f8fafc;font-family:system-ui,-apple-system,sans-serif;padding:24px;box-sizing:border-box}
      .card{max-width:400px;width:100%;background:#0d121f;border:1px solid #1c2436;border-radius:16px;padding:28px;text-align:center}
      h1{margin:0 0 8px;font-size:20px;font-weight:700}
      p{margin:0 0 20px;font-size:13px;line-height:1.5;color:#94a3b8}
      button{padding:10px 18px;border-radius:10px;border:none;background:#5b6fff;color:#fff;font-size:13px;font-weight:600;cursor:pointer}
    </style>
  </head>
  <body>
    <div class="card">
      <h1>You're Offline</h1>
      <p>The app shell was not cached yet on this device. Reconnect to load Momentum Engine — once loaded, it will remain available offline.</p>
      <button type="button" onclick="window.location.reload()">Try Again</button>
    </div>
  </body>
</html>`;

function isApiRequestPath(pathname) {
  return API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function isFontOrigin(origin) {
  return origin === 'https://fonts.googleapis.com' || origin === 'https://fonts.gstatic.com';
}

function isDevModulePath(pathname) {
  return (
    pathname.startsWith('/@') ||
    pathname.startsWith('/src/') ||
    pathname.startsWith('/node_modules/')
  );
}

function isCriticalBuiltAsset(url) {
  return (
    /\/assets\/index-[^/]+\.(js|css)$/i.test(url) ||
    /\/assets\/vendor-[^/]+\.js$/i.test(url) ||
    /\/assets\/rolldown-runtime-[^/]+\.js$/i.test(url) ||
    /\/assets\/primitives-[^/]+\.js$/i.test(url) ||
    /\/assets\/DashboardView-[^/]+\.js$/i.test(url)
  );
}

function isValidBuiltAssetResponse(request, response) {
  if (!response || !response.ok) return false;
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (request.destination === 'script') return contentType.includes('javascript');
  if (request.destination === 'style') return contentType.includes('css');
  return !contentType.includes('text/html');
}

async function precacheUrl(cache, url) {
  try {
    const existing = await cache.match(url);
    if (existing) return;
    const req = new Request(url, { cache: 'reload' });
    const res = await fetch(req);
    if (res && res.ok) {
      await cache.put(url, res);
    }
  } catch {
    // Non-fatal: continue caching remaining assets even if one fails
  }
}

async function warmAssetsInBatches(cache, urls, batchSize = 4) {
  for (let i = 0; i < urls.length; i += batchSize) {
    const batch = urls.slice(i, i + batchSize);
    await Promise.allSettled(batch.map((url) => precacheUrl(cache, url)));
  }
}

async function fetchWithTimeout(request, timeoutMs) {
  if (typeof AbortController === 'undefined') {
    return fetch(request);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // Only block install on the tiny critical shell + entry bundles so SW activates in <300ms
      const criticalBuildUrls = BUILD_PRECACHE_ASSETS.filter(isCriticalBuiltAsset);
      const criticalUrls = Array.from(new Set([...SHELL_ASSETS, ...criticalBuildUrls]));
      await Promise.allSettled(criticalUrls.map((url) => precacheUrl(cache, url)));
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter((cacheName) => cacheName !== CACHE_NAME)
            .map((cacheName) => caches.delete(cacheName))
        )
      )
      .then(() => self.clients.claim())
      .then(() => {
        // Warm remaining lazy route chunks in small batches in the background without blocking clients
        const lazyUrls = BUILD_PRECACHE_ASSETS.filter((u) => !isCriticalBuiltAsset(u));
        if (lazyUrls.length > 0) {
          caches.open(CACHE_NAME).then((cache) => warmAssetsInBatches(cache, lazyUrls, 4)).catch(() => {});
        }
      })
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Cache Google Fonts (cache-first with network fallback) so typography holds up offline
  if (isFontOrigin(url.origin)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((response) => {
            if (response && (response.ok || response.type === 'opaque')) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
            }
            return response;
          })
          .catch(() => Response.error());
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  // 1. HTML document navigations: network-first with lie-fi timeout when cached shell exists
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cachedShell =
          (await caches.match('/index.html', { ignoreSearch: true })) ||
          (await caches.match('/', { ignoreSearch: true })) ||
          (await caches.match(request, { ignoreSearch: true }));

        try {
          const response = cachedShell
            ? await fetchWithTimeout(request, NAVIGATE_TIMEOUT_MS)
            : await fetch(request);

          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          if (response.ok && contentType.includes('text/html')) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put('/index.html', copy.clone()).catch(() => {});
              cache.put('/', copy).catch(() => {});
            }).catch(() => {});
            return response;
          }
          if (cachedShell && response.status >= 500) {
            return cachedShell;
          }
          return response;
        } catch {
          if (cachedShell) return cachedShell;
          return new Response(OFFLINE_FALLBACK_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
      })()
    );
    return;
  }

  // 2. Never intercept backend API / health / auth calls
  if (isApiRequestPath(url.pathname)) {
    return;
  }

  // 3. Vite dev-server module requests: network-first while online, cache fallback when offline
  if (isDevModulePath(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || Response.error()))
    );
    return;
  }

  // 4. Content-hashed production assets (/assets/*): cache-first for instant offline loads
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached && isValidBuiltAssetResponse(request, cached)) {
          return cached;
        }
        return fetch(request)
          .then((response) => {
            const isValid = isValidBuiltAssetResponse(request, response);
            if (isValid) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
              return response;
            }
            if (request.destination === 'script' || request.destination === 'style') {
              throw new Error(`Invalid asset response for ${url.pathname}`);
            }
            return response;
          })
          .catch(() => cached || Response.error());
      })
    );
    return;
  }

  // 5. Other same-origin static files (manifest, icons, guide book): network-first with cache fallback
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || Response.error()))
  );
});
