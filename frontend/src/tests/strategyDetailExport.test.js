import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatStrategyDetailDiagnostic, strategyDiagnosticFilename } from '../utils/strategyDetailExport.js';

test('whole strategy diagnostic preserves effective config, focus, rules, pipeline, trades and all loaded decisions', () => {
  const capturedAt = new Date('2027-01-01T12:00:00Z');
  const options = {
    strategyLabel: 'EMA variant', isVariant: true, capturedAt,
    config: { strategy_label: 'EMA variant', scan_interval: '4h', signal_params: { macd_impulse_max_pullbacks: 2 }, risk_pct_per_trade: 0.5 },
    inspectedConfig: { strategy_label: 'EMA variant', scan_interval: '1h' },
    runtime: { gateState: 'RISK_LIMIT', lastScanTs: 123 },
    view: { activeTab: 'performance', inspectScope: 'snapshots' },
    focusedCandidate: { symbol: 'BTCUSDT', isEntrySnapshot: true, signalResult: { signals: { macd_impulse: { fired: false, macd_filter: { pullback_count: 3 } } } }, history: [1,2] },
    candidates: [{ symbol: 'ETHUSDT', proximity: 80 }, { symbol: 'SOLUSDT', proximity: 70 }],
    watchlist: { type: 'dynamic' },
    pipeline: { stage: { stageNumber: 3 } },
    rules: { entryRules: [{ status: 'rejected' }], exitRules: [{ status: 'waiting' }], riskChecks: [{ status: 'rejected' }] },
    timeframes: [{ tf: '4h', isWarming: true }],
    performance: { profitFactor: 1.8, displayedKpis: { activePnl: 4 } },
    positions: [{ symbol: 'SOLUSDT', exit_signals_status: { ema_dual: { fired: true } } }],
    closedTrades: Array.from({ length: 102 }, (_, i) => ({ id: i, pnl: -1 })),
    decisionReasons: [{ outcome: 'rejected', reason: 'pullback limit' }, { outcome: 'waiting', isRoutine: true, reason: 'warmup' }],
    loadedLogCount: 200,
  };
  const exported = JSON.parse(formatStrategyDetailDiagnostic(options));
  assert.equal(exported.schema, 'momentum_strategy_detail_diagnostic_v1');
  assert.equal(exported.capturedAt, capturedAt.toISOString());
  assert.deepEqual(exported.strategy, { label: 'EMA variant', kind: 'variant' });
  assert.equal(exported.configuration.signal_params.macd_impulse_max_pullbacks, 2);
  assert.equal(exported.inspectedConfiguration.scan_interval, '1h');
  assert.equal(exported.focus.candidate.signalResult.signals.macd_impulse.macd_filter.pullback_count, 3);
  assert.equal(exported.focus.candidate.sparklineBars, 2);
  assert.equal(exported.focus.candidate.history, undefined);
  assert.equal(exported.scanner.candidateCount, 2);
  assert.equal(exported.rules.exitRules[0].status, 'waiting');
  assert.equal(exported.rules.riskChecks[0].status, 'rejected');
  assert.equal(exported.pipeline.stage.stageNumber, 3);
  assert.equal(exported.timeframes[0].isWarming, true);
  assert.equal(exported.performance.displayedKpis.activePnl, 4);
  assert.equal(exported.positions[0].exit_signals_status.ema_dual.fired, true);
  assert.equal(exported.closedTrades.length, 100);
  assert.equal(exported.scope.loadedClosedTrades, 102);
  assert.equal(exported.scope.loadedEngineLogs, 200);
  assert.equal(exported.decisions.length, 2);
  assert.equal(options.closedTrades.length, 102);
});

test('diagnostic excludes unrelated variants and redacts secrets even in nested config, trade and reasons', () => {
  const config = { strategy_label: 'Base', strategy_variants: [{ strategy_label: 'unrelated-variant' }],
    api_key: 'top-secret', signal_params: { macd_fast: 12, apiSecret: 'nested-secret', token: 'token-secret' } };
  const result = formatStrategyDetailDiagnostic({
    config,
    focusedCandidate: { symbol: 'BTCUSDT', snapshotConfig: config },
    positions: [{ id: 'legit', apiKey: 'trade-secret', account_id: 'private-account',
      request: { headers: { Authorization: 'Bearer request-secret' } } }],
    decisionReasons: [{ reason: 'Entry skipped: api_key=log-secret Bearer bearer-secret',
      details: { message: 'raw', headers: { authorization: 'raw-secret' } } }],
  });
  for (const secret of ['top-secret','nested-secret','token-secret','trade-secret','private-account','request-secret','raw-secret','log-secret','bearer-secret','unrelated-variant']) assert.ok(!result.includes(secret), secret);
  const exported = JSON.parse(result);
  assert.equal(exported.configuration.signal_params.macd_fast, 12);
  assert.match(exported.decisions[0].reason, /Entry skipped/);
  assert.equal(exported.positions[0].id, 'legit');
  assert.equal(exported.focus.candidate.snapshotConfig.strategy_label, 'Base');
});

test('empty strategy and missing candidate export without inventing live values', () => {
  const exported = JSON.parse(formatStrategyDetailDiagnostic({ focusedCandidate: { symbol: '---' }, candidates: [] }));
  assert.equal(exported.configuration, null);
  assert.equal(exported.focus.candidate, null);
  assert.deepEqual(exported.scanner.candidates, []);
  assert.deepEqual(exported.decisions, []);
  assert.equal(exported.scope.loadedEngineLogs, 0);
});

test('legacy serialized signal parameters remain copyable while secret fields are removed', () => {
  const result = JSON.parse(formatStrategyDetailDiagnostic({
    config: { signal_params: JSON.stringify({ macd_fast: 12, api_secret: 'secret-value' }) },
  }));
  assert.deepEqual(result.configuration.signal_params, { macd_fast: 12 });
});

test('download filename is safe, strategy-specific, and uses the captured UTC timestamp', () => {
  const capturedAt = new Date('2027-01-01T13:43:09.051Z');
  assert.equal(strategyDiagnosticFilename('3/9 EMA 1D', capturedAt), '3_9_ema_1d_diagnostic_2027-01-01T13-43-09-051Z.json');
  assert.equal(strategyDiagnosticFilename('../', capturedAt), 'strategy_diagnostic_2027-01-01T13-43-09-051Z.json');
});
