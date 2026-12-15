import { test } from 'node:test';
import assert from 'node:assert';
import { calculateProximity, calculateOpportunityProximity } from '../lib/formatters.js';

test('calculateProximity unit tests', async (t) => {
  await t.test('calculateOpportunityProximity calculates consistent composite readiness across views', () => {
    const oppUnfired = {
      symbol: 'BTCUSDT',
      pct: 1.5,
      dir: 'long',
      close: 65000,
      signalResult: {
        allFired: false,
        signals: {
          ema_cross: { fired: false, value: 64800, threshold: 65000, threshold_is_price: true }
        }
      }
    };

    const config = { enabled_signals: ['ema_cross'], scan_pct_threshold: 2.0 };
    const readiness = calculateOpportunityProximity(oppUnfired, config);
    assert.ok(readiness > 0 && readiness < 100, `Unfired composite readiness (${readiness}) should be between 0 and 100%`);

    const oppFired = {
      symbol: 'ETHUSDT',
      pct: 2.5,
      dir: 'long',
      close: 3500,
      signalResult: {
        allFired: true,
        signals: {
          ema_cross: { fired: true, value: 3500, threshold: 3480, threshold_is_price: true }
        }
      }
    };
    const firedReadiness = calculateOpportunityProximity(oppFired, config);
    assert.strictEqual(firedReadiness, 100, 'Fired composite readiness should be strictly 100%');
  });

  await t.test('calculateOpportunityProximity respects signal_logic ALL vs ANY vs COMBO', () => {
    const opp = {
      symbol: 'BTCUSDT',
      pct: 2.0, // 100% velocity progress against scan_pct_threshold: 2.0
      dir: 'long',
      close: 65000,
      signalResult: {
        allFired: false,
        signals: {
          sig1: { fired: false, value: 99, threshold: 100, threshold_is_price: true }, // ~99% prox
          sig2: { fired: false, value: 99, threshold: 100, threshold_is_price: true }, // ~99% prox
          sig3: { fired: false, value: 10, threshold: 100, threshold_is_price: true }, // ~10% prox
        }
      }
    };

    const configAll = { enabled_signals: ['sig1', 'sig2', 'sig3'], signal_logic: 'all', scan_pct_threshold: 2.0 };
    const proxAll = calculateOpportunityProximity(opp, configAll);
    assert.ok(proxAll <= 15, `ALL logic should bottleneck at the lowest signal (~10%), got ${proxAll}%`);

    const configAny = { enabled_signals: ['sig1', 'sig2', 'sig3'], signal_logic: 'any', scan_pct_threshold: 2.0 };
    const proxAny = calculateOpportunityProximity(opp, configAny);
    assert.ok(proxAny >= 90, `ANY logic should take the highest ready signal (~99%), got ${proxAny}%`);

    const configCombo = {
      enabled_signals: ['sig1', 'sig2', 'sig3'],
      signal_logic: 'combo',
      required_signals: ['sig1'],
      scan_pct_threshold: 2.0
    };
    const proxCombo = calculateOpportunityProximity(opp, configCombo);
    // Required sig1 is 99%, optional sig2 (99%) / sig3 (10%) max is 99% -> combo = 99%
    assert.ok(proxCombo >= 90, `COMBO logic with req sig1 (99%) and opt sig2/3 max (99%) should be ~99%, got ${proxCombo}%`);
  });

  await t.test('distinguishes unfired event-based signals from state satisfaction', () => {
    const unfiredEventSignal = {
      key: 'ema_dual_cross',
      value: 99,
      threshold: 100,
      fired: false,
      threshold_is_price: true
    };
    // For SHORT (isLong = false): value 99 < threshold 100 is satisfied side, but fired is false for an event signal.
    // Must clamp to maxVal (99) instead of returning 100%.
    const prox = calculateProximity(unfiredEventSignal, 99, 0, false, false);
    assert.strictEqual(prox, 0, 'Unfired event signal must evaluate to 0% (stale/passed) instead of 100%');
  });

  await t.test('evaluates rejected MACD filter signals as 0% (blocked state)', () => {
    const rejectedSignal = {
      key: 'ema_dual_cross',
      value: 99,
      threshold: 100,
      fired: false,
      rejected: true,
      description: 'EMA(9) crossed EMA(21), but rejected by MACD histogram',
      threshold_is_price: true
    };
    const prox = calculateProximity(rejectedSignal, 99, 0, false, false);
    assert.strictEqual(prox, 0, 'Rejected signal must evaluate to 0% blocked state');
  });
  await t.test('returns 0 for null/undefined/missing signals', () => {
    assert.strictEqual(calculateProximity(null, 100, 100), 0);
  });

  await t.test('returns 0 if insufficientData is true', () => {
    assert.strictEqual(calculateProximity({ insufficientData: true }, 100, 100), 0);
  });

  await t.test('returns 100 if fired and active are true', () => {
    assert.strictEqual(calculateProximity({ fired: true, active: true }, 100, 100), 100);
  });

  await t.test('clamps progress to 99% if not fired yet (price-based)', () => {
    const signal = {
      value: 99.9,
      threshold: 100,
      fired: false,
      threshold_is_price: true
    };
    const res = calculateProximity(signal, 99.9, 95);
    assert.strictEqual(Math.round(res), 98);
  });

  await t.test('handles price-based LONG progress correctly', () => {
    const signal = {
      value: 98,
      threshold: 100,
      fired: false,
      threshold_is_price: true
    };
    // Entry = 90, Mark = 95, Threshold = 100
    // Total distance = 10, Current distance = 5 -> 50%
    const res = calculateProximity(signal, 95, 90);
    assert.strictEqual(res, 50);
  });

  await t.test('handles indicator-based signals with opposite sign guard', () => {
    const signal = {
      value: -1.5,
      threshold: 5.0,
      fired: false
    };
    const res = calculateProximity(signal, 100, 100);
    assert.strictEqual(res, 0); // Opposite signs -> 0
  });

  await t.test('handles indicator-based signals with correct sign', () => {
    const signal = {
      value: 2.5,
      threshold: 5.0,
      fired: false
    };
    const res = calculateProximity(signal, 100, 100);
    assert.strictEqual(res, 50); // 2.5/5.0 -> 50%
  });

  await t.test('handles direction-aware exit signals for LONG when profitable', () => {
    const signal = {
      value: 120,
      threshold: 105,
      fired: false,
      threshold_is_price: true
    };
    // Entry = 100, Threshold = 105, Mark = 120
    // Reference = 5, Distance = 15. Progress = (1 - (15 / 5)) * 100 = -200 -> clamped to 0
    const res = calculateProximity(signal, 120, 100, true, true);
    assert.strictEqual(res, 0);

    // Entry = 100, Threshold = 105, Mark = 106
    // Reference = 5, Distance = 1. Progress = (1 - (1 / 5)) * 100 = 80
    const resNear = calculateProximity(signal, 106, 100, true, true);
    assert.strictEqual(resNear, 80);
  });

  await t.test('handles direction-aware exit signals for SHORT when profitable', () => {
    const signal = {
      value: 95,
      threshold: 105,
      fired: false,
      threshold_is_price: true
    };
    // Entry = 110, Threshold = 105, Mark = 95
    // Reference = 5, Distance = 10. Progress = (1 - (10 / 5)) * 100 = -100 -> clamped to 0
    const res = calculateProximity(signal, 95, 110, false, true);
    assert.strictEqual(res, 0);

    // Entry = 110, Threshold = 105, Mark = 104
    // Reference = 5, Distance = 1. Progress = (1 - (1 / 5)) * 100 = 80
    const resNear = calculateProximity(signal, 104, 110, false, true);
    assert.strictEqual(resNear, 80);
  });

  await t.test('handles dual EMA cross/close when entry is zero or equal to threshold', () => {
    const signal = {
      value: 99.8,
      threshold: 100.0,
      fired: false,
      threshold_is_price: true
    };
    // Spread = 0.2 (0.2% relSpread). Progress = 99 / (1 + 118.75 * 0.002) = 80%
    const res = calculateProximity(signal, 99.8, 0, true, true);
    assert.strictEqual(Math.round(res), 80);
  });

  await t.test('handles dual EMA cross/close for live trades with non-zero entry price', () => {
    const signal = {
      key: 'ema_dual_cross',
      value: 99.8,
      threshold: 100.0,
      metric: 'Exit EMA Dual',
      fired: false,
      threshold_is_price: true
    };
    // Even when entry is 90 and mark is 105, for an EMA dual cross signal, proximity evaluates Fast EMA vs Slow EMA convergence
    // Spread = 0.2 (0.2% relSpread) -> ~80%
    const res = calculateProximity(signal, 105, 90, true, true);
    assert.strictEqual(Math.round(res), 80);
  });

  await t.test('ensures dual params read > 0% no matter how far apart and increase monotonically as they converge', () => {
    const makeSignal = (val) => ({
      key: 'ema_dual_cross',
      value: val,
      threshold: 100.0,
      fired: false,
      threshold_is_price: true
    });

    // Test wide spreads approaching threshold 100.0 for LONG (from below: 50, 80, 90, 95, 99, 99.8)
    const p50 = calculateProximity(makeSignal(50), 50, 0, true, false);
    const p20 = calculateProximity(makeSignal(80), 80, 0, true, false);
    const p10 = calculateProximity(makeSignal(90), 90, 0, true, false);
    const p5  = calculateProximity(makeSignal(95), 95, 0, true, false);
    const p1  = calculateProximity(makeSignal(99), 99, 0, true, false);
    const p02 = calculateProximity(makeSignal(99.8), 99.8, 0, true, false);

    assert.ok(p50 > 0, `p50 (${p50}) should be > 0%`);
    assert.ok(p20 > p50, `p20 (${p20}) should be > p50 (${p50})`);
    assert.ok(p10 > p20, `p10 (${p10}) should be > p20 (${p20})`);
    assert.ok(p5 > p10, `p5 (${p5}) should be > p10 (${p10})`);
    assert.ok(p1 > p5, `p1 (${p1}) should be > p5 (${p5})`);
    assert.ok(p02 > p1, `p02 (${p02}) should be > p1 (${p1})`);
  });

  await t.test('scores MACD Impulse histogram contraction high, expanding low, and late/rejected bar > maxEntryCandle as 0%', () => {
    const nearFlip = {
      key: 'macd_impulse',
      fired: false,
      rejected: false,
      value: 0,
      threshold: 1,
      macd_filter: {
        mode: 'macd_impulse',
        histogram: -0.0004,
        prev_histogram: -0.0022,
        recent_hist: [-0.006, -0.004, -0.0022, -0.0004],
        expected_sign: 'positive',
      },
    };
    const expandingAway = {
      key: 'macd_impulse',
      fired: false,
      rejected: false,
      value: 0,
      threshold: 1,
      macd_filter: {
        mode: 'macd_impulse',
        histogram: -0.007,
        prev_histogram: -0.004,
        recent_hist: [-0.002, -0.004, -0.007],
        expected_sign: 'positive',
      },
    };
    const lateBar7 = {
      key: 'macd_impulse',
      fired: false,
      rejected: true,
      status: 'blocked',
      value: 7,
      threshold: 2,
      macd_filter: {
        mode: 'macd_impulse',
        histogram: 0.005,
        prev_histogram: 0.004,
        bar_count: 7,
        max_entry_candle: 2,
        expected_sign: 'positive',
        rejected: true,
      },
    };

    const pNear = calculateProximity(nearFlip, 100, 0, true, false);
    const pFar = calculateProximity(expandingAway, 100, 0, true, false);
    const pLate = calculateProximity(lateBar7, 100, 0, true, false);

    assert.ok(pNear >= 85, `Contracting near-zero MACD impulse should score >= 85%, got ${pNear}%`);
    assert.ok(pFar <= 35, `Expanding-away MACD impulse should score <= 35%, got ${pFar}%`);
    assert.strictEqual(pLate, 0, 'Late/rejected MACD impulse must score strictly 0% instead of 99%');
  });

  await t.test('does not bottleneck calculateOpportunityProximity by scan_pct_threshold when global_scanner_enabled is false', () => {
    const opp = {
      symbol: 'SOLUSDT',
      pct: 0.1,
      dir: 'long',
      price: 150,
      signalResult: {
        allFired: false,
        signals: {
          macd_impulse: {
            fired: false,
            rejected: false,
            value: 0,
            threshold: 1,
            macd_filter: {
              mode: 'macd_impulse',
              histogram: -0.0003,
              prev_histogram: -0.002,
              recent_hist: [-0.006, -0.003, -0.002, -0.0003],
              expected_sign: 'positive',
            },
          },
        },
      },
    };
    const proxNoScanner = calculateOpportunityProximity(opp, {
      enabled_signals: ['macd_impulse'],
      global_scanner_enabled: false,
      scan_pct_threshold: 3.0,
    });
    assert.ok(proxNoScanner >= 85, `Watchlist-mode strategy should reflect true signal nearness (>= 85%), got ${proxNoScanner}%`);
  });

  await t.test('returns 0% instead of 99% when enabled signals are missing or warming up with 0% scanner threshold', () => {
    const oppWarming = {
      symbol: 'OPGUSDT',
      pct: 3.4,
      dir: 'long',
      price: 0.14642,
      signalResult: {
        allFired: false,
        signals: {
          macd_impulse: { fired: false, insufficientData: true },
          ema_close: { fired: false, insufficientData: true },
          macd_divergence: { fired: false, insufficientData: true },
        },
      },
    };
    const cfg = {
      enabled_signals: ['macd_impulse', 'ema_close', 'macd_divergence'],
      signal_logic: 'all',
      scan_pct_threshold: 0,
    };
    assert.strictEqual(
      calculateOpportunityProximity(oppWarming, cfg),
      0,
      'All warming signals must score 0%, never fallback to 99% from scanner velocity'
    );

    const oppNoSignalsMap = {
      symbol: 'OPGUSDT',
      pct: 3.4,
      dir: 'long',
      price: 0.14642,
    };
    assert.strictEqual(
      calculateOpportunityProximity(oppNoSignalsMap, cfg),
      0,
      'Missing signal telemetry when signals are enabled must score 0%'
    );

    const oppPartialAll = {
      symbol: 'OPGUSDT',
      pct: 3.4,
      dir: 'long',
      price: 0.14642,
      signalResult: {
        allFired: false,
        signals: {
          macd_impulse: { fired: true, value: 1, threshold: 1 },
          ema_close: { fired: false, insufficientData: true },
        },
      },
    };
    assert.strictEqual(
      calculateOpportunityProximity(oppPartialAll, {
        enabled_signals: ['macd_impulse', 'ema_close'],
        signal_logic: 'all',
        scan_pct_threshold: 0,
      }),
      0,
      'ALL logic with one warming signal must bottleneck to 0%'
    );
  });
});


