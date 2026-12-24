import '../store/mock-env.js';
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  useTradingStore,
  resolveSafeBalance,
  isTradeUnpricedZero,
  reconcileLastKnownPnl,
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
});
