import '../store/mock-env.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mergePrependCandles,
  computeRightPadBars,
  clampFloatViewport,
  computeAnchoredFloatZoom,
  resolveVerticalBadgePositions,
} from '../utils/candlestickIndicators.js';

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

  test('clampFloatViewport and computeAnchoredFloatZoom preserve sub-pixel offsets and pixel-locked zoom anchor', () => {
    const clamped = clampFloatViewport({ start: 42.375, span: 60.5, totalBars: 200, minSpan: 12 });
    assert.equal(clamped.start, 42.375);
    assert.equal(clamped.span, 60.5);

    const anchorRatio = 0.35;
    const beforeEff = clamped.span + computeRightPadBars(clamped.span);
    const beforeCursorIdx = clamped.start + anchorRatio * beforeEff - 0.5;

    const zoomed = computeAnchoredFloatZoom({
      currentStart: clamped.start,
      currentSpan: clamped.span,
      nextSpan: 36,
      anchorRatio,
      totalBars: 200,
      minSpan: 12,
    });
    const afterEff = zoomed.span + computeRightPadBars(zoomed.span);
    const afterCursorIdx = zoomed.start + anchorRatio * afterEff - 0.5;

    assert.ok(
      Math.abs(beforeCursorIdx - afterCursorIdx) < 1e-6,
      `Anchored candle coordinate drifted (${beforeCursorIdx} vs ${afterCursorIdx})`
    );
  });

  test('resolveVerticalBadgePositions separates bottom-clustered badges cleanly with zero overlap', () => {
    const resolved = resolveVerticalBadgePositions(
      [
        { id: 'last', y: 295, halfH: 8, priority: 10 },
        { id: 'spot', y: 295, halfH: 7, priority: 5 },
        { id: 'sl', y: 289, halfH: 7, priority: 5 },
      ],
      26,
      300,
      3
    );
    assert.equal(resolved.length, 3);
    for (let i = 0; i < resolved.length; i++) {
      assert.ok(resolved[i].y - resolved[i].halfH >= 26, 'Must stay below minY');
      assert.ok(resolved[i].y + resolved[i].halfH <= 300, 'Must stay above maxY');
      if (i > 0) {
        const prev = resolved[i - 1];
        const curr = resolved[i];
        assert.ok(
          curr.y - curr.halfH >= prev.y + prev.halfH + 2.9,
          `Badges ${prev.id} and ${curr.id} overlapped (${prev.y} vs ${curr.y})`
        );
      }
    }
  });

  test('TradeCandlestickChart implements on-demand left-scroll fetch, Bybit-smooth sub-pixel scroll/inertia & overlap-free fullscreen', () => {
    const chartPath = path.join(__dirname, '../components/TradeCandlestickChart.jsx');
    const src = fs.readFileSync(chartPath, 'utf-8');

    // On-demand historical pagination & gesture offset preservation
    assert.ok(src.includes('loadOlderCandles'), 'Must define loadOlderCandles handler');
    assert.ok(src.includes('mergePrependCandles'), 'Must use mergePrependCandles helper');
    assert.ok(src.includes('historyChunkCache'), 'Must maintain bounded LRU cache for historical chunks');
    assert.ok(src.includes('MAX_RETAINED_CANDLES'), 'Must bound maximum retained candles in memory');
    assert.ok(src.includes('pendingResetKeyRef'), 'Must only reset viewRange on primary dataset load, not prepends');
    assert.ok(src.includes('chart-history-status'), 'Must render non-blocking left-scroll loading status pill');

    // Performance optimizations & Bybit-smooth sub-pixel pan + kinetic inertia
    assert.ok(src.includes('commitViewRange'), 'Must coalesce pan/zoom updates via requestAnimationFrame');
    assert.ok(src.includes('canvas.width !== targetW || canvas.height !== targetH'), 'Must avoid reallocating base canvas bitmap when dimensions unchanged');
    assert.ok(src.includes('floatViewRef'), 'Must track continuous fractional viewport for sub-pixel smooth panning');
    assert.ok(src.includes('paintBaseRef'), 'Must paint directly on canvas via RAF during pan/inertia without waiting on React re-renders');
    assert.ok(src.includes('launchKineticInertia'), 'Must run inertial momentum deceleration after drag/swipe release');
    assert.ok(src.includes('resolveVerticalBadgePositions'), 'Must resolve vertical badge collisions cleanly');
    assert.ok(!src.includes('Math.max(1, Math.round(Math.abs(e.deltaX)'), 'Must NOT quantize trackpad deltaX to whole-bar jumps');

    // Responsive Fullscreen mode with Dialog a11y + Escape support + overlap-free layout
    assert.ok(src.includes('isFullscreen'), 'Must track fullscreen state');
    assert.ok(src.includes('Maximize2') && src.includes('Minimize2'), 'Must render Maximize2/Minimize2 icons');
    assert.ok(src.includes('aria-label="Toggle full screen chart view"'), 'Must expose accessible fullscreen toggle label');
    assert.ok(src.includes('chart-fullscreen-toggle'), 'Must expose fullscreen toggle testid');
    assert.ok(src.includes('Dialog.Root') && src.includes('Dialog.Title'), 'Must wrap fullscreen portal in accessible Radix Dialog');
    assert.ok(src.includes('fullscreenEntered'), 'Must animate smooth fullscreen transition');
    assert.ok(src.includes('z-[10135]'), 'Fullscreen chart Dialog must stack above Analytics/DecisionLog dialogs');
  });
});
