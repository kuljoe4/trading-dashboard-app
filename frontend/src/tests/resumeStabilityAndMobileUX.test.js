import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createResumeBarrier, createFrameCoalescer } from '../utils/resumeSyncGuard.js';
import { readFileOrModuleTree } from './_readModuleTree.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

const readRepoFile = (relPath) => readFileOrModuleTree(path.join(repoRoot, relPath));

// ---------------------------------------------------------------------------
// 1. Unit tests: Android Resume Sync Barrier & Monotonic Clock Guard
// ---------------------------------------------------------------------------

test('createResumeBarrier drops pre-resume buffered ephemeral frames until matching _resumeSeq status arrives', () => {
  const barrier = createResumeBarrier({ maxBarrierMs: 900 });
  const seq = barrier.beginResume(1000);
  assert.equal(seq, 1);

  // Buffered pre-resume tick, scanner, balance_update, and log frames are dropped
  assert.deepEqual(
    barrier.shouldAcceptFrame({ type: 'tick', _serverTs: 950, _seq: 10 }, 1050),
    { accept: false, reason: 'pre_resume_buffered_frame' }
  );
  assert.deepEqual(
    barrier.shouldAcceptFrame({ type: 'scanner', _serverTs: 960, _seq: 11 }, 1080),
    { accept: false, reason: 'pre_resume_buffered_frame' }
  );
  assert.deepEqual(
    barrier.shouldAcceptFrame({ type: 'balance_update', _serverTs: 970, _seq: 12 }, 1100),
    { accept: false, reason: 'pre_resume_buffered_frame' }
  );
  assert.deepEqual(
    barrier.shouldAcceptFrame({ type: 'log', message: 'old' }, 1120),
    { accept: false, reason: 'pre_resume_buffered_frame' }
  );

  // A _forced status from a concurrent set_focus_mode without _resumeSeq does not prematurely unlock
  assert.deepEqual(
    barrier.shouldAcceptFrame({ type: 'status', _forced: true, _serverTs: 1130, _seq: 13 }, 1130),
    { accept: false, reason: 'forced_status_during_barrier' }
  );

  // Authoritative status with matching _resumeSeq unlocks the barrier cleanly
  const unlockRes = barrier.shouldAcceptFrame(
    { type: 'status', _resumeSeq: 1, _serverTs: 1200, _seq: 20 },
    1200
  );
  assert.equal(unlockRes.accept, true);
  assert.equal(unlockRes.unlocked, true);

  // Subsequent fresh ticks are accepted, while out-of-order older ticks are rejected
  assert.equal(
    barrier.shouldAcceptFrame({ type: 'tick', _serverTs: 1250, _seq: 21 }, 1250).accept,
    true
  );
  assert.deepEqual(
    barrier.shouldAcceptFrame({ type: 'tick', _serverTs: 1180, _seq: 19 }, 1260),
    { accept: false, reason: 'stale_server_ts' }
  );
  assert.deepEqual(
    barrier.shouldAcceptFrame({ type: 'tick', _serverTs: 1250, _seq: 20 }, 1265),
    { accept: false, reason: 'stale_server_seq' }
  );
});

test('createResumeBarrier always passes critical lifecycle events and safely releases after maxBarrierMs', () => {
  const barrier = createResumeBarrier({ maxBarrierMs: 900 });
  barrier.beginResume(2000);

  for (const criticalType of ['trade_event', 'session_terminated', 'api_status', 'alert', 'gate']) {
    const res = barrier.shouldAcceptFrame({ type: criticalType }, 2100);
    assert.equal(res.accept, true, `${criticalType} must never be dropped during resume barrier`);
    assert.equal(res.reason, 'critical_passthrough');
  }

  // Still armed at 2800ms
  assert.equal(barrier.shouldAcceptFrame({ type: 'tick', _serverTs: 2800, _seq: 1 }, 2800).accept, false);

  // Safety timeout releases barrier at >= 900ms elapsed so live updates never wedge
  const released = barrier.shouldAcceptFrame({ type: 'tick', _serverTs: 2950, _seq: 2 }, 2950);
  assert.equal(released.accept, true);
  assert.equal(released.unlocked, true);
});

test('createResumeBarrier rejects stale REST /session/status snapshots older than live WebSocket state', () => {
  const barrier = createResumeBarrier();
  barrier.shouldAcceptFrame({ type: 'status', _serverTs: 5000, _seq: 50 }, 5000);

  // REST response with older server timestamp is dropped
  assert.equal(
    barrier.shouldAcceptRestStatus({ reqStartedAt: 4800, serverTs: 4900, lastAuthoritativeUpdateTs: 5000 }),
    false
  );

  // Legacy REST response without serverTs that started before a fresher WS update is dropped
  assert.equal(
    barrier.shouldAcceptRestStatus({ reqStartedAt: 4800, serverTs: null, lastAuthoritativeUpdateTs: 5000 }),
    false
  );

  // Fresh REST response unlocks pending resume barrier and updates server clock
  barrier.beginResume(5100);
  assert.equal(
    barrier.shouldAcceptRestStatus({ reqStartedAt: 5100, serverTs: 5200, lastAuthoritativeUpdateTs: 5000 }),
    true
  );
  assert.equal(barrier.getState().pendingResumeSeq, null);
  assert.equal(barrier.getState().lastServerTs, 5200);
});

// ---------------------------------------------------------------------------
// 2. Unit tests: rAF Frame Coalescer (latest-wins burst suppression)
// ---------------------------------------------------------------------------

test('createFrameCoalescer collapses a burst of rapid tick/scanner frames into one latest-wins commit', () => {
  let scheduledFn = null;
  let cancelledCount = 0;
  const committedTicks = [];
  const committedScanners = [];

  const coalescer = createFrameCoalescer({
    schedule: (fn) => {
      scheduledFn = fn;
      return 42;
    },
    cancel: () => {
      cancelledCount += 1;
      scheduledFn = null;
    },
    onTick: (payload) => committedTicks.push(payload),
    onScanner: (payload) => committedScanners.push(payload),
  });

  // Simulate 25 buffered ticks draining synchronously upon mobile Chrome unfreeze
  for (let i = 1; i <= 25; i++) {
    coalescer.enqueueTick({ type: 'tick', pnl: i * 10 }, 1000 + i);
  }
  coalescer.enqueueScanner({ type: 'scanner', pairs: ['BTCUSDT'] }, 1020);
  coalescer.enqueueScanner({ type: 'scanner', pairs: ['ETHUSDT', 'SOLUSDT'] }, 1026);

  assert.equal(coalescer.hasPending(), true);
  assert.equal(typeof scheduledFn, 'function');

  // Fire single animation frame flush
  scheduledFn();

  assert.equal(committedTicks.length, 1);
  assert.equal(committedTicks[0].pnl, 250);
  assert.equal(committedScanners.length, 1);
  assert.deepEqual(committedScanners[0].pairs, ['ETHUSDT', 'SOLUSDT']);
  assert.equal(coalescer.hasPending(), false);

  // clearPending cancels queued stale ticks when authoritative status arrives
  coalescer.enqueueTick({ type: 'tick', pnl: 999 }, 2000);
  coalescer.clearPending();
  assert.equal(coalescer.hasPending(), false);
  assert.equal(cancelledCount, 1);
  assert.equal(committedTicks.length, 1);
});

// ---------------------------------------------------------------------------
// 3. Source Contracts: Android Resume, Backpressure, CLS, & Mobile UX
// ---------------------------------------------------------------------------

test('Mobile Page Lifecycle and cold-hydration guard prevent Android resume value jumps', () => {
  const visSrc = readRepoFile('frontend/src/hooks/useVisibility.js');
  assert.match(visSrc, /addEventListener\('freeze'/);
  assert.match(visSrc, /addEventListener\('resume'/);
  assert.match(visSrc, /addEventListener\('pageshow'/);
  assert.match(visSrc, /export const usePageWakeup/);

  const mainSrc = readRepoFile('frontend/src/main.jsx');
  assert.doesNotMatch(mainSrc, /hasHydrated\(\)\s*\|\|\s*true/, 'Cold-hydration guard must not short-circuit with || true');
  assert.match(mainSrc, /usePageWakeup/);
  assert.match(mainSrc, /forceResync:\s*true/);

  const storeSrc = readRepoFile('frontend/src/store/trading.js');
  assert.match(storeSrc, /createResumeBarrier/);
  assert.match(storeSrc, /createFrameCoalescer/);
  assert.match(storeSrc, /shouldAcceptFrame/);
  assert.match(storeSrc, /shouldAcceptRestStatus/);
});

test('Backend and dev WS servers enforce TCP backpressure drops and unconditional _resumeSeq snapshot echo', () => {
  const prodServer = readRepoFile('backend/node/src/server.ts');
  assert.match(prodServer, /EPHEMERAL_BACKPRESSURE_BYTES/);
  assert.match(prodServer, /bufferedAmount\s*>\s*EPHEMERAL_BACKPRESSURE_BYTES/);
  assert.match(prodServer, /_resumeSeq/);
  assert.match(prodServer, /data\.resync\s*===\s*true/);

  const devServer = readRepoFile('server.ts');
  assert.match(devServer, /DEV_EPHEMERAL_BACKPRESSURE_BYTES/);
  assert.match(devServer, /bufferedAmount\s*>\s*DEV_EPHEMERAL_BACKPRESSURE_BYTES/);
  assert.match(devServer, /_resumeSeq/);
});

test('CLS loopholes are eliminated across font fallbacks, SmoothMotion, Dashboard, Analytics, and History', () => {
  const cssSrc = readRepoFile('frontend/src/index.css');
  assert.match(cssSrc, /Plus Jakarta Sans Fallback/);
  assert.match(cssSrc, /JetBrains Mono Fallback/);
  assert.match(cssSrc, /size-adjust:/);

  const smoothSrc = readRepoFile('frontend/src/components/ui/SmoothMotion.jsx');
  assert.match(smoothSrc, /document\.hidden/);
  assert.match(smoothSrc, /lastWakeupTsRef/);

  const dashSrc = readRepoFile('frontend/src/views/DashboardView.jsx');
  assert.match(dashSrc, /min-h-\[30px\]/);

  const analyticsSrc = readRepoFile('frontend/src/components/Analytics.jsx');
  assert.match(analyticsSrc, /id="strategy-calendar-view-container"[\s\S]*initial=\{false\}/);

  const historySrc = readRepoFile('frontend/src/views/HistoryView.jsx');
  assert.match(historySrc, /\(loading \|\| analyticsLoading\) \? \(\s*<ChartSkeleton height=\{340\} \/>/);
});

test('Analytics, SL Sensitivity, Adaptive Risk, and History views enforce mobile-first touch and responsive contracts', () => {
  const slSrc = readRepoFile('frontend/src/components/SlSensitivityPanel.jsx');
  assert.match(slSrc, /data-testid="sl-sensitivity-mobile-cards"/);
  assert.match(slSrc, /min-h-\[40px\]/);

  const riskSrc = readRepoFile('frontend/src/components/AdaptiveRiskVisualizer.jsx');
  assert.match(riskSrc, /touch-pan-x/);
  assert.match(riskSrc, /grid grid-cols-2 sm:flex/);

  const analyticsSrc = readRepoFile('frontend/src/components/Analytics.jsx');
  assert.match(analyticsSrc, /onTouchStart=/);
  assert.match(analyticsSrc, /touch-pan-y/);
  assert.match(analyticsSrc, /safe-area-inset-bottom/);

  const historySrc = readRepoFile('frontend/src/views/HistoryView.jsx');
  assert.match(historySrc, /safe-area-inset-bottom/);
  assert.match(historySrc, /grid-cols-2 sm:grid-cols-4 lg:grid-cols-7/);
  assert.match(historySrc, /min-w-\[38px\] min-h-\[38px\]/);

  const dashSrc = readRepoFile('frontend/src/views/DashboardView.jsx');
  assert.match(dashSrc, /data-testid="strategy-card"/);
  assert.match(dashSrc, /data-testid="strategy-card-list"/);
  assert.match(dashSrc, /grid-cols-2 sm:grid-cols-3 gap-x-3/);
  assert.match(dashSrc, /col-span-2 sm:col-span-1 flex flex-col/);
  assert.match(dashSrc, /min-w-\[40px\] min-h-\[40px\]/);
  assert.match(dashSrc, /min-h-\[58px\] sm:min-h-\[46px\]/);
});

test('Zero-reset immunity: backend emits activePnl/realizedPnl on variant_stats and live-priced session snapshots', () => {
  const variantSrc = readRepoFile('backend/node/src/engine/variant-analytics.service.ts');
  assert.match(variantSrc, /realizedPnl:\s*roundEight\(cPnl\)/);
  assert.match(variantSrc, /activePnl:\s*roundEight\(aPnl\)/);
  assert.match(variantSrc, /activeEstPnl:\s*roundTo\(aEstPnl,\s*2\)/);

  const broadcasterSrc = readRepoFile('backend/node/src/engine/engine-broadcaster.service.ts');
  assert.match(broadcasterSrc, /realizedPnl:\s*roundEight\(cPnl\)/);
  assert.match(broadcasterSrc, /activePnl:\s*roundEight\(a\.pnl\)/);
  assert.match(broadcasterSrc, /activeEstPnl:\s*roundTo\(a\.estPnlToRealize \|\| 0,\s*2\)/);

  const tsSrc = readRepoFile('backend/node/src/engine/trading_session.service.ts');
  assert.match(tsSrc, /broadcastSnapshot[\s\S]*tickerCache[\s\S]*serializeTrade\(t, this\.config!, livePrice\)/);
  assert.match(tsSrc, /totalEstPnlToRealize,/);

  const sessionSvcSrc = readRepoFile('backend/node/src/trading/session.service.ts');
  assert.match(sessionSvcSrc, /totalEstPnlToRealize:\s*effectiveEstPnlToRealize/);
  assert.match(sessionSvcSrc, /fallbackActivePnl/);
});

test('Zero-reset immunity: store seals reconnect barrier, unpriced trade fields, partial ticks, and atomic engine switch loading', () => {
  const storeSrc = readRepoFile('frontend/src/store/trading.js');
  // 1. ws.onopen arms resume barrier with resync + resumeSeq and re-syncs active focus subscriptions
  assert.match(storeSrc, /resumeBarrier\.beginResume\(Date\.now\(\)\)[\s\S]*type:\s*'set_active',\s*active:\s*true,\s*resync:\s*true,\s*resumeSeq/);
  assert.match(storeSrc, /_syncFocusToBackend\(\)/);
  // 2. normalizeTrade holds current_price and pnl_pct when incoming trade is unpriced zero
  assert.match(storeSrc, /const unpricedIncoming = !isTerminal && isTradeUnpricedZero\(t\) && toNumber\(p\.pnl, 0\) !== 0/);
  assert.match(storeSrc, /const resolvedCurrentPrice = \(holdTradeMetrics && unpricedIncoming/);
  // 3. switchEngine atomically sets loading flags when switching without warm cache
  assert.match(storeSrc, /historyLoading:\s*needsFreshDetailFetch && !hasHistoryInSnap/);
  assert.match(storeSrc, /sessionsLoading:\s*needsFreshDetailFetch && !hasSessionsInSnap/);
  assert.match(storeSrc, /isSyncingOnResume:\s*Boolean\(nextSnap\.sessionActive && needsFreshDetailFetch\)/);
  // 4. applyTickPayload guards control-only ticks and never overwrites temporal risk metrics with undefined
  assert.match(storeSrc, /const isControlOnlyTick =/);
  assert.match(storeSrc, /tradesInPeriod:\s*d\.tradesInPeriod \?\? st\.tradesInPeriod/);
  assert.match(storeSrc, /isSyncingOnResume:\s*isControlOnlyTick\s*\?\s*st\.isSyncingOnResume\s*:\s*\(?isUnpricedResumeTick/);
  // 5. reconcileLastKnownPnl derives variant activePnl from open trades and preserves totalRiskPct
  assert.match(storeSrc, /openActiveByLabel\[lbl\]/);
  assert.match(storeSrc, /totalRiskPct:\s*openCleared \? 0 : resolveNonZeroMetric/);
});

test('Zero-reset immunity: ViewHeader, StrategyDetailView, DashboardView, and TradesView never flash default zeros while loading', () => {
  const primitivesSrc = readRepoFile('frontend/src/components/ui/primitives.jsx');
  assert.match(primitivesSrc, /const coldUnhydrated = !initialStatusLoaded && !lastAuthoritativeUpdateTs/);

  const detailSrc = readRepoFile('frontend/src/views/StrategyDetailView.jsx');
  assert.match(detailSrc, /const coldUnhydrated = !initialStatusLoaded && !rawLastAuthoritativeUpdateTs/);
  assert.match(detailSrc, /const perfHistoryLoading = coldUnhydrated \|\| \(historyLoading && stratPerformance\.total === 0/);
  assert.match(detailSrc, /valueLoading=\{perfHistoryLoading\}/);
  assert.match(detailSrc, /valueLoading=\{coldUnhydrated\}/);

  const dashSrc = readRepoFile('frontend/src/views/DashboardView.jsx');
  assert.match(dashSrc, /const hasStratMetrics = Boolean\(stratMetrics && \(stratMetrics\.count > 0 \|\| stratMetrics\.wins > 0 \|\| stratMetrics\.losses > 0\)\)/);
  assert.match(dashSrc, /const pfText = s\.entryCount > 0 && hasStratMetrics \? Number\(pfVal\)\.toFixed\(2\) : '---'/);

  const tradesSrc = readRepoFile('frontend/src/views/TradesView.jsx');
  assert.match(tradesSrc, /\(isResuming \|\| \(activeTrades \|\| \[\]\)\.length > 0\) && safeNum\(lastKnownPnl\?\.totalPnl\) !== 0/);
});

test('Engine switch masking & bottom loading bar fix: isEngineSwitching masks stale values and isSyncing clears atomically', () => {
  const storeSrc = readRepoFile('frontend/src/store/trading.js');
  assert.match(storeSrc, /isEngineSwitching:\s*false/);
  assert.match(storeSrc, /isEngineSwitching:\s*!hasFreshCache/);
  assert.match(storeSrc, /activeSyncPromise === currentSyncPromise/);
  assert.match(storeSrc, /if \(isAuthoritative\) \{[\s\S]*merged\.isSyncing = false;[\s\S]*merged\.isEngineSwitching = false;/);

  const primitivesSrc = readRepoFile('frontend/src/components/ui/primitives.jsx');
  assert.match(primitivesSrc, /!initialStatusLoaded && !lastAuthoritativeUpdateTs \|\| isEngineSwitching/);

  const dashSrc = readRepoFile('frontend/src/views/DashboardView.jsx');
  assert.match(dashSrc, /!initialStatusLoaded && !lastAuthoritativeUpdateTs \|\| isEngineSwitching/);
  assert.match(dashSrc, /\{!isEngineSwitching && sessionActive \? \(/);
  assert.match(dashSrc, /isEngineSwitching=\{isEngineSwitching\}/);

  const detailSrc = readRepoFile('frontend/src/views/StrategyDetailView.jsx');
  assert.match(detailSrc, /!initialStatusLoaded && !rawLastAuthoritativeUpdateTs \|\| isEngineSwitching/);

  const tradesSrc = readRepoFile('frontend/src/views/TradesView.jsx');
  assert.match(tradesSrc, /!initialStatusLoaded && !lastAuthoritativeUpdateTs \|\| isEngineSwitching/);
  assert.match(tradesSrc, /\{isEngineSwitching \? \(\s*<ActiveTradesSkeleton count=\{2\} \/>/);

  const historySrc = readRepoFile('frontend/src/views/HistoryView.jsx');
  assert.match(historySrc, /useSelectedEngine/);
  assert.match(historySrc, /isEngineSwitching \|\| \(\(loading \|\| analyticsLoading\) && !currentAnalytics\)/);
  assert.match(historySrc, /\{isEngineSwitching \? \(\s*<HistorySessionsSkeleton count=\{3\} \/>/);
});


