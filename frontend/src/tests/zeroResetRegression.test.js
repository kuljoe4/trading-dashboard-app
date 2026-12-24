import '../store/mock-env.js';
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  useTradingStore,
  resolveSafeBalance,
  isTradeUnpricedZero,
  reconcileLastKnownPnl,
  resolveVariantStats,
  createEmptyLastKnownPnl,
} from '../store/trading.js';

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
    const dashboardSrc = fs.readFileSync(path.resolve('frontend/src/views/DashboardView.jsx'), 'utf8');
    assert.match(dashboardSrc, /const firstNonZero = \(\.\.\.vals\) =>/);
    assert.match(dashboardSrc, /const normalizeStrategyLabel = \(rawLabel, baseLabel, enabledVariantLabels\) =>/);
    assert.match(dashboardSrc, /if \(restoredAnyLabelPnl\) \{\s*let recomputedTotal = 0;[\s\S]*?totPnl = recomputedTotal;/);
    assert.doesNotMatch(dashboardSrc, /safeVariantStats\[label\]\?\.activePnl \?\?\s*safeVariantStats\[label\]\?\.unrealizedPnl/);
  });

  test('BacktestPanel KPI sub-labels stay concise and AdaptiveRiskVisualizer folds Kelly f* inline', () => {
    const backtestSrc = fs.readFileSync(path.resolve('frontend/src/components/BacktestPanel.jsx'), 'utf8');
    const adaptiveSrc = fs.readFileSync(path.resolve('frontend/src/components/AdaptiveRiskVisualizer.jsx'), 'utf8');
    assert.match(backtestSrc, /subValue=\{`\$\{results\.wins\}W \/ \$\{results\.losses\}L · \$\{results\.totalTrades\}T`\}/);
    assert.match(backtestSrc, /Base \$\$\{Number\(results\.startingBalance \|\| 0\)\.toLocaleString/);
    assert.match(adaptiveSrc, /Cap \{\(activeBucket\.effectiveMaxTotalRiskPct \?\? s\.baseMaxTotalRiskPct\)\.toFixed\(1\)\}%[\s\S]*?f\* \{activeBucket\.fullKellyPct\.toFixed\(1\)\}%[\s\S]*?<\/span>/);
  });
});
