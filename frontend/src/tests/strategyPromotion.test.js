import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PAST_WEEK_WINDOW_DAYS,
  roundRiskPct,
  computeScaledRiskPlan,
  computeDoubledRiskPlan,
  computeHalvedRiskPlan,
  summarizePromotionChanges,
  evaluatePromotionSustainability,
  sortPromotionStrategies,
  resolveStrategyTargetConfig,
  aggregatePastWeekStrategies,
  applyDoubledRiskToConfig,
  applyHalvedRiskToConfig,
  buildActiveConfigPromotionUpdate,
  buildPromotedPresetPayload,
} from '../utils/strategyPromotion.js';
import { computeSlAdjustmentPlan } from '../utils/slSensitivity.js';
import { buildPromotionEventPayload } from '../utils/promotionTimeline.js';
import { CONFIG_LIMITS } from '../constants/configLimits.js';
import { readFileOrModuleTree } from './_readModuleTree.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_SRC_DIR = path.resolve(__dirname, '..');

describe('Past 7 Days Strategy Promotion (2x Risk)', () => {
  test('computeDoubledRiskPlan doubles risk per trade and max strategy risk within bounds', () => {
    const plan = computeDoubledRiskPlan({
      risk_pct_per_trade: 1.0,
      max_total_risk_pct: 5.0,
    });
    assert.equal(plan.currentRiskPerTrade, 1);
    assert.equal(plan.currentMaxTotalRisk, 5);
    assert.equal(plan.nextRiskPerTrade, 2);
    assert.equal(plan.nextMaxTotalRisk, 10);
    assert.equal(plan.canPromote, true);
    assert.equal(plan.isAtMaxCap, false);
    assert.equal(plan.riskClampedByCap, false);
    assert.equal(plan.maxRiskClampedByCap, false);
    assert.equal(plan.hardCapWarning, false);
    assert.equal(plan.currentConcurrentSlots, 5);
    assert.equal(plan.nextConcurrentSlots, 5);
  });

  test('computeDoubledRiskPlan handles fractional precision, 100% cap clamping, and hardCapWarning', () => {
    const fractional = computeDoubledRiskPlan({
      risk_pct_per_trade: 0.33,
      max_total_risk_pct: 1.65,
    });
    assert.equal(roundRiskPct(fractional.nextRiskPerTrade), 0.66);
    assert.equal(roundRiskPct(fractional.nextMaxTotalRisk), 3.3);

    const capped = computeDoubledRiskPlan({
      risk_pct_per_trade: 60,
      max_total_risk_pct: 80,
      risk_hardening_enabled: true,
      max_single_trade_risk_pct: 20,
    });
    assert.equal(capped.nextMaxTotalRisk, 100);
    assert.equal(capped.nextRiskPerTrade, 100);
    assert.equal(capped.maxRiskClampedByCap, true);
    assert.equal(capped.riskClampedByCap, true);
    assert.equal(capped.canPromote, true);
    assert.equal(capped.hardCapWarning, true);
    assert.ok(capped.nextRiskPerTrade <= capped.nextMaxTotalRisk);

    const atCap = computeDoubledRiskPlan({
      risk_pct_per_trade: 100,
      max_total_risk_pct: 100,
    });
    assert.equal(atCap.canPromote, false);
    assert.equal(atCap.isAtMaxCap, true);
    assert.equal(atCap.nextRiskPerTrade, 100);
    assert.equal(atCap.nextMaxTotalRisk, 100);
  });

  test('aggregatePastWeekStrategies filters 7D rolling window, trading mode, and invalid statuses cleanly', () => {
    const now = Date.UTC(2026, 10, 25, 12, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;

    const trades = [
      // Included Paper Alpha (within 7D)
      {
        id: 't1',
        strategy_label: 'Alpha Scalp',
        trading_mode: 'paper',
        status: 'CLOSED',
        pnl: 120,
        exit_rr: 2.0,
        exit_ts_ms: now - 1 * dayMs,
      },
      {
        id: 't2',
        strategy_label: 'Alpha Scalp',
        trading_mode: 'paper',
        status: 'CLOSED',
        pnl: -40,
        exit_rr: -1.0,
        exit_ts_ms: now - 3 * dayMs,
      },
      // Excluded: older than 7 days
      {
        id: 't3',
        strategy_label: 'Alpha Scalp',
        trading_mode: 'paper',
        status: 'CLOSED',
        pnl: 999,
        exit_ts_ms: now - (PAST_WEEK_WINDOW_DAYS + 0.5) * dayMs,
      },
      // Excluded: wrong status / reconciliation / wrong mode
      {
        id: 't4',
        strategy_label: 'Alpha Scalp',
        trading_mode: 'paper',
        status: 'OPEN',
        pnl: 500,
        exit_ts_ms: now - 1000,
      },
      {
        id: 't5',
        strategy_label: 'Alpha Scalp',
        trading_mode: 'paper',
        status: 'ENTRY_FAILED',
        pnl: -200,
        exit_ts_ms: now - 1000,
      },
      {
        id: 't6',
        strategy_label: 'Alpha Scalp',
        trading_mode: 'paper',
        status: 'CLOSED',
        is_reconciliation: true,
        pnl: 500,
        exit_ts_ms: now - 1000,
      },
      {
        id: 't7',
        strategy_label: 'Live Runner',
        trading_mode: 'live',
        status: 'CLOSED',
        pnl: 300,
        exit_ts_ms: now - 2 * dayMs,
      },
      // Included Paper Beta (negative 7D PnL, variant inheriting base risk)
      {
        id: 't8',
        strategy_label: 'Beta Variant',
        trading_mode: 'paper',
        status: 'CLOSED',
        pnl: -25,
        exit_rr: -0.5,
        exit_ts_ms: now - 2 * dayMs,
      },
    ];

    const activeConfig = {
      strategy_label: 'Alpha Scalp',
      trading_mode: 'paper',
      paper_mode: true,
      risk_pct_per_trade: 1.5,
      max_total_risk_pct: 6.0,
      sl_type: 'supertrend',
      tp_mode: 'exp_rr_seq',
      live_rr_sequence: [1, 2, 4],
      strategy_variants: [
        {
          strategy_label: 'Beta Variant',
          // Inherits risk_pct_per_trade and max_total_risk_pct from activeConfig base!
          sl_type: 'lookback_low/high',
        },
      ],
    };

    const result = aggregatePastWeekStrategies({
      trades,
      sessions: [],
      activeConfig,
      presets: [],
      mode: 'paper',
      nowTs: now,
    });

    assert.equal(result.summary.totalStrategies, 2);
    assert.equal(result.summary.profitableCount, 1);
    assert.equal(result.summary.total7dTrades, 3);
    assert.equal(result.summary.total7dPnl, 55);

    const alpha = result.strategies[0];
    assert.equal(alpha.strategyLabel, 'Alpha Scalp');
    assert.equal(alpha.rank, 1);
    assert.equal(alpha.netPnl, 80);
    assert.equal(alpha.tradesCount, 2);
    assert.equal(alpha.wins, 1);
    assert.equal(alpha.winRate, 50);
    assert.equal(alpha.profitFactor, 3);
    assert.equal(alpha.avgR, 0.5);
    assert.equal(alpha.qualifiesForPromotion, true);
    assert.equal(alpha.locationFlags.isActiveBase, true);
    assert.equal(alpha.riskPlan.nextRiskPerTrade, 3);
    assert.equal(alpha.riskPlan.nextMaxTotalRisk, 12);
    assert.equal(alpha.slDesc.type, 'supertrend');
    assert.equal(alpha.tpDesc.mode, 'exp_rr_seq');

    const beta = result.strategies[1];
    assert.equal(beta.strategyLabel, 'Beta Variant');
    assert.equal(beta.rank, 2);
    assert.equal(beta.qualifiesForPromotion, false);
    assert.equal(beta.locationFlags.isActiveVariant, true);
    assert.equal(beta.locationFlags.variantIndex, 0);
    // Inherited 1.5% / 6.0% from base before doubling!
    assert.equal(beta.riskPlan.currentRiskPerTrade, 1.5);
    assert.equal(beta.riskPlan.currentMaxTotalRisk, 6);
    assert.equal(beta.riskPlan.nextRiskPerTrade, 3);
    assert.equal(beta.riskPlan.nextMaxTotalRisk, 12);
  });

  test('resolveStrategyTargetConfig respects mode isolation and historical session variant snapshots', () => {
    const resolvedCrossMode = resolveStrategyTargetConfig({
      strategyLabel: 'Momentum Pro',
      mode: 'live',
      activeConfig: {
        strategy_label: 'Momentum Pro',
        trading_mode: 'paper',
        paper_mode: true,
        risk_pct_per_trade: 4,
        max_total_risk_pct: 12,
      },
      sessions: [
        {
          id: 'sess-live-1',
          tradingMode: 'live',
          config: {
            strategy_label: 'Base Live',
            trading_mode: 'live',
            risk_pct_per_trade: 0.5,
            max_total_risk_pct: 2.0,
            strategy_variants: [
              { strategy_label: 'Momentum Pro', sl_type: 'pct', sl_distance_pct: 1.2 },
            ],
          },
        },
      ],
    });

    assert.equal(resolvedCrossMode.locationFlags.isActive, false);
    assert.equal(resolvedCrossMode.locationFlags.matchesActiveMode, false);
    assert.equal(resolvedCrossMode.configSource, 'session');
    assert.equal(resolvedCrossMode.effectiveConfig.risk_pct_per_trade, 0.5);
    assert.equal(resolvedCrossMode.effectiveConfig.max_total_risk_pct, 2.0);
    assert.equal(resolvedCrossMode.effectiveConfig.sl_distance_pct, 1.2);
  });

  test('buildActiveConfigPromotionUpdate updates base, variant, and activates inactive strategies immutably', () => {
    const baseCfg = {
      strategy_label: 'Base One',
      trading_mode: 'paper',
      risk_pct_per_trade: 1.0,
      max_total_risk_pct: 5.0,
      strategy_variants: [
        { strategy_label: 'Var One', sl_type: 'supertrend' },
      ],
    };

    const baseUpdate = buildActiveConfigPromotionUpdate({
      activeConfig: baseCfg,
      strategyLabel: 'Base One',
      riskPlan: computeDoubledRiskPlan(baseCfg),
    });
    assert.equal(baseUpdate.appliedAs, 'base');
    assert.equal(baseUpdate.updatedConfig.risk_pct_per_trade, 2.0);
    assert.equal(baseUpdate.updatedConfig.max_total_risk_pct, 10.0);
    assert.equal(baseCfg.risk_pct_per_trade, 1.0); // Immutable original

    const varPlan = computeDoubledRiskPlan(baseCfg);
    const varUpdate = buildActiveConfigPromotionUpdate({
      activeConfig: baseCfg,
      strategyLabel: 'Var One',
      riskPlan: varPlan,
    });
    assert.equal(varUpdate.appliedAs, 'variant');
    assert.equal(varUpdate.variantIndex, 0);
    assert.equal(varUpdate.updatedConfig.strategy_variants[0].risk_pct_per_trade, 2.0);
    assert.equal(varUpdate.updatedConfig.strategy_variants[0].max_total_risk_pct, 10.0);
    assert.equal(varUpdate.updatedConfig.strategy_variants[0].sl_type, 'supertrend');
    assert.equal(baseCfg.strategy_variants[0].risk_pct_per_trade, undefined); // Immutable original

    const newStrategyCfg = applyDoubledRiskToConfig({
      strategy_label: 'Winner X',
      risk_pct_per_trade: 2.0,
      max_total_risk_pct: 8.0,
      sl_type: 'trailing',
    });
    assert.equal(newStrategyCfg.risk_pct_per_trade, 4.0);
    assert.equal(newStrategyCfg.max_total_risk_pct, 16.0);

    const activateVariant = buildActiveConfigPromotionUpdate({
      activeConfig: baseCfg,
      strategyLabel: 'Winner X',
      riskPlan: computeDoubledRiskPlan({ risk_pct_per_trade: 2.0, max_total_risk_pct: 8.0 }),
      fallbackConfig: { strategy_label: 'Winner X', sl_type: 'trailing', strategy_variants: [{ strategy_label: 'nested' }] },
      activateIfInactive: true,
      activationMode: 'variant',
    });
    assert.equal(activateVariant.appliedAs, 'activated_variant');
    assert.equal(activateVariant.updatedConfig.strategy_variants.length, 2);
    assert.deepEqual(activateVariant.updatedConfig.strategy_variants[1].strategy_variants, []);
    assert.equal(activateVariant.updatedConfig.strategy_variants[1].risk_pct_per_trade, 4.0);
    assert.equal(activateVariant.updatedConfig.strategy_variants[1].max_total_risk_pct, 16.0);

    // Enforces MAX_VARIANTS cap cleanly
    const fullCfg = {
      ...baseCfg,
      strategy_variants: Array.from({ length: CONFIG_LIMITS.MAX_VARIANTS }, (_, idx) => ({
        strategy_label: `V${idx}`,
      })),
    };
    const cappedAttempt = buildActiveConfigPromotionUpdate({
      activeConfig: fullCfg,
      strategyLabel: 'Winner Overflow',
      riskPlan: varPlan,
      activateIfInactive: true,
      activationMode: 'variant',
    });
    assert.equal(cappedAttempt.cappedVariants, true);
    assert.equal(cappedAttempt.appliedAs, 'none');
  });

  test('buildPromotedPresetPayload strips nested variants on standalone presets and preserves base variants', () => {
    const standalone = buildPromotedPresetPayload({
      preset: null,
      fallbackConfig: {
        strategy_label: 'Fast Breakout',
        risk_pct_per_trade: 1.0,
        max_total_risk_pct: 4.0,
        paused: true,
        strategy_variants: [{ strategy_label: 'Other' }],
      },
      strategyLabel: 'Fast Breakout',
      riskPlan: computeDoubledRiskPlan({ risk_pct_per_trade: 1.0, max_total_risk_pct: 4.0 }),
    });
    assert.equal(standalone.name, 'Fast Breakout');
    assert.equal(standalone.isExistingPreset, false);
    assert.equal(standalone.payload.risk_pct_per_trade, 2.0);
    assert.equal(standalone.payload.max_total_risk_pct, 8.0);
    assert.deepEqual(standalone.payload.strategy_variants, []);
    assert.equal(standalone.payload.paused, undefined);

    const existingBase = buildPromotedPresetPayload({
      preset: {
        name: 'Master Plan',
        config: {
          strategy_label: 'Master Plan',
          risk_pct_per_trade: 1.0,
          max_total_risk_pct: 5.0,
          strategy_variants: [{ strategy_label: 'Sub V1', risk_pct_per_trade: 0.5 }],
        },
      },
      strategyLabel: 'Master Plan',
      riskPlan: computeDoubledRiskPlan({ risk_pct_per_trade: 1.0, max_total_risk_pct: 5.0 }),
    });
    assert.equal(existingBase.isExistingPreset, true);
    assert.equal(existingBase.payload.risk_pct_per_trade, 2.0);
    assert.equal(existingBase.payload.max_total_risk_pct, 10.0);
    assert.equal(existingBase.payload.strategy_variants.length, 1);
    assert.equal(existingBase.payload.strategy_variants[0].strategy_label, 'Sub V1');
  });

  test('computeHalvedRiskPlan halves risk per trade and max strategy risk with minimum bounds clamping', () => {
    const plan = computeHalvedRiskPlan({
      risk_pct_per_trade: 2.0,
      max_total_risk_pct: 10.0,
    });
    assert.equal(plan.action, 'demote');
    assert.equal(plan.currentRiskPerTrade, 2);
    assert.equal(plan.currentMaxTotalRisk, 10);
    assert.equal(plan.nextRiskPerTrade, 1);
    assert.equal(plan.nextMaxTotalRisk, 5);
    assert.equal(plan.canDemote, true);
    assert.equal(plan.isAtMinCap, false);

    const floorClamped = computeHalvedRiskPlan({
      risk_pct_per_trade: 0.015,
      max_total_risk_pct: 0.12,
    });
    assert.equal(floorClamped.nextRiskPerTrade, CONFIG_LIMITS.RISK_PER_TRADE_MIN);
    assert.equal(floorClamped.nextMaxTotalRisk, CONFIG_LIMITS.MAX_TOTAL_RISK_MIN);
    assert.ok(floorClamped.nextRiskPerTrade <= floorClamped.nextMaxTotalRisk);

    const atMin = computeHalvedRiskPlan({
      risk_pct_per_trade: CONFIG_LIMITS.RISK_PER_TRADE_MIN,
      max_total_risk_pct: CONFIG_LIMITS.MAX_TOTAL_RISK_MIN,
    });
    assert.equal(atMin.canDemote, false);
    assert.equal(atMin.isAtMinCap, true);

    const halvedCfg = applyHalvedRiskToConfig({
      strategy_label: 'Slow Bleed',
      risk_pct_per_trade: 4.0,
      max_total_risk_pct: 12.0,
    });
    assert.equal(halvedCfg.risk_pct_per_trade, 2.0);
    assert.equal(halvedCfg.max_total_risk_pct, 6.0);
  });

  test('aggregatePastWeekStrategies and promotion builders support demotion and optional pause-on-demote', () => {
    const now = Date.UTC(2026, 10, 25, 12, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;
    const activeConfig = {
      strategy_label: 'Weak Runner',
      trading_mode: 'paper',
      paper_mode: true,
      risk_pct_per_trade: 2.0,
      max_total_risk_pct: 8.0,
      strategy_variants: [
        { strategy_label: 'Strong Var', risk_pct_per_trade: 1.0, max_total_risk_pct: 4.0 },
      ],
    };

    const agg = aggregatePastWeekStrategies({
      trades: [
        { id: 'd1', strategy_label: 'Weak Runner', trading_mode: 'paper', status: 'CLOSED', pnl: -120, exit_ts_ms: now - dayMs },
        { id: 'd2', strategy_label: 'Strong Var', trading_mode: 'paper', status: 'CLOSED', pnl: 210, exit_ts_ms: now - dayMs },
      ],
      sessions: [],
      activeConfig,
      presets: [],
      mode: 'paper',
      nowTs: now,
    });

    assert.equal(agg.summary.profitableCount, 1);
    assert.equal(agg.summary.underperformingCount, 1);
    const weak = agg.strategies.find((s) => s.strategyLabel === 'Weak Runner');
    assert.equal(weak.qualifiesForPromotion, false);
    assert.equal(weak.qualifiesForDemotion, true);
    assert.equal(weak.demoteRiskPlan.nextRiskPerTrade, 1.0);
    assert.equal(weak.demoteRiskPlan.nextMaxTotalRisk, 4.0);

    const demoteUpdate = buildActiveConfigPromotionUpdate({
      activeConfig,
      strategyLabel: 'Weak Runner',
      riskPlan: weak.demoteRiskPlan,
      action: 'demote',
      pauseStrategy: true,
    });
    assert.equal(demoteUpdate.appliedAs, 'base');
    assert.equal(demoteUpdate.updatedConfig.risk_pct_per_trade, 1.0);
    assert.equal(demoteUpdate.updatedConfig.max_total_risk_pct, 4.0);
    assert.ok(demoteUpdate.updatedConfig.paused_strategies.includes('Weak Runner'));
    assert.equal(activeConfig.paused_strategies, undefined); // Immutable

    const demotePreset = buildPromotedPresetPayload({
      preset: {
        name: 'Weak Runner',
        config: { strategy_label: 'Weak Runner', risk_pct_per_trade: 2.0, max_total_risk_pct: 8.0 },
      },
      strategyLabel: 'Weak Runner',
      riskPlan: weak.demoteRiskPlan,
      action: 'demote',
    });
    assert.equal(demotePreset.payload.risk_pct_per_trade, 1.0);
    assert.equal(demotePreset.payload.max_total_risk_pct, 4.0);
  });

  test('PastWeekPromotionPanel, HistoryView, and ConfigModal follow accessibility and promotion/demotion wiring contracts', () => {
    const panelSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/PastWeekPromotionPanel.jsx'), 'utf-8');
    const historySrc = readFileOrModuleTree(path.join(FRONTEND_SRC_DIR, 'views/HistoryView.jsx'));
    const configModalSrc = readFileOrModuleTree(path.join(FRONTEND_SRC_DIR, 'components/ConfigModal.jsx'));

    assert.ok(panelSrc.includes('<Dialog.Title'), 'Confirmation dialog must render Dialog.Title');
    assert.ok(panelSrc.includes('<Dialog.Description'), 'Confirmation dialog must render Dialog.Description');
    assert.ok(panelSrc.includes('Demote') && panelSrc.includes('0.5×'), 'PastWeekPromotionPanel must support 0.5x Demote action');
    assert.ok(panelSrc.includes('pauseStrategyOpt'), 'PastWeekPromotionPanel must provide optional pause-on-demote toggle');
    assert.ok(historySrc.includes('<PastWeekPromotionPanel'), 'HistoryView must render PastWeekPromotionPanel');
    assert.ok(historySrc.includes('handlePromotePastWeekStrategy'), 'HistoryView must wire handlePromotePastWeekStrategy');
    assert.ok(historySrc.includes('pauseStrategy'), 'HistoryView must pass pauseStrategy option');
    assert.ok(configModalSrc.includes('<PastWeekPromotionPanel'), 'ConfigModal must render PastWeekPromotionPanel');
    assert.ok(configModalSrc.includes('handlePromotePastWeekFromModal'), 'ConfigModal must wire handlePromotePastWeekFromModal');
    assert.ok(configModalSrc.includes('pauseStrategy'), 'ConfigModal must support pauseStrategy on demote');
    assert.ok(panelSrc.includes('promotion-change-selector'), 'PastWeekPromotionPanel must expose modular change selector');
    assert.ok(panelSrc.includes('promo-preset-capacity-only') && panelSrc.includes('promo-preset-sl-only'), 'PastWeekPromotionPanel must allow selecting Capacity or SL independently');
    assert.ok(panelSrc.includes('post-change-rate-'), 'PastWeekPromotionPanel must render post-change trade rate delta indicator');
  });

  test('promotion and demotion allow changing Risk/Trade, Strategy Capacity, SL, or Pause independently without coupling', () => {
    const baseCfg = {
      strategy_label: 'MacdDiv25',
      risk_pct_per_trade: 0.5,
      max_total_risk_pct: 2.5,
      sl_type: 'lookback_low/high',
      sl_min_pct: 0.3,
      sl_max_pct: 1.2,
    };

    // 1. Capacity-only promotion (2x capacity, risk/trade untouched -> concurrent slots double from 5 to 10)
    const capOnlyPlan = computeScaledRiskPlan(baseCfg, 2, { scaleRiskPerTrade: false, scaleCapacity: true });
    assert.equal(capOnlyPlan.nextRiskPerTrade, 0.5);
    assert.equal(capOnlyPlan.nextMaxTotalRisk, 5.0);
    assert.equal(capOnlyPlan.riskChanged, false);
    assert.equal(capOnlyPlan.capacityChanged, true);
    assert.equal(capOnlyPlan.currentConcurrentSlots, 5);
    assert.equal(capOnlyPlan.nextConcurrentSlots, 10);

    const capOnlyPatchRes = buildActiveConfigPromotionUpdate({
      activeConfig: baseCfg,
      strategyLabel: 'MacdDiv25',
      riskPlan: capOnlyPlan,
      action: 'promote',
    });
    assert.equal(capOnlyPatchRes.appliedAs, 'base');
    assert.equal(Object.prototype.hasOwnProperty.call(capOnlyPatchRes.patch, 'risk_pct_per_trade'), false);
    assert.equal(capOnlyPatchRes.patch.max_total_risk_pct, 5.0);
    assert.equal(capOnlyPatchRes.updatedConfig.risk_pct_per_trade, 0.5);

    // 2. Risk/Trade-only promotion clamps cleanly to unchanged capacity if doubled risk would exceed max_total_risk_pct
    const tightCapPlan = computeScaledRiskPlan(
      { risk_pct_per_trade: 2.0, max_total_risk_pct: 3.0 },
      2,
      { scaleRiskPerTrade: true, scaleCapacity: false }
    );
    assert.equal(tightCapPlan.nextRiskPerTrade, 3.0);
    assert.equal(tightCapPlan.nextMaxTotalRisk, 3.0);
    assert.equal(tightCapPlan.riskClampedByCapacity, true);

    // 3. Capacity-only demotion floors cleanly at unchanged risk_pct_per_trade without mutating unselected risk
    const floorCapPlan = computeScaledRiskPlan(
      { risk_pct_per_trade: 2.0, max_total_risk_pct: 3.0 },
      0.5,
      { scaleRiskPerTrade: false, scaleCapacity: true }
    );
    assert.equal(floorCapPlan.nextRiskPerTrade, 2.0);
    assert.equal(floorCapPlan.nextMaxTotalRisk, 2.0);
    assert.equal(floorCapPlan.capacityClampedByRiskFloor, true);

    // 4. SL-only adjustment (neither Risk/Trade nor Capacity touched)
    const noRiskPlan = computeScaledRiskPlan(baseCfg, 2, { scaleRiskPerTrade: false, scaleCapacity: false });
    assert.equal(noRiskPlan.multiplier, 1);
    assert.equal(noRiskPlan.hasRiskChanges, false);
    const slPlan = computeSlAdjustmentPlan(baseCfg, 0.75);
    const slOnlyRes = buildActiveConfigPromotionUpdate({
      activeConfig: baseCfg,
      strategyLabel: 'MacdDiv25',
      riskPlan: noRiskPlan,
      action: 'promote',
      slAdjustment: slPlan,
    });
    assert.equal(slOnlyRes.appliedAs, 'base');
    assert.equal(Object.prototype.hasOwnProperty.call(slOnlyRes.patch, 'risk_pct_per_trade'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(slOnlyRes.patch, 'max_total_risk_pct'), false);
    assert.equal(slOnlyRes.patch.sl_max_pct, 0.9);
    assert.equal(slOnlyRes.patch.sl_min_pct, 0.22);

    const slOnlySummary = summarizePromotionChanges({ action: 'promote', riskPlan: noRiskPlan, slAdjustment: slPlan });
    assert.equal(slOnlySummary.summaryLabel, '0.75× SL');

    const slEvent = buildPromotionEventPayload({
      item: { strategyLabel: 'MacdDiv25', qualifiesForPromotion: true, netPnl: 120, winRate: 60, profitFactor: 2.1, tradesCount: 10 },
      action: 'promote',
      riskPlan: noRiskPlan,
      slAdjustment: slPlan,
    });
    assert.equal(slEvent.multiplier, 1);
    assert.ok(slEvent.note.includes('SL only'));

    // 5. Pause-only demotion on active variant does NOT mutate strategy_variants risk fields
    const variantActiveCfg = {
      strategy_label: 'BaseStrat',
      risk_pct_per_trade: 1,
      max_total_risk_pct: 4,
      strategy_variants: [
        { strategy_label: 'MacdDiv25', risk_pct_per_trade: 0.5, max_total_risk_pct: 2.5 },
      ],
    };
    const pauseOnlyPlan = computeScaledRiskPlan(baseCfg, 0.5, { scaleRiskPerTrade: false, scaleCapacity: false });
    const pauseOnlyRes = buildActiveConfigPromotionUpdate({
      activeConfig: variantActiveCfg,
      strategyLabel: 'MacdDiv25',
      riskPlan: pauseOnlyPlan,
      action: 'demote',
      pauseStrategy: true,
    });
    assert.equal(pauseOnlyRes.appliedAs, 'variant');
    assert.deepEqual(pauseOnlyRes.patch.paused_strategies, ['MacdDiv25']);
    assert.equal(Object.prototype.hasOwnProperty.call(pauseOnlyRes.patch, 'strategy_variants'), false);
    assert.equal(summarizePromotionChanges({ action: 'demote', riskPlan: pauseOnlyPlan, pauseStrategy: true }).summaryLabel, 'Pause');
  });

  test('evaluatePromotionSustainability distinguishes clean sustainable edges from fragile or over-scaled promotions', () => {
    const baseTs = Date.UTC(2026, 6, 10, 12, 0, 0);
    const makeSeries = (pnls, extra = {}) =>
      pnls.map((pnl, i) => ({
        status: 'CLOSED',
        paper_mode: true,
        strategy_label: extra.label || 'TestStrat',
        pnl,
        exit_rr: pnl >= 0 ? (extra.winR ?? 1.5) : -1,
        fees: extra.feePerTrade ?? 0.5,
        exit_ts: new Date(baseTs + i * 3600_000).toISOString(),
      }));

    // 1. Clean sustainable strategy: 14 balanced trades, strong PF, modest DD, safe 2x risk (0.5% -> 1%)
    const cleanTrades = makeSeries([45, -25, 48, 42, -24, 50, 40, -25, 46, 44, -22, 49, 43, 47]);
    const cleanPlan = computeDoubledRiskPlan({ risk_pct_per_trade: 0.5, max_total_risk_pct: 2.5 });
    const cleanStats = aggregatePastWeekStrategies({
      trades: cleanTrades,
      activeConfig: { strategy_label: 'TestStrat', risk_pct_per_trade: 0.5, max_total_risk_pct: 2.5, paper_mode: true },
      mode: 'paper',
      nowTs: baseTs + 20 * 3600_000,
    });
    assert.equal(cleanStats.strategies[0].qualifiesForPromotion, true);
    assert.equal(cleanStats.strategies[0].sustainableForPromotion, true);
    assert.equal(cleanStats.strategies[0].sustainability.status, 'sustainable');
    assert.equal(cleanStats.summary.sustainableCount, 1);
    assert.equal(cleanStats.summary.unsustainableCount, 0);

    // 2. Single-trade outlier dependency ("one lucky hit")
    const outlierTrades = makeSeries([320, -40, -35, -30, -35, -30, -25, -30, -25, -20], { label: 'OutlierStrat' });
    const outlierEval = evaluatePromotionSustainability({
      trades: outlierTrades,
      riskPlan: cleanPlan,
      netPnl: 50,
      grossProfit: 320,
      grossLoss: 270,
      wins: 1,
      losses: 9,
      profitFactor: 320 / 270,
      winRate: 10,
    });
    assert.equal(outlierEval.status, 'unsustainable');
    assert.ok(outlierEval.flags.some((f) => f.code === 'outlier_dependency' && f.severity === 'critical'));
    assert.ok(outlierEval.metrics.exBestNetPnl < 0);

    // 3. Thin PF (<1.15)
    const thinPfTrades = makeSeries([22, -20, 22, -20, 22, -20, 22, -20, 22, -20]);
    const thinPfEval = evaluatePromotionSustainability({
      trades: thinPfTrades,
      riskPlan: cleanPlan,
      netPnl: 10,
      grossProfit: 110,
      grossLoss: 100,
      wins: 5,
      losses: 5,
      profitFactor: 1.1,
      winRate: 50,
    });
    assert.equal(thinPfEval.status, 'unsustainable');
    assert.ok(thinPfEval.flags.some((f) => f.code === 'thin_pf' && f.severity === 'critical'));

    // 4. Recent regime decay (early wins eroded by trailing losing streak)
    const decayTrades = makeSeries([60, 55, 65, 50, 55, 50, -45, -50, -45, -50]);
    const decayEval = evaluatePromotionSustainability({
      trades: decayTrades,
      riskPlan: cleanPlan,
      netPnl: 145,
      grossProfit: 335,
      grossLoss: 190,
      wins: 6,
      losses: 4,
      profitFactor: 335 / 190,
      winRate: 60,
    });
    assert.equal(decayEval.status, 'unsustainable');
    assert.ok(decayEval.flags.some((f) => f.code === 'recent_decay' && f.severity === 'critical'));

    // 5. Heavy fee drag (>=50% of gross edge eaten by fees)
    const feeTrades = makeSeries([30, 30, -25, 30, -25, 30, -25, 30, -25, 30], { feePerTrade: 10 });
    const feeEval = evaluatePromotionSustainability({
      trades: feeTrades,
      riskPlan: cleanPlan,
      netPnl: 80,
      grossProfit: 180,
      grossLoss: 100,
      wins: 6,
      losses: 4,
      profitFactor: 1.8,
      winRate: 60,
    });
    assert.equal(feeEval.status, 'unsustainable');
    assert.ok(feeEval.flags.some((f) => f.code === 'fee_drag' && f.severity === 'critical'));

    // 6. Projected drawdown & Kelly over-sizing clear dynamically when user unchecks Risk/Trade (Capacity-only or SL-only)
    const ddTrades = makeSeries([50, 50, -25, -25, -25, 50, 50, 50, -25, 50, 50, 50]); // 3R drawdown, clean edge (12 trades, PF 3.5)
    const aggressiveRiskPlan = computeScaledRiskPlan(
      { risk_pct_per_trade: 4.0, max_total_risk_pct: 8.0 },
      2,
      { scaleRiskPerTrade: true, scaleCapacity: true }
    ); // 4% -> 8% risk/trade => 3R * 8% = 24% projected DD
    const aggEval = evaluatePromotionSustainability({
      trades: ddTrades,
      riskPlan: aggressiveRiskPlan,
      netPnl: 300,
      grossProfit: 400,
      grossLoss: 100,
      wins: 8,
      losses: 4,
      profitFactor: 4.0,
      winRate: 66.7,
    });
    assert.equal(aggEval.status, 'unsustainable');
    assert.ok(aggEval.flags.some((f) => f.code === 'projected_drawdown' && f.severity === 'critical'));
    assert.equal(aggEval.onlyRiskFlags, true);
    assert.ok(aggEval.metrics.maxSafeRiskPerTrade <= 5);

    // Switching to SL-only (no risk/capacity increase) clears scaling-only flags immediately
    const slOnlyPlan = computeScaledRiskPlan(
      { risk_pct_per_trade: 4.0, max_total_risk_pct: 8.0 },
      2,
      { scaleRiskPerTrade: false, scaleCapacity: false }
    );
    const slOnlyEval = evaluatePromotionSustainability({
      trades: ddTrades,
      riskPlan: slOnlyPlan,
      netPnl: 300,
      grossProfit: 400,
      grossLoss: 100,
      wins: 8,
      losses: 4,
      profitFactor: 4.0,
      winRate: 66.7,
    });
    assert.equal(slOnlyEval.status, 'sustainable');

    // 7. Concurrent strategy capacity > 25% flagged as critical
    const hugeCapPlan = computeScaledRiskPlan(
      { risk_pct_per_trade: 1.0, max_total_risk_pct: 15.0 },
      2,
      { scaleRiskPerTrade: false, scaleCapacity: true }
    ); // capacity 15% -> 30%
    const capEval = evaluatePromotionSustainability({
      trades: cleanTrades,
      riskPlan: hugeCapPlan,
      netPnl: 300,
      grossProfit: 400,
      grossLoss: 100,
      wins: 10,
      losses: 4,
      profitFactor: 4.0,
      winRate: 71.4,
    });
    assert.equal(capEval.status, 'unsustainable');
    assert.ok(capEval.flags.some((f) => f.code === 'projected_exposure' && f.severity === 'critical'));

    // 8. Timeline event records explicit unsustainable override tag when acknowledged
    const overrideEvent = buildPromotionEventPayload({
      item: { strategyLabel: 'OutlierStrat', qualifiesForPromotion: true, netPnl: 50, winRate: 10, profitFactor: 1.18, tradesCount: 10 },
      action: 'promote',
      riskPlan: cleanPlan,
      sustainabilityOverride: true,
    });
    assert.ok(overrideEvent.note.includes('Unsustainable metrics override'));

    // 9. Static UI wiring check on PastWeekPromotionPanel.jsx
    const panelSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components', 'PastWeekPromotionPanel.jsx'), 'utf8');
    assert.ok(panelSrc.includes('evaluatePromotionSustainability'));
    assert.ok(panelSrc.includes('sortPromotionStrategies'));
    assert.ok(panelSrc.includes('React.memo'));
    assert.ok(panelSrc.includes('promotion-sustainability-warning'));
    assert.ok(panelSrc.includes('confirm-unsustainable-override'));
    assert.ok(panelSrc.includes('sustainability-switch-sl-only-btn'));
    assert.ok(panelSrc.includes('promotion-sort-'));
  });

  test('Sharpe ratio calculation, low_sharpe flag, and sustainability-aware sorting behave accurately across trade orders', () => {
    const baseTs = Date.UTC(2026, 6, 15, 12, 0, 0);
    const makeSeries = (label, pnls) =>
      pnls.map((pnl, i) => ({
        status: 'CLOSED',
        paper_mode: true,
        strategy_label: label,
        pnl,
        exit_rr: pnl >= 0 ? 1.5 : -1,
        exit_ts_ms: baseTs + i * 3600_000,
      }));

    // Strategy A: Higher raw PnL (+$150), but 1 lucky outlier + 9 losses (unsustainable, very low Sharpe)
    const fragileOutlier = makeSeries('Lucky Outlier', [420, -30, -30, -30, -30, -30, -30, -30, -30, -30]);
    // Strategy B: Slightly lower raw PnL (+$120), but 12 steady balanced trades (sustainable, strong Sharpe)
    const steadyWinner = makeSeries('Steady Sharpe', [22, -10, 20, 22, -10, 20, 22, -10, 20, 22, -10, 12]);
    // Strategy C: Noisy volatile returns (positive net, low Sharpe < 0.15)
    const noisyVolatile = makeSeries('Noisy Swing', [180, -170, 185, -175, 190, -180, 180, -170]);

    // Reverse input order (descending, like API history) to verify zero-copy reverse path matches ascending exactly
    const ascEval = evaluatePromotionSustainability({
      trades: steadyWinner,
      netPnl: 120,
      grossProfit: 160,
      grossLoss: 40,
      wins: 8,
      losses: 4,
      profitFactor: 4.0,
      winRate: 66.7,
    });
    const descEval = evaluatePromotionSustainability({
      trades: [...steadyWinner].reverse(),
      netPnl: 120,
      grossProfit: 160,
      grossLoss: 40,
      wins: 8,
      losses: 4,
      profitFactor: 4.0,
      winRate: 66.7,
    });
    assert.equal(ascEval.metrics.sharpeRatio, descEval.metrics.sharpeRatio);
    assert.equal(ascEval.metrics.maxDrawdownUsd, descEval.metrics.maxDrawdownUsd);
    assert.ok(ascEval.metrics.sharpeRatio >= 0.5, `Expected strong Sharpe >= 0.5, got ${ascEval.metrics.sharpeRatio}`);

    // Low Sharpe detection on noisy volatile returns
    const noisyEval = evaluatePromotionSustainability({
      trades: noisyVolatile,
      netPnl: 40,
      grossProfit: 735,
      grossLoss: 695,
      wins: 4,
      losses: 4,
      profitFactor: 735 / 695,
      winRate: 50,
    });
    assert.ok(noisyEval.metrics.sharpeRatio < 0.15);
    assert.ok(noisyEval.flags.some((f) => f.code === 'low_sharpe' && f.severity === 'critical'));

    // Default 'quality' sorting ranks Steady Sharpe (#1, sustainable) ABOVE Lucky Outlier (higher raw PnL, unsustainable)
    const agg = aggregatePastWeekStrategies({
      trades: [...fragileOutlier, ...steadyWinner, ...noisyVolatile].reverse(),
      activeConfig: { strategy_label: 'Steady Sharpe', risk_pct_per_trade: 0.5, max_total_risk_pct: 2.5, paper_mode: true },
      mode: 'paper',
      nowTs: baseTs + 24 * 3600_000,
    });
    assert.equal(agg.strategies[0].strategyLabel, 'Steady Sharpe');
    assert.equal(agg.strategies[0].sustainableForPromotion, true);
    assert.ok(Number.isFinite(agg.strategies[0].sharpeRatio));

    // 'pnl' sort restores raw PnL ordering (Lucky Outlier +$150 first)
    const byPnl = sortPromotionStrategies(agg.strategies, 'pnl');
    assert.equal(byPnl[0].strategyLabel, 'Lucky Outlier');

    // 'sharpe' sort puts Steady Sharpe first
    const bySharpe = sortPromotionStrategies(agg.strategies, 'sharpe');
    assert.equal(bySharpe[0].strategyLabel, 'Steady Sharpe');

    // 'health' sort puts highest sustainability score first
    const byHealth = sortPromotionStrategies(agg.strategies, 'health');
    assert.equal(byHealth[0].strategyLabel, 'Steady Sharpe');
  });

  test('aggregatePastWeekStrategies computes post-change trade rate deltas (reduced vs increased) in cycleStatus', () => {
    const now = Date.UTC(2026, 11, 5, 12, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;
    const changeTs = now - 2 * dayMs; // Changed 2 days ago

    // Strategy A (Reduced): 7 trades in prior 7D window (1.0/d), 1 trade in 2D post-change (0.5/d) => Reduced -50%
    // Strategy B (Increased): 7 trades in prior 7D window (1.0/d), 4 trades in 2D post-change (2.0/d) => Increased +100%
    const trades = [
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `a-pre-${i}`,
        strategy_label: 'Slower After Edit',
        trading_mode: 'paper',
        status: 'CLOSED',
        pnl: 15,
        exit_rr: 1.0,
        exit_ts_ms: changeTs - (i + 1) * dayMs,
      })),
      {
        id: 'a-post-0',
        strategy_label: 'Slower After Edit',
        trading_mode: 'paper',
        status: 'CLOSED',
        pnl: 25,
        exit_rr: 1.2,
        exit_ts_ms: changeTs + 1 * dayMs,
      },
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `b-pre-${i}`,
        strategy_label: 'Faster After Edit',
        trading_mode: 'paper',
        status: 'CLOSED',
        pnl: 12,
        exit_rr: 1.0,
        exit_ts_ms: changeTs - (i + 1) * dayMs,
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `b-post-${i}`,
        strategy_label: 'Faster After Edit',
        trading_mode: 'paper',
        status: 'CLOSED',
        pnl: 18,
        exit_rr: 1.1,
        exit_ts_ms: changeTs + (i + 1) * 10 * 3600_000,
      })),
    ];

    const promotionEvents = [
      {
        id: 'ev-a',
        action: 'config_change',
        strategy_label: 'Slower After Edit',
        mode: 'paper',
        timestamp: changeTs,
        changes: [{ field: 'sl_pct', label: 'SL %', before: '1%', after: '2%' }],
      },
      {
        id: 'ev-b',
        action: 'config_change',
        strategy_label: 'Faster After Edit',
        mode: 'paper',
        timestamp: changeTs,
        changes: [{ field: 'scan_interval', label: 'Interval', before: '1h', after: '15m' }],
      },
    ];

    const agg = aggregatePastWeekStrategies({
      trades,
      activeConfig: {
        strategy_label: 'Slower After Edit',
        paper_mode: true,
        risk_pct_per_trade: 0.5,
        max_total_risk_pct: 2.0,
        strategy_variants: [{ strategy_label: 'Faster After Edit' }],
      },
      promotionEvents,
      mode: 'paper',
      windowDays: 7,
      nowTs: now,
    });

    const slower = agg.strategies.find((s) => s.strategyLabel === 'Slower After Edit');
    const faster = agg.strategies.find((s) => s.strategyLabel === 'Faster After Edit');

    assert.ok(slower.tradesPerDay > 0);
    assert.equal(slower.cycleStatus.preChangeTradesCount, 7);
    assert.equal(slower.cycleStatus.preTradesPerDay, 1);
    assert.equal(slower.cycleStatus.postTradesPerDay, 0.5);
    assert.equal(slower.cycleStatus.tradeRateDirection, 'reduced');
    assert.equal(slower.cycleStatus.tradeRateLabel, 'Reduced -50%');

    assert.equal(faster.cycleStatus.preChangeTradesCount, 7);
    assert.equal(faster.cycleStatus.preTradesPerDay, 1);
    assert.equal(faster.cycleStatus.postTradesPerDay, 2);
    assert.equal(faster.cycleStatus.tradeRateDirection, 'increased');
    assert.equal(faster.cycleStatus.tradeRateLabel, 'Increased +100%');
  });
});
