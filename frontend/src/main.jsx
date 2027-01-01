import React, { useState, useEffect, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig, LayoutGroup } from 'framer-motion';
import { TooltipProvider } from './components/ui/tooltip';
import ErrorBoundary from './components/ErrorBoundary';
import { shallow } from 'zustand/shallow';
import { getEngineGeneration, useTradingStore } from './store/trading';
import api, { sessionAPI, setAdminApiKey, initializeAuth } from './api/client';
import { getSelectedEngine } from './utils/engineMode.js';
import { VIEW_MODE_STORAGE_KEY, normalizeViewMode, applyViewModeAttribute } from './utils/viewMode.js';
import { getViewFromHash, installNavigationTracker, navigateTo, safeDecodeURIComponent } from './utils/navigation.js';
import { syncSeoHead } from './utils/seoManager.js';
import { installGlobalTapGuard } from './utils/tapGuard.js';
import { useSelectedEngine } from './hooks/useSelectedEngine';
import { useVisibility, usePageWakeup } from './hooks/useVisibility';
import { AuthOverlay } from './components/AuthOverlay';
import { ShortcutsModal } from './components/ShortcutsModal';
import { GlobalToaster } from './components/ui/primitives';
import { PersistentAlertBanner } from './components/PersistentAlertBanner';
import { Sidebar, BottomNav } from './components/Navigation';
import { SmoothSwap } from './components/ui/SmoothMotion';
import {
  DashboardSkeleton,
  TradesSkeleton,
  HistorySkeleton,
  SettingsSkeleton,
  TradeDetailSkeleton,
  StrategyDetailSkeleton,
} from './components/ui/Skeletons';
import { lazyWithRetry } from './lib/lazy';
import './index.css';

const DashboardView = lazyWithRetry(() => import('./views/DashboardView').then(m => ({ default: m.DashboardView })));
const SettingsView = lazyWithRetry(() => import('./views/SettingsView').then(m => ({ default: m.SettingsView })));
const HistoryView = lazyWithRetry(() => import('./views/HistoryView').then(m => ({ default: m.HistoryView })));
const TradesView = lazyWithRetry(() => import('./views/TradesView'));
const TradeDetailView = lazyWithRetry(() => import('./views/TradeDetailView'));
const BnfStrategyView = lazyWithRetry(() => import('./views/BnfStrategyView').then(m => ({ default: m.BnfStrategyView })));
const GuideBookModal = lazyWithRetry(() => import('./components/GuideBookModal').then(m => ({ default: m.GuideBookModal })));

// Route parsing handled by getViewFromHash from ./utils/navigation.js

const LoadingView = ({ view = 'cockpit' }) => {
  if (view === 'trades') return <TradesSkeleton />;
  if (view === 'history') return <HistorySkeleton />;
  if (view === 'settings') return <SettingsSkeleton />;
  if (view === 'bnf') return <TradesSkeleton />;
  if (view.startsWith('trade/')) return <TradeDetailSkeleton />;
  if (view.startsWith('strategy/')) return <StrategyDetailSkeleton />;
  return <DashboardSkeleton />;
};

const App = () => {
  const {
    setSessionActive,
    updateStats,
    setThrottled,
    debugToolsEnabled,
    sidebarCollapsed,
    configTradingMode,
  } = useTradingStore(
    (state) => ({
      setSessionActive: state.setSessionActive,
      updateStats: state.updateStats,
      setThrottled: state.setThrottled,
      debugToolsEnabled: state.debugToolsEnabled,
      sidebarCollapsed: state.sidebarCollapsed,
      configTradingMode: state.config?.trading_mode || (state.config?.paper_mode ? 'paper' : 'live'),
    }),
    shallow
  );

  const [hydrated, setHydrated] = useState(() => {
    try {
      return typeof useTradingStore.persist?.hasHydrated === 'function'
        ? useTradingStore.persist.hasHydrated()
        : true;
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.useTradingStore = useTradingStore;
    }

    // BOLT: Critical hydration guard to prevent 0-data flicker on cold starts
    const unsub = useTradingStore.persist.onFinishHydration(() => {
      console.log("[App] Hydration finished");
      setHydrated(true);
    });

    // Safety check: if hydration finished before effect mounted
    if (useTradingStore.persist.hasHydrated()) {
      setHydrated(true);
    }

    const fallbackTimer = setTimeout(() => {
      setHydrated(true);
    }, 500);

    return () => {
      unsub();
      clearTimeout(fallbackTimer);
    };
  }, []);

  // Idle-preload only the lightweight primary adjacent route (respecting Save-Data / slow connections);
  // heavier views (HistoryView, SettingsView, modals) remain demand-loaded on nav intent.
  useEffect(() => {
    if (!hydrated || typeof window === 'undefined') return;
    const conn = navigator?.connection;
    if (conn?.saveData || /(^|-)2g$/i.test(conn?.effectiveType || '')) return;
    const warmRoutes = () => {
      import('./views/TradesView').catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(warmRoutes, { timeout: 6000 });
      return () => window.cancelIdleCallback?.(id);
    }
    const timer = setTimeout(warmRoutes, 4000);
    return () => clearTimeout(timer);
  }, [hydrated]);

  const isHidden = useVisibility();

  // Global unhandled rejection handler for chunk load failures
  useEffect(() => {
    const handleRejection = (event) => {
      const error = event.reason;
      const isChunkError = error?.name === 'ChunkLoadError' ||
                          /failed to fetch dynamically imported module/i.test(error?.message) ||
                          /error loading dynamically imported module/i.test(error?.message);

      const isWsHmrError = /createWebSocketModuleRunnerTransport/i.test(error?.message || error?.stack || '') ||
                           /websocket/i.test(error?.message || '') ||
                           /vite-hmr/i.test(error?.message || '');
      if (isWsHmrError) {
        event.preventDefault();
        return;
      }

      if (isChunkError) {
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (isOffline) {
          event.preventDefault();
          return;
        }
        const lastReload = Number(sessionStorage.getItem('last-chunk-error-reload') || 0);
        if (Date.now() - lastReload > 10000) {
          event.preventDefault();
          console.warn('Global chunk load error detected, reloading to sync assets...', error);
          sessionStorage.setItem('last-chunk-error-reload', String(Date.now()));
          window.location.reload();
        }
      }
    };

    window.addEventListener('unhandledrejection', handleRejection);
    return () => window.removeEventListener('unhandledrejection', handleRejection);
  }, []);

  // Initialize Auth with robust retry and exponential backoff to handle cold starts and offline launches resiliently
  useEffect(() => {
    let active = true;
    let authResolved = false;
    let retryTimer = null;

    async function initAuthWithRetry(attempt = 1, maxAttempts = 12, delay = 800) {
      if (!active || authResolved) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        // Wait for the 'online' event rather than burning retries while offline
        initializeAuth();
        return;
      }
      try {
        const res = await api.get('/auth/config', { timeout: 5000 });
        if (!active) return;

        authResolved = true;
        if (res.data.adminApiKey) {
          setAdminApiKey(res.data.adminApiKey);
        } else {
          initializeAuth();
        }
      } catch (e) {
        if (!active) return;
        if (e.code === 'ERR_CANCELED') return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          initializeAuth();
          return;
        }

        if (attempt < maxAttempts) {
          const nextDelay = Math.min(delay, 2500);
          retryTimer = setTimeout(() => {
            retryTimer = null;
            initAuthWithRetry(attempt + 1, maxAttempts, Math.min(nextDelay * 1.5, 3000));
          }, nextDelay);
        } else {
          initializeAuth();
        }
      }
    }

    const handleOnlineAuth = () => {
      if (!active || authResolved) return;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      initAuthWithRetry(1, 6, 600);
    };

    initAuthWithRetry();
    window.addEventListener('online', handleOnlineAuth);

    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener('online', handleOnlineAuth);
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;

    console.log(`[App] Visibility changed: isHidden=${isHidden}`);
    setThrottled(isHidden);
  }, [isHidden, hydrated, setThrottled]);

  const handlePageWakeup = React.useCallback((reason) => {
    if (!hydrated) return;
    console.log(`[App] OS page wakeup (${reason}): requesting atomic resync`);
    setThrottled(false, { forceResync: true, reason });
  }, [hydrated, setThrottled]);

  usePageWakeup(handlePageWakeup);

  useEffect(() => {
    let script = null;

    if (debugToolsEnabled) {
      const initEruda = () => {
        if (window.eruda && !window.__momentumDebugToolsActive) {
          window.eruda.init();
          window.__momentumDebugToolsActive = true;
        }
      };

      if (window.eruda) {
        initEruda();
      } else {
        const existingScript = document.querySelector('script[src*="eruda"]');
        if (!existingScript) {
          script = document.createElement('script');
          script.src = 'https://cdn.jsdelivr.net/npm/eruda';
          script.async = true;
          script.onload = initEruda;
          document.body.appendChild(script);
        }
      }
    }

    return () => {
      if (window.__momentumDebugToolsActive && window.eruda && typeof window.eruda.destroy === 'function') {
        window.eruda.destroy();
        window.__momentumDebugToolsActive = false;
      }
    };
  }, [debugToolsEnabled]);

  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showGuideBook, setShowGuideBook] = useState(false);
  const [guideBookSection, setGuideBookSection] = useState(null);

  useEffect(() => {
    installGlobalTapGuard();
    const uninstallNav = installNavigationTracker();
    const toggleShortcuts = () => setShowShortcuts(prev => !prev);
    const openGuideBook = (e) => {
      const nextSection = e?.detail?.sectionId || null;
      setGuideBookSection(nextSection);
      setShowGuideBook(true);
    };
    const toggleGuideBook = () => setShowGuideBook(prev => !prev);
    const handleStorageSync = (e) => {
      if (e.key === VIEW_MODE_STORAGE_KEY) {
        const nextMode = normalizeViewMode(e.newValue, 'full');
        applyViewModeAttribute(nextMode);
        useTradingStore.setState({ viewMode: nextMode });
      }
    };
    window.addEventListener('toggle-shortcuts', toggleShortcuts);
    window.addEventListener('open-guide-book', openGuideBook);
    window.addEventListener('toggle-guide-book', toggleGuideBook);
    window.addEventListener('storage', handleStorageSync);
    return () => {
      uninstallNav();
      window.removeEventListener('toggle-shortcuts', toggleShortcuts);
      window.removeEventListener('open-guide-book', openGuideBook);
      window.removeEventListener('toggle-guide-book', toggleGuideBook);
      window.removeEventListener('storage', handleStorageSync);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
        e.target.blur();
        return;
      }

      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;

      if (e.key === '1' || e.key.toLowerCase() === 'c') navigateTo('#/');
      if (e.key === '2' || e.key.toLowerCase() === 't') navigateTo('#/trades');
      if (e.key === '3' || e.key.toLowerCase() === 'h') navigateTo('#/history');
      if (e.key === '4') navigateTo('#/settings');
      if (e.key === '5' || e.key.toLowerCase() === 'b') navigateTo('#/bnf');
      if (e.key.toLowerCase() === 's') window.dispatchEvent(new Event('toggle-scanner'));
      if (e.key.toLowerCase() === 'v' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        useTradingStore.getState().cycleViewMode?.();
      }
      if (e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setShowGuideBook(prev => !prev);
      }
      if (e.key === '?') {
        e.preventDefault();
        setShowShortcuts(prev => !prev);
      }
      if (e.key === '/') {
        e.preventDefault();
        const isVisible = (el) => el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.offsetParent !== null);
        const searchInputs = Array.from(document.querySelectorAll('input[placeholder*="Search"], input[inputmode="search"]'));
        const visibleSearchInput = searchInputs.find(isVisible);
        if (visibleSearchInput) {
          visibleSearchInput.focus();
          visibleSearchInput.select();
          return;
        }
        const searchTriggers = Array.from(document.querySelectorAll('[data-search-trigger="true"]'));
        const visibleTrigger = searchTriggers.find(isVisible);
        if (visibleTrigger) {
          visibleTrigger.click();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const [view, setView] = useState(getViewFromHash);

  useEffect(() => {
    const handleRouteChange = () => {
      setView(getViewFromHash());
      setShowShortcuts(false);
      setShowGuideBook(false);
      window.scrollTo({ top: 0, behavior: 'instant' });
    };
    window.addEventListener('hashchange', handleRouteChange);
    window.addEventListener('popstate', handleRouteChange);
    return () => {
      window.removeEventListener('hashchange', handleRouteChange);
      window.removeEventListener('popstate', handleRouteChange);
    };
  }, []);

  useEffect(() => {
    syncSeoHead(view);
  }, [view]);

  useEffect(() => {
    if (!hydrated) return;

    const controller = new AbortController();

    let retryTimer = null;

    const reqGen = getEngineGeneration();
    const reqEngine = getSelectedEngine();

    async function checkStatus(retryCount = 0) {
      if (reqGen !== getEngineGeneration() || getSelectedEngine() !== reqEngine) return;
      try {
        const reqStartedAt = Date.now();
        const res = await sessionAPI.status({ signal: controller.signal });
        if (controller.signal.aborted || reqGen !== getEngineGeneration() || getSelectedEngine() !== reqEngine) return;

        const currentState = useTradingStore.getState();
        if (!currentState.acceptRestStatus(reqStartedAt, res.data?._serverTs)) {
          if (currentState.isSyncingOnResume || !currentState.initialStatusLoaded) currentState.sync();
          return;
        }
        const running = !!res.data.running;
        const incomingSid = res.data.strategyId || res.data.strategy_id || null;

        updateStats({
          ...res.data,
          _authoritative: true,
          running,
          sessionActive: running,
          strategyId: incomingSid,
          lastSession: res.data.lastSession,
          realizedPnl: res.data.realizedPnl ?? res.data.realized_pnl,
          activePnl: res.data.activePnl ?? res.data.active_pnl,
          totalPnl: res.data.totalPnl ?? res.data.total_pnl,
          totalEstPnlToRealize: res.data.totalEstPnlToRealize ?? res.data.total_est_pnl_to_realize,
          entryCount: res.data.stats?.entryCount,
          hitCount: res.data.stats?.hitCount,
          activeTrades: res.data.activeTrades,
          variantStats: res.data.variant_stats,
          scannerResults: res.data.scannerResults,
          activeWindows: res.data.activeWindows,
          tradeHistory: res.data.history,
          config: res.data.config,
        });

        if (running) {
          useTradingStore.getState().connectWS();
        } else if (currentState.sessionActive) {
          // BOLT: Defensive Termination Guard.
          // Only force clear if the backend is DEFINITIVELY stopped.
          if (res.data.status === 'stopped' || res.data.running === false) {
             console.log("[App] Backend confirmed session stopped. Clearing local session state.");
             setSessionActive(false, null);
          }
        }
      } catch (e) {
        if (reqGen !== getEngineGeneration() || getSelectedEngine() !== reqEngine) return;
        if (!controller.signal.aborted && e.name !== 'CanceledError' && e.code !== 'ERR_CANCELED') {
          const httpStatus = e?.response?.status;
          const isTransient = e?.code === 'ECONNABORTED' || e?.code === 'ETIMEDOUT' || e?.code === 'ERR_NETWORK' || /timeout/i.test(String(e?.message || ''));
          const isOfflineOrHidden = (typeof navigator !== 'undefined' && navigator.onLine === false) || (typeof document !== 'undefined' && document.hidden);
          if (httpStatus >= 400 && httpStatus < 500) {
            useTradingStore.setState({ initialStatusLoaded: true });
          } else if (isOfflineOrHidden) {
            console.warn('[App] Initial status check paused while offline/backgrounded');
            useTradingStore.setState({ initialStatusLoaded: true });
          } else if (retryCount < 8) {
            retryTimer = setTimeout(() => {
              if (!controller.signal.aborted && reqGen === getEngineGeneration() && getSelectedEngine() === reqEngine) {
                checkStatus(retryCount + 1);
              }
            }, 1500);
          } else {
            if (isTransient) {
              console.warn('[App] Initial status check timed out after retries:', e?.message || e);
            } else {
              console.error("Failed to fetch session status", e);
            }
            useTradingStore.setState({ initialStatusLoaded: true });
          }
        }
      }
    }
    checkStatus();

    return () => {
      controller.abort();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [hydrated, setSessionActive, updateStats]);

  const renderView = () => {
    if (!hydrated) return <LoadingView view={view} />;

    if (view.startsWith('trade/')) {
      const id = safeDecodeURIComponent(view.slice('trade/'.length));
      return <TradeDetailView tradeId={id} />;
    }
    if (view.startsWith('strategy/')) {
      const label = safeDecodeURIComponent(view.slice('strategy/'.length));
      return <DashboardView initialStrategy={label} />;
    }

    switch (view) {
      case 'cockpit': return <DashboardView />;
      case 'trades': return <TradesView />;
      case 'history': return <HistoryView />;
      case 'bnf': return <BnfStrategyView />;
      case 'settings': return <SettingsView />;
      default: return <DashboardView />;
    }
  };

  const selectedStrategy = view.startsWith('strategy/')
    ? safeDecodeURIComponent(view.slice('strategy/'.length))
    : null;

  const selectedEngine = useSelectedEngine();
  const tradingMode = selectedEngine || configTradingMode;

  const routeGroupKey = view.startsWith('strategy/')
    ? 'cockpit'
    : view.startsWith('trade/')
      ? `trade:${view}`
      : view;

  return (
    <MotionConfig reducedMotion="user">
      <LayoutGroup id="momentum-cockpit-motion">
        <TooltipProvider delayDuration={200} skipDelayDuration={0}>
          <AuthOverlay />
          <ShortcutsModal isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />
          {showGuideBook && (
            <Suspense fallback={null}>
              <GuideBookModal
                isOpen={showGuideBook}
                initialSectionId={guideBookSection}
                onClose={() => setShowGuideBook(false)}
              />
            </Suspense>
          )}
          <GlobalToaster />
          <div className="min-h-screen max-w-full overflow-x-clip bg-background text-text font-sans selection:bg-accent selection:text-on-accent">
            <div
              aria-hidden="true"
              className={`fixed top-0 left-0 right-0 h-[3px] z-[100] transition-colors duration-300 ${
                tradingMode === 'paper'
                  ? 'bg-amber shadow-[0_2px_10px_rgba(245,166,35,0.45)]'
                  : tradingMode === 'testnet'
                    ? 'bg-purple/80 shadow-[0_2px_10px_rgba(168,85,247,0.35)]'
                    : 'bg-green/30'
              }`}
            />
            <Sidebar selected={selectedStrategy} activeRoute={view} />
            <div
              className={`min-h-screen min-w-0 max-w-full overflow-x-clip transition-[padding] duration-300 ease-[var(--ease-glide)] pt-[3px] ${
                sidebarCollapsed ? 'lg:pl-[80px]' : 'lg:pl-[260px]'
              }`}
            >
              <PersistentAlertBanner />
              <Suspense fallback={<LoadingView view={view} />}>
                <SmoothSwap contentKey={routeGroupKey} duration={0.2} yOffset={0}>
                  {renderView()}
                </SmoothSwap>
              </Suspense>
            </div>
            <BottomNav selected={selectedStrategy} activeRoute={view} />
          </div>
        </TooltipProvider>
      </LayoutGroup>
    </MotionConfig>
  );
};

const container = document.getElementById('root');
if (container) {
  if (!container._reactRoot) {
    container._reactRoot = createRoot(container);
  }
  container._reactRoot.render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );

  // Register service worker for offline shell caching (network-first for dev modules, precached assets in prod)
  if ('serviceWorker' in navigator) {
    const registerSw = () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('SW registration failed: ', err);
      });
    };
    if (document.readyState === 'complete') {
      registerSw();
    } else {
      window.addEventListener('load', registerSw, { once: true });
    }
  }
}
