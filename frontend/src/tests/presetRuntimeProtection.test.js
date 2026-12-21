import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildPresetRuntimeContext,
  resolvePresetRuntimeStatus,
  partitionSelectedPresetsForDeletion,
  filterAndGroupPresets,
} from '../utils/presetFiltering.js';
import { readFileOrModuleTree } from './_readModuleTree.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const makePreset = (name, mode = 'live', extra = {}) => ({
  name,
  config: {
    trading_mode: mode,
    paper_mode: mode === 'paper',
    strategy_label: name,
    ...extra,
  },
});

test('resolvePresetRuntimeStatus accurately distinguishes running base, running variant, paused variant, open trades, and idle library presets', () => {
  const ctx = buildPresetRuntimeContext({
    sessionActive: true,
    sessionPaused: false,
    pausedStrategies: ['PausedVar', 'PausedWithTrade'],
    activeTrades: [
      { symbol: 'BTCUSDT', strategy_label: 'PausedWithTrade' },
      { symbol: 'ETHUSDT', strategy_label: 'RunningBase' },
    ],
    liveConfig: {
      trading_mode: 'live',
      paper_mode: false,
      strategy_label: 'RunningBase',
      strategy_variants: [
        { strategy_label: 'RunningVar' },
        { strategy_label: 'PausedVar' },
        { strategy_label: 'PausedWithTrade' },
      ],
    },
    selectedEngine: 'live',
    sessionList: [
      {
        id: 'other-paper-sess',
        status: 'active',
        trading_mode: 'paper',
        strategyLabel: 'OtherSessionStrat',
      },
      {
        id: 'stale-old-sess',
        status: 'stopped',
        endTime: null,
        trading_mode: 'live',
        strategyLabel: 'StaleHistoryStrat',
      },
    ],
    strategyId: 'live-sess-1',
  });

  // 1. Running Base: running, unremovable & undeletable, shows open trade count
  const baseSt = resolvePresetRuntimeStatus('RunningBase', ctx);
  assert.equal(baseSt.runtimeState, 'running');
  assert.equal(baseSt.isRunningBase, true);
  assert.equal(baseSt.openTradesCount, 1);
  assert.equal(baseSt.canDelete, false);
  assert.equal(baseSt.isBaseLocked, true);
  assert.equal(baseSt.isProtected, true);
  assert.match(baseSt.deleteLockReason, /open trade/i);

  // 2. Running Variant (not paused): cannot remove from variants OR delete from DB
  const runVarSt = resolvePresetRuntimeStatus('RunningVar', ctx);
  assert.equal(runVarSt.runtimeState, 'running');
  assert.equal(runVarSt.isRunningVariant, true);
  assert.equal(runVarSt.canRemoveVariant, false);
  assert.equal(runVarSt.canDelete, false);
  assert.equal(runVarSt.isProtected, true);
  assert.match(runVarSt.removeLockReason, /pause/i);

  // 3. Paused Variant with 0 open trades: CAN remove from active variants, protected from DB delete until unattached
  const pausedVarSt = resolvePresetRuntimeStatus('PausedVar', ctx);
  assert.equal(pausedVarSt.runtimeState, 'paused');
  assert.equal(pausedVarSt.isRunningVariant, true);
  assert.equal(pausedVarSt.isStrategyPaused, true);
  assert.equal(pausedVarSt.canRemoveVariant, true);
  assert.equal(pausedVarSt.canDelete, false);
  assert.match(pausedVarSt.deleteLockReason, /remove from variants/i);

  // 4. Paused Variant WITH open trade: still locked from removal AND deletion until trade is closed
  const pausedTradeSt = resolvePresetRuntimeStatus('PausedWithTrade', ctx);
  assert.equal(pausedTradeSt.runtimeState, 'paused');
  assert.equal(pausedTradeSt.openTradesCount, 1);
  assert.equal(pausedTradeSt.canRemoveVariant, false);
  assert.equal(pausedTradeSt.canDelete, false);
  assert.match(pausedTradeSt.removeLockReason, /open trade/i);

  // 5. Strategy running in another active session is protected
  const otherSessSt = resolvePresetRuntimeStatus('OtherSessionStrat', ctx);
  assert.equal(otherSessSt.runtimeState, 'running');
  assert.equal(otherSessSt.isOtherRunningSession, true);
  assert.equal(otherSessSt.canDelete, false);

  // 6. Stale historical session (status !== 'active' even if endTime is null) is NOT falsely flagged running
  const staleSt = resolvePresetRuntimeStatus('StaleHistoryStrat', ctx);
  assert.equal(staleSt.runtimeState, 'idle');
  assert.equal(staleSt.canDelete, true);
  assert.equal(staleSt.isProtected, false);

  // 7. Unused idle library preset CAN be deleted even while a live session is active!
  const idleSt = resolvePresetRuntimeStatus('UnusedLibraryPreset', ctx);
  assert.equal(idleSt.runtimeState, 'idle');
  assert.equal(idleSt.canRemoveVariant, true);
  assert.equal(idleSt.canDelete, true);
  assert.equal(idleSt.isProtected, false);
});

test('sessionPaused marks running strategies as session_paused and allows removing zero-trade variants', () => {
  const ctx = buildPresetRuntimeContext({
    sessionActive: true,
    sessionPaused: true,
    pausedStrategies: [],
    activeTrades: [],
    liveConfig: {
      trading_mode: 'paper',
      paper_mode: true,
      strategy_label: 'PaperBase',
      strategy_variants: [{ strategy_label: 'PaperVar' }],
    },
    selectedEngine: 'paper',
  });

  const baseSt = resolvePresetRuntimeStatus('PaperBase', ctx);
  assert.equal(baseSt.runtimeState, 'session_paused');
  assert.equal(baseSt.shortStatusLabel, 'Session Paused');
  assert.equal(baseSt.canDelete, false);

  const varSt = resolvePresetRuntimeStatus('PaperVar', ctx);
  assert.equal(varSt.runtimeState, 'session_paused');
  assert.equal(varSt.canRemoveVariant, true);
  assert.equal(varSt.canDelete, false);
});

test('partitionSelectedPresetsForDeletion cleanly splits removable vs protected presets', () => {
  const ctx = buildPresetRuntimeContext({
    sessionActive: true,
    liveConfig: {
      trading_mode: 'live',
      strategy_label: 'BaseLive',
      strategy_variants: [{ strategy_label: 'VarLive' }],
    },
  });

  const map = new Map([
    ['BaseLive', resolvePresetRuntimeStatus('BaseLive', ctx)],
    ['VarLive', resolvePresetRuntimeStatus('VarLive', ctx)],
    ['IdleOne', resolvePresetRuntimeStatus('IdleOne', ctx)],
    ['IdleTwo', resolvePresetRuntimeStatus('IdleTwo', ctx)],
  ]);

  const { deletable, blocked } = partitionSelectedPresetsForDeletion(
    new Set(['BaseLive', 'IdleOne', 'VarLive', 'IdleTwo']),
    map
  );

  assert.deepEqual(deletable, ['IdleOne', 'IdleTwo']);
  assert.deepEqual(blocked.map((b) => b.name), ['BaseLive', 'VarLive']);
  assert.ok(blocked.every((b) => typeof b.reason === 'string' && b.reason.length > 0));
});

test('filterAndGroupPresets supports searching by runtime status keywords (running, paused, locked, idle)', () => {
  const presets = [
    makePreset('BaseStrat', 'live'),
    makePreset('PausedStrat', 'live'),
    makePreset('IdleStrat', 'paper'),
  ];
  const ctx = buildPresetRuntimeContext({
    sessionActive: true,
    pausedStrategies: ['PausedStrat'],
    liveConfig: {
      trading_mode: 'live',
      strategy_label: 'BaseStrat',
      strategy_variants: [{ strategy_label: 'PausedStrat' }],
    },
  });
  const runtimeStatusByName = new Map(
    presets.map((p) => [p.name, resolvePresetRuntimeStatus(p, ctx)])
  );

  const pausedRes = filterAndGroupPresets(presets, {
    search: 'paused',
    runtimeStatusByName,
  });
  assert.deepEqual(pausedRes.items.map((p) => p.name), ['PausedStrat']);

  const idleRes = filterAndGroupPresets(presets, {
    search: 'idle',
    runtimeStatusByName,
  });
  assert.deepEqual(idleRes.items.map((p) => p.name), ['IdleStrat']);

  const lockedRes = filterAndGroupPresets(presets, {
    search: 'locked',
    runtimeStatusByName,
  });
  assert.deepEqual(lockedRes.items.map((p) => p.name), ['BaseStrat', 'PausedStrat']);
});

test('dual-engine counterpart snapshot locks strategies running/paused/in-trade on the other engine and matches inner strategy_label aliases', () => {
  const ctx = buildPresetRuntimeContext({
    sessionActive: true,
    sessionPaused: false,
    selectedEngine: 'paper',
    liveConfig: {
      trading_mode: 'paper',
      paper_mode: true,
      strategy_label: 'PaperBase',
      strategy_variants: [],
    },
    otherEngineSnapshot: {
      mode: 'live',
      sessionActive: true,
      sessionPaused: false,
      pausedStrategies: ['LivePausedVar'],
      activeTrades: [{ symbol: 'BTCUSDT', strategy_label: '3 9 ema 1d' }],
      config: {
        trading_mode: 'live',
        paper_mode: false,
        strategy_label: '3 9 ema 1d',
        strategy_variants: [{ strategy_label: 'LivePausedVar' }],
      },
    },
  });

  // Live Base is detected as Live Running + 1 open trade + undeletable while viewing Paper!
  const liveBaseSt = resolvePresetRuntimeStatus(makePreset('3 9 ema 1d', 'live'), ctx);
  assert.equal(liveBaseSt.runtimeState, 'running');
  assert.equal(liveBaseSt.runningMode, 'live');
  assert.equal(liveBaseSt.openTradesCount, 1);
  assert.equal(liveBaseSt.canDelete, false);
  assert.equal(liveBaseSt.isProtected, true);

  // Live Paused Variant is detected as Live Paused + undeletable while viewing Paper
  const livePausedSt = resolvePresetRuntimeStatus(makePreset('LivePausedVar', 'live'), ctx);
  assert.equal(livePausedSt.runtimeState, 'paused');
  assert.equal(livePausedSt.shortStatusLabel, 'Live Paused');
  assert.equal(livePausedSt.canDelete, false);
  assert.match(livePausedSt.deleteLockReason, /switch to Live mode/i);

  // Imported/renamed preset whose inner strategy_label matches a running strategy is also protected
  const aliasPreset = {
    name: 'My Renamed Copy',
    config: { trading_mode: 'live', strategy_label: '3 9 ema 1d' },
  };
  const aliasSt = resolvePresetRuntimeStatus(aliasPreset, ctx);
  assert.equal(aliasSt.runtimeState, 'running');
  assert.equal(aliasSt.canDelete, false);
  assert.equal(aliasSt.openTradesCount, 1);
});

test('ConfigModal, PresetsTab, PresetItem, client.js, and backend controller wire all edge-case guards', () => {
  const configModalPath = path.resolve(__dirname, '../components/ConfigModal.jsx');
  const clientPath = path.resolve(__dirname, '../api/client.js');
  const controllerPath = path.resolve(__dirname, '../../../backend/node/src/trading/presets.controller.ts');
  const src = readFileOrModuleTree(configModalPath);
  const clientSrc = readFileOrModuleTree(clientPath);
  const controllerSrc = readFileOrModuleTree(controllerPath);

  assert.ok(src.includes('buildPresetRuntimeContext('), 'ConfigModal builds runtime context from store state');
  assert.ok(src.includes('resolvePresetRuntimeStatus('), 'ConfigModal resolves per-preset runtime status');
  assert.ok(src.includes('partitionSelectedPresetsForDeletion('), 'ConfigModal partitions selected presets for bulk delete');
  assert.ok(src.includes('bulkDeleteConfirmState'), 'Bulk preset deletion uses explicit confirmation modal');
  assert.ok(src.includes('otherEngineSnapshot'), 'ConfigModal reads counterpart dual-engine snapshot');
  assert.ok(src.includes('preservedRunningCount'), 'loadPreset preserves running/in-trade variants during active sessions');
  assert.ok(src.includes('Base Strategy Locked'), 'loadPreset and promoteVariantToBaseByIndex guard open trades on running Base');
  assert.ok(src.includes('data-testid={`preset-status-${preset.name}`}'), 'PresetItem renders live/paused/idle status indicator');
  assert.ok(src.includes('data-testid={`preset-lock-badge-${preset.name}`}'), 'PresetItem renders lock indicator for protected running base/variant');
  assert.ok(src.includes('resolveChartIntervalForStrategy(preset.config'), 'PresetItem displays execution timeframe');
  assert.ok(src.includes('data-testid="presets-session-runtime-summary"'), 'PresetsTab shows session running/paused summary');
  assert.ok(src.includes('if (rt && !rt.canRemoveVariant)'), 'toggleVariant guards against removing running or in-trade variants');
  assert.ok(src.includes('if (rt && !rt.canDelete)'), 'deletePreset enforces per-preset protection instead of blanket session lock');

  // Slash-containing preset names (e.g. "LLN Low-Risk Impulse 1h/5m") use query-param routing
  assert.ok(clientSrc.includes("if (String(name || '').includes('/'))"), 'client.js routes slash preset names via query param');
  assert.ok(controllerSrc.includes('deletePresetByQuery'), 'PresetsController exposes query-param DELETE route for slash names');
  assert.ok(controllerSrc.includes('patchPresetByQuery'), 'PresetsController exposes query-param PATCH route for slash names');
  assert.ok(controllerSrc.includes('currently attached to an active session'), 'PresetsController blocks deleting presets attached to active sessions');
});
