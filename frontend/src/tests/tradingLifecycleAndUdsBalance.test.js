import test from 'node:test';
import assert from 'node:assert/strict';
import '../store/mock-env.js';
import { normalizeTrade, useTradingStore, extractUdsBalanceFromLogs, extractUdsBalanceReasonFromMessage } from '../store/trading.js';

test('normalizeTrade correctly normalizes breakeven closed trades ($0.00 PnL) during resumption sync', () => {
  const previousActiveTrade = {
    id: 'trade-123',
    symbol: 'BTCUSDT',
    status: 'OPEN',
    pnl: 15.50,
    rr: 1.55,
  };

  const closedBreakevenTradePayload = {
    id: 'trade-123',
    symbol: 'BTCUSDT',
    status: 'CLOSED_SL',
    pnl: 0.00,
    rr: 0.00,
    current_price: 50000,
    entry_price: 50000,
    sl_price: 50000,
  };

  const normalized = normalizeTrade(closedBreakevenTradePayload, previousActiveTrade, true);

  assert.equal(normalized.pnl, 0.00);
  assert.equal(normalized.rr, 0.00);
  assert.equal(normalized.status, 'CLOSED_SL');
});

test('normalizeTrade retains previous open PnL when receiving transient 0s during resumption sync for OPEN trades', () => {
  const previousActiveTrade = {
    id: 'trade-124',
    symbol: 'ETHUSDT',
    status: 'OPEN',
    pnl: 25.50,
    rr: 2.50,
  };

  const transientZeroPayload = {
    id: 'trade-124',
    symbol: 'ETHUSDT',
    status: 'OPEN',
    pnl: 0.00,
    rr: 0.00,
    _delta: true,
  };

  const normalized = normalizeTrade(transientZeroPayload, previousActiveTrade, true);

  assert.equal(normalized.pnl, 25.50);
  assert.equal(normalized.rr, 2.50);
});

test('normalizeTrade gracefully handles malformed inputs', () => {
  assert.equal(normalizeTrade(null), null);
  assert.equal(normalizeTrade(123), null);
  assert.equal(normalizeTrade('invalid'), null);

  const normalizedUndefined = normalizeTrade(undefined);
  assert.equal(normalizedUndefined.symbol, '---');
  assert.equal(normalizedUndefined.pnl, 0);

  const normalizedEmpty = normalizeTrade({}, {});
  assert.equal(normalizedEmpty.pnl, 0);
  assert.equal(normalizedEmpty.rr, 0);
  assert.equal(normalizedEmpty.symbol, '---');
});

test('useTradingStore log normalization extracts UDS balance reason tags', () => {
  useTradingStore.getState().updateStats({
    lastUdsBalanceReason: 'FUNDING_FEE'
  });
  assert.equal(useTradingStore.getState().lastUdsBalanceReason, 'FUNDING_FEE');

  const nowTs = Date.now();
  useTradingStore.getState().updateStats({
    lastUdsBalanceReason: 'RECONCILIATION',
    lastUdsBalanceTs: nowTs
  });
  assert.equal(useTradingStore.getState().lastUdsBalanceReason, 'RECONCILIATION');
  assert.equal(useTradingStore.getState().lastUdsBalanceTs, nowTs);
});

test('extractUdsBalanceFromLogs parses ORDER, RECONCILIATION, and FUNDING_FEE events cleanly', () => {
  assert.equal(
    extractUdsBalanceReasonFromMessage('[Lifecycle] Received real-time balance update: 120.5 USDT (Reason: ORDER, Delta: -0.05)'),
    'ORDER',
  );
  assert.equal(
    extractUdsBalanceReasonFromMessage('[Lifecycle] Reconciled exchange closure for CKBUSDT: PnL 0.61 USDT, Reason: RECONCILIATION (TRAILING_STOP)'),
    'RECONCILIATION',
  );
  assert.equal(
    extractUdsBalanceReasonFromMessage('[Chronos] Ignoring ORDER status log without Reason tag'),
    null,
  );

  const t1 = 1700000001000;
  const t2 = 1700000005000;
  const res = extractUdsBalanceFromLogs([
    { msg: '[Lifecycle] Reconciled exchange closure for CKBUSDT: PnL 0.61 USDT, Reason: RECONCILIATION (SL_HIT)', ts_ms: t2 },
    { msg: '[UDS] ACCOUNT_UPDATE: Balance updated. Reason: FUNDING_FEE (-0.25)', ts_ms: t1 },
  ]);

  assert.equal(res.reason, 'RECONCILIATION');
  assert.equal(res.ts, t2);
});
