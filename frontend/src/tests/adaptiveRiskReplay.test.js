import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractTradeVectors,
  runAdaptiveReplay,
  resolveRiskScalingMode,
  buildAdaptiveSizingPatch,
  computeEffectiveMaxTotalRiskPct,
} from '../utils/adaptiveRiskReplay.js';

function makeTradeSeries(pnls, startTs = 1700000000000) {
  return pnls.map((pnl, idx) => ({
    id: `t-${idx}`,
    symbol: idx % 2 === 0 ? 'BTCUSDT' : 'ETHUSDT',
    pnl,
    rr: pnl / 100,
    initial_risk_usdt: 100,
    exit_ts: startTs + idx * 3600000,
    status: 'CLOSED',
  }));
}

test('resolveRiskScalingMode preserves legacy martingale_enabled backward compatibility', () => {
  assert.equal(resolveRiskScalingMode({ martingale_enabled: true }), 'martingale');
  assert.equal(resolveRiskScalingMode({ martingale_enabled: false }), 'fixed');
  assert.equal(resolveRiskScalingMode({ martingale_enabled: true, risk_scaling_mode: 'regime_scaler' }), 'regime_scaler');
  assert.equal(resolveRiskScalingMode({ risk_scaling_mode: 'anti_martingale' }), 'anti_martingale');
  assert.equal(resolveRiskScalingMode({ risk_scaling_mode: 'cold_throttle' }), 'cold_throttle');
  assert.equal(resolveRiskScalingMode({ risk_scaling_mode: 'fractional_kelly' }), 'fractional_kelly');
  assert.equal(resolveRiskScalingMode({ risk_scaling_mode: 'auto_edge' }), 'auto_edge');
});

test('martingale mode escalates on consecutive losses and triggers hard reset cap', () => {
  const trades = makeTradeSeries([-100, -100, -100, -100, 200]);
  const vectors = extractTradeVectors(trades, 10000, 1.0);
  const replay = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    risk_scaling_mode: 'martingale',
    martingale_multiplier: 2.0,
    martingale_max_steps: 4,
    martingale_reset_threshold_pct: 4.5, // 1% -> 2% -> 4% -> 8% (RESET to 1%)
    martingale_post_reset_behavior: 'wait',
  });

  assert.equal(replay.buckets.length, 5);
  assert.equal(replay.buckets[0].multiplier, 1.0);
  assert.equal(replay.buckets[1].multiplier, 2.0);
  assert.equal(replay.buckets[2].multiplier, 4.0);
  assert.equal(replay.buckets[3].multiplier, 1.0);
  assert.equal(replay.buckets[3].thresholdReset, true);
  assert.equal(replay.summary.resetCount, 2); // trade #4 and trade #5 both exceed 4.5% under 'wait'
});

test('anti_martingale compounds on win streaks and resets immediately on any loss', () => {
  const trades = makeTradeSeries([150, 150, 150, -100, 150]);
  const vectors = extractTradeVectors(trades, 10000, 1.0);
  const replay = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    risk_scaling_mode: 'anti_martingale',
    anti_martingale_multiplier: 1.5,
    anti_martingale_max_steps: 2,
    anti_martingale_max_risk_pct: 4.0,
  });

  assert.equal(replay.buckets[0].multiplier, 1.0);
  assert.equal(replay.buckets[1].multiplier, 1.5);
  assert.equal(replay.buckets[2].multiplier, 2.25);
  assert.equal(replay.buckets[3].multiplier, 2.25); // capped at max_steps=2
  assert.equal(replay.buckets[4].multiplier, 1.0); // reset after trade #4 loss
});

test('cold_throttle steps down on loss streaks and restores only after recovery_wins consecutive wins', () => {
  const trades = makeTradeSeries([-100, -100, -100, 150, 150, 150]);
  const vectors = extractTradeVectors(trades, 10000, 1.0);
  const replay = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    risk_scaling_mode: 'cold_throttle',
    cold_throttle_step_factor: 0.7,
    cold_throttle_min_multiplier: 0.4,
    cold_throttle_recovery_wins: 2,
  });

  assert.equal(replay.buckets[0].multiplier, 1.0);
  assert.equal(replay.buckets[1].multiplier, 0.7);
  assert.equal(replay.buckets[2].multiplier, 0.49);
  assert.equal(replay.buckets[3].multiplier, 0.4); // hit floor (0.7^3 = 0.343 -> clamped to 0.4)
  assert.equal(replay.buckets[4].multiplier, 0.4); // only 1 recovery win so far -> still throttled
  assert.equal(replay.buckets[5].multiplier, 1.0); // 2nd recovery win restored full 1.0x
  assert.ok(replay.summary.adaptiveMaxDrawdownPct < replay.summary.flatMaxDrawdownPct);
});

test('regime_scaler boosts in hot rolling PF/WR regime and throttles to probe floor in cold regime', () => {
  // 8 wins (hot regime) followed by 10 losses (cold regime)
  const pnls = [
    200, 200, 200, 200, 200, 200, 200, 200,
    -100, -100, -100, -100, -100, -100, -100, -100, -100, -100,
  ];
  const trades = makeTradeSeries(pnls);
  const vectors = extractTradeVectors(trades, 10000, 1.0);
  const replay = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    risk_scaling_mode: 'regime_scaler',
    regime_window_trades: 8,
    regime_pf_boost_threshold: 1.5,
    regime_pf_cut_threshold: 1.0,
    regime_wr_boost_pct: 50,
    regime_boost_multiplier: 1.5,
    regime_throttle_multiplier: 0.35,
    regime_max_risk_pct: 4.0,
  });

  // First 3 trades are warmup (minSample = max(3, ceil(8*0.25)) = 3)
  assert.equal(replay.buckets[0].multiplier, 1.0);
  assert.equal(replay.buckets[1].multiplier, 1.0);
  assert.equal(replay.buckets[2].multiplier, 1.0);
  // Trade #4 sees 3 straight wins -> hot regime boost 1.5x
  assert.equal(replay.buckets[3].multiplier, 1.5);
  // Final trade sees 8 straight losses in trailing window -> cold probe floor 0.35x
  assert.equal(replay.buckets[replay.buckets.length - 1].multiplier, 0.35);
  assert.ok(replay.summary.adaptiveNetPnl > replay.summary.flatNetPnl);
});

test('fractional_kelly computes exact f* = W - (1-W)/R, clamps to [min, max], throttles negative edge, and scales max total risk', () => {
  // 10-trade window: 6 wins (+2R = +200) and 4 losses (-1R = -100) -> W=0.6, R=2.0 -> f* = 0.6 - 0.4/2 = 0.40 (40%)
  // At 0.10 fraction -> 4.0% target risk -> 4.0x on 1.0% base (capped at kelly_max_risk_pct=3.5% -> 3.5x)
  // Followed by 10 losses -> W=0, f*=0 -> clamped to kelly_min_risk_pct=0.25% -> 0.25x
  const pnls = [
    200, -100, 200, -100, 200, -100, 200, -100, 200, 200, // 10 trades: 6W @ +2R, 4L @ -1R
    200, // trade #11 evaluates the exact 10-trade window above!
    -100, -100, -100, -100, -100, -100, -100, -100, -100, -100, -100, // cold wave
  ];
  const trades = makeTradeSeries(pnls);
  const vectors = extractTradeVectors(trades, 10000, 1.0);
  const replay = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    max_total_risk_pct: 5.0,
    risk_scaling_mode: 'fractional_kelly',
    adaptive_scale_max_total_risk: true,
    kelly_fraction: 0.08, // 40% * 0.08 = 3.2% risk (below 3.5% cap, tests uncapped exact math)
    kelly_window_trades: 10,
    kelly_min_risk_pct: 0.25,
    kelly_max_risk_pct: 3.5,
  });

  // First 5 trades are warmup (minSample = max(5, ceil(10*0.25)) = 5)
  assert.equal(replay.buckets[0].multiplier, 1.0);
  assert.equal(replay.buckets[4].multiplier, 1.0);

  // Trade #11 (index 10) sees exact 6W/4L window: f* = 40.0%, 0.08x Kelly = 3.2% risk -> 3.2x multiplier
  assert.equal(replay.buckets[10].fullKellyPct, 40);
  assert.equal(replay.buckets[10].multiplier, 3.2);
  assert.equal(replay.buckets[10].effectiveMaxTotalRiskPct, 16); // 5.0 * 3.2 = 16%

  // Final trade sees 10 consecutive losses -> f* = 0% -> probe floor 0.25% -> 0.25x, cap = 1.25%
  const lastBucket = replay.buckets[replay.buckets.length - 1];
  assert.equal(lastBucket.multiplier, 0.25);
  assert.equal(lastBucket.effectiveMaxTotalRiskPct, 1.25);
});

test('auto_edge cuts risk in cold waves, compounds win streaks in hot edge regimes, and caps boosts with fractional Kelly', () => {
  const pnls = [
    // Warmup loss -> throttle
    -100,
    // Hot streak (6 wins @ +2R) -> builds PF > 1.5, WR > 50%, positive f*
    200, 200, 200, 200, 200, 200,
    // Cold wave -> drops to cold defense floor
    -100, -100, -100, -100, -100, -100, -100, -100, -100,
  ];
  const trades = makeTradeSeries(pnls);
  const vectors = extractTradeVectors(trades, 10000, 1.0);
  const replay = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    max_total_risk_pct: 5.0,
    risk_scaling_mode: 'auto_edge',
    adaptive_scale_max_total_risk: true,
    regime_window_trades: 8,
    regime_pf_boost_threshold: 1.5,
    regime_pf_cut_threshold: 1.0,
    regime_wr_boost_pct: 50,
    regime_boost_multiplier: 1.35,
    regime_throttle_multiplier: 0.4,
    regime_max_risk_pct: 4.0,
    anti_martingale_multiplier: 1.35,
    anti_martingale_max_steps: 3,
    anti_martingale_max_risk_pct: 4.0,
    cold_throttle_step_factor: 0.75,
    cold_throttle_min_multiplier: 0.35,
    cold_throttle_recovery_wins: 2,
    kelly_fraction: 0.25,
    kelly_min_risk_pct: 0.25,
    kelly_max_risk_pct: 4.0,
  });

  // Trade #1 starts neutral
  assert.equal(replay.buckets[0].multiplier, 1.0);
  // Trade #2 sees warmup loss -> cold_throttle step 1 (0.75x)
  assert.equal(replay.buckets[1].multiplier, 0.75);
  assert.equal(replay.buckets[1].effectiveMaxTotalRiskPct, 3.75);
  // Trade #7 sees hot edge (5W/1L) + win streak -> boosted above 1.35x and capped by caps/Kelly
  assert.ok(replay.buckets[6].multiplier > 1.35, `Expected hot win-streak boost > 1.35, got ${replay.buckets[6].multiplier}`);
  assert.ok(replay.buckets[6].multiplier <= 4.0, `Expected cap <= 4.0, got ${replay.buckets[6].multiplier}`);
  assert.ok(replay.buckets[6].fullKellyPct > 0);
  // Final trade sees deep cold streak -> tightest floor 0.35x
  const lastBucket = replay.buckets[replay.buckets.length - 1];
  assert.equal(lastBucket.multiplier, 0.35);
  assert.equal(lastBucket.effectiveMaxTotalRiskPct, 1.75);
});

test('overlapping concurrent trades use strict entry-time causality (open trades cannot peek at each other)', () => {
  const base = 1700000000000;
  // Trade A & B both enter at t=0; A exits +200 at t=10h, B exits +200 at t=20h.
  // Under naive exit-order replay, B would see A's win and boost to 1.5x.
  // Under strict entry-time causal replay, B entered at t=0 before A closed, so B stays 1.0x!
  // Trade C enters at t=25h (after both A & B closed) -> sees 2 consecutive wins -> 2.25x!
  const trades = [
    { id: 'A', symbol: 'BTCUSDT', pnl: 200, rr: 2, initial_risk_usdt: 100, entry_ts: base, exit_ts: base + 10 * 3600000, status: 'CLOSED' },
    { id: 'B', symbol: 'ETHUSDT', pnl: 200, rr: 2, initial_risk_usdt: 100, entry_ts: base, exit_ts: base + 20 * 3600000, status: 'CLOSED' },
    { id: 'C', symbol: 'SOLUSDT', pnl: 100, rr: 1, initial_risk_usdt: 100, entry_ts: base + 25 * 3600000, exit_ts: base + 30 * 3600000, status: 'CLOSED' },
  ];
  const vectors = extractTradeVectors(trades, 10000, 1.0);
  assert.equal(vectors.hasConcurrentEntryTimes, true);

  const replay = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    risk_scaling_mode: 'anti_martingale',
    anti_martingale_multiplier: 1.5,
    anti_martingale_max_steps: 3,
    anti_martingale_max_risk_pct: 4.0,
  });

  assert.equal(replay.concurrentCausal, true);
  assert.equal(replay.buckets[0].multiplier, 1.0); // Trade A
  assert.equal(replay.buckets[1].multiplier, 1.0); // Trade B (already open at t=0!)
  assert.equal(replay.buckets[2].multiplier, 2.25); // Trade C (entered after A & B closed!)
});

test('performance & footprint benchmark: 5,000-trade O(N) replay + downsampling completes under 25ms and <= 160 buckets', () => {
  const N = 5000;
  const pnls = new Array(N);
  for (let i = 0; i < N; i++) {
    // Rotating wave of hot/cold regimes
    const phase = Math.sin(i / 35);
    const win = ((i * 2654435761) >>> 0) % 100 < (phase > 0 ? 64 : 32);
    pnls[i] = win ? 160 : -100;
  }
  const trades = makeTradeSeries(pnls);
  const vectors = extractTradeVectors(trades, 10000, 1.0);

  const t0 = performance.now();
  const replay = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    risk_scaling_mode: 'regime_scaler',
    regime_window_trades: 20,
    regime_pf_boost_threshold: 1.4,
    regime_pf_cut_threshold: 1.0,
    regime_wr_boost_pct: 50,
    regime_boost_multiplier: 1.5,
    regime_throttle_multiplier: 0.35,
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(replay.count, N);
  assert.ok(replay.bucketCount <= 160, `Expected <= 160 buckets, got ${replay.bucketCount}`);
  assert.ok(elapsedMs < 25, `Expected 5,000-trade replay < 25ms, took ${elapsedMs.toFixed(2)}ms`);
});

test('buildAdaptiveSizingPatch syncs martingale_enabled and adaptive_scale_max_total_risk cleanly', () => {
  const martPatch = buildAdaptiveSizingPatch({ risk_scaling_mode: 'martingale', martingale_multiplier: 1.8 });
  assert.equal(martPatch.risk_scaling_mode, 'martingale');
  assert.equal(martPatch.martingale_enabled, true);
  assert.equal(martPatch.adaptive_scale_max_total_risk, true);

  const regimePatch = buildAdaptiveSizingPatch({
    risk_scaling_mode: 'regime_scaler',
    regime_window_trades: 15,
    adaptive_scale_max_total_risk: false,
  });
  assert.equal(regimePatch.risk_scaling_mode, 'regime_scaler');
  assert.equal(regimePatch.martingale_enabled, false);
  assert.equal(regimePatch.regime_window_trades, 15);
  assert.equal(regimePatch.adaptive_scale_max_total_risk, false);
});

test('proportional max_total_risk_pct boosts on hot/recovery multipliers, tightens on cold throttle, respects toggle & 100% cap', () => {
  assert.equal(computeEffectiveMaxTotalRiskPct(5.0, 1.0, 2.0, 'martingale', true), 10.0);
  assert.equal(computeEffectiveMaxTotalRiskPct(5.0, 1.0, 0.4, 'cold_throttle', true), 2.0);
  assert.equal(computeEffectiveMaxTotalRiskPct(5.0, 1.0, 2.0, 'martingale', false), 5.0);
  assert.equal(computeEffectiveMaxTotalRiskPct(5.0, 1.0, 2.0, 'fixed', true), 5.0);
  assert.equal(computeEffectiveMaxTotalRiskPct(60.0, 2.0, 2.5, 'martingale', true), 100.0);

  const trades = makeTradeSeries([-100, -100, 200, 200, 200, 200]);
  const vectors = extractTradeVectors(trades, 10000, 1.0);
  const scaled = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    max_total_risk_pct: 5.0,
    risk_scaling_mode: 'anti_martingale',
    adaptive_scale_max_total_risk: true,
    anti_martingale_multiplier: 1.5,
    anti_martingale_max_steps: 2,
    anti_martingale_max_risk_pct: 4.0,
  });
  assert.equal(scaled.summary.baseMaxTotalRiskPct, 5.0);
  assert.equal(scaled.summary.peakEffectiveMaxTotalRiskPct, 11.25); // 5.0 * 2.25
  assert.equal(scaled.buckets[scaled.buckets.length - 1].effectiveMaxTotalRiskPct, 11.25);

  const unscaled = runAdaptiveReplay(vectors, {
    risk_pct_per_trade: 1.0,
    max_total_risk_pct: 5.0,
    risk_scaling_mode: 'anti_martingale',
    adaptive_scale_max_total_risk: false,
    anti_martingale_multiplier: 1.5,
    anti_martingale_max_steps: 2,
    anti_martingale_max_risk_pct: 4.0,
  });
  assert.equal(unscaled.summary.peakEffectiveMaxTotalRiskPct, 5.0);
  assert.equal(unscaled.summary.minEffectiveMaxTotalRiskPct, 5.0);
});

test('UI & API structural performance and mobile layout guards are in place', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const backtestPanel = fs.readFileSync(path.join(root, 'components/BacktestPanel.jsx'), 'utf8');
  const historyView = fs.readFileSync(path.join(root, 'views/HistoryView.jsx'), 'utf8');
  const visualizer = fs.readFileSync(path.join(root, 'components/AdaptiveRiskVisualizer.jsx'), 'utf8');
  const configModal = fs.readFileSync(path.join(root, 'components/ConfigModal.jsx'), 'utf8');
  const clientJs = fs.readFileSync(path.join(root, 'api/client.js'), 'utf8');

  assert.match(backtestPanel, /lazyWithRetry\(\(\) => import\(['"]\.\/AdaptiveRiskVisualizer['"]\)\)/);
  assert.match(historyView, /lazyWithRetry\(\(\) => import\(['"]\.\.\/components\/AdaptiveRiskVisualizer['"]\)\)/);
  assert.match(visualizer, /React\.memo\(function StaticThreePanelSvg/);
  assert.match(visualizer, /useDeferredValue/);
  assert.match(visualizer, /translate3d\(/);
  assert.match(visualizer, /buildSplitDeltaBandPaths/);
  assert.doesNotMatch(visualizer, /<text\b/);
  assert.doesNotMatch(visualizer, /<polygon\b/);
  assert.match(clientJs, /'risk_scaling_mode'/);
  assert.match(clientJs, /'adaptive_scale_max_total_risk'/);
  assert.match(clientJs, /'regime_window_trades'/);
  assert.match(clientJs, /'cold_throttle_step_factor'/);
  assert.match(clientJs, /'anti_martingale_multiplier'/);
  assert.match(clientJs, /'kelly_fraction'/);
  assert.match(clientJs, /'kelly_window_trades'/);
  assert.match(clientJs, /'kelly_min_risk_pct'/);
  assert.match(clientJs, /'kelly_max_risk_pct'/);

  // ConfigModal footer must stack vertically on mobile so Apply Changes is full-width and never clips
  assert.match(configModal, /pb-\[max\(0\.5rem,env\(safe-area-inset-bottom\)\)\]/);
  assert.match(configModal, /flex flex-col sm:flex-row sm:items-center gap-2 min-w-0/);
  assert.match(configModal, /w-full sm:w-auto sm:flex-1 min-w-0 min-h-\[40px\]/);
});
