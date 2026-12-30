import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MAX_BATCH_PRESETS,
  resolveBatchEffectiveInterval,
  planBatchExecutionQueue,
  extractBatchRowSummary,
  sortBatchRows,
  buildBatchLeaderboardMarkdown,
} from '../utils/backtestBatch.js';

describe('Multi-Preset Batch Backtest Utilities & UI Wiring', () => {
  it('plans shared-interval batch queue with 1 fetch group and N-1 cached runs', () => {
    const presets = [
      { name: 'bnf-mean-rev-25', config: { scan_interval: '1d', enabled_signals: ['bnf_deviation'] } },
      { name: 'squeeze-btc-1d-sma', config: { scan_interval: '1d', enabled_signals: ['ma_compression'] } },
      { name: 'squeeze-htf-1h-ema', config: { scan_interval: '1h', enabled_signals: ['ma_compression'] } },
    ];

    const shared = planBatchExecutionQueue(presets, '1d', false);
    assert.equal(shared.queue.length, 3);
    assert.deepEqual(shared.uniqueIntervals, ['1d']);
    assert.equal(shared.estimatedFetchGroups, 1);
    assert.equal(shared.estimatedCachedRuns, 2);
    assert.equal(resolveBatchEffectiveInterval(presets[2], '1d', false), '1d');
  });

  it('groups presets by their own interval when usePresetIntervals is enabled to maximize kline cache hits', () => {
    const presets = [
      { name: 'A-1d', config: { scan_interval: '1d' } },
      { name: 'B-1h', config: { scan_interval: '1h' } },
      { name: 'C-1d', config: { scan_interval: '1d' } },
      { name: 'D-1h', config: { scan_interval: '1h' } },
    ];

    const grouped = planBatchExecutionQueue(presets, '15m', true);
    assert.deepEqual(
      grouped.queue.map((x) => x.name),
      ['A-1d', 'C-1d', 'B-1h', 'D-1h']
    );
    assert.deepEqual(grouped.uniqueIntervals, ['1d', '1h']);
    assert.equal(grouped.estimatedFetchGroups, 2);
    assert.equal(grouped.estimatedCachedRuns, 2);
  });

  it('extracts metrics, sorts completed runs ahead of queued/failed rows, and exports Markdown table', () => {
    const rowA = {
      queueIndex: 0,
      ...extractBatchRowSummary({
        presetName: 'bnf-mean-rev-25',
        effectiveInterval: '1d',
        config: { enabled_signals: ['bnf_deviation'] },
        result: {
          totalTrades: 12,
          totalPnl: 420.5,
          profitFactor: 1.85,
          winRate: 58.3,
          maxDrawdownPct: 4.2,
          startingBalance: 10000,
          trades: [{ rr_achieved: 1.5 }, { rr_achieved: -1.0 }],
        },
        savedRunId: 'run-a',
        elapsedMs: 1400,
      }),
    };
    const rowB = {
      queueIndex: 1,
      ...extractBatchRowSummary({
        presetName: 'squeeze-btc-1d-sma',
        effectiveInterval: '1d',
        config: { enabled_signals: ['ma_compression'] },
        result: {
          totalTrades: 9,
          totalPnl: 910.0,
          profitFactor: 2.4,
          winRate: 66.7,
          maxDrawdownPct: 2.8,
          startingBalance: 10000,
          avgR: 0.92,
        },
        savedRunId: 'run-b',
        elapsedMs: 320,
      }),
    };
    const rowErr = {
      queueIndex: 2,
      presetName: 'broken-preset',
      effectiveInterval: '5m',
      status: 'error',
      error: 'No candles',
    };

    const sorted = sortBatchRows([rowErr, rowA, rowB], 'totalPnl', 'desc');
    assert.equal(sorted[0].presetName, 'squeeze-btc-1d-sma');
    assert.equal(sorted[1].presetName, 'bnf-mean-rev-25');
    assert.equal(sorted[2].presetName, 'broken-preset');
    assert.equal(rowA.avgR, 0.25);

    const md = buildBatchLeaderboardMarkdown(sorted, {
      symbols: ['BTCUSDT', 'ETHUSDT'],
      daysLabel: '30 days',
      startingBalance: 10000,
    });
    assert.ok(md.includes('| #1 | squeeze-btc-1d-sma | 1d | +$910.00 |'));
    assert.ok(md.includes('| #2 | bnf-mean-rev-25 | 1d | +$420.50 |'));
    assert.ok(md.includes('Error: No candles'));
    assert.ok(MAX_BATCH_PRESETS >= 10);
  });

  it('wires Single/Batch switch, checklist picker, sequential runner, and leaderboard in BacktestPanel', () => {
    const panelSrc = fs.readFileSync(new URL('../components/BacktestPanel.jsx', import.meta.url), 'utf8');
    assert.ok(panelSrc.includes('bt-preset-mode-single'));
    assert.ok(panelSrc.includes('bt-preset-mode-batch'));
    assert.ok(panelSrc.includes('bt-batch-preset-picker'));
    assert.ok(panelSrc.includes('BacktestBatchLeaderboard'));
    assert.ok(panelSrc.includes('handleRunBatchBacktest'));
    const triggerIdx = panelSrc.indexOf('const triggerCopyFeedback = useCallback');
    const copyBatchIdx = panelSrc.indexOf('const handleCopyBatchTable = useCallback');
    assert.ok(triggerIdx > 0 && copyBatchIdx > triggerIdx, 'triggerCopyFeedback must be declared before handleCopyBatchTable');
  });
});
