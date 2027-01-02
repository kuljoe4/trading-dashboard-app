import React, { useState, useMemo, useCallback, useDeferredValue, useEffect } from 'react';
import {
  History,
  ChevronDown,
  Search,
  X,
  SlidersHorizontal,
  Package,
  Download,
  Trash2,
  Check,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import { SmoothCollapse } from '../ui/SmoothMotion';
import { cn } from '../ui/primitives';
import { fmtUSD, pnlClass } from '../../lib/theme';
import { MAX_SAVED_RUNS } from '../../utils/backtestHistory.js';
import { computeBacktestRuleSimilarity } from '../../utils/backtestComparison.js';
import {
  readPersistedFilter,
  writePersistedFilter,
} from '../../utils/filterPersistence.js';
import {
  HISTORY_OUTCOME_FILTERS,
  HISTORY_SCANNER_FILTERS,
  HISTORY_DURATION_FILTERS,
  HISTORY_INTEGRITY_FILTERS,
  HISTORY_SORT_OPTIONS,
  HISTORY_SORT_LABELS,
  HISTORY_DURATION_LABELS,
  indexSavedBacktestRuns,
  getSavedRunFilterOptions,
  countActiveHistorySecondaryFilters,
  filterAndSortSavedBacktests,
} from '../../utils/backtestHistoryFiltering.js';

const INITIAL_VISIBLE_ROWS = 12;
const LOAD_MORE_STEP = 20;

const formatDurationLabel = (d) => {
  const n = Number(d);
  if (!Number.isFinite(n) || n <= 0) return '14d';
  if (n === 365) return '1y';
  if (n === 730) return '2y';
  return `${n}d`;
};

const fmtCompactDateTime = (ts) => {
  if (!ts) return '-';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};

const SavedRunRow = React.memo(function SavedRunRow({
  item,
  similarity,
  isActive,
  isChecked,
  isBaseline,
  hasActiveResults,
  onToggleSelect,
  onLoadRun,
  onToggleBaseline,
  onDeleteRun,
}) {
  const { run, strategyLabel, pnl, pnlPct, winRate, totalTrades, days, timeframe, scannerMode, isFlagged, highWarnCount, warnCount } = item;
  const showMatch = Boolean(similarity && hasActiveResults && !isActive);

  return (
    <div
      className={cn(
        'flex items-center justify-between gap-2 py-1.5 px-2 rounded-lg transition-colors min-w-0 [contain:layout_style] [content-visibility:auto] [contain-intrinsic-size:48px]',
        isChecked
          ? 'bg-accent/12'
          : isActive
            ? 'bg-accent/8'
            : isBaseline
              ? 'bg-green/10'
              : 'hover:bg-surface-elevated/50'
      )}
    >
      <label className="flex items-center justify-center p-1 -ml-1 cursor-pointer shrink-0">
        <input
          type="checkbox"
          data-testid="bt-select-run-checkbox"
          checked={isChecked}
          onChange={() => onToggleSelect(run.id)}
          aria-label={`Select ${strategyLabel} for review bundle`}
          className="w-3.5 h-3.5 rounded border-border accent-accent cursor-pointer"
        />
      </label>

      <button
        type="button"
        onClick={() => onLoadRun(run)}
        title="Open this result without changing the next backtest setup"
        className="flex-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-left min-w-0 cursor-pointer"
      >
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
            <span className="text-xs font-semibold text-text whitespace-normal [overflow-wrap:anywhere] strategy-name">
              {strategyLabel}
            </span>
            {showMatch && (
              <span
                title={similarity.diffSummary}
                className={cn(
                  'text-[10px] font-mono font-semibold tabular-nums shrink-0',
                  similarity.tier === 'exact'
                    ? 'text-green'
                    : similarity.tier === 'close'
                      ? 'text-accent'
                      : 'text-dim'
                )}
              >
                · {similarity.score}% match
              </span>
            )}
            {isBaseline && (
              <span className="text-[10px] font-mono font-bold text-green shrink-0">· Baseline</span>
            )}
            {isFlagged && (
              <span
                title={`${warnCount} parity/integrity warning${warnCount === 1 ? '' : 's'}`}
                className={cn(
                  'inline-flex items-center shrink-0',
                  highWarnCount > 0 ? 'text-red' : 'text-amber-400'
                )}
              >
                <AlertTriangle size={11} />
              </span>
            )}
          </div>
          <div className="text-[10.5px] text-dim font-mono tabular-nums truncate">
            {formatDurationLabel(days)} · {timeframe} · {scannerMode === 'direct' ? 'Direct' : 'Scan'} · {run.symbols?.length || 0}p · {fmtCompactDateTime(run.savedAt)}
            {showMatch && similarity.diffCount > 0 && ` · Δ ${similarity.diffSummary}`}
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 font-mono tabular-nums text-[11px]">
          <span className={cn('font-semibold', pnlClass(pnl))}>
            {fmtUSD(pnl)} ({pnlPct >= 0 ? '+' : ''}{pnlPct}%)
          </span>
          <span className="text-[10.5px] text-dim">
            {winRate}% · {totalTrades}T
          </span>
        </div>
      </button>

      {hasActiveResults && !isActive && (
        <button
          type="button"
          data-testid="bt-compare-saved-run"
          onClick={() => onToggleBaseline(isBaseline ? null : run)}
          title={isBaseline ? 'Clear baseline comparison' : `Compare current results against ${strategyLabel}`}
          className={cn(
            'px-2 py-1 rounded-md border text-[10.5px] font-semibold shrink-0 cursor-pointer whitespace-nowrap transition-colors',
            isBaseline
              ? 'border-green/40 bg-green/15 text-green'
              : 'border-border/70 bg-background/60 text-dim hover:text-accent hover:border-accent/45'
          )}
        >
          {isBaseline ? 'Comparing' : 'Compare'}
        </button>
      )}

      <button
        type="button"
        onClick={() => onDeleteRun(run.id)}
        aria-label={`Delete saved backtest ${strategyLabel}`}
        className="p-1 rounded-md text-dim hover:text-red hover:bg-red/10 transition-colors shrink-0 cursor-pointer"
      >
        <Trash2 size={12} />
      </button>
    </div>
  );
});

export const SavedBacktestHistoryPanel = React.memo(function SavedBacktestHistoryPanel({
  savedRuns,
  expanded,
  onToggleExpanded,
  hasActiveResults,
  activeSavedRunId,
  baselineRunId,
  referenceRun = null,
  copiedTarget,
  onLoadRun,
  onToggleBaseline,
  onDeleteRun,
  onDeleteRuns,
  onClearAll,
  onCopyBundle,
  onDownloadBundle,
}) {
  const [selectedRunIds, setSelectedRunIds] = useState([]);
  const [searchText, setSearchText] = useState('');
  const deferredSearch = useDeferredValue(searchText);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_ROWS);

  // Persisted easy-nav filter & sort controls
  const [outcomeFilter, setOutcomeFilter] = useState(() =>
    readPersistedFilter('bt_history_outcome_filter', 'all', HISTORY_OUTCOME_FILTERS)
  );
  const [timeframeFilter, setTimeframeFilter] = useState(() =>
    readPersistedFilter('bt_history_tf_filter', 'all')
  );
  const [scannerFilter, setScannerFilter] = useState(() =>
    readPersistedFilter('bt_history_scanner_filter', 'all', HISTORY_SCANNER_FILTERS)
  );
  const [durationFilter, setDurationFilter] = useState(() =>
    readPersistedFilter('bt_history_duration_filter', 'all', HISTORY_DURATION_FILTERS)
  );
  const [integrityFilter, setIntegrityFilter] = useState(() =>
    readPersistedFilter('bt_history_integrity_filter', 'all', HISTORY_INTEGRITY_FILTERS)
  );
  const [sortBy, setSortBy] = useState(() =>
    readPersistedFilter('bt_history_sort_by', 'newest', HISTORY_SORT_OPTIONS)
  );
  const [filtersOpen, setFiltersOpen] = useState(() =>
    readPersistedFilter('bt_history_filters_open', false)
  );

  // Persist filter preferences cleanly
  useEffect(() => { writePersistedFilter('bt_history_outcome_filter', outcomeFilter); }, [outcomeFilter]);
  useEffect(() => { writePersistedFilter('bt_history_tf_filter', timeframeFilter); }, [timeframeFilter]);
  useEffect(() => { writePersistedFilter('bt_history_scanner_filter', scannerFilter); }, [scannerFilter]);
  useEffect(() => { writePersistedFilter('bt_history_duration_filter', durationFilter); }, [durationFilter]);
  useEffect(() => { writePersistedFilter('bt_history_integrity_filter', integrityFilter); }, [integrityFilter]);
  useEffect(() => { writePersistedFilter('bt_history_sort_by', sortBy); }, [sortBy]);
  useEffect(() => { writePersistedFilter('bt_history_filters_open', filtersOpen); }, [filtersOpen]);

  // Pre-index saved runs once per savedRuns change (O(N), zero repeated parity/integrity audits on filter clicks)
  const indexedRuns = useMemo(() => indexSavedBacktestRuns(savedRuns), [savedRuns]);

  // Keep selected IDs synced if runs are deleted externally
  const validRunIdSet = useMemo(() => new Set(indexedRuns.map((r) => r.id)), [indexedRuns]);
  const selectedIdSet = useMemo(() => {
    const next = new Set();
    for (const id of selectedRunIds) {
      if (validRunIdSet.has(id)) next.add(id);
    }
    return next;
  }, [selectedRunIds, validRunIdSet]);

  const selectedRuns = useMemo(
    () => indexedRuns.filter((item) => selectedIdSet.has(item.id)).map((item) => item.run),
    [indexedRuns, selectedIdSet]
  );

  const filterOptions = useMemo(
    () => getSavedRunFilterOptions(indexedRuns, selectedIdSet),
    [indexedRuns, selectedIdSet]
  );

  // Fall back to 'all' if persisted timeframe no longer exists in saved runs
  const effectiveTimeframeFilter = useMemo(() => {
    if (timeframeFilter === 'all') return 'all';
    return filterOptions.timeframes.includes(timeframeFilter) ? timeframeFilter : 'all';
  }, [timeframeFilter, filterOptions.timeframes]);

  // Precompute rule-similarity scores against the active/loaded run once per change
  const similarityById = useMemo(() => {
    if (!hasActiveResults || !referenceRun) return null;
    const map = new Map();
    for (const item of indexedRuns) {
      if (item.id === activeSavedRunId) continue;
      map.set(item.id, computeBacktestRuleSimilarity(referenceRun, item.run));
    }
    return map;
  }, [hasActiveResults, referenceRun, indexedRuns, activeSavedRunId]);

  const effectiveSortBy = sortBy === 'rule_match' && !similarityById ? 'newest' : sortBy;

  const activeSecondaryCount = useMemo(
    () =>
      countActiveHistorySecondaryFilters({
        timeframeFilter: effectiveTimeframeFilter,
        scannerFilter,
        durationFilter,
        integrityFilter,
        sortBy: effectiveSortBy,
      }),
    [effectiveTimeframeFilter, scannerFilter, durationFilter, integrityFilter, effectiveSortBy]
  );

  const filteredItems = useMemo(
    () =>
      filterAndSortSavedBacktests(indexedRuns, {
        outcomeFilter,
        timeframeFilter: effectiveTimeframeFilter,
        scannerFilter,
        durationFilter,
        integrityFilter,
        sortBy: effectiveSortBy,
        searchQuery: deferredSearch,
        selectedIdSet,
        similarityById,
      }),
    [
      indexedRuns,
      outcomeFilter,
      effectiveTimeframeFilter,
      scannerFilter,
      durationFilter,
      integrityFilter,
      effectiveSortBy,
      deferredSearch,
      selectedIdSet,
      similarityById,
    ]
  );

  // Reset DOM window when filters or search change so list stays snappy
  useEffect(() => {
    setVisibleLimit(INITIAL_VISIBLE_ROWS);
  }, [outcomeFilter, effectiveTimeframeFilter, scannerFilter, durationFilter, integrityFilter, effectiveSortBy, deferredSearch]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleLimit),
    [filteredItems, visibleLimit]
  );
  const remainingCount = Math.max(0, filteredItems.length - visibleItems.length);

  const allFilteredSelected = useMemo(
    () => filteredItems.length > 0 && filteredItems.every((item) => selectedIdSet.has(item.id)),
    [filteredItems, selectedIdSet]
  );

  const handleToggleSelect = useCallback((id) => {
    if (!id) return;
    setSelectedRunIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const handleToggleSelectAllFiltered = useCallback(() => {
    const ids = filteredItems.map((item) => item.id).filter(Boolean);
    if (ids.length === 0) return;
    if (allFilteredSelected) {
      const idSet = new Set(ids);
      setSelectedRunIds((prev) => prev.filter((id) => !idSet.has(id)));
    } else {
      setSelectedRunIds((prev) => Array.from(new Set([...prev, ...ids])));
    }
  }, [filteredItems, allFilteredSelected]);

  const handleResetFilters = useCallback(() => {
    setOutcomeFilter('all');
    setTimeframeFilter('all');
    setScannerFilter('all');
    setDurationFilter('all');
    setIntegrityFilter('all');
    setSortBy('newest');
    setSearchText('');
  }, []);

  const handleDeleteSelected = useCallback(() => {
    const ids = Array.from(selectedIdSet);
    if (ids.length === 0) return;
    onDeleteRuns(ids);
    setSelectedRunIds([]);
  }, [selectedIdSet, onDeleteRuns]);

  const handleClearAllRuns = useCallback(() => {
    setSelectedRunIds([]);
    setSearchText('');
    onClearAll();
  }, [onClearAll]);

  const isOpen = expanded || !hasActiveResults;

  // Build concise collapsed filter summary
  const activeSummaryParts = useMemo(() => {
    const parts = [];
    if (effectiveTimeframeFilter !== 'all') parts.push(`TF: ${effectiveTimeframeFilter}`);
    if (scannerFilter !== 'all') parts.push(scannerFilter === 'scanner' ? 'Scanner ON' : 'Direct');
    if (durationFilter !== 'all') parts.push(HISTORY_DURATION_LABELS[durationFilter] || durationFilter);
    if (integrityFilter !== 'all') parts.push(integrityFilter === 'flagged' ? 'Flagged' : 'Clean');
    if (effectiveSortBy !== 'newest') parts.push(`Sort: ${HISTORY_SORT_LABELS[effectiveSortBy] || effectiveSortBy}`);
    return parts;
  }, [effectiveTimeframeFilter, scannerFilter, durationFilter, integrityFilter, effectiveSortBy]);

  if (!Array.isArray(savedRuns) || savedRuns.length === 0) {
    return null;
  }

  return (
    <div className="bg-surface border border-border rounded-2xl px-3 py-2 sm:px-3.5 sm:py-2.5 flex flex-col gap-1.5 min-w-0 [contain:layout_style]">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <button
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={isOpen}
          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
        >
          <History size={14} className="text-dim group-hover:text-accent shrink-0 transition-colors" />
          <h3 className="text-xs sm:text-sm font-semibold text-text truncate">Saved Backtests</h3>
          <span className="text-[11px] text-dim font-mono tabular-nums shrink-0">
            · {savedRuns.length}/{MAX_SAVED_RUNS}
          </span>
          {selectedRuns.length > 0 && (
            <span className="text-[10.5px] text-accent font-mono font-semibold tabular-nums shrink-0">
              · {selectedRuns.length} selected
            </span>
          )}
          <ChevronDown
            size={13}
            className={cn(
              'text-dim transition-transform duration-200 ml-0.5 shrink-0',
              isOpen && 'rotate-180'
            )}
          />
        </button>

        {isOpen && (
          <button
            type="button"
            onClick={handleClearAllRuns}
            className="text-[11px] font-medium text-dim hover:text-red transition-colors cursor-pointer px-2 py-0.5 rounded-md hover:bg-surface-elevated/60 shrink-0"
          >
            Clear all
          </button>
        )}
      </div>

      <SmoothCollapse isOpen={isOpen} duration={0.2}>
        <div className="flex flex-col gap-2 pt-1.5 border-t border-border/40">
          {/* Primary Quick Navigation Row: Outcome Tabs + Search + Secondary Filters Toggle */}
          {savedRuns.length > 1 && (
            <div className="flex flex-col gap-1.5 min-w-0">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 min-w-0">
                {/* 4-Tab Mobile-First Outcome Filter Strip */}
                <div
                  data-testid="bt-history-outcome-filter"
                  className="grid grid-cols-4 sm:flex items-center gap-1 bg-background/55 border border-border/50 rounded-xl p-0.5 min-w-0"
                >
                  {[
                    { id: 'all', label: 'All', count: filterOptions.counts.all },
                    { id: 'profitable', label: 'Profit', count: filterOptions.counts.profitable },
                    { id: 'loss', label: 'Loss', count: filterOptions.counts.loss },
                    { id: 'selected', label: 'Selected', count: filterOptions.counts.selected },
                  ].map((tab) => {
                    const active = outcomeFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setOutcomeFilter(tab.id)}
                        className={cn(
                          'min-h-[34px] sm:min-h-[28px] px-2 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer inline-flex items-center justify-center gap-1 whitespace-nowrap',
                          active
                            ? 'bg-accent/15 text-accent border border-accent/40'
                            : 'text-dim hover:text-text border border-transparent'
                        )}
                      >
                        <span>{tab.label}</span>
                        <span className="text-[10px] font-mono tabular-nums opacity-75">{tab.count}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Search + Progressive Filters Button */}
                <div className="flex items-center gap-1.5 flex-1 sm:max-w-[340px] min-w-0">
                  <div className="relative flex-1 min-w-0">
                    <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dim pointer-events-none" />
                    <input
                      type="text"
                      data-testid="bt-history-search-input"
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      placeholder="Search strategy, TF, pair…"
                      aria-label="Filter saved backtest runs"
                      className="w-full h-[34px] sm:h-[30px] pl-7 pr-6 rounded-lg bg-background/60 border border-border/60 text-xs text-text placeholder:text-dim focus:outline-none focus:border-accent/50"
                    />
                    {searchText && (
                      <button
                        type="button"
                        onClick={() => setSearchText('')}
                        aria-label="Clear saved backtest search"
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-dim hover:text-text cursor-pointer"
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>

                  {similarityById && savedRuns.length > 1 && (
                    <button
                      type="button"
                      data-testid="bt-history-sort-match-btn"
                      onClick={() => setSortBy((prev) => (prev === 'rule_match' ? 'newest' : 'rule_match'))}
                      title="Sort saved backtests by closest matching rules to the active run"
                      className={cn(
                        'min-h-[34px] sm:min-h-[30px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap transition-colors',
                        effectiveSortBy === 'rule_match'
                          ? 'border-accent/45 bg-accent/15 text-accent'
                          : 'border-border/60 bg-background/60 text-dim hover:text-text hover:border-border-hover'
                      )}
                    >
                      <span>Match %</span>
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="bt-history-filters-toggle"
                    onClick={() => setFiltersOpen((v) => !v)}
                    aria-expanded={filtersOpen}
                    className={cn(
                      'min-h-[34px] sm:min-h-[30px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap transition-colors',
                      filtersOpen || activeSecondaryCount > 0
                        ? 'border-accent/45 bg-accent/12 text-accent'
                        : 'border-border/60 bg-background/60 text-dim hover:text-text hover:border-border-hover'
                    )}
                  >
                    <SlidersHorizontal size={11} />
                    <span>Filters</span>
                    {activeSecondaryCount > 0 && (
                      <span className="font-mono tabular-nums text-[10px] font-bold">
                        ({activeSecondaryCount})
                      </span>
                    )}
                  </button>
                </div>
              </div>

              {/* Quiet Collapsed Active Filters Summary */}
              {!filtersOpen && activeSecondaryCount > 0 && (
                <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-background/40 border border-border/40 text-[10.5px] text-dim min-w-0">
                  <span className="truncate font-mono">
                    {activeSummaryParts.join(' · ')}
                  </span>
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="text-accent hover:underline font-semibold shrink-0 cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              )}

              {/* Progressive Secondary Filters & Sort Drawer */}
              <SmoothCollapse isOpen={filtersOpen} duration={0.18}>
                <div
                  data-testid="bt-history-filters-drawer"
                  className="rounded-xl bg-background/50 border border-border/50 p-2 flex flex-col gap-1.5 text-[11px]"
                >
                  {/* Timeframe (dynamic from history) */}
                  {filterOptions.timeframes.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5" data-testid="bt-history-tf-filter">
                      <span className="text-[10.5px] font-semibold text-dim w-[72px] shrink-0">Timeframe</span>
                      <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
                        {['all', ...filterOptions.timeframes].map((tf) => (
                          <button
                            key={tf}
                            type="button"
                            onClick={() => setTimeframeFilter(tf)}
                            className={cn(
                              'px-2 py-0.5 rounded-md border text-[10.5px] font-mono cursor-pointer transition-colors',
                              effectiveTimeframeFilter === tf
                                ? 'border-accent/50 bg-accent/15 text-accent font-semibold'
                                : 'border-border/60 bg-background/60 text-dim hover:text-text'
                            )}
                          >
                            {tf === 'all' ? 'All' : tf}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Scanner Mode */}
                  <div className="flex flex-wrap items-center gap-1.5" data-testid="bt-history-scanner-filter">
                    <span className="text-[10.5px] font-semibold text-dim w-[72px] shrink-0">Scanner</span>
                    <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
                      {[
                        { id: 'all', label: 'All' },
                        { id: 'scanner', label: `Scanner ON (${filterOptions.counts.scanner})` },
                        { id: 'direct', label: `Direct (${filterOptions.counts.direct})` },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setScannerFilter(opt.id)}
                          className={cn(
                            'px-2 py-0.5 rounded-md border text-[10.5px] cursor-pointer transition-colors',
                            scannerFilter === opt.id
                              ? 'border-accent/50 bg-accent/15 text-accent font-semibold'
                              : 'border-border/60 bg-background/60 text-dim hover:text-text'
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Duration Window */}
                  {filterOptions.durationBuckets.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5" data-testid="bt-history-duration-filter">
                      <span className="text-[10.5px] font-semibold text-dim w-[72px] shrink-0">Window</span>
                      <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
                        {['all', ...filterOptions.durationBuckets].map((bucket) => (
                          <button
                            key={bucket}
                            type="button"
                            onClick={() => setDurationFilter(bucket)}
                            className={cn(
                              'px-2 py-0.5 rounded-md border text-[10.5px] cursor-pointer transition-colors',
                              durationFilter === bucket
                                ? 'border-accent/50 bg-accent/15 text-accent font-semibold'
                                : 'border-border/60 bg-background/60 text-dim hover:text-text'
                            )}
                          >
                            {HISTORY_DURATION_LABELS[bucket]}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Integrity / Parity Audit */}
                  <div className="flex flex-wrap items-center gap-1.5" data-testid="bt-history-integrity-filter">
                    <span className="text-[10.5px] font-semibold text-dim w-[72px] shrink-0">Integrity</span>
                    <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
                      {[
                        { id: 'all', label: 'All' },
                        { id: 'clean', label: `Clean (${filterOptions.counts.clean})` },
                        { id: 'flagged', label: `Flagged (${filterOptions.counts.flagged})` },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setIntegrityFilter(opt.id)}
                          className={cn(
                            'px-2 py-0.5 rounded-md border text-[10.5px] cursor-pointer transition-colors',
                            integrityFilter === opt.id
                              ? 'border-accent/50 bg-accent/15 text-accent font-semibold'
                              : 'border-border/60 bg-background/60 text-dim hover:text-text'
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Sort Order */}
                  <div className="flex flex-wrap items-center gap-1.5" data-testid="bt-history-sort-filter">
                    <span className="text-[10.5px] font-semibold text-dim w-[72px] shrink-0">Sort by</span>
                    <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
                      {HISTORY_SORT_OPTIONS.filter((k) => k !== 'rule_match' || Boolean(similarityById)).map((key) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setSortBy(key)}
                          className={cn(
                            'px-2 py-0.5 rounded-md border text-[10.5px] cursor-pointer transition-colors',
                            effectiveSortBy === key
                              ? 'border-accent/50 bg-accent/15 text-accent font-semibold'
                              : 'border-border/60 bg-background/60 text-dim hover:text-text'
                          )}
                        >
                          {HISTORY_SORT_LABELS[key]}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Drawer Footer */}
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/40 text-[10.5px] text-dim">
                    <span className="font-mono tabular-nums">
                      Showing {filteredItems.length} of {indexedRuns.length} saved runs
                    </span>
                    {(activeSecondaryCount > 0 || outcomeFilter !== 'all' || searchText) && (
                      <button
                        type="button"
                        data-testid="bt-history-reset-filters-btn"
                        onClick={handleResetFilters}
                        className="inline-flex items-center gap-1 text-accent hover:underline font-semibold cursor-pointer"
                      >
                        <RotateCcw size={10} />
                        <span>Reset filters</span>
                      </button>
                    )}
                  </div>
                </div>
              </SmoothCollapse>
            </div>
          )}

          {/* Selection & Review Bundle Export Bar */}
          <div
            data-testid="bt-bundle-selection-bar"
            className="flex flex-wrap items-center justify-between gap-1.5 rounded-xl bg-background/55 border border-border/50 px-2.5 py-1 min-w-0"
          >
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                data-testid="bt-select-all-runs-btn"
                onClick={handleToggleSelectAllFiltered}
                disabled={filteredItems.length === 0}
                className="text-[11px] font-semibold text-dim hover:text-text disabled:opacity-40 transition-colors cursor-pointer px-1.5 py-0.5 rounded hover:bg-surface-elevated/70 whitespace-nowrap"
              >
                {allFilteredSelected
                  ? `Unselect (${filteredItems.length})`
                  : `Select ${filteredItems.length === indexedRuns.length ? 'all' : 'filtered'} (${filteredItems.length})`}
              </button>

              {selectedRuns.length > 0 ? (
                <>
                  <span className="text-[11px] font-mono tabular-nums text-accent font-semibold whitespace-nowrap">
                    {selectedRuns.length} selected
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedRunIds([])}
                    className="text-[10.5px] text-dim hover:text-text transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Clear
                  </button>
                </>
              ) : (
                <span className="text-[11px] text-dim truncate">
                  Check runs to copy or download a parity &amp; integrity bundle
                </span>
              )}
            </div>

            {selectedRuns.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                <button
                  type="button"
                  data-testid="bt-copy-selected-bundle-btn"
                  onClick={() => onCopyBundle(selectedRuns, 'selected_bundle')}
                  title="Copy paste-ready Markdown + JSON parity, funnel & integrity review bundle for all selected runs"
                  className="min-h-[28px] px-2.5 rounded-lg bg-accent/15 border border-accent/45 text-accent hover:bg-accent/25 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                >
                  {copiedTarget === 'selected_bundle' ? <Check size={12} className="text-green" /> : <Package size={12} />}
                  <span>
                    {copiedTarget === 'selected_bundle'
                      ? 'Bundle Copied'
                      : `Copy Paste Bundle (${selectedRuns.length})`}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="bt-download-selected-bundle-btn"
                  onClick={() => onDownloadBundle(selectedRuns)}
                  title="Download full JSON review bundle (all trades, symbol coverage, parity & funnel diagnostics)"
                  className="min-h-[28px] px-2 rounded-lg border border-border/70 bg-background/70 text-dim hover:text-text hover:border-border-hover text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                >
                  <Download size={11} />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  title={`Delete ${selectedRuns.length} selected saved run${selectedRuns.length === 1 ? '' : 's'}`}
                  aria-label="Delete selected saved backtests"
                  className="min-h-[28px] px-1.5 rounded-lg border border-border/70 bg-background/70 text-dim hover:text-red hover:border-red/40 transition-colors cursor-pointer inline-flex items-center"
                >
                  <Trash2 size={11} />
                </button>
              </div>
            )}
          </div>

          {/* Windowed Run List (Renders 12 rows initially with CSS content-visibility containment) */}
          <div className="divide-y divide-border/50 max-h-[280px] overflow-y-auto -mx-1 px-1">
            {visibleItems.length === 0 ? (
              <div className="py-5 text-center flex flex-col items-center gap-2">
                <span className="text-xs text-dim">
                  No saved backtests match the current filters.
                </span>
                {(activeSecondaryCount > 0 || outcomeFilter !== 'all' || searchText) && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="px-2.5 py-1 rounded-lg border border-border/70 bg-background/60 text-[11px] font-semibold text-accent hover:border-accent/50 cursor-pointer"
                  >
                    Reset all filters
                  </button>
                )}
              </div>
            ) : (
              <>
                {visibleItems.map((item) => (
                  <SavedRunRow
                    key={item.id}
                    item={item}
                    similarity={similarityById?.get(item.id) || null}
                    isActive={activeSavedRunId === item.id}
                    isChecked={selectedIdSet.has(item.id)}
                    isBaseline={baselineRunId === item.id}
                    hasActiveResults={hasActiveResults}
                    onToggleSelect={handleToggleSelect}
                    onLoadRun={onLoadRun}
                    onToggleBaseline={onToggleBaseline}
                    onDeleteRun={onDeleteRun}
                  />
                ))}

                {remainingCount > 0 && (
                  <div
                    data-testid="bt-history-load-more-bar"
                    className="pt-2 pb-1 flex items-center justify-center gap-2"
                  >
                    <button
                      type="button"
                      data-testid="bt-history-show-more-btn"
                      onClick={() => setVisibleLimit((n) => n + LOAD_MORE_STEP)}
                      className="px-3 py-1 rounded-lg border border-border/70 bg-background/60 text-[11px] font-semibold text-dim hover:text-text hover:border-border-hover cursor-pointer transition-colors"
                    >
                      Show {Math.min(LOAD_MORE_STEP, remainingCount)} more ({remainingCount} remaining)
                    </button>
                    {remainingCount > LOAD_MORE_STEP && (
                      <button
                        type="button"
                        onClick={() => setVisibleLimit(filteredItems.length)}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-dim hover:text-accent cursor-pointer transition-colors"
                      >
                        Show all
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </SmoothCollapse>
    </div>
  );
});

export default SavedBacktestHistoryPanel;
