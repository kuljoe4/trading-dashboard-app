import React, { useState, useEffect, useMemo, useCallback, memo, Suspense } from 'react';
import {
  Grid3X3,
  RefreshCw,
  X,
  TrendingUp,
  TrendingDown,
  Minus,
  AlertTriangle,
  CandlestickChart,
  Loader2,
  AlertCircle,
  Info,
  Layers,
} from 'lucide-react';
import { sessionAPI } from '../api/client';
import { cn, Tooltip } from './ui/primitives';
import { lazyWithRetry } from '../lib/lazy';
import { INTERVAL_MS, resolveChartIntervalForStrategy } from '../utils/candlestickIndicators';

const LazyTradeCandlestickChart = lazyWithRetry(() => import('./TradeCandlestickChart'));

const VIEW_MODES = [
  { id: 'sync', label: '15m / 1h / 4h Sync' },
  { id: 'pairwise', label: 'Asset Correlation' },
];

const SYNC_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'synced', label: 'Synced' },
  { id: 'bull', label: 'Bull' },
  { id: 'bear', label: 'Bear' },
  { id: 'divergent', label: 'Divergent' },
];

const PAIRWISE_INTERVALS = [
  { id: 'blended', label: 'Blended' },
  { id: '15m', label: '15m' },
  { id: '1h', label: '1h' },
  { id: '4h', label: '4h' },
];

const LOOKBACK_OPTIONS = [24, 36, 60];

function formatPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 10000) return n.toFixed(1);
  if (n >= 100) return n.toFixed(2);
  if (n >= 1) return n.toFixed(3);
  if (n >= 0.01) return n.toFixed(4);
  return n.toPrecision(4);
}

function shortSym(sym) {
  return String(sym || '').replace(/USDT$/i, '');
}

function momentumCellStyle(score, available) {
  if (!available) return { backgroundColor: 'rgba(148, 163, 184, 0.05)' };
  const abs = Math.min(100, Math.abs(Number(score) || 0));
  if (abs < 14) return { backgroundColor: 'rgba(148, 163, 184, 0.08)' };
  const alpha = (0.1 + (abs / 100) * 0.34).toFixed(3);
  return score > 0
    ? { backgroundColor: `rgba(16, 185, 129, ${alpha})` }
    : { backgroundColor: `rgba(244, 63, 94, ${alpha})` };
}

function corrCellStyle(r, isDiag) {
  if (isDiag) return { backgroundColor: 'rgba(99, 102, 241, 0.14)' };
  if (r === null || r === undefined || !Number.isFinite(r)) {
    return { backgroundColor: 'rgba(148, 163, 184, 0.05)' };
  }
  const abs = Math.min(1, Math.abs(r));
  if (abs < 0.15) return { backgroundColor: 'rgba(148, 163, 184, 0.07)' };
  const alpha = (0.09 + abs * 0.36).toFixed(3);
  return r > 0
    ? { backgroundColor: `rgba(16, 185, 129, ${alpha})` }
    : { backgroundColor: `rgba(244, 63, 94, ${alpha})` };
}

function syncTextColor(syncState) {
  if (syncState === 'bull_sync') return 'text-emerald-400';
  if (syncState === 'bear_sync') return 'text-rose-400';
  if (syncState === 'partial_bull' || syncState === 'weak_bull') return 'text-emerald-300/80';
  if (syncState === 'partial_bear' || syncState === 'weak_bear') return 'text-rose-300/80';
  if (syncState === 'divergent') return 'text-amber-400';
  return 'text-dim';
}

function renderDirectionGlyph(direction) {
  if (direction === 'bull') return <TrendingUp size={10} className="text-emerald-400 shrink-0" aria-hidden="true" />;
  if (direction === 'bear') return <TrendingDown size={10} className="text-rose-400 shrink-0" aria-hidden="true" />;
  return <Minus size={10} className="text-dim shrink-0" aria-hidden="true" />;
}

/**
 * Optional, On-Demand Multi-Timeframe (15m / 1h / 4h) Momentum & Correlation Matrix Widget.
 *
 * Strictly fetched ONLY when mounted/opened by the user (zero background polling,
 * 0 extra Binance REST API weight — reads warmed RAM kline buffers).
 */
export const MtfCorrelationMatrixWidget = memo(function MtfCorrelationMatrixWidget({
  symbols = null,
  strategyConfig = null,
  onClose = null,
  inlineChart = true,
  className = '',
}) {
  const [viewMode, setViewMode] = useState('sync');
  const [syncFilter, setSyncFilter] = useState('all');
  const [pairwiseTf, setPairwiseTf] = useState('blended');
  const [lookback, setLookback] = useState(36);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [selectedSymbol, setSelectedSymbol] = useState(null);
  const strategyExecInterval = useMemo(
    () => (strategyConfig ? resolveChartIntervalForStrategy(strategyConfig) : '15m'),
    [strategyConfig]
  );
  const [chartInterval, setChartInterval] = useState(() =>
    strategyConfig ? resolveChartIntervalForStrategy(strategyConfig) : '15m'
  );
  useEffect(() => {
    setChartInterval(strategyExecInterval);
  }, [strategyExecInterval]);
  const chartIntervalOptions = useMemo(() => {
    const set = new Set(['15m', '1h', '4h']);
    if (strategyExecInterval && INTERVAL_MS[strategyExecInterval]) {
      set.add(strategyExecInterval);
    }
    return Array.from(set).sort((a, b) => (INTERVAL_MS[a] || 0) - (INTERVAL_MS[b] || 0));
  }, [strategyExecInterval]);
  const [selectedPair, setSelectedPair] = useState(null);

  const symbolsParam = Array.isArray(symbols) && symbols.length > 0
    ? symbols.slice(0, 20).join(',')
    : '';

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    sessionAPI
      .getMtfCorrelation(
        {
          lookback,
          limit: 12,
          ...(symbolsParam ? { symbols: symbolsParam } : {}),
        },
        { signal: controller.signal }
      )
      .then((res) => {
        if (!active) return;
        const payload = res?.data && typeof res.data === 'object' ? res.data : res;
        setData(payload || null);
        setLoading(false);
      })
      .catch((err) => {
        if (
          !active ||
          err?.name === 'AbortError' ||
          err?.name === 'CanceledError' ||
          err?.code === 'ERR_CANCELED'
        ) {
          return;
        }
        setError(
          err?.response?.data?.message ||
            err?.response?.data?.error ||
            err?.message ||
            'Failed to compute multi-timeframe correlation matrix'
        );
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [lookback, symbolsParam, refreshTick]);

  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const summary = data?.summary || null;
  const pairwise = data?.pairwise || null;

  const filteredRows = useMemo(() => {
    if (syncFilter === 'all') return rows;
    if (syncFilter === 'synced') {
      return rows.filter(
        (r) =>
          r.syncState === 'bull_sync' ||
          r.syncState === 'bear_sync' ||
          r.syncState === 'partial_bull' ||
          r.syncState === 'partial_bear'
      );
    }
    if (syncFilter === 'bull') {
      return rows.filter((r) => r.syncState === 'bull_sync' || r.syncState === 'partial_bull');
    }
    if (syncFilter === 'bear') {
      return rows.filter((r) => r.syncState === 'bear_sync' || r.syncState === 'partial_bear');
    }
    if (syncFilter === 'divergent') {
      return rows.filter((r) => r.syncState === 'divergent');
    }
    return rows;
  }, [rows, syncFilter]);

  const selectedRow = useMemo(
    () => rows.find((r) => r.symbol === selectedSymbol) || null,
    [rows, selectedSymbol]
  );

  const handleRowClick = useCallback((row) => {
    setSelectedSymbol((prev) => (prev === row.symbol ? null : row.symbol));
  }, []);

  const handlePairCellClick = useCallback((symA, symB, i, j) => {
    if (i === j || !pairwise?.matrices) return;
    setSelectedPair({
      a: symA,
      b: symB,
      r15: pairwise.matrices['15m']?.[i]?.[j] ?? null,
      r1h: pairwise.matrices['1h']?.[i]?.[j] ?? null,
      r4h: pairwise.matrices['4h']?.[i]?.[j] ?? null,
      blended: pairwise.matrices.blended?.[i]?.[j] ?? null,
    });
  }, [pairwise]);

  const activeMatrix = pairwise?.matrices?.[pairwiseTf] || [];
  const pairSymbols = Array.isArray(pairwise?.symbols) ? pairwise.symbols : [];

  return (
    <div
      data-testid="mtf-correlation-matrix-widget"
      className={cn(
        'rounded-xl border border-border/80 bg-surface overflow-hidden w-full',
        className
      )}
    >
      {/* Header Toolbar */}
      <div className="px-3.5 py-2.5 border-b border-border/70 bg-background/50 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Grid3X3 size={14} className="text-accent shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="text-xs font-bold text-text tracking-tight truncate">
                Multi-Timeframe Correlation Matrix
              </h3>
              <Tooltip content="Evaluates synchronized directional momentum across 15m, 1h, and 4h intervals plus pairwise return correlations (r) from local candle buffers with zero extra exchange API weight.">
                <button
                  type="button"
                  aria-label="About Multi-Timeframe Correlation Matrix"
                  className="text-dim hover:text-text transition-colors cursor-pointer p-0.5 rounded focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <Info size={12} />
                </button>
              </Tooltip>
            </div>
            {summary && (
              <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-dim truncate">
                <span>{summary.totalSymbols} pairs</span>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-400">{summary.bullSyncCount} bull sync</span>
                <span aria-hidden="true">·</span>
                <span className="text-rose-400">{summary.bearSyncCount} bear sync</span>
                <span aria-hidden="true">·</span>
                <span className="text-amber-400">{summary.divergentCount} divergent</span>
                {summary.avgPairwiseCorr !== null && (
                  <>
                    <span aria-hidden="true" className="hidden md:inline">·</span>
                    <span className="hidden md:inline">
                      Avg r {summary.avgPairwiseCorr >= 0 ? '+' : ''}{summary.avgPairwiseCorr.toFixed(2)}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Mode Segmented Switch */}
          <div
            role="group"
            aria-label="Matrix view mode"
            className="inline-flex items-center gap-0.5 p-0.5 bg-background border border-border/70 rounded-lg"
          >
            {VIEW_MODES.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setViewMode(opt.id)}
                data-testid={`mtf-mode-${opt.id}`}
                className={cn(
                  'px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer',
                  viewMode === opt.id
                    ? 'bg-surface-elevated text-text border border-border/80'
                    : 'text-dim hover:text-text border border-transparent'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Lookback Bars Selector */}
          <Tooltip content="Rolling candle lookback window used for volatility-normalized momentum and Pearson correlation.">
            <div
              role="group"
              aria-label="Correlation lookback bars"
              className="inline-flex items-center gap-0.5 p-0.5 bg-background border border-border/70 rounded-lg"
            >
              {LOOKBACK_OPTIONS.map((bars) => (
                <button
                  key={bars}
                  type="button"
                  onClick={() => setLookback(bars)}
                  className={cn(
                    'px-1.5 py-1 rounded-md text-[11px] font-mono tabular-nums whitespace-nowrap shrink-0 transition-colors cursor-pointer',
                    lookback === bars
                      ? 'bg-surface-elevated text-accent font-semibold'
                      : 'text-dim hover:text-text'
                  )}
                >
                  {bars}b
                </button>
              ))}
            </div>
          </Tooltip>

          <Tooltip content="Recompute matrix from current candle buffers">
            <button
              type="button"
              onClick={() => setRefreshTick((t) => t + 1)}
              disabled={loading}
              aria-label="Refresh multi-timeframe correlation matrix"
              className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-border/70 bg-background text-dim hover:text-text hover:border-border-hover transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={12} className={cn(loading && 'animate-spin')} />
            </button>
          </Tooltip>

          {onClose && (
            <Tooltip content="Hide Multi-Timeframe Matrix">
              <button
                type="button"
                onClick={onClose}
                aria-label="Hide Multi-Timeframe Correlation Matrix"
                className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-border/70 bg-background text-dim hover:text-text hover:border-border-hover transition-colors cursor-pointer"
              >
                <X size={13} />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Sub-Toolbar: Context Filters & High-Correlation Concentration Alert */}
      <div className="px-3.5 py-2 border-b border-border/50 bg-background/25 flex flex-wrap items-center justify-between gap-2">
        {viewMode === 'sync' ? (
          <div
            role="group"
            aria-label="Filter by synchronization state"
            className="inline-flex items-center gap-0.5 p-0.5 bg-background border border-border/60 rounded-lg"
          >
            {SYNC_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setSyncFilter(f.id)}
                className={cn(
                  'px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer',
                  syncFilter === f.id
                    ? 'bg-surface-elevated text-text'
                    : 'text-dim hover:text-text'
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        ) : (
          <div
            role="group"
            aria-label="Pairwise correlation interval"
            className="inline-flex items-center gap-0.5 p-0.5 bg-background border border-border/60 rounded-lg"
          >
            {PAIRWISE_INTERVALS.map((tf) => (
              <button
                key={tf.id}
                type="button"
                onClick={() => setPairwiseTf(tf.id)}
                className={cn(
                  'px-2 py-0.5 rounded text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors cursor-pointer',
                  pairwiseTf === tf.id
                    ? 'bg-surface-elevated text-accent font-semibold'
                    : 'text-dim hover:text-text'
                )}
              >
                {tf.label}
              </button>
            ))}
          </div>
        )}

        {/* Quiet Inline Risk Readout (zero-pill metadata) */}
        <div className="flex items-center gap-2 text-[11px] text-dim font-mono tabular-nums">
          {summary && summary.highCorrPairsCount > 0 ? (
            <Tooltip content="Pairs with blended 15m/1h/4h return correlation |r| >= 0.70 move together closely. Stacking simultaneous positions in highly correlated pairs multiplies directional drawdown risk.">
              <span className="inline-flex items-center gap-1 text-amber-400 cursor-help">
                <AlertTriangle size={11} aria-hidden="true" />
                <span>{summary.highCorrPairsCount} high-overlap pair{summary.highCorrPairsCount === 1 ? '' : 's'} (|r| &ge; 0.70)</span>
              </span>
            </Tooltip>
          ) : (
            <span>Weights: 15m 25% · 1h 35% · 4h 40%</span>
          )}
        </div>
      </div>

      {/* Main Body */}
      <div className="p-3 sm:p-3.5">
        {loading && !data ? (
          <div className="space-y-2 py-2" role="status" aria-busy="true" aria-label="Calculating multi-timeframe correlation matrix">
            {[0, 1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className="h-10 rounded-lg bg-background/60 border border-border/30 skeleton-shimmer"
              />
            ))}
          </div>
        ) : error ? (
          <div className="py-6 px-4 flex flex-col items-center justify-center gap-2 text-center">
            <AlertCircle size={18} className="text-rose-400" />
            <p className="text-xs text-dim max-w-md">{error}</p>
            <button
              type="button"
              onClick={() => setRefreshTick((t) => t + 1)}
              className="px-3 py-1.5 rounded-lg border border-border bg-background text-xs font-medium text-text hover:border-accent/50 transition-colors cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : viewMode === 'sync' ? (
          /* ===================== VIEW 1: 15m / 1h / 4h MOMENTUM SYNC MATRIX ===================== */
          filteredRows.length === 0 ? (
            <div className="py-8 text-center text-xs text-dim flex flex-col items-center gap-2">
              <Layers size={18} className="text-dim/60" />
              <p>No symbols match the selected synchronization filter ({syncFilter}).</p>
              {syncFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSyncFilter('all')}
                  className="px-2.5 py-1 rounded-md border border-border bg-background text-text text-[11px] hover:border-accent/50 cursor-pointer"
                >
                  Show all symbols
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto -mx-1 px-1">
              <table className="w-full border-collapse text-left min-w-[660px]">
                <thead>
                  <tr className="border-b border-border/60 text-[11px] font-medium text-dim">
                    <th className="py-2 pr-3 font-medium">Symbol</th>
                    <th className="py-2 px-2 text-center font-medium">
                      <Tooltip content="15-minute normalized momentum score (-100 to +100) combining volatility-adjusted ROC, EMA(9/21) slope, and RSI-14.">
                        <span className="cursor-help border-b border-dotted border-dim/40">15m Momentum</span>
                      </Tooltip>
                    </th>
                    <th className="py-2 px-2 text-center font-medium">
                      <Tooltip content="1-hour normalized momentum score (-100 to +100). Weighted 35% in composite sync.">
                        <span className="cursor-help border-b border-dotted border-dim/40">1h Momentum</span>
                      </Tooltip>
                    </th>
                    <th className="py-2 px-2 text-center font-medium">
                      <Tooltip content="4-hour higher-timeframe trend & momentum anchor (-100 to +100). Weighted 40% in composite sync.">
                        <span className="cursor-help border-b border-dotted border-dim/40">4h Momentum</span>
                      </Tooltip>
                    </th>
                    <th className="py-2 px-2 text-right font-medium">
                      <Tooltip content="Intra-symbol return correlation between aggregated 15m→1h and 1h→4h moves. Higher r indicates smooth trend persistence across scales.">
                        <span className="cursor-help border-b border-dotted border-dim/40">TF Corr (r)</span>
                      </Tooltip>
                    </th>
                    <th className="py-2 pl-3 text-right font-medium">
                      <Tooltip content="Overall multi-timeframe synchronization verdict and alignment score (0–100). Divergent symbols are penalized to filter whipsaw risk.">
                        <span className="cursor-help border-b border-dotted border-dim/40">Sync Alignment</span>
                      </Tooltip>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/35 text-xs">
                  {filteredRows.map((row) => {
                    const isSelected = selectedSymbol === row.symbol;
                    const tf15 = row.timeframes?.['15m'] || {};
                    const tf1h = row.timeframes?.['1h'] || {};
                    const tf4h = row.timeframes?.['4h'] || {};

                    return (
                      <React.Fragment key={row.symbol}>
                        <tr
                          onClick={() => handleRowClick(row)}
                          className={cn(
                            'transition-colors cursor-pointer',
                            isSelected ? 'bg-accent/10' : 'hover:bg-background/60'
                          )}
                        >
                          <td className="py-2 pr-3 whitespace-nowrap">
                            <div className="flex items-baseline gap-2">
                              <span className="font-mono font-semibold text-text">{shortSym(row.symbol)}</span>
                              <span className="font-mono text-[11px] text-dim tabular-nums">
                                ${formatPrice(row.price)}
                              </span>
                            </div>
                          </td>

                          {[
                            { tf: '15m', m: tf15 },
                            { tf: '1h', m: tf1h },
                            { tf: '4h', m: tf4h },
                          ].map(({ tf, m }) => (
                            <td key={tf} className="py-1.5 px-1.5">
                              <Tooltip
                                content={
                                  m.available
                                    ? `${row.symbol} ${tf}: Score ${m.score > 0 ? '+' : ''}${m.score} · ROC ${m.pctChange > 0 ? '+' : ''}${m.pctChange}% · RSI(14) ${m.rsi14} · EMA(9/21) ${m.emaSpreadPct > 0 ? '+' : ''}${m.emaSpreadPct}%`
                                    : `${row.symbol} ${tf}: Insufficient candle buffer`
                                }
                              >
                                <div
                                  style={momentumCellStyle(m.score, m.available)}
                                  className="rounded-md px-2 py-1.5 border border-border/30 flex items-center justify-between gap-2 font-mono tabular-nums"
                                >
                                  <span className="inline-flex items-center gap-1">
                                    {renderDirectionGlyph(m.direction)}
                                    <span
                                      className={cn(
                                        'text-[11px] font-semibold',
                                        !m.available
                                          ? 'text-dim'
                                          : m.direction === 'bull'
                                            ? 'text-emerald-300'
                                            : m.direction === 'bear'
                                              ? 'text-rose-300'
                                              : 'text-text/80'
                                      )}
                                    >
                                      {m.available ? `${m.score > 0 ? '+' : ''}${Math.round(m.score)}` : '—'}
                                    </span>
                                  </span>
                                  <span className="text-[10px] text-dim">
                                    {m.available ? `${m.pctChange > 0 ? '+' : ''}${m.pctChange.toFixed(1)}%` : ''}
                                  </span>
                                </div>
                              </Tooltip>
                            </td>
                          ))}

                          <td className="py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                            <div className="text-[11px] text-text">
                              {row.tfCorr?.avg !== null && row.tfCorr?.avg !== undefined
                                ? `${row.tfCorr.avg >= 0 ? '+' : ''}${row.tfCorr.avg.toFixed(2)}`
                                : '—'}
                            </div>
                            <div className="text-[10px] text-dim">
                              {row.tfCorr?.m15_h1 !== null && row.tfCorr?.m15_h1 !== undefined ? row.tfCorr.m15_h1.toFixed(2) : '—'}
                              {' / '}
                              {row.tfCorr?.h1_h4 !== null && row.tfCorr?.h1_h4 !== undefined ? row.tfCorr.h1_h4.toFixed(2) : '—'}
                            </div>
                          </td>

                          <td className="py-2 pl-3 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-2">
                              <span className={cn('text-[11px] font-medium', syncTextColor(row.syncState))}>
                                {row.syncLabel}
                              </span>
                              <span className="font-mono text-xs font-bold tabular-nums text-text w-8 text-right">
                                {Math.round(row.syncScore)}
                              </span>
                            </div>
                            <div className="text-[10px] font-mono tabular-nums text-dim">
                              Agree {row.agreementPct}%
                            </div>
                          </td>
                        </tr>

                        {/* Expandable Detail & On-Demand Candlestick Chart */}
                        {isSelected && (
                          <tr className="bg-background/45">
                            <td colSpan={6} className="p-3 border-t border-border/40">
                              <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-dim">
                                  <span className="font-semibold text-text">{row.symbol} breakdown</span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    15m RSI {tf15.rsi14} / EMA {tf15.emaSpreadPct >= 0 ? '+' : ''}{tf15.emaSpreadPct}%
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    1h RSI {tf1h.rsi14} / EMA {tf1h.emaSpreadPct >= 0 ? '+' : ''}{tf1h.emaSpreadPct}%
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    4h RSI {tf4h.rsi14} / EMA {tf4h.emaSpreadPct >= 0 ? '+' : ''}{tf4h.emaSpreadPct}%
                                  </span>
                                </div>

                                {inlineChart && (
                                  <div className="inline-flex items-center gap-1">
                                    <CandlestickChart size={12} className="text-dim mr-0.5" aria-hidden="true" />
                                    {chartIntervalOptions.map((tf) => (
                                      <button
                                        key={tf}
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setChartInterval(tf);
                                        }}
                                        title={tf === strategyExecInterval ? `${tf} · Main execution timeframe` : `Switch chart to ${tf}`}
                                        className={cn(
                                          'px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer border transition-colors',
                                          chartInterval === tf
                                            ? 'bg-accent/15 border-accent/40 text-accent font-semibold'
                                            : 'bg-background border-border/60 text-dim hover:text-text'
                                        )}
                                      >
                                        {tf}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>

                              {inlineChart && (
                                <Suspense
                                  fallback={
                                    <div className="h-[220px] rounded-lg border border-border/40 bg-background/60 flex items-center justify-center gap-2 text-xs font-mono text-dim">
                                      <Loader2 size={14} className="animate-spin text-accent" />
                                      <span>Loading {row.symbol} ({chartInterval}) chart…</span>
                                    </div>
                                  }
                                >
                                  <LazyTradeCandlestickChart
                                    symbol={row.symbol}
                                    interval={chartInterval}
                                    strategyConfig={strategyConfig || undefined}
                                    compact={true}
                                  />
                                </Suspense>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : (
          /* ===================== VIEW 2: PAIRWISE CROSS-ASSET CORRELATION HEATMAP ===================== */
          pairSymbols.length < 2 ? (
            <div className="py-8 text-center text-xs text-dim">
              At least 2 symbols with warmed candle buffers are required to build the pairwise correlation matrix.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="overflow-x-auto -mx-1 px-1">
                <table className="w-full border-collapse text-center font-mono tabular-nums min-w-[540px]">
                  <thead>
                    <tr>
                      <th className="p-1.5 text-left text-[11px] font-medium text-dim">
                        Pair ({pairwiseTf})
                      </th>
                      {pairSymbols.map((sym) => (
                        <th key={sym} className="p-1.5 text-[10px] font-semibold text-dim">
                          {shortSym(sym)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {pairSymbols.map((rowSym, i) => (
                      <tr key={rowSym} className="border-t border-border/30">
                        <td className="p-1.5 text-left text-[11px] font-semibold text-text whitespace-nowrap">
                          {shortSym(rowSym)}
                        </td>
                        {pairSymbols.map((colSym, j) => {
                          const r = activeMatrix?.[i]?.[j] ?? null;
                          const isDiag = i === j;
                          const isHigh = !isDiag && r !== null && Math.abs(r) >= 0.7;
                          const isPicked =
                            selectedPair &&
                            ((selectedPair.a === rowSym && selectedPair.b === colSym) ||
                              (selectedPair.a === colSym && selectedPair.b === rowSym));

                          return (
                            <td key={colSym} className="p-0.5">
                              <button
                                type="button"
                                disabled={isDiag}
                                onClick={() => handlePairCellClick(rowSym, colSym, i, j)}
                                style={corrCellStyle(r, isDiag)}
                                title={
                                  isDiag
                                    ? `${rowSym} self-correlation (1.00)`
                                    : `${rowSym} vs ${colSym} (${pairwiseTf}): r = ${r !== null ? r.toFixed(2) : 'N/A'}`
                                }
                                className={cn(
                                  'w-full h-8 rounded text-[10.5px] font-semibold transition-colors flex items-center justify-center border',
                                  isDiag
                                    ? 'text-dim/60 border-transparent cursor-default'
                                    : 'cursor-pointer hover:border-text/40',
                                  isPicked
                                    ? 'border-accent ring-1 ring-accent text-text'
                                    : isHigh
                                      ? 'border-amber-400/40 text-text'
                                      : 'border-border/20 text-text/90'
                                )}
                              >
                                {isDiag ? '1.00' : r !== null ? `${r >= 0 ? '+' : ''}${r.toFixed(2)}` : '—'}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Selected Pair Inspection Strip OR Top High-Correlation Pairs */}
              {selectedPair ? (
                <div className="rounded-lg border border-border/60 bg-background/50 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono tabular-nums">
                    <span className="font-semibold text-text">
                      {shortSym(selectedPair.a)} × {shortSym(selectedPair.b)}
                    </span>
                    <span className="text-dim" aria-hidden="true">·</span>
                    <span>Blended: <strong className="text-text">{selectedPair.blended !== null ? `${selectedPair.blended >= 0 ? '+' : ''}${selectedPair.blended.toFixed(2)}` : '—'}</strong></span>
                    <span className="text-dim" aria-hidden="true">·</span>
                    <span className="text-dim">15m {selectedPair.r15 !== null ? selectedPair.r15.toFixed(2) : '—'}</span>
                    <span className="text-dim">1h {selectedPair.r1h !== null ? selectedPair.r1h.toFixed(2) : '—'}</span>
                    <span className="text-dim">4h {selectedPair.r4h !== null ? selectedPair.r4h.toFixed(2) : '—'}</span>
                  </div>
                  <div className="text-[11px] text-dim">
                    {selectedPair.blended !== null && Math.abs(selectedPair.blended) >= 0.7 ? (
                      <span className="text-amber-400">High overlap — avoid doubling full-risk entries on both</span>
                    ) : selectedPair.blended !== null && Math.abs(selectedPair.blended) <= 0.3 ? (
                      <span className="text-emerald-400">Low correlation — stronger portfolio diversification</span>
                    ) : (
                      <span>Moderate co-movement across timeframes</span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-dim">
                  <span>Click any off-diagonal cell to inspect 15m, 1h, and 4h pairwise breakdown.</span>
                  <span className="font-mono tabular-nums">
                    Scale: -1.00 inverse · 0.00 uncorrelated · +1.00 locked
                  </span>
                </div>
              )}
            </div>
          )
        )}
      </div>
    </div>
  );
});

export default MtfCorrelationMatrixWidget;
