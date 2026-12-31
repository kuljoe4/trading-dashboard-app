import React, { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, RotateCcw, Check, ChevronDown, ChevronUp } from 'lucide-react';
import {
  extractTradeVectors,
  runAdaptiveReplay,
  normalizeAdaptiveConfig,
  buildAdaptiveSizingPatch,
  resolveRiskScalingMode,
} from '../utils/adaptiveRiskReplay';
import { fmtUSD } from '../lib/theme';
import { cn, Tooltip } from './ui/primitives';
import { SmoothCollapse, SmoothHeightContainer } from './ui/SmoothMotion';

const VIEW_W = 800;
const AXIS_GUTTER_PX = 56;

const MODE_OPTIONS = [
  { id: 'auto_edge', label: 'Auto', short: 'Auto', desc: 'Auto edge + streak sizing: cold cuts, neutral 1.0x, hot win-streak boost capped by Kelly.' },
  { id: 'martingale', label: 'Martingale', short: 'Martingale', desc: 'Scale risk up on consecutive losses up to a hard reset cap.' },
  { id: 'anti_martingale', label: 'Anti-Martingale', short: 'Anti-Mart.', desc: 'Compound risk on win streaks and reset immediately on a loss.' },
  { id: 'cold_throttle', label: 'Cold Throttle', short: 'Cold Cut', desc: 'Step risk down on loss streaks and restore after recovery wins.' },
  { id: 'regime_scaler', label: 'Regime PF', short: 'Regime PF', desc: 'Boost size in hot rolling PF/WR regimes and drop to a probe floor in cold waves.' },
  { id: 'fractional_kelly', label: 'Fractional Kelly', short: 'Kelly', desc: 'Size risk as a fraction of rolling Kelly edge f* = W − (1−W)/R, bounded by floor and cap.' },
];

const METRIC_OPTIONS = [
  { id: 'pf', label: 'PF' },
  { id: 'wr', label: 'Win Rate' },
  { id: 'both', label: 'Both' },
];

function fmtSignedUSD(val) {
  const n = Number(val) || 0;
  return `${n > 0 ? '+' : ''}${fmtUSD(n)}`;
}

function fmtSignedPct(val, digits = 1) {
  const n = Number(val) || 0;
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}%`;
}

function fmtCompactAxisUSD(val) {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(2)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtShortDate(ts) {
  if (!ts || !Number.isFinite(ts) || ts < 1e9) return '';
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function buildPolylinePath(xs, ys) {
  const len = xs.length;
  if (len === 0) return '';
  let d = `M ${xs[0].toFixed(1)} ${ys[0].toFixed(1)}`;
  for (let i = 1; i < len; i++) {
    d += ` L ${xs[i].toFixed(1)} ${ys[i].toFixed(1)}`;
  }
  return d;
}

/**
 * Builds two non-self-intersecting area polygons between `adaptYs` and `flatYs`:
 * - `posPath`: shades strictly where Adaptive > Flat (smaller Y in SVG coords)
 * - `negPath`: shades strictly where Adaptive < Flat (larger Y in SVG coords)
 */
function buildSplitDeltaBandPaths(xs, adaptYs, flatYs) {
  const len = xs.length;
  if (len < 2) return { posPath: '', negPath: '' };

  let posTop = `M ${xs[0].toFixed(1)} ${Math.min(adaptYs[0], flatYs[0]).toFixed(1)}`;
  let negBot = `M ${xs[0].toFixed(1)} ${Math.max(adaptYs[0], flatYs[0]).toFixed(1)}`;
  for (let i = 1; i < len; i++) {
    const xStr = xs[i].toFixed(1);
    posTop += ` L ${xStr} ${Math.min(adaptYs[i], flatYs[i]).toFixed(1)}`;
    negBot += ` L ${xStr} ${Math.max(adaptYs[i], flatYs[i]).toFixed(1)}`;
  }

  let flatRev = '';
  for (let i = len - 1; i >= 0; i--) {
    flatRev += ` L ${xs[i].toFixed(1)} ${flatYs[i].toFixed(1)}`;
  }

  return {
    posPath: `${posTop}${flatRev} Z`,
    negPath: `${negBot}${flatRev} Z`,
  };
}

/**
 * Memoized Static 3-Panel SVG Layer.
 * - Pure vector paths/lines/bars live inside `preserveAspectRatio="none"` SVGs (with `vectorEffect="non-scaling-stroke"`).
 * - All axis labels and reset markers render in crisp HTML/CSS overlays so text & markers NEVER stretch or squash.
 * - Strictly isolated from crosshair pointer state so hovering/scrubbing causes 0 SVG re-renders.
 */
const StaticThreePanelSvg = React.memo(function StaticThreePanelSvg({
  replay,
  metricView,
  gradientPrefix,
}) {
  const geometry = useMemo(() => {
    const buckets = replay?.buckets || [];
    const len = buckets.length;
    if (len < 2) return null;

    const xStep = VIEW_W / (len - 1);
    const xs = new Array(len);
    for (let i = 0; i < len; i++) {
      xs[i] = i * xStep;
    }

    // --- Panel A: Flat vs Adaptive Equity (Height 132) ---
    const eqH = 132;
    const eqTop = 10;
    const eqBot = eqH - 10;
    const eqSpanH = eqBot - eqTop;
    const rawMin = replay.extents.equityMin;
    const rawMax = replay.extents.equityMax;
    const eqPad = Math.max(10, (rawMax - rawMin) * 0.08);
    const eqMin = rawMin - eqPad;
    const eqMax = rawMax + eqPad;
    const eqRange = Math.max(1e-6, eqMax - eqMin);
    const eqY = (v) => eqBot - ((v - eqMin) / eqRange) * eqSpanH;

    const flatYs = new Array(len);
    const adaptYs = new Array(len);
    const resetMarkers = [];
    for (let i = 0; i < len; i++) {
      const b = buckets[i];
      flatYs[i] = eqY(b.flatEquity);
      adaptYs[i] = eqY(b.adaptiveEquity);
      if (b.thresholdReset) {
        resetMarkers.push({
          xPct: (i / (len - 1)) * 100,
          yPct: (adaptYs[i] / eqH) * 100,
          idx: i,
        });
      }
    }

    const flatPath = buildPolylinePath(xs, flatYs);
    const adaptPath = buildPolylinePath(xs, adaptYs);
    const { posPath: posDeltaPath, negPath: negDeltaPath } = buildSplitDeltaBandPaths(xs, adaptYs, flatYs);
    const startEqY = eqY(replay.startingBalance);

    // --- Panel B: Rolling PF & Win Rate (Height 112) ---
    const pfH = 112;
    const pfTop = 10;
    const pfBot = pfH - 10;
    const pfSpanH = pfBot - pfTop;
    const pfMax = Math.max(2.5, Math.min(5.0, Math.ceil(replay.extents.pfMax * 2) / 2));
    const pfY = (v) => pfBot - (Math.max(0, Math.min(pfMax, v)) / pfMax) * pfSpanH;
    const wrY = (v) => pfBot - (Math.max(0, Math.min(100, v)) / 100) * pfSpanH;

    const rawPfYs = new Array(len);
    const adaptPfYs = new Array(len);
    const wrYs = new Array(len);
    for (let i = 0; i < len; i++) {
      const b = buckets[i];
      rawPfYs[i] = pfY(b.rawRollingPf);
      adaptPfYs[i] = pfY(b.adaptiveRollingPf);
      wrYs[i] = wrY(b.rollingWinRate);
    }

    const rawPfPath = buildPolylinePath(xs, rawPfYs);
    const adaptPfPath = buildPolylinePath(xs, adaptPfYs);
    const wrPath = buildPolylinePath(xs, wrYs);
    const pfBreakevenY = pfY(1.0);
    const pfBreakevenPct = (pfBreakevenY / pfH) * 100;
    const boostThreshold = replay.config.regime_pf_boost_threshold ?? 1.6;
    const cutThreshold = replay.config.regime_pf_cut_threshold ?? 1.0;
    const hotBandY = pfY(Math.min(pfMax, boostThreshold));
    const coldBandY = pfY(Math.min(pfMax, cutThreshold));

    // --- Panel C: Exposure Multiplier & Streak Strip (Height 68) ---
    const multH = 68;
    const multTop = 8;
    const multBot = multH - 14;
    const multSpanH = multBot - multTop;
    const mMax = Math.max(2.0, Math.ceil(replay.extents.multMax * 2) / 2);
    const multY = (v) => multBot - (Math.max(0, Math.min(mMax, v)) / mMax) * multSpanH;
    const baseLineY = multY(1.0);
    const baseLinePct = (baseLineY / multH) * 100;
    const barSlot = VIEW_W / len;
    const barW = Math.max(2, Math.min(10, barSlot * 0.7));

    const bars = new Array(len);
    const mode = replay.config.risk_scaling_mode;
    for (let i = 0; i < len; i++) {
      const b = buckets[i];
      const yVal = multY(b.multiplier);
      const top = Math.min(yVal, baseLineY);
      const h = Math.max(2, Math.abs(yVal - baseLineY));
      let fill = 'rgba(148, 163, 184, 0.45)';
      if (b.thresholdReset) {
        fill = 'var(--color-red, #ef4444)';
      } else if (b.multiplier > 1.01) {
        fill = mode === 'martingale' ? 'var(--color-accent, #6366f1)' : 'var(--color-green, #10b981)';
      } else if (b.multiplier < 0.99) {
        fill = 'var(--color-amber, #f59e0b)';
      }
      const rawX = xs[i] - barW / 2;
      bars[i] = {
        x: Math.max(0, Math.min(VIEW_W - barW, rawX)),
        y: top,
        w: barW,
        h,
        fill,
        streak: b.streakSigned,
      };
    }

    return {
      eqH,
      eqTop,
      eqBot,
      eqMin,
      eqMax,
      startEqY,
      flatPath,
      adaptPath,
      posDeltaPath,
      negDeltaPath,
      resetMarkers,
      pfH,
      pfTop,
      pfBot,
      pfMax,
      rawPfPath,
      adaptPfPath,
      wrPath,
      pfBreakevenY,
      pfBreakevenPct,
      hotBandY,
      coldBandY,
      multH,
      multTop,
      multBot,
      mMax,
      baseLineY,
      baseLinePct,
      bars,
    };
  }, [replay]);

  if (!geometry) return null;

  const showPf = metricView === 'pf' || metricView === 'both';
  const showWr = metricView === 'wr' || metricView === 'both';

  return (
    <div className="flex flex-col gap-3 select-none">
      {/* Panel A: Flat vs Adaptive Equity */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2 min-h-[18px] text-[11px]">
          <span className="font-semibold text-text truncate">Equity Curve · Flat vs Adaptive</span>
          <div className="flex items-center gap-3 text-dim font-mono tabular-nums shrink-0">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="inline-block w-3 border-t border-dashed border-dim" />
              Flat 1.0x
            </span>
            <span className="inline-flex items-center gap-1.5 text-text whitespace-nowrap">
              <span className="inline-block w-3 h-0.5 bg-accent rounded-full" />
              Adaptive
            </span>
            {geometry.resetMarkers.length > 0 && (
              <span className="hidden sm:inline-flex items-center gap-1 text-red whitespace-nowrap">
                <span className="inline-block w-1.5 h-1.5 rotate-45 bg-red" />
                Reset ({geometry.resetMarkers.length})
              </span>
            )}
          </div>
        </div>

        <div className="flex items-stretch rounded-lg bg-background/40 border border-border/40 overflow-hidden h-[132px]">
          <div className="relative flex-1 min-w-0 h-full overflow-hidden">
            <svg
              viewBox={`0 0 ${VIEW_W} ${geometry.eqH}`}
              preserveAspectRatio="none"
              className="w-full h-full block"
              aria-label="Flat versus Adaptive equity curve"
            >
              <defs>
                <linearGradient id={`${gradientPrefix}-pos`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-green, #10b981)" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="var(--color-green, #10b981)" stopOpacity="0.04" />
                </linearGradient>
                <linearGradient id={`${gradientPrefix}-neg`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-red, #ef4444)" stopOpacity="0.2" />
                  <stop offset="100%" stopColor="var(--color-red, #ef4444)" stopOpacity="0.04" />
                </linearGradient>
              </defs>

              <line x1={0} y1={geometry.eqTop} x2={VIEW_W} y2={geometry.eqTop} stroke="currentColor" strokeOpacity="0.07" strokeWidth="1" vectorEffect="non-scaling-stroke" />
              <line x1={0} y1={(geometry.eqTop + geometry.eqBot) / 2} x2={VIEW_W} y2={(geometry.eqTop + geometry.eqBot) / 2} stroke="currentColor" strokeOpacity="0.07" strokeWidth="1" vectorEffect="non-scaling-stroke" />
              <line x1={0} y1={geometry.eqBot} x2={VIEW_W} y2={geometry.eqBot} stroke="currentColor" strokeOpacity="0.07" strokeWidth="1" vectorEffect="non-scaling-stroke" />
              <line x1={0} y1={geometry.startEqY} x2={VIEW_W} y2={geometry.startEqY} stroke="currentColor" strokeOpacity="0.16" strokeDasharray="3 4" strokeWidth="1" vectorEffect="non-scaling-stroke" />

              {/* Split non-self-intersecting outperformance & underperformance bands */}
              <path d={geometry.posDeltaPath} fill={`url(#${gradientPrefix}-pos)`} />
              <path d={geometry.negDeltaPath} fill={`url(#${gradientPrefix}-neg)`} />

              {/* Flat 1.0x Baseline */}
              <path
                d={geometry.flatPath}
                fill="none"
                stroke="var(--color-dim, #94a3b8)"
                strokeOpacity="0.72"
                strokeWidth="1.5"
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />

              {/* Adaptive Equity Curve */}
              <path
                d={geometry.adaptPath}
                fill="none"
                stroke="var(--color-accent, #6366f1)"
                strokeWidth="2"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>

            {/* Crisp undistorted HTML diamond markers for hard cap resets */}
            {geometry.resetMarkers.map((m) => (
              <span
                key={m.idx}
                aria-hidden="true"
                className="pointer-events-none absolute w-[7px] h-[7px] bg-red rotate-45 -translate-x-1/2 -translate-y-1/2"
                style={{ left: `${m.xPct.toFixed(2)}%`, top: `${m.yPct.toFixed(2)}%` }}
              />
            ))}
          </div>

          {/* Crisp HTML Y-axis gutter (zero SVG aspect distortion) */}
          <div
            className="shrink-0 border-l border-border/30 bg-background/25 flex flex-col justify-between py-2 px-1.5 text-right font-mono tabular-nums text-[10px] leading-none text-dim"
            style={{ width: `${AXIS_GUTTER_PX}px` }}
          >
            <span className="truncate">{fmtCompactAxisUSD(geometry.eqMax)}</span>
            <span className="truncate">{fmtCompactAxisUSD((geometry.eqMax + geometry.eqMin) / 2)}</span>
            <span className="truncate">{fmtCompactAxisUSD(geometry.eqMin)}</span>
          </div>
        </div>
      </div>

      {/* Panel B: Rolling Profit Factor & Win Rate */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2 min-h-[18px] text-[11px]">
          <span className="font-semibold text-text truncate">
            Rolling Regime ({replay.rollingWindow}T)
          </span>
          <div className="flex items-center gap-3 text-dim font-mono tabular-nums shrink-0">
            {showPf && (
              <>
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span className="inline-block w-3 border-t border-dashed border-dim" />
                  Raw PF
                </span>
                <span className="inline-flex items-center gap-1.5 text-green whitespace-nowrap">
                  <span className="inline-block w-3 h-0.5 bg-green rounded-full" />
                  Adapt PF
                </span>
              </>
            )}
            {showWr && (
              <span className="inline-flex items-center gap-1.5 text-accent whitespace-nowrap">
                <span className="inline-block w-3 h-0.5 bg-accent rounded-full" />
                WR %
              </span>
            )}
          </div>
        </div>

        <div className="flex items-stretch rounded-lg bg-background/40 border border-border/40 overflow-hidden h-[112px]">
          <div className="relative flex-1 min-w-0 h-full overflow-hidden">
            <svg
              viewBox={`0 0 ${VIEW_W} ${geometry.pfH}`}
              preserveAspectRatio="none"
              className="w-full h-full block"
              aria-label="Rolling Profit Factor and Win Rate"
            >
              {showPf && (
                <>
                  <rect
                    x={0}
                    y={geometry.pfTop}
                    width={VIEW_W}
                    height={Math.max(0, geometry.hotBandY - geometry.pfTop)}
                    fill="var(--color-green, #10b981)"
                    fillOpacity="0.06"
                  />
                  <rect
                    x={0}
                    y={geometry.coldBandY}
                    width={VIEW_W}
                    height={Math.max(0, geometry.pfBot - geometry.coldBandY)}
                    fill="var(--color-amber, #f59e0b)"
                    fillOpacity="0.06"
                  />
                  <line
                    x1={0}
                    y1={geometry.pfBreakevenY}
                    x2={VIEW_W}
                    y2={geometry.pfBreakevenY}
                    stroke="var(--color-amber, #f59e0b)"
                    strokeOpacity="0.5"
                    strokeDasharray="3 4"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                  />
                </>
              )}

              {!showPf && showWr && (
                <line
                  x1={0}
                  y1={(geometry.pfTop + geometry.pfBot) / 2}
                  x2={VIEW_W}
                  y2={(geometry.pfTop + geometry.pfBot) / 2}
                  stroke="currentColor"
                  strokeOpacity="0.2"
                  strokeDasharray="3 4"
                  strokeWidth="1"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {showPf && (
                <path
                  d={geometry.rawPfPath}
                  fill="none"
                  stroke="var(--color-dim, #94a3b8)"
                  strokeOpacity="0.65"
                  strokeWidth="1.4"
                  strokeDasharray="4 4"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {showPf && (
                <path
                  d={geometry.adaptPfPath}
                  fill="none"
                  stroke="var(--color-green, #10b981)"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {showWr && (
                <path
                  d={geometry.wrPath}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth={showPf ? '1.35' : '1.9'}
                  strokeOpacity={showPf ? '0.82' : '0.95'}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
          </div>

          <div
            className="relative shrink-0 border-l border-border/30 bg-background/25 py-2 px-1.5 text-right font-mono tabular-nums text-[10px] leading-none text-dim flex flex-col justify-between"
            style={{ width: `${AXIS_GUTTER_PX}px` }}
          >
            <span>{showPf ? geometry.pfMax.toFixed(1) : '100%'}</span>
            <span
              className={cn(
                'absolute right-1.5 -translate-y-1/2',
                showPf ? 'text-amber' : 'text-dim',
              )}
              style={{ top: `${showPf ? geometry.pfBreakevenPct : 50}%` }}
            >
              {showPf ? '1.0' : '50%'}
            </span>
            <span>{showPf ? '0.0' : '0%'}</span>
          </div>
        </div>
      </div>

      {/* Panel C: Exposure Multiplier & Streak Strip */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2 min-h-[18px] text-[11px]">
          <span className="font-semibold text-text truncate">Exposure Multiplier &amp; Streak Strip</span>
          <div className="flex items-center gap-3 text-dim font-mono tabular-nums shrink-0">
            <span className="inline-flex items-center gap-1 text-green whitespace-nowrap">
              <span className="inline-block w-2 h-2 bg-green rounded-[2px]" />
              Boost
            </span>
            <span className="inline-flex items-center gap-1 text-amber whitespace-nowrap">
              <span className="inline-block w-2 h-2 bg-amber rounded-[2px]" />
              Cut
            </span>
            <span className="hidden sm:inline text-dim whitespace-nowrap">Base 1.0x</span>
          </div>
        </div>

        <div className="flex items-stretch rounded-lg bg-background/40 border border-border/40 overflow-hidden h-[68px]">
          <div className="relative flex-1 min-w-0 h-full overflow-hidden">
            <svg
              viewBox={`0 0 ${VIEW_W} ${geometry.multH}`}
              preserveAspectRatio="none"
              className="w-full h-full block"
              aria-label="Exposure multiplier and win/loss streak strip"
            >
              <line
                x1={0}
                y1={geometry.baseLineY}
                x2={VIEW_W}
                y2={geometry.baseLineY}
                stroke="currentColor"
                strokeOpacity="0.22"
                strokeDasharray="3 4"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />

              {/* Sharp-edged multiplier bars (no distorted rx corners) */}
              {geometry.bars.map((bar, idx) => (
                <rect
                  key={idx}
                  x={bar.x}
                  y={bar.y}
                  width={bar.w}
                  height={bar.h}
                  fill={bar.fill}
                  fillOpacity="0.88"
                />
              ))}

              {/* Bottom 4px Streak Polarity Strip */}
              {geometry.bars.map((bar, idx) => {
                if (bar.streak === 0) return null;
                return (
                  <rect
                    key={`s-${idx}`}
                    x={bar.x}
                    y={geometry.multH - 7}
                    width={bar.w}
                    height="4"
                    fill={bar.streak > 0 ? 'var(--color-green, #10b981)' : 'var(--color-red, #ef4444)'}
                    fillOpacity={Math.min(0.95, 0.35 + Math.abs(bar.streak) * 0.15)}
                  />
                );
              })}
            </svg>
          </div>

          <div
            className="relative shrink-0 border-l border-border/30 bg-background/25 py-1.5 px-1.5 text-right font-mono tabular-nums text-[9.5px] leading-none text-dim flex flex-col justify-between"
            style={{ width: `${AXIS_GUTTER_PX}px` }}
          >
            <span>{geometry.mMax.toFixed(1)}x</span>
            <span
              className="absolute right-1.5 -translate-y-1/2 text-text/75"
              style={{ top: `${Math.min(72, Math.max(28, geometry.baseLinePct))}%` }}
            >
              1.0x
            </span>
            <span className="text-[8.5px] opacity-80">STRK</span>
          </div>
        </div>
      </div>
    </div>
  );
});

/**
 * Compact Range Slider Control with tabular readout
 */
function ParameterSlider({ label, value, min, max, step, suffix = '', onChange, helpText }) {
  return (
    <div className="flex flex-col gap-1.5 min-w-0">
      <div className="flex items-center justify-between gap-2 text-xs">
        <Tooltip content={helpText || label}>
          <span className="text-dim font-medium truncate cursor-help">{label}</span>
        </Tooltip>
        <span className="font-mono tabular-nums font-semibold text-text shrink-0">
          {typeof value === 'number' ? (step < 1 ? value.toFixed(step <= 0.05 ? 2 : 1) : value) : value}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full h-7 py-2 sm:h-4 sm:py-1 accent-accent cursor-pointer touch-pan-x"
        aria-label={label}
      />
    </div>
  );
}

/**
 * Synced 3-Panel Adaptive Risk Sizing & Rolling Metric Visualizer.
 * Designed to mount cleanly in both Backtest Results and Trade History Analytics.
 */
export default function AdaptiveRiskVisualizer({
  trades = [],
  startingBalance = 10000,
  initialConfig = {},
  onApplySizing = null,
  contextLabel = 'Strategy Replay',
}) {
  const gradientPrefix = useId().replace(/:/g, '');
  const savedNormalized = useMemo(() => normalizeAdaptiveConfig(initialConfig), [initialConfig]);
  const savedMode = useMemo(() => resolveRiskScalingMode(initialConfig), [initialConfig]);

  // If the strategy is currently 'fixed', default the What-If sandbox to 'regime_scaler' so
  // traders immediately see how adaptive sizing compares against their flat 1.0x baseline.
  const [whatIfConfig, setWhatIfConfig] = useState(() => ({
    ...savedNormalized,
    risk_scaling_mode: savedMode === 'fixed' ? 'regime_scaler' : savedMode,
  }));

  // Sync local defaults if strategy config switches (e.g. preset change)
  const initialSigRef = useRef('');
  useEffect(() => {
    const sig = `${savedMode}:${savedNormalized.risk_pct_per_trade}:${savedNormalized.max_total_risk_pct}:${savedNormalized.adaptive_scale_max_total_risk}:${savedNormalized.martingale_multiplier}:${savedNormalized.regime_window_trades}:${savedNormalized.anti_martingale_multiplier}:${savedNormalized.cold_throttle_step_factor}:${savedNormalized.kelly_fraction}:${savedNormalized.kelly_window_trades}`;
    if (initialSigRef.current && initialSigRef.current !== sig) {
      setWhatIfConfig({
        ...savedNormalized,
        risk_scaling_mode: savedMode === 'fixed' ? 'regime_scaler' : savedMode,
      });
    }
    initialSigRef.current = sig;
  }, [savedMode, savedNormalized]);

  const [metricView, setMetricView] = useState('pf');
  const [slidersOpen, setSlidersOpen] = useState(() => {
    if (typeof window === 'undefined') return true;
    return window.innerWidth >= 640;
  });
  const [appliedToast, setAppliedToast] = useState(false);

  // Defer numeric slider values for 60fps range-thumb tracking, while keeping mode & toggle switches synchronous
  // so tabs, sliders, KPIs, and charts always update in lockstep with zero visual tearing.
  const deferredParams = useDeferredValue(whatIfConfig);
  const effectiveReplayConfig = useMemo(() => ({
    ...deferredParams,
    risk_scaling_mode: whatIfConfig.risk_scaling_mode,
    adaptive_scale_max_total_risk: whatIfConfig.adaptive_scale_max_total_risk,
    martingale_enabled: whatIfConfig.risk_scaling_mode === 'martingale',
  }), [deferredParams, whatIfConfig.risk_scaling_mode, whatIfConfig.adaptive_scale_max_total_risk]);

  // Stage 1: Extract compact Float64Array trade vectors ONLY when `trades` changes
  const vectors = useMemo(
    () => extractTradeVectors(trades, startingBalance, savedNormalized.risk_pct_per_trade),
    [trades, startingBalance, savedNormalized.risk_pct_per_trade],
  );

  // Stage 2: O(N) fused replay + O(1) sliding window sums + extreme-preserving downsampling (<= 160 buckets)
  const replay = useMemo(
    () => runAdaptiveReplay(vectors, effectiveReplayConfig, { maxBuckets: 160, startingBalance }),
    [vectors, effectiveReplayConfig, startingBalance],
  );

  // Isolated rAF-coalesced crosshair scrub state (0 SVG path re-renders)
  const stackRef = useRef(null);
  const rafRef = useRef(null);
  const [scrubState, setScrubState] = useState(null); // { bucketIdx, xPx }

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  // Clear stale scrub crosshair whenever mode changes
  useEffect(() => {
    setScrubState(null);
  }, [whatIfConfig.risk_scaling_mode]);

  const updateCrosshairFromClientX = useCallback((clientX) => {
    const el = stackRef.current;
    const count = replay.bucketCount;
    if (!el || count < 2) return;
    const rect = el.getBoundingClientRect();
    const plotWidthPx = Math.max(1, rect.width - AXIS_GUTTER_PX);
    const relX = Math.max(0, Math.min(plotWidthPx, clientX - rect.left));
    const frac = relX / plotWidthPx;
    const bucketIdx = Math.max(0, Math.min(count - 1, Math.round(frac * (count - 1))));
    const snappedXPx = (bucketIdx / (count - 1)) * plotWidthPx;

    setScrubState((prev) => {
      if (prev && prev.bucketIdx === bucketIdx && Math.abs(prev.xPx - snappedXPx) < 0.5) {
        return prev;
      }
      return { bucketIdx, xPx: snappedXPx };
    });
  }, [replay.bucketCount]);

  const handlePointerMove = useCallback((e) => {
    const clientX = e.touches ? e.touches[0]?.clientX : e.clientX;
    if (clientX == null) return;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      updateCrosshairFromClientX(clientX);
    });
  }, [updateCrosshairFromClientX]);

  const handlePointerLeave = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setScrubState(null);
  }, []);

  const updateField = useCallback((key, value) => {
    setWhatIfConfig((prev) => ({
      ...prev,
      [key]: value,
      ...(key === 'risk_scaling_mode' ? { martingale_enabled: value === 'martingale' } : {}),
    }));
  }, []);

  const handleReset = useCallback(() => {
    setWhatIfConfig({
      ...savedNormalized,
      risk_scaling_mode: savedMode === 'fixed' ? 'regime_scaler' : savedMode,
    });
  }, [savedMode, savedNormalized]);

  const handleApply = useCallback(() => {
    if (typeof onApplySizing !== 'function') return;
    onApplySizing(buildAdaptiveSizingPatch(whatIfConfig));
    setAppliedToast(true);
    setTimeout(() => setAppliedToast(false), 2400);
  }, [onApplySizing, whatIfConfig]);

  // All hooks above this point — safe early return for insufficient trade sample
  if (vectors.count < 2) {
    return null;
  }

  const activeMode = whatIfConfig.risk_scaling_mode;
  const activeModeMeta = MODE_OPTIONS.find((m) => m.id === activeMode) || MODE_OPTIONS[3];
  const s = replay.summary;
  const activeBucket = scrubState ? replay.buckets[scrubState.bucketIdx] : replay.buckets[replay.bucketCount - 1];

  const pnlImproved = s.pnlDelta >= 0;
  const ddImproved = s.drawdownDeltaPct <= 0;
  const pfImproved = s.adaptiveProfitFactor >= s.flatProfitFactor;

  return (
    <section
      className="bg-surface border border-border rounded-2xl p-4 sm:p-5 md:p-6 flex flex-col gap-4 min-w-0 overflow-hidden"
      aria-label="Adaptive Risk Sizing & Rolling Regime Visualizer"
    >
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3 min-w-0">
        <div className="flex flex-col gap-1 min-w-0">
          <h3 className="text-sm sm:text-[15px] font-semibold text-text">
            Adaptive Risk Sizing &amp; Rolling Regime
          </h3>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-dim font-mono tabular-nums">
            <span>{contextLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{replay.count.toLocaleString()} trades</span>
            <span aria-hidden="true">·</span>
            <span>{savedNormalized.risk_pct_per_trade}% base risk</span>
            <span aria-hidden="true">·</span>
            <span className="text-text/80">
              Saved mode: {savedMode === 'fixed' ? 'Fixed 1.0x' : (MODE_OPTIONS.find((m) => m.id === savedMode)?.label || savedMode)}
            </span>
            {replay.concurrentCausal && (
              <>
                <span aria-hidden="true">·</span>
                <Tooltip content="Sizing is computed strictly from trades already closed at each position's entry time — overlapping open trades cannot peek at each other's outcomes.">
                  <span className="text-accent/90 cursor-help">Entry-causal</span>
                </Tooltip>
              </>
            )}
          </div>
        </div>

        {/* Action Controls (balanced mobile grid, >= 40px touch height) */}
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-2 w-full lg:w-auto shrink-0">
          <button
            type="button"
            onClick={() => setSlidersOpen((o) => !o)}
            className="min-h-[40px] sm:min-h-[32px] px-3 py-1.5 rounded-xl border border-border bg-background/50 hover:border-accent/40 text-xs font-medium text-text inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            aria-expanded={slidersOpen}
          >
            <SlidersHorizontal size={13} />
            <span>Tune</span>
            {slidersOpen ? <ChevronUp size={13} className="text-dim" /> : <ChevronDown size={13} className="text-dim" />}
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="min-h-[40px] sm:min-h-[32px] px-3 py-1.5 rounded-xl border border-border bg-background/50 hover:border-border/80 text-xs font-medium text-dim hover:text-text inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
          >
            <RotateCcw size={13} />
            <span>Reset</span>
          </button>

          {typeof onApplySizing === 'function' && (
            <button
              type="button"
              onClick={handleApply}
              className={cn(
                'col-span-2 sm:col-span-1 min-h-[40px] sm:min-h-[32px] px-3.5 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors',
                appliedToast
                  ? 'bg-green/15 border-green/40 text-green'
                  : 'bg-accent/15 border-accent/35 text-accent hover:bg-accent/25',
              )}
            >
              <Check size={14} />
              <span>{appliedToast ? 'Applied to Strategy' : 'Apply Sizing to Strategy'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Mode Switcher + Anchored Metric Toggle (zero horizontal shift across modes) */}
      <div className="flex flex-col gap-2 border-t border-border/40 pt-3 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0">
          <div
            className="grid grid-cols-2 sm:inline-flex items-center gap-1 p-1 rounded-xl bg-background/60 border border-border/40 min-w-0"
            role="tablist"
            aria-label="Adaptive risk sizing mode"
          >
            {MODE_OPTIONS.map((m) => {
              const active = activeMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => updateField('risk_scaling_mode', m.id)}
                  className={cn(
                    'min-h-[36px] sm:min-h-[30px] px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap text-center cursor-pointer transition-colors',
                    m.fullOnMobile && 'col-span-2 sm:col-span-1',
                    active
                      ? 'bg-accent text-white shadow-sm'
                      : 'text-dim hover:text-text',
                  )}
                >
                  <span className="hidden sm:inline">{m.label}</span>
                  <span className="sm:hidden">{m.short}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
            <span className="text-[11px] text-dim sm:hidden truncate">{activeModeMeta.desc}</span>
            <div className="flex items-center gap-1 p-1 rounded-lg bg-background/60 border border-border/40 shrink-0" role="group" aria-label="Rolling panel metric">
              {METRIC_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMetricView(opt.id)}
                  className={cn(
                    'min-h-[32px] sm:min-h-[26px] px-2.5 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors',
                    metricView === opt.id
                      ? 'bg-surface text-text border border-border/60'
                      : 'text-dim hover:text-text',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="hidden sm:block text-[11px] text-dim leading-tight truncate">
          {activeModeMeta.desc}
        </p>
      </div>

      {/* Collapsible What-If Parameter Sliders with Smooth Height Glide */}
      <SmoothCollapse isOpen={slidersOpen}>
        <SmoothHeightContainer className="border-b border-border/40">
          <div className="pt-1 pb-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-5 gap-y-3.5 pt-2">
              {activeMode !== 'fractional_kelly' && (
                <ParameterSlider
                  label="Rolling Window"
                  value={whatIfConfig.regime_window_trades}
                  min={5}
                  max={60}
                  step={1}
                  suffix=" trades"
                  helpText="Number of closed trades in the trailing rolling Profit Factor and Win Rate window."
                  onChange={(v) => updateField('regime_window_trades', Math.round(v))}
                />
              )}

              {activeMode === 'auto_edge' && (
                <>
                  <ParameterSlider
                    label="Boost PF Threshold"
                    value={whatIfConfig.regime_pf_boost_threshold}
                    min={1.1}
                    max={3.0}
                    step={0.1}
                    suffix=" PF"
                    helpText="Rolling Profit Factor required (with WR min) to press edge & compound win streaks."
                    onChange={(v) => updateField('regime_pf_boost_threshold', v)}
                  />
                  <ParameterSlider
                    label="Throttle PF Threshold"
                    value={whatIfConfig.regime_pf_cut_threshold}
                    min={0.4}
                    max={1.4}
                    step={0.05}
                    suffix=" PF"
                    helpText="Rolling Profit Factor at or below which exposure drops to cold defense."
                    onChange={(v) => updateField('regime_pf_cut_threshold', v)}
                  />
                  <ParameterSlider
                    label="Win Streak Mult"
                    value={whatIfConfig.anti_martingale_multiplier}
                    min={1.05}
                    max={2.5}
                    step={0.05}
                    suffix="x"
                    helpText="Geometric win-streak multiplier applied only while rolling edge is hot."
                    onChange={(v) => updateField('anti_martingale_multiplier', v)}
                  />
                  <ParameterSlider
                    label="Kelly Ceiling (f*)"
                    value={whatIfConfig.kelly_fraction}
                    min={0.05}
                    max={1.0}
                    step={0.05}
                    suffix="x"
                    helpText="Fraction of full Kelly edge f* that caps boosted streak sizing."
                    onChange={(v) => updateField('kelly_fraction', v)}
                  />
                  <ParameterSlider
                    label="Loss Cut Factor"
                    value={whatIfConfig.cold_throttle_step_factor}
                    min={0.4}
                    max={0.9}
                    step={0.05}
                    suffix="x"
                    helpText="Exposure multiplier applied per loss during cold streaks or warmup."
                    onChange={(v) => updateField('cold_throttle_step_factor', v)}
                  />
                  <ParameterSlider
                    label="Cold Probe Floor"
                    value={whatIfConfig.cold_throttle_min_multiplier}
                    min={0.15}
                    max={0.85}
                    step={0.05}
                    suffix="x"
                    helpText="Minimum probe floor so live regime recovery remains observable."
                    onChange={(v) => updateField('cold_throttle_min_multiplier', v)}
                  />
                  <ParameterSlider
                    label="Max Risk Cap"
                    value={whatIfConfig.anti_martingale_max_risk_pct}
                    min={1.0}
                    max={12.0}
                    step={0.5}
                    suffix="%"
                    helpText="Hard per-trade risk % ceiling during hot boosted win streaks."
                    onChange={(v) => updateField('anti_martingale_max_risk_pct', v)}
                  />
                </>
              )}

              {activeMode === 'martingale' && (
                <>
                  <ParameterSlider
                    label="Loss Multiplier"
                    value={whatIfConfig.martingale_multiplier}
                    min={1.1}
                    max={4.0}
                    step={0.1}
                    suffix="x"
                    helpText="Risk multiplier applied after each consecutive losing trade."
                    onChange={(v) => updateField('martingale_multiplier', v)}
                  />
                  <ParameterSlider
                    label="Max Loss Steps"
                    value={whatIfConfig.martingale_max_steps}
                    min={1}
                    max={8}
                    step={1}
                    suffix=" steps"
                    helpText="Maximum consecutive loss escalations before capping."
                    onChange={(v) => updateField('martingale_max_steps', Math.round(v))}
                  />
                  <ParameterSlider
                    label="Hard Reset Risk Cap"
                    value={whatIfConfig.martingale_reset_threshold_pct}
                    min={1.0}
                    max={15.0}
                    step={0.5}
                    suffix="%"
                    helpText="Reset immediately back to 1.0x base risk if scaled risk exceeds this account %."
                    onChange={(v) => updateField('martingale_reset_threshold_pct', v)}
                  />
                </>
              )}

              {activeMode === 'anti_martingale' && (
                <>
                  <ParameterSlider
                    label="Win Multiplier"
                    value={whatIfConfig.anti_martingale_multiplier}
                    min={1.05}
                    max={2.5}
                    step={0.05}
                    suffix="x"
                    helpText="Compounding factor applied after each consecutive winning trade."
                    onChange={(v) => updateField('anti_martingale_multiplier', v)}
                  />
                  <ParameterSlider
                    label="Max Win Steps"
                    value={whatIfConfig.anti_martingale_max_steps}
                    min={1}
                    max={6}
                    step={1}
                    suffix=" steps"
                    helpText="Maximum consecutive win escalations; any loss resets back to 1.0x."
                    onChange={(v) => updateField('anti_martingale_max_steps', Math.round(v))}
                  />
                  <ParameterSlider
                    label="Max Risk Cap"
                    value={whatIfConfig.anti_martingale_max_risk_pct}
                    min={1.0}
                    max={12.0}
                    step={0.5}
                    suffix="%"
                    helpText="Hard ceiling on per-trade risk percentage during winning streaks."
                    onChange={(v) => updateField('anti_martingale_max_risk_pct', v)}
                  />
                </>
              )}

              {activeMode === 'cold_throttle' && (
                <>
                  <ParameterSlider
                    label="Loss Cut Factor"
                    value={whatIfConfig.cold_throttle_step_factor}
                    min={0.4}
                    max={0.9}
                    step={0.05}
                    suffix="x"
                    helpText="Exposure multiplier applied per consecutive loss (e.g. 0.75x cuts risk 25% each loss)."
                    onChange={(v) => updateField('cold_throttle_step_factor', v)}
                  />
                  <ParameterSlider
                    label="Probe Floor"
                    value={whatIfConfig.cold_throttle_min_multiplier}
                    min={0.15}
                    max={0.85}
                    step={0.05}
                    suffix="x"
                    helpText="Minimum probe exposure floor so the strategy still records live regime recovery."
                    onChange={(v) => updateField('cold_throttle_min_multiplier', v)}
                  />
                  <ParameterSlider
                    label="Recovery Wins"
                    value={whatIfConfig.cold_throttle_recovery_wins}
                    min={1}
                    max={5}
                    step={1}
                    suffix=" wins"
                    helpText="Consecutive winning trades required to restore full 1.0x base risk."
                    onChange={(v) => updateField('cold_throttle_recovery_wins', Math.round(v))}
                  />
                </>
              )}

              {activeMode === 'regime_scaler' && (
                <>
                  <ParameterSlider
                    label="Boost PF Threshold"
                    value={whatIfConfig.regime_pf_boost_threshold}
                    min={1.1}
                    max={3.0}
                    step={0.1}
                    suffix=" PF"
                    helpText="Rolling Profit Factor required (with WR threshold) to boost exposure."
                    onChange={(v) => updateField('regime_pf_boost_threshold', v)}
                  />
                  <ParameterSlider
                    label="Throttle PF Threshold"
                    value={whatIfConfig.regime_pf_cut_threshold}
                    min={0.4}
                    max={1.4}
                    step={0.05}
                    suffix=" PF"
                    helpText="Rolling Profit Factor at or below which exposure drops to the probe floor."
                    onChange={(v) => updateField('regime_pf_cut_threshold', v)}
                  />
                  <ParameterSlider
                    label="Boost Win Rate Min"
                    value={whatIfConfig.regime_wr_boost_pct}
                    min={30}
                    max={75}
                    step={5}
                    suffix="%"
                    helpText="Minimum rolling Win Rate % required to press exposure in hot regimes."
                    onChange={(v) => updateField('regime_wr_boost_pct', Math.round(v))}
                  />
                  <ParameterSlider
                    label="Boost Multiplier"
                    value={whatIfConfig.regime_boost_multiplier}
                    min={1.05}
                    max={2.5}
                    step={0.05}
                    suffix="x"
                    helpText="Exposure multiplier applied during verified hot regimes."
                    onChange={(v) => updateField('regime_boost_multiplier', v)}
                  />
                  <ParameterSlider
                    label="Cold Probe Floor"
                    value={whatIfConfig.regime_throttle_multiplier}
                    min={0.15}
                    max={0.85}
                    step={0.05}
                    suffix="x"
                    helpText="Reduced exposure multiplier applied during cold regimes to flatten drawdown waves."
                    onChange={(v) => updateField('regime_throttle_multiplier', v)}
                  />
                  <ParameterSlider
                    label="Max Risk Cap"
                    value={whatIfConfig.regime_max_risk_pct}
                    min={1.0}
                    max={12.0}
                    step={0.5}
                    suffix="%"
                    helpText="Hard ceiling on per-trade risk percentage when regime boost is active."
                    onChange={(v) => updateField('regime_max_risk_pct', v)}
                  />
                </>
              )}

              {activeMode === 'fractional_kelly' && (
                <>
                  <ParameterSlider
                    label="Kelly Window"
                    value={whatIfConfig.kelly_window_trades}
                    min={10}
                    max={120}
                    step={5}
                    suffix=" trades"
                    helpText="Trailing closed trades used to estimate rolling win probability W and payoff ratio R."
                    onChange={(v) => updateField('kelly_window_trades', Math.round(v))}
                  />
                  <ParameterSlider
                    label="Kelly Fraction (f*)"
                    value={whatIfConfig.kelly_fraction}
                    min={0.05}
                    max={1.0}
                    step={0.05}
                    suffix="x"
                    helpText="Fraction of full Kelly edge applied (0.25x = Quarter-Kelly, 0.50x = Half-Kelly)."
                    onChange={(v) => updateField('kelly_fraction', v)}
                  />
                  <ParameterSlider
                    label="Min Probe Risk"
                    value={whatIfConfig.kelly_min_risk_pct}
                    min={0.1}
                    max={2.0}
                    step={0.05}
                    suffix="%"
                    helpText="Floor risk % per trade when Kelly edge f* <= 0 so recovery remains observable."
                    onChange={(v) => updateField('kelly_min_risk_pct', v)}
                  />
                  <ParameterSlider
                    label="Max Kelly Risk Cap"
                    value={whatIfConfig.kelly_max_risk_pct}
                    min={1.0}
                    max={15.0}
                    step={0.5}
                    suffix="%"
                    helpText="Hard per-trade risk % ceiling during strong positive Kelly edge."
                    onChange={(v) => updateField('kelly_max_risk_pct', v)}
                  />
                </>
              )}
            </div>

            <div className="mt-3 pt-2.5 border-t border-border/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                <Tooltip content="Scale portfolio Max Total Risk % proportionally with the active adaptive multiplier (boosted on hot runs, tightened on cold cuts, capped at 100%).">
                  <span className="font-medium text-text cursor-help">Scale Max Total Risk %</span>
                </Tooltip>
                <span className="font-mono tabular-nums text-[11px] text-dim">
                  {whatIfConfig.adaptive_scale_max_total_risk
                    ? `Base ${s.baseMaxTotalRiskPct.toFixed(1)}% → ${s.minEffectiveMaxTotalRiskPct.toFixed(1)}%–${s.peakEffectiveMaxTotalRiskPct.toFixed(1)}%`
                    : `Static ceiling ${s.baseMaxTotalRiskPct.toFixed(1)}%`}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!!whatIfConfig.adaptive_scale_max_total_risk}
                onClick={() => updateField('adaptive_scale_max_total_risk', !whatIfConfig.adaptive_scale_max_total_risk)}
                className={cn(
                  'w-full sm:w-auto min-h-[40px] sm:min-h-[28px] px-3 py-1 rounded-lg border text-[11px] font-semibold font-mono tabular-nums cursor-pointer whitespace-nowrap shrink-0 transition-colors text-center',
                  whatIfConfig.adaptive_scale_max_total_risk
                    ? 'bg-accent/15 border-accent/40 text-accent'
                    : 'bg-background/50 border-border/50 text-dim hover:text-text',
                )}
              >
                {whatIfConfig.adaptive_scale_max_total_risk ? 'Proportional: ON' : 'Proportional: OFF'}
              </button>
            </div>
          </div>
        </SmoothHeightContainer>
      </SmoothCollapse>

      {/* Flat vs Adaptive Delta KPI Strip (locked line-height, single-line cells prevent wrap jumps) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 py-2 border-b border-border/40 text-xs">
        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="text-[11px] text-dim truncate">Net P&amp;L (Adaptive)</span>
          <div className="font-mono tabular-nums font-semibold text-text truncate">
            {fmtSignedUSD(s.adaptiveNetPnl)}
          </div>
          <span className={cn('text-[11px] font-mono tabular-nums truncate', pnlImproved ? 'text-green' : 'text-red')}>
            {fmtSignedUSD(s.pnlDelta)} vs {fmtSignedUSD(s.flatNetPnl)}
          </span>
        </div>

        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="text-[11px] text-dim truncate">Max Drawdown Delta</span>
          <div className="font-mono tabular-nums font-semibold text-text truncate">
            {s.adaptiveMaxDrawdownPct.toFixed(1)}%
          </div>
          <span className={cn('text-[11px] font-mono tabular-nums truncate', ddImproved ? 'text-green' : 'text-red')}>
            {fmtSignedPct(s.drawdownDeltaPct)} vs {s.flatMaxDrawdownPct.toFixed(1)}% flat
          </span>
        </div>

        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="text-[11px] text-dim truncate">Overall Profit Factor</span>
          <div className="font-mono tabular-nums font-semibold text-text truncate">
            {s.adaptiveProfitFactor.toFixed(2)}
          </div>
          <span className={cn('text-[11px] font-mono tabular-nums truncate', pfImproved ? 'text-green' : 'text-amber')}>
            Flat {s.flatProfitFactor.toFixed(2)} · WR {s.winRatePct.toFixed(1)}%
          </span>
        </div>

        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="text-[11px] text-dim truncate">Rolling PF ≥ 1.2</span>
          <div className="font-mono tabular-nums font-semibold text-text truncate">
            {s.rollingPfCoverageAdaptivePct.toFixed(0)}%
          </div>
          <span className="text-[11px] font-mono tabular-nums text-dim truncate">
            Flat {s.rollingPfCoverageFlatPct.toFixed(0)}%
          </span>
        </div>

        <div className="flex flex-col gap-0.5 min-w-0 col-span-2 sm:col-span-1">
          <span className="text-[11px] text-dim truncate">Exposure &amp; Max Risk Cap</span>
          <div className="font-mono tabular-nums font-semibold text-text truncate">
            {s.minMultiplier.toFixed(2)}x – {s.peakMultiplier.toFixed(2)}x
          </div>
          <span className="text-[11px] font-mono tabular-nums text-dim truncate">
            {whatIfConfig.adaptive_scale_max_total_risk
              ? `Cap ${s.minEffectiveMaxTotalRiskPct.toFixed(1)}–${s.peakEffectiveMaxTotalRiskPct.toFixed(1)}%`
              : `Static ${s.baseMaxTotalRiskPct.toFixed(1)}%`}
            {' · '}
            {s.boostedTrades}↑ {s.throttledTrades}↓{s.resetCount > 0 ? ` · ${s.resetCount} rst` : ''}
          </span>
        </div>
      </div>

      {/* Synced Crosshair Tabular Readout Strip */}
      {activeBucket && (
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 sm:gap-x-4 sm:gap-y-1 text-[11px] font-mono tabular-nums text-dim bg-background/40 border border-border/30 rounded-xl px-3 py-2 sm:py-1.5 min-h-[34px]">
          <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0 pb-1.5 sm:pb-0 border-b border-border/30 sm:border-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-text font-semibold whitespace-nowrap">
                {scrubState ? 'Inspect' : 'Latest'} #{activeBucket.tradeEnd}
              </span>
              {activeBucket.symbol && <span className="truncate">{activeBucket.symbol}</span>}
            </div>
            {activeBucket.timestamp > 1e9 && (
              <span className="whitespace-nowrap text-[10.5px] sm:text-[11px] text-dim/90">
                <span aria-hidden="true" className="hidden sm:inline mr-2">·</span>
                {fmtShortDate(activeBucket.timestamp)}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-x-3 gap-y-1">
            <span className="whitespace-nowrap truncate">Flat {fmtUSD(activeBucket.flatEquity)}</span>
            <span className="text-accent font-semibold whitespace-nowrap truncate">Adapt {fmtUSD(activeBucket.adaptiveEquity)}</span>
            <span className="whitespace-nowrap truncate">Raw PF {activeBucket.rawRollingPf.toFixed(2)}</span>
            <span className="text-green font-semibold whitespace-nowrap truncate">Adapt PF {activeBucket.adaptiveRollingPf.toFixed(2)}</span>
            <span className="text-accent whitespace-nowrap truncate">WR {activeBucket.rollingWinRate.toFixed(0)}%</span>
            <span
              className={cn(
                'font-semibold whitespace-nowrap truncate',
                activeBucket.thresholdReset
                  ? 'text-red'
                  : activeBucket.multiplier > 1.01
                    ? 'text-green'
                    : activeBucket.multiplier < 0.99
                      ? 'text-amber'
                      : 'text-text',
              )}
            >
              {activeBucket.thresholdReset
                ? 'Cap Reset 1.00x'
                : `Size ${activeBucket.multiplier.toFixed(2)}x`}
            </span>
            <span className="whitespace-nowrap truncate">
              Cap {(activeBucket.effectiveMaxTotalRiskPct ?? s.baseMaxTotalRiskPct).toFixed(1)}%
              {(activeMode === 'fractional_kelly' || activeMode === 'auto_edge') && activeBucket.fullKellyPct != null && (
                <span className={cn('ml-1.5 font-semibold', activeBucket.fullKellyPct > 0 ? 'text-green' : 'text-amber')}>
                  f* {activeBucket.fullKellyPct.toFixed(1)}%
                </span>
              )}
            </span>
            <span className="whitespace-nowrap truncate">
              Streak {activeBucket.streakSigned > 0 ? `+${activeBucket.streakSigned}W` : activeBucket.streakSigned < 0 ? `${activeBucket.streakSigned}L` : '0'}
            </span>
          </div>
        </div>
      )}

      {/* Synced 3-Panel Plot Stack with Isolated Compositor-Only Crosshair Overlay */}
      <div
        ref={stackRef}
        onMouseMove={handlePointerMove}
        onMouseLeave={handlePointerLeave}
        onTouchStart={handlePointerMove}
        onTouchMove={handlePointerMove}
        onTouchEnd={handlePointerLeave}
        className="relative w-full min-w-0 touch-pan-y cursor-crosshair"
      >
        <StaticThreePanelSvg
          replay={replay}
          metricView={metricView}
          gradientPrefix={gradientPrefix}
        />

        {/* Isolated compositor-only hairline overlay aligned strictly to plot track */}
        {scrubState && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-5 bottom-0 left-0 w-px bg-accent/75 will-change-transform"
            style={{ transform: `translate3d(${scrubState.xPx.toFixed(1)}px, 0, 0)` }}
          />
        )}
      </div>
    </section>
  );
}
