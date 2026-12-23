import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  timeframeToMs,
  resolveAntiWhipsawTimeframes,
  evaluateAntiWhipsawStatus,
  resolveDialZone,
  computeConditionMeter,
  computeConditionValueDelta,
  buildMacdFilterModel,
  buildMacdDivConvModel,
  buildKnifeCatchModel,
  buildSupertrendModel,
  buildTriggerCandleModel,
  buildEngulfingPatternModel,
  buildCloseConfirmationModel,
  buildHtfLadderModel,
  computeHtfLadderDomain,
  buildCandidateConditionsModel,
  evaluateSlCheck,
  pickNicePercentBound,
  pickNiceRatioMax,
  buildRunwayRTicks,
  isCrossoverEventSignal,
  resolveTradingMode,
  formatTradingModeLabel,
  evaluateCounterpartModeAntiWhipsaw,
} from '../utils/candidateConditions.js';
import { getStrategyRulesDiagnostics, buildStrategyNarrative } from '../utils/strategyDiagnostics.js';
import {
  computeCandlestickIndicators,
  computeMacdPbcStates,
  computeMacdSecondEngulfZones,
  extractStrategyIndicatorSpecs,
  getMacdHistogramBarStyle,
} from '../utils/candlestickIndicators.js';

test('CandidateConditionsGauge helper suite', async (t) => {
  await t.test('timeframeToMs handles m, h, d, w, M units', () => {
    assert.strictEqual(timeframeToMs('5m'), 5 * 60 * 1000);
    assert.strictEqual(timeframeToMs('1h'), 60 * 60 * 1000);
    assert.strictEqual(timeframeToMs('1d'), 24 * 60 * 60 * 1000);
    assert.strictEqual(timeframeToMs('1w'), 7 * 24 * 60 * 60 * 1000);
    assert.strictEqual(timeframeToMs('1M'), 30 * 24 * 60 * 60 * 1000);
  });

  await t.test('resolveAntiWhipsawTimeframes honors explicit override and max_tf cap', () => {
    const explicit = resolveAntiWhipsawTimeframes({
      scan_interval: '5m',
      anti_whipsaw_timeframes: ['15m', '1h'],
      enabled_signals: ['ema_dual'],
      signal_timeframes: { ema_dual: '1d' },
    });
    assert.deepStrictEqual(explicit, ['15m', '1h']);

    const capped = resolveAntiWhipsawTimeframes({
      scan_interval: '5m',
      anti_whipsaw_max_tf: '4h',
      enabled_signals: ['ema_dual', 'supertrend'],
      signal_timeframes: { ema_dual: '1d', supertrend: '1h' },
    });
    assert.deepStrictEqual(capped, ['5m', '1h']);
  });

  await t.test('evaluateAntiWhipsawStatus isolates by strategy and computes remaining time accurately', () => {
    const hourMs = 60 * 60 * 1000;
    const now = Math.floor(Date.now() / hourMs) * hourMs + 10 * 60 * 1000; // 10m into current hour

    const baseTrade = {
      symbol: 'LINKUSDT',
      strategy_label: 'Base Strategy',
      status: 'CLOSED',
      entry_ts: now - 3 * 60 * 1000,
      exit_ts: now - 2 * 60 * 1000,
    };
    const failedTrade = {
      symbol: 'SUIUSDT',
      strategy_label: 'Variant Fast',
      status: 'ENTRY_FAILED',
      entry_ts: now - 60 * 1000,
    };

    const variantStatus = evaluateAntiWhipsawStatus('LINKUSDT', {
      strategy_label: 'Variant Fast',
      scan_interval: '5m',
      anti_whipsaw_candle_delay: 1,
      anti_whipsaw_tf_delay_min: 10,
      anti_whipsaw_per_strategy: true,
    }, [baseTrade], now);
    assert.strictEqual(variantStatus.locked, false);

    const baseStatus = evaluateAntiWhipsawStatus('LINKUSDT', {
      strategy_label: 'Base Strategy',
      scan_interval: '5m',
      anti_whipsaw_candle_delay: 0,
      anti_whipsaw_tf_delay_min: 10,
      anti_whipsaw_per_strategy: true,
    }, [baseTrade], now);
    assert.strictEqual(baseStatus.locked, true);
    assert.strictEqual(Math.round(baseStatus.remainingMs / 60000), 8);

    const failedIgnored = evaluateAntiWhipsawStatus('SUIUSDT', {
      strategy_label: 'Variant Fast',
      scan_interval: '5m',
      anti_whipsaw_candle_delay: 1,
    }, [failedTrade], now);
    assert.strictEqual(failedIgnored.locked, false);

    const disabledStatus = evaluateAntiWhipsawStatus('LINKUSDT', {
      strategy_label: 'Base Strategy',
      scan_interval: '1h',
      anti_whipsaw_candle_delay: 0,
      anti_whipsaw_tf_delay_min: 0,
    }, [baseTrade], now);
    assert.strictEqual(disabledStatus.disabled, true);
    assert.strictEqual(disabledStatus.locked, false);
  });

  await t.test('resolveDialZone maps 0-150% into Watching, Near, Fresh, Stale, Late and flags off-scale overshoots', () => {
    assert.deepStrictEqual(resolveDialZone(62), {
      dialZone: 'watching',
      dialStatus: 'Watching',
      dialOverText: '38% to go',
      isOffScale: false,
    });
    assert.deepStrictEqual(resolveDialZone(88), {
      dialZone: 'near',
      dialStatus: 'Near',
      dialOverText: '12% to go',
      isOffScale: false,
    });
    assert.deepStrictEqual(resolveDialZone(103), {
      dialZone: 'fresh',
      dialStatus: 'Fresh',
      dialOverText: '+3% past',
      isOffScale: false,
    });
    assert.deepStrictEqual(resolveDialZone(112), {
      dialZone: 'stale',
      dialStatus: 'Stale',
      dialOverText: '+12% past',
      isOffScale: false,
    });
    assert.deepStrictEqual(resolveDialZone(131), {
      dialZone: 'late',
      dialStatus: 'Late',
      dialOverText: '+31% past',
      isOffScale: false,
    });
    assert.deepStrictEqual(resolveDialZone(150, { rawDialPct: 219 }), {
      dialZone: 'late',
      dialStatus: 'Late',
      dialOverText: '+119% past · off-scale',
      isOffScale: true,
    });
  });

  await t.test('computeConditionMeter reports value + percentage distance to target and unclamped off-scale overshoot', () => {
    const approaching = computeConditionMeter({
      value: 1.42,
      threshold: 2.0,
      unit: '%',
      signalKey: '__velocity__',
      proximity: 71,
    });
    assert.strictEqual(approaching.targetTickPct, 75);
    assert.strictEqual(approaching.meterState, 'approaching');
    assert.ok(approaching.meterFillPct < 75 && approaching.meterFillPct > 40);
    assert.strictEqual(approaching.dialPct, 71);
    assert.strictEqual(approaching.dialZone, 'watching');
    assert.strictEqual(approaching.dialOverText, '29% to go');

    const exceeded = computeConditionMeter({
      value: 2.65,
      threshold: 2.0,
      unit: '%',
      fired: true,
      signalKey: '__velocity__',
      proximity: 100,
    });
    assert.strictEqual(exceeded.meterState, 'exceeded');
    assert.strictEqual(exceeded.dialPct, 132);
    assert.strictEqual(exceeded.dialZone, 'late');
    assert.strictEqual(exceeded.dialOverText, '+32% past');

    // Off-scale velocity: +4.39% against ±2.00% target = +119% past · off-scale
    const offScale = computeConditionMeter({
      value: 4.39,
      threshold: 2.0,
      unit: '%',
      fired: true,
      signalKey: '__velocity__',
      proximity: 100,
    });
    assert.strictEqual(offScale.dialPct, 150);
    assert.strictEqual(offScale.rawDialPct, 219);
    assert.strictEqual(offScale.isOffScale, true);
    assert.strictEqual(offScale.dialOverText, '+119% past · off-scale');
  });

  await t.test('buildHtfLadderModel computes Fresh (0-25%), Stale (25-60%), Late (60-100%), and Rejected (>100%) zones as % of HTF ref candle distance independent of SL', () => {
    // 6% ref candle distance (100 - 94 = 6) with 10% breakout cap -> 0.6% max expansion above level 100 (= 100.6)
    // Intentionally set conflicting sl_distance_pct (2.0%) and sl_max_pct (1.5%) to verify zero SL coupling
    const cfg = {
      scan_interval: '5m',
      entry_side: 'long',
      sl_type: 'pct',
      sl_distance_pct: 2.0,
      sl_max_pct: 1.5,
      signal_params: {
        htf_breakout_ref_timeframe: '1d',
        htf_breakout_trigger_timeframe: '1h',
        htf_breakout_mode: 'closed_candle_confirm',
        htf_breakout_max_expansion_pct: 10,
      },
    };

    const freshLadder = buildHtfLadderModel({
      sigKey: 'htf_breakout',
      signalDetail: {
        ref_high: 100,
        ref_low: 94,
        live_price: 100.12,
        closed_value: 100.12,
        fired: true,
      },
      strategyConfig: cfg,
      isLong: true,
    });
    assert.strictEqual(freshLadder.maxExpansionPct, 10);
    assert.strictEqual(freshLadder.refRangePct, 6);
    assert.strictEqual(freshLadder.effectiveMaxExpPct, 0.6);
    assert.strictEqual(Number(freshLadder.expansionCap.toFixed(2)), 100.6);
    assert.strictEqual(freshLadder.zone, 'fresh');
    assert.strictEqual(freshLadder.candleConfirmState, 'closed_beyond');
    assert.strictEqual(Math.round(freshLadder.capUsedPct), 20);

    const staleLadder = buildHtfLadderModel({
      sigKey: 'htf_breakout',
      signalDetail: {
        ref_high: 100,
        ref_low: 94,
        live_price: 100.3,
        closed_value: 100.3,
        fired: true,
      },
      strategyConfig: cfg,
      isLong: true,
    });
    assert.strictEqual(staleLadder.zone, 'stale');
    assert.strictEqual(Math.round(staleLadder.capUsedPct), 50);

    const wickedLadder = buildHtfLadderModel({
      sigKey: 'htf_breakout',
      signalDetail: {
        ref_high: 100,
        ref_low: 94,
        live_price: 100.25,
        closed_value: 99.8,
        fired: false,
      },
      strategyConfig: cfg,
      isLong: true,
    });
    assert.strictEqual(wickedLadder.candleConfirmState, 'wicked_only');
    assert.strictEqual(wickedLadder.dialPct, 98);

    const rejectedLadder = buildHtfLadderModel({
      sigKey: 'htf_breakout',
      signalDetail: {
        ref_high: 100,
        ref_low: 94,
        live_price: 100.7,
        closed_value: 100.7,
        fired: false,
        rejected: true,
      },
      strategyConfig: cfg,
      isLong: true,
    });
    assert.strictEqual(rejectedLadder.zone, 'rejected');
    assert.strictEqual(rejectedLadder.isOverCap, true);
  });

  await t.test('buildCandidateConditionsModel separates Scanner gate, uses min for ALL composite, and avoids ENTRY READY contradiction when 1/2 signals hit', () => {
    const partialAllModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'ENAUSDT',
        dir: 'long',
        pct: 4.39,
        close: 0.1072,
        signalResult: {
          allFired: true, // even if backend/mock erroneously passed allFired=true, 1/2 under ALL must not be ENTRY READY
          signals: {
            htf_breakout: {
              fired: false,
              value: 0.1060,
              threshold: 0.1080,
              ref_high: 0.1080,
              ref_low: 0.1020,
              threshold_is_price: true,
            },
            ema_dual: {
              fired: true,
              value: 0.1072,
              threshold: 0.1071,
              threshold_is_price: true,
            },
          },
        },
      },
      strategyConfig: {
        strategy_label: 'Breakout ALL',
        scan_interval: '1d',
        scan_pct_threshold: 2.0,
        entry_side: 'long',
        enabled_signals: ['htf_breakout', 'ema_dual'],
        signal_logic: 'all',
        sl_type: 'pct',
        sl_distance_pct: 5.0,
        signal_params: {
          htf_breakout_max_expansion_pct: 40,
        },
      },
      closedTrades: [],
      nowMs: Date.now(),
    });

    // Scanner is labeled "Scanner" with GATE connector
    assert.strictEqual(partialAllModel.conditions[0].label, 'Scanner');
    assert.strictEqual(partialAllModel.conditions[0].connector, 'GATE');
    assert.strictEqual(partialAllModel.conditions[0].dialOverText, '+119% past · off-scale');

    // Only 1 of 2 enabled entry signals hit
    assert.strictEqual(partialAllModel.firedConditionsCount, 1);
    assert.strictEqual(partialAllModel.totalConditionsCount, 2);
    assert.notStrictEqual(partialAllModel.overallStatus, 'ENTRY READY');

    // Under ALL logic, compositeDialPct equals the weakest signal (htf_breakout), not a blended average
    const htfCond = partialAllModel.conditions[1];
    assert.strictEqual(htfCond.visualization, 'ladder');
    assert.ok(htfCond.ladder);
    assert.strictEqual(partialAllModel.compositeDialPct, htfCond.dialPct);
  });

  await t.test('buildCandidateConditionsModel switches cleanly to In-Position Exit flow with runway', () => {
    const model = buildCandidateConditionsModel({
      opp: { symbol: 'TAOUSDT', dir: 'long', pct: 4.5, close: 215 },
      activeTrade: {
        symbol: 'TAOUSDT',
        direction: 'LONG',
        entry_price: 200,
        current_price: 215,
        current_sl: 202,
        tp_price: 230,
        qty: 1,
        initial_risk_usdt: 10,
        pnl: 15,
        exit_estimation: {
          proximity: 74,
          signalEstimations: {
            supertrend: { proximity: 74, etaCandles: 2.5, state: 'approaching', estimatedPnl: 12, estimatedR: 1.2 },
          },
        },
        exit_signals_status: {
          supertrend: { fired: false, active: true, value: 215, threshold: 205, threshold_is_price: true },
        },
      },
      strategyConfig: {
        strategy_label: 'Base',
        scan_interval: '15m',
        exit_signal_logic: 'any',
        exit_signals: ['supertrend', 'trigger_candle_exit'],
        trigger_candle_exit_timeframe: '1h',
      },
    });

    assert.strictEqual(model.mode, 'in_position');
    assert.strictEqual(model.overallStatus, 'IN POSITION');
    assert.strictEqual(model.compositeProximity, 74);
    assert.strictEqual(model.positionMeta.isProtected, true);
    assert.ok(model.positionMeta.positionRunway);
    assert.ok(model.positionMeta.positionRunway.livePct > model.positionMeta.positionRunway.entryPct);
    assert.strictEqual(model.conditions.length, 2);
    assert.strictEqual(model.conditions[0].proximity, 74);
    assert.strictEqual(model.conditions[0].etaCandles, 2.5);
    assert.strictEqual(model.conditions[1].timeframe, '1h');
    assert.strictEqual(model.conditions[0].evaluatedAtMs, undefined);

    const modelWithScanTs = buildCandidateConditionsModel({
      opp: { symbol: 'TAOUSDT', dir: 'long', pct: 4.5, close: 215 },
      activeTrade: {
        symbol: 'TAOUSDT',
        direction: 'LONG',
        entry_price: 200,
        current_price: 215,
        current_sl: 202,
        tp_price: 230,
        qty: 1,
        initial_risk_usdt: 10,
        pnl: 15,
        exit_signals_status_ts: 1700000090000,
        exit_signals_status: { supertrend: { fired: false, active: true, value: 215, threshold: 205 } },
      },
      strategyConfig: { exit_signals: ['supertrend'] },
      lastScanTs: 1700000080000,
    });
    assert.strictEqual(modelWithScanTs.conditions[0].evaluatedAtMs, 1700000090000);
  });

  await t.test('buildCandidateConditionsModel propagates live opp.lastUpdate/lastScanTs to Scanner Gate & signals while freezing closed snapshots', () => {
    const liveScanTs = 1700000120000;
    const oppLastUpdate = 1700000105000;
    const staleSignalEvalTs = 1700000060000;

    const liveModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'GATEUSDT',
        dir: 'long',
        pct: 3.91,
        close: 1.25,
        lastUpdate: oppLastUpdate,
        signalResult: {
          allFired: false,
          signals: {
            htf_breakout: {
              fired: false,
              value: 1.25,
              threshold: 1.39,
              threshold_is_price: true,
              evaluated_at_ms: staleSignalEvalTs,
            },
          },
        },
      },
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 0.2,
        entry_side: 'long',
        enabled_signals: ['htf_breakout'],
      },
      lastScanTs: liveScanTs,
      nowMs: liveScanTs,
    });

    assert.strictEqual(liveModel.conditions[0].connector, 'GATE');
    assert.strictEqual(liveModel.conditions[0].evaluatedAtMs, liveScanTs);
    assert.strictEqual(liveModel.conditions[1].evaluatedAtMs, liveScanTs);

    const snapshotCapturedAt = 1700000010000;
    const frozenModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'GATEUSDT',
        dir: 'long',
        pct: 3.91,
        close: 1.25,
        isEntrySnapshot: true,
        snapshotCapturedAt,
        signalResult: {
          allFired: true,
          signals: {
            htf_breakout: {
              fired: true,
              value: 1.40,
              threshold: 1.39,
              threshold_is_price: true,
              evaluated_at_ms: 1700000005000,
            },
          },
        },
      },
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 0.2,
        entry_side: 'long',
        enabled_signals: ['htf_breakout'],
      },
      lastScanTs: liveScanTs,
      nowMs: liveScanTs,
    });

    assert.strictEqual(frozenModel.conditions[0].evaluatedAtMs, snapshotCapturedAt);
    assert.strictEqual(frozenModel.conditions[1].evaluatedAtMs, 1700000005000);
  });

  await t.test('computeConditionValueDelta highlights live value changes, directional arrows, and semantic tone classes', () => {
    const prevCond = {
      liveValue: 98.5,
      liveText: '$98.50',
      dialPct: 82,
      rawDialPct: 82,
      dialZone: 'near',
      unit: '',
      thresholdIsPrice: true,
      stateLabel: 'NEAR',
    };
    const nextCondToward = {
      liveValue: 99.75,
      liveText: '$99.75',
      dialPct: 95,
      rawDialPct: 95,
      dialZone: 'near',
      unit: '',
      thresholdIsPrice: true,
      stateLabel: 'NEAR',
    };

    const deltaToward = computeConditionValueDelta(prevCond, nextCondToward);
    assert.ok(deltaToward);
    assert.strictEqual(deltaToward.changed, true);
    assert.strictEqual(deltaToward.direction, 'toward');
    assert.strictEqual(deltaToward.arrow, '▲');
    assert.strictEqual(deltaToward.dialDelta, 13);
    assert.strictEqual(deltaToward.toneClass, 'text-green');

    const nextCondAway = {
      liveValue: 97.2,
      liveText: '$97.20',
      dialPct: 68,
      rawDialPct: 68,
      dialZone: 'watching',
      unit: '',
      thresholdIsPrice: true,
      stateLabel: 'WATCHING',
    };

    const deltaAway = computeConditionValueDelta(prevCond, nextCondAway);
    assert.ok(deltaAway);
    assert.strictEqual(deltaAway.direction, 'away');
    assert.strictEqual(deltaAway.arrow, '▼');
    assert.strictEqual(deltaAway.dialDelta, -14);
    assert.strictEqual(deltaAway.toneClass, 'text-amber');

    const nextCondOverCap = {
      liveValue: 103.5,
      liveText: '$103.50',
      dialPct: 150,
      rawDialPct: 165,
      dialZone: 'blocked',
      unit: '',
      thresholdIsPrice: true,
      stateLabel: 'REJECTED',
    };

    const deltaOver = computeConditionValueDelta(nextCondToward, nextCondOverCap);
    assert.ok(deltaOver);
    assert.strictEqual(deltaOver.direction, 'over');
    assert.strictEqual(deltaOver.toneClass, 'text-red');

    // Unchanged item returns null so unchanged widgets do not flash
    assert.strictEqual(computeConditionValueDelta(prevCond, { ...prevCond }), null);

    // MACD histogram change triggers delta even when primary EMA dialPct is unchanged
    const prevWithMacd = {
      ...prevCond,
      macdFilter: { enabled: true, histogram: -0.0042, aligned: false },
    };
    const nextWithMacd = {
      ...prevCond,
      macdFilter: { enabled: true, histogram: 0.0018, aligned: true },
    };
    const macdDelta = computeConditionValueDelta(prevWithMacd, nextWithMacd);
    assert.ok(macdDelta);
    assert.strictEqual(macdDelta.histChanged, true);
    assert.strictEqual(macdDelta.alignedChanged, true);
    assert.strictEqual(macdDelta.histArrow, '▲');
    assert.strictEqual(macdDelta.toneClass, 'text-green');
  });

  await t.test('buildMacdFilterModel visualizes EMA Dual MACD filter and standalone MACD signal sub-gates', () => {
    const emaDualMacd = buildMacdFilterModel({
      sigKey: 'ema_dual_cross',
      signalDetail: {
        fired: false,
        rejected: true,
        value: 105.2,
        threshold: 104.8,
        macd_filter: {
          enabled: true,
          mode: 'ema_filter',
          fast: 12,
          slow: 26,
          signal: 9,
          histogram: -0.0245,
          prev_histogram: -0.031,
          recent_hist: [-0.04, -0.035, -0.031, -0.0245],
          aligned: false,
          rejected: true,
          expected_sign: 'positive',
          expected_label: 'Green (+Hist)',
          gates: [
            { key: 'macd_hist', label: 'MACD(12/26/9) > 0 (Green)', passed: false, rejected: true, value: '-0.0245' },
          ],
        },
      },
      isLong: true,
      isExit: false,
    });

    assert.ok(emaDualMacd);
    assert.strictEqual(emaDualMacd.enabled, true);
    assert.strictEqual(emaDualMacd.mode, 'ema_filter');
    assert.strictEqual(emaDualMacd.rejected, true);
    assert.strictEqual(emaDualMacd.aligned, false);
    assert.strictEqual(emaDualMacd.recentHist.length, 4);
    assert.strictEqual(emaDualMacd.gates.length, 1);

    // Fallback synthesis when strategyConfig enables ema_dual_macd_filter
    const fallbackEmaMacd = buildMacdFilterModel({
      sigKey: 'ema_dual',
      signalDetail: {
        fired: false,
        rejected: true,
        description: 'Rejected by MACD (-0.015)',
      },
      strategyConfig: {
        signal_params: {
          ema_dual_macd_filter: true,
          macd_fast: 12,
          macd_slow: 26,
          macd_signal: 9,
        },
      },
      isLong: true,
      isExit: false,
    });
    assert.ok(fallbackEmaMacd);
    assert.strictEqual(fallbackEmaMacd.enabled, true);
    assert.strictEqual(fallbackEmaMacd.rejected, true);
    assert.strictEqual(fallbackEmaMacd.histogram, -0.015);
    assert.strictEqual(fallbackEmaMacd.macdFilterEnabled, true);

    // Pullback-only EMA Dual (ema_dual_macd_filter: false, max_pullbacks > 0)
    const pullbackOnlyRaw = buildMacdFilterModel({
      sigKey: 'ema_dual',
      signalDetail: {
        fired: true,
        macd_filter: {
          enabled: true,
          mode: 'ema_filter',
          macd_filter_enabled: false,
          histogram: 0.000124,
          aligned: true,
          rejected: false,
          pullback_count: 0,
          max_pullbacks: 2,
          pullback_mode: 'slope_pullback',
          gates: [
            { key: 'pullback_limit', label: 'Pullbacks ≤ 2 (EMA(14/50) 5m)', passed: true, rejected: false, value: '#0 / 2' },
          ],
        },
      },
      isLong: true,
      isExit: false,
    });
    assert.strictEqual(pullbackOnlyRaw.macdFilterEnabled, false);
    assert.strictEqual(pullbackOnlyRaw.maxPullbacks, 2);

    const pullbackOnlyFallback = buildMacdFilterModel({
      sigKey: 'ema_dual',
      signalDetail: { fired: true, description: 'Fast (14): 1.01, Slow (50): 1.00' },
      strategyConfig: {
        signal_params: {
          ema_dual_macd_filter: false,
          ema_dual_max_pullbacks: 2,
          ema_dual_pullback_mode: 'slope_pullback',
        },
      },
      isLong: true,
      isExit: false,
    });
    assert.strictEqual(pullbackOnlyFallback.macdFilterEnabled, false);
    assert.strictEqual(pullbackOnlyFallback.maxPullbacks, 2);
    assert.strictEqual(pullbackOnlyFallback.gates.length, 0);
  });

  await t.test('normalizes MACD impulse entry window and Engulfing candle sequence telemetry', () => {
    const impulse = buildMacdFilterModel({
      sigKey: 'macd_impulse',
      signalDetail: {
        fired: false,
        rejected: true,
        macd_filter: {
          enabled: true,
          mode: 'macd_impulse',
          histogram: 0.2,
          recent_hist: [-0.2, 0.1, 0.2],
          aligned: false,
          rejected: true,
          bar_count: 2,
          max_entry_candle: 1,
          strict_expansion: true,
          pullback_count: 1,
          max_pullbacks: 1,
          pullback_mode: 'zero_trough',
          pullback_anchor: 'EMA(9/21) 15m',
          searching_cross: true,
          exact_cross_found: false,
          history_bars_checked: 699,
        },
      },
      isLong: true,
    });
    assert.strictEqual(impulse.barCount, 2);
    assert.strictEqual(impulse.maxEntryCandle, 1);
    assert.strictEqual(impulse.strictExpansion, true);
    assert.strictEqual(impulse.searchingCross, true);
    assert.strictEqual(impulse.exactCrossFound, false);
    assert.strictEqual(impulse.historyBarsChecked, 699);

    const engulfing = buildEngulfingPatternModel({
      sigKey: 'engulfing',
      signalDetail: {
        fired: true,
        engulfing_pattern: {
          direction: 'bullish',
          mode: 'close_range',
          lookback: 4,
          streak_required: 2,
          streak_found: 2,
          sequential: true,
          close_only: true,
          state: 'confirmed',
        },
      },
      isLong: true,
    });
    assert.strictEqual(engulfing.state, 'confirmed');
    assert.strictEqual(engulfing.streakFound, 2);
    assert.strictEqual(engulfing.closeOnly, true);
  });

  await t.test('pickNicePercentBound, pickNiceRatioMax, and buildRunwayRTicks produce clean proportionate scales', () => {
    assert.strictEqual(pickNicePercentBound(0.2, 0.5), 0.5);
    assert.strictEqual(pickNicePercentBound(0.8, 1.0), 1);
    assert.strictEqual(pickNicePercentBound(1.5, 1.0), 2);
    assert.strictEqual(pickNicePercentBound(4.2, 1.0), 5);
    assert.strictEqual(pickNicePercentBound(80, 1.0), 50);

    assert.strictEqual(pickNiceRatioMax(120), 150);
    assert.strictEqual(pickNiceRatioMax(160), 200);
    assert.strictEqual(pickNiceRatioMax(219), 300);
    assert.strictEqual(pickNiceRatioMax(420), 500);
    assert.strictEqual(pickNiceRatioMax(800), 1000);

    const ticks = buildRunwayRTicks(-1.1, 3.24, (r) => ((r - (-1.1)) / (3.24 - (-1.1))) * 100);
    const labels = ticks.map((tk) => tk.label);
    assert.ok(labels.includes('-1R'));
    assert.ok(labels.includes('0R'));
    assert.ok(labels.includes('+1R'));
    assert.ok(labels.includes('+2R'));
    assert.ok(labels.includes('+3R'));
    // Strictly monotonic percentages
    for (let i = 1; i < ticks.length; i++) {
      assert.ok(ticks[i].pct > ticks[i - 1].pct);
    }
  });

  await t.test('computeConditionMeter scales EMA / price-level signals linearly in bipolar_pct without 10x amplification', () => {
    // Fast EMA 1.50% past Slow EMA on a 1.0% reference span -> nice bound = ±2%
    const emaPast = computeConditionMeter({
      value: 101.5,
      threshold: 100.0,
      thresholdIsPrice: true,
      isLong: true,
      fired: true,
      signalKey: 'ema_dual',
      isIndicatorPair: true,
      referenceSpanPct: 1.0,
    });
    assert.strictEqual(emaPast.dialScale.mode, 'bipolar_pct');
    assert.strictEqual(emaPast.dialScale.boundPct, 2);
    assert.strictEqual(emaPast.dialScale.centerLabel, 'cross');
    assert.strictEqual(emaPast.dialScale.minLabel, '-2%');
    assert.strictEqual(emaPast.dialScale.maxLabel, '+2%');
    assert.strictEqual(emaPast.dialScale.subText, 'scale ±2%');
    // True signed % readout (NOT +15% past from 10x distortion)
    assert.strictEqual(emaPast.dialOverText, '+1.50% past');
    // Linear proportion: +1.5% out of ±2% => 50 + (1.5/2)*50 = 88%
    assert.strictEqual(emaPast.meterFillPct, 88);

    // Fast EMA 0.50% below Slow EMA on a 1.0% reference span -> nice bound = ±1%
    const emaApproach = computeConditionMeter({
      value: 99.5,
      threshold: 100.0,
      thresholdIsPrice: true,
      isLong: true,
      fired: false,
      signalKey: 'ema_dual',
      isIndicatorPair: true,
      referenceSpanPct: 1.0,
    });
    assert.strictEqual(emaApproach.dialScale.mode, 'bipolar_pct');
    assert.strictEqual(emaApproach.dialScale.boundPct, 1);
    assert.strictEqual(emaApproach.dialOverText, '0.50% to cross');
    // Linear proportion: -0.5% out of ±1% => 50 - 25 = 25%
    assert.strictEqual(emaApproach.meterFillPct, 25);
  });

  await t.test('computeConditionMeter attaches adaptive linear_ratio dialScale for past-target velocity overshoots', () => {
    const overshoot = computeConditionMeter({
      value: 4.39,
      threshold: 2.0,
      unit: '%',
      fired: true,
      signalKey: '__velocity__',
      proximity: 100,
    });
    assert.strictEqual(overshoot.dialScale.mode, 'linear_ratio');
    assert.strictEqual(overshoot.dialScale.maxPct, 300);
    assert.strictEqual(overshoot.dialScale.valuePct, 219);
    assert.strictEqual(overshoot.dialScale.maxLabel, '+200%');
    assert.strictEqual(overshoot.dialScale.subText, '2.19× target');
    assert.strictEqual(overshoot.dialScale.isOffScale, false);
  });

  await t.test('positionRunway preserves exact 1R proportionality when SL trails into profit', () => {
    const model = buildCandidateConditionsModel({
      opp: { symbol: 'TAOUSDT', dir: 'long', pct: 4.5, close: 215 },
      activeTrade: {
        symbol: 'TAOUSDT',
        direction: 'LONG',
        entry_price: 200,
        current_price: 215, // +1.5R (exact midpoint between Entry 200 and TP 230)
        current_sl: 202,    // trailed +0.2R into profit
        tp_price: 230,      // +3.0R
        qty: 1,
        initial_risk_usdt: 10,
        pnl: 15,
        exit_signals_status: {},
      },
      strategyConfig: { exit_signals: [] },
    });
    const rw = model.positionMeta.positionRunway;
    assert.ok(rw);
    assert.strictEqual(Number(rw.slR.toFixed(2)), 0.2);
    assert.strictEqual(Number(rw.currentR.toFixed(2)), 1.5);
    assert.strictEqual(Number(rw.targetR.toFixed(2)), 3.0);
    // Live (+1.5R) must lie at the exact midpoint between Entry (0R) and TP (+3.0R)
    const distEntryToLive = rw.livePct - rw.entryPct;
    const distLiveToTp = rw.tpPct - rw.livePct;
    assert.ok(Math.abs(distEntryToLive - distLiveToTp) <= 0.3, `Expected equal spacing, got ${distEntryToLive} vs ${distLiveToTp}`);
    assert.ok(Array.isArray(rw.rTicks) && rw.rTicks.some((t) => t.label === '0R') && rw.rTicks.some((t) => t.label === '+2R'));
  });

  await t.test('buildHtfLadderModel disables breakout hard cap when max_expansion_pct is 0, preserves opp.sl_dist_pct, and keeps SL Check separate', () => {
    const cfgReject = {
      scan_interval: '5m',
      entry_side: 'long',
      sl_type: 'lookback_low/high',
      sl_lookback_period: 5,
      sl_max_pct: 3.0,
      sl_out_of_bounds_action: 'reject',
      signal_params: {
        htf_breakout_ref_timeframe: '1d',
        htf_breakout_trigger_timeframe: '1h',
        htf_breakout_mode: 'closed_candle_confirm',
        htf_breakout_max_expansion_pct: 0,
      },
    };

    // Case 1: opp.sl_dist_pct (1.80%) must NOT be clobbered by signalDetail.slPrice (1d ref_low = 90)
    // With max_expansion_pct = 0, breakout cap is disabled (no SL max masquerading as breakout cap)
    const withinSlLadder = buildHtfLadderModel({
      sigKey: 'htf_breakout',
      opp: { sl_dist_pct: 1.80, close: 100.5 },
      signalDetail: {
        ref_high: 100,
        ref_low: 90,
        slPrice: 90,
        live_price: 100.5,
        closed_value: 100.5,
        fired: true,
      },
      strategyConfig: cfgReject,
      isLong: true,
    });
    assert.strictEqual(withinSlLadder.capUsesSlLookback, false);
    assert.strictEqual(withinSlLadder.hasHardCap, false);
    assert.strictEqual(withinSlLadder.slDistPct, 1.80);
    assert.strictEqual(Math.round(withinSlLadder.slCapUsedPct), 60);
    assert.strictEqual(withinSlLadder.refRangePct, 10);
    assert.strictEqual(withinSlLadder.zone, 'fresh');
    assert.strictEqual(withinSlLadder.slRejected, false);
    assert.strictEqual(withinSlLadder.isOverCap, false);

    // Case 2: opp.sl_dist_pct 5.4% (> 3.0% sl_max_pct) flags slRejected without falsely tripping breakout isOverCap
    const overSlLadder = buildHtfLadderModel({
      sigKey: 'htf_breakout',
      opp: { sl_dist_pct: 5.4, close: 100.2 },
      signalDetail: {
        ref_high: 100,
        ref_low: 92,
        slPrice: 92,
        live_price: 100.2,
        closed_value: 100.2,
        fired: true,
      },
      strategyConfig: cfgReject,
      isLong: true,
    });
    assert.strictEqual(overSlLadder.slCapHeadroomExhausted, true);
    assert.ok(overSlLadder.expansionCap >= overSlLadder.breakoutLevel, 'expansionCap must not invert below breakoutLevel for LONG');
    assert.strictEqual(overSlLadder.slRejected, true);
    assert.strictEqual(overSlLadder.isOverCap, false);

    // Case 3: With clamp mode, SL exceeding max shows slClamped without rejecting breakout ladder
    const clampedLadder = buildHtfLadderModel({
      sigKey: 'htf_breakout',
      opp: { sl_dist_pct: 4.5, close: 100.2 },
      signalDetail: {
        ref_high: 100,
        ref_low: 92,
        live_price: 100.2,
        closed_value: 100.2,
        fired: true,
      },
      strategyConfig: { ...cfgReject, sl_out_of_bounds_action: 'clamp' },
      isLong: true,
    });
    assert.strictEqual(clampedLadder.slClamped, true);
    assert.strictEqual(clampedLadder.slRejected, false);
    assert.strictEqual(clampedLadder.isOverCap, false);
    assert.strictEqual(clampedLadder.zone, 'fresh');
  });

  await t.test('buildCandidateConditionsModel renders __sl_check__ widget and blocks ENTRY READY when SL exceeds sl_max_pct', () => {
    const baseOpp = {
      symbol: 'KERNELUSDT',
      dir: 'long',
      pct: 3.5,
      close: 101.0,
      sl_dist_pct: 4.5,
      signalResult: {
        allFired: true,
        firedSignals: ['ema_dual'],
        signals: {
          ema_dual: {
            fired: true,
            value: 101.0,
            threshold: 100.2,
            threshold_is_price: true,
          },
        },
      },
    };

    const rejectModel = buildCandidateConditionsModel({
      opp: baseOpp,
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 2.0,
        entry_side: 'long',
        enabled_signals: ['ema_dual'],
        signal_logic: 'all',
        sl_type: 'lookback_low/high',
        sl_lookback_period: 5,
        sl_max_pct: 3.0,
        sl_min_pct: 0.3,
        sl_out_of_bounds_action: 'reject',
      },
      closedTrades: [],
    });

    const slCardRej = rejectModel.conditions.find(c => c.key === '__sl_check__');
    assert.ok(slCardRej, 'Entry conditions must include SL Check gate widget');
    assert.strictEqual(slCardRej.connector, 'GATE');
    assert.strictEqual(slCardRej.stateLabel, 'REJECTED');
    assert.strictEqual(slCardRej.dialZone, 'blocked');
    assert.strictEqual(slCardRej.dialOverText, '150% of max SL');
    assert.strictEqual(slCardRej.dialScale.invertTrack, true);
    assert.strictEqual(rejectModel.overallStatus, 'SL EXCEEDS MAX');
    assert.strictEqual(rejectModel.overallTone, 'danger');

    // Clamp action allows entry readiness while flagging CLAMPED on the SL Check widget
    const clampModel = buildCandidateConditionsModel({
      opp: baseOpp,
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 2.0,
        entry_side: 'long',
        enabled_signals: ['ema_dual'],
        signal_logic: 'all',
        sl_type: 'lookback_low/high',
        sl_lookback_period: 5,
        sl_max_pct: 3.0,
        sl_min_pct: 0.3,
        sl_out_of_bounds_action: 'clamp',
      },
      closedTrades: [],
    });
    const slCardClamp = clampModel.conditions.find(c => c.key === '__sl_check__');
    assert.ok(slCardClamp);
    assert.strictEqual(slCardClamp.stateLabel, 'CLAMPED');
    assert.strictEqual(slCardClamp.dialZone, 'warming');
    assert.strictEqual(clampModel.overallStatus, 'ENTRY READY');

    // Fixed SL (sl_type === 'pct') does NOT enforce or display sl_max_pct cap percentages
    const fixedSlModel = buildCandidateConditionsModel({
      opp: { ...baseOpp, sl_dist_pct: 6.0 },
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 2.0,
        entry_side: 'long',
        enabled_signals: ['ema_dual'],
        signal_logic: 'all',
        sl_type: 'pct',
        sl_distance_pct: 6.0,
        sl_max_pct: 3.0,
        sl_out_of_bounds_action: 'reject',
      },
      closedTrades: [],
    });
    const fixedSlCard = fixedSlModel.conditions.find(c => c.key === '__sl_check__');
    assert.ok(fixedSlCard);
    assert.strictEqual(fixedSlCard.stateLabel, 'PASS');
    assert.strictEqual(fixedSlCard.targetText, 'Fixed SL');
    assert.strictEqual(fixedSlCard.dialOverText, '6.00% fixed');
    assert.strictEqual(fixedSlModel.overallStatus, 'ENTRY READY');

    // Direct evaluateSlCheck sanity check
    const slCheck = evaluateSlCheck({
      opp: { sl_dist_pct: 1.5 },
      strategyConfig: { sl_max_pct: 3.0, sl_min_pct: 0.3, sl_type: 'pct', sl_out_of_bounds_action: 'reject' },
      livePrice: 100,
    });
    assert.strictEqual(slCheck.slCapUsedPct, 50);
    assert.strictEqual(slCheck.slCapRoomPct, 1.5);
    assert.strictEqual(slCheck.slStatus, 'pass');
  });

  await t.test('computeHtfLadderDomain preserves strict 1:1 price proportion when Cap is Off, when Cap is On (up to 6x SL), and when Over Cap (up to 2.5x cap)', () => {
    // 1. Cap Off (Screenshot SHORT scenario: 1d low $3,396.70, live $3,386.15, SL $3,420.01)
    const capOff = computeHtfLadderDomain({
      isLong: false,
      breakoutLevel: 3396.70,
      expansionCap: 3362.73, // synthetic fallback should be ignored when hasHardCap=false
      slPrice: 3420.01,
      livePrice: 3386.15,
      hasHardCap: false,
    });
    assert.strictEqual(capOff.slScaleBreak, false);
    assert.strictEqual(capOff.overCapActive, false);
    // Open skirt below breakoutLevel must NOT inflate to a full synthetic -1.0% ($3,362.73) box larger than SL ($23.31)
    const slSpan = capOff.slVisualPrice - 3396.70; // 23.31
    const breakoutSkirtSpan = 3396.70 - capOff.effectiveCapTarget;
    assert.ok(breakoutSkirtSpan < slSpan, `Expected uncapped skirt (${breakoutSkirtSpan.toFixed(2)}) < SL span (${slSpan.toFixed(2)})`);
    assert.ok(capOff.effectiveCapTarget < 3386.15, 'Live price stays inside open skirt bounds');

    // 2. Cap On with SL = 5x capDist (must remain 1:1 linear without premature scale break)
    const capOnExact = computeHtfLadderDomain({
      isLong: true,
      breakoutLevel: 100.0,
      expansionCap: 100.3, // 0.30% cap
      slPrice: 98.5,       // 1.50% SL = 5.0x capDist
      livePrice: 100.15,   // exact midpoint of cap
      hasHardCap: true,
    });
    assert.strictEqual(capOnExact.slScaleBreak, false);
    assert.strictEqual(capOnExact.slVisualPrice, 98.5);
    const yRatioCap = (100.3 - 100.0) / (capOnExact.pMax - capOnExact.pMin);
    const yRatioSl = (100.0 - 98.5) / (capOnExact.pMax - capOnExact.pMin);
    assert.ok(Math.abs(yRatioSl / yRatioCap - 5.0) < 1e-6, 'SL/Cap pixel ratio must equal exact 5.0:1 price ratio');

    // 3. Over-Cap move at 2.0x capDist past expansionCap must still show true proportion without clamping at 0.36x
    const overCap = computeHtfLadderDomain({
      isLong: true,
      breakoutLevel: 100.0,
      expansionCap: 100.5, // capDist = 0.5
      slPrice: 99.0,
      livePrice: 101.5,    // +1.0 past cap = 2.0x capDist
      hasHardCap: true,
    });
    assert.strictEqual(overCap.overCapActive, true);
    assert.ok(overCap.pMax > 101.5, `Expected pMax (${overCap.pMax}) > livePrice (101.5) for 2.0x over-cap proportion`);

    // 4. Fixed SL ahead of breakoutLevel (Screenshot LONG scenario: 1d high $0.1370, live $0.1393, Fixed SL 1% = $0.13791)
    const slAhead = computeHtfLadderDomain({
      isLong: true,
      breakoutLevel: 0.1370,
      expansionCap: 0.13711,
      slPrice: 0.13791,
      livePrice: 0.1393,
      hasHardCap: true,
    });
    assert.strictEqual(slAhead.slBehindBreakout, false);
    assert.strictEqual(slAhead.slScaleBreak, false);
    assert.strictEqual(slAhead.slVisualPrice, 0.13791, 'SL ahead of breakoutLevel must sit above 1d high, never flipped below it');

    // 5. buildHtfLadderModel must ignore stale un-normalized expansion_cap when effective_max_expansion_pct is absent
    const coherentModel = buildHtfLadderModel({
      sigKey: 'htf_breakout',
      signalDetail: {
        ref_high: 0.1370,
        ref_low: 0.1362,
        live_price: 0.1393,
        closed_value: 0.1393,
        expansion_cap: 0.1507, // stale +10% flat price cap without effective_max_expansion_pct
        fired: true,
      },
      strategyConfig: {
        entry_side: 'long',
        sl_type: 'pct',
        sl_distance_pct: 1.0,
        signal_params: {
          htf_breakout_max_expansion_pct: 10,
        },
      },
      isLong: true,
    });
    assert.ok(Math.abs(coherentModel.expansionCap - 0.13708) < 0.0001, `Expected cap ~0.13708 (10% of 0.0008 span), got ${coherentModel.expansionCap}`);

    // 6. SL below sl_min_pct under 'reject' mode must reject, while 'clamp' widens to sl_min_pct
    const minRej = evaluateSlCheck({
      opp: { sl_dist_pct: 0.12 },
      strategyConfig: { sl_type: 'lookback_low/high', sl_min_pct: 0.3, sl_max_pct: 3.0, sl_out_of_bounds_action: 'reject' },
      livePrice: 100,
    });
    assert.strictEqual(minRej.slBelowMin, true);
    assert.strictEqual(minRej.slRejected, true);
    assert.strictEqual(minRej.slWidened, false);
    assert.strictEqual(minRej.slStatus, 'rejected');

    // 7. When backend clamps wide SL from raw 5.2% -> 3.0%, evaluateSlCheck detects clamping via raw_sl_dist_pct
    const clampedFromBackend = evaluateSlCheck({
      opp: { sl_dist_pct: 3.0, raw_sl_dist_pct: 5.2 },
      strategyConfig: { sl_type: 'lookback_low/high', sl_min_pct: 0.3, sl_max_pct: 3.0, sl_out_of_bounds_action: 'clamp' },
      livePrice: 100,
    });
    assert.strictEqual(clampedFromBackend.slDistPct, 5.2);
    assert.strictEqual(clampedFromBackend.effectiveSlDistPct, 3.0);
    assert.strictEqual(clampedFromBackend.slClamped, true);
    assert.strictEqual(clampedFromBackend.slRejected, false);
  });

  await t.test('buildCloseConfirmationModel & buildCandidateConditionsModel handle ema_close / ema_dual_close wait-close vs confirmed states in Entry and Exit', () => {
    const fixedNow = 1795400000000;

    // 1. Entry ema_close crossed live mid-candle, but previous closed candle has not confirmed -> WAIT CLOSE
    const entryWaitClose = buildCloseConfirmationModel({
      sigKey: 'ema_close',
      signalDetail: {
        fired: false,
        value: 0.0312,
        threshold: 0.0318,
        closed_value: 0.0312,
        closed_threshold: 0.0318,
        live_price: 0.0324,
        live_threshold: 0.0319,
        closed_aligned: false,
        live_aligned: true,
        candle_confirm_state: 'wicked_only',
        timeframe: '1h',
        trig_close_countdown_ms: 900000,
        threshold_is_price: true,
      },
      timeframe: '1h',
      isLong: true,
      isExit: false,
      nowMs: fixedNow,
    });
    assert.strictEqual(entryWaitClose.mode, 'price_ema');
    assert.strictEqual(entryWaitClose.state, 'wait_close');
    assert.strictEqual(entryWaitClose.stateLabel, 'WAIT CLOSE');
    assert.strictEqual(entryWaitClose.closedAligned, false);
    assert.strictEqual(entryWaitClose.liveAligned, true);
    assert.strictEqual(entryWaitClose.candleCloseTs, fixedNow + 900000);

    // Build full Entry model -> dial MUST NOT falsely turn green (dialPct <= 98, WAIT CLOSE badge, not ENTRY READY)
    const entryWaitModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'HUMAUSDT',
        dir: 'long',
        pct: 3.1,
        close: 0.0324,
        signalResult: {
          allFired: false,
          signals: {
            ema_close: {
              fired: false,
              value: 0.0312,
              threshold: 0.0318,
              closed_value: 0.0312,
              closed_threshold: 0.0318,
              live_price: 0.0324,
              live_threshold: 0.0319,
              closed_aligned: false,
              live_aligned: true,
              candle_confirm_state: 'wicked_only',
              timeframe: '1h',
              trig_close_countdown_ms: 900000,
              threshold_is_price: true,
            },
          },
        },
      },
      strategyConfig: {
        scan_interval: '1h',
        scan_pct_threshold: 1.5,
        entry_side: 'long',
        enabled_signals: ['ema_close'],
        signal_logic: 'all',
        sl_type: 'pct',
        sl_distance_pct: 2.0,
      },
      closedTrades: [],
      nowMs: fixedNow,
    });
    const entryEmaCond = entryWaitModel.conditions.find((c) => c.key === 'ema_close');
    assert.ok(entryEmaCond);
    assert.strictEqual(entryEmaCond.stateLabel, 'WAIT CLOSE');
    assert.strictEqual(entryEmaCond.tone, 'accent');
    assert.strictEqual(entryEmaCond.dialZone, 'near');
    assert.ok(entryEmaCond.dialPct <= 98, `Pre-close dialPct must clamp <= 98, got ${entryEmaCond.dialPct}`);
    assert.strictEqual(entryEmaCond.dialOverText, 'Crossed · wait close');
    assert.notStrictEqual(entryWaitModel.overallStatus, 'ENTRY READY');

    // 2. Entry ema_dual_close confirmed on candle close, with live pulling back mid-candle -> CONFIRMED + pullingBack
    const dualConfirmedPullback = buildCloseConfirmationModel({
      sigKey: 'ema_dual_close',
      signalDetail: {
        fired: true,
        value: 101.2,
        threshold: 100.4,
        closed_fast: 101.2,
        closed_slow: 100.4,
        live_fast: 100.1,
        live_slow: 100.3,
        closed_aligned: true,
        live_aligned: false,
        candle_confirm_state: 'closed_beyond',
        timeframe: '15m',
      },
      timeframe: '15m',
      isLong: true,
      isExit: false,
      nowMs: fixedNow,
    });
    assert.strictEqual(dualConfirmedPullback.mode, 'dual_ema');
    assert.strictEqual(dualConfirmedPullback.state, 'confirmed');
    assert.strictEqual(dualConfirmedPullback.stateLabel, 'CONFIRMED');
    assert.strictEqual(dualConfirmedPullback.closedAligned, true);
    assert.strictEqual(dualConfirmedPullback.pullingBack, true);

    // 3. Entry ema_dual_close blocked by MACD -> BLOCKED state
    const dualBlocked = buildCloseConfirmationModel({
      sigKey: 'ema_dual_close',
      signalDetail: {
        fired: false,
        rejected: true,
        status: 'blocked',
        closed_fast: 101.2,
        closed_slow: 100.4,
        closed_aligned: true,
        live_aligned: true,
        timeframe: '15m',
      },
      timeframe: '15m',
      isLong: true,
      isExit: false,
      nowMs: fixedNow,
    });
    assert.strictEqual(dualBlocked.state, 'rejected');
    assert.strictEqual(dualBlocked.stateLabel, 'BLOCKED');

    // 4. Exit ema_dual_close for LONG active position (exit fires when Fast < Slow on close)
    // Live crossed below mid-candle while closed candle still Fast > Slow -> WAIT CLOSE in Exit panel
    const exitWaitModel = buildCandidateConditionsModel({
      opp: { symbol: 'ETHUSDT', dir: 'long', pct: 1.0, close: 2495 },
      activeTrade: {
        symbol: 'ETHUSDT',
        direction: 'LONG',
        entry_price: 2500,
        current_price: 2495,
        current_sl: 2450,
        qty: 1,
        initial_risk_usdt: 50,
        pnl: -5,
        exit_signals_status: {
          ema_dual_close: {
            fired: false,
            active: true,
            value: 2506,
            threshold: 2502,
            closed_fast: 2506,
            closed_slow: 2502,
            live_fast: 2499,
            live_slow: 2501,
            closed_aligned: false,
            live_aligned: true,
            candle_confirm_state: 'wicked_only',
            timeframe: '5m',
            threshold_is_price: true,
          },
        },
      },
      strategyConfig: {
        scan_interval: '5m',
        exit_signals: ['ema_dual_close'],
        exit_signal_logic: 'any',
      },
      nowMs: fixedNow,
    });
    const exitCond = exitWaitModel.conditions[0];
    assert.strictEqual(exitCond.stateLabel, 'WAIT CLOSE');
    assert.strictEqual(exitCond.tone, 'accent');
    assert.ok(exitCond.proximity <= 98);
    assert.strictEqual(exitCond.closeConfirm.state, 'wait_close');
    assert.strictEqual(exitCond.closeConfirm.wantUpper, false);
  });

  await t.test('ema_dual_cross already on crossed side shows ALREADY CROSSED (crossed_stale, dialPct=0, bipolar needle past cross) and never WATCHING or PASS', () => {
    assert.strictEqual(isCrossoverEventSignal('ema_dual_cross'), true);
    assert.strictEqual(isCrossoverEventSignal('ema_dual_close'), false);
    assert.strictEqual(isCrossoverEventSignal('ema_dual'), false);

    // 1. Entry LONG: Fast 101.2 > Slow 100.0, fired: false (with explicit status='stale')
    const longEntryModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'HUMAUSDT',
        dir: 'long',
        pct: 3.4,
        close: 102.0,
        signalResult: {
          allFired: false,
          signals: {
            ema_dual_cross: {
              fired: false,
              status: 'stale',
              value: 101.2,
              threshold: 100.0,
              threshold_is_price: true,
              description: "EMA(9) already crossed EMA(21) — doesn't pass until cross resets",
            },
          },
        },
      },
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 2.0,
        entry_side: 'long',
        enabled_signals: ['ema_dual_cross'],
        signal_logic: 'all',
        sl_type: 'pct',
        sl_distance_pct: 1.5,
      },
      closedTrades: [],
    });

    const longCond = longEntryModel.conditions.find(c => c.key === 'ema_dual_cross');
    assert.ok(longCond);
    assert.strictEqual(longCond.alreadyCrossed, true);
    assert.strictEqual(longCond.stateLabel, 'ALREADY CROSSED');
    assert.strictEqual(longCond.tone, 'warning');
    assert.strictEqual(longCond.dialZone, 'crossed_stale');
    assert.strictEqual(longCond.dialStatus, 'Already Crossed');
    assert.strictEqual(longCond.dialPct, 0);
    assert.strictEqual(longCond.proximity, 0);
    assert.strictEqual(longCond.deltaLabel, 'Past cross (no pass)');
    assert.ok(longCond.dialScale && longCond.dialScale.mode === 'bipolar_pct');
    assert.ok(longCond.dialScale.valuePct > 0, 'Bipolar dial needle should stay physically on the crossed right half');
    assert.strictEqual(longCond.dialScale.subText, 'No pass · needs reset');
    assert.strictEqual(longEntryModel.compositeDial.dialZone, 'crossed_stale');
    assert.strictEqual(longEntryModel.overallStatus, 'CROSSED · NEEDS RESET');
    assert.strictEqual(longEntryModel.firedConditionsCount, 0);

    // 2. Entry SHORT WITHOUT explicit status (fallback detection when Fast < Slow and fired=false)
    const shortFallbackModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'BTCUSDT',
        dir: 'short',
        pct: -2.8,
        close: 98.5,
        signalResult: {
          allFired: false,
          signals: {
            ema_dual_cross: {
              fired: false,
              value: 99.1,
              threshold: 100.0,
              threshold_is_price: true,
            },
          },
        },
      },
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 2.0,
        entry_side: 'short',
        enabled_signals: ['ema_dual_cross'],
        signal_logic: 'all',
        sl_type: 'pct',
        sl_distance_pct: 1.5,
      },
      closedTrades: [],
    });
    const shortCond = shortFallbackModel.conditions.find(c => c.key === 'ema_dual_cross');
    assert.strictEqual(shortCond.alreadyCrossed, true);
    assert.strictEqual(shortCond.stateLabel, 'ALREADY CROSSED');
    assert.strictEqual(shortCond.dialZone, 'crossed_stale');
    assert.strictEqual(shortFallbackModel.overallStatus, 'CROSSED · NEEDS RESET');

    // 3. Exit LONG: Fast 98.5 < Slow 100.0, fired: false -> ALREADY CROSSED (not TRIGGERED, not WATCHING, firedConditionsCount=0)
    const exitStaleModel = buildCandidateConditionsModel({
      opp: { symbol: 'ETHUSDT', dir: 'long', pct: 1.0, close: 98.2 },
      activeTrade: {
        symbol: 'ETHUSDT',
        direction: 'LONG',
        entry_price: 100,
        current_price: 98.2,
        current_sl: 95,
        qty: 1,
        initial_risk_usdt: 5,
        pnl: -1.8,
        exit_signals_status: {
          ema_dual_cross: {
            fired: false,
            active: true,
            value: 98.5,
            threshold: 100.0,
            threshold_is_price: true,
          },
        },
      },
      strategyConfig: {
        scan_interval: '5m',
        exit_signals: ['ema_dual_cross'],
        exit_signal_logic: 'any',
      },
    });
    const exitCrossCond = exitStaleModel.conditions[0];
    assert.strictEqual(exitCrossCond.alreadyCrossed, true);
    assert.strictEqual(exitCrossCond.stateLabel, 'ALREADY CROSSED');
    assert.strictEqual(exitCrossCond.dialZone, 'crossed_stale');
    assert.strictEqual(exitCrossCond.dialPct, 0);
    assert.strictEqual(exitStaleModel.firedConditionsCount, 0);
    assert.strictEqual(exitStaleModel.compositeDial.dialZone, 'crossed_stale');

    // 4. Strategy Diagnostics surfaces warning status & narrative headline
    const diag = getStrategyRulesDiagnostics({
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 2.0,
        entry_side: 'long',
        enabled_signals: ['ema_dual_cross'],
        signal_logic: 'all',
        exit_signals: ['ema_dual_cross'],
      },
      focusedOpp: {
        symbol: 'HUMAUSDT',
        dir: 'long',
        pct: 3.4,
        signalResult: {
          allFired: false,
          signals: {
            ema_dual_cross: {
              fired: false,
              status: 'stale',
              value: 101.2,
              threshold: 100.0,
              threshold_is_price: true,
              description: "EMA(9) already crossed EMA(21) — doesn't pass until cross resets",
            },
          },
        },
      },
      activeTrade: {
        symbol: 'ETHUSDT',
        direction: 'LONG',
        exit_signals_status: {
          ema_dual_cross: {
            fired: false,
            value: 98.5,
            threshold: 100.0,
            threshold_is_price: true,
          },
        },
      },
    });
    const entryDiagRule = diag.entryRules.find(r => r.key === 'ema_dual_cross');
    const exitDiagRule = diag.exitRules.find(r => r.key === 'ema_dual_cross');
    assert.ok(entryDiagRule);
    assert.ok(exitDiagRule);
    assert.strictEqual(entryDiagRule.status, 'warning');
    assert.ok(entryDiagRule.reasonText.includes('already crossed'));
    assert.strictEqual(exitDiagRule.status, 'warning');
    assert.ok(exitDiagRule.reasonText.toLowerCase().includes('already crossed'));

    const narrative = buildStrategyNarrative({
      bestOpp: {
        symbol: 'HUMAUSDT',
        dir: 'long',
        pct: 3.4,
        signalResult: {
          signals: {
            ema_dual_cross: {
              fired: false,
              status: 'stale',
              value: 101.2,
              threshold: 100.0,
              description: "EMA(9) already crossed EMA(21) — doesn't pass until cross resets",
            },
          },
        },
      },
      firedCount: 0,
      signalsCount: 1,
      strategyConfig: { signal_logic: 'all' },
      formatTimeAgo: () => '1s ago',
      formatClockTime: () => '12:00:00',
    });
    assert.strictEqual(narrative.tone, 'warning');
    assert.ok(narrative.headline.includes('already crossed'));
  });

  await t.test('NO CANDIDATE with structural SL and exp_rr_seq does not mark Composite Blocked or leak inherited fixed SL/TP', () => {
    const model = buildCandidateConditionsModel({
      opp: { symbol: '---', pct: 0, dir: '---' },
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 0.8,
        enabled_signals: ['supertrend', 'macd_pbc'],
        signal_logic: 'all',
        sl_type: 'streak_extreme',
        sl_distance_pct: 2.7,
        sl_min_pct: 0.2,
        sl_max_pct: 0.6,
        sl_out_of_bounds_action: 'reject',
        tp_mode: 'exp_rr_seq',
        tp_ratio: 0.67,
        live_rr_sequence: [1.5, 3, 5, 8, 12, 18, 25, 35, 45, 50],
        exit_rr_sequence: [0, 1, 2.5, 4.5, 7, 11, 17, 25, 34, 40],
      },
      closedTrades: [],
    });

    assert.strictEqual(model.overallStatus, 'NO CANDIDATE');
    assert.strictEqual(model.slCheck.slRejected, false);
    assert.strictEqual(model.compositeDial.dialZone, 'watching');
    assert.ok(!model.actionSummary.includes('2.70%'), `Action should not leak inherited sl_distance_pct: ${model.actionSummary}`);
    assert.ok(!model.actionSummary.includes('0.67R'), `Action should not leak inherited tp_ratio: ${model.actionSummary}`);
    assert.ok(model.actionSummary.includes('0.20–0.60% SL'), `Expected structural SL range in actionSummary: ${model.actionSummary}`);
    assert.ok(model.actionSummary.includes('1.5–50R ladder'), `Expected dynamic ladder in actionSummary: ${model.actionSummary}`);
  });

  await t.test('Anti-Whipsaw explicitly surfaces disabled (0c/0m), live lock, portfolio lock, and slow-TF lockout risk', () => {
    const hourMs = 60 * 60 * 1000;
    const now = Math.floor(Date.now() / hourMs) * hourMs + 15 * 60 * 1000;

    // 1. Disabled (0c / 0m) returns explicit DISABLED state and never hides status strip
    const disabledModel = buildCandidateConditionsModel({
      opp: { symbol: 'BTCUSDT', dir: 'long', pct: 1.2, close: 90000 },
      strategyConfig: {
        strategy_label: '5m Sniper',
        scan_interval: '5m',
        anti_whipsaw_candle_delay: 0,
        anti_whipsaw_tf_delay_min: 0,
        enabled_signals: ['supertrend'],
      },
      closedTrades: [{ symbol: 'BTCUSDT', strategy_label: '5m Sniper', status: 'CLOSED', exit_ts: now - 60_000 }],
      nowMs: now,
    });
    assert.strictEqual(disabledModel.antiWhipsaw.disabled, true);
    assert.strictEqual(disabledModel.antiWhipsaw.status, 'disabled');
    assert.strictEqual(disabledModel.antiWhipsaw.statusLabel, 'DISABLED');
    assert.ok(disabledModel.antiWhipsaw.summary.includes('Disabled (0c / 0m'));

    // 2. Live lock on focused symbol when closed within 3c of 4h triggers LOCKED + WHIPSAW WAIT + AW Locked composite dial
    const sniperCfg = {
      strategy_label: '5m MTF Trend Continuation (50R)',
      scan_interval: '5m',
      scan_pct_threshold: 0.8,
      enabled_signals: ['supertrend', 'supertrend_2', 'ema_dual', 'macd_pbc'],
      signal_timeframes: { supertrend: '4h', supertrend_2: '1h', ema_dual: '15m', macd_pbc: '5m' },
      anti_whipsaw_candle_delay: 3,
      anti_whipsaw_max_tf: '4h',
      anti_whipsaw_per_strategy: true,
    };
    const lockedModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'ETHUSDT',
        dir: 'long',
        pct: 1.1,
        close: 3000,
        signalResult: {
          allFired: true,
          signals: { supertrend: { fired: true }, supertrend_2: { fired: true }, ema_dual: { fired: true }, macd_pbc: { fired: true } },
        },
      },
      strategyConfig: sniperCfg,
      closedTrades: [{ symbol: 'ETHUSDT', strategy_label: '5m MTF Trend Continuation (50R)', status: 'CLOSED', entry_ts: now - 120_000, exit_ts: now - 60_000 }],
      nowMs: now,
    });
    assert.strictEqual(lockedModel.antiWhipsaw.locked, true);
    assert.strictEqual(lockedModel.antiWhipsaw.statusLabel, 'LOCKED');
    assert.strictEqual(lockedModel.antiWhipsaw.hasSlowLockoutRisk, true);
    assert.strictEqual(lockedModel.antiWhipsaw.maxPotentialLockMs, 12 * 60 * 60 * 1000);
    assert.ok(lockedModel.overallStatus.startsWith('WHIPSAW WAIT ·'), `Expected WHIPSAW WAIT, got ${lockedModel.overallStatus}`);
    assert.strictEqual(lockedModel.compositeDial.dialStatus, 'AW Locked');
    assert.strictEqual(lockedModel.antiWhipsaw.strategyLocks.lockedCount, 1);

    // 3. Capping Max AW TF to 15m or setting explicit 5m removes multi-hour slow lockout risk
    const cappedAw = evaluateAntiWhipsawStatus('ETHUSDT', { ...sniperCfg, anti_whipsaw_max_tf: '15m' }, [], now);
    assert.deepStrictEqual(cappedAw.timeframes, ['5m', '15m']);
    assert.strictEqual(cappedAw.hasSlowLockoutRisk, false);
    const explicitAw = evaluateAntiWhipsawStatus('ETHUSDT', { ...sniperCfg, anti_whipsaw_timeframes: ['5m'] }, [], now);
    assert.deepStrictEqual(explicitAw.timeframes, ['5m']);
    assert.strictEqual(explicitAw.hasSlowLockoutRisk, false);

    // 4. Component renders disabled & locked strips explicitly
    const gaugeSrc = fs.readFileSync(new URL('../components/ui/CandidateConditionsGauge.jsx', import.meta.url), 'utf-8');
    assert.ok(gaugeSrc.includes('data-testid="anti-whipsaw-status-strip"'), 'Condition Widget must render anti-whipsaw status strip');
    assert.ok(!gaugeSrc.includes('model.antiWhipsaw && !model.antiWhipsaw.disabled'), 'Condition Widget must NOT hide Anti-Whipsaw strip when disabled');
    assert.ok(gaugeSrc.includes('data-testid="anti-whipsaw-lock-notice"'), 'Condition Widget must render explicit lock notice when candidate is locked');
  });

  await t.test('Differentiates Live vs Paper modes, isolates closed-trade Anti-Whipsaw locks per mode, and evaluates counterpart guard engagement', () => {
    const hourMs = 60 * 60 * 1000;
    const now = Math.floor(Date.now() / hourMs) * hourMs + 12 * 60 * 1000;

    // 1. Mode resolution helper
    assert.strictEqual(resolveTradingMode({ trading_mode: 'live', paper_mode: false }), 'live');
    assert.strictEqual(resolveTradingMode({ paper_mode: true }), 'paper');
    assert.strictEqual(resolveTradingMode({ trading_mode: 'testnet' }), 'testnet');
    assert.strictEqual(formatTradingModeLabel('live'), 'Live');
    assert.strictEqual(formatTradingModeLabel('paper'), 'Paper');

    // 2. Closed Paper trade does NOT lock Live mode; matching Paper mode DOES lock
    const paperTrade = {
      symbol: 'SOLUSDT',
      strategy_label: 'Sniper 5m',
      status: 'CLOSED',
      trading_mode: 'paper',
      paper_mode: true,
      entry_ts: now - 120_000,
      exit_ts: now - 60_000,
    };
    const liveTrade = {
      symbol: 'BTCUSDT',
      strategy_label: 'Sniper 5m',
      status: 'CLOSED',
      trading_mode: 'live',
      paper_mode: false,
      entry_ts: now - 120_000,
      exit_ts: now - 60_000,
    };

    const baseCfg = {
      strategy_label: 'Sniper 5m',
      scan_interval: '5m',
      anti_whipsaw_candle_delay: 2,
      anti_whipsaw_per_strategy: true,
      enabled_signals: ['ema_dual'],
      signal_timeframes: { ema_dual: '15m' },
    };

    const liveModel = buildCandidateConditionsModel({
      opp: { symbol: 'SOLUSDT', dir: 'long', pct: 1.5, close: 180 },
      strategyConfig: { ...baseCfg, trading_mode: 'live', paper_mode: false },
      closedTrades: [paperTrade],
      nowMs: now,
    });
    assert.strictEqual(liveModel.tradingMode, 'live');
    assert.strictEqual(liveModel.tradingModeLabel, 'Live');
    assert.strictEqual(liveModel.antiWhipsaw.engaged, true);
    assert.strictEqual(liveModel.antiWhipsaw.locked, false);
    assert.strictEqual(liveModel.antiWhipsaw.tradingMode, 'live');

    const paperModel = buildCandidateConditionsModel({
      opp: { symbol: 'SOLUSDT', dir: 'long', pct: 1.5, close: 180 },
      strategyConfig: { ...baseCfg, trading_mode: 'paper', paper_mode: true },
      closedTrades: [paperTrade, liveTrade],
      nowMs: now,
    });
    assert.strictEqual(paperModel.tradingMode, 'paper');
    assert.strictEqual(paperModel.tradingModeLabel, 'Paper');
    assert.strictEqual(paperModel.antiWhipsaw.engaged, true);
    assert.strictEqual(paperModel.antiWhipsaw.locked, true);
    assert.strictEqual(paperModel.antiWhipsaw.strategyLocks.lockedCount, 1);

    // 3. Counterpart engine evaluation (viewing Paper while comparing Live)
    const liveDisabledCounterpart = evaluateCounterpartModeAntiWhipsaw({
      counterpartSnapshot: {
        mode: 'live',
        sessionActive: false,
        initialStatusLoaded: false,
        config: {
          ...baseCfg,
          trading_mode: 'live',
          paper_mode: false,
          anti_whipsaw_candle_delay: 0,
          anti_whipsaw_tf_delay_min: 0,
        },
        sessionTradeHistory: [],
      },
      strategyLabel: 'Sniper 5m',
      symbol: 'SOLUSDT',
      nowMs: now,
    });
    assert.strictEqual(liveDisabledCounterpart.mode, 'live');
    assert.strictEqual(liveDisabledCounterpart.modeLabel, 'Live');
    assert.strictEqual(liveDisabledCounterpart.configured, true);
    assert.strictEqual(liveDisabledCounterpart.disabled, true);
    assert.strictEqual(liveDisabledCounterpart.engaged, false);
    assert.strictEqual(liveDisabledCounterpart.statusText, 'Disabled (0c / 0m)');

    const liveLockedCounterpart = evaluateCounterpartModeAntiWhipsaw({
      counterpartSnapshot: {
        mode: 'live',
        sessionActive: true,
        initialStatusLoaded: true,
        config: { ...baseCfg, trading_mode: 'live', paper_mode: false },
        sessionTradeHistory: [liveTrade],
      },
      strategyLabel: 'Sniper 5m',
      symbol: 'BTCUSDT',
      nowMs: now,
    });
    assert.strictEqual(liveLockedCounterpart.engaged, true);
    assert.strictEqual(liveLockedCounterpart.locked, true);
    assert.strictEqual(liveLockedCounterpart.symbolLocked, true);
    assert.ok(liveLockedCounterpart.statusText.startsWith('Engaged · Locked BTC'));

    const missingVariantCounterpart = evaluateCounterpartModeAntiWhipsaw({
      counterpartSnapshot: {
        mode: 'live',
        sessionActive: true,
        initialStatusLoaded: true,
        config: { ...baseCfg, strategy_label: 'Other Base', strategy_variants: [] },
      },
      strategyLabel: 'Sniper 5m',
      symbol: 'SOLUSDT',
      nowMs: now,
    });
    assert.strictEqual(missingVariantCounterpart.configured, false);
    assert.strictEqual(missingVariantCounterpart.statusText, 'Not in mode');

    const unsyncedCounterpart = evaluateCounterpartModeAntiWhipsaw({
      counterpartSnapshot: null,
      strategyLabel: 'Sniper 5m',
      symbol: 'SOLUSDT',
      nowMs: now,
    });
    assert.strictEqual(unsyncedCounterpart.configured, false);
    assert.strictEqual(unsyncedCounterpart.statusText, 'Not synced');

    // 4. Component & StrategyDetailView wiring checks
    const gaugeSrc = fs.readFileSync(new URL('../components/ui/CandidateConditionsGauge.jsx', import.meta.url), 'utf-8');
    assert.ok(gaugeSrc.includes('data-testid="condition-widget-mode"'), 'Condition Widget must render explicit Live/Paper mode badge in header');
    assert.ok(gaugeSrc.includes('data-testid="anti-whipsaw-mode-matrix"'), 'Condition Widget must render Live vs Paper Anti-Whipsaw engagement comparison');
    assert.ok(gaugeSrc.includes('ENGAGED ·') && gaugeSrc.includes('DISABLED'), 'Condition Widget must distinguish ENGAGED vs DISABLED states');

    const detailSrc = fs.readFileSync(new URL('../views/StrategyDetailView.jsx', import.meta.url), 'utf-8');
    assert.ok(detailSrc.includes('tradingMode={activeTradingMode}'), 'StrategyDetailView must pass activeTradingMode to CandidateConditionsGauge');
    assert.ok(detailSrc.includes('counterpartAntiWhipsaw={counterpartAntiWhipsaw}'), 'StrategyDetailView must pass counterpartAntiWhipsaw to CandidateConditionsGauge');
  });

  await t.test('ema_close warmup never formats candle threshold as a dollar price and SL Check shows WARMING when sl_lookback_ready is false', () => {
    const warmingClose = buildCloseConfirmationModel({
      sigKey: 'ema_close',
      signalDetail: {
        fired: false,
        value: 0,
        threshold: 28,
        unit: 'candles',
        insufficientData: true,
        timeframe: '5m',
        candleCount: 0,
        requiredCandles: 28,
      },
      timeframe: '5m',
      isLong: true,
    });
    assert.strictEqual(warmingClose.isWarming, true);
    assert.strictEqual(warmingClose.state, 'warming');
    assert.strictEqual(warmingClose.stateLabel, 'WARMING');
    assert.strictEqual(warmingClose.closedVal, null);
    assert.strictEqual(warmingClose.closedTarget, null);
    assert.strictEqual(warmingClose.closedTargetText, '---');
    assert.strictEqual(warmingClose.liveTargetText, '---');
    assert.strictEqual(warmingClose.warmupCandles, 0);
    assert.strictEqual(warmingClose.warmupRequired, 28);

    const model = buildCandidateConditionsModel({
      opp: {
        symbol: 'DELLUSDT',
        dir: 'long',
        pct: -0.63,
        close: 380.13,
        sl_dist_pct: 0.93,
        sl_max_pct: 1.2,
        sl_min_pct: 0.3,
        sl_lookback_ready: false,
        sl_candle_count: 0,
        sl_required_candles: 4,
        signalResult: {
          allFired: false,
          signals: {
            ema_close: {
              fired: false,
              value: 0,
              threshold: 28,
              unit: 'candles',
              insufficientData: true,
              timeframe: '5m',
              candleCount: 0,
              requiredCandles: 28,
            },
          },
        },
      },
      strategyConfig: {
        scan_interval: '1h',
        scan_pct_threshold: 0,
        entry_side: 'both',
        enabled_signals: ['ema_close'],
        signal_timeframes: { ema_close: '5m' },
        sl_type: 'lookback_low/high',
        sl_lookback_period: 3,
        sl_lookback_timeframe: '5m',
        sl_max_pct: 1.2,
        sl_min_pct: 0.3,
        sl_out_of_bounds_action: 'reject',
      },
      closedTrades: [],
    });

    const slGate = model.conditions.find((c) => c.key === '__sl_check__');
    assert.ok(slGate);
    assert.strictEqual(slGate.stateLabel, 'WARMING');
    assert.strictEqual(slGate.liveText, '---');
    assert.strictEqual(slGate.dialStatus, 'SL Warming');
    assert.ok(slGate.deltaValueText.includes('0/4'));

    const emaCond = model.conditions.find((c) => c.key === 'ema_close');
    assert.ok(emaCond);
    assert.strictEqual(emaCond.closeConfirm.state, 'warming');
    assert.strictEqual(emaCond.closeConfirm.closedTargetText, '---');
  });

  await t.test('Action summary displays exact configured fixed tp_ratio (e.g. 0.67R) and prioritizes Dynamic R:R ladder over stale opp.prospect_rr', () => {
    const fixedModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'ZEREBROUSDT',
        dir: 'long',
        pct: 0.81,
        close: 0.025108,
        sl_dist_pct: 2.7,
        prospect_rr: 0.25, // stale/buggy value should not override explicit strategyConfig.tp_ratio
        signalResult: { allFired: true, signals: { momentum_pct: { fired: true, value: 0.63, threshold: 0 } } },
      },
      strategyConfig: {
        scan_interval: '1h',
        scan_pct_threshold: 0,
        entry_side: 'long',
        enabled_signals: ['momentum_pct'],
        sl_type: 'pct',
        sl_distance_pct: 2.7,
        tp_mode: 'fixed',
        tp_ratio: 0.67,
      },
      closedTrades: [],
    });
    assert.ok(fixedModel.actionSummary.includes('2.70% SL (Fixed)'), `Expected fixed SL in actionSummary: ${fixedModel.actionSummary}`);
    assert.ok(fixedModel.actionSummary.includes('0.67R target'), `Expected 0.67R target (not 0.25R) in actionSummary: ${fixedModel.actionSummary}`);

    const ladderModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'SOLUSDT',
        dir: 'long',
        pct: 1.4,
        close: 180,
        sl_dist_pct: 1.5,
        prospect_rr: 0.45,
        signalResult: { allFired: true, signals: { momentum_pct: { fired: true, value: 1.4, threshold: 0 } } },
      },
      strategyConfig: {
        scan_interval: '1h',
        scan_pct_threshold: 0,
        entry_side: 'long',
        enabled_signals: ['momentum_pct'],
        sl_type: 'lookback_low/high',
        sl_min_pct: 0.24,
        sl_max_pct: 8.0,
        tp_mode: 'exp_rr_seq',
        tp_ratio: 0.67,
        live_rr_sequence: [1.2, 2, 3, 5],
        exit_rr_sequence: [0, 1, 2, 3],
      },
      closedTrades: [],
    });
    assert.ok(ladderModel.actionSummary.includes('1.2–5R ladder'), `Expected Dynamic R:R ladder even with live opp.prospect_rr: ${ladderModel.actionSummary}`);
    assert.ok(!ladderModel.actionSummary.includes('0.45R') && !ladderModel.actionSummary.includes('0.67R'));
  });

  await t.test('Engulfing Max Expansion Cap is modeled in waiting_streak, within-cap, and OVER CAP blocked states', () => {
    // 1. Waiting streak still surfaces configured max expansion cap from strategyConfig
    const waitingModel = buildEngulfingPatternModel({
      sigKey: 'engulfing',
      signalDetail: {
        fired: false,
        engulfing_pattern: {
          state: 'waiting_streak',
          streak_found: 1,
          streak_required: 2,
          direction: 'bullish',
        },
      },
      strategyConfig: {
        engulfing_max_expansion_pct: 1.5,
        engulfing_streak: 2,
      },
      isLong: true,
    });
    assert.ok(waitingModel);
    assert.strictEqual(waitingModel.hasMaxCap, true);
    assert.strictEqual(waitingModel.maxExpansionPct, 1.5);
    assert.strictEqual(waitingModel.overCap, false);

    // 2. Over cap marks model overCap=true, state='over_cap', and overallStatus='OVER EXPANSION CAP'
    const overCapCandidate = buildCandidateConditionsModel({
      opp: {
        symbol: 'ETHUSDT',
        dir: 'long',
        pct: 2.2,
        close: 3063,
        signalResult: {
          allFired: false,
          signals: {
            engulfing: {
              fired: false,
              rejected: true,
              status: 'blocked',
              value: 3063,
              threshold: 3000,
              threshold_is_price: true,
              expansion_pct: 2.1,
              max_expansion_pct: 1.5,
              engulfing_pattern: {
                state: 'over_cap',
                streak_found: 2,
                streak_required: 2,
                direction: 'bullish',
                expansion_pct: 2.1,
                max_expansion_pct: 1.5,
                over_cap: true,
                volume_passed: true,
                expansion_cap: 3045,
              },
            },
          },
        },
      },
      strategyConfig: {
        scan_interval: '15m',
        scan_pct_threshold: 0.5,
        entry_side: 'long',
        enabled_signals: ['engulfing'],
        engulfing_max_expansion_pct: 1.5,
      },
      closedTrades: [],
    });

    assert.strictEqual(overCapCandidate.overallStatus, 'OVER EXPANSION CAP');
    const engCond = overCapCandidate.conditions.find((c) => c.key === 'engulfing');
    assert.ok(engCond);
    assert.strictEqual(engCond.stateLabel, 'OVER CAP');
    assert.strictEqual(engCond.dialZone, 'blocked');
    assert.strictEqual(engCond.engulfingPattern.overCap, true);
    assert.strictEqual(engCond.engulfingPattern.capUsedPct, 140);
    assert.strictEqual(engCond.engulfingPattern.volumePassed, true);
  });

  await t.test('Knife Catch dual gate, MACD Div/Conv, Supertrend wait-close/stale, Trigger Candle exit, and In-Position runway markers are modeled accurately', () => {
    // Knife Catch: ROC passed, Wick still below threshold -> caps dial below 100%
    const kcModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'DOGEUSDT',
        dir: 'long',
        pct: -4.2,
        close: 0.145,
        signalResult: {
          allFired: false,
          signals: {
            knife_catch: {
              fired: false,
              value: 3.8,
              threshold: 3.0,
              wick_pct: 0.18,
              wick_threshold: 0.35,
              roc_passed: true,
              wick_passed: false,
              lookback: 5,
            },
          },
        },
      },
      strategyConfig: {
        scan_interval: '5m',
        scan_pct_threshold: 0,
        entry_side: 'long',
        enabled_signals: ['knife_catch'],
      },
    });
    const kcCond = kcModel.conditions.find((c) => c.key === 'knife_catch');
    assert.ok(kcCond && kcCond.knifeCatch);
    assert.strictEqual(kcCond.knifeCatch.rocPassed, true);
    assert.strictEqual(kcCond.knifeCatch.wickPassed, false);
    assert.ok(kcCond.dialPct < 100, `Expected Knife Catch dialPct < 100 when Wick gate fails, got ${kcCond.dialPct}`);

    // MACD Divergence / Convergence standalone model
    const divModel = buildMacdDivConvModel({
      sigKey: 'macd_divergence',
      signalDetail: {
        fired: false,
        value: 72,
        threshold: 85,
        macd_pattern: {
          type: 'regular',
          direction: 'LONG',
          score: 72,
          barsAgo: 2,
        },
      },
      isLong: true,
    });
    assert.ok(divModel);
    assert.strictEqual(divModel.type, 'regular');
    assert.strictEqual(divModel.typeLabel, 'Regular Div');
    assert.strictEqual(divModel.barsAgo, 2);
    assert.strictEqual(divModel.sideMatched, true);

    const backendDivModel = buildMacdDivConvModel({
      sigKey: 'macd_divergence',
      signalDetail: {
        fired: false,
        value: 60,
        threshold: 65,
        macd_pattern: {
          pattern: 'bullish_hidden',
          category: 'hidden',
          direction: 'LONG',
          score: 60,
          barsAgo: 5,
        },
      },
      isLong: true,
    });
    assert.ok(backendDivModel);
    assert.strictEqual(backendDivModel.type, 'hidden');
    assert.strictEqual(backendDivModel.typeLabel, 'Hidden Div');
    assert.strictEqual(backendDivModel.barsAgo, 5);
    assert.strictEqual(backendDivModel.hasPattern, true);

    // Supertrend waitClose vs staleCross
    const stWait = buildSupertrendModel({
      sigKey: 'supertrend',
      signalDetail: {
        fired: false,
        supertrend_meta: {
          mode: 'trend',
          period: 10,
          multiplier: 3,
          direction: 'up',
          closed_aligned: false,
          live_aligned: true,
          stale_cross: false,
        },
      },
      timeframe: '15m',
      isLong: true,
    });
    assert.ok(stWait);
    assert.strictEqual(stWait.waitClose, true);
    assert.strictEqual(stWait.staleCross, false);

    // Trigger Candle Exit metadata
    const tcModel = buildTriggerCandleModel({
      sigKey: 'trigger_candle_exit',
      signalDetail: {
        fired: false,
        value: 101.2,
        threshold: 99.5,
        threshold_is_price: true,
        details: {
          n: 1,
          eval_mode: 'close',
          boundary_price: 99.5,
        },
      },
      strategyConfig: {
        trigger_candle_exit_buffer_pct: 0.15,
        exit_signal_actions: { trigger_candle_exit: 'lock_sl' },
      },
      isLong: true,
    });
    assert.ok(tcModel);
    assert.strictEqual(tcModel.action, 'lock_sl');
    assert.strictEqual(tcModel.n, 1);
    assert.strictEqual(tcModel.boundarySide, 'Low');

    // In-Position runway exposes Dynamic R:R ratchetRungs and trailingActivationPct
    const inPosModel = buildCandidateConditionsModel({
      opp: { symbol: 'SOLUSDT', dir: 'long', pct: 3.1, close: 112 },
      activeTrade: {
        symbol: 'SOLUSDT',
        direction: 'LONG',
        entry_price: 100,
        current_price: 112,
        initial_sl: 95,
        current_sl: 95,
        tp_price: 125,
        qty: 2,
        initial_risk_usdt: 10,
        pnl: 24,
      },
      strategyConfig: {
        tp_mode: 'exp_rr_seq',
        live_rr_sequence: [1.5, 3, 5],
        exit_rr_sequence: [0, 1.5, 3],
        trailing_stop_enabled: true,
        trailing_activation_rr: 2.0,
        exit_signals: ['supertrend'],
      },
    });
    assert.ok(inPosModel.positionMeta?.positionRunway);
    assert.ok(Array.isArray(inPosModel.positionMeta.positionRunway.ratchetRungs));
    assert.ok(inPosModel.positionMeta.positionRunway.ratchetRungs.length >= 2);
    assert.ok(Number.isFinite(inPosModel.positionMeta.positionRunway.trailingActivationPct));

    // Component wiring & performance regression assertions
    const gaugeSrc = fs.readFileSync(new URL('../components/ui/CandidateConditionsGauge.jsx', import.meta.url), 'utf-8');
    assert.ok(gaugeSrc.includes('data-testid="engulfing-expansion-cap"'), 'EngulfingPatternStrip must render max expansion cap meter');
    assert.ok(gaugeSrc.includes('data-testid="macd-subgates-grid"'), 'MacdFilterStrip must render MACD PBC/Impulse sub-gates');
    assert.ok(gaugeSrc.includes('data-testid="macd-divconv-strip"'), 'CandidateConditionsGauge must render MacdDivConvStrip');
    assert.ok(gaugeSrc.includes('data-testid="knife-catch-strip"'), 'CandidateConditionsGauge must render KnifeCatchStrip');
    assert.ok(gaugeSrc.includes('data-testid="supertrend-status-strip"'), 'CandidateConditionsGauge must render SupertrendStatusStrip');
    assert.ok(gaugeSrc.includes('data-testid="trigger-candle-strip"'), 'CandidateConditionsGauge must render TriggerCandleStrip');
    assert.ok(gaugeSrc.includes('data-testid="runway-ratchet-marker"'), 'PositionRunwayBar must render ratchet rung markers');
    assert.ok(!gaugeSrc.includes('key={`${idx}-${n}`}'), 'MacdFilterStrip must use stable key={idx} instead of float-value keys');
    assert.ok(gaugeSrc.includes('requestAnimationFrame'), 'HtfBreakoutLadder ResizeObserver must throttle with rAF');

    // Micro-value histogram precision + LONG negative-threshold sign (macd_pbc) + ±0% momentum_pct magnitude
    const notUsdtModel = buildCandidateConditionsModel({
      opp: {
        symbol: 'NOTUSDT',
        dir: 'long',
        pct: -2.18,
        close: 0.0003227,
        signalResult: {
          allFired: false,
          signals: {
            momentum_pct: { fired: true, value: -0.22, threshold: 0, unit: '%' },
            macd_pbc: { fired: true, value: -0.000006, threshold: -0.0000062, unit: 'histogram' },
          },
        },
      },
      strategyConfig: {
        scan_interval: '1h',
        scan_pct_threshold: 0,
        entry_side: 'long',
        enabled_signals: ['momentum_pct', 'macd_pbc'],
        sl_type: 'pct',
        sl_distance_pct: 2.7,
      },
    });
    const momItem = notUsdtModel.conditions.find((c) => c.key === 'momentum_pct');
    const pbcItem = notUsdtModel.conditions.find((c) => c.key === 'macd_pbc');
    assert.ok(momItem && pbcItem);
    assert.strictEqual(momItem.stateLabel, 'PASS');
    assert.ok(momItem.meterReadout.includes('past'), `Expected positive past readout for ±0% momentum_pct, got: ${momItem.meterReadout}`);
    assert.strictEqual(pbcItem.stateLabel, 'PASS');
    assert.ok(pbcItem.liveText.includes('-0.000006'), `Expected 6-decimal precision in liveText, got: ${pbcItem.liveText}`);
    assert.ok(pbcItem.meterReadout.includes('past'), `Expected positive past readout when LONG currHist > prevHist < 0, got: ${pbcItem.meterReadout}`);

    // Snapshot hydration & metadata-only fallback regression checks
    const detailSrc = fs.readFileSync(new URL('../views/StrategyDetailView.jsx', import.meta.url), 'utf-8');
    assert.ok(detailSrc.includes('sessionAPI.getTrade('), 'StrategyDetailView must fetch full entry_signal_snapshot on demand for closed Snaps');
    assert.ok(detailSrc.includes('isSnapshotLoading'), 'StrategyDetailView must propagate loading flag while snapshot hydrates');
    assert.ok(
      gaugeSrc.includes('effectiveOpp?.isEntrySnapshot && effectiveOpp?.isSnapshotLoading') &&
      !gaugeSrc.includes('effectiveOpp?.isEntrySnapshot && effectiveOpp?.isMetadataOnlySnapshot && model.conditions.length === 0'),
      'CandidateConditionsGauge must render metadata fallback when entry telemetry is absent regardless of enabled_signals count'
    );
  });

  await t.test('normal engulfing without opposing dir works across schema, sanitizer, condition models, chart zones, and diagnostics', () => {
    const constantsSrc = fs.readFileSync(new URL('../components/config/configConstants.js', import.meta.url), 'utf-8');
    const clientSrc = fs.readFileSync(new URL('../api/client.js', import.meta.url), 'utf-8');
    const modalSrc = fs.readFileSync(new URL('../components/ConfigModal.jsx', import.meta.url), 'utf-8');
    const tradeDetailSrc = fs.readFileSync(new URL('../components/trade/TradeDetailContent.jsx', import.meta.url), 'utf-8');

    assert.ok(constantsSrc.includes("addParam('engulfing_require_opposite', 'boolean', true"), 'configConstants must register engulfing_require_opposite schema field');
    assert.ok(constantsSrc.includes("addParam('macd_impulse_first_candle_engulf_any', 'boolean', false"), 'configConstants must register macd_impulse_first_candle_engulf_any schema field');
    assert.ok(clientSrc.includes("'engulfing_require_opposite'"), 'client allowlist must permit engulfing_require_opposite');
    assert.ok(modalSrc.includes("'engulfing_require_opposite'"), 'ConfigModal must sync engulfing_require_opposite');
    assert.ok(tradeDetailSrc.includes("key: 'engulfing_require_opposite'") && tradeDetailSrc.includes("key: 'macd_impulse_first_candle_engulf_any'"));

    const configSample = {
      enabled_signals: ['engulfing', 'macd_impulse'],
      engulfing_require_opposite: false,
      signal_params: {
        engulfing_require_opposite: false,
        macd_impulse_second_candle_engulf: 'body',
        macd_impulse_first_candle_engulf_any: true,
      },
    };

    const engModel = buildEngulfingPatternModel({
      sigKey: 'engulfing',
      signalDetail: { fired: true, engulfing_pattern: { direction: 'bullish', mode: 'range', require_opposite: false, streak_required: 1, streak_found: 1 } },
      strategyConfig: configSample,
      isLong: true,
    });
    assert.strictEqual(engModel.requireOpposite, false);

    const macdModel = buildMacdFilterModel({
      sigKey: 'macd_impulse',
      signalDetail: {
        fired: true,
        macd_filter: {
          enabled: true,
          mode: 'macd_impulse',
          histogram: 0.005,
          bar_count: 1,
          max_entry_candle: 2,
          second_candle_engulf: 'body',
          second_candle_engulf_passed: true,
          first_candle_engulf_any: true,
          first_candle_engulf_passed: true,
          second_candle_engulf_ref: { ref_source: 'c0_any', side: 'LONG', target_low: 100, target_high: 102, live_close: 103 },
        },
      },
      strategyConfig: configSample,
      isLong: true,
    });
    assert.strictEqual(macdModel.firstCandleEngulfAny, true);
    assert.strictEqual(macdModel.secondCandleEngulfRef?.ref_source, 'c0_any');

    const specs = extractStrategyIndicatorSpecs(configSample);
    const macdEngOverlay = specs.overlays.find((o) => o.type === 'macd_second_engulf');
    assert.ok(macdEngOverlay && macdEngOverlay.allowFirstAny === true);
    assert.ok(macdEngOverlay.label.includes('+1st Any'));

    const diag = getStrategyRulesDiagnostics({ strategyConfig: configSample });
    const diagText = JSON.stringify(diag);
    assert.ok(diagText.includes('Any-Dir'), 'Diagnostics should indicate Any-Dir for engulfing without opposing dir');
    assert.ok(diagText.includes('(+1st Any)'), 'Diagnostics should indicate (+1st Any) for macd_impulse 1st-candle any-dir engulfing');

    const closes = [];
    for (let i = 0; i < 40; i++) closes.push(100);
    for (let i = 0; i < 15; i++) closes.push(100 - i * 1.1);
    for (let i = 0; i < 8; i++) closes.push(closes[closes.length - 1] + 2.8);
    const candles = closes.map((c, idx) => ({
      time: 1700000000000 + idx * 60000,
      open: c - 0.5,
      high: c + 0.3,
      low: c - 0.7,
      close: c,
      volume: 100,
    }));
    const zonesStrict = computeMacdSecondEngulfZones(candles, { mode: 'body', allowFirstOpposite: true, allowFirstAny: false });
    const zonesAny = computeMacdSecondEngulfZones(candles, { mode: 'body', allowFirstOpposite: false, allowFirstAny: true });
    assert.ok(zonesStrict && zonesAny);
  });

  await t.test('MACD histogram uses 4-shade momentum coloring and explicit MACD PBC phase color-coding', () => {
    // 1. Regular momentum bars use 4 shades (bright vs faded green & red)
    const bullExp = getMacdHistogramBarStyle(0.5, 0.2, null);
    const bullFade = getMacdHistogramBarStyle(0.2, 0.5, null);
    const bearExp = getMacdHistogramBarStyle(-0.5, -0.2, null);
    const bearFade = getMacdHistogramBarStyle(-0.2, -0.5, null);
    assert.strictEqual(bullExp.isExpanding, true);
    assert.strictEqual(bullFade.isExpanding, false);
    assert.strictEqual(bearExp.isExpanding, true);
    assert.strictEqual(bearFade.isExpanding, false);
    assert.notStrictEqual(bullExp.fill, bullFade.fill);
    assert.notStrictEqual(bearExp.fill, bearFade.fill);
    assert.strictEqual(bullExp.cap, null);
    assert.strictEqual(bullExp.tag, null);

    // 2. MACD PBC phase color-coding overrides with distinct cyan/orange/blue/purple colors
    const pbcLong = getMacdHistogramBarStyle(0.4, 0.1, { phase: 'entry', side: 'LONG', continuationCount: 1 });
    const pbcShort = getMacdHistogramBarStyle(-0.4, -0.1, { phase: 'entry', side: 'SHORT', continuationCount: 2 });
    const pbcPb = getMacdHistogramBarStyle(0.1, 0.4, { phase: 'pullback', side: 'LONG', continuationCount: 0 });
    const pbcLate = getMacdHistogramBarStyle(0.8, 0.6, { phase: 'late', side: 'LONG', continuationCount: 3 });
    const pbcOffTrend = getMacdHistogramBarStyle(0.5, 0.2, { phase: 'off_trend', side: null, continuationCount: 0 });
    assert.strictEqual(pbcLong.tag, 'PBC LONG #1');
    assert.ok(pbcLong.cap, 'LONG PBC entry bar should include bright tip cap');
    assert.strictEqual(pbcShort.tag, 'PBC SHORT #2');
    assert.ok(pbcShort.cap, 'SHORT PBC entry bar should include bright tip cap');
    assert.notStrictEqual(pbcLong.fill, pbcShort.fill);
    assert.strictEqual(pbcPb.tag, 'PBC PB (L)');
    assert.strictEqual(pbcLate.tag, 'PBC LATE #3');
    assert.strictEqual(pbcOffTrend.fill, bullExp.fill, 'Off-trend bars fall back to momentum shades');

    // 3. computeMacdPbcStates tracks pullback -> entry (1..maxCont) -> late (>maxCont) and entrySide filtering
    const candles = Array.from({ length: 12 }, (_, idx) => ({
      time: 1700000000000 + idx * 60000,
      open: 100 + idx,
      high: 102 + idx,
      low: 99 + idx,
      close: 101 + idx, // steadily rising => above EMA(3)
      volume: 100,
    }));
    const histogram = [null, null, 0.5, 0.7, 0.4, 0.2, 0.35, 0.55, 0.75, 0.9, 0.6, 0.8];
    const states = computeMacdPbcStates(candles, histogram, {
      trendEma: 3,
      lookback: 5,
      maxContinuation: 2,
      entrySide: 'BOTH',
    });
    assert.strictEqual(states[4]?.phase, 'pullback');
    assert.strictEqual(states[5]?.phase, 'pullback');
    assert.strictEqual(states[6]?.phase, 'entry');
    assert.strictEqual(states[6]?.side, 'LONG');
    assert.strictEqual(states[6]?.continuationCount, 1);
    assert.strictEqual(states[7]?.phase, 'entry');
    assert.strictEqual(states[7]?.continuationCount, 2);
    assert.strictEqual(states[8]?.phase, 'late');
    assert.strictEqual(states[8]?.continuationCount, 3);
    assert.strictEqual(states[10]?.phase, 'pullback');
    assert.strictEqual(states[11]?.phase, 'entry');
    assert.strictEqual(states[11]?.continuationCount, 1);

    const shortOnlyStates = computeMacdPbcStates(candles, histogram, {
      trendEma: 3,
      lookback: 5,
      maxContinuation: 2,
      entrySide: 'SHORT',
    });
    assert.strictEqual(shortOnlyStates[6]?.phase, 'off_trend');

    // 4. extractStrategyIndicatorSpecs & computeCandlestickIndicators wire pbc spec only when macd_pbc is configured
    const pbcCfg = {
      enabled_signals: ['macd_pbc'],
      entry_side: 'LONG',
      signal_params: { macd_pbc_trend_ema: 20, macd_pbc_lookback: 8, macd_pbc_max_continuation: 2 },
    };
    const pbcSpecs = extractStrategyIndicatorSpecs(pbcCfg);
    assert.deepStrictEqual(pbcSpecs.oscillator?.pbc, {
      trendEma: 20,
      lookback: 8,
      maxContinuation: 2,
      entrySide: 'LONG',
    });
    const impSpecs = extractStrategyIndicatorSpecs({ enabled_signals: ['macd_impulse'] });
    assert.strictEqual(impSpecs.oscillator?.pbc, undefined);

    const longCandles = Array.from({ length: 60 }, (_, idx) => ({
      time: 1700000000000 + idx * 60000,
      open: 100 + Math.sin(idx / 4) * 3 + idx * 0.2,
      high: 101 + Math.sin(idx / 4) * 3 + idx * 0.2,
      low: 99 + Math.sin(idx / 4) * 3 + idx * 0.2,
      close: 100.5 + Math.sin(idx / 4) * 3 + idx * 0.2,
      volume: 100,
    }));
    const computed = computeCandlestickIndicators(longCandles, pbcCfg);
    assert.ok(Array.isArray(computed.oscillator?.pbcStates));
    assert.strictEqual(computed.oscillator.pbcStates.length, longCandles.length);
  });
});
