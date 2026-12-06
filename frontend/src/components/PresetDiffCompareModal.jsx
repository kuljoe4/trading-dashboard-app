import React, { memo, useMemo, useState, useCallback, useEffect, useRef } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronUp,
  GitCompareArrows,
  Layers,
  Shield,
  Sparkles,
  X,
} from 'lucide-react';
import { cn } from './ui/primitives';
import {
  CONFIG_CATEGORY_META,
  comparePresets,
  buildSelectivePresetPatch,
} from '../utils/configDiff';

const CATEGORY_TABS = [
  { id: 'all', label: 'All' },
  { id: 'risk', label: 'Risk' },
  { id: 'exit', label: 'Exits' },
  { id: 'signals', label: 'Signals' },
  { id: 'scope', label: 'Scope' },
];

const CATEGORY_ACCENT = {
  risk: 'text-amber',
  exit: 'text-accent',
  signals: 'text-cyan-400',
  scope: 'text-dim',
};

const INITIAL_MATCHING_LIMIT = 20;

const SummaryStripCard = memo(function SummaryStripCard({ sideLabel, summary, accentClass }) {
  if (!summary) return null;
  return (
    <div className="rounded-lg border border-border/50 bg-background/45 px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
      <div className="flex items-center justify-between gap-1 text-[9.5px]">
        <span className={cn('font-semibold uppercase tracking-wide truncate', accentClass)}>{sideLabel}</span>
        <span className="font-mono text-dim uppercase shrink-0">{summary.mode}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0 text-[10px] font-mono tabular-nums text-dim leading-tight">
        <span><strong className="text-text">{summary.riskLabel}</strong></span>
        <span aria-hidden="true" className="opacity-35">·</span>
        <span>SL <strong className="text-text">{summary.slLabel}</strong></span>
        <span aria-hidden="true" className="opacity-35">·</span>
        <span className="truncate max-w-full">{summary.tpLabel}</span>
        {summary.variantCount > 0 && (
          <>
            <span aria-hidden="true" className="opacity-35">·</span>
            <span>{summary.variantCount}v</span>
          </>
        )}
      </div>
    </div>
  );
});

const DiffItemRow = memo(function DiffItemRow({
  item,
  leftName,
  rightName,
  selectable,
  selected,
  onToggleSelect,
}) {
  const catMeta = CONFIG_CATEGORY_META[item.category] || { shortLabel: item.category };
  const catCls = CATEGORY_ACCENT[item.category] || 'text-dim';

  const handleRowTap = () => {
    if (selectable) onToggleSelect(item.field);
  };

  return (
    <div
      data-testid={`preset-diff-row-${item.field}`}
      role={selectable ? 'checkbox' : undefined}
      aria-checked={selectable ? selected : undefined}
      tabIndex={selectable ? 0 : undefined}
      onClick={handleRowTap}
      onKeyDown={selectable ? (e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          onToggleSelect(item.field);
        }
      } : undefined}
      className={cn(
        'px-2.5 sm:px-3 py-2 border-b border-border/35 last:border-b-0 select-none [content-visibility:auto] [contain-intrinsic-size:auto_68px]',
        selectable && 'cursor-pointer active:bg-accent/[0.11]',
        selected ? 'bg-accent/[0.08]' : 'hover:bg-background/35'
      )}
    >
      {/* Mobile stacked layout (< sm) — full-card tap target */}
      <div className="sm:hidden flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {selectable && (
              <span
                aria-hidden="true"
                className={cn(
                  'w-4 h-4 rounded border flex items-center justify-center shrink-0',
                  selected
                    ? 'bg-accent border-accent text-white'
                    : 'border-border/80 bg-background/60 text-transparent'
                )}
              >
                <Check size={11} strokeWidth={3} />
              </span>
            )}
            <span className="text-xs font-semibold text-text leading-tight truncate">{item.label}</span>
          </div>
          <span className={cn('text-[9px] font-semibold uppercase tracking-wide shrink-0', catCls)}>
            {catMeta.shortLabel}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5 font-mono tabular-nums text-[11px]">
          <div className="rounded-lg bg-background/60 border border-border/45 px-2 py-1 min-w-0">
            <div className="text-[9px] font-sans text-dim truncate">A · {leftName}</div>
            <div className="text-text/80 break-words leading-snug">{item.before}</div>
          </div>
          <div
            className={cn(
              'rounded-lg px-2 py-1 min-w-0 border',
              selected
                ? 'bg-accent/15 border-accent/55'
                : 'bg-accent/[0.07] border-accent/25'
            )}
          >
            <div className="text-[9px] font-sans text-accent/90 truncate">
              B · {rightName}{selected ? ' ✓' : ''}
            </div>
            <div className="text-text font-semibold break-words leading-snug">{item.after}</div>
          </div>
        </div>
      </div>

      {/* Desktop 3-column aligned grid (>= sm) */}
      <div className="hidden sm:grid sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 items-center text-xs">
        <div className="flex items-center gap-2 min-w-0">
          {selectable && (
            <span
              aria-hidden="true"
              className={cn(
                'w-4 h-4 rounded border flex items-center justify-center shrink-0',
                selected
                  ? 'bg-accent border-accent text-white'
                  : 'border-border/80 bg-background/60 text-transparent'
              )}
            >
              <Check size={11} strokeWidth={3} />
            </span>
          )}
          <div className="min-w-0">
            <div className="font-semibold text-text truncate">{item.label}</div>
            <div className={cn('text-[10px] font-medium uppercase tracking-wide', catCls)}>
              {catMeta.shortLabel}
            </div>
          </div>
        </div>
        <div className="font-mono tabular-nums text-[11.5px] text-dim break-words leading-snug bg-background/45 rounded-lg px-2 py-1 border border-border/35">
          {item.before}
        </div>
        <div
          className={cn(
            'font-mono tabular-nums text-[11.5px] text-text font-semibold break-words leading-snug rounded-lg px-2 py-1 border',
            selected
              ? 'bg-accent/15 border-accent/55'
              : 'bg-accent/[0.07] border-accent/25'
          )}
        >
          {item.after}
        </div>
      </div>
    </div>
  );
});

const PresetDiffCompareModal = memo(function PresetDiffCompareModal({
  open,
  onOpenChange,
  presets = [],
  activeConfig = null,
  activeName = 'Current Draft',
  initialLeftId = '__active__',
  initialRightId = '',
  onLoadPreset = null,
  onApplySelectedFields = null,
}) {
  // Snapshot activeConfig once per open so live store/WS ticks never force diff recomputes
  const snapshotActiveRef = useRef(activeConfig);
  const wasOpenRef = useRef(false);
  const lastInitPairRef = useRef('');
  const scrollContainerRef = useRef(null);

  if (open && !wasOpenRef.current) {
    snapshotActiveRef.current = activeConfig;
  }

  const stableActiveConfig = open ? (snapshotActiveRef.current || activeConfig) : null;

  const options = useMemo(() => {
    if (!open) return [];
    const list = [];
    if (stableActiveConfig && typeof stableActiveConfig === 'object') {
      list.push({
        id: '__active__',
        name: `${activeName || stableActiveConfig.strategy_label || 'Current Draft'} (Active)`,
        shortName: 'Active Draft',
        config: stableActiveConfig,
        isActive: true,
      });
    }
    const safePresets = Array.isArray(presets) ? presets : [];
    for (let i = 0; i < safePresets.length; i++) {
      const p = safePresets[i];
      if (!p || !p.name || !p.config) continue;
      list.push({
        id: p.name,
        name: p.name,
        shortName: p.name,
        config: p.config,
        preset: p,
        isActive: false,
      });
    }
    return list;
  }, [open, presets, stableActiveConfig, activeName]);

  const [leftId, setLeftId] = useState(initialLeftId || '__active__');
  const [rightId, setRightId] = useState(initialRightId || '');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [showMatching, setShowMatching] = useState(false);
  const [showAllMatching, setShowAllMatching] = useState(false);
  const [collapsedVariants, setCollapsedVariants] = useState(() => new Set());
  const [selectedFields, setSelectedFields] = useState(() => new Set());

  // Initialize selections only when opening or when caller passes a different initial pair
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const initPairKey = `${initialLeftId || ''}::${initialRightId || ''}`;
    const justOpened = !wasOpenRef.current;
    const pairChanged = lastInitPairRef.current !== initPairKey;
    if (!justOpened && !pairChanged) return;

    wasOpenRef.current = true;
    lastInitPairRef.current = initPairKey;
    snapshotActiveRef.current = activeConfig;

    const validIds = new Set(options.map((o) => o.id));
    const nextLeft = validIds.has(initialLeftId)
      ? initialLeftId
      : (options[0]?.id || '');
    let nextRight = validIds.has(initialRightId) && initialRightId !== nextLeft
      ? initialRightId
      : '';
    if (!nextRight) {
      const alt = options.find((o) => o.id !== nextLeft);
      nextRight = alt?.id || nextLeft;
    }
    setLeftId(nextLeft);
    setRightId(nextRight);
    setCategoryFilter('all');
    setShowMatching(false);
    setShowAllMatching(false);
    setCollapsedVariants(new Set());
    setSelectedFields(new Set());
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [open, initialLeftId, initialRightId, options, activeConfig]);

  // Close cleanly on Escape without nested FocusScope/RemoveScroll overhead
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onOpenChange]);

  const leftOpt = useMemo(
    () => options.find((o) => o.id === leftId) || options[0] || null,
    [options, leftId]
  );
  const rightOpt = useMemo(
    () => options.find((o) => o.id === rightId) || options[1] || options[0] || null,
    [options, rightId]
  );

  const comparison = useMemo(() => {
    if (!open || !leftOpt || !rightOpt) return null;
    return comparePresets(
      { name: leftOpt.shortName, config: leftOpt.config },
      { name: rightOpt.shortName, config: rightOpt.config }
    );
  }, [open, leftOpt, rightOpt]);

  const filteredBaseChanges = useMemo(() => {
    if (!comparison) return [];
    if (categoryFilter === 'all') return comparison.baseChanges;
    return comparison.baseChanges.filter((c) => c.category === categoryFilter);
  }, [comparison, categoryFilter]);

  const selectableVisibleFields = useMemo(() => {
    return filteredBaseChanges
      .filter((c) => c.field !== 'symbols' && c.field !== 'watchlist')
      .map((c) => c.field);
  }, [filteredBaseChanges]);

  const filteredSameFields = useMemo(() => {
    if (!comparison || !showMatching) return [];
    if (categoryFilter === 'all') return comparison.sameFields;
    return comparison.sameFields.filter((c) => c.category === categoryFilter);
  }, [comparison, showMatching, categoryFilter]);

  const visibleSameFields = useMemo(() => {
    if (showAllMatching || filteredSameFields.length <= INITIAL_MATCHING_LIMIT) {
      return filteredSameFields;
    }
    return filteredSameFields.slice(0, INITIAL_MATCHING_LIMIT);
  }, [filteredSameFields, showAllMatching]);

  const filteredVariants = useMemo(() => {
    if (!comparison) return [];
    return comparison.variantComparisons.map((vc) => ({
      ...vc,
      visibleChanges:
        categoryFilter === 'all'
          ? vc.changes
          : vc.changes.filter((c) => c.category === categoryFilter),
    }));
  }, [comparison, categoryFilter]);

  const canSelectCopyToActive = Boolean(
    onApplySelectedFields && leftOpt?.isActive && rightOpt && !rightOpt.isActive
  );

  const allVisibleSelected =
    selectableVisibleFields.length > 0 &&
    selectableVisibleFields.every((f) => selectedFields.has(f));

  const handleClose = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  const handleSwap = useCallback(() => {
    setLeftId(rightId);
    setRightId(leftId);
    setSelectedFields(new Set());
  }, [leftId, rightId]);

  const handleToggleField = useCallback((field) => {
    setSelectedFields((prev) => {
      const next = new Set(prev);
      if (next.has(field)) next.delete(field);
      else next.add(field);
      return next;
    });
  }, []);

  const handleToggleSelectAllVisible = useCallback(() => {
    setSelectedFields((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        selectableVisibleFields.forEach((f) => next.delete(f));
      } else {
        selectableVisibleFields.forEach((f) => next.add(f));
      }
      return next;
    });
  }, [allVisibleSelected, selectableVisibleFields]);

  const handleApplySelected = useCallback(() => {
    if (!canSelectCopyToActive || !rightOpt?.config || selectedFields.size === 0) return;
    const patch = buildSelectivePresetPatch(rightOpt.config, Array.from(selectedFields));
    if (Object.keys(patch).length > 0) {
      onApplySelectedFields(patch, rightOpt.name, selectedFields.size);
      setSelectedFields(new Set());
      onOpenChange(false);
    }
  }, [canSelectCopyToActive, rightOpt, selectedFields, onApplySelectedFields, onOpenChange]);

  if (!open) return null;

  // Full-view overlay inside ConfigModal's relative container (same Vaul scroll shard — zero scroll lock conflicts)
  return (
    <div
      data-vaul-no-drag
      onClick={handleClose}
      className="absolute inset-0 z-[130] bg-black/80 pointer-events-auto flex items-stretch sm:items-center justify-center sm:p-3 overflow-hidden"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="preset-compare-title"
        data-testid="preset-compare-modal"
        data-vaul-no-drag
        onClick={(e) => e.stopPropagation()}
        className="w-full h-full sm:max-w-4xl sm:h-[94%] bg-surface sm:border border-border rounded-none sm:rounded-2xl shadow-2xl flex flex-col min-h-0 overflow-hidden pb-[env(safe-area-inset-bottom,0px)]"
      >
        {/* Ultra-Compact Single-Row Sticky Header (~38px) */}
        <div className="px-2.5 sm:px-3.5 py-1.5 border-b border-border/60 flex items-center justify-between gap-2 shrink-0 bg-surface">
          <div className="flex items-center gap-1.5 min-w-0">
            <GitCompareArrows size={14} className="text-accent shrink-0" />
            <h3 id="preset-compare-title" className="text-xs sm:text-[13px] font-bold text-text tracking-tight truncate">
              Compare
            </h3>
            {comparison && (
              <span
                className={cn(
                  'text-[10.5px] font-mono tabular-nums font-semibold shrink-0',
                  comparison.identical ? 'text-green' : 'text-accent'
                )}
              >
                {comparison.identical ? '· Identical' : `· ${comparison.totalDiffs} diff${comparison.totalDiffs === 1 ? '' : 's'}`}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {canSelectCopyToActive && selectableVisibleFields.length > 0 && (
              <button
                type="button"
                onClick={handleToggleSelectAllVisible}
                className="min-h-[30px] px-2 rounded-lg text-[10.5px] font-semibold text-accent hover:bg-accent/10 flex items-center gap-1 cursor-pointer"
              >
                <Sparkles size={10} className="shrink-0" />
                <span>{allVisibleSelected ? 'Clear' : `All (${selectableVisibleFields.length})`}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close preset comparison"
              className="min-w-[32px] min-h-[32px] rounded-lg border border-border/60 text-dim hover:text-text hover:bg-background/70 flex items-center justify-center cursor-pointer shrink-0"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Ultra-Compact Single-Row A ↔ B Picker + Filter Strip (~66px total) */}
        <div className="px-2.5 sm:px-3.5 py-1.5 border-b border-border/45 bg-background/35 flex flex-col gap-1.5 shrink-0">
          <div className="grid grid-cols-[minmax(0,1fr)_34px_minmax(0,1fr)] gap-1.5 items-center">
            <select
              id="preset-compare-left"
              aria-label="Baseline A"
              data-testid="preset-compare-left-select"
              value={leftOpt?.id || ''}
              onChange={(e) => {
                setLeftId(e.target.value);
                setSelectedFields(new Set());
                setShowAllMatching(false);
              }}
              className="w-full h-[34px] px-2 rounded-lg bg-surface border border-border/75 text-[11.5px] font-semibold text-text focus:border-accent focus:outline-none truncate"
            >
              {options.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  A: {opt.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              data-testid="preset-compare-swap"
              onClick={handleSwap}
              aria-label="Swap Baseline A and Target B"
              title="Swap A and B"
              className="h-[34px] w-[34px] rounded-lg border border-border/70 bg-surface hover:border-accent/50 text-dim hover:text-accent flex items-center justify-center cursor-pointer active:scale-95 shrink-0"
            >
              <ArrowLeftRight size={13} />
            </button>

            <select
              id="preset-compare-right"
              aria-label="Compare Against B"
              data-testid="preset-compare-right-select"
              value={rightOpt?.id || ''}
              onChange={(e) => {
                setRightId(e.target.value);
                setSelectedFields(new Set());
                setShowAllMatching(false);
              }}
              className="w-full h-[34px] px-2 rounded-lg bg-surface border border-accent/45 text-[11.5px] font-semibold text-text focus:border-accent focus:outline-none truncate"
            >
              {options.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  B: {opt.name}
                </option>
              ))}
            </select>
          </div>

          {/* Single-Line Filter Strip + Same Toggle */}
          {comparison && (
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar touch-pan-x">
              {CATEGORY_TABS.map((tab) => {
                const count =
                  tab.id === 'all'
                    ? comparison.totalDiffs
                    : (comparison.categoryCounts[tab.id] || 0);
                const active = categoryFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`preset-compare-cat-${tab.id}`}
                    aria-pressed={active}
                    onClick={() => setCategoryFilter(tab.id)}
                    className={cn(
                      'h-[28px] px-2 rounded-lg text-[10.5px] font-semibold whitespace-nowrap shrink-0 flex items-center gap-1 cursor-pointer border',
                      active
                        ? 'bg-accent/15 border-accent/40 text-accent'
                        : 'bg-surface/70 border-border/50 text-dim hover:text-text'
                    )}
                  >
                    <span>{tab.label}</span>
                    <span className="font-mono tabular-nums text-[10px] opacity-80">{count}</span>
                  </button>
                );
              })}

              <label className="ml-auto inline-flex items-center gap-1 text-[10.5px] text-dim hover:text-text cursor-pointer select-none shrink-0 h-[28px] pl-1.5 whitespace-nowrap">
                <input
                  type="checkbox"
                  data-testid="preset-compare-show-matches"
                  checked={showMatching}
                  onChange={(e) => {
                    setShowMatching(e.target.checked);
                    if (!e.target.checked) setShowAllMatching(false);
                  }}
                  className="w-3.5 h-3.5 rounded border-border accent-accent cursor-pointer"
                />
                <span>Same ({comparison.sameCount})</span>
              </label>
            </div>
          )}
        </div>

        {/* Full-Height Scrollable Body — maximizes vertical reading space */}
        <div
          ref={scrollContainerRef}
          data-vaul-no-drag
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] px-2.5 sm:px-3.5 py-2 flex flex-col gap-2"
        >
          {options.length < 2 ? (
            <div className="py-10 text-center text-xs text-dim">
              Save at least one preset to compare against your active configuration or another preset.
            </div>
          ) : comparison ? (
            <>
              {/* Compact 2-Column Overview Strip (scrolls with content so diffs stay high) */}
              <div className="grid grid-cols-2 gap-1.5 shrink-0">
                <SummaryStripCard
                  sideLabel={`A · ${leftOpt?.shortName || 'Baseline'}`}
                  summary={comparison.leftSummary}
                  accentClass="text-dim"
                />
                <SummaryStripCard
                  sideLabel={`B · ${rightOpt?.shortName || 'Target'}`}
                  summary={comparison.rightSummary}
                  accentClass="text-accent"
                />
              </div>

              {!leftOpt?.isActive && stableActiveConfig && !comparison.identical && (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-border/45 bg-background/35 text-[10.5px] text-dim shrink-0">
                  <span>Comparing 2 saved presets</span>
                  <button
                    type="button"
                    onClick={() => {
                      setLeftId('__active__');
                      setSelectedFields(new Set());
                    }}
                    className="font-semibold text-accent hover:underline cursor-pointer shrink-0"
                  >
                    Set A = Active Draft to copy
                  </button>
                </div>
              )}

              {/* Base Strategy Diffs Table / Mobile Cards */}
              <div className="rounded-xl border border-border/55 bg-surface/65 overflow-hidden shrink-0">
                <div className="hidden sm:grid sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 px-3 py-1.5 bg-background/60 border-b border-border/50 text-[10px] font-semibold uppercase tracking-wide text-dim">
                  <span>Parameter</span>
                  <span className="truncate">A · {leftOpt?.shortName}</span>
                  <span className="truncate text-accent">B · {rightOpt?.shortName}</span>
                </div>

                {filteredBaseChanges.length === 0 ? (
                  <div className="px-3 py-5 text-center text-xs text-dim">
                    {comparison.baseChanges.length === 0
                      ? 'No base strategy parameter differences.'
                      : 'No base differences in this category.'}
                  </div>
                ) : (
                  <div>
                    {filteredBaseChanges.map((item) => (
                      <DiffItemRow
                        key={item.field}
                        item={item}
                        leftName={leftOpt?.shortName || 'A'}
                        rightName={rightOpt?.shortName || 'B'}
                        selectable={canSelectCopyToActive && item.field !== 'symbols' && item.field !== 'watchlist'}
                        selected={selectedFields.has(item.field)}
                        onToggleSelect={handleToggleField}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* Matching Fields Disclosure (capped initially for low DOM cost) */}
              {showMatching && visibleSameFields.length > 0 && (
                <div className="rounded-xl border border-border/45 bg-background/30 overflow-hidden shrink-0">
                  <div className="px-3 py-1.5 border-b border-border/40 text-[10px] font-semibold uppercase tracking-wide text-dim flex items-center justify-between">
                    <span>Matching Parameters</span>
                    <span className="font-mono tabular-nums">{filteredSameFields.length}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:gap-px bg-border/25">
                    {visibleSameFields.map((item) => (
                      <div
                        key={item.field}
                        className="px-3 py-1.5 bg-surface/80 flex items-center justify-between gap-2 text-[11px] [content-visibility:auto] [contain-intrinsic-size:auto_28px]"
                      >
                        <span className="text-dim truncate">{item.label}</span>
                        <span className="font-mono tabular-nums text-text font-medium truncate max-w-[50%]">
                          {item.value}
                        </span>
                      </div>
                    ))}
                  </div>
                  {!showAllMatching && filteredSameFields.length > INITIAL_MATCHING_LIMIT && (
                    <button
                      type="button"
                      onClick={() => setShowAllMatching(true)}
                      className="w-full min-h-[36px] text-[11px] font-semibold text-accent bg-surface/90 hover:bg-background/70 border-t border-border/40 cursor-pointer"
                    >
                      Show all {filteredSameFields.length} matching parameters
                    </button>
                  )}
                </div>
              )}

              {/* Strategy Variants Comparison */}
              {filteredVariants.length > 0 && (
                <div className="flex flex-col gap-1.5 shrink-0 pb-1">
                  <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-dim px-0.5">
                    <Layers size={11} className="text-accent" />
                    <span>Strategy Variants ({filteredVariants.length})</span>
                  </div>
                  {filteredVariants.map((vc) => {
                    const defaultOpen = vc.status === 'changed';
                    const isExpanded = defaultOpen
                      ? !collapsedVariants.has(vc.label)
                      : collapsedVariants.has(vc.label);
                    return (
                      <div
                        key={vc.label}
                        data-testid={`preset-compare-variant-${vc.label}`}
                        className="rounded-xl border border-border/55 bg-surface/65 overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedVariants((prev) => {
                              const next = new Set(prev);
                              if (next.has(vc.label)) next.delete(vc.label);
                              else next.add(vc.label);
                              return next;
                            })
                          }
                          className="w-full min-h-[38px] px-3 py-1.5 flex items-center justify-between gap-2 text-left bg-background/45 hover:bg-background/65 cursor-pointer"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="text-xs font-bold text-text truncate">{vc.label}</span>
                            <span
                              className={cn(
                                'text-[10px] font-semibold font-mono shrink-0',
                                vc.status === 'only_left'
                                  ? 'text-amber'
                                  : vc.status === 'only_right'
                                    ? 'text-green'
                                    : vc.status === 'changed'
                                      ? 'text-accent'
                                      : 'text-dim'
                              )}
                            >
                              {vc.status === 'only_left'
                                ? 'Only in A'
                                : vc.status === 'only_right'
                                  ? 'Only in B'
                                  : vc.status === 'changed'
                                    ? `${vc.changes.length} diff${vc.changes.length === 1 ? '' : 's'}`
                                    : 'Identical'}
                            </span>
                          </div>
                          {vc.changes.length > 0 && (
                            isExpanded ? <ChevronUp size={14} className="text-dim shrink-0" /> : <ChevronDown size={14} className="text-dim shrink-0" />
                          )}
                        </button>

                        {isExpanded && vc.visibleChanges.length > 0 && (
                          <div className="border-t border-border/40">
                            {vc.visibleChanges.map((item) => (
                              <DiffItemRow
                                key={`${vc.label}-${item.field}`}
                                item={item}
                                leftName={leftOpt?.shortName || 'A'}
                                rightName={rightOpt?.shortName || 'B'}
                                selectable={false}
                                selected={false}
                                onToggleSelect={() => {}}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : null}
        </div>

        {/* Compact Sticky Footer */}
        <div className="px-2.5 sm:px-3.5 py-1.5 border-t border-border/60 bg-surface flex items-center justify-between gap-2 shrink-0">
          <div className="hidden sm:flex text-[10.5px] text-dim items-center gap-1.5">
            <Shield size={11} className="text-accent shrink-0" />
            <span>
              {canSelectCopyToActive
                ? 'Tap diff rows to cherry-pick B into Active Draft. Secrets excluded.'
                : 'Secrets and API credentials are excluded.'}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:flex items-center gap-1.5 w-full sm:w-auto sm:justify-end">
            {canSelectCopyToActive && selectedFields.size > 0 && (
              <button
                type="button"
                data-testid="preset-compare-apply-selected"
                onClick={handleApplySelected}
                className="col-span-2 sm:col-span-1 min-h-[38px] sm:min-h-[32px] px-3 rounded-xl bg-accent hover:bg-accent/90 text-white text-xs font-semibold cursor-pointer active:scale-[0.99]"
              >
                Apply {selectedFields.size} to Draft
              </button>
            )}
            {onLoadPreset && rightOpt && !rightOpt.isActive && (
              <button
                type="button"
                data-testid="preset-compare-load-b"
                onClick={() => {
                  onLoadPreset(rightOpt.preset || { name: rightOpt.name, config: rightOpt.config });
                  handleClose();
                }}
                className="min-h-[38px] sm:min-h-[32px] px-3 rounded-xl border border-accent/45 bg-accent/12 hover:bg-accent/20 text-accent text-xs font-semibold cursor-pointer truncate"
              >
                Load All of B
              </button>
            )}
            <button
              type="button"
              onClick={handleClose}
              className={cn(
                'min-h-[38px] sm:min-h-[32px] px-3 rounded-xl border border-border/70 text-dim hover:text-text text-xs font-semibold cursor-pointer',
                !(onLoadPreset && rightOpt && !rightOpt.isActive) && 'col-span-2 sm:col-span-1'
              )}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});

export default PresetDiffCompareModal;
