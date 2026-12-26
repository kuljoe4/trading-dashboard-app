import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import api, { initializeAuth, presetsAPI } from '../api/client.js';
import {
  normalizeTradingMode,
  getAvailableCopyTargetModes,
  stripTrailingModeSuffix,
  buildModeConvertedPresetPayload,
} from '../utils/presetModeCopy.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(TEST_DIR, '..');
const frontendPath = (...parts) => path.join(FRONTEND_ROOT, ...parts);

test('getAvailableCopyTargetModes handles single-engine and dual-engine modes accurately', () => {
  const singlePaper = getAvailableCopyTargetModes({ currentMode: 'paper', isDualEngine: false });
  assert.deepEqual(singlePaper.map((m) => m.id), ['live', 'testnet']);
  assert.equal(singlePaper.every((m) => m.isCrossEngine === false), true);

  const singleMixed = getAvailableCopyTargetModes({
    currentMode: null,
    isDualEngine: false,
    includeCurrentForMixed: true,
  });
  assert.deepEqual(singleMixed.map((m) => m.id), ['live', 'testnet', 'paper']);

  const dualOnPaper = getAvailableCopyTargetModes({
    currentMode: 'paper',
    isDualEngine: true,
    activeEngine: 'paper',
  });
  assert.equal(dualOnPaper.length, 1);
  assert.equal(dualOnPaper[0].id, 'live');
  assert.equal(dualOnPaper[0].targetEngine, 'live');
  assert.equal(dualOnPaper[0].isCrossEngine, true);

  const dualOnLive = getAvailableCopyTargetModes({
    currentMode: 'live',
    isDualEngine: true,
    activeEngine: 'live',
  });
  assert.equal(dualOnLive.length, 1);
  assert.equal(dualOnLive[0].id, 'paper');
  assert.equal(dualOnLive[0].targetEngine, 'paper');
  assert.equal(dualOnLive[0].isCrossEngine, true);
});

test('stripTrailingModeSuffix avoids stacking mode tags across repeated mode copies', () => {
  assert.equal(stripTrailingModeSuffix('14 50 ema 5m (Paper)'), '14 50 ema 5m');
  assert.equal(stripTrailingModeSuffix('14 50 ema 5m (Live)'), '14 50 ema 5m');
  assert.equal(stripTrailingModeSuffix('14 50 ema 5m [Testnet]'), '14 50 ema 5m');
  assert.equal(stripTrailingModeSuffix('14 50 ema 5m'), '14 50 ema 5m');
});

test('buildModeConvertedPresetPayload converts mode safely, isolates variants, and avoids overwrites', () => {
  const baseConfig = {
    strategy_label: 'Base Strat',
    trading_mode: 'paper',
    paper_mode: true,
    scan_interval: '5m',
    risk_pct_per_trade: 0.5,
    slippage_warning_threshold: 0.005,
    strategy_variants: [{ strategy_label: 'Sibling Variant', risk_pct_per_trade: 1 }],
  };

  // 1. Same-engine copy (Paper -> Live) tags name cleanly and strips sibling variants
  const sameEngine = buildModeConvertedPresetPayload({
    sourceConfig: baseConfig,
    sourceName: '14 50 ema 5m (Paper)',
    targetMode: 'live',
    existingTargetNames: ['14 50 ema 5m (Paper)'],
    isCrossEngine: false,
  });
  assert.equal(sameEngine.name, '14 50 ema 5m (Live)');
  assert.equal(sameEngine.config.strategy_label, '14 50 ema 5m (Live)');
  assert.equal(sameEngine.config.trading_mode, 'live');
  assert.equal(sameEngine.config.paper_mode, false);
  assert.equal(sameEngine.config.slippage_warning_threshold, 0.005);
  assert.equal('strategy_variants' in sameEngine.config, false);

  // 2. Collision in same-engine deduplicates cleanly without overwriting
  const collidingSameEngine = buildModeConvertedPresetPayload({
    sourceConfig: baseConfig,
    sourceName: '14 50 ema 5m (Paper)',
    targetMode: 'live',
    existingTargetNames: ['14 50 ema 5m (Live)'],
    isCrossEngine: false,
  });
  assert.notEqual(collidingSameEngine.name, '14 50 ema 5m (Live)');
  assert.match(collidingSameEngine.name, /14 50 ema 5m \(Live\)/);

  // 3. Cross-engine copy (Paper DB -> Live DB) keeps exact clean name if available
  const crossEngineClean = buildModeConvertedPresetPayload({
    sourceConfig: baseConfig,
    sourceName: '14 50 ema 5m',
    targetMode: 'live',
    existingTargetNames: ['Other Live Strat'],
    isCrossEngine: true,
  });
  assert.equal(crossEngineClean.name, '14 50 ema 5m');
  assert.equal(crossEngineClean.config.trading_mode, 'live');
  assert.equal(crossEngineClean.config.paper_mode, false);

  // 4. Variant copy with fallbackBase merges overrides cleanly onto base and converts mode
  const variantCopy = buildModeConvertedPresetPayload({
    sourceConfig: { strategy_label: 'Fast Variant', risk_pct_per_trade: 0.25 },
    fallbackBase: baseConfig,
    sourceName: 'Fast Variant',
    targetMode: 'testnet',
    existingTargetNames: [],
    isCrossEngine: false,
  });
  assert.equal(variantCopy.name, 'Fast Variant (Testnet)');
  assert.equal(variantCopy.config.trading_mode, 'testnet');
  assert.equal(variantCopy.config.paper_mode, false);
  assert.equal(variantCopy.config.risk_pct_per_trade, 0.25);
  assert.equal(variantCopy.config.scan_interval, '5m');
  assert.equal('strategy_variants' in variantCopy.config, false);
});

test('presetsAPI routes list and save to the requested target engine in dual-engine mode', async (t) => {
  initializeAuth();
  const originalAdapter = api.defaults.adapter;
  t.after(() => {
    api.defaults.adapter = originalAdapter;
  });

  const captured = [];
  api.defaults.adapter = async (request) => {
    captured.push({
      method: request.method,
      url: request.url,
      baseURL: request.baseURL,
      engineHeader: request.headers?.['X-Trading-Engine'],
      data: request.data ? JSON.parse(request.data) : null,
    });
    return {
      config: request,
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: JSON.stringify([]),
    };
  };

  await presetsAPI.list({ engineMode: 'paper' });
  await presetsAPI.save('My Live Copy', { trading_mode: 'live', paper_mode: false }, { overwrite: false, engineMode: 'live' });

  assert.equal(captured[0].baseURL, '/paper-engine');
  assert.equal(captured[0].engineHeader, 'paper');
  assert.equal(captured[1].baseURL, '');
  assert.equal(captured[1].engineHeader, 'live');
  assert.equal(captured[1].data.name, 'My Live Copy');
  assert.equal(captured[1].data.overwrite, false);
});

test('PresetItem, PresetsTab, and ConfigModal wire CopyToModeControl for presets, variants, and bulk selection', () => {
  const presetItemSrc = fs.readFileSync(frontendPath('components/config/PresetItem.jsx'), 'utf8');
  const presetsTabSrc = fs.readFileSync(frontendPath('components/config/tabs/PresetsTab.jsx'), 'utf8');
  const configModalSrc = fs.readFileSync(frontendPath('components/ConfigModal.jsx'), 'utf8');

  assert.ok(presetItemSrc.includes('preset-item-copy-mode-'), 'PresetItem must render Copy to Mode control');
  assert.ok(presetsTabSrc.includes('presets-tools-copy-to-mode'), 'PresetsTab Tools drawer must render Copy to Mode control');
  assert.ok(presetsTabSrc.includes('presets-bulk-copy-to-mode'), 'PresetsTab bulk bar must render Copy to Mode control');
  assert.ok(configModalSrc.includes('variant-ribbon-copy-to-mode'), 'ConfigModal variant ribbon must render Copy to Mode control');
  assert.ok(configModalSrc.includes('handleCopyPresetToMode'), 'ConfigModal must define handleCopyPresetToMode');
  assert.ok(configModalSrc.includes('handleCopySelectedPresetsToMode'), 'ConfigModal must define handleCopySelectedPresetsToMode');
  assert.equal(normalizeTradingMode({ trading_mode: 'live' }), 'live');
  assert.equal(normalizeTradingMode({ paper_mode: true }), 'paper');
});
