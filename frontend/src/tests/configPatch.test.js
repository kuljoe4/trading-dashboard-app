import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeConfigPatch,
  applyConfigPatch,
  isLikelyPartialConfigPatch,
} from '../utils/configPatch.js';
import {
  createSessionAPI,
  presetsAPI,
  sessionConfigAllowedKeys,
} from '../api/client.js';

const baseConfig = {
  strategy_label: 'Top 0.1% 1h 2.7sl',
  scan_interval: '1h',
  discovery_mode: 'top_movers',
  trading_mode: 'paper',
  paper_mode: true,
  enabled_signals: ['ema_dual', 'htf_breakout'],
  signal_logic: 'AND',
  signal_params: {
    ema_dual: { fast_period: 9, slow_period: 21, direction: 'both' },
    htf_breakout: { lookback: 20 },
  },
  signal_timeframes: {
    ema_dual: '1h',
    htf_breakout: '4h',
  },
  scanner_weights: {
    momentum: 0.5,
    volatility: 0.3,
    trend: 0.2,
  },
  sl_type: 'fixed',
  sl_distance_pct: 2.7,
  tp_mode: 'rr_sequence',
  risk_pct_per_trade: 1.5,
  max_open_trades: 3,
  strategy_variants: [
    {
      strategy_label: 'Scalp 5m',
      scan_interval: '5m',
      sl_distance_pct: 1.2,
      risk_pct_per_trade: 0.75,
      signal_params: {
        rsi: { period: 14, oversold: 30 },
      },
    },
  ],
};

test('isLikelyPartialConfigPatch distinguishes partial patches from full exports', () => {
  assert.equal(
    isLikelyPartialConfigPatch({
      sl_distance_pct: 3.0,
      signal_params: { ema_dual: { fast_period: 12 } },
    }),
    true,
  );
  assert.equal(isLikelyPartialConfigPatch({}), true);
  assert.equal(isLikelyPartialConfigPatch(baseConfig), false);
  assert.equal(isLikelyPartialConfigPatch(['not', 'an', 'object']), false);
});

test('analyzeConfigPatch deep-merges maps, supports null key deletion, preserves omitted fields and variants', () => {
  const patch = {
    sl_distance_pct: 3.1,
    signal_params: {
      ema_dual: { fast_period: 12 },
      htf_breakout: null,
    },
    scanner_weights: {
      momentum: 0.65,
    },
    nonexistent_key: 'should_be_ignored',
  };

  const analysis = analyzeConfigPatch(baseConfig, patch, {
    allowedKeys: sessionConfigAllowedKeys,
  });

  assert.equal(analysis.error, null);
  assert.equal(analysis.patchedKeyCount, 3);
  assert.deepEqual(analysis.unknownKeys, ['nonexistent_key']);
  assert.equal(analysis.preservedVariantsCount, 1);
  assert.equal(analysis.mergedConfig.strategy_label, 'Top 0.1% 1h 2.7sl');
  assert.equal(analysis.mergedConfig.sl_distance_pct, 3.1);
  assert.equal(analysis.mergedConfig.risk_pct_per_trade, 1.5);
  assert.deepEqual(analysis.mergedConfig.signal_params, {
    ema_dual: { fast_period: 12, slow_period: 21, direction: 'both' },
  });
  assert.deepEqual(analysis.mergedConfig.scanner_weights, {
    momentum: 0.65,
    volatility: 0.3,
    trend: 0.2,
  });
  assert.equal(analysis.mergedConfig.strategy_variants.length, 1);
  assert.equal(analysis.mergedConfig.strategy_variants[0].strategy_label, 'Scalp 5m');
});

test('analyzeConfigPatch targets a specific variant without altering base strategy', () => {
  const analysis = analyzeConfigPatch(
    baseConfig,
    {
      sl_distance_pct: 1.6,
      signal_params: { rsi: { oversold: 25 } },
      strategy_variants: [{ strategy_label: 'Illegal Nested Variant' }],
    },
    {
      allowedKeys: sessionConfigAllowedKeys,
      targetStrategyLabel: 'Scalp 5m',
    },
  );

  assert.equal(analysis.error, null);
  assert.equal(analysis.resolvedTarget, 'variant');
  assert.equal(analysis.targetLabel, 'Scalp 5m');
  assert.deepEqual(analysis.ignoredVariantKeys, ['strategy_variants']);
  assert.equal(analysis.mergedConfig.sl_distance_pct, 2.7);
  assert.equal(analysis.mergedConfig.strategy_variants[0].sl_distance_pct, 1.6);
  assert.deepEqual(analysis.mergedConfig.strategy_variants[0].signal_params, {
    rsi: { period: 14, oversold: 25 },
  });
  assert.equal(analysis.mergedConfig.strategy_variants[0].strategy_variants, undefined);
});

test('applyConfigPatch strips prototype-pollution keys and syncs trading_mode/paper_mode', () => {
  const malicious = JSON.parse(
    '{"trading_mode":"live","__proto__":{"polluted":true},"signal_params":{"constructor":{"bad":1},"ema_dual":{"fast_period":7}}}',
  );
  const merged = applyConfigPatch(baseConfig, malicious, {
    allowedKeys: sessionConfigAllowedKeys,
  });

  assert.equal(({}).polluted, undefined);
  assert.equal(merged.trading_mode, 'live');
  assert.equal(merged.paper_mode, false);
  assert.deepEqual(merged.signal_params.ema_dual, {
    fast_period: 7,
    slow_period: 21,
    direction: 'both',
  });
});

test('sessionAPI.patch sends sanitized patch payload with patch: true and optional target_strategy_label', async () => {
  const calls = [];
  const fakeApi = {
    patch: async (url, body) => {
      calls.push({ url, body });
      return { data: { status: 'updated' } };
    },
  };

  const api = createSessionAPI(fakeApi);
  await api.patch(
    'session-123',
    { sl_distance_pct: 2.9, unknown_field: 'drop_me' },
    { targetStrategyLabel: 'Scalp 5m' },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/session/session-123');
  assert.deepEqual(calls[0].body, {
    config: { sl_distance_pct: 2.9 },
    patch: true,
    target_strategy_label: 'Scalp 5m',
  });
});

test('presetsAPI exposes patch method and ConfigModal wires end-to-end patching', () => {
  assert.equal(typeof presetsAPI.patch, 'function');

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const modalSrc = fs.readFileSync(
    path.resolve(__dirname, '../components/ConfigModal.jsx'),
    'utf8',
  );
  assert.match(modalSrc, /analyzeConfigPatch/);
  assert.match(modalSrc, /isLikelyPartialConfigPatch/);
  assert.match(modalSrc, /sessionAPI\.patch/);
  assert.match(modalSrc, /Patch & Save Live/);
  assert.match(modalSrc, /Patch \(Merge\)/);
  assert.match(modalSrc, /Replace All/);
  assert.match(modalSrc, /expandedHelpMap\.paste_overlay_help/);
});
