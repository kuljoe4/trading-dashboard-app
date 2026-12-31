import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildIsolatedStrategyExport,
  buildIsolatedPresetRecord,
  buildExportFilename,
  classifyImportedPayload,
  buildSafeReplacementConfig,
  filterRecognizedConfigKeys,
} from '../utils/configPortability.js';
import { resolveStrategyConfig } from '../utils/strategyConfig.js';
import { diffSingleStrategyConfig } from '../utils/configDiff.js';
import {
  buildTimelineRollbackPlan,
  parseRollbackFieldValue,
} from '../utils/timelineRollback.js';
import { formatTakeProfitDescriptor } from '../utils/strategySummary.js';
import { readFileOrModuleTree } from './_readModuleTree.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const readRepoFile = (relPath) => readFileOrModuleTree(path.join(repoRoot, relPath));

// ---------------------------------------------------------------------------
// 1. Isolated Export & Preset Portability
// ---------------------------------------------------------------------------

test('buildIsolatedStrategyExport strips variants, runtime pause flags, UI temp keys, and DB metadata while preserving ATR/Kelly/TimeStop/falsy values', () => {
  const base = {
    strategy_label: 'Base Alpha',
    scan_interval: '5m',
    risk_pct_per_trade: 1.5,
    max_total_risk_pct: 6,
    sl_type: 'atr_swing',
    sl_atr_period: 14,
    sl_atr_buffer_mult: 0.35,
    sl_min_atr: 0.5,
    sl_max_atr: 4.5,
    risk_scaling_mode: 'fractional_kelly',
    kelly_fraction: 0.3,
    kelly_window_trades: 40,
    kelly_min_risk_pct: 0.5,
    kelly_max_risk_pct: 2.5,
    time_stop_enabled: true,
    time_stop_candles: 12,
    time_stop_min_mfe_r: 0,
    hibernation_grace_period_sec: 0,
    paused: true,
    paused_strategies: ['Base Alpha'],
    strategy_variants: [
      { strategy_label: 'Sibling Variant', risk_pct_per_trade: 0.5 },
    ],
    signal_score_weights: { htf_trend: 30, volume_confirm: 0, regime_quality: 20 },
    exit_signal_delays: { macd: 2 },
  };

  const variantOverride = {
    id: 99,
    created_at: '2026-06-01T00:00:00Z',
    strategy_label: 'Scalper V1',
    risk_pct_per_trade: 0.8,
    signal_score_w_htf: 22,
    signal_score_w_volume: 0,
    scanner_weights_momentum: 0,
    exit_signal_delays: { rsi_extreme: 1 },
  };

  const isolated = buildIsolatedStrategyExport(variantOverride, {
    label: 'Scalper V1',
    fallbackBase: base,
    includeVariants: false,
  });

  // Never leaks base strategy_variants, DB fields, runtime pause flags, or flattened UI temp keys
  assert.equal(isolated.strategy_variants, undefined);
  assert.equal(isolated.id, undefined);
  assert.equal(isolated.created_at, undefined);
  assert.equal(isolated.paused, undefined);
  assert.equal(isolated.paused_strategies, undefined);
  assert.equal(isolated.signal_score_w_htf, undefined);
  assert.equal(isolated.signal_score_w_volume, undefined);
  assert.equal(isolated.scanner_weights_momentum, undefined);

  // Correctly inherits base config + applies variant overrides + preserves falsy 0 values
  assert.equal(isolated.strategy_label, 'Scalper V1');
  assert.equal(isolated.risk_pct_per_trade, 0.8);
  assert.equal(isolated.sl_type, 'atr_swing');
  assert.equal(isolated.sl_atr_period, 14);
  assert.equal(isolated.sl_atr_buffer_mult, 0.35);
  assert.equal(isolated.kelly_fraction, 0.3);
  assert.equal(isolated.kelly_window_trades, 40);
  assert.equal(isolated.time_stop_enabled, true);
  assert.equal(isolated.time_stop_candles, 12);
  assert.equal(isolated.time_stop_min_mfe_r, 0);
  assert.equal(isolated.hibernation_grace_period_sec, 0);

  // Deep-merged nested maps retain base keys alongside variant overrides (including falsy 0)
  assert.equal(isolated.exit_signal_delays?.macd, 2);
  assert.equal(isolated.exit_signal_delays?.rsi_extreme, 1);
  assert.equal(isolated.signal_score_weights?.htf_trend, 22);
  assert.equal(isolated.signal_score_weights?.volume_confirm, 0);
  assert.equal(isolated.signal_score_weights?.regime_quality, 20);
});

test('buildIsolatedPresetRecord returns clean { name, config } without DB internals or base variants', () => {
  const preset = {
    id: 42,
    name: 'Breakout Pro',
    created_at: '2026-07-01',
    config: {
      strategy_label: 'Old Label',
      risk_pct_per_trade: 1.2,
      tp_mode: 'fixed',
      tp_ratio: 2.5,
      strategy_variants: [{ strategy_label: 'Stale Leak' }],
    },
  };

  const record = buildIsolatedPresetRecord(preset, { includeOwnVariants: false });
  assert.deepEqual(Object.keys(record).sort(), ['config', 'name']);
  assert.equal(record.name, 'Breakout Pro');
  assert.equal(record.config.strategy_label, 'Breakout Pro');
  assert.equal(record.config.strategy_variants, undefined);
  assert.equal(record.config.risk_pct_per_trade, 1.2);
  assert.equal(buildExportFilename('Breakout Pro #1', 'variant'), 'breakout_pro_1_variant.json');
});

test('resolveStrategyConfig strips inherited base.strategy_variants and deep-merges nested weight/delay maps', () => {
  const base = {
    strategy_label: 'Base',
    strategy_variants: [{ strategy_label: 'V1' }],
    signal_score_weights: { ema: 10, rsi: 20 },
    scanner_weights: { momentum: 0.4, volume: 0.6 },
  };
  const resolved = resolveStrategyConfig(base, {
    strategy_label: 'V1',
    signal_score_weights: { rsi: 0 },
  });
  assert.equal(resolved.strategy_variants, undefined);
  assert.deepEqual(resolved.signal_score_weights, { ema: 10, rsi: 0 });
  assert.deepEqual(resolved.scanner_weights, { momentum: 0.4, volume: 0.6 });
});

// ---------------------------------------------------------------------------
// 2. Payload Classification & Non-Destructive Import Safety
// ---------------------------------------------------------------------------

test('classifyImportedPayload distinguishes preset_array, preset_record, partial_patch, single_strategy, session_bundle, and invalid', () => {
  assert.equal(classifyImportedPayload(null).kind, 'invalid');
  assert.equal(classifyImportedPayload([{ bad: 1 }]).kind, 'invalid');

  const arr = classifyImportedPayload([
    { name: 'P1', config: { risk_pct_per_trade: 1 } },
    { name: 'P2', config: { risk_pct_per_trade: 2 } },
  ]);
  assert.equal(arr.kind, 'preset_array');
  assert.equal(arr.items.length, 2);
  assert.equal(arr.presets.length, 2);

  const rec = classifyImportedPayload({
    name: 'Wrapped Solo',
    config: { scan_interval: '5m', risk_pct_per_trade: 1.5, tp_mode: 'fixed', sl_type: 'pct', sl_distance_pct: 1.5, max_open_trades: 3, max_total_risk_pct: 6 },
  });
  assert.equal(rec.kind, 'preset_record');
  assert.equal(rec.name, 'Wrapped Solo');
  assert.equal(rec.suggestedName, 'Wrapped Solo');
  assert.equal(rec.config.strategy_label, 'Wrapped Solo');

  const patch = classifyImportedPayload({ sl_distance_pct: 2.0, tp_ratio: 3.0 });
  assert.equal(patch.kind, 'partial_patch');
  assert.equal(patch.isPartial, true);

  const fullSingle = classifyImportedPayload({
    strategy_label: 'Solo Strat',
    scan_interval: '5m',
    enabled_signals: ['ema_crossover'],
    risk_pct_per_trade: 1.5,
    max_total_risk_pct: 5,
    max_open_trades: 3,
    sl_type: 'pct',
    sl_distance_pct: 1.5,
    tp_mode: 'fixed',
    tp_ratio: 2.5,
    trading_mode: 'paper',
    paper_mode: true,
    discovery_mode: 'momentum',
  });
  assert.equal(fullSingle.kind, 'single_strategy');
  assert.equal(fullSingle.suggestedName, 'Solo Strat');
  assert.equal(fullSingle.hasVariants, false);
  assert.equal(fullSingle.variantCount, 0);

  const bundle = classifyImportedPayload({
    ...fullSingle.config,
    strategy_variants: [{ strategy_label: 'Child A', risk_pct_per_trade: 0.75 }],
  });
  assert.equal(bundle.kind, 'session_bundle');
  assert.equal(bundle.hasVariants, true);
  assert.equal(bundle.variantCount, 1);
});

test('buildSafeReplacementConfig isolates variant replacements, preserves existing Base variants & active session mode, and strips prototype keys', () => {
  const malicious = JSON.parse('{"strategy_label":"Imported","risk_pct_per_trade":2,"trading_mode":"live","paper_mode":false,"__proto__":{"polluted":true},"strategy_variants":[{"strategy_label":"InjectedVar"}]}');

  // 1. Variant editor replacement must never inject nested variants or flip active paper mode
  const currentVariantCfg = {
    strategy_label: 'Var A',
    trading_mode: 'paper',
    paper_mode: true,
    strategy_variants: [{ strategy_label: 'Var A' }, { strategy_label: 'Var B' }],
  };
  const variantRes = buildSafeReplacementConfig({
    importedConfig: malicious,
    currentCfg: currentVariantCfg,
    baseConfigBackup: { strategy_label: 'Base', strategy_variants: currentVariantCfg.strategy_variants },
    isEditingVariant: true,
    preserveSessionMode: true,
  });
  assert.equal(({}).polluted, undefined);
  assert.equal(variantRes.flattened.trading_mode, 'paper');
  assert.equal(variantRes.flattened.paper_mode, true);
  assert.equal(variantRes.flattened.strategy_variants.length, 2);
  assert.equal(variantRes.flattened.strategy_variants[0].strategy_label, 'Var A');

  // 2. Base replacement with preserveExistingVariants=true keeps existing staged variants
  const currentBaseCfg = {
    strategy_label: 'Base',
    trading_mode: 'paper',
    paper_mode: true,
    strategy_variants: [{ strategy_label: 'KeepMe', risk_pct_per_trade: 1 }],
  };
  const basePreserveRes = buildSafeReplacementConfig({
    importedConfig: malicious,
    currentCfg: currentBaseCfg,
    isEditingVariant: false,
    preserveSessionMode: true,
    preserveExistingVariants: true,
  });
  assert.equal(basePreserveRes.flattened.trading_mode, 'paper');
  assert.equal(basePreserveRes.didReplaceVariants, false);
  assert.deepEqual(
    basePreserveRes.flattened.strategy_variants.map((v) => v.strategy_label),
    ['KeepMe'],
  );

  // 3. Base bundle replacement with preserveExistingVariants=false still keeps running/in-trade protected variants
  const baseBundleRes = buildSafeReplacementConfig({
    importedConfig: malicious,
    currentCfg: currentBaseCfg,
    isEditingVariant: false,
    preserveSessionMode: true,
    preserveExistingVariants: false,
    protectedVariantLabels: new Set(['KeepMe']),
  });
  assert.equal(baseBundleRes.didReplaceVariants, true);
  assert.equal(baseBundleRes.preservedProtectedCount, 1);
  assert.deepEqual(
    baseBundleRes.flattened.strategy_variants.map((v) => v.strategy_label),
    ['KeepMe', 'InjectedVar'],
  );

  // filterRecognizedConfigKeys removes unknown and dangerous keys
  const filtered = filterRecognizedConfigKeys({ ...malicious, unknown_garbage_key: 123 });
  assert.equal(filtered.unknown_garbage_key, undefined);
  assert.equal(filtered.risk_pct_per_trade, 2);
});

// ---------------------------------------------------------------------------
// 3. Precise Timeline Rollback (`restore_after_step`, ATR/Kelly/TimeStop, Variant Isolation)
// ---------------------------------------------------------------------------

test('buildTimelineRollbackPlan supports restore_after_step (State AT Step #N) and isolates variant payloads', () => {
  const activeConfig = {
    strategy_label: 'Base Core',
    risk_pct_per_trade: 2.0,
    sl_type: 'atr_swing',
    sl_atr_period: 20,
    time_stop_candles: 18,
    kelly_fraction: 0.4,
    strategy_variants: [
      {
        strategy_label: 'Variant X',
        risk_pct_per_trade: 1.8,
        sl_atr_period: 20,
        time_stop_candles: 18,
      },
    ],
  };

  // Three chronological changes on Variant X:
  // Step 1: risk 1.0 -> 1.2
  // Step 2: sl_atr_period 14 -> 20
  // Step 3: risk 1.2 -> 1.8, time_stop_candles 10 -> 18
  const events = [
    {
      id: 'ev1',
      stepIndex: 1,
      action: 'config_change',
      timestamp: Date.parse('2026-07-01T10:00:00Z'),
      strategyLabel: 'Variant X',
      changes: [{ field: 'risk_pct_per_trade', label: 'Risk %', category: 'risk', before: '1%', after: '1.2%' }],
    },
    {
      id: 'ev2',
      stepIndex: 2,
      action: 'config_change',
      timestamp: Date.parse('2026-07-02T10:00:00Z'),
      strategyLabel: 'Variant X',
      changes: [{ field: 'sl_atr_period', label: 'ATR Period', category: 'exit', before: '14', after: '20' }],
    },
    {
      id: 'ev3',
      stepIndex: 3,
      action: 'config_change',
      timestamp: Date.parse('2026-07-03T10:00:00Z'),
      strategyLabel: 'Variant X',
      changes: [
        { field: 'risk_pct_per_trade', label: 'Risk %', category: 'risk', before: '1.2%', after: '1.8%' },
        { field: 'time_stop_candles', label: 'Time Stop Candles', category: 'exit', before: '10', after: '18' },
      ],
    },
  ];

  // Restoring State AT Step #1 should keep Step #1 (risk=1.2) and undo Step #2 (sl_atr_period->14) & Step #3 (risk->1.2, time_stop_candles->10)
  const planAtStep1 = buildTimelineRollbackPlan({
    event: events[0],
    allStrategyEvents: events,
    activeConfig,
    scope: 'restore_after_step',
  });

  assert.equal(planAtStep1.canRollback, true);
  assert.equal(planAtStep1.scope, 'restore_after_step');
  assert.equal(planAtStep1.undoneEventsCount, 2);
  assert.equal(planAtStep1.updatedActiveConfig.strategy_variants[0].risk_pct_per_trade, 1.2);
  assert.equal(planAtStep1.updatedActiveConfig.strategy_variants[0].sl_atr_period, 14);
  assert.equal(planAtStep1.updatedActiveConfig.strategy_variants[0].time_stop_candles, 10);
  // Variant rollback preset must NEVER inherit Base's strategy_variants
  assert.deepEqual(planAtStep1.presetResult.payload.strategy_variants, []);
  // Base strategy must remain untouched
  assert.equal(planAtStep1.updatedActiveConfig.risk_pct_per_trade, 2.0);
  assert.equal(planAtStep1.updatedActiveConfig.sl_atr_period, 20);

  // Restoring State BEFORE Step #1 reverts all 3 steps (risk->1.0)
  const planBeforeStep1 = buildTimelineRollbackPlan({
    event: events[0],
    allStrategyEvents: events,
    activeConfig,
    scope: 'rollback_to_point',
  });
  assert.equal(planBeforeStep1.canRollback, true);
  assert.equal(planBeforeStep1.undoneEventsCount, 3);
  assert.equal(planBeforeStep1.updatedActiveConfig.strategy_variants[0].risk_pct_per_trade, 1.0);

  // ATR / Kelly / TimeStop fields round-trip in diffSingleStrategyConfig + parseRollbackFieldValue
  const diffs = diffSingleStrategyConfig(
    { sl_atr_period: 14, sl_atr_buffer_mult: 0.25, kelly_fraction: 0.25, time_stop_candles: 10, time_stop_min_mfe_r: 0.3 },
    { sl_atr_period: 21, sl_atr_buffer_mult: 0.5, kelly_fraction: 0.5, time_stop_candles: 16, time_stop_min_mfe_r: 0.6 },
  );
  const fields = new Set(diffs.map((d) => d.field));
  assert.ok(fields.has('sl_atr_period'));
  assert.ok(fields.has('sl_atr_buffer_mult'));
  assert.ok(fields.has('kelly_fraction'));
  assert.ok(fields.has('time_stop_candles'));
  assert.ok(fields.has('time_stop_min_mfe_r'));
  assert.equal(parseRollbackFieldValue('sl_atr_period', '14').value, 14);
  assert.equal(parseRollbackFieldValue('kelly_fraction', '0.35').value, 0.35);
  assert.equal(parseRollbackFieldValue('time_stop_candles', '12').value, 12);
});

// ---------------------------------------------------------------------------
// 4. Take Profit + Time Stop Summary Parity
// ---------------------------------------------------------------------------

test('formatTakeProfitDescriptor includes Time Stop across fixed, exp_rr_seq, exp_rr_seq_switch, and none modes', () => {
  const baseTs = { time_stop_enabled: true, time_stop_candles: 15, time_stop_min_mfe_r: 0.4 };
  assert.match(formatTakeProfitDescriptor({ tp_mode: 'fixed', tp_ratio: 2.5, ...baseTs }).fullText, /2\.5R.*TS 15b/);
  assert.match(formatTakeProfitDescriptor({ tp_mode: 'none', ...baseTs }).fullText, /Signal \/ SL Only.*TS 15b/);
  assert.match(formatTakeProfitDescriptor({ tp_mode: 'exp_rr_seq', live_rr_sequence: [1, 2], exit_rr_sequence: [0, 1], ...baseTs }).fullText, /TS 15b/);
  assert.match(formatTakeProfitDescriptor({ tp_mode: 'exp_rr_seq_switch', live_rr_sequence: [1, 2], exit_rr_sequence: [0, 1], switched_live_rr_sequence: [2, 4], switched_exit_rr_sequence: [1, 2], ...baseTs }).fullText, /TS 15b/);
  assert.match(formatTakeProfitDescriptor({ tp_mode: 'fixed', tp_ratio: 2.5, ...baseTs }).compactText, /\+TS/);
  assert.match(formatTakeProfitDescriptor({ tp_mode: 'none', ...baseTs }).compactText, /\+TS/);
});

// ---------------------------------------------------------------------------
// 5. UI Source Contracts: Active vs Risk Parity, Isolated Copy/Export, Safe Import Studio, Dwell Rollback
// ---------------------------------------------------------------------------

test('ActiveSummaryPanel & RiskTab maintain full feature parity (ATR Swing, 6 Adaptive Risk modes, Risk Hardening, Time Stop, Est-PnL Release)', () => {
  const activeSrc = readRepoFile('frontend/src/components/config/ActiveSummaryPanel.jsx');
  const riskSrc = readRepoFile('frontend/src/components/config/tabs/RiskTab.jsx');

  // ActiveSummaryPanel covers ATR Swing, all 6 risk scaling modes, Risk Hardening, Time Stop, Est-PnL Release
  assert.ok(activeSrc.includes("value: 'atr_swing'"), 'ActiveSummaryPanel must expose atr_swing SL type');
  assert.ok(activeSrc.includes('sl_atr_period'), 'ActiveSummaryPanel must expose sl_atr_period');
  assert.ok(activeSrc.includes('sl_atr_buffer_mult'), 'ActiveSummaryPanel must expose sl_atr_buffer_mult');
  assert.ok(activeSrc.includes('auto_edge'), 'ActiveSummaryPanel must expose auto_edge');
  assert.ok(activeSrc.includes('cold_throttle_step_factor'), 'ActiveSummaryPanel must expose cold_throttle');
  assert.ok(activeSrc.includes('regime_scaler'), 'ActiveSummaryPanel must expose regime_scaler');
  assert.ok(activeSrc.includes('fractional_kelly'), 'ActiveSummaryPanel must expose fractional_kelly');
  assert.ok(activeSrc.includes('kelly_fraction'), 'ActiveSummaryPanel must expose kelly_fraction');
  assert.ok(riskSrc.includes("'auto_edge'"), 'RiskTab must expose auto_edge');
  assert.ok(activeSrc.includes('risk_hardening_enabled'), 'ActiveSummaryPanel must expose risk_hardening_enabled');
  assert.ok(activeSrc.includes('time_stop_enabled'), 'ActiveSummaryPanel must expose time_stop_enabled');
  assert.ok(activeSrc.includes('time_stop_candles'), 'ActiveSummaryPanel must expose time_stop_candles');
  assert.ok(activeSrc.includes('release_risk_on_est_pnl_be'), 'ActiveSummaryPanel must expose release_risk_on_est_pnl_be');
  assert.ok(activeSrc.includes('total_sl_guard_usdt'), 'ActiveSummaryPanel must expose total_sl_guard_usdt');

  // RiskTab Return Goal card uses shared formatTakeProfitDescriptor instead of hardcoded fixed tp_ratio
  assert.ok(riskSrc.includes('formatTakeProfitDescriptor(cfg)'), 'RiskTab Return Goal card must use formatTakeProfitDescriptor');
});

test('PresetItem, PresetsTab, ConfigModal, and PromotionTimelinePanel wire isolated export, Safe Import Studio, and precise timeline rollback', () => {
  const presetItemSrc = readRepoFile('frontend/src/components/config/PresetItem.jsx');
  const presetsTabSrc = readRepoFile('frontend/src/components/config/tabs/PresetsTab.jsx');
  const configModalSrc = readRepoFile('frontend/src/components/ConfigModal.jsx');
  const timelineSrc = readRepoFile('frontend/src/components/PromotionTimelinePanel.jsx');

  // Isolated per-preset copy/export
  assert.ok(presetItemSrc.includes('preset-item-copy-json-'), 'PresetItem must render isolated Copy JSON button');
  assert.ok(presetItemSrc.includes('preset-item-export-json-'), 'PresetItem must render isolated Export JSON button');
  assert.ok(presetsTabSrc.includes('Export bundle'), 'PresetsTab must separate isolated Base export from explicit Export bundle');

  // Safe Import / Paste Studio in ConfigModal
  assert.ok(configModalSrc.includes('data-testid="safe-import-paste-studio"'), 'ConfigModal must render Safe Import / Paste Studio');
  assert.ok(configModalSrc.includes("setPasteMode('save_preset')"), 'Full strategy imports must default to non-destructive Save as Preset');
  assert.ok(configModalSrc.includes('buildSafeReplacementConfig'), 'ConfigModal must route replacements through buildSafeReplacementConfig');
  assert.ok(!configModalSrc.includes('safeResult.config'), 'ConfigModal must read safeResult.flattened, not nonexistent safeResult.config');
  assert.ok(configModalSrc.includes('buildIsolatedStrategyExport'), 'ConfigModal must route exports through buildIsolatedStrategyExport');

  // Precise Timeline Rollback controls
  assert.ok(timelineSrc.includes('data-testid="rollback-scope-after-step"'), 'PromotionTimelinePanel must offer State AT Step #N rollback scope');
  assert.ok(timelineSrc.includes('data-testid="timeline-dwell-rollback-btn"'), 'PromotionTimelinePanel dwell bar must expose direct Restore this point action');
});

test('ActiveSummaryPanel aligns cleanly with Env, Scan, Strategy, and Risk tabs (bounds, intervals, error keys, layered labels, gating)', () => {
  const activeSrc = readRepoFile('frontend/src/components/config/ActiveSummaryPanel.jsx');
  const scanSrc = readRepoFile('frontend/src/components/config/tabs/ScanTab.jsx');
  const strategySrc = readRepoFile('frontend/src/components/config/tabs/StrategyTab.jsx');

  // ActiveSummaryPanel uses valid CONFIG_LIMITS keys (never nonexistent TOTAL_RISK_MIN/MAX)
  assert.ok(!activeSrc.includes('CONFIG_LIMITS.TOTAL_RISK_MIN'), 'ActiveSummaryPanel must not reference undefined TOTAL_RISK_MIN');
  assert.ok(!activeSrc.includes('CONFIG_LIMITS.TOTAL_RISK_MAX'), 'ActiveSummaryPanel must not reference undefined TOTAL_RISK_MAX');
  assert.ok(activeSrc.includes('CONFIG_LIMITS.MAX_TOTAL_RISK_MIN'), 'ActiveSummaryPanel must use MAX_TOTAL_RISK_MIN');
  assert.ok(activeSrc.includes('CONFIG_LIMITS.MAX_TOTAL_RISK_MAX'), 'ActiveSummaryPanel must use MAX_TOTAL_RISK_MAX');
  assert.ok(activeSrc.includes('CONFIG_LIMITS.WATCHLIST_MIN'), 'ActiveSummaryPanel must use WATCHLIST_MIN');
  assert.ok(activeSrc.includes('CONFIG_LIMITS.WATCHLIST_MAX'), 'ActiveSummaryPanel must use WATCHLIST_MAX');
  assert.ok(activeSrc.includes('CONFIG_LIMITS.SCAN_PCT_THRESHOLD_MIN'), 'ActiveSummaryPanel must use SCAN_PCT_THRESHOLD_MIN');

  // Est-PnL Risk Release allows negative bounds matching RiskTab
  assert.ok(activeSrc.includes('min: -1000'), 'ActiveSummaryPanel Est-PnL RR release must allow negative thresholds');
  assert.ok(activeSrc.includes('min: -100000'), 'ActiveSummaryPanel Est-PnL USDT release must allow negative thresholds');

  // Discovery modes, risk error keys, and active-only whipsaw gating links match sibling tabs
  assert.ok(activeSrc.includes("value: 'macd_div_conv'"), 'ActiveSummaryPanel must include macd_div_conv discovery mode');
  assert.ok(activeSrc.includes('risk_scaling_mode'), 'ActiveSummaryPanel risk error count must include risk_scaling_mode');
  assert.ok(activeSrc.includes('adaptive_scale_max_total_risk'), 'ActiveSummaryPanel risk error count must include adaptive_scale_max_total_risk');
  assert.ok(activeSrc.includes('anti_whipsaw_sl_only'), 'ActiveSummaryPanel must surface anti_whipsaw_sl_only status');
  assert.ok(activeSrc.includes('anti_whipsaw_allow_knife'), 'ActiveSummaryPanel must surface anti_whipsaw_allow_knife status');
  assert.ok(activeSrc.includes('allow_knife_when_gated'), 'ActiveSummaryPanel must surface allow_knife_when_gated status');

  // ScanTab exposes 3m and 30m in both htf_ema_cross_interval and scan_interval
  assert.ok(scanSrc.includes("renderField('HTF Interval', 'htf_ema_cross_interval', 'text', ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'])"), 'ScanTab HTF interval selector must include all 8 timeframes');
  assert.ok(scanSrc.includes("renderField('Timeframe', 'scan_interval', 'text', ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'])"), 'ScanTab scan_interval selector must include all 8 timeframes');

  // StrategyTab resolves layered signal labels and shows 1m fallback for scan_interval
  assert.ok(strategySrc.includes('getBaseSignalType(signalKey)'), 'StrategyTab must resolve layered signal labels via getBaseSignalType');
  assert.ok(strategySrc.includes("Default ({cfg.scan_interval || '1m'})"), 'StrategyTab default timeframe label must fall back to 1m');
});

test('PresetItem and PresetsTab apply progressive disclosure in lower view modes (50%-95%) keeping name, status, and actions', () => {
  const presetItemSrc = readRepoFile('frontend/src/components/config/PresetItem.jsx');
  const presetsTabSrc = readRepoFile('frontend/src/components/config/tabs/PresetsTab.jsx');
  const configModalSrc = readRepoFile('frontend/src/components/ConfigModal.jsx');

  assert.ok(configModalSrc.includes("viewMode: state.viewMode || 'full'"), 'ConfigModal must subscribe to store viewMode');
  assert.ok(configModalSrc.includes('viewMode={viewMode}'), 'ConfigModal must forward viewMode to PresetsTab');
  assert.ok(presetsTabSrc.includes('getViewReductionPct(viewMode) >= 50'), 'PresetsTab must detect compact view modes (>=50% reduction)');
  assert.ok(presetsTabSrc.includes('viewMode={viewMode}'), 'PresetsTab must forward viewMode to PresetItem');
  assert.ok(presetItemSrc.includes('getViewReductionPct(viewMode)'), 'PresetItem must read reduction pct from viewMode');
  assert.ok(presetItemSrc.includes('data-compact-preset='), 'PresetItem must mark compact progressive-disclosure cards');
  assert.ok(presetItemSrc.includes('!isCompactPresetView && parameterStrip'), 'PresetItem must hide parameter strip on collapsed face in lower view modes');
  assert.ok(presetItemSrc.includes('preset-disclosed-details-'), 'PresetItem must progressively disclose role, mode, and parameter strip when expanded');
});

test('Expand/collapse surfaces avoid Framer Motion layout FLIP distortion, nested AnimatePresence, and popLayout warping', () => {
  const presetItemSrc = readRepoFile('frontend/src/components/config/PresetItem.jsx');
  const presetsTabSrc = readRepoFile('frontend/src/components/config/tabs/PresetsTab.jsx');
  const apiHealthSrc = readRepoFile('frontend/src/components/ApiHealthWidget.jsx');
  const scannerOverlaySrc = readRepoFile('frontend/src/components/ScannerOverlay.jsx');
  const configPrimitivesSrc = readRepoFile('frontend/src/components/config/ConfigPrimitives.jsx');
  const scannerPreviewSrc = readRepoFile('frontend/src/components/ScannerPreview.jsx');
  const primitivesSrc = readRepoFile('frontend/src/components/ui/primitives.jsx');
  const tradesViewSrc = readRepoFile('frontend/src/views/TradesView.jsx');
  const tradeDetailSrc = readRepoFile('frontend/src/components/trade/TradeDetailContent.jsx');

  // PresetItem must not apply FLIP layout scaling or nest AnimatePresence inside {isExpanded && (
  assert.ok(!/^\s*layout\s*$/m.test(presetItemSrc), 'PresetItem must not use bare Framer Motion layout prop');
  assert.ok(!presetItemSrc.includes('<AnimatePresence>'), 'PresetItem must use SmoothCollapse instead of nested AnimatePresence');
  assert.ok(presetItemSrc.includes('<SmoothCollapse'), 'PresetItem must use SmoothCollapse for its drawer');

  // Sibling collapsible drawers use SmoothCollapse (no padding directly on animated height:0 nodes)
  assert.ok(presetsTabSrc.includes('<SmoothCollapse isOpen={openSectionId === \'presets_tools\'}'), 'PresetsTab tools bar must use SmoothCollapse');
  assert.ok(apiHealthSrc.includes('<SmoothCollapse'), 'ApiHealthWidget must use SmoothCollapse');
  assert.ok(scannerOverlaySrc.includes('<SmoothCollapse'), 'ScannerOverlay watchlist drawer must use SmoothCollapse');
  assert.ok(configPrimitivesSrc.includes('<SmoothCollapse isOpen={isOpen}'), 'CollapsibleInfoCard must use SmoothCollapse');

  // Dynamic lists & toasts avoid FLIP/popLayout warping
  assert.ok(!/^\s*layout\s*$/m.test(scannerPreviewSrc), 'ScannerPreview rows must not use bare layout prop');
  assert.ok(!scannerPreviewSrc.includes('mode="popLayout"'), 'ScannerPreview must not use mode="popLayout"');
  assert.ok(!/^\s*layout\s*$/m.test(primitivesSrc), 'ToastItem must not use bare layout prop');
  assert.ok(!tradesViewSrc.includes('mode="popLayout"'), 'TradesView must not use mode="popLayout"');
  assert.ok(!tradeDetailSrc.includes('mode="popLayout"'), 'TradeDetailContent ladder must not use mode="popLayout"');
});



