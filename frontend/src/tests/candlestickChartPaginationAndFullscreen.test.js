import '../store/mock-env.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergePrependCandles } from '../utils/candlestickIndicators.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('TradeCandlestickChart On-Demand Historical Pagination, RAF Efficiency & Fullscreen', () => {
  test('mergePrependCandles deduplicates overlaps, sorts ascending, and computes exact shift count', () => {
    const step = 900_000;
    const base = 1_700_000_000_000;
    const makeBar = (i) => ({
      time: base + i * step,
      open: 100 + i,
      high: 102 + i,
      low: 99 + i,
      close: 101 + i,
      volume: 500 + i,
    });

    const existing = [makeBar(10), makeBar(11), makeBar(12)];
    // Includes unsorted older bars, overlap bars (>= existing[0]), duplicates, and invalid bars
    const older = [
      makeBar(8),
      makeBar(10),
      makeBar(6),
      makeBar(7),
      makeBar(7),
      { time: base + 5 * step, open: 0, high: 1, low: 1, close: 1, volume: 0 },
      makeBar(9),
      makeBar(11),
    ];

    const res = mergePrependCandles(older, existing, 1500);
    assert.equal(res.addedCount, 4);
    assert.equal(res.reachedCap, false);
    assert.equal(res.candles.length, 7);
    assert.deepEqual(
      res.candles.map((c) => c.time),
      [6, 7, 8, 9, 10, 11, 12].map((i) => base + i * step)
    );
    // Existing bars preserve exact index offset (+addedCount)
    assert.equal(res.candles[res.addedCount].time, existing[0].time);
  });

  test('mergePrependCandles enforces bounded maxCandles cap without displacing existing right-hand bars', () => {
    const step = 60_000;
    const base = 1_700_000_000_000;
    const existing = Array.from({ length: 8 }, (_, i) => ({
      time: base + (i + 10) * step,
      open: 10,
      high: 11,
      low: 9,
      close: 10.5,
      volume: 100,
    }));
    const older = Array.from({ length: 10 }, (_, i) => ({
      time: base + i * step,
      open: 10,
      high: 11,
      low: 9,
      close: 10.5,
      volume: 100,
    }));

    const res = mergePrependCandles(older, existing, 12);
    assert.equal(res.candles.length, 12);
    assert.equal(res.addedCount, 4);
    assert.equal(res.reachedCap, true);
    // Keeps the 4 closest older bars right before existing[0]
    assert.equal(res.candles[0].time, base + 6 * step);
    assert.equal(res.candles[4].time, existing[0].time);
  });

  test('TradeCandlestickChart implements on-demand left-scroll fetch, RAF viewRange batching, and fullscreen Dialog mode', () => {
    const chartPath = path.join(__dirname, '../components/TradeCandlestickChart.jsx');
    const src = fs.readFileSync(chartPath, 'utf-8');

    // On-demand historical pagination & gesture offset preservation
    assert.ok(src.includes('loadOlderCandles'), 'Must define loadOlderCandles handler');
    assert.ok(src.includes('mergePrependCandles'), 'Must use mergePrependCandles helper');
    assert.ok(src.includes('historyChunkCache'), 'Must maintain bounded LRU cache for historical chunks');
    assert.ok(src.includes('MAX_RETAINED_CANDLES'), 'Must bound maximum retained candles in memory');
    assert.ok(src.includes('pendingResetKeyRef'), 'Must only reset viewRange on primary dataset load, not prepends');
    assert.ok(src.includes('chart-history-status'), 'Must render non-blocking left-scroll loading status pill');

    // Performance optimizations
    assert.ok(src.includes('commitViewRange'), 'Must coalesce pan/zoom updates via requestAnimationFrame');
    assert.ok(src.includes('canvas.width !== targetW || canvas.height !== targetH'), 'Must avoid reallocating base canvas bitmap when dimensions unchanged');

    // Responsive Fullscreen mode with Dialog a11y + Escape support + smooth transitions
    assert.ok(src.includes('isFullscreen'), 'Must track fullscreen state');
    assert.ok(src.includes('Maximize2') && src.includes('Minimize2'), 'Must render Maximize2/Minimize2 icons');
    assert.ok(src.includes('aria-label="Toggle full screen chart view"'), 'Must expose accessible fullscreen toggle label');
    assert.ok(src.includes('chart-fullscreen-toggle'), 'Must expose fullscreen toggle testid');
    assert.ok(src.includes('Dialog.Root') && src.includes('Dialog.Title'), 'Must wrap fullscreen portal in accessible Radix Dialog');
    assert.ok(src.includes('fullscreenEntered'), 'Must animate smooth fullscreen transition');
  });
});
