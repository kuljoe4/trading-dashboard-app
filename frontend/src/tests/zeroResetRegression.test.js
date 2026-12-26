import '../store/mock-env.js';
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  useTradingStore,
  resolveSafeBalance,
  isTradeUnpricedZero,
  reconcileLastKnownPnl,
  resolveVariantStats,
  createEmptyLastKnownPnl,
} from '../store/trading.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../..');
const frontendPath = (...parts) => path.join(REPO_ROOT, 'frontend', ...parts);
const backendPath = (...parts) => path.join(REPO_ROOT, 'backend', ...parts);

describe('Zero-Resetting Prevention Across Events & Transitions', () => {
  beforeEach(() => {
    useTradingStore.setState({
      sessionActive: true,
      isSyncingOnResume: false,
      strategyId: 'sess-zero-guard-1',
      balance: 2500,
      activePnl: 120,
      realizedPnl: 80,
      totalPnl: 200,
      entryCount: 4,
      hitCount: 3,
      totalRiskPct: 2.5,
      totalSlUsed: 62.5,
      totalEstPnlToRealize: 45,
      activeTrades: [
        {
          id: 'trade-btc-1',
          symbol: 'BTCUSDT',
          direction: 'LONG',
          status: 'OPEN',
          entry_price: 50000,
          current_price: 51200,
          qty: 0.1,
          pnl: 120,
          pnl_pct: 2.4,
          rr: 1.5,
          max_rr: 2.1,
          max_rr_achieved: 2.1,
          min_rr_achieved: -0.35,
          est_pnl_to_realize: 45,
          exit_rr: 0.56,
        },
      ],
      variantStats: {
        'Alpha 5m': {
          totalPnl: 200,
          realizedPnl: 80,
          activePnl: 120,
          unrealizedPnl: 120,
          estPnlToRealize: 45,
          totalTrades: 4,
          openTrades: 1,
        },
      },
      lastKnownPnl: {
        ...createEmptyLastKnownPnl('sess-zero-guard-1'),
        realizedPnl: 80,
        activePnl: 120,
        totalPnl: 200,
        entryCount: 4,
        hitCount: 3,
        totalRiskPct: 2.5,
        totalSlUsed: 62.5,
        totalEstPnlToRealize: 45,
        trades: {
          'trade-btc-1': {
            pnl: 120,
            pnl_pct: 2.4,
            rr: 1.5,
            max_rr: 2.1,
            min_rr_achieved: -0.35,
            est_pnl_to_realize: 45,
            exit_rr: 0.56,
            current_price: 51200,
          },
        },
      },
    });
  });

  test('resolveSafeBalance blocks transient 0 payloads unless explicitly allowed', () => {
    assert.equal(resolveSafeBalance(0, 2500, false), 2500);
    assert.equal(resolveSafeBalance(null, 2500, false), 2500);
    assert.equal(resolveSafeBalance(2610.5, 2500, false), 2610.5);
    assert.equal(resolveSafeBalance(0, 2500, true), 0);
    assert.equal(resolveSafeBalance(0, 0, false), 0);
  });

  test('isTradeUnpricedZero detects unpriced _thin/_delta trades using fallback entry_price', () => {
    const prevTrade = { id: 't1', symbol: 'BTCUSDT', status: 'OPEN', entry_price: 50000, current_price: 51000, pnl: 100 };
    const thinZeroTrade = { _thin: true, id: 't1', symbol: 'BTCUSDT', status: 'OPEN', current_price: 0, pnl: 0 };
    const thinAtEntryTrade = { _thin: true, id: 't1', symbol: 'BTCUSDT', status: 'OPEN', current_price: 50000, pnl: 0 };
    const thinRealBreakEven = { _thin: true, id: 't1', symbol: 'BTCUSDT', status: 'OPEN', current_price: 50001, pnl: 0 };

    // Without fallback, missing entry_price couldn't be identified; with fallback it IS caught
    assert.equal(isTradeUnpricedZero(thinZeroTrade, prevTrade), true);
    assert.equal(isTradeUnpricedZero(thinAtEntryTrade, prevTrade), true);
    assert.equal(isTradeUnpricedZero(thinRealBreakEven, prevTrade), false);
  });

  test('updateStats preserves balance, monotonic entry/hit counts, thin trade PnL, and MFE/MAE bounds outside resume window', () => {
    useTradingStore.getState().updateStats({
      sessionActive: true,
      strategyId: 'sess-zero-guard-1',
      balance: 0,
      entryCount: 0,
      hitCount: 0,
      activeTrades: [
        {
          _thin: true,
          id: 'trade-btc-1',
          symbol: 'BTCUSDT',
          status: 'OPEN',
          current_price: 0,
          pnl: 0,
          rr: 0,
          max_rr: 0.4,
          max_rr_achieved: 0.4,
          min_rr_achieved: 0,
          est_pnl_to_realize: 0,
        },
      ],
    });

    const st = useTradingStore.getState();
    assert.equal(st.balance, 2500);
    assert.equal(st.entryCount, 4);
    assert.equal(st.hitCount, 3);
    assert.equal(st.activeTrades.length, 1);

    const t = st.activeTrades[0];
    assert.equal(t.pnl, 120);
    assert.equal(t.current_price, 51200);
    assert.equal(t.rr, 1.5);
    assert.equal(t.est_pnl_to_realize, 45);
    assert.equal(t.max_rr, 2.1);
    assert.equal(t.max_rr_achieved, 2.1);
    assert.equal(t.min_rr_achieved, -0.35);
  });

  test('updateStats still allows genuine balance updates and monotonic MFE/MAE expansion', () => {
    useTradingStore.getState().updateStats({
      sessionActive: true,
      strategyId: 'sess-zero-guard-1',
      balance: 2740,
      entryCount: 5,
      hitCount: 4,
      activeTrades: [
        {
          _thin: true,
          id: 'trade-btc-1',
          symbol: 'BTCUSDT',
          status: 'OPEN',
          current_price: 52000,
          pnl: 200,
          rr: 2.5,
          max_rr: 2.5,
          max_rr_achieved: 2.5,
          min_rr_achieved: -0.5,
          est_pnl_to_realize: 85,
        },
      ],
    });

    const st = useTradingStore.getState();
    assert.equal(st.balance, 2740);
    assert.equal(st.entryCount, 5);
    assert.equal(st.hitCount, 4);
    const t = st.activeTrades[0];
    assert.equal(t.pnl, 200);
    assert.equal(t.max_rr, 2.5);
    assert.equal(t.min_rr_achieved, -0.5);
  });

  test('reconcileLastKnownPnl holds cached PnL/risk/Est PnL during transient zero payloads', () => {
    const prev = useTradingStore.getState().lastKnownPnl;
    const next = reconcileLastKnownPnl({
      prevCache: prev,
      sessionId: 'sess-zero-guard-1',
      sessionActive: true,
      stopped: false,
      activeTrades: useTradingStore.getState().activeTrades,
      totalPnl: 0,
      realizedPnl: 0,
      activePnl: 0,
      entryCount: 0,
      hitCount: 0,
      totalRiskPct: 0,
      totalSlUsed: 0,
      totalEstPnlToRealize: 0,
      holdZero: true,
    });

    assert.equal(next.totalPnl, 200);
    assert.equal(next.realizedPnl, 80);
    assert.equal(next.activePnl, 120);
    assert.equal(next.entryCount, 4);
    assert.equal(next.hitCount, 3);
    assert.equal(next.totalRiskPct, 2.5);
    assert.equal(next.totalSlUsed, 62.5);
    assert.equal(next.totalEstPnlToRealize, 45);
  });

  test('partial-unpriced base + priced variant snapshot preserves base PnL and combined Active P&L (165, not 45)', () => {
    const baseLabel = 'Quant Noise-Band';
    const variantLabel = 'Quant Aggressive';
    const basePrevTrade = {
      id: 'trade-base-1',
      symbol: 'BTCUSDT',
      strategy_label: baseLabel,
      status: 'OPEN',
      entry_price: 50000,
      current_price: 51200,
      pnl: 120,
      est_pnl_to_realize: 45,
      rr: 1.5,
    };
    const variantPrevTrade = {
      id: 'trade-var-1',
      symbol: 'ETHUSDT',
      strategy_label: variantLabel,
      status: 'OPEN',
      entry_price: 3000,
      current_price: 3045,
      pnl: 45,
      est_pnl_to_realize: 20,
      rr: 0.9,
    };

    const prevCache = {
      ...createEmptyLastKnownPnl('sess-multi-1'),
      realizedPnl: 80,
      activePnl: 165,
      totalPnl: 245,
      entryCount: 6,
      hitCount: 4,
      trades: {
        'trade-base-1': { pnl: 120, est_pnl_to_realize: 45, current_price: 51200, rr: 1.5 },
        'trade-var-1': { pnl: 45, est_pnl_to_realize: 20, current_price: 3045, rr: 0.9 },
      },
      variants: {
        [baseLabel]: { realizedPnl: 50, activePnl: 120, totalPnl: 170, entryCount: 4, hitCount: 3 },
        [variantLabel]: { realizedPnl: 30, activePnl: 45, totalPnl: 75, entryCount: 2, hitCount: 1 },
      },
    };

    const partialTrades = [
      { id: 'trade-base-1', symbol: 'BTCUSDT', strategy_label: baseLabel, status: 'OPEN', entry_price: 50000, current_price: 0, pnl: 0, est_pnl_to_realize: 0 },
      { id: 'trade-var-1', symbol: 'ETHUSDT', strategy_label: variantLabel, status: 'OPEN', entry_price: 3000, current_price: 3045, pnl: 45, est_pnl_to_realize: 20 },
    ];

    const reconciled = reconcileLastKnownPnl({
      prevCache,
      sessionId: 'sess-multi-1',
      sessionActive: true,
      stopped: false,
      activeTrades: partialTrades,
      totalPnl: 125,
      realizedPnl: 80,
      activePnl: 45,
      entryCount: 6,
      hitCount: 4,
      holdZero: false,
    });

    assert.equal(reconciled.activePnl, 165);
    assert.equal(reconciled.variants[baseLabel].activePnl, 120);
    assert.equal(reconciled.variants[variantLabel].activePnl, 45);
    assert.equal(reconciled.totalPnl, 245);

    const nextVariantStats = resolveVariantStats(
      {
        [baseLabel]: { realizedPnl: 0, activePnl: 0, unrealizedPnl: 0, totalPnl: 0, entryCount: 0, hitCount: 0 },
        [variantLabel]: { realizedPnl: 30, activePnl: 45, unrealizedPnl: 45, totalPnl: 75, entryCount: 2, hitCount: 1 },
      },
      {
        [baseLabel]: { realizedPnl: 50, activePnl: 120, unrealizedPnl: 120, totalPnl: 170, entryCount: 4, hitCount: 3 },
        [variantLabel]: { realizedPnl: 30, activePnl: 45, unrealizedPnl: 45, totalPnl: 75, entryCount: 2, hitCount: 1 },
      },
      false,
      { activeTrades: partialTrades, baseLabel }
    );

    assert.equal(nextVariantStats[baseLabel].activePnl, 120);
    assert.equal(nextVariantStats[baseLabel].realizedPnl, 50);
    assert.equal(nextVariantStats[variantLabel].activePnl, 45);

    useTradingStore.setState({
      sessionActive: true,
      isSyncingOnResume: false,
      strategyId: 'sess-multi-1',
      config: { strategy_label: baseLabel, strategy_variants: [{ strategy_label: variantLabel, enabled: true }] },
      activePnl: 165,
      realizedPnl: 80,
      totalPnl: 245,
      activeTrades: [basePrevTrade, variantPrevTrade],
      variantStats: {
        [baseLabel]: { realizedPnl: 50, activePnl: 120, unrealizedPnl: 120, totalPnl: 170, entryCount: 4, hitCount: 3 },
        [variantLabel]: { realizedPnl: 30, activePnl: 45, unrealizedPnl: 45, totalPnl: 75, entryCount: 2, hitCount: 1 },
      },
      lastKnownPnl: prevCache,
    });

    useTradingStore.getState().updateStats({
      sessionActive: true,
      strategyId: 'sess-multi-1',
      activePnl: 45,
      realizedPnl: 80,
      totalPnl: 125,
      activeTrades: partialTrades,
      variantStats: {
        [baseLabel]: { realizedPnl: 0, activePnl: 0, unrealizedPnl: 0, totalPnl: 0, entryCount: 0, hitCount: 0 },
        [variantLabel]: { realizedPnl: 30, activePnl: 45, unrealizedPnl: 45, totalPnl: 75, entryCount: 2, hitCount: 1 },
      },
    });

    const st = useTradingStore.getState();
    assert.equal(st.activePnl, 165);
    assert.equal(st.variantStats[baseLabel].activePnl, 120);
    assert.equal(st.variantStats[variantLabel].activePnl, 45);
    assert.equal(st.activeTrades.find(t => t.id === 'trade-base-1')?.pnl, 120);
    assert.equal(st.activeTrades.find(t => t.id === 'trade-var-1')?.pnl, 45);
  });

  test('DashboardView recomputes totalActivePnl after restoring per-label PnL and uses firstNonZero', () => {
    const dashboardSrc = fs.readFileSync(frontendPath('src/views/DashboardView.jsx'), 'utf8');
    assert.match(dashboardSrc, /const firstNonZero = \(\.\.\.vals\) =>/);
    assert.match(dashboardSrc, /const normalizeStrategyLabel = \(rawLabel, baseLabel, enabledVariantLabels\) =>/);
    assert.match(dashboardSrc, /if \(restoredAnyLabelPnl\) \{\s*let recomputedTotal = 0;[\s\S]*?totPnl = recomputedTotal;/);
    assert.doesNotMatch(dashboardSrc, /safeVariantStats\[label\]\?\.activePnl \?\?\s*safeVariantStats\[label\]\?\.unrealizedPnl/);
  });

  test('BacktestPanel KPI sub-labels stay concise and AdaptiveRiskVisualizer folds Kelly f* inline', () => {
    const backtestSrc = fs.readFileSync(frontendPath('src/components/BacktestPanel.jsx'), 'utf8');
    const adaptiveSrc = fs.readFileSync(frontendPath('src/components/AdaptiveRiskVisualizer.jsx'), 'utf8');
    assert.match(backtestSrc, /subValue=\{`\$\{results\.wins\}W \/ \$\{results\.losses\}L · \$\{results\.totalTrades\}T`\}/);
    assert.match(backtestSrc, /Base \$\$\{Number\(results\.startingBalance \|\| 0\)\.toLocaleString/);
    assert.match(adaptiveSrc, /Cap \{\(activeBucket\.effectiveMaxTotalRiskPct \?\? s\.baseMaxTotalRiskPct\)\.toFixed\(1\)\}%[\s\S]*?f\* \{activeBucket\.fullKellyPct\.toFixed\(1\)\}%[\s\S]*?<\/span>/);
  });

  test('leave and resume holds all strategies when _resumeSeq status returns unconfirmed empty activeTrades', () => {
    const baseLabel = 'Quant Noise-Band';
    const variantLabel = 'Quant Aggressive';
    const sent = [];
    const fakeWs = {
      readyState: 1, // OPEN
      send: (raw) => sent.push(JSON.parse(raw)),
      close: () => {},
    };
    const origWebSocket = globalThis.WebSocket;
    const origWindow = globalThis.window;
    globalThis.window = {
      location: { protocol: 'https:', hostname: 'localhost', host: 'localhost:3000' },
    };
    globalThis.WebSocket = class FakeWebSocket {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
        this.send = fakeWs.send;
        this.close = fakeWs.close;
      }
    };
    try {
      const initialTs = Date.now() - 10_000;
      useTradingStore.setState({
        ws: null,
        sessionActive: true,
        isThrottled: false,
        isSyncingOnResume: false,
        strategyId: 'sess-leave-resume-1',
        lastAuthoritativeUpdateTs: initialTs,
        _lastFocusChangeTs: 0,
        balance: 5000,
        realizedPnl: 100,
        activePnl: 165,
        totalPnl: 265,
        totalRiskPct: 3.2,
        totalSlUsed: 160,
        totalEstPnlToRealize: 70,
        entryCount: 6,
        hitCount: 4,
        config: {
          strategy_label: baseLabel,
          strategy_variants: [{ strategy_label: variantLabel, enabled: true }],
        },
        activeTrades: [
          { id: 't-base', symbol: 'BTCUSDT', strategy_label: baseLabel, status: 'OPEN', entry_price: 50000, current_price: 51200, pnl: 120, est_pnl_to_realize: 45, risk_usdt: 80 },
          { id: 't-var', symbol: 'ETHUSDT', strategy_label: variantLabel, status: 'OPEN', entry_price: 3000, current_price: 3045, pnl: 45, est_pnl_to_realize: 25, risk_usdt: 80 },
        ],
        variantStats: {
          [baseLabel]: { realizedPnl: 60, activePnl: 120, unrealizedPnl: 120, totalPnl: 180, activeEstPnl: 45, totalEstPnlToRealize: 105, totalRiskPct: 1.6, entryCount: 4, hitCount: 3, activeTradeCount: 1 },
          [variantLabel]: { realizedPnl: 40, activePnl: 45, unrealizedPnl: 45, totalPnl: 85, activeEstPnl: 25, totalEstPnlToRealize: 65, totalRiskPct: 1.6, entryCount: 2, hitCount: 1, activeTradeCount: 1 },
        },
        lastKnownPnl: {
          ...createEmptyLastKnownPnl('sess-leave-resume-1'),
          realizedPnl: 100,
          activePnl: 165,
          totalPnl: 265,
          entryCount: 6,
          hitCount: 4,
          totalRiskPct: 3.2,
          totalSlUsed: 160,
          totalEstPnlToRealize: 70,
          trades: {
            't-base': { pnl: 120, est_pnl_to_realize: 45, entry_price: 50000, current_price: 51200 },
            't-var': { pnl: 45, est_pnl_to_realize: 25, entry_price: 3000, current_price: 3045 },
          },
          variants: {
            [baseLabel]: { realizedPnl: 60, activePnl: 120, totalPnl: 180, activeEstPnl: 45, totalEstPnlToRealize: 105, totalRiskPct: 1.6, entryCount: 4, hitCount: 3 },
            [variantLabel]: { realizedPnl: 40, activePnl: 45, totalPnl: 85, activeEstPnl: 25, totalEstPnlToRealize: 65, totalRiskPct: 1.6, entryCount: 2, hitCount: 1 },
          },
        },
      });

      // Connect WS so onmessage handler is wired
      useTradingStore.getState().connectWS();
      const wsInstance = useTradingStore.getState().ws;
      wsInstance.onmessage({ data: JSON.stringify({ type: 'status', running: true, strategyId: 'sess-leave-resume-1', _serverTs: initialTs }) });

      // Simulate leaving the app and resuming
      useTradingStore.getState().setThrottled(true);
      useTradingStore.getState().setThrottled(false, { forceResync: true });
      const resyncMsg = sent.find((m) => m.type === 'set_active' && m.resync === true);
      assert.ok(resyncMsg && typeof resyncMsg.resumeSeq === 'number', 'resume must send set_active with resumeSeq');

      // Backend echoes _resumeSeq with transiently empty activeTrades and unchanged realized/entryCount
      const beforeEmptyTs = useTradingStore.getState().lastAuthoritativeUpdateTs;
      wsInstance.onmessage({
        data: JSON.stringify({
          type: 'status',
          _resumeSeq: resyncMsg.resumeSeq,
          _serverTs: Date.now(),
          running: true,
          strategyId: 'sess-leave-resume-1',
          realizedPnl: 100,
          activePnl: 0,
          totalPnl: 100,
          totalRiskPct: 0,
          totalSlUsed: 0,
          totalEstPnlToRealize: 0,
          stats: { entryCount: 6, hitCount: 4 },
          activeTrades: [],
          variant_stats: undefined,
        }),
      });

      let st = useTradingStore.getState();
      assert.equal(st.activeTrades.length, 2, 'must hold open trades on unconfirmed empty _resumeSeq status');
      assert.equal(st.activePnl, 165, 'must preserve combined activePnl');
      assert.equal(st.totalPnl, 265, 'must preserve totalPnl');
      assert.equal(st.variantStats[baseLabel].activePnl, 120, 'must preserve base strategy activePnl');
      assert.equal(st.variantStats[variantLabel].activePnl, 45, 'must preserve variant strategy activePnl');
      assert.equal(st.lastKnownPnl.variants[baseLabel].activePnl, 120);
      assert.equal(st.lastKnownPnl.variants[variantLabel].activePnl, 45);
      assert.equal(st.isSyncingOnResume, true, 'must stay syncing until confirmed');
      assert.equal(st.lastAuthoritativeUpdateTs, beforeEmptyTs, 'must not suppress 2.5s safety sync');

      // Now simulate confirmed closure evidence (realizedPnl changed) on empty _resumeSeq status
      wsInstance.onmessage({
        data: JSON.stringify({
          type: 'status',
          _resumeSeq: resyncMsg.resumeSeq,
          _serverTs: Date.now() + 50,
          running: true,
          strategyId: 'sess-leave-resume-1',
          realizedPnl: 280,
          activePnl: 0,
          totalPnl: 280,
          totalRiskPct: 0,
          totalSlUsed: 0,
          totalEstPnlToRealize: 0,
          stats: { entryCount: 6, hitCount: 5 },
          activeTrades: [],
          variant_stats: {
            [baseLabel]: { realizedPnl: 190, activePnl: 0, totalPnl: 190, activeEstPnl: 0, totalEstPnlToRealize: 190, totalRiskPct: 0, entryCount: 4, hitCount: 4, activeTradeCount: 0 },
            [variantLabel]: { realizedPnl: 90, activePnl: 0, totalPnl: 90, activeEstPnl: 0, totalEstPnlToRealize: 90, totalRiskPct: 0, entryCount: 2, hitCount: 1, activeTradeCount: 0 },
          },
        }),
      });

      st = useTradingStore.getState();
      assert.equal(st.activeTrades.length, 0, 'confirmed empty _resumeSeq status must clear trades');
      assert.equal(st.activePnl, 0);
      assert.equal(st.totalPnl, 280);
      assert.equal(st.variantStats[baseLabel].activePnl, 0);
      assert.equal(st.variantStats[variantLabel].activePnl, 0);
      assert.equal(st.isSyncingOnResume, false);
    } finally {
      useTradingStore.getState().disconnectWS?.();
      globalThis.WebSocket = origWebSocket;
      if (origWindow === undefined) delete globalThis.window;
      else globalThis.window = origWindow;
    }
  });

  test('thin unpriced trades missing entry_price keep lastKnownPnl and custom baseLabel caches untagged trades', () => {
    const customBase = 'Quant Noise-Band';
    const prevCache = {
      ...createEmptyLastKnownPnl('sess-thin-1'),
      realizedPnl: 50,
      activePnl: 120,
      totalPnl: 170,
      trades: {
        't-untagged': { pnl: 120, est_pnl_to_realize: 40, entry_price: 50000, current_price: 51200, rr: 1.4 },
      },
      variants: {
        [customBase]: { realizedPnl: 50, activePnl: 120, totalPnl: 170, activeEstPnl: 40, entryCount: 3, hitCount: 2 },
      },
    };
    // Incoming _thin trade has NO entry_price, current_price 0, pnl 0, and NO strategy_label
    const thinUntagged = [{ _thin: true, id: 't-untagged', symbol: 'BTCUSDT', status: 'OPEN', current_price: 0, pnl: 0, est_pnl_to_realize: 0 }];
    const nextCache = reconcileLastKnownPnl({
      prevCache,
      sessionId: 'sess-thin-1',
      sessionActive: true,
      activeTrades: thinUntagged,
      variantStats: {
        [customBase]: { realizedPnl: 50, activePnl: 0, totalPnl: 50, activeEstPnl: 0, entryCount: 3, hitCount: 2 },
      },
      totalPnl: 50,
      realizedPnl: 50,
      activePnl: 0,
      holdZero: false,
      baseLabel: customBase,
    });

    assert.equal(nextCache.trades['t-untagged'].pnl, 120, 'must not overwrite cached pnl with 0 for _thin trade missing entry_price');
    assert.equal(nextCache.trades['t-untagged'].entry_price, 50000, 'must retain entry_price in cache');
    assert.equal(nextCache.activePnl, 120);
    assert.equal(nextCache.variants[customBase].activePnl, 120, 'untagged trade must guard custom baseLabel');

    const nextVs = resolveVariantStats(
      { [customBase]: { realizedPnl: 50, activePnl: 0, totalPnl: 50, entryCount: 3, hitCount: 2 } },
      { [customBase]: { realizedPnl: 50, activePnl: 120, totalPnl: 170, entryCount: 3, hitCount: 2 } },
      false,
      { activeTrades: thinUntagged, baseLabel: customBase, cachedTrades: prevCache.trades }
    );
    assert.equal(nextVs[customBase].activePnl, 120);
  });

  test('store and backend zero-price guards remain intact', () => {
    const storeSrc = fs.readFileSync(frontendPath('src/store/trading.js'), 'utf8');
    assert.match(storeSrc, /const prevPrewarmStrategyId = base\.strategyId;[\s\S]*?const isSamePrewarmSession = Boolean\(sid && prevPrewarmStrategyId && sid === prevPrewarmStrategyId\);/);
    assert.match(storeSrc, /hasEmptyResumeClosureEvidence/);
    assert.match(storeSrc, /isUnconfirmedEmptyResumeStatus/);

    const tickerSrc = fs.readFileSync(backendPath('node/src/engine/ticker_cache.service.ts'), 'utf8');
    assert.match(tickerSrc, /Number\.isFinite\(mp\) && mp > 0\) return mp/);
    assert.match(tickerSrc, /Number\.isFinite\(p\) && p > 0 \? p : null/);

    const broadcasterSrc = fs.readFileSync(backendPath('node/src/engine/engine-broadcaster.service.ts'), 'utf8');
    assert.match(broadcasterSrc, /currentPrice <= 0\) && prevTrade && prevTrade\.current_price > 0/);

    const tsSrc = fs.readFileSync(backendPath('node/src/engine/trading_session.service.ts'), 'utf8');
    assert.match(tsSrc, /Number\(cachedPrice\) > 0 \? Number\(cachedPrice\) : undefined/);
  });

  test('authoritative REST updateStats holds cached trades and PnL on unconfirmed empty startup/resume status', () => {
    const beforeTs = Date.now() - 5000;
    useTradingStore.setState({
      isSyncingOnResume: true,
      initialStatusLoaded: false,
      lastAuthoritativeUpdateTs: beforeTs,
    });

    useTradingStore.getState().updateStats({
      _authoritative: true,
      running: true,
      sessionActive: true,
      strategyId: 'sess-zero-guard-1',
      realizedPnl: 80,
      activePnl: 0,
      totalPnl: 80,
      entryCount: 4,
      hitCount: 3,
      totalRiskPct: 0,
      totalSlUsed: 0,
      totalEstPnlToRealize: 0,
      activeTrades: [],
      variantStats: {
        'Alpha 5m': { totalPnl: 80, realizedPnl: 80, activePnl: 0, unrealizedPnl: 0, estPnlToRealize: 0, entryCount: 4, hitCount: 3, activeTradeCount: 0 },
      },
    });

    let st = useTradingStore.getState();
    assert.equal(st.activeTrades.length, 1, 'must hold cached open trades on unconfirmed empty startup REST status');
    assert.equal(st.activePnl, 120, 'must preserve activePnl');
    assert.equal(st.totalPnl, 200, 'must preserve totalPnl');
    assert.equal(st.totalRiskPct, 2.5, 'must preserve totalRiskPct');
    assert.equal(st.totalEstPnlToRealize, 45, 'must preserve totalEstPnlToRealize');
    assert.equal(st.variantStats['Alpha 5m'].activePnl, 120, 'must preserve variant activePnl');
    assert.equal(st.isSyncingOnResume, true, 'must stay syncing until confirmed');
    assert.equal(st.lastAuthoritativeUpdateTs, beforeTs, 'must not advance lastAuthoritativeUpdateTs');

    // Now send authoritative empty status WITH closure evidence (realizedPnl changed)
    useTradingStore.getState().updateStats({
      _authoritative: true,
      running: true,
      sessionActive: true,
      strategyId: 'sess-zero-guard-1',
      realizedPnl: 200,
      activePnl: 0,
      totalPnl: 200,
      entryCount: 4,
      hitCount: 4,
      totalRiskPct: 0,
      totalSlUsed: 0,
      totalEstPnlToRealize: 0,
      activeTrades: [],
      variantStats: {
        'Alpha 5m': { totalPnl: 200, realizedPnl: 200, activePnl: 0, unrealizedPnl: 0, estPnlToRealize: 0, entryCount: 4, hitCount: 4, activeTradeCount: 0 },
      },
    });

    st = useTradingStore.getState();
    assert.equal(st.activeTrades.length, 0, 'confirmed empty REST status must clear open trades');
    assert.equal(st.activePnl, 0);
    assert.equal(st.realizedPnl, 200);
    assert.equal(st.totalPnl, 200);
    assert.equal(st.isSyncingOnResume, false);
  });
});
