import React, { useState, useEffect, useCallback, memo, Suspense } from 'react';
import {
  GitCompareArrows,
  RefreshCw,
  X,
  CandlestickChart,
  Loader2,
  AlertCircle,
  TrendingUp,
  TrendingDown,
  Activity,
} from 'lucide-react';
import { sessionAPI } from '../api/client';
import { cn, Tooltip } from './ui/primitives';
import { lazyWithRetry } from '../lib/lazy';

const LazyTradeCandlestickChart = lazyWithRetry(() => import('./TradeCandlestickChart'));

const MODE_OPTIONS = [
  { id: 'all', label: 'All' },
  { id: 'regular', label: 'Regular' },
  { id: 'hidden', label: 'Hidden' },
  { id: 'convergence', label: 'Conv' },
];

const INTERVAL_OPTIONS = ['5m', '15m', '1h', '4h'];
const SCORE_OPTIONS = [50, 65, 75];

function formatCompactPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 10000) return n.toFixed(1);
  if (n >= 100) return n.toFixed(2);
  if (n >= 1) return n.toFixed(4);
  if (n >= 0.01) return n.toFixed(5);
  return n.toPrecision(4);
}

/**
 * On-Demand, Zero-Background-Polling MACD Divergence & Convergence Pattern Ranker.
 *
 * Strictly mounted & fetched ONLY when opened by the user.
 * Calls GET /session/macd-ranks which evaluates already-warmed RAM kline buffers (0 Binance API weight).
 * Clicking any ranked symbol opens the clean dual-pane candlestick + MACD P1->P2 visualization.
 */
export const MacdDivConvRankPanel = memo(function MacdDivConvRankPanel({
  defaultInterval = '15m',
  symbols = null,
  strategyConfig = null,
  onInspectSymbol = null,
  onClose = null,
  inlineChart = true,
  className = '',
}) {
  const safeInitInterval = INTERVAL_OPTIONS.includes(defaultInterval) ? defaultInterval : '15m';
  const [interval, setIntervalState] = useState(safeInitInterval);
  const [mode, setMode] = useState('all');
  const [minScore, setMinScore] = useState(50);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [selectedPattern, setSelectedPattern] = useState(null);

  const symbolsParam = Array.isArray(symbols) && symbols.length > 0
    ? symbols.slice(0, 50).join(',')
    : '';

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    sessionAPI
      .getMacdRanks(
        {
          interval,
          mode,
          minScore,
          pivotWindow: 3,
          limit: 25,
          ...(symbolsParam ? { symbols: symbolsParam } : {}),
        },
        { signal: controller.signal }
      )
      .then((res) => {
        if (!active) return;
        const payload = res?.data && typeof res.data === 'object' ? res.data : res;
        setData(payload || { ranks: [], scannedCount: 0, matchedCount: 0 });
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
        setError(err?.response?.data?.message || err?.response?.data?.error || err?.message || 'Failed to rank MACD patterns');
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [interval, mode, minScore, symbolsParam, refreshTick]);

  const handleSelectRow = useCallback(
    (item) => {
      if (onInspectSymbol) {
        onInspectSymbol(item);
      }
      if (inlineChart) {
        setSelectedPattern((prev) =>
          prev && prev.symbol === item.symbol && prev.interval === item.interval ? null : item
        );
      }
    },
    [onInspectSymbol, inlineChart]
  );

  const ranks = Array.isArray(data?.ranks) ? data.ranks : [];

  return (
    <div
      data-testid="macd-div-conv-rank-panel"
      className={cn(
        'rounded-xl border border-border/70 bg-[#0b0e11] overflow-hidden shadow-lg',
        className
      )}
    >
      {/* Crisp Header Bar */}
      <div className="px-2.5 py-2 sm:px-3 border-b border-[#1e2329] bg-[#161a1e] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <GitCompareArrows size={14} className="text-purple-400 shrink-0" />
            <span className="font-mono font-bold text-xs text-[#eaecef] tracking-tight truncate">
              MACD Div / Conv Ranks
            </span>
            {data && (
              <span className="text-[10px] font-mono text-[#848e9c] tabular-nums hidden sm:inline whitespace-nowrap">
                {ranks.length} matched · {data.scannedCount ?? 0} scanned
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0 lg:hidden">
            <button
              type="button"
              onClick={() => setRefreshTick((t) => t + 1)}
              className="p-1 rounded-md border border-[#2b3139] bg-[#0b0e11] text-[#848e9c] hover:text-[#eaecef] cursor-pointer"
              title="Re-score RAM kline buffers now"
              aria-label="Refresh MACD ranks"
            >
              <RefreshCw size={11} className={cn(loading && 'animate-spin')} />
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-md border border-[#2b3139] bg-[#0b0e11] text-[#848e9c] hover:text-[#eaecef] cursor-pointer"
                title="Close ranker"
                aria-label="Close MACD ranker"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-nowrap overflow-x-auto no-scrollbar lg:overflow-visible min-w-0">
          {/* Pattern Mode Segmented Control */}
          <div
            role="group"
            aria-label="Pattern mode"
            className="inline-flex items-center gap-0.5 bg-[#0b0e11] border border-[#2b3139] rounded-md p-0.5 shrink-0"
          >
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMode(opt.id)}
                className={cn(
                  'px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap',
                  mode === opt.id
                    ? 'bg-[#2b3139] text-purple-300'
                    : 'text-[#848e9c] hover:text-[#eaecef]'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Timeframe Selector */}
          <div
            role="group"
            aria-label="Rank interval"
            className="inline-flex items-center gap-0.5 bg-[#0b0e11] border border-[#2b3139] rounded-md p-0.5 shrink-0"
          >
            {INTERVAL_OPTIONS.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setIntervalState(tf)}
                className={cn(
                  'px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap',
                  interval === tf
                    ? 'bg-[#2b3139] text-[#f0b90b]'
                    : 'text-[#848e9c] hover:text-[#eaecef]'
                )}
              >
                {tf}
              </button>
            ))}
          </div>

          {/* Min Score Filter */}
          <div
            role="group"
            aria-label="Minimum score"
            className="inline-flex items-center gap-0.5 bg-[#0b0e11] border border-[#2b3139] rounded-md p-0.5 shrink-0"
          >
            {SCORE_OPTIONS.map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => setMinScore(sc)}
                className={cn(
                  'px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold tabular-nums transition-colors cursor-pointer whitespace-nowrap',
                  minScore === sc
                    ? 'bg-[#2b3139] text-[#eaecef]'
                    : 'text-[#848e9c] hover:text-[#eaecef]'
                )}
              >
                {sc}+
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setRefreshTick((t) => t + 1)}
            className="hidden lg:inline-flex p-1 rounded-md border border-[#2b3139] bg-[#0b0e11] text-[#848e9c] hover:text-[#eaecef] cursor-pointer shrink-0"
            title="Re-score RAM kline buffers now"
            aria-label="Refresh MACD ranks"
          >
            <RefreshCw size={11} className={cn(loading && 'animate-spin')} />
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="hidden lg:inline-flex p-1 rounded-md border border-[#2b3139] bg-[#0b0e11] text-[#848e9c] hover:text-[#eaecef] cursor-pointer shrink-0"
              title="Close ranker"
              aria-label="Close MACD ranker"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Inline Chart Preview when user selects a ranked symbol inside Scanner */}
      {inlineChart && selectedPattern && (
        <div className="p-2.5 border-b border-[#1e2329] bg-[#0b0e11]">
          <Suspense
            fallback={
              <div className="rounded-xl border border-[#2b3139] bg-[#0b0e11] h-[260px] flex items-center justify-center gap-2 text-xs font-mono text-[#848e9c]">
                <Loader2 size={14} className="animate-spin text-[#f0b90b]" />
                <span>Loading {selectedPattern.symbol} MACD chart…</span>
              </div>
            }
          >
            <LazyTradeCandlestickChart
              symbol={selectedPattern.symbol}
              strategyConfig={strategyConfig}
              macdPattern={selectedPattern}
              showDivConvDefault={true}
              contextLabel={`#${selectedPattern.rank} ${selectedPattern.shortLabel} (${selectedPattern.score})`}
              defaultHeight={280}
              onClose={() => setSelectedPattern(null)}
            />
          </Suspense>
        </div>
      )}

      {/* Ranked Table */}
      <div className="max-h-[300px] overflow-y-auto overscroll-contain">
        {loading && !data ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs font-mono text-[#848e9c]">
            <Loader2 size={14} className="animate-spin text-purple-400" />
            <span>Scoring {interval} MACD patterns…</span>
          </div>
        ) : error ? (
          <div className="py-6 px-4 flex flex-col items-center justify-center gap-2 text-xs font-mono text-[#848e9c] text-center">
            <AlertCircle size={15} className="text-[#f0b90b]" />
            <span>{error}</span>
          </div>
        ) : ranks.length === 0 ? (
          <div className="py-7 px-4 text-center text-xs font-mono text-[#848e9c]">
            No {mode === 'all' ? 'divergence or convergence' : mode} setups ≥ {minScore} pts on {interval}. Try lowering the threshold or switching timeframe.
          </div>
        ) : (
          <div className="divide-y divide-[#1e2329]">
            {ranks.map((item) => {
              const isSelected =
                selectedPattern?.symbol === item.symbol && selectedPattern?.interval === item.interval;
              const isConv = item.category === 'convergence';
              const isBull = item.direction === 'LONG';
              const toneColor = isConv
                ? 'text-purple-300'
                : isBull
                  ? 'text-[#0ecb81]'
                  : 'text-[#f6465d]';
              const barColor = isConv
                ? 'bg-purple-400'
                : isBull
                  ? 'bg-[#0ecb81]'
                  : 'bg-[#f6465d]';
              const breakdownTip = item.breakdown
                ? `Score ${item.score}/100 · Slope ${item.breakdown.slope}/35 · Confirm ${item.breakdown.confirmation}/25 · Fresh ${item.breakdown.freshness}/25 · Span ${item.breakdown.spacing}/15 (${item.spanBars}b span)`
                : item.description;

              return (
                <div
                  key={`${item.symbol}-${item.interval}-${item.pattern}`}
                  className={cn(
                    'px-3 py-2 flex items-center justify-between gap-2 text-xs font-mono transition-colors hover:bg-[#161a1e]/90',
                    isSelected && 'bg-purple-500/10'
                  )}
                >
                  {/* Rank + Symbol + Pattern */}
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span className="text-[10px] font-bold text-[#848e9c] tabular-nums w-5 shrink-0">
                      #{item.rank}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-bold text-[#eaecef] truncate">
                          {item.symbol.replace('USDT', '')}
                          <span className="text-[#848e9c] font-normal text-[10px]">/USDT</span>
                        </span>
                        <span className={cn('inline-flex items-center gap-1 text-[10.5px] font-semibold shrink-0', toneColor)}>
                          {isConv ? (
                            <Activity size={10} />
                          ) : isBull ? (
                            <TrendingUp size={10} />
                          ) : (
                            <TrendingDown size={10} />
                          )}
                          <span>{item.shortLabel}</span>
                        </span>
                      </div>
                      <div className="text-[10px] text-[#848e9c] tabular-nums flex items-center gap-2 truncate">
                        <span>${formatCompactPrice(item.price)}</span>
                        <span>·</span>
                        <span>{item.barsAgo === 0 ? 'Active' : `${item.barsAgo}b ago`}</span>
                        <span className="hidden sm:inline">·</span>
                        <span className="hidden sm:inline">
                          {item.priceDeltaPct >= 0 ? '+' : ''}
                          {item.priceDeltaPct}% / {item.macdDeltaNorm >= 0 ? '+' : ''}
                          {item.macdDeltaNorm}σ
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Score + Slim Fill Bar + Chart Action */}
                  <div className="flex items-center gap-2.5 shrink-0">
                    <Tooltip content={breakdownTip}>
                      <div className="flex flex-col items-end gap-0.5 w-16 cursor-help">
                        <span className={cn('text-[11px] font-bold tabular-nums leading-none', toneColor)}>
                          {item.score}
                          <span className="text-[#848e9c] font-normal text-[9px]">/100</span>
                        </span>
                        <div className="w-full h-1 rounded-full bg-[#1e2329] overflow-hidden">
                          <div
                            className={cn('h-full rounded-full', barColor)}
                            style={{ width: `${Math.max(8, Math.min(100, item.score))}%` }}
                          />
                        </div>
                      </div>
                    </Tooltip>

                    <button
                      type="button"
                      onClick={() => handleSelectRow(item)}
                      className={cn(
                        'inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[10px] font-mono font-semibold transition-colors cursor-pointer',
                        isSelected
                          ? 'bg-[#f0b90b]/15 border-[#f0b90b]/50 text-[#f0b90b]'
                          : 'bg-[#161a1e] border-[#2b3139] text-[#eaecef] hover:border-[#f0b90b]/50 hover:text-[#f0b90b]'
                      )}
                      title={`Visualize ${item.symbol} ${item.shortLabel} on chart`}
                    >
                      <CandlestickChart size={11} />
                      <span>Chart</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});

export default MacdDivConvRankPanel;
