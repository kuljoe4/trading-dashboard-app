import { lazy } from 'react';

const isBrowserOffline = () =>
  typeof navigator !== 'undefined' && navigator.onLine === false;

/**
 * Enhanced lazy loader with retry logic and version mismatch recovery.
 * Especially useful for handling 'Failed to fetch dynamically imported module'
 * which often occurs after a new deployment when old chunks are purged.
 * Never triggers a destructive full-page reload when the browser is offline.
 */
export const lazyWithRetry = (componentImport) =>
  lazy(async () => {
    const isChunkLoadError = (err) =>
      err?.name === 'ChunkLoadError' ||
      /failed to fetch dynamically imported module/i.test(err?.message || '') ||
      /error loading dynamically imported module/i.test(err?.message || '') ||
      /importing a module script failed/i.test(err?.message || '');

    const retryDelaysMs = [350, 1000];
    let lastError = null;

    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
      try {
        return await componentImport();
      } catch (error) {
        lastError = error;
        if (!isChunkLoadError(error) || isBrowserOffline() || attempt === retryDelaysMs.length) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
      }
    }

    if (isChunkLoadError(lastError)) {
      if (isBrowserOffline()) {
        if (lastError && typeof lastError === 'object') {
          lastError.isOfflineChunkError = true;
        }
        throw lastError;
      }

      const lastReload = Number(sessionStorage.getItem('last-chunk-error-reload') || 0);
      const now = Date.now();

      // Prevent infinite reload loops (only reload if last reload was > 10s ago)
      if (now - lastReload > 10000) {
        console.warn('Chunk load error detected after retries, reloading to sync assets...', lastError);
        sessionStorage.setItem('last-chunk-error-reload', String(now));
        window.location.reload();

        // Return a pending promise to stop the current render cycle
        // while the browser handles the reload.
        return new Promise(() => {});
      }
    }

    // If we already tried reloading recently or it's not a chunk error, bubble it up
    throw lastError;
  });
