import React, { useMemo, useState } from 'react';
import { SmoothCollapse } from '../ui/SmoothMotion';
import {
  SlidersHorizontal,
  Search,
  Zap,
  ShieldCheck,
  Target,
  XCircle,
  Clock,
  ArrowRight,
  Trash2,
  Layers,
  Briefcase,
  ChevronDown,
} from 'lucide-react';
import { cn, BrandedSelect } from '../ui/primitives';
import { DraggableSectionList } from './DraggableSectionList';
import { SmartStrategyNameControl, WatchlistScopeSelector } from './SmartNamingAndScope';
import { getWatchlistScopeDescriptor } from '../../utils/smartStrategyNaming.js';
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from '../../utils/strategySummary.js';
import { loadPersistedSectionOrders, savePersistedSectionOrders } from '../../utils/configSectionOrder.js';
import { CONFIG_LIMITS } from '../../constants/configLimits.js';
import { SignalParamsGrid } from './ConfigPrimitives';

const TIMEFRAME_OPTIONS = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'];

const formatUSD = (v) =>
  `$${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatDelayShort = (delayVal) => {
  if (!delayVal) return '0s';
  if (typeof delayVal === 'string' && /^\d+c$/.test(delayVal)) return delayVal;
  const secs = Number(delayVal) || 0;
  if (secs <= 0) return '0s';
  const hrs = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  if (mins > 0) return `${mins}m`;
  return `${secs}s`;
};

const SectionJumpButton = React.memo(({ label = 'Full section', onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-dim hover:text-accent hover:bg-accent/10 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
  >
    <span>{label}</span>
    <ArrowRight size={11} aria-hidden="true" />
  </button>
));
SectionJumpButton.displayName = 'SectionJumpButton';

const SummaryCollapsibleSection = React.memo(({
  id,
  icon: Icon,
  title,
  summary,
  errorCount = 0,
  isOpen,
  onToggle,
  headerActions,
  dragHandle = null,
  isDragging = false,
  children,
}) => {
  const hasError = errorCount > 0;
  return (
    <section
      id={id}
      aria-invalid={hasError}
      className={cn(
        'w-full min-w-0 max-w-full rounded-xl border overflow-hidden transition-colors',
        isDragging
          ? 'border-accent/60 bg-surface shadow-lg'
          : hasError
            ? 'border-red/60 bg-red/[0.03]'
            : 'border-border/70 bg-background/50',
      )}
    >
      <div className="w-full min-w-0 flex items-center justify-between gap-2 p-2.5 sm:px-3.5 hover:bg-white/[0.02] transition-colors group">
        {dragHandle}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={isOpen}
          aria-controls={`${id}-content`}
          className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
        >
          <div className={cn(
            'w-6 h-6 rounded-md flex items-center justify-center shrink-0',
            hasError ? 'bg-red/15 text-red' : 'bg-accent/10 text-accent',
          )}>
            <Icon size={14} />
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center sm:gap-2 min-w-0 flex-1">
            <h3 className={cn(
              'text-xs font-bold uppercase tracking-tight truncate',
              hasError && 'text-red',
            )}>
              {title}
            </h3>
            {hasError ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-red tabular-nums shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-red animate-pulse" aria-hidden="true" />
                {errorCount} {errorCount === 1 ? 'error' : 'errors'}
              </span>
            ) : summary ? (
              <span className="text-[10.5px] sm:text-[11px] font-mono tabular-nums text-dim truncate">
                {summary}
              </span>
            ) : null}
          </div>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {headerActions}
          <button
            type="button"
            onClick={onToggle}
            aria-label={`Toggle ${title}`}
            aria-expanded={isOpen}
            aria-controls={`${id}-content`}
            className={cn(
              'w-6 h-6 rounded-md border flex items-center justify-center transition-[transform,color,border-color,background-color] duration-200 cursor-pointer shrink-0',
              hasError
                ? 'border-red/40 text-red hover:border-red'
                : 'border-border/40 text-dim group-hover:border-accent/40 group-hover:text-accent',
              isOpen && (hasError ? 'rotate-180 bg-red/10 border-red/50 text-red' : 'rotate-180 bg-accent/5 border-accent/20 text-accent'),
            )}
          >
            <ChevronDown size={14} />
          </button>
        </div>
      </div>

      <SmoothCollapse
        isOpen={isOpen}
        id={`${id}-content`}
        duration={0.24}
        className="w-full min-w-0"
        innerClassName="p-2.5 sm:p-4 pt-2.5 border-t border-border/40 flex flex-col gap-3 w-full min-w-0"
      >
        {children}
      </SmoothCollapse>
    </section>
  );
});
SummaryCollapsibleSection.displayName = 'SummaryCollapsibleSection';

export const ActiveSummaryPanel = React.memo(({
  cfg,
  identityLocked = false,
  setField,
  renderField,
  errors,
  riskAmount,
  activeVariants,
  isEdit,
  editingVariantIdx,
  SIGNALS,
  TOOLTIPS,
  getBaseSignalType,
  getSignalParamsSchema,
  onToggleEntrySignal,
  onRemoveEntryLayer,
  onUpdateEntryLayer,
  onToggleRequiredEntry,
  onToggleExitSignal,
  onRemoveExitLayer,
  onUpdateExitLayer,
  onToggleRequiredExit,
  onOpenFullSection,
  sectionOrder,
  onReorderSections,
  onResetSectionOrder,
  ConfigFieldComponent: ConfigField,
  ToggleComponent: Toggle,
  onInputFocus,
}) => {
  const [openSectionId, setOpenSectionId] = useState(null);
  const [localOrder, setLocalOrder] = useState(() => loadPersistedSectionOrders().summary);
  const toggleSection = React.useCallback((id) => {
    setOpenSectionId((prev) => (prev === id ? null : id));
  }, []);

  const resolvedOrder = sectionOrder || localOrder;
  const handleReorder = React.useCallback((tabId, nextOrder) => {
    if (onReorderSections) {
      onReorderSections(tabId, nextOrder);
      return;
    }
    setLocalOrder(nextOrder);
    const current = loadPersistedSectionOrders();
    savePersistedSectionOrders({ ...current, [tabId]: nextOrder });
  }, [onReorderSections]);

  const handleReset = React.useCallback((tabId) => {
    if (onResetSectionOrder) {
      onResetSectionOrder(tabId);
      return;
    }
    const defaults = ['summary_env', 'summary_scan', 'summary_entry', 'summary_exit', 'summary_risk'];
    setLocalOrder(defaults);
    const current = loadPersistedSectionOrders();
    savePersistedSectionOrders({ ...current, [tabId]: defaults });
  }, [onResetSectionOrder]);

  const entrySignals = Array.isArray(cfg.enabled_signals) ? cfg.enabled_signals : [];
  const exitSignals = Array.isArray(cfg.exit_signals) ? cfg.exit_signals : [];
  const requiredEntrySignals = Array.isArray(cfg.required_signals) ? cfg.required_signals : [];
  const requiredExitSignals = Array.isArray(cfg.required_exit_signals) ? cfg.required_exit_signals : [];
  const signalTimeframes = cfg.signal_timeframes || {};
  const exitDelays = cfg.exit_signal_delays || {};
  const exitActions = cfg.exit_signal_actions || {};

  const entryLogic = cfg.signal_logic || 'all';
  const exitLogic = cfg.exit_signal_logic || 'any';
  const activeMode = cfg.trading_mode || (cfg.paper_mode ? 'paper' : 'live');
  const scannerEnabled = cfg.global_scanner_enabled !== false;
  const slType = cfg.sl_type || 'pct';
  const tpMode = cfg.tp_mode || 'fixed';
  const staticSymbols = Array.isArray(cfg.symbols) ? cfg.symbols : [];
  const excludedSymbols = Array.isArray(cfg.excluded_symbols) ? cfg.excluded_symbols : [];
  const manualMonitors = Array.isArray(cfg.single_symbol_configs) ? cfg.single_symbol_configs : [];
  const tradingWindows = Array.isArray(cfg.trading_windows) ? cfg.trading_windows : [];

  const modeDisplay = useMemo(() => {
    if (activeMode === 'live') return 'Live';
    if (activeMode === 'testnet') return 'Testnet';
    if (activeMode === 'backtest') return 'Backtest';
    return 'Paper';
  }, [activeMode]);

  const rrPairs = useMemo(() => {
    const liveSeq = Array.isArray(cfg.live_rr_sequence) ? cfg.live_rr_sequence : [1.0, 2.0, 4.0];
    const exitSeq = Array.isArray(cfg.exit_rr_sequence) ? cfg.exit_rr_sequence : [0.0, 1.0, 2.0];
    return liveSeq.map((t, idx) => `${t}R→${exitSeq[idx] ?? 0}R`);
  }, [cfg.live_rr_sequence, cfg.exit_rr_sequence]);

  const hasKnifeSignal = useMemo(
    () => entrySignals.some((s) => getBaseSignalType(s) === 'knife_catch'),
    [entrySignals, getBaseSignalType],
  );

  const activeRiskMode = cfg.risk_scaling_mode || (cfg.martingale_enabled === true ? 'martingale' : 'fixed');

  const combinedVariantRisk = useMemo(() => {
    const baseRisk = Number(cfg.risk_pct_per_trade) || 0;
    return activeVariants.reduce((sum, v) => {
      const vRisk = v?.risk_pct_per_trade !== undefined && v?.risk_pct_per_trade !== null && v?.risk_pct_per_trade !== ''
        ? Number(v.risk_pct_per_trade)
        : baseRisk;
      return sum + (Number.isFinite(vRisk) ? vRisk : 0);
    }, 0);
  }, [activeVariants, cfg.risk_pct_per_trade]);

  const signalTitleFor = React.useCallback((sigKey) => {
    const baseType = getBaseSignalType(sigKey);
    const meta = SIGNALS.find((s) => s[0] === baseType);
    const baseName = meta ? meta[1] : baseType;
    const isLayer = sigKey !== baseType;
    const suffix = isLayer ? ` _${sigKey.split('_').pop()}` : '';
    return { baseType, baseName, isLayer, title: `${baseName}${suffix}` };
  }, [SIGNALS, getBaseSignalType]);

  // Prune dormant parameters inside an active signal (e.g. hide MACD periods on ema_dual when MACD filter is off)
  const filterActiveSignalParams = React.useCallback((sigKey, baseType, schema) => {
    const suffix = sigKey === baseType ? '' : sigKey.substring(baseType.length);
    const maxPullbacksKey = suffix
      ? `signal_params_${sigKey}_max_pullbacks`
      : `signal_params_${baseType}_max_pullbacks`;
    const maxPullbacksVal = Number(cfg[maxPullbacksKey]) || 0;

    let filtered = schema;
    if (['ema_dual', 'ema_dual_cross', 'ema_dual_close'].includes(baseType)) {
      const macdFilterKey = `signal_params_ema_dual_macd_filter${suffix}`;
      const macdFilterEnabled = cfg[macdFilterKey] === true || cfg[macdFilterKey] === 'true';
      if (!macdFilterEnabled && maxPullbacksVal <= 0) {
        filtered = filtered.filter(
          (f) => !['macd_fast', 'macd_slow', 'macd_signal', `${baseType}_pullback_mode`].includes(f.baseParamKey),
        );
      }
    }

    if (maxPullbacksVal <= 0) {
      filtered = filtered.filter((f) => f.baseParamKey !== `${baseType}_pullback_mode`);
    }

    return filtered;
  }, [cfg]);

  const renderSchemaFields = React.useCallback((sigKey, schema, isLayered, accentColor = 'bg-accent') => {
    if (!schema || schema.length === 0) return null;
    return (
      <SignalParamsGrid
        schema={schema}
        cfg={cfg}
        errors={errors}
        setField={setField}
        tooltips={TOOLTIPS}
        onInputFocus={onInputFocus}
        idPrefix={`summary-${sigKey}`}
        accentColor={isLayered ? 'bg-purple' : accentColor}
        compact
        ConfigFieldComponent={ConfigField}
        ToggleComponent={Toggle}
      />
    );
  }, [ConfigField, TOOLTIPS, Toggle, cfg, errors, onInputFocus, setField]);

  const dormantModules = useMemo(() => {
    const items = [];
    if (!cfg.trailing_stop_enabled) items.push({ label: 'Dynamic Trailing', tab: 'risk', section: 'risk_tp' });
    if (!cfg.time_stop_enabled) items.push({ label: 'MFE Time Stop', tab: 'risk', section: 'risk_tp' });
    if (activeRiskMode === 'fixed') items.push({ label: 'Adaptive Risk Scaling', tab: 'risk', section: 'risk_martingale' });
    if (!cfg.smart_watchlist_enabled && scannerEnabled) items.push({ label: 'Smart Watchlist', tab: 'scan', section: 'scan_global' });
    if (cfg.discovery_mode !== 'macd_div_conv' && !cfg.macd_watchlist_ranking_enabled) items.push({ label: 'MACD Ranking', tab: 'scan', section: 'scan_macd_ranking' });
    if (!cfg.er_filter_enabled) items.push({ label: 'ER Chop Filter', tab: 'scan', section: 'scan_mtf_correlation' });
    if (!cfg.signal_scoring_enabled) items.push({ label: 'Signal Scoring', tab: 'scan', section: 'scan_mtf_correlation' });
    if (!cfg.frequency_shaping_enabled) items.push({ label: 'Frequency Shaping', tab: 'risk', section: 'risk_temporal' });
    if (!cfg.risk_use_tod_stats) items.push({ label: 'Time-of-Day Guard', tab: 'risk', section: 'risk_temporal' });
    if (!cfg.auto_adjust_max_trades_enabled) items.push({ label: 'Zero-Risk Trade Step', tab: 'risk', section: 'risk_guards' });
    if (!cfg.release_risk_on_est_pnl_be) items.push({ label: 'Est. P&L Risk Release', tab: 'risk', section: 'risk_guards' });
    return items;
  }, [
    activeRiskMode,
    cfg.auto_adjust_max_trades_enabled,
    cfg.discovery_mode,
    cfg.er_filter_enabled,
    cfg.frequency_shaping_enabled,
    cfg.macd_watchlist_ranking_enabled,
    cfg.release_risk_on_est_pnl_be,
    cfg.risk_use_tod_stats,
    cfg.signal_scoring_enabled,
    cfg.smart_watchlist_enabled,
    cfg.time_stop_enabled,
    cfg.trailing_stop_enabled,
    scannerEnabled,
  ]);

  const countErrorsForKeys = React.useCallback((keys) => {
    if (!errors) return 0;
    let count = 0;
    for (const k of keys) {
      if (errors[k]) count += 1;
    }
    return count;
  }, [errors]);

  const envErrCount = countErrorsForKeys(['trading_mode']);
  const scanErrCount = countErrorsForKeys([
    'scan_interval',
    'discovery_mode',
    'scan_lookback',
    'scan_mode',
    'scanner_weights_momentum',
    'scanner_weights_volatility',
    'scanner_weights_trend',
    'scanner_signal_depth',
  ]);
  const riskErrCount = countErrorsForKeys([
    'slippage_warning_threshold',
    'max_fee_drag_pct',
    'risk_pct_per_trade',
    'risk_scaling_mode',
    'adaptive_scale_max_total_risk',
    'max_total_risk_pct',
    'max_single_trade_risk_pct',
    'max_open_trades',
    'sl_distance_pct',
    'sl_min_pct',
    'sl_max_pct',
    'sl_atr_period',
    'sl_atr_buffer_mult',
    'sl_min_atr',
    'sl_max_atr',
    'time_stop_candles',
    'time_stop_min_mfe_r',
    'release_risk_est_pnl_min_usdt',
    'release_risk_est_pnl_min_rr',
    'martingale_multiplier',
    'martingale_reset_threshold_pct',
    'martingale_max_steps',
    'martingale_post_reset_behavior',
    'anti_martingale_multiplier',
    'anti_martingale_max_steps',
    'anti_martingale_max_risk_pct',
    'cold_throttle_step_factor',
    'cold_throttle_min_multiplier',
    'cold_throttle_recovery_wins',
    'regime_window_trades',
    'regime_pf_boost_threshold',
    'regime_pf_cut_threshold',
    'regime_wr_boost_pct',
    'regime_boost_multiplier',
    'regime_throttle_multiplier',
    'regime_max_risk_pct',
    'kelly_fraction',
    'kelly_window_trades',
    'kelly_min_risk_pct',
    'kelly_max_risk_pct',
  ]);

  const slDesc = formatStopLossDescriptor(cfg);
  const tpDesc = formatTakeProfitDescriptor(cfg);
  const riskModeShortLabel =
    activeRiskMode === 'auto_edge' ? 'Auto'
    : activeRiskMode === 'martingale' ? 'Martingale'
    : activeRiskMode === 'anti_martingale' ? 'Anti-Mart'
    : activeRiskMode === 'cold_throttle' ? 'Cold Cut'
    : activeRiskMode === 'regime_scaler' ? 'Regime PF'
    : activeRiskMode === 'fractional_kelly' ? 'Kelly'
    : null;
  const slSummary = `${slDesc.fullText} · Risk ${Number(cfg.risk_pct_per_trade ?? 1)}%/${Number(cfg.max_total_risk_pct ?? 5)}%${riskModeShortLabel ? ` · ${riskModeShortLabel}` : ''}`;

  const watchlistScope = useMemo(() => getWatchlistScopeDescriptor(cfg), [cfg]);

  return (
    <div
      id="config-panel-summary"
      role="tabpanel"
      aria-labelledby="config-tab-summary"
      className="flex flex-col gap-2.5 w-full min-w-0 max-w-full overflow-x-hidden animate-in fade-in duration-200"
    >
      <DraggableSectionList
        tabId="summary"
        order={resolvedOrder}
        onReorder={handleReorder}
        onReset={handleReset}
        className="flex flex-col gap-2.5"
        sectionsMap={{
      summary_env: (
      <SummaryCollapsibleSection
        id="summary_env"
        icon={SlidersHorizontal}
        title="Active Configuration"
        summary={`${cfg.strategy_label || 'Base'} · ${watchlistScope.shortTag} · ${modeDisplay}${activeMode === 'paper' && cfg.paper_starting_balance != null ? ` ${formatUSD(cfg.paper_starting_balance)}` : activeMode === 'testnet' && cfg.testnet_starting_balance != null ? ` ${formatUSD(cfg.testnet_starting_balance)}` : activeMode === 'live' && cfg.live_starting_balance != null ? ` ${formatUSD(cfg.live_starting_balance)}` : ''} · ${Number(cfg.risk_pct_per_trade ?? 1)}% (${formatUSD(riskAmount)})`}
        errorCount={envErrCount}
        isOpen={openSectionId === 'summary_env'}
        onToggle={() => toggleSection('summary_env')}
        headerActions={<SectionJumpButton label="Env" onClick={() => onOpenFullSection('env', 'adv_env')} />}
      >

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start w-full min-w-0">
          <div className="lg:col-span-6 min-w-0">
            <SmartStrategyNameControl
              cfg={cfg}
              identityLocked={identityLocked}
              setField={setField}
              onInputFocus={onInputFocus}
              compact
            />
          </div>
          <div className="lg:col-span-6 grid grid-cols-3 gap-1.5 sm:gap-2 min-w-0">
            <div className={cn(
              'px-2 sm:px-2.5 py-2 rounded-lg border flex flex-col justify-between min-h-[52px] min-w-0',
              errors?.trading_mode ? 'border-red/60 bg-red/10' : 'border-border/50 bg-surface/40',
            )}>
              <span className="text-[10px] font-semibold text-dim truncate">Mode</span>
              <div className="flex items-center justify-between gap-1 min-w-0">
                <span className={cn('text-xs font-bold truncate', errors?.trading_mode ? 'text-red' : 'text-text')}>
                  {modeDisplay}
                </span>
                {(!isEdit || errors?.trading_mode) && (
                  <button
                    type="button"
                    onClick={() => onOpenFullSection('env', 'adv_env')}
                    className={cn(
                      'text-[10px] font-semibold hover:underline cursor-pointer shrink-0',
                      errors?.trading_mode ? 'text-red' : 'text-accent',
                    )}
                  >
                    {errors?.trading_mode ? 'Fix' : 'Switch'}
                  </button>
                )}
              </div>
              {errors?.trading_mode && (
                <span className="text-[10px] font-semibold text-red truncate" title={errors.trading_mode}>
                  {errors.trading_mode}
                </span>
              )}
            </div>
            <div className="px-2 sm:px-2.5 py-2 rounded-lg border border-border/50 bg-surface/40 flex flex-col justify-between min-h-[52px] min-w-0">
              <span className="text-[10px] font-semibold text-dim truncate">Risk / Cap</span>
              <span className="text-xs font-mono font-bold tabular-nums text-text truncate" title={`${formatUSD(riskAmount)} per trade · ${Number(cfg.risk_pct_per_trade ?? 1)}% risk / ${Number(cfg.max_total_risk_pct ?? 5)}% max total risk`}>
                {Number(cfg.risk_pct_per_trade ?? 1)}%<span className="text-dim font-normal">/</span>{Number(cfg.max_total_risk_pct ?? 5)}% <span className="text-dim font-normal">({formatUSD(riskAmount)})</span>
              </span>
            </div>
            <div className="px-2 sm:px-2.5 py-2 rounded-lg border border-border/50 bg-surface/40 flex flex-col justify-between min-h-[52px] min-w-0">
              <span className="text-[10px] font-semibold text-dim truncate">Gates</span>
              <span className="text-xs font-mono font-bold tabular-nums text-text truncate">
                {entrySignals.length} In <span className="text-dim font-normal">·</span> {exitSignals.length} Out
              </span>
            </div>
          </div>
        </div>

        {activeVariants.length > 0 && editingVariantIdx === null && (
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/40 text-xs">
            <div className="flex items-center gap-2 text-dim min-w-0">
              <Layers size={13} className="text-accent shrink-0" />
              <span className="truncate">
                Staged variants: <strong className="text-text font-mono tabular-nums">{activeVariants.length}</strong>
                {' · '}Variants risk <strong className="text-text font-mono tabular-nums">{combinedVariantRisk.toFixed(1)}%</strong>
                {' · '}Total w/ Base <strong className="text-text font-mono tabular-nums">{(combinedVariantRisk + (Number(cfg.risk_pct_per_trade) || 0)).toFixed(1)}%</strong>
              </span>
            </div>
            <SectionJumpButton label="Presets" onClick={() => onOpenFullSection('presets')} />
          </div>
        )}
      </SummaryCollapsibleSection>
      ),

      summary_scan: (
      <SummaryCollapsibleSection
        id="summary_scan"
        icon={Search}
        title="Scanner & Scope"
        summary={`${watchlistScope.badge} · ${cfg.scan_interval || '1m'} · ${(cfg.entry_side || 'both').toUpperCase()}`}
        errorCount={scanErrCount}
        isOpen={openSectionId === 'summary_scan'}
        onToggle={() => toggleSection('summary_scan')}
        headerActions={(
          <>
            <Toggle
              value={scannerEnabled}
              onChange={(v) => setField('global_scanner_enabled', v)}
              label=""
            />
            <SectionJumpButton
              label="Full"
              onClick={() => onOpenFullSection('scan', scannerEnabled ? 'scan_global' : 'scan_watchlist')}
            />
          </>
        )}
      >
        <WatchlistScopeSelector
          cfg={cfg}
          setField={setField}
          onOpenWatchlistSection={() => onOpenFullSection('scan', 'scan_watchlist')}
          compact
        />

        {scannerEnabled ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 grid-flow-dense">
              {renderField('Timeframe', 'scan_interval', 'text', TIMEFRAME_OPTIONS)}
              {renderField('Entry Side', 'entry_side', 'text', [
                { value: 'both', label: 'Both (Long & Short)' },
                { value: 'long', label: 'Long Only' },
                { value: 'short', label: 'Short Only' },
              ], { wrapperClassName: 'col-span-2 sm:col-span-1' })}
              {renderField('% Threshold', 'scan_pct_threshold', 'number', null, { min: CONFIG_LIMITS.SCAN_PCT_THRESHOLD_MIN, step: 0.1 })}
              {renderField('Watchlist Size', 'watchlist_size', 'number', null, { min: CONFIG_LIMITS.WATCHLIST_MIN, max: CONFIG_LIMITS.WATCHLIST_MAX })}
              {renderField('Discovery Mode', 'discovery_mode', 'text', [
                { value: 'volume', label: 'Top 24h Volume' },
                { value: 'change_pct', label: 'Top 24h Gainers' },
                { value: 'loss_pct', label: 'Top 24h Losers' },
                { value: 'abs_change_pct', label: 'Top Abs Movers' },
                { value: 'macd_div_conv', label: 'MACD Div / Conv Patterns' },
              ], { wrapperClassName: 'col-span-2 sm:col-span-1' })}
              {renderField('Min Vol ($)', 'scan_min_volume_usdt', 'number', null, { min: 0, step: 100000 })}
              {renderField('Mom. Lookback', 'scan_lookback', 'number', null, { min: 1, max: 100 })}
              {renderField('Signal Depth', 'scanner_signal_depth', 'number', null, { min: 1, max: 50 })}
            </div>

            {cfg.scan_mode === 'active_window' && (
              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-border/40">
                {renderField('Window Duration (s)', 'scan_window_duration_sec', 'number', null, { min: 1 })}
                {renderField('Check Interval (s)', 'scan_check_interval_sec', 'number', null, { min: 1 })}
              </div>
            )}

            {cfg.smart_watchlist_enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border/40 items-end">
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-border/50 bg-surface/40 min-h-[36px]">
                  <span className="text-[11px] font-semibold text-text">Smart Watchlist</span>
                  <Toggle value={true} onChange={(v) => setField('smart_watchlist_enabled', v)} />
                </div>
                {renderField('Discovery Sensitivity', 'smart_watchlist_sensitivity', 'number', null, { min: 0.1, max: 1.0, step: 0.1 })}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/40 text-[11px] text-dim font-mono tabular-nums">
              <span>
                Weights {cfg.scanner_weights_momentum ?? 50}/{cfg.scanner_weights_volatility ?? 30}/{cfg.scanner_weights_trend ?? 20}%
                {cfg.htf_ema_cross_boost_enabled !== false && ` · HTF Boost ${cfg.htf_ema_cross_interval || '4h'}`}
                {(cfg.discovery_mode === 'macd_div_conv' || cfg.macd_watchlist_ranking_enabled) && ` · MACD Rank ≥${cfg.macd_watchlist_min_score ?? 55}`}
                {cfg.mtf_sync_candidate_filter_enabled && ` · MTF Sync ≥${cfg.mtf_sync_min_score ?? 60}`}
                {cfg.mtf_sync_entry_guard_enabled && ' · MTF Guard'}
                {cfg.mtf_corr_risk_guard_enabled && ` · Corr ≤${cfg.mtf_corr_max_overlap ?? 0.85}`}
                {cfg.er_filter_enabled && ` · ER(${cfg.er_filter_period ?? 14}) ≥${cfg.er_filter_min_threshold ?? 0.3}`}
                {cfg.signal_scoring_enabled && ` · Score ≥${cfg.signal_min_entry_score ?? 75}`}
                {Number(cfg.scan_max_spread_pct) > 0 && ` · Spread ≤${cfg.scan_max_spread_pct}%`}
                {Number(cfg.scan_min_listing_age_days) > 0 && ` · Age ≥${cfg.scan_min_listing_age_days}d`}
                {Number(cfg.watchlist_removal_buffer_rank) > 0 && ` · Buf #${cfg.watchlist_removal_buffer_rank}`}
                {staticSymbols.length > 0 && ` · +${staticSymbols.length} static`}
                {excludedSymbols.length > 0 && ` · ${excludedSymbols.length} excluded`}
                {manualMonitors.length > 0 && ` · ${manualMonitors.length} monitors`}
              </span>
              <button
                type="button"
                onClick={() => onOpenFullSection('scan', 'scan_watchlist')}
                className="font-sans font-semibold text-accent hover:underline cursor-pointer"
              >
                Watchlist &amp; Exclusions →
              </button>
            </div>
          </>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="text-xs text-dim">
              Global market scanning is off. Evaluating static symbols:{' '}
              <span className="font-mono text-text font-semibold">
                {staticSymbols.length > 0 ? staticSymbols.slice(0, 6).join(', ') + (staticSymbols.length > 6 ? ` +${staticSymbols.length - 6}` : '') : 'None configured'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:w-64 shrink-0">
              {renderField('Base TF', 'scan_interval', 'text', TIMEFRAME_OPTIONS)}
              {renderField('Side', 'entry_side', 'text', [
                { value: 'both', label: 'Both' },
                { value: 'long', label: 'Long' },
                { value: 'short', label: 'Short' },
              ])}
            </div>
          </div>
        )}
        {errors?.scanner_weights_momentum && (
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-red/30 text-[11px] text-red font-semibold">
            <span>Scoring Weights: {errors.scanner_weights_momentum}</span>
            <button
              type="button"
              onClick={() => onOpenFullSection('scan', 'scan_global')}
              className="text-red underline cursor-pointer shrink-0"
            >
              Fix Weights →
            </button>
          </div>
        )}
        {errors?.scan_mode && cfg.scan_mode !== 'active_window' && (
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-red/30 text-[11px] text-red font-semibold">
            <span>Scan Mode: {errors.scan_mode}</span>
            <button
              type="button"
              onClick={() => onOpenFullSection('scan', 'scan_global')}
              className="text-red underline cursor-pointer shrink-0"
            >
              Fix Scan Mode →
            </button>
          </div>
        )}
      </SummaryCollapsibleSection>
      ),

      summary_entry: (
      <SummaryCollapsibleSection
        id="summary_entry"
        icon={Zap}
        title="Entry Signals"
        summary={`${entrySignals.length} active · ${entryLogic.toUpperCase()}`}
        isOpen={openSectionId === 'summary_entry'}
        onToggle={() => toggleSection('summary_entry')}
        headerActions={(
          <>
            <div className="hidden sm:flex bg-surface p-0.5 rounded-lg border border-border/70">
              {['any', 'all', 'combo'].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setField('signal_logic', m)}
                  className={cn(
                    'px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap',
                    entryLogic === m ? 'bg-accent text-white' : 'text-dim hover:text-text',
                  )}
                >
                  {m === 'all' ? 'ALL' : m.toUpperCase()}
                </button>
              ))}
            </div>
            <SectionJumpButton label="Signals" onClick={() => onOpenFullSection('strategy', 'strategy_entry')} />
          </>
        )}
      >
        <div className="flex sm:hidden items-center justify-between gap-2 pb-2 border-b border-border/40">
          <span className="text-[11px] font-semibold text-dim">Trigger Logic</span>
          <div className="flex bg-surface p-0.5 rounded-lg border border-border/70">
            {['any', 'all', 'combo'].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setField('signal_logic', m)}
                className={cn(
                  'px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap',
                  entryLogic === m ? 'bg-accent text-white' : 'text-dim hover:text-text',
                )}
              >
                {m === 'all' ? 'ALL' : m.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        {entrySignals.length === 0 ? (
          <div className="flex items-center justify-between gap-3 py-2 text-xs text-dim">
            <span>No active entry signals — scanner momentum alone triggers entry.</span>
            <button
              type="button"
              onClick={() => onOpenFullSection('strategy', 'strategy_entry')}
              className="px-3 py-1.5 rounded-lg bg-accent/10 text-accent font-semibold hover:bg-accent/20 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Add Entry Signal →
            </button>
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border/40">
            {entrySignals.map((sigKey) => {
              const { baseType, isLayer, title } = signalTitleFor(sigKey);
              const isAlsoExit = exitSignals.includes(sigKey);
              const rawSchema = getSignalParamsSchema(sigKey, baseType, true, isAlsoExit);
              const activeSchema = filterActiveSignalParams(sigKey, baseType, rawSchema);
              const tfValue = signalTimeframes[sigKey] || 'default';
              const isReq = requiredEntrySignals.includes(sigKey);

              return (
                <div key={sigKey} className="py-3 first:pt-0 last:pb-0 flex flex-col">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-bold text-text truncate">{title}</span>
                      {entryLogic === 'combo' && (
                        <button
                          type="button"
                          onClick={() => onToggleRequiredEntry(sigKey)}
                          className={cn(
                            'px-2 py-0.5 rounded text-[10px] font-bold uppercase transition-colors cursor-pointer whitespace-nowrap',
                            isReq
                              ? 'bg-accent text-white'
                              : 'bg-surface border border-border/70 text-dim hover:text-text',
                          )}
                        >
                          {isReq ? 'Required' : 'Optional'}
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <BrandedSelect
                        size="xs"
                        aria-label={`Timeframe for ${title}`}
                        value={tfValue}
                        onChange={(e) => onUpdateEntryLayer(sigKey, 'timeframe', e.target.value)}
                        className="w-auto min-w-[92px] font-mono font-bold text-xs"
                      >
                        <option value="default">Default ({cfg.scan_interval || '1m'})</option>
                        {TIMEFRAME_OPTIONS.map((tf) => (
                          <option key={tf} value={tf}>{tf}</option>
                        ))}
                      </BrandedSelect>
                      <button
                        type="button"
                        onClick={() => (isLayer ? onRemoveEntryLayer(sigKey) : onToggleEntrySignal(baseType, true))}
                        aria-label={`Remove ${title} entry signal`}
                        className="p-1.5 rounded-lg text-dim hover:text-red hover:bg-red/10 transition-colors cursor-pointer"
                        title={`Remove ${title}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  {renderSchemaFields(sigKey, activeSchema, isLayer, 'bg-accent')}
                </div>
              );
            })}
          </div>
        )}
      </SummaryCollapsibleSection>
      ),

      summary_exit: (
      <SummaryCollapsibleSection
        id="summary_exit"
        icon={Target}
        title="Exit & Profit Protection"
        summary={`${tpDesc.fullText}${exitSignals.length > 0 ? ` · ${exitSignals.length} exit` : ''}`}
        isOpen={openSectionId === 'summary_exit'}
        onToggle={() => toggleSection('summary_exit')}
        headerActions={<SectionJumpButton label="TP & Trailing" onClick={() => onOpenFullSection('risk', 'risk_tp')} />}
      >

        {/* Profit Target Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
          {renderField('Exit Strategy', 'tp_mode', 'text', [
            { value: 'fixed', label: 'Fixed Ratio (TP)' },
            { value: 'exp_rr_seq', label: 'Dynamic RR Milestone' },
            { value: 'exp_rr_seq_switch', label: 'Dynamic RR Milestone (Switch)' },
          ])}

          {tpMode === 'fixed' ? (
            renderField('Fixed Ratio (R)', 'tp_ratio', 'number', null, { min: 0.1, step: 0.1 })
          ) : tpMode === 'none' ? (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-border/50 bg-surface/40 min-h-[36px]">
              <div className="flex flex-col min-w-0">
                <span className="text-[10px] font-semibold text-dim">Take Profit</span>
                <span className="text-xs font-mono font-bold text-text truncate">
                  {cfg.trailing_stop_enabled ? 'Trailing / Signal Exit' : 'Signal / Stop Exit Only'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onOpenFullSection('risk', 'risk_tp')}
                className="text-[11px] font-semibold text-accent hover:underline cursor-pointer shrink-0"
              >
                Edit →
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-border/50 bg-surface/40 min-h-[36px]">
              <div className="flex flex-col min-w-0">
                <span className="text-[10px] font-semibold text-dim">SL Ratchet Ladder</span>
                <span className="text-xs font-mono font-bold tabular-nums text-text truncate">
                  {rrPairs.join(' · ')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onOpenFullSection('risk', 'risk_tp')}
                className="text-[11px] font-semibold text-accent hover:underline cursor-pointer shrink-0"
              >
                Edit Ladder →
              </button>
            </div>
          )}
        </div>

        {tpMode === 'exp_rr_seq_switch' && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-1">
            {renderField('Switch Peak RR', 'peak_rr_switch_threshold', 'number', null, { min: 0.1, step: 0.1 })}
            {renderField('Switch Hits', 'peak_rr_switch_count', 'number', null, { min: 1, step: 1 })}
            {renderField('Switched SL %', 'switched_sl_distance_pct', 'number', null, { min: 0.1, max: 10, step: 0.1 })}
          </div>
        )}

        {/* Dynamic Trailing Stop (compact toggle, expands inputs only when enabled) */}
        <div className="pt-2 border-t border-border/40 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-bold text-text">Dynamic Trailing Stop</span>
              {cfg.trailing_stop_enabled && (
                <span className="text-[11px] font-mono tabular-nums text-dim truncate">
                  {cfg.trailing_execution_mode || 'local'} · {cfg.trailing_activation_rr ?? 1}R act.
                </span>
              )}
            </div>
            <Toggle value={cfg.trailing_stop_enabled === true} onChange={(v) => setField('trailing_stop_enabled', v)} />
          </div>

          {cfg.trailing_stop_enabled && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {renderField('Exec Mode', 'trailing_execution_mode', 'text', [
                { value: 'local', label: 'Local' },
                { value: 'exchange', label: 'Exchange' },
                { value: 'native', label: 'Native' },
              ])}
              {renderField('Method', 'trailing_stop_type', 'text', [
                { value: 'pct', label: 'Percentage (%)' },
                { value: 'rr', label: 'Risk Multiple (R)' },
              ])}
              {renderField('Activation R:R', 'trailing_activation_rr', 'number', null, { min: 0, max: 10, step: 0.1 })}
              {cfg.trailing_stop_type === 'rr'
                ? renderField('Distance (R)', 'trailing_stop_rr', 'number', null, { min: 0.1, max: 10, step: 0.1 })
                : renderField('Distance (%)', 'trailing_stop_distance_pct', 'number', null, { min: 0.1, max: 10, step: 0.1 })}
            </div>
          )}
        </div>

        {/* MFE-Conditional Time Stop (matches RiskTab) */}
        <div className="pt-2 border-t border-border/40 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-bold text-text">MFE Time Stop</span>
              {cfg.time_stop_enabled && (
                <span className="text-[11px] font-mono tabular-nums text-dim truncate">
                  {cfg.time_stop_candles ?? 12} candles · &lt;{cfg.time_stop_min_mfe_r ?? 0.5}R MFE
                </span>
              )}
            </div>
            <Toggle value={cfg.time_stop_enabled === true} onChange={(v) => setField('time_stop_enabled', v)} />
          </div>

          {cfg.time_stop_enabled && (
            <div className="grid grid-cols-2 gap-3">
              {renderField('Max Stagnant Candles', 'time_stop_candles', 'number', null, { min: 1, max: 200, step: 1 })}
              {renderField('Min Peak MFE (R)', 'time_stop_min_mfe_r', 'number', null, { min: 0, max: 5, step: 0.1 })}
            </div>
          )}
        </div>

        {/* Active Exit Signals */}
        <div className="pt-2 border-t border-border/40 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <XCircle size={13} className="text-red shrink-0" />
              <span className="text-xs font-bold text-text">Indicator Exit Signals</span>
              <span className="text-[11px] font-mono tabular-nums text-dim">
                {exitSignals.length} active{exitSignals.length > 0 ? ` · ${exitLogic.toUpperCase()}` : ''}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {exitSignals.length > 0 && (
                <div className="flex bg-surface p-0.5 rounded-lg border border-border/70">
                  {['any', 'all', 'combo'].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setField('exit_signal_logic', m)}
                      className={cn(
                        'px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider transition-colors cursor-pointer',
                        exitLogic === m ? 'bg-red text-white' : 'text-dim hover:text-text',
                      )}
                    >
                      {m === 'all' ? 'ALL' : m.toUpperCase()}
                    </button>
                  ))}
                </div>
              )}
              <SectionJumpButton label="Exit Signals" onClick={() => onOpenFullSection('strategy', 'strategy_exit')} />
            </div>
          </div>

          {exitSignals.length === 0 ? (
            <div className="text-xs text-dim">No active indicator exit signals — exits rely on SL, TP, and milestone ladder.</div>
          ) : (
            <div className="flex flex-col divide-y divide-border/40">
              {cfg.exit_signals_override_ratchet && (
                <div className="pb-2 flex items-center justify-between text-xs">
                  <span className="text-dim">Exit signals override ratchet/trailing when in profit</span>
                  <Toggle
                    value={true}
                    onChange={(v) => setField('exit_signals_override_ratchet', v)}
                    color="bg-red"
                  />
                </div>
              )}

              {exitSignals.map((sigKey) => {
                const { baseType, isLayer, title } = signalTitleFor(sigKey);
                const isAlsoEntry = entrySignals.includes(sigKey);
                // If the same signal key is already displayed under Entry Signals, only show exit-specific params here
                const rawSchema = getSignalParamsSchema(sigKey, baseType, false, true);
                const exitSchema = isAlsoEntry
                  ? rawSchema.filter((f) => f.baseParamKey.startsWith('exit_') || f.baseParamKey.startsWith('trigger_candle_exit_'))
                  : filterActiveSignalParams(sigKey, baseType, rawSchema);
                const tfValue = signalTimeframes[sigKey] || 'default';
                const actionVal = exitActions[sigKey] || 'close';
                const delayStr = formatDelayShort(exitDelays[sigKey]);
                const isReq = requiredExitSignals.includes(sigKey);

                return (
                  <div key={sigKey} className="py-2.5 first:pt-1 last:pb-0 flex flex-col">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-bold text-red truncate">{title}</span>
                        <span className="text-[11px] font-mono text-dim">Delay {delayStr}</span>
                        {exitLogic === 'combo' && (
                          <button
                            type="button"
                            onClick={() => onToggleRequiredExit(sigKey)}
                            className={cn(
                              'px-2 py-0.5 rounded text-[10px] font-bold uppercase transition-colors cursor-pointer',
                              isReq
                                ? 'bg-red text-white'
                                : 'bg-surface border border-border/70 text-dim hover:text-text',
                            )}
                          >
                            {isReq ? 'Required' : 'Optional'}
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <BrandedSelect
                          size="xs"
                          aria-label={`Exit timeframe for ${title}`}
                          value={tfValue}
                          onChange={(e) => onUpdateExitLayer(sigKey, 'timeframe', e.target.value)}
                          className="w-auto min-w-[92px] font-mono font-bold text-xs"
                        >
                          <option value="default">Default ({cfg.scan_interval || '1m'})</option>
                          {TIMEFRAME_OPTIONS.map((tf) => (
                            <option key={tf} value={tf}>{tf}</option>
                          ))}
                        </BrandedSelect>
                        <BrandedSelect
                          size="xs"
                          aria-label={`Exit action for ${title}`}
                          value={actionVal}
                          onChange={(e) => onUpdateExitLayer(sigKey, 'action', e.target.value)}
                          className="w-auto min-w-[78px] font-bold text-xs"
                        >
                          <option value="close">Close</option>
                          <option value="lock_sl">Lock SL</option>
                        </BrandedSelect>
                        <button
                          type="button"
                          onClick={() => (isLayer ? onRemoveExitLayer(sigKey) : onToggleExitSignal(baseType, true))}
                          aria-label={`Remove ${title} exit signal`}
                          className="p-1.5 rounded-lg text-dim hover:text-red hover:bg-red/10 transition-colors cursor-pointer"
                          title={`Remove ${title}`}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {renderSchemaFields(`exit-${sigKey}`, exitSchema, isLayer, 'bg-red')}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SummaryCollapsibleSection>
      ),

      summary_risk: (
      <SummaryCollapsibleSection
        id="summary_risk"
        icon={ShieldCheck}
        title="Stop Loss & Risk Guards"
        summary={slSummary}
        errorCount={riskErrCount}
        isOpen={openSectionId === 'summary_risk'}
        onToggle={() => toggleSection('summary_risk')}
        headerActions={<SectionJumpButton label="Risk Full" onClick={() => onOpenFullSection('risk', 'risk_sl')} />}
      >

        {/* SL Strategy Row (strictly aligned with RiskTab.jsx across all 5 SL types) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {renderField('SL Type', 'sl_type', 'text', [
            { value: 'pct', label: 'Fixed %' },
            { value: 'lookback_low/high', label: 'High/Low Stop' },
            { value: 'atr_swing', label: 'ATR Pullback Swing' },
            { value: 'streak_extreme', label: 'Streak Extreme' },
            { value: 'supertrend', label: 'Supertrend' },
          ])}
          {slType === 'pct' ? (
            renderField('Distance %', 'sl_distance_pct', 'number', null, {
              min: CONFIG_LIMITS.SL_DISTANCE_MIN,
              max: CONFIG_LIMITS.SL_DISTANCE_MAX,
              step: 0.1,
            })
          ) : (
            <>
              {renderField('Out of Bounds', 'sl_out_of_bounds_action', 'text', [
                { value: 'clamp', label: 'Clamp Limits' },
                { value: 'reject', label: 'Reject Entry' },
              ])}
              {(slType === 'lookback_low/high' || slType === 'streak_extreme') &&
                renderField('Lookback Period', 'sl_lookback_period', 'number', null, { min: 0 })}
              {slType === 'atr_swing' &&
                renderField('ATR Period', 'sl_atr_period', 'number', null, { min: 2, max: 100, step: 1 })}
              {(slType === 'lookback_low/high' || slType === 'streak_extreme' || slType === 'supertrend' || slType === 'atr_swing') &&
                renderField(slType === 'atr_swing' ? 'ATR TF' : 'Lookback TF', 'sl_lookback_timeframe', 'text', TIMEFRAME_OPTIONS)}
            </>
          )}
        </div>

        {slType === 'atr_swing' ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 items-end">
            {renderField('ATR Buffer ×', 'sl_atr_buffer_mult', 'number', null, { min: 0, max: 3, step: 0.05 })}
            {renderField('Fallback Swing Bars', 'sl_lookback_period', 'number', null, { min: 1, max: 100, step: 1 })}
            {renderField('Min Stop (ATR)', 'sl_min_atr', 'number', null, { min: 0.1, max: 10, step: 0.1 })}
            {renderField('Max Stop (ATR)', 'sl_max_atr', 'number', null, { min: 0.2, max: 20, step: 0.1 })}
          </div>
        ) : slType !== 'pct' ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 items-end">
            {renderField('Floor Min %', 'sl_min_pct', 'number', null, { min: 0.05, step: 0.05 })}
            {renderField('Ceiling Max %', 'sl_max_pct', 'number', null, { min: 0.1, step: 0.1 })}
            <div className="col-span-2 sm:col-span-1 flex items-center justify-between gap-2 px-3 sm:px-2.5 py-2 sm:py-1.5 rounded-lg border border-border/50 bg-surface/40 min-h-[38px] sm:min-h-[36px]">
              <span className="text-[11px] font-semibold text-text sm:truncate">Forming Candle</span>
              <Toggle value={Boolean(cfg.sl_include_forming_candle)} onChange={(v) => setField('sl_include_forming_candle', v)} />
            </div>
            <div className="col-span-2 sm:col-span-1 flex items-center justify-between gap-2 px-3 sm:px-2.5 py-2 sm:py-1.5 rounded-lg border border-border/50 bg-surface/40 min-h-[38px] sm:min-h-[36px]">
              <span className="text-[11px] font-semibold text-text sm:truncate">Reject &gt; Max</span>
              <Toggle value={cfg.reject_entry_if_sl_exceeds_max !== false} onChange={(v) => setField('reject_entry_if_sl_exceeds_max', v)} />
            </div>
          </div>
        ) : null}

        {/* Capital & Portfolio Limits */}
        <div className="pt-2 border-t border-border/40 grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
          {renderField('Risk % / Trade', 'risk_pct_per_trade', 'number', null, {
            min: CONFIG_LIMITS.RISK_PER_TRADE_MIN,
            max: CONFIG_LIMITS.RISK_PER_TRADE_MAX,
            step: 0.1,
          })}
          {renderField('Max Total Risk %', 'max_total_risk_pct', 'number', null, {
            min: CONFIG_LIMITS.MAX_TOTAL_RISK_MIN,
            max: CONFIG_LIMITS.MAX_TOTAL_RISK_MAX,
            step: 0.5,
          })}
          {renderField('Max Open Trades', 'max_open_trades', 'number', null, { min: 1 })}
          {renderField('Max Per Sym', 'max_open_trades_per_symbol', 'number', null, { min: 1 })}
        </div>

        {/* Active Protection & Anti-Whipsaw Strip */}
        <div className="pt-2 border-t border-border/40 grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 items-end">
          {renderField('Whipsaw Candles', 'anti_whipsaw_candle_delay', 'number', null, { min: 0, max: 20 })}
          {renderField('Whipsaw Max TF', 'anti_whipsaw_max_tf', 'text', [...TIMEFRAME_OPTIONS, { value: 'none', label: 'None' }])}
          <div className="col-span-2 sm:col-span-1 flex items-center justify-between gap-2 px-3 sm:px-2.5 py-2 sm:py-1.5 rounded-lg border border-border/50 bg-surface/40 min-h-[38px] sm:min-h-[36px]">
            <span className="text-[11px] font-semibold text-text sm:truncate">Auto $5.05 Scale</span>
            <Toggle value={cfg.auto_scale_min_notional !== false} onChange={(v) => setField('auto_scale_min_notional', v)} />
          </div>
          {cfg.auto_scale_min_notional !== false ? (
            renderField('Max Overshoot ×', 'auto_scale_max_overshoot', 'number', null, { min: 1, max: 3, step: 0.1, wrapperClassName: 'col-span-2 sm:col-span-1' })
          ) : (
            <div className="col-span-2 sm:col-span-1 flex items-center justify-between gap-2 px-3 sm:px-2.5 py-2 sm:py-1.5 rounded-lg border border-border/50 bg-surface/40 min-h-[38px] sm:min-h-[36px]">
              <span className="text-[11px] font-semibold text-text sm:truncate">Risk Hardening</span>
              <Toggle value={cfg.risk_hardening_enabled === true} onChange={(v) => setField('risk_hardening_enabled', v)} color="bg-red" />
            </div>
          )}
        </div>

        {cfg.auto_scale_min_notional === false && cfg.risk_hardening_enabled && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 items-end">
            {renderField('Max 1-Trade Risk %', 'max_single_trade_risk_pct', 'number', null, { min: 0.1, max: 100, step: 0.5 })}
          </div>
        )}

        {(cfg.anti_whipsaw_tf_delay_min > 0 || cfg.anti_whipsaw_sl_only || cfg.anti_whipsaw_allow_knife || cfg.allow_knife_when_gated) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-dim font-mono">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              {Number(cfg.anti_whipsaw_tf_delay_min) > 0 && <span>TF Delay: <strong className="text-text">{cfg.anti_whipsaw_tf_delay_min}m</strong></span>}
              {cfg.anti_whipsaw_sl_only && <span>Cooldown: <strong className="text-text">SL Only</strong></span>}
              {cfg.anti_whipsaw_allow_knife && <span className="text-amber font-semibold">Knife Re-entry Bypass</span>}
              {cfg.allow_knife_when_gated && <span className="text-amber font-semibold">1 Knife When Gated</span>}
            </div>
            <SectionJumpButton label="Gating" onClick={() => onOpenFullSection('strategy', 'strategy_whipsaw')} />
          </div>
        )}

        {(errors?.slippage_warning_threshold || errors?.max_fee_drag_pct || Number(cfg.total_sl_guard_usdt) > 0 || cfg.release_risk_on_est_pnl_be || (slType !== 'pct' && errors?.sl_distance_pct)) && (
          <div className="pt-2 border-t border-border/40 grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 items-end">
            {Number(cfg.total_sl_guard_usdt) > 0 &&
              renderField('Total SL Guard ($)', 'total_sl_guard_usdt', 'number', null, { min: 0, step: 10 })}
            {errors?.slippage_warning_threshold &&
              renderField('Slippage warning (%)', 'slippage_warning_threshold', 'number', null, { min: 0, max: 100, step: 0.1 })}
            {errors?.max_fee_drag_pct &&
              renderField('Max Fee Drag (% of 1R)', 'max_fee_drag_pct', 'number', null, { min: 0, max: 50, step: 0.5 })}
            {slType !== 'pct' && errors?.sl_distance_pct &&
              renderField('Distance %', 'sl_distance_pct', 'number', null, {
                min: CONFIG_LIMITS.SL_DISTANCE_MIN,
                max: CONFIG_LIMITS.SL_DISTANCE_MAX,
                step: 0.1,
              })}
            {cfg.release_risk_on_est_pnl_be && (
              <>
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-border/50 bg-surface/40 min-h-[36px]">
                  <span className="text-[11px] font-semibold text-text truncate">Est. P&amp;L Release</span>
                  <Toggle value={true} onChange={(v) => setField('release_risk_on_est_pnl_be', v)} />
                </div>
                {renderField('Release Mode', 'release_risk_est_pnl_mode', 'text', [
                  { value: 'usdt', label: 'USDT' },
                  { value: 'rr', label: 'R-Multiple' },
                ])}
                {cfg.release_risk_est_pnl_mode === 'rr'
                  ? renderField('Min Est. PnL (R)', 'release_risk_est_pnl_min_rr', 'number', null, { min: -1000, max: 1000, step: 0.1, inputMode: 'text', placeholder: '0' })
                  : renderField('Min Est. PnL ($)', 'release_risk_est_pnl_min_usdt', 'number', null, { min: -100000, max: 100000, step: 0.5, inputMode: 'text', placeholder: '0' })}
              </>
            )}
          </div>
        )}

        {/* Adaptive Risk Scaling (100% parity with all 6 modes in RiskTab.jsx) */}
        {activeRiskMode !== 'fixed' && (
          <div className="pt-2 border-t border-border/40 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-bold text-text">Adaptive Risk: {riskModeShortLabel}</span>
                <button
                  type="button"
                  onClick={() => onOpenFullSection('risk', 'risk_martingale')}
                  className="text-[11px] font-semibold text-accent hover:underline cursor-pointer shrink-0"
                >
                  Change Mode →
                </button>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[10px] font-semibold text-dim">Active</span>
                <Toggle
                  value={true}
                  onChange={(v) => {
                    if (!v) {
                      setField('risk_scaling_mode', 'fixed');
                      setField('martingale_enabled', false);
                    }
                  }}
                />
              </div>
            </div>

            {activeRiskMode === 'auto_edge' && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
                {renderField('Window Trades', 'regime_window_trades', 'number', null, { min: 5, max: 100 })}
                {renderField('Win Mult ×', 'anti_martingale_multiplier', 'number', null, { min: 1.05, max: 3.0, step: 0.05 })}
                {renderField('Kelly Cap f*', 'kelly_fraction', 'number', null, { min: 0.05, max: 1.0, step: 0.05 })}
                {renderField('Max Risk Cap %', 'anti_martingale_max_risk_pct', 'number', null, { min: 0.1, max: 20, step: 0.2 })}
              </div>
            )}

            {activeRiskMode === 'martingale' && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
                {renderField('Martingale ×', 'martingale_multiplier', 'number', null, { min: 1, max: 10, step: 0.1 })}
                {renderField('Max Steps', 'martingale_max_steps', 'number', null, { min: 1, max: 20 })}
                {renderField('Hard Reset %', 'martingale_reset_threshold_pct', 'number', null, { min: 0.1, max: 100, step: 0.1 })}
              </div>
            )}

            {activeRiskMode === 'anti_martingale' && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
                {renderField('Win Mult ×', 'anti_martingale_multiplier', 'number', null, { min: 1.05, max: 5, step: 0.05 })}
                {renderField('Max Win Steps', 'anti_martingale_max_steps', 'number', null, { min: 1, max: 10 })}
                {renderField('Max Risk Cap %', 'anti_martingale_max_risk_pct', 'number', null, { min: 0.2, max: 25, step: 0.25 })}
              </div>
            )}

            {activeRiskMode === 'cold_throttle' && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
                {renderField('Cut Factor ×', 'cold_throttle_step_factor', 'number', null, { min: 0.2, max: 0.95, step: 0.05 })}
                {renderField('Min Floor ×', 'cold_throttle_min_multiplier', 'number', null, { min: 0.1, max: 1.0, step: 0.05 })}
                {renderField('Recovery Wins', 'cold_throttle_recovery_wins', 'number', null, { min: 1, max: 10 })}
              </div>
            )}

            {activeRiskMode === 'regime_scaler' && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
                {renderField('Window Trades', 'regime_window_trades', 'number', null, { min: 5, max: 100 })}
                {renderField('Boost PF ≥', 'regime_pf_boost_threshold', 'number', null, { min: 1.0, max: 5.0, step: 0.1 })}
                {renderField('Boost Mult ×', 'regime_boost_multiplier', 'number', null, { min: 1.0, max: 3.0, step: 0.05 })}
                {renderField('Cut Mult ×', 'regime_throttle_multiplier', 'number', null, { min: 0.1, max: 1.0, step: 0.05 })}
              </div>
            )}

            {activeRiskMode === 'fractional_kelly' && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
                {renderField('Kelly Fraction', 'kelly_fraction', 'number', null, { min: 0.05, max: 1.0, step: 0.05 })}
                {renderField('Rolling Trades', 'kelly_window_trades', 'number', null, { min: 10, max: 200 })}
                {renderField('Min Floor %', 'kelly_min_risk_pct', 'number', null, { min: 0.05, max: 20, step: 0.05 })}
                {renderField('Max Cap %', 'kelly_max_risk_pct', 'number', null, { min: 0.1, max: 50, step: 0.1 })}
              </div>
            )}
          </div>
        )}

        {cfg.auto_adjust_max_trades_enabled && (
          <div className="pt-2 border-t border-border/40 grid grid-cols-3 gap-3">
            {renderField('Zero-Risk Min', 'auto_adjust_max_trades_min', 'number', null, { min: 1, max: 20 })}
            {renderField('Zero-Risk Max', 'auto_adjust_max_trades_max', 'number', null, { min: 1, max: 50 })}
            {renderField('Step Size', 'auto_adjust_max_trades_step', 'number', null, { min: 1, max: 5 })}
          </div>
        )}

        {(cfg.frequency_shaping_enabled || Number(cfg.max_trades_per_period) > 0 || Number(cfg.max_trades_24h) > 0) && (
          <div className="pt-2 border-t border-border/40 grid grid-cols-2 sm:grid-cols-4 gap-3">
            {renderField('Period Limit', 'max_trades_per_period', 'number', null, { min: 0 })}
            {renderField('Period (min)', 'trades_period_min', 'number', null, { min: 1 })}
            {renderField('Max 24h', 'max_trades_24h', 'number', null, { min: 0 })}
            {cfg.frequency_shaping_enabled && renderField('Min Interval (m)', 'min_trade_interval_min', 'number', null, { min: 0 })}
          </div>
        )}

        {cfg.risk_use_tod_stats && (
          <div className="pt-2 border-t border-border/40 grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3 items-end">
            {renderField('Min TOD Winrate %', 'tod_min_winrate', 'number', null, { min: 0, max: 100 })}
            <div className="flex items-center justify-between gap-2 px-3 sm:px-2.5 py-2 sm:py-1.5 rounded-lg border border-border/50 bg-surface/40 min-h-[38px] sm:min-h-[36px]">
              <span className="text-[11px] font-semibold text-text">Time-of-Day Guard</span>
              <Toggle value={true} onChange={(v) => setField('risk_use_tod_stats', v)} />
            </div>
          </div>
        )}

        {(hasKnifeSignal || cfg.allow_knife_when_gated) && cfg.knife_trailing_enabled !== false && (
          <div className="pt-2 border-t border-border/40 grid grid-cols-3 gap-3">
            {renderField('Knife Trail %', 'knife_trailing_distance_pct', 'number', null, { min: 0.1, max: 10, step: 0.1 })}
            {renderField('Knife BE (R)', 'knife_auto_ratchet_be_rr', 'number', null, { min: 0.1, max: 10, step: 0.1 })}
            {renderField('Knife Lock (R)', 'knife_auto_ratchet_lock_rr', 'number', null, { min: 0.1, max: 10, step: 0.1 })}
          </div>
        )}

        {tradingWindows.length > 0 && (
          <div className="pt-2 border-t border-border/40 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-dim min-w-0">
              <Clock size={13} className="shrink-0" />
              <span className="font-mono tabular-nums truncate">
                UTC Windows: {tradingWindows.map((w) => `${w?.start || '--'}-${w?.end || '--'}`).join(' · ')}
              </span>
            </div>
            <SectionJumpButton label="Windows" onClick={() => onOpenFullSection('risk', 'risk_temporal')} />
          </div>
        )}
      </SummaryCollapsibleSection>
      ),
      }}
      />

      {/* 6. Quiet Discoverability Bar for Inactive Optional Features */}
      {dormantModules.length > 0 && (
        <div className="px-3 py-2.5 rounded-xl border border-dashed border-border/60 bg-background/25 flex flex-wrap items-center justify-between gap-2 text-[11px] text-dim">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <span className="font-semibold text-text/70">Inactive options:</span>
            {dormantModules.map((mod, idx) => (
              <React.Fragment key={mod.label}>
                {idx > 0 && <span aria-hidden="true">·</span>}
                <button
                  type="button"
                  onClick={() => onOpenFullSection(mod.tab, mod.section)}
                  className="hover:text-accent hover:underline transition-colors cursor-pointer"
                >
                  {mod.label}
                </button>
              </React.Fragment>
            ))}
          </div>
          <Briefcase size={12} className="text-dim/60 shrink-0 hidden sm:block" aria-hidden="true" />
        </div>
      )}
    </div>
  );
});
ActiveSummaryPanel.displayName = 'ActiveSummaryPanel';
