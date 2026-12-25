import { useEffect, useState, useCallback } from 'react';

// Module-level singleton so `beforeinstallprompt` fired on initial boot
// is never lost when navigating between routes (e.g., Cockpit -> Settings).
let globalDeferredPrompt = null;
let globalInstalled = false;
let initialized = false;
const listeners = new Set();

function notifyListeners() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore unmounted listener errors
    }
  }
}

function detectStandalone() {
  if (typeof window === 'undefined') return false;
  try {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches ||
      window.navigator?.standalone === true
    );
  } catch {
    return false;
  }
}

function ensureInstallListeners() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  globalInstalled = detectStandalone();

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    globalDeferredPrompt = e;
    notifyListeners();
  });

  window.addEventListener('appinstalled', () => {
    globalInstalled = true;
    globalDeferredPrompt = null;
    notifyListeners();
  });

  try {
    const mq = window.matchMedia('(display-mode: standalone)');
    const handleDisplayMode = (ev) => {
      if (ev.matches) {
        globalInstalled = true;
        globalDeferredPrompt = null;
        notifyListeners();
      }
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handleDisplayMode);
    }
  } catch {
    // Ignore unsupported matchMedia listeners
  }
}

// Eagerly attach listeners on module load in browser environments
ensureInstallListeners();

export function usePWAInstall() {
  const [, setVersion] = useState(0);

  useEffect(() => {
    ensureInstallListeners();
    const bump = () => setVersion((v) => v + 1);
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);

  const userAgent =
    typeof window !== 'undefined' ? (window.navigator?.userAgent || '').toLowerCase() : '';
  const isAndroid = /android/.test(userAgent);
  const isIOS = /iphone|ipad|ipod/.test(userAgent);

  const install = useCallback(async () => {
    if (!globalDeferredPrompt) return false;
    try {
      await globalDeferredPrompt.prompt();
      const choice = await globalDeferredPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        globalInstalled = true;
        globalDeferredPrompt = null;
        notifyListeners();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, []);

  return {
    isInstallable: Boolean(globalDeferredPrompt),
    isInstalled: globalInstalled,
    isAndroid,
    isIOS,
    install,
  };
}
