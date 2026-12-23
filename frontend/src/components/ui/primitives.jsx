import React from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { cn } from "./utils"
import * as ProgressPrimitive from "@radix-ui/react-progress"
import * as TooltipPrimitive from "@radix-ui/react-tooltip"
import { CheckCircle2, AlertCircle, AlertTriangle, Loader2, Zap, Copy, ChevronLeft, Plus, Minus, Lock, Unlock, Info, RefreshCw, ShieldCheck, Activity, X } from 'lucide-react'
import { Sparkline as SparklineChart, CandlestickChart as CandlestickChartBase } from '../DataCharts'
import { shallow } from 'zustand/shallow'
import { useTradingStore } from '../../store/trading'
import { useTooltipContext, Tooltip } from './tooltip'
import { useDelayedActive } from '../../hooks/useDelayedActive'
import { ViewModeSwitcher } from '../ViewModeSwitcher'
import { getViewReductionPct } from '../../utils/viewMode.js'

// --- Pulse dot ---
export const PulseDot = React.memo(({ color = "bg-green" }) => (
  <span className="relative inline-flex items-center justify-center w-3 h-3">
    <span className={cn(
      "absolute w-3 h-3 rounded-full opacity-40 animate-ping",
      color
    )} />
    <span className={cn(
      "w-2 h-2 rounded-full flex-shrink-0 shadow-[0_0_8px_rgba(0,0,0,0.5)]",
      color
    )} />
  </span>
))

// --- Alert Radar Ripple ---
export const AlertRipple = React.memo(({ level = "info" }) => {
  const colorMap = {
    error: {
      shadow: "shadow-[0_0_25px_rgba(255,68,102,0.6)]",
      border: "border-red/40",
      bg: "bg-red/5"
    },
    warn: {
      shadow: "shadow-[0_0_25px_rgba(245,166,35,0.6)]",
      border: "border-amber/40",
      bg: "bg-amber/5"
    },
    warning: {
      shadow: "shadow-[0_0_25px_rgba(245,166,35,0.6)]",
      border: "border-amber/40",
      bg: "bg-amber/5"
    },
    success: {
      shadow: "shadow-[0_0_25px_rgba(0,229,160,0.6)]",
      border: "border-green/40",
      bg: "bg-green/5"
    },
    info: {
      shadow: "shadow-[0_0_25px_rgba(91,111,255,0.6)]",
      border: "border-accent/40",
      bg: "bg-accent/5"
    }
  }

  const activeColor = colorMap[level] || colorMap.info;

  return (
    <motion.div
      initial={{ scale: 0.98, opacity: 0.8 }}
      animate={{
        scale: [0.98, 1.025, 1.05],
        opacity: [0.8, 0.4, 0]
      }}
      transition={{
        duration: 1.2,
        ease: "easeOut"
      }}
      className={cn(
        "absolute inset-0 rounded-full border pointer-events-none z-0",
        activeColor.border,
        activeColor.bg,
        activeColor.shadow
      )}
    />
  )
})
AlertRipple.displayName = 'AlertRipple'

// --- Interactive Limit Card ---
export const InteractiveLimitCard = React.memo(({ label, value, unit = "", onIncrement, onDecrement, min = 0, max = 1000, step = 1, syncing, disabled, indicator, tooltip, subValue, usagePct, className }) => {
  const [isLocked, setIsLocked] = React.useState(true);
  const timerRef = React.useRef(null);

  const handleAction = (action) => {
    if (isLocked) {
      setIsLocked(false);
    } else {
      action();
    }

    // Reset auto-lock timer
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setIsLocked(true), 5000);
  };

  const handleKeyDown = (e) => {
    if (isLocked) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setIsLocked(false);
      }
      return;
    }
    if (e.key === 'ArrowUp') { e.preventDefault(); handleAction(onIncrement); }
    if (e.key === 'ArrowDown') { e.preventDefault(); handleAction(onDecrement); }
    if (e.key === 'Escape') { e.preventDefault(); setIsLocked(true); }
  };

  return (
    <div
      className={cn(
        "bg-surface border p-3 md:p-4 rounded-xl shadow-xs transition-all group relative overflow-hidden flex flex-col items-start h-full w-full min-h-[64px] md:min-h-[76px] min-w-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
        isLocked ? "border-border hover:border-border-hover" : "border-accent/50 bg-accent/[0.03] shadow-[0_0_20px_rgba(79,70,229,0.08)]",
        disabled && "opacity-40 grayscale pointer-events-none",
        usagePct >= 90 && "border-red/50 bg-red/[0.03] shadow-[0_0_20px_rgba(244,63,94,0.1)]",
        usagePct >= 70 && usagePct < 90 && "border-amber/50 bg-amber/[0.03] shadow-[0_0_20px_rgba(245,158,11,0.08)]",
        subValue?.includes('Wait') && "border-amber/40 bg-amber/[0.02]",
        className
      )}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      role="spinbutton"
      aria-label={`${label} (${isLocked ? 'Locked' : 'Unlocked'})`}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-busy={syncing}
    >
      {syncing && (
        <div className="absolute inset-0 bg-accent/5 animate-pulse pointer-events-none" />
      )}
      <div className="flex flex-col flex-1 justify-between gap-1.5 w-full relative z-10">
        <div className="flex items-center justify-between w-full gap-1">
          <div className="flex items-center gap-1.5 flex-grow overflow-hidden">
            {tooltip ? (
              <Tooltip content={tooltip}>
                <div className="text-[11px] text-dim font-semibold leading-tight hover:text-text transition-colors cursor-help border-b border-dashed border-dim/40 truncate">
                  {label}
                </div>
              </Tooltip>
            ) : (
              <div className="text-[11px] text-dim font-semibold leading-tight truncate">
                {label}
              </div>
            )}
            {indicator === 'amber' && (
              <div className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" />
            )}
          </div>
          <Tooltip content={isLocked ? "Unlock Controls" : "Lock Controls"}>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setIsLocked(!isLocked); }}
              className={cn("w-7 h-7 rounded-md flex items-center justify-center transition-colors shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer", isLocked ? "text-dim/70 hover:text-text hover:bg-surface-elevated/60" : "text-accent bg-accent/10")}
              aria-label={isLocked ? "Unlock controls" : "Lock controls"}
            >
              {isLocked ? <Lock size={12} /> : <Unlock size={12} />}
            </button>
          </Tooltip>
        </div>
        <div className="flex items-center w-full gap-2">
          <div className="flex flex-col flex-grow min-w-0">
            <div className={cn(
              "text-sm md:text-base lg:text-xl font-bold font-mono tabular-nums tracking-tight transition-all duration-300 truncate",
              isLocked ? "text-text/85" : "text-text",
              syncing && "opacity-40 blur-[1px]"
            )}>
              {value}{unit}
            </div>
            {subValue && (
              <div data-micro="50" className="text-[10.5px] md:text-[11px] font-medium text-dim font-mono mt-0.5 truncate">{subValue}</div>
            )}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); handleAction(onDecrement); }}
              disabled={!isLocked && value <= min}
              className={cn(
                "w-9 h-9 sm:w-10 sm:h-10 rounded-lg border flex items-center justify-center transition-all active:scale-95 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                isLocked
                  ? "bg-background/40 border-border/50 text-dim/60 hover:border-border-hover hover:text-dim"
                  : "bg-surface-elevated border-border text-text hover:border-accent/50 shadow-xs"
              )}
              aria-label={isLocked ? "Tap to unlock" : `Decrease ${label}`}
            >
              <Minus size={16} />
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); handleAction(onIncrement); }}
              disabled={!isLocked && value >= max}
              className={cn(
                "w-9 h-9 sm:w-10 sm:h-10 rounded-lg border flex items-center justify-center transition-all active:scale-95 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                isLocked
                  ? "bg-background/40 border-border/50 text-dim/60 hover:border-border-hover hover:text-dim"
                  : "bg-surface-elevated border-border text-text hover:border-accent/50 shadow-xs"
              )}
              aria-label={isLocked ? "Tap to unlock" : `Increase ${label}`}
            >
              <Plus size={16} />
            </button>
          </div>
        </div>
      </div>
      {usagePct !== undefined && (
        <div className="absolute bottom-0 left-0 right-0 h-1 bg-border/20">
          <motion.div
            initial={{ width: 0 }}
            animate={{ width: `${Math.min(usagePct, 100)}%` }}
            className={cn(
              "h-full transition-all duration-1000",
              usagePct >= 90 ? "bg-red" : usagePct >= 70 ? "bg-amber" : "bg-accent"
            )}
          />
        </div>
      )}
    </div>
  );
})

// --- Stat Card ---
export const StatCard = React.memo(({
  label,
  value,
  color = "text-text",
  subValue,
  syncing,
  valueLoading = false,
  subValueLoading = false,
  tooltipText,
  compact,
  wrapSubValue = false,
  ariaLabel,
  className,
}) => {
  // BOLT: Clean up double-negative visuals: if value starts with '-', don't show negative arrow in label/icon.
  const sanitizedValue = typeof value === 'string' && (value.includes('▼') || value.includes('▲') || value.includes('▾') || value.includes('▴')) && value.includes('-')
    ? value.replace('-', '') // Remove the minus if an arrow is already present
    : value;

  const isBusy = Boolean(syncing || valueLoading || subValueLoading);

  const content = (
    <div
      data-stat-card
      className={cn(
        "bg-surface border border-border rounded-xl hover:border-border-hover hover:bg-surface-elevated/40 transition-all group relative overflow-hidden flex flex-col items-start h-full w-full min-w-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset focus-visible:outline-none",
        compact
          ? "p-3 min-h-[56px] md:min-h-[62px]"
          : "p-3.5 md:p-4 min-h-[68px] md:min-h-[80px]",
        className
      )}
      role="region"
      aria-label={ariaLabel || `${label}: ${valueLoading ? 'Loading' : value}${tooltipText ? '. ' + tooltipText : ''}`}
      aria-busy={isBusy}
      tabIndex={tooltipText ? 0 : undefined}
    >
      <div className="flex flex-col items-start justify-between self-start w-full h-full gap-1.5 min-w-0">
        <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
          <div className={cn("text-dim font-semibold leading-snug flex-1 min-w-0 truncate flex items-center gap-1.5", compact ? "text-[11px]" : "text-xs")} aria-hidden="true">
            <span className="truncate">{label}</span>
            {syncing && !valueLoading && (
              <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse shrink-0" />
            )}
          </div>
          {tooltipText && <Info data-micro="25" size={compact ? 11 : 12} className="text-dim/65 group-hover:text-accent group-focus-visible:text-accent transition-colors shrink-0 cursor-help" />}
        </div>
        <div className="flex flex-col items-start w-full min-w-0 mt-auto">
          {valueLoading ? (
            <span
              aria-hidden="true"
              className={cn(
                "inline-block rounded-md bg-surface-elevated/70 border border-border/35 skeleton-shimmer motion-reduce:animate-none",
                compact ? "h-4 md:h-[18px] w-20" : "h-5 md:h-6 w-24"
              )}
            />
          ) : (
            <div className={cn(
              "font-bold font-mono tabular-nums tracking-tight transition-colors duration-200 leading-tight w-full truncate whitespace-nowrap",
              color,
              compact ? "text-sm md:text-base" : "text-base md:text-lg lg:text-xl"
            )}>
              {sanitizedValue}
            </div>
          )}
          {subValue !== undefined && subValue !== null && (
            <div
              data-micro="50"
              className={cn(
                "text-dim font-mono tabular-nums font-medium flex items-start gap-1.5 min-w-0 w-full min-h-[16px] mt-1",
                wrapSubValue ? "text-[11px] leading-relaxed" : "text-[10.5px] md:text-[11px] leading-tight"
              )}
            >
              {subValueLoading ? (
                <span
                  aria-hidden="true"
                  className="inline-block h-3 w-24 rounded bg-surface-elevated/70 border border-border/35 skeleton-shimmer motion-reduce:animate-none"
                />
              ) : (
                <div className={cn("min-w-0 w-full", wrapSubValue ? "whitespace-normal break-words" : "truncate whitespace-nowrap")}>
                  {subValue}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (tooltipText) {
    return <Tooltip content={tooltipText}>{content}</Tooltip>;
  }

  return content;
})

// --- Section Label ---
export const SectionLabel = ({ children, className }) => (
  <div className={cn("text-xs text-dim tracking-wide mb-3 font-semibold flex items-center gap-2", className)}>
    {children}
  </div>
)

// --- Button ---
export const Btn = React.forwardRef(({ children, variant = "primary", type = "button", onClick, className, disabled, loading, icon: Icon, ...props }, ref) => {
  const variants = {
    success: "bg-green/15 text-green border border-green/35 hover:bg-green/25",
    danger: "bg-red/15 text-red border border-red/35 hover:bg-red/25",
    primary: "bg-accent text-on-accent hover:bg-accent/90 shadow-sm",
    ghost: "bg-transparent text-dim hover:text-text hover:bg-surface-elevated/60 border border-border hover:border-border-hover",
    secondary: "bg-surface-elevated text-text border border-border hover:border-border-hover",
    outline: "bg-transparent text-text border border-border hover:border-border-hover hover:bg-surface-elevated/50",
  }

  return (
    <button
      ref={ref}
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className={cn(
        "px-4 py-2 rounded-lg font-semibold text-xs tracking-wide transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 active:scale-95 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none whitespace-nowrap shrink-0 cursor-pointer",
        variants[variant] || variants.primary,
        className
      )}
      {...props}
    >
      {loading ? <Loader2 size={14} className="animate-spin shrink-0" /> : Icon && <Icon size={14} className="shrink-0" />}
      {children}
    </button>
  )
})
Btn.displayName = 'Btn'

// --- Status Badge ---
export const StatusBadge = ({ status }) => {
  const active = status === true || status === 'live'
  
  return (
    <span
      aria-label={active ? "Active" : "Stopped"}
      className={cn(
        "inline-flex items-center gap-1.5 text-[11px] font-semibold font-mono transition-colors whitespace-nowrap shrink-0",
        active ? "text-green" : "text-dim"
      )}
    >
      <span className={cn("w-1.5 h-1.5 rounded-full shrink-0", active ? "bg-green" : "bg-dim/50")} />
      <span data-micro="50">{active ? "Active" : "Stopped"}</span>
    </span>
  )
}

// --- Mode Badges (Zero-Pill Typography) ---
export const PaperBadge = () => (
  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber font-mono whitespace-nowrap shrink-0">
    <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" />
    Paper
  </span>
)

export const EcoBadge = () => {
  const { wsStatus, isThrottled, isSyncingOnResume, sessionActive, isEcoMode } = useTradingStore(state => ({
    wsStatus: state.wsStatus,
    isThrottled: state.isThrottled,
    isSyncingOnResume: state.isSyncingOnResume,
    sessionActive: state.sessionActive,
    isEcoMode: state.isEcoMode
  }));

  const isTransientRecovering = Boolean(
    sessionActive && (wsStatus === 'connecting' || wsStatus === 'reconnecting' || isSyncingOnResume)
  );
  const delayedRecovering = useDelayedActive(isTransientRecovering, 1500);
  const delayedThrottleEco = useDelayedActive(!isEcoMode && isThrottled, 600);

  const showResumingFeedback = Boolean(
    sessionActive && (wsStatus === 'error' || delayedRecovering)
  );
  const isEco = Boolean(isEcoMode || delayedThrottleEco);

  if (!showResumingFeedback && !isEco) return null;

  return (
    <span
      data-micro={showResumingFeedback ? undefined : "25"}
      className={cn(
        "inline-flex items-center gap-1.5 h-4 leading-none text-[11px] font-semibold font-mono transition-colors whitespace-nowrap shrink-0",
        showResumingFeedback ? "text-accent" : "text-green"
      )}
    >
      <span className={cn("w-1.5 h-1.5 rounded-full shrink-0", showResumingFeedback ? "bg-accent animate-pulse" : "bg-green")} />
      {showResumingFeedback ? 'Resuming' : 'Eco'}
    </span>
  );
}

export const DemoBadge = () => (
  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-purple font-mono whitespace-nowrap shrink-0">
    <span className="w-1.5 h-1.5 rounded-full bg-purple shrink-0" />
    Testnet
  </span>
)

export const LiveBadge = () => (
  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-green font-mono whitespace-nowrap shrink-0">
    <span className="w-1.5 h-1.5 rounded-full bg-green shrink-0" />
    Live
  </span>
)

export const BacktestBadge = () => (
  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-blue font-mono whitespace-nowrap shrink-0">
    <span className="w-1.5 h-1.5 rounded-full bg-blue shrink-0" />
    Backtest
  </span>
)

export const MonitoredBadge = React.memo(({ className, label = "Monitored" }) => (
  <span data-micro="25" className={cn("inline-flex items-center gap-1 text-[10.5px] font-semibold text-accent font-mono", className)}>
    <ShieldCheck size={11} className="text-accent shrink-0" />
    <span>{label}</span>
  </span>
))
MonitoredBadge.displayName = 'MonitoredBadge'

export const InPosBadge = React.memo(({ className, label = "In Pos" }) => (
  <span className={cn("inline-flex items-center gap-1 text-[10.5px] font-semibold text-green font-mono", className)}>
     <Zap size={11} className="text-green shrink-0" data-micro="25" />
     <span>{label}</span>
  </span>
))
InPosBadge.displayName = 'InPosBadge'

export const SmartCandidateBadge = React.memo(({ className, label = "Predictive" }) => (
  <span data-micro="25" className={cn("inline-flex items-center gap-1 text-[10.5px] font-semibold text-purple font-mono", className)}>
    <Activity size={11} className="text-purple shrink-0" />
    <span>{label}</span>
  </span>
))
SmartCandidateBadge.displayName = 'SmartCandidateBadge'

// --- Condition Widget ---
export const ConditionWidget = React.memo(({ label, value, threshold, unit = "%", satisfied, sublabel }) => {
  const isCount = unit.includes('/') || unit.includes('signals');
  const absThreshold = Math.max(Math.abs(threshold), 0.0001);
  const pct = isCount
    ? (threshold !== 0 ? Math.min((value / threshold) * 100, 100) : 100)
    : (threshold !== 0
        ? Math.min((Math.abs(value) / (absThreshold * 1.5)) * 100, 100)
        : Math.min(value > 0 ? 100 : 0, 100));
  const colorClass = satisfied ? "bg-green" : "bg-amber";
  const textColorClass = satisfied ? "text-green" : "text-amber";
  const borderColorClass = satisfied ? "border-green/30 shadow-[0_0_15px_rgba(0,229,160,0.05)]" : "border-border";
  const formattedValue = Number.isFinite(value)
    ? `${!isCount && value > 0 ? "+" : ""}${isCount ? Math.round(value) : Number(value).toFixed(2)}${unit}`
    : `N/A ${unit}`;

  const thresholdText = threshold !== 0
    ? `${isCount ? "" : "≥ "}${isCount ? Math.round(threshold) : threshold}${unit}`
    : "Trigger: 0";

  const ariaText = `${label}: ${formattedValue}. Threshold is ${thresholdText}. ${satisfied ? 'Condition satisfied' : 'Awaiting signal'}. ${sublabel || ''}`;

  return (
    <div
      className={cn(
        "flex-1 bg-surface border rounded-2xl p-5 md:p-6 transition-all duration-500 flex flex-col",
        borderColorClass
      )}
      role="region"
      aria-label={ariaText}
    >
      <div className="flex justify-between items-start gap-4 min-h-[1.5rem] mb-4 md:mb-6">
        <div className="text-[10px] md:text-[11px] text-dim tracking-[0.15em] uppercase font-bold shrink-0 whitespace-nowrap">{label}</div>
        <div className="text-[10px] text-dim font-bold uppercase tracking-[0.15em] whitespace-nowrap text-right">THRESHOLD: {thresholdText}</div>
      </div>

      <div className="flex flex-col items-start mb-4">
          <div className={cn("text-xl md:text-base lg:text-2xl font-bold font-mono tracking-tight truncate w-full", textColorClass)}>
            {formattedValue}
          </div>
          {sublabel && <div className="text-[11px] text-dim mt-1 font-bold uppercase tracking-tight truncate w-full">{sublabel}</div>}
      </div>

      <ProgressPrimitive.Root
        className="h-1.5 bg-border rounded-full overflow-hidden"
        value={pct}
        aria-label={`${label} progress: ${Math.round(pct)}%`}
      >
        <ProgressPrimitive.Indicator
          className={cn("h-full transition-all duration-700 ease-out", colorClass)}
          style={{ width: `${pct}%` }}
        />
      </ProgressPrimitive.Root>

      <div className="mt-4 flex items-center gap-2">
        {satisfied ? (
          <CheckCircle2 size={14} className="text-green" />
        ) : (
          <AlertCircle size={14} className="text-amber" />
        )}
        <span className={cn("text-[11px] font-bold uppercase tracking-[0.15em]", textColorClass)}>
          {satisfied ? "Condition satisfied" : "Awaiting signal…"}
        </span>
      </div>
    </div>
  );
})

// --- P&L Bars ---
export const PnLBars = React.memo(({ trades }) => {
  const safeTrades = Array.isArray(trades) ? trades : [];
  if (safeTrades.length === 0) return <div className="h-[60px] flex items-center justify-center text-[10px] text-dim font-bold uppercase tracking-widest">No Trade Data</div>

  // BOLT: Single-pass O(N) loop to find maximum absolute PnL with zero intermediate allocations.
  let max = 1;
  for (let i = 0; i < safeTrades.length; i++) {
    const val = Math.abs(safeTrades[i].pnl || 0);
    if (val > max) max = val;
  }

  return (
    <div
      role="img"
      aria-label="Profit and Loss performance chart"
      className="relative flex items-center gap-1 h-[60px] px-1"
    >
      {/* Zero baseline */}
      <div className="absolute left-0 right-0 h-px bg-border/40 z-0 top-1/2" />

      {safeTrades.map((t, i) => {
        const pnl = t.pnl || 0;
        const isPos = pnl >= 0;
        const absPnl = Math.abs(pnl);

        // Non-linear scaling (sqrt) to prevent flat bars for small values
        const scaleFactor = Math.sqrt(absPnl) / Math.sqrt(max);
        const h = absPnl === 0 ? 0 : Math.max(3, scaleFactor * 28); // Max half-height is ~30px

        return (
          <Tooltip key={t.id || `${t.symbol}-${i}`} content={`${t.symbol}: ${Number(pnl).toFixed(2)}`}>
            <div
              className={cn(
                "flex-1 transition-all duration-300 hover:opacity-100 opacity-80 z-10",
                isPos
                  ? "bg-green rounded-t-[1px] shadow-[0_0_10px_rgba(0,229,160,0.1)]"
                  : "bg-red rounded-b-[1px] shadow-[0_0_10px_rgba(255,68,102,0.1)]"
              )}
              style={{
                height: `${h}px`,
                transform: `translateY(${isPos ? -50 : 50}%)`,
                alignSelf: 'center'
              }}
            />
          </Tooltip>
        );
      })}
    </div>
  );
})

export { Tooltip } from './tooltip'
export { cn } from './utils'

export const VisuallyHidden = ({ children }) => (
  <span className="absolute w-[1px] h-[1px] p-0 -m-[1px] overflow-hidden whitespace-nowrap border-0 clip-[rect(0,0,0,0)]">
    {children}
  </span>
)

// --- Alert Log Bar (Switch Row / Full-Width Inline Ticker) ---
export const AlertLogBar = React.memo(({ className = '', compact = false }) => {
  const { alerts, updateStats } = useTradingStore(state => ({
    alerts: state.alerts,
    updateStats: state.updateStats,
  }));
  const [alertIndex, setAlertIndex] = React.useState(0);
  const [showDropdown, setShowDropdown] = React.useState(false);
  const [hasActiveModal, setHasActiveModal] = React.useState(false);

  const newestAlert = alerts && alerts.length > 0 ? alerts[0] : null;
  const [lastProcessedAlert, setLastProcessedAlert] = React.useState(null);
  const [triggerRippleKey, setTriggerRippleKey] = React.useState(0);

  React.useEffect(() => {
    if (!newestAlert) {
      setLastProcessedAlert(null);
      return;
    }
    const isNewId = !lastProcessedAlert || lastProcessedAlert.id !== newestAlert.id;
    const isNewCount = lastProcessedAlert && lastProcessedAlert.id === newestAlert.id && (newestAlert.count || 1) > (lastProcessedAlert.count || 1);
    const isNewTs = lastProcessedAlert && lastProcessedAlert.id === newestAlert.id && newestAlert.ts !== lastProcessedAlert.ts;

    if (isNewId || isNewCount || isNewTs) {
      setLastProcessedAlert({ id: newestAlert.id, count: newestAlert.count || 1, ts: newestAlert.ts, level: newestAlert.level });
      setAlertIndex(0);
      setTriggerRippleKey(prev => prev + 1);
    }
  }, [newestAlert, lastProcessedAlert]);

  // SRE-PERF: Suppress ticker while a modal/dialog is open to avoid background visual noise.
  React.useEffect(() => {
    const checkModals = () => {
      const isOpen = !!document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]');
      setHasActiveModal(isOpen);
    };

    checkModals();

    const observer = new MutationObserver(checkModals);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'class', 'style']
    });

    return () => observer.disconnect();
  }, []);

  React.useEffect(() => {
    if (!alerts || alerts.length <= 1) {
      setAlertIndex(0);
      return;
    }
    const interval = setInterval(() => {
      setAlertIndex(prev => (prev + 1) % alerts.length);
    }, 4000);
    return () => clearInterval(interval);
  }, [alerts]);

  const activeAlert = !hasActiveModal && alerts && alerts.length > 0 ? alerts[alertIndex % alerts.length] : null;
  if (!activeAlert) return null;

  return (
    <div
      data-alert-log-bar
      className={cn(
        "relative flex items-center min-w-0",
        showDropdown ? "z-40" : "z-20",
        className
      )}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => setShowDropdown(prev => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setShowDropdown(prev => !prev);
          }
        }}
        className={cn(
          "group relative overflow-hidden pointer-events-auto cursor-pointer flex items-center justify-between gap-2 bg-surface/95 hover:bg-surface border border-border hover:border-accent/40 rounded-lg text-text transition-colors duration-200 select-none w-full min-w-0 shadow-xs focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
          compact ? "h-[30px] px-2.5 text-[11px]" : "h-[34px] px-3 text-xs"
        )}
        title="Click to view all recent alerts"
        aria-expanded={showDropdown}
        aria-label={`Alert: ${activeAlert.title || 'Alert'} - ${activeAlert.message}. Click to view recent alerts.`}
      >
        {triggerRippleKey > 0 && (
          <AlertRipple key={triggerRippleKey} level={lastProcessedAlert?.level} />
        )}

        <div className="flex items-center min-w-0 flex-1 relative overflow-hidden h-[20px]">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeAlert.id + '-' + activeAlert.count}
              initial={{ y: 10, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -10, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 350, damping: 25 }}
              className="flex items-center gap-1.5 min-w-0 w-full h-full"
            >
              <span className={cn(
                "w-1.5 h-1.5 rounded-full shrink-0",
                activeAlert.level === 'error' ? "bg-red" :
                activeAlert.level === 'warn' ? "bg-amber" :
                activeAlert.level === 'success' ? "bg-green" :
                "bg-accent"
              )} />
              <span className="font-semibold shrink-0 text-[11px] text-text truncate max-w-[110px] sm:max-w-[180px]">
                {activeAlert.title || 'Alert'}
              </span>
              <span className="text-border shrink-0" aria-hidden="true">·</span>
              <span className="font-medium truncate text-dim group-hover:text-text transition-colors min-w-0 flex-1 text-[11px]">
                {activeAlert.message}
              </span>
              {activeAlert.count > 1 && (
                <span className="bg-surface-elevated px-1.5 py-0.5 rounded text-[10px] font-semibold text-text shrink-0 tabular-nums">x{activeAlert.count}</span>
              )}
              {alerts.length > 1 && (
                <span className="hidden xs:inline text-[10.5px] font-semibold font-mono text-dim shrink-0 tabular-nums">
                  +{alerts.length - 1}
                </span>
              )}
            </motion.div>
          </AnimatePresence>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const nextAlerts = alerts.filter(a => a.id !== activeAlert.id);
            updateStats({ alerts: nextAlerts });
            if (nextAlerts.length === 0) setShowDropdown(false);
          }}
          className="p-1.5 rounded-md text-dim hover:text-red hover:bg-surface-elevated transition-colors shrink-0 focus-visible:ring-1 focus-visible:ring-red focus-visible:outline-none z-10 cursor-pointer"
          aria-label="Dismiss this alert"
        >
          <X size={12} />
        </button>
      </div>

      {/* Dropdown Overlay containing the exact alert history */}
      {showDropdown && (
        <>
          <div className="fixed inset-0 z-40 cursor-default" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowDropdown(false); }} />
          <div className="fixed inset-x-3 top-14 sm:absolute sm:inset-x-auto sm:top-full sm:mt-1.5 sm:right-0 bg-surface border border-border shadow-2xl rounded-2xl p-3 sm:w-80 max-w-[calc(100vw-1.5rem)] max-h-64 overflow-y-auto no-scrollbar z-50 animate-in fade-in slide-in-from-top-2 pointer-events-auto">
            <div className="flex justify-between items-center mb-2 pb-1.5 border-b border-border/50">
              <span className="text-[11px] font-semibold text-dim">Recent Alerts ({alerts.length})</span>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); updateStats({ alerts: [] }); setShowDropdown(false); }}
                className="text-[11px] font-semibold text-red hover:opacity-80 transition-opacity focus-visible:ring-1 focus-visible:ring-red focus-visible:outline-none rounded px-1.5 py-0.5 cursor-pointer"
              >
                Clear All
              </button>
            </div>
            <div className="flex flex-col gap-1.5">
              {alerts.map(a => (
                <div key={a.id} className="flex items-start justify-between gap-2 p-2.5 bg-background/60 hover:bg-background border border-border/50 rounded-xl transition-all">
                  <div className="min-w-0 flex-1 text-[11px]">
                    <div className="flex items-center gap-1.5 font-semibold text-text">
                      <span className={cn(
                        "w-1.5 h-1.5 rounded-full shrink-0",
                        a.level === 'error' ? "bg-red" :
                        a.level === 'warn' ? "bg-amber" :
                        a.level === 'success' ? "bg-green" :
                        "bg-accent"
                      )} />
                      {a.title || 'System Alert'}
                      {a.count > 1 && <span className="text-[10px] bg-surface-elevated px-1.5 py-0.5 rounded text-text font-mono">x{a.count}</span>}
                    </div>
                    <p className="font-medium text-dim mt-0.5 leading-normal break-words">{a.message}</p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const nextAlerts = alerts.filter(item => item.id !== a.id);
                      updateStats({ alerts: nextAlerts });
                      if (nextAlerts.length === 0) setShowDropdown(false);
                    }}
                    className="p-1.5 rounded text-dim hover:text-red hover:bg-surface-elevated transition-all shrink-0 focus-visible:ring-1 focus-visible:ring-red focus-visible:outline-none cursor-pointer"
                    aria-label="Dismiss"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
});
AlertLogBar.displayName = 'AlertLogBar';

export const ViewHeader = ({ icon: Icon, title, subTitle, children, sticky = true, backAction, isResuming: propsResuming, hideMetrics: hideMetricsProp = false, hideMetricsNumbers = false, hideAlertBar = false, mobileOneRow = false }) => {
  const { balance, totalPnl, activePnl, lastKnownPnl, activeTrades, gateState, totalRiskPct, config, wsStatus, isThrottled, isSyncingOnResume, isEngineSwitching, sessionActive, initialStatusLoaded, lastAuthoritativeUpdateTs, viewMode } = useTradingStore(
    (state) => ({
      balance: state.balance,
      totalPnl: state.totalPnl,
      activePnl: state.activePnl,
      lastKnownPnl: state.lastKnownPnl,
      activeTrades: state.activeTrades,
      gateState: state.gateState,
      totalRiskPct: state.totalRiskPct,
      config: state.config,
      wsStatus: state.wsStatus,
      isThrottled: state.isThrottled,
      isSyncingOnResume: state.isSyncingOnResume,
      isEngineSwitching: state.isEngineSwitching,
      sessionActive: state.sessionActive,
      initialStatusLoaded: state.initialStatusLoaded,
      lastAuthoritativeUpdateTs: state.lastAuthoritativeUpdateTs,
      viewMode: state.viewMode || 'full',
    }),
    shallow
  )
  const hideMetrics = hideMetricsProp || getViewReductionPct(viewMode) >= 50
  const tradingMode = config.trading_mode || 'paper'
  const coldUnhydrated = !initialStatusLoaded && !lastAuthoritativeUpdateTs || isEngineSwitching

  const isResuming = isThrottled || wsStatus !== 'live' || isSyncingOnResume
  const showResumingFeedback = propsResuming ?? (sessionActive && isResuming)
  const isTransientWs = wsStatus === 'connecting' || wsStatus === 'reconnecting'
  const delayedVisualResuming = useDelayedActive(
    propsResuming === undefined && Boolean(sessionActive && (isThrottled || isTransientWs || isSyncingOnResume)),
    1500
  )
  const delayedWsDisconnect = useDelayedActive(isTransientWs || (sessionActive && wsStatus === 'offline'), 1500)
  const visualResuming = propsResuming !== undefined
    ? propsResuming
    : Boolean(sessionActive && (wsStatus === 'error' || delayedVisualResuming))
  const displayWsIssue = wsStatus === 'error' || (!sessionActive && wsStatus === 'offline') || delayedWsDisconnect

  const [isScrolled, setIsScrolled] = React.useState(false)

  const headerRef = React.useRef(null);

  // SRE-PERF: Sticky primary bar + non-sticky flow metrics strip prevents document height
  // oscillation and browser scroll-anchoring flicker when crossing scroll thresholds.
  React.useEffect(() => {
    if (!sticky) return;

    let targetElement = window;
    let scrollParent = null;

    if (headerRef.current) {
      scrollParent = headerRef.current.closest('.overflow-y-auto, [data-vaul-drawer-content], [role="dialog"]');
      if (scrollParent) {
        targetElement = scrollParent;
      }
    }

    let rafId = null;
    const updateScrollState = () => {
      rafId = null;
      const scrollY = targetElement === window
        ? (window.scrollY ?? window.pageYOffset ?? document.documentElement?.scrollTop ?? 0)
        : (targetElement?.scrollTop || 0);
      setIsScrolled(prev => {
        if (!prev && scrollY > 40) return true;
        if (prev && scrollY < 10) return false;
        return prev;
      });
    };

    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateScrollState);
    };

    targetElement.addEventListener('scroll', handleScroll, { passive: true });
    updateScrollState();
    return () => {
      targetElement.removeEventListener('scroll', handleScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [sticky]);

  // Compute live metrics for Row 2 strip using session-cached PnL fallback on resume/navigation
  const openPositions = Array.isArray(activeTrades) ? activeTrades : [];
  const netBal = Number(balance) || 0;
  const cachedTotalFallback = Number(lastKnownPnl?.totalPnl) || 0;
  const netPnlVal = Number(
    Number(totalPnl) === 0 && sessionActive && (showResumingFeedback || openPositions.length > 0) && cachedTotalFallback !== 0
      ? cachedTotalFallback
      : totalPnl
  ) || 0;
  const startingBal = tradingMode === 'paper'
    ? (config.paper_starting_balance || 10000)
    : (tradingMode === 'testnet'
        ? (config.testnet_starting_balance || 10000)
        : (config.live_starting_balance || Math.max(1, netBal - netPnlVal)));
  const pnlPct = startingBal > 0 ? (netPnlVal / startingBal) * 100 : 0;

  const maxOpen = config.max_open_trades || 1;
  const rawActiveSum = openPositions.reduce((acc, t) => acc + (Number(t.pnl) || 0), 0);
  const cachedActiveFallback = Number(activePnl) || Number(lastKnownPnl?.activePnl) || 0;
  const activePnlSum = (rawActiveSum === 0 && sessionActive && (showResumingFeedback || openPositions.length > 0) && cachedActiveFallback !== 0)
    ? cachedActiveFallback
    : rawActiveSum;
  const cachedRiskFallback = Number(lastKnownPnl?.totalRiskPct) || 0;
  const liveRisk = (Number(totalRiskPct) === 0 && sessionActive && (showResumingFeedback || openPositions.length > 0) && cachedRiskFallback > 0)
    ? cachedRiskFallback
    : (Number(totalRiskPct) || 0);
  const gate = gateState || 'ACTIVE';

  const shouldRenderSecondRow = !hideMetrics;
  const hasSplitStickyMetrics = sticky && shouldRenderSecondRow;

  const metricsStripContent = shouldRenderSecondRow ? (
    <div className="flex items-center justify-between gap-2 flex-nowrap h-[22px] min-h-[22px] w-full min-w-0">
            {/* Live Metrics Strip or Quiet Telemetry Baseline when hideMetricsNumbers is active */}
            {!hideMetricsNumbers ? (
            <div className="flex items-center gap-2 sm:gap-3 font-mono text-[11px] tabular-nums font-semibold flex-nowrap overflow-x-auto no-scrollbar min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-dim shrink-0">
                <span className="text-[10.5px] font-sans font-semibold text-dim">Bal</span>
                {coldUnhydrated ? (
                  <span aria-hidden="true" className="inline-block h-3 w-14 rounded bg-surface-elevated/70 border border-border/35 skeleton-shimmer motion-reduce:animate-none" />
                ) : (
                  <span className="text-text font-bold">${netBal.toFixed(2)}</span>
                )}
              </div>
              <span className="text-border select-none" aria-hidden="true">·</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10.5px] font-sans font-semibold text-dim">P&amp;L</span>
                {coldUnhydrated ? (
                  <span aria-hidden="true" className="inline-block h-3 w-16 rounded bg-surface-elevated/70 border border-border/35 skeleton-shimmer motion-reduce:animate-none" />
                ) : (
                  <span className={cn(
                    "font-bold",
                    netPnlVal > 0 ? "text-green" : netPnlVal < 0 ? "text-red" : "text-text"
                  )}>
                    {netPnlVal >= 0 ? '+' : ''}${netPnlVal.toFixed(2)} ({netPnlVal >= 0 ? '+' : ''}{pnlPct.toFixed(2)}%)
                  </span>
                )}
              </div>
              <span className="text-border select-none hidden xs:inline" aria-hidden="true">·</span>
              <div className="flex items-center gap-1.5 shrink-0 hidden xs:flex">
                <span className="text-[10.5px] font-sans font-semibold text-dim">Pos</span>
                {coldUnhydrated ? (
                  <span aria-hidden="true" className="inline-block h-3 w-8 rounded bg-surface-elevated/70 border border-border/35 skeleton-shimmer motion-reduce:animate-none" />
                ) : (
                  <>
                    <span className="text-text font-bold">{openPositions.length}/{maxOpen}</span>
                    {openPositions.length > 0 && (
                      <span className={cn("text-[11px] font-bold", activePnlSum >= 0 ? "text-green" : "text-red")}>
                        ({activePnlSum >= 0 ? '+' : ''}${activePnlSum.toFixed(2)})
                      </span>
                    )}
                  </>
                )}
              </div>
              <span className="text-border select-none hidden sm:inline" aria-hidden="true">·</span>
              <div className="flex items-center gap-1.5 shrink-0 hidden sm:flex">
                <span className="text-[10.5px] font-sans font-semibold text-dim">Risk</span>
                {coldUnhydrated ? (
                  <span aria-hidden="true" className="inline-block h-3 w-8 rounded bg-surface-elevated/70 border border-border/35 skeleton-shimmer motion-reduce:animate-none" />
                ) : (
                  <span className="text-text font-bold">{liveRisk.toFixed(1)}%</span>
                )}
              </div>
              <span className="text-border select-none hidden md:inline" aria-hidden="true">·</span>
              <div className="flex items-center gap-1.5 shrink-0 hidden md:flex">
                <span className="text-[10.5px] font-sans font-semibold text-dim">Gate</span>
                <span className={cn("font-bold text-[11px]", gate === 'ACTIVE' ? "text-green" : "text-amber")}>
                  {gate}
                </span>
              </div>
            </div>
            ) : (
            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums font-semibold shrink-0 min-w-0 max-w-full">
              <div className="flex items-center gap-1.5 shrink-0">
                <PulseDot color={!visualResuming && !displayWsIssue ? "bg-green" : "bg-amber"} />
                <span className={cn("text-[11px] font-sans font-semibold whitespace-nowrap", !visualResuming && !displayWsIssue ? "text-dim" : "text-amber")}>
                  {displayWsIssue ? 'Reconnecting' : visualResuming ? 'Syncing Feed' : 'Stream Live'}
                </span>
              </div>
              <span className="text-border select-none shrink-0" aria-hidden="true">·</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10.5px] font-sans font-semibold text-dim">Gate</span>
                <span className={cn("font-bold text-[11px] whitespace-nowrap", gate === 'ACTIVE' ? "text-green" : "text-amber")}>
                  {gate}
                </span>
              </div>
              {subTitle && backAction && (
                <>
                  <span className="text-border select-none sm:hidden shrink-0" aria-hidden="true">·</span>
                  <span className="text-[11px] text-dim truncate sm:hidden font-sans min-w-0">
                    {subTitle}
                  </span>
                </>
              )}
            </div>
            )}
          </div>
  ) : null;

  return (
    <>
      <div
        ref={headerRef}
        role="region"
        aria-label={`${title} Header (${isScrolled ? 'Collapsed' : 'Expanded'})`}
        tabIndex={0}
        className={cn(
          "z-40 max-w-full overflow-x-clip outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset py-1 sm:py-1.5 px-2.5 sm:px-3 [overflow-anchor:none] transition-[background-color,border-color,box-shadow,border-radius] duration-200",
          hasSplitStickyMetrics ? "mb-0" : (mobileOneRow ? "mb-1.5 md:mb-2" : "mb-1.5 md:mb-2"),
          hasSplitStickyMetrics && !isScrolled ? "rounded-t-2xl" : "rounded-2xl",
          sticky && "sticky top-[3px] backdrop-blur-xl border-b",
          sticky && isScrolled
            ? "bg-background/95 border-border/60 shadow-md shadow-black/25"
            : "bg-background/70 border-border/35 shadow-none"
        )}
      >
        {/* ROW 1: Brand / Title / Navigation & Action Controls */}
        <div className={cn(
          "flex flex-row items-center justify-between gap-1.5 sm:gap-2 relative w-full max-w-full overflow-x-hidden min-h-[34px] sm:min-h-[34px] sm:h-[34px] min-w-0",
          mobileOneRow && "flex-nowrap min-h-[34px]"
        )}>
          {/* Left Side: Title, Icon and Badges */}
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
            {backAction && (
              <button
                type="button"
                onClick={backAction}
                aria-label="Go back"
                className={cn(
                  "hover:bg-surface border border-border/70 rounded-xl transition-all active:scale-95 group shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer flex items-center justify-center",
                  mobileOneRow ? "min-h-[34px] min-w-[34px] sm:min-h-[32px] sm:min-w-[32px] p-1" : "p-1.5"
                )}
              >
                <ChevronLeft size={16} className="text-dim group-hover:text-text" />
              </button>
            )}
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
              {Icon && (
                <div data-micro="25" className={cn(
                  "w-6 h-6 sm:w-7 sm:h-7 rounded-xl bg-accent/10 border border-accent/25 items-center justify-center shrink-0 transition-all",
                  mobileOneRow && backAction ? "hidden sm:flex" : "flex"
                )}>
                  <Icon size={14} className="text-accent" />
                </div>
              )}
              <div className="flex flex-col justify-center min-w-0 flex-1 h-[34px]">
                <div className={cn(
                  "flex items-center gap-1.5 sm:gap-2 min-w-0",
                  mobileOneRow ? "flex-nowrap" : "flex-wrap sm:flex-nowrap"
                )}>
                  <h1 className="font-bold tracking-tight truncate text-text min-w-0 leading-tight text-sm md:text-base">
                    {title}
                  </h1>
                  <div
                    data-micro="50"
                    className={cn(
                      "items-center gap-1.5 shrink-0 flex-nowrap",
                      mobileOneRow && backAction ? "hidden sm:flex" : "flex"
                    )}
                  >
                    {tradingMode === 'paper' && <PaperBadge />}
                    {tradingMode === 'testnet' && <DemoBadge />}
                    {tradingMode === 'live' && <LiveBadge />}
                    {tradingMode === 'backtest' && <BacktestBadge />}
                    <EcoBadge />
                  </div>
                </div>
                {subTitle && (
                  <div data-micro="50" className={cn(
                    "items-center gap-2 min-w-0 h-[14px] transition-opacity duration-200",
                    !backAction ? "flex" : "hidden sm:flex"
                  )}>
                    <p className="text-[11px] text-dim font-medium truncate leading-tight">
                      {subTitle}
                    </p>
                    {(displayWsIssue || visualResuming) && (
                      <div className="hidden sm:flex items-center gap-1.5 shrink-0 whitespace-nowrap">
                        <span className="text-[11px] font-semibold font-mono text-accent">
                          {displayWsIssue ? 'Reconnecting' : 'Resuming Feed…'}
                        </span>
                        {displayWsIssue && (
                          <button
                            onClick={() => window.location.reload()}
                            className="text-[11px] font-semibold font-mono text-amber hover:text-text underline transition-colors cursor-pointer"
                            aria-label="Retry connection"
                          >
                            Retry
                          </button>
                        )}
                        <PulseDot color="bg-accent" />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Side: View Mode Toggle + Children Action Items */}
          <div className={cn(
            "flex items-center gap-1.5 sm:gap-2 shrink-0 justify-end",
            mobileOneRow ? "flex-nowrap" : "flex-wrap sm:flex-nowrap"
          )}>
            <ViewModeSwitcher variant="popover" size="sm" showLabelsOnMobile />
            {children}
          </div>
        </div>

        {/* ROW 2 (Non-sticky inline mode) */}
        {!sticky && metricsStripContent && (
          <div className="w-full mt-1.5 pt-1 border-t border-border/20">
            {metricsStripContent}
          </div>
        )}
      </div>

      {/* ROW 2 (Sticky mode): Rendered in normal document flow directly beneath Row 1 so scrolling never mutates header height */}
      {hasSplitStickyMetrics && metricsStripContent && (
        <div
          className={cn(
            "relative w-full h-[26px] sm:h-[28px] mb-1.5 lg:mb-2 py-0.5 px-2.5 sm:px-3 flex items-center rounded-b-2xl border-b border-border/20 bg-background/60 transition-opacity duration-200 z-10 [overflow-anchor:none]",
            isScrolled ? "opacity-0 pointer-events-none" : "opacity-100"
          )}
        >
          {metricsStripContent}
        </div>
      )}

      {!hideAlertBar && !hideMetrics && (
        <AlertLogBar className="w-full mb-1.5 lg:mb-2" />
      )}
    </>
  )
}

// --- Modal Alert Ticker ---
export const ModalAlertTicker = React.memo(() => {
  const { alerts, updateStats } = useTradingStore(
    (state) => ({
      alerts: state.alerts,
      updateStats: state.updateStats,
    }),
    shallow
  )
  const [alertIndex, setAlertIndex] = React.useState(0)
  const [showDropdown, setShowDropdown] = React.useState(false)

  const newestAlert = alerts && alerts.length > 0 ? alerts[0] : null
  const [lastProcessedAlert, setLastProcessedAlert] = React.useState(null)
  const [triggerRippleKey, setTriggerRippleKey] = React.useState(0)

  // Programmatically auto-focus the newest alert and trigger visual ripple cues
  React.useEffect(() => {
    if (!newestAlert) {
      setLastProcessedAlert(null)
      return
    }
    const isNewId = !lastProcessedAlert || lastProcessedAlert.id !== newestAlert.id
    const isNewCount = lastProcessedAlert && lastProcessedAlert.id === newestAlert.id && (newestAlert.count || 1) > (lastProcessedAlert.count || 1)
    const isNewTs = lastProcessedAlert && lastProcessedAlert.id === newestAlert.id && newestAlert.ts !== lastProcessedAlert.ts

    if (isNewId || isNewCount || isNewTs) {
      setLastProcessedAlert({ id: newestAlert.id, count: newestAlert.count || 1, ts: newestAlert.ts, level: newestAlert.level })
      setAlertIndex(0)
      setTriggerRippleKey(prev => prev + 1)
    }
  }, [newestAlert, lastProcessedAlert])

  React.useEffect(() => {
    if (!alerts || alerts.length <= 1) {
      setAlertIndex(0)
      return
    }
    const interval = setInterval(() => {
      setAlertIndex(prev => (prev + 1) % alerts.length)
    }, 4000)
    return () => clearInterval(interval)
  }, [alerts])

  if (!alerts || alerts.length === 0) return null;

  const activeAlert = alerts[alertIndex % alerts.length];

  return (
    <div className={cn("relative flex items-center justify-center min-w-0 w-full px-4 py-2 border-b border-border/10 bg-surface/20 shrink-0 animate-in fade-in", showDropdown ? "z-50" : "z-30")}>
      <div className="relative w-full max-w-[540px]">
        <div
          onClick={() => setShowDropdown(!showDropdown)}
          className="group relative pointer-events-auto cursor-pointer flex items-center justify-between gap-2 px-3.5 py-1.5 bg-surface/80 hover:bg-surface border border-border hover:border-accent/40 rounded-full text-[11px] text-text w-full transition-all duration-300 select-none animate-in fade-in"
          title="Click to view all recent alerts"
        >
          {triggerRippleKey > 0 && (
            <AlertRipple key={triggerRippleKey} level={lastProcessedAlert?.level} />
          )}

          <div className="flex items-center min-w-0 flex-1 relative overflow-hidden h-[20px]">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeAlert.id + '-' + activeAlert.count}
                initial={{ y: 15, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: -15, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 350, damping: 25 }}
                className="flex items-center gap-1.5 min-w-0 w-full h-full"
              >
                <span className={cn(
                  "w-1.5 h-1.5 rounded-full shrink-0",
                  activeAlert.level === 'error' ? "bg-red" :
                  activeAlert.level === 'warn' ? "bg-amber" :
                  activeAlert.level === 'success' ? "bg-green" :
                  "bg-accent"
                )} />
                <span className="font-semibold shrink-0 text-[11px] text-text">
                  {activeAlert.title || 'Alert'}
                </span>
                <span className="text-border shrink-0" aria-hidden="true">·</span>
                <span className="font-medium truncate text-dim group-hover:text-text transition-colors">
                  {activeAlert.message}
                </span>
                {activeAlert.count > 1 && (
                  <span className="bg-surface-elevated px-1.5 py-0.5 rounded text-[10px] font-semibold text-text shrink-0 tabular-nums">x{activeAlert.count}</span>
                )}
                {alerts.length > 1 && (
                  <span className="text-[10.5px] font-semibold text-accent shrink-0 ml-auto tabular-nums">
                    +{alerts.length - 1} more
                  </span>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              const nextAlerts = alerts.filter(a => a.id !== activeAlert.id)
              updateStats({ alerts: nextAlerts })
              if (nextAlerts.length === 0) setShowDropdown(false)
            }}
            className="p-1 rounded text-dim hover:text-red hover:bg-surface-elevated transition-all shrink-0 focus-visible:ring-1 focus-visible:ring-red focus-visible:outline-none z-10 cursor-pointer"
            aria-label="Dismiss this alert"
          >
            <X size={12} />
          </button>
        </div>

        {/* Dropdown Overlay containing the exact alert history */}
        {showDropdown && (
          <>
            <div className="fixed inset-0 z-40 cursor-default" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowDropdown(false); }} />
            <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 bg-surface border border-border shadow-2xl rounded-2xl p-3 w-[min(20rem,calc(100vw-2rem))] max-h-56 overflow-y-auto no-scrollbar z-50 animate-in fade-in slide-in-from-top-2 pointer-events-auto">
              <div className="flex justify-between items-center mb-2 pb-1.5 border-b border-border/50">
                <span className="text-[11px] font-semibold text-dim">Recent Alerts ({alerts.length})</span>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); updateStats({ alerts: [] }); setShowDropdown(false); }}
                  className="text-[11px] font-semibold text-red hover:opacity-80 transition-opacity focus-visible:ring-1 focus-visible:ring-red focus-visible:outline-none rounded px-1.5 py-0.5 cursor-pointer"
                >
                  Clear All
                </button>
              </div>
              <div className="flex flex-col gap-1.5">
                {alerts.map(a => (
                  <div key={a.id} className="flex items-start justify-between gap-2 p-2.5 bg-background/60 hover:bg-background border border-border/50 rounded-xl transition-all">
                    <div className="min-w-0 flex-1 text-[11px]">
                      <div className="flex items-center gap-1.5 font-semibold text-text">
                        <span className={cn(
                          "w-1.5 h-1.5 rounded-full shrink-0",
                          a.level === 'error' ? "bg-red" :
                          a.level === 'warn' ? "bg-amber" :
                          a.level === 'success' ? "bg-green" :
                          "bg-accent"
                        )} />
                        {a.title || 'System Alert'}
                        {a.count > 1 && <span className="text-[10px] bg-surface-elevated px-1.5 py-0.5 rounded text-text font-mono">x{a.count}</span>}
                      </div>
                      <p className="font-medium text-dim mt-0.5 leading-normal break-words">{a.message}</p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        const nextAlerts = alerts.filter(item => item.id !== a.id)
                        updateStats({ alerts: nextAlerts })
                        if (nextAlerts.length === 0) setShowDropdown(false)
                      }}
                      className="p-1.5 rounded text-dim hover:text-red hover:bg-surface-elevated transition-all shrink-0 focus-visible:ring-1 focus-visible:ring-red focus-visible:outline-none cursor-pointer"
                      aria-label="Dismiss"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
})
ModalAlertTicker.displayName = 'ModalAlertTicker'

// --- Copy Button ---
export const CopyButton = React.memo(({ value, getValue, className, tooltip = "Copy", successTooltip = "Copied!" }) => {
  const [copied, setCopied] = React.useState(false)

  const handleCopy = async (e) => {
    e.stopPropagation()
    try {
      // `getValue` defers expensive serialization until the user actually clicks copy,
      // avoiding e.g. cloning/stringifying a large config object on every parent render.
      const text = typeof getValue === 'function' ? getValue() : value
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      console.error('Failed to copy text: ', err)
    }
  }

  return (
    <Tooltip content={copied ? successTooltip : tooltip}>
      <button
        type="button"
        data-micro="25"
        onClick={handleCopy}
        className={cn(
          "p-1.5 rounded-md transition-all active:scale-90 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
          copied ? "text-green bg-green/10" : "text-dim hover:text-text hover:bg-white/5",
          className
        )}
        aria-label={copied ? successTooltip : tooltip}
      >
        {copied ? <CheckCircle2 size={14} /> : <Copy size={14} />}
      </button>
    </Tooltip>
  )
})

// --- Charts ---
export const Sparkline = SparklineChart;
export const CandlestickChart = CandlestickChartBase;

// --- Global Toaster & Toast Item ---
export const ToastItem = React.memo(React.forwardRef(({ alert, onDismiss }, ref) => {
  const [isPaused, setIsPaused] = React.useState(false)
  const duration = alert.id?.startsWith('playwright-') ? 60000 : (alert.level === 'error' ? 10000 : 6000) // Test toasts stay 60s, error 10s, others 6s
  const remainingTimeRef = React.useRef(duration)
  const startedAtRef = React.useRef(Date.now())

  // Reset countdown if the alert ts updates (due to debouncing count increment)
  React.useEffect(() => {
    remainingTimeRef.current = duration
    startedAtRef.current = Date.now()
  }, [alert.ts, duration])

  React.useEffect(() => {
    if (isPaused) return undefined

    startedAtRef.current = Date.now()
    const remaining = Math.max(0, remainingTimeRef.current)
    if (remaining <= 0) {
      onDismiss(alert.id)
      return undefined
    }

    const timer = setTimeout(() => {
      remainingTimeRef.current = 0
      onDismiss(alert.id)
    }, remaining)

    return () => {
      clearTimeout(timer)
      const elapsed = Date.now() - startedAtRef.current
      remainingTimeRef.current = Math.max(0, remainingTimeRef.current - elapsed)
    }
  }, [isPaused, alert.id, alert.ts, onDismiss, duration])

  const configByLevel = {
    success: {
      colorClass: "bg-green/10 border-green/20 shadow-[0_0_20px_rgba(0,229,160,0.06)]",
      accentClass: "bg-green",
      iconColor: "text-green",
      icon: CheckCircle2,
      role: "status"
    },
    error: {
      colorClass: "bg-red/10 border-red/20 shadow-[0_0_20px_rgba(255,68,102,0.06)]",
      accentClass: "bg-red",
      iconColor: "text-red",
      icon: AlertCircle,
      role: "alert"
    },
    warn: {
      colorClass: "bg-amber/10 border-amber/20 shadow-[0_0_20px_rgba(245,166,35,0.06)]",
      accentClass: "bg-amber",
      iconColor: "text-amber",
      icon: AlertTriangle,
      role: "alert"
    },
    warning: {
      colorClass: "bg-amber/10 border-amber/20 shadow-[0_0_20px_rgba(245,166,35,0.06)]",
      accentClass: "bg-amber",
      iconColor: "text-amber",
      icon: AlertTriangle,
      role: "alert"
    },
    info: {
      colorClass: "bg-accent/10 border-accent/20 shadow-[0_0_20px_rgba(91,111,255,0.06)]",
      accentClass: "bg-accent",
      iconColor: "text-accent",
      icon: Info,
      role: "status"
    }
  }

  const config = configByLevel[alert.level] || configByLevel.info
  const IconComponent = config.icon

  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0, y: -20, scale: 0.95, x: 20 }}
      animate={{ opacity: 1, y: 0, scale: 1, x: 0 }}
      exit={{ opacity: 0, scale: 0.9, x: 50, transition: { duration: 0.15 } }}
      transition={{ type: "spring", stiffness: 350, damping: 30 }}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={() => setIsPaused(false)}
      role={config.role}
      aria-live={config.role === "alert" ? "assertive" : "polite"}
      className={cn(
        "pointer-events-auto relative overflow-hidden flex flex-col w-full min-w-[320px] max-w-[400px]",
        "bg-surface/90 border backdrop-blur-md rounded-2xl transition-all duration-300",
        config.colorClass
      )}
    >
      <div className="flex gap-3 p-4 items-start relative z-10">
        {/* Left Side: Icon */}
        <div className={cn("w-7 h-7 rounded-lg bg-surface-elevated/80 flex items-center justify-center shrink-0 border border-border/50", config.iconColor)}>
          <IconComponent size={15} />
        </div>

        {/* Center: Title and Message */}
        <div className="flex-grow min-w-0 pr-1 select-text">
          <div className="flex items-center gap-1.5 flex-wrap">
            <h4 className="text-xs font-bold text-text leading-tight truncate">
              {alert.title || (alert.level === 'error' ? 'Error' : 'System Notice')}
            </h4>
            <AnimatePresence mode="popLayout">
              {alert.count > 1 && (
                <motion.span
                  key={alert.count}
                  initial={{ scale: 0.6, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.6, opacity: 0 }}
                  className="bg-surface-elevated text-text border border-border px-1.5 py-0.5 rounded-full text-[10px] font-semibold shrink-0 leading-none min-w-[18px] text-center tabular-nums"
                >
                  x{alert.count}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
          <p className="text-xs font-medium text-dim mt-1 leading-relaxed break-words max-h-24 overflow-y-auto no-scrollbar">
            {alert.message}
          </p>
        </div>

        {/* Right Side: Accessible Close Button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onDismiss(alert.id)
          }}
          className={cn(
            "p-1.5 rounded-lg transition-all shrink-0 text-dim hover:text-red hover:bg-surface-elevated",
            "focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
          )}
          aria-label={`Dismiss notification: ${alert.title || ''}`}
        >
          <X size={14} />
        </button>
      </div>

      {/* Bottom Progress Bar: GPU-composited CSS scaleX drain, paused on hover/focus */}
      <div className="h-[2px] w-full bg-border/40 absolute bottom-0 left-0 right-0 z-20 overflow-hidden">
        <div
          key={`${alert.id}-${alert.ts ?? 0}`}
          className={cn("h-full w-full origin-left toast-progress-drain", config.accentClass)}
          style={{
            animationDuration: `${duration}ms`,
            animationPlayState: isPaused ? 'paused' : 'running',
          }}
        />
      </div>
    </motion.div>
  )
}))
ToastItem.displayName = 'ToastItem'

export const GlobalToaster = React.memo(() => {
  return null;
})
GlobalToaster.displayName = 'GlobalToaster'
