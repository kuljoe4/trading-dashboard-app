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
  buildPromotionEventPayload,
  mergePromotionEvents,
  buildPromotionTimelineModel,
  mapPromotionEventsToEquityCurve,
} from '../utils/promotionTimeline.js';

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
});
