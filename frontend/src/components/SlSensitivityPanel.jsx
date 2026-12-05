import React, { useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal, Clock, Info, CheckCircle2, AlertTriangle, ShieldCheck, RotateCcw, X } from 'lucide-react';
import { cn, Tooltip } from './ui/primitives';
import {
  analyzeSlSensitivityAndDuration,
  formatHoldDuration,
  filterSlSensitivityScope,
  resolveSessionStrategyConfig,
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

export const SlSensitivityPanel = ({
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

  const analysis = useMemo(
    () => analyzeSlSensitivityAndDuration(scopedTrades, activeStrategyCfg, { mode: simMode }),
    [scopedTrades, activeStrategyCfg, simMode]
  );

  const { baseline, scenarios, durationBuckets, durationEdgeInsight, recommendation } = analysis;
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
    </section>
  );
};
