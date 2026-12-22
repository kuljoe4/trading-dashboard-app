import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { motion, AnimatePresence } from 'framer-motion';
import {
  TrendingUp,
  TrendingDown,
  Clock,
  ChevronDown,
  ArrowRight,
  History,
  PauseCircle,
  LineChart,
  SlidersHorizontal,
  RotateCcw,
  Sparkles,
  Lock,
  AlertTriangle,
  Check,
  X,
} from 'lucide-react';
import { cn, Btn } from './ui/primitives';
import { MotionSegmentedPill, MOTION_EASE } from './ui/SmoothMotion';
import { fmtUSD, pnlClass } from '../lib/theme';
import { formatRiskPct } from '../utils/strategyPromotion';
import { CONFIG_CATEGORY_META } from '../utils/configDiff';
import {
  buildPromotionTimelineModel,
  formatDurationCompact,
  formatDurationDays,
  formatTimestampParts,
  formatTradesPerDay,
} from '../utils/promotionTimeline';
import {
  WHAT_IF_SLIDER_BOUNDS,
  buildTimelineRollbackPlan,
  evaluateCompulsoryCycleLock,
  evaluatePostChangeHealth,
  extractWhatIfTradeVectors,
  getDefaultWhatIfParams,
  simulateTimelineWhatIf,
} from '../utils/timelineRollback';

const PAGE_STEP = 12;

const formatSignedUSD = (val) => {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  return n > 0 ? `+${fmtUSD(n)}` : fmtUSD(n);
};

const formatPF = (val) => {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  if (n >= 99) return '∞';
  return n.toFixed(2);
};

const formatSignedDelta = (val, suffix = '', digits = 1) => {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  if (Math.abs(n) < 0.05) return `0${suffix}`;
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}${suffix}`;
};

/**
 * Lightweight, zero-dependency inline SVG sparkline comparing Actual vs. What-If equity.
 * Renders <= 10 SVG nodes with zero chart-bundle overhead.
 */
const WhatIfMiniSparkline = React.memo(({ actualCurve = [], simCurve = [] }) => {
  const geometry = useMemo(() => {
    const len = Math.max(actualCurve.length, simCurve.length);
    if (len < 2) return null;
    let minVal = 0;
    let maxVal = 0;
    for (let i = 0; i < actualCurve.length; i++) {
      if (actualCurve[i] < minVal) minVal = actualCurve[i];
      if (actualCurve[i] > maxVal) maxVal = actualCurve[i];
    }
    for (let i = 0; i < simCurve.length; i++) {
      if (simCurve[i] < minVal) minVal = simCurve[i];
      if (simCurve[i] > maxVal) maxVal = simCurve[i];
    }
    const span = Math.max(maxVal - minVal, 1);
    const padY = 5;
    const w = 240;
    const h = 52;
    const usableH = h - padY * 2;
    const toY = (v) => padY + ((maxVal - v) / span) * usableH;
    const buildPts = (arr) =>
      arr
        .map((v, idx) => {
          const x = arr.length <= 1 ? 0 : (idx / (arr.length - 1)) * w;
          return `${x.toFixed(1)},${toY(v).toFixed(1)}`;
        })
        .join(' ');
    return {
      w,
      h,
      zeroY: toY(0),
      actualPts: buildPts(actualCurve),
      simPts: buildPts(simCurve),
      simEndPositive: (simCurve[simCurve.length - 1] ?? 0) >= (actualCurve[actualCurve.length - 1] ?? 0),
    };
  }, [actualCurve, simCurve]);

  if (!geometry) return null;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[10px] text-dim">
        <span className="font-medium">Post-Change Equity Path</span>
        <div className="flex items-center gap-2.5 font-mono tabular-nums">
          <span className="inline-flex items-center gap-1">
            <span aria-hidden="true" className="w-3 h-0 border-t border-dashed border-dim/80" />
            Actual
          </span>
          <span className="inline-flex items-center gap-1 text-text">
            <span
              aria-hidden="true"
              className={cn('w-3 h-0.5 rounded-full', geometry.simEndPositive ? 'bg-green' : 'bg-amber')}
            />
            What-If
          </span>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${geometry.w} ${geometry.h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Actual versus What-If post-change equity comparison"
        className="w-full h-[52px] rounded-lg bg-background/60 border border-border/30"
      >
        <line
          x1="0"
          y1={geometry.zeroY}
          x2={geometry.w}
          y2={geometry.zeroY}
          stroke="currentColor"
          strokeOpacity="0.16"
          strokeDasharray="2 3"
          strokeWidth="1"
        />
        <polyline
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.45"
          strokeDasharray="3 3"
          strokeWidth="1.4"
          points={geometry.actualPts}
        />
        <polyline
          fill="none"
          stroke={geometry.simEndPositive ? 'rgb(34, 197, 94)' : 'rgb(245, 158, 11)'}
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={geometry.simPts}
        />
      </svg>
    </div>
  );
});
WhatIfMiniSparkline.displayName = 'WhatIfMiniSparkline';

/**
 * Lazy-mounted, self-contained What-If simulator for a single expanded timeline event.
 * Keeps slider drag state strictly local so sibling timeline rows never re-render.
 */
const TimelineWhatIfLab = React.memo(({
  event,
  trades,
  sessions,
  mode,
  canRollback = false,
  onOpenRollback = null,
}) => {
  const defaults = useMemo(() => getDefaultWhatIfParams(event), [event]);
  const [riskScale, setRiskScale] = useState(defaults.riskScale);
  const [slScale, setSlScale] = useState(defaults.slScale);
  const [tpCapR, setTpCapR] = useState(defaults.tpCapR);
  const [maxLossStreak, setMaxLossStreak] = useState(defaults.maxLossStreak);

  // Sync defaults when inspecting a different event
  useEffect(() => {
    setRiskScale(defaults.riskScale);
    setSlScale(defaults.slScale);
    setTpCapR(defaults.tpCapR);
    setMaxLossStreak(defaults.maxLossStreak);
  }, [event?.id, defaults]);

  // Extract numeric trade vectors ONCE for this epoch (O(T) one-time cost)
  const vectors = useMemo(
    () =>
      extractWhatIfTradeVectors({
        trades,
        sessions,
        strategyLabel: event?.strategyLabel,
        mode,
        tierStartMs: event?.tierStartMs || 0,
        tierEndMs: event?.tierEndMs || Date.now(),
      }),
    [trades, sessions, event?.strategyLabel, mode, event?.tierStartMs, event?.tierEndMs]
  );

  // Run pure O(T_epoch) simulation (< 0.05ms) on slider change
  const sim = useMemo(
    () =>
      simulateTimelineWhatIf({
        vectors,
        priorOutcome: event?.priorOutcome,
        tierDurationMs: event?.tierDurationMs,
        params: { riskScale, slScale, tpCapR, maxLossStreak },
      }),
    [vectors, event?.priorOutcome, event?.tierDurationMs, riskScale, slScale, tpCapR, maxLossStreak]
  );

  const isDirty =
    Math.abs(riskScale - 1) > 0.001 ||
    Math.abs(slScale - 1) > 0.001 ||
    tpCapR > 0 ||
    maxLossStreak > 0;

  const hasPriorRiskPreset = Math.abs(defaults.riskScale - 1) > 0.01;

  const applyPreset = (preset) => {
    if (preset === 'prior') {
      setRiskScale(defaults.riskScale);
      setSlScale(1.0);
      setTpCapR(0);
      setMaxLossStreak(0);
    } else if (preset === 'half') {
      setRiskScale(0.5);
      setSlScale(1.0);
      setTpCapR(0);
      setMaxLossStreak(2);
    } else if (preset === 'tight_sl') {
      setRiskScale(1.0);
      setSlScale(0.75);
      setTpCapR(2.0);
      setMaxLossStreak(0);
    } else if (preset === 'wide_sl') {
      setRiskScale(0.75);
      setSlScale(1.25);
      setTpCapR(0);
      setMaxLossStreak(0);
    } else {
      setRiskScale(1.0);
      setSlScale(1.0);
      setTpCapR(0);
      setMaxLossStreak(0);
    }
  };

  return (
    <div
      data-testid="timeline-whatif-lab"
      className="sm:col-span-2 rounded-xl border border-border/45 bg-surface/55 p-3 flex flex-col gap-3"
    >
      {/* Header + Quick Preset Buttons */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles size={13} className="text-accent shrink-0" />
          <span className="text-xs font-semibold text-text">
            What-If Post-Change Simulator
          </span>
          <span aria-hidden="true" className="text-dim/40 text-[10px]">·</span>
          <span className="text-[11px] font-mono tabular-nums text-dim whitespace-nowrap">
            {sim.tradesCount} post-change trade{sim.tradesCount === 1 ? '' : 's'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="What-If scenario presets">
          {hasPriorRiskPreset && (
            <button
              type="button"
              data-testid="whatif-preset-prior"
              onClick={() => applyPreset('prior')}
              className="min-h-[34px] sm:min-h-[24px] px-2.5 sm:px-2 rounded-lg sm:rounded-md text-[10.5px] sm:text-[10px] font-semibold border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 transition-colors cursor-pointer whitespace-nowrap"
            >
              Prior Size ({defaults.riskScale}×)
            </button>
          )}
          <button
            type="button"
            data-testid="whatif-preset-half"
            onClick={() => applyPreset('half')}
            className="min-h-[34px] sm:min-h-[24px] px-2.5 sm:px-2 rounded-lg sm:rounded-md text-[10.5px] sm:text-[10px] font-semibold border border-border/60 bg-background/60 text-dim hover:text-text transition-colors cursor-pointer whitespace-nowrap"
          >
            Defensive 0.5×
          </button>
          <button
            type="button"
            data-testid="whatif-preset-tight-sl"
            onClick={() => applyPreset('tight_sl')}
            className="min-h-[34px] sm:min-h-[24px] px-2.5 sm:px-2 rounded-lg sm:rounded-md text-[10.5px] sm:text-[10px] font-semibold border border-border/60 bg-background/60 text-dim hover:text-text transition-colors cursor-pointer whitespace-nowrap"
          >
            0.75× SL · 2R Cap
          </button>
          <button
            type="button"
            data-testid="whatif-preset-wide-sl"
            onClick={() => applyPreset('wide_sl')}
            className="min-h-[34px] sm:min-h-[24px] px-2.5 sm:px-2 rounded-lg sm:rounded-md text-[10.5px] sm:text-[10px] font-semibold border border-border/60 bg-background/60 text-dim hover:text-text transition-colors cursor-pointer whitespace-nowrap"
          >
            1.25× Wide SL
          </button>
          {isDirty && (
            <button
              type="button"
              data-testid="whatif-preset-reset"
              onClick={() => applyPreset('reset')}
              className="min-h-[34px] sm:min-h-[24px] px-2.5 sm:px-2 rounded-lg sm:rounded-md text-[10.5px] sm:text-[10px] font-semibold text-dim hover:text-text transition-colors cursor-pointer whitespace-nowrap"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {sim.tradesCount === 0 ? (
        <div className="rounded-lg border border-border/35 bg-background/45 px-3 py-3 text-[11px] text-dim flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>
            No closed trades in this post-change epoch yet.
            {sim.priorPacePnl !== null && (
              <>
                {' '}Prior epoch ran at{' '}
                <strong className={cn('font-mono tabular-nums', pnlClass(sim.priorPacePnl))}>
                  {formatSignedUSD(event?.priorOutcome?.pnlPerDay)}/d
                </strong>
                {' '}({formatSignedUSD(sim.projected7dPnl)} / 7d pace).
              </>
            )}
          </span>
          {canRollback && typeof onOpenRollback === 'function' && (
            <button
              type="button"
              onClick={onOpenRollback}
              className="min-h-[36px] sm:min-h-[28px] px-3 rounded-lg border border-amber/40 bg-amber/12 text-amber hover:bg-amber/20 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RotateCcw size={12} />
              Roll Back Change
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Live Counterfactual Stats Strip (2x3 on mobile, 3x2 / 6-up on desktop) */}
          <div
            data-testid="timeline-whatif-stats"
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-border/35 rounded-xl border border-border/45 overflow-hidden font-mono tabular-nums"
          >
            <div className="bg-background/75 px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
              <span className="font-sans text-[10px] text-dim truncate">What-If P&amp;L</span>
              <span className={cn('text-xs sm:text-[13px] font-bold truncate', pnlClass(sim.simNetPnl))}>
                {formatSignedUSD(sim.simNetPnl)}
              </span>
              <span className={cn('text-[10px] font-semibold truncate', sim.deltaPnl >= 0 ? 'text-green' : 'text-red')}>
                {sim.deltaPnl >= 0 ? '+' : ''}{fmtUSD(sim.deltaPnl)} vs act
              </span>
            </div>

            <div className="bg-background/75 px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
              <span className="font-sans text-[10px] text-dim truncate">Win Rate</span>
              <span className="text-xs sm:text-[13px] font-bold text-text truncate">
                {sim.simWinRate !== null ? `${sim.simWinRate.toFixed(0)}%` : '—'}
              </span>
              <span className={cn('text-[10px] truncate', (sim.deltaWinRate || 0) >= 0 ? 'text-green' : 'text-amber')}>
                {sim.deltaWinRate !== null ? `${sim.deltaWinRate >= 0 ? '+' : ''}${sim.deltaWinRate.toFixed(0)}% vs ${sim.actualWinRate?.toFixed(0)}%` : '—'}
              </span>
            </div>

            <div className="bg-background/75 px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
              <span className="font-sans text-[10px] text-dim truncate">PF · Avg R</span>
              <span className="text-xs sm:text-[13px] font-bold text-text truncate">
                {formatPF(sim.simPf)} · {sim.simAvgR >= 0 ? '+' : ''}{sim.simAvgR?.toFixed(2)}R
              </span>
              <span className="text-[10px] text-dim truncate">
                Act {formatPF(sim.actualPf)} · {sim.actualAvgR >= 0 ? '+' : ''}{sim.actualAvgR?.toFixed(2)}R
              </span>
            </div>

            <div className="bg-background/75 px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
              <span className="font-sans text-[10px] text-dim truncate">Max Drawdown</span>
              <span className="text-xs sm:text-[13px] font-bold text-text truncate">
                {fmtUSD(-sim.simMaxDd)}
              </span>
              <span className={cn('text-[10px] truncate', sim.drawdownSaved >= 0 ? 'text-green' : 'text-amber')}>
                {sim.drawdownSaved >= 0 ? `Saved ${fmtUSD(sim.drawdownSaved)}` : `+${fmtUSD(Math.abs(sim.drawdownSaved))} DD`}
              </span>
            </div>

            <div className="bg-background/75 px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
              <span className="font-sans text-[10px] text-dim truncate">7D Run-Rate</span>
              <span className={cn('text-xs sm:text-[13px] font-bold truncate', pnlClass(sim.projected7dPnl))}>
                {formatSignedUSD(sim.projected7dPnl)}
              </span>
              <span className="text-[10px] text-dim truncate">
                {formatSignedUSD(sim.simPnlPerDay)}/day
              </span>
            </div>

            <div className="bg-background/75 px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
              <span className="font-sans text-[10px] text-dim truncate">If Prior Pace</span>
              <span className={cn('text-xs sm:text-[13px] font-bold truncate', sim.priorPacePnl !== null ? pnlClass(sim.priorPacePnl) : 'text-dim')}>
                {sim.priorPacePnl !== null ? formatSignedUSD(sim.priorPacePnl) : '—'}
              </span>
              <span className={cn('text-[10px] truncate', sim.priorPaceDelta !== null ? (sim.priorPaceDelta >= 0 ? 'text-green' : 'text-amber') : 'text-dim')}>
                {sim.priorPaceDelta !== null
                  ? (sim.priorPaceDelta >= 0 ? `Ahead +${fmtUSD(sim.priorPaceDelta)}` : `Behind ${fmtUSD(sim.priorPaceDelta)}`)
                  : 'No prior baseline'}
              </span>
            </div>
          </div>

          {/* Interactive Sliders (2x2 on sm+, clean touch-friendly stacked rows on mobile) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Slider 1: Risk / Trade Scale */}
            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-text">Risk / Trade Scale</span>
                <span className="font-mono tabular-nums font-bold text-accent">{riskScale.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                data-testid="whatif-slider-risk"
                aria-label="What-If risk per trade multiplier"
                min={WHAT_IF_SLIDER_BOUNDS.riskScale.min}
                max={WHAT_IF_SLIDER_BOUNDS.riskScale.max}
                step={WHAT_IF_SLIDER_BOUNDS.riskScale.step}
                value={riskScale}
                onChange={(e) => setRiskScale(Number(e.target.value))}
                className="w-full h-7 sm:h-5 accent-accent cursor-pointer touch-pan-x"
              />
              <div className="flex justify-between text-[9.5px] font-mono text-dim/80">
                <span>0.25×</span>
                <span>1.0× actual</span>
                <span>2.5×</span>
              </div>
            </label>

            {/* Slider 2: Stop-Loss Width */}
            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-text">Stop-Loss Width</span>
                <span className="font-mono tabular-nums font-bold text-cyan-300">
                  {slScale.toFixed(2)}×
                  {sim.savedStops > 0 ? ` · ${sim.savedStops} saved` : sim.earlyStops > 0 ? ` · ${sim.earlyStops} cut` : ''}
                </span>
              </div>
              <input
                type="range"
                data-testid="whatif-slider-sl"
                aria-label="What-If stop-loss width multiplier"
                min={WHAT_IF_SLIDER_BOUNDS.slScale.min}
                max={WHAT_IF_SLIDER_BOUNDS.slScale.max}
                step={WHAT_IF_SLIDER_BOUNDS.slScale.step}
                value={slScale}
                onChange={(e) => setSlScale(Number(e.target.value))}
                className="w-full h-7 sm:h-5 accent-cyan-400 cursor-pointer touch-pan-x"
              />
              <div className="flex justify-between text-[9.5px] font-mono text-dim/80">
                <span>0.5× tighter</span>
                <span>1.0× actual</span>
                <span>2.0× wider</span>
              </div>
            </label>

            {/* Slider 3: Take-Profit Cap R */}
            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-text">Take-Profit Cap (R)</span>
                <span className="font-mono tabular-nums font-bold text-green">
                  {tpCapR > 0 ? `${tpCapR.toFixed(2)}R` : 'Uncapped'}
                  {sim.cappedWinners > 0 ? ` · ${sim.cappedWinners} locked` : ''}
                </span>
              </div>
              <input
                type="range"
                data-testid="whatif-slider-tp"
                aria-label="What-If take-profit R multiple cap"
                min={WHAT_IF_SLIDER_BOUNDS.tpCapR.min}
                max={WHAT_IF_SLIDER_BOUNDS.tpCapR.max}
                step={WHAT_IF_SLIDER_BOUNDS.tpCapR.step}
                value={tpCapR}
                onChange={(e) => setTpCapR(Number(e.target.value))}
                className="w-full h-7 sm:h-5 accent-green cursor-pointer touch-pan-x"
              />
              <div className="flex justify-between text-[9.5px] font-mono text-dim/80">
                <span>Off</span>
                <span>2.5R</span>
                <span>5.0R</span>
              </div>
            </label>

            {/* Slider 4: Loss-Streak Cooldown Guard */}
            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-text">Loss-Streak Half-Size Guard</span>
                <span className="font-mono tabular-nums font-bold text-amber">
                  {maxLossStreak > 0 ? `After ${maxLossStreak}L` : 'Off'}
                  {sim.cooledTrades > 0 ? ` · ${sim.cooledTrades}t cooled` : ''}
                </span>
              </div>
              <input
                type="range"
                data-testid="whatif-slider-streak"
                aria-label="What-If consecutive loss streak guard"
                min={WHAT_IF_SLIDER_BOUNDS.maxLossStreak.min}
                max={WHAT_IF_SLIDER_BOUNDS.maxLossStreak.max}
                step={WHAT_IF_SLIDER_BOUNDS.maxLossStreak.step}
                value={maxLossStreak}
                onChange={(e) => setMaxLossStreak(Number(e.target.value))}
                className="w-full h-7 sm:h-5 accent-amber cursor-pointer touch-pan-x"
              />
              <div className="flex justify-between text-[9.5px] font-mono text-dim/80">
                <span>Off</span>
                <span>3 losses</span>
                <span>6 losses</span>
              </div>
            </label>
          </div>

          {/* Lightweight SVG Equity Comparison */}
          <WhatIfMiniSparkline actualCurve={sim.actualCurve} simCurve={sim.simCurve} />
        </>
      )}
    </div>
  );
});
TimelineWhatIfLab.displayName = 'TimelineWhatIfLab';

export const PromotionTimelinePanel = ({
  events = [],
  trades = [],
  sessions = [],
  mode = 'paper',
  loading = false,
  compact = false,
  activeConfig = {},
  presets = [],
  cycleStatusByStrategy = null,
  waitFullCycle = false,
  strictWaitFullCycle = false,
  reviewWindowDays = 7,
  onRollbackEvent = null,
  onSwitchToReview = null,
  selectedEventId = null,
  onSelectEvent = null,
  onJumpToChart = null,
}) => {
  const [actionFilter, setActionFilter] = useState('all'); // 'all' | 'promote' | 'demote' | 'config_change'
  const [strategyFilter, setStrategyFilter] = useState('all');
  const [expandedId, setExpandedId] = useState(selectedEventId || null);
  const [whatIfOpenId, setWhatIfOpenId] = useState(null);
  const [hoveredSegId, setHoveredSegId] = useState(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);

  // Rollback modal state (lazy-computed only when opened)
  const [rollbackEvent, setRollbackEvent] = useState(null);
  const [rollbackScope, setRollbackScope] = useState('revert_single'); // 'revert_single' | 'rollback_to_point'
  const [selectedRollbackFields, setSelectedRollbackFields] = useState(null);
  const [rollbackUpdateActive, setRollbackUpdateActive] = useState(true);
  const [rollbackSavePreset, setRollbackSavePreset] = useState(true);
  const [emergencyOverrideOpt, setEmergencyOverrideOpt] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);

  const normalizedMode = String(mode || 'paper').toLowerCase();

  // Compute unified evolution model in a single memoized pass (zero work on unrelated ticker/WS renders)
  const model = useMemo(
    () =>
      buildPromotionTimelineModel({
        events,
        trades,
        sessions,
        mode: normalizedMode,
        actionFilter,
        strategyFilter,
      }),
    [events, trades, sessions, normalizedMode, actionFilter, strategyFilter]
  );

  // Also keep full unfiltered mode events for point-in-time rollback composition
  const allModeEvents = useMemo(
    () =>
      actionFilter === 'all' && strategyFilter === 'all'
        ? model.events
        : buildPromotionTimelineModel({
            events,
            trades: [],
            sessions: [],
            mode: normalizedMode,
            actionFilter: 'all',
            strategyFilter: 'all',
          }).events,
    [actionFilter, strategyFilter, model.events, events, normalizedMode]
  );

  // Reset invalid filters cleanly when switching modes
  useEffect(() => {
    if (
      strategyFilter !== 'all' &&
      !model.strategyOptions.some((opt) => opt.key === strategyFilter)
    ) {
      setStrategyFilter('all');
    }
  }, [strategyFilter, model.strategyOptions]);

  useEffect(() => {
    setVisibleCount(PAGE_STEP);
  }, [normalizedMode, actionFilter, strategyFilter]);

  // Sync external selection from Overall PnL Chart markers into expanded timeline row
  useEffect(() => {
    if (!selectedEventId) return;
    setExpandedId(selectedEventId);
    const idx = model.events.findIndex((e) => e.id === selectedEventId);
    if (idx === -1 && (actionFilter !== 'all' || strategyFilter !== 'all')) {
      setActionFilter('all');
      setStrategyFilter('all');
    } else if (idx >= visibleCount) {
      setVisibleCount(idx + PAGE_STEP);
    }
  }, [selectedEventId, model.events, actionFilter, strategyFilter, visibleCount]);

  // Reset modal options when opening rollback dialog for a specific event
  useEffect(() => {
    if (!rollbackEvent) return;
    if (rollbackEvent._preferredScope) {
      setRollbackScope(rollbackEvent._preferredScope);
    } else {
      setRollbackScope('revert_single');
    }
    setSelectedRollbackFields(null);
    setRollbackUpdateActive(true);
    setRollbackSavePreset(true);
    setEmergencyOverrideOpt(false);
  }, [rollbackEvent?.id, rollbackEvent?._preferredScope]);

  // Compute live rollback plan ONLY while the rollback confirmation modal is open
  const activeRollbackPlan = useMemo(() => {
    if (!rollbackEvent) return null;
    return buildTimelineRollbackPlan({
      event: rollbackEvent,
      allStrategyEvents: allModeEvents,
      scope: rollbackScope,
      activeConfig,
      presets,
      selectedFields: selectedRollbackFields,
    });
  }, [rollbackEvent, allModeEvents, rollbackScope, activeConfig, presets, selectedRollbackFields]);

  const rollbackLockInfo = useMemo(() => {
    if (!rollbackEvent) return { locked: false, isMidCycle: false, remainingMs: 0, unlocksAtMs: null };
    const stratCycle = cycleStatusByStrategy?.get?.(rollbackEvent.strategyLabel) || null;
    return evaluateCompulsoryCycleLock({
      waitFullCycle,
      strictWaitFullCycle,
      cycleStatus: stratCycle,
    });
  }, [rollbackEvent, cycleStatusByStrategy, waitFullCycle, strictWaitFullCycle]);

  const rollbackHealth = useMemo(
    () => (rollbackEvent ? evaluatePostChangeHealth(rollbackEvent) : null),
    [rollbackEvent]
  );

  const handleToggleEvent = (eventId) => {
    setExpandedId((prev) => {
      const next = prev === eventId ? null : eventId;
      if (typeof onSelectEvent === 'function') {
        onSelectEvent(next);
      }
      return next;
    });
  };

  const handleConfirmRollback = async () => {
    if (!rollbackEvent || !activeRollbackPlan?.canRollback || !onRollbackEvent || rollingBack) return;
    const isEmergencyEligible = Boolean(rollbackHealth?.recommendRollback);
    const isBlockedByLock = Boolean(rollbackLockInfo.locked && !(isEmergencyEligible && emergencyOverrideOpt));
    if (isBlockedByLock) return;

    const effectiveUpdateActive = Boolean(rollbackUpdateActive && activeRollbackPlan.target?.isActive && activeRollbackPlan.activePatch);
    const effectiveSavePreset = Boolean(rollbackSavePreset && activeRollbackPlan.presetResult);
    if (!effectiveUpdateActive && !effectiveSavePreset) return;

    setRollingBack(true);
    try {
      const ok = await onRollbackEvent(activeRollbackPlan, {
        event: rollbackEvent,
        scope: rollbackScope,
        updateActive: effectiveUpdateActive,
        savePreset: effectiveSavePreset,
        emergencyOverride: Boolean(rollbackLockInfo.locked && emergencyOverrideOpt),
      });
      if (ok !== false) {
        setRollbackEvent(null);
      }
    } finally {
      setRollingBack(false);
    }
  };

  const { summary, activeStrategyTimeline } = model;
  const visibleEvents = useMemo(
    () => model.events.slice(0, visibleCount),
    [model.events, visibleCount]
  );
  const remainingCount = Math.max(0, model.events.length - visibleEvents.length);

  // Focused segment for the pre-reserved inspection line below the dwell bar (zero CLS)
  const inspectedSegment = useMemo(() => {
    if (!activeStrategyTimeline?.segments?.length) return null;
    if (hoveredSegId) {
      return activeStrategyTimeline.segments.find((s) => s.id === hoveredSegId) || null;
    }
    if (expandedId) {
      return activeStrategyTimeline.segments.find((s) => s.eventId === expandedId) || null;
    }
    return activeStrategyTimeline.segments[activeStrategyTimeline.segments.length - 1] || null;
  }, [activeStrategyTimeline, hoveredSegId, expandedId]);

  // Loading Skeleton (geometry-matched, zero CLS)
  if (loading && model.allEventsCount === 0) {
    return (
      <div
        data-testid="promotion-timeline-loading"
        className="flex flex-col gap-2.5 animate-pulse"
        aria-busy="true"
        aria-label="Loading strategy evolution timeline"
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-[52px] rounded-xl border border-border/35 bg-surface/40"
            />
          ))}
        </div>
        <div className="h-[68px] rounded-xl border border-border/35 bg-surface/35" />
        <div className="h-[68px] rounded-xl border border-border/35 bg-surface/35" />
      </div>
    );
  }

  // Empty State (clear explanation + direct action)
  if (model.allEventsCount === 0) {
    return (
      <div
        data-testid="promotion-timeline-empty"
        className="rounded-xl border border-border/45 bg-surface/35 px-4 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <History size={16} className="text-dim shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-text">
              No promotions, demotions, or config changes recorded yet
            </div>
            <p className="text-[11px] text-dim mt-0.5 leading-relaxed">
              Every 2× promotion, 0.5× demotion, and strategy parameter update logs its timestamp, exact diff, dwell duration, What-If simulation, and one-click rollback automatically.
            </p>
          </div>
        </div>
        {typeof onSwitchToReview === 'function' && (
          <button
            type="button"
            onClick={onSwitchToReview}
            className="min-h-[38px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            Open 7D Review
          </button>
        )}
      </div>
    );
  }

  const filterEmptyLabel =
    actionFilter === 'promote'
      ? 'promotions'
      : actionFilter === 'demote'
        ? 'demotions'
        : actionFilter === 'config_change'
          ? 'config edits'
          : 'events';

  const renderRollbackModal = () => {
    if (!rollbackEvent || !activeRollbackPlan) return null;
    const isEmergencyEligible = Boolean(rollbackHealth?.recommendRollback);
    const isBlockedByLock = Boolean(rollbackLockInfo.locked && !(isEmergencyEligible && emergencyOverrideOpt));
    const effectiveUpdateActive = Boolean(rollbackUpdateActive && activeRollbackPlan.target?.isActive && activeRollbackPlan.activePatch);
    const effectiveSavePreset = Boolean(rollbackSavePreset && activeRollbackPlan.presetResult);
    const nothingToApply = !activeRollbackPlan.canRollback || (!effectiveUpdateActive && !effectiveSavePreset);

    const activeFieldSet = new Set(activeRollbackPlan.activeItems.map((item) => item.field));
    const toggleField = (field) => {
      const next = new Set(activeFieldSet);
      if (next.has(field)) next.delete(field);
      else next.add(field);
      setSelectedRollbackFields(Array.from(next));
    };

    const unlockParts = rollbackLockInfo.unlocksAtMs
      ? formatTimestampParts(rollbackLockInfo.unlocksAtMs)
      : null;

    return (
      <Dialog.Root
        open={Boolean(rollbackEvent)}
        onOpenChange={(open) => {
          if (!open && !rollingBack) setRollbackEvent(null);
        }}
      >
        <AnimatePresence>
          {rollbackEvent && (
            <Dialog.Portal forceMount>
              <Dialog.Overlay asChild>
                <motion.div
                  data-vaul-no-drag
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className={cn(
                    'fixed inset-0 z-10120 bg-black/80 w-full h-full pointer-events-auto',
                    rollingBack ? 'cursor-wait' : 'cursor-pointer'
                  )}
                />
              </Dialog.Overlay>
              <Dialog.Content
                data-vaul-no-drag
                className="fixed bottom-0 top-auto left-0 right-0 translate-x-0 translate-y-0 z-10130 pointer-events-auto outline-none w-full max-h-[88vh] md:fixed md:top-1/2 md:left-1/2 md:-translate-x-1/2 md:-translate-y-1/2 md:w-[calc(100%-2rem)] md:max-w-lg"
              >
                <motion.div
                  role="dialog"
                  data-testid="timeline-rollback-modal"
                  initial={{ opacity: 0, scale: 0.97, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98, y: 4 }}
                  transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
                  className="bg-surface border border-border rounded-t-3xl rounded-b-none md:rounded-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-5 shadow-2xl overflow-y-auto max-h-[90vh] md:max-h-[88vh] flex flex-col gap-3.5"
                >
                  {/* Mobile Drag Handle */}
                  <div aria-hidden="true" className="w-10 h-1 rounded-full bg-border/80 mx-auto -mt-1 mb-0.5 md:hidden shrink-0" />

                  {/* Header */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Dialog.Title className="text-sm sm:text-base font-bold tracking-tight text-text leading-snug break-words">
                        Roll Back &ldquo;{rollbackEvent.strategyLabel}&rdquo;
                      </Dialog.Title>
                      <Dialog.Description className="text-[11px] text-dim mt-0.5 leading-snug">
                        {rollbackScope === 'restore_after_step' && activeRollbackPlan.laterEventsCount > 0
                          ? `Restore parameters to the exact state AT Step #${rollbackEvent.stepIndex} (${rollbackEvent.timestampParts.fullDateTimeLabel}), undoing ${activeRollbackPlan.laterEventsCount} newer change${activeRollbackPlan.laterEventsCount === 1 ? '' : 's'}.`
                          : rollbackScope === 'rollback_to_point' && activeRollbackPlan.laterEventsCount > 0
                            ? `Restore parameters to BEFORE Step #${rollbackEvent.stepIndex} (${rollbackEvent.timestampParts.fullDateTimeLabel}), undoing ${activeRollbackPlan.laterEventsCount + 1} cumulative changes.`
                            : `Revert Step #${rollbackEvent.stepIndex} (${rollbackEvent.timestampParts.fullDateTimeLabel}). A rollback record will be logged on the timeline.`}
                      </Dialog.Description>
                    </div>
                    <Dialog.Close asChild disabled={rollingBack}>
                      <button
                        type="button"
                        disabled={rollingBack}
                        aria-label="Close rollback dialog"
                        className="min-w-[40px] min-h-[40px] sm:min-w-[34px] sm:min-h-[34px] flex items-center justify-center rounded-lg text-dim hover:text-text hover:bg-white/5 transition-colors cursor-pointer shrink-0"
                      >
                        <X size={16} />
                      </button>
                    </Dialog.Close>
                  </div>

                  {/* Post-change Performance Verdict */}
                  {rollbackHealth && (
                    <div
                      className={cn(
                        'rounded-xl border px-3 py-2 text-[11px] flex items-start gap-2',
                        rollbackHealth.recommendRollback
                          ? 'border-amber/40 bg-amber/10 text-amber'
                          : 'border-border/55 bg-background/55 text-dim'
                      )}
                    >
                      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <span className="font-semibold text-text">{rollbackHealth.label}:</span>{' '}
                        <span>{rollbackHealth.detail}</span>
                      </div>
                    </div>
                  )}

                  {/* Compulsory Review-Cycle Lock Banner */}
                  {rollbackLockInfo.locked && (
                    <div
                      data-testid="rollback-compulsory-lock-banner"
                      className="rounded-xl border border-amber/45 bg-amber/[0.08] p-3 flex flex-col gap-2 text-[11px]"
                    >
                      <div className="flex items-start gap-2">
                        <Lock size={14} className="text-amber shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="font-semibold text-amber">
                            Compulsory {reviewWindowDays}D review wait active · {formatDurationCompact(rollbackLockInfo.remainingMs)} remaining
                          </div>
                          <div className="text-dim mt-0.5">
                            Unlocks {unlockParts?.fullDateTimeLabel || 'when review cycle finishes'}.
                            {isEmergencyEligible
                              ? ' Because post-change performance is underperforming, you may explicitly confirm an emergency rollback below.'
                              : ' Disable Compulsory Lock in Review Controls to force an early rollback.'}
                          </div>
                        </div>
                      </div>
                      {isEmergencyEligible && (
                        <label className="inline-flex items-center gap-2 pt-1.5 border-t border-amber/25 text-text font-medium cursor-pointer select-none">
                          <input
                            type="checkbox"
                            data-testid="rollback-emergency-override-checkbox"
                            checked={emergencyOverrideOpt}
                            onChange={(e) => setEmergencyOverrideOpt(e.target.checked)}
                            className="w-4 h-4 rounded border-amber/60 accent-amber cursor-pointer shrink-0"
                          />
                          <span>Emergency rollback override (post-change underperforming)</span>
                        </label>
                      )}
                    </div>
                  )}

                  {/* Rollback Scope Selector (when newer changes happened after this step) */}
                  {activeRollbackPlan.laterEventsCount > 0 && (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[10.5px] font-semibold text-dim">Choose Exact Timeline Target</span>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5" role="group" aria-label="Rollback scope">
                        <button
                          type="button"
                          data-testid="rollback-scope-after-step"
                          onClick={() => {
                            setRollbackScope('restore_after_step');
                            setSelectedRollbackFields(null);
                          }}
                          className={cn(
                            'min-h-[42px] sm:min-h-[36px] px-2.5 py-2 rounded-xl border text-left transition-colors cursor-pointer',
                            rollbackScope === 'restore_after_step'
                              ? 'border-green/55 bg-green/12 text-text'
                              : 'border-border/55 bg-background/50 text-dim hover:text-text'
                          )}
                        >
                          <div className="text-xs font-semibold">State AT Step #{rollbackEvent.stepIndex}</div>
                          <div className="text-[10px] text-dim mt-0.5">Keep #{rollbackEvent.stepIndex}, undo {activeRollbackPlan.laterEventsCount} newer</div>
                        </button>
                        <button
                          type="button"
                          data-testid="rollback-scope-point"
                          onClick={() => {
                            setRollbackScope('rollback_to_point');
                            setSelectedRollbackFields(null);
                          }}
                          className={cn(
                            'min-h-[42px] sm:min-h-[36px] px-2.5 py-2 rounded-xl border text-left transition-colors cursor-pointer',
                            rollbackScope === 'rollback_to_point'
                              ? 'border-amber/50 bg-amber/12 text-text'
                              : 'border-border/55 bg-background/50 text-dim hover:text-text'
                          )}
                        >
                          <div className="text-xs font-semibold">State BEFORE Step #{rollbackEvent.stepIndex}</div>
                          <div className="text-[10px] text-dim mt-0.5">Undo {activeRollbackPlan.laterEventsCount + 1} cumulative</div>
                        </button>
                        <button
                          type="button"
                          data-testid="rollback-scope-single"
                          onClick={() => {
                            setRollbackScope('revert_single');
                            setSelectedRollbackFields(null);
                          }}
                          className={cn(
                            'min-h-[42px] sm:min-h-[36px] px-2.5 py-2 rounded-xl border text-left transition-colors cursor-pointer',
                            rollbackScope === 'revert_single'
                              ? 'border-accent/50 bg-accent/12 text-text'
                              : 'border-border/55 bg-background/50 text-dim hover:text-text'
                          )}
                        >
                          <div className="text-xs font-semibold">Undo Step #{rollbackEvent.stepIndex} only</div>
                          <div className="text-[10px] text-dim mt-0.5">Keep {activeRollbackPlan.laterEventsCount} newer change{activeRollbackPlan.laterEventsCount === 1 ? '' : 's'}</div>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Selectable Field-Level Rollback Diff */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-[10.5px] text-dim">
                      <span className="font-semibold">Parameters to Restore</span>
                      <span className="font-mono tabular-nums">
                        {activeRollbackPlan.activeItems.length}/{activeRollbackPlan.reversibleItems.length} selected
                      </span>
                    </div>
                    {activeRollbackPlan.reversibleItems.length > 0 ? (
                      <div className="rounded-xl border border-border/50 bg-background/50 divide-y divide-border/30 overflow-hidden">
                        {activeRollbackPlan.reversibleItems.map((item) => {
                          const checked = activeFieldSet.has(item.field);
                          return (
                            <label
                              key={item.field}
                              className="px-3 py-2.5 sm:py-2 flex items-center justify-between gap-2 text-xs cursor-pointer select-none hover:bg-white/[0.02]"
                            >
                              <span className="inline-flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleField(item.field)}
                                  className="w-4 h-4 rounded border-border accent-accent cursor-pointer shrink-0"
                                />
                                <span className={cn('font-medium truncate', checked ? 'text-text' : 'text-dim')}>
                                  {item.label}
                                </span>
                              </span>
                              <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[11px] shrink-0">
                                <span className="text-dim max-w-[78px] truncate">{item.fromDisplay}</span>
                                <ArrowRight size={10} className="text-amber shrink-0" />
                                <span className="text-text font-semibold max-w-[90px] truncate">{item.restoreDisplay}</span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="rounded-xl border border-border/45 bg-background/45 p-3 text-xs text-dim">
                        No automatically reversible parameter fields were captured on this timeline entry.
                      </div>
                    )}

                    {activeRollbackPlan.manualItems.length > 0 && (
                      <div className="rounded-xl border border-border/40 bg-background/35 px-3 py-2 text-[10.5px] text-dim">
                        <span className="font-semibold text-text/85">Manual-only fields:</span>{' '}
                        {activeRollbackPlan.manualItems.map((m) => `${m.label} (${m.parsed?.reason || 'edit manually'})`).join(' · ')}
                      </div>
                    )}
                  </div>

                  {/* Apply Targets */}
                  <div className="flex flex-col gap-1.5">
                    {activeRollbackPlan.target?.isActive && (
                      <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-border/60 bg-background/45 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rollbackUpdateActive}
                          onChange={(e) => setRollbackUpdateActive(e.target.checked)}
                          className="mt-0.5 w-4 h-4 rounded border-border accent-accent cursor-pointer shrink-0"
                        />
                        <div className="flex flex-col min-w-0">
                          <span className="text-xs font-semibold text-text">
                            Apply to active {activeRollbackPlan.appliedAs === 'variant' ? 'strategy variant' : 'base strategy'}
                          </span>
                          <span className="text-[11px] text-dim">
                            Updates live config immediately on confirmation
                          </span>
                        </div>
                      </label>
                    )}

                    {activeRollbackPlan.presetResult && (
                      <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-border/60 bg-background/45 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rollbackSavePreset}
                          onChange={(e) => setRollbackSavePreset(e.target.checked)}
                          className="mt-0.5 w-4 h-4 rounded border-border accent-accent cursor-pointer shrink-0"
                        />
                        <div className="flex flex-col min-w-0">
                          <span className="text-xs font-semibold text-text">
                            {activeRollbackPlan.presetResult.isExistingPreset
                              ? `Update preset "${activeRollbackPlan.presetResult.name}"`
                              : `Save restored config as preset "${activeRollbackPlan.presetResult.name}"`}
                          </span>
                          <span className="text-[11px] text-dim">
                            Keeps Presets Library synced with rolled-back parameters
                          </span>
                        </div>
                      </label>
                    )}
                  </div>

                  {/* Footer Actions */}
                  <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
                    <Dialog.Close asChild disabled={rollingBack}>
                      <Btn
                        type="button"
                        variant="ghost"
                        disabled={rollingBack}
                        className="flex-1 min-h-[44px] sm:min-h-[36px] text-xs"
                      >
                        Cancel
                      </Btn>
                    </Dialog.Close>
                    <Btn
                      type="button"
                      variant="primary"
                      data-testid="confirm-timeline-rollback-btn"
                      loading={rollingBack}
                      disabled={rollingBack || nothingToApply || isBlockedByLock}
                      onClick={handleConfirmRollback}
                      className="flex-1 min-h-[44px] sm:min-h-[36px] text-xs font-semibold bg-amber text-black hover:bg-amber/90"
                    >
                      {isBlockedByLock ? <Lock size={13} /> : <Check size={14} />}
                      <span>
                        {isBlockedByLock
                          ? `Locked · ${formatDurationCompact(rollbackLockInfo.remainingMs)} left`
                          : `Roll Back (${activeRollbackPlan.activeItems.length} field${activeRollbackPlan.activeItems.length === 1 ? '' : 's'})`}
                      </span>
                    </Btn>
                  </div>
                </motion.div>
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>
    );
  };

  return (
    <div
      data-testid="promotion-timeline-panel"
      className="flex flex-col gap-2.5 min-w-0"
    >
      {/* 1. Single-Elevation 4-Metric Summary Strip (clean 2x2 on mobile, 4x1 on desktop) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border/35 rounded-xl border border-border/45 overflow-hidden">
        <div className="bg-surface/90 px-3 py-2.5 sm:py-2 min-w-0 flex flex-col justify-between gap-0.5">
          <span className="text-[10.5px] sm:text-[10px] font-medium text-dim truncate">Strategy Changes</span>
          <div className="flex items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums flex-wrap">
            <span className="text-sm font-bold text-text">{summary.totalChanges}</span>
            <span className="text-[11px] text-green font-semibold">{summary.promotionsCount}↑</span>
            <span aria-hidden="true" className="text-dim/40 text-[10px]">·</span>
            <span className="text-[11px] text-amber font-semibold">{summary.demotionsCount}↓</span>
            {summary.configChangesCount > 0 && (
              <>
                <span aria-hidden="true" className="text-dim/40 text-[10px]">·</span>
                <span className="text-[11px] text-accent font-semibold">{summary.configChangesCount} cfg</span>
              </>
            )}
          </div>
        </div>

        <div className="bg-surface/90 px-3 py-2.5 sm:py-2 min-w-0 flex flex-col justify-between gap-0.5">
          <span className="text-[10.5px] sm:text-[10px] font-medium text-dim truncate">Current Epoch</span>
          <div className="flex items-baseline gap-1.5 font-mono tabular-nums min-w-0">
            <span className="text-sm font-bold text-text whitespace-nowrap">
              {summary.activeTierDurationLabel || '—'}
            </span>
            {summary.lastChangeAgeLabel && (
              <span className="text-[10.5px] text-dim truncate">
                {summary.activeTierStrategy}
              </span>
            )}
          </div>
        </div>

        <div className="bg-surface/90 px-3 py-2.5 sm:py-2 min-w-0 flex flex-col justify-between gap-0.5">
          <span className="text-[10.5px] sm:text-[10px] font-medium text-dim truncate">Avg Cadence · Max</span>
          <div className="flex items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums flex-wrap min-w-0">
            <span className="text-sm font-bold text-text whitespace-nowrap">
              {summary.avgCadenceLabel || 'First step'}
            </span>
            {summary.longestTierLabel && (
              <>
                <span aria-hidden="true" className="text-dim/40 text-[10px]">·</span>
                <span className="text-[10.5px] text-dim whitespace-nowrap">
                  max {summary.longestTierLabel}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="bg-surface/90 px-3 py-2.5 sm:py-2 min-w-0 flex flex-col justify-between gap-0.5">
          <span className="text-[10.5px] sm:text-[10px] font-medium text-dim truncate">Post-Change Realized</span>
          <div className="flex items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums flex-wrap min-w-0">
            <span
              className={cn(
                'text-sm font-bold whitespace-nowrap',
                summary.totalPostChangeTrades > 0 ? pnlClass(summary.totalPostChangePnl) : 'text-dim'
              )}
            >
              {summary.totalPostChangeTrades > 0
                ? formatSignedUSD(summary.totalPostChangePnl)
                : 'No trades yet'}
            </span>
            {summary.totalPostChangeTrades > 0 && (
              <span className="text-[10.5px] text-dim whitespace-nowrap">
                {summary.postChangeWinRate !== null ? `${summary.postChangeWinRate.toFixed(0)}%` : '—'} · {summary.totalPostChangeTrades}t
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 2. Proportional Stage Dwell-Time Bar (Pure CSS/Flex, Interactive, Zero Chart Bundle) */}
      {activeStrategyTimeline && activeStrategyTimeline.segments.length > 0 && (
        <div
          data-testid="promotion-dwell-bar"
          className="rounded-xl border border-border/45 bg-surface/35 px-3 py-2.5 flex flex-col gap-2"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
            <div className="flex items-center gap-1.5 min-w-0">
              <Clock size={12} className="text-dim shrink-0" />
              <span className="font-semibold text-text truncate">
                {activeStrategyTimeline.strategyLabel}
              </span>
              <span aria-hidden="true" className="text-dim/40">·</span>
              <span className="font-mono tabular-nums text-dim whitespace-nowrap">
                Now {activeStrategyTimeline.currentRiskLabel}
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono tabular-nums text-[10.5px] text-dim whitespace-nowrap">
              <span>{activeStrategyTimeline.startParts.shortDateLabel}</span>
              <span aria-hidden="true" className="opacity-45">→</span>
              <span>Now</span>
              <span aria-hidden="true" className="opacity-45">·</span>
              <span className="text-text font-semibold">
                {activeStrategyTimeline.totalSpanLabel} span
              </span>
            </div>
          </div>

          {/* Horizontal proportional segments */}
          <div
            role="list"
            aria-label={`Strategy evolution dwell timeline for ${activeStrategyTimeline.strategyLabel}`}
            className="flex items-stretch gap-1 h-10 sm:h-7 w-full rounded-lg overflow-hidden bg-background/60 p-0.5 border border-border/35"
          >
            {activeStrategyTimeline.segments.map((seg) => {
              const isSelected = Boolean(seg.eventId && seg.eventId === expandedId);
              const isHovered = seg.id === hoveredSegId;
              const flexGrow = Math.max(seg.sharePct, 6);
              const colorCls =
                seg.kind === 'promote'
                  ? 'bg-green/20 hover:bg-green/30 text-green border-green/35'
                  : seg.kind === 'demote'
                    ? 'bg-amber/20 hover:bg-amber/30 text-amber border-amber/35'
                    : seg.kind === 'config_change'
                      ? 'bg-accent/20 hover:bg-accent/30 text-accent border-accent/40'
                      : 'bg-surface/80 hover:bg-surface text-dim border-border/45';

              return (
                <button
                  key={seg.id}
                  type="button"
                  role="listitem"
                  style={{ flexGrow, flexBasis: 0 }}
                  onMouseEnter={() => setHoveredSegId(seg.id)}
                  onMouseLeave={() => setHoveredSegId(null)}
                  onFocus={() => setHoveredSegId(seg.id)}
                  onBlur={() => setHoveredSegId(null)}
                  onClick={() => {
                    if (seg.eventId) {
                      handleToggleEvent(seg.eventId);
                    }
                  }}
                  title={`${seg.label} (${seg.diffSummary || seg.riskLabel}) · ${seg.durationLabel}`}
                  className={cn(
                    'min-w-[26px] sm:min-w-[20px] rounded-md border px-1.5 flex items-center justify-center gap-1 text-[10px] font-mono tabular-nums font-semibold transition-colors overflow-hidden cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                    colorCls,
                    (isSelected || isHovered) && 'ring-1 ring-inset ring-white/30'
                  )}
                >
                  <span className="truncate">{seg.riskLabel}</span>
                  {seg.sharePct >= 18 && (
                    <span className="opacity-75 hidden sm:inline shrink-0">
                      {seg.durationLabel}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Pre-reserved inspection readout (clean 2-line orientation on mobile, single line on sm+) */}
          <div className="min-h-[20px] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2 text-[11px] font-mono tabular-nums text-dim">
            {inspectedSegment ? (
              <>
                <div className="flex items-center gap-x-1.5 gap-y-0.5 min-w-0 flex-wrap">
                  <span
                    className={cn(
                      'font-sans font-semibold',
                      inspectedSegment.kind === 'promote'
                        ? 'text-green'
                        : inspectedSegment.kind === 'demote'
                          ? 'text-amber'
                          : inspectedSegment.kind === 'config_change'
                            ? 'text-accent'
                            : 'text-text'
                    )}
                  >
                    {inspectedSegment.label}
                  </span>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <span className="text-text font-semibold break-words sm:truncate sm:max-w-[240px]">
                    {inspectedSegment.diffSummary || inspectedSegment.riskLabel}
                  </span>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <span>
                    {inspectedSegment.isCurrent ? 'Active' : 'Held'} {inspectedSegment.durationLabel}
                    {inspectedSegment.durationMs >= 86400000
                      ? ` (${formatDurationDays(inspectedSegment.durationMs)})`
                      : ''}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  <span>{inspectedSegment.tradesCount}t</span>
                  {Number.isFinite(inspectedSegment.tradesPerDay) && (
                    <>
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <span>{formatTradesPerDay(inspectedSegment.tradesPerDay)}</span>
                    </>
                  )}
                  {inspectedSegment.tradesCount > 0 && (
                    <>
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <span className={cn('font-semibold', pnlClass(inspectedSegment.netPnl))}>
                        {formatSignedUSD(inspectedSegment.netPnl)}
                      </span>
                    </>
                  )}
                  {typeof onRollbackEvent === 'function' && inspectedSegment.eventId && (() => {
                    const segEvent = allModeEvents.find((e) => e.id === inspectedSegment.eventId);
                    if (!segEvent) return null;
                    const hasLater = allModeEvents.some(
                      (e) =>
                        String(e.strategyLabel || '').trim().toLowerCase() === String(segEvent.strategyLabel || '').trim().toLowerCase() &&
                        (e.timestamp || 0) > (segEvent.timestamp || 0)
                    );
                    const canRev = (segEvent.action === 'config_change' && segEvent.changes?.length > 0) ||
                      (segEvent.action !== 'config_change' && (segEvent.prevRiskPerTrade > 0 || segEvent.prevMaxTotalRisk > 0 || segEvent.pausedStrategy)) ||
                      hasLater;
                    if (!canRev) return null;
                    return (
                      <button
                        type="button"
                        data-testid="timeline-dwell-rollback-btn"
                        onClick={() => setRollbackEvent({ ...segEvent, _preferredScope: hasLater ? 'restore_after_step' : 'revert_single' })}
                        className="ml-1 px-2 py-0.5 rounded-md border border-amber/40 bg-amber/12 text-amber hover:bg-amber/22 font-sans text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw size={10} />
                        <span>{hasLater ? 'Restore this point' : 'Roll back'}</span>
                      </button>
                    );
                  })()}
                </div>
              </>
            ) : (
              <span>Tap or hover a segment to inspect epoch duration and outcome</span>
            )}
          </div>
        </div>
      )}

      {/* 3. Filter Controls Row (clean 2x2 grid + full-width select on mobile, single row on sm+) */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div
          className="grid grid-cols-2 sm:flex sm:items-center gap-1.5 sm:gap-1 w-full sm:w-auto"
          role="group"
          aria-label="Filter timeline by change type"
        >
          {[
            { id: 'all', label: `All (${summary.totalChanges})` },
            { id: 'promote', label: `Promoted (${summary.promotionsCount})` },
            { id: 'demote', label: `Demoted (${summary.demotionsCount})` },
            { id: 'config_change', label: `Config (${summary.configChangesCount})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`timeline-filter-${tab.id}`}
              onClick={() => setActionFilter(tab.id)}
              aria-pressed={actionFilter === tab.id}
              className={cn(
                'relative overflow-hidden min-h-[40px] sm:min-h-[26px] px-2.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                actionFilter === tab.id
                  ? 'border-accent/40 text-accent'
                  : 'bg-background/50 border-border/50 text-dim hover:text-text'
              )}
            >
              {actionFilter === tab.id && (
                <MotionSegmentedPill
                  layoutId="promotion-timeline-action-filter"
                  className="rounded-lg bg-accent/15 z-0"
                />
              )}
              <span className="relative z-10">{tab.label}</span>
            </button>
          ))}
        </div>

        {model.strategyOptions.length > 1 && (
          <select
            aria-label="Filter timeline by strategy"
            value={strategyFilter}
            onChange={(e) => setStrategyFilter(e.target.value)}
            className="min-h-[42px] sm:min-h-[26px] w-full sm:w-auto sm:max-w-[220px] px-2.5 sm:px-2 rounded-lg text-xs sm:text-[11px] font-medium bg-background/60 border border-border/55 text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
          >
            <option value="all">All Strategies ({model.strategyOptions.length})</option>
            {model.strategyOptions.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label} ({opt.count})
              </option>
            ))}
          </select>
        )}
      </div>

      {/* 4. Chronological Timeline Rail */}
      {visibleEvents.length === 0 ? (
        <div className="rounded-xl border border-border/40 bg-surface/30 px-3 py-4 text-center text-xs text-dim">
          No {filterEmptyLabel} match this filter.
        </div>
      ) : (
        <ol
          data-testid="promotion-timeline-list"
          className="flex flex-col rounded-xl border border-border/45 bg-surface/35 divide-y divide-border/30 overflow-hidden"
        >
          {visibleEvents.map((ev, idx) => {
            const isDemote = ev.action === 'demote';
            const isConfig = ev.action === 'config_change';
            const isOpen = expandedId === ev.id;
            const isWhatIfOpen = whatIfOpenId === ev.id;
            const isLast = idx === visibleEvents.length - 1;
            const m = ev.metrics || {};
            const post = ev.postOutcome;
            const prior = ev.priorOutcome;
            const deltas = ev.deltas || {};
            const postHealth = evaluatePostChangeHealth(ev);
            const wrDeltaStr = formatSignedDelta(deltas.winRateDelta, '%', 0);
            const rateDir = deltas.tradeRateDirection;
            const rateToneCls =
              rateDir === 'increased'
                ? 'text-cyan-300'
                : rateDir === 'reduced'
                  ? 'text-amber'
                  : 'text-dim';
            const canRollbackRow = typeof onRollbackEvent === 'function' && (
              (isConfig && ev.changes.length > 0) ||
              (!isConfig && (ev.prevRiskPerTrade > 0 || ev.prevMaxTotalRisk > 0 || ev.pausedStrategy))
            );

            return (
              <li key={ev.id} className="min-w-0">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  data-testid={`promotion-timeline-row-${idx}`}
                  onClick={() => handleToggleEvent(ev.id)}
                  className={cn(
                    'w-full text-left px-3 py-3 sm:py-2.5 flex items-start gap-2.5 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent focus-visible:outline-none',
                    isOpen ? 'bg-background/45' : 'hover:bg-background/30',
                    selectedEventId === ev.id && 'ring-1 ring-inset ring-accent/35'
                  )}
                >
                  {/* Vertical hairline rail + circular node */}
                  <div className="flex flex-col items-center shrink-0 pt-0.5 self-stretch">
                    <span
                      className={cn(
                        'w-5 h-5 rounded-full border flex items-center justify-center shrink-0',
                        isConfig
                          ? 'border-accent/45 bg-accent/15 text-accent'
                          : isDemote
                            ? 'border-amber/40 bg-amber/12 text-amber'
                            : 'border-green/40 bg-green/12 text-green'
                      )}
                    >
                      {isConfig ? (
                        <SlidersHorizontal size={10} />
                      ) : isDemote ? (
                        <TrendingDown size={11} />
                      ) : (
                        <TrendingUp size={11} />
                      )}
                    </span>
                    {!isLast && (
                      <span
                        aria-hidden="true"
                        className="w-px flex-1 min-h-[14px] bg-border/45 mt-1"
                      />
                    )}
                  </div>

                  {/* Row content (clean mobile vertical hierarchy, compact desktop rows) */}
                  <div className="min-w-0 flex-1 flex flex-col gap-1.5 sm:gap-1">
                    {/* Line 1: Strategy Name + Timestamp & Disclosure */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center sm:flex-wrap gap-x-1.5 gap-y-0.5 text-xs">
                        <span className="font-bold text-text leading-snug break-words sm:truncate sm:max-w-[240px]">
                          {ev.strategyLabel}
                        </span>
                        <span aria-hidden="true" className="text-dim/40 hidden sm:inline">·</span>
                        {isConfig ? (
                          <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap min-w-0">
                            <span className="font-semibold text-accent whitespace-nowrap">
                              Config Edit{ev.editCount > 1 ? ` (${ev.editCount} edits)` : ''}
                            </span>
                            {ev.categories.length > 0 && (
                              <>
                                <span aria-hidden="true" className="text-dim/40">·</span>
                                <span className="text-[11px] text-dim whitespace-nowrap">
                                  {ev.categories
                                    .map((c) => CONFIG_CATEGORY_META[c]?.shortLabel || c)
                                    .join(' · ')}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true" className="text-dim/40 hidden sm:inline">·</span>
                            <span className="font-mono tabular-nums text-[11px] text-text/90 break-words sm:truncate sm:max-w-[360px]">
                              {ev.diffSummary || ev.note}
                            </span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap min-w-0">
                            <span
                              className={cn(
                                'font-semibold whitespace-nowrap',
                                isDemote ? 'text-amber' : 'text-green'
                              )}
                            >
                              {isDemote ? 'Demoted 0.5×' : 'Promoted 2×'}
                            </span>
                            <span aria-hidden="true" className="text-dim/40">·</span>
                            <span className="font-mono tabular-nums text-[11px] inline-flex items-center gap-1 flex-wrap">
                              <span className="text-dim">{formatRiskPct(ev.prevRiskPerTrade)}</span>
                              <ArrowRight size={10} className={isDemote ? 'text-amber' : 'text-accent'} />
                              <span className={cn('font-semibold', isDemote ? 'text-amber' : 'text-accent')}>
                                {formatRiskPct(ev.nextRiskPerTrade)}
                              </span>
                              <span className="text-dim/75">
                                ({formatRiskPct(ev.prevMaxTotalRisk)}→{formatRiskPct(ev.nextMaxTotalRisk)} cap)
                              </span>
                            </span>
                            {ev.pausedStrategy && (
                              <>
                                <span aria-hidden="true" className="text-dim/40">·</span>
                                <span className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold text-amber whitespace-nowrap">
                                  <PauseCircle size={11} />
                                  Paused
                                </span>
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[10.5px] sm:text-[11px] text-dim pt-0.5 sm:pt-0">
                        <span className="text-text/90 whitespace-nowrap">
                          {ev.timestampParts.dateTimeLabel}
                        </span>
                        <span aria-hidden="true" className="opacity-40 hidden sm:inline">·</span>
                        <span className="hidden sm:inline whitespace-nowrap">
                          {ev.timestampParts.relativeLabel}
                        </span>
                        <ChevronDown
                          size={13}
                          className={cn(
                            'transition-transform duration-150 shrink-0',
                            isOpen && 'rotate-180 text-accent'
                          )}
                        />
                      </div>
                    </div>

                    {/* Line 2: Epoch Duration / Prior Context + Post-Change Outcome & Trade Rate Delta */}
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-dim">
                      <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap">
                        <span className={cn('font-semibold', ev.isCurrentTier ? 'text-text' : 'text-dim')}>
                          {ev.isCurrentTier ? `Active ${ev.tierDurationLabel}` : `Held ${ev.tierDurationLabel}`}
                        </span>
                        {ev.prevTierDurationLabel && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <span>after {ev.prevTierDurationLabel}</span>
                          </>
                        )}
                        {postHealth.recommendRollback && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <span className="font-sans font-semibold text-amber inline-flex items-center gap-1">
                              <AlertTriangle size={10} />
                              Lagging · Rollback
                            </span>
                          </>
                        )}
                        {!isConfig && m.netPnl !== null && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <span className="text-dim/80">{ev.windowDays}D:</span>
                            <span className={cn('font-semibold', pnlClass(m.netPnl))}>
                              {formatSignedUSD(m.netPnl)}
                            </span>
                            {m.winRate !== null && <span>{m.winRate.toFixed(0)}% WR</span>}
                            {m.profitFactor !== null && !compact && (
                              <span className="hidden sm:inline">{formatPF(m.profitFactor)} PF</span>
                            )}
                            {m.tradesCount !== null && <span>{m.tradesCount}t</span>}
                          </>
                        )}
                        {isConfig && prior && prior.tradesCount > 0 && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <span className="text-dim/80">Prior:</span>
                            <span className={cn('font-semibold', pnlClass(prior.netPnl))}>
                              {formatSignedUSD(prior.netPnl)}
                            </span>
                            {prior.winRate !== null && <span>{prior.winRate.toFixed(0)}%</span>}
                            <span>({prior.tradesCount}t)</span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap sm:shrink-0">
                        {post.tradesCount > 0 ? (
                          <>
                            <span className="text-dim/80">Since:</span>
                            <span className={cn('font-semibold', pnlClass(post.netPnl))}>
                              {formatSignedUSD(post.netPnl)}
                            </span>
                            {post.winRate !== null && <span>{post.winRate.toFixed(0)}%</span>}
                            {wrDeltaStr && (
                              <span
                                className={cn(
                                  'font-semibold',
                                  deltas.winRateDelta > 0
                                    ? 'text-green'
                                    : deltas.winRateDelta < 0
                                      ? 'text-red'
                                      : 'text-dim'
                                )}
                              >
                                ({wrDeltaStr} WR)
                              </span>
                            )}
                            <span>{post.tradesCount}t</span>
                            {post.tradesPerDay !== null && (
                              <>
                                <span aria-hidden="true" className="opacity-40">·</span>
                                <span className="text-text/90">{formatTradesPerDay(post.tradesPerDay)}</span>
                                {deltas.tradeRateShortLabel && (
                                  <span
                                    data-testid={`timeline-row-rate-delta-${idx}`}
                                    className={cn('font-semibold', rateToneCls)}
                                  >
                                    ({deltas.tradeRateShortLabel} rate)
                                  </span>
                                )}
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            <span className="text-dim/70">
                              {ev.isCurrentTier ? 'Awaiting post-change trades' : '0 trades in epoch'}
                            </span>
                            {post.tradesPerDay === 0 && deltas.tradeRateShortLabel && (
                              <>
                                <span aria-hidden="true" className="opacity-40">·</span>
                                <span
                                  data-testid={`timeline-row-rate-delta-${idx}`}
                                  className={cn('font-semibold', rateToneCls)}
                                >
                                  0/d ({deltas.tradeRateShortLabel} rate)
                                </span>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </button>

                {/* Lazy-Mounted Detailed Breakdown (full-width on mobile, indented under rail on sm+) */}
                {isOpen && (
                  <div
                    data-testid={`promotion-timeline-detail-${idx}`}
                    className="px-3 sm:pl-10 pb-3.5 pt-3 bg-background/40 border-t border-border/30 grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-3 text-[11px]"
                  >
                    {/* Left Column: Config Diff Table (for config_change) OR Decision Snapshot (for promote/demote) */}
                    {isConfig ? (
                      <div className="flex flex-col gap-1.5 min-w-0">
                        <div className="text-[10.5px] sm:text-[10px] font-semibold tracking-wide text-dim">
                          Parameter Changes · {ev.changes.length} field{ev.changes.length === 1 ? '' : 's'} · Step #{ev.stepIndex}/{ev.totalStrategySteps}
                        </div>
                        {ev.changes.length > 0 ? (
                          <div className="rounded-lg border border-border/35 bg-surface/40 divide-y divide-border/25 overflow-hidden">
                            {ev.changes.map((c) => (
                              <div
                                key={c.field}
                                className="px-2.5 py-2 sm:py-1.5 flex flex-col xs:flex-row xs:items-center justify-between gap-1 xs:gap-2 text-[11px]"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-medium text-text truncate">{c.label}</span>
                                  <span aria-hidden="true" className="text-dim/35">·</span>
                                  <span className="text-[10px] text-dim shrink-0">
                                    {CONFIG_CATEGORY_META[c.category]?.shortLabel || c.category}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1 font-mono tabular-nums shrink-0 flex-wrap">
                                  <span className="text-dim break-all xs:max-w-[90px] xs:truncate">{c.before}</span>
                                  <ArrowRight size={10} className="text-accent shrink-0" />
                                  <span className="text-text font-semibold break-all xs:max-w-[110px] xs:truncate">{c.after}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="text-dim">{ev.note || 'Strategy parameters updated'}</div>
                        )}
                        {(ev.appliedTargets.length > 0 || ev.editCount > 1) && (
                          <div className="text-[10.5px] text-dim pt-1 flex items-center gap-1.5 flex-wrap">
                            {ev.appliedTargets.length > 0 && (
                              <span>Scope: {ev.appliedTargets.join(', ')}</span>
                            )}
                            {ev.appliedTargets.length > 0 && ev.editCount > 1 && (
                              <span aria-hidden="true" className="opacity-40">·</span>
                            )}
                            {ev.editCount > 1 && (
                              <span>Coalesced from {ev.editCount} saves within 10m</span>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1.5 min-w-0">
                        <div className="text-[10.5px] sm:text-[10px] font-semibold tracking-wide text-dim">
                          Decision Snapshot · {ev.windowDays}D Window · Step #{ev.stepIndex}/{ev.totalStrategySteps}
                        </div>
                        <dl className="grid grid-cols-1 xs:grid-cols-2 gap-x-3 gap-y-1.5 sm:gap-y-1 font-mono tabular-nums">
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Net P&amp;L</dt>
                            <dd className={cn('font-semibold', m.netPnl !== null ? pnlClass(m.netPnl) : 'text-dim')}>
                              {m.netPnl !== null ? formatSignedUSD(m.netPnl) : '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Win Rate</dt>
                            <dd className="text-text font-semibold">
                              {m.winRate !== null
                                ? `${m.winRate.toFixed(1)}%${m.wins !== null && m.losses !== null ? ` (${m.wins}W/${m.losses}L)` : ''}`
                                : '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Profit Factor</dt>
                            <dd className="text-text font-semibold">{formatPF(m.profitFactor)}</dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Avg R</dt>
                            <dd className="text-text font-semibold">
                              {m.avgR !== null ? `${m.avgR >= 0 ? '+' : ''}${m.avgR.toFixed(2)}R` : '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Scale vs Init</dt>
                            <dd className="text-text font-semibold">{ev.cumulativeScale}×</dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Slots</dt>
                            <dd className="text-text font-semibold">
                              {ev.prevConcurrentSlots !== null && ev.nextConcurrentSlots !== null
                                ? `${ev.prevConcurrentSlots} → ${ev.nextConcurrentSlots}`
                                : '—'}
                            </dd>
                          </div>
                        </dl>
                        {(ev.appliedTargets.length > 0 || ev.note) && (
                          <div className="text-[10.5px] text-dim pt-1 border-t border-border/25 flex items-center gap-1.5 flex-wrap">
                            {ev.appliedTargets.length > 0 && (
                              <span>Applied: {ev.appliedTargets.join(', ')}</span>
                            )}
                            {ev.appliedTargets.length > 0 && ev.note && (
                              <span aria-hidden="true" className="opacity-40">·</span>
                            )}
                            {ev.note && <span>{ev.note}</span>}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Right Column: Exact Epoch Span + Before vs. After Performance & Trade Rate Comparison */}
                    <div className="flex flex-col gap-2 sm:gap-1.5 min-w-0 pt-3 border-t border-border/30 sm:pt-0 sm:border-t-0 sm:border-l sm:border-border/30 sm:pl-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="text-[10.5px] sm:text-[10px] font-semibold tracking-wide text-dim">
                          Before vs. After Performance
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            data-testid={`timeline-whatif-toggle-${idx}`}
                            aria-expanded={isWhatIfOpen}
                            onClick={() => setWhatIfOpenId((prev) => (prev === ev.id ? null : ev.id))}
                            className={cn(
                              'min-h-[36px] sm:min-h-[24px] px-2.5 sm:px-2 py-0.5 rounded-lg sm:rounded-md border text-[10.5px] sm:text-[10px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                              isWhatIfOpen
                                ? 'border-accent/55 bg-accent/20 text-accent'
                                : 'border-border/60 bg-background/60 text-text hover:border-accent/45 hover:text-accent'
                            )}
                          >
                            <Sparkles size={11} />
                            <span>{isWhatIfOpen ? 'Hide What-If' : 'What-If Lab'}</span>
                          </button>
                          {canRollbackRow && (
                            <button
                              type="button"
                              data-testid={`timeline-rollback-btn-${idx}`}
                              onClick={() => setRollbackEvent(ev)}
                              className={cn(
                                'min-h-[36px] sm:min-h-[24px] px-2.5 sm:px-2 py-0.5 rounded-lg sm:rounded-md border text-[10.5px] sm:text-[10px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-amber focus-visible:outline-none',
                                postHealth.recommendRollback
                                  ? 'border-amber/50 bg-amber/18 text-amber hover:bg-amber/28'
                                  : 'border-border/60 bg-background/60 text-dim hover:text-amber hover:border-amber/40'
                              )}
                            >
                              <RotateCcw size={11} />
                              <span>Roll Back</span>
                            </button>
                          )}
                          {typeof onJumpToChart === 'function' && (
                            <button
                              type="button"
                              data-testid={`promotion-jump-to-chart-${idx}`}
                              onClick={() => onJumpToChart(ev.id)}
                              className="min-h-[36px] sm:min-h-[24px] px-2.5 sm:px-2 py-0.5 rounded-lg sm:rounded-md border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 text-[10.5px] sm:text-[10px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                            >
                              <LineChart size={11} />
                              <span>On PnL Chart</span>
                            </button>
                          )}
                        </div>
                      </div>
                      <dl className="grid grid-cols-1 xs:grid-cols-2 gap-x-3 gap-y-1.5 sm:gap-y-1 font-mono tabular-nums">
                        <div className="xs:col-span-2 flex flex-col xs:flex-row xs:justify-between gap-0.5 xs:gap-2">
                          <dt className="font-sans text-dim">Epoch Span</dt>
                          <dd className="text-text font-semibold xs:text-right">
                            {ev.timestampParts.fullDateTimeLabel} → {ev.isCurrentTier ? 'Present' : ev.tierEndParts?.fullDateTimeLabel}
                          </dd>
                        </div>
                        <div
                          data-testid={`promotion-trade-rate-${idx}`}
                          className="xs:col-span-2 flex flex-col xs:flex-row xs:justify-between gap-0.5 xs:gap-2 pt-1 pb-1 border-y border-border/25"
                        >
                          <dt className="font-sans text-dim">Trade Rate</dt>
                          <dd className="text-text font-semibold xs:text-right flex items-center xs:justify-end gap-1.5 flex-wrap">
                            <span>
                              {post.tradesPerDay !== null ? formatTradesPerDay(post.tradesPerDay) : '—'}
                              {prior && prior.tradesPerDay !== null && (
                                <span className="text-dim font-normal"> vs {formatTradesPerDay(prior.tradesPerDay)} prior</span>
                              )}
                            </span>
                            {deltas.tradeRateLabel && (
                              <span className={cn('font-semibold', rateToneCls)}>
                                · {rateDir === 'increased' ? '↑ ' : rateDir === 'reduced' ? '↓ ' : '≈ '}
                                {deltas.tradeRateLabel}
                              </span>
                            )}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">Epoch Length</dt>
                          <dd className="text-text font-semibold">
                            {ev.tierDurationLabel} ({ev.tierDays.toFixed(1)}d)
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">Prior Length</dt>
                          <dd className="text-text font-semibold">
                            {ev.prevTierDurationLabel || 'Initial'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">Realized P&amp;L</dt>
                          <dd className={cn('font-semibold', post.tradesCount > 0 ? pnlClass(post.netPnl) : 'text-dim')}>
                            {post.tradesCount > 0 ? formatSignedUSD(post.netPnl) : '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">P&amp;L / Day</dt>
                          <dd className={cn('font-semibold', post.pnlPerDay !== null ? pnlClass(post.pnlPerDay) : 'text-dim')}>
                            {post.pnlPerDay !== null ? `${formatSignedUSD(post.pnlPerDay)}/d` : '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">Win Rate</dt>
                          <dd className="text-text font-semibold">
                            {post.tradesCount > 0 ? `${post.winRate.toFixed(0)}%` : '—'}
                            {prior && prior.tradesCount > 0 && prior.winRate !== null && (
                              <span className="text-dim font-normal"> vs {prior.winRate.toFixed(0)}%</span>
                            )}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">PF · Avg R</dt>
                          <dd className="text-text font-semibold">
                            {post.tradesCount > 0
                              ? `${formatPF(post.profitFactor)} · ${post.avgR !== null ? `${post.avgR >= 0 ? '+' : ''}${post.avgR.toFixed(2)}R` : '—'}`
                              : '—'}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    {/* Lazy-mounted What-If Interactive Sliders & Stats Lab */}
                    {isWhatIfOpen && (
                      <TimelineWhatIfLab
                        event={ev}
                        trades={trades}
                        sessions={sessions}
                        mode={normalizedMode}
                        canRollback={canRollbackRow}
                        onOpenRollback={() => setRollbackEvent(ev)}
                      />
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {/* Progressive Pagination */}
      {remainingCount > 0 && (
        <button
          type="button"
          onClick={() => setVisibleCount((prev) => prev + PAGE_STEP)}
          className="min-h-[40px] sm:min-h-[34px] w-full rounded-xl border border-border/50 bg-background/45 hover:bg-background/70 text-xs font-semibold text-dim hover:text-text transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
        >
          Show {Math.min(PAGE_STEP, remainingCount)} more ({remainingCount} remaining)
        </button>
      )}

      {renderRollbackModal()}
    </div>
  );
};
