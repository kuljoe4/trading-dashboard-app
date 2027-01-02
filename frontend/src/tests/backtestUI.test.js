import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSessionAPI, sanitizeSessionConfig } from '../api/client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Backtest API & UI Integration', () => {
  it('correctly creates backtest API request with sanitized config payload', async () => {
    let capturedUrl = '';
    let capturedBody = null;

    const mockAxios = {
      post: async (url, body) => {
        capturedUrl = url;
        capturedBody = body;
        return {
          data: {
            totalTrades: 12,
            wins: 8,
            losses: 4,
            winRate: 66.67,
            totalPnl: 450.25,
            pnlPct: 4.5,
            profitFactor: 2.1,
            maxDrawdown: 120.50,
            maxDrawdownPct: 1.2,
            sharpeRatio: 1.85,
            expectancy: 37.52,
            startingBalance: 10000,
            endingBalance: 10450.25,
            totalFees: 18.20,
            executionTimeMs: 150,
            trades: [],
            equityCurve: [],
          },
        };
      },
    };

    const api = createSessionAPI(mockAxios);
    const result = await api.backtest({
      config: {
        trading_mode: 'backtest',
        scan_interval: '5m',
        risk_pct_per_trade: 1.5,
        unallowed_field: 'should_be_stripped',
      },
      symbols: ['BTCUSDT', 'ETHUSDT'],
      days: 14,
      startingBalance: 10000,
    });

    assert.equal(capturedUrl, '/session/backtest');
    assert.equal(capturedBody.days, 14);
    assert.equal(capturedBody.startingBalance, 10000);
    assert.deepEqual(capturedBody.symbols, ['BTCUSDT', 'ETHUSDT']);
    assert.equal(capturedBody.config.trading_mode, 'backtest');
    assert.equal(capturedBody.config.scan_interval, '5m');
    assert.equal(capturedBody.config.unallowed_field, undefined);
    assert.equal(result.data.totalTrades, 12);
  });

  it('sanitizes backtest config parameters cleanly', () => {
    const raw = {
      trading_mode: 'backtest',
      scan_interval: '15m',
      risk_pct_per_trade: 2.0,
      invalidKey: 'test',
    };

    const sanitized = sanitizeSessionConfig(raw);
    assert.equal(sanitized.trading_mode, 'backtest');
    assert.equal(sanitized.scan_interval, '15m');
    assert.equal(sanitized.risk_pct_per_trade, 2.0);
    assert.equal(sanitized.invalidKey, undefined);
  });

  it('uses SymbolCatalogPicker, mobile-safe 3-step layout, and human-readable signal labels in BacktestPanel', () => {
    const panelSrc = fs.readFileSync(path.resolve(__dirname, '../components/BacktestPanel.jsx'), 'utf8');
    const historySrc = fs.readFileSync(path.resolve(__dirname, '../views/HistoryView.jsx'), 'utf8');

    assert.ok(
      panelSrc.includes("import { SymbolCatalogPicker } from './SymbolCatalogPicker'") &&
      panelSrc.includes('<SymbolCatalogPicker'),
      'BacktestPanel must embed SymbolCatalogPicker so users select pairs just like Static Watchlist'
    );
    assert.ok(
      panelSrc.includes('1. Choose Strategy') &&
      panelSrc.includes('2. Select Pairs to Test') &&
      panelSrc.includes('3. Simulation Settings'),
      'BacktestPanel must present a clear 3-step configuration workflow'
    );
    assert.ok(
      panelSrc.includes('grid grid-cols-3 sm:inline-flex'),
      'BacktestPanel strategy source switcher must use a 3-column mobile grid to prevent horizontal overflow'
    );
    assert.ok(
      panelSrc.includes('formatSignalLabel'),
      'BacktestPanel must format internal signal keys into human-readable labels'
    );
    assert.ok(
      !historySrc.includes('title={activeViewTab === \'backtest\' ? "Strategy Backtest Engine"'),
      'HistoryView should use a concise Backtest title so mobile ViewHeader does not truncate to STR...'
    );

    // Regression checks for Equity Curve overflow & orphan Fees & Speed card
    const analyticsSrc = fs.readFileSync(path.resolve(__dirname, '../components/Analytics.jsx'), 'utf8');
    assert.ok(
      !panelSrc.includes('className="h-[220px] w-full pt-1 min-w-0"'),
      'BacktestPanel must NOT wrap <EquityCurve> in a fixed h-[220px] div that causes the SVG plot to overflow into the card below'
    );
    assert.ok(
      analyticsSrc.includes('hideAxes ? "h-full" : "h-auto"') &&
      analyticsSrc.includes('className="w-full h-full overflow-hidden block"'),
      'EquityCurve must size naturally when header is shown and clip its SVG cleanly'
    );
    assert.ok(
      panelSrc.includes('bt-desktop-summary') && panelSrc.includes('grid-cols-2 @min-[700px]/summary:grid-cols-4') && panelSrc.includes('label="Loss Streak"') && panelSrc.includes('label="Fees & Speed"'),
      'Desktop KPI grid must use two or four columns by available width and include loss streak and fees'
    );
    assert.ok(
      panelSrc.includes('backtestStream') &&
      panelSrc.includes('scaleX(') &&
      panelSrc.includes('handleCancelBacktest'),
      'BacktestPanel must stream real-time progress using GPU-composited scaleX bar and cancel support'
    );
  });

  it('streams NDJSON backtest progress frames and delivers final result via backtestStream', async () => {
    const origFetch = globalThis.fetch;
    const progressFrames = [];
    const encoder = new TextEncoder();

    const chunks = [
      encoder.encode('{"type":"ping","ts":1700000000000}\n'),
      encoder.encode('{"type":"progress","phase":"fetching","pct":20,"symbol":"BTCUSDT","symbolsDone":1,"symbolsTotal":2,"barsProcessed":0,"barsTotal":100,"tradesClosed":0,"openPositions":0,"runningPnl":0,"elapsedMs":120,"etaMs":null}\n'),
      encoder.encode('{"type":"progress","phase":"simulating","pct":75,"symbolsDone":2,"symbolsTotal":2,"barsProcessed":65,"barsTotal":100,"tradesClosed":4,"openPositions":1,"runningPnl":82.5,"elapsedMs":420,"etaMs":150}\n'),
      encoder.encode('{"type":"result","data":{"totalTrades":5,"wins":4,"losses":1,"winRate":80,"totalPnl":110.25}}\n'),
    ];

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => {
          let idx = 0;
          return {
            read: async () => (idx < chunks.length ? { value: chunks[idx++], done: false } : { value: undefined, done: true }),
            releaseLock: () => {},
          };
        },
      },
    });

    try {
      const api = createSessionAPI({ defaults: { baseURL: '' }, post: async () => ({ data: {} }) });
      const data = await api.backtestStream(
        { symbols: ['BTCUSDT', 'ETHUSDT'], days: 7, config: { scan_interval: '5m' } },
        { onProgress: (f) => progressFrames.push(f) }
      );
      assert.equal(progressFrames.length, 2);
      assert.equal(progressFrames[0].phase, 'fetching');
      assert.equal(progressFrames[1].tradesClosed, 4);
      assert.equal(data.totalTrades, 5);
      assert.equal(data.totalPnl, 110.25);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('persists, loads, deletes, and clears completed backtest runs via backtestHistory', async () => {
    const store = new Map();
    const origStorage = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };

    try {
      const {
        saveBacktestRun,
        loadBacktestHistory,
        deleteBacktestRun,
        clearBacktestHistory,
      } = await import('../utils/backtestHistory.js');

      const saved = saveBacktestRun({
        strategyLabel: '14 50 EMA 5m',
        sourceType: 'variant',
        symbols: ['BTCUSDT', 'ETHUSDT'],
        days: 14,
        scanInterval: '1h',
        startingBalance: 10000,
        result: {
          totalTrades: 18,
          wins: 11,
          losses: 7,
          winRate: 61.11,
          totalPnl: 331.63,
          pnlPct: 3.32,
          profitFactor: 4.62,
          maxDrawdownPct: 1.45,
          sharpeRatio: 0.71,
          trades: [{ symbol: 'BTCUSDT', pnl: 22.4, candles: [{ t: 1 }] }],
          equityCurve: [{ time: 1, balance: 10000 }],
        },
      });

      assert.equal(saved.length, 1);
      const loaded = loadBacktestHistory();
      assert.equal(loaded.length, 1);
      assert.equal(loaded[0].strategyLabel, '14 50 EMA 5m');
      assert.equal(loaded[0].summary.totalPnl, 331.63);
      assert.equal(loaded[0].result.trades[0].candles, undefined);

      const afterDelete = deleteBacktestRun(loaded[0].id);
      assert.equal(afterDelete.length, 0);

      saveBacktestRun({ strategyLabel: 'Test 2', result: { totalTrades: 2, totalPnl: 10 } });
      assert.equal(clearBacktestHistory().length, 0);
    } finally {
      globalThis.localStorage = origStorage;
    }
  });
});



