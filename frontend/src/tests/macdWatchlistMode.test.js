import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeSessionConfig } from '../api/client.js';
import { getWatchlistScopeDescriptor, generateSmartStrategyName } from '../utils/smartStrategyNaming.js';
import { readFileOrModuleTree } from './_readModuleTree.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('sanitizeSessionConfig preserves dynamic and static MACD Div/Conv watchlist fields', () => {
  const payload = sanitizeSessionConfig({
    discovery_mode: 'macd_div_conv',
    watchlist_rotate_mode: 'macd_div_conv',
    macd_watchlist_ranking_enabled: true,
    macd_watchlist_interval: '1h',
    macd_watchlist_mode: 'regular',
    macd_watchlist_min_score: 65,
    macd_watchlist_pivot_window: 3,
    macd_watchlist_follow_direction: true,
    macd_watchlist_require_pattern: true,
  });

  assert.equal(payload.discovery_mode, 'macd_div_conv');
  assert.equal(payload.watchlist_rotate_mode, 'macd_div_conv');
  assert.equal(payload.macd_watchlist_ranking_enabled, true);
  assert.equal(payload.macd_watchlist_interval, '1h');
  assert.equal(payload.macd_watchlist_mode, 'regular');
  assert.equal(payload.macd_watchlist_min_score, 65);
  assert.equal(payload.macd_watchlist_pivot_window, 3);
  assert.equal(payload.macd_watchlist_follow_direction, true);
  assert.equal(payload.macd_watchlist_require_pattern, true);
});

test('smartStrategyNaming describes MACD Div/Conv dynamic and static watchlists clearly', () => {
  const dynamicSolo = getWatchlistScopeDescriptor({
    global_scanner_enabled: true,
    watchlist_size: 1,
    watchlist_offset: 0,
    discovery_mode: 'macd_div_conv',
    macd_watchlist_follow_direction: true,
  });
  assert.equal(dynamicSolo.mode, 'dynamic_solo');
  assert.match(dynamicSolo.badge, /MACD Div\/Conv/i);
  assert.match(dynamicSolo.subtitle, /pattern direction/i);

  const dynamicMulti = getWatchlistScopeDescriptor({
    global_scanner_enabled: true,
    watchlist_size: 15,
    discovery_mode: 'macd_div_conv',
    macd_watchlist_follow_direction: true,
  });
  assert.match(dynamicMulti.badge, /Top 15 MACD Div\/Conv/);

  const staticRanked = getWatchlistScopeDescriptor({
    global_scanner_enabled: false,
    symbols: ['BTCUSDT', 'ETHUSDT'],
    macd_watchlist_ranking_enabled: true,
    macd_watchlist_follow_direction: true,
  });
  assert.equal(staticRanked.isStatic, true);
  assert.match(staticRanked.badge, /MACD Div\/Conv/);
  assert.match(staticRanked.subtitle, /Pattern Dir/i);

  const smartName = generateSmartStrategyName({
    global_scanner_enabled: true,
    watchlist_size: 1,
    discovery_mode: 'macd_div_conv',
    scan_interval: '15m',
    enabled_signals: ['macd_div_conv'],
  });
  assert.match(smartName, /MACD/i);
});

test('ConfigModal, WatchlistManager, SmartNamingAndScope, and trading store wire MACD Div/Conv for dynamic and static watchlists', () => {
  const configModalSrc = readFileOrModuleTree(path.resolve(__dirname, '../components/ConfigModal.jsx'));
  const watchlistMgrSrc = fs.readFileSync(path.resolve(__dirname, '../components/WatchlistManager.jsx'), 'utf8');
  const scopeSelectorSrc = fs.readFileSync(path.resolve(__dirname, '../components/config/SmartNamingAndScope.jsx'), 'utf8');
  const tradingSrc = fs.readFileSync(path.resolve(__dirname, '../store/trading.js'), 'utf8');

  assert.match(configModalSrc, /value:\s*'macd_div_conv'/);
  assert.match(configModalSrc, /id="scan_macd_ranking"/);
  assert.match(configModalSrc, /SchedulerMacdQueue/);
  assert.match(configModalSrc, /macd_watchlist_follow_direction/);

  assert.match(watchlistMgrSrc, /id:\s*'macd_div_conv'/);
  assert.match(watchlistMgrSrc, /Static Watchlist MACD Div\/Conv Direction/);
  assert.match(watchlistMgrSrc, /getMacdRanks/);

  assert.match(scopeSelectorSrc, /macd_div_conv_1/);
  assert.match(scopeSelectorSrc, /macd_watchlist_follow_direction/);

  assert.match(tradingSrc, /rotateMode === 'macd_div_conv'/);
  assert.match(tradingSrc, /macd_watchlist_follow_direction:\s*true/);
});
