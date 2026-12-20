import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatDurationCompact,
  formatDurationDays,
  formatRelativeAge,
  formatTimestampParts,
  formatTradesPerDay,
  computeTradeRateComparison,
  buildPromotionEventPayload,
  mergePromotionEvents,
  buildPromotionTimelineModel,
  mapPromotionEventsToEquityCurve,
  clusterEquityCurveMarkers,
} from '../utils/promotionTimeline.js';
import {
  computeStrategyConfigDiffs,
  formatConfigDiffSummary,
  coalesceConfigChangePair,
} from '../utils/configDiff.js';
import {
  resolveChartIntervalForStrategy,
  computeEMA,
  computeSMA,
  computeBollinger,
  computeVWAP,
  computeDonchian,
  computeSupertrend,
  computeRSI,
  computeMACD,
  extractStrategyIndicatorSpecs,
  computeCandlestickIndicators,
  buildTradeChartMarkers,
  findNearestCandleIndex,
} from '../utils/candlestickIndicators.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_SRC_DIR = path.resolve(__dirname, '..');

const MS_HOUR = 60 * 60 * 1000;
const MS_DAY = 24 * MS_HOUR;

describe('Promotion & Demotion Timeline Engine', () => {
  test('formats durations, days, relative ages, and timestamp parts cleanly', () => {
    assert.equal(formatDurationCompact(30_000), '<1m');
    assert.equal(formatDurationCompact(42 * 60_000), '42m');
    assert.equal(formatDurationCompact(6 * MS_HOUR + 22 * 60_000), '6h 22m');
    assert.equal(formatDurationCompact(14 * MS_DAY + 6 * MS_HOUR), '14d 6h');
    assert.equal(formatDurationCompact(3 * MS_DAY), '3d');
    assert.equal(formatDurationCompact(-10), '—');

    assert.equal(formatDurationDays(7.5 * MS_DAY), '7.5d');
    assert.equal(formatDurationDays(4 * MS_HOUR), '4h');

    const nowTs = Date.UTC(2026, 10, 30, 12, 0, 0);
    assert.equal(formatRelativeAge(nowTs - 25_000, nowTs), 'just now');
    assert.equal(formatRelativeAge(nowTs - (2 * MS_DAY + 4 * MS_HOUR), nowTs), '2d 4h ago');

    const parts = formatTimestampParts(nowTs, nowTs);
    assert.ok(parts.dateLabel.includes('2026'));
    assert.ok(parts.iso.startsWith('2026-11-30T12:00:00'));
  });

  test('buildPromotionEventPayload produces compact sanitized wire payloads', () => {
    const nowTs = Date.UTC(2026, 10, 30, 10, 0, 0);
    const payload = buildPromotionEventPayload({
      item: {
        strategyLabel: 'EMA14 5m 3R',
        netPnl: 312.456,
        winRate: 62.5,
        profitFactor: 2.15,
        tradesCount: 16,
        wins: 10,
        losses: 6,
        scratches: 0,
        avgR: 1.42,
        grossProfit: 580.1,
        grossLoss: 267.64,
        rank: 1,
        qualifiesForPromotion: true,
      },
      action: 'promote',
      riskPlan: {
        multiplier: 2,
        currentRiskPerTrade: 0.5,
        nextRiskPerTrade: 1.0,
        currentMaxTotalRisk: 1.0,
        nextMaxTotalRisk: 2.0,
        currentConcurrentSlots: 2,
        nextConcurrentSlots: 2,
      },
      mode: 'live',
      appliedTargets: ['running session', 'preset "EMA14 5m 3R"'],
      source: 'history',
      nowTs,
    });

    assert.equal(payload.action, 'promote');
    assert.equal(payload.strategy_label, 'EMA14 5m 3R');
    assert.equal(payload.mode, 'live');
    assert.equal(payload.prev_risk_pct_per_trade, 0.5);
    assert.equal(payload.next_risk_pct_per_trade, 1.0);
    assert.equal(payload.prev_max_total_risk_pct, 1.0);
    assert.equal(payload.next_max_total_risk_pct, 2.0);
    assert.equal(payload.paused_strategy, false);
    assert.equal(payload.metrics.net_pnl, 312.456);
    assert.equal(payload.metrics.trades_count, 16);
    // Compact size guarantee (< 800 bytes serialized)
    assert.ok(JSON.stringify(payload).length < 800, 'Serialized event payload must stay compact');

    const demotePayload = buildPromotionEventPayload({
      item: { strategyLabel: 'Weak Runner', netPnl: -90, qualifiesForPromotion: false },
      action: 'demote',
      riskPlan: {
        multiplier: 0.5,
        currentRiskPerTrade: 1.0,
        nextRiskPerTrade: 0.5,
        currentMaxTotalRisk: 2.0,
        nextMaxTotalRisk: 1.0,
      },
      mode: 'paper',
      pauseStrategy: true,
      source: 'presets_modal',
      nowTs,
    });
    assert.equal(demotePayload.action, 'demote');
    assert.equal(demotePayload.paused_strategy, true);
    assert.ok(demotePayload.note.includes('Strategy paused'));
  });

  test('buildPromotionTimelineModel computes exact dwell durations, cadence, cumulative scale, and post-change trade outcomes', () => {
    const nowTs = Date.UTC(2026, 10, 30, 12, 0, 0);
    const firstTradeTs = nowTs - 20 * MS_DAY;
    const ev1Ts = nowTs - 14 * MS_DAY; // Promoted 0.5 -> 1.0 after 6d baseline
    const ev2Ts = nowTs - 6 * MS_DAY;  // Promoted 1.0 -> 2.0 after 8d in Tier 1
    const ev3Ts = nowTs - 2 * MS_DAY;  // Demoted 2.0 -> 1.0 after 4d in Tier 2, currently active for 2d

    const events = [
      {
        id: 'e1',
        action: 'promote',
        strategy_label: 'EMA14 5m 3R',
        mode: 'paper',
        timestamp: ev1Ts,
        multiplier: 2,
        prev_risk_pct_per_trade: 0.5,
        next_risk_pct_per_trade: 1.0,
        prev_max_total_risk_pct: 1.0,
        next_max_total_risk_pct: 2.0,
        metrics: { net_pnl: 120, win_rate: 60, profit_factor: 1.8, trades_count: 10 },
      },
      {
        id: 'e2',
        action: 'promote',
        strategy_label: 'EMA14 5m 3R',
        mode: 'paper',
        timestamp: ev2Ts,
        multiplier: 2,
        prev_risk_pct_per_trade: 1.0,
        next_risk_pct_per_trade: 2.0,
        prev_max_total_risk_pct: 2.0,
        next_max_total_risk_pct: 4.0,
        metrics: { net_pnl: 260, win_rate: 70, profit_factor: 2.4, trades_count: 12 },
      },
      {
        id: 'e3',
        action: 'demote',
        strategy_label: 'EMA14 5m 3R',
        mode: 'paper',
        timestamp: ev3Ts,
        multiplier: 0.5,
        prev_risk_pct_per_trade: 2.0,
        next_risk_pct_per_trade: 1.0,
        prev_max_total_risk_pct: 4.0,
        next_max_total_risk_pct: 2.0,
        paused_strategy: false,
        metrics: { net_pnl: -180, win_rate: 30, profit_factor: 0.6, trades_count: 8 },
      },
      // Separate strategy in live mode (must be filtered out when mode='paper')
      {
        id: 'live-only',
        action: 'promote',
        strategy_label: 'Live Scalper',
        mode: 'live',
        timestamp: nowTs - 1 * MS_DAY,
        multiplier: 2,
        prev_risk_pct_per_trade: 0.25,
        next_risk_pct_per_trade: 0.5,
        prev_max_total_risk_pct: 0.5,
        next_max_total_risk_pct: 1.0,
      },
    ];

    const trades = [
      // Baseline trade before ev1
      { id: 't0', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'EMA14 5m 3R', pnl: 50, rr: 1.5, exit_ts: firstTradeTs },
      // Tier 1 trades (between ev1 and ev2)
      { id: 't1', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'EMA14 5m 3R', pnl: 140, rr: 2.0, exit_ts: ev1Ts + 2 * MS_DAY },
      { id: 't2', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'EMA14 5m 3R', pnl: -40, rr: -1.0, exit_ts: ev1Ts + 5 * MS_DAY },
      // Tier 2 trade (between ev2 and ev3)
      { id: 't3', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'EMA14 5m 3R', pnl: -120, rr: -1.0, exit_ts: ev2Ts + 1 * MS_DAY },
      // Tier 3 trade (after ev3, current active tier)
      { id: 't4', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'EMA14 5m 3R', pnl: 95, rr: 1.9, exit_ts: ev3Ts + 12 * MS_HOUR },
    ];

    const model = buildPromotionTimelineModel({
      events,
      trades,
      mode: 'paper',
      nowTs,
    });

    assert.equal(model.allEventsCount, 3);
    assert.equal(model.summary.totalChanges, 3);
    assert.equal(model.summary.promotionsCount, 2);
    assert.equal(model.summary.demotionsCount, 1);
    assert.equal(model.summary.activeTierDurationLabel, '2d');
    // Cadence between consecutive changes: (8d + 4d) / 2 = 6d
    assert.equal(model.summary.avgCadenceLabel, '6d');
    assert.equal(model.summary.longestTierLabel, '8d');
    assert.equal(model.summary.totalPostChangeTrades, 4);
    assert.equal(model.summary.totalPostChangePnl, 75); // 140 - 40 - 120 + 95

    // Newest-first ordering: e3 -> e2 -> e1
    const [latest, mid, first] = model.events;
    assert.equal(latest.id, 'e3');
    assert.equal(latest.isCurrentTier, true);
    assert.equal(latest.tierDurationLabel, '2d');
    assert.equal(latest.prevTierDurationLabel, '4d');
    assert.equal(latest.cumulativeScale, 2); // 1.0 / 0.5 initial = 2x
    assert.equal(latest.postOutcome.tradesCount, 1);
    assert.equal(latest.postOutcome.netPnl, 95);

    assert.equal(mid.id, 'e2');
    assert.equal(mid.isCurrentTier, false);
    assert.equal(mid.tierDurationLabel, '4d');
    assert.equal(mid.prevTierDurationLabel, '8d');
    assert.equal(mid.cumulativeScale, 4); // 2.0 / 0.5 initial = 4x
    assert.equal(mid.postOutcome.tradesCount, 1);
    assert.equal(mid.postOutcome.netPnl, -120);

    assert.equal(first.id, 'e1');
    assert.equal(first.tierDurationLabel, '8d');
    assert.equal(first.prevTierDurationLabel, '6d'); // Baseline trade to first promotion
    assert.equal(first.postOutcome.tradesCount, 2);
    assert.equal(first.postOutcome.netPnl, 100); // 140 - 40
    assert.equal(first.postOutcome.winRate, 50);

    // Dwell-time bar includes baseline + 3 transitions = 4 segments spanning 20d total
    assert.ok(model.activeStrategyTimeline);
    assert.equal(model.activeStrategyTimeline.segments.length, 4);
    assert.equal(model.activeStrategyTimeline.segments[0].kind, 'baseline');
    assert.equal(model.activeStrategyTimeline.totalSpanLabel, '20d');

    // Action filter narrows list while keeping summary scoped
    const demoteOnly = buildPromotionTimelineModel({
      events,
      trades,
      mode: 'paper',
      actionFilter: 'demote',
      nowTs,
    });
    assert.equal(demoteOnly.events.length, 1);
    assert.equal(demoteOnly.events[0].id, 'e3');
  });

  test('mergePromotionEvents deduplicates optimistic local + persisted server records cleanly', () => {
    const ts = Date.UTC(2026, 10, 30, 8, 0, 0);
    const merged = mergePromotionEvents(
      [{ id: 'uuid-server', action: 'promote', strategy_label: 'Alpha', mode: 'paper', timestamp: ts }],
      [{ id: 'local-tmp', action: 'promote', strategy_label: 'Alpha', mode: 'paper', timestamp: ts + 200 }],
      50
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, 'uuid-server');
  });

  test('UI components & views adhere to design system, accessibility, and lazy-rendering contracts', () => {
    const timelineSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/PromotionTimelinePanel.jsx'), 'utf-8');
    const panelSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/PastWeekPromotionPanel.jsx'), 'utf-8');
    const historySrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'views/HistoryView.jsx'), 'utf-8');
    const configModalSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/ConfigModal.jsx'), 'utf-8');
    const apiClientSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'api/client.js'), 'utf-8');

    // Anti-slop & tabular numeral contracts
    assert.ok(timelineSrc.includes('tabular-nums'), 'PromotionTimelinePanel must enforce tabular numerals');
    assert.ok(!timelineSrc.includes('border-l-2') && !timelineSrc.includes('border-l-4'), 'PromotionTimelinePanel must not use thick left accent borders');
    assert.ok(timelineSrc.includes('aria-expanded={isOpen}'), 'Timeline rows must expose aria-expanded');
    assert.ok(timelineSrc.includes('{isOpen && ('), 'Timeline detail panels must be lazily mounted only when expanded');
    assert.ok(timelineSrc.includes('promotion-dwell-bar'), 'PromotionTimelinePanel must render proportional dwell-time bar');
    assert.ok(timelineSrc.includes('promotion-trade-rate-'), 'PromotionTimelinePanel must display post-change trade rate comparison row');
    assert.ok(timelineSrc.includes('timeline-row-rate-delta-'), 'PromotionTimelinePanel must show compact trade rate delta indicator on rows');

    // Wiring contracts across PastWeekPromotionPanel, HistoryView, ConfigModal, Analytics, and API client
    const analyticsSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/Analytics.jsx'), 'utf-8');
    assert.ok(panelSrc.includes('PromotionTimelinePanel'), 'PastWeekPromotionPanel must integrate PromotionTimelinePanel');
    assert.ok(panelSrc.includes('toggle-promotion-timeline-btn'), 'PastWeekPromotionPanel must provide 1-click Timeline access');
    assert.ok(historySrc.includes('usePromotionEvents') && historySrc.includes('recordPromotionEvent'), 'HistoryView must wire usePromotionEvents and recordPromotionEvent');
    assert.ok(historySrc.includes('onJumpToTimeline') && historySrc.includes('onJumpToChart'), 'HistoryView must wire bidirectional chart-timeline jumping');
    assert.ok(analyticsSrc.includes('mapPromotionEventsToEquityCurve') && analyticsSrc.includes('equity-promo-markers-layer'), 'EquityCurve must render interactive non-distorted promotion/demotion markers');
    assert.ok(configModalSrc.includes('usePromotionEvents') && configModalSrc.includes('recordPromotionEvent'), 'ConfigModal must wire lazy usePromotionEvents and recordPromotionEvent');
    assert.ok(apiClientSrc.includes("'/session/promotion-events'"), 'API client must expose /session/promotion-events endpoints');
  });

  test('mapPromotionEventsToEquityCurve interpolates exact curve coordinates and tier spans in O(M log P)', () => {
    const t0 = Date.UTC(2026, 10, 10, 0, 0, 0);
    const t1 = Date.UTC(2026, 10, 20, 0, 0, 0);
    const t2 = Date.UTC(2026, 10, 30, 0, 0, 0);
    const curvePts = [
      { x: 0, y: 80, pnl: 0, ts: t0 },
      { x: 50, y: 40, pnl: 200, ts: t1 },
      { x: 100, y: 20, pnl: 300, ts: t2 },
    ];
    const events = [
      {
        id: 'm1',
        action: 'promote',
        strategy_label: 'EMA14 5m 3R',
        mode: 'paper',
        timestamp: t0 + 5 * MS_DAY, // halfway between t0 and t1 -> x=25, y=60, pnl=100
        prev_risk_pct_per_trade: 0.5,
        next_risk_pct_per_trade: 1.0,
        prev_max_total_risk_pct: 1.0,
        next_max_total_risk_pct: 2.0,
      },
      {
        id: 'm2',
        action: 'demote',
        strategy_label: 'EMA14 5m 3R',
        mode: 'paper',
        timestamp: t1 + 5 * MS_DAY, // halfway between t1 and t2 -> x=75, y=30, pnl=250
        prev_risk_pct_per_trade: 1.0,
        next_risk_pct_per_trade: 0.5,
        prev_max_total_risk_pct: 2.0,
        next_max_total_risk_pct: 1.0,
      },
    ];

    const markers = mapPromotionEventsToEquityCurve(curvePts, events, t2);
    assert.equal(markers.length, 2);

    assert.equal(markers[0].id, 'm1');
    assert.equal(markers[0].x, 25);
    assert.equal(markers[0].y, 60);
    assert.equal(markers[0].curvePnl, 100);
    assert.equal(markers[0].endX, 75); // spans until m2
    assert.equal(markers[0].durationLabel, '10d');
    assert.equal(markers[0].isCurrentTier, false);

    assert.equal(markers[1].id, 'm2');
    assert.equal(markers[1].x, 75);
    assert.equal(markers[1].y, 30);
    assert.equal(markers[1].curvePnl, 250);
    assert.equal(markers[1].endX, 100); // spans to right edge
    assert.equal(markers[1].durationLabel, '5d');
    assert.equal(markers[1].isCurrentTier, true);
  });

  test('configDiff strips secrets, diffs whitelisted strategy parameters, and coalesces rapid edits', () => {
    const prev = {
      strategy_label: 'EMA14 5m 3R',
      risk_pct_per_trade: 0.5,
      tp_ratio: 2.0,
      scan_interval: '5m',
      enabled_signals: ['ema_close'],
      api_key: 'SECRET_SHOULD_NEVER_APPEAR',
      api_secret: 'TOP_SECRET',
    };
    const next = {
      strategy_label: 'EMA14 5m 3R',
      risk_pct_per_trade: 1.0,
      tp_ratio: 3.0,
      scan_interval: '15m',
      enabled_signals: ['ema_close', 'supertrend'],
      api_key: 'NEW_SECRET',
      api_secret: 'NEW_TOP_SECRET',
    };

    const payloads = computeStrategyConfigDiffs(prev, next, { mode: 'paper', source: 'config_modal' });
    assert.equal(payloads.length, 1);
    const result = payloads[0];
    assert.equal(result.action, 'config_change');
    assert.ok(result.changes.length >= 3);
    assert.ok(!result.changes.some((d) => /secret|api_key/i.test(d.field)), 'Must never diff secret keys');
    assert.ok(result.categories.includes('risk'));
    assert.ok(result.categories.includes('signals'));

    const summary = formatConfigDiffSummary(result.changes);
    assert.ok(summary.length > 0 && summary.length <= 240);

    // Coalesce rapid edit that reverts sl_pct back to original (1.5% -> 2.2% -> 1.5% drops net-zero change!)
    const coalesced = coalesceConfigChangePair(
      {
        changes: [{ field: 'sl_pct', label: 'SL %', category: 'risk', before: '1.5%', after: '2.2%' }],
        categories: ['risk'],
      },
      {
        changes: [
          { field: 'sl_pct', label: 'SL %', category: 'risk', before: '2.2%', after: '1.5%' },
          { field: 'tp_ratio', label: 'TP Ratio', category: 'risk', before: '2R', after: '3R' },
        ],
        categories: ['risk'],
      }
    );
    assert.equal(coalesced.changes.length, 1);
    assert.equal(coalesced.changes[0].field, 'tp_ratio');
    assert.equal(coalesced.editCount, 2);
  });

  test('buildPromotionTimelineModel coalesces rapid config_change edits and computes before/after deltas & marker clusters', () => {
    const nowTs = Date.UTC(2026, 10, 30, 12, 0, 0);
    const evTs = nowTs - 3 * MS_DAY;
    const events = [
      {
        id: 'cfg-1',
        action: 'config_change',
        strategy_label: 'EMA14 5m 3R',
        mode: 'paper',
        timestamp: evTs,
        changes: [{ field: 'sl_pct', label: 'SL %', category: 'risk', before: '1.5%', after: '2%' }],
        categories: ['risk'],
      },
      // Rapid second edit within 10 minutes -> must coalesce into a single timeline event
      {
        id: 'cfg-2',
        action: 'config_change',
        strategy_label: 'EMA14 5m 3R',
        mode: 'paper',
        timestamp: evTs + 4 * 60_000,
        changes: [{ field: 'tp_ratio', label: 'TP Ratio', category: 'risk', before: '2R', after: '3R' }],
        categories: ['risk'],
      },
    ];
    const trades = [
      { id: 'b1', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'EMA14 5m 3R', pnl: -50, rr: -1.0, exit_ts: evTs - 2 * MS_DAY },
      { id: 'a1', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'EMA14 5m 3R', pnl: 150, rr: 3.0, exit_ts: evTs + 1 * MS_DAY },
    ];

    const model = buildPromotionTimelineModel({ events, trades, mode: 'paper', nowTs });
    assert.equal(model.summary.configChangesCount, 1);
    assert.equal(model.events.length, 1);
    assert.equal(model.events[0].changes.length, 2);
    assert.equal(model.events[0].priorOutcome.netPnl, -50);
    assert.equal(model.events[0].postOutcome.netPnl, 150);
    assert.equal(model.events[0].deltas.winRateDelta, 100);

    // Marker clustering merges markers within 2.6% x-distance
    const clusters = clusterEquityCurveMarkers(
      [
        { id: 'c1', x: 40.0, y: 50 },
        { id: 'c2', x: 41.2, y: 48 },
        { id: 'c3', x: 80.0, y: 20 },
      ],
      2.6
    );
    assert.equal(clusters.length, 2);
    assert.equal(clusters[0].items.length, 2);
    assert.equal(clusters[1].items.length, 1);
  });

  test('Calendar PnL modal, Fullscreen Overlay, AuthOverlay, and DecisionLog escape ancestor containment', () => {
    const analyticsSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/Analytics.jsx'), 'utf-8');
    const authSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/AuthOverlay.jsx'), 'utf-8');
    const decisionLogSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/DecisionLog.jsx'), 'utf-8');

    assert.ok(analyticsSrc.includes('<Dialog.Portal>') && analyticsSrc.includes('calendar-day-detail-modal'), 'StrategyCalendarPnL modal must portal via Radix Dialog.Portal');
    assert.ok(analyticsSrc.includes('createPortal('), 'StrategyPerformanceOverlayChart fullscreen overlay must portal to document.body');
    assert.ok(authSrc.includes('createPortal('), 'AuthOverlay must portal to document.body');
    assert.ok(decisionLogSrc.includes('z-[10130]'), 'DecisionLog modal must stack above drawers');
  });

  test('candlestickIndicators computes O(N) indicators, extracts strategy-only specs, and builds clean markers', () => {
    const baseTs = Date.UTC(2026, 10, 30, 0, 0, 0);
    const candles = Array.from({ length: 60 }, (_, i) => {
      const open = 100 + Math.sin(i / 4) * 3 + i * 0.15;
      const close = open + (i % 2 === 0 ? 0.8 : -0.5);
      return {
        time: baseTs + i * 15 * 60_000,
        open,
        high: Math.max(open, close) + 0.6,
        low: Math.min(open, close) - 0.6,
        close,
        volume: 1000 + i * 25,
      };
    });
    const closes = candles.map((c) => c.close);

    assert.equal(computeEMA(closes, 9).length, 60);
    assert.ok(Number.isFinite(computeEMA(closes, 9)[59]));
    assert.ok(Number.isFinite(computeSMA(closes, 20)[59]));

    const bb = computeBollinger(closes, 20, 2);
    assert.ok(bb.upper[59] > bb.middle[59] && bb.middle[59] > bb.lower[59]);

    const vwap = computeVWAP(candles);
    assert.ok(Number.isFinite(vwap[59]));

    const donchian = computeDonchian(candles, 14);
    assert.ok(donchian.upper[59] >= donchian.lower[59]);

    const st = computeSupertrend(candles, 10, 3);
    assert.ok(Number.isFinite(st.values[59]) && (st.dirs[59] === 1 || st.dirs[59] === -1));

    const rsi = computeRSI(closes, 14);
    assert.ok(rsi[59] >= 0 && rsi[59] <= 100);

    const macd = computeMACD(closes, 12, 26, 9);
    assert.ok(Number.isFinite(macd.macdLine[59]) && Number.isFinite(macd.signalLine[59]));

    const strategyConfig = {
      scan_interval: '5m',
      enabled_signals: ['ema_cross', 'supertrend', 'rsi_divergence'],
      signal_params: { ema_fast: 9, ema_slow: 21, supertrend_period: 10, rsi_period: 14 },
    };
    assert.equal(resolveChartIntervalForStrategy(strategyConfig), '5m');

    const specs = extractStrategyIndicatorSpecs(strategyConfig);
    assert.ok(specs.overlays.some((o) => o.type === 'ema' && o.period === 9));
    assert.ok(specs.overlays.some((o) => o.type === 'supertrend'));
    assert.equal(specs.oscillator?.type, 'rsi');

    const computed = computeCandlestickIndicators(candles, strategyConfig);
    assert.equal(computed.overlays.length, specs.overlays.length);
    assert.equal(computed.oscillator?.type, 'rsi');

    const nearest = findNearestCandleIndex(candles, candles[25].time + 1000);
    assert.equal(nearest, 25);

    const markers = buildTradeChartMarkers({
      trade: {
        direction: 'LONG',
        entry_price: candles[20].close,
        exit_price: candles[45].close,
        sl_price: candles[20].close * 0.98,
        tp_price: candles[20].close * 1.04,
        entry_ts: candles[20].time,
        exit_ts: candles[45].time,
        pnl: 85,
        exit_reason: 'TP_HIT',
      },
      candles,
    });
    assert.equal(markers.pins.length, 2);
    assert.equal(markers.pins[0].kind, 'entry');
    assert.equal(markers.pins[1].kind, 'exit');
    assert.ok(markers.levels.some((l) => l.id === 'entry'));
    assert.ok(markers.levels.some((l) => l.id === 'sl'));
    assert.ok(markers.levels.some((l) => l.id === 'tp'));

    // Verify lazy-loading & Binance stats overlay contracts in TradeCandlestickChart & hosts
    const chartSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/TradeCandlestickChart.jsx'), 'utf-8');
    const detailSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/trade/TradeDetailContent.jsx'), 'utf-8');
    const stratViewSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'views/StrategyDetailView.jsx'), 'utf-8');
    assert.ok(chartSrc.includes('kline-stats-overlay'), 'TradeCandlestickChart must render top-of-chart Binance kline stats overlay');
    assert.ok(chartSrc.includes('HEIGHT_PRESETS') && chartSrc.includes('handleResizeStart'), 'TradeCandlestickChart must support height presets and drag resize');
    assert.ok(detailSrc.includes('LazyTradeCandlestickChart') && detailSrc.includes('{showChart &&'), 'TradeDetailContent must strictly lazy-load TradeCandlestickChart on click');
    assert.ok(stratViewSrc.includes('LazyTradeCandlestickChart') && stratViewSrc.includes('{showInspectChart &&'), 'StrategyDetailView must strictly lazy-load TradeCandlestickChart on click');
  });

  test('detects MACD divergence/convergence cleanly and preserves non-blinking chart & lazy ranker contracts', async () => {
    const { detectMacdDivConvPattern, computeMACD, extractStrategyIndicatorSpecs } = await import(
      '../utils/candlestickIndicators.js'
    );

    // 1. Verify macd_divergence activates MACD oscillator sub-pane
    const specs = extractStrategyIndicatorSpecs({ enabled_signals: ['macd_divergence'] });
    assert.equal(specs.oscillator?.type, 'macd');

    // 2. Verify Bullish Regular Divergence detection & bounded score
    const closes = [];
    for (let i = 0; i < 36; i++) closes.push(100);
    closes.push(99, 97, 94.5, 92, 90, 88.5, 87, 86);
    closes.push(88, 90.5, 92.5, 94, 95, 95.5, 94.8, 93.5, 92);
    closes.push(90.8, 89.2, 87.8, 86.2, 84.8, 86.4, 88.2, 89.8, 91.2);
    const candles = closes.map((close, idx) => {
      const open = idx === 0 ? close : closes[idx - 1];
      return {
        time: 1_700_000_000_000 + idx * 900_000,
        open,
        high: Math.max(open, close) * 1.004,
        low: Math.min(open, close) * 0.996,
        close,
        volume: 1200,
      };
    });
    const macd = computeMACD(closes, 12, 26, 9);
    const pat = detectMacdDivConvPattern(candles, macd, { mode: 'regular', pivotWindow: 3, preferredSide: 'LONG' });
    assert.ok(pat, 'Should detect bullish regular divergence');
    assert.equal(pat.pattern, 'bullish_regular');
    assert.ok(pat.score >= 45 && pat.score <= 100);
    assert.ok(pat.pivot2.price < pat.pivot1.price && pat.pivot2.macd > pat.pivot1.macd);

    // 3. Regression guard for blinking / infinite-loading chart bug:
    //    - Must unwrap Axios res.data envelope
    //    - Must NOT put volatile trade/opp/anchorPrice objects in kline fetch effect deps
    const chartSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/TradeCandlestickChart.jsx'), 'utf-8');
    assert.ok(chartSrc.includes('res?.data'), 'TradeCandlestickChart must unwrap Axios res.data envelope');
    assert.ok(chartSrc.includes('anchorPriceRef'), 'TradeCandlestickChart must keep anchorPrice in a ref so ticks never abort kline fetches');
    assert.ok(!chartSrc.includes('[cleanSymbol, interval, windowMeta, refreshTick]'), 'TradeCandlestickChart fetch effect must not depend on volatile windowMeta object');
    assert.ok(chartSrc.includes('chart-div-conv-toggle'), 'TradeCandlestickChart must expose on-demand Div/Conv toggle');

    // 4. Verify MacdDivConvRankPanel is strictly lazy-loaded in ScannerOverlay & StrategyDetailView
    const scannerSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/ScannerOverlay.jsx'), 'utf-8');
    const stratViewSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'views/StrategyDetailView.jsx'), 'utf-8');
    assert.ok(scannerSrc.includes('LazyMacdDivConvRankPanel') && scannerSrc.includes('{showMacdRanks &&'), 'ScannerOverlay must strictly lazy-load MacdDivConvRankPanel');
    assert.ok(stratViewSrc.includes('LazyMacdDivConvRankPanel') && stratViewSrc.includes('{showMacdRanks &&'), 'StrategyDetailView must strictly lazy-load MacdDivConvRankPanel');
  });

  test('prevents insertBefore DOM reconciliation crashes, reserves right-axis whitespace, and extracts real strategy indicators', async () => {
    const { extractStrategyIndicatorSpecs } = await import('../utils/candlestickIndicators.js');

    // 1. Real engine signals (ema_dual, ema_close, ma, supertrend, macd_pbc, breakout_hl) extract exact configured periods
    const dualAndSt = extractStrategyIndicatorSpecs({
      enabled_signals: ['ema_dual', 'supertrend', 'breakout_hl'],
      exit_signals: ['ema_close', 'macd_fade'],
      scan_lookback: 5,
      signal_params: {
        entry_ema_fast: 8,
        entry_ema_slow: 34,
        exit_ema_period: 13,
        supertrend_period: 14,
        supertrend_multiplier: 2.5,
        macd_fast: 8,
        macd_slow: 21,
        macd_signal: 5,
      },
    });
    assert.ok(dualAndSt.overlays.some((o) => o.type === 'ema' && o.period === 8), 'Should extract entry_ema_fast 8');
    assert.ok(dualAndSt.overlays.some((o) => o.type === 'ema' && o.period === 34), 'Should extract entry_ema_slow 34');
    assert.ok(dualAndSt.overlays.some((o) => o.type === 'ema' && o.period === 13), 'Should extract exit_ema_period 13');
    assert.ok(dualAndSt.overlays.some((o) => o.type === 'supertrend' && o.period === 14 && o.mult === 2.5), 'Should extract Supertrend (14, 2.5)');
    assert.ok(dualAndSt.overlays.some((o) => o.type === 'donchian' && o.period === 5), 'Should extract breakout_hl H/L (5)');
    assert.equal(dualAndSt.oscillator?.type, 'macd');
    assert.equal(dualAndSt.oscillator?.fast, 8);

    const pbcAndMa = extractStrategyIndicatorSpecs({
      enabled_signals: ['ma', 'macd_pbc'],
      signal_params: { ma_period: 25, macd_pbc_trend_ema: 55 },
    });
    assert.ok(pbcAndMa.overlays.some((o) => o.type === 'sma' && o.period === 25), 'Should extract MA 25');
    assert.ok(pbcAndMa.overlays.some((o) => o.type === 'ema' && o.period === 55), 'Should extract MACD PBC trend EMA 55');
    assert.equal(pbcAndMa.oscillator?.type, 'macd');

    // 2. Regression guard: imperative .textContent stat refs MUST stay childless in JSX to prevent NotFoundError: insertBefore
    const chartSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/TradeCandlestickChart.jsx'), 'utf-8');
    assert.ok(chartSrc.includes('<strong ref={statChgRef} />'), 'statChgRef must be childless in JSX so textContent never detaches React text nodes');
    assert.ok(chartSrc.includes('<strong ref={statAmpRef}'), 'statAmpRef must be childless in JSX');
    assert.ok(chartSrc.includes('<span ref={oscValRef} className="text-[#eaecef]/90" />'), 'oscValRef must be childless in JSX');
    assert.ok(!chartSrc.includes('{lastChgPct >= 0'), 'Must not render React text children inside ref-mutated statChgRef');

    // 3. Right-side whitespace margin, zero-overlap top stats band & mobile touch pan/pinch gestures
    assert.ok(chartSrc.includes('rightGapSlots') && chartSrc.includes('visCount + rightGapSlots'), 'Chart must reserve right-axis whitespace gap');
    assert.ok(chartSrc.includes('chart-indicators-legend'), 'Chart must display clickable strategy indicator legend');
    assert.ok(!chartSrc.includes('absolute top-1 left-2 right-[72px]'), 'Stats & indicators band must sit above the canvas, never overlapping top candles');
    assert.ok(
      chartSrc.includes('pinchStartDist') &&
        chartSrc.includes("addEventListener('touchmove', onTouchMove, { passive: false })"),
      'Chart must support non-passive mobile 1-finger pan and 2-finger pinch-to-zoom gestures'
    );
  });

  test('computes post-change trade rate comparison (increased, reduced, steady, and <1h grace window)', () => {
    assert.equal(formatTradesPerDay(0), '0/d');
    assert.equal(formatTradesPerDay(0.45), '0.5/d');
    assert.equal(formatTradesPerDay(3.25), '3.3/d');
    assert.equal(formatTradesPerDay(12.4), '12/d');
    assert.equal(formatTradesPerDay(null), '—');

    const reduced = computeTradeRateComparison(4.0, 2.0);
    assert.equal(reduced.direction, 'reduced');
    assert.equal(reduced.deltaPct, -50);
    assert.equal(reduced.label, 'Reduced -50%');
    assert.equal(reduced.shortLabel, '↓ -50%');

    const increased = computeTradeRateComparison(2.0, 3.0);
    assert.equal(increased.direction, 'increased');
    assert.equal(increased.deltaPct, 50);
    assert.equal(increased.label, 'Increased +50%');
    assert.equal(increased.shortLabel, '↑ +50%');

    const steady = computeTradeRateComparison(2.0, 2.05);
    assert.equal(steady.direction, 'steady');
    assert.equal(steady.label, 'Steady');

    // Full timeline model: prior epoch = 4 trades / 2d = 2/d; post epoch = 1 trade / 2d = 0.5/d -> Reduced -75%
    const nowTs = Date.UTC(2026, 11, 5, 12, 0, 0);
    const changeTs = nowTs - 2 * MS_DAY;
    const model = buildPromotionTimelineModel({
      events: [
        {
          id: 'cfg-rate-1',
          action: 'config_change',
          strategy_label: 'RateCheck 1h',
          mode: 'paper',
          timestamp: changeTs,
          changes: [{ field: 'sl_pct', label: 'SL %', category: 'risk', before: '1.5%', after: '2.5%' }],
          categories: ['risk'],
        },
      ],
      trades: [
        { id: 'p1', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'RateCheck 1h', pnl: 20, rr: 1, exit_ts: changeTs - 2 * MS_DAY },
        { id: 'p2', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'RateCheck 1h', pnl: -10, rr: -1, exit_ts: changeTs - 1.5 * MS_DAY },
        { id: 'p3', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'RateCheck 1h', pnl: 25, rr: 1.2, exit_ts: changeTs - 1 * MS_DAY },
        { id: 'p4', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'RateCheck 1h', pnl: 15, rr: 0.8, exit_ts: changeTs - 0.5 * MS_DAY },
        { id: 'a1', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'RateCheck 1h', pnl: 30, rr: 1.5, exit_ts: changeTs + 1 * MS_DAY },
      ],
      mode: 'paper',
      nowTs,
    });
    assert.equal(model.events.length, 1);
    assert.equal(model.events[0].priorOutcome.tradesPerDay, 2);
    assert.equal(model.events[0].postOutcome.tradesPerDay, 0.5);
    assert.equal(model.events[0].deltas.tradeRateDirection, 'reduced');
    assert.equal(model.events[0].deltas.tradeRateLabel, 'Reduced -75%');

    // < 1h after a change with 0 post trades should NOT trigger a false -100% reduction
    const freshChangeTs = nowTs - 20 * 60_000;
    const freshModel = buildPromotionTimelineModel({
      events: [
        {
          id: 'cfg-fresh',
          action: 'config_change',
          strategy_label: 'RateCheck 1h',
          mode: 'paper',
          timestamp: freshChangeTs,
          changes: [{ field: 'tp_ratio', label: 'TP', category: 'risk', before: '1R', after: '1.5R' }],
          categories: ['risk'],
        },
      ],
      trades: [
        { id: 'p1', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'RateCheck 1h', pnl: 20, rr: 1, exit_ts: freshChangeTs - 2 * MS_DAY },
        { id: 'p2', status: 'CLOSED', paper_mode: true, trading_mode: 'paper', strategy_label: 'RateCheck 1h', pnl: 15, rr: 1, exit_ts: freshChangeTs - 1 * MS_DAY },
      ],
      mode: 'paper',
      nowTs,
    });
    assert.equal(freshModel.events[0].postOutcome.tradesPerDay, null);
    assert.equal(freshModel.events[0].deltas.tradeRateDirection, null);
  });

  test('charts resolve the main execution timeframe rather than scan_interval across multi-timeframe strategies', () => {
    // 1. 1h scan + 1h regime filters + 5m execution signals (e.g. LLN Low-Risk Impulse 1h/5m) -> 5m
    assert.equal(
      resolveChartIntervalForStrategy({
        scan_interval: '1h',
        enabled_signals: ['efficiency_ratio', 'atr_percentile', 'ema_dual', 'macd_impulse'],
        signal_timeframes: {
          efficiency_ratio: '1h',
          atr_percentile: '1h',
          ema_dual: '5m',
          macd_impulse: '5m',
        },
      }),
      '5m'
    );

    // 2. Fast 5m scan + explicit 1h execution signals -> 1h (not 5m scan)
    assert.equal(
      resolveChartIntervalForStrategy({
        scan_interval: '5m',
        enabled_signals: ['ema_dual', 'macd_pbc'],
        signal_timeframes: { ema_dual: '1h', macd_pbc: '1h' },
      }),
      '1h'
    );

    // 3. HTF Breakout resolves to htf_breakout_trigger_timeframe (not scan_interval and not ref TF)
    assert.equal(
      resolveChartIntervalForStrategy({
        scan_interval: '1m',
        enabled_signals: ['htf_breakout'],
        htf_breakout_ref_timeframe: '4h',
        htf_breakout_trigger_timeframe: '1h',
      }),
      '1h'
    );

    // 4. Execution signal takes priority over faster regime filter
    assert.equal(
      resolveChartIntervalForStrategy({
        scan_interval: '5m',
        enabled_signals: ['ema_dual', 'adx'],
        signal_timeframes: { ema_dual: '1h', adx: '15m' },
      }),
      '1h'
    );

    // 5. Partial trade.strategy_config preserves base strategyConfig signal_timeframes + snapshot details
    assert.equal(
      resolveChartIntervalForStrategy(
        {
          scan_interval: '1h',
          enabled_signals: ['efficiency_ratio', 'macd_impulse'],
          signal_timeframes: { efficiency_ratio: '1h', macd_impulse: '5m' },
        },
        {
          strategy_config: { scan_interval: '1h' },
          entry_signal_snapshot: {
            signalResult: {
              details: {
                efficiency_ratio: { fired: true, timeframe: '1h' },
                macd_impulse: { fired: true, timeframe: '5m' },
              },
            },
          },
        }
      ),
      '5m'
    );

    // 6. TradeCandlestickChart deep-merges signal_timeframes & passes full trade into resolver
    const chartSrc = fs.readFileSync(path.join(FRONTEND_SRC_DIR, 'components/TradeCandlestickChart.jsx'), 'utf-8');
    assert.ok(chartSrc.includes('signal_timeframes: {'), 'TradeCandlestickChart must deep-merge signal_timeframes');
    assert.ok(chartSrc.includes('resolveChartIntervalForStrategy(effectiveConfig, trade)'), 'TradeCandlestickChart must pass full trade to execution timeframe resolver');
    assert.ok(chartSrc.includes('Main execution timeframe'), 'TradeCandlestickChart must label the main execution timeframe');
  });
});

