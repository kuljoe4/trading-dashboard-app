import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeSlSensitivityAndDuration,
  computeSlAdjustmentPlan,
  applySlAdjustmentToConfig,
} from '../utils/slSensitivity.js';
import {
  aggregatePastWeekStrategies,
  buildActiveConfigPromotionUpdate,
  buildPromotedPresetPayload,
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

