import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENTRY_SIGNAL_GROUPS,
  getEntrySignalGroup,
  getExclusiveEntryGroup,
  toggleEntrySignalWithExclusivity,
  trimExclusiveGroupToSingle,
  groupSignalsForDisplay,
} from '../utils/entrySignalGroups.js';
import { readFileOrModuleTree } from './_readModuleTree.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const configModalSource = readFileOrModuleTree(path.resolve(__dirname, '../components/ConfigModal.jsx'));
const signalCardsSource = fs.readFileSync(path.resolve(__dirname, '../components/config/SignalCards.jsx'), 'utf8');

test('every signal declared in ConfigModal SIGNALS belongs to an entry signal group', () => {
  const match = configModalSource.match(/const SIGNALS = \[([\s\S]*?)\n\]/);
  assert.ok(match, 'Could not locate SIGNALS array in ConfigModal.jsx');
  const keys = [...match[1].matchAll(/\['([a-z0-9_]+)',/g)].map((m) => m[1]);
  assert.ok(keys.length >= 20, `Expected >=20 signals, got ${keys.length}`);

  for (const key of keys) {
    assert.ok(getEntrySignalGroup(key), `Signal "${key}" is missing from ENTRY_SIGNAL_GROUPS`);
  }
});

test('exclusive regime groups contain the expected overlapping filters', () => {
  assert.equal(getExclusiveEntryGroup('adx')?.id, 'trend_regime');
  assert.equal(getExclusiveEntryGroup('efficiency_ratio')?.id, 'trend_regime');
  assert.equal(getExclusiveEntryGroup('choppiness')?.id, 'trend_regime');
  assert.equal(getExclusiveEntryGroup('ema_slope')?.id, 'trend_regime');

  assert.equal(getExclusiveEntryGroup('relative_volume')?.id, 'vol_regime');
  assert.equal(getExclusiveEntryGroup('atr_percentile')?.id, 'vol_regime');

  assert.equal(getExclusiveEntryGroup('vwap_filter')?.id, 'value_band');
  assert.equal(getExclusiveEntryGroup('noise_band')?.id, 'value_band');

  // Entry triggers & MA structure stay multi-select
  assert.equal(getExclusiveEntryGroup('macd_impulse'), null);
  assert.equal(getExclusiveEntryGroup('ema_dual'), null);
  assert.equal(getExclusiveEntryGroup('htf_breakout'), null);
});

test('selecting a signal in an exclusive group replaces siblings and their layers while preserving other groups', () => {
  const prev = {
    signal_logic: 'all',
    enabled_signals: ['macd_impulse', 'ema_dual', 'adx', 'adx_2', 'relative_volume', 'vwap_filter'],
    signal_timeframes: {
      macd_impulse: '5m',
      ema_dual: '5m',
      adx: '1h',
      adx_2: '4h',
      relative_volume: '1h',
      vwap_filter: '1h',
    },
    required_signals: ['adx'],
    exit_signals: [],
  };

  const next = toggleEntrySignalWithExclusivity(prev, 'efficiency_ratio', false);

  assert.deepEqual(next.enabled_signals, [
    'macd_impulse',
    'ema_dual',
    'relative_volume',
    'vwap_filter',
    'efficiency_ratio',
  ]);
  assert.equal(next.signal_timeframes.adx, undefined);
  assert.equal(next.signal_timeframes.adx_2, undefined);
  assert.equal(next.signal_timeframes.efficiency_ratio, 'default');
  assert.equal(next.signal_timeframes.relative_volume, '1h');
  assert.equal(next.signal_timeframes.vwap_filter, '1h');
  assert.deepEqual(next.required_signals, []);
});

test('swapping an exclusive signal in combo mode preserves its Required role', () => {
  const prev = {
    signal_logic: 'combo',
    enabled_signals: ['macd_impulse', 'noise_band'],
    signal_timeframes: { macd_impulse: '5m', noise_band: '1h' },
    required_signals: ['noise_band'],
  };

  const next = toggleEntrySignalWithExclusivity(prev, 'vwap_filter', false);
  assert.deepEqual(next.enabled_signals, ['macd_impulse', 'vwap_filter']);
  assert.deepEqual(next.required_signals, ['vwap_filter']);
});

test('toggling off an active exclusive signal allows 0 selected in that group', () => {
  const prev = {
    enabled_signals: ['macd_impulse', 'relative_volume'],
    signal_timeframes: { macd_impulse: '5m', relative_volume: '1h' },
    required_signals: ['relative_volume'],
  };

  const next = toggleEntrySignalWithExclusivity(prev, 'relative_volume', true);
  assert.deepEqual(next.enabled_signals, ['macd_impulse']);
  assert.equal(next.signal_timeframes.relative_volume, undefined);
  assert.deepEqual(next.required_signals, []);
});

test('multi-select trigger groups allow combining multiple signals simultaneously', () => {
  const prev = {
    enabled_signals: ['macd_impulse', 'ema_dual'],
    signal_timeframes: { macd_impulse: '5m', ema_dual: '5m' },
  };

  const next = toggleEntrySignalWithExclusivity(prev, 'macd_divergence', false);
  assert.deepEqual(next.enabled_signals, ['macd_impulse', 'ema_dual', 'macd_divergence']);
  assert.equal(next.signal_timeframes.macd_divergence, 'default');
});

test('trimExclusiveGroupToSingle resolves legacy multi-stacked configs to the chosen signal', () => {
  const legacyCfg = {
    enabled_signals: [
      'macd_impulse',
      'adx',
      'efficiency_ratio',
      'choppiness',
      'ema_slope',
      'ema_slope_2',
      'relative_volume',
      'atr_percentile',
    ],
    signal_timeframes: {
      macd_impulse: '5m',
      adx: '1h',
      efficiency_ratio: '1h',
      choppiness: '1h',
      ema_slope: '1h',
      ema_slope_2: '4h',
      relative_volume: '1h',
      atr_percentile: '1h',
    },
    required_signals: ['choppiness', 'macd_impulse'],
  };

  const trimmed = trimExclusiveGroupToSingle(legacyCfg, 'trend_regime', 'efficiency_ratio');
  assert.deepEqual(trimmed.enabled_signals, [
    'macd_impulse',
    'efficiency_ratio',
    'relative_volume',
    'atr_percentile',
  ]);
  assert.equal(trimmed.signal_timeframes.adx, undefined);
  assert.equal(trimmed.signal_timeframes.choppiness, undefined);
  assert.equal(trimmed.signal_timeframes.ema_slope, undefined);
  assert.equal(trimmed.signal_timeframes.ema_slope_2, undefined);
  assert.equal(trimmed.signal_timeframes.efficiency_ratio, '1h');
  assert.deepEqual(trimmed.required_signals, ['macd_impulse']);
});

test('groupSignalsForDisplay partitions signals into ordered groups and tracks active items', () => {
  const sample = [
    ['macd_impulse', 'MACD Impulse', 'desc'],
    ['adx', 'ADX Trend Strength', 'desc'],
    ['choppiness', 'Choppiness Index', 'desc'],
    ['vwap_filter', 'VWAP Filter', 'desc'],
    ['future_custom_sig', 'Future Custom', 'desc'],
  ];
  const sections = groupSignalsForDisplay(sample, new Set(['adx', 'choppiness', 'macd_impulse']));
  assert.deepEqual(
    sections.map((s) => s.id),
    ['trend_regime', 'value_band', 'momentum_triggers', 'other'],
  );
  assert.equal(sections[0].exclusive, true);
  assert.equal(sections[0].activeItems.length, 2);
  assert.equal(sections[1].exclusive, true);
  assert.equal(sections[1].activeItems.length, 0);
  assert.equal(sections[2].exclusive, false);
  assert.equal(sections[2].activeItems.length, 1);
  assert.equal(sections[3].id, 'other');
});

test('ConfigModal and SignalCards wire grouped exclusive entry selection cleanly', () => {
  assert.match(configModalSource, /toggleEntrySignalWithExclusivity/);
  assert.match(configModalSource, /trimExclusiveGroupToSingle/);
  assert.match(configModalSource, /groupSignalsForDisplay/);
  assert.match(configModalSource, /onTrimExclusiveGroup=\{handleTrimExclusiveGroup\}/);
  assert.match(signalCardsSource, /selectionMode = 'multi'/);
  assert.match(signalCardsSource, /single-select group/);
  assert.ok(ENTRY_SIGNAL_GROUPS.filter((g) => g.exclusive).length === 3);
});
