import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Chart Smart Hierarchical Time Axis, Exact Crosshairs, Touch Zoom & Fullscreen Standard', () => {
  const analyticsPath = path.join(__dirname, '../components/Analytics.jsx');
  const analyticsSource = fs.readFileSync(analyticsPath, 'utf-8');

  test('StrategyPerformanceOverlayChart implements Smart Hierarchical Time Axis formatting', () => {
    assert.ok(analyticsSource.includes('primaryLabel'), 'Must generate primary day/period boundary label');
    assert.ok(analyticsSource.includes('secondaryLabel'), 'Must generate secondary concise time/number label');
    assert.ok(analyticsSource.includes('isDayBoundary'), 'Must detect day transition boundary');
    assert.ok(analyticsSource.includes('align: k === 0 ? \'start\''), 'Must align ticks gracefully to prevent edge overflow');
  });

  test('StrategyPerformanceOverlayChart supports Smart Trade Grouping / Bucketing', () => {
    assert.ok(analyticsSource.includes('setGroupingMode'), 'Must manage groupingMode state');
    assert.ok(analyticsSource.includes('isGrouped'), 'Must evaluate isGrouped threshold condition');
    assert.ok(analyticsSource.includes('bucketTradeCount'), 'Must track trades count per bucket');
    assert.ok(analyticsSource.includes('Layers size={11}'), 'Must render grouping mode toggle icon button');
  });

  test('StrategyPerformanceOverlayChart calculates exact crosshairs against SVG plotRef box', () => {
    assert.ok(analyticsSource.includes('plotRef = useRef(null)'), 'Must attach plotRef to SVG plot container');
    assert.ok(analyticsSource.includes('plotRef.current.getBoundingClientRect()'), 'Must calculate hover pct against exact plot box');
    assert.ok(analyticsSource.includes('activePoint.yPnl'), 'Must render horizontal crosshair guide at yPnl');
  });

  test('StrategyPerformanceOverlayChart supports touch & mobile drag on zoom slider with pointer capture', () => {
    assert.ok(analyticsSource.includes('handlePointerDown'), 'Must handle pointer down on handles and track');
    assert.ok(analyticsSource.includes('handlePointerMove'), 'Must handle pointer move without stale closures');
    assert.ok(analyticsSource.includes('setPointerCapture'), 'Must lock pointer capture for mobile touch drag');
    assert.ok(analyticsSource.includes('handleTrackClick'), 'Must support track click-to-jump');
  });

  test('StrategyPerformanceOverlayChart includes Fullscreen Expansion Toggle for Desktop & Mobile', () => {
    assert.ok(analyticsSource.includes('setIsFullscreen'), 'Must manage isFullscreen state');
    assert.ok(analyticsSource.includes('Maximize2'), 'Must render Maximize2 icon button');
    assert.ok(analyticsSource.includes('Minimize2'), 'Must render Minimize2 icon button');
    assert.ok(analyticsSource.includes('Escape'), 'Must support Escape key dismissal');
  });

  test('StrategyPerformanceOverlayChart satisfies WCAG 2.1 accessibility standards', () => {
    assert.ok(analyticsSource.includes('role="slider"'), 'Must specify role=slider for range handles');
    assert.ok(analyticsSource.includes('aria-label="Zoom range left boundary handle"'), 'Must provide explicit ARIA label for left handle');
    assert.ok(analyticsSource.includes('aria-label="Zoom range right boundary handle"'), 'Must provide explicit ARIA label for right handle');
    assert.ok(analyticsSource.includes('aria-label="Toggle full screen chart view"'), 'Must provide explicit ARIA label for fullscreen toggle');
  });

  test('StrategyPerformanceOverlayChart analyses streaks, separates thin axes, supports direct pan/zoom, and exposes fullscreen config changes', () => {
    assert.ok(analyticsSource.includes('data-testid="perf-overlay-toggle-streaks"'), 'Must include Streaks overlay toggle');
    assert.ok(analyticsSource.includes('data-testid="perf-streak-summary"'), 'Must display streak summary metrics');
    assert.ok(analyticsSource.includes('data-testid="perf-streak-bars"'), 'Must render streak polarity bars');
    assert.ok(analyticsSource.includes('data-testid="perf-y-axis-left"'), 'Must render dedicated separated left Y-axis gutter');
    assert.ok(analyticsSource.includes('data-testid="perf-y-axis-right"'), 'Must render dedicated separated right Y-axis gutter');
    assert.ok(!analyticsSource.includes('absolute inset-y-2 left-1.5'), 'Must not overlay Y-axis on top of chart plot');
    assert.ok(analyticsSource.includes('data-testid="perf-fullscreen-config-bar"'), 'Must expose config changes strip in fullscreen');
    assert.ok(analyticsSource.includes('data-testid="perf-fullscreen-toggle-cfg"'), 'Must expose Cfg toggle in fullscreen');
    assert.ok(analyticsSource.includes('data-testid="perf-zoom-in"'), 'Must include direct zoom-in control');
    assert.ok(analyticsSource.includes('data-testid="perf-zoom-out"'), 'Must include direct zoom-out control');
    assert.ok(analyticsSource.includes('w-screen h-[100dvh]'), 'Fullscreen must occupy full horizontal and dynamic vertical viewport');

    const detailSrc = fs.readFileSync(path.join(__dirname, '../views/StrategyDetailView.jsx'), 'utf-8');
    assert.ok(detailSrc.includes('data-testid="perf-overlay-header-streaks"'), 'StrategyDetailView must expose Streaks toggle');
    assert.ok(detailSrc.includes('showStreaks={showStreaks}'), 'StrategyDetailView must pass showStreaks to StrategyPerformanceOverlayChart');
  });

  test('Zoomed charts keep crosshairs responsive via tap/hold/click and disallow accidental one-hand zoom-in', () => {
    assert.ok(
      analyticsSource.includes('if (e.ctrlKey || e.metaKey || e.shiftKey)'),
      'StrategyPerformanceOverlayChart wheel listener must require Ctrl/Meta/Shift modifier to zoom'
    );
    assert.ok(
      !analyticsSource.includes('if (isFullscreen || e.ctrlKey || e.metaKey || span < 99.8)'),
      'StrategyPerformanceOverlayChart must not auto-zoom on plain vertical wheel scroll'
    );
    assert.ok(
      analyticsSource.includes("g.mode = 'crosshair'") &&
      analyticsSource.includes('handleInteractionRef.current?.(e.changedTouches[0].clientX)') &&
      analyticsSource.includes('handleZoomByFactor(0.68, zoomAnchorFrac)'),
      'StrategyPerformanceOverlayChart must support zoomed tap/hold crosshairs and crosshair-anchored zoom buttons'
    );
    assert.ok(
      analyticsSource.includes('ds.abortedScroll = true') &&
      analyticsSource.includes('if (currentWidth >= 99.5) return;'),
      'StrategyPerformanceOverlayChart brush slider must ignore accidental vertical thumb swipes and unzoomed track taps'
    );

    const activitySrc = fs.readFileSync(path.join(__dirname, '../components/TradeActivityConfigChart.jsx'), 'utf-8');
    assert.ok(
      activitySrc.includes('if (e.ctrlKey || e.metaKey || e.shiftKey)') &&
      !activitySrc.includes('if (isFullscreen || e.ctrlKey || e.metaKey || span < 0.999)'),
      'TradeActivityConfigChart wheel listener must require Ctrl/Meta/Shift modifier to zoom'
    );
    assert.ok(
      activitySrc.includes("g.mode = 'crosshair'") &&
      activitySrc.includes('handlePointerScrubRef.current?.(e.changedTouches[0].clientX, el)') &&
      activitySrc.includes('handleZoomByFactor(0.68, zoomAnchorFrac)'),
      'TradeActivityConfigChart must support zoomed tap/hold crosshairs and crosshair-anchored zoom buttons'
    );

    const candleSrc = fs.readFileSync(path.join(__dirname, '../components/TradeCandlestickChart.jsx'), 'utf-8');
    assert.ok(
      !candleSrc.includes('now - g.lastTapTs < 300'),
      'TradeCandlestickChart must not zoom on single-finger double-tap'
    );
  });

  test('CandidateConditionsGauge eliminates vertical stretch bloat on sparse condition cards', () => {
    const gaugeSrc = fs.readFileSync(path.join(__dirname, '../components/ui/CandidateConditionsGauge.jsx'), 'utf-8');
    assert.ok(
      !gaugeSrc.includes('auto-rows-fr items-stretch'),
      'Condition cards grid must not stretch sparse cards to match tall sibling cards'
    );
    assert.ok(
      gaugeSrc.includes('totalGridSlots') &&
      gaugeSrc.includes("'grid items-start gap-2'"),
      'Condition cards grid must pack dynamically around actual metrics with items-start'
    );
  });

  test('Calendar modal trade rows and mobile inline candlestick chart prevent flex-shrink clipping and multi-row HUD bloat', () => {
    assert.ok(
      analyticsSource.includes('rounded-xl bg-background/55 border border-border/35 overflow-hidden shrink-0'),
      'Calendar Details modal trade rows must include shrink-0 so inline charts never squish sibling rows'
    );
    const candleSrc = fs.readFileSync(path.join(__dirname, '../components/TradeCandlestickChart.jsx'), 'utf-8');
    assert.ok(
      candleSrc.includes("'rounded-xl border border-[#2b3139] shrink-0'") &&
      candleSrc.includes("flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar"),
      'TradeCandlestickChart must include shrink-0 and compact single-row scrollable mobile toolbar/legend strips'
    );
  });
});

