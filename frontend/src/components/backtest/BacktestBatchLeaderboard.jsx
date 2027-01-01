import React, { useState, useMemo } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Check,
  Copy,
  Eye,
  RefreshCw,
  Square,
  X,
} from 'lucide-react';
import { cn } from '../ui/primitives';
import { fmtUSD, pnlClass } from '../../lib/theme';
import { sortBatchRows } from '../../utils/backtestBatch.js';

const SORT_COLUMNS = [
  { key: 'totalPnl', label: 'Net P&L', align: 'right' },
  { key: 'profitFactor', label: 'PF', align: 'right' },
  { key: 'winRate', label: 'Win Rate', align: 'right' },
  { key: 'maxDrawdownPct', label: 'Max DD', align: 'right' },
  { key: 'avgR', label: 'Avg R', align: 'right' },
  { key: 'totalTrades', label: 'Trades', align: 'right' },
];

export const BacktestBatchLeaderboard = ({
  batchState,
  activeSavedRunId,
  baselineRunId,
  copiedTarget,
  onInspectRow,
  onPinRow,
  onStopBatch,
  onCopyTable,
  onDismiss,
}) => {
  const [sortKey, setSortKey] = useState('totalPnl');
  const [sortDir, setSortDir] = useState('desc');

  const rows = batchState?.rows || [];
  const sortedRows = useMemo(
    () => sortBatchRows(rows, sortKey, sortDir),
    [rows, sortKey, sortDir]
  );

  if (!batchState || rows.length === 0) return null;

  const isRunning = Boolean(batchState.running);
  const completedCount = rows.filter((r) => r.status === 'done').length;
  const failedCount = rows.filter((r) => r.status === 'error').length;
  const totalCount = rows.length;
  const overallPct = totalCount > 0
    ? Math.min(
        100,
        Math.round(
          ((completedCount + failedCount + (isRunning ? (batchState.currentPresetPct || 0) / 100 : 0)) /
            totalCount) *
            100
        )
      )
    : 0;

  const handleSort = (key) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      // Lower drawdown is better when first clicking Max DD
      setSortDir(key === 'maxDrawdownPct' ? 'asc' : 'desc');
    }
  };

  let doneRank = 0;

  return (
    <section
      data-testid="bt-batch-leaderboard"
      className="bg-surface border border-border rounded-2xl overflow-hidden min-w-0"
      aria-label="Multi-Preset Batch Backtest Leaderboard"
    >
      {/* Header Bar */}
      <div className="px-3.5 py-2.5 border-b border-border/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {isRunning && <RefreshCw size={13} className="text-accent animate-spin shrink-0" />}
            <h3 className="text-xs sm:text-sm font-bold text-text truncate">
              Batch Backtest Leaderboard
            </h3>
            <span className="text-[11px] font-mono tabular-nums text-dim whitespace-nowrap shrink-0">
              {completedCount}/{totalCount} done
              {failedCount > 0 ? ` · ${failedCount} failed` : ''}
            </span>
          </div>
          <div className="text-[11px] text-dim font-mono tabular-nums truncate mt-0.5">
            {batchState.symbolsCount}p · {batchState.daysLabel} · {fmtUSD(batchState.startingBalance)}
            {batchState.uniqueIntervals?.length > 0 && (
              <>
                {' · '}
                {batchState.uniqueIntervals.length === 1
                  ? `Shared TF ${batchState.uniqueIntervals[0]} (kline cache reused)`
                  : `${batchState.uniqueIntervals.length} TFs grouped for cache reuse`}
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isRunning ? (
            <button
              type="button"
              data-testid="bt-batch-stop-btn"
              onClick={onStopBatch}
              className="min-h-[30px] px-2.5 rounded-lg border border-red/40 bg-red/10 text-red hover:bg-red/15 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Square size={11} fill="currentColor" />
              <span>Stop Batch</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                data-testid="bt-batch-copy-table-btn"
                onClick={() => onCopyTable({ sortKey, sortDir })}
                disabled={completedCount === 0}
                className="min-h-[30px] px-2.5 rounded-lg border border-border/70 bg-background/60 text-dim hover:text-text hover:border-border-hover text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors disabled:opacity-40"
              >
                {copiedTarget === 'batch-table' ? <Check size={12} className="text-green" /> : <Copy size={12} />}
                <span>{copiedTarget === 'batch-table' ? 'Copied Table' : 'Copy Table'}</span>
              </button>
              <button
                type="button"
                data-testid="bt-batch-dismiss-btn"
                onClick={onDismiss}
                title="Close batch leaderboard (all completed runs remain in Backtest History)"
                aria-label="Dismiss batch leaderboard"
                className="min-h-[30px] px-2 rounded-lg border border-border/70 bg-background/60 text-dim hover:text-text hover:border-border-hover text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
              >
                <X size={12} />
                <span className="hidden sm:inline">Close</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Sequential Live Progress Strip */}
      {isRunning && (
        <div className="px-3.5 py-2 bg-background/45 border-b border-border/50 flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px] min-w-0">
            <span className="text-text font-medium truncate">
              Running #{(batchState.currentIndex ?? 0) + 1}/{totalCount}:{' '}
              <strong className="font-semibold">{batchState.currentPresetName}</strong>
              {batchState.currentMessage ? (
                <span className="text-dim font-normal"> · {batchState.currentMessage}</span>
              ) : null}
            </span>
            <span className="font-mono font-bold tabular-nums text-accent shrink-0">
              {overallPct}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-background border border-border/40 overflow-hidden">
            <div
              className="h-full w-full bg-accent origin-left will-change-transform transition-transform duration-300 ease-out"
              style={{ transform: `scaleX(${Math.max(0.03, Math.min(1, overallPct / 100))})` }}
            />
          </div>
        </div>
      )}

      {/* High-Density Ranked Comparison Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-border/60 bg-background/40 text-[11px] text-dim font-semibold">
              <th className="py-2 pl-3.5 pr-2 w-10 whitespace-nowrap">#</th>
              <th className="py-2 px-2 whitespace-nowrap">Preset</th>
              {SORT_COLUMNS.map((col) => {
                const active = sortKey === col.key;
                return (
                  <th
                    key={col.key}
                    className="py-2 px-2 text-right whitespace-nowrap"
                  >
                    <button
                      type="button"
                      onClick={() => handleSort(col.key)}
                      className={cn(
                        'inline-flex items-center justify-end gap-1 cursor-pointer transition-colors hover:text-text',
                        active ? 'text-accent font-bold' : 'text-dim'
                      )}
                    >
                      <span>{col.label}</span>
                      {active && (sortDir === 'desc' ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
                    </button>
                  </th>
                );
              })}
              <th className="py-2 pl-2 pr-3.5 text-right whitespace-nowrap">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40">
            {sortedRows.map((row) => {
              const isDone = row.status === 'done';
              const isRowRunning = row.status === 'running';
              const isError = row.status === 'error';
              const isCancelled = row.status === 'cancelled';
              if (isDone) doneRank += 1;

              const isInspected = Boolean(row.savedRunId && activeSavedRunId === row.savedRunId);
              const isPinned = Boolean(row.savedRunId && baselineRunId === row.savedRunId);

              return (
                <tr
                  key={row.presetName}
                  className={cn(
                    'transition-colors',
                    isInspected
                      ? 'bg-accent/8'
                      : isRowRunning
                        ? 'bg-surface-elevated/45'
                        : 'hover:bg-surface-elevated/35'
                  )}
                >
                  <td className="py-2.5 pl-3.5 pr-2 font-mono tabular-nums text-dim whitespace-nowrap">
                    {isDone ? (
                      <span className={cn(doneRank === 1 ? 'text-accent font-bold' : 'text-dim')}>
                        #{doneRank}
                      </span>
                    ) : isRowRunning ? (
                      <RefreshCw size={12} className="text-accent animate-spin" />
                    ) : (
                      '—'
                    )}
                  </td>

                  <td className="py-2.5 px-2 min-w-[170px] max-w-[260px]">
                    <div className="font-semibold text-text truncate strategy-name" title={row.presetName}>
                      {row.presetName}
                    </div>
                    <div className="text-[10.5px] text-dim font-mono truncate">
                      {row.effectiveInterval}
                      {row.signalsLabel ? ` · ${row.signalsLabel}` : ''}
                      {isDone && row.elapsedMs > 0 ? ` · ${(row.elapsedMs / 1000).toFixed(1)}s` : ''}
                    </div>
                  </td>

                  {isDone ? (
                    <>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={cn('font-semibold', pnlClass(row.totalPnl))}>
                          {fmtUSD(row.totalPnl)}
                        </div>
                        <div className="text-[10.5px] text-dim">
                          {row.returnPct >= 0 ? '+' : ''}
                          {row.returnPct.toFixed(1)}%
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap font-semibold text-text">
                        {Number.isFinite(row.profitFactor) ? row.profitFactor.toFixed(2) : '0.00'}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap text-text">
                        {row.winRate.toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap text-red/90">
                        -{row.maxDrawdownPct.toFixed(1)}%
                      </td>
                      <td
                        className={cn(
                          'py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap',
                          row.avgR > 0 ? 'text-green' : row.avgR < 0 ? 'text-red' : 'text-dim'
                        )}
                      >
                        {row.avgR >= 0 ? '+' : ''}
                        {row.avgR.toFixed(2)}R
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap text-text">
                        {row.totalTrades}
                      </td>
                      <td className="py-2.5 pl-2 pr-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onInspectRow(row)}
                            className={cn(
                              'min-h-[26px] px-2 rounded-md border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap',
                              isInspected
                                ? 'border-accent/50 bg-accent/15 text-accent'
                                : 'border-border/70 bg-background/60 text-dim hover:text-text hover:border-border-hover'
                            )}
                          >
                            <Eye size={11} />
                            <span>{isInspected ? 'Viewing' : 'Inspect'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onPinRow(row)}
                            title="Pin as Baseline A to diff against any other batch preset"
                            className={cn(
                              'min-h-[26px] px-2 rounded-md border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap',
                              isPinned
                                ? 'border-green/45 bg-green/12 text-green'
                                : 'border-border/70 bg-background/60 text-dim hover:text-text hover:border-border-hover'
                            )}
                          >
                            <Bookmark size={11} />
                            <span>{isPinned ? 'Baseline' : 'Pin'}</span>
                          </button>
                        </div>
                      </td>
                    </>
                  ) : (
                    <td colSpan={7} className="py-2.5 pl-2 pr-3.5 text-right text-[11px] font-mono">
                      {isRowRunning ? (
                        <span className="text-accent">Running ({batchState.currentPresetPct || 0}%)…</span>
                      ) : isError ? (
                        <span className="text-red truncate inline-block max-w-[320px]" title={row.error}>
                          Failed: {row.error || 'Execution error'}
                        </span>
                      ) : isCancelled ? (
                        <span className="text-dim">Cancelled</span>
                      ) : (
                        <span className="text-dim">Queued</span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};
