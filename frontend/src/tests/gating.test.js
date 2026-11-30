import test from 'node:test';
import assert from 'node:assert/strict';
import { isGatingState, formatGateBadgeLabel, formatGateWaitDuration } from '../utils/gating.js';
import { buildStrategyNarrative } from '../utils/strategyDiagnostics.js';

test('isGatingState recognizes all canonical strategy gates including max_trades_24h and ignores per-symbol rejections', () => {
  for (const state of ['max_trades', 'sl_guard', 'max_trades_period', 'max_trades_24h', 'sleeping', 'risk_pct', 'tod_risk', 'risk']) {
    assert.equal(isGatingState(state), true, `Expected ${state} to be gating`);
  }
  for (const nonGate of ['sl_out_of_bounds', 'risk_rejected', 'ACTIVE', 'OK', '', null, undefined]) {
    assert.equal(isGatingState(nonGate), false, `Expected ${String(nonGate)} not to be gating`);
  }
});

test('formatGateBadgeLabel returns concise human-readable badges', () => {
  assert.equal(formatGateBadgeLabel('max_trades_24h'), '24H LIMIT');
  assert.equal(formatGateBadgeLabel('max_trades_period'), 'PACE LIMIT');
  assert.equal(formatGateBadgeLabel('max_trades'), 'MAX SLOTS');
  assert.equal(formatGateBadgeLabel('sl_guard'), 'SL GUARD');
  assert.equal(formatGateBadgeLabel('sleeping'), 'SLEEPING');
});

test('formatGateWaitDuration formats multi-hour 24h waits cleanly instead of raw minutes', () => {
  assert.equal(formatGateWaitDuration(12.7 * 3600), '12.7h');
  assert.equal(formatGateWaitDuration(45 * 60), '45m');
  assert.equal(formatGateWaitDuration(30), '30s');
  assert.equal(formatGateWaitDuration(0), '');
});

test('buildStrategyNarrative indicates scanning & entries are paused while gated on max_trades_24h', () => {
  const narrative = buildStrategyNarrative({
    isStrategyPaused: false,
    effectiveGate: 'max_trades_24h',
    effectiveReason: 'Rolling 24h limit reached (12/12). Next slot in ~12.7h.',
    gateUpdatedAt: null,
    streamAgeSec: '0.0',
    strategyActiveTrades: [],
    timeframeDebugItems: [],
    bestOpp: {},
    entryMet: false,
    firedCount: 0,
    signalsCount: 2,
    strategyConfig: {},
    formatTimeAgo: () => 'just now',
    formatClockTime: () => '12:00:00',
  });

  assert.equal(narrative.tone, 'danger');
  assert.equal(narrative.headline, 'Blocked at Risk Guard (MAX_TRADES_24H)');
  assert.match(narrative.detail, /Scanning & new entries are paused/i);
  assert.match(narrative.detail, /Rolling 24h limit reached/i);
});
