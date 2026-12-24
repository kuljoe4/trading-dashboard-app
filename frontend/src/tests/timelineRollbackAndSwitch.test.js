import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  diffSingleStrategyConfig,
  computeStrategyConfigDiffs,
  comparePresets,
  buildSelectivePresetPatch,
} from '../utils/configDiff.js';
import {
  buildPromotionEventPayload,
  normalizePromotionEvent,
} from '../utils/promotionTimeline.js';
import {
  evaluatePostChangeHealth,
  parseRollbackFieldValue,
  buildTimelineRollbackPlan,
  extractWhatIfTradeVectors,
  simulateTimelineWhatIf,
  evaluateCompulsoryCycleLock,
} from '../utils/timelineRollback.js';
import { createResumeBarrier } from '../utils/resumeSyncGuard.js';
import { readFileOrModuleTree } from './_readModuleTree.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const readRepoFile = (relPath) => readFileOrModuleTree(path.join(repoRoot, relPath));

// ---------------------------------------------------------------------------
// 1. Dynamic R:R Ratchets & Full Config Diff Capture
// ---------------------------------------------------------------------------

test('diffSingleStrategyConfig captures primary & switched Dynamic R:R Ratchets, knife ratchets, and real SL/symbol keys', () => {
  const prev = {
    strategy_label: 'Momentum Alpha',
    tp_mode: 'dynamic_rr_switch',
    live_rr_sequence: [1, 2, 4],
    exit_rr_sequence: [0, 1, 2],
    peak_rr_switch_threshold: 2.5,
    peak_rr_switch_count: 2,
    switched_sl_distance_pct: 1.5,
    switched_live_rr_sequence: [1.5, 3, 5],
    switched_exit_rr_sequence: [0.5, 1.5, 3],
    exit_signals_override_ratchet: false,
    knife_auto_ratchet_be_rr: 0.8,
    knife_auto_ratchet_lock_rr: 1.5,
    sl_lookback_period: 12,
    max_trades_24h: 10,
    symbols: ['BTCUSDT', 'ETHUSDT'],
    api_secret: 'super_secret_1',
  };
  const next = {
    ...prev,
    live_rr_sequence: [0.8, 1.8, 3.5],
    exit_rr_sequence: [0, 0.9, 2.2],
    peak_rr_switch_threshold: 3.0,
    peak_rr_switch_count: 3,
    switched_sl_distance_pct: 1.2,
    switched_live_rr_sequence: [1.2, 2.5, 4.5],
    switched_exit_rr_sequence: [0.4, 1.4, 2.8],
    exit_signals_override_ratchet: true,
    knife_auto_ratchet_be_rr: 0.6,
    knife_auto_ratchet_lock_rr: 1.2,
    sl_lookback_period: 18,
    max_trades_24h: 15,
    symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    api_secret: 'super_secret_2',
  };

  const changes = diffSingleStrategyConfig(prev, next, { maxItems: 40 });
  const byField = new Map(changes.map((c) => [c.field, c]));

  assert.equal(byField.get('live_rr_sequence')?.before, '1R, 2R, 4R');
  assert.equal(byField.get('live_rr_sequence')?.after, '0.8R, 1.8R, 3.5R');
  assert.equal(byField.get('exit_rr_sequence')?.before, '0R, 1R, 2R');
  assert.equal(byField.get('exit_rr_sequence')?.after, '0R, 0.9R, 2.2R');
  assert.equal(byField.get('peak_rr_switch_threshold')?.after, '3R');
  assert.equal(byField.get('peak_rr_switch_count')?.after, '3');
  assert.equal(byField.get('switched_sl_distance_pct')?.after, '1.2%');
  assert.equal(byField.get('switched_live_rr_sequence')?.after, '1.2R, 2.5R, 4.5R');
  assert.equal(byField.get('switched_exit_rr_sequence')?.after, '0.4R, 1.4R, 2.8R');
  assert.equal(byField.get('exit_signals_override_ratchet')?.after, 'On');
  assert.equal(byField.get('knife_auto_ratchet_be_rr')?.after, '0.6R');
  assert.equal(byField.get('knife_auto_ratchet_lock_rr')?.after, '1.2R');
  assert.equal(byField.get('sl_lookback_period')?.after, '18');
  assert.equal(byField.get('max_trades_24h')?.after, '15');
  assert.equal(byField.get('symbols')?.before, '2 symbols');
  assert.equal(byField.get('symbols')?.after, '3 symbols');
  assert.equal(byField.has('api_secret'), false, 'Secrets must never enter config diffs');
});

test('buildPromotionEventPayload & normalizePromotionEvent preserve structured Dynamic R:R changes on promote/demote', () => {
  const payload = buildPromotionEventPayload({
    item: { strategyLabel: 'Alpha', qualifiesForPromotion: true, netPnl: 120, winRate: 60, profitFactor: 1.8, tradesCount: 14 },
    action: 'promote',
    riskPlan: { currentRiskPerTrade: 0.5, nextRiskPerTrade: 1.0, currentMaxTotalRisk: 2, nextMaxTotalRisk: 4, multiplier: 2 },
    tunePlan: {
      hasChange: true,
      summary: 'RR Ladder 1R/2R/4R→0.8R/2R/4R',
      changes: [
        { field: 'live_rr_sequence', label: 'RR Ratchet Triggers', category: 'exit', before: '1R, 2R, 4R', after: '0.8R, 2R, 4R' },
      ],
    },
    mode: 'paper',
  });

  assert.equal(payload.action, 'promote');
  assert.equal(payload.changes.length, 1);
  assert.equal(payload.changes[0].field, 'live_rr_sequence');

  const normalized = normalizePromotionEvent(payload);
  assert.equal(normalized.action, 'promote');
  assert.equal(normalized.changes.length, 1);
  assert.equal(normalized.changes[0].before, '1R, 2R, 4R');
  assert.equal(normalized.changes[0].after, '0.8R, 2R, 4R');
});

// ---------------------------------------------------------------------------
// 2. Preset Comparison & Selective Patch Engine
// ---------------------------------------------------------------------------

test('comparePresets diffs base strategy, Dynamic R:R ratchets, variants, and excludes secrets', () => {
  const left = {
    name: 'Conservative Paper',
    config: {
      trading_mode: 'paper',
      risk_pct_per_trade: 0.5,
      max_total_risk_pct: 2,
      sl_distance_pct: 1.5,
      live_rr_sequence: [1, 2, 4],
      exit_rr_sequence: [0, 1, 2],
      api_key: 'left_secret',
      strategy_variants: [
        { strategy_label: 'Breakout V1', risk_pct_per_trade: 0.5, sl_distance_pct: 1.2 },
        { strategy_label: 'OnlyLeft V2', risk_pct_per_trade: 0.4 },
      ],
    },
  };
  const right = {
    name: 'Aggressive Live',
    config: {
      trading_mode: 'live',
      risk_pct_per_trade: 1.0,
      max_total_risk_pct: 2,
      sl_distance_pct: 2.0,
      live_rr_sequence: [0.8, 1.8, 3.5],
      exit_rr_sequence: [0, 0.8, 2.0],
      api_key: 'right_secret',
      strategy_variants: [
        { strategy_label: 'Breakout V1', risk_pct_per_trade: 1.0, sl_distance_pct: 1.2 },
        { strategy_label: 'OnlyRight V3', risk_pct_per_trade: 0.8 },
      ],
    },
  };

  const res = comparePresets(left, right);
  assert.equal(res.identical, false);
  assert.ok(res.baseChanges.some((c) => c.field === 'risk_pct_per_trade' && c.before === '0.5%' && c.after === '1%'));
  assert.ok(res.baseChanges.some((c) => c.field === 'live_rr_sequence'));
  assert.ok(!res.baseChanges.some((c) => c.field === 'api_key'));
  assert.ok(res.sameFields.some((f) => f.field === 'max_total_risk_pct'));

  const v1 = res.variantComparisons.find((v) => v.label === 'Breakout V1');
  assert.equal(v1?.status, 'changed');
  assert.equal(v1?.changes.length, 1);
  assert.equal(res.variantComparisons.find((v) => v.label === 'OnlyLeft V2')?.status, 'only_left');
  assert.equal(res.variantComparisons.find((v) => v.label === 'OnlyRight V3')?.status, 'only_right');

  const patch = buildSelectivePresetPatch(right.config, ['risk_pct_per_trade', 'live_rr_sequence', 'api_key', '__proto__']);
  assert.equal(patch.risk_pct_per_trade, 1.0);
  assert.deepEqual(patch.live_rr_sequence, [0.8, 1.8, 3.5]);
  assert.equal('api_key' in patch, false);
});

// ---------------------------------------------------------------------------
// 3. Timeline Rollback & What-If Sliders Engine
// ---------------------------------------------------------------------------

test('parseRollbackFieldValue & buildTimelineRollbackPlan restore prior Dynamic R:R Ratchets and multi-step history safely', () => {
  assert.deepEqual(parseRollbackFieldValue('switched_live_rr_sequence', '1.5R, 3R, 5R'), {
    ok: true,
    value: [1.5, 3, 5],
  });
  assert.equal(parseRollbackFieldValue('symbols', '4 symbols').manualOnly, true);
  assert.equal(parseRollbackFieldValue('api_key', 'abc').ok, false);
  assert.equal(parseRollbackFieldValue('<script>', '1').ok, false);

  const ev1 = {
    id: 'ev-1',
    action: 'config_change',
    strategyLabel: 'Alpha',
    mode: 'paper',
    timestamp: 1000,
    changes: [
      { field: 'live_rr_sequence', label: 'RR Ratchet Triggers', category: 'exit', before: '1R, 2R, 4R', after: '0.8R, 1.8R, 3.5R' },
      { field: 'sl_distance_pct', label: 'Stop Loss %', category: 'exit', before: '2%', after: '1.5%' },
    ],
  };
  const ev2 = {
    id: 'ev-2',
    action: 'config_change',
    strategyLabel: 'Alpha',
    mode: 'paper',
    timestamp: 2000,
    changes: [
      { field: 'sl_distance_pct', label: 'Stop Loss %', category: 'exit', before: '1.5%', after: '1.1%' },
      { field: 'max_open_trades', label: 'Max Open Trades', category: 'risk', before: '3', after: '5' },
    ],
  };

  const activeConfig = {
    strategy_label: 'Alpha',
    live_rr_sequence: [0.8, 1.8, 3.5],
    sl_distance_pct: 1.1,
    max_open_trades: 5,
  };

  const singlePlan = buildTimelineRollbackPlan({
    event: ev1,
    allStrategyEvents: [ev1, ev2],
    scope: 'revert_single',
    activeConfig,
    presets: [],
  });
  assert.equal(singlePlan.canRollback, true);
  assert.deepEqual(singlePlan.activePatch.live_rr_sequence, [1, 2, 4]);
  assert.equal(singlePlan.activePatch.sl_distance_pct, 2);
  assert.equal(singlePlan.activePatch.max_open_trades, undefined);
  assert.equal(singlePlan.auditPayload.action, 'config_change');

  const pointPlan = buildTimelineRollbackPlan({
    event: ev1,
    allStrategyEvents: [ev1, ev2],
    scope: 'rollback_to_point',
    activeConfig,
    presets: [],
  });
  assert.equal(pointPlan.canRollback, true);
  assert.equal(pointPlan.activePatch.sl_distance_pct, 2);
  assert.equal(pointPlan.activePatch.max_open_trades, 3);
  assert.deepEqual(pointPlan.activePatch.live_rr_sequence, [1, 2, 4]);
});

test('evaluatePostChangeHealth & simulateTimelineWhatIf compute accurate What-If stats fast', () => {
  const degraded = evaluatePostChangeHealth({
    priorOutcome: { netPnl: 180, winRate: 62, profitFactor: 1.9, tradesCount: 12, pnlPerDay: 25 },
    postOutcome: { netPnl: -95, winRate: 35, profitFactor: 0.6, tradesCount: 8, pnlPerDay: -14 },
    deltas: { winRateDelta: -27, pnlPerDayDelta: -39 },
  });
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.recommendRollback, true);

  const now = Date.now();
  const trades = [
    { id: 't1', strategy_label: 'Alpha', paper_mode: true, status: 'CLOSED', pnl: -40, risk_usdt: 40, mae_r: 1.0, mfe_r: 0.4, exit_ts: now - 50000 },
    { id: 't2', strategy_label: 'Alpha', paper_mode: true, status: 'CLOSED', pnl: -40, risk_usdt: 40, mae_r: 0.9, mfe_r: 0.2, exit_ts: now - 40000 },
    { id: 't3', strategy_label: 'Alpha', paper_mode: true, status: 'CLOSED', pnl: -40, risk_usdt: 40, mae_r: 0.6, mfe_r: 0.5, exit_ts: now - 30000 },
    { id: 't4', strategy_label: 'Alpha', paper_mode: true, status: 'CLOSED', pnl: 120, risk_usdt: 40, mae_r: 0.3, mfe_r: 3.4, exit_ts: now - 20000 },
  ];

  const vectors = extractWhatIfTradeVectors({
    trades,
    sessions: [],
    strategyLabel: 'Alpha',
    mode: 'paper',
    tierStartMs: now - 100000,
    tierEndMs: now,
  });
  assert.equal(vectors.length, 4);

  const baseline = simulateTimelineWhatIf({
    vectors,
    priorOutcome: { pnlPerDay: 20, tradesPerDay: 2 },
    tierDurationMs: 2 * 24 * 60 * 60 * 1000,
    params: { riskScale: 1, slScale: 1, tpCapR: 0, maxLossStreak: 0 },
  });
  assert.equal(baseline.actualNetPnl, 0);
  assert.equal(baseline.simNetPnl, 0);

  const halfRisk = simulateTimelineWhatIf({
    vectors,
    priorOutcome: { pnlPerDay: 20, tradesPerDay: 2 },
    tierDurationMs: 2 * 24 * 60 * 60 * 1000,
    params: { riskScale: 0.5, slScale: 1, tpCapR: 0, maxLossStreak: 2 },
  });
  assert.ok(halfRisk.cooledTrades >= 1, 'Loss-streak guard must cool trade after 2 consecutive losses');
  assert.ok(halfRisk.simMaxDd < baseline.actualMaxDd, 'Defensive sizing + loss-streak guard must reduce max drawdown');
});

test('evaluateCompulsoryCycleLock enforces hard review lock until remaining cycle time finishes', () => {
  const locked = evaluateCompulsoryCycleLock({
    waitFullCycle: true,
    strictWaitFullCycle: true,
    cycleStatus: { isCycleComplete: false, remainingMs: 48 * 3600 * 1000, cycleEndMs: Date.now() + 48 * 3600 * 1000 },
  });
  assert.equal(locked.locked, true);
  assert.equal(locked.isMidCycle, true);

  const unlocked = evaluateCompulsoryCycleLock({
    waitFullCycle: true,
    strictWaitFullCycle: true,
    cycleStatus: { isCycleComplete: true, remainingMs: 0 },
  });
  assert.equal(unlocked.locked, false);

  const softOnly = evaluateCompulsoryCycleLock({
    waitFullCycle: true,
    strictWaitFullCycle: false,
    cycleStatus: { isCycleComplete: false, remainingMs: 10000 },
  });
  assert.equal(softOnly.locked, false);
});

// ---------------------------------------------------------------------------
// 4. Resume Barrier & Live <-> Paper Anti-Rush Contracts
// ---------------------------------------------------------------------------

test('createResumeBarrier rejects stale pre-resume TCP-buffered status frames lacking _resumeSeq', () => {
  const barrier = createResumeBarrier({ maxBarrierMs: 2200 });
  // Establish connected clock before sleeping at t = 10_000
  assert.equal(barrier.shouldAcceptFrame({ type: 'status', _serverTs: 10_000, _seq: 1 }, 10_000).accept, true);

  // User wakes up 5 minutes later at t = 310_000
  barrier.beginResume(310_000);

  // An old OS-buffered status from 10_500 (5 min ago) without _resumeSeq must NOT unlock the barrier
  assert.deepEqual(
    barrier.shouldAcceptFrame({ type: 'status', _serverTs: 10_500, _seq: 2 }, 310_050),
    { accept: false, reason: 'stale_buffered_status_during_barrier' }
  );

  // Fresh _resumeSeq echo unlocks cleanly
  const fresh = barrier.shouldAcceptFrame({ type: 'status', _resumeSeq: 1, _serverTs: 310_200, _seq: 99 }, 310_200);
  assert.equal(fresh.accept, true);
  assert.equal(fresh.unlocked, true);
});

test('Store, Dashboard, Promotion Panel, and ConfigModal wire rollback, compulsory lock, preset compare, and switch/resume guards', () => {
  const storeSrc = readRepoFile('frontend/src/store/trading.js');
  assert.match(storeSrc, /createResumeBarrier\(\{\s*maxBarrierMs:\s*2200\s*\}\)/);
  assert.match(storeSrc, /inFlightAuxRequests/);
  assert.match(storeSrc, /if \(get\(\)\.isThrottled \|\| get\(\)\.isEngineSwitching\) return;/);
  assert.match(storeSrc, /const mustAcceptRest = !get\(\)\.initialStatusLoaded \|\| get\(\)\.isEngineSwitching;/);
  assert.match(storeSrc, /isUnconfirmedEmptyResumeStatus/);

  const dashSrc = readRepoFile('frontend/src/views/DashboardView.jsx');
  assert.match(dashSrc, /if \(!useTradingStore\.getState\(\)\.isEngineSwitching\)/);

  const panelSrc = readRepoFile('frontend/src/components/PastWeekPromotionPanel.jsx');
  assert.match(panelSrc, /data-testid="compulsory-wait-cycle-toggle"/);
  assert.match(panelSrc, /data-testid="confirm-compulsory-cycle-lock-banner"/);
  assert.match(panelSrc, /onRollbackEvent=\{onRollbackEvent\}/);

  const timelineSrc = readRepoFile('frontend/src/components/PromotionTimelinePanel.jsx');
  assert.match(timelineSrc, /data-testid="timeline-rollback-modal"/);
  assert.match(timelineSrc, /data-testid="rollback-compulsory-lock-banner"/);
  assert.match(timelineSrc, /TimelineWhatIfLab/);

  const configModalSrc = readRepoFile('frontend/src/components/ConfigModal.jsx');
  assert.match(configModalSrc, /PresetDiffCompareModal/);
  assert.match(configModalSrc, /testId="presets-search-open-btn"/);
  assert.match(configModalSrc, /testId="presets-search-expanded-bar"/);
  assert.match(configModalSrc, /doneTestId="presets-search-done-btn"/);
  assert.match(configModalSrc, /testId="signals-search-open-btn"/);
  assert.match(configModalSrc, /data-testid="presets-compare-open-btn"/);
  assert.match(configModalSrc, /data-testid="presets-compare-selected-btn"/);
  assert.match(configModalSrc, /handleRollbackTimelineFromModal/);
  assert.match(configModalSrc, /rollbackPlan\?\.canRollback/);
  assert.match(configModalSrc, /flattenedPatch\[`signal_params_\$\{k\}`\]/);
  assert.doesNotMatch(configModalSrc, /hidden xs:inline">Compare</);
  assert.match(configModalSrc, /from 'zustand\/shallow'/);
  assert.match(configModalSrc, /updateConfig: state\.updateConfig,[\s\S]*?\}\),\s*shallow\)/);
  assert.match(configModalSrc, /const EMPTY_ARRAY = Object\.freeze\(\[\]\)/);

  const inlineSearchSrc = readRepoFile('frontend/src/components/InlineExpandableSearch.jsx');
  assert.match(inlineSearchSrc, /data-search-trigger="true"/);
  assert.match(inlineSearchSrc, /requestAnimationFrame/);
  assert.match(inlineSearchSrc, /e\.key === 'Escape'/);
  assert.match(inlineSearchSrc, /e\.key === 'Enter'/);

  const mainSrc = readRepoFile('frontend/src/main.jsx');
  assert.match(mainSrc, /\[data-search-trigger="true"\]/);

  const decisionLogSrc = readRepoFile('frontend/src/components/DecisionLog.jsx');
  assert.match(decisionLogSrc, /InlineSearchBar/);
  assert.match(decisionLogSrc, /testId="decision-log-search-open-btn"/);

  const strategyDetailSrc = readRepoFile('frontend/src/views/StrategyDetailView.jsx');
  assert.match(strategyDetailSrc, /InlineSearchBar/);
  assert.match(strategyDetailSrc, /testId="strategy-reasons-search-open-btn"/);

  const symbolPickerSrc = readRepoFile('frontend/src/components/SymbolCatalogPicker.jsx');
  assert.match(symbolPickerSrc, /InlineSearchBar/);
  assert.match(symbolPickerSrc, /testId="symbol-picker-search-open-btn"/);

  const tradesViewSrc = readRepoFile('frontend/src/views/TradesView.jsx');
  assert.match(tradesViewSrc, /InlineSearchBar/);
  assert.match(tradesViewSrc, /testId="trades-search-open-btn"/);

  const compareModalSrc = readRepoFile('frontend/src/components/PresetDiffCompareModal.jsx');
  assert.match(compareModalSrc, /wasOpenRef/);
  assert.match(compareModalSrc, /pointer-events-auto/);
  assert.match(compareModalSrc, /data-vaul-no-drag/);
  assert.match(compareModalSrc, /flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y/);
  assert.match(compareModalSrc, /\[content-visibility:auto\]/);
  assert.match(compareModalSrc, /snapshotActiveRef/);
  assert.match(compareModalSrc, /w-full h-full sm:max-w-4xl/);

  const historySrc = readRepoFile('frontend/src/views/HistoryView.jsx');
  assert.match(historySrc, /InlineSearchBar/);
  assert.match(historySrc, /testId="history-search-open-btn"/);
  assert.match(historySrc, /testId="session-filter-search-open-btn"/);
  assert.match(historySrc, /handleRollbackTimelineEvent/);
  assert.match(historySrc, /rollbackPlan\?\.canRollback/);
  assert.match(historySrc, /computeStrategyConfigDiffs/);
});
