import React, { useState, useId, useMemo, useRef, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X, Plus, Save, FolderOpen, Search, Settings2, ShieldCheck, CheckCircle2, Check, Zap, XCircle, Activity, LayoutGrid, Briefcase, TrendingUp, Target, Info, AlertTriangle, Sparkles, ChevronDown, ChevronRight, Layers, SlidersHorizontal, MoreHorizontal, Lock } from 'lucide-react'
import { cn, Btn, Tooltip, VisuallyHidden } from '../ui/primitives'
import { SmoothCollapse, MotionSegmentedPill } from '../ui/SmoothMotion'
import * as Switch from '@radix-ui/react-switch'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { InlineSearchBar, InlineSearchTrigger } from '../InlineExpandableSearch'
import { useTradingStore } from '../../store/trading'
import { CONFIG_LIMITS } from '../../constants/configLimits'
import { groupSignalsForDisplay } from '../../utils/entrySignalGroups.js'
import {
  EMPTY_ARRAY,
  TAB_ERROR_MAP,
  TOOLTIPS,
} from './configConstants'

export const InfoHelpButton = React.memo(({ open, onToggle, label = 'details', className }) => (
  <button
    type="button"
    onClick={(e) => {
      e.stopPropagation();
      onToggle?.();
    }}
    aria-expanded={!!open}
    aria-label={`Toggle info for ${label}`}
    title={`Toggle info for ${label}`}
    className={cn(
      "p-1 rounded-md transition-colors shrink-0 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-accent",
      open ? "text-accent bg-accent/15" : "text-dim/70 hover:text-accent hover:bg-white/5",
      className
    )}
  >
    <Info size={12} />
  </button>
));
InfoHelpButton.displayName = 'InfoHelpButton';

export const InfoDropdownBox = React.memo(({ children, className }) => (
  <div className={cn("px-2.5 py-2 bg-background/75 border border-border/60 rounded-lg text-[11px] sm:text-[10px] text-dim font-medium leading-relaxed text-left animate-in fade-in duration-150", className)}>
    {children}
  </div>
));
InfoDropdownBox.displayName = 'InfoDropdownBox';

export const CollapsibleHelpTitle = React.memo(({
  title,
  helpText,
  icon: ItemIcon,
  titleClassName,
  className,
  badge,
  action,
  headerClassName,
}) => {
  const [open, setOpen] = useState(false);
  return (
    <div className={cn("flex flex-col text-left min-w-0", action && "w-full", className)}>
      <div className={cn("flex items-center gap-1.5 min-w-0", action && "justify-between gap-3", headerClassName)}>
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {ItemIcon && <ItemIcon size={12} className="shrink-0" />}
          <span className={cn("text-xs font-bold text-text leading-snug break-words", titleClassName)}>{title}</span>
          {badge}
          {helpText && <InfoHelpButton open={open} onToggle={() => setOpen(v => !v)} label={typeof title === 'string' ? title : 'details'} />}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {open && helpText && (
        <InfoDropdownBox className={cn("mt-1.5", action ? "w-full" : "max-w-xl")}>
          {helpText}
        </InfoDropdownBox>
      )}
    </div>
  );
});
CollapsibleHelpTitle.displayName = 'CollapsibleHelpTitle';

export const CollapsibleSection = ({ id, icon: Icon, title, subtitle, children, isOpen, onToggle, hasError = false, errorCount = 0, onInteract, dragHandle = null, isDragging = false }) => {
  const [showInfo, setShowInfo] = useState(false);
  return (
    <section
      id={id}
      aria-invalid={hasError}
      onFocusCapture={onInteract}
      className={cn(
        "rounded-xl border shadow-sm overflow-hidden transition-[background-color,border-color,box-shadow] duration-200",
        isDragging
          ? "border-accent/60 bg-surface shadow-lg"
          : hasError
            ? "border-red/60 bg-red/[0.03]"
            : "bg-background/60 border-border/80"
      )}
    >
      <div className="w-full flex items-center justify-between gap-2 p-2.5 hover:bg-white/[0.02] transition-colors group">
        {dragHandle}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={isOpen}
          aria-invalid={hasError}
          className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
        >
          <div className={cn(
            "w-6 h-6 rounded-md flex items-center justify-center shrink-0",
            hasError ? "bg-red/15 text-red" : "bg-accent/10 text-accent"
          )}>
            <Icon size={14} />
          </div>
          <h3 className={cn("text-xs font-bold uppercase tracking-tight truncate", hasError && "text-red")}>{title}</h3>
          {hasError && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-red tabular-nums shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-red animate-pulse" aria-hidden="true" />
              {errorCount > 0 ? `${errorCount} ${errorCount === 1 ? 'error' : 'errors'}` : 'Error'}
            </span>
          )}
        </button>
        <div className="flex items-center gap-1.5 shrink-0">
          {subtitle && (
            <InfoHelpButton
              open={showInfo}
              onToggle={() => setShowInfo(v => !v)}
              label={title}
            />
          )}
          <button
            type="button"
            onClick={onToggle}
            aria-label={`Toggle ${title}`}
            aria-expanded={isOpen}
            className={cn(
              "w-6 h-6 rounded-md border flex items-center justify-center transition-[transform,color,border-color,background-color] duration-200 cursor-pointer",
              hasError
                ? "border-red/40 text-red hover:border-red"
                : "border-border/40 text-dim group-hover:border-accent/40 group-hover:text-accent",
              isOpen && (hasError ? "rotate-180 bg-red/10 border-red/50 text-red" : "rotate-180 bg-accent/5 border-accent/20 text-accent")
            )}
          >
            <ChevronDown size={14} />
          </button>
        </div>
      </div>
      {subtitle && showInfo && (
        <div className="px-2.5 pb-2.5">
          <InfoDropdownBox>{subtitle}</InfoDropdownBox>
        </div>
      )}
      <SmoothCollapse isOpen={isOpen} duration={0.24} innerClassName="p-2.5 sm:p-3 pt-0 border-t border-border/5">
        {children}
      </SmoothCollapse>
    </section>
  );
};

export const SignalListWithCollapse = React.memo(({
  signals,
  activeSet,
  commonSet,
  renderCard,
  grouped = false,
  onTrimExclusiveGroup = null
}) => {
  const [showAll, setShowAll] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState(() => (activeSet.size > 0 ? 'active' : 'all')); // 'all' | 'active' | 'regime' | 'momentum' | 'trend' | 'breakout'

  const categories = [
    { id: 'all', label: `All (${signals.length})` },
    { id: 'active', label: `Active (${activeSet.size})` },
    { id: 'regime', label: 'Regime' },
    { id: 'momentum', label: 'Momentum' },
    { id: 'trend', label: 'Trend' },
    { id: 'breakout', label: 'Breakout' },
  ];

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredSignals = useMemo(() => {
    return signals.filter(([key, label, desc]) => {
      // Search always runs globally across every available signal, even when Active or a category tab is selected.
      if (normalizedQuery) {
        return (
          label.toLowerCase().includes(normalizedQuery) ||
          desc.toLowerCase().includes(normalizedQuery) ||
          key.toLowerCase().includes(normalizedQuery)
        );
      }

      if (categoryFilter === 'active') {
        return activeSet.has(key);
      }
      if (categoryFilter === 'regime') {
        return [
          'efficiency_ratio',
          'vwap_filter',
          'adx',
          'choppiness',
          'ema_slope',
          'atr_percentile',
          'relative_volume',
          'noise_band',
        ].includes(key);
      }
      if (categoryFilter === 'momentum') {
        return (
          key.includes('momentum') ||
          key.includes('macd') ||
          key.includes('engulfing') ||
          key === 'relative_volume'
        );
      }
      if (categoryFilter === 'trend') {
        return (
          key.includes('ema') ||
          key.includes('ma') ||
          key.includes('supertrend') ||
          key === 'adx' ||
          key === 'vwap_filter' ||
          key === 'efficiency_ratio' ||
          key === 'choppiness'
        );
      }
      if (categoryFilter === 'breakout') {
        return (
          key.includes('breakout') ||
          key.includes('knife') ||
          key === 'noise_band' ||
          key === 'atr_percentile'
        );
      }
      return true;
    });
  }, [signals, normalizedQuery, categoryFilter, activeSet]);

  const sorted = [...filteredSignals].sort((a, b) => {
    const aActive = activeSet.has(a[0]);
    const bActive = activeSet.has(b[0]);
    if (aActive !== bActive) return aActive ? -1 : 1;
    const aCommon = commonSet.has(a[0]);
    const bCommon = commonSet.has(b[0]);
    if (aCommon !== bCommon) return aCommon ? -1 : 1;
    return 0;
  });

  const isFiltering = Boolean(normalizedQuery || categoryFilter !== 'all');
  const commonOrActiveSignals = sorted.filter(s => activeSet.has(s[0]) || commonSet.has(s[0]));
  const visibleSignals = (showAll || isFiltering) ? sorted : commonOrActiveSignals;
  const hiddenCount = sorted.length - visibleSignals.length;
  const collapsibleCount = sorted.length - commonOrActiveSignals.length;
  const inactiveTotal = signals.length - visibleSignals.length;

  return (
    <div className="flex flex-col gap-3">
      {/* Single-Row Expandable Inline Search & Category Toolbar */}
      <div className="bg-surface/40 px-2 py-1.5 rounded-xl border border-border/50">
        {searchOpen ? (
          <InlineSearchBar
            size="sm"
            value={searchQuery}
            onChange={setSearchQuery}
            onClose={() => setSearchOpen(false)}
            placeholder="Search all signals (e.g. VWAP, ER, ADX, MACD)..."
            ariaLabel="Search signals"
            testId="signals-search-expanded-bar"
            doneTestId="signals-search-done-btn"
          />
        ) : (
          <div className="flex items-center gap-1.5 min-h-[36px] sm:min-h-[32px]">
            <InlineSearchTrigger
              size="sm"
              value={searchQuery}
              onOpen={() => setSearchOpen(true)}
              onClear={() => setSearchQuery('')}
              ariaLabel="Search signals"
              title="Search signals"
              testId="signals-search-open-btn"
            />
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar flex-1 min-w-0">
              {categories.map(c => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    if (searchQuery) setSearchQuery('');
                    setCategoryFilter(c.id);
                  }}
                  className={cn(
                    "min-h-[32px] sm:min-h-0 sm:h-7 px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all whitespace-nowrap cursor-pointer shrink-0",
                    !normalizedQuery && categoryFilter === c.id
                      ? "bg-accent/15 border border-accent/35 text-accent font-black"
                      : "bg-surface/50 border border-border/35 text-dim hover:text-text"
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {grouped ? (
        <div className="flex flex-col gap-3">
          {groupSignalsForDisplay(visibleSignals, activeSet).map((group) => {
            const activeCount = group.activeItems.length;
            const hasConflict = group.exclusive && activeCount > 1;
            const activeLabel = activeCount === 1 ? group.activeItems[0][1] : null;
            return (
              <div
                key={group.id}
                data-signal-group={group.id}
                data-exclusive={group.exclusive ? 'true' : 'false'}
                className={cn(
                  "rounded-xl border p-2.5 sm:p-3 flex flex-col gap-2 transition-colors",
                  hasConflict
                    ? "border-amber/40 bg-amber/[0.03]"
                    : group.exclusive
                      ? "border-border/60 bg-surface/25"
                      : "border-border/40 bg-surface/15"
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-border/40">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[11px] font-bold text-text tracking-tight truncate">
                      {group.label}
                    </span>
                    <span className={cn(
                      "text-[10px] font-semibold uppercase tracking-wider shrink-0",
                      hasConflict ? "text-amber" : group.exclusive ? "text-accent/90" : "text-dim"
                    )}>
                      {group.exclusive ? 'Pick 1' : 'Multi'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {hasConflict ? (
                      <>
                        <span className="text-[10px] font-semibold text-amber">
                          {activeCount} active
                        </span>
                        {typeof onTrimExclusiveGroup === 'function' && (
                          <button
                            type="button"
                            onClick={() => onTrimExclusiveGroup(group.id, group.activeItems[0][0])}
                            className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber/15 text-amber border border-amber/30 hover:bg-amber/25 transition-colors cursor-pointer"
                            title={`Keep ${group.activeItems[0][1]} and disable the other ${activeCount - 1} in ${group.label}`}
                          >
                            Keep 1
                          </button>
                        )}
                      </>
                    ) : group.exclusive ? (
                      <span className={cn("text-[10px] font-semibold truncate max-w-[160px]", activeLabel ? "text-accent" : "text-dim/70")}>
                        {activeLabel || 'Off'}
                      </span>
                    ) : activeCount > 0 ? (
                      <span className="text-[10px] font-semibold text-accent">
                        {activeCount} active
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
                  {group.items.map(signal => renderCard(signal, {
                    exclusive: group.exclusive,
                    hasConflict,
                    groupId: group.id,
                  }))}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {visibleSignals.map(signal => renderCard(signal))}
        </div>
      )}

      {visibleSignals.length === 0 && (
        <div className="p-6 text-center text-xs text-dim bg-surface/30 rounded-xl border border-dashed border-border/40 font-medium">
          No matching signals found for "{searchQuery || categoryFilter}"
        </div>
      )}

      {categoryFilter === 'active' && !normalizedQuery && inactiveTotal > 0 && (
        <button
          type="button"
          onClick={() => {
            setCategoryFilter('all');
            setShowAll(true);
          }}
          className="py-2.5 px-3 bg-surface/60 hover:bg-surface border border-border/80 rounded-xl text-[10px] font-black uppercase tracking-wider text-dim hover:text-text transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
        >
          <span>Browse all {signals.length} signals ({inactiveTotal} more available)</span>
          <ChevronDown size={12} />
        </button>
      )}

      {hiddenCount > 0 && !showAll && !isFiltering && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="py-2.5 px-3 bg-surface/60 hover:bg-surface border border-border/80 rounded-xl text-[10px] font-black uppercase tracking-wider text-dim hover:text-text transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
        >
          <span>Show {hiddenCount} more inactive signals</span>
          <ChevronDown size={12} />
        </button>
      )}
      {showAll && collapsibleCount > 0 && !isFiltering && (
        <button
          type="button"
          onClick={() => setShowAll(false)}
          className="py-2.5 px-3 bg-surface/60 hover:bg-surface border border-border/80 rounded-xl text-[10px] font-black uppercase tracking-wider text-dim hover:text-text transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
        >
          <span>Show less</span>
          <ChevronDown size={12} className="rotate-180" />
        </button>
      )}
    </div>
  );
});
SignalListWithCollapse.displayName = 'SignalListWithCollapse';

export const SectionHeader = React.memo(({ icon: Icon, title, subtitle, className }) => {
  const [showInfo, setShowInfo] = useState(false);
  return (
    <div className={cn("flex flex-col gap-1.5 mb-2", className)}>
      <div className="flex items-center gap-2">
        <div className="w-6 h-6 rounded-md bg-accent/10 flex items-center justify-center text-accent shrink-0">
          <Icon size={14} />
        </div>
        <div className="flex items-center gap-1.5 text-left min-w-0">
          <h3 className="text-xs font-bold uppercase tracking-tight truncate">{title}</h3>
          {subtitle && (
            <InfoHelpButton
              open={showInfo}
              onToggle={() => setShowInfo(v => !v)}
              label={title}
            />
          )}
        </div>
      </div>
      {subtitle && showInfo && (
        <InfoDropdownBox>{subtitle}</InfoDropdownBox>
      )}
    </div>
  );
})
SectionHeader.displayName = 'SectionHeader'

export const CollapsibleInfoCard = React.memo(({ icon: Icon = Info, title, children, className }) => {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className={cn("flex flex-col gap-1.5 my-3", className)}>
      <button
        type="button"
        onClick={() => setIsOpen(v => !v)}
        className="flex items-center gap-2 px-3 py-2 bg-surface/50 hover:bg-surface border border-border/60 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer w-full justify-between shadow-xs text-accent"
      >
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 rounded-md bg-accent/10 flex items-center justify-center text-accent">
            <Icon size={13} />
          </div>
          <span>{title}</span>
        </div>
        <div className="flex items-center gap-1.5 text-dim font-bold">
          <span>{isOpen ? 'Hide Guide' : 'View Guide'}</span>
          <ChevronDown size={14} className={cn("transition-transform duration-200", isOpen && "rotate-180")} />
        </div>
      </button>
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="p-3.5 bg-background/60 border border-border/50 rounded-xl flex flex-col gap-3 text-left animate-in fade-in duration-200">
              {children}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
CollapsibleInfoCard.displayName = 'CollapsibleInfoCard';

export const Toggle = React.memo(({ value, onChange, label, color = "bg-accent" }) => {
  const isChecked = value === true || value === 'true' || value === 1 || value === '1';
  return (
    <label className="flex items-center gap-3 cursor-pointer group">
      <Switch.Root checked={isChecked} onCheckedChange={onChange} className={cn("relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none focus-visible:ring-offset-1 focus-visible:ring-offset-surface", isChecked ? color : "bg-border")}>
        <Switch.Thumb className={cn("pointer-events-none block h-5 w-5 rounded-full bg-white shadow-lg ring-0 transition-transform", isChecked ? "translate-x-5" : "translate-x-0.5")} />
      </Switch.Root>
      {label && <span className={cn("text-xs font-bold transition-colors", isChecked ? "text-text" : "text-dim group-hover:text-dim/80")}>{label}</span>}
    </label>
  );
})
Toggle.displayName = 'Toggle'

export const Chip = React.forwardRef(({ active, onClick, children, activeClass = "border-accent text-accent bg-accent/10", className, ...props }, ref) => (
  <button ref={ref} type="button" onClick={onClick} aria-pressed={active} className={cn("px-3 py-1.5 rounded-md border text-[11px] font-bold tracking-wider transition-all focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none", active ? activeClass : "border-border text-dim hover:border-dim/50", className)} {...props}>{children}</button>
))
Chip.displayName = 'Chip'

export const ConfigField = React.memo(({ label, id, name, type, value, onChange, error, warning, opts, attrs, helpText, className }) => {
  // BOLT-PERF: Local-Sync pattern with debounced idle commit + iOS blur safety.
  // Maintains instant local state while typing and commits safely on pause, blur, or Enter.
  const [localValue, setLocalValue] = useState(value ?? '');
  const [showHelp, setShowHelp] = useState(false);
  const isFocusedRef = useRef(false);
  const commitTimerRef = useRef(null);

  const { tooltip: attrTooltip, helpText: attrHelpText, wrapperClassName, ...cleanAttrs } = attrs || {};
  const resolvedHelp = helpText || attrHelpText || attrTooltip || null;

  useEffect(() => {
    if (!isFocusedRef.current) {
      setLocalValue(value ?? '');
    }
  }, [value]);

  useEffect(() => () => {
    if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
  }, []);

  const commit = React.useCallback((rawVal) => {
    const candidate = rawVal !== undefined ? rawVal : localValue;
    const val = type === 'number' ? Number(candidate) : candidate;
    if (type === 'number' && (candidate === '' || Number.isNaN(val))) return;
    if (val !== value) {
      onChange(name, val);
    }
  }, [localValue, name, onChange, type, value]);

  const handleChange = (e) => {
    const nextRaw = e.target.value;
    setLocalValue(nextRaw);
    if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
    // Avoid overwriting mid-decimal typing like "2." or "-"; commit cleanly once settled
    const isPartialNumeric = type === 'number' && (nextRaw === '' || /[.\-]$/.test(nextRaw));
    if (!isPartialNumeric) {
      commitTimerRef.current = setTimeout(() => {
        commit(nextRaw);
      }, 280);
    }
  };

  const handleSelectChange = (e) => {
    const val = type === 'number' ? Number(e.target.value) : e.target.value;
    onChange(name, val);
  };

  const resolvedInputMode = attrs?.inputMode ?? (type === 'number' ? 'decimal' : undefined);
  const resolvedEnterKeyHint = attrs?.enterKeyHint ?? (type === 'number' || type === 'text' ? 'next' : undefined);

  return (
    <div className={cn("flex flex-col gap-1.5 sm:gap-1 group/field min-w-0", wrapperClassName, className)}>
      <div className="flex justify-between items-center gap-1.5 min-w-0">
        <div className="flex items-center gap-1 min-w-0">
          <label
            htmlFor={id}
            title={label}
            className="text-[10px] sm:text-[9.5px] text-dim group-hover/field:text-accent font-bold sm:font-black tracking-wide sm:tracking-wider uppercase leading-tight transition-colors break-words sm:truncate"
          >
            {label}
          </label>
          {resolvedHelp && (
            <InfoHelpButton
              open={showHelp}
              onToggle={() => setShowHelp(v => !v)}
              label={label}
              className="p-0.5"
            />
          )}
        </div>
        {error && <span role="alert" className="text-[9px] text-red font-bold uppercase shrink-0">{error}</span>}
        {warning && !error && <span role="alert" className="text-[9px] text-amber font-bold uppercase shrink-0">{warning}</span>}
      </div>
      {Array.isArray(opts) ? (
        <div className="relative w-full">
          <select
            id={id}
            value={localValue ?? ''}
            {...cleanAttrs}
            onChange={handleSelectChange}
            className="bg-surface/90 border border-border/80 rounded-lg pl-2.5 pr-7 py-1.5 sm:py-1 min-h-[36px] sm:min-h-[32px] text-xs font-bold text-text focus:border-accent focus:ring-1 focus:ring-accent/30 outline-none appearance-none transition-all cursor-pointer hover:border-border-hover w-full truncate"
          >
            {opts.map((o) => {
              const val = typeof o === 'string' ? o : o?.value;
              const lbl = typeof o === 'string' ? o : o?.label;
              return <option key={val} value={val}>{lbl}</option>;
            })}
          </select>
          <ChevronDown size={13} aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-dim/80" />
        </div>
      ) : (
        <input
          id={id}
          type={type}
          inputMode={resolvedInputMode}
          enterKeyHint={resolvedEnterKeyHint}
          autoCapitalize={type === 'text' && cleanAttrs?.autoCapitalize === undefined ? 'none' : cleanAttrs?.autoCapitalize}
          autoCorrect={type === 'text' && cleanAttrs?.autoCorrect === undefined ? 'off' : cleanAttrs?.autoCorrect}
          value={localValue ?? ''}
          {...cleanAttrs}
          onFocus={(e) => {
            isFocusedRef.current = true;
            cleanAttrs?.onFocus?.(e);
          }}
          onChange={handleChange}
          onBlur={(e) => {
            isFocusedRef.current = false;
            if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
            commit(e.target.value);
            cleanAttrs?.onBlur?.(e);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
              commit(e.currentTarget.value);
              if (typeof window !== 'undefined' && window.innerWidth < 768) {
                e.currentTarget.blur();
              }
            }
            cleanAttrs?.onKeyDown?.(e);
          }}
          className="bg-surface/90 border border-border/80 rounded-lg px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-[32px] text-xs font-mono font-bold text-text focus:border-accent focus:ring-1 focus:ring-accent/30 outline-none transition-all hover:border-border-hover w-full tabular-nums"
        />
      )}
      {showHelp && resolvedHelp && (
        <InfoDropdownBox className="mt-0.5 w-full">{resolvedHelp}</InfoDropdownBox>
      )}
    </div>
  );
})
ConfigField.displayName = 'ConfigField'

const getMaxOptionLabelLength = (opts) => {
  if (!Array.isArray(opts) || opts.length === 0) return 0;
  return opts.reduce((max, o) => {
    const lbl = typeof o === 'string' ? o : (o?.label || '');
    return Math.max(max, String(lbl).length);
  }, 0);
};

export const getSignalParamFieldSpan = (field, { compact = false } = {}) => {
  const labelLen = String(field?.label || '').length;
  const isSelect = Array.isArray(field?.opts);
  const maxOptLen = isSelect ? getMaxOptionLabelLength(field.opts) : 0;

  // Mobile (< sm, 2-col grid): selects & long-label inputs span full width to avoid label/value clipping;
  // compact numeric fields pair 2-up for fast tuning.
  const mobileWide = isSelect || labelLen > 16;

  // Web (sm/md/lg multi-col grid): wide-prose selects & long labels span 2 columns so full text stays visible;
  // compact inputs & short selects pack densely 3-4 across.
  const desktopWide = maxOptLen > 20 || labelLen > 22;

  if (compact) {
    if (mobileWide && desktopWide) return 'col-span-2 sm:col-span-2 lg:col-span-2';
    if (mobileWide) return 'col-span-2 sm:col-span-1';
    if (desktopWide) return 'col-span-2 sm:col-span-2 lg:col-span-2';
    return 'col-span-1';
  }

  if (mobileWide && desktopWide) return 'col-span-2 md:col-span-2';
  if (mobileWide) return 'col-span-2 sm:col-span-1';
  if (desktopWide) return 'col-span-2 md:col-span-2';
  return 'col-span-1';
};

export const SignalParamsGrid = React.memo(({
  schema,
  cfg,
  errors,
  setField,
  tooltips = TOOLTIPS,
  onInputFocus,
  idPrefix = 'config',
  accentColor = 'bg-accent',
  compact = false,
  ConfigFieldComponent = ConfigField,
  ToggleComponent = Toggle,
}) => {
  if (!Array.isArray(schema) || schema.length === 0) return null;

  const valueFields = schema.filter((f) => f.type !== 'boolean');
  const booleanFields = schema.filter((f) => f.type === 'boolean');
  const allShortBooleans = booleanFields.length >= 3 && booleanFields.every((f) => String(f.label || '').length <= 18);

  return (
    <div className={cn("flex flex-col min-w-0", compact ? "gap-2.5 pt-2.5" : "gap-3.5 sm:gap-4")}>
      {valueFields.length > 0 && (
        <div
          data-param-grid="values"
          className={cn(
            "grid grid-cols-2 min-w-0",
            compact
              ? "sm:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-3"
              : "sm:grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4"
          )}
        >
          {valueFields.map((field) => {
            const tooltipText = field.tooltip || tooltips?.[field.baseParamKey];
            const spanClass = getSignalParamFieldSpan(field, { compact });
            return (
              <ConfigFieldComponent
                key={field.key}
                id={`${idPrefix}-${field.key}`}
                name={field.key}
                label={field.label}
                type={field.type}
                value={cfg[field.key] !== undefined ? cfg[field.key] : field.defaultValue}
                onChange={setField}
                error={errors?.[field.key]}
                warning={errors?.[`${field.key}_warn`]}
                opts={field.opts}
                helpText={tooltipText}
                className={spanClass}
                attrs={{ ...field.attrs, onFocus: onInputFocus }}
              />
            );
          })}
        </div>
      )}

      {booleanFields.length > 0 && (
        <div
          data-param-grid="booleans"
          className={cn(
            valueFields.length > 0 && "pt-2.5 sm:pt-3 border-t border-border/30",
            "flex flex-col divide-y divide-border/30 rounded-xl border border-border/45 bg-surface/35 overflow-hidden",
            "sm:grid sm:gap-2.5 sm:divide-y-0 sm:rounded-none sm:border-0 sm:bg-transparent sm:overflow-visible sm:items-start",
            allShortBooleans ? "sm:grid-cols-2 lg:grid-cols-3" : "sm:grid-cols-2"
          )}
        >
          {booleanFields.map((field) => {
            const tooltipText = field.tooltip || tooltips?.[field.baseParamKey];
            const checked = cfg[field.key] !== undefined ? cfg[field.key] === true : field.defaultValue;
            return (
              <div
                key={field.key}
                className={cn(
                  "px-3 py-2.5 min-w-0 transition-colors",
                  "sm:rounded-xl sm:border sm:border-border/50 sm:bg-surface/30 sm:hover:border-border/80 sm:px-3 sm:py-2"
                )}
              >
                <CollapsibleHelpTitle
                  title={field.label}
                  titleClassName={cn(
                    compact
                      ? "text-[11px] font-semibold text-text/90 tracking-normal normal-case"
                      : "text-[11px] sm:text-[10px] text-text/90 sm:text-dim font-semibold sm:font-black sm:tracking-wider sm:uppercase"
                  )}
                  helpText={tooltipText}
                  action={
                    <ToggleComponent
                      value={checked}
                      onChange={(v) => setField(field.key, v)}
                      color={accentColor}
                    />
                  }
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
SignalParamsGrid.displayName = 'SignalParamsGrid';

export const ManualMonitorInput = React.memo(({ onAdd }) => {
  const [value, setValue] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const scannerResults = useTradingStore(state => state.scannerResults || EMPTY_ARRAY);
  const inputRef = useRef(null);

  const options = useMemo(() => {
    const safeResults = Array.isArray(scannerResults) ? scannerResults : [];
    if (!value) return safeResults.slice(0, 5);
    return safeResults
      .filter(r => r && r.symbol && r.symbol.toLowerCase().includes(value.toLowerCase()))
      .slice(0, 5);
  }, [value, scannerResults]);

  const handleAdd = (symbol) => {
    const val = symbol || value;
    if (val.trim()) {
      onAdd(val.trim().toUpperCase());
      setValue('');
      setIsOpen(false);
    }
  };

  return (
    <div className="flex gap-2 relative">
      <div className="relative flex-1">
        <input
          ref={inputRef}
          type="text"
          placeholder="BTCUSDT"
          value={value}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => { setValue(e.target.value.toUpperCase()); setIsOpen(true); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAdd();
            }
            if (e.key === 'Escape') {
              setValue('');
              setIsOpen(false);
            }
          }}
          className="w-full bg-surface border border-border rounded-lg pl-3 pr-7 py-1 min-h-[32px] text-xs font-mono focus:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none hover:border-border-hover transition-colors"
        />
        {value && (
          <Tooltip content="Clear Input">
            <button
              type="button"
              onClick={() => { setValue(''); setIsOpen(false); inputRef.current?.focus(); }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-dim hover:text-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-md p-0.5 transition-colors"
              aria-label="Clear Input"
            >
              <XCircle size={13} />
            </button>
          </Tooltip>
        )}

        <AnimatePresence>
          {isOpen && options.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="absolute top-full left-0 right-0 mt-1.5 bg-surface border border-border rounded-xl shadow-xl z-50 overflow-hidden"
            >
              {options.map(o => (
                <button
                  key={o.symbol}
                  type="button"
                  onClick={() => handleAdd(o.symbol)}
                  className="w-full px-3 py-2 text-left text-xs font-mono hover:bg-white/5 transition-colors border-b border-border/50 last:border-0"
                >
                  {o.symbol}
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <Btn variant="primary" onClick={() => handleAdd()} className="aspect-square p-0 w-8 h-8 flex items-center justify-center shrink-0"><Plus size={14} /></Btn>
      {isOpen && <div className="fixed inset-0 z-40" onClick={() => setIsOpen(false)} />}
    </div>
  );
})
ManualMonitorInput.displayName = 'ManualMonitorInput'

export const SavePresetInput = React.memo(({ onSave, isSaving, success, defaultName }) => {
  const [name, setName] = useState(defaultName || '');
  const [isUserEdited, setIsUserEdited] = useState(false);
  const inputId = useId();
  const inputRef = useRef(null);

  useEffect(() => {
    if (!isUserEdited && defaultName) {
      setName(defaultName);
    }
  }, [defaultName, isUserEdited]);

  return (
    <div className="flex gap-2">
      <VisuallyHidden>
        <label htmlFor={inputId}>Preset Name</label>
      </VisuallyHidden>
      <div className="relative flex-1 group">
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          placeholder="Preset name (e.g. Scalp High Vol)"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setIsUserEdited(true);
          }}
          className="w-full bg-surface border border-border rounded-lg pl-3 pr-7 py-1 min-h-[32px] text-xs font-mono font-bold focus:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
        />
        {name && (
          <Tooltip content="Clear Preset Name">
            <button
              type="button"
              onClick={() => {
                setName('');
                setIsUserEdited(true);
                inputRef.current?.focus();
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-dim hover:text-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-md p-0.5 transition-colors"
              aria-label="Clear Preset Name"
            >
              <XCircle size={13} />
            </button>
          </Tooltip>
        )}
      </div>
      <Tooltip
        content={
          isSaving
            ? "Saving configuration as preset..."
            : success
            ? "Preset saved successfully!"
            : !name.trim()
            ? "Enter a name to save this configuration as a preset"
            : `Save current configuration as preset: "${name.trim()}"`
        }
      >
        <div className="flex shrink-0">
          <Btn
            variant="primary"
            onClick={() => { if (name.trim()) { onSave(name); } }}
            disabled={isSaving || !name.trim()}
            loading={isSaving}
            className="aspect-square p-0 w-8 h-8 flex items-center justify-center"
            aria-label={success ? "Preset saved successfully" : "Save current configuration as preset"}
          >
            {success ? <CheckCircle2 size={14} /> : <Save size={14} />}
          </Btn>
        </div>
      </Tooltip>
    </div>
  );
})
SavePresetInput.displayName = 'SavePresetInput'

export const ListInput = React.memo(({ id, value, onChange, placeholder }) => {
  const getStr = (val) => {
    if (Array.isArray(val)) return val.join(', ');
    if (typeof val === 'string') return val;
    return '';
  };
  const parseTokens = (str) => String(str || '').split(',').map(s => s.trim()).filter(Boolean);
  const [localValue, setLocalValue] = useState(() => getStr(value));

  // Update local value when external value tokens differ (e.g. on preset load) without wiping trailing commas while typing
  useEffect(() => {
    const extTokens = Array.isArray(value) ? value.map(s => String(s).trim()).filter(Boolean) : parseTokens(value);
    const localTokens = parseTokens(localValue);
    const same = extTokens.length === localTokens.length && extTokens.every((t, i) => t === localTokens[i]);
    if (!same) {
      setLocalValue(getStr(value));
    }
  }, [value]);

  const handleChange = (e) => {
    const nextVal = e.target.value;
    setLocalValue(nextVal);
    const extTokens = Array.isArray(value) ? value.map(s => String(s).trim()).filter(Boolean) : parseTokens(value);
    const nextTokens = parseTokens(nextVal);
    const same = extTokens.length === nextTokens.length && extTokens.every((t, i) => t === nextTokens[i]);
    if (!same) {
      onChange(nextTokens);
    }
  };

  const handleBlur = () => {
    const list = parseTokens(localValue);
    setLocalValue(list.join(', '));
    onChange(list);
  };

  return (
    <input
      id={id}
      type="text"
      placeholder={placeholder}
      value={localValue}
      onChange={handleChange}
      onBlur={handleBlur}
      onKeyDown={(e) => { if (e.key === 'Enter') handleBlur(); }}
      className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono font-bold focus:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none hover:border-border-hover transition-colors"
    />
  );
})
ListInput.displayName = 'ListInput'

export const SectionTab = React.memo(({ id, label, icon: Icon, active, onClick, hasError }) => (
  <Chip
    active={active}
    onClick={() => onClick(id)}
    className={cn(
      "flex items-center justify-center gap-1 relative overflow-hidden transition-colors duration-200 ease-[var(--ease-out-expo)] min-h-[26px] sm:min-h-[30px] px-1.5 sm:px-3 py-0.5 rounded-lg text-[10px] sm:text-xs font-bold tracking-tight sm:tracking-wider min-w-0 w-full sm:w-auto sm:shrink-0 snap-center cursor-pointer",
      active
        ? "text-white font-black border-accent"
        : "border-border/70 bg-background/40 text-dim hover:border-dim/50 hover:text-text",
      hasError && !active && "border-red/50 text-red/90"
    )}
    role="tab"
    aria-selected={active}
    aria-invalid={hasError}
    aria-controls={`config-panel-${id}`}
    id={`config-tab-${id}`}
    tabIndex={active ? 0 : -1}
  >
    {active && (
      <MotionSegmentedPill
        layoutId="config-modal-tab-pill"
        className="rounded-lg bg-accent shadow-[0_2px_10px_rgba(var(--accent-rgb),0.3)] z-0"
      />
    )}
    <Icon size={11} className={cn("relative z-10 hidden min-[420px]:inline sm:inline shrink-0", active ? "text-white" : "text-dim", hasError && !active && "text-red")} />
    <span className="relative z-10 truncate whitespace-nowrap">{label}</span>
    {hasError && !active && (
      <span className="relative z-10 w-1.5 h-1.5 rounded-full bg-red animate-pulse shrink-0" aria-hidden="true" />
    )}
  </Chip>
))
SectionTab.displayName = 'SectionTab'

export const SectionTabs = React.memo(({ section, onSectionChange, errors }) => {
  const listRef = useRef(null);

  const primaryTabs = useMemo(() => [
    { id: 'summary', label: 'Active', icon: SlidersHorizontal },
    { id: 'scan', label: 'Scanner', icon: Search },
    { id: 'strategy', label: 'Strategy', icon: Zap },
    { id: 'risk', label: 'Risk', icon: ShieldCheck },
    { id: 'presets', label: 'Presets', icon: FolderOpen },
  ], []);

  const overflowTabs = useMemo(() => [
    { id: 'env', label: 'Env', menuLabel: 'Environment', icon: Briefcase },
    { id: 'smart', label: 'Smart', menuLabel: 'Smart Auto-Discovery', icon: Sparkles },
    { id: 'backtest', label: 'Backtest', menuLabel: 'Backtest', icon: TrendingUp }
  ], []);

  const allTabs = useMemo(() => [...primaryTabs, ...overflowTabs], [primaryTabs, overflowTabs]);

  const tabHasError = React.useCallback((tabId) => {
    return Object.keys(errors).some(key => TAB_ERROR_MAP[key] === tabId);
  }, [errors]);

  const activeOverflowTab = useMemo(
    () => overflowTabs.find(t => t.id === section) || null,
    [overflowTabs, section]
  );

  const overflowHasError = useMemo(
    () => overflowTabs.some(t => tabHasError(t.id)),
    [overflowTabs, tabHasError]
  );

  // Keep active tab centered horizontally inside the tab strip without triggering vertical ancestor scroll
  useEffect(() => {
    const container = listRef.current;
    const el = document.getElementById(`config-tab-${section}`);
    if (container && el) {
      try {
        const targetLeft = el.offsetLeft - (container.clientWidth - el.offsetWidth) / 2;
        if (typeof container.scrollTo === 'function') {
          container.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
        } else {
          container.scrollLeft = Math.max(0, targetLeft);
        }
      } catch {
        // Ignore in jsdom/non-DOM environments
      }
    }
  }, [section]);

  const handleKeyDownNav = (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const currentIndex = allTabs.findIndex(t => t.id === section);
      const nextIndex = e.key === 'ArrowRight'
        ? (currentIndex + 1) % allTabs.length
        : (currentIndex - 1 + allTabs.length) % allTabs.length;
      onSectionChange(allTabs[nextIndex].id);

      setTimeout(() => {
        const nextTab = document.getElementById(`config-tab-${allTabs[nextIndex].id}`);
        nextTab?.focus();
      }, 0);
    }
  };

  const TriggerIcon = activeOverflowTab ? activeOverflowTab.icon : MoreHorizontal;

  return (
    <div
      className="flex items-center justify-between gap-1 sm:gap-1.5 px-1.5 sm:px-3.5 py-0.5 sm:py-1 relative z-40 w-full min-w-0"
      data-vaul-no-drag
      role="tablist"
      aria-label="Configuration sections"
      onKeyDown={handleKeyDownNav}
      tabIndex={-1}
    >
      <div
        ref={listRef}
        className="grid grid-cols-5 sm:flex items-center gap-1 sm:gap-1.5 overflow-x-auto no-scrollbar snap-x snap-proximity outline-none flex-1 min-w-0"
      >
        {primaryTabs.map((tab) => (
          <SectionTab
            key={tab.id}
            {...tab}
            active={section === tab.id}
            onClick={onSectionChange}
            hasError={tabHasError(tab.id)}
          />
        ))}
      </div>

      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            id={activeOverflowTab ? `config-tab-${activeOverflowTab.id}` : 'config-tab-more'}
            aria-label="More configuration sections"
            aria-invalid={overflowHasError}
            className={cn(
              "flex items-center justify-center gap-0.5 sm:gap-1 relative transition-all duration-200 min-h-[26px] sm:min-h-[30px] px-1.5 sm:px-2.5 py-0.5 rounded-lg text-[10px] sm:text-xs font-bold shrink-0 border cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
              activeOverflowTab
                ? "bg-accent text-white font-black border-accent shadow-[0_2px_10px_rgba(var(--accent-rgb),0.3)]"
                : "border-border/70 bg-background/40 text-dim hover:border-dim/50 hover:text-text",
              overflowHasError && !activeOverflowTab && "border-red/50 text-red/90"
            )}
          >
            <TriggerIcon size={12} className={cn("shrink-0", activeOverflowTab ? "text-white" : "text-dim", overflowHasError && !activeOverflowTab && "text-red")} />
            <span className={cn("whitespace-nowrap", !activeOverflowTab && "hidden sm:inline")}>
              {activeOverflowTab ? activeOverflowTab.label : 'More'}
            </span>
            <ChevronDown size={10} className={cn("shrink-0 opacity-75 hidden sm:inline", activeOverflowTab ? "text-white" : "text-dim")} />
            {overflowHasError && !activeOverflowTab && (
              <span className="w-1.5 h-1.5 rounded-full bg-red animate-pulse shrink-0" aria-hidden="true" />
            )}
          </button>
        </DropdownMenu.Trigger>

        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={6}
            collisionPadding={8}
            data-vaul-no-drag
            className="z-[200] min-w-[190px] rounded-xl border border-border/80 bg-surface/95 backdrop-blur-md p-1 shadow-xl text-text animate-in fade-in duration-150"
          >
            {overflowTabs.map((tab) => {
              const Icon = tab.icon;
              const isSelected = section === tab.id;
              const hasErr = tabHasError(tab.id);
              return (
                <DropdownMenu.Item
                  key={tab.id}
                  id={`config-menu-${tab.id}`}
                  onSelect={() => onSectionChange(tab.id)}
                  className={cn(
                    "flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-xs font-semibold outline-none cursor-pointer transition-colors select-none",
                    isSelected
                      ? "bg-accent/15 text-accent font-bold"
                      : "text-text/90 hover:bg-white/5 focus:bg-white/5"
                  )}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon size={13} className={cn("shrink-0", isSelected ? "text-accent" : "text-dim", hasErr && !isSelected && "text-red")} />
                    <span className="truncate">{tab.menuLabel}</span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    {hasErr && <span className="w-1.5 h-1.5 rounded-full bg-red" aria-hidden="true" />}
                    {isSelected && <Check size={12} className="text-accent" />}
                  </span>
                </DropdownMenu.Item>
              );
            })}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
})
SectionTabs.displayName = 'SectionTabs';

export const EnvironmentButton = React.memo(({ mode, isSelected, onClick, disabled = false }) => (
  <button
    type="button"
    disabled={disabled}
    onClick={() => onClick(mode)}
    className={cn(
      "p-3.5 rounded-xl border-2 text-left transition-all relative group cursor-pointer",
      isSelected ? "border-accent bg-accent/10 ring-2 ring-accent/20" : "border-border bg-surface hover:border-border-hover",
      disabled && !isSelected && "opacity-50 cursor-not-allowed hover:border-border"
    )}
  >
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs font-black uppercase tracking-tighter capitalize">{mode}</span>
      {isSelected ? <CheckCircle2 size={15} className="text-accent shrink-0" /> : disabled ? <Lock size={13} className="text-dim shrink-0" /> : null}
    </div>
  </button>
))
EnvironmentButton.displayName = 'EnvironmentButton'

export const OptimizationPanel = ({ analytics, cfg, setField, type = 'rr' }) => {
  const [showMaeInfo, setShowMaeInfo] = useState(false);
  if (!analytics?.rrOptimization) return null;
  const opt = analytics.rrOptimization;
  const sampleSize = opt.sampleSize || 0;
  const needed = Math.max(0, 20 - sampleSize);
  const isOptimal = opt.status === 'OPTIMAL';

  if (type === 'rr') {
    return (
      <div className="mt-4 p-4 bg-accent/5 border border-accent/20 rounded-2xl flex flex-col gap-4 shadow-sm animate-in fade-in slide-in-from-top-2 duration-300">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-accent">
            <Target size={12} /> Statistical RR Model
          </div>
          <div className={cn("text-[8px] px-1.5 py-0.5 rounded font-black uppercase tracking-tighter border", isOptimal ? "bg-green/10 border-green/20 text-green" : "bg-amber/10 border-amber/20 text-amber")}>
            {opt.status} MODEL
          </div>
        </div>

        {needed > 0 && (
          <div className="flex items-center gap-2 p-2 bg-background/40 rounded-lg border border-border/30">
            <div className="h-1 flex-1 bg-border rounded-full overflow-hidden">
               <div className="h-full bg-accent transition-all duration-1000" style={{ width: `${(sampleSize / 20) * 100}%` }} />
            </div>
            <span className="text-[9px] font-bold text-dim uppercase tracking-tight">{needed} more trades for optimal accuracy</span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          {[
            { label: 'Conservative', rr: opt.conservativeRr, color: 'text-green', bg: 'bg-green/10' },
            { label: 'Balanced', rr: opt.balancedRr, color: 'text-accent', bg: 'bg-accent/10' },
            { label: 'Aggressive', rr: opt.aggressiveRr, color: 'text-purple', bg: 'bg-purple/10' }
          ].map(t => (
            <button
              key={t.label}
              type="button"
              onClick={() => {
                if (cfg.tp_mode === 'fixed') setField('tp_ratio', t.rr);
                else {
                  const next = [...(cfg.exit_rr_sequence || [0, 1, 2])];
                  next[next.length - 1] = t.rr;
                  setField('exit_rr_sequence', next);
                }
              }}
              className={cn("p-2 rounded-xl border border-border/40 hover:border-accent/40 transition-all text-left bg-background/40 group", t.bg)}
            >
              <div className="text-[7px] font-black uppercase tracking-tighter text-dim/60 mb-0.5">{t.label}</div>
              <div className={cn("text-sm font-black font-mono tracking-tighter", t.color)}>{t.rr.toFixed(1)}R</div>
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (type === 'trailing') {
     const dist = typeof opt.recommendedTrailingDistance === 'number' ? opt.recommendedTrailingDistance : null;
     if (dist === null) return null;

     return (
       <div className="mt-4 p-4 bg-purple/5 border border-purple/20 rounded-2xl flex flex-col gap-3 shadow-sm animate-in fade-in slide-in-from-top-2 duration-300">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-purple-400">
              <Activity size={12} /> Volatility Recommendation
            </div>
            <InfoHelpButton
              open={showMaeInfo}
              onToggle={() => setShowMaeInfo(v => !v)}
              label="Volatility Recommendation"
            />
          </div>
          {showMaeInfo && (
            <InfoDropdownBox>
              Based on historical Maximum Adverse Excursion (MAE). Designed to survive normal volatility while locking gains.
            </InfoDropdownBox>
          )}
          <div className="flex items-center justify-between gap-4">
             <div className="flex flex-col">
                <span className="text-[8px] text-dim font-black uppercase tracking-widest mb-0.5">Statistical Distance</span>
                <span className="text-lg font-black font-mono tracking-tighter text-text leading-none">{dist.toFixed(2)}%</span>
             </div>
             <Btn
               variant="ghost"
               onClick={() => setField('trailing_stop_distance_pct', dist)}
               className="px-4 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest bg-purple/10 text-purple-400 border-purple/20 hover:bg-purple/20"
             >
               Use Recommended
             </Btn>
          </div>
       </div>
     );
  }

  return null;
};
