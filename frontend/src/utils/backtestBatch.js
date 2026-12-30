import { formatSignalLabel } from './strategyDiagnostics.js';

export const MAX_BATCH_PRESETS = 12;

export function resolveBatchEffectiveInterval(preset, sharedInterval = '15m', usePresetIntervals = false) {
  if (!usePresetIntervals) {
    return sharedInterval || '15m';
  }
  const cfg = preset?.config || {};
  return (
    cfg.backtest_config?.scan_interval ||
    cfg.backtest_config?.scanInterval ||
    cfg.scan_interval ||
    sharedInterval ||
    '15m'
  );
}

/**
 * Orders selected presets by effective interval so presets sharing the same
 * timeframe run back-to-back while the backend's 10-minute superset kline cache
 * is hot — minimizing Binance REST weight and execution time.
 */
export function planBatchExecutionQueue(presetsList = [], sharedInterval = '15m', usePresetIntervals = false) {
  const valid = (Array.isArray(presetsList) ? presetsList : []).filter((p) => p && p.name);
  const annotated = valid.map((preset, originalIndex) => {
    const effectiveInterval = resolveBatchEffectiveInterval(preset, sharedInterval, usePresetIntervals);
    return {
      preset,
      name: preset.name,
      effectiveInterval,
      originalIndex,
    };
  });

  // Group by effectiveInterval while preserving first-seen interval order & relative preset order
  const intervalOrder = new Map();
  for (const item of annotated) {
    if (!intervalOrder.has(item.effectiveInterval)) {
      intervalOrder.set(item.effectiveInterval, intervalOrder.size);
    }
  }

  const queue = [...annotated].sort((a, b) => {
    const groupDiff = intervalOrder.get(a.effectiveInterval) - intervalOrder.get(b.effectiveInterval);
    if (groupDiff !== 0) return groupDiff;
    return a.originalIndex - b.originalIndex;
  });

  const uniqueIntervals = Array.from(intervalOrder.keys());
  const estimatedFetchGroups = uniqueIntervals.length;
  const estimatedCachedRuns = Math.max(0, queue.length - estimatedFetchGroups);

  return {
    queue,
    uniqueIntervals,
    estimatedFetchGroups,
    estimatedCachedRuns,
  };
}

function summarizeSignalsCompact(config) {
  const list = Array.isArray(config?.enabled_signals) ? config.enabled_signals : [];
  if (list.length === 0) return 'Momentum';
  const labels = list.slice(0, 2).map((k) => formatSignalLabel(k));
  return list.length > 2 ? `${labels.join(' + ')} +${list.length - 2}` : labels.join(' + ');
}

export function extractBatchRowSummary({
  presetName,
  effectiveInterval,
  config,
  result,
  savedRunId = null,
  elapsedMs = 0,
  startingBalance = 10000,
}) {
  const totalTrades = Number(result?.totalTrades ?? (Array.isArray(result?.trades) ? result.trades.length : 0)) || 0;
  const totalPnl = Number(result?.totalPnl ?? 0) || 0;
  const baseBal = Number(result?.startingBalance || startingBalance || 10000) || 10000;
  const returnPct = baseBal > 0 ? (totalPnl / baseBal) * 100 : 0;
  const rawPf = Number(result?.profitFactor ?? 0);
  const profitFactor = Number.isFinite(rawPf) ? rawPf : 0;
  const winRate = Number(result?.winRate ?? 0) || 0;
  const maxDrawdownPct = Math.abs(Number(result?.maxDrawdownPct ?? result?.maxDrawdown ?? 0) || 0);

  let avgR = Number(result?.avgR);
  if (!Number.isFinite(avgR)) {
    const trades = Array.isArray(result?.trades) ? result.trades : [];
    let sumR = 0;
    let rCount = 0;
    for (let i = 0; i < trades.length; i++) {
      const r = Number(trades[i]?.rr_achieved ?? trades[i]?.r_multiple);
      if (Number.isFinite(r)) {
        sumR += r;
        rCount++;
      }
    }
    avgR = rCount > 0 ? sumR / rCount : 0;
  }

  const expectancy = totalTrades > 0 ? totalPnl / totalTrades : 0;

  return {
    presetName,
    effectiveInterval,
    signalsLabel: summarizeSignalsCompact(config),
    status: 'done',
    error: null,
    savedRunId,
    elapsedMs,
    totalTrades,
    totalPnl,
    returnPct,
    profitFactor,
    winRate,
    maxDrawdownPct,
    avgR,
    expectancy,
  };
}

export function sortBatchRows(rows = [], sortKey = 'totalPnl', sortDir = 'desc') {
  const list = Array.isArray(rows) ? [...rows] : [];
  const statusWeight = (status) => {
    if (status === 'done') return 0;
    if (status === 'running') return 1;
    if (status === 'queued') return 2;
    return 3; // error / cancelled
  };

  const dir = sortDir === 'asc' ? 1 : -1;

  return list.sort((a, b) => {
    const sw = statusWeight(a.status) - statusWeight(b.status);
    if (sw !== 0) return sw;
    if (a.status !== 'done') return (a.queueIndex ?? 0) - (b.queueIndex ?? 0);

    if (sortKey === 'presetName') {
      return dir * String(a.presetName || '').localeCompare(String(b.presetName || ''));
    }

    const av = Number(a[sortKey] ?? 0);
    const bv = Number(b[sortKey] ?? 0);
    if (av !== bv) return dir * (av - bv);
    // Stable tie-breaker: higher Net P&L, then higher Profit Factor
    if (a.totalPnl !== b.totalPnl) return b.totalPnl - a.totalPnl;
    return b.profitFactor - a.profitFactor;
  });
}

export function buildBatchLeaderboardMarkdown(rows = [], meta = {}) {
  const sorted = sortBatchRows(rows, meta.sortKey || 'totalPnl', meta.sortDir || 'desc');
  const lines = [
    `# Multi-Preset Batch Backtest Leaderboard`,
    `Pairs: ${(meta.symbols || []).join(', ') || '—'} · Period: ${meta.daysLabel || `${meta.days || 14}d`} · Capital: $${Number(meta.startingBalance || 10000).toLocaleString()}`,
    '',
    '| Rank | Preset | TF | Net P&L | Return | PF | Win Rate | Max DD | Avg R | Trades | Status |',
    '| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |',
  ];

  let rank = 0;
  for (const row of sorted) {
    if (row.status === 'done') {
      rank += 1;
      const pnlStr = `${row.totalPnl >= 0 ? '+' : '-'}$${Math.abs(row.totalPnl).toFixed(2)}`;
      const retStr = `${row.returnPct >= 0 ? '+' : ''}${row.returnPct.toFixed(1)}%`;
      const pfStr = Number.isFinite(row.profitFactor) ? row.profitFactor.toFixed(2) : '0.00';
      const wrStr = `${row.winRate.toFixed(1)}%`;
      const ddStr = `-${row.maxDrawdownPct.toFixed(1)}%`;
      const rStr = `${row.avgR >= 0 ? '+' : ''}${row.avgR.toFixed(2)}R`;
      lines.push(
        `| #${rank} | ${row.presetName} | ${row.effectiveInterval} | ${pnlStr} | ${retStr} | ${pfStr} | ${wrStr} | ${ddStr} | ${rStr} | ${row.totalTrades} | Done |`
      );
    } else {
      lines.push(
        `| — | ${row.presetName} | ${row.effectiveInterval} | — | — | — | — | — | — | — | ${row.error ? `Error: ${row.error}` : row.status} |`
      );
    }
  }
  return lines.join('\n');
}
