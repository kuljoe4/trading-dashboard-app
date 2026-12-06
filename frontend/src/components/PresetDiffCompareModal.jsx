import React, { memo, useMemo, useState, useCallback, useEffect } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronUp,
  GitCompareArrows,
  Layers,
  Shield,
  SlidersHorizontal,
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
  { id: 'exit', label: 'Exits & Ratchets' },
  { id: 'signals', label: 'Signals' },
  { id: 'scope', label: 'Scope' },
];

const CATEGORY_ACCENT = {
  risk: 'text-amber',
  exit: 'text-accent',
  signals: 'text-cyan-400',
  scope: 'text-dim',
};

const SummaryStripCard = memo(function SummaryStripCard({ sideLabel, summary, accentClass }) {
  if (!summary) return null;
  return (
    <div className="rounded-xl border border-border/55 bg-background/45 p-2.5 flex flex-col gap-1 min-w-0">
      <div className="flex items-center justify-between gap-1.5 text-[10px]">
        <span className={cn('font-semibold uppercase tracking-wide', accentClass)}>{sideLabel}</span>
        <span className="font-mono text-dim uppercase">{summary.mode}</span>
      </div>
      <div className="text-xs font-bold text-text truncate" title={summary.name}>
        {summary.name}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] font-mono tabular-nums text-dim leading-tight">
        <span>Risk <strong className="text-text">{summary.riskLabel}</strong></span>
        <span aria-hidden="true" className="opacity-35">·</span>
        <span>SL <strong className="text-text">{summary.slLabel}</strong></span>
        <span aria-hidden="true" className="opacity-35">·</span>
        <span>{summary.tpLabel}</span>
        {summary.variantCount > 0 && (
          <>
            <span aria-hidden="true" className="opacity-35">·</span>
            <span>{summary.variantCount} var</span>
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

  return (
    <div
      data-testid={`preset-diff-row-${item.field}`}
      className={cn(
        'px-3 py-2.5 border-b border-border/35 last:border-b-0 transition-colors',
        selected ? 'bg-accent/[0.06]' : 'hover:bg-background/35'
      )}
    >
      {/* Mobile stacked layout (< sm) */}
      <div className="sm:hidden flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {selectable && (
              <input
                type="checkbox"
                checked={selected}
                onChange={() => onToggleSelect(item.field)}
                aria-label={`Select ${item.label} to copy into active draft`}
                className="w-4 h-4 rounded border-border accent-accent shrink-0 cursor-pointer"
              />
            )}
            <span className="text-xs font-semibold text-text truncate">{item.label}</span>
          </div>
          <span className={cn('text-[10px] font-semibold uppercase tracking-wide shrink-0', catCls)}>
            {catMeta.shortLabel}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5 font-mono tabular-nums text-[11px]">
          <div className="rounded-lg bg-background/60 border border-border/45 px-2 py-1.5 min-w-0">
            <div className="text-[9.5px] font-sans text-dim truncate mb-0.5">{leftName}</div>
            <div className="text-text/85 break-words leading-snug">{item.before}</div>
          </div>
          <div className="rounded-lg bg-accent/[0.07] border border-accent/25 px-2 py-1.5 min-w-0">
            <div className="text-[9.5px] font-sans text-accent/90 truncate mb-0.5">{rightName}</div>
            <div className="text-text font-semibold break-words leading-snug">{item.after}</div>
          </div>
        </div>
      </div>

      {/* Desktop 3-column aligned grid (>= sm) */}
      <div className="hidden sm:grid sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 items-center text-xs">
        <div className="flex items-center gap-2 min-w-0">
          {selectable && (
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onToggleSelect(item.field)}
              aria-label={`Select ${item.label} to copy into active draft`}
              className="w-3.5 h-3.5 rounded border-border accent-accent shrink-0 cursor-pointer"
            />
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
        <div className="font-mono tabular-nums text-[11.5px] text-text font-semibold break-words leading-snug bg-accent/[0.07] rounded-lg px-2 py-1 border border-accent/25">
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
  const options = useMemo(() => {
    const list = [];
    if (activeConfig && typeof activeConfig === 'object') {
      list.push({
        id: '__active__',
        name: `${activeName || activeConfig.strategy_label || 'Current Draft'} (Active)`,
        shortName: 'Active Draft',
        config: activeConfig,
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
  }, [presets, activeConfig, activeName]);

  const [leftId, setLeftId] = useState(initialLeftId || '__active__');
  const [rightId, setRightId] = useState(initialRightId || '');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [showMatching, setShowMatching] = useState(false);
  const [expandedVariantKey, setExpandedVariantKey] = useState(null);
  const [selectedFields, setSelectedFields] = useState(() => new Set());

  // Re-sync defaults when modal opens with a new target preset
  useEffect(() => {
    if (!open) return;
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
    setSelectedFields(new Set());
  }, [open, initialLeftId, initialRightId, options]);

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

  const filteredSameFields = useMemo(() => {
    if (!comparison || !showMatching) return [];
    if (categoryFilter === 'all') return comparison.sameFields;
    return comparison.sameFields.filter((c) => c.category === categoryFilter);
  }, [comparison, showMatching, categoryFilter]);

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

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[130] bg-black/70 backdrop-blur-[2px] animate-in fade-in duration-150" />
        <Dialog.Content
          data-testid="preset-compare-modal"
          className="fixed inset-x-0 bottom-0 sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 z-[131] w-full sm:max-w-3xl max-h-[92dvh] sm:max-h-[86vh] bg-surface border-t sm:border border-border rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden focus:outline-none pb-[env(safe-area-inset-bottom,0px)]"
        >
          {/* Sticky Header */}
          <div className="px-4 py-3 border-b border-border/60 flex items-center justify-between gap-2 shrink-0 bg-surface">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-accent/12 border border-accent/25 flex items-center justify-center text-accent shrink-0">
                <GitCompareArrows size={16} />
              </div>
              <div className="min-w-0">
                <Dialog.Title className="text-sm font-bold text-text tracking-tight truncate">
                  Compare Presets &amp; Diffs
                </Dialog.Title>
                <Dialog.Description className="text-[11px] text-dim truncate">
                  Side-by-side parameters, Dynamic R:R ratchets, signals, and variants
                </Dialog.Description>
              </div>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close preset comparison"
                className="min-w-[40px] min-h-[40px] sm:min-w-[32px] sm:min-h-[32px] rounded-xl border border-border/60 text-dim hover:text-text hover:bg-background/70 flex items-center justify-center cursor-pointer shrink-0"
              >
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          {/* Preset Pickers + Swap */}
          <div className="px-3.5 sm:px-4 py-2.5 border-b border-border/45 bg-background/35 flex flex-col gap-2 shrink-0">
            <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-2 items-center">
              <div className="flex flex-col gap-1 min-w-0">
                <label htmlFor="preset-compare-left" className="text-[10px] font-semibold uppercase tracking-wide text-dim">
                  Baseline (A)
                </label>
                <select
                  id="preset-compare-left"
                  data-testid="preset-compare-left-select"
                  value={leftOpt?.id || ''}
                  onChange={(e) => {
                    setLeftId(e.target.value);
                    setSelectedFields(new Set());
                  }}
                  className="w-full min-h-[42px] sm:min-h-[36px] px-2.5 rounded-xl bg-surface border border-border/75 text-xs font-semibold text-text focus:border-accent focus:outline-none"
                >
                  {options.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.name}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                data-testid="preset-compare-swap"
                onClick={handleSwap}
                aria-label="Swap Baseline A and Target B"
                className="min-h-[38px] sm:min-h-[36px] sm:mt-4 px-3 sm:px-2.5 rounded-xl border border-border/70 bg-surface hover:border-accent/50 text-dim hover:text-accent text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <ArrowLeftRight size={14} />
                <span className="sm:hidden">Swap A ↔ B</span>
              </button>

              <div className="flex flex-col gap-1 min-w-0">
                <label htmlFor="preset-compare-right" className="text-[10px] font-semibold uppercase tracking-wide text-accent">
                  Compare Against (B)
                </label>
                <select
                  id="preset-compare-right"
                  data-testid="preset-compare-right-select"
                  value={rightOpt?.id || ''}
                  onChange={(e) => {
                    setRightId(e.target.value);
                    setSelectedFields(new Set());
                  }}
                  className="w-full min-h-[42px] sm:min-h-[36px] px-2.5 rounded-xl bg-surface border border-accent/40 text-xs font-semibold text-text focus:border-accent focus:outline-none"
                >
                  {options.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Category Filters & Show Matches */}
            {comparison && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-0.5">
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0">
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
                          'min-h-[36px] sm:min-h-[28px] px-2.5 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 flex items-center gap-1 transition-colors cursor-pointer border',
                          active
                            ? 'bg-accent/15 border-accent/40 text-accent'
                            : 'bg-surface/70 border-border/50 text-dim hover:text-text'
                        )}
                      >
                        <span>{tab.label}</span>
                        <span className="font-mono tabular-nums text-[10px] opacity-80">({count})</span>
                      </button>
                    );
                  })}
                </div>

                <label className="inline-flex items-center gap-2 text-[11px] text-dim hover:text-text cursor-pointer select-none shrink-0">
                  <input
                    type="checkbox"
                    data-testid="preset-compare-show-matches"
                    checked={showMatching}
                    onChange={(e) => setShowMatching(e.target.checked)}
                    className="w-4 h-4 sm:w-3.5 sm:h-3.5 rounded border-border accent-accent cursor-pointer"
                  />
                  <span>Show matching ({comparison.sameCount})</span>
                </label>
              </div>
            )}
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto px-3.5 sm:px-4 py-3 flex flex-col gap-3">
            {options.length < 2 ? (
              <div className="py-10 text-center text-xs text-dim">
                Save at least one preset to compare against your active configuration or another preset.
              </div>
            ) : comparison ? (
              <>
                {/* Compact Top Overview */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <SummaryStripCard
                    sideLabel="Baseline A"
                    summary={comparison.leftSummary}
                    accentClass="text-dim"
                  />
                  <SummaryStripCard
                    sideLabel="Target B"
                    summary={comparison.rightSummary}
                    accentClass="text-accent"
                  />
                </div>

                {/* Verdict Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border border-border/50 bg-background/40 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    {comparison.identical ? (
                      <>
                        <Check size={14} className="text-green shrink-0" />
                        <span className="font-semibold text-green">Identical trading parameters</span>
                      </>
                    ) : (
                      <>
                        <SlidersHorizontal size={14} className="text-accent shrink-0" />
                        <span className="font-semibold text-text font-mono tabular-nums">
                          {comparison.totalDiffs} difference{comparison.totalDiffs === 1 ? '' : 's'}
                        </span>
                        <span className="text-dim text-[11px] truncate">
                          ({comparison.baseChanges.length} base
                          {comparison.variantComparisons.length > 0
                            ? ` · ${comparison.variantComparisons.filter((v) => v.status !== 'identical').length} variant diff`
                            : ''})
                        </span>
                      </>
                    )}
                  </div>
                  {canSelectCopyToActive && filteredBaseChanges.length > 0 && (
                    <span className="text-[10.5px] text-dim flex items-center gap-1">
                      <Sparkles size={11} className="text-accent shrink-0" />
                      Check rows below to cherry-pick into Active Draft
                    </span>
                  )}
                </div>

                {/* Base Strategy Diffs Table / Mobile Cards */}
                <div className="rounded-xl border border-border/55 bg-surface/65 overflow-hidden">
                  <div className="hidden sm:grid sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 px-3 py-2 bg-background/60 border-b border-border/50 text-[10.5px] font-semibold uppercase tracking-wide text-dim">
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

                {/* Matching Fields Disclosure */}
                {showMatching && filteredSameFields.length > 0 && (
                  <div className="rounded-xl border border-border/45 bg-background/30 overflow-hidden">
                    <div className="px-3 py-2 border-b border-border/40 text-[10.5px] font-semibold uppercase tracking-wide text-dim flex items-center justify-between">
                      <span>Matching Parameters</span>
                      <span className="font-mono tabular-nums">{filteredSameFields.length}</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:gap-px bg-border/25">
                      {filteredSameFields.map((item) => (
                        <div
                          key={item.field}
                          className="px-3 py-1.5 bg-surface/80 flex items-center justify-between gap-2 text-[11px]"
                        >
                          <span className="text-dim truncate">{item.label}</span>
                          <span className="font-mono tabular-nums text-text font-medium truncate max-w-[50%]">
                            {item.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Strategy Variants Comparison */}
                {filteredVariants.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-dim px-0.5">
                      <Layers size={12} className="text-accent" />
                      <span>Strategy Variants ({filteredVariants.length})</span>
                    </div>
                    {filteredVariants.map((vc) => {
                      const isExpanded = expandedVariantKey === vc.label || vc.status !== 'identical';
                      return (
                        <div
                          key={vc.label}
                          data-testid={`preset-compare-variant-${vc.label}`}
                          className="rounded-xl border border-border/55 bg-surface/65 overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedVariantKey((cur) => (cur === vc.label ? null : vc.label))
                            }
                            className="w-full min-h-[42px] px-3 py-2 flex items-center justify-between gap-2 text-left bg-background/45 hover:bg-background/65 cursor-pointer"
                          >
                            <div className="min-w-0 flex items-center gap-2">
                              <span className="text-xs font-bold text-text truncate">{vc.label}</span>
                              <span
                                className={cn(
                                  'text-[10px] font-semibold font-mono',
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
                                  ? `Only in ${leftOpt?.shortName}`
                                  : vc.status === 'only_right'
                                    ? `Only in ${rightOpt?.shortName}`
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

          {/* Sticky Footer Actions */}
          <div className="px-3.5 sm:px-4 py-2.5 border-t border-border/60 bg-surface flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0">
            <div className="text-[11px] text-dim flex items-center gap-1.5">
              <Shield size={12} className="text-accent shrink-0" />
              <span>Secrets and API credentials are excluded from preset diffs.</span>
            </div>
            <div className="flex items-center gap-2 justify-end flex-wrap">
              {canSelectCopyToActive && selectedFields.size > 0 && (
                <button
                  type="button"
                  data-testid="preset-compare-apply-selected"
                  onClick={handleApplySelected}
                  className="min-h-[42px] sm:min-h-[34px] px-3.5 rounded-xl bg-accent hover:bg-accent/90 text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  Apply {selectedFields.size} Field{selectedFields.size === 1 ? '' : 's'} to Draft
                </button>
              )}
              {onLoadPreset && rightOpt && !rightOpt.isActive && (
                <button
                  type="button"
                  data-testid="preset-compare-load-b"
                  onClick={() => {
                    onLoadPreset(rightOpt.preset || { name: rightOpt.name, config: rightOpt.config });
                    onOpenChange(false);
                  }}
                  className="min-h-[42px] sm:min-h-[34px] px-3.5 rounded-xl border border-accent/45 bg-accent/12 hover:bg-accent/20 text-accent text-xs font-semibold cursor-pointer transition-colors"
                >
                  Load B into Draft
                </button>
              )}
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="min-h-[42px] sm:min-h-[34px] px-3.5 rounded-xl border border-border/70 text-dim hover:text-text text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
              </Dialog.Close>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
});

export default PresetDiffCompareModal;
