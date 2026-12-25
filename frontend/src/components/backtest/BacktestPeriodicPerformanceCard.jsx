import React, { useState, useMemo, useEffect } from 'react';
import { BarChart3, ChevronDown, Info } from 'lucide-react';
import { SmoothCollapse, MotionSegmentedPill } from '../ui/SmoothMotion';
import { cn } from '../ui/primitives';
import { fmtUSD, pnlClass } from '../../lib/theme';
import {
  computePeriodicBuckets,
  buildPeriodicXAxisLayout,
  resolveDefaultBacktestPeriodicTimeframe,
  resolveBacktestPeriodicAnchorTs,
} from '../../utils/periodicPerformance.js';
import { PeriodicBarChartCanvas } from '../charts/PeriodicBarChartCanvas';

export const BACKTEST_PERIODIC_TIMEFRAMES = Object.freeze([
  { id: '7D', label: '7D' },
  { id: '14D', label: '14D' },
  { id: '4W', label: '4W' },
  { id: '6M', label: '6M' },
  { id: '1Y', label: '1Y' },
]);

export const BacktestPeriodicPerformanceCard = React.memo(function BacktestPeriodicPerformanceCard({
  trades = [],
  equityCurve = [],
  startingBalance = 10000,
  days = 14,
  runKey = '',
}) {
  const defaultTf = useMemo(() => resolveDefaultBacktestPeriodicTimeframe(days), [days]);
  const [timeframe, setTimeframe] = useState(defaultTf);
  const [expanded, setExpanded] = useState(true);
  const [hoveredIndex, setHoveredIndex] = useState(null);
  const [selectedIndex, setSelectedIndex] = useState(null);

  // Re-align default granularity when switching to a different backtest run or duration
  useEffect(() => {
    setTimeframe(defaultTf);
    setHoveredIndex(null);
    setSelectedIndex(null);
  }, [defaultTf, runKey]);

  const safeTrades = useMemo(
    () => (Array.isArray(trades) ? trades.filter((t) => t && typeof t === 'object') : []),
    [trades],
  );

  const anchorTs = useMemo(
    () => resolveBacktestPeriodicAnchorTs(safeTrades, equityCurve),
    [safeTrades, equityCurve],
  );

  const { buckets, totalNet, periodTradesCount, greenPeriods, activePeriods, bestBucket, worstBucket } = useMemo(() => {
    const computed = computePeriodicBuckets({
      trades: safeTrades,
      timeframe,
      nowTs: anchorTs,
    });
    let net = 0;
    let count = 0;
    let green = 0;
    let active = 0;
    let best = null;
    let worst = null;

    for (let i = 0; i < computed.buckets.length; i++) {
      const b = computed.buckets[i];
      net += b.pnl;
      count += b.tradesCount;
      if (b.tradesCount > 0) {
        active++;
        if (b.pnl > 0) green++;
        if (!best || b.pnl > best.pnl) best = b;
        if (!worst || b.pnl < worst.pnl) worst = b;
      }
    }

    return {
      buckets: computed.buckets,
      totalNet: net,
      periodTradesCount: count,
      greenPeriods: green,
      activePeriods: active,
      bestBucket: best,
      worstBucket: worst,
    };
  }, [safeTrades, timeframe, anchorTs]);

  const xAxisMeta = useMemo(() => buildPeriodicXAxisLayout(buckets, timeframe), [buckets, timeframe]);

  const balanceBase = Number(startingBalance) > 0 ? Number(startingBalance) : 10000;
  const activeIdx = hoveredIndex !== null ? hoveredIndex : selectedIndex;
  const activeBucket = activeIdx !== null ? buckets[activeIdx] : null;
  const activeTickMeta = activeIdx !== null ? xAxisMeta.ticks[activeIdx] : null;

  return (
    <div
      data-testid="bt-periodic-performance-card"
      className="bg-surface border border-border rounded-2xl p-3 sm:p-4 flex flex-col gap-2.5 min-w-0 overflow-hidden [contain:layout_style] h-full"
    >
      {/* Compact Header with Inline Timeframe Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls="bt-periodic-chart-body"
          className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer group focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-md"
        >
          <BarChart3 size={14} className="text-accent shrink-0" />
          <h3 className="text-sm font-semibold text-text truncate group-hover:text-accent transition-colors">
            Periodic Performance
          </h3>
          <span className="text-[11px] font-mono tabular-nums shrink-0">
            · <strong className={cn('font-semibold', pnlClass(totalNet))}>{fmtUSD(totalNet)}</strong>
          </span>
          <ChevronDown
            size={13}
            className={cn(
              'text-dim transition-transform duration-200 shrink-0',
              expanded && 'rotate-180',
            )}
          />
        </button>

        {/* 5-Tab Horizon Selector (matches Dashboard Periodic Performance) */}
        <div
          role="group"
          aria-label="Backtest periodic timeframe"
          className="grid grid-cols-5 sm:inline-flex items-center gap-0.5 bg-background/60 border border-border/50 p-0.5 rounded-lg w-full sm:w-auto shrink-0"
        >
          {BACKTEST_PERIODIC_TIMEFRAMES.map((tf) => {
            const isCurrent = timeframe === tf.id;
            return (
              <button
                key={tf.id}
                type="button"
                data-testid={`bt-periodic-tf-${tf.id}`}
                aria-pressed={isCurrent}
                onClick={() => {
                  setTimeframe(tf.id);
                  setSelectedIndex(null);
                  if (!expanded) setExpanded(true);
                }}
                className={cn(
                  'relative overflow-hidden min-h-[28px] sm:min-h-[24px] px-2 py-0.5 rounded-md text-[10.5px] font-bold tracking-tight transition-colors duration-150 cursor-pointer whitespace-nowrap flex items-center justify-center focus-visible:ring-2 focus-visible:ring-accent outline-none',
                  isCurrent ? 'text-on-accent' : 'text-dim hover:text-text',
                )}
              >
                {isCurrent && (
                  <MotionSegmentedPill
                    layoutId="backtest-periodic-tf"
                    className="rounded-md bg-accent z-0"
                  />
                )}
                <span className="relative z-10">{tf.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <SmoothCollapse
        isOpen={expanded}
        id="bt-periodic-chart-body"
        duration={0.22}
        innerClassName="flex flex-col gap-2 min-w-0 flex-1"
      >
        {/* Compact Period Detail / Summary Strip */}
        <div className="min-h-[32px] bg-background/50 border border-border/45 px-2.5 py-1.5 rounded-lg flex flex-col justify-center sm:flex-row sm:items-center sm:justify-between gap-1 text-[11px] font-mono">
          {!activeBucket ? (
            <>
              <span className="flex items-center gap-1.5 text-dim font-sans text-[11px] min-w-0 truncate">
                <Info size={11} className="text-accent/80 shrink-0" />
                <span className="truncate">
                  {activePeriods > 0
                    ? `${greenPeriods}/${activePeriods} green periods · ${periodTradesCount} trades`
                    : 'Hover or tap a bar to inspect period breakdown'}
                </span>
              </span>
              {bestBucket && worstBucket && (
                <div className="flex items-center gap-2.5 text-[10.5px] tabular-nums shrink-0">
                  <span className="text-dim whitespace-nowrap">
                    Best <strong className={pnlClass(bestBucket.pnl)}>{fmtUSD(bestBucket.pnl)}</strong>
                  </span>
                  <span className="text-dim whitespace-nowrap">
                    Worst <strong className={pnlClass(worstBucket.pnl)}>{fmtUSD(worstBucket.pnl)}</strong>
                  </span>
                </div>
              )}
            </>
          ) : (
            (() => {
              const activePct = (activeBucket.pnl / balanceBase) * 100;
              const wr = activeBucket.tradesCount > 0
                ? Math.round((activeBucket.winCount / activeBucket.tradesCount) * 100)
                : 0;
              return (
                <>
                  <span className="font-semibold text-text truncate">
                    {activeTickMeta ? activeTickMeta.detailTitle : activeBucket.label}{' '}
                    <span className="text-dim font-normal">
                      ({activeTickMeta ? activeTickMeta.detailSub : activeBucket.subLabel})
                    </span>
                  </span>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums shrink-0">
                    <span className="whitespace-nowrap">
                      <strong className={cn('font-semibold', pnlClass(activeBucket.pnl))}>
                        {activeBucket.pnl >= 0 ? '+' : ''}{fmtUSD(activeBucket.pnl)}
                      </strong>{' '}
                      <span className={cn('text-[10px] opacity-85', pnlClass(activeBucket.pnl))}>
                        ({activePct >= 0 ? '+' : ''}{activePct.toFixed(2)}%)
                      </span>
                    </span>
                    <span className="text-dim whitespace-nowrap">{activeBucket.tradesCount}T</span>
                    <span className="text-dim whitespace-nowrap">{wr}% WR</span>
                  </div>
                </>
              );
            })()
          )}
        </div>

        {/* Shared Diverging Bar Canvas with Y-Axis Scale & Grouped X-Axis */}
        {safeTrades.length === 0 ? (
          <div className="h-[172px] flex items-center justify-center text-xs text-dim">
            No simulated trades available for periodic breakdown.
          </div>
        ) : (
          <PeriodicBarChartCanvas
            buckets={buckets}
            timeframe={timeframe}
            balanceBase={balanceBase}
            hoveredIndex={hoveredIndex}
            selectedIndex={selectedIndex}
            onHoverChange={setHoveredIndex}
            onSelectIndex={(idx) => setSelectedIndex((prev) => (prev === idx ? null : idx))}
            compact
            testId="bt-periodic-bar-canvas"
          />
        )}
      </SmoothCollapse>
    </div>
  );
});

export default BacktestPeriodicPerformanceCard;
