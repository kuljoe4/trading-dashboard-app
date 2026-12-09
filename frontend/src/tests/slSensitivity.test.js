import test from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  analyzeSlSensitivityAndDuration,
  computeSlAdjustmentPlan,
  computeSlLookbackAdjustmentPlan,
  applySlAdjustmentToConfig,
  extractSlSampleVector,
  simulateSlWhatIfFromVector,
  filterSlSensitivityScope,
  resolveSessionStrategyConfig,
} from '../utils/slSensitivity.js';
import {
  aggregatePastWeekStrategies,
  buildActiveConfigPromotionUpdate,
  buildPromotedPresetPayload,
  summarizePromotionChanges,
} from '../utils/strategyPromotion.js';
import { buildPromotionEventPayload } from '../utils/promotionTimeline.js';

function makeTrade(overrides = {}) {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  const durMs = overrides.durationMs ?? 10 * 60_000;
  return {
    id: `t-${Math.random().toString(36).slice(2, 8)}`,
    status: 'CLOSED_TP',
    entry_price: 100,
    initial_sl: 98,
    qty: 5,
    initial_risk_usdt: 10,
    pnl: 20,
    exit_rr: 2.0,
    max_rr_achieved: 2.1,
    min_rr_achieved: -0.2,
    realized_fee: 0.4,
    funding_fee: 0,
    tp_ratio: 2.0,
    entry_ts: new Date(now - durMs).toISOString(),
    exit_ts: new Date(now).toISOString(),
    time_to_mae_ms: 120_000,
    time_to_mfe_ms: 480_000,
    ...overrides,
  };
}

test('analyzeSlSensitivityAndDuration identifies favorable 0.5x SL tightening when trades reach 1R+ before shallow MAE', () => {
  const trades = [];
  // 10 trades where old 2R TP was too far so they pulled back to -1R,
  // even though they hit +1.25R MFE early before dipping (with minimal early MAE -0.2R)
  for (let i = 0; i < 6; i++) {
    trades.push(
      makeTrade({
        status: 'CLOSED_SL',
        pnl: -10,
        exit_rr: -1.0,
        max_rr_achieved: 1.25,
        min_rr_achieved: -1.0,
        time_to_mfe_ms: 90_000,
        time_to_mae_ms: 900_000, // reached +1.25R BEFORE dropping to SL!
        durationMs: 25 * 60_000,
      })
    );
  }
  // 4 clean winners with tiny early MAE (-0.2R) and fast resolution
  for (let i = 0; i < 4; i++) {
    trades.push(
      makeTrade({
        status: 'CLOSED_TP',
        pnl: 20,
        exit_rr: 2.0,
        max_rr_achieved: 2.2,
        min_rr_achieved: -0.2,
        time_to_mae_ms: 60_000,
        time_to_mfe_ms: 240_000,
        durationMs: 4 * 60_000,
      })
    );
  }

  const res = analyzeSlSensitivityAndDuration(
    trades,
    { sl_type: 'pct', sl_distance_pct: 1.2, tp_ratio: 2.0 },
    { mode: 'scaled_tp' }
  );

  assert.equal(res.baseline.tradesCount, 10);
  assert.equal(res.baseline.exactPathCount, 10);
  assert.equal(res.baseline.pathCoveragePct, 100);
  assert.equal(res.recommendation.favorable, true);
  assert.equal(res.recommendation.recommendedScale, 0.5);
  assert.equal(res.recommendation.canApplyToConfig, true);
  assert.deepEqual(res.recommendation.slPlan.updates, { sl_distance_pct: 0.6 });

  // Duration insight should detect losers lingering much longer than winners
  assert.ok(res.durationEdgeInsight);
  assert.equal(res.durationEdgeInsight.tone, 'amber');
  assert.ok(res.baseline.medianLossDurationMs > res.baseline.medianWinDurationMs * 2);
});

test('analyzeSlSensitivityAndDuration falls back conservatively when excursion timestamps are absent', () => {
  const trades = [];
  for (let i = 0; i < 10; i++) {
    trades.push(
      makeTrade({
        status: 'CLOSED_SL',
        pnl: -10,
        exit_rr: -1.0,
        max_rr_achieved: 1.2,
        min_rr_achieved: -1.0,
        time_to_mae_ms: null,
        time_to_mfe_ms: null, // missing path order -> conservative assumes SL hit first
      })
    );
  }

  const res = analyzeSlSensitivityAndDuration(trades, { sl_type: 'pct', sl_distance_pct: 1.0 });
  const half = res.scenarios.find((s) => s.scale === 0.5);
  assert.equal(res.baseline.exactPathCount, 0);
  assert.equal(half.winRate, 0);
  assert.equal(res.recommendation.favorable, false);
});

test('analyzeSlSensitivityAndDuration rejects SL tightening when winners suffer deep early MAE or high fee drag', () => {
  const trades = [];
  for (let i = 0; i < 10; i++) {
    trades.push(
      makeTrade({
        status: 'CLOSED_TP',
        pnl: 20,
        exit_rr: 2.0,
        max_rr_achieved: 2.1,
        min_rr_achieved: -0.7, // winners dip -0.7R BEFORE reaching TP
        time_to_mae_ms: 60_000,
        time_to_mfe_ms: 480_000,
        realized_fee: 1.5, // high fee drag
      })
    );
  }

  const res = analyzeSlSensitivityAndDuration(trades, { sl_type: 'pct', sl_distance_pct: 0.8 });
  const half = res.scenarios.find((s) => s.scale === 0.5);
  assert.equal(half.clippedWinnersCount, 10);
  assert.equal(res.recommendation.favorable, false);
});

test('computeSlAdjustmentPlan clamps bounds safely and applySlAdjustmentToConfig only allows SL fields', () => {
  const floorPlan = computeSlAdjustmentPlan({ sl_type: 'pct', sl_distance_pct: 0.15 }, 0.5);
  assert.equal(floorPlan.supported, true);
  assert.equal(floorPlan.clamped, true);
  assert.equal(floorPlan.updates.sl_distance_pct, 0.1);

  const boundsPlan = computeSlAdjustmentPlan(
    { sl_type: 'lookback_low/high', sl_min_pct: 0.4, sl_max_pct: 2.0 },
    0.5
  );
  assert.equal(boundsPlan.supported, true);
  assert.deepEqual(boundsPlan.updates, { sl_max_pct: 1.0, sl_min_pct: 0.2 });

  const unsupportedRrTrail = computeSlAdjustmentPlan(
    { sl_type: 'trailing', trailing_stop_type: 'rr', trailing_stop_rr: 1 },
    0.5
  );
  assert.equal(unsupportedRrTrail.supported, false);

  // Security check: arbitrary keys in updates are ignored
  const sanitized = applySlAdjustmentToConfig(
    { sl_distance_pct: 1.0, api_key: 'keep' },
    { updates: { sl_distance_pct: 0.5, leverage: 50, api_key: 'evil' } }
  );
  assert.equal(sanitized.sl_distance_pct, 0.5);
  assert.equal(sanitized.leverage, undefined);
  assert.equal(sanitized.api_key, 'keep');
});

test('promotion and demotion builders apply optional slAdjustment cleanly across active config, preset, and timeline event', () => {
  const slPlan = computeSlAdjustmentPlan({ sl_type: 'pct', sl_distance_pct: 1.2 }, 0.5);

  const activeRes = buildActiveConfigPromotionUpdate({
    activeConfig: {
      strategy_label: 'Alpha',
      risk_pct_per_trade: 1,
      max_total_risk_pct: 4,
      sl_type: 'pct',
      sl_distance_pct: 1.2,
    },
    strategyLabel: 'Alpha',
    action: 'promote',
    slAdjustment: slPlan,
  });

  assert.equal(activeRes.appliedAs, 'base');
  assert.equal(activeRes.patch.risk_pct_per_trade, 2);
  assert.equal(activeRes.patch.max_total_risk_pct, 8);
  assert.equal(activeRes.patch.sl_distance_pct, 0.6);

  // Demotion with SL tightening applies 0.5x risk AND 0.5x SL atomically
  const demoteActive = buildActiveConfigPromotionUpdate({
    activeConfig: {
      strategy_label: 'Beta',
      risk_pct_per_trade: 2,
      max_total_risk_pct: 8,
      sl_type: 'pct',
      sl_distance_pct: 1.2,
    },
    strategyLabel: 'Beta',
    action: 'demote',
    slAdjustment: slPlan,
  });
  assert.equal(demoteActive.appliedAs, 'base');
  assert.equal(demoteActive.patch.risk_pct_per_trade, 1);
  assert.equal(demoteActive.patch.max_total_risk_pct, 4);
  assert.equal(demoteActive.patch.sl_distance_pct, 0.6);

  const presetRes = buildPromotedPresetPayload({
    fallbackConfig: {
      strategy_label: 'Beta',
      risk_pct_per_trade: 2,
      max_total_risk_pct: 8,
      sl_type: 'pct',
      sl_distance_pct: 1.2,
    },
    strategyLabel: 'Beta',
    action: 'demote',
    slAdjustment: slPlan,
  });
  assert.equal(presetRes.payload.risk_pct_per_trade, 1);
  assert.equal(presetRes.payload.max_total_risk_pct, 4);
  assert.equal(presetRes.payload.sl_distance_pct, 0.6);

  const demoteEvent = buildPromotionEventPayload({
    item: { strategyLabel: 'Beta', qualifiesForPromotion: false, qualifiesForDemotion: true, netPnl: -60, winRate: 35, profitFactor: 0.65, tradesCount: 12 },
    action: 'demote',
    slAdjustment: slPlan,
    windowDays: 14,
    mode: 'paper',
  });
  assert.equal(demoteEvent.action, 'demote');
  assert.equal(demoteEvent.window_days, 14);
  assert.ok(demoteEvent.note.includes('14D underperformer cut'));
  assert.ok(demoteEvent.note.includes('SL 0.5×'));
  assert.ok(demoteEvent.note.includes('1.2% → 0.6%'));
});

test('aggregatePastWeekStrategies tracks review cycle maturity before first change and after last change with upcoming forecast', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const nowTs = Date.UTC(2026, 11, 15, 12, 0, 0);

  const trades = [
    // Strategy A: first trade 3 days ago (mid-cycle for 7D, no prior change), profitable -> projected promote
    makeTrade({
      strategy_label: 'Young Winner',
      paper_mode: true,
      pnl: 45,
      entry_ts: new Date(nowTs - 3 * DAY_MS).toISOString(),
      exit_ts: new Date(nowTs - 2 * DAY_MS).toISOString(),
    }),
    // Strategy B: first trade 10 days ago (old enough), promoted 2 days ago, NO trades since change -> collecting
    makeTrade({
      strategy_label: 'Cooldown Collecting',
      paper_mode: true,
      pnl: 80,
      entry_ts: new Date(nowTs - 10 * DAY_MS).toISOString(),
      exit_ts: new Date(nowTs - 3 * DAY_MS).toISOString(),
    }),
    // Strategy C: promoted 2 days ago, has post-change losing trade -> post-change trend projects demote even if 7D total is positive
    makeTrade({
      strategy_label: 'Post-Change Slip',
      paper_mode: true,
      pnl: 100,
      entry_ts: new Date(nowTs - 5 * DAY_MS).toISOString(),
      exit_ts: new Date(nowTs - 4 * DAY_MS).toISOString(),
    }),
    makeTrade({
      strategy_label: 'Post-Change Slip',
      paper_mode: true,
      pnl: -25,
      entry_ts: new Date(nowTs - 1 * DAY_MS).toISOString(),
      exit_ts: new Date(nowTs - 12 * 60 * 60 * 1000).toISOString(),
    }),
    // Strategy D: first trade 9 days ago, no recent change -> cycle complete (ready)
    makeTrade({
      strategy_label: 'Mature Leader',
      paper_mode: true,
      pnl: 150,
      entry_ts: new Date(nowTs - 9 * DAY_MS).toISOString(),
      exit_ts: new Date(nowTs - 1 * DAY_MS).toISOString(),
    }),
  ];

  const promotionEvents = [
    {
      action: 'promote',
      strategy_label: 'Cooldown Collecting',
      mode: 'paper',
      timestamp: nowTs - 2 * DAY_MS,
    },
    {
      action: 'promote',
      strategy_label: 'Post-Change Slip',
      mode: 'paper',
      timestamp: nowTs - 2 * DAY_MS,
    },
  ];

  const { strategies, summary } = aggregatePastWeekStrategies({
    trades,
    promotionEvents,
    mode: 'paper',
    windowDays: 7,
    nowTs,
  });

  assert.equal(summary.windowDays, 7);
  assert.equal(summary.readyCount, 1);
  assert.equal(summary.upcomingCount, 3);

  const byName = new Map(strategies.map((s) => [s.strategyLabel, s]));

  const young = byName.get('Young Winner');
  assert.equal(young.cycleStatus.anchorType, 'first_trade');
  assert.equal(young.cycleStatus.isCycleComplete, false);
  assert.equal(young.cycleStatus.remainingMs, 4 * DAY_MS);
  assert.equal(young.cycleStatus.projectedAction, 'promote');

  const collecting = byName.get('Cooldown Collecting');
  assert.equal(collecting.cycleStatus.anchorType, 'last_change');
  assert.equal(collecting.cycleStatus.hasPostChangeWindow, true);
  assert.equal(collecting.cycleStatus.cycleTradesCount, 0);
  assert.equal(collecting.cycleStatus.isCycleComplete, false);
  assert.equal(collecting.cycleStatus.remainingMs, 5 * DAY_MS);
  assert.equal(collecting.cycleStatus.projectedAction, 'collecting');

  const slip = byName.get('Post-Change Slip');
  assert.equal(slip.cycleStatus.anchorType, 'last_change');
  assert.equal(slip.cycleStatus.cycleTradesCount, 1);
  assert.equal(slip.cycleStatus.cycleNetPnl, -25);
  assert.equal(slip.cycleStatus.projectedAction, 'demote');

  const mature = byName.get('Mature Leader');
  assert.equal(mature.cycleStatus.isCycleComplete, true);
  assert.equal(mature.cycleStatus.remainingMs, 0);
  assert.equal(mature.cycleStatus.progressPct, 100);
  assert.equal(mature.cycleStatus.projectedAction, 'promote');

  // Clamping out-of-range custom windowDays safely to [1, 90]
  const clampedHigh = aggregatePastWeekStrategies({ trades, mode: 'paper', windowDays: 999, nowTs });
  assert.equal(clampedHigh.summary.windowDays, 90);
  const clampedLow = aggregatePastWeekStrategies({ trades, mode: 'paper', windowDays: -5, nowTs });
  assert.equal(clampedLow.summary.windowDays, 1);
});

test('filterSlSensitivityScope filters per session, per session+strategy, and enforces custom maxSessions across SL sensitivity and duration buckets', () => {
  const s1Cfg = {
    strategy_label: 'Alpha',
    sl_type: 'pct',
    sl_distance_pct: 1.5,
    strategy_variants: [
      { strategy_label: 'Beta', sl_type: 'pct', sl_distance_pct: 0.8 },
    ],
  };
  const s2Cfg = {
    strategy_label: 'Gamma',
    sl_type: 'pct',
    sl_distance_pct: 2.2,
  };
  const sessions = [
    { id: 'sess-1', startTimeMs: Date.UTC(2026, 11, 3, 10, 0), status: 'active', totalPnl: 30, config: s1Cfg },
    { id: 'sess-2', startTimeMs: Date.UTC(2026, 11, 2, 10, 0), status: 'closed', endTime: '2026-12-02T15:00:00Z', totalPnl: -10, config: s2Cfg },
    { id: 'sess-3', startTimeMs: Date.UTC(2026, 11, 1, 10, 0), status: 'closed', endTime: '2026-12-01T15:00:00Z', totalPnl: 50 },
  ];

  const trades = [
    // Session 1: Alpha (2 fast wins, 5m) + Beta (1 slow loss, 45m)
    makeTrade({ sessionId: 'sess-1', strategy_label: 'Alpha', pnl: 20, exit_rr: 2.0, durationMs: 5 * 60_000 }),
    makeTrade({ sessionId: 'sess-1', strategy_label: 'Alpha', pnl: 20, exit_rr: 2.0, durationMs: 6 * 60_000 }),
    makeTrade({ sessionId: 'sess-1', strategy_label: 'Beta', status: 'CLOSED_SL', pnl: -10, exit_rr: -1.0, min_rr_achieved: -1.0, max_rr_achieved: 0.1, durationMs: 45 * 60_000 }),
    // Session 2: Gamma (1 loss)
    makeTrade({ sessionId: 'sess-2', strategy_label: 'Gamma', status: 'CLOSED_SL', pnl: -10, exit_rr: -1.0, min_rr_achieved: -1.0, max_rr_achieved: 0.1, durationMs: 20 * 60_000 }),
    // Session 3: Alpha (1 big win, excluded when maxSessions=2)
    makeTrade({ sessionId: 'sess-3', strategy_label: 'Alpha', pnl: 50, exit_rr: 5.0, durationMs: 120 * 60_000 }),
  ];

  // 1. Custom maxSessions = 2 excludes sess-3 from both pool and session dropdown options
  const capped = filterSlSensitivityScope({ trades, sessions, sessionId: 'ALL', strategyLabel: 'ALL', maxSessions: 2 });
  assert.equal(capped.appliedSessionLimit, 2);
  assert.deepEqual(capped.sessionOptions.map((o) => o.id), ['sess-1', 'sess-2']);
  assert.equal(capped.scopedTrades.length, 4);

  const cappedAnalysis = analyzeSlSensitivityAndDuration(capped.scopedTrades, {});
  assert.equal(cappedAnalysis.baseline.tradesCount, 4);

  // 2. Filter strictly per session (sess-1): strategy dropdown ONLY lists sess-1 strategies (Alpha, Beta — NOT Gamma)
  const perSess = filterSlSensitivityScope({ trades, sessions, sessionId: 'sess-1', strategyLabel: 'ALL', maxSessions: 'AUTO' });
  assert.equal(perSess.effectiveSessionId, 'sess-1');
  assert.deepEqual(perSess.strategyOptions.map((o) => o.label), ['Alpha', 'Beta']);
  assert.equal(perSess.scopedTrades.length, 3);

  const sessAnalysis = analyzeSlSensitivityAndDuration(perSess.scopedTrades, {});
  assert.equal(sessAnalysis.baseline.tradesCount, 3);

  // 3. Filter per session AND strategy (sess-1 + Alpha)
  const perSessStrat = filterSlSensitivityScope({ trades, sessions, sessionId: 'sess-1', strategyLabel: 'Alpha', maxSessions: 'AUTO' });
  assert.equal(perSessStrat.effectiveSessionId, 'sess-1');
  assert.equal(perSessStrat.effectiveStrategyLabel, 'Alpha');
  assert.equal(perSessStrat.scopedTrades.length, 2);

  const sessStratAnalysis = analyzeSlSensitivityAndDuration(perSessStrat.scopedTrades, {});
  assert.equal(sessStratAnalysis.baseline.tradesCount, 2);
  assert.equal(sessStratAnalysis.baseline.winRate, 100);
  // Both Alpha trades are 5-6m -> concentrated in the 5–15m duration bucket (not 45m+)
  const bucket5to15 = sessStratAnalysis.durationBuckets.find((b) => b.label === '5–15m');
  assert.ok(bucket5to15, 'Should include 5–15m adaptive bucket');
  assert.equal(bucket5to15.count, 2);
  const bucket45Plus = sessStratAnalysis.durationBuckets.find((b) => b.label === '45m+');
  assert.ok(bucket45Plus, 'Should include 45m+ adaptive bucket');
  assert.equal(bucket45Plus.count, 0);

  // 4. Selecting a strategy that doesn't exist in sess-1 gracefully falls back to ALL for that session
  const mismatch = filterSlSensitivityScope({ trades, sessions, sessionId: 'sess-1', strategyLabel: 'Gamma', maxSessions: 'AUTO' });
  assert.equal(mismatch.effectiveSessionId, 'sess-1');
  assert.equal(mismatch.effectiveStrategyLabel, 'ALL');
  assert.equal(mismatch.scopedTrades.length, 3);

  // 5. resolveSessionStrategyConfig resolves variant config from selected session first
  const betaCfg = resolveSessionStrategyConfig(perSess.selectedSession, 'Beta', null, { sl_distance_pct: 3 });
  assert.equal(betaCfg.sl_distance_pct, 0.8);
  const alphaCfg = resolveSessionStrategyConfig(perSess.selectedSession, 'Alpha', null, { sl_distance_pct: 3 });
  assert.equal(alphaCfg.sl_distance_pct, 1.5);

  // 6. Verify SlSensitivityPanel and HistoryView expose session/strategy/custom-limit controls
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const panelSrc = fs.readFileSync(path.join(__dirname, '../components/SlSensitivityPanel.jsx'), 'utf-8');
  assert.ok(panelSrc.includes('data-testid="sl-sensitivity-session-select"'));
  assert.ok(panelSrc.includes('data-testid="sl-sensitivity-strategy-select"'));
  assert.ok(panelSrc.includes('data-testid="sl-sensitivity-session-limit-input"'));
  assert.ok(panelSrc.includes('filterSlSensitivityScope'));
});

test('analyzeSlSensitivityAndDuration recommends favorable SL lookback adjustments and rejects unfavorable ones', () => {
  const favorableTrades = [];
  // 6 trades that reach +1.3R early before pulling back to -1.0R -> tighter lookback captures early profit
  for (let i = 0; i < 6; i++) {
    favorableTrades.push(
      makeTrade({
        status: 'CLOSED_SL',
        pnl: -10,
        exit_rr: -1.0,
        max_rr_achieved: 1.3,
        min_rr_achieved: -1.0,
        time_to_mfe_ms: 80_000,
        time_to_mae_ms: 900_000,
        durationMs: 20 * 60_000,
      })
    );
  }
  // 4 clean winners with tiny early MAE (-0.15R)
  for (let i = 0; i < 4; i++) {
    favorableTrades.push(
      makeTrade({
        status: 'CLOSED_TP',
        pnl: 20,
        exit_rr: 2.0,
        max_rr_achieved: 2.2,
        min_rr_achieved: -0.15,
        time_to_mae_ms: 50_000,
        time_to_mfe_ms: 240_000,
        durationMs: 5 * 60_000,
      })
    );
  }

  const lbCfg = {
    sl_type: 'lookback_low/high',
    sl_lookback_period: 10,
    sl_lookback_timeframe: '5m',
    timeframe: '5m',
    tp_ratio: 2.0,
  };
  const res = analyzeSlSensitivityAndDuration(favorableTrades, lbCfg, { mode: 'scaled_tp' });
  assert.ok(res.lookbackAnalysis);
  assert.equal(res.lookbackAnalysis.baseLookback.period, 10);
  assert.equal(res.lookbackAnalysis.baseLookback.timeframe, '5m');
  assert.ok(res.lookbackAnalysis.candidates.length >= 4 && res.lookbackAnalysis.candidates.length <= 8);
  assert.equal(res.lookbackAnalysis.recommendation.favorable, true);
  assert.ok(res.lookbackAnalysis.recommendation.recommendedPeriod < 10 || res.lookbackAnalysis.recommendation.recommendedTimeframe !== '5m');
  assert.equal(res.recommendation.lookbackRecommendation.favorable, true);
  assert.equal(res.lookbackAnalysis.recommendation.slPlan.kind, 'lookback');
  assert.equal(res.lookbackAnalysis.recommendation.slPlan.supported, true);

  // Also works when current strategy is fixed pct (recommends switching to lookback_low/high)
  const pctRes = analyzeSlSensitivityAndDuration(
    favorableTrades,
    { sl_type: 'pct', sl_distance_pct: 1.0, timeframe: '5m', tp_ratio: 2.0 },
    { mode: 'scaled_tp' }
  );
  assert.equal(pctRes.lookbackAnalysis.recommendation.favorable, true);
  assert.equal(pctRes.lookbackAnalysis.recommendation.slPlan.updates.sl_type, 'lookback_low/high');

  // Deep early MAE on all winners rejects tighter lookbacks
  const deepMaeTrades = [];
  for (let i = 0; i < 10; i++) {
    deepMaeTrades.push(
      makeTrade({
        status: 'CLOSED_TP',
        pnl: 20,
        exit_rr: 2.0,
        max_rr_achieved: 2.1,
        min_rr_achieved: -0.75,
        time_to_mae_ms: 60_000,
        time_to_mfe_ms: 480_000,
        realized_fee: 1.2,
      })
    );
  }
  const rejected = analyzeSlSensitivityAndDuration(deepMaeTrades, lbCfg, { mode: 'scaled_tp' });
  assert.equal(rejected.lookbackAnalysis.recommendation.favorable, false);

  // Small sample (< 5 trades) rejects lookback recommendation
  const smallSample = analyzeSlSensitivityAndDuration(favorableTrades.slice(0, 3), lbCfg, { mode: 'scaled_tp' });
  assert.equal(smallSample.lookbackAnalysis.recommendation.favorable, false);
});

test('computeSlLookbackAdjustmentPlan validates bounds (including 0), timeframe allowlist, and security sanitization', () => {
  // Period 0 (current forming candle) is valid
  const zeroPlan = computeSlLookbackAdjustmentPlan(
    { sl_type: 'lookback_low/high', sl_lookback_period: 5, sl_lookback_timeframe: '5m' },
    { period: 0, timeframe: '5m' }
  );
  assert.equal(zeroPlan.supported, true);
  assert.equal(zeroPlan.kind, 'lookback');
  assert.equal(zeroPlan.updates.sl_lookback_period, 0);
  assert.equal(zeroPlan.timeframe, '5m');
  assert.equal(zeroPlan.updates.sl_lookback_timeframe, undefined); // unchanged TF omitted from minimal patch

  // Out-of-bounds period clamps to [0, 200]
  const clampedHigh = computeSlLookbackAdjustmentPlan(
    { sl_type: 'lookback_low/high', sl_lookback_period: 5, sl_lookback_timeframe: '5m' },
    { period: 500, timeframe: '15m' }
  );
  assert.equal(clampedHigh.supported, true);
  assert.equal(clampedHigh.clamped, true);
  assert.equal(clampedHigh.updates.sl_lookback_period, 200);
  assert.equal(clampedHigh.updates.sl_lookback_timeframe, '15m');

  // Switching from pct includes sl_type: 'lookback_low/high'
  const switchPlan = computeSlLookbackAdjustmentPlan(
    { sl_type: 'pct', sl_distance_pct: 1.0, timeframe: '5m' },
    { period: 3, timeframe: '5m' }
  );
  assert.equal(switchPlan.supported, true);
  assert.equal(switchPlan.updates.sl_type, 'lookback_low/high');
  assert.equal(switchPlan.updates.sl_lookback_period, 3);

  // Invalid timeframe is rejected
  const invalidTf = computeSlLookbackAdjustmentPlan(
    { sl_type: 'lookback_low/high', sl_lookback_period: 5, sl_lookback_timeframe: '5m' },
    { period: 3, timeframe: '99m' }
  );
  assert.equal(invalidTf.supported, false);

  // applySlAdjustmentToConfig enforces allowlist and rejects invalid values
  const applied = applySlAdjustmentToConfig(
    { sl_type: 'pct', sl_distance_pct: 1.0, api_key: 'secret' },
    {
      updates: {
        sl_type: 'lookback_low/high',
        sl_lookback_period: 0,
        sl_lookback_timeframe: '15m',
        leverage: 100,
        api_key: 'hacked',
      },
    }
  );
  assert.equal(applied.sl_type, 'lookback_low/high');
  assert.equal(applied.sl_lookback_period, 0);
  assert.equal(applied.sl_lookback_timeframe, '15m');
  assert.equal(applied.leverage, undefined);
  assert.equal(applied.api_key, 'secret');

  // Invalid sl_lookback_timeframe in raw updates is ignored
  const badTfApplied = applySlAdjustmentToConfig(
    { sl_type: 'lookback_low/high', sl_lookback_timeframe: '5m' },
    { updates: { sl_lookback_timeframe: '7m', sl_type: 'invalid_type' } }
  );
  assert.equal(badTfApplied.sl_lookback_timeframe, '5m');
  assert.equal(badTfApplied.sl_type, 'lookback_low/high');
});

test('extractSlSampleVector and simulateSlWhatIfFromVector deliver fast, bounded-curve side-by-side comparison', () => {
  const baseTs = Date.UTC(2026, 11, 1, 0, 0, 0);
  const trades = [];
  // Generate 2,000 trades intentionally out of chronological order
  for (let i = 0; i < 2000; i++) {
    const isSavedLoss = i % 3 === 0;
    const exitTs = baseTs + ((2000 - i) * 60_000);
    trades.push(
      makeTrade({
        id: `perf-${i}`,
        status: isSavedLoss ? 'CLOSED_SL' : 'CLOSED_TP',
        pnl: isSavedLoss ? -10 : 20,
        exit_rr: isSavedLoss ? -1.0 : 2.0,
        max_rr_achieved: isSavedLoss ? 1.25 : 2.15,
        min_rr_achieved: isSavedLoss ? -1.0 : -0.18,
        time_to_mfe_ms: isSavedLoss ? 60_000 : 240_000,
        time_to_mae_ms: isSavedLoss ? 600_000 : 40_000,
        entry_ts: new Date(exitTs - 10 * 60_000).toISOString(),
        exit_ts: new Date(exitTs).toISOString(),
      })
    );
  }

  const t0 = performance.now();
  const vector = extractSlSampleVector(trades, 2.0);
  assert.equal(vector.count, 2000);
  assert.ok(vector.exitR instanceof Float64Array);
  assert.ok(vector.flags instanceof Uint8Array);
  assert.ok(vector.chronoOrder instanceof Uint32Array);

  const strategyCfg = {
    sl_type: 'lookback_low/high',
    sl_lookback_period: 10,
    sl_lookback_timeframe: '5m',
    timeframe: '5m',
    tp_ratio: 2.0,
  };

  // Lookback What-If simulation
  const lookbackWhatIf = simulateSlWhatIfFromVector(vector, strategyCfg, {
    kind: 'lookback',
    period: 3,
    timeframe: '5m',
    mode: 'scaled_tp',
    includeCurve: true,
    maxCurvePoints: 80,
  });
  // Scale What-If simulation
  const scaleWhatIf = simulateSlWhatIfFromVector(vector, strategyCfg, {
    kind: 'scale',
    scale: 0.6,
    mode: 'scaled_tp',
    includeCurve: true,
    maxCurvePoints: 80,
  });
  const elapsedMs = performance.now() - t0;

  assert.ok(elapsedMs < 500, `Expected 2,000-trade extraction + 2 What-If runs under 500ms, took ${elapsedMs.toFixed(1)}ms`);
  assert.equal(lookbackWhatIf.tradesCount, 2000);
  assert.ok(lookbackWhatIf.deltas.totalR > 0);
  assert.equal(lookbackWhatIf.verdict.tone, 'green');
  assert.equal(lookbackWhatIf.plan.kind, 'lookback');
  assert.equal(lookbackWhatIf.plan.updates.sl_lookback_period, 3);
  assert.ok(lookbackWhatIf.curves.actual.length <= 80 && lookbackWhatIf.curves.actual.length >= 2);
  assert.equal(lookbackWhatIf.curves.actual.length, lookbackWhatIf.curves.simulated.length);

  assert.equal(scaleWhatIf.kind, 'scale');
  assert.equal(scaleWhatIf.effectiveScale, 0.6);
  assert.ok(scaleWhatIf.deltas.totalR > 0);
  assert.ok(scaleWhatIf.curves.simulated.length <= 80);
});

test('promotion builders, summary, and timeline payload handle lookback SL adjustment cleanly', () => {
  const lbPlan = computeSlLookbackAdjustmentPlan(
    { sl_type: 'lookback_low/high', sl_lookback_period: 10, sl_lookback_timeframe: '5m' },
    { period: 3, timeframe: '5m' }
  );

  const activeRes = buildActiveConfigPromotionUpdate({
    activeConfig: {
      strategy_label: 'Alpha',
      risk_pct_per_trade: 1,
      max_total_risk_pct: 4,
      sl_type: 'lookback_low/high',
      sl_lookback_period: 10,
      sl_lookback_timeframe: '5m',
    },
    strategyLabel: 'Alpha',
    action: 'promote',
    slAdjustment: lbPlan,
  });
  assert.equal(activeRes.appliedAs, 'base');
  assert.equal(activeRes.patch.sl_lookback_period, 3);
  assert.equal(activeRes.patch.sl_lookback_timeframe, undefined);

  const presetRes = buildPromotedPresetPayload({
    fallbackConfig: {
      strategy_label: 'Alpha',
      risk_pct_per_trade: 1,
      max_total_risk_pct: 4,
      sl_type: 'pct',
      sl_distance_pct: 1.0,
    },
    strategyLabel: 'Alpha',
    action: 'promote',
    slAdjustment: computeSlLookbackAdjustmentPlan(
      { sl_type: 'pct', sl_distance_pct: 1.0, timeframe: '5m' },
      { period: 4, timeframe: '15m' }
    ),
  });
  assert.equal(presetRes.payload.sl_type, 'lookback_low/high');
  assert.equal(presetRes.payload.sl_lookback_period, 4);
  assert.equal(presetRes.payload.sl_lookback_timeframe, '15m');

  const summary = summarizePromotionChanges({
    action: 'promote',
    slAdjustment: lbPlan,
  });
  assert.equal(summary.slChanged, true);
  assert.ok(summary.summaryLabel.includes('SL Lookback'));

  const eventPayload = buildPromotionEventPayload({
    item: { strategyLabel: 'Alpha', qualifiesForPromotion: true, netPnl: 120, winRate: 60, profitFactor: 2.1, tradesCount: 15 },
    action: 'promote',
    slAdjustment: lbPlan,
    windowDays: 7,
    mode: 'paper',
  });
  assert.ok(eventPayload.note.includes('SL Lookback'));
  assert.ok(eventPayload.note.includes('10 → 3 bars (5m)'));
});

test('SL review UI exposes lookback recommendations, What-If sandbox, and side-by-side comparison controls', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const panelSrc = fs.readFileSync(path.join(__dirname, '../components/SlSensitivityPanel.jsx'), 'utf-8');
  assert.ok(panelSrc.includes('data-testid="sl-lookback-recommendations"'));
  assert.ok(panelSrc.includes('data-testid="sl-whatif-compare-section"'));
  assert.ok(panelSrc.includes('data-testid="sl-whatif-comparison-table"'));
  assert.ok(panelSrc.includes('data-testid="sl-whatif-sparkline"'));
  assert.ok(panelSrc.includes('data-testid="sl-whatif-bars-slider"'));
  assert.ok(panelSrc.includes('extractSlSampleVector'));

  const promoSrc = fs.readFileSync(path.join(__dirname, '../components/PastWeekPromotionPanel.jsx'), 'utf-8');
  assert.ok(promoSrc.includes('data-testid="promo-sl-mode-lookback"'));
  assert.ok(promoSrc.includes('data-testid="promo-sl-lookback-bars-input"'));
  assert.ok(promoSrc.includes('data-testid="promo-sl-lookback-tf-select"'));
  assert.ok(promoSrc.includes('data-testid="promo-sl-whatif-comparison"'));
});



