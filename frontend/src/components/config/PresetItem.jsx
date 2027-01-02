import React, { useMemo, useState } from 'react'
import { Check, Copy, Download, Trash2, Edit3, Layers, GitCompareArrows, Lock, ChevronDown, X, Save } from 'lucide-react'
import { cn, Btn, Tooltip } from '../ui/primitives'
import { SmoothCollapse } from '../ui/SmoothMotion'
import { shouldIgnoreTapClick } from '../../utils/tapGuard.js'
import { formatRelativePresetAge } from '../../utils/presetFiltering.js'
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from '../../utils/strategySummary.js'
import { resolveChartIntervalForStrategy } from '../../utils/candlestickIndicators.js'
import { getWatchlistScopeDescriptor } from '../../utils/smartStrategyNaming.js'
import { getViewReductionPct } from '../../utils/viewMode.js'
import { computePresetDiff } from './configConstants'
import { CopyToModeControl } from './CopyToModeControl'

export const PresetItem = React.memo(React.forwardRef(({
  preset,
  effectiveConfig = null,
  isLoaded,
  isDirty,
  onLoad,
  onToggleVariant,
  onDelete,
  isVariant,
  variantIndex,
  isEditingVariant,
  onEditVariant,
  sessionActive,
  isSelected,
  onToggleSelect,
  currentCfg,
  onSave,
  onSaveAsNew,
  onRevert,
  onDuplicate,
  onPromoteVariant,
  onEditBase,
  onCompare,
  onCopyPreset,
  onExportPreset,
  onCopyToMode = null,
  copyTargetModes = [],
  isCopyingMode = false,
  lastEditedLabel = 'Active',
  usageMeta = null,
  runtimeStatus = null,
  viewMode = 'full',
}, ref) => {
  const [manualExpanded, setManualExpanded] = useState(false);
  const viewReductionPct = getViewReductionPct(viewMode);
  const isCompactPresetView = viewReductionPct >= 50;
  const isUltraCompactPresetView = viewReductionPct >= 70;
  const displayConfig = (isVariant && effectiveConfig && typeof effectiveConfig === 'object')
    ? effectiveConfig
    : (preset?.config || {});
  const pMode = displayConfig.trading_mode || (displayConfig.paper_mode ? 'paper' : 'live');
  const isExpanded = manualExpanded || isEditingVariant;

  let modeLabel = "Paper";
  let modeTextClass = "text-dim";
  if (pMode === 'live') { modeLabel = "Live"; modeTextClass = "text-green"; }
  else if (pMode === 'testnet') { modeLabel = "Testnet"; modeTextClass = "text-accent"; }

  const { scopeDesc, slDesc, tpDesc, execTf, tfTooltip } = useMemo(() => {
    const scope = getWatchlistScopeDescriptor(displayConfig);
    const sl = formatStopLossDescriptor(displayConfig);
    const tp = formatTakeProfitDescriptor(displayConfig);
    const exec = (isVariant && effectiveConfig && typeof effectiveConfig === 'object')
      ? resolveChartIntervalForStrategy(effectiveConfig, effectiveConfig.scan_interval || '1m')
      : resolveChartIntervalForStrategy(preset.config, preset.config?.scan_interval || '1m');
    const scanTf = displayConfig.scan_interval || '1m';
    return {
      scopeDesc: scope,
      slDesc: sl,
      tpDesc: tp,
      execTf: exec,
      tfTooltip: exec !== scanTf
        ? `${scope.badge} · Execution TF ${exec} (Scan ${scanTf})`
        : `${scope.badge} · ${exec}`,
    };
  }, [displayConfig, effectiveConfig, isVariant, preset.config]);
  const diffs = useMemo(
    () => (isExpanded && isLoaded && isDirty && currentCfg) ? computePresetDiff(currentCfg, preset.config) : [],
    [isExpanded, isLoaded, isDirty, currentCfg, preset.config]
  );
  const ageLabel = usageMeta?.lastUsedTs ? formatRelativePresetAge(usageMeta.lastUsedTs) : null;
  const addedAgeLabel = usageMeta?.addedTs ? formatRelativePresetAge(usageMeta.addedTs) : null;

  const rtState = runtimeStatus?.runtimeState || 'idle';
  const openTradesCount = Number(runtimeStatus?.openTradesCount || 0);
  const removeLocked = Boolean(isVariant && runtimeStatus && !runtimeStatus.canRemoveVariant);
  const deleteLocked = runtimeStatus ? !runtimeStatus.canDelete : Boolean(sessionActive);
  const isRunningBase = Boolean(runtimeStatus?.isRunningBase);
  const isProtected = Boolean(runtimeStatus?.isProtected);
  const lockTooltip = runtimeStatus?.lockReason || (deleteLocked ? 'Protected while running' : '');

  let roleLabel = 'Library';
  let roleTextClass = 'text-dim';
  if (isVariant) {
    roleLabel = variantIndex !== undefined && variantIndex >= 0 ? `Variant #${variantIndex + 1}` : 'Variant';
    roleTextClass = 'text-accent font-semibold';
  } else if (isLoaded) {
    roleLabel = 'Active Base';
    roleTextClass = 'text-accent font-semibold';
  } else if (usageMeta?.role === 'active_session') {
    roleLabel = 'Active Session';
    roleTextClass = 'text-green font-semibold';
  } else if (usageMeta?.group === 'recent') {
    roleLabel = ageLabel ? `Used ${ageLabel}` : 'Recently used';
    roleTextClass = 'text-amber font-medium';
  } else if (usageMeta?.group === 'added') {
    roleLabel = addedAgeLabel ? `Added ${addedAgeLabel}` : 'Recently added';
    roleTextClass = 'text-accent font-medium';
  }

  const showRoleKicker = !isUltraCompactPresetView || isVariant || isLoaded || usageMeta?.role === 'active_session' || usageMeta?.group === 'added';
  const showModeKicker = !isCompactPresetView;
  const hasVisibleStatus =
    showRoleKicker ||
    showModeKicker ||
    rtState === 'running' ||
    rtState === 'paused' ||
    rtState === 'session_paused' ||
    rtState === 'in_trade' ||
    openTradesCount > 0 ||
    (sessionActive && rtState === 'idle') ||
    isProtected ||
    isEditingVariant ||
    (isLoaded && isDirty && !isVariant);

  const parameterStrip = (
    <div className={
      isCompactPresetView
        ? "grid grid-cols-4 gap-1.5 px-2.5 py-2 rounded-xl bg-background/55 border border-border/40"
        : "grid grid-cols-4 gap-1.5 pt-1 border-t border-border/30"
    }>
      <div className="flex flex-col gap-0 min-w-0">
        <span className="text-[9.5px] text-dim leading-none truncate">Scope · TF</span>
        <span className="text-[11px] font-mono tabular-nums font-semibold text-text truncate leading-tight" title={tfTooltip}>
          {scopeDesc.shortTag} · {execTf}
        </span>
      </div>
      <div className="flex flex-col gap-0 min-w-0">
        <span className="text-[9.5px] text-dim leading-none truncate">Risk</span>
        <span className="text-[11px] font-mono tabular-nums font-semibold text-text truncate leading-tight">
          {displayConfig.risk_pct_per_trade ?? preset.config.risk_pct_per_trade}%
        </span>
      </div>
      <div className="flex flex-col gap-0 min-w-0">
        <span className="text-[9.5px] text-dim leading-none truncate" title={slDesc.fullLabel}>{slDesc.shortLabel}</span>
        <span className="text-[11px] font-mono tabular-nums font-semibold text-text truncate leading-tight" title={slDesc.fullText}>
          {slDesc.valueText}
        </span>
      </div>
      <div className="flex flex-col gap-0 min-w-0 text-right">
        <span className="text-[9.5px] text-dim leading-none truncate" title={tpDesc.fullLabel}>{tpDesc.shortLabel}</span>
        <span className="text-[11px] font-mono tabular-nums font-semibold text-text truncate leading-tight" title={tpDesc.fullText}>
          {tpDesc.valueText}
        </span>
      </div>
    </div>
  );

  return (
    <div
      ref={ref}
      data-preset-runtime={rtState}
      data-compact-preset={isCompactPresetView ? 'true' : undefined}
      className={cn(
        "flex flex-col rounded-xl border transition-colors relative overflow-hidden group/preset [contain:layout_style]",
        isExpanded && "md:col-span-2",
        isSelected
          ? "bg-accent/[0.07] border-accent/45"
          : isVariant
            ? "border-violet-500/30 bg-violet-500/[0.03] hover:bg-violet-500/[0.06]"
            : isLoaded
              ? "border-accent/40 bg-accent/[0.04] hover:bg-accent/[0.07]"
              : "border-border/55 bg-surface-elevated/35 hover:bg-surface-elevated/60 hover:border-border-hover",
        isEditingVariant && "ring-1 ring-accent bg-accent/[0.08]"
      )}
    >
      {/* Card Primary Surface — Compact Vertical Rhythm */}
      <div
        className="flex flex-col gap-1 p-2 sm:p-2.5 cursor-pointer touch-manipulation"
        onClick={(e) => {
          if (shouldIgnoreTapClick(e)) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          if (e.target.closest('button') || e.target.closest('input')) return;
          if (onToggleSelect && (isSelected || e.metaKey || e.ctrlKey)) {
            onToggleSelect(preset.name);
          } else if (isVariant && onEditVariant) {
            onEditVariant(preset, variantIndex);
          } else if (isLoaded) {
            setManualExpanded(prev => !prev);
          } else if (sessionActive) {
            setManualExpanded(prev => !prev);
          } else {
            onLoad(preset);
          }
        }}
      >
        {/* Top Row: Preset Title + Status + Compact 36px Hitbox Controls */}
        <div className="flex items-start justify-between gap-1.5">
          <div className="flex-1 min-w-0 flex flex-col gap-0.5">
            {hasVisibleStatus && (
              <div className={cn(
                "flex items-center text-[10.5px] leading-none flex-wrap",
                isCompactPresetView ? "gap-x-2 gap-y-0.5" : "gap-1.5"
              )}>
                {isVariant && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-violet-400 shadow-[0_0_8px_rgba(167,139,250,0.8)] shrink-0"
                    title={`Configured as Variant #${(variantIndex ?? 0) + 1}`}
                  />
                )}
                {showRoleKicker && (
                  <span className={roleTextClass}>{roleLabel}</span>
                )}
                {showModeKicker && (
                  <>
                    {showRoleKicker && <span aria-hidden="true" className="text-dim/45">·</span>}
                    <span className={cn("font-medium", modeTextClass)}>{modeLabel}</span>
                  </>
                )}

                {/* Live Runtime Status Indicator */}
                {rtState === 'running' && (
                  <>
                    {!isCompactPresetView && (showRoleKicker || showModeKicker) && <span aria-hidden="true" className="text-dim/45">·</span>}
                    <span
                      data-testid={`preset-status-${preset.name}`}
                      className="inline-flex items-center gap-1 font-semibold text-green"
                      title={runtimeStatus?.statusLabel || 'Running'}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-green animate-pulse shrink-0" />
                      <span>{runtimeStatus?.shortStatusLabel || 'Running'}</span>
                    </span>
                  </>
                )}
                {(rtState === 'paused' || rtState === 'session_paused') && (
                  <>
                    {!isCompactPresetView && (showRoleKicker || showModeKicker) && <span aria-hidden="true" className="text-dim/45">·</span>}
                    <span
                      data-testid={`preset-status-${preset.name}`}
                      className="inline-flex items-center gap-1 font-semibold text-amber"
                      title={runtimeStatus?.statusLabel || 'Paused'}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" />
                      <span>{runtimeStatus?.shortStatusLabel || 'Paused'}</span>
                    </span>
                  </>
                )}
                {rtState === 'in_trade' && (
                  <>
                    {!isCompactPresetView && (showRoleKicker || showModeKicker) && <span aria-hidden="true" className="text-dim/45">·</span>}
                    <span
                      data-testid={`preset-status-${preset.name}`}
                      className="inline-flex items-center gap-1 font-semibold text-accent"
                      title={runtimeStatus?.statusLabel}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
                      <span>{runtimeStatus?.shortStatusLabel}</span>
                    </span>
                  </>
                )}
                {rtState !== 'in_trade' && openTradesCount > 0 && (
                  <>
                    {!isCompactPresetView && <span aria-hidden="true" className="text-dim/45">·</span>}
                    <span className="font-mono tabular-nums font-semibold text-accent">
                      {openTradesCount} open
                    </span>
                  </>
                )}
                {sessionActive && rtState === 'idle' && (
                  <>
                    {!isCompactPresetView && (showRoleKicker || showModeKicker) && <span aria-hidden="true" className="text-dim/45">·</span>}
                    <span
                      data-testid={`preset-status-${preset.name}`}
                      className="text-dim/75"
                      title="Not running in current session — safe to remove or delete"
                    >
                      Idle
                    </span>
                  </>
                )}
                {isProtected && (
                  <>
                    {!isCompactPresetView && <span aria-hidden="true" className="text-dim/45">·</span>}
                    <Tooltip content={lockTooltip}>
                      <span
                        data-testid={`preset-lock-badge-${preset.name}`}
                        className="inline-flex items-center gap-0.5 font-medium text-amber/90 cursor-help"
                      >
                        <Lock size={9.5} className="shrink-0" />
                        <span>Locked</span>
                      </span>
                    </Tooltip>
                  </>
                )}
                {isEditingVariant && (
                  <>
                    {!isCompactPresetView && <span aria-hidden="true" className="text-dim/45">·</span>}
                    <span className="font-semibold text-text">Editing</span>
                  </>
                )}
                {isLoaded && isDirty && !isVariant && (
                  <>
                    {!isCompactPresetView && <span aria-hidden="true" className="text-dim/45">·</span>}
                    <span className="font-semibold text-amber">Modified</span>
                  </>
                )}
              </div>
            )}

            <h4 className={cn(
              "text-sm font-bold truncate strategy-name tracking-tight transition-colors leading-tight",
              isVariant ? "text-text group-hover/preset:text-white" : "text-text group-hover/preset:text-accent"
            )}>
              {preset.name}
            </h4>
          </div>

          <div className="flex items-center gap-0.5 shrink-0 -mr-1 -mt-1">
            {onToggleSelect && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onToggleSelect(preset.name); }}
                aria-label={`Select ${preset.name}`}
                aria-pressed={!!isSelected}
                className="min-w-[36px] min-h-[36px] sm:min-w-[30px] sm:min-h-[30px] flex items-center justify-center rounded-lg hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
              >
                <div className={cn(
                  "w-3.5 h-3.5 rounded border flex items-center justify-center transition-all",
                  isSelected ? "bg-accent border-accent text-white font-bold" : "border-border-hover/80 hover:border-accent/60"
                )}>
                  {isSelected && <Check size={9} className="stroke-[3]" />}
                </div>
              </button>
            )}
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setManualExpanded(prev => !prev); }}
              aria-label={isExpanded ? `Collapse ${preset.name} details` : `Expand ${preset.name} details`}
              aria-expanded={isExpanded}
              title={isExpanded ? 'Hide details' : 'Show details, risk/TP & more actions'}
              className={cn(
                "min-w-[36px] min-h-[36px] sm:min-w-[30px] sm:min-h-[30px] flex items-center justify-center rounded-lg text-dim hover:text-text hover:bg-white/5 transition-all cursor-pointer",
                isExpanded && "bg-white/5 text-accent rotate-180"
              )}
            >
              <ChevronDown size={14} />
            </button>
          </div>
        </div>

        {/* 4-Column Tabular Strategy Parameters — inline on Full/Streamlined, progressively disclosed in drawer on lower view modes */}
        {!isCompactPresetView && parameterStrip}

        {/* Compact Thumb-Friendly Action Row */}
        <div className="flex items-center gap-1.5 pt-1 border-t border-border/30">
          {isVariant ? (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onEditVariant?.(preset, variantIndex);
                }}
                className="flex-1 min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-accent/20 hover:bg-accent/30 text-text border border-accent/40 transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                title={`Edit this variant's parameters at ${lastEditedLabel} without altering base strategy`}
              >
                <Edit3 size={11} className="text-accent shrink-0" />
                <span>Edit Variant</span>
              </button>
              {removeLocked ? (
                <Tooltip content={runtimeStatus?.removeLockReason || 'Pause running variant first to remove'}>
                  <button
                    type="button"
                    disabled
                    aria-label={`Variant ${preset.name} locked while running`}
                    className="min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg border border-amber/30 bg-amber/[0.06] text-[11px] font-semibold text-amber/80 flex items-center justify-center gap-1 cursor-not-allowed whitespace-nowrap shrink-0"
                    title={runtimeStatus?.removeLockReason || 'Pause running variant first to remove'}
                  >
                    <Lock size={11} className="shrink-0" />
                    <span>Locked</span>
                  </button>
                </Tooltip>
              ) : (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onToggleVariant(e, preset); }}
                  aria-label={`Remove variant ${preset.name}`}
                  className="min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg border border-border/70 text-[11px] font-semibold text-dim hover:text-red hover:border-red/40 hover:bg-red/5 transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  title={rtState === 'paused' || rtState === 'session_paused' ? 'Paused variant — safe to remove from active variants' : 'Remove from active variants'}
                >
                  <X size={12} />
                  <span>Remove</span>
                </button>
              )}
            </>
          ) : isLoaded ? (
            <>
              {onEditBase && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onEditBase(); }}
                  className="flex-1 min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-accent/15 hover:bg-accent/25 text-accent border border-accent/40 transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  title={`Continue editing base strategy at ${lastEditedLabel}`}
                >
                  <Edit3 size={11} className="shrink-0" />
                  <span>Edit Strategy</span>
                </button>
              )}
              {isDirty ? (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onSave(preset.name); }}
                  className="min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-amber/15 hover:bg-amber/25 text-amber border border-amber/35 transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Save size={11} />
                  <span>Update</span>
                </button>
              ) : isRunningBase ? (
                <Tooltip content={runtimeStatus?.deleteLockReason || 'Running Base strategy cannot be removed while session is active'}>
                  <span
                    className="min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg border border-amber/30 bg-amber/[0.06] text-[11px] font-semibold text-amber/85 flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-help"
                    title={runtimeStatus?.deleteLockReason || 'Running Base strategy cannot be removed while session is active'}
                  >
                    <Lock size={11} className="shrink-0" />
                    <span>Protected</span>
                  </span>
                </Tooltip>
              ) : onCompare ? (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onCompare(preset); }}
                  aria-label={`Compare ${preset.name} with active draft`}
                  title={`Compare "${preset.name}" against active draft`}
                  className="min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg border border-border/70 text-[11px] font-semibold text-dim hover:text-accent hover:border-accent/45 hover:bg-accent/10 transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <GitCompareArrows size={12} />
                  <span>Compare</span>
                </button>
              ) : null}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onLoad(preset); }}
                disabled={sessionActive}
                className="flex-1 min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-background/70 hover:bg-accent/15 text-text hover:text-accent border border-border/70 hover:border-accent/40 transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                title={sessionActive ? 'Base locked until session stops' : 'Load as primary base strategy'}
              >
                <span>{sessionActive ? 'Base Locked' : 'Load Base'}</span>
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onToggleVariant(e, preset); }}
                className="min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 rounded-lg border border-border/70 text-[11px] font-semibold text-text/90 hover:border-accent/45 hover:text-accent hover:bg-accent/10 transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                title="Add as secondary trading variant"
              >
                <Layers size={11} className="text-accent shrink-0" />
                <span>+ Variant</span>
              </button>
              {onCompare && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onCompare(preset); }}
                  aria-label={`Compare ${preset.name} with active draft`}
                  title={`Compare "${preset.name}" against active draft`}
                  className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 sm:h-7 px-2 rounded-lg border border-border/70 text-[11px] font-semibold text-dim hover:text-accent hover:border-accent/45 hover:bg-accent/10 transition-colors flex items-center justify-center cursor-pointer shrink-0"
                >
                  <GitCompareArrows size={12} />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Inline Expansion Drawer — SmoothCollapse avoids FLIP scale distortion & keeps padding off animated height */}
      <SmoothCollapse
        isOpen={isExpanded}
        duration={0.2}
        innerClassName="px-3.5 sm:px-4 pb-3.5 flex flex-col gap-2.5 bg-background/30 border-t border-border/35 pt-3"
      >
            {isCompactPresetView && (
              <div className="flex flex-col gap-1.5" data-testid={`preset-disclosed-details-${preset.name}`}>
                <div className="flex items-center gap-x-2.5 gap-y-0.5 text-[10.5px] text-dim flex-wrap">
                  <span className={cn(roleTextClass, "whitespace-nowrap")}>{roleLabel}</span>
                  <span className={cn("font-medium whitespace-nowrap", modeTextClass)}>{modeLabel}</span>
                  {ageLabel && usageMeta?.group === 'recent' && (
                    <span className="whitespace-nowrap">Last used {ageLabel}</span>
                  )}
                </div>
                {parameterStrip}
              </div>
            )}

            {isProtected && lockTooltip && (
              <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber/[0.06] border border-amber/25 text-[11px] text-amber/90 leading-snug">
                <Lock size={12} className="shrink-0 mt-0.5" />
                <span>{lockTooltip}</span>
              </div>
            )}

            {isLoaded && isDirty && diffs.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                {diffs.map((d, i) => (
                  <div key={i} className="bg-background/60 border border-border/40 rounded-xl px-2.5 py-2 flex flex-col gap-0.5">
                    <span className="text-[10px] text-dim">{d.label}</span>
                    <div className="text-[11px] font-mono tabular-nums tracking-tight flex items-center gap-1.5">
                      <span className="text-dim/80">{d.old}</span>
                      <span className="text-dim/40">→</span>
                      <span className="text-amber font-semibold">{d.new}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5">
              {isVariant ? (
                <>
                  <Btn
                    type="button"
                    variant="ghost"
                    onClick={() => onPromoteVariant ? onPromoteVariant(variantIndex) : onLoad(preset)}
                    disabled={sessionActive}
                    className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs border border-border text-text hover:border-accent font-semibold"
                    title={sessionActive ? 'Base locked until session stops' : 'Make this variant your main base strategy'}
                  >
                    {sessionActive ? 'Base Locked' : 'Promote to Base'}
                  </Btn>
                </>
              ) : (
                <>
                  {isLoaded && (
                    <Btn
                      variant="primary"
                      onClick={() => onSave(preset.name)}
                      className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs bg-accent text-white font-semibold"
                    >
                      Update preset
                    </Btn>
                  )}
                  <Btn
                    variant="ghost"
                    onClick={() => onLoad(preset)}
                    className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs border border-border text-dim hover:text-text font-semibold"
                  >
                    {isLoaded ? 'Reload Base' : 'Load as Base'}
                  </Btn>
                </>
              )}

              <Btn
                variant="ghost"
                onClick={() => onSaveAsNew(preset)}
                className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs border border-border text-dim hover:text-accent font-semibold flex items-center justify-center gap-1"
              >
                <Copy size={12} /> Save as new
              </Btn>

              {onCopyToMode && copyTargetModes.length > 0 && (
                <CopyToModeControl
                  targetModes={copyTargetModes}
                  onCopyToMode={(target) => onCopyToMode(preset, target)}
                  loading={isCopyingMode}
                  testId={`preset-item-copy-mode-${preset.name}`}
                />
              )}

              {onCopyPreset && (
                <Btn
                  type="button"
                  variant="ghost"
                  data-testid={`preset-item-copy-json-${preset.name}`}
                  onClick={() => onCopyPreset(preset)}
                  title={isVariant ? `Copy ONLY "${preset.name}" variant JSON (excludes Base & other variants)` : `Copy ONLY "${preset.name}" preset JSON`}
                  className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs border border-border text-dim hover:text-accent font-semibold flex items-center justify-center gap-1"
                >
                  <Copy size={12} /> Copy JSON
                </Btn>
              )}

              {onExportPreset && (
                <Btn
                  type="button"
                  variant="ghost"
                  data-testid={`preset-item-export-json-${preset.name}`}
                  onClick={() => onExportPreset(preset)}
                  title={isVariant ? `Export ONLY "${preset.name}" variant JSON file` : `Export ONLY "${preset.name}" preset JSON file`}
                  className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs border border-border text-dim hover:text-accent font-semibold flex items-center justify-center gap-1"
                >
                  <Download size={12} /> Export JSON
                </Btn>
              )}

              {onCompare && (
                <Btn
                  variant="ghost"
                  data-testid={`preset-item-compare-${preset.name}`}
                  onClick={() => onCompare(preset)}
                  className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs border border-border text-dim hover:text-accent font-semibold flex items-center justify-center gap-1"
                >
                  <GitCompareArrows size={12} /> Compare
                </Btn>
              )}

              {isLoaded && isDirty && (
                <Btn
                  variant="ghost"
                  onClick={onRevert}
                  className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs border border-amber/30 text-amber hover:text-amber font-semibold"
                >
                  Revert
                </Btn>
              )}

              <div className="hidden sm:block sm:flex-1" />

              <Btn
                variant="ghost"
                onClick={onDuplicate}
                className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs border border-border/60 text-dim hover:text-text font-semibold"
              >
                Duplicate
              </Btn>

              <Btn
                variant="ghost"
                disabled={deleteLocked}
                onClick={(e) => onDelete(e, preset.name)}
                title={deleteLocked ? (runtimeStatus?.deleteLockReason || 'Protected while active') : `Permanently delete "${preset.name}"`}
                className={cn(
                  "min-h-[38px] sm:min-h-0 sm:h-8 px-3 text-xs font-semibold border inline-flex items-center justify-center gap-1",
                  deleteLocked
                    ? "border-border/30 text-dim/40 cursor-not-allowed"
                    : "border-red/25 text-red hover:bg-red/10"
                )}
              >
                {deleteLocked ? <Lock size={11} /> : <Trash2 size={11} />}
                <span>{deleteLocked ? 'Locked' : 'Delete'}</span>
              </Btn>
            </div>
      </SmoothCollapse>
    </div>
  );
}), (prev, next) => (
  prev.preset === next.preset &&
  prev.effectiveConfig === next.effectiveConfig &&
  prev.isLoaded === next.isLoaded &&
  prev.isDirty === next.isDirty &&
  prev.isVariant === next.isVariant &&
  prev.variantIndex === next.variantIndex &&
  prev.isEditingVariant === next.isEditingVariant &&
  prev.sessionActive === next.sessionActive &&
  prev.isSelected === next.isSelected &&
  prev.currentCfg === next.currentCfg &&
  prev.copyTargetModes === next.copyTargetModes &&
  prev.isCopyingMode === next.isCopyingMode &&
  prev.lastEditedLabel === next.lastEditedLabel &&
  prev.usageMeta === next.usageMeta &&
  prev.runtimeStatus === next.runtimeStatus &&
  prev.viewMode === next.viewMode &&
  prev.onLoad === next.onLoad &&
  prev.onToggleVariant === next.onToggleVariant &&
  prev.onToggleSelect === next.onToggleSelect
));
PresetItem.displayName = 'PresetItem'

export default PresetItem;
