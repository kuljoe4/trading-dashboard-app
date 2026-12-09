import React, { useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal, Clock, Info, CheckCircle2, AlertTriangle, ShieldCheck, RotateCcw, X, Sparkles, GitCompare, ArrowRight } from 'lucide-react';
import { cn, Tooltip } from './ui/primitives';
import {
  analyzeSlSensitivityAndDuration,
  extractSlSampleVector,
  formatHoldDuration,
  formatLookbackLabel,
  filterSlSensitivityScope,
  resolveSessionStrategyConfig,
  simulateSlWhatIfFromVector,
  SL_LOOKBACK_UI_TIMEFRAMES,
  SL_LOOKBACK_PERIOD_MIN,
  SL_LOOKBACK_PERIOD_MAX,
} from '../utils/slSensitivity';
import {
  SESSION_LIMIT_MIN,
  SESSION_LIMIT_MAX,
  sanitizeCustomSessionLimit,
} from '../utils/periodicPerformance';

const fmtDelta = (val, suffix = '', digits = 1) => {
  const n = Number(val);
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return '0';
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}${suffix}`;
};

const QUICK_WHATIF_SCALES = [0.5, 0.65, 0.75, 1.0, 1.25, 1.5];

/**
 * Lightweight zero-dependency SVG Cumulative R Comparison Sparkline.
 * Operates on bounded (<= 80 point) arrays from TypedArray simulation for <0.1ms paint.
 */
const SlComparisonSparkline = React.memo(({ actualCurve = [], simCurve = [], tone = 'neutral' }) => {
  const { actualPts, simPts, zeroY, minVal, maxVal, endActual, endSim } = useMemo(() => {
    const len = Math.max(actualCurve.length, simCurve.length);
    if (len < 2) {
      return { actualPts: '', simPts: '', zeroY: 36, minVal: 0, maxVal: 0, endActual: 0, endSim: 0 };
    }
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < actualCurve.length; i++) {
      if (actualCurve[i] < lo) lo = actualCurve[i];
      if (actualCurve[i] > hi) hi = actualCurve[i];
    }
    for (let i = 0; i < simCurve.length; i++) {
      if (simCurve[i] < lo) lo = simCurve[i];
      if (simCurve[i] > hi) hi = simCurve[i];
    }
    const span = Math.max(0.5, hi - lo);
    const padX = 4;
    const padY = 6;
    const w = 260 - padX * 2;
    const h = 68 - padY * 2;

    const toPts = (arr) => {
      if (arr.length < 2) return '';
      const denom = Math.max(1, arr.length - 1);
      const parts = new Array(arr.length);
      for (let i = 0; i < arr.length; i++) {
        const x = padX + (i / denom) * w;
        const y = padY + (1 - (arr[i] - lo) / span) * h;
        parts[i] = `${x.toFixed(1)},${y.toFixed(1)}`;
      }
      return parts.join(' ');
    };

    const zY = padY + (1 - (0 - lo) / span) * h;
    return {
      actualPts: toPts(actualCurve),
      simPts: toPts(simCurve),
      zeroY: Math.min(64, Math.max(4, zY)),
      minVal: lo,
      maxVal: hi,
      endActual: actualCurve[actualCurve.length - 1] ?? 0,
      endSim: simCurve[simCurve.length - 1] ?? 0,
    };
  }, [actualCurve, simCurve]);

  if (!actualPts || !simPts) return null;

  const simStroke =
    tone === 'green' ? '#22c55e' : tone === 'amber' ? '#f59e0b' : '#38bdf8';

  return (
    <div
      data-testid="sl-whatif-sparkline"
      className="rounded-xl border border-border/50 bg-background/50 px-3 py-2 flex flex-col gap-1.5"
    >
      <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums flex-wrap">
        <span className="font-sans font-semibold text-dim">Cumulative R Curve (Current vs. What-If)</span>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1 text-dim">
            <span className="w-3 h-0 border-t border-dashed border-dim/80 inline-block" aria-hidden="true" />
            <span>Cur {endActual >= 0 ? '+' : ''}{endActual.toFixed(1)}R</span>
          </span>
          <span className={cn('inline-flex items-center gap-1 font-semibold', tone === 'green' ? 'text-green' : tone === 'amber' ? 'text-amber' : 'text-accent')}>
            <span className="w-3 h-0.5 rounded-full inline-block" style={{ backgroundColor: simStroke }} aria-hidden="true" />
            <span>What-If {endSim >= 0 ? '+' : ''}{endSim.toFixed(1)}R</span>
          </span>
        </div>
      </div>
      <svg
        viewBox="0 0 260 68"
        className="w-full h-[64px] overflow-visible"
        role="img"
        aria-label={`Cumulative R curve comparing current ${endActual.toFixed(1)}R against What-If ${endSim.toFixed(1)}R`}
      >
        <line
          x1="4"
          y1={zeroY.toFixed(1)}
          x2="256"
          y2={zeroY.toFixed(1)}
          stroke="currentColor"
          strokeOpacity="0.16"
          strokeWidth="1"
        />
        <polyline
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.45"
          strokeWidth="1.4"
          strokeDasharray="3 3"
          strokeLinejoin="round"
          points={actualPts}
        />
        <polyline
          fill="none"
          stroke={simStroke}
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={simPts}
        />
      </svg>
      <div className="flex items-center justify-between text-[9.5px] font-mono tabular-nums text-dim/75">
        <span>Range {minVal >= 0 ? '+' : ''}{minVal.toFixed(1)}R to {maxVal >= 0 ? '+' : ''}{maxVal.toFixed(1)}R</span>
        <span>Chronological closed trades</span>
      </div>
    </div>
  );
});
SlComparisonSparkline.displayName = 'SlComparisonSparkline';

/**
 * Isolated React.memo SL Lookback Recommendations + Interactive What-If & Comparison Workspace.
 * Owns its own slider/timeframe state so drags execute in <0.05ms over the pre-extracted
 * TypedArray vector without re-rendering the outer SL Sensitivity table or duration buckets.
 */
const SlLookbackWhatIfSection = React.memo(({
  vector,
  lookbackAnalysis,
  strategyConfig,
  simMode,
  medianDurationMs,
  effectiveStrategyLabel,
  onApplySlPatch,
}) => {
  const { baseLookback, candidates, recommendation: lbRec } = lookbackAnalysis;
  const defaultPeriod = lbRec?.favorable && lbRec.recommendedPeriod !== null
    ? lbRec.recommendedPeriod
    : (lbRec?.bestTestedCandidate?.period ?? baseLookback.period);
  const defaultTf = lbRec?.favorable && lbRec.recommendedTimeframe
    ? lbRec.recommendedTimeframe
    : (lbRec?.bestTestedCandidate?.timeframe ?? baseLookback.timeframe);

  const [whatIfKind, setWhatIfKind] = useState('lookback'); // 'lookback' | 'scale'
  const [period, setPeriod] = useState(defaultPeriod);
  const [timeframe, setTimeframe] = useState(defaultTf);
  const [fineTuneMult, setFineTuneMult] = useState(1.0);
  const [scale, setScale] = useState(0.75);

  const scopeResetKey = `${baseLookback.period}:${baseLookback.timeframe}:${lbRec?.recommendedPeriod ?? 'none'}:${lbRec?.recommendedTimeframe ?? 'none'}`;
  useEffect(() => {
    setPeriod(defaultPeriod);
    setTimeframe(defaultTf);
    setFineTuneMult(1.0);
  }, [scopeResetKey, defaultPeriod, defaultTf]);

  const sim = useMemo(
    () =>
      simulateSlWhatIfFromVector(vector, strategyConfig, {
        kind: whatIfKind,
        period,
        timeframe,
        fineTuneMult,
        scale,
        mode: simMode,
        medianDurationMs,
      }),
    [vector, strategyConfig, whatIfKind, period, timeframe, fineTuneMult, scale, simMode, medianDurationMs]
  );

  const handleSelectCandidate = (cand) => {
    setWhatIfKind('lookback');
    setPeriod(cand.period);
    setTimeframe(cand.timeframe);
    setFineTuneMult(1.0);
  };

  const handleResetToCurrent = () => {
    setPeriod(baseLookback.period);
    setTimeframe(baseLookback.timeframe);
    setFineTuneMult(1.0);
    setScale(1.0);
  };

  const handleApplyRecommended = () => {
    if (!lbRec?.favorable || lbRec.recommendedPeriod === null) return;
    setWhatIfKind('lookback');
    setPeriod(lbRec.recommendedPeriod);
    setTimeframe(lbRec.recommendedTimeframe || baseLookback.timeframe);
    setFineTuneMult(1.0);
  };

  const canStagePatch = Boolean(
    typeof onApplySlPatch === 'function' &&
    sim.plan?.supported &&
    sim.plan?.hasChange &&
    sim.plan?.updates &&
    Object.keys(sim.plan.updates).length > 0
  );

  const sliderMax = Math.max(50, period);

  return (
    <div
      data-testid="sl-whatif-compare-section"
      className="border-t border-border/50 bg-background/[0.22] p-3.5 sm:p-5 flex flex-col gap-4"
    >
      {/* Top Row: SL Lookback Recommendation Summary */}
      <div
        data-testid="sl-lookback-recommendations"
        className="flex flex-col gap-2.5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <GitCompare size={14} className="text-accent shrink-0" />
            <h5 className="text-xs font-bold tracking-tight text-text">
              SL Lookback Recommendations &amp; What-If Comparison
            </h5>
            <Tooltip content="Estimates structural lookback SL distance using empirical extreme-range scaling ((H_cand / H_base)^0.45) over realized trade MAE/MFE paths and constant-dollar-risk fee drag. Click any lookback candidate or adjust sliders to compare Current vs. What-If side-by-side.">
              <span className="text-dim hover:text-text cursor-help inline-flex items-center">
                <Info size={12} />
              </span>
            </Tooltip>
          </div>
          <span className="text-[10.5px] font-mono tabular-nums text-dim">
            Anchor: {formatLookbackLabel(baseLookback.period, baseLookback.timeframe)}
            {baseLookback.inferred ? ' (inferred)' : ''}
            {lookbackAnalysis.baseSlPct !== null ? ` · Med SL ${lookbackAnalysis.baseSlPct.toFixed(2)}%` : ''}
          </span>
        </div>

        {/* Recommendation Verdict Banner */}
        <div
          className={cn(
            'rounded-xl border px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs',
            lbRec.favorable
              ? 'border-green/35 bg-green/[0.06]'
              : 'border-border/60 bg-surface/60'
          )}
        >
          <div className="flex items-start gap-2 min-w-0">
            {lbRec.favorable ? (
              <Sparkles size={14} className="text-green shrink-0 mt-0.5" />
            ) : (
              <ShieldCheck size={14} className="text-dim shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <div className={cn('font-semibold leading-snug', lbRec.favorable ? 'text-green' : 'text-text')}>
                {lbRec.headline}
              </div>
              <p className="text-[11px] text-dim mt-0.5 leading-snug">{lbRec.detail}</p>
            </div>
          </div>
          {lbRec.favorable && (
            <button
              type="button"
              data-testid="sl-lookback-load-rec-btn"
              onClick={handleApplyRecommended}
              className="min-h-[34px] sm:min-h-[28px] px-2.5 rounded-lg text-[11px] font-semibold border border-green/45 bg-green/15 text-green hover:bg-green/25 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-center"
            >
              Compare Rec ({formatLookbackLabel(lbRec.recommendedPeriod, lbRec.recommendedTimeframe)})
            </button>
          )}
        </div>

        {/* Clickable Evaluated SL Lookback Candidates Strip */}
        <div
          className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-1.5"
          role="group"
          aria-label="Evaluated SL lookback candidates"
        >
          {candidates.map((cand) => {
            const isRec =
              lbRec.favorable &&
              lbRec.recommendedPeriod === cand.period &&
              lbRec.recommendedTimeframe === cand.timeframe;
            const isSelected =
              whatIfKind === 'lookback' &&
              period === cand.period &&
              timeframe === cand.timeframe &&
              Math.abs(fineTuneMult - 1) < 0.01;
            const pfBetter = !cand.isCurrent && cand.deltaPfPct > 5;
            const pfWorse = !cand.isCurrent && cand.deltaPfPct < -5;

            return (
              <button
                key={cand.id}
                type="button"
                data-testid={`sl-lookback-cand-${cand.period}-${cand.timeframe}`}
                aria-pressed={isSelected}
                onClick={() => handleSelectCandidate(cand)}
                className={cn(
                  'min-h-[54px] px-2 py-1.5 rounded-xl border text-left transition-colors cursor-pointer flex flex-col justify-between gap-0.5 font-mono tabular-nums',
                  isSelected
                    ? 'border-accent/65 bg-accent/12 ring-1 ring-accent/30'
                    : isRec
                      ? 'border-green/40 bg-green/[0.06] hover:bg-green/10'
                      : cand.isCurrent
                        ? 'border-border/80 bg-surface/80 hover:border-border'
                        : 'border-border/45 bg-background/45 hover:border-border/80'
                )}
              >
                <div className="flex items-center justify-between gap-1 w-full">
                  <span className={cn('text-[11px] font-bold truncate', isRec ? 'text-green' : isSelected ? 'text-accent' : 'text-text')}>
                    {cand.period}b·{cand.timeframe}
                  </span>
                  {isRec ? (
                    <span className="text-[9px] font-sans font-bold text-green">★</span>
                  ) : cand.isCurrent ? (
                    <span className="text-[9px] font-sans text-dim">Cur</span>
                  ) : (
                    <span className="text-[9px] text-dim">{cand.effectiveScale.toFixed(2)}×</span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-1 text-[10px] w-full">
                  <span className={cn('font-semibold', pfBetter ? 'text-green' : pfWorse ? 'text-red' : 'text-text')}>
                    {cand.profitFactor.toFixed(2)} PF
                  </span>
                  <span className="text-dim">
                    {cand.avgR >= 0 ? '+' : ''}{cand.avgR.toFixed(2)}R
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Interactive What-If Controls (Left) + Side-by-Side Comparison & Sparkline (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left: What-If Parameter Controls */}
        <div className="xl:col-span-5 rounded-xl border border-border/55 bg-surface/70 p-3 sm:p-3.5 flex flex-col gap-3 min-w-0">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-dim">
              What-If Sandbox
            </span>
            <div
              role="group"
              aria-label="What-If parameter mode"
              className="inline-flex items-center p-0.5 rounded-lg bg-background/70 border border-border/60"
            >
              <button
                type="button"
                data-testid="sl-whatif-mode-lookback"
                aria-pressed={whatIfKind === 'lookback'}
                onClick={() => setWhatIfKind('lookback')}
                className={cn(
                  'min-h-[28px] px-2 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer',
                  whatIfKind === 'lookback' ? 'bg-accent/15 text-accent' : 'text-dim hover:text-text'
                )}
              >
                SL Lookback
              </button>
              <button
                type="button"
                data-testid="sl-whatif-mode-scale"
                aria-pressed={whatIfKind === 'scale'}
                onClick={() => setWhatIfKind('scale')}
                className={cn(
                  'min-h-[28px] px-2 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer',
                  whatIfKind === 'scale' ? 'bg-accent/15 text-accent' : 'text-dim hover:text-text'
                )}
              >
                % Width Scale
              </button>
            </div>
          </div>

          {whatIfKind === 'lookback' ? (
            <div className="flex flex-col gap-3">
              {/* Lookback Bars Slider + Exact Numeric Input */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <label htmlFor="sl-whatif-bars-slider" className="font-medium text-text">
                    Lookback Bars
                  </label>
                  <div className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                    <input
                      type="number"
                      min={SL_LOOKBACK_PERIOD_MIN}
                      max={SL_LOOKBACK_PERIOD_MAX}
                      step={1}
                      data-testid="sl-whatif-bars-input"
                      aria-label="What-If SL lookback bars count"
                      value={period}
                      onChange={(e) => {
                        const n = Math.round(Number(e.target.value));
                        if (Number.isFinite(n)) {
                          setPeriod(Math.min(SL_LOOKBACK_PERIOD_MAX, Math.max(SL_LOOKBACK_PERIOD_MIN, n)));
                        }
                      }}
                      className="w-14 h-7 px-1.5 rounded-md border border-border/70 bg-background/80 text-xs font-bold text-accent text-center focus:outline-none focus:border-accent"
                    />
                    <span className="text-[10.5px] text-dim">{period === 0 ? 'forming' : 'bars'}</span>
                  </div>
                </div>
                <input
                  id="sl-whatif-bars-slider"
                  type="range"
                  data-testid="sl-whatif-bars-slider"
                  min={SL_LOOKBACK_PERIOD_MIN}
                  max={sliderMax}
                  step={1}
                  value={period}
                  onChange={(e) => setPeriod(Number(e.target.value))}
                  className="w-full h-7 sm:h-5 accent-accent cursor-pointer touch-pan-x"
                />
                <div className="flex justify-between text-[9.5px] font-mono text-dim/80">
                  <span>0 (curr)</span>
                  <span>{baseLookback.period} (anchor)</span>
                  <span>{sliderMax} bars</span>
                </div>
              </div>

              {/* Lookback Timeframe Selector */}
              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium text-text">Lookback Timeframe</span>
                <div
                  className="grid grid-cols-4 gap-1"
                  role="group"
                  aria-label="What-If SL lookback timeframe"
                  data-testid="sl-whatif-tf-select"
                >
                  {SL_LOOKBACK_UI_TIMEFRAMES.map((tf) => {
                    const active = timeframe === tf;
                    const isBase = baseLookback.timeframe === tf;
                    return (
                      <button
                        key={tf}
                        type="button"
                        data-testid={`sl-whatif-tf-${tf}`}
                        aria-pressed={active}
                        onClick={() => setTimeframe(tf)}
                        className={cn(
                          'min-h-[32px] sm:min-h-[26px] rounded-lg text-[11px] font-mono font-semibold border transition-colors cursor-pointer',
                          active
                            ? 'bg-accent/18 border-accent/55 text-accent'
                            : isBase
                              ? 'bg-background/70 border-border/80 text-text hover:border-accent/40'
                              : 'bg-background/40 border-border/50 text-dim hover:text-text'
                        )}
                      >
                        {tf}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Volatility / Range Scaling Sensitivity Fine-Tune */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[11px]">
                  <Tooltip content="Adjusts how strongly lookback bars translate into realized SL width (1.00× = default √-horizon scaling).">
                    <span className="font-medium text-dim inline-flex items-center gap-1 cursor-help">
                      Width Sensitivity
                      <Info size={10} className="opacity-70" />
                    </span>
                  </Tooltip>
                  <span className="font-mono tabular-nums font-semibold text-text">
                    {fineTuneMult.toFixed(2)}× <span className="text-dim">→ {sim.effectiveScale.toFixed(2)}× SL</span>
                  </span>
                </div>
                <input
                  type="range"
                  data-testid="sl-whatif-finetune-slider"
                  aria-label="Lookback width sensitivity multiplier"
                  min={0.75}
                  max={1.35}
                  step={0.05}
                  value={fineTuneMult}
                  onChange={(e) => setFineTuneMult(Number(e.target.value))}
                  className="w-full h-7 sm:h-5 accent-cyan-400 cursor-pointer touch-pan-x"
                />
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="sl-whatif-scale-slider" className="font-medium text-text">
                    SL Width Multiplier
                  </label>
                  <span className="font-mono tabular-nums font-bold text-accent">
                    {scale.toFixed(2)}×
                    {sim.candidate.estSlDistPct !== null ? ` (~${sim.candidate.estSlDistPct.toFixed(2)}%)` : ''}
                  </span>
                </div>
                <input
                  id="sl-whatif-scale-slider"
                  type="range"
                  data-testid="sl-whatif-scale-slider"
                  min={0.35}
                  max={2.0}
                  step={0.05}
                  value={scale}
                  onChange={(e) => setScale(Number(e.target.value))}
                  className="w-full h-7 sm:h-5 accent-accent cursor-pointer touch-pan-x"
                />
                <div className="flex justify-between text-[9.5px] font-mono text-dim/80">
                  <span>0.35× tighter</span>
                  <span>1.00× current</span>
                  <span>2.00× wider</span>
                </div>
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-6 gap-1">
                {QUICK_WHATIF_SCALES.map((sVal) => (
                  <button
                    key={sVal}
                    type="button"
                    onClick={() => setScale(sVal)}
                    className={cn(
                      'min-h-[30px] sm:min-h-[26px] rounded-lg text-[10.5px] font-mono font-semibold border transition-colors cursor-pointer',
                      Math.abs(scale - sVal) < 0.01
                        ? 'bg-accent/18 border-accent/55 text-accent'
                        : 'bg-background/45 border-border/55 text-dim hover:text-text'
                    )}
                  >
                    {sVal}×
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Action Footer */}
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/40 flex-wrap">
            <button
              type="button"
              data-testid="sl-whatif-reset-btn"
              onClick={handleResetToCurrent}
              className="min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold text-dim hover:text-text border border-border/60 bg-background/50 transition-colors cursor-pointer inline-flex items-center gap-1"
            >
              <RotateCcw size={11} />
              <span>Reset</span>
            </button>

            {canStagePatch && (
              <button
                type="button"
                data-testid="sl-whatif-apply-btn"
                onClick={() => onApplySlPatch(sim.plan.updates, sim.plan, effectiveStrategyLabel)}
                className="min-h-[32px] px-3 rounded-lg text-[11px] font-semibold border border-green/45 bg-green/15 text-green hover:bg-green/25 transition-colors cursor-pointer inline-flex items-center gap-1.5"
              >
                <span>Stage {sim.plan.shortBadge || `${sim.effectiveScale}× SL`}</span>
                <ArrowRight size={12} />
              </button>
            )}
          </div>
        </div>

        {/* Right: Side-by-Side Comparison Table + Cumulative R Sparkline */}
        <div className="xl:col-span-7 flex flex-col gap-3 min-w-0">
          {/* Live Verdict Strip */}
          <div
            data-testid="sl-whatif-verdict"
            className={cn(
              'rounded-xl border px-3 py-2 flex items-start justify-between gap-2 text-xs',
              sim.verdict.tone === 'green'
                ? 'border-green/35 bg-green/[0.06]'
                : sim.verdict.tone === 'amber'
                  ? 'border-amber/35 bg-amber/[0.06]'
                  : 'border-border/55 bg-surface/65'
            )}
          >
            <div className="min-w-0">
              <div
                className={cn(
                  'font-semibold',
                  sim.verdict.tone === 'green'
                    ? 'text-green'
                    : sim.verdict.tone === 'amber'
                      ? 'text-amber'
                      : 'text-text'
                )}
              >
                {sim.verdict.label}
              </div>
              <p className="text-[11px] text-dim mt-0.5 leading-snug">{sim.verdict.detail}</p>
            </div>
            <span className="text-[10.5px] font-mono tabular-nums text-dim whitespace-nowrap shrink-0">
              {sim.tradesCount}t
            </span>
          </div>

          {/* Side-by-Side Comparison Grid */}
          <div
            data-testid="sl-whatif-comparison-table"
            className="rounded-xl border border-border/55 bg-surface/70 overflow-hidden"
          >
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border/50 bg-background/50 text-[10.5px] font-semibold text-dim">
                  <th className="py-2 pl-3 pr-2">Metric</th>
                  <th className="py-2 px-2 text-right">Current</th>
                  <th className="py-2 px-2 text-right text-accent">What-If</th>
                  <th className="py-2 pl-2 pr-3 text-right">Delta</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/30 font-mono tabular-nums text-[11.5px]">
                <tr>
                  <td className="py-2 pl-3 pr-2 font-sans text-dim">SL Setup</td>
                  <td className="py-2 px-2 text-right text-text">
                    {sim.baseline.configLabel}
                  </td>
                  <td className="py-2 px-2 text-right font-semibold text-accent">
                    {sim.candidate.configLabel}
                    {sim.candidate.estSlDistPct !== null && (
                      <span className="text-[10px] text-dim ml-1">
                        (~{sim.candidate.estSlDistPct.toFixed(2)}%)
                      </span>
                    )}
                  </td>
                  <td className="py-2 pl-2 pr-3 text-right text-dim">
                    {sim.effectiveScale.toFixed(2)}×
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pl-3 pr-2 font-sans text-dim">Win Rate</td>
                  <td className="py-2 px-2 text-right text-text">{sim.baseline.winRate.toFixed(1)}%</td>
                  <td className="py-2 px-2 text-right font-semibold text-text">{sim.candidate.winRate.toFixed(1)}%</td>
                  <td className={cn('py-2 pl-2 pr-3 text-right font-semibold', sim.deltas.winRate > 0.5 ? 'text-green' : sim.deltas.winRate < -0.5 ? 'text-red' : 'text-dim')}>
                    {fmtDelta(sim.deltas.winRate, '%', 1)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pl-3 pr-2 font-sans text-dim">Profit Factor</td>
                  <td className="py-2 px-2 text-right text-text">{sim.baseline.profitFactor.toFixed(2)}</td>
                  <td className={cn('py-2 px-2 text-right font-semibold', sim.deltas.pfPct > 5 ? 'text-green' : sim.deltas.pfPct < -5 ? 'text-red' : 'text-text')}>
                    {sim.candidate.profitFactor.toFixed(2)}
                  </td>
                  <td className={cn('py-2 pl-2 pr-3 text-right font-semibold', sim.deltas.pfPct > 5 ? 'text-green' : sim.deltas.pfPct < -5 ? 'text-red' : 'text-dim')}>
                    {fmtDelta(sim.deltas.pfPct, '%', 0)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pl-3 pr-2 font-sans text-dim">Net Avg R · Total R</td>
                  <td className="py-2 px-2 text-right text-text">
                    {sim.baseline.avgR >= 0 ? '+' : ''}{sim.baseline.avgR.toFixed(2)}R
                    <span className="text-[10px] text-dim ml-1">({sim.baseline.totalR >= 0 ? '+' : ''}{sim.baseline.totalR.toFixed(1)}R)</span>
                  </td>
                  <td className={cn('py-2 px-2 text-right font-semibold', sim.deltas.avgR > 0.02 ? 'text-green' : sim.deltas.avgR < -0.02 ? 'text-red' : 'text-text')}>
                    {sim.candidate.avgR >= 0 ? '+' : ''}{sim.candidate.avgR.toFixed(2)}R
                    <span className="text-[10px] text-dim ml-1">({sim.candidate.totalR >= 0 ? '+' : ''}{sim.candidate.totalR.toFixed(1)}R)</span>
                  </td>
                  <td className={cn('py-2 pl-2 pr-3 text-right font-semibold', sim.deltas.avgR > 0.02 ? 'text-green' : sim.deltas.avgR < -0.02 ? 'text-red' : 'text-dim')}>
                    {fmtDelta(sim.deltas.avgR, 'R', 2)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pl-3 pr-2 font-sans text-dim">Max Drawdown</td>
                  <td className="py-2 px-2 text-right text-text">-{sim.baseline.maxDrawdownR.toFixed(1)}R</td>
                  <td className="py-2 px-2 text-right font-semibold text-text">-{sim.candidate.maxDrawdownR.toFixed(1)}R</td>
                  <td className={cn('py-2 pl-2 pr-3 text-right font-semibold', sim.deltas.drawdownSavedR > 0.1 ? 'text-green' : sim.deltas.drawdownSavedR < -0.1 ? 'text-amber' : 'text-dim')}>
                    {sim.deltas.drawdownSavedR > 0.05
                      ? `-${sim.deltas.drawdownSavedR.toFixed(1)}R DD`
                      : sim.deltas.drawdownSavedR < -0.05
                        ? `+${Math.abs(sim.deltas.drawdownSavedR).toFixed(1)}R DD`
                        : '0'}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pl-3 pr-2 font-sans text-dim">Fee Drag / Trade</td>
                  <td className="py-2 px-2 text-right text-dim">{sim.baseline.feeDragR.toFixed(2)}R</td>
                  <td className={cn('py-2 px-2 text-right font-semibold', sim.candidate.feeDragR > 0.3 ? 'text-amber' : 'text-dim')}>
                    {sim.candidate.feeDragR.toFixed(2)}R
                  </td>
                  <td className={cn('py-2 pl-2 pr-3 text-right', sim.deltas.feeDragR > 0.02 ? 'text-amber' : sim.deltas.feeDragR < -0.02 ? 'text-green' : 'text-dim')}>
                    {fmtDelta(sim.deltas.feeDragR, 'R', 2)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pl-3 pr-2 font-sans text-dim">Trade Impact · Hold</td>
                  <td className="py-2 px-2 text-right text-dim">
                    {formatHoldDuration(sim.baseline.estAvgDurationMs)}
                  </td>
                  <td className="py-2 px-2 text-right text-text">
                    {formatHoldDuration(sim.candidate.estAvgDurationMs)}
                  </td>
                  <td className="py-2 pl-2 pr-3 text-right">
                    {sim.candidate.convertedWinnersCount > 0 && (
                      <span className="text-green">+{sim.candidate.convertedWinnersCount}W</span>
                    )}
                    {sim.candidate.convertedWinnersCount > 0 && sim.candidate.clippedWinnersCount > 0 && ' · '}
                    {sim.candidate.clippedWinnersCount > 0 && (
                      <span className="text-amber">-{sim.candidate.clippedWinnersCount}c</span>
                    )}
                    {sim.candidate.convertedWinnersCount === 0 && sim.candidate.clippedWinnersCount === 0 && (
                      <span className="text-dim">0 shift</span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Bounded Pure-SVG Equity Curve Comparison */}
          <SlComparisonSparkline
            actualCurve={sim.curves.actual}
            simCurve={sim.curves.simulated}
            tone={sim.verdict.tone}
          />
        </div>
      </div>
    </div>
  );
});
SlLookbackWhatIfSection.displayName = 'SlLookbackWhatIfSection';

export const SlSensitivityPanel = React.memo(({
  trades = [],
  sessions = [],
  strategyConfig = {},
  strategyConfigsByLabel = null,
  selectedSessionId: controlledSessionId,
  onSelectedSessionChange,
  selectedStrategy: controlledStrategy,
  onSelectedStrategyChange,
  sessionLimit: controlledSessionLimit,
  onSessionLimitChange,
  onApplySlPatch = null,
  className = '',
}) => {
  const [simMode, setSimMode] = useState('scaled_tp'); // 'scaled_tp' | 'fixed_exit'
  const [uncontrolledSessionId, setUncontrolledSessionId] = useState('ALL');
  const [uncontrolledStrategy, setUncontrolledStrategy] = useState('ALL');
  const [uncontrolledSessionLimit, setUncontrolledSessionLimit] = useState('AUTO');

  const isSessionControlled = controlledSessionId !== undefined;
  const isStrategyControlled = controlledStrategy !== undefined;
  const isLimitControlled = controlledSessionLimit !== undefined;

  const selectedSessionId = isSessionControlled ? controlledSessionId : uncontrolledSessionId;
  const selectedStrategy = isStrategyControlled ? controlledStrategy : uncontrolledStrategy;
  const activeSessionLimit = isLimitControlled ? controlledSessionLimit : uncontrolledSessionLimit;

  const setSessionId = (nextVal) => {
    const val = nextVal || 'ALL';
    if (!isSessionControlled) setUncontrolledSessionId(val);
    onSelectedSessionChange?.(val);
  };

  const setStrategy = (nextVal) => {
    const val = nextVal || 'ALL';
    if (!isStrategyControlled) setUncontrolledStrategy(val);
    onSelectedStrategyChange?.(val);
  };

  const setSessionLimitVal = (nextVal) => {
    if (!isLimitControlled) setUncontrolledSessionLimit(nextVal);
    onSessionLimitChange?.(nextVal);
  };

  const isNumericLimit =
    typeof activeSessionLimit === 'number' &&
    Number.isFinite(activeSessionLimit) &&
    activeSessionLimit >= SESSION_LIMIT_MIN;

  const [customLimitDraft, setCustomLimitDraft] = useState(() =>
    isNumericLimit ? String(activeSessionLimit) : ''
  );

  useEffect(() => {
    setCustomLimitDraft(isNumericLimit ? String(activeSessionLimit) : '');
  }, [activeSessionLimit, isNumericLimit]);

  const commitCustomLimit = (rawVal) => {
    const trimmed = String(rawVal ?? '').trim();
    if (!trimmed) {
      setSessionLimitVal('AUTO');
      setCustomLimitDraft('');
      return;
    }
    const clamped = sanitizeCustomSessionLimit(trimmed);
    if (clamped !== null) {
      setSessionLimitVal(clamped);
      setCustomLimitDraft(String(clamped));
    } else {
      setCustomLimitDraft(isNumericLimit ? String(activeSessionLimit) : '');
    }
  };

  const scope = useMemo(
    () =>
      filterSlSensitivityScope({
        trades,
        sessions,
        sessionId: selectedSessionId,
        strategyLabel: selectedStrategy,
        maxSessions: activeSessionLimit,
      }),
    [trades, sessions, selectedSessionId, selectedStrategy, activeSessionLimit]
  );

  const {
    poolTrades,
    sessionScopedTrades,
    scopedTrades,
    sessionOptions,
    strategyOptions,
    effectiveSessionId,
    effectiveStrategyLabel,
    selectedSession,
    appliedSessionLimit,
  } = scope;

  const activeStrategyCfg = useMemo(
    () =>
      resolveSessionStrategyConfig(
        selectedSession,
        effectiveStrategyLabel,
        strategyConfigsByLabel,
        strategyConfig
      ),
    [selectedSession, effectiveStrategyLabel, strategyConfigsByLabel, strategyConfig]
  );

  const fallbackTargetR = Number(activeStrategyCfg?.tp_ratio) > 0
    ? Number(activeStrategyCfg.tp_ratio)
    : 2.0;

  // Extract TypedArray sample vector ONCE per scope change; toggling simMode or dragging What-If sliders never re-parses trades
  const sampleVector = useMemo(
    () => extractSlSampleVector(scopedTrades, fallbackTargetR),
    [scopedTrades, fallbackTargetR]
  );

  const analysis = useMemo(
    () => analyzeSlSensitivityAndDuration(scopedTrades, activeStrategyCfg, { mode: simMode, vector: sampleVector }),
    [scopedTrades, activeStrategyCfg, simMode, sampleVector]
  );

  const { baseline, scenarios, lookbackAnalysis, durationBuckets, durationEdgeInsight, recommendation } = analysis;
  const maxBucketPf = useMemo(() => {
    let m = 2.0;
    for (let i = 0; i < durationBuckets.length; i++) {
      const pf = durationBuckets[i].count > 0 ? Math.min(durationBuckets[i].profitFactor, 5) : 0;
      if (pf > m) m = pf;
    }
    return m;
  }, [durationBuckets]);

  const hasActiveSliceFilter =
    effectiveSessionId !== 'ALL' ||
    effectiveStrategyLabel !== 'ALL' ||
    appliedSessionLimit !== null;

  const handleResetSlice = () => {
    setSessionId('ALL');
    setStrategy('ALL');
    if (appliedSessionLimit !== null) {
      setSessionLimitVal('AUTO');
      setCustomLimitDraft('');
    }
  };

  const selectedSessionOption = useMemo(
    () => (effectiveSessionId !== 'ALL' ? sessionOptions.find((o) => o.id === effectiveSessionId) || null : null),
    [effectiveSessionId, sessionOptions]
  );

  const showSessionControls = sessionOptions.length > 0 || hasActiveSliceFilter;
  const showStrategyControls = strategyOptions.length > 1 || (effectiveSessionId !== 'ALL' && strategyOptions.length > 0);

  const renderFilterControls = () => (
    <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-center gap-2 w-full lg:w-auto">
      {showSessionControls && (
        <label className="flex sm:inline-flex items-center gap-1.5 text-[11px] text-dim w-full sm:w-auto min-w-0">
          <span className="sr-only">Filter SL sensitivity and duration by session</span>
          <select
            data-testid="sl-sensitivity-session-select"
            value={effectiveSessionId}
            onChange={(e) => {
              const nextSid = e.target.value;
              setSessionId(nextSid);
            }}
            aria-label="Filter SL sensitivity by session"
            className="min-h-[40px] sm:min-h-[32px] w-full sm:w-auto sm:max-w-[230px] px-2.5 rounded-lg bg-background/70 border border-border/70 text-xs sm:text-[11px] font-medium text-text focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer"
          >
            <option value="ALL">
              {appliedSessionLimit !== null
                ? `Last ${appliedSessionLimit} Sessions (${poolTrades.length})`
                : `All Sessions (${poolTrades.length})`}
            </option>
            {sessionOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      )}

      {showStrategyControls && (
        <label className="flex sm:inline-flex items-center gap-1.5 text-[11px] text-dim w-full sm:w-auto min-w-0">
          <span className="sr-only">Filter SL analysis by strategy</span>
          <select
            data-testid="sl-sensitivity-strategy-select"
            value={effectiveStrategyLabel}
            onChange={(e) => setStrategy(e.target.value)}
            aria-label="Filter SL sensitivity by strategy"
            className="min-h-[40px] sm:min-h-[32px] w-full sm:w-auto sm:max-w-[190px] px-2.5 rounded-lg bg-background/70 border border-border/70 text-xs sm:text-[11px] font-medium text-text focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer"
          >
            <option value="ALL">
              {effectiveSessionId !== 'ALL'
                ? `All in Session (${sessionScopedTrades.length})`
                : `All Strategies (${sessionScopedTrades.length})`}
            </option>
            {strategyOptions.map((opt) => (
              <option key={opt.label} value={opt.label}>
                {opt.label} ({opt.count})
              </option>
            ))}
          </select>
        </label>
      )}

      {(showSessionControls || hasActiveSliceFilter) && (
        <div className="flex items-center gap-2 w-full sm:w-auto">
          {showSessionControls && (
            <div
              className={cn(
                'flex-1 sm:flex-none inline-flex items-center justify-between sm:justify-start gap-1.5 px-2.5 sm:px-2 min-h-[40px] sm:min-h-[32px] rounded-lg border transition-colors',
                appliedSessionLimit !== null
                  ? 'bg-accent/10 border-accent/40 text-accent'
                  : 'bg-background/70 border-border/70 text-dim focus-within:border-accent/60'
              )}
              title={`Limit analysis & session history to the most recent ${SESSION_LIMIT_MIN}–${SESSION_LIMIT_MAX} sessions`}
            >
              <span className="text-[11px] sm:text-[10px] font-semibold whitespace-nowrap select-none">Sessions</span>
              <div className="inline-flex items-center gap-1">
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  data-testid="sl-sensitivity-session-limit-input"
                  value={customLimitDraft}
                  onChange={(e) => {
                    const cleaned = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
                    setCustomLimitDraft(cleaned);
                  }}
                  onBlur={() => commitCustomLimit(customLimitDraft)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitCustomLimit(customLimitDraft);
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setCustomLimitDraft(isNumericLimit ? String(activeSessionLimit) : '');
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="All"
                  aria-label="Custom number of sessions limit for SL sensitivity"
                  className="w-12 sm:w-10 bg-transparent text-xs sm:text-[11px] font-mono tabular-nums font-bold text-text placeholder:text-dim/60 focus:outline-none text-center"
                />
                {appliedSessionLimit !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      setSessionLimitVal('AUTO');
                      setCustomLimitDraft('');
                    }}
                    aria-label="Clear custom session limit"
                    className="text-dim hover:text-text p-1 sm:p-0.5 rounded cursor-pointer"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          )}

          {hasActiveSliceFilter && (
            <button
              type="button"
              onClick={handleResetSlice}
              data-testid="sl-sensitivity-reset-filters"
              aria-label="Reset SL sensitivity session and strategy filters"
              className="min-h-[40px] sm:min-h-[32px] px-3 sm:px-2.5 rounded-lg text-xs sm:text-[11px] font-semibold text-red hover:bg-red/10 border border-red/30 transition-colors cursor-pointer inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0"
            >
              <RotateCcw size={12} />
              <span>Reset</span>
            </button>
          )}
        </div>
      )}

      <div
        role="group"
        aria-label="Stop loss simulation target mode"
        className="grid grid-cols-2 sm:inline-flex items-center p-0.5 rounded-lg bg-background/65 border border-border/60 w-full sm:w-auto"
      >
        <Tooltip content="Keeps your R-multiple target (e.g. 2R), so TP price moves closer along with SL. Tests whether tighter stops lift Win Rate and Profit Factor.">
          <button
            type="button"
            onClick={() => setSimMode('scaled_tp')}
            aria-pressed={simMode === 'scaled_tp'}
            className={cn(
              'w-full sm:w-auto min-h-[36px] sm:min-h-[28px] px-2.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap text-center',
              simMode === 'scaled_tp'
                ? 'bg-accent/15 text-accent'
                : 'text-dim hover:text-text'
            )}
          >
            Same R-Target
          </button>
        </Tooltip>
        <Tooltip content="Keeps original exit prices unchanged while only tightening SL. Tests how many winners survive early noise without getting clipped.">
          <button
            type="button"
            onClick={() => setSimMode('fixed_exit')}
            aria-pressed={simMode === 'fixed_exit'}
            className={cn(
              'w-full sm:w-auto min-h-[36px] sm:min-h-[28px] px-2.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap text-center',
              simMode === 'fixed_exit'
                ? 'bg-accent/15 text-accent'
                : 'text-dim hover:text-text'
            )}
          >
            Fixed Exit Price
          </button>
        </Tooltip>
      </div>
    </div>
  );

  if (baseline.tradesCount === 0) {
    return (
      <section
        data-testid="sl-sensitivity-panel"
        aria-label="Stop Loss Sensitivity and Hold Duration Analysis"
        className={cn('bg-surface border border-border rounded-2xl p-4 sm:p-5', className)}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-text">
            <SlidersHorizontal size={15} className="text-accent shrink-0" />
            <h4 className="text-xs sm:text-sm font-bold tracking-tight">SL Sensitivity &amp; Duration vs. Profit Factor</h4>
          </div>
          {hasActiveSliceFilter && renderFilterControls()}
        </div>
        <p className="text-xs text-dim mt-2">
          {hasActiveSliceFilter
            ? 'No closed trades with initial stop-loss levels match the selected session/strategy filter. Pick another slice or reset filters.'
            : 'Close trades with initial stop-loss levels to evaluate whether tightening SL distance improves Win Rate, Profit Factor, and fee-adjusted expectancy.'}
        </p>
      </section>
    );
  }

  return (
    <section
      data-testid="sl-sensitivity-panel"
      aria-label="Stop Loss Sensitivity and Hold Duration Analysis"
      className={cn('bg-surface border border-border rounded-2xl overflow-hidden', className)}
    >
      {/* Header Bar */}
      <div className="px-4 py-3.5 sm:px-5 border-b border-border/50 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <SlidersHorizontal size={15} className="text-accent shrink-0" />
            <h4 className="text-xs sm:text-sm font-bold tracking-tight text-text">
              SL Sensitivity &amp; Duration vs. Profit Factor
            </h4>
            <Tooltip
              content="Simulates scaling initial Stop Loss distance at constant dollar risk (position size scales by 1/k, including proportional round-trip fee drag). Exact MAE/MFE timestamps disambiguate intraday path order; older trades use conservative SL-first assumptions."
            >
              <span className="text-dim hover:text-text cursor-help inline-flex items-center">
                <Info size={13} />
              </span>
            </Tooltip>
          </div>
          <div className="text-[11px] font-mono tabular-nums text-dim mt-0.5 flex items-center gap-1.5 flex-wrap">
            <span>{baseline.tradesCount} closed trades</span>
            {selectedSessionOption && (
              <>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="text-accent font-semibold truncate max-w-[200px]">
                  {selectedSessionOption.label.split(' · ')[0]}
                </span>
              </>
            )}
            {effectiveStrategyLabel !== 'ALL' && (
              <>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="text-text font-semibold truncate max-w-[180px]">
                  {effectiveStrategyLabel}
                </span>
              </>
            )}
            {effectiveSessionId === 'ALL' && appliedSessionLimit !== null && (
              <>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="text-accent font-semibold">
                  Last {appliedSessionLimit} {appliedSessionLimit === 1 ? 'session' : 'sessions'}
                </span>
              </>
            )}
            <span aria-hidden="true" className="opacity-40">·</span>
            <span>Avg Winner MAE {baseline.avgWinnerMaeR.toFixed(2)}R</span>
            <span aria-hidden="true" className="opacity-40">·</span>
            <span>Base Fee Drag {baseline.feeDragR.toFixed(2)}R</span>
            <span aria-hidden="true" className="opacity-40">·</span>
            <span>
              {baseline.exactPathCount > 0
                ? `${baseline.exactPathCount}/${baseline.tradesCount} exact path`
                : 'Conservative path order'}
            </span>
          </div>
        </div>

        {/* Controls: Session Slice + Strategy Slice + Custom Session Limit + Simulation Mode */}
        {renderFilterControls()}
      </div>

      {/* Main 2-Column Analytical Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-border/50">
        {/* Left: Counterfactual SL Scale Cards (Mobile) + Table (Desktop) */}
        <div className="xl:col-span-7 p-3.5 sm:p-5 flex flex-col gap-3 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-dim">
              Counterfactual SL Scaling (Fee-Adjusted)
            </span>
            <span className="text-[11px] text-dim font-mono tabular-nums">
              {simMode === 'scaled_tp' ? 'Target scales with SL' : 'Exit price fixed'}
            </span>
          </div>

          {/* Mobile Card Stack: eliminates horizontal table clipping on phones */}
          <div className="sm:hidden flex flex-col gap-2" data-testid="sl-sensitivity-mobile-cards">
            {scenarios.map((row) => {
              const isRecommended =
                recommendation.favorable && recommendation.recommendedScale === row.scale;
              const pfUp = !row.isBaseline && row.deltaPfPct > 5;
              const pfDown = !row.isBaseline && row.deltaPfPct < -5;
              const avgRUp = !row.isBaseline && row.deltaAvgR > 0.02;
              const avgRDown = !row.isBaseline && row.deltaAvgR < -0.02;

              return (
                <div
                  key={`mobile-${row.scale}`}
                  className={cn(
                    'rounded-xl border p-3 flex flex-col gap-2 font-mono tabular-nums',
                    isRecommended
                      ? 'bg-green/[0.06] border-green/35'
                      : row.isBaseline
                        ? 'bg-background/60 border-border/70'
                        : 'bg-background/30 border-border/40'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={cn(
                          'text-sm font-bold',
                          isRecommended ? 'text-green' : 'text-text'
                        )}
                      >
                        {row.scale.toFixed(row.scale === 0.65 || row.scale === 0.75 || row.scale === 1.25 ? 2 : 1)}× SL
                      </span>
                      {row.isBaseline && (
                        <span className="text-[10px] font-sans font-semibold text-dim bg-surface px-1.5 py-0.5 rounded border border-border/50">
                          Current
                        </span>
                      )}
                      {isRecommended && (
                        <span className="text-[10px] font-sans font-semibold text-green inline-flex items-center gap-0.5">
                          <CheckCircle2 size={11} />
                          Favorable
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-sans text-right shrink-0">
                      {row.isBaseline ? (
                        <span className="text-dim">Baseline</span>
                      ) : row.scale > 1 ? (
                        <span className="text-dim">Conservative</span>
                      ) : (
                        <span className="font-mono tabular-nums text-dim">
                          {row.convertedWinnersCount > 0 && (
                            <span className="text-green">+{row.convertedWinnersCount}W</span>
                          )}
                          {row.convertedWinnersCount > 0 && row.clippedWinnersCount > 0 && ' · '}
                          {row.clippedWinnersCount > 0 && (
                            <span className="text-amber">-{row.clippedWinnersCount} clip</span>
                          )}
                          {row.convertedWinnersCount === 0 && row.clippedWinnersCount === 0 && '0 shift'}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-x-3 gap-y-2 pt-2 border-t border-border/30 text-xs">
                    <div className="flex flex-col min-w-0">
                      <span className="text-[10px] font-sans text-dim">Win Rate</span>
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-text font-semibold">{row.winRate.toFixed(1)}%</span>
                        {!row.isBaseline && (
                          <span
                            className={cn(
                              'text-[10.5px]',
                              row.deltaWinRate > 0.5 ? 'text-green' : row.deltaWinRate < -0.5 ? 'text-red' : 'text-dim'
                            )}
                          >
                            {fmtDelta(row.deltaWinRate, '%', 1)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col min-w-0 text-right">
                      <span className="text-[10px] font-sans text-dim">Profit Factor</span>
                      <div className="flex items-baseline justify-end gap-1.5">
                        <span className={cn('font-semibold', pfUp ? 'text-green' : pfDown ? 'text-red' : 'text-text')}>
                          {row.profitFactor.toFixed(2)}
                        </span>
                        {!row.isBaseline && (
                          <span className={cn('text-[10.5px]', pfUp ? 'text-green' : pfDown ? 'text-red' : 'text-dim')}>
                            {fmtDelta(row.deltaPfPct, '%', 0)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col min-w-0">
                      <span className="text-[10px] font-sans text-dim">Net Avg R</span>
                      <span className={cn('font-semibold', avgRUp ? 'text-green' : avgRDown ? 'text-red' : 'text-text')}>
                        {row.avgR >= 0 ? '+' : ''}
                        {row.avgR.toFixed(2)}R
                      </span>
                    </div>

                    <div className="flex flex-col min-w-0 text-right">
                      <span className="text-[10px] font-sans text-dim">Fee Drag</span>
                      <span className="text-dim font-medium">{row.feeDragR.toFixed(2)}R</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden sm:block overflow-x-auto -mx-1 px-1">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border/50 text-[10.5px] font-semibold text-dim">
                  <th className="py-2 pr-3">SL Scale</th>
                  <th className="py-2 px-2 text-right">Win Rate</th>
                  <th className="py-2 px-2 text-right">Profit Factor</th>
                  <th className="py-2 px-2 text-right">
                    <Tooltip content="Expected net R-multiple per trade after subtracting scaled fee drag (fees scale by 1/k at constant dollar risk).">
                      <span className="inline-flex items-center gap-1 cursor-help">
                        Net Avg R
                        <Info size={10} className="opacity-60" />
                      </span>
                    </Tooltip>
                  </th>
                  <th className="py-2 px-2 text-right">Fee Drag</th>
                  <th className="py-2 pl-2 text-right">
                    <Tooltip content="Winners clipped by tighter SL vs. trades converted to winners by closer R-target.">
                      <span className="inline-flex items-center gap-1 cursor-help">
                        Impact
                        <Info size={10} className="opacity-60" />
                      </span>
                    </Tooltip>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/30 font-mono tabular-nums text-xs">
                {scenarios.map((row) => {
                  const isRecommended =
                    recommendation.favorable && recommendation.recommendedScale === row.scale;
                  const pfUp = !row.isBaseline && row.deltaPfPct > 5;
                  const pfDown = !row.isBaseline && row.deltaPfPct < -5;
                  const avgRUp = !row.isBaseline && row.deltaAvgR > 0.02;
                  const avgRDown = !row.isBaseline && row.deltaAvgR < -0.02;

                  return (
                    <tr
                      key={row.scale}
                      className={cn(
                        'transition-colors',
                        isRecommended
                          ? 'bg-green/[0.06]'
                          : row.isBaseline
                            ? 'bg-background/45'
                            : 'hover:bg-background/30'
                      )}
                    >
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              'font-semibold',
                              isRecommended
                                ? 'text-green'
                                : row.isBaseline
                                  ? 'text-text'
                                  : 'text-text/90'
                            )}
                          >
                            {row.scale.toFixed(row.scale === 0.65 || row.scale === 0.75 || row.scale === 1.25 ? 2 : 1)}×
                          </span>
                          {row.isBaseline && (
                            <span className="text-[10px] font-sans text-dim">Current</span>
                          )}
                          {isRecommended && (
                            <span className="text-[10px] font-sans font-semibold text-green inline-flex items-center gap-0.5">
                              <CheckCircle2 size={11} />
                              Favorable
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right whitespace-nowrap">
                        <span className="text-text font-semibold">{row.winRate.toFixed(1)}%</span>
                        {!row.isBaseline && (
                          <span
                            className={cn(
                              'ml-1.5 text-[10.5px]',
                              row.deltaWinRate > 0.5
                                ? 'text-green'
                                : row.deltaWinRate < -0.5
                                  ? 'text-red'
                                  : 'text-dim'
                            )}
                          >
                            {fmtDelta(row.deltaWinRate, '%', 1)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right whitespace-nowrap">
                        <span
                          className={cn(
                            'font-semibold',
                            pfUp ? 'text-green' : pfDown ? 'text-red' : 'text-text'
                          )}
                        >
                          {row.profitFactor.toFixed(2)}
                        </span>
                        {!row.isBaseline && (
                          <span
                            className={cn(
                              'ml-1.5 text-[10.5px]',
                              pfUp ? 'text-green' : pfDown ? 'text-red' : 'text-dim'
                            )}
                          >
                            {fmtDelta(row.deltaPfPct, '%', 0)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right whitespace-nowrap">
                        <span
                          className={cn(
                            'font-semibold',
                            avgRUp ? 'text-green' : avgRDown ? 'text-red' : 'text-text'
                          )}
                        >
                          {row.avgR >= 0 ? '+' : ''}
                          {row.avgR.toFixed(2)}R
                        </span>
                      </td>
                      <td className="py-2.5 px-2 text-right whitespace-nowrap text-dim">
                        {row.feeDragR.toFixed(2)}R
                      </td>
                      <td className="py-2.5 pl-2 text-right whitespace-nowrap text-[11px] font-sans">
                        {row.isBaseline ? (
                          <span className="text-dim">Baseline</span>
                        ) : row.scale > 1 ? (
                          <span className="text-dim">Conservative</span>
                        ) : (
                          <span className="font-mono tabular-nums text-dim">
                            {row.convertedWinnersCount > 0 && (
                              <span className="text-green">+{row.convertedWinnersCount}W</span>
                            )}
                            {row.convertedWinnersCount > 0 && row.clippedWinnersCount > 0 && ' · '}
                            {row.clippedWinnersCount > 0 && (
                              <span className="text-amber">-{row.clippedWinnersCount} clip</span>
                            )}
                            {row.convertedWinnersCount === 0 && row.clippedWinnersCount === 0 && '0 shift'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Verdict Footer */}
          <div className="pt-2.5 border-t border-border/40 flex items-start gap-2 text-xs leading-snug">
            {recommendation.favorable ? (
              <ShieldCheck size={15} className="text-green shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle size={15} className="text-amber shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <div className={cn('font-semibold', recommendation.favorable ? 'text-green' : 'text-text')}>
                {recommendation.headline}
              </div>
              <p className="text-[11px] text-dim mt-0.5">{recommendation.detail}</p>
            </div>
          </div>
        </div>

        {/* Right: Trade Duration vs. Profit Factor */}
        <div className="xl:col-span-5 p-3.5 sm:p-5 flex flex-col gap-3.5 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-dim inline-flex items-center gap-1.5">
              <Clock size={12} className="text-accent shrink-0" />
              Hold Length vs. Profit Factor
            </span>
            <span className="text-[11px] font-mono tabular-nums text-dim">
              Avg {formatHoldDuration(baseline.avgDurationMs)}
            </span>
          </div>

          {/* Compact Median Win vs. Median Loss Hold Strip */}
          <div className="grid grid-cols-3 gap-2 py-2.5 border-y border-border/40 font-mono tabular-nums">
            <div className="flex flex-col min-w-0">
              <span className="text-[10px] font-sans text-dim truncate">Med. Win Hold</span>
              <span className="text-xs font-bold text-green mt-0.5 truncate">
                {formatHoldDuration(baseline.medianWinDurationMs)}
              </span>
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-[10px] font-sans text-dim truncate">Med. Loss Hold</span>
              <span className="text-xs font-bold text-red mt-0.5 truncate">
                {formatHoldDuration(baseline.medianLossDurationMs)}
              </span>
            </div>
            <div className="flex flex-col text-right min-w-0">
              <span className="text-[10px] font-sans text-dim truncate">
                {baseline.avgTimeToMfeMs !== null ? 'Time → MFE' : 'Avg MFE'}
              </span>
              <span className="text-xs font-bold text-text mt-0.5 truncate">
                {baseline.avgTimeToMfeMs !== null
                  ? formatHoldDuration(baseline.avgTimeToMfeMs)
                  : `+${baseline.avgMfeR.toFixed(2)}R`}
              </span>
            </div>
          </div>

          {/* Duration Bucket Horizontal Progression Bars */}
          <div className="flex flex-col gap-2.5">
            {durationBuckets.map((b) => {
              const clampedPf = b.count > 0 ? Math.min(b.profitFactor, maxBucketPf) : 0;
              const widthPct = maxBucketPf > 0 ? Math.max(b.count > 0 ? 6 : 0, (clampedPf / maxBucketPf) * 100) : 0;
              const isStrong = b.count > 0 && b.profitFactor >= 1.5;
              const isWeak = b.count > 0 && b.profitFactor < 1.0;

              return (
                <div
                  key={b.id}
                  className={cn('flex flex-col gap-1', b.count === 0 && 'opacity-45')}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-text font-semibold w-14 shrink-0">{b.label}</span>
                      <span className="text-dim text-[10.5px]">{b.count}t</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-[11px]">
                      <span className="text-dim">{b.count > 0 ? `${b.winRate.toFixed(0)}% WR` : '—'}</span>
                      <span aria-hidden="true" className="text-dim/40">·</span>
                      <span
                        className={cn(
                          'font-bold w-12 text-right',
                          isStrong ? 'text-green' : isWeak ? 'text-red' : 'text-text'
                        )}
                      >
                        {b.count > 0 ? `${b.profitFactor.toFixed(2)} PF` : '—'}
                      </span>
                    </div>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-background/80 overflow-hidden">
                    <div
                      style={{ width: `${widthPct}%` }}
                      className={cn(
                        'h-full rounded-full transition-all duration-300',
                        isStrong ? 'bg-green' : isWeak ? 'bg-red/80' : 'bg-accent/80'
                      )}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Duration Edge Insight */}
          {durationEdgeInsight && (
            <div className="pt-2.5 border-t border-border/40 text-xs leading-snug">
              <div
                className={cn(
                  'font-semibold',
                  durationEdgeInsight.tone === 'amber'
                    ? 'text-amber'
                    : durationEdgeInsight.tone === 'green'
                      ? 'text-green'
                      : 'text-text'
                )}
              >
                {durationEdgeInsight.headline}
              </div>
              <p className="text-[11px] text-dim mt-0.5">{durationEdgeInsight.detail}</p>
            </div>
          )}
        </div>
      </div>

      {/* SL Lookback Recommendations + Isolated What-If & Side-by-Side Comparison */}
      {lookbackAnalysis && (
        <SlLookbackWhatIfSection
          vector={sampleVector}
          lookbackAnalysis={lookbackAnalysis}
          strategyConfig={activeStrategyCfg}
          simMode={simMode}
          medianDurationMs={baseline.medianDurationMs}
          effectiveStrategyLabel={effectiveStrategyLabel}
          onApplySlPatch={onApplySlPatch}
        />
      )}
    </section>
  );
});
SlSensitivityPanel.displayName = 'SlSensitivityPanel';
