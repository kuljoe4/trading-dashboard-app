import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MIN_TUNING_SAMPLE,
  analyzeStrategySlotsAndTunes,
  computeMaxOpenTradesPlan,
  computeRecommendedTunesPlan,
  sanitizeSlotAndTunePatch,
  applySlotAndTuneAdjustmentsToConfig,
  resolveCurrentSlotConfig,
} from '../utils/strategyTuning.js';
import {
  buildActiveConfigPromotionUpdate,
  buildPromotedPresetPayload,
  summarizePromotionChanges,
} from '../utils/strategyPromotion.js';
import { buildPromotionEventPayload } from '../utils/promotionTimeline.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_TS = Date.parse('2026-07-01T00:00:00Z');
const MIN_MS = 60 * 1000;

function mkTrade({
  symbol = 'BTCUSDT',
  startMin = 0,
  durMin = 30,
  pnl = 20,
  exitRr = 2,
  maxRr = null,
  minRr = -0.3,
  status = 'CLOSED',
  tpRatio = 2.0,
} = {}) {
  const entryMs = BASE_TS + startMin * MIN_MS;
  const exitMs = entryMs + durMin * MIN_MS;
  return {
    symbol,
    status,
    pnl,
    exit_rr: exitRr,
    max_rr_achieved: maxRr !== null ? maxRr : Math.max(0.2, exitRr),
    min_rr_achieved: minRr,
    entry_ts_ms: entryMs,
    exit_ts_ms: exitMs,
    tp_ratio: tpRatio,
    initial_risk_usdt: 10,
  };
}

test('analyzeStrategySlotsAndTunes: sweep-line handles exact concurrency & equal-timestamp sequential trades', () => {
  // Trades 0 & 1 sequential touching at t=30m (must NOT overlap)
  // Trades 2, 3, 4 overlap simultaneously between t=100m..130m (peak=3)
  const trades = [
    mkTrade({ symbol: 'BTCUSDT', startMin: 0, durMin: 30, pnl: 20, exitRr: 2 }),
    mkTrade({ symbol: 'ETHUSDT', startMin: 30, durMin: 30, pnl: 15, exitRr: 1.5 }),
    mkTrade({ symbol: 'SOLUSDT', startMin: 100, durMin: 40, pnl: 20, exitRr: 2 }),
    mkTrade({ symbol: 'XRPUSDT', startMin: 105, durMin: 35, pnl: 18, exitRr: 1.8 }),
    mkTrade({ symbol: 'ADAUSDT', startMin: 110, durMin: 30, pnl: 16, exitRr: 1.6 }),
    mkTrade({ symbol: 'DOGEUSDT', startMin: 200, durMin: 25, pnl: -10, exitRr: -1 }),
  ];

  const analysis = analyzeStrategySlotsAndTunes(trades, {
    max_open_trades: 3,
    risk_pct_per_trade: 1,
    max_total_risk_pct: 5,
    auto_adjust_max_trades_enabled: false,
  });

  assert.equal(analysis.totalEvaluated, 6);
  assert.equal(analysis.concurrency.hasIntervalData, true);
  assert.equal(analysis.concurrency.peakConcurrentTrades, 3);
  assert.equal(analysis.concurrency.soloCount, 3); // trades 0, 1, 5
  assert.equal(analysis.concurrency.overlapCount, 3); // trades 2, 3, 4
  assert.equal(analysis.concurrency.capHitCount, 3);
  assert.equal(analysis.concurrency.capHitPct, 50);
  // Strong PF + 50% cap hit -> recommends increasing max_open_trades and enabling Auto-Adjust
  assert.equal(analysis.slotRecommendation.direction, 'increase');
  assert.ok(analysis.slotRecommendation.recommendedMaxOpenTrades > 3);
  assert.equal(analysis.autoAdjustRecommendation.action, 'enable');
  assert.equal(analysis.autoAdjustRecommendation.recommended.enabled, true);
  assert.ok(analysis.autoAdjustRecommendation.recommended.max >= analysis.slotRecommendation.recommendedMaxOpenTrades);
});

test('analyzeStrategySlotsAndTunes: recommends decreasing Max Open Trades and disabling Auto-Adjust when overlaps degrade', () => {
  // Solo trades win strongly (+2R), overlapping trades lose heavily (-1R)
  const trades = [
    mkTrade({ symbol: 'BTCUSDT', startMin: 0, durMin: 30, pnl: 20, exitRr: 2 }),
    mkTrade({ symbol: 'ETHUSDT', startMin: 60, durMin: 30, pnl: 20, exitRr: 2 }),
    mkTrade({ symbol: 'SOLUSDT', startMin: 120, durMin: 30, pnl: 20, exitRr: 2 }),
    // 4 overlapping losing trades
    mkTrade({ symbol: 'XRPUSDT', startMin: 200, durMin: 40, pnl: -10, exitRr: -1, maxRr: 0.1 }),
    mkTrade({ symbol: 'ADAUSDT', startMin: 205, durMin: 40, pnl: -10, exitRr: -1, maxRr: 0.1 }),
    mkTrade({ symbol: 'DOGEUSDT', startMin: 210, durMin: 40, pnl: -10, exitRr: -1, maxRr: 0.1 }),
    mkTrade({ symbol: 'LINKUSDT', startMin: 215, durMin: 40, pnl: -10, exitRr: -1, maxRr: 0.1 }),
  ];

  const analysis = analyzeStrategySlotsAndTunes(trades, {
    max_open_trades: 5,
    auto_adjust_max_trades_enabled: true,
    auto_adjust_max_trades_min: 2,
    auto_adjust_max_trades_max: 8,
    auto_adjust_max_trades_step: 1,
  });

  assert.equal(analysis.slotRecommendation.direction, 'decrease');
  assert.ok(analysis.slotRecommendation.recommendedMaxOpenTrades < 5);
  assert.equal(analysis.autoAdjustRecommendation.action, 'disable');
  assert.equal(analysis.autoAdjustRecommendation.recommended.enabled, false);
});

test('analyzeStrategySlotsAndTunes: recommends TP raise when winners routinely overshoot TP', () => {
  const trades = [
    mkTrade({ startMin: 0, pnl: 20, exitRr: 2.0, maxRr: 3.4, tpRatio: 2.0 }),
    mkTrade({ startMin: 60, pnl: 20, exitRr: 2.0, maxRr: 3.1, tpRatio: 2.0 }),
    mkTrade({ startMin: 120, pnl: 20, exitRr: 2.0, maxRr: 2.9, tpRatio: 2.0 }),
    mkTrade({ startMin: 180, pnl: 20, exitRr: 2.0, maxRr: 3.2, tpRatio: 2.0 }),
    mkTrade({ startMin: 240, pnl: 20, exitRr: 2.0, maxRr: 3.0, tpRatio: 2.0 }),
    mkTrade({ startMin: 300, pnl: -10, exitRr: -1.0, maxRr: 0.2, tpRatio: 2.0 }),
  ];

  const analysis = analyzeStrategySlotsAndTunes(trades, { tp_mode: 'fixed', tp_ratio: 2.0 });
  const tpTune = analysis.tunes.find((t) => t.id === 'tp_ratio');
  assert.ok(tpTune, 'Expected TP raise tune');
  assert.ok(tpTune.updates.tp_ratio > 2.0);
  assert.match(tpTune.title, /Raise Take Profit/i);
});

test('analyzeStrategySlotsAndTunes: recommends TP tighten, Trailing Stop, Cooldown, and Max/Symbol cap from quantitative trade patterns', () => {
  // Frequent near-misses around 2.1R (target 3.0R) reversing to losses, clustered within <=10m bursts, same symbol overlapping
  const trades = [
    mkTrade({ symbol: 'BTCUSDT', startMin: 0, durMin: 35, pnl: -10, exitRr: -1.0, maxRr: 2.2, tpRatio: 3.0 }),
    mkTrade({ symbol: 'BTCUSDT', startMin: 5, durMin: 35, pnl: -10, exitRr: -1.0, maxRr: 2.3, tpRatio: 3.0 }),
    mkTrade({ symbol: 'ETHUSDT', startMin: 10, durMin: 35, pnl: -8, exitRr: -0.8, maxRr: 2.1, tpRatio: 3.0 }),
    mkTrade({ symbol: 'ETHUSDT', startMin: 15, durMin: 35, pnl: -10, exitRr: -1.0, maxRr: 2.2, tpRatio: 3.0 }),
    mkTrade({ symbol: 'SOLUSDT', startMin: 20, durMin: 35, pnl: -9, exitRr: -0.9, maxRr: 2.0, tpRatio: 3.0 }),
    mkTrade({ symbol: 'XRPUSDT', startMin: 25, durMin: 35, pnl: -8, exitRr: -0.8, maxRr: 2.1, tpRatio: 3.0 }),
    mkTrade({ symbol: 'BTCUSDT', startMin: 120, durMin: 40, pnl: 30, exitRr: 3.0, maxRr: 3.0, tpRatio: 3.0 }),
    mkTrade({ symbol: 'ETHUSDT', startMin: 240, durMin: 40, pnl: 30, exitRr: 3.0, maxRr: 3.0, tpRatio: 3.0 }),
  ];

  const analysis = analyzeStrategySlotsAndTunes(trades, {
    tp_mode: 'fixed',
    tp_ratio: 3.0,
    trailing_stop_enabled: false,
    min_trade_interval_min: 0,
    max_open_trades: 5,
    max_open_trades_per_symbol: 3,
  });

  const tpTune = analysis.tunes.find((t) => t.id === 'tp_ratio');
  const trailTune = analysis.tunes.find((t) => t.id === 'trailing_stop');
  const cooldownTune = analysis.tunes.find((t) => t.id === 'min_trade_interval');
  const maxSymTune = analysis.tunes.find((t) => t.id === 'max_per_symbol');

  assert.ok(tpTune && tpTune.updates.tp_ratio < 3.0, 'Expected TP tighten tune');
  assert.ok(trailTune && trailTune.updates.trailing_stop_enabled === true && trailTune.updates.trailing_stop_type === 'rr', 'Expected Trailing Stop enable tune');
  assert.ok(cooldownTune && cooldownTune.updates.min_trade_interval_min === 15, 'Expected Entry Cooldown tune');
  assert.ok(maxSymTune && maxSymTune.updates.max_open_trades_per_symbol === 1, 'Expected Max/Symbol cap tune');
});

test('analyzeStrategySlotsAndTunes: recommends BE Risk Release for profitable high-BE long-hold trades', () => {
  const trades = Array.from({ length: MIN_TUNING_SAMPLE }, (_, i) =>
    mkTrade({
      symbol: i % 2 === 0 ? 'BTCUSDT' : 'ETHUSDT',
      startMin: i * 90,
      durMin: 45,
      pnl: i === 5 ? -10 : 22,
      exitRr: i === 5 ? -1 : 2.2,
      maxRr: i === 5 ? 0.2 : 2.3,
    })
  );

  const analysis = analyzeStrategySlotsAndTunes(trades, {
    max_open_trades: 4,
    release_risk_on_est_pnl_be: false,
  });

  const beTune = analysis.tunes.find((t) => t.id === 'be_risk_release');
  assert.ok(beTune, 'Expected BE Risk Release tune');
  assert.equal(beTune.updates.release_risk_on_est_pnl_be, true);
  assert.equal(beTune.updates.release_risk_est_pnl_mode, 'rr');
  assert.equal(beTune.updates.release_risk_est_pnl_min_rr, 0.1);
});

test('computeMaxOpenTradesPlan enforces bounds and auto-adjust ceiling invariant', () => {
  const baseCfg = {
    max_open_trades: 4,
    auto_adjust_max_trades_enabled: true,
    auto_adjust_max_trades_min: 2,
    auto_adjust_max_trades_max: 6,
    auto_adjust_max_trades_step: 1,
  };

  // Raising base max_open_trades above auto_max (without touching autoAdjust) must lift auto_max safely
  const liftedPlan = computeMaxOpenTradesPlan(baseCfg, {
    includeMaxTrades: true,
    targetMaxOpenTrades: 8,
    includeAutoAdjust: false,
  });
  assert.equal(liftedPlan.hasChange, true);
  assert.equal(liftedPlan.updates.max_open_trades, 8);
  assert.equal(liftedPlan.updates.auto_adjust_max_trades_max, 9);

  // Turning Auto-Adjust ON persists min/max/step and enforces autoMax >= baseMax
  const enablePlan = computeMaxOpenTradesPlan(
    { max_open_trades: 6, auto_adjust_max_trades_enabled: false },
    {
      includeMaxTrades: false,
      includeAutoAdjust: true,
      autoEnabled: true,
      autoMin: 3,
      autoMax: 4, // below base max 6 -> clamped up to 6
      autoStep: 9, // above max 5 -> clamped to 5
    }
  );
  assert.equal(enablePlan.updates.auto_adjust_max_trades_enabled, true);
  assert.equal(enablePlan.updates.auto_adjust_max_trades_min, 3);
  assert.equal(enablePlan.updates.auto_adjust_max_trades_max, 6);
  assert.equal(enablePlan.updates.auto_adjust_max_trades_step, 5);
});

test('sanitizeSlotAndTunePatch strips unknown fields and clamps values', () => {
  const patch = sanitizeSlotAndTunePatch({
    slotPlan: {
      updates: {
        max_open_trades: 999,
        auto_adjust_max_trades_enabled: true,
        malicious_key: 'drop-me',
      },
    },
    tunePlan: {
      updates: {
        tp_ratio: 2.5,
        min_trade_interval_min: 15,
        leverage: 100, // forbidden / not in allowlist
      },
    },
  });

  assert.equal(patch.max_open_trades, 50);
  assert.equal(patch.auto_adjust_max_trades_enabled, true);
  assert.equal(patch.tp_ratio, 2.5);
  assert.equal(patch.min_trade_interval_min, 15);
  assert.equal('malicious_key' in patch, false);
  assert.equal('leverage' in patch, false);

  const applied = applySlotAndTuneAdjustmentsToConfig(
    { strategy_label: 'Alpha', max_open_trades: 3 },
    { slotPlan: { updates: { max_open_trades: 5 } } }
  );
  assert.equal(applied.max_open_trades, 5);
  assert.equal(resolveCurrentSlotConfig(applied).currentMaxOpenTrades, 5);
});

test('End-to-end promotion, preset, summary, and timeline integration for tune & promote actions', () => {
  const baseCfg = {
    strategy_label: 'Alpha Momentum',
    risk_pct_per_trade: 1.0,
    max_total_risk_pct: 5.0,
    max_open_trades: 3,
    auto_adjust_max_trades_enabled: false,
    tp_ratio: 2.0,
    strategy_variants: [
      {
        strategy_label: 'Beta MeanRev',
        risk_pct_per_trade: 0.5,
        max_total_risk_pct: 2.5,
        max_open_trades: 4,
        trailing_stop_enabled: false,
      },
    ],
  };

  const slotPlan = computeMaxOpenTradesPlan(baseCfg, {
    includeMaxTrades: true,
    targetMaxOpenTrades: 5,
    includeAutoAdjust: true,
    autoEnabled: true,
    autoMin: 4,
    autoMax: 8,
    autoStep: 1,
  });

  const tunePlan = computeRecommendedTunesPlan([
    {
      id: 'tp_ratio',
      shortBadge: 'TP 2R→2.5R',
      updates: { tp_ratio: 2.5 },
      changes: [{ field: 'tp_ratio', label: 'TP Ratio', category: 'exit', before: '2R', after: '2.5R' }],
    },
  ]);

  const noRiskPlan = {
    currentRiskPerTrade: 1.0,
    nextRiskPerTrade: 1.0,
    currentMaxTotalRisk: 5.0,
    nextMaxTotalRisk: 5.0,
    scaleRiskPerTrade: false,
    scaleCapacity: false,
  };

  // 1. Base strategy active update (tune-only)
  const baseUpdate = buildActiveConfigPromotionUpdate({
    activeConfig: baseCfg,
    strategyLabel: 'Alpha Momentum',
    riskPlan: noRiskPlan,
    action: 'tune',
    slotPlan,
    tunePlan,
  });
  assert.equal(baseUpdate.appliedAs, 'base');
  assert.equal(baseUpdate.patch.max_open_trades, 5);
  assert.equal(baseUpdate.patch.auto_adjust_max_trades_enabled, true);
  assert.equal(baseUpdate.patch.auto_adjust_max_trades_max, 8);
  assert.equal(baseUpdate.patch.tp_ratio, 2.5);
  assert.equal(baseUpdate.patch.risk_pct_per_trade, undefined);

  // 2. Variant active update
  const variantSlotPlan = computeMaxOpenTradesPlan(baseCfg.strategy_variants[0], {
    includeMaxTrades: true,
    targetMaxOpenTrades: 2,
  });
  const variantUpdate = buildActiveConfigPromotionUpdate({
    activeConfig: baseCfg,
    strategyLabel: 'Beta MeanRev',
    riskPlan: {
      currentRiskPerTrade: 0.5,
      nextRiskPerTrade: 0.5,
      currentMaxTotalRisk: 2.5,
      nextMaxTotalRisk: 2.5,
      scaleRiskPerTrade: false,
      scaleCapacity: false,
    },
    action: 'tune',
    slotPlan: variantSlotPlan,
  });
  assert.equal(variantUpdate.appliedAs, 'variant');
  assert.equal(variantUpdate.variantIndex, 0);
  assert.equal(variantUpdate.updatedConfig.strategy_variants[0].max_open_trades, 2);

  // 3. Preset payload
  const presetResult = buildPromotedPresetPayload({
    preset: { name: 'Alpha Momentum', config: { ...baseCfg } },
    strategyLabel: 'Alpha Momentum',
    riskPlan: noRiskPlan,
    action: 'tune',
    slotPlan,
    tunePlan,
  });
  assert.equal(presetResult.payload.max_open_trades, 5);
  assert.equal(presetResult.payload.auto_adjust_max_trades_enabled, true);
  assert.equal(presetResult.payload.tp_ratio, 2.5);

  // 4. Summary & Timeline event payload (action: 'tune' -> backend DTO 'config_change')
  const summary = summarizePromotionChanges({
    action: 'tune',
    riskPlan: noRiskPlan,
    slotPlan,
    tunePlan,
  });
  assert.equal(summary.slotChanged, true);
  assert.equal(summary.autoAdjustChanged, true);
  assert.equal(summary.tunesChanged, true);
  assert.equal(summary.hasAnyChange, true);

  const eventPayload = buildPromotionEventPayload({
    item: {
      strategyLabel: 'Alpha Momentum',
      trades: 12,
      netPnl: 220,
      winRate: 66.7,
      profitFactor: 2.1,
    },
    action: 'tune',
    riskPlan: noRiskPlan,
    slotPlan,
    tunePlan,
    mode: 'paper',
    appliedTargets: ['running session', 'preset "Alpha Momentum"'],
    windowDays: 7,
    source: 'history',
  });
  assert.equal(eventPayload.action, 'config_change');
  assert.ok(Array.isArray(eventPayload.changes) && eventPayload.changes.length >= 3);
  assert.ok(eventPayload.changes.some((c) => c.field === 'max_open_trades'));
  assert.ok(eventPayload.changes.some((c) => c.field === 'tp_ratio'));
  assert.ok(eventPayload.note.length <= 240);
  assert.equal(eventPayload.note.includes('<'), false);
});

test('Static UI wiring check across PastWeekPromotionPanel, HistoryView, and ConfigModal', () => {
  const panelSrc = fs.readFileSync(path.join(__dirname, '../components/PastWeekPromotionPanel.jsx'), 'utf8');
  const historySrc = fs.readFileSync(path.join(__dirname, '../views/HistoryView.jsx'), 'utf8');
  const modalSrc = fs.readFileSync(path.join(__dirname, '../components/ConfigModal.jsx'), 'utf8');

  assert.match(panelSrc, /analyzeStrategySlotsAndTunes/);
  assert.match(panelSrc, /computeMaxOpenTradesPlan/);
  assert.match(panelSrc, /computeRecommendedTunesPlan/);
  assert.match(panelSrc, /data-testid="promote-slots-section"/);
  assert.match(panelSrc, /data-testid="promote-recommended-tunes-section"/);
  assert.match(panelSrc, /data-testid="promo-preset-slots-tunes"/);
  assert.match(panelSrc, /data-testid=\{`tune-card-btn-\$\{item\.rank\}`\}/);
  assert.match(panelSrc, /slotPlan:/);
  assert.match(panelSrc, /tunePlan:/);

  assert.match(historySrc, /slotPlan\s*=\s*null/);
  assert.match(historySrc, /tunePlan\s*=\s*null/);
  assert.match(historySrc, /action === 'tune'/);

  assert.match(modalSrc, /sanitizeSlotAndTunePatch/);
  assert.match(modalSrc, /slotPlan\s*=\s*null/);
  assert.match(modalSrc, /tunePlan\s*=\s*null/);
  assert.match(modalSrc, /action === 'tune'/);
});

test('Dynamic R:R (exp_rr_seq & exp_rr_seq_switch) never recommends unused tp_ratio and tunes ratchet ladder + paired trailing stop instead', () => {
  // Mirrors real user strategy: Seq 1.2/2/3/5R with inherited base tp_ratio: 0.67, high MFE (2.59R) and 1.67R giveback
  const trades = [];
  for (let i = 0; i < 12; i++) {
    const isReversal = i < 2;
    trades.push(
      mkTrade({
        symbol: `TOK${i}USDT`,
        startMin: i * 180,
        durMin: 120,
        pnl: isReversal ? -10 : 80,
        exitRr: isReversal ? -0.1 : 0.9,
        maxRr: isReversal ? 1.5 : 2.7,
        minRr: -0.35,
      })
    );
  }

  const ratchetCfg = {
    tp_mode: 'exp_rr_seq',
    tp_ratio: 0.67, // inherited base field — ignored by engine in exp_rr_seq
    live_rr_sequence: [1.2, 2, 3, 5],
    exit_rr_sequence: [0, 1, 2, 3],
    trailing_stop_enabled: false,
  };

  const analysis = analyzeStrategySlotsAndTunes(trades, ratchetCfg);
  assert.equal(analysis.diagnostics.isDynamicRr, true);
  assert.equal(analysis.tunes.some((t) => t.id === 'tp_ratio'), false, 'Must NEVER recommend tp_ratio for exp_rr_seq');

  const ladderTune = analysis.tunes.find((t) => t.id === 'rr_ladder');
  assert.ok(ladderTune, 'Expected a ratchet ladder tune (tighten lock floors)');
  assert.equal(ladderTune.title, 'Tighten Ratchet Lock Floors');
  assert.deepEqual(ladderTune.updates.live_rr_sequence, [1.2, 2, 3, 5]);
  assert.equal(ladderTune.updates.exit_rr_sequence.length, 4);
  assert.ok(ladderTune.updates.exit_rr_sequence[0] > 0, 'Expected tightened rung 1 lock floor');

  const trailTune = analysis.tunes.find((t) => t.id === 'trailing_stop');
  assert.ok(trailTune, 'Expected paired trailing stop tune');
  assert.equal(trailTune.title, 'Pair R:R Trailing with Ratchets');
  assert.equal(trailTune.updates.trailing_activation_rr, 1.2, 'Trailing activation should align with first ratchet trigger');
  assert.match(trailTune.detail, /ratchet ladder/i);

  // Verify sanitization & immutable application preserve matching-length sequences
  const tunePlan = computeRecommendedTunesPlan([ladderTune, trailTune]);
  const sanitized = sanitizeSlotAndTunePatch({ tunePlan });
  assert.deepEqual(sanitized.live_rr_sequence, [1.2, 2, 3, 5]);
  assert.deepEqual(sanitized.exit_rr_sequence, ladderTune.updates.exit_rr_sequence);
  assert.equal(sanitized.tp_ratio, undefined);

  const merged = applySlotAndTuneAdjustmentsToConfig(ratchetCfg, { tunePlan });
  assert.deepEqual(merged.exit_rr_sequence, ladderTune.updates.exit_rr_sequence);
  assert.equal(merged.trailing_stop_enabled, true);

  // Also check malformed/mismatched sequence pairs are rejected by sanitizeSlotAndTunePatch
  const invalidPatch = sanitizeSlotAndTunePatch({
    tunePlan: { updates: { live_rr_sequence: [1.2, 2], exit_rr_sequence: [0] } },
  });
  assert.equal(invalidPatch, null);

  // Case: frequent stalls before first ratchet trigger (exp_rr_seq_switch) -> lower rung 1 trigger
  const stallTrades = [];
  for (let i = 0; i < 10; i++) {
    const hitFirst = i < 2;
    stallTrades.push(
      mkTrade({
        symbol: `STL${i}USDT`,
        startMin: i * 180,
        durMin: 60,
        pnl: hitFirst ? 110 : -80,
        exitRr: hitFirst ? 1.1 : -0.8,
        maxRr: hitFirst ? 1.8 : 1.05,
        minRr: -0.9,
      })
    );
  }
  const switchAnalysis = analyzeStrategySlotsAndTunes(stallTrades, {
    tp_mode: 'exp_rr_seq_switch',
    tp_ratio: 0.67,
    live_rr_sequence: [1.5, 2.5, 4],
    exit_rr_sequence: [0, 1, 2],
    peak_rr_switch_threshold: 2,
  });
  assert.equal(switchAnalysis.tunes.some((t) => t.id === 'tp_ratio'), false, 'Must NEVER recommend tp_ratio for exp_rr_seq_switch');
  const lowerRungTune = switchAnalysis.tunes.find((t) => t.id === 'rr_ladder');
  assert.ok(lowerRungTune, 'Expected Lower First Ratchet Trigger tune');
  assert.equal(lowerRungTune.title, 'Lower First Ratchet Trigger');
  assert.ok(lowerRungTune.updates.live_rr_sequence[0] < 1.5);
  assert.equal(lowerRungTune.updates.live_rr_sequence.length, lowerRungTune.updates.exit_rr_sequence.length);
});

