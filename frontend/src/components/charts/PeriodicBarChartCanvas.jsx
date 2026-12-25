import React, { useMemo } from 'react';
import { motion } from 'framer-motion';
import { Tooltip, cn } from '../ui/primitives';
import { MOTION_EASE } from '../ui/SmoothMotion';
import { fmtUSD, pnlClass } from '../../lib/theme';
import {
  computePeriodicYAxisScale,
  buildPeriodicXAxisLayout,
} from '../../utils/periodicPerformance.js';
import { shouldIgnoreTapClick } from '../../utils/tapGuard.js';

const GRID_COLS_CLASS = Object.freeze({
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
  6: 'grid-cols-6',
  7: 'grid-cols-7',
  8: 'grid-cols-8',
  9: 'grid-cols-9',
  10: 'grid-cols-10',
  11: 'grid-cols-11',
  12: 'grid-cols-12',
  13: 'grid-cols-[repeat(13,minmax(0,1fr))]',
  14: 'grid-cols-[repeat(14,minmax(0,1fr))]',
});

const COL_SPAN_CLASS = Object.freeze({
  1: 'col-span-1',
  2: 'col-span-2',
  3: 'col-span-3',
  4: 'col-span-4',
  5: 'col-span-5',
  6: 'col-span-6',
  7: 'col-span-7',
  8: 'col-span-8',
  9: 'col-span-9',
  10: 'col-span-10',
  11: 'col-span-11',
  12: 'col-span-12',
  13: 'col-span-[13]',
  14: 'col-span-[14]',
});

/**
 * Shared Periodic Performance diverging bar chart with:
 * - Left Y-axis currency scale (eliminates truncated per-bar top price labels)
 * - Zero-baseline diverging profit/loss bars (green upward, red downward)
 * - Two-tier grouped X-axis (unit prefix "Day" / "Wk" / "Mo" + short ticks + proportional Month/Year group spans)
 */
export const PeriodicBarChartCanvas = React.memo(function PeriodicBarChartCanvas({
  buckets = [],
  timeframe = '7D',
  balanceBase = 10000,
  hoveredIndex = null,
  selectedIndex = null,
  onHoverChange,
  onSelectIndex,
  compact = false,
  testId = 'periodic-bar-chart-canvas',
}) {
  const safeBuckets = Array.isArray(buckets) ? buckets : [];
  const count = safeBuckets.length;

  const yScale = useMemo(() => computePeriodicYAxisScale(safeBuckets), [safeBuckets]);
  const xAxis = useMemo(() => buildPeriodicXAxisLayout(safeBuckets, timeframe), [safeBuckets, timeframe]);

  if (count === 0) return null;

  const gridColsClass = GRID_COLS_CLASS[count] || 'grid-cols-7';
  const safeBalance = Number(balanceBase) > 0 ? Number(balanceBase) : 0;
  const plotHeightClass = compact ? 'h-[138px]' : 'h-[158px]';
  const barWidthClass = count <= 4
    ? 'w-[54%] max-w-[44px]'
    : count <= 8
      ? 'w-[66%] max-w-[34px]'
      : count <= 12
        ? 'w-[70%] max-w-[24px]'
        : 'w-[74%] max-w-[20px]';

  return (
    <div
      data-testid={testId}
      className="w-full min-w-0 select-none pt-1.5 pb-0.5"
    >
      {/* Main Row: Left Y-Axis Scale + Diverging Bar Plot Area */}
      <div className="flex items-stretch gap-1.5 sm:gap-2 min-w-0">
        {/* Left Y-Axis Rail */}
        <div
          data-testid="periodic-y-axis"
          aria-hidden="true"
          className={cn(
            'relative w-[48px] sm:w-[54px] shrink-0 font-mono tabular-nums text-[9.5px] sm:text-[10px] leading-none',
            plotHeightClass,
          )}
        >
          {yScale.ticks.map((tick, tIdx) => (
            <span
              key={`${tick.value}-${tIdx}`}
              style={{ top: `${tick.pctFromTop}%` }}
              className={cn(
                'absolute right-0 -translate-y-1/2 whitespace-nowrap text-right pr-0.5',
                tick.isZero
                  ? 'text-text/90 font-semibold'
                  : yScale.isAllZero
                    ? 'text-dim/55 font-normal'
                    : 'text-dim/85 font-medium',
              )}
            >
              {tick.label}
            </span>
          ))}
        </div>

        {/* Plot Canvas */}
        <div className={cn('relative flex-1 min-w-0', plotHeightClass)}>
          {/* Horizontal Y-Axis Gridlines + Crisp $0 Baseline */}
          <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
            {yScale.ticks.map((tick, tIdx) => (
              <div
                key={`grid-${tick.value}-${tIdx}`}
                style={{ top: `${tick.pctFromTop}%` }}
                className={cn(
                  'absolute inset-x-0 border-t',
                  tick.isZero
                    ? 'border-border/85 z-10'
                    : 'border-dashed border-border/35',
                )}
              />
            ))}
          </div>

          {/* Interactive Bar Columns */}
          <div className={cn('grid h-full w-full relative z-20', gridColsClass)}>
            {safeBuckets.map((b, idx) => {
              const tickMeta = xAxis.ticks[idx];
              const pnl = Number(b.pnl || 0);
              const isFlat = Math.abs(pnl) < 1e-9;
              const isPos = pnl > 0;
              const isHovered = hoveredIndex === idx;
              const isSelected = selectedIndex === idx;
              const isActive = isHovered || isSelected;
              const winRate = b.tradesCount > 0 ? Math.round((b.winCount / b.tradesCount) * 100) : 0;
              const barPct = safeBalance > 0 ? (pnl / safeBalance) * 100 : 0;

              const maxAllowedPct = isPos ? yScale.zeroPctFromTop : (100 - yScale.zeroPctFromTop);
              const rawBarPct = yScale.span > 0 ? (Math.abs(pnl) / yScale.span) * 100 : 0;
              const barHeightPct = isFlat
                ? 0
                : Math.min(maxAllowedPct, Math.max(3, rawBarPct));

              const titleText = tickMeta ? tickMeta.detailTitle : b.label;
              const subText = tickMeta ? tickMeta.detailSub : b.subLabel;

              const tooltipCard = (
                <div className="flex flex-col items-center text-center py-0.5 px-1 font-mono tabular-nums">
                  <span className="text-[11px] font-bold text-accent">
                    {titleText} ({subText})
                  </span>
                  <span className={cn('text-xs font-bold my-0.5', pnlClass(pnl))}>
                    {pnl > 0 ? '+' : ''}{fmtUSD(pnl)}
                    {safeBalance > 0 && ` (${barPct >= 0 ? '+' : ''}${barPct.toFixed(2)}%)`}
                  </span>
                  <span className="text-[10.5px] text-dim font-medium">
                    {b.tradesCount} trade{b.tradesCount === 1 ? '' : 's'} ({winRate}% WR)
                  </span>
                </div>
              );

              return (
                <Tooltip key={b.id} content={tooltipCard}>
                  <div
                    className={cn(
                      'relative h-full w-full flex justify-center cursor-pointer transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-md',
                      tickMeta?.isGroupStart && 'border-l border-border/25',
                      isActive ? 'bg-surface-elevated/55' : 'hover:bg-surface-elevated/30',
                    )}
                    onMouseEnter={() => onHoverChange?.(idx)}
                    onMouseLeave={() => onHoverChange?.(null)}
                    onClick={(e) => {
                      if (shouldIgnoreTapClick(e)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      onSelectIndex?.(idx);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectIndex?.(idx);
                      }
                    }}
                    tabIndex={0}
                    role="region"
                    aria-label={`${titleText} (${subText}): ${fmtUSD(pnl)}${safeBalance > 0 ? ` (${barPct >= 0 ? '+' : ''}${barPct.toFixed(2)}%)` : ''}, ${b.tradesCount} trades, win rate ${winRate}%`}
                  >
                    {isFlat ? (
                      <div
                        style={{ top: `${yScale.zeroPctFromTop}%` }}
                        className={cn(
                          'absolute -translate-y-1/2 h-[2px] rounded-full transition-colors duration-150',
                          count >= 12 ? 'w-[46%] max-w-[14px]' : 'w-[42%] max-w-[22px]',
                          isActive ? 'bg-accent/85' : 'bg-border/75',
                        )}
                      />
                    ) : isPos ? (
                      <motion.div
                        key={`${b.id}-pos`}
                        initial={{ scaleY: 0 }}
                        animate={{ scaleY: 1 }}
                        transition={{ duration: 0.28, ease: MOTION_EASE.outExpo }}
                        style={{
                          bottom: `${100 - yScale.zeroPctFromTop}%`,
                          height: `${barHeightPct}%`,
                          transformOrigin: 'bottom',
                        }}
                        className={cn(
                          'absolute rounded-t-[4px] rounded-b-[1px] bg-gradient-to-t from-accent/80 to-green transition-[filter,box-shadow] duration-150',
                          barWidthClass,
                          isActive && 'brightness-115 ring-1 ring-green/50',
                        )}
                      />
                    ) : (
                      <motion.div
                        key={`${b.id}-neg`}
                        initial={{ scaleY: 0 }}
                        animate={{ scaleY: 1 }}
                        transition={{ duration: 0.28, ease: MOTION_EASE.outExpo }}
                        style={{
                          top: `${yScale.zeroPctFromTop}%`,
                          height: `${barHeightPct}%`,
                          transformOrigin: 'top',
                        }}
                        className={cn(
                          'absolute rounded-b-[4px] rounded-t-[1px] bg-gradient-to-b from-red/80 to-red transition-[filter,box-shadow] duration-150',
                          barWidthClass,
                          isActive && 'brightness-115 ring-1 ring-red/50',
                        )}
                      />
                    )}
                  </div>
                </Tooltip>
              );
            })}
          </div>
        </div>
      </div>

      {/* Two-Tier Grouped X-Axis: Row 1 (Unit + Short Ticks) & Row 2 (Parent Group Spans) */}
      <div className="mt-1.5 flex flex-col gap-0.5 min-w-0" data-testid="periodic-x-axis">
        {/* Tier 1: Unit Label + Primary Tick Row */}
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <span className="w-[48px] sm:w-[54px] shrink-0 text-right pr-0.5 font-mono text-[9.5px] font-semibold text-dim/75 tracking-tight">
            {xAxis.axisUnit}
          </span>
          <div className={cn('grid flex-1 min-w-0', gridColsClass)}>
            {xAxis.ticks.map((tick, idx) => {
              const isActive = hoveredIndex === idx || selectedIndex === idx;
              const hasCompactAlt = tick.compactTickLabel !== tick.tickLabel;
              return (
                <button
                  key={`tick-${tick.id}`}
                  type="button"
                  tabIndex={-1}
                  onMouseEnter={() => onHoverChange?.(idx)}
                  onMouseLeave={() => onHoverChange?.(null)}
                  onClick={(e) => {
                    if (shouldIgnoreTapClick(e)) return;
                    onSelectIndex?.(idx);
                  }}
                  className={cn(
                    'flex items-center justify-center min-w-0 py-0.5 font-mono tabular-nums leading-none cursor-pointer transition-colors duration-150',
                    tick.isGroupStart && 'border-l border-border/25',
                    count >= 12 ? 'text-[9.5px] sm:text-[10px]' : 'text-[10px] sm:text-[10.5px]',
                    isActive ? 'text-text font-bold' : 'text-dim font-medium hover:text-text',
                  )}
                >
                  {tick.hideOnCompact && !isActive ? (
                    <>
                      <span className="hidden sm:inline whitespace-nowrap">{tick.tickLabel}</span>
                      <span className="inline sm:hidden text-dim/45" aria-hidden="true">·</span>
                    </>
                  ) : hasCompactAlt ? (
                    <>
                      <span className="hidden sm:inline whitespace-nowrap">{tick.tickLabel}</span>
                      <span className="inline sm:hidden whitespace-nowrap">{tick.compactTickLabel}</span>
                    </>
                  ) : (
                    <span className="whitespace-nowrap">{tick.tickLabel}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Tier 2: Proportional Parent Period Groups (Month / Year) */}
        {xAxis.groups.length > 0 && (
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0" data-testid="periodic-x-axis-groups">
            <span className="w-[48px] sm:w-[54px] shrink-0" aria-hidden="true" />
            <div className={cn('grid flex-1 min-w-0', gridColsClass)}>
              {xAxis.groups.map((grp, gIdx) => {
                const spanClass = COL_SPAN_CLASS[grp.count] || 'col-span-1';
                return (
                  <div
                    key={grp.key}
                    className={cn(
                      spanClass,
                      'min-w-0 border-t border-border/40 pt-0.5 px-0.5 flex items-center justify-center',
                      gIdx > 0 && 'border-l border-border/45',
                    )}
                  >
                    <span className="font-mono text-[9.5px] font-medium text-dim/80 tracking-tight leading-tight truncate">
                      {grp.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

export default PeriodicBarChartCanvas;
