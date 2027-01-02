import React, { useMemo, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ClipboardPaste, Copy, Download, Edit3, Filter, GitCompareArrows, GitMerge, Layers, Lock, Plus, RefreshCw, SlidersHorizontal, TrendingUp, Upload } from 'lucide-react'
import { cn, Btn, Tooltip } from '../../ui/primitives'
import { MotionSegmentedPill, SmoothCollapse } from '../../ui/SmoothMotion'
import { lazyWithRetry } from '../../../lib/lazy'
import { InlineSearchBar, InlineSearchTrigger } from '../../InlineExpandableSearch'
import { CONFIG_LIMITS } from '../../../constants/configLimits'
import { coerceAndSanitizeConfig } from '../configConstants'
import { getViewReductionPct } from '../../../utils/viewMode.js'
import { dualEngineEnabled } from '../../../utils/engineMode.js'
import { getAvailableCopyTargetModes, normalizeTradingMode } from '../../../utils/presetModeCopy.js'
import {
  countActiveSecondaryPresetFilters,
  getPresetTimeframeOptions,
} from '../../../utils/presetFiltering.js'
import { CopyToModeControl } from '../CopyToModeControl'
import { PresetItem } from '../PresetItem'

const PastWeekPromotionPanel = lazyWithRetry(() => import('../../PastWeekPromotionPanel').then(m => ({ default: m.PastWeekPromotionPanel })))

export const PresetsTab = React.memo(function PresetsTab({
  activeBasePresetName,
  activeGroupExpanded,
  addedGroupExpanded = true,
  activeVariants,
  addAlert,
  allVisibleSelected = false,
  baseConfigBackup,
  canonicalModalConfig,
  cfg,
  clearAllVariants,
  duplicatePreset,
  editingVariantIdx,
  filteredPresets,
  handleCopyActiveToClipboard,
  handleCopyActiveToMode = null,
  handleCopyPresetItem,
  handleCopyPresetToMode = null,
  handleCopySelectedPresets,
  handleCopySelectedPresetsToMode = null,
  handleDeleteSelectedPresets,
  handleExportPresetItem,
  handleExportSelectedPresets,
  handleExportSessionBundle,
  handleExportToFile,
  handleFileImport,
  handleOpenSaveAsNew,
  handlePasteActiveFromClipboard,
  handlePromotePastWeekFromModal,
  handleRollbackTimelineFromModal,
  handleSectionChange,
  handleSelectAllPresets,
  handleTogglePresetFilters,
  isCopyingToMode = false,
  isDirty,
  lastEditedLabel,
  lastEditedLocation,
  libraryExpanded,
  loadPreset,
  loadedPresetName,
  navigateToLastEdited,
  openPatchOverlay,
  openPresetCompare,
  openSectionId,
  presetBacktestFilter = 'all',
  presetFiltersExpanded,
  presetPartition,
  presetScopeFilter = 'all',
  presetSearch,
  presetSearchInputRef,
  presetSearchOpen,
  presetSideFilter = 'all',
  presetSortBy = 'default',
  presetTabFilter,
  presetTimeframeFilter = 'all',
  presetUsageFilter,
  presets,
  presetsLoading = false,
  presetsLoadError = null,
  onRetryPresets = null,
  promoteVariantToBaseByIndex,
  promotingStrategyLabel,
  promotionEvents,
  promotionEventsLoading,
  promotionPanelMode,
  recentExpanded,
  recordRecentlyUsed,
  resetPresetSecondaryFilters = null,
  runtimeStatusByName = null,
  runtimeSummary = null,
  savePreset,
  searchGroupOverrides,
  selectedDeletionStats = null,
  selectedEngine = null,
  selectedPresetNames,
  sessionActive,
  sessionList,
  setActiveGroupExpanded,
  setAddedGroupExpanded = () => {},
  setLibraryExpanded,
  setOpenSectionId,
  setPresetBacktestFilter = () => {},
  setPresetScopeFilter = () => {},
  setPresetSearch,
  setPresetSearchOpen,
  setPresetSideFilter = () => {},
  setPresetSortBy = () => {},
  setPresetTabFilter,
  setPresetTimeframeFilter = () => {},
  setPresetUsageFilter,
  setPresetToDelete,
  setRecentExpanded,
  setSearchGroupOverrides,
  setSelectedPresetNames,
  startEditingVariant,
  toggleSelectPreset,
  toggleVariant,
  tradeHistory,
  updateVariantsList,
  viewMode = 'full',
}) {
  const [presetsSubTab, setPresetsSubTab] = useState('library'); // 'library' | 'reviews'
  const availableTimeframes = useMemo(() => getPresetTimeframeOptions(presets), [presets]);
  const activeSecondaryFilterCount = useMemo(() => countActiveSecondaryPresetFilters({
    modeFilter: presetTabFilter,
    scopeFilter: presetScopeFilter,
    timeframeFilter: presetTimeframeFilter,
    sideFilter: presetSideFilter,
    backtestFilter: presetBacktestFilter,
    sortBy: presetSortBy,
  }), [presetTabFilter, presetScopeFilter, presetTimeframeFilter, presetSideFilter, presetBacktestFilter, presetSortBy]);
  const handleResetAllSecondaryFilters = () => {
    if (typeof resetPresetSecondaryFilters === 'function') {
      resetPresetSecondaryFilters();
    } else {
      setPresetTabFilter('all');
      setPresetScopeFilter('all');
      setPresetTimeframeFilter('all');
      setPresetSideFilter('all');
      setPresetBacktestFilter('all');
      setPresetSortBy('default');
    }
  };
  const isCompactPresetsView = getViewReductionPct(viewMode) >= 50;
  const presetsTotalCount = Array.isArray(presets) ? presets.length : 0;
  const reviewEventsCount = Array.isArray(promotionEvents) ? promotionEvents.length : 0;
  const currentActiveMode = normalizeTradingMode(cfg);
  const copyTargetModesByMode = useMemo(() => ({
    live: getAvailableCopyTargetModes({ currentMode: 'live', isDualEngine: dualEngineEnabled, activeEngine: selectedEngine }),
    testnet: getAvailableCopyTargetModes({ currentMode: 'testnet', isDualEngine: dualEngineEnabled, activeEngine: selectedEngine }),
    paper: getAvailableCopyTargetModes({ currentMode: 'paper', isDualEngine: dualEngineEnabled, activeEngine: selectedEngine }),
  }), [selectedEngine]);
  const activeCopyTargetModes = copyTargetModesByMode[currentActiveMode] || copyTargetModesByMode.paper;
  const bulkCopyTargetModes = useMemo(() => getAvailableCopyTargetModes({
    currentMode: selectedPresetNames.size === 1
      ? (() => {
          const onlyName = Array.from(selectedPresetNames)[0];
          const onlyPreset = (Array.isArray(presets) ? presets : []).find(x => x?.name === onlyName);
          return onlyPreset ? normalizeTradingMode(onlyPreset.config) : null;
        })()
      : null,
    isDualEngine: dualEngineEnabled,
    activeEngine: selectedEngine,
    includeCurrentForMixed: selectedPresetNames.size > 1 && !dualEngineEnabled,
  }), [presets, selectedEngine, selectedPresetNames]);
  const variantIndexByName = useMemo(() => {
    const map = new Map();
    if (Array.isArray(activeVariants)) {
      for (let i = 0; i < activeVariants.length; i++) {
        const label = activeVariants[i]?.strategy_label;
        if (label && !map.has(label)) map.set(label, i);
      }
    }
    return map;
  }, [activeVariants]);
  return (
          <div id="config-panel-presets"
            role="tabpanel"
            aria-labelledby="config-tab-presets"
            className="flex flex-col gap-0"
          >
            {/* Sticky Presets Workspace Header: Dedicated Library vs Risk Reviews Sub-Tabs */}
            <div className="sticky top-0 z-20 bg-surface flex flex-col gap-2 px-2.5 sm:px-4 py-2 border-b border-border/45">
              <div
                role="tablist"
                aria-label="Presets workspace views"
                data-testid="presets-subtab-switcher"
                className="grid grid-cols-2 sm:inline-flex sm:self-start items-center gap-1 p-0.5 rounded-xl bg-background/65 border border-border/50"
              >
                {[
                  { id: 'library', label: 'Presets Library', mobileLabel: 'Library', count: presetsTotalCount, icon: Layers },
                  { id: 'reviews', label: 'Risk Reviews', mobileLabel: 'Reviews', count: reviewEventsCount > 0 ? reviewEventsCount : null, icon: TrendingUp },
                ].map((sub) => {
                  const IconComp = sub.icon;
                  const isActiveSub = presetsSubTab === sub.id;
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      role="tab"
                      aria-selected={isActiveSub}
                      data-testid={`presets-subtab-${sub.id}`}
                      onClick={() => setPresetsSubTab(sub.id)}
                      className={cn(
                        "relative overflow-hidden min-h-[34px] sm:min-h-[28px] px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap flex items-center justify-center gap-1.5 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                        isActiveSub ? "text-accent" : "text-dim hover:text-text"
                      )}
                    >
                      {isActiveSub && (
                        <MotionSegmentedPill
                          layoutId="presets-workspace-subtab"
                          className="rounded-lg bg-accent/15 border border-accent/35 z-0"
                        />
                      )}
                      <span className="relative z-10 inline-flex items-center gap-1.5">
                        <IconComp size={12} className="shrink-0" />
                        <span className="sm:hidden">{sub.mobileLabel}</span>
                        <span className="hidden sm:inline">{sub.label}</span>
                        {sub.count !== null && (
                          <span className="font-mono tabular-nums text-[10.5px] opacity-80">
                            {sub.count}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>

              {presetsSubTab === 'library' && (presetSearchOpen ? (
                <InlineSearchBar
                  size="sm"
                  inputRef={presetSearchInputRef}
                  value={presetSearch}
                  onChange={setPresetSearch}
                  onClose={() => setPresetSearchOpen(false)}
                  placeholder="Search name, mode, or status (running, paused, idle)..."
                  ariaLabel="Search presets by name or mode"
                  testId="presets-search-expanded-bar"
                  doneTestId="presets-search-done-btn"
                />
              ) : (
                <div className="flex items-center gap-1 sm:gap-1.5 min-h-[36px] sm:min-h-[32px]">
                  <InlineSearchTrigger
                    size="sm"
                    shortcutHint
                    value={presetSearch}
                    onOpen={() => setPresetSearchOpen(true)}
                    onClear={() => setPresetSearch('')}
                    ariaLabel="Search presets"
                    activeAriaLabel={`Edit preset search: ${presetSearch}`}
                    clearAriaLabel="Clear active preset search"
                    title="Search presets"
                    testId="presets-search-open-btn"
                  />

                  <button
                    type="button"
                    onClick={() => handleOpenSaveAsNew(null)}
                    className="flex-1 sm:flex-initial min-h-[36px] sm:min-h-0 sm:h-8 px-2.5 sm:px-3 rounded-xl bg-accent hover:bg-accent/90 text-white text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer active:scale-95 whitespace-nowrap"
                  >
                    <Plus size={12} className="shrink-0" />
                    <span className="hidden sm:inline">Save as Preset</span>
                    <span className="sm:hidden">Save</span>
                  </button>

                  <button
                    type="button"
                    data-testid="presets-compare-open-btn"
                    disabled={!Array.isArray(presets) || presets.length === 0}
                    onClick={() => openPresetCompare('__active__', presets[0]?.name || '')}
                    title="Compare presets or active draft diffs side-by-side"
                    className={cn(
                      "flex-1 sm:flex-initial min-h-[36px] sm:min-h-0 sm:h-8 px-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1 whitespace-nowrap",
                      !Array.isArray(presets) || presets.length === 0
                        ? "border-border/40 text-dim/40 cursor-not-allowed"
                        : "border-border/70 text-dim hover:text-accent hover:border-accent/45 hover:bg-background/60 cursor-pointer"
                    )}
                  >
                    <GitCompareArrows size={13} className="shrink-0" />
                    <span>Compare</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenSectionId(openSectionId === 'presets_tools' ? null : 'presets_tools')}
                    aria-expanded={openSectionId === 'presets_tools'}
                    aria-label="Import, export, and clipboard preset tools"
                    title="Import, export & JSON tools"
                    className={cn(
                      "w-[36px] sm:w-auto min-h-[36px] sm:min-h-0 sm:h-8 sm:px-2.5 rounded-xl border text-xs font-semibold cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap shrink-0 sm:ml-auto",
                      openSectionId === 'presets_tools'
                        ? "bg-accent/12 border-accent/45 text-accent"
                        : "border-border/70 text-dim hover:text-text hover:bg-background/60"
                    )}
                  >
                    <SlidersHorizontal size={13} className="shrink-0" />
                    <span className="hidden sm:inline">Tools</span>
                  </button>
                </div>
              ))}

              {/* Collapsible Import / Export / Clipboard Tools */}
              {presetsSubTab === 'library' && (
              <SmoothCollapse isOpen={openSectionId === 'presets_tools'} duration={0.2} innerClassName="pt-1 pb-0.5">
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5">
                      <Btn
                        variant="ghost"
                        onClick={handleCopyActiveToClipboard}
                        title={editingVariantIdx !== null ? 'Copy ONLY the active variant JSON (no Base or sibling variants)' : 'Copy ONLY the active Base strategy JSON (no variants bundled)'}
                        className="min-h-[38px] sm:min-h-0 sm:h-8 border border-border hover:border-accent text-xs font-semibold"
                      >
                        <Copy size={12} className="mr-1.5 shrink-0" />
                        {editingVariantIdx !== null ? 'Copy variant' : 'Copy base'}
                      </Btn>
                      <Btn
                        variant="ghost"
                        onClick={handlePasteActiveFromClipboard}
                        title="Safely paste JSON as a new Preset, Variant, Patch, or explicit Replace"
                        className="min-h-[38px] sm:min-h-0 sm:h-8 border border-border hover:border-accent text-xs font-semibold"
                      >
                        <ClipboardPaste size={12} className="mr-1.5 shrink-0" /> Paste JSON
                      </Btn>
                      <Btn variant="ghost" onClick={openPatchOverlay} className="min-h-[38px] sm:min-h-0 sm:h-8 border border-border hover:border-accent text-xs font-semibold">
                        <GitMerge size={12} className="mr-1.5 shrink-0" /> Patch JSON
                      </Btn>
                      <Btn
                        variant="ghost"
                        onClick={handleExportToFile}
                        title={editingVariantIdx !== null ? 'Export ONLY this variant to a clean JSON file' : 'Export ONLY the Base strategy to a clean JSON file'}
                        className="min-h-[38px] sm:min-h-0 sm:h-8 border border-border hover:border-accent text-xs font-semibold"
                      >
                        <Download size={12} className="mr-1.5 shrink-0" />
                        {editingVariantIdx !== null ? 'Export variant' : 'Export base'}
                      </Btn>
                      {editingVariantIdx === null && activeVariants.length > 0 && handleExportSessionBundle && (
                        <Btn
                          variant="ghost"
                          onClick={handleExportSessionBundle}
                          title={`Export Base + ${activeVariants.length} staged variant(s) as a full session bundle`}
                          className="min-h-[38px] sm:min-h-0 sm:h-8 border border-accent/35 text-accent hover:border-accent text-xs font-semibold"
                        >
                          <Layers size={12} className="mr-1.5 shrink-0" /> Export bundle
                        </Btn>
                      )}
                      <label className="relative flex items-center justify-center border border-border hover:border-accent rounded-lg text-xs font-semibold cursor-pointer text-text hover:text-accent transition-colors min-h-[38px] sm:min-h-0 sm:h-8">
                        <input type="file" accept=".json" onChange={handleFileImport} className="absolute inset-0 opacity-0 cursor-pointer" />
                        <Upload size={12} className="mr-1.5 shrink-0" /> Import File
                      </label>
                      {handleCopyActiveToMode && activeCopyTargetModes.length > 0 && (
                        <CopyToModeControl
                          targetModes={activeCopyTargetModes}
                          onCopyToMode={handleCopyActiveToMode}
                          loading={isCopyingToMode}
                          labelPrefix={editingVariantIdx !== null ? 'Variant →' : 'Copy to'}
                          menuLabel={editingVariantIdx !== null ? 'Variant → mode' : 'Copy to mode'}
                          testId="presets-tools-copy-to-mode"
                        />
                      )}
                </div>
              </SmoothCollapse>
              )}
            </div>

            {presetsSubTab === 'reviews' ? (
              /* Dedicated Spacious Risk Reviews & Promotion Timeline Tab */
              <div
                data-testid="presets-reviews-tab-panel"
                className="px-3 sm:px-5 py-4 sm:py-5 flex flex-col gap-4"
              >
                <React.Suspense fallback={null}>
                  <PastWeekPromotionPanel
                    trades={tradeHistory}
                    sessions={sessionList}
                    activeConfig={canonicalModalConfig}
                    presets={presets}
                    mode={promotionPanelMode}
                    sessionActive={sessionActive}
                    promotingLabel={promotingStrategyLabel}
                    onPromoteStrategy={handlePromotePastWeekFromModal}
                    onRollbackEvent={handleRollbackTimelineFromModal}
                    promotionEvents={promotionEvents}
                    promotionEventsLoading={promotionEventsLoading}
                    standalone
                    storageKey="presets_past_week_promotion_expanded"
                  />
                </React.Suspense>
              </div>
            ) : (
            /* Scrollable Mobile-First Presets Library Workspace */
            <div className="px-3 sm:px-4 py-2.5 sm:py-3 flex flex-col gap-3">
              {/* Compact Active Strategy & Variant Portfolio Bar */}
              {(() => {
                const rootConfig = editingVariantIdx !== null ? baseConfigBackup : cfg;
                const activeMode = normalizeTradingMode(rootConfig || cfg);
                const activeModeLabel = activeMode === 'live' ? 'Live' : activeMode === 'testnet' ? 'Testnet' : 'Paper';
                const baseRiskPct = Number((editingVariantIdx !== null && baseConfigBackup ? baseConfigBackup.risk_pct_per_trade : cfg.risk_pct_per_trade) || 0);
                const variantRiskPct = activeVariants.reduce((acc, v) => acc + (Number(v?.risk_pct_per_trade) || 0), 0);
                const combinedPortfolioRisk = baseRiskPct + variantRiskPct;
                const maxTotalRisk = Number((editingVariantIdx !== null && baseConfigBackup ? baseConfigBackup.max_total_risk_pct : cfg.max_total_risk_pct) || CONFIG_LIMITS.MAX_TOTAL_RISK_DEFAULT);
                const riskFillPct = maxTotalRisk > 0 ? Math.min(100, (combinedPortfolioRisk / maxTotalRisk) * 100) : 0;

                const runningCount = runtimeSummary?.runningCount || 0;
                const pausedCount = runtimeSummary?.pausedCount || 0;
                const isSessionPaused = Boolean(runtimeSummary?.sessionPaused);
                const removableVariantsCount = runtimeSummary?.removableVariantsCount ?? activeVariants.length;
                const protectedVariantsCount = runtimeSummary?.protectedVariantsCount ?? 0;
                const allVariantsProtected = activeVariants.length > 0 && removableVariantsCount === 0;

                return (
                  <div className="rounded-xl border border-border/60 bg-background/45 px-2.5 py-2 flex flex-col gap-2">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                      <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                        <div className="flex items-center gap-x-1.5 gap-y-0.5 text-[10px] text-dim leading-snug flex-wrap">
                          <span className="whitespace-nowrap">Active</span>
                          <span aria-hidden="true" className="text-dim/45">·</span>
                          <span className={cn(
                            "font-medium whitespace-nowrap",
                            activeMode === 'live' ? "text-green" : activeMode === 'testnet' ? "text-accent" : "text-dim"
                          )}>
                            {activeModeLabel}
                          </span>
                          {sessionActive && (
                            <>
                              <span aria-hidden="true" className="text-dim/45">·</span>
                              <span
                                data-testid="presets-session-runtime-summary"
                                className={cn(
                                  "inline-flex items-center gap-1 font-semibold whitespace-nowrap",
                                  isSessionPaused ? "text-amber" : "text-green"
                                )}
                              >
                                <span className={cn(
                                  "w-1.5 h-1.5 rounded-full shrink-0",
                                  isSessionPaused ? "bg-amber" : "bg-green animate-pulse"
                                )} />
                                <span>
                                  {isSessionPaused
                                    ? 'Session Paused'
                                    : `${runningCount} Running${pausedCount > 0 ? ` · ${pausedCount} Paused` : ''}`}
                                </span>
                              </span>
                            </>
                          )}
                          {isDirty && (
                            <>
                              <span aria-hidden="true" className="text-dim/45">·</span>
                              <span className="text-amber font-semibold whitespace-nowrap">Modified</span>
                            </>
                          )}
                        </div>
                        <div className="text-xs sm:text-sm font-bold text-text truncate strategy-name tracking-tight leading-snug">
                          {activeBasePresetName || 'Custom Strategy'}
                        </div>
                      </div>

                      <div
                        data-testid="presets-last-edited-nav"
                        className="flex items-center gap-1.5 w-full sm:w-auto sm:max-w-[58%] min-w-0 shrink-0"
                      >
                        <button
                          type="button"
                          onClick={() => navigateToLastEdited('summary')}
                          className="w-full sm:w-auto min-w-0 max-w-full min-h-[34px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg bg-accent/15 hover:bg-accent/25 text-accent border border-accent/35 text-[11px] font-semibold inline-flex items-center justify-center sm:justify-start gap-1.5 transition-colors cursor-pointer"
                          title={`Jump back to ${lastEditedLabel}`}
                        >
                          <Edit3 size={11} className="shrink-0" />
                          <span className="truncate">Resume: {lastEditedLabel}</span>
                        </button>
                        {lastEditedLocation?.tab !== 'summary' && (
                          <button
                            type="button"
                            onClick={() => handleSectionChange('summary')}
                            className="hidden sm:inline-flex min-h-[34px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold text-dim hover:text-text hover:bg-background/70 border border-border/50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Overview
                          </button>
                        )}
                      </div>
                    </div>

                    {(!isCompactPresetsView || activeVariants.length > 0 || selectedPresetNames.size > 0) && (
                    <div className="pt-1.5 border-t border-border/30 flex items-center justify-between gap-2 text-[10.5px] flex-wrap">
                      {!isCompactPresetsView ? (
                      <div className="flex items-center gap-1.5 text-dim min-w-0">
                        <Layers size={11} className="text-accent shrink-0" />
                        <span className="whitespace-nowrap">
                          Var <strong className="font-mono tabular-nums text-accent">{activeVariants.length}/{CONFIG_LIMITS.MAX_VARIANTS}</strong>
                        </span>
                        <span aria-hidden="true" className="text-dim/45">·</span>
                        <span
                          className="whitespace-nowrap"
                          title={`Base (${baseRiskPct.toFixed(1)}%) + Variants (${variantRiskPct.toFixed(1)}%) vs ${maxTotalRisk}% cap`}
                        >
                          Risk <strong className={cn("font-mono tabular-nums", combinedPortfolioRisk > maxTotalRisk ? "text-amber" : "text-text")}>{combinedPortfolioRisk.toFixed(1)}%</strong>
                          <span className="font-mono tabular-nums text-dim/75">/{maxTotalRisk}%</span>
                        </span>
                        <div className="hidden xs:block w-12 h-1 rounded-full bg-surface-elevated overflow-hidden shrink-0">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all duration-300",
                              combinedPortfolioRisk > maxTotalRisk ? "bg-amber" : "bg-accent"
                            )}
                            style={{ width: `${riskFillPct}%` }}
                          />
                        </div>
                      </div>
                      ) : <div />}

                      <div className="flex items-center gap-2 shrink-0">
                        {activeVariants.length > 0 && (
                          allVariantsProtected ? (
                            <Tooltip content="All active variants are currently running or have open trades. Pause them first to remove.">
                              <button
                                type="button"
                                disabled
                                className="text-[11px] font-semibold text-amber/70 inline-flex items-center gap-1 px-1.5 py-0.5 rounded cursor-not-allowed"
                              >
                                <Lock size={10} />
                                <span>Variants locked</span>
                              </button>
                            </Tooltip>
                          ) : (
                            <button
                              type="button"
                              onClick={clearAllVariants}
                              title={protectedVariantsCount > 0 ? `Remove ${removableVariantsCount} paused/draft variant(s); ${protectedVariantsCount} running/protected variant(s) will stay` : 'Remove all variants from active orchestration'}
                              className="text-[11px] font-semibold text-red hover:text-red transition-colors cursor-pointer px-1.5 py-0.5 rounded hover:bg-red/10"
                            >
                              {protectedVariantsCount > 0 ? `Clear removable (${removableVariantsCount})` : 'Clear variants'}
                            </button>
                          )
                        )}
                        {Array.isArray(filteredPresets) && filteredPresets.length > 0 && (
                          <button
                            type="button"
                            onClick={handleSelectAllPresets}
                            className={cn(
                              "text-[11px] font-semibold transition-colors cursor-pointer px-1.5 py-0.5 rounded inline-flex items-center gap-1",
                              selectedPresetNames.size > 0
                                ? "text-accent bg-accent/10"
                                : "text-dim hover:text-text hover:bg-white/5"
                            )}
                          >
                            <Check size={10} />
                            <span>
                              {allVisibleSelected
                                ? 'Deselect all'
                                : selectedPresetNames.size > 0
                                  ? `Selected (${selectedPresetNames.size})`
                                  : filteredPresets.length < (Array.isArray(presets) ? presets.length : 0)
                                    ? `Select shown (${filteredPresets.length})`
                                    : 'Select all'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                    )}
                  </div>
                );
              })()}

              {/* Mobile-First Single-Row Usage Track & Progressive Filter Drawer */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-stretch sm:items-center gap-1.5">
                  {/* Segmented Usage Track: All | Active | Added | Recent | Others */}
                  <div
                    role="group"
                    aria-label="Filter presets by usage"
                    data-testid="presets-usage-filter"
                    className="flex-1 min-w-0 grid grid-cols-5 sm:flex sm:items-center gap-0.5 sm:gap-1 p-0.5 rounded-xl bg-background/65 border border-border/50"
                  >
                    {[
                      { id: 'all', label: 'All', mobileLabel: 'All', count: presetPartition.counts.all },
                      { id: 'active', label: 'Active', mobileLabel: 'Active', count: presetPartition.counts.active },
                      { id: 'added', label: 'Recently Added', mobileLabel: 'Added', count: presetPartition.counts.added || 0 },
                      { id: 'recent', label: 'Recently Used', mobileLabel: 'Recent', count: presetPartition.counts.recent },
                      { id: 'other', label: 'Others', mobileLabel: 'Others', count: presetPartition.counts.other },
                    ].map(f => (
                      <button
                        key={f.id}
                        type="button"
                        aria-pressed={presetUsageFilter === f.id}
                        onClick={() => setPresetUsageFilter(f.id)}
                        className={cn(
                          "min-h-[38px] sm:min-h-0 sm:h-8 px-1 sm:px-2 text-[10px] sm:text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap flex items-center justify-center gap-0.5 sm:gap-1 cursor-pointer sm:flex-1",
                          presetUsageFilter === f.id
                            ? f.id === 'active'
                              ? "bg-green/15 text-green border border-green/35"
                              : f.id === 'added'
                                ? "bg-accent/15 text-accent border border-accent/35"
                                : f.id === 'recent'
                                  ? "bg-amber/15 text-amber border border-amber/35"
                                  : "bg-surface-elevated text-text border border-border/80"
                            : "text-dim hover:text-text hover:bg-surface/40 border border-transparent"
                        )}
                      >
                        <span className="sm:hidden">{f.mobileLabel}</span>
                        <span className="hidden sm:inline">{f.label}</span>
                        <span className="text-[9.5px] sm:text-[10px] font-mono tabular-nums opacity-75">
                          {f.count}
                        </span>
                      </button>
                    ))}
                  </div>

                  {/* Secondary Filters Toggle (Mode, Scope, TF, Side, Backtest, Sort) */}
                  <button
                    type="button"
                    data-testid="presets-filters-toggle"
                    aria-expanded={presetFiltersExpanded}
                    aria-label={presetFiltersExpanded ? 'Hide preset filters' : 'Show preset filters'}
                    title="Filter by mode, scanner scope, timeframe, side, backtest config, or sort order"
                    onClick={handleTogglePresetFilters}
                    className={cn(
                      "min-w-[42px] sm:min-w-0 sm:h-9 px-2.5 rounded-xl border text-[11px] font-semibold flex items-center justify-center gap-1 shrink-0 cursor-pointer transition-colors whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                      presetFiltersExpanded || activeSecondaryFilterCount > 0
                        ? "bg-accent/15 border-accent/40 text-accent"
                        : "bg-background/65 border-border/50 text-dim hover:text-text hover:border-border"
                    )}
                  >
                    <Filter size={12} className="shrink-0" />
                    <span className="hidden sm:inline">Filters</span>
                    {activeSecondaryFilterCount > 0 && (
                      <span className="font-mono text-[10px] tabular-nums">{activeSecondaryFilterCount}</span>
                    )}
                    <ChevronDown size={11} className={cn("hidden sm:inline transition-transform duration-200", presetFiltersExpanded && "rotate-180")} />
                  </button>
                </div>

                {/* Quiet Active Filter Summary when Collapsed */}
                {!presetFiltersExpanded && activeSecondaryFilterCount > 0 && (() => {
                  const summaryParts = [];
                  if (presetTabFilter !== 'all') {
                    summaryParts.push(`Mode: ${presetTabFilter === 'live' ? 'Live' : presetTabFilter === 'testnet' ? 'Testnet' : presetTabFilter === 'paper' ? 'Paper' : 'Variants'}`);
                  }
                  if (presetScopeFilter !== 'all') {
                    summaryParts.push(`Scope: ${presetScopeFilter === 'dynamic' ? 'Dynamic' : 'Static'}`);
                  }
                  if (presetTimeframeFilter !== 'all') {
                    summaryParts.push(`TF: ${presetTimeframeFilter}`);
                  }
                  if (presetSideFilter !== 'all') {
                    summaryParts.push(`Side: ${presetSideFilter.toUpperCase()}`);
                  }
                  if (presetBacktestFilter !== 'all') {
                    summaryParts.push(presetBacktestFilter === 'with_bt' ? 'Has Backtest' : 'No Backtest');
                  }
                  if (presetSortBy !== 'default') {
                    const sortLabels = {
                      newest: 'Newest',
                      oldest: 'Oldest',
                      name_asc: 'A–Z',
                      name_desc: 'Z–A',
                      risk_asc: 'Risk ↑',
                      risk_desc: 'Risk ↓',
                    };
                    summaryParts.push(`Sort: ${sortLabels[presetSortBy] || presetSortBy}`);
                  }
                  return (
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-dim px-1 flex-wrap">
                      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        <span className="text-accent font-semibold truncate">{summaryParts.join(' · ')}</span>
                        <span aria-hidden="true" className="opacity-40">·</span>
                        <span className="tabular-nums shrink-0">{filteredPresets.length} shown</span>
                      </div>
                      <button
                        type="button"
                        onClick={handleResetAllSecondaryFilters}
                        className="text-red font-sans font-semibold hover:underline cursor-pointer shrink-0"
                      >
                        Reset filters
                      </button>
                    </div>
                  );
                })()}

                {/* Progressive Disclosure: Multi-Facet Preset Filters Drawer */}
                <SmoothCollapse isOpen={presetFiltersExpanded}>
                  <div
                    data-testid="presets-filters-drawer"
                    className="mt-0.5 p-2.5 rounded-xl border border-border/50 bg-background/45 flex flex-col gap-2.5"
                  >
                    {/* Row 1: Trading Mode */}
                    <div className="flex flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Mode</span>
                      <div className="grid grid-cols-3 xs:grid-cols-5 sm:flex sm:flex-wrap sm:items-center gap-1">
                        {[
                          { id: 'all', label: 'All', count: Array.isArray(presets) ? presets.length : 0 },
                          { id: 'live', label: 'Live' },
                          { id: 'testnet', label: 'Testnet' },
                          { id: 'paper', label: 'Paper' },
                          { id: 'variants', label: 'Variants', count: activeVariants.length, isVariantTab: true }
                        ].map(f => (
                          <button
                            key={f.id}
                            type="button"
                            aria-pressed={presetTabFilter === f.id}
                            onClick={() => setPresetTabFilter(f.id)}
                            className={cn(
                              "min-h-[34px] sm:min-h-0 sm:h-7 px-2 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap flex items-center justify-center gap-1 shrink-0 cursor-pointer",
                              presetTabFilter === f.id
                                ? f.isVariantTab
                                  ? "bg-accent/20 text-accent border border-accent/40"
                                  : "bg-accent/15 text-accent border border-accent/35"
                                : "bg-background/55 text-dim hover:text-text hover:bg-surface/50 border border-border/45"
                            )}
                          >
                            <span>{f.label}</span>
                            {f.count !== undefined && (
                              <span className={cn(
                                "text-[10px] font-mono tabular-nums opacity-85",
                                presetTabFilter === f.id
                                  ? (f.isVariantTab ? "text-text" : "text-accent")
                                  : "text-dim"
                              )}>
                                ({f.count})
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Row 2: Scanner Scope + Entry Side */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Scanner Scope</span>
                        <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-1" data-testid="presets-scope-filter">
                          {[
                            { id: 'all', label: 'All' },
                            { id: 'dynamic', label: 'Dynamic' },
                            { id: 'static', label: 'Static' },
                          ].map(opt => (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={presetScopeFilter === opt.id}
                              onClick={() => setPresetScopeFilter(opt.id)}
                              className={cn(
                                "min-h-[34px] sm:min-h-0 sm:h-7 px-2.5 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap flex items-center justify-center cursor-pointer",
                                presetScopeFilter === opt.id
                                  ? "bg-accent/15 text-accent border border-accent/35"
                                  : "bg-background/55 text-dim hover:text-text hover:bg-surface/50 border border-border/45"
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Entry Side</span>
                        <div className="grid grid-cols-4 sm:flex sm:flex-wrap gap-1" data-testid="presets-side-filter">
                          {[
                            { id: 'all', label: 'All' },
                            { id: 'both', label: 'Both' },
                            { id: 'long', label: 'Long' },
                            { id: 'short', label: 'Short' },
                          ].map(opt => (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={presetSideFilter === opt.id}
                              onClick={() => setPresetSideFilter(opt.id)}
                              className={cn(
                                "min-h-[34px] sm:min-h-0 sm:h-7 px-2 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap flex items-center justify-center cursor-pointer",
                                presetSideFilter === opt.id
                                  ? opt.id === 'long'
                                    ? "bg-green/15 text-green border border-green/35"
                                    : opt.id === 'short'
                                      ? "bg-red/15 text-red border border-red/35"
                                      : "bg-accent/15 text-accent border border-accent/35"
                                  : "bg-background/55 text-dim hover:text-text hover:bg-surface/50 border border-border/45"
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Row 3: Timeframe (dynamically populated from user's preset library) */}
                    {availableTimeframes.length > 0 && (
                      <div className="flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Timeframe</span>
                        <div className="flex flex-wrap items-center gap-1" data-testid="presets-timeframe-filter">
                          {['all', ...availableTimeframes].map(tf => (
                            <button
                              key={tf}
                              type="button"
                              aria-pressed={presetTimeframeFilter === tf}
                              onClick={() => setPresetTimeframeFilter(tf)}
                              className={cn(
                                "min-h-[32px] sm:min-h-0 sm:h-7 px-2 text-[11px] font-mono font-semibold rounded-lg transition-all whitespace-nowrap flex items-center justify-center cursor-pointer",
                                presetTimeframeFilter === tf
                                  ? "bg-accent/15 text-accent border border-accent/35"
                                  : "bg-background/55 text-dim hover:text-text hover:bg-surface/50 border border-border/45"
                              )}
                            >
                              {tf === 'all' ? 'All' : tf}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Row 4: Backtest Config + Sort Order */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Backtest Config</span>
                        <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-1" data-testid="presets-backtest-filter">
                          {[
                            { id: 'all', label: 'All' },
                            { id: 'with_bt', label: 'Has Config' },
                            { id: 'without_bt', label: 'None' },
                          ].map(opt => (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={presetBacktestFilter === opt.id}
                              onClick={() => setPresetBacktestFilter(opt.id)}
                              className={cn(
                                "min-h-[34px] sm:min-h-0 sm:h-7 px-2 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap flex items-center justify-center cursor-pointer",
                                presetBacktestFilter === opt.id
                                  ? "bg-accent/15 text-accent border border-accent/35"
                                  : "bg-background/55 text-dim hover:text-text hover:bg-surface/50 border border-border/45"
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Sort Order</span>
                        <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-1" data-testid="presets-sort-filter">
                          {[
                            { id: 'default', label: 'Smart' },
                            { id: 'newest', label: 'Newest' },
                            { id: 'name_asc', label: 'A–Z' },
                            { id: 'name_desc', label: 'Z–A' },
                            { id: 'risk_asc', label: 'Risk ↑' },
                            { id: 'risk_desc', label: 'Risk ↓' },
                          ].map(opt => (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={presetSortBy === opt.id}
                              onClick={() => setPresetSortBy(opt.id)}
                              className={cn(
                                "min-h-[34px] sm:min-h-0 sm:h-7 px-2 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap flex items-center justify-center cursor-pointer",
                                presetSortBy === opt.id
                                  ? "bg-accent/15 text-accent border border-accent/35"
                                  : "bg-background/55 text-dim hover:text-text hover:bg-surface/50 border border-border/45"
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Active Filter Reset Footer */}
                    {activeSecondaryFilterCount > 0 && (
                      <div className="pt-2 border-t border-border/35 flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-dim font-mono tabular-nums">
                          {activeSecondaryFilterCount} filter{activeSecondaryFilterCount === 1 ? '' : 's'} active · {filteredPresets.length} shown
                        </span>
                        <button
                          type="button"
                          onClick={handleResetAllSecondaryFilters}
                          className="text-red font-semibold hover:underline cursor-pointer"
                        >
                          Reset all filters
                        </button>
                      </div>
                    )}
                  </div>
                </SmoothCollapse>
              </div>

              {/* Stale Cache Refresh Notice when cached presets are shown after a refresh failure */}
              {presetsLoadError && Array.isArray(presets) && presets.length > 0 && (
                <div
                  data-testid="presets-stale-cache-banner"
                  className="px-3 py-2 rounded-xl border border-amber/35 bg-amber/[0.07] flex items-center justify-between gap-2 text-[11px]"
                >
                  <div className="flex items-center gap-1.5 text-amber min-w-0">
                    <AlertTriangle size={12} className="shrink-0" />
                    <span className="truncate">Showing cached presets · Sync failed</span>
                  </div>
                  {onRetryPresets && (
                    <button
                      type="button"
                      disabled={presetsLoading}
                      onClick={() => onRetryPresets()}
                      className="px-2.5 py-1 rounded-lg bg-amber/15 hover:bg-amber/25 border border-amber/35 text-amber font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw size={11} className={cn(presetsLoading && "animate-spin")} />
                      <span>Retry</span>
                    </button>
                  )}
                </div>
              )}

              {/* Presets Card Grid */}
              <div className="flex flex-col gap-2">
                {presetsLoading && (!Array.isArray(presets) || presets.length === 0) ? (
                  <div
                    data-testid="presets-loading-skeleton"
                    className="grid grid-cols-1 md:grid-cols-2 gap-2 sm:gap-2.5"
                    aria-busy="true"
                    aria-label="Loading presets"
                  >
                    {[0, 1, 2].map((idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-border/45 bg-surface-elevated/30 p-2.5 flex flex-col gap-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-col gap-1.5 flex-1">
                            <div className="h-2.5 w-28 rounded bg-border/45 skeleton-shimmer" />
                            <div className="h-3.5 w-44 rounded bg-border/55 skeleton-shimmer" />
                          </div>
                          <div className="h-6 w-12 rounded-lg bg-border/40 skeleton-shimmer" />
                        </div>
                        <div className="grid grid-cols-4 gap-1.5 pt-1.5 border-t border-border/25">
                          <div className="h-5 rounded bg-border/35 skeleton-shimmer" />
                          <div className="h-5 rounded bg-border/35 skeleton-shimmer" />
                          <div className="h-5 rounded bg-border/35 skeleton-shimmer" />
                          <div className="h-5 rounded bg-border/35 skeleton-shimmer" />
                        </div>
                        <div className="h-8 rounded-lg bg-border/35 skeleton-shimmer" />
                      </div>
                    ))}
                  </div>
                ) : presetsLoadError && (!Array.isArray(presets) || presets.length === 0) ? (
                  <div
                    data-testid="presets-load-error-state"
                    className="py-8 px-4 rounded-2xl border border-red/30 bg-red/[0.05] text-center flex flex-col items-center gap-2.5"
                  >
                    <div className="w-8 h-8 rounded-xl bg-red/12 border border-red/30 flex items-center justify-center text-red">
                      <AlertTriangle size={15} />
                    </div>
                    <div className="flex flex-col gap-1 max-w-xs">
                      <p className="text-xs font-semibold text-text">Could not load saved presets</p>
                      <p className="text-[11px] text-dim leading-relaxed break-words">{presetsLoadError}</p>
                    </div>
                    {onRetryPresets && (
                      <button
                        type="button"
                        disabled={presetsLoading}
                        onClick={() => onRetryPresets()}
                        className="min-h-[38px] sm:min-h-0 sm:h-8 px-4 rounded-xl bg-accent/15 hover:bg-accent/25 text-accent border border-accent/35 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw size={12} className={cn(presetsLoading && "animate-spin")} />
                        <span>Retry loading presets</span>
                      </button>
                    )}
                  </div>
                ) : filteredPresets.length === 0 ? (
                  <div className="py-10 px-4 rounded-2xl border border-border/45 bg-background/30 text-center text-dim text-xs flex flex-col items-center gap-3">
                    <p className="max-w-xs leading-relaxed">
                      {presetUsageFilter === 'active'
                        ? 'No active base, variant, or running session presets match these filters.'
                        : presetUsageFilter === 'added'
                          ? 'No recently added or imported presets match these filters (last 7 days).'
                          : presetUsageFilter === 'recent'
                            ? 'No recently used presets outside your active ones.'
                            : presetUsageFilter === 'other'
                              ? 'All matching presets are already active, recently added, or recently used.'
                              : 'No presets match your current search or filters.'}
                    </p>
                    <div className="flex items-center gap-2 flex-wrap justify-center">
                      {presetUsageFilter !== 'all' && (
                        <button
                          type="button"
                          onClick={() => setPresetUsageFilter('all')}
                          className="min-h-[38px] sm:min-h-0 sm:h-8 px-3.5 rounded-xl bg-accent/15 text-accent border border-accent/35 text-xs font-semibold cursor-pointer"
                        >
                          Show all groups
                        </button>
                      )}
                      {activeSecondaryFilterCount > 0 && (
                        <button
                          type="button"
                          onClick={handleResetAllSecondaryFilters}
                          className="min-h-[38px] sm:min-h-0 sm:h-8 px-3.5 rounded-xl bg-background border border-border text-text text-xs font-semibold cursor-pointer"
                        >
                          Reset filters
                        </button>
                      )}
                      {presetSearch && (
                        <button
                          type="button"
                          onClick={() => setPresetSearch('')}
                          className="min-h-[38px] sm:min-h-0 sm:h-8 px-3.5 rounded-xl bg-background border border-border text-text text-xs font-semibold cursor-pointer"
                        >
                          Clear search query
                        </button>
                      )}
                    </div>
                  </div>
                ) : (() => {
                  const renderPresetRow = (p) => {
                    const variantIndex = variantIndexByName.has(p.name) ? variantIndexByName.get(p.name) : -1;
                    const isVariant = variantIndex !== -1;
                    const isEditingVariant = editingVariantIdx === variantIndex && isVariant;
                    const isLoaded = (activeBasePresetName === p.name) && !isVariant;
                    const liveVariantConfig = isVariant
                      ? (isEditingVariant ? cfg : activeVariants[variantIndex])
                      : null;
                    const itemMode = normalizeTradingMode(liveVariantConfig || p.config);
                    const itemCopyTargets = copyTargetModesByMode[itemMode] || copyTargetModesByMode.paper;
                    return (
                      <PresetItem
                        key={p.name}
                        preset={p}
                        effectiveConfig={liveVariantConfig}
                        variantIndex={variantIndex}
                        isLoaded={isLoaded}
                        isDirty={isDirty && (!isLoaded || editingVariantIdx === null)}
                        onLoad={loadPreset}
                        onToggleVariant={toggleVariant}
                        onDelete={(e, name) => { e.stopPropagation(); setPresetToDelete(name); }}
                        isVariant={isVariant}
                        isEditingVariant={isEditingVariant}
                        onEditVariant={() => startEditingVariant(p, variantIndex)}
                        onPromoteVariant={() => promoteVariantToBaseByIndex(variantIndex)}
                        sessionActive={sessionActive}
                        isSelected={selectedPresetNames.has(p.name)}
                        onToggleSelect={toggleSelectPreset}
                        currentCfg={isLoaded && isDirty && editingVariantIdx === null ? cfg : null}
                        onSave={(name) => savePreset(name)}
                        onSaveAsNew={() => handleOpenSaveAsNew(
                          liveVariantConfig
                            ? { ...p, config: coerceAndSanitizeConfig(liveVariantConfig, true) }
                            : p
                        )}
                        onCopyPreset={handleCopyPresetItem ? () => handleCopyPresetItem(p, { isVariant, variantIndex, liveConfig: liveVariantConfig }) : undefined}
                        onExportPreset={handleExportPresetItem ? () => handleExportPresetItem(p, { isVariant, variantIndex, liveConfig: liveVariantConfig }) : undefined}
                        onCopyToMode={handleCopyPresetToMode ? (targetPreset, modeOption) => handleCopyPresetToMode(targetPreset, modeOption, { isVariant, variantIndex, liveConfig: liveVariantConfig }) : null}
                        copyTargetModes={itemCopyTargets}
                        isCopyingMode={isCopyingToMode}
                        onRevert={() => {
                          const revertTargetName = activeBasePresetName || loadedPresetName || p.name;
                          const original = (Array.isArray(presets) ? presets : []).find(x => x.name === revertTargetName);
                          if (original) loadPreset(original);
                        }}
                        onDuplicate={() => duplicatePreset(p)}
                        onEditBase={editingVariantIdx === null ? () => navigateToLastEdited('summary') : undefined}
                        onCompare={(targetPreset) => openPresetCompare('__active__', targetPreset.name)}
                        lastEditedLabel={lastEditedLabel}
                        usageMeta={presetPartition.metaByName.get(p.name) || null}
                        runtimeStatus={runtimeStatusByName?.get(p.name) || null}
                        viewMode={viewMode}
                      />
                    );
                  };

                  if (presetUsageFilter !== 'all' || (presetSortBy && presetSortBy !== 'default')) {
                    return (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 sm:gap-2.5">
                        {filteredPresets.map(renderPresetRow)}
                      </div>
                    );
                  }

                  const groupSections = [
                    {
                      id: 'active',
                      title: 'Active',
                      subtitle: 'Loaded base, active variants & running sessions',
                      list: presetPartition.groups.active,
                      accentClass: 'text-green',
                      expanded: activeGroupExpanded,
                      onToggle: () => setActiveGroupExpanded((prev) => !prev),
                    },
                    {
                      id: 'added',
                      title: 'Recently Added',
                      subtitle: 'New & imported in the last 7 days',
                      list: presetPartition.groups.added || [],
                      accentClass: 'text-accent',
                      expanded: addedGroupExpanded,
                      onToggle: () => setAddedGroupExpanded((prev) => !prev),
                    },
                    {
                      id: 'recent',
                      title: 'Recently Used',
                      subtitle: 'Recent sessions & loaded configs',
                      list: presetPartition.groups.recent,
                      accentClass: 'text-amber',
                      expanded: recentExpanded,
                      onToggle: () => setRecentExpanded((prev) => !prev),
                    },
                    {
                      id: 'other',
                      title: 'Others',
                      subtitle: 'Saved library',
                      list: presetPartition.groups.other,
                      accentClass: 'text-dim',
                      expanded: libraryExpanded,
                      onToggle: () => setLibraryExpanded((prev) => !prev),
                    },
                  ].filter(g => g.list.length > 0);

                  const showHeaders = groupSections.length > 1 || (groupSections.length === 1 && groupSections[0].id !== 'other');
                  if (!showHeaders) {
                    return (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 sm:gap-2.5">
                        {filteredPresets.map(renderPresetRow)}
                      </div>
                    );
                  }

                  const isSearchingPresets = presetSearch.trim().length > 0;

                  return groupSections.map((group) => {
                    const isGroupOpen = isSearchingPresets
                      ? (searchGroupOverrides[group.id] !== undefined ? searchGroupOverrides[group.id] : true)
                      : group.expanded;
                    const handleToggleGroup = () => {
                      if (isSearchingPresets) {
                        setSearchGroupOverrides((prev) => ({ ...prev, [group.id]: !isGroupOpen }));
                      } else {
                        group.onToggle();
                      }
                    };
                    return (
                      <div key={group.id} data-preset-group={group.id} className="flex flex-col gap-1.5">
                        <button
                          type="button"
                          onClick={handleToggleGroup}
                          aria-expanded={isGroupOpen}
                          aria-controls={`preset-group-panel-${group.id}`}
                          data-testid={`preset-group-toggle-${group.id}`}
                          className="w-full py-1.5 px-2 rounded-lg border-b border-border/35 flex items-center justify-between gap-2 text-left hover:bg-surface/45 transition-colors cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <div className="flex items-center gap-1.5 text-xs font-semibold min-w-0">
                            <ChevronDown
                              size={13}
                              aria-hidden="true"
                              className={cn(
                                "shrink-0 text-dim transition-transform duration-200 group-hover:text-text",
                                isGroupOpen ? "rotate-0" : "-rotate-90"
                              )}
                            />
                            <span className={group.accentClass}>{group.title}</span>
                            <span aria-hidden="true" className="text-dim/45">·</span>
                            <span className="font-mono tabular-nums text-dim">{group.list.length}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {!isCompactPresetsView && (
                              <span className="hidden sm:inline text-[11px] text-dim/80">{group.subtitle}</span>
                            )}
                            <span className="text-[10px] font-mono text-dim/75 group-hover:text-text transition-colors">
                              {isGroupOpen ? 'Hide' : 'Show'}
                            </span>
                          </div>
                        </button>
                        <SmoothCollapse isOpen={isGroupOpen} id={`preset-group-panel-${group.id}`} duration={0.2}>
                          <div className="pt-0.5 grid grid-cols-1 md:grid-cols-2 gap-2 sm:gap-2.5">
                            {group.list.map(renderPresetRow)}
                          </div>
                        </SmoothCollapse>
                      </div>
                    );
                  });
                })()}
              </div>

              {/* In-flow Variants & Batch Summary Bar — Docked in content, never overlaps sticky modal footer */}
              {selectedPresetNames.size > 0 && (() => {
                const deletableCount = selectedDeletionStats?.deletableCount ?? (sessionActive ? 0 : selectedPresetNames.size);
                const blockedCount = selectedDeletionStats?.blockedCount ?? (sessionActive ? selectedPresetNames.size : 0);
                const bulkDeleteLocked = deletableCount === 0;
                return (
                <div className="p-3 rounded-2xl bg-surface border border-accent/45 shadow-lg flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 animate-in fade-in slide-in-from-bottom-2 duration-200">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-bold text-text font-mono tabular-nums">
                        {selectedPresetNames.size} preset{selectedPresetNames.size === 1 ? '' : 's'} selected
                      </span>
                      {blockedCount > 0 && (
                        <span className="text-[11px] font-medium text-amber inline-flex items-center gap-1">
                          <Lock size={10} />
                          <span>{blockedCount} locked</span>
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedPresetNames(new Set())}
                      className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold text-dim hover:text-text sm:hidden cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:flex sm:items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelectedPresetNames(new Set())}
                      className="text-xs font-semibold text-dim hover:text-text hidden sm:inline-block px-2.5 py-1.5 cursor-pointer"
                    >
                      Clear
                    </button>
                    <Btn
                      variant="primary"
                      onClick={() => {
                        const normalizeLabel = name => String(name || '').trim().toLowerCase();
                        const currentBaseLabel = normalizeLabel(activeBasePresetName);
                        let addedCount = 0;
                        let skippedCap = 0;
                        let skippedDuplicateOrBase = 0;
                        updateVariantsList(existing => {
                          const newVariants = [...existing];
                          Array.from(selectedPresetNames).forEach(name => {
                            const runtime = runtimeStatusByName?.get(name);
                            if (normalizeLabel(name) === currentBaseLabel ||
                                newVariants.some(v => normalizeLabel(v?.strategy_label) === normalizeLabel(name)) ||
                                (runtime?.isRunningBase && runtime.openTradesCount > 0)) {
                              skippedDuplicateOrBase++;
                              return;
                            }
                            const p = (Array.isArray(presets) ? presets : []).find(x => x.name === name);
                            if (!p) return;
                            if (newVariants.length >= CONFIG_LIMITS.MAX_VARIANTS) {
                              skippedCap++;
                              return;
                            }
                            newVariants.push(coerceAndSanitizeConfig({ ...p.config, strategy_label: p.name }, true));
                            recordRecentlyUsed(p.name);
                            addedCount++;
                          });
                          return newVariants;
                        });
                        setSelectedPresetNames(new Set());
                        if (addedCount > 0) {
                          const capNote = skippedCap > 0 ? ` (${skippedCap} skipped — max ${CONFIG_LIMITS.MAX_VARIANTS} variants reached)` : '';
                          addAlert({ level: skippedCap > 0 ? 'warn' : 'success', title: 'Variants Updated', message: `Added ${addedCount} preset${addedCount === 1 ? '' : 's'} to active variants.${capNote}` });
                        } else if (skippedCap > 0) {
                          addAlert({ level: 'warn', title: 'Variant Limit Reached', message: `Maximum of ${CONFIG_LIMITS.MAX_VARIANTS} strategy variants already active.` });
                        } else if (skippedDuplicateOrBase > 0) {
                          addAlert({ level: 'info', title: 'No New Variants Added', message: 'Selected presets are already active as the Base or Variants.' });
                        }
                      }}
                      className="col-span-2 sm:col-span-1 min-h-[40px] sm:min-h-0 sm:h-8 px-3 bg-accent hover:bg-accent/90 text-white text-xs font-semibold"
                    >
                      Set as variants
                    </Btn>
                    {selectedPresetNames.size === 2 && (
                      <Btn
                        variant="ghost"
                        data-testid="presets-compare-selected-btn"
                        onClick={() => {
                          const [first, second] = Array.from(selectedPresetNames);
                          openPresetCompare(first, second);
                        }}
                        className="col-span-2 sm:col-span-1 min-h-[40px] sm:min-h-0 sm:h-8 px-3 border border-accent/45 bg-accent/12 hover:bg-accent/20 text-accent text-xs font-semibold flex items-center justify-center gap-1"
                      >
                        <GitCompareArrows size={12} /> Compare (2)
                      </Btn>
                    )}
                    <Btn
                      variant="ghost"
                      onClick={handleCopySelectedPresets}
                      className="min-h-[40px] sm:min-h-0 sm:h-8 px-3 border border-border/70 hover:border-accent/40 text-text text-xs font-semibold"
                    >
                      Copy
                    </Btn>
                    {handleCopySelectedPresetsToMode && bulkCopyTargetModes.length > 0 && (
                      <CopyToModeControl
                        targetModes={bulkCopyTargetModes}
                        onCopyToMode={handleCopySelectedPresetsToMode}
                        loading={isCopyingToMode}
                        testId="presets-bulk-copy-to-mode"
                        className="min-h-[40px] sm:min-h-0 sm:h-8"
                      />
                    )}
                    <Btn
                      variant="ghost"
                      onClick={handleExportSelectedPresets}
                      className="min-h-[40px] sm:min-h-0 sm:h-8 px-3 border border-border/70 hover:border-accent/40 text-text text-xs font-semibold"
                    >
                      Export
                    </Btn>
                    <Btn
                      variant="ghost"
                      onClick={handleDeleteSelectedPresets}
                      disabled={bulkDeleteLocked}
                      title={
                        bulkDeleteLocked
                          ? 'Selected presets are currently running or protected'
                          : blockedCount > 0
                            ? `Delete ${deletableCount} removable preset(s) (${blockedCount} running/protected preset(s) will be skipped)`
                            : `Delete ${deletableCount} selected preset(s)`
                      }
                      className={cn(
                        "col-span-2 sm:col-span-1 min-h-[40px] sm:min-h-0 sm:h-8 px-3 text-xs font-semibold border inline-flex items-center justify-center gap-1",
                        bulkDeleteLocked ? "border-border/30 text-red/40 cursor-not-allowed" : "border-red/25 text-red hover:bg-red/10"
                      )}
                    >
                      {bulkDeleteLocked && <Lock size={11} />}
                      <span>{bulkDeleteLocked ? "Delete (locked)" : `Delete (${deletableCount})`}</span>
                    </Btn>
                  </div>
                </div>
                );
              })()}

            </div>
            )}
          </div>
  );
});
PresetsTab.displayName = 'PresetsTab';

export default PresetsTab;
