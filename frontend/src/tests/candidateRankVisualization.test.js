import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareCandidatesByRank, formatCandidateRankMeta, buildNearestCandidatesIndex } from '../utils/candidateRankFormat.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Candidate rank formatting and visualization', () => {
  test('formatCandidateRankMeta formats lookback SL headroom and cross states cleanly in O(1)', () => {
    const qualified = formatCandidateRankMeta({
      symbol: 'BTCUSDT',
      score: 82,
      candidate_rank: {
        tier: 4,
        sl_status: 'within_cap',
        raw_sl_dist_pct: 0.85,
        sl_max_pct: 2.5,
        sl_cap_used_pct: 34.0,
        sl_cap_room_pct: 1.65,
        pullback_status: 'verified',
        pullback_count: 1,
        max_pullbacks: 2,
        trough_headroom: 1,
      },
    });

    assert.strictEqual(qualified.hasRankData, true);
    assert.strictEqual(qualified.hasSlCap, true);
    assert.strictEqual(qualified.hasPullback, true);
    assert.strictEqual(qualified.slShortLabel, '0.85/2.5%');
    assert.strictEqual(qualified.slTone, 'green');
    assert.strictEqual(qualified.crossShortLabel, '1/2✓');
    assert.strictEqual(qualified.crossTone, 'green');
    assert.strictEqual(qualified.tierLabel, 'Qualified');
    assert.strictEqual(qualified.summaryLine, '0.85/2.5% · 1/2✓');
    assert.ok(qualified.slBarScale > 0.3 && qualified.slBarScale < 0.4);

    const deranked = formatCandidateRankMeta({
      symbol: 'ETHUSDT',
      score: 90,
      candidate_rank: {
        tier: 2,
        sl_status: 'within_cap',
        raw_sl_dist_pct: 1.2,
        sl_max_pct: 2.5,
        sl_cap_used_pct: 48.0,
        sl_cap_room_pct: 1.3,
        pullback_status: 'unlocated_cross',
        pullback_count: 1,
        max_pullbacks: 2,
      },
    });

    assert.strictEqual(deranked.tierLabel, 'Deranked');
    assert.strictEqual(deranked.tierTone, 'amber');
    assert.strictEqual(deranked.crossShortLabel, '1/2 stale');
    assert.strictEqual(deranked.compactLine, 'Stale');

    const clamped = formatCandidateRankMeta({
      symbol: 'SOLUSDT',
      score: 88,
      candidate_rank: {
        tier: 1,
        sl_status: 'clamped',
        raw_sl_dist_pct: 4.2,
        sl_max_pct: 2.5,
        sl_cap_used_pct: 168.0,
        sl_cap_room_pct: -1.7,
        pullback_status: 'disabled',
      },
    });

    assert.strictEqual(clamped.tierLabel, 'Over Cap');
    assert.strictEqual(clamped.slShortLabel, '4.2>2.5%');
    assert.strictEqual(clamped.slBarScale, 1);

    const empty = formatCandidateRankMeta({ symbol: 'XRPUSDT', score: 50 });
    assert.strictEqual(empty.hasRankData, false);
    assert.strictEqual(empty.summaryLine, '');
  });

  test('compareCandidatesByRank enforces tier > SL cap > cross quality > cap room > view tie-breaker', () => {
    const candidates = [
      {
        symbol: 'CLAMPED',
        score: 95,
        proximity: 99,
        candidate_rank: { tier: 1, sl_status: 'clamped', sl_cap_room_pct: -1.2, pullback_status: 'verified' },
      },
      {
        symbol: 'DERANKED',
        score: 92,
        proximity: 95,
        candidate_rank: { tier: 2, sl_status: 'within_cap', sl_cap_room_pct: 1.4, pullback_status: 'unlocated_cross' },
      },
      {
        symbol: 'AWAITING',
        score: 75,
        proximity: 70,
        candidate_rank: { tier: 3, sl_status: 'within_cap', sl_cap_room_pct: 1.1, pullback_status: 'awaiting_ema' },
      },
      {
        symbol: 'TIGHT_VALID',
        score: 65,
        proximity: 60,
        candidate_rank: { tier: 4, sl_status: 'within_cap', sl_cap_room_pct: 1.8, pullback_status: 'verified', trough_headroom: 2 },
      },
      {
        symbol: 'WIDER_VALID',
        score: 80,
        proximity: 85,
        candidate_rank: { tier: 4, sl_status: 'within_cap', sl_cap_room_pct: 0.7, pullback_status: 'verified', trough_headroom: 1 },
      },
      {
        symbol: 'FIRED_READY',
        score: 70,
        proximity: 90,
        signalResult: { allFired: true },
        candidate_rank: { tier: 6, sl_status: 'within_cap', sl_cap_room_pct: 1.2, pullback_status: 'verified', trough_headroom: 1 },
      },
    ];

    const sortedByProx = [...candidates].sort((a, b) => compareCandidatesByRank(a, b, 'proximity'));
    assert.deepStrictEqual(
      sortedByProx.map((c) => c.symbol),
      ['FIRED_READY', 'TIGHT_VALID', 'WIDER_VALID', 'AWAITING', 'DERANKED', 'CLAMPED']
    );
  });

  test('ScannerOverlay, ScannerPreview, and StrategyDetailView wire lightweight ranking visualizations cleanly', () => {
    const overlaySrc = fs.readFileSync(path.join(__dirname, '../components/ScannerOverlay.jsx'), 'utf8');
    const previewSrc = fs.readFileSync(path.join(__dirname, '../components/ScannerPreview.jsx'), 'utf8');
    const detailSrc = fs.readFileSync(path.join(__dirname, '../views/StrategyDetailView.jsx'), 'utf8');

    assert.ok(
      overlaySrc.includes('compareCandidatesByRank(a, b, \'score\')') &&
      overlaySrc.includes('data-testid="scanner-rank-strip"') &&
      overlaySrc.includes('scaleX(${rankMeta.slBarScale})'),
      'ScannerOverlay must render single-pass rank tier strip, GPU scaleX SL bar, and unified comparator'
    );

    assert.ok(
      previewSrc.includes('formatCandidateRankMeta(opp)') &&
      previewSrc.includes('rankMeta.compactLine'),
      'ScannerPreview must display concise rank cue inline while preserving row height'
    );

    assert.ok(
      detailSrc.includes("compareCandidatesByRank(a, b, 'proximity')") &&
      detailSrc.includes('formatCandidateRankMeta(opp)') &&
      detailSrc.includes('rankSummary'),
      'StrategyDetailView must align proximityLeaderboard and rotation reasons with candidate_rank'
    );
  });

  test('buildNearestCandidatesIndex surfaces truly nearest actionable candidates and per-signal closest symbols', () => {
    const cfg = {
      enabled_signals: ['ema_dual_close', 'macd_impulse'],
      signal_logic: 'all',
      global_scanner_enabled: false,
    };
    const opps = [
      {
        symbol: 'BTCUSDT',
        dir: 'long',
        score: 95,
        candidate_rank: { tier: 2, sl_status: 'within_cap', sl_cap_room_pct: 2.0, pullback_status: 'verified' },
        signalResult: {
          allFired: false,
          signals: {
            ema_dual_close: { fired: true, value: 65100, threshold: 65000, threshold_is_price: true },
            macd_impulse: {
              fired: false,
              rejected: true,
              status: 'blocked',
              value: 8,
              threshold: 2,
              macd_filter: {
                mode: 'macd_impulse',
                histogram: 0.004,
                prev_histogram: 0.003,
                bar_count: 8,
                max_entry_candle: 2,
                rejected: true,
              },
            },
          },
        },
      },
      {
        symbol: 'SOLUSDT',
        dir: 'long',
        score: 78,
        candidate_rank: { tier: 4, sl_status: 'within_cap', sl_cap_room_pct: 1.1, pullback_status: 'verified' },
        signalResult: {
          allFired: false,
          signals: {
            ema_dual_close: { fired: false, value: 149.7, threshold: 150.0, threshold_is_price: true },
            macd_impulse: {
              fired: false,
              rejected: false,
              status: 'approaching',
              value: 0,
              threshold: 1,
              macd_filter: {
                mode: 'macd_impulse',
                histogram: -0.0004,
                prev_histogram: -0.0022,
                recent_hist: [-0.006, -0.004, -0.0022, -0.0004],
                expected_sign: 'positive',
              },
            },
          },
        },
      },
      {
        symbol: 'AVAXUSDT',
        dir: 'long',
        score: 82,
        candidate_rank: { tier: 4, sl_status: 'within_cap', sl_cap_room_pct: 1.5, pullback_status: 'verified' },
        signalResult: {
          allFired: false,
          signals: {
            ema_dual_close: { fired: false, value: 39.98, threshold: 40.0, threshold_is_price: true },
            macd_impulse: {
              fired: false,
              rejected: false,
              status: 'approaching',
              value: 0,
              threshold: 1,
              macd_filter: {
                mode: 'macd_impulse',
                histogram: -0.006,
                prev_histogram: -0.003,
                recent_hist: [-0.001, -0.003, -0.006],
                expected_sign: 'positive',
              },
            },
          },
        },
      },
    ];

    const idx = buildNearestCandidatesIndex(opps, cfg);
    assert.deepStrictEqual(
      idx.ordered.map((o) => o.symbol),
      ['SOLUSDT', 'AVAXUSDT', 'BTCUSDT'],
      'Actionable near-zero SOLUSDT must rank #1 ahead of far AVAXUSDT and late-bar8 BTCUSDT'
    );
    assert.strictEqual(idx.nearestBySignal.macd_impulse?.symbol, 'SOLUSDT');
    assert.ok(idx.nearestBySignal.macd_impulse.signalPct >= 85);
    assert.strictEqual(idx.nearestBySignal.ema_dual_close?.symbol, 'BTCUSDT');

    const gaugeSrc = fs.readFileSync(path.join(__dirname, '../components/ui/CandidateConditionsGauge.jsx'), 'utf8');
    assert.ok(gaugeSrc.includes('data-testid="nearest-candidates-strip"'), 'CandidateConditionsGauge must render nearest-candidates-strip');
    assert.ok(gaugeSrc.includes('condition-nearest-jump-'), 'CandidateConditionsGauge must render per-condition nearest jump cue');
  });
});

