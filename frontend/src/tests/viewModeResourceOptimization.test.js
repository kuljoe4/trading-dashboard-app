import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import {
  getClientStreamProfile,
  getSimplifiedHistoryInitialLimit,
} from '../utils/viewMode.js';

describe('View Mode Resource Footprint Optimizations', () => {
  test('DashboardView gates unused selectors, 60s timer, fetches, and memos by view mode', () => {
    const src = fs.readFileSync(path.join(__dirname, '../views/DashboardView.jsx'), 'utf-8');
    assert.ok(src.includes('EMPTY_DASHBOARD_ARR'), 'Uses stable frozen empty array sentinel for gated selectors');
    assert.ok(src.includes('needScanner = redPct < 25'), 'Gates scanner subscriptions in 25%+ reduced modes');
    assert.ok(src.includes('needAnalytics = redPct < 50'), 'Gates analytics subscriptions in 50%+ reduced modes');
    assert.ok(src.includes('if (!needsTodaysPnl) return undefined;'), 'Disables 60s timer when todaysPnl is not rendered');
    assert.ok(src.includes('if (!needsPeriodicHistory || typeof fetchTradeHistory !== \'function\') return;'), 'Skips periodic trade history fetches in 50%/90%/95% modes');
    assert.ok(src.includes('if (!isBalancedOrCleaner && typeof fetchAnalytics === \'function\')'), 'Skips analytics fetch in 50%–95% modes');
  });

  test('HistoryView uses lean cursor batches without counts in 70%–95% simplified modes and re-hydrates full history on upgrade', () => {
    const src = fs.readFileSync(path.join(__dirname, '../views/HistoryView.jsx'), 'utf-8');
    assert.ok(src.includes('EMPTY_HISTORY_ARR'), 'Uses stable empty sentinel for gated selectors');
    assert.ok(src.includes('usePromotionEvents({ mode: lifetimeMode, enabled: !isSimplifiedHistory })'), 'Disables promotion events fetch in simplified modes');
    assert.ok(src.includes('if (isSimplifiedHistory || presetsLoadedRef.current) return undefined'), 'Skips presets fetch in simplified modes');
    assert.ok(src.includes('hydratedFullHistoryRef'), 'Hydrates sessions, analytics, and full history on demand when leaving simplified mode');
    assert.ok(src.includes('if (isSimplifiedHistory) return EMPTY_HISTORY_ARR;'), 'Short-circuits heavy session-join and orphan memos in simplified modes');
    assert.ok(src.includes('includeCounts: false'), 'Skips 6-way Postgres count scan in simplified modes');
    assert.ok(src.includes('fetchMoreTradeHistory'), 'Wires cursor-based Load older pagination in SimplifiedHistoryView');
  });

  test('SettingsView skips startup checklist and key fetches in 90%/95% modes and hydrates on demand', () => {
    const src = fs.readFileSync(path.join(__dirname, '../views/SettingsView.jsx'), 'utf-8');
    assert.ok(src.includes('loadedKeysRef'), 'Tracks lazy key hydration');
    assert.ok(src.includes('loadedChecklistRef'), 'Tracks lazy startup checklist hydration');
    assert.ok(src.includes('if (!isSimplifiedSettings && !loadedChecklistRef.current)'), 'Skips startup checklist diagnostic ping in simplified modes');
  });

  test('StrategyDetailView defers log fetch and regex parsing in 50%+ mode until Log tab is active', () => {
    const src = fs.readFileSync(path.join(__dirname, '../views/StrategyDetailView.jsx'), 'utf-8');
    assert.ok(src.includes("if (isBalancedOrCleaner && activeTab !== 'decisions') return;"), 'Defers fetchLogs until Log tab is opened in 50%+');
    assert.ok(src.includes("if (isBalancedOrCleaner && activeTab !== 'decisions') return [];"), 'Skips heavy log regex parsing while on Rules/Perf tabs in 50%+');
  });

  test('getClientStreamProfile and getSimplifiedHistoryInitialLimit map all 6 view modes accurately', () => {
    assert.deepEqual(getClientStreamProfile('full'), {
      viewMode: 'full',
      scannerEnabled: true,
      logsEnabled: true,
      monitoringEnabled: true,
    });
    assert.deepEqual(getClientStreamProfile('streamlined'), {
      viewMode: 'streamlined',
      scannerEnabled: true,
      logsEnabled: true,
      monitoringEnabled: true,
    });
    assert.deepEqual(getClientStreamProfile('balanced'), {
      viewMode: 'balanced',
      scannerEnabled: true,
      logsEnabled: false,
      monitoringEnabled: false,
    });
    for (const mode of ['focused', 'clean', 'minimal']) {
      assert.deepEqual(getClientStreamProfile(mode), {
        viewMode: mode,
        scannerEnabled: false,
        logsEnabled: false,
        monitoringEnabled: false,
      });
    }
    assert.equal(getSimplifiedHistoryInitialLimit('minimal'), 45);
    assert.equal(getSimplifiedHistoryInitialLimit('clean'), 60);
    assert.equal(getSimplifiedHistoryInitialLimit('focused'), 75);
    assert.equal(getSimplifiedHistoryInitialLimit('balanced'), null);
    assert.equal(getSimplifiedHistoryInitialLimit('full'), null);
  });

  test('trading store syncs WS client profile, trims unused RAM, and guards prewarm/reconnect/switch fetches', () => {
    const src = fs.readFileSync(path.join(__dirname, '../store/trading.js'), 'utf-8');
    assert.ok(src.includes("type: 'set_client_profile'"), 'Sends set_client_profile over WS on connect and view mode changes');
    assert.ok(src.includes('if (!nextProfile.scannerEnabled && !hasScannerInterest)'), 'Releases unused scannerResults RAM when entering simplified mode');
    assert.ok(src.includes('if (!nextProfile.logsEnabled)'), 'Releases unused logs RAM in 50%–95% modes');
    assert.ok(src.includes("if (!includeCounts) reqParams.includeCounts = 'false'"), 'Passes includeCounts=false query param for lean history fetches');
    assert.ok(src.includes('if (pagesFetched === 0 && includeCounts)'), 'Preserves existing tradeHistoryCounts when includeCounts=false');
    assert.ok(src.includes('if (reductionPct < 50 && (now - lastAuxFetchTs > 60000'), 'Skips heavy WS-open aux REST bursts in 50%–95% modes');
  });

  test('SimplifiedHistoryView exposes Load older control when server hasMore pages', () => {
    const src = fs.readFileSync(path.join(__dirname, '../components/simplified/SimplifiedHistoryView.jsx'), 'utf-8');
    assert.ok(src.includes('data-testid="simplified-history-load-more"'), 'Renders cursor Load older button at end of loaded pages');
  });

  test('Session list uses compact SQL JSONB projection with lazy full-config modal hydration and instant monitoring_update', () => {
    const apiSrc = fs.readFileSync(path.join(__dirname, '../api/client.js'), 'utf-8');
    assert.ok(apiSrc.includes("compact: '1'"), 'Requests compact session list by default');
    assert.ok(apiSrc.includes('getConfig: (id) => apiInstance.get(`/session/${id}/config`)'), 'Exposes on-demand session config fetch');

    const modalSrc = fs.readFileSync(path.join(__dirname, '../views/history/SessionDetailsModal.jsx'), 'utf-8');
    assert.ok(modalSrc.includes('session?._configTrimmed'), 'Detects trimmed session rows');
    assert.ok(modalSrc.includes('getConfig(session.id)'), 'Hydrates full config JSON when modal opens on older session');

    const storeSrc = fs.readFileSync(path.join(__dirname, '../store/trading.js'), 'utf-8');
    assert.ok(storeSrc.includes('hydrateMonitoring'), 'Requests immediate monitoring hydration on 50% -> Full switch');
    assert.ok(storeSrc.includes("d.type === 'monitoring_update'"), 'Applies immediate monitoring_update frames');

    const svcSrc = fs.readFileSync(path.join(__dirname, '../../../backend/node/src/trading/session.service.ts'), 'utf-8');
    assert.ok(svcSrc.includes('_configTrimmed: true'), 'Marks compact older session rows as trimmed');
    assert.ok(svcSrc.includes("session.config->>'scan_interval'"), 'Projects lightweight JSONB fields directly in Postgres SQL');
    assert.ok(svcSrc.includes('async getSessionConfig(id: string)'), 'Provides engine-scoped getSessionConfig endpoint');
  });
});
