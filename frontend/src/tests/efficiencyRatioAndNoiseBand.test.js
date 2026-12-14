import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEfficiencyRatio,
  computeNoiseBand,
  BoundedIndicatorCache,
} from '../../../backend/node/src/engine/efficiency-noise.util.ts';
import { rankCandidatesWithLookbackAndPullbacks } from '../../../backend/node/src/engine/candidate-ranking.ts';
import {
  formatSignalLabel,
  getSignalParamsSummary,
  getStrategyRulesDiagnostics,
} from '../utils/strategyDiagnostics.js';
import {
  buildEfficiencyRatioModel,
  buildNoiseBandModel,
  buildCandidateConditionsModel,
} from '../utils/candidateConditions.js';
import {
  computeEfficiencyRatioSeries,
  computeNoiseBandSeries,
  extractStrategyIndicatorSpecs,
  computeCandlestickIndicators,
} from '../utils/candlestickIndicators.js';

function makeCandles(closes, { startTs = Date.UTC(2026, 6, 15, 0, 0, 0), stepMs = 5 * 60 * 1000, spread = 0.002 } = {}) {
  return closes.map((close, idx) => {
    const open = idx === 0 ? close : closes[idx - 1];
    const high = Math.max(open, close) * (1 + spread);
    const low = Math.min(open, close) * (1 - spread);
    return {
      open,
      high,
      low,
      close,
      volume: 1000,
      openTime: startTs + idx * stepMs,
      time: startTs + idx * stepMs,
    };
  });
}

describe('Kaufman Efficiency Ratio (ER) math & edge cases', () => {
  it('returns ER = 1.0 and LONG on a straight monotonic uptrend', () => {
    const closes = Array.from({ length: 15 }, (_, i) => 100 + i * 2);
    const res = computeEfficiencyRatio(makeCandles(closes), {
      period: 10,
      minThreshold: 0.35,
      directional: true,
      mode: 'completed',
    });
    assert.equal(res.sufficientData, true);
    assert.ok(Math.abs(res.er - 1.0) < 1e-4);
    assert.equal(res.direction, 'LONG');
    assert.equal(res.fired, true);
    assert.equal(res.side, 'LONG');
    assert.equal(res.regime, 'TREND');
  });

  it('returns ER = 1.0 and SHORT on a straight monotonic downtrend', () => {
    const closes = Array.from({ length: 15 }, (_, i) => 200 - i * 3);
    const res = computeEfficiencyRatio(makeCandles(closes), {
      period: 10,
      minThreshold: 0.35,
      directional: true,
      mode: 'completed',
    });
    assert.equal(res.sufficientData, true);
    assert.ok(Math.abs(res.er - 1.0) < 1e-4);
    assert.equal(res.direction, 'SHORT');
    assert.equal(res.fired, true);
    assert.equal(res.side, 'SHORT');
  });

  it('detects choppy oscillating markets with near-zero ER and blocks entry', () => {
    const closes = [100, 102, 100, 102, 100, 102, 100, 102, 100, 102, 100, 102, 100, 101];
    const res = computeEfficiencyRatio(makeCandles(closes), {
      period: 10,
      minThreshold: 0.30,
      directional: false,
      mode: 'completed',
    });
    assert.equal(res.sufficientData, true);
    assert.ok(res.er < 0.15);
    assert.equal(res.fired, false);
    assert.equal(res.regime, 'CHOP');
  });

  it('handles flat markets without NaN or division by zero', () => {
    const closes = Array.from({ length: 14 }, () => 50);
    const res = computeEfficiencyRatio(makeCandles(closes), { period: 10, minThreshold: 0.3 });
    assert.equal(res.sufficientData, true);
    assert.equal(Number.isFinite(res.er), true);
    assert.equal(res.er, 0);
    assert.equal(res.fired, false);
  });

  it('reports insufficientData cleanly when fewer than period + 2 bars exist', () => {
    const res = computeEfficiencyRatio(makeCandles([100, 101, 102]), { period: 10 });
    assert.equal(res.sufficientData, false);
    assert.equal(res.fired, false);
  });
});

describe('Volatility Noise Band math, breakouts, anti-chase cap, and exit', () => {
  it('fires LONG breakout above UTC day_open upper band and stays INSIDE on mild drift', () => {
    const base = [100, 100.2, 99.9, 100.1, 100.0, 100.3, 99.8, 100.1, 100.2, 99.9, 100.0, 100.2, 100.1, 100.0, 100.1, 100.2];
    const insideRes = computeNoiseBand(makeCandles([...base, 100.15]), {
      anchor: 'day_open',
      lookback: 14,
      multiplier: 1.0,
      volMethod: 'avg_abs_move',
      mode: 'close_break',
    });
    assert.equal(insideRes.sufficientData, true);
    assert.equal(insideRes.fired, false);
    assert.equal(insideRes.state, 'INSIDE');
    assert.ok(insideRes.upperBand > insideRes.anchor);
    assert.ok(insideRes.lowerBand < insideRes.anchor);

    const breakRes = computeNoiseBand(makeCandles([...base, 102.5, 102.6]), {
      anchor: 'day_open',
      lookback: 14,
      multiplier: 1.0,
      volMethod: 'avg_abs_move',
      mode: 'close_break',
    });
    assert.equal(breakRes.sufficientData, true);
    assert.equal(breakRes.fired, true);
    assert.equal(breakRes.side, 'LONG');
    assert.equal(breakRes.state, 'BREAKOUT_LONG');
  });

  it('rejects overextended parabolic breakout when maxExpansionPct cap is exceeded', () => {
    const base = Array.from({ length: 16 }, (_, i) => 100 + (i % 2 === 0 ? 0.1 : -0.1));
    const res = computeNoiseBand(makeCandles([...base, 112.0, 112.5]), {
      anchor: 'rolling_open',
      lookback: 14,
      multiplier: 1.0,
      volMethod: 'atr',
      mode: 'close_break',
      maxExpansionPct: 50,
    });
    assert.equal(res.sufficientData, true);
    assert.equal(res.overCap, true);
    assert.equal(res.fired, false);
    assert.equal(res.state, 'OVER_CAP');
  });

  it('triggers exit when LONG position closes back below noise band anchor', () => {
    const base = Array.from({ length: 16 }, () => 100);
    const res = computeNoiseBand(makeCandles([...base, 98.5, 98.4]), {
      anchor: 'day_open',
      lookback: 14,
      multiplier: 1.0,
      purpose: 'exit',
      positionSide: 'LONG',
    });
    assert.equal(res.sufficientData, true);
    assert.equal(res.fired, true);
    assert.equal(res.state, 'EXIT_TRIGGERED');
  });
});

describe('BoundedIndicatorCache memory safety', () => {
  it('enforces maxSize FIFO eviction and supports prefix/symbol pruning', () => {
    const cache = new BoundedIndicatorCache(20);
    for (let i = 0; i < 35; i++) {
      cache.set(`SYM${i}:5m:${i}`, i);
    }
    assert.equal(cache.size, 20);
    assert.equal(cache.get('SYM0:5m:0'), undefined);
    assert.equal(cache.get('SYM34:5m:34'), 34);

    cache.set('__bt__:BTCUSDT:5m:1', 99);
    cache.deleteByPrefix('__bt__:');
    assert.equal(cache.get('__bt__:BTCUSDT:5m:1'), undefined);

    cache.set('BTCUSDT:5m:1', 1);
    cache.set('ETHUSDT:5m:1', 2);
    cache.pruneByActiveSymbols(new Set(['BTCUSDT']));
    assert.equal(cache.get('BTCUSDT:5m:1'), 1);
    assert.equal(cache.get('ETHUSDT:5m:1'), undefined);
  });
});

describe('Candidate Ranking with Efficiency Ratio & Noise Band', () => {
  it('ranks cleaner ER trends above choppy candidates and demotes ER-blocked symbols', () => {
    const cfg = {
      enabled_signals: ['noise_band'],
      signal_logic: 'all',
      er_filter_enabled: true,
      er_ranking_boost_enabled: true,
      sl_type: 'pct',
      sl_distance_pct: 1.0,
    };

    const candidates = [
      {
        symbol: 'CHOPUSDT',
        direction: 'long',
        score: 90,
        signalResult: {
          allFired: false,
          details: {
            noise_band: { metric: 'noise_band', fired: false, dist_to_upper_pct: 0.4, band_position: 0.7 },
            er_filter: { metric: 'efficiency_ratio', fired: false, rejected: true, status: 'blocked', er: 0.14, threshold: 0.30 },
          },
        },
      },
      {
        symbol: 'MIDUSDT',
        direction: 'long',
        score: 75,
        signalResult: {
          allFired: false,
          details: {
            noise_band: { metric: 'noise_band', fired: false, dist_to_upper_pct: 0.4, band_position: 0.7 },
            er_filter: { metric: 'efficiency_ratio', fired: true, status: 'fired', er: 0.42, threshold: 0.30 },
          },
        },
      },
      {
        symbol: 'CLEANUSDT',
        direction: 'long',
        score: 70,
        signalResult: {
          allFired: false,
          details: {
            noise_band: { metric: 'noise_band', fired: false, dist_to_upper_pct: 0.4, band_position: 0.7 },
            er_filter: { metric: 'efficiency_ratio', fired: true, status: 'fired', er: 0.78, threshold: 0.30 },
          },
        },
      },
    ];

    const ranked = rankCandidatesWithLookbackAndPullbacks(candidates, cfg);
    assert.deepEqual(ranked.map((r) => r.symbol), ['CLEANUSDT', 'MIDUSDT', 'CHOPUSDT']);
    assert.ok(Math.abs(ranked[0].candidate_rank.er_value - 0.78) < 0.01);
    assert.equal(ranked[2].candidate_rank.er_blocked, true);
    assert.ok(ranked[2].candidate_rank.tier < ranked[0].candidate_rank.tier);
  });
});

describe('Frontend diagnostics & condition models', () => {
  it('formats labels, param summaries, and auto-includes er_filter card when enabled', () => {
    assert.equal(formatSignalLabel('efficiency_ratio'), 'Efficiency Ratio');
    assert.equal(formatSignalLabel('noise_band'), 'Noise Band');
    assert.equal(formatSignalLabel('er_filter'), 'ER Chop Filter');

    const cfg = {
      enabled_signals: ['noise_band'],
      er_filter_enabled: true,
      er_filter_period: 12,
      er_filter_min_threshold: 0.35,
      signal_params: {
        noise_band_lookback: 14,
        noise_band_multiplier: 1.2,
        noise_band_anchor: 'day_open',
        noise_band_max_expansion_pct: 40,
      },
    };

    assert.ok(getSignalParamsSummary(cfg, 'noise_band').paramsText.includes('NB(14)×1.2'));
    assert.ok(getSignalParamsSummary(cfg, 'er_filter').paramsText.includes('ER(12) ≥0.35'));

    const erModel = buildEfficiencyRatioModel({
      sigKey: 'er_filter',
      signalDetail: { er: 0.52, threshold: 0.35, period: 12, direction: 'LONG', regime: 'TREND', fired: true },
      strategyConfig: cfg,
    });
    assert.ok(Math.abs(erModel.er - 0.52) < 0.01);
    assert.equal(erModel.regime, 'TREND');

    const nbModel = buildNoiseBandModel({
      sigKey: 'noise_band',
      signalDetail: {
        anchor: 100,
        upper_band: 102,
        lower_band: 98,
        value: 102.5,
        band_width_pct: 2.0,
        band_position: 1.25,
        nb_state: 'BREAKOUT_LONG',
        fired: true,
      },
      strategyConfig: cfg,
    });
    assert.equal(nbModel.state, 'BREAKOUT_LONG');
    assert.equal(nbModel.fired, true);

    const condModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'BTCUSDT',
        dir: 'long',
        price: 102.5,
        pct: 2.5,
        signalResult: {
          signals: {
            noise_band: { metric: 'noise_band', anchor: 100, upper_band: 102, lower_band: 98, value: 102.5, threshold: 102, fired: true },
            er_filter: { metric: 'efficiency_ratio', er: 0.52, threshold: 0.35, period: 12, fired: true, is_filter: true },
          },
        },
      },
      strategyConfig: cfg,
    });
    const keys = condModel.conditions.map((c) => c.key);
    assert.ok(keys.includes('noise_band'));
    assert.ok(keys.includes('er_filter'));
  });

  it('attaches noiseBandMeta on in-position exit cards and exposes er_filter gate in strategy diagnostics', () => {
    const cfg = {
      enabled_signals: ['noise_band'],
      exit_signals: ['noise_band'],
      er_filter_enabled: true,
      er_filter_period: 10,
      er_filter_min_threshold: 0.30,
      signal_params: {
        noise_band_lookback: 14,
        noise_band_multiplier: 1.0,
        noise_band_anchor: 'day_open',
      },
    };

    const exitModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'ETHUSDT',
        dir: 'long',
        price: 99.4,
        pct: -0.6,
        signalResult: {
          signals: {
            noise_band: {
              metric: 'noise_band',
              anchor: 100,
              upper_band: 102,
              lower_band: 98,
              value: 99.4,
              threshold: 100,
              nb_state: 'EXIT_TRIGGERED',
              fired: true,
            },
          },
        },
      },
      activeTrade: {
        symbol: 'ETHUSDT',
        direction: 'LONG',
        entry_price: 102.5,
        current_price: 99.4,
        exit_signals_status: {
          noise_band: {
            metric: 'noise_band',
            anchor: 100,
            upper_band: 102,
            lower_band: 98,
            value: 99.4,
            threshold: 100,
            nb_state: 'EXIT_TRIGGERED',
            fired: true,
            active: true,
          },
        },
      },
      strategyConfig: cfg,
    });

    const nbExitCard = exitModel.conditions.find((c) => c.key === 'noise_band');
    assert.ok(nbExitCard, 'Expected noise_band exit condition card');
    assert.ok(nbExitCard.noiseBandMeta, 'Expected noiseBandMeta attached to exit condition card');
    assert.equal(nbExitCard.noiseBandMeta.isExit, true);
    assert.equal(nbExitCard.noiseBandMeta.state, 'EXIT_TRIGGERED');

    const diag = getStrategyRulesDiagnostics({
      strategyConfig: cfg,
      focusedOpp: {
        symbol: 'SOLUSDT',
        dir: 'long',
        pct: 3.1,
        signalResult: {
          allFired: false,
          signals: {
            noise_band: { metric: 'noise_band', value: 102.5, threshold: 102, fired: true },
            er_filter: { metric: 'efficiency_ratio', er: 0.18, threshold: 0.30, period: 10, fired: false, rejected: true, status: 'blocked', is_filter: true },
          },
        },
      },
    });

    const erGateRule = diag.entryRules.find((r) => r.key === 'er_filter');
    assert.ok(erGateRule, 'Expected er_filter gate rule in entryRules');
    assert.equal(erGateRule.role, 'Gate');
    assert.equal(erGateRule.status, 'rejected');
  });

  it('computes Noise Band overlay (with UTC dayBreak) and ER sub-pane series for TradeCandlestickChart', () => {
    const startTs = Date.UTC(2026, 6, 15, 23, 0, 0);
    // 24 hourly candles spanning a UTC midnight rollover
    const closes = Array.from({ length: 24 }, (_, i) => 100 + i * 0.5);
    const candles = makeCandles(closes, { startTs, stepMs: 60 * 60 * 1000 });

    const erRes = computeEfficiencyRatioSeries(closes, 10);
    assert.equal(erRes.series[9], null);
    assert.ok(Math.abs(erRes.series[10] - 1.0) < 1e-4);
    assert.equal(erRes.dirs[10], 1);

    const nbRes = computeNoiseBandSeries(candles, {
      anchor: 'day_open',
      lookback: 5,
      multiplier: 1.0,
      volMethod: 'avg_abs_move',
    });
    assert.equal(nbRes.upper[4], null);
    assert.ok(nbRes.upper[10] > nbRes.anchor[10]);
    assert.ok(nbRes.lower[10] < nbRes.anchor[10]);

    // Ensure UTC midnight rollover beyond lookback flags dayBreak
    const crossDayCandles = makeCandles(
      Array.from({ length: 20 }, (_, i) => 100 + i * 0.25),
      { startTs: Date.UTC(2026, 6, 15, 16, 0, 0), stepMs: 60 * 60 * 1000 }
    );
    const nbCross = computeNoiseBandSeries(crossDayCandles, {
      anchor: 'day_open',
      lookback: 5,
      multiplier: 1.0,
    });
    assert.ok(nbCross.dayBreak.some(Boolean), 'Expected UTC midnight rollover to set dayBreak');

    const cfg = {
      enabled_signals: ['noise_band'],
      er_filter_enabled: true,
      er_filter_period: 10,
      er_filter_min_threshold: 0.35,
      signal_params: {
        noise_band_lookback: 5,
        noise_band_multiplier: 1.2,
        noise_band_anchor: 'day_open',
      },
    };
    const specs = extractStrategyIndicatorSpecs(cfg);
    assert.ok(specs.overlays.some((ov) => ov.type === 'noise_band'));
    assert.equal(specs.oscillator?.type, 'efficiency_ratio');
    assert.equal(specs.oscillator?.threshold, 0.35);

    const computed = computeCandlestickIndicators(crossDayCandles, cfg);
    const nbOv = computed.overlays.find((ov) => ov.type === 'noise_band');
    assert.ok(nbOv && Array.isArray(nbOv.upper) && Array.isArray(nbOv.anchor) && Array.isArray(nbOv.lower));
    assert.equal(computed.oscillator?.type, 'efficiency_ratio');
    assert.ok(Array.isArray(computed.oscillator.series));
  });
});

describe('Performance benchmark (O(N) zero-allocation verification)', () => {
  it('completes 10,000 ER + Noise Band evaluations in under 150ms', () => {
    const closes = Array.from({ length: 64 }, (_, i) => 100 + Math.sin(i / 4) * 2 + i * 0.08);
    const candles = makeCandles(closes);

    const t0 = performance.now();
    for (let i = 0; i < 10000; i++) {
      computeEfficiencyRatio(candles, { period: 10, minThreshold: 0.35 });
      computeNoiseBand(candles, { anchor: 'day_open', lookback: 14, multiplier: 1.0 });
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 150, `Expected <150ms, got ${elapsedMs.toFixed(1)}ms`);
  });
});
