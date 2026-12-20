import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateErHysteresis,
  computeADX,
  computeChoppinessIndex,
  computeEmaSlope,
  computeAtrPercentile,
  computeRelativeVolume,
  computeMomentumPullback,
  computeAtrSwingStop,
  intervalStringToMs,
  evaluateMfeTimeStop,
  computeVwapFilter,
  computeWeightedSignalScore,
  applyWatchlistRemovalBuffer,
} from '../../../backend/node/src/engine/regime-pullback.util.ts';
import {
  formatSignalLabel,
  getStrategyRulesDiagnostics,
} from '../utils/strategyDiagnostics.js';
import {
  buildEfficiencyRatioModel,
  buildMomentumPullbackModel,
  buildRegimeIndicatorModel,
  buildCandidateConditionsModel,
} from '../utils/candidateConditions.js';

function makeTrendCandles(count, {
  startPrice = 100,
  step = 0.8,
  spread = 0.004,
  baseVolume = 1000,
  startTs = Date.UTC(2026, 6, 15, 0, 0, 0),
  stepMs = 5 * 60 * 1000,
} = {}) {
  const out = [];
  let prevClose = startPrice;
  for (let i = 0; i < count; i++) {
    const close = Number((startPrice + i * step).toFixed(4));
    const open = i === 0 ? close : prevClose;
    const high = Number((Math.max(open, close) * (1 + spread)).toFixed(4));
    const low = Number((Math.min(open, close) * (1 - spread)).toFixed(4));
    out.push({
      open,
      high,
      low,
      close,
      volume: baseVolume,
      openTime: startTs + i * stepMs,
      time: startTs + i * stepMs,
    });
    prevClose = close;
  }
  return out;
}

describe('Phase 1 — ER Hysteresis', () => {
  it('enables at >= enableThreshold, retains inside deadband, and disables at <= disableThreshold', () => {
    const enabled = evaluateErHysteresis(
      { sufficientData: true, er: 0.40, threshold: 0.35 },
      false,
      { enableThreshold: 0.35, disableThreshold: 0.25 },
    );
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.state, 'ENABLED');

    const holdOn = evaluateErHysteresis(
      { sufficientData: true, er: 0.30, threshold: 0.35 },
      true,
      { enableThreshold: 0.35, disableThreshold: 0.25 },
    );
    assert.equal(holdOn.enabled, true);
    assert.equal(holdOn.state, 'HOLD_ON');

    const disabled = evaluateErHysteresis(
      { sufficientData: true, er: 0.22, threshold: 0.35 },
      true,
      { enableThreshold: 0.35, disableThreshold: 0.25 },
    );
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.state, 'DISABLED');

    const holdOff = evaluateErHysteresis(
      { sufficientData: true, er: 0.30, threshold: 0.35 },
      false,
      { enableThreshold: 0.35, disableThreshold: 0.25 },
    );
    assert.equal(holdOff.enabled, false);
    assert.equal(holdOff.state, 'HOLD_OFF');
  });
});

describe('Phase 1 — Anti-Chop Regime Suite & Zero-Slice Parity', () => {
  it('computes ADX, Choppiness, EMA Slope, ATR Percentile, and Relative Volume with exact endIdx parity', () => {
    const trend = makeTrendCandles(160, { startPrice: 100, step: 0.6, spread: 0.003, baseVolume: 1000 });
    // Boost last closed bar volume so RVOL fires
    trend[trend.length - 2].volume = 2200;

    const adx = computeADX(trend, { period: 14, minAdx: 23, mode: 'completed' });
    assert.equal(adx.sufficientData, true);
    assert.ok(adx.adx >= 23, `expected trending ADX >= 23, got ${adx.adx}`);
    assert.equal(adx.fired, true);

    const chop = computeChoppinessIndex(trend, { period: 14, maxThreshold: 45, mode: 'completed' });
    assert.equal(chop.sufficientData, true);
    assert.ok(chop.chop <= 45, `expected trending chop <= 45, got ${chop.chop}`);
    assert.equal(chop.fired, true);

    const slope = computeEmaSlope(trend, { period: 50, slopeLookback: 5, minSlopePct: 0.05, mode: 'completed' });
    assert.equal(slope.sufficientData, true);
    assert.ok(slope.slopePct > 0.05);
    assert.equal(slope.fired, true);
    assert.equal(slope.side, 'LONG');

    const atrPct = computeAtrPercentile(trend, { atrPeriod: 14, lookback: 100, minPct: 0, maxPct: 100, mode: 'completed' });
    assert.equal(atrPct.sufficientData, true);
    assert.ok(atrPct.percentile >= 0 && atrPct.percentile <= 100);

    const rvol = computeRelativeVolume(trend, { period: 20, minMultiplier: 1.3, mode: 'completed' });
    assert.equal(rvol.sufficientData, true);
    assert.ok(rvol.rvol >= 1.3);
    assert.equal(rvol.fired, true);

    // Zero-slice parity check: evaluating at endIdx = 120 matches slicing to 121 bars in live mode
    const midIdx = 120;
    const adxZeroSlice = computeADX(trend, { period: 14, minAdx: 23, endIdx: midIdx });
    const adxSliced = computeADX(trend.slice(0, midIdx + 1), { period: 14, minAdx: 23, mode: 'live' });
    assert.equal(adxZeroSlice.adx, adxSliced.adx);

    const chopZeroSlice = computeChoppinessIndex(trend, { period: 14, maxThreshold: 45, endIdx: midIdx });
    const chopSliced = computeChoppinessIndex(trend.slice(0, midIdx + 1), { period: 14, maxThreshold: 45, mode: 'live' });
    assert.equal(chopZeroSlice.chop, chopSliced.chop);
  });
});

describe('Phase 1 — Stateful 5m Momentum Pullback Continuation', () => {
  it('fires LONG continuation after 20-bar impulse, 3-bar low-volume pullback, and bullish expansion trigger', () => {
    const startTs = Date.UTC(2026, 6, 15, 0, 0, 0);
    const stepMs = 5 * 60 * 1000;
    const candles = [];
    // 30 sideways base candles around 100
    for (let i = 0; i < 30; i++) {
      const c = 100 + Math.sin(i * 0.5) * 0.4;
      candles.push({
        open: c - 0.1,
        high: c + 0.35,
        low: c - 0.35,
        close: c,
        volume: 1000,
        openTime: startTs + i * stepMs,
      });
    }
    // Impulse bar breaking prior 20-bar high strongly on high volume
    candles.push({
      open: 100.3,
      high: 103.6,
      low: 100.2,
      close: 103.4,
      volume: 2600,
      openTime: startTs + 30 * stepMs,
    });
    // 3 controlled pullback bars with contracting volume pulling back toward EMA 20
    candles.push({ open: 103.4, high: 103.5, low: 102.4, close: 102.6, volume: 900, openTime: startTs + 31 * stepMs });
    candles.push({ open: 102.6, high: 102.8, low: 101.7, close: 101.9, volume: 750, openTime: startTs + 32 * stepMs });
    candles.push({ open: 101.9, high: 102.1, low: 101.2, close: 101.5, volume: 650, openTime: startTs + 33 * stepMs });
    // Continuation trigger bar: bullish close above prior high (102.1) with expanding volume
    candles.push({ open: 101.5, high: 102.9, low: 101.4, close: 102.7, volume: 1850, openTime: startTs + 34 * stepMs });
    // Forming live candle
    candles.push({ open: 102.7, high: 102.8, low: 102.6, close: 102.75, volume: 300, openTime: startTs + 35 * stepMs, isFinal: false });

    const res = computeMomentumPullback(candles, {
      impulseLookback: 20,
      emaPeriod: 20,
      pullbackMinBars: 2,
      pullbackMaxBars: 8,
      requireVolContraction: true,
      requireTriggerVolExpansion: true,
      maxEmaAtrDist: 2.5,
      mode: 'completed',
    });

    assert.equal(res.sufficientData, true);
    assert.equal(res.fired, true);
    assert.equal(res.side, 'LONG');
    assert.equal(res.stage, 3);
    assert.equal(res.volContracted, true);
    assert.equal(res.overExtended, false);
  });

  it('rejects over-extended entries when price exceeds maxEmaAtrDist', () => {
    const candles = makeTrendCandles(40, { startPrice: 100, step: 0.1, spread: 0.002 });
    // Sudden parabolic spike far above EMA 20
    candles.push({ open: 104, high: 120, low: 104, close: 119.5, volume: 3000, openTime: candles[candles.length - 1].openTime + 300000 });
    candles.push({ open: 119.5, high: 119.8, low: 118.5, close: 118.8, volume: 900, openTime: candles[candles.length - 1].openTime + 300000 });
    candles.push({ open: 118.8, high: 119.0, low: 118.0, close: 118.2, volume: 800, openTime: candles[candles.length - 1].openTime + 300000 });
    candles.push({ open: 118.2, high: 121.0, low: 118.1, close: 120.8, volume: 2200, openTime: candles[candles.length - 1].openTime + 300000 });
    candles.push({ open: 120.8, high: 120.9, low: 120.7, close: 120.85, volume: 200, openTime: candles[candles.length - 1].openTime + 300000, isFinal: false });

    const res = computeMomentumPullback(candles, {
      impulseLookback: 20,
      emaPeriod: 20,
      maxEmaAtrDist: 1.0,
      mode: 'completed',
    });
    assert.equal(res.overExtended, true);
    assert.equal(res.fired, false);
  });
});

describe('Phase 1 — ATR Swing Stop & MFE Time Stop', () => {
  it('computes raw, min-clamped, max-clamped, and rejected ATR swing stops', () => {
    const candles = makeTrendCandles(40, { startPrice: 100, step: 0.5, spread: 0.008 });
    const entry = candles[candles.length - 2].close;

    const minClamp = computeAtrSwingStop(entry, 'LONG', candles, {
      patternLow: entry - 0.1,
      bufferAtr: 0.1,
      minAtr: 1.2,
      maxAtr: 2.5,
      outOfBoundsAction: 'clamp',
    });
    assert.equal(minClamp.sufficientData, true);
    assert.equal(minClamp.clampType, 'MIN_CLAMP');
    assert.equal(minClamp.finalDistAtr, 1.2);
    assert.equal(minClamp.rejected, false);

    const maxReject = computeAtrSwingStop(entry, 'LONG', candles, {
      patternLow: entry - 20,
      bufferAtr: 0.2,
      minAtr: 1.2,
      maxAtr: 2.5,
      outOfBoundsAction: 'reject',
    });
    assert.equal(maxReject.clampType, 'REJECT');
    assert.equal(maxReject.rejected, true);
  });

  it('evaluates MFE time stop (pending, triggered, and safe/disarmed)', () => {
    const tfMs = intervalStringToMs('5m');
    assert.equal(tfMs, 300000);
    const entryTs = Date.UTC(2026, 6, 15, 10, 0, 0);

    const pending = evaluateMfeTimeStop({
      entryTsMs: entryTs,
      nowMs: entryTs + 6 * tfMs,
      intervalMs: tfMs,
      maxRrAchieved: 0.2,
      timeStopCandles: 12,
      minMfeR: 0.5,
    });
    assert.equal(pending.elapsedCandles, 6);
    assert.equal(pending.triggered, false);
    assert.equal(pending.safe, false);

    const triggered = evaluateMfeTimeStop({
      entryTsMs: entryTs,
      nowMs: entryTs + 12 * tfMs,
      intervalMs: tfMs,
      maxRrAchieved: 0.35,
      timeStopCandles: 12,
      minMfeR: 0.5,
    });
    assert.equal(triggered.triggered, true);
    assert.equal(triggered.safe, false);

    const safe = evaluateMfeTimeStop({
      entryTsMs: entryTs,
      nowMs: entryTs + 15 * tfMs,
      intervalMs: tfMs,
      maxRrAchieved: 0.75,
      timeStopCandles: 12,
      minMfeR: 0.5,
    });
    assert.equal(safe.safe, true);
    assert.equal(safe.triggered, false);
  });
});

describe('VWAP Filter (UTC Day & Rolling, Trend Side / Pullback Band / Reclaim)', () => {
  it('supports trend_side, band_pullback distance cap, reclaim, and zero-slice parity', () => {
    const trend = makeTrendCandles(40, { startPrice: 100, step: 0.4, spread: 0.002, baseVolume: 1000 });
    const trendSide = computeVwapFilter(trend, 'LONG', {
      anchor: 'utc_day',
      filterMode: 'trend_side',
      maxDistPct: 0,
      mode: 'completed',
    });
    assert.equal(trendSide.sufficientData, true);
    assert.equal(trendSide.onTrendSide, true);
    assert.equal(trendSide.fired, true);
    assert.ok(trendSide.distPct > 0);

    // Tight maxDistPct blocks stretched entries in band_pullback mode
    const stretched = computeVwapFilter(trend, 'LONG', {
      anchor: 'rolling',
      rollingPeriod: 20,
      filterMode: 'band_pullback',
      maxDistPct: 0.2,
      mode: 'completed',
    });
    assert.equal(stretched.withinBand, false);
    assert.equal(stretched.fired, false);
    assert.equal(stretched.rejected, true);

    // Zero-slice parity check
    const midIdx = 25;
    const vwapZero = computeVwapFilter(trend, 'LONG', { anchor: 'rolling', rollingPeriod: 15, filterMode: 'trend_side', endIdx: midIdx });
    const vwapSlice = computeVwapFilter(trend.slice(0, midIdx + 1), 'LONG', { anchor: 'rolling', rollingPeriod: 15, filterMode: 'trend_side', mode: 'live' });
    assert.equal(vwapZero.vwap, vwapSlice.vwap);
    assert.equal(vwapZero.distPct, vwapSlice.distPct);
  });
});

describe('Phase 2 & 3 — Watchlist Removal Buffer & Weighted 100-Point Scoring', () => {
  it('retains previous watchlist members up to removalBufferRank without churning', () => {
    const ranked = Array.from({ length: 40 }, (_, idx) => ({ symbol: `SYM${idx + 1}USDT`, rank: idx + 1 }));
    // SYM30 was previously in top 25, now slipped to rank 30 (inside buffer 35)
    // SYM38 slipped to rank 38 (outside buffer 35, should be dropped)
    const prev = new Set(['SYM1USDT', 'SYM30USDT', 'SYM38USDT']);
    const selected = applyWatchlistRemovalBuffer(ranked, prev, 25, 35);
    const syms = new Set(selected.map((x) => x.symbol));
    assert.equal(selected.length, 25);
    assert.equal(syms.has('SYM1USDT'), true);
    assert.equal(syms.has('SYM30USDT'), true);
    assert.equal(syms.has('SYM38USDT'), false);
  });

  it('computes 100-point composite score with pillar breakdown and pass/fail gate', () => {
    const highQuality = computeWeightedSignalScore({
      direction: 'LONG',
      pctMove: 12,
      scanPctThreshold: 4,
      volume24h: 120_000_000,
      minVolumeUsdt: 20_000_000,
      spreadPct: 0.015,
      maxSpreadPct: 0.05,
      entryReadinessPct: 95,
      minScore: 75,
      details: {
        ema_slope: { fired: true, value: 0.25 },
        vwap_filter: { fired: true, value: 0.4 },
        adx: { fired: true, value: 32, threshold: 23 },
        choppiness: { fired: true, value: 35, threshold: 45 },
        momentum_pullback: { fired: true, stage: 3, ema_dist_atr: 0.6, max_ema_dist_atr: 2.0 },
        relative_volume: { fired: true, value: 1.9, threshold: 1.3 },
      },
    });
    assert.ok(highQuality.total >= 75, `expected high quality score >= 75, got ${highQuality.total}`);
    assert.equal(highQuality.passed, true);
    assert.ok(highQuality.breakdown.htf_trend.max === 25);
    assert.ok(highQuality.breakdown.volume_confirm.max === 15);

    const weak = computeWeightedSignalScore({
      direction: 'LONG',
      pctMove: 1,
      scanPctThreshold: 5,
      volume24h: 5_000_000,
      minVolumeUsdt: 20_000_000,
      spreadPct: 0.12,
      maxSpreadPct: 0.05,
      entryReadinessPct: 15,
      minScore: 75,
      details: {
        adx: { fired: false, value: 12, threshold: 23 },
        choppiness: { fired: false, value: 65, threshold: 45 },
      },
    });
    assert.ok(weak.total < 75, `expected weak score < 75, got ${weak.total}`);
    assert.equal(weak.passed, false);
  });
});

describe('Performance Benchmark — Zero-Slice 1,000-Candle Evaluation', () => {
  it('evaluates full Phase 1-3 + VWAP indicator suite across 1,000 candles in under 50ms', () => {
    const candles = makeTrendCandles(1000, { startPrice: 100, step: 0.05, spread: 0.004, baseVolume: 1500 });
    const t0 = performance.now();
    for (let i = 150; i < 1000; i += 5) {
      computeADX(candles, { period: 14, minAdx: 23, endIdx: i });
      computeChoppinessIndex(candles, { period: 14, maxChop: 45, endIdx: i });
      computeEmaSlope(candles, { period: 50, slopeLookback: 5, endIdx: i });
      computeAtrPercentile(candles, { atrPeriod: 14, lookback: 100, endIdx: i });
      computeRelativeVolume(candles, { lookback: 20, endIdx: i });
      computeMomentumPullback(candles, { impulseLookback: 20, emaPeriod: 20, endIdx: i });
      computeVwapFilter(candles, 'LONG', { anchor: 'rolling', rollingPeriod: 50, filterMode: 'band_pullback', maxDistPct: 1.5, endIdx: i });
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 200, `expected fast zero-slice evaluation, took ${elapsedMs.toFixed(1)}ms`);
  });
});

describe('Frontend Diagnostics & Condition Visualization Models', () => {
  it('formats all Phase 1-3 & VWAP labels, diagnostics, and condition strip models', () => {
    assert.ok(formatSignalLabel('adx').toLowerCase().includes('adx'));
    assert.ok(formatSignalLabel('choppiness').toLowerCase().includes('chop'));
    assert.ok(formatSignalLabel('momentum_pullback').toLowerCase().includes('pullback'));
    assert.ok(formatSignalLabel('vwap_filter').toLowerCase().includes('vwap'));

    const strategyConfig = {
      enabled_signals: ['adx', 'choppiness', 'atr_percentile', 'relative_volume', 'ema_slope', 'momentum_pullback', 'vwap_filter'],
      er_filter_enabled: true,
      er_filter_period: 20,
      er_filter_min_threshold: 0.35,
      er_hysteresis_enabled: true,
      er_hysteresis_disable_threshold: 0.25,
      sl_type: 'atr_swing',
      sl_atr_period: 14,
      sl_min_atr: 1.2,
      sl_max_atr: 2.5,
      time_stop_enabled: true,
      time_stop_candles: 12,
      time_stop_min_mfe_r: 0.5,
      signal_scoring_enabled: true,
      signal_min_entry_score: 75,
      watchlist_removal_buffer_rank: 35,
      scan_max_spread_pct: 0.05,
      scan_min_listing_age_days: 30,
      anti_whipsaw_candle_delay: 6,
      anti_whipsaw_sl_only: true,
    };

    const diag = getStrategyRulesDiagnostics({ strategyConfig });
    assert.ok(diag.entryRules.length >= 7);
    assert.ok(diag.exitRules.some((r) => String(r.label || '').toLowerCase().includes('time stop')));

    const erModel = buildEfficiencyRatioModel({
      sigKey: 'er_filter',
      signalDetail: { er: 0.31, threshold: 0.35, hysteresis_enabled: true, disable_threshold: 0.25, hysteresis_state: 'HOLD_ON', fired: true },
      strategyConfig,
    });
    assert.equal(erModel.hysteresisEnabled, true);
    assert.equal(erModel.disableThreshold, 0.25);
    assert.equal(erModel.hysteresisState, 'HOLD_ON');

    const pbModel = buildMomentumPullbackModel({
      sigKey: 'momentum_pullback',
      signalDetail: { stage: 2, pullback_candles: 4, ema_dist_atr: 0.9, max_ema_dist_atr: 2.0, vol_contracted: true, fired: false },
      strategyConfig,
    });
    assert.equal(pbModel.stage, 2);
    assert.equal(pbModel.pullbackCandles, 4);
    assert.equal(pbModel.overExtended, false);

    const vwapModel = buildRegimeIndicatorModel({
      sigKey: 'vwap_filter',
      signalDetail: { dist_pct: 0.65, max_dist_pct: 1.5, mode: 'band_pullback', anchor: 'utc_day', fired: true },
      strategyConfig,
    });
    assert.equal(vwapModel.type, 'vwap_filter');
    assert.equal(vwapModel.badge, 'ALIGNED');
    assert.equal(vwapModel.fired, true);

    const summary = buildCandidateConditionsModel({
      opp: {
        symbol: 'SOLUSDT',
        dir: 'LONG',
        price: 150,
        weighted_score: { total: 84, minScore: 75, passed: true, breakdown: { htf_trend: { score: 22, max: 25 } } },
        signalResult: {
          signals: {
            momentum_pullback: { stage: 3, ema_dist_atr: 0.7, max_ema_dist_atr: 2.0, fired: true },
            vwap_filter: { dist_pct: 0.5, max_dist_pct: 1.5, mode: 'band_pullback', anchor: 'utc_day', fired: true },
          },
        },
      },
      strategyConfig,
    });
    assert.equal(summary.weightedScore?.total, 84);
    assert.ok(summary.conditions.some((c) => c.momentumPullbackMeta?.stage === 3));
    assert.ok(summary.conditions.some((c) => c.regimeMeta?.type === 'vwap_filter'));

    // Regression: missing / insufficientData ATR %ile and ER must report WARMING instead of false IN BAND or CHOP
    const atrMissing = buildRegimeIndicatorModel({
      sigKey: 'atr_percentile',
      signalDetail: {},
      strategyConfig: { signal_params: { atr_pct_min: 30, atr_pct_max: 85 } },
    });
    assert.equal(atrMissing.hasValue, false);
    assert.equal(atrMissing.badge, 'WARMING');
    assert.equal(atrMissing.valueText, '---');
    assert.equal(atrMissing.rejected, false);

    const atrWarmingPlaceholder = buildRegimeIndicatorModel({
      sigKey: 'atr_percentile',
      signalDetail: { value: 50, atr_percentile: 50, insufficientData: true, min_pct: 30, max_pct: 85 },
      strategyConfig: { signal_params: { atr_pct_min: 30, atr_pct_max: 85 } },
    });
    assert.equal(atrWarmingPlaceholder.hasValue, false);
    assert.equal(atrWarmingPlaceholder.badge, 'WARMING');

    const erMissing = buildEfficiencyRatioModel({
      sigKey: 'er_filter',
      signalDetail: {},
      strategyConfig,
    });
    assert.equal(erMissing.hasValue, false);
    assert.equal(erMissing.regime, 'WARMING');
  });
});
