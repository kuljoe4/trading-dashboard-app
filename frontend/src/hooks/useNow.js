import { useState, useEffect } from 'react';

let globalNow = Date.now();
const timerListeners = new Set();
let globalInterval = null;
let visibilityBound = false;

const tickGlobalNow = () => {
  globalNow = Date.now();
  timerListeners.forEach(listener => listener(globalNow));
};

const isDocumentHidden = () =>
  typeof document !== 'undefined' && document.hidden === true;

const startGlobalTimer = () => {
  if (globalInterval || timerListeners.size === 0 || isDocumentHidden()) return;
  globalInterval = setInterval(() => {
    if (isDocumentHidden()) {
      stopGlobalTimer();
      return;
    }
    tickGlobalNow();
  }, 1000);
};

const stopGlobalTimer = () => {
  if (globalInterval) {
    clearInterval(globalInterval);
    globalInterval = null;
  }
};

const handleVisibilityChange = () => {
  if (isDocumentHidden()) {
    stopGlobalTimer();
  } else if (timerListeners.size > 0) {
    tickGlobalNow();
    startGlobalTimer();
  }
};

const bindVisibilityListener = () => {
  if (visibilityBound || typeof document === 'undefined') return;
  document.addEventListener('visibilitychange', handleVisibilityChange);
  visibilityBound = true;
};

const unbindVisibilityListener = () => {
  if (!visibilityBound || typeof document === 'undefined') return;
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  visibilityBound = false;
};

/**
 * useNow - High-performance unified clock/timer hook.
 * Uses exactly ONE global interval for the entire application,
 * automatically pausing while the tab is hidden to eliminate background CPU wakeups.
 */
export const useNow = () => {
  const [now, setNow] = useState(globalNow);

  useEffect(() => {
    const handleTick = (tickNow) => setNow(tickNow);
    timerListeners.add(handleTick);
    bindVisibilityListener();
    if (!isDocumentHidden()) {
      const freshNow = Date.now();
      globalNow = freshNow;
      setNow(freshNow);
      startGlobalTimer();
    }

    return () => {
      timerListeners.delete(handleTick);
      if (timerListeners.size === 0) {
        stopGlobalTimer();
        unbindVisibilityListener();
      }
    };
  }, []);

  return now;
};
