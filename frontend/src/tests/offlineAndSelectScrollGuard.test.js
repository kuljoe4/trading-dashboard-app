import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(__dirname, '../..');
const SRC_DIR = path.resolve(__dirname, '..');

test('Service Worker caches critical shell fast, warms lazy chunks in background, handles lie-fi timeout, and bypasses APIs', () => {
  const swSrc = fs.readFileSync(path.join(FRONTEND_ROOT, 'public/sw.js'), 'utf8');

  assert.match(swSrc, /['"]\/['"]/, 'sw.js must include root / in precache shell');
  assert.match(swSrc, /['"]\/index\.html['"]/, 'sw.js must include /index.html in precache shell');
  assert.match(swSrc, /isCriticalBuiltAsset/, 'sw.js must prioritize critical shell/entry bundles during install');
  assert.match(swSrc, /warmAssetsInBatches/, 'sw.js must warm lazy chunks in batches in background');
  assert.match(swSrc, /NAVIGATE_TIMEOUT_MS/, 'sw.js must guard navigation fetch against lie-fi hangs');
  assert.match(swSrc, /cache\.put\(['"]\/index\.html['"]/, 'sw.js must update cached /index.html on navigation responses');
  assert.match(swSrc, /OFFLINE_FALLBACK_HTML/, 'sw.js must provide an inline HTML fallback so respondWith never resolves to undefined');
  assert.match(swSrc, /isApiRequestPath/, 'sw.js must bypass backend API routes');
  assert.doesNotMatch(swSrc, /client\.navigate\(/, 'sw.js activate must not force client.navigate reloads');
});

test('Vite build injects precache asset manifest into dist/sw.js', () => {
  const viteCfg = fs.readFileSync(path.join(FRONTEND_ROOT, 'vite.config.js'), 'utf8');
  assert.match(viteCfg, /swPrecacheManifestPlugin/, 'vite.config.js must register swPrecacheManifestPlugin');
  assert.match(viteCfg, /__MOMENTUM_PRECACHE_URLS__/, 'vite.config.js must inject built asset URLs into sw.js');
});

test('Offline chunk errors never trigger destructive window.location.reload() and recover on reconnect or Back', () => {
  const lazySrc = fs.readFileSync(path.join(SRC_DIR, 'lib/lazy.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.jsx'), 'utf8');
  const ebSrc = fs.readFileSync(path.join(SRC_DIR, 'components/ErrorBoundary.jsx'), 'utf8');

  assert.match(lazySrc, /navigator\.onLine === false/, 'lazyWithRetry must check offline state before reloading');
  assert.match(lazySrc, /isOfflineChunkError\s*=\s*true/, 'lazyWithRetry must tag offline chunk errors');
  assert.match(mainSrc, /const isOffline = typeof navigator !== 'undefined' && navigator\.onLine === false/, 'main.jsx unhandledrejection must guard against offline reload');
  assert.match(mainSrc, /window\.addEventListener\(['"]online['"], handleOnlineAuth\)/, 'main.jsx must retry auth config on reconnect after offline cold start');
  assert.match(ebSrc, /You're Offline/, 'ErrorBoundary must render offline-specific recovery copy');
  assert.match(ebSrc, /window\.addEventListener\(['"]online['"]/, 'ErrorBoundary must auto-recover when connection returns');
  assert.match(ebSrc, /window\.addEventListener\(['"]hashchange['"]/, 'ErrorBoundary must recover when navigating back');
});

test('Smooth offline-to-online resumption avoids WS reconnect storms, resyncs idle sessions, and bridges banner cleanly', () => {
  const storeSrc = fs.readFileSync(path.join(SRC_DIR, 'store/trading.js'), 'utf8');
  const bannerSrc = fs.readFileSync(path.join(SRC_DIR, 'components/PersistentAlertBanner.jsx'), 'utf8');

  assert.match(storeSrc, /connectWS:\s*\(\)\s*=>\s*\{[\s\S]*?navigator\.onLine === false/, 'connectWS must bail cleanly while offline');
  assert.match(storeSrc, /const isOnlineWakeup = !t && options\?\.reason === 'online'/, 'setThrottled must handle online wakeups explicitly');
  assert.match(storeSrc, /if \(isOnlineWakeup && !get\(\)\.sessionActive\)[\s\S]*?get\(\)\.sync\(\)/, 'setThrottled must sync on online wakeup even when session was idle');
  assert.match(bannerSrc, /useOnlineStatus/, 'PersistentAlertBanner must surface reactive offline mode status');
  assert.match(bannerSrc, /isResumingFromOffline/, 'PersistentAlertBanner must smoothly bridge Offline -> Back online syncing -> Live');
  assert.match(bannerSrc, /Back online — syncing/, 'PersistentAlertBanner must show calm syncing state on reconnect');
});

test('BrandedSelect and CopyToModeControl prevent Radix pointerdown premature opens during touch scrolling', () => {
  const selectSrc = fs.readFileSync(path.join(SRC_DIR, 'components/ui/BrandedSelect.jsx'), 'utf8');
  const copySrc = fs.readFileSync(path.join(SRC_DIR, 'components/config/CopyToModeControl.jsx'), 'utf8');

  for (const [name, src] of [['BrandedSelect.jsx', selectSrc], ['CopyToModeControl.jsx', copySrc]]) {
    assert.match(src, /shouldIgnoreTapClick/, `${name} must guard click activation with tapGuard`);
    assert.match(src, /onPointerDown=\{[\s\S]*?e\.preventDefault\(\)/, `${name} must prevent Radix pointerdown premature menu open`);
    assert.match(src, /onPointerDownOutside=\{[\s\S]*?e\.preventDefault\(\)/, `${name} must prevent outside-pointerdown double-toggle on trigger`);
  }
  assert.match(selectSrc, /document\.activeElement\.blur\(\)/, 'BrandedSelect must blur prior focused inputs cleanly on click');
});
