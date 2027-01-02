import { resolveStrategyConfig } from '../utils/strategyConfig.js';
import { formatStrategyDetailDiagnostic, strategyDiagnosticFilename } from '../utils/strategyDetailExport.js';
import { copyTextToClipboard, downloadTextFile } from '../utils/backtestAnalysisExport.js';
import React, { useMemo, useState, useEffect, useCallback, useRef, Suspense } from 'react'
import { shallow } from 'zustand/shallow'
import { pnlClass, fmtUSD } from '../lib/theme'
import { dualEngineEnabled } from '../utils/engineMode.js'
import { useTradingStore, getEngineSnapshotData } from '../store/trading'
import { getViewReductionPct } from '../utils/viewMode.js'
import { getMarketRegimeInfo } from '../utils/marketRegime'
import {
  SIGNAL_LABELS,
  formatSignalLabel,
  formatSignalValue,
  getStrategyRulesDiagnostics,
  buildStrategyNarrative,
  formatDiagnosticDetailEntry,
  formatDecisionLogsForCopy,
  isStage3BlockActive,
} from '../utils/strategyDiagnostics'
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from '../utils/strategySummary.js'
import { isGatingState, formatGateBadgeLabel } from '../utils/gating.js'
import { compareCandidatesByRank, formatCandidateRankMeta, buildNearestCandidatesIndex } from '../utils/candidateRankFormat'
import {
  evaluateStrategyAntiWhipsawLocks,
  evaluateCounterpartModeAntiWhipsaw,
  resolveTradingMode,
} from '../utils/antiWhipsaw.js'
import {
  StatCard, SectionLabel, StatusBadge,
  CopyButton, cn, ViewHeader, Tooltip, BrandedSelect
} from '../components/ui/primitives'
import { CandidateConditionsGauge } from '../components/ui/CandidateConditionsGauge'
import { SmoothCollapse, SmoothHeightContainer, SmoothSwap, MotionSegmentedPill, FocusCueBar } from '../components/ui/SmoothMotion'
import { ChartPanelSkeleton, CalendarGridSkeleton, ModalDrawerSkeleton, SkeletonBlock } from '../components/ui/Skeletons'
import { calculateOpportunityProximity } from '../lib/formatters'
import { calculatePerformanceMetrics, fmtR } from '../lib/analytics'
import { ScannerPreview } from '../components/ScannerPreview'
import { shouldIgnoreTapClick } from '../utils/tapGuard.js'
import {
  Activity, BarChart3, Zap, Pause, Play, Edit3, Loader2, Calendar as CalendarIcon,
  ChevronDown, Turtle, Flame, RefreshCw, Clock, Radio, Search,
  Copy, Download, Check, FileText, X, ShieldCheck, AlertTriangle, CheckCircle2, Ban,
  Pin, RotateCw, SkipForward, SlidersHorizontal, RotateCcw, CandlestickChart, GitCompareArrows, FlaskConical
} from 'lucide-react'
import { useResourceFocus } from '../hooks/useResourceFocus'
import { usePersistedFilter } from '../hooks/usePersistedFilter'
import { useNow } from '../hooks/useNow'
import { usePromotionEvents } from '../hooks/usePromotionEvents'
import { sessionAPI } from '../api/client'
import { TradeSelectivityCard } from '../components/TradeSelectivityCard'
import { buildStrategyConfigPatch } from '../utils/tradeSelectivity'
import { InlineSearchBar, InlineSearchTrigger } from '../components/InlineExpandableSearch'
import { lazyWithRetry } from '../lib/lazy'

const LazyStrategyPerformanceOverlayChart = lazyWithRetry(() => import('../components/Analytics').then(m => ({ default: m.StrategyPerformanceOverlayChart })))
const LazyStrategyCalendarPnL = lazyWithRetry(() => import('../components/Analytics').then(m => ({ default: m.StrategyCalendarPnL })))
const LazyTradeCandlestickChart = lazyWithRetry(() => import('../components/TradeCandlestickChart'))
const LazyMacdDivConvRankPanel = lazyWithRetry(() => import('../components/MacdDivConvRankPanel'))
const LazyTradeActivityConfigChart = lazyWithRetry(() => import('../components/TradeActivityConfigChart').then(m => ({ default: m.TradeActivityConfigChart })))
const LazyActiveTradeCard = lazyWithRetry(() => import('../components/ActiveTradeCard').then(m => ({ default: m.ActiveTradeCard })))
const preloadActiveTradeCard = () => {
  import('../components/ActiveTradeCard').catch(() => {});
};

import { TradeDetailDrawerHost } from '../components/TradeDetailDrawerHost'

const TradeDetailModal = lazyWithRetry(() => import('../components/TradeDetailModal').then(m => ({ default: m.TradeDetailModal })))
const preloadTradeDetailModal = () => {
  import('../components/TradeDetailModal').catch(() => {});
};

const VerdictTag = React.memo(({ status, customLabel }) => {
  const map = {
    allowed: { label: customLabel || 'ALLOWED', cls: 'text-green font-semibold' },
    firing: { label: customLabel || 'FIRED', cls: 'text-green font-semibold' },
    rejected: { label: customLabel || 'REJECTED', cls: 'text-red font-semibold' },
    clamped: { label: customLabel || 'CLAMPED', cls: 'text-amber font-semibold' },
    warning: { label: customLabel || 'WARNING', cls: 'text-amber font-semibold' },
    warming: { label: customLabel || 'WARMING', cls: 'text-amber font-semibold' },
    waiting: { label: customLabel || 'WAITING', cls: 'text-dim font-medium' },
    configured: { label: customLabel || 'ARMED', cls: 'text-dim font-medium' },
    neutral: { label: customLabel || 'INFO', cls: 'text-dim font-medium' },
  };
  const item = map[status] || map.neutral;
  return (
    <span className={cn("text-[11px] font-mono uppercase tracking-wide whitespace-nowrap inline-flex items-center gap-1", item.cls)}>
      {(status === 'allowed' || status === 'firing') && <CheckCircle2 size={11} className="shrink-0" />}
      {status === 'rejected' && <Ban size={11} className="shrink-0" />}
      {(status === 'clamped' || status === 'warning' || status === 'warming') && <AlertTriangle size={11} className="shrink-0" />}
      <span>{item.label}</span>
    </span>
  );
});
VerdictTag.displayName = 'VerdictTag';

const ROTATION_INTERVAL_SEC = 15;

const LiveStreamAge = React.memo(({ lastUpdateTs, compact = false }) => {
  const now = useNow();
  const ts = Number(lastUpdateTs) || 0;
  const effectiveNow = ts > 0 ? Math.max(now, ts) : now;
  const ageSec = ts > 0 ? Math.max(0, Math.floor((effectiveNow - ts) / 1000)) : 0;
  const fresh = ageSec < 10;
  const label = ageSec < 10
    ? (compact ? 'OK' : 'Synced')
    : ageSec < 60
      ? (compact ? `${ageSec}s` : `Sync ${ageSec}s`)
      : `${Math.floor(ageSec / 60)}m ago`;
  return (
    <span className="inline-flex items-center gap-1 text-dim shrink-0 whitespace-nowrap">
      <Radio size={10} className={cn('shrink-0 transition-colors duration-300', fresh ? 'text-green/80' : 'text-amber')} />
      <span className={cn('tabular-nums inline-block whitespace-nowrap text-left', compact ? 'min-w-[3.5ch]' : 'min-w-[8.5ch]')}>
        {label}
      </span>
    </span>
  );
});
LiveStreamAge.displayName = 'LiveStreamAge';

/**
 * Isolated rotation countdown & switch-reason bar rendered inside the sticky
 * Condition Widget header. Uses useNow() so ticking every second never triggers
 * parent StrategyDetailView or SVG gauge re-renders.
 */
const RotationStatusControl = React.memo(({
  mode = 'auto',
  nextSwitchAt = 0,
  currentReason = '',
  pendingNext = null,
  poolSize = 0,
  currentIndex = 0,
  isSnapshot = false,
  onSetMode,
  onCycleNext,
}) => {
  const now = useNow();
  const remSec = nextSwitchAt > 0
    ? Math.max(0, Math.ceil((nextSwitchAt - now) / 1000))
    : ROTATION_INTERVAL_SEC;

  if (isSnapshot) {
    return (
      <div
        data-testid="rotation-status-bar"
        className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-border/25 text-[10px] font-mono text-dim"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Pin size={10} className="text-accent shrink-0" />
          <span className="text-accent font-semibold">Snapshot Locked</span>
          <span className="truncate text-dim">· Frozen entry/exit state (auto-rotation paused)</span>
        </div>
        <button
          type="button"
          onClick={() => onSetMode?.('auto')}
          className="px-1.5 py-0.5 rounded border border-border/50 bg-background/50 hover:border-accent/50 hover:text-accent text-[9.5px] font-semibold transition-colors cursor-pointer shrink-0"
        >
          Back to Live Auto
        </button>
      </div>
    );
  }

  if (poolSize === 0) return null;

  const countdownLabel = `${String(remSec).padStart(2, '0')}s`;
  let explanation = currentReason || 'Following top proximity';
  if (mode === 'pinned') {
    explanation = currentReason ? currentReason.replace(/\s*·\s*Auto-rotation paused/i, '') : 'Pinned manually';
  } else if (mode === 'cycle') {
    if (poolSize > 1 && pendingNext?.symbol) {
      explanation = `${currentIndex + 1}/${poolSize} · Next ${pendingNext.symbol.replace('USDT', '')}`;
    } else {
      explanation = '1 candidate';
    }
  } else if (pendingNext?.willSwitch && pendingNext?.symbol) {
    explanation = `Next ${pendingNext.symbol.replace('USDT', '')} (${pendingNext.reason})`;
  } else if (poolSize > 1) {
    explanation = currentReason || 'Following #1';
  } else {
    explanation = currentReason || 'Holding';
  }

  return (
    <div
      data-testid="rotation-status-bar"
      data-micro="50"
      className="flex items-center justify-between gap-2 flex-nowrap pt-1 border-t border-border/25 text-[10px] font-mono min-w-0"
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
        {mode === 'pinned' ? (
          <Pin size={10} className="text-amber shrink-0" />
        ) : (
          <RotateCw size={10} className={cn('shrink-0', mode === 'cycle' ? 'text-accent' : 'text-green')} />
        )}
        {mode !== 'pinned' && poolSize > 0 && (
          <span
            className="text-text font-bold tabular-nums whitespace-nowrap min-w-[3.5ch] shrink-0"
            title={`Evaluates rotation every ${ROTATION_INTERVAL_SEC}s so inspected gauges never jump mid-read`}
          >
            {countdownLabel}
          </span>
        )}
        <span data-micro="25" className={cn('truncate min-w-0', mode === 'pinned' ? 'text-amber/90 font-medium' : 'text-dim')} title={explanation}>
          {explanation}
        </span>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <div
          role="group"
          aria-label="Candidate rotation mode"
          className="inline-flex items-center p-0.5 rounded-md bg-background/60 border border-border/40"
        >
          {[
            { id: 'auto', label: 'Auto', title: `Auto-follow top #1 proximity (re-checks every ${ROTATION_INTERVAL_SEC}s)` },
            { id: 'cycle', label: 'Cycle', title: `Rotate through all live candidates every ${ROTATION_INTERVAL_SEC}s` },
            { id: 'pinned', label: 'Pin', title: 'Lock current symbol and pause automatic rotation' },
          ].map(opt => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={mode === opt.id}
              title={opt.title}
              onClick={() => onSetMode?.(opt.id)}
              className={cn(
                'px-1.5 py-0.5 rounded text-[9.5px] font-semibold transition-colors cursor-pointer',
                mode === opt.id
                  ? 'bg-surface text-text border border-border/60 shadow-xs'
                  : 'text-dim hover:text-text border border-transparent'
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
        {poolSize > 1 && (
          <button
            type="button"
            onClick={() => onCycleNext?.()}
            title="Inspect next live candidate now"
            aria-label="Inspect next live candidate"
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border border-border/50 bg-background/50 hover:border-accent/50 hover:text-accent text-dim text-[9.5px] font-semibold transition-colors cursor-pointer"
          >
            <SkipForward size={10} />
            <span data-micro="25" className="hidden sm:inline">Next</span>
          </button>
        )}
      </div>
    </div>
  );
});
RotationStatusControl.displayName = 'RotationStatusControl';

const formatRelativeAge = (ts, refNow) => {
  if (!ts) return 'just now';
  const ms = typeof ts === 'number' ? ts : new Date(ts).getTime();
  if (isNaN(ms) || ms <= 0) return 'just now';
  const diffSec = Math.max(0, Math.floor((Math.max(refNow, ms) - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
};

const LiveRelativeTime = React.memo(({ ts, nowMs }) => {
  const now = useNow();
  return <span className="tabular-nums whitespace-nowrap inline-block min-w-[7ch] text-right">{formatRelativeAge(ts, nowMs || now)}</span>;
});
LiveRelativeTime.displayName = 'LiveRelativeTime';

const CompactKpiCell = React.memo(({
  label,
  topMeta,
  value,
  valueClass,
  rightMeta,
  rightMetaClass,
  valueLoading = false,
  hasRightMobileBorder = false,
  tooltipText,
}) => (
  <Tooltip content={tooltipText}>
    <div className={cn(
      "px-2.5 py-1.5 sm:px-3 sm:py-2 flex flex-col gap-0.5 min-w-0 cursor-help",
      hasRightMobileBorder && "border-r border-border/25 lg:border-r-0"
    )}>
      <div className="flex items-center justify-between gap-1 min-w-0">
        <span className="text-[9px] font-bold uppercase tracking-wider text-dim truncate">{label}</span>
        {valueLoading ? (
          <SkeletonBlock className="h-2.5 w-10 rounded opacity-60 shrink-0" />
        ) : (
          <span data-micro="50" className="text-[9.5px] font-mono tabular-nums text-dim truncate">{topMeta}</span>
        )}
      </div>
      <div className="flex items-baseline justify-between gap-1.5 min-w-0 font-mono tabular-nums">
        {valueLoading ? (
          <SkeletonBlock className="h-4 w-16 rounded" />
        ) : (
          <span className={cn("text-sm sm:text-[15px] font-bold tracking-tight truncate", valueClass)}>
            {value}
          </span>
        )}
        {!valueLoading && rightMeta && (
          <span data-micro="25" className={cn("text-[9.5px] text-dim truncate", rightMetaClass)}>
            {rightMeta}
          </span>
        )}
      </div>
    </div>
  </Tooltip>
));
CompactKpiCell.displayName = 'CompactKpiCell';

const entrySnapshotOpportunity = (trade, opts = {}) => {
  if (!trade || !trade.symbol) return null;
  const snapshot = trade.entry_signal_snapshot || null;
  const rawSignalResult = snapshot?.signalResult || null;
  const rawSignalsMap = rawSignalResult?.signals || rawSignalResult?.details || {};
  const hasFullSignalResult = Boolean(rawSignalResult && (
    Object.keys(rawSignalsMap).length > 0 ||
    (Array.isArray(rawSignalResult.firedSignals) && rawSignalResult.firedSignals.length > 0)
  ));
  const entryPrice = Number(trade.entry_price || snapshot?.candidate_price || 0);
  if (!hasFullSignalResult && entryPrice <= 0 && trade.status !== 'OPEN') return null;

  const initialSl = Number(trade.initial_sl || trade.sl_price || 0);
  const computedSlDistPct = entryPrice > 0 && initialSl > 0
    ? (Math.abs(entryPrice - initialSl) / entryPrice) * 100
    : Number(snapshot?.sl_dist_pct || 0);
  const exitPrice = Number(trade.exit_price || trade.current_price || trade.mark_price || 0);
  const isLong = String(snapshot?.direction || trade.direction || 'LONG').toUpperCase() !== 'SHORT';
  const realizedOrLivePnlPct = Number.isFinite(Number(trade.pnl_pct))
    ? Number(trade.pnl_pct)
    : (entryPrice > 0 && exitPrice > 0
        ? ((isLong ? (exitPrice - entryPrice) : (entryPrice - exitPrice)) / entryPrice) * 100
        : 0);
  const exitRr = Number.isFinite(Number(trade.exit_rr))
    ? Number(trade.exit_rr)
    : Number(trade.rr || 0);

  return {
    symbol: trade.symbol,
    pct: Number(snapshot?.candidate_momentum || 0),
    momentum: Number(snapshot?.candidate_momentum || 0),
    price: Number(snapshot?.candidate_price || trade.entry_price || 0),
    close: Number(snapshot?.candidate_price || trade.entry_price || 0),
    dir: String(snapshot?.direction || trade.direction || 'LONG').toLowerCase(),
    direction: String(snapshot?.direction || trade.direction || 'LONG').toLowerCase(),
    score: Number(snapshot?.candidate_score || 0),
    signalResult: hasFullSignalResult
      ? { ...rawSignalResult, signals: rawSignalsMap, details: rawSignalsMap }
      : { allFired: true, firedSignals: [], signals: {}, details: {} },
    isMetadataOnlySnapshot: !hasFullSignalResult,
    isSnapshotLoading: Boolean(opts.isSnapshotLoading) && !hasFullSignalResult,
    entryReason: trade.entry_reason || snapshot?.entry_reason || '',
    breakout_rank: snapshot?.breakout_rank,
    capRespected: snapshot?.cap_respected,
    snapshotConfig: snapshot?.config,
    snapshotCapturedAt: snapshot?.captured_at_ms || trade.entry_ts || trade.created_at,
    sl_dist_pct: computedSlDistPct,
    isEntrySnapshot: true,
    snapshotTradeStatus: trade.status || 'OPEN',
    snapshotTradeId: trade.id,
    exitSnapshot: {
      tradeStatus: trade.status || 'CLOSED',
      entryPrice,
      exitPrice,
      initialSlPrice: initialSl,
      finalSlPrice: Number(trade.sl_price || initialSl || 0),
      tpPrice: Number(trade.tp_price || 0),
      slDistPct: computedSlDistPct,
      pnlUsdt: Number(trade.pnl || 0),
      pnlPct: realizedOrLivePnlPct,
      exitRr,
      maxRr: Number(trade.max_rr_achieved ?? trade.max_rr ?? exitRr),
      minRr: Number(trade.min_rr_achieved ?? 0),
      targetRr: Number(trade.tp_ratio || snapshot?.config?.tp_ratio || 2.0),
      exitReason: trade.exit_reason || trade.exit_signal_type || (trade.status === 'OPEN' ? 'ACTIVE_MONITORING' : 'CLOSED'),
      exitSignalType: trade.exit_signal_type || trade.exit_reason || '',
      exitSignalReason: trade.exit_signal_reason || '',
      exitSignalsStatus: trade.exit_signals_status || null,
      entryTs: trade.created_at || trade.entry_ts || snapshot?.captured_at_ms,
      exitTs: trade.exit_ts || trade.closed_at || null,
    },
  };
};

const StrategyDetailView = ({ s, onBack, onEdit, onEditMouseEnter, onPause, onOpenScanner }) => {
  const {
    config, scannerResults, variantScannerResults, analytics, wsStatus, isSyncing,
    isThrottled, isSyncingOnResume, isEngineSwitching, sessionActive, pausedStrategies, sessionPaused,
    activeTrades, tradeHistory, sessionTradeHistory, strategyId, logs, strategyGateStates, lastAuthoritativeUpdateTs,
    rawLastAuthoritativeUpdateTs, initialStatusLoaded, historyLoading,
    lastScanTs, gateState, gateReason, storeBalance, totalSessionPnl, lastKnownPnl, healthEnabled, viewMode
  } = useTradingStore(state => ({
    config: state.config,
    scannerResults: state.scannerResults,
    variantScannerResults: state.variantScannerResults,
    analytics: state.analytics,
    wsStatus: state.wsStatus,
    isSyncing: state.isSyncing,
    isThrottled: state.isThrottled,
    isSyncingOnResume: state.isSyncingOnResume,
    isEngineSwitching: state.isEngineSwitching,
    sessionActive: state.sessionActive,
    pausedStrategies: state.pausedStrategies || [],
    sessionPaused: state.sessionPaused,
    activeTrades: state.activeTrades,
    tradeHistory: state.tradeHistory,
    sessionTradeHistory: state.sessionTradeHistory,
    strategyId: state.strategyId,
    logs: state.logs || [],
    strategyGateStates: state.strategyGateStates || {},
    lastAuthoritativeUpdateTs: state.lastAuthoritativeUpdateTs || Date.now(),
    rawLastAuthoritativeUpdateTs: state.lastAuthoritativeUpdateTs || 0,
    initialStatusLoaded: state.initialStatusLoaded,
    historyLoading: state.historyLoading,
    lastScanTs: state.lastScanTs,
    gateState: state.gateState || 'ACTIVE',
    gateReason: state.gateReason || 'OK',
    storeBalance: state.balance,
    totalSessionPnl: state.totalPnl || 0,
    lastKnownPnl: state.lastKnownPnl,
    healthEnabled: state.healthEnabled,
    viewMode: state.viewMode || 'full',
  }), shallow)
  const reductionPct = getViewReductionPct(viewMode)
  const isStreamlinedOrCleaner = reductionPct >= 25
  const isBalancedOrCleaner = reductionPct >= 50
  const [selectedTradeId, setSelectedTradeId] = useState(null)
  const [selectedFocusSymbol, setSelectedFocusSymbol] = useState(null)
  const [rotationMode, setRotationMode] = useState('auto') // 'auto' | 'cycle' | 'pinned'
  const [autoHeldSymbol, setAutoHeldSymbol] = useState(null)
  const [rotationNextSwitchAt, setRotationNextSwitchAt] = useState(() => Date.now() + ROTATION_INTERVAL_SEC * 1000)
  const [lastRotationReason, setLastRotationReason] = useState('Top proximity #1')
  const [inspectScope, setInspectScope] = usePersistedFilter('strategy_inspect_scope', 'live', ['live', 'snapshots']) // 'live' | 'snapshots'
  const [snapshotStatusFilter, setSnapshotStatusFilter] = usePersistedFilter('strategy_snapshot_status_filter', 'all', ['all', 'open', 'closed']) // 'all' | 'open' | 'closed'
  const [showPnl, setShowPnl] = useState(true)
  const [showHitRate, setShowHitRate] = useState(true)
  const [showPf, setShowPf] = useState(false)
  const [showSharpe, setShowSharpe] = useState(false)
  const [showSortino, setShowSortino] = useState(false)
  const [showAvgR, setShowAvgR] = useState(false)
  const [showStreaks, setShowStreaks] = useState(false)
  const [showConfigMarkers, setShowConfigMarkers] = useState(true)
  const [showWhatIf, setShowWhatIf] = useState(false)
  const [isPausing, setIsPausing] = useState(false)
  const [isCalendarOpen, setIsCalendarOpen] = useState(false)
  const [isRiskLimitsOpen, setIsRiskLimitsOpen] = useState(false)
  const [isSelectivityOpen, setIsSelectivityOpen] = useState(false)
  const [isActivityChartOpen, setIsActivityChartOpen] = useState(false)
  const [isActivePositionsOpen, setIsActivePositionsOpen] = useState(false)
  const [isNarrativeDetailOpen, setIsNarrativeDetailOpen] = useState(false)
  const [isLifecycleExpanded, setIsLifecycleExpanded] = useState(false)
  const [syncingTfMap, setSyncingTfMap] = useState({})
  const [isBatchSyncing, setIsBatchSyncing] = useState(false)
  const [activeTab, setActiveTab] = useState('pipeline') // 'pipeline' | 'decisions' | 'performance'
  const [rulesMobileSection, setRulesMobileSection] = usePersistedFilter('strategy_rules_mobile_section', 'all', ['all', 'entry', 'exit', 'risk']) // 'all' | 'entry' | 'exit' | 'risk'
  const [showInspectChart, setShowInspectChart] = useState(false)
  const [showMacdRanks, setShowMacdRanks] = useState(false)
  const [selectedRankedPattern, setSelectedRankedPattern] = useState(null)
  const [showAllStaticSymbols, setShowAllStaticSymbols] = useState(false)
  const [showWarmupDebug, setShowWarmupDebug] = useState(null)
  const [showScannerPreview, setShowScannerPreview] = useState(false)
  const [showComplianceNotes, setShowComplianceNotes] = useState(false)
  const [expandedReasonIds, setExpandedReasonIds] = useState({})
  const [visibleReasonsLimit, setVisibleReasonsLimit] = useState(25)
  const [decisionLogNowMs, setDecisionLogNowMs] = useState(() => Date.now())
  const [fetchedTradesById, setFetchedTradesById] = useState({})
  const [loadingSnapshotTradeIds, setLoadingSnapshotTradeIds] = useState({})
  const fetchingSnapshotIdsRef = useRef(new Set())
  const inspectLiveRef = useRef(null)

  const scrollToInspectLive = useCallback(() => {
    const el = inspectLiveRef.current;
    if (!el || typeof el.scrollIntoView !== 'function') return;
    const prefersReduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    el.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'nearest' });
  }, [])

  useEffect(() => {
    if (isBalancedOrCleaner && activeTab !== 'decisions') return;
    if (typeof useTradingStore.getState().fetchLogs === 'function') {
      useTradingStore.getState().fetchLogs(200);
    }
  }, [s?.strategy_label, isBalancedOrCleaner, activeTab]);

  useEffect(() => {
    if (activeTab !== 'decisions') return undefined;
    setDecisionLogNowMs(Date.now());
    const timer = setInterval(() => setDecisionLogNowMs(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [activeTab]);
  const toggleReasonDetails = useCallback((id) => {
    setExpandedReasonIds(prev => ({ ...prev, [id]: !prev[id] }));
  }, []);

  // Journey Map & Faceted Decision Log State
  const [activeJourneyMilestone, setActiveJourneyMilestone] = useState(null)
  const [reasonsOutcome, setReasonsOutcome] = usePersistedFilter('strategy_decision_outcome', 'all', ['all', 'allowed', 'rejected', 'waiting']) // 'all' | 'allowed' | 'rejected' | 'waiting'
  const [reasonsStage, setReasonsStage] = usePersistedFilter('strategy_decision_stage', 'all', ['all', '1', '2', '3', '4', '5', '6']) // 'all' | '1'..'6'
  const [reasonsSymbol, setReasonsSymbol] = usePersistedFilter('strategy_decision_symbol', 'all')
  const [hideRoutineMisses, setHideRoutineMisses] = usePersistedFilter('strategy_decision_hide_misses', true)
  const [reasonsViewMode, setReasonsViewMode] = usePersistedFilter('strategy_decision_view_mode', 'timeline', ['timeline', 'story']) // 'timeline' | 'story'
  const [reasonsSearch, setReasonsSearch] = useState('')
  const [reasonsSearchOpen, setReasonsSearchOpen] = useState(false)
  const [copiedReasonId, setCopiedReasonId] = useState(null)
  const [copiedLogScope, setCopiedLogScope] = useState(null)
  const [decisionFiltersExpanded, setDecisionFiltersExpanded] = usePersistedFilter('strategy_decision_filters_expanded', false)
  const handleToggleDecisionFilters = useCallback(() => {
    setDecisionFiltersExpanded(prev => !prev);
  }, [setDecisionFiltersExpanded])

  const handleApplySelectivityPatch = useCallback((patch, scenario, targetStrategyLabel) => {
    const store = useTradingStore.getState();
    const { patchPayload, targetKind, targetLabel } = buildStrategyConfigPatch(
      store.config,
      targetStrategyLabel || s?.strategy_label,
      patch
    );
    store.updateConfig(patchPayload);
    const scopeNote =
      targetKind === 'variant'
        ? `Staged on "${targetLabel}" variant draft`
        : `Staged on "${targetLabel}" draft`;
    store.updateStats({
      alerts: [{
        id: Math.random().toString(36).substring(2, 9),
        level: 'success',
        title: `${scenario.label} Ready (${targetLabel})`,
        message: `${scopeNote}: ${scenario.patchSummary}. Review and save in Config when ready.`
      }]
    });
  }, [s?.strategy_label]);

  // BOLT OPTIMIZATION: Resolve variant-specific configuration if viewing a strategy variant
  const strategyConfig = useMemo(() => {
    if (!config) return {};
    if (!s || !s.strategy_label || s.strategy_label === config.strategy_label) return config;
    const variant = config.strategy_variants?.find(v => v.strategy_label === s.strategy_label);
    if (!variant) return config;

    const baseSymbols = Array.isArray(config.symbols) ? config.symbols : [];
    const hasVariantSymbols = Array.isArray(variant.symbols);
    const hasVariantScannerOverride =
      variant.watchlist_size !== undefined ||
      variant.watchlist_offset !== undefined ||
      variant.discovery_mode !== undefined ||
      variant.scan_interval !== undefined ||
      variant.global_scanner_enabled !== undefined ||
      variant.smart_watchlist_enabled !== undefined ||
      variant.smart_watchlist_sensitivity !== undefined;

    const variantSymbols = hasVariantSymbols
      ? variant.symbols
      : (hasVariantScannerOverride ? [] : baseSymbols);

    return {
      ...resolveStrategyConfig(config, variant),
      symbols: variantSymbols
    };
  }, [config, s?.strategy_label]);

  const isVariant = useMemo(() => {
    if (!config || !s?.strategy_label) return false;
    return config.strategy_label !== s.strategy_label;
  }, [config, s?.strategy_label]);

  const stratName = s?.strategy_label || 'Momentum Strategy';
  const stratGate = strategyGateStates[stratName] || {};
  const effectiveGate = stratGate.gateState || (isVariant ? 'ACTIVE' : gateState);
  const effectiveReason = stratGate.gateReason || (isVariant ? (stratGate.gateState ? stratGate.gateState : 'OK') : gateReason);
  const isStrategyGated = isGatingState(effectiveGate);

  // Resolve variant-aware timeframe and scanner opportunities list
  const strategyScannerResults = useMemo(() => {
    if (!s || !s.strategy_label) return [];
    if (variantScannerResults && variantScannerResults[s.strategy_label]) {
      return variantScannerResults[s.strategy_label];
    }
    if (isVariant) {
      return [];
    }
    return scannerResults || [];
  }, [variantScannerResults, scannerResults, s?.strategy_label, isVariant]);

  const isResuming = isThrottled || wsStatus !== 'live' || isSyncingOnResume
  const showResumingFeedback = sessionActive && isResuming

  // Lifecycle-scoped subscription contract
  useResourceFocus('strategy', s.strategy_label);

  const startingBal = useMemo(() => {
    const mode = strategyConfig?.trading_mode || (strategyConfig?.paper_mode ? 'paper' : 'live');
    return mode === 'paper'
      ? (strategyConfig?.paper_starting_balance || 10000)
      : (mode === 'testnet'
          ? (strategyConfig?.testnet_starting_balance && strategyConfig.testnet_starting_balance !== 10000
              ? strategyConfig.testnet_starting_balance
              : (storeBalance ? Math.max(1, storeBalance - totalSessionPnl) : 10000))
          : (strategyConfig?.live_starting_balance && strategyConfig.live_starting_balance !== 10000
              ? strategyConfig.live_starting_balance
              : (storeBalance ? Math.max(1, storeBalance - totalSessionPnl) : 10000)));
  }, [strategyConfig, storeBalance, totalSessionPnl]);

  const strategyTrades = useMemo(() => {
    const trades = Array.isArray(tradeHistory) ? tradeHistory : [];
    return trades.filter(t => (t.strategy_label || 'Momentum Strategy') === s.strategy_label);
  }, [tradeHistory, s.strategy_label]);

  const activeTradingMode = useMemo(
    () => resolveTradingMode(strategyConfig) || resolveTradingMode(config) || 'paper',
    [strategyConfig, config]
  );

  const { promotionEvents: strategyPromotionEvents } = usePromotionEvents({
    mode: activeTradingMode,
    enabled: activeTab === 'performance',
  });

  const strategyConfigOverlayMarkers = useMemo(() => {
    if (!Array.isArray(strategyPromotionEvents) || !s?.strategy_label) return [];
    const targetLabel = String(s.strategy_label).trim();
    const out = [];
    for (let i = 0; i < strategyPromotionEvents.length; i++) {
      const ev = strategyPromotionEvents[i];
      if (!ev || ev.action !== 'config_change') continue;
      const evLabel = String(ev.strategy_label || ev.strategyLabel || 'Momentum Strategy').trim();
      if (evLabel !== targetLabel) continue;
      const evMode = typeof ev.mode === 'string' ? ev.mode.toLowerCase() : null;
      if (evMode && activeTradingMode && evMode !== activeTradingMode) continue;
      const ts = Number(ev.timestamp ?? (ev.created_at ? Date.parse(ev.created_at) : NaN));
      if (!Number.isFinite(ts) || ts <= 0) continue;
      const changes = Array.isArray(ev.changes) ? ev.changes : [];
      out.push({
        ts,
        label: ev.summary || `${changes.length || 1} Config Update`,
        diffs:
          changes.length > 0
            ? changes.map((c) => `${c.label || c.field}: ${c.before} → ${c.after}`)
            : [ev.summary || 'Parameters updated'],
        rawChanges: changes,
      });
    }
    return out;
  }, [strategyPromotionEvents, s?.strategy_label, activeTradingMode]);

  // Live Anti-Whipsaw evaluates strictly against closed trades from the active session & trading mode
  const sessionClosedTrades = useMemo(() => {
    const raw = (Array.isArray(sessionTradeHistory) && sessionTradeHistory.length > 0)
      ? sessionTradeHistory
      : (strategyId
          ? (Array.isArray(tradeHistory) ? tradeHistory : []).filter(t => (t?.sessionId || t?.session_id) === strategyId)
          : (Array.isArray(tradeHistory) ? tradeHistory : []));
    return raw.filter((t) => {
      const tradeMode = resolveTradingMode(t);
      return !tradeMode || tradeMode === activeTradingMode;
    });
  }, [sessionTradeHistory, tradeHistory, strategyId, activeTradingMode]);

  // Per-strategy performance metrics calculation
  const stratPerformance = useMemo(() => {
    const metrics = calculatePerformanceMetrics(strategyTrades, startingBal);
    const total = strategyTrades.length;

    const rawHitRate = total > 0 ? (metrics.wins / total) * 100 : 0;
    const hitRate = Math.min(100, Math.max(0, rawHitRate));
    const overallWr = typeof analytics?.overallWinRate === 'number' ? analytics.overallWinRate : 50;
    const hitRateRatio = overallWr > 0 ? hitRate / overallWr : 1.0;

    const tpMode = strategyConfig.tp_mode || 'fixed';
    const liveSeq = Array.isArray(strategyConfig.live_rr_sequence)
      ? strategyConfig.live_rr_sequence.map(Number).filter(n => Number.isFinite(n) && n > 0)
      : [];
    const targetRr = (tpMode === 'exp_rr_seq' || tpMode === 'exp_rr_seq_switch')
      ? (strategyConfig.exit_rr_target || strategyConfig.min_rr || liveSeq[1] || liveSeq[0] || 2.0)
      : (strategyConfig.exit_rr_target || strategyConfig.min_rr || strategyConfig.tp_ratio || 1.5);
    const breakevenWr = Math.round((1 / (1 + targetRr)) * 100);
    const recommendedWr = Math.min(85, Math.round(breakevenWr * 1.3));

    return {
      total,
      wins: Number(metrics.wins) || 0,
      losses: Math.max(0, total - (Number(metrics.wins) || 0)),
      sumPnl: Number(metrics.totalPnl) || 0,
      hitRate: Number.isFinite(hitRate) ? hitRate : 0,
      hitRateRatio: Number.isFinite(hitRateRatio) ? hitRateRatio : 1.0,
      profitFactor: Number(metrics.profitFactor) || 0,
      grossProfit: Number(metrics.grossProfit) || 0,
      grossLoss: Number(metrics.grossLoss) || 0,
      maxWinStreak: Number(metrics.maxWinStreak) || 0,
      maxLossStreak: Number(metrics.maxLossStreak) || 0,
      avgDurationMs: Number(metrics.avgDuration) || 0,
      sharpe: Number(metrics.sharpe) || 0,
      sortino: Number(metrics.sortino) || 0,
      avgR: metrics.rCount > 0 ? Number(metrics.avgR) : null,
      totalR: metrics.rCount > 0 ? Number(metrics.totalR) : null,
      avgWinR: metrics.avgWinR ?? null,
      avgLossR: metrics.avgLossR ?? null,
      rCount: Number(metrics.rCount) || 0,
      targetRr: Number(targetRr) || 1.5,
      breakevenWr: Number(breakevenWr) || 40,
      recommendedWr: Number(recommendedWr) || 52
    };
  }, [strategyTrades, analytics, strategyConfig, startingBal]);

  const hitRateRatioText = stratPerformance.hitRateRatio >= 1.15
    ? `${stratPerformance.hitRateRatio.toFixed(2)}x (Expanding)`
    : stratPerformance.hitRateRatio <= 0.85
    ? `${stratPerformance.hitRateRatio.toFixed(2)}x (Contracting)`
    : `${stratPerformance.hitRateRatio.toFixed(2)}x (Stable)`;

  const strategyActiveTrades = useMemo(() => {
    if (!activeTrades || !s?.strategy_label) return [];
    return activeTrades.filter(t => t.strategy_label === s.strategy_label);
  }, [activeTrades, s?.strategy_label]);

  const otherStrategyActiveTradeBySymbol = useMemo(() => {
    const map = new Map();
    if (!Array.isArray(activeTrades)) return map;
    for (const t of activeTrades) {
      if (!t?.symbol) continue;
      if (s?.strategy_label && t.strategy_label === s.strategy_label) continue;
      if (!map.has(t.symbol)) map.set(t.symbol, t);
    }
    return map;
  }, [activeTrades, s?.strategy_label]);

  const activeTradeCount = strategyActiveTrades.length;

  useEffect(() => {
    if (activeTradeCount === 0) {
      setIsActivePositionsOpen(false);
    }
  }, [activeTradeCount]);

  useEffect(() => {
    setIsActivePositionsOpen(false);
  }, [s?.strategy_label]);

  const activePositionsSummary = useMemo(() => {
    let totalPnl = 0;
    let totalR = 0;
    let rCount = 0;
    let longCount = 0;
    let shortCount = 0;
    let hasBlockedAlert = false;
    let hasExitFiring = false;
    const items = [];

    for (let i = 0; i < strategyActiveTrades.length; i++) {
      const t = strategyActiveTrades[i];
      if (!t) continue;
      const isLong = String(t.direction || 'LONG').toUpperCase() !== 'SHORT';
      if (isLong) longCount++;
      else shortCount++;

      const pnl = Number(t.pnl || 0);
      totalPnl += Number.isFinite(pnl) ? pnl : 0;

      const entry = Number(t.entry_price || 0);
      const mark = Number(t.current_price || t.mark_price || t.last_price || 0);
      const riskUsd = Number(t.initial_risk_usdt || t.risk_usdt || 0);
      const initSl = Number(t.initial_sl || t.current_sl || t.sl_price || 0);
      const slDist = Math.abs(entry - initSl);
      let tradeR = null;
      if (riskUsd > 0) {
        tradeR = pnl / riskUsd;
      } else if (entry > 0 && mark > 0 && slDist > 0) {
        tradeR = (isLong ? (mark - entry) : (entry - mark)) / slDist;
      }
      if (tradeR !== null && Number.isFinite(tradeR)) {
        totalR += tradeR;
        rCount++;
      }

      const pnlPct = entry > 0 && mark > 0
        ? (isLong ? ((mark - entry) / entry) * 100 : ((entry - mark) / entry) * 100)
        : null;

      const isBlocked = Boolean(
        t.close_blocked ||
        t.illiquid_blocked ||
        t.status === 'close_blocked' ||
        t.status === 'illiquid_blocked'
      );
      if (isBlocked) hasBlockedAlert = true;

      let isExitFiring = false;
      if (t.exit_signals_status && typeof t.exit_signals_status === 'object') {
        for (const sig of Object.values(t.exit_signals_status)) {
          if (sig && sig.fired && sig.active) {
            isExitFiring = true;
            hasExitFiring = true;
            break;
          }
        }
      }

      const sym = String(t.symbol || '');
      items.push({
        id: t.id || sym,
        symbol: sym,
        shortSymbol: sym.replace(/USDT$/i, ''),
        isLong,
        pnl: Number.isFinite(pnl) ? pnl : 0,
        pnlPct,
        isBlocked,
        isExitFiring,
      });
    }

    return {
      totalPnl,
      totalR: rCount > 0 ? totalR : null,
      longCount,
      shortCount,
      hasBlockedAlert,
      hasExitFiring,
      items,
    };
  }, [strategyActiveTrades]);

  const proximityLeaderboard = useMemo(() => {
    const list = strategyScannerResults || [];

    return list.map(opp => {
      const proximity = calculateOpportunityProximity(opp, strategyConfig);
      return {
        ...opp,
        proximity
      };
    })
    .sort((a, b) => compareCandidatesByRank(a, b, 'proximity'));
  }, [strategyScannerResults, strategyConfig]);

  // True entry-nearness index: puts genuinely approaching (non-late, non-blocked) candidates
  // at the front and maps each enabled entry condition widget (e.g. macd_impulse) to its closest candidate.
  const nearestCandidatesIndex = useMemo(() => {
    const activeSymSet = new Set(strategyActiveTrades.map(t => t.symbol).filter(Boolean));
    return buildNearestCandidatesIndex(proximityLeaderboard, strategyConfig, activeSymSet);
  }, [proximityLeaderboard, strategyConfig, strategyActiveTrades]);

  // Deterministic ordered pool of live candidates for transparent rotation (ordered by true entry nearness)
  const rotatableLivePool = useMemo(() => {
    const seen = new Set();
    const pool = [];
    const orderedSource = nearestCandidatesIndex.ordered.length > 0
      ? nearestCandidatesIndex.ordered
      : proximityLeaderboard;
    for (const opp of orderedSource) {
      if (opp?.symbol && !seen.has(opp.symbol)) {
        seen.add(opp.symbol);
        const rankMeta = formatCandidateRankMeta(opp);
        pool.push({
          symbol: opp.symbol,
          proximity: opp.proximity ?? 0,
          fired: Boolean(opp.signalResult?.allFired),
          inPos: strategyActiveTrades.some(t => t.symbol === opp.symbol),
          rankSummary: rankMeta.hasRankData ? rankMeta.summaryLine : '',
          compactRank: rankMeta.hasRankData ? rankMeta.compactLine : '',
          tierLabel: rankMeta.tierLabel,
        });
      }
    }
    for (const t of strategyActiveTrades) {
      if (t?.symbol && !seen.has(t.symbol)) {
        seen.add(t.symbol);
        pool.push({
          symbol: t.symbol,
          proximity: 100,
          fired: true,
          inPos: true,
          rankSummary: '',
          compactRank: '',
          tierLabel: '',
        });
      }
    }
    return pool;
  }, [nearestCandidatesIndex.ordered, proximityLeaderboard, strategyActiveTrades]);

  const rotatableLivePoolRef = useRef(rotatableLivePool);
  rotatableLivePoolRef.current = rotatableLivePool;
  const autoHeldSymbolRef = useRef(autoHeldSymbol);
  autoHeldSymbolRef.current = autoHeldSymbol;

  // Initialize or repair held symbol immediately if none is selected or current left the pool
  useEffect(() => {
    if (inspectScope !== 'live' || rotationMode === 'pinned') return;
    if (rotatableLivePool.length === 0) return;
    const exists = autoHeldSymbol && rotatableLivePool.some(item => item.symbol === autoHeldSymbol);
    if (!exists) {
      const first = rotatableLivePool[0];
      const rankSuffix = first.rankSummary ? ` · ${first.rankSummary}` : '';
      setAutoHeldSymbol(first.symbol);
      setLastRotationReason(
        first.inPos
          ? 'Active open position'
          : first.fired
            ? `Signal fired (#1${rankSuffix})`
            : `Top #1 (${first.proximity}%${rankSuffix})`
      );
      setRotationNextSwitchAt(Date.now() + ROTATION_INTERVAL_SEC * 1000);
    }
  }, [inspectScope, rotationMode, rotatableLivePool, autoHeldSymbol]);

  // Scheduled 15s rotation / rank-check timer so inspected gauges never jump wildly on WS noise
  useEffect(() => {
    if (inspectScope !== 'live' || rotationMode === 'pinned') return undefined;
    if (rotatableLivePool.length === 0) return undefined;

    const now = Date.now();
    const delayMs = Math.max(500, rotationNextSwitchAt - now);
    const timer = setTimeout(() => {
      const pool = rotatableLivePoolRef.current;
      if (!pool || pool.length === 0) return;
      const currentSym = autoHeldSymbolRef.current;

      if (rotationMode === 'cycle') {
        const idx = pool.findIndex(item => item.symbol === currentSym);
        const nextIdx = idx >= 0 ? (idx + 1) % pool.length : 0;
        const nextItem = pool[nextIdx];
        const nextSuffix = nextItem.compactRank ? ` · ${nextItem.compactRank}` : '';
        setAutoHeldSymbol(nextItem.symbol);
        setLastRotationReason(`Auto-cycled (${nextIdx + 1}/${pool.length} · ${nextItem.inPos ? 'In Pos' : `${nextItem.proximity}%${nextSuffix}`})`);
      } else {
        // Auto mode: promote #1 ranked/proximity leader on each scheduled window
        const top = pool[0];
        const currEntry = pool.find(item => item.symbol === currentSym);
        const rankSuffix = top.rankSummary ? ` · ${top.rankSummary}` : '';
        if (top.symbol !== currentSym) {
          setAutoHeldSymbol(top.symbol);
          const prevLabel = currEntry ? ` > ${currEntry.proximity}%` : '';
          setLastRotationReason(
            top.inPos
              ? 'Promoted: active position'
              : top.fired
                ? `Promoted: signal fired${rankSuffix}`
                : `Promoted #1 (${top.proximity}%${prevLabel}${rankSuffix})`
          );
        } else {
          setLastRotationReason(
            top.inPos
              ? 'Holding active position'
              : top.fired
                ? `Holding #1 · signal fired${rankSuffix}`
                : `Holding #1 (${top.proximity}%${rankSuffix})`
          );
        }
      }
      setRotationNextSwitchAt(Date.now() + ROTATION_INTERVAL_SEC * 1000);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [inspectScope, rotationMode, rotationNextSwitchAt, rotatableLivePool.length]);

  const focusedOpp = useMemo(() => {
    if (selectedFocusSymbol) {
      if (selectedFocusSymbol.startsWith('snapshot:') || selectedFocusSymbol.startsWith('trade:')) {
        const tradeId = selectedFocusSymbol.startsWith('snapshot:')
          ? selectedFocusSymbol.slice(9)
          : selectedFocusSymbol.slice(6);
        const baseSnapshotTrade = [...strategyActiveTrades, ...strategyTrades]
          .find(t => String(t.id) === tradeId);
        const hydrated = fetchedTradesById[tradeId]
          ? { ...(baseSnapshotTrade || {}), ...fetchedTradesById[tradeId] }
          : baseSnapshotTrade;
        const isSnapshotLoading = Boolean(loadingSnapshotTradeIds[tradeId]) && !hydrated?.entry_signal_snapshot?.signalResult;
        const snapshotOpp = entrySnapshotOpportunity(hydrated, { isSnapshotLoading });
        if (snapshotOpp) return snapshotOpp;
        if (hydrated) {
          return {
            symbol: hydrated.symbol,
            pct: 0,
            dir: String(hydrated.direction || 'LONG').toLowerCase(),
            close: Number(hydrated.current_price || hydrated.entry_price || 0),
          };
        }
      } else {
        const found = proximityLeaderboard.find(r => r.symbol === selectedFocusSymbol)
          || strategyScannerResults.find(r => r.symbol === selectedFocusSymbol);
        if (found) return found;
        const activeT = strategyActiveTrades.find(t => t.symbol === selectedFocusSymbol);
        if (activeT) {
          const snapshotOpp = entrySnapshotOpportunity(activeT);
          if (snapshotOpp) return snapshotOpp;
        }
        return { symbol: selectedFocusSymbol, pct: 0, dir: '---', signalResult: { allFired: false, firedSignals: [] } };
      }
    }
    if (autoHeldSymbol) {
      const held = proximityLeaderboard.find(r => r.symbol === autoHeldSymbol)
        || strategyScannerResults.find(r => r.symbol === autoHeldSymbol);
      if (held) return held;
      const heldTrade = strategyActiveTrades.find(t => t.symbol === autoHeldSymbol);
      if (heldTrade) {
        const snapshotOpp = entrySnapshotOpportunity(heldTrade);
        if (snapshotOpp) return snapshotOpp;
      }
    }
    if (proximityLeaderboard[0]) return proximityLeaderboard[0];
    if (strategyScannerResults[0]) return strategyScannerResults[0];
    if (strategyActiveTrades[0]) {
      const snapshotOpp = entrySnapshotOpportunity(strategyActiveTrades[0]);
      if (snapshotOpp) return snapshotOpp;
      return {
        symbol: strategyActiveTrades[0].symbol,
        pct: 0,
        dir: String(strategyActiveTrades[0].direction || 'LONG').toLowerCase(),
        close: Number(strategyActiveTrades[0].current_price || strategyActiveTrades[0].entry_price || 0),
      };
    }
    return { symbol: '---', pct: 0, dir: '---' };
  }, [selectedFocusSymbol, autoHeldSymbol, strategyScannerResults, proximityLeaderboard, strategyActiveTrades, strategyTrades, fetchedTradesById, loadingSnapshotTradeIds]);

  // On-demand hydration of full entry_signal_snapshot for closed/open snapshot inspections
  // (/session/history omits heavy entry_signal_snapshot JSONB until GET /session/trade/:id is fetched).
  useEffect(() => {
    if (!selectedFocusSymbol || (!selectedFocusSymbol.startsWith('snapshot:') && !selectedFocusSymbol.startsWith('trade:'))) {
      return undefined;
    }
    const tradeId = selectedFocusSymbol.startsWith('snapshot:')
      ? selectedFocusSymbol.slice(9)
      : selectedFocusSymbol.slice(6);
    if (!tradeId) return undefined;
    const baseTrade = [...strategyActiveTrades, ...strategyTrades].find(t => String(t.id) === tradeId);
    const hydrated = fetchedTradesById[tradeId]
      ? { ...(baseTrade || {}), ...fetchedTradesById[tradeId] }
      : baseTrade;
    if (hydrated?.entry_signal_snapshot?.signalResult || hydrated?._snapshotChecked) {
      return undefined;
    }
    if (fetchingSnapshotIdsRef.current.has(tradeId)) {
      return undefined;
    }
    let cancelled = false;
    fetchingSnapshotIdsRef.current.add(tradeId);
    setLoadingSnapshotTradeIds(prev => (prev[tradeId] ? prev : { ...prev, [tradeId]: true }));
    sessionAPI.getTrade(tradeId)
      .then((res) => {
        if (cancelled) return;
        const fullTrade = res?.data?.trade || res?.data;
        if (fullTrade && typeof fullTrade === 'object') {
          setFetchedTradesById(prev => ({
            ...prev,
            [tradeId]: { ...fullTrade, _snapshotChecked: true },
          }));
        } else {
          setFetchedTradesById(prev => ({
            ...prev,
            [tradeId]: { id: tradeId, _snapshotChecked: true },
          }));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFetchedTradesById(prev => ({
            ...prev,
            [tradeId]: { ...(baseTrade || { id: tradeId }), _snapshotChecked: true },
          }));
        }
      })
      .finally(() => {
        fetchingSnapshotIdsRef.current.delete(tradeId);
        if (!cancelled) {
          setLoadingSnapshotTradeIds(prev => {
            if (!prev[tradeId]) return prev;
            const next = { ...prev };
            delete next[tradeId];
            return next;
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFocusSymbol, strategyActiveTrades, strategyTrades, fetchedTradesById]);

  const bestOpp = focusedOpp;
  const diagnosticStrategyConfig = useMemo(() => {
    const base = bestOpp?.isEntrySnapshot && bestOpp.snapshotConfig
      ? { ...strategyConfig, ...bestOpp.snapshotConfig }
      : strategyConfig;
    if (resolveTradingMode(base)) return base;
    return {
      ...base,
      trading_mode: activeTradingMode,
      paper_mode: activeTradingMode === 'paper',
    };
  }, [bestOpp, strategyConfig, activeTradingMode]);

  const counterpartAntiWhipsaw = useMemo(() => {
    if (!dualEngineEnabled || (activeTradingMode !== 'live' && activeTradingMode !== 'paper')) {
      return null;
    }
    const counterpartMode = activeTradingMode === 'paper' ? 'live' : 'paper';
    const counterpartSnapshot = getEngineSnapshotData(counterpartMode);
    return evaluateCounterpartModeAntiWhipsaw({
      counterpartSnapshot,
      strategyLabel: stratName,
      symbol: bestOpp?.symbol || '---',
      nowMs: Number(lastScanTs) > 0 ? Number(lastScanTs) : undefined,
      resolveVariantConfig: resolveStrategyConfig,
    });
  }, [activeTradingMode, stratName, bestOpp?.symbol, lastScanTs, sessionActive, strategyConfig]);
  const focusedActiveTrade = useMemo(() => {
    return strategyActiveTrades.find(t => t.symbol === focusedOpp.symbol) || strategyActiveTrades[0] || null;
  }, [strategyActiveTrades, focusedOpp.symbol]);
  const isClosedHistorySnapshot = Boolean(
    bestOpp?.isEntrySnapshot && bestOpp?.snapshotTradeStatus && bestOpp.snapshotTradeStatus !== 'OPEN'
  );
  const isExplicitSnapshotFocus = Boolean(selectedFocusSymbol?.startsWith('snapshot:'));
  const isInspectingSnapshot = isExplicitSnapshotFocus || isClosedHistorySnapshot;
  const focusedTradeForGauge = useMemo(() => {
    // When inspecting an explicit Entry Snapshot (even for an open/In-Pos trade) or closed history snapshot,
    // render the frozen Entry Conditions Snapshot instead of forcing Live Exit Monitor.
    if (isInspectingSnapshot || !bestOpp?.symbol || bestOpp.symbol === '---') return null;
    if (selectedFocusSymbol?.startsWith('trade:')) {
      const tid = selectedFocusSymbol.slice(6);
      const byId = strategyActiveTrades.find(t => String(t.id) === tid);
      if (byId) return byId;
    }
    return strategyActiveTrades.find(t => t.symbol === bestOpp.symbol) || null;
  }, [isInspectingSnapshot, bestOpp?.symbol, selectedFocusSymbol, strategyActiveTrades]);

  const scanMet = bestOpp.symbol !== '---' && Math.abs(bestOpp.pct || 0) >= (strategyConfig.scan_pct_threshold ?? 2.0);
  const signalResult = bestOpp.signalResult || { allFired: false, firedSignals: [] };
  const entryMet = scanMet && Boolean(signalResult.allFired);
  const signalsCount = strategyConfig.enabled_signals?.length || 0;
  const firedCount = signalResult.firedSignals?.length || 0;
  const signalLogic = strategyConfig.signal_logic || 'all';
  const requiredSignals = strategyConfig.required_signals || [];

  // Single-pass signal label classification (preserved for BOLT test invariant)
  const { reqLabels, optLabels } = useMemo(() => {
    const req = [];
    const opt = [];
    const enabled = strategyConfig.enabled_signals || [];
    for (let i = 0; i < enabled.length; i++) {
      const sig = enabled[i];
      const label = SIGNAL_LABELS[sig] || sig;
      if (requiredSignals.includes(sig)) {
        req.push(label);
      } else {
        opt.push(label);
      }
    }
    return { reqLabels: req, optLabels: opt };
  }, [strategyConfig.enabled_signals, requiredSignals]);

  const conditionFormula = signalLogic === 'combo'
    ? `${reqLabels.length > 0 ? `Req(${reqLabels.join(' & ')})` : 'Req(Base)'} & ${optLabels.length > 0 ? `Any(${optLabels.join(' | ')})` : 'Any'}`
    : signalLogic === 'all' ? 'Match All (AND)' : 'Match Any (OR)';

  const isStrategyPaused = pausedStrategies?.includes(s.strategy_label) || sessionPaused;

  // Static vs Dynamic Watchlist Metadata
  const staticSymbols = useMemo(() => {
    return Array.isArray(strategyConfig.symbols) ? strategyConfig.symbols.filter(Boolean) : [];
  }, [strategyConfig.symbols]);

  const isStaticWatchlist = staticSymbols.length > 0;

  // Symbol Status Mapping for Static Symbols
  const staticSymbolStatuses = useMemo(() => {
    const map = {};
    for (const sym of staticSymbols) {
      const activeTrade = strategyActiveTrades.find(t => t.symbol === sym);
      if (activeTrade) {
        map[sym] = { state: 'POSITION', label: 'In Position', trade: activeTrade };
        continue;
      }
      const otherTrade = otherStrategyActiveTradeBySymbol.get(sym) || null;
      const opp = proximityLeaderboard.find(r => r.symbol === sym) || strategyScannerResults.find(r => r.symbol === sym);
      if (opp?.signalResult?.allFired) {
        map[sym] = { state: 'TRIGGERED', label: 'Fired', opp, otherTrade };
        continue;
      }
      if (opp) {
        map[sym] = { state: 'EVALUATING', label: `${opp.proximity ?? 0}%`, opp, otherTrade };
        continue;
      }
      map[sym] = { state: 'MONITORING', label: 'Watching', otherTrade };
    }
    return map;
  }, [staticSymbols, strategyActiveTrades, otherStrategyActiveTradeBySymbol, proximityLeaderboard, strategyScannerResults]);

  const focusedOtherStrategyTrade = useMemo(() => {
    if (isInspectingSnapshot || focusedTradeForGauge) return null;
    if (bestOpp?.symbol && bestOpp.symbol !== '---') {
      return otherStrategyActiveTradeBySymbol.get(bestOpp.symbol) || null;
    }
    if (isStaticWatchlist) {
      for (const sym of staticSymbols) {
        const other = otherStrategyActiveTradeBySymbol.get(sym);
        if (other) return other;
      }
    }
    return null;
  }, [isInspectingSnapshot, focusedTradeForGauge, bestOpp?.symbol, isStaticWatchlist, staticSymbols, otherStrategyActiveTradeBySymbol]);

  // Active Trade / Candidate End-to-End Lifecycle Stage Resolution
  const currentLifecycleStage = useMemo(() => {
    const activeTrade = strategyActiveTrades.find(t => t.symbol === focusedOpp.symbol);
    if (activeTrade) {
      const sl = Number(activeTrade.current_sl ?? activeTrade.sl_price ?? 0);
      const entry = Number(activeTrade.entry_price || 0);
      const isLong = activeTrade.direction === 'LONG';
      const isSlAtBreakeven = sl > 0 && (isLong ? sl >= entry - 1e-6 : sl <= entry + 1e-6);

      if (activeTrade.exit_signals_status && Object.values(activeTrade.exit_signals_status).some(st => st?.fired)) {
        return {
          stageNumber: 6,
          title: 'Stage 6: Exit Signal Triggered',
          statusLabel: 'Exit Fired',
          toneClass: 'text-red',
          desc: 'Exit condition crossed; order close pending.'
        };
      }
      if (isSlAtBreakeven || activeTrade.risk_usdt === 0) {
        return {
          stageNumber: 5,
          title: 'Stage 5: Risk Protected Position',
          statusLabel: 'Protected 0R',
          toneClass: 'text-green',
          desc: 'Stop loss ratcheted to breakeven or better.'
        };
      }
      return {
        stageNumber: 4,
        title: 'Stage 4: Active Managed Position',
        statusLabel: 'In Position',
        toneClass: 'text-accent',
        desc: 'Position open on exchange with active SL/TP.'
      };
    }

    if (entryMet) {
      return {
        stageNumber: 3,
        title: 'Stage 3: Risk Guard & Execution',
        statusLabel: effectiveGate !== 'ACTIVE' && effectiveGate !== 'OK' ? 'Gated' : 'Checking Risk',
        toneClass: effectiveGate !== 'ACTIVE' && effectiveGate !== 'OK' ? 'text-red' : 'text-amber',
        desc: 'Entry signals matched; evaluating SL bounds & risk caps.'
      };
    }

    if (scanMet || firedCount > 0) {
      return {
        stageNumber: 2,
        title: 'Stage 2: Technical Signal Evaluation',
        statusLabel: `${firedCount}/${signalsCount} Fired`,
        toneClass: 'text-accent',
        desc: `Evaluating technical signal formula (${conditionFormula}).`
      };
    }

    return {
      stageNumber: 1,
      title: 'Stage 1: Scope & Discovery',
      statusLabel: 'Monitoring',
      toneClass: 'text-dim',
      desc: isStaticWatchlist ? 'Monitoring configured Static Watchlist targets.' : 'Scanning Smart Watchlist discovery feed.'
    };
  }, [focusedOpp.symbol, strategyActiveTrades, entryMet, scanMet, firedCount, signalsCount, isStaticWatchlist, effectiveGate, conditionFormula]);

  // Single-shot pipeline stage transition feedback (fires only when focused symbol shifts stage)
  const prevStageRef = useRef({ symbol: null, stageNumber: null });
  const [stageTransition, setStageTransition] = useState(null);
  useEffect(() => {
    const sym = focusedOpp?.symbol;
    const prev = prevStageRef.current;
    prevStageRef.current = { symbol: sym, stageNumber: currentLifecycleStage.stageNumber };

    if (!sym || sym === '---' || prev.symbol !== sym || prev.stageNumber === null || prev.stageNumber === currentLifecycleStage.stageNumber) {
      return undefined;
    }

    setStageTransition({
      symbol: sym,
      fromStage: prev.stageNumber,
      stageNumber: currentLifecycleStage.stageNumber,
      statusLabel: currentLifecycleStage.statusLabel,
    });
    if (activeTab === 'pipeline') {
      scrollToInspectLive();
    }
    const timer = setTimeout(() => setStageTransition(null), 1800);
    return () => clearTimeout(timer);
  }, [focusedOpp?.symbol, currentLifecycleStage.stageNumber, currentLifecycleStage.statusLabel, activeTab, scrollToInspectLive]);

  // Evaluation Timeframe Debug Table Data Construction (kept before journeyMilestones for TDZ test invariant)
  const timeframeDebugItems = useMemo(() => {
    const enabled = [
      ...(strategyConfig.enabled_signals || []),
      ...(strategyConfig.exit_signals || []),
      ...(strategyConfig.trigger_candle_exit_enabled ? ['trigger_candle_exit'] : []),
    ];
    const scanTf = strategyConfig.scan_interval || '1m';
    const items = [];

    const hasCand = bestOpp.symbol && bestOpp.symbol !== '---';
    // ohlc_history/history are intentionally sliced to SPARKLINE_HISTORY_LEN (20) by the backend for bandwidth savings;
    // never treat the 20-bar UI sparkline as klineStore depth. Use explicit candle_count when provided.
    const knownCandleCount = typeof bestOpp.candle_count === 'number' && Number.isFinite(bestOpp.candle_count)
      ? bestOpp.candle_count
      : null;
    const reqScanWarmup = Math.max(2, Number(strategyConfig.scan_lookback || 1) + 1);
    const scannerWarming = knownCandleCount !== null && knownCandleCount < reqScanWarmup;
    const isEvaluated = Boolean(hasCand && (bestOpp.signalResult || (bestOpp.ohlc_history?.length || bestOpp.history?.length || 0) > 0 || knownCandleCount !== null));

    items.push({
      key: 'scanner',
      label: 'Scanner Velocity',
      tf: scanTf,
      candles: knownCandleCount,
      required: scannerWarming ? reqScanWarmup : null,
      isWarming: scannerWarming,
      statusMsg: !hasCand
        ? 'Standby'
        : scannerWarming
          ? `${knownCandleCount}/${reqScanWarmup}`
          : (knownCandleCount !== null ? `${knownCandleCount} bars` : (isEvaluated ? 'Engine Synced' : 'Standby'))
    });

    if (strategyConfig.sl_lookback_timeframe && strategyConfig.sl_lookback_timeframe !== 'default') {
      const slTf = strategyConfig.sl_lookback_timeframe;
      const slPeriod = Math.max(0, Number(strategyConfig.sl_lookback_period ?? 20));
      const includeForming = Boolean(strategyConfig.sl_include_forming_candle);
      const fallbackReq = slPeriod === 0 ? 1 : (includeForming ? Math.max(1, slPeriod) : slPeriod + 1);
      const reqSlBars = typeof bestOpp.sl_required_candles === 'number' && Number.isFinite(bestOpp.sl_required_candles)
        ? bestOpp.sl_required_candles
        : fallbackReq;
      const explicitSlCount = typeof bestOpp.sl_candle_count === 'number' && Number.isFinite(bestOpp.sl_candle_count)
        ? bestOpp.sl_candle_count
        : null;
      const sameTfSignalDetail = Object.values(signalResult.signals || {}).find(
        d => d && d.timeframe === slTf && typeof d.candleCount === 'number'
      );
      const slCandles = explicitSlCount !== null
        ? explicitSlCount
        : (sameTfSignalDetail
            ? sameTfSignalDetail.candleCount
            : (slTf === scanTf ? knownCandleCount : null));
      const slWarming = Boolean(
        hasCand && (
          bestOpp.sl_lookback_ready === false ||
          (slCandles !== null && slCandles < reqSlBars)
        )
      );
      items.push({
        key: 'sl_lookback',
        label: 'SL Lookback Range',
        tf: slTf,
        candles: slCandles,
        required: slWarming ? reqSlBars : slPeriod,
        isWarming: slWarming,
        statusMsg: !hasCand
          ? 'Standby'
          : slWarming
            ? (slCandles !== null ? `${slCandles}/${reqSlBars}` : 'Warming')
            : (slCandles !== null ? `${slCandles} bars` : `${slPeriod} bars`)
      });
    }

    const uniqueSigs = Array.from(new Set(enabled));
    for (const sig of uniqueSigs) {
      let baseSig = sig;
      const lastUnderscore = sig.lastIndexOf('_');
      if (lastUnderscore > 0) {
        const potentialBase = sig.substring(0, lastUnderscore);
        baseSig = potentialBase;
      }
      const rawTf = (strategyConfig.signal_timeframes || {})[sig] || (strategyConfig.signal_timeframes || {})[baseSig];
      const tf = (!rawTf || rawTf === 'default') ? scanTf : rawTf;
      const sigDetail = signalResult.signals?.[sig] || signalResult.signals?.[baseSig] || {};

      const isWarming = sigDetail.insufficientData === true;
      const isCandleUnit = String(sigDetail.unit || '').toLowerCase() === 'candles';
      const candles = typeof sigDetail.candleCount === 'number'
        ? sigDetail.candleCount
        : (isWarming && isCandleUnit && typeof sigDetail.value === 'number'
            ? sigDetail.value
            : (!isWarming && tf === scanTf && knownCandleCount !== null ? knownCandleCount : null));
      const required = isWarming
        ? (typeof sigDetail.requiredCandles === 'number'
            ? sigDetail.requiredCandles
            : (isCandleUnit && typeof sigDetail.threshold === 'number' ? sigDetail.threshold : null))
        : null;

      items.push({
        key: sig,
        label: formatSignalLabel(sig),
        tf,
        candles,
        required,
        isWarming,
        statusMsg: !hasCand
          ? 'Standby'
          : isWarming
            ? (candles !== null && required !== null ? `${candles}/${required}` : 'Warming')
            : (candles !== null ? `${candles} bars` : (isEvaluated ? 'Engine Synced' : 'Standby'))
      });
    }

    return items;
  }, [strategyConfig, bestOpp, signalResult]);

  const anyWarming = useMemo(() => timeframeDebugItems.some(i => i.isWarming), [timeframeDebugItems]);
  const isWarmupOpen = showWarmupDebug === null ? anyWarming : showWarmupDebug;

  // Track latest Stage 3 cooldown/anti-whipsaw/skip blocks per symbol (and strategy-wide) so Stage 2 doesn't contradict Stage 3
  const activeStage3BlockBySymbol = useMemo(() => {
    const map = new Map();
    const otherStrategyLabels = [
      config?.strategy_label,
      ...((config?.strategy_variants || []).map(v => v?.strategy_label)),
    ].filter(lbl => lbl && lbl !== stratName);

    for (let i = 0; i < (logs || []).length; i++) {
      const log = logs[i];
      const msg = typeof log.message === 'string' ? log.message : (typeof log.msg === 'string' ? log.msg : '');
      if (!msg) continue;
      if (!msg.includes('Entry skipped') && !msg.includes('Entry Rejected') && !msg.includes('Anti-Whipsaw')) continue;
      const isStrategyLog = msg.includes(`(${stratName})`) || msg.includes(stratName);
      const isOtherStrategyLog = !isStrategyLog && otherStrategyLabels.some(lbl => msg.includes(`(${lbl})`));
      if (isOtherStrategyLog) continue;

      const symMatch = msg.match(/\b([A-Z0-9]{2,12}USDT)\b/);
      if (!symMatch && !isStrategyLog) continue;
      const sym = symMatch ? symMatch[1] : '__STRATEGY__';
      const logTs = log.ts_ms || (log.timestamp ? new Date(log.timestamp).getTime() : (log.ts ? new Date(log.ts).getTime() : 0));
      if (!logTs) continue;

      const remMatch = msg.match(/\((\d+)s remaining/i);
      const hasExplicitDuration = Boolean(remMatch);
      const expiresAt = remMatch ? logTs + Number(remMatch[1]) * 1000 : logTs + 90_000;
      const existing = map.get(sym);
      if (!existing || logTs > existing.logTs) {
        const cleaned = msg.replace(/\[(Decision|Anti-Whipsaw|Execution)\]\s*/g, '').trim();
        map.set(sym, { logTs, expiresAt, hasExplicitDuration, reason: cleaned });
      }
    }
    return map;
  }, [logs, stratName, config?.strategy_label, config?.strategy_variants]);

  const focusedStage3Block = useMemo(() => {
    const nowCheck = lastAuthoritativeUpdateTs || lastScanTs || Date.now();
    const sym = bestOpp?.symbol;
    const symBlock = sym && sym !== '---' ? activeStage3BlockBySymbol.get(sym) : null;
    if (symBlock && isStage3BlockActive(symBlock, nowCheck, bestOpp?.lastUpdate)) {
      return symBlock;
    }
    const stratBlock = activeStage3BlockBySymbol.get('__STRATEGY__');
    if (stratBlock && isStage3BlockActive(stratBlock, nowCheck, bestOpp?.lastUpdate)) {
      return stratBlock;
    }
    return null;
  }, [activeStage3BlockBySymbol, bestOpp?.symbol, bestOpp?.lastUpdate, lastAuthoritativeUpdateTs, lastScanTs]);

  // 6-Milestone Interactive Journey Map Specification
  const journeyMilestones = useMemo(() => {
    return [
      {
        num: 1,
        title: '1. Scope & Discovery',
        short: 'Scope',
        status: (isStrategyPaused || isStrategyGated)
          ? 'Paused'
          : (isStaticWatchlist ? `Static (${staticSymbols.length})` : `Top ${strategyConfig.watchlist_size || 15}`),
        tone: (isStrategyPaused || isStrategyGated) ? 'warning' : 'neutral',
        desc: (isStrategyPaused || isStrategyGated)
          ? `Scanning halted (${isStrategyPaused ? 'strategy paused' : formatGateBadgeLabel(effectiveGate)}); open positions remain monitored.`
          : isStaticWatchlist
            ? `Fixed universe of ${staticSymbols.length} pairs explicitly monitored.`
            : `Smart discovery scanning 24h ${strategyConfig.discovery_mode || 'volume'} universe on ${strategyConfig.scan_interval || '5m'}.`,
        criteria: [
          { label: 'Universe', value: isStaticWatchlist ? `${staticSymbols.length} Static Symbols` : `Top ${strategyConfig.watchlist_size || 15} (${strategyConfig.discovery_mode || 'volume'})` },
          { label: 'Min 24h Vol', value: `$${((strategyConfig.scan_min_volume_usdt || 500000) / 1000).toLocaleString()}k` },
          { label: 'Scan TF / Lookback', value: `${strategyConfig.scan_interval || '5m'} · ${strategyConfig.scan_lookback || 3} bars` },
          { label: 'Velocity Threshold', value: `±${strategyConfig.scan_pct_threshold || 2.0}%` }
        ]
      },
      {
        num: 2,
        title: '2. Technical Entry Rules',
        short: 'Signals',
        status: (isStrategyPaused || isStrategyGated)
          ? 'Halted'
          : (entryMet ? 'Triggered' : (firedCount > 0 ? `${firedCount}/${signalsCount} Fired` : 'Evaluating')),
        tone: (isStrategyPaused || isStrategyGated)
          ? 'warning'
          : (entryMet ? 'positive' : firedCount > 0 ? 'accent' : 'neutral'),
        desc: (isStrategyPaused || isStrategyGated)
          ? `Entry signal evaluation is halted until ${isStrategyPaused ? 'automation resumes' : 'the active risk guard clears'}.`
          : `Evaluating ${signalsCount} entry signal(s) with ${signalLogic.toUpperCase()} logic on ${strategyConfig.entry_side || 'both'} side.`,
        criteria: [
          { label: 'Entry Side', value: (strategyConfig.entry_side || 'both').toUpperCase() },
          { label: 'Formula Logic', value: conditionFormula },
          { label: 'Required (AND)', value: reqLabels.join(', ') || 'All equal' },
          { label: 'Candle Warmup', value: `${timeframeDebugItems.filter(i => !i.isWarming).length}/${timeframeDebugItems.length} Ready` }
        ]
      },
      {
        num: 3,
        title: '3. Pre-Trade Risk & SL Bounds',
        short: 'Risk & SL',
        status: isStrategyPaused ? 'Paused' : isStrategyGated ? 'Blocked' : focusedStage3Block ? 'Held' : 'Ready',
        tone: isStrategyPaused ? 'warning' : isStrategyGated ? 'danger' : focusedStage3Block ? 'warning' : 'positive',
        desc: 'Validates SL bounds, anti-whipsaw delay, trade frequency, and portfolio exposure caps.',
        criteria: [
          {
            label: 'SL Model & Bounds',
            value: (strategyConfig.sl_type || 'pct') === 'pct'
              ? formatStopLossDescriptor(strategyConfig).fullText
              : `${formatStopLossDescriptor(strategyConfig).fullText} · ${(strategyConfig.sl_out_of_bounds_action || 'clamp').toUpperCase()}`
          },
          { label: 'Risk Per Trade', value: `${strategyConfig.risk_pct_per_trade || 1.0}% ($${((startingBal * (strategyConfig.risk_pct_per_trade || 1.0)) / 100).toFixed(2)})` },
          { label: 'Max Risk / Slots', value: `${strategyConfig.max_total_risk_pct || 5.0}% Cap · ${strategyConfig.max_open_trades || 3} Open` },
          {
            label: 'Anti-Whipsaw',
            value: (() => {
              const locksSummary = evaluateStrategyAntiWhipsawLocks(strategyConfig, sessionClosedTrades, lastScanTs || undefined, activeTradingMode);
              if (locksSummary.disabled) return 'Disabled (0c/0m)';
              const base = `${locksSummary.candleDelay}c${locksSummary.tfDelayMin > 0 ? `+${locksSummary.tfDelayMin}m` : ''} (${locksSummary.timeframes.join(',')})`;
              return locksSummary.lockedCount > 0 ? `${base} · ${locksSummary.lockedCount} locked` : base;
            })()
          }
        ]
      },
      {
        num: 4,
        title: '4. Order Execution',
        short: 'Execution',
        status: strategyActiveTrades.length > 0 ? `${activeTradeCount} Open` : 'Standby',
        tone: strategyActiveTrades.length > 0 ? 'accent' : 'neutral',
        desc: 'Places entry order and protective stop-loss simultaneously with precision filters.',
        criteria: [
          { label: 'Initial SL', value: formatStopLossDescriptor(strategyConfig).fullText },
          { label: 'Order Sizing', value: strategyConfig.auto_scale_min_notional !== false ? `Risk + Min-Notional (≤${strategyConfig.auto_scale_max_overshoot ?? 3}x)` : 'Strict Risk' },
          { label: 'Slippage Abort', value: `${strategyConfig.slippage_abort_threshold ?? 1.5}%` },
          { label: 'Active Positions', value: `${activeTradeCount} Open` }
        ],
        protocolNote: 'Uses Algo Conditional API with mandatory STOP_MARKET (explicit LOT_SIZE quantity) fallback.'
      },
      {
        num: 5,
        title: '5. Protection & Trailing',
        short: 'Protection',
        status: strategyActiveTrades.some(t => t.current_sl && Number(t.current_sl) >= Number(t.entry_price)) ? 'Protected 0R' : 'Monitoring',
        tone: strategyActiveTrades.some(t => t.current_sl && Number(t.current_sl) >= Number(t.entry_price)) ? 'positive' : 'neutral',
        desc: 'Automated SL ratcheting along R:R ladder and optional trailing stop.',
        criteria: [
          {
            label: 'Trailing Stop',
            value: strategyConfig.trailing_stop_enabled
              ? `${strategyConfig.trailing_stop_type === 'rr' ? `${strategyConfig.trailing_stop_rr ?? 1.0}R` : `${strategyConfig.trailing_stop_distance_pct || 1.0}%`} (Act ≥ ${strategyConfig.trailing_activation_rr ?? 0}R)`
              : 'Disabled'
          },
          { label: 'Guard Ladder', value: (strategyConfig.live_rr_sequence || [1, 2, 4]).map((v, i) => `${v}R→${(strategyConfig.exit_rr_sequence || [0, 1, 2])[i] ?? 0}R`).join(', ') },
          {
            label: 'Risk Release',
            value: strategyConfig.force_risk_release
              ? 'Force ON'
              : (strategyConfig.release_risk_on_est_pnl_be
                  ? (strategyConfig.release_risk_est_pnl_mode === 'rr'
                      ? `Est P&L ≥ ${Number(strategyConfig.release_risk_est_pnl_min_rr ?? 0).toFixed(2).replace(/\.00$/, '')}R`
                      : `Est P&L ≥ ${Number(strategyConfig.release_risk_est_pnl_min_usdt ?? 0).toFixed(2).replace(/\.00$/, '')} USDT`)
                  : 'At Breakeven SL')
          },
          { label: 'Guard Buffer', value: `${strategyConfig.trailing_guard_buffer_pct ?? 0.1}%` }
        ],
        protocolNote: 'Gapless Cancel-then-Replace SL updates with automatic re-arm rollback and 0.01% min delta guard.'
      },
      {
        num: 6,
        title: '6. Exit & Resolution',
        short: 'Exit',
        status: stratPerformance.total > 0 ? `${stratPerformance.wins}W / ${stratPerformance.losses}L` : 'Ready',
        tone: stratPerformance.total > 0 ? (stratPerformance.sumPnl >= 0 ? 'positive' : 'danger') : 'neutral',
        desc: 'Closes positions on technical exit signals, TP targets, or stop-loss.',
        criteria: [
          { label: 'TP Mode / Target', value: formatTakeProfitDescriptor(strategyConfig).fullText },
          { label: 'Exit Signals', value: (strategyConfig.exit_signals || []).map(sig => formatSignalLabel(sig)).join(', ') || 'SL / TP Only' },
          { label: 'Realized PnL', value: fmtUSD(stratPerformance.sumPnl) },
          { label: 'Win Rate', value: `${stratPerformance.hitRate.toFixed(1)}% (${stratPerformance.total})` }
        ]
      }
    ];
  }, [
    isStaticWatchlist, staticSymbols.length, strategyConfig, entryMet, firedCount, signalsCount,
    signalLogic, conditionFormula, reqLabels, timeframeDebugItems, isStrategyPaused, isStrategyGated, effectiveGate,
    focusedStage3Block, startingBal, strategyActiveTrades, activeTradeCount, stratPerformance
  ]);

  // Rule & Constraint Diagnostics (Entries, Exits, Params, Timeframes, Risk & SL Allowed/Rejected)
  const rulesDiagnostics = useMemo(() => {
    return getStrategyRulesDiagnostics({
      strategyConfig: diagnosticStrategyConfig,
      focusedOpp: bestOpp,
      activeTrade: focusedActiveTrade,
      activeTradeCount,
      totalRiskPct: Number(s.totalRiskPct || 0),
      startingBal,
      effectiveGate,
      effectiveReason,
      isStrategyPaused,
      closedTrades: sessionClosedTrades,
      nowMs: lastScanTs || undefined,
    });
  }, [
    diagnosticStrategyConfig, bestOpp, focusedActiveTrade, activeTradeCount, s.totalRiskPct,
    startingBal, effectiveGate, effectiveReason, isStrategyPaused, sessionClosedTrades, lastScanTs
  ]);

  const formatClockTime = useCallback((ts) => {
    if (!ts) return '--:--:--';
    const ms = typeof ts === 'number' ? ts : new Date(ts).getTime();
    if (isNaN(ms) || ms <= 0) return '--:--:--';
    return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }, []);

  const formatTimeAgo = useCallback((ts) => {
    return formatRelativeAge(ts, lastAuthoritativeUpdateTs || Date.now());
  }, [lastAuthoritativeUpdateTs]);

  const regimeInfo = getMarketRegimeInfo(strategyScannerResults, strategyConfig, { scannerPaused: isStrategyPaused || isStrategyGated });

  const handleCopyReason = useCallback(async (item) => {
    try {
      const payload = JSON.stringify({
        outcome: item.outcome,
        stage: item.stage,
        symbol: item.symbol,
        title: item.title,
        reason: item.reason,
        timestamp: new Date(item.timestamp).toISOString(),
        details: item.details
      }, null, 2);
      await navigator.clipboard.writeText(payload);
      setCopiedReasonId(item.id);
      setTimeout(() => setCopiedReasonId(null), 1800);
    } catch (e) {
      console.warn('Copy failed', e);
    }
  }, []);

  // Stable fallback timestamp so entries don't drift on 1s timer ticks
  const stableFallbackTs = lastScanTs || lastAuthoritativeUpdateTs;

  // Aggregated Strategy Reasons & Causal Decision Log
  const liveStrategyReasons = useMemo(() => {
    const list = [];
    const scanThr = Number(strategyConfig.scan_pct_threshold ?? 2.0);
    const entrySide = (strategyConfig.entry_side || 'both').toLowerCase();
    const slMaxPct = Number(strategyConfig.sl_max_pct ?? 3.0);
    const slOobAction = strategyConfig.sl_out_of_bounds_action || (strategyConfig.reject_entry_if_sl_exceeds_max === false ? 'clamp' : 'reject');

    // 1. Live Candidate Signal & Pre-Trade Evaluations
    const opps = proximityLeaderboard.length > 0 ? proximityLeaderboard : (strategyScannerResults || []);
    opps.slice(0, 12).forEach(opp => {
      const candTs = opp.lastUpdate || opp.ts || opp.timestamp || stableFallbackTs;
      const candDir = (opp.dir || (opp.pct >= 0 ? 'LONG' : 'SHORT')).toUpperCase();
      const oppPctAbs = Math.abs(opp.pct || 0);
      const scanMetLocal = oppPctAbs >= scanThr;
      const sigRes = opp.signalResult || {};
      const sigMap = sigRes.signals || {};
      const allFired = !!sigRes.allFired;

      // Side rejection
      if (entrySide !== 'both' && entrySide.toUpperCase() !== candDir) {
        list.push({
          id: `cand-side-${opp.symbol}`,
          outcome: 'rejected',
          isRoutine: false,
          stageNum: '2',
          stage: '2. Signals',
          symbol: opp.symbol,
          direction: candDir,
          title: `Direction Rejected (${candDir} blocked by entry_side=${entrySide})`,
          reason: `Candidate moved ${Number(opp.pct || 0).toFixed(2)}% (${candDir}), rejected because strategy entry_side is restricted to ${entrySide.toUpperCase()}.`,
          timestamp: candTs,
          details: { direction: candDir, allowedSide: entrySide, velocity: `${Number(opp.pct || 0).toFixed(2)}%`, timeframe: strategyConfig.scan_interval || '5m' }
        });
        return;
      }

      // Check individual rejected signal filters (e.g. MACD filter rejection, max expansion cap)
      const rejectedSignals = Object.entries(sigMap).filter(([, d]) => d?.rejected || d?.status === 'blocked');
      if (rejectedSignals.length > 0) {
        const [rKey, rDet] = rejectedSignals[0];
        list.push({
          id: `cand-sig-rej-${opp.symbol}-${rKey}`,
          outcome: 'rejected',
          isRoutine: false,
          stageNum: '2',
          stage: '2. Signals',
          symbol: opp.symbol,
          direction: candDir,
          title: `Signal Filter Rejected: ${formatSignalLabel(rKey)}`,
          reason: rDet.description || `${formatSignalLabel(rKey)} crossed trigger but was rejected by secondary filter.`,
          timestamp: candTs,
          details: {
            signal: rKey,
            value: formatSignalValue(rDet.value, rDet.unit, rDet.threshold_is_price),
            threshold: formatSignalValue(rDet.threshold, rDet.unit, rDet.threshold_is_price),
            timeframe: strategyConfig.signal_timeframes?.[rKey] || strategyConfig.scan_interval || '5m',
          }
        });
      }

      // Prospective SL bound rejection/clamp (only applies to dynamic structural SL types, not Fixed 'pct')
      const slTypeCfg = strategyConfig.sl_type || 'pct';
      const oppSlDistPct = opp.raw_sl_dist_pct != null ? Number(opp.raw_sl_dist_pct) : (opp.sl_dist_pct != null ? Number(opp.sl_dist_pct) : NaN);
      const slMinPct = Number(strategyConfig.sl_min_pct ?? 0.3);
      if (slTypeCfg !== 'pct' && Number.isFinite(oppSlDistPct)) {
        if (oppSlDistPct > slMaxPct) {
          list.push({
            id: `cand-sl-${opp.symbol}`,
            outcome: slOobAction === 'reject' ? 'rejected' : 'waiting',
            isRoutine: false,
            stageNum: '3',
            stage: '3. Risk & SL',
            symbol: opp.symbol,
            direction: candDir,
            title: slOobAction === 'reject'
              ? `SL Distance Rejected (${oppSlDistPct.toFixed(2)}% > ${slMaxPct}% Max)`
              : `SL Distance Clamped (${oppSlDistPct.toFixed(2)}% → ${slMaxPct}% Max)`,
            reason: `Prospective ${slTypeCfg} SL distance of ${oppSlDistPct.toFixed(2)}% exceeds configured sl_max_pct (${slMaxPct}%). Action: ${slOobAction.toUpperCase()}.`,
            timestamp: candTs,
            details: { slType: slTypeCfg, prospectiveSlPct: `${oppSlDistPct.toFixed(2)}%`, maxSlPct: `${slMaxPct}%`, action: slOobAction }
          });
        } else if (oppSlDistPct < slMinPct) {
          list.push({
            id: `cand-sl-min-${opp.symbol}`,
            outcome: slOobAction === 'reject' ? 'rejected' : 'waiting',
            isRoutine: false,
            stageNum: '3',
            stage: '3. Risk & SL',
            symbol: opp.symbol,
            direction: candDir,
            title: slOobAction === 'reject'
              ? `SL Distance Rejected (${oppSlDistPct.toFixed(2)}% < ${slMinPct}% Min)`
              : `SL Distance Widened (${oppSlDistPct.toFixed(2)}% → ${slMinPct}% Min)`,
            reason: `Prospective ${slTypeCfg} SL distance of ${oppSlDistPct.toFixed(2)}% is below configured sl_min_pct (${slMinPct}%). Action: ${slOobAction.toUpperCase()}.`,
            timestamp: candTs,
            details: { slType: slTypeCfg, prospectiveSlPct: `${oppSlDistPct.toFixed(2)}%`, minSlPct: `${slMinPct}%`, action: slOobAction }
          });
        }
      }

      if (!scanMetLocal) {
        list.push({
          id: `cand-scan-${opp.symbol}`,
          outcome: 'waiting',
          isRoutine: true,
          stageNum: '1',
          stage: '1. Discovery',
          symbol: opp.symbol,
          direction: candDir,
          title: `Velocity Below Threshold (${oppPctAbs.toFixed(2)}% < ±${scanThr}%)`,
          reason: `${opp.symbol} move (${oppPctAbs.toFixed(2)}%) on ${strategyConfig.scan_interval || '5m'} has not reached the ±${scanThr}% entry velocity threshold.`,
          timestamp: candTs,
          details: { velocity: `${Number(opp.pct || 0).toFixed(2)}%`, threshold: `±${scanThr}%`, timeframe: strategyConfig.scan_interval || '5m', markPrice: opp.close }
        });
      } else if (!allFired) {
        const fired = sigRes.firedSignals || [];
        const missing = (strategyConfig.enabled_signals || []).filter(sig => !fired.includes(sig));
        const erFilterSig = sigRes.signals?.er_filter || sigRes.details?.er_filter;
        const isErChopBlocked = Boolean(
          erFilterSig && !erFilterSig.insufficientData && (erFilterSig.rejected || erFilterSig.status === 'blocked' || erFilterSig.fired === false)
        );
        const missingLabels = [
          ...missing.map(m => formatSignalLabel(m)),
          ...(isErChopBlocked ? ['ER Chop Filter'] : []),
        ].join(', ');
        const erValNum = Number(erFilterSig?.er ?? erFilterSig?.value);
        const erThrNum = Number(erFilterSig?.threshold ?? strategyConfig.er_filter_min_threshold ?? 0.30);
        list.push({
          id: `cand-sig-${opp.symbol}`,
          outcome: isErChopBlocked && missing.length === 0 ? 'rejected' : 'waiting',
          isRoutine: false,
          stageNum: '2',
          stage: '2. Signals',
          symbol: opp.symbol,
          direction: candDir,
          title: isErChopBlocked && missing.length === 0
            ? `Blocked by ER Chop Filter (${Number.isFinite(erValNum) ? erValNum.toFixed(2) : '--'} < ${erThrNum.toFixed(2)})`
            : `Signals Pending (${fired.length}/${(strategyConfig.enabled_signals || []).length} Fired)`,
          reason: isErChopBlocked && missing.length === 0
            ? (erFilterSig.description || `Entry signals fired, but Kaufman Efficiency Ratio is below ${erThrNum.toFixed(2)} chop threshold.`)
            : `Velocity passed (${oppPctAbs.toFixed(2)}%). Waiting for: ${missingLabels || 'formula confirmation'}.`,
          timestamp: candTs,
          details: {
            firedSignals: fired.map(formatSignalLabel),
            missingSignals: missing.map(formatSignalLabel),
            ...(isErChopBlocked ? { erFilter: `${Number.isFinite(erValNum) ? erValNum.toFixed(2) : '--'} / ${erThrNum.toFixed(2)}` } : {}),
            formula: conditionFormula,
          }
        });
      } else {
        const stage3Block = activeStage3BlockBySymbol.get(opp.symbol);
        const nowCheck = lastAuthoritativeUpdateTs || stableFallbackTs || Date.now();
        const hasActiveSkip = isStage3BlockActive(stage3Block, nowCheck, candTs);
        const isStage3Blocked = isStrategyPaused
          || (effectiveGate && effectiveGate !== 'ACTIVE' && effectiveGate !== 'OK')
          || Boolean(hasActiveSkip);
        const blockCause = isStrategyPaused
          ? 'Strategy automation paused'
          : (effectiveGate && effectiveGate !== 'ACTIVE' && effectiveGate !== 'OK')
            ? `Risk gate ${effectiveGate}: ${effectiveReason || 'blocked'}`
            : (stage3Block?.reason || 'Execution gate active');

        list.push({
          id: `cand-fired-${opp.symbol}`,
          outcome: isStage3Blocked ? 'waiting' : 'allowed',
          isRoutine: false,
          stageNum: '2',
          stage: '2. Signals',
          symbol: opp.symbol,
          direction: candDir,
          title: isStage3Blocked
            ? `Signals Matched (${candDir}) — Held by Stage 3`
            : `Entry Formula Allowed (${candDir})`,
          reason: isStage3Blocked
            ? `Stage 2 conditions matched [${conditionFormula}] on ${strategyConfig.scan_interval || '5m'}, held at Stage 3 (${blockCause}).`
            : `All required conditions matched [${conditionFormula}] on ${strategyConfig.scan_interval || '5m'}; routed to risk engine.`,
          timestamp: candTs,
          details: { formula: conditionFormula, firedSignals: (sigRes.firedSignals || []).map(formatSignalLabel), prospectiveSlPct: Number.isFinite(oppSlDistPct) && oppSlDistPct !== 0 ? `${oppSlDistPct.toFixed(2)}%` : undefined, ...(isStage3Blocked ? { stage3Hold: blockCause } : {}) }
        });
      }
    });

    // 2. Risk Gating reasons
    if (isStrategyPaused) {
      list.push({
        id: `gate-paused-${stratName}`,
        outcome: 'rejected',
        isRoutine: false,
        stageNum: '3',
        stage: '3. Risk & SL',
        symbol: 'STRATEGY',
        title: 'Strategy Automation Paused',
        reason: 'Manual pause is active — new entries are blocked while open positions continue SL and exit tracking.',
        timestamp: stratGate.updatedAt ? new Date(stratGate.updatedAt).getTime() : stableFallbackTs,
        details: { gateState: 'PAUSED' }
      });
    } else if (effectiveGate && effectiveGate !== 'ACTIVE' && effectiveGate !== 'OK') {
      list.push({
        id: `gate-blocked-${stratName}`,
        outcome: 'rejected',
        isRoutine: false,
        stageNum: '3',
        stage: '3. Risk & SL',
        symbol: 'STRATEGY',
        title: `Risk Gate Blocked (${effectiveGate.toUpperCase()})`,
        reason: `Entry orders blocked by ${effectiveGate}: ${effectiveReason || 'Risk cap or frequency guard reached'}.`,
        timestamp: stratGate.updatedAt ? new Date(stratGate.updatedAt).getTime() : stableFallbackTs,
        details: { gateState: effectiveGate, gateReason: effectiveReason }
      });
    }

    // 3. Active Trades entry, ratchet events & exit triggers
    strategyActiveTrades.forEach(trade => {
      const entryTs = trade.entry_ts_ms || (trade.entry_ts ? new Date(trade.entry_ts).getTime() : (trade.createdAt ? new Date(trade.createdAt).getTime() : stableFallbackTs));
      list.push({
        id: `entry-${trade.id || trade.symbol}`,
        outcome: 'allowed',
        isRoutine: false,
        stageNum: '4',
        stage: '4. Execution',
        symbol: trade.symbol,
        direction: trade.direction,
        title: `Entry Allowed @ $${Number(trade.entry_price || 0).toLocaleString()}`,
        reason: trade.entry_reason || trade.signal_reason || 'Entry signals and SL/risk checks passed; order filled.',
        timestamp: entryTs,
        details: {
          entryPrice: trade.entry_price,
          qty: trade.qty,
          riskUsdt: trade.risk_usdt,
          initialSl: trade.initial_sl,
          signalReason: trade.signal_reason
        }
      });

      if (Array.isArray(trade.active_trade_events)) {
        trade.active_trade_events.forEach((evt, idx) => {
          list.push({
            id: `event-${trade.id || trade.symbol}-${idx}`,
            outcome: 'allowed',
            isRoutine: false,
            stageNum: '5',
            stage: '5. Protection',
            symbol: trade.symbol,
            direction: trade.direction,
            title: evt.title || `SL Protected (${evt.type || 'Ratchet'})`,
            reason: evt.reason || evt.message || 'Stop loss updated along protection ladder.',
            timestamp: evt.timestamp_ms || (evt.timestamp ? new Date(evt.timestamp).getTime() : entryTs + (idx + 1) * 1000),
            details: evt
          });
        });
      }

      if (trade.exit_signals_status) {
        Object.entries(trade.exit_signals_status).forEach(([sigKey, status]) => {
          if (status?.fired) {
            list.push({
              id: `exit-sig-${trade.id || trade.symbol}-${sigKey}`,
              outcome: 'allowed',
              isRoutine: false,
              stageNum: '6',
              stage: '6. Exit',
              symbol: trade.symbol,
              direction: trade.direction,
              title: `Exit Signal Triggered: ${formatSignalLabel(sigKey)}`,
              reason: status.description || `Exit condition crossed (${formatSignalLabel(sigKey)}). Position closure triggered.`,
              timestamp: status?.fired_ts || (trade.exit_signals_status_ts ? new Date(trade.exit_signals_status_ts).getTime() : stableFallbackTs),
              details: { signal: sigKey, value: status.value, threshold: status.threshold }
            });
          } else if (status?.rejected || status?.status === 'blocked') {
            list.push({
              id: `exit-sig-rej-${trade.id || trade.symbol}-${sigKey}`,
              outcome: 'rejected',
              isRoutine: false,
              stageNum: '6',
              stage: '6. Exit',
              symbol: trade.symbol,
              direction: trade.direction,
              title: `Exit Signal Blocked: ${formatSignalLabel(sigKey)}`,
              reason: status.description || 'Exit signal crossed but blocked by filter or delay.',
              timestamp: stableFallbackTs,
              details: { signal: sigKey, value: status.value, threshold: status.threshold }
            });
          }
        });
      }
    });

    return list;
  }, [
    stratName, stratGate.updatedAt, proximityLeaderboard, strategyScannerResults, strategyConfig,
    isStrategyPaused, effectiveGate, effectiveReason, strategyActiveTrades,
    staticSymbols, stableFallbackTs, conditionFormula, activeStage3BlockBySymbol, lastAuthoritativeUpdateTs
  ]);

  // Memoize closed trades & log regex parsing separately from high-frequency scanner ticks
  const buildClosedAndLogReasons = useCallback(() => {
    const list = [];

    // 4. Closed Trades exit resolutions
    strategyTrades.slice(0, 30).forEach((trade, idx) => {
      const isWin = Number(trade.pnl || 0) >= 0;
      const realizedFee = Number(trade.realized_fee || trade.commission || 0);
      const fundingFee = Number(trade.funding_fee || 0);
      const totalFees = Number((realizedFee + fundingFee).toFixed(8));
      const exitTs = trade.exit_ts_ms || (trade.exit_ts ? new Date(trade.exit_ts).getTime() : (trade.closed_at ? new Date(trade.closed_at).getTime() : stableFallbackTs - idx * 60000));
      list.push({
        id: `closed-${trade.id || trade.symbol}-${exitTs}-${idx}`,
        outcome: 'allowed',
        verdictStatus: isWin ? 'allowed' : 'warning',
        verdictLabel: isWin ? 'CLOSED WIN' : 'CLOSED LOSS',
        isRoutine: false,
        stageNum: '6',
        stage: '6. Exit',
        symbol: trade.symbol,
        direction: trade.direction,
        title: `Closed (${isWin ? 'WIN' : 'LOSS'} ${fmtUSD(trade.pnl)}): ${trade.exit_reason || (isWin ? 'Target Hit' : 'Stop Loss')}`,
        reason: `${trade.entry_reason ? `Entry: ${trade.entry_reason} → ` : ''}Exit: ${trade.exit_reason || 'Standard exit'}${trade.risk_lock_reason ? ` · Lock: ${trade.risk_lock_reason}` : ''}`,
        timestamp: exitTs,
        details: {
          entryPrice: trade.entry_price,
          exitPrice: trade.exit_price,
          initialSl: trade.initial_sl,
          exitRr: trade.exit_rr,
          pnl: trade.pnl,
          fees: totalFees,
          ...(realizedFee !== 0 ? { realizedFee } : {}),
          ...(fundingFee !== 0 ? { fundingFee } : {}),
        }
      });
    });

    // 5. Relevant Engine & Scanner Diagnostic Logs
    const stratInterval = strategyConfig.scan_interval || '5m';
    const seenLogIds = new Set();
    const otherStrategyLabels = [
      config?.strategy_label,
      ...((config?.strategy_variants || []).map(v => v?.strategy_label)),
    ].filter(lbl => lbl && lbl !== stratName);

    (logs || []).forEach((log, idx) => {
      const msg = typeof log.message === 'string' ? log.message : (typeof log.msg === 'string' ? log.msg : '');
      if (!msg) return;

      const symMatch = msg.match(/\b([A-Z0-9]{2,12}USDT)\b/);
      const itemSymbol = symMatch ? symMatch[1] : 'STRATEGY';
      const isStrategyLog = msg.includes(`(${stratName})`) || msg.includes(stratName);
      const isOtherStrategyLog = !isStrategyLog && otherStrategyLabels.some(lbl => msg.includes(`(${lbl})`));
      if (isOtherStrategyLog) return;

      const isScannerDiag = msg.includes('[Scanner Diagnostic]');
      const isIntervalMatch = msg.includes(`(${stratInterval} timeframe)`) || msg.includes(`interval ${stratInterval}`) || msg.includes(`for interval ${stratInterval}`);
      const isStaticMatch = itemSymbol !== 'STRATEGY' && staticSymbols.includes(itemSymbol);

      if (!isStrategyLog && !isStaticMatch && !(isScannerDiag && isIntervalMatch)) {
        return;
      }

      const logId = log.id || `diag-${idx}-${log.ts_ms || log.timestamp || idx}`;
      if (seenLogIds.has(logId)) return;
      seenLogIds.add(logId);

      let outcome = 'waiting';
      let stageNum = '1';
      let stage = '1. Discovery';
      let title = `Engine Log: ${(log.level || 'info').toUpperCase()}`;
      let isRoutine = false;

      if (msg.includes('Candidate removed') || msg.includes('dropped from top-N watchlist')) {
        const isHardReject = msg.includes('prospective SL') || msg.includes('SL dist') || msg.includes('sl_bounds');
        outcome = isHardReject ? 'rejected' : 'waiting';
        isRoutine = !isHardReject;
        stageNum = '1';
        stage = '1. Discovery';
        const parenMatch = msg.match(/Candidate removed\s*\(([^;)]+)/i);
        const dropCause = parenMatch ? parenMatch[1].trim() : '';
        title = dropCause ? `Candidate Removed: ${itemSymbol} — ${dropCause}` : `Candidate Removed: ${itemSymbol}`;
      } else if (msg.includes('pre-filtered: prospective SL distance') || msg.includes('sl_out_of_bounds') || msg.includes('Lookback SL') || msg.includes('SL distance') || msg.includes('Invalid SL')) {
        outcome = 'rejected';
        stageNum = '3';
        stage = '3. Risk & SL';
        title = `SL Bounds Rejected: ${itemSymbol}`;
      } else if (msg.includes('[Decision]') && (msg.includes('Warmup') || msg.includes('candles'))) {
        outcome = 'rejected';
        stageNum = '1';
        stage = '1. Discovery';
        title = `Warmup Skipped: ${itemSymbol}`;
      } else if (msg.includes('Entry skipped') || msg.includes('Entry Rejected') || msg.includes('rejected') || msg.includes('anti-whipsaw') || msg.includes('Cooldown') || msg.includes('Fee Drag')) {
        outcome = 'rejected';
        stageNum = '3';
        stage = '3. Risk & SL';
        const skipMatch = msg.match(/Entry skipped\s*-\s*(.+?)(?:\.(?:\s|$)|$)/i);
        const rawSkipCause = skipMatch ? skipMatch[1].trim() : '';
        const skipCause = rawSkipCause.length > 108
          ? `${rawSkipCause.slice(0, 107).replace(/[,;:\s(]+$/, '')}…`
          : rawSkipCause;
        title = skipCause ? `Entry Skipped: ${itemSymbol} — ${skipCause}` : `Entry Skipped: ${itemSymbol}`;
      } else if (msg.includes('disallowed by entry_side') || msg.includes('entry_side')) {
        outcome = 'rejected';
        stageNum = '2';
        stage = '2. Signals';
        title = `Direction Disallowed: ${itemSymbol}`;
      } else if (msg.includes('skipped: momentum') && msg.includes('below threshold')) {
        outcome = 'waiting';
        stageNum = '1';
        stage = '1. Discovery';
        title = `Velocity Below Threshold: ${itemSymbol}`;
        isRoutine = true;
      } else if (msg.includes('skipped: insufficient candles')) {
        outcome = 'waiting';
        stageNum = '1';
        stage = '1. Discovery';
        title = `Warming Candles: ${itemSymbol}`;
        isRoutine = true;
      } else if (log.level === 'error' || log.level === 'warn') {
        outcome = 'rejected';
        stageNum = '3';
        stage = '3. Risk & SL';
        title = `Risk / Engine Alert: ${itemSymbol}`;
      }

      const logTs = log.ts_ms || (log.timestamp ? new Date(log.timestamp).getTime() : (log.ts ? new Date(log.ts).getTime() : stableFallbackTs));

      list.push({
        id: logId,
        outcome,
        isRoutine,
        stageNum,
        stage,
        symbol: itemSymbol,
        title,
        reason: msg.replace(/\[(Scanner Diagnostic|Scanner|Decision|MomentumScannerService|Execution)\]\s*/g, ''),
        timestamp: logTs,
        details: log
      });
    });

    return list;
  }, [
    config?.strategy_label, config?.strategy_variants,
    stratName, strategyConfig.scan_interval, strategyTrades, logs,
    staticSymbols, stableFallbackTs
  ]);

  const closedAndLogReasons = useMemo(() => {
    if (isBalancedOrCleaner && activeTab !== 'decisions') return [];
    return buildClosedAndLogReasons();
  }, [isBalancedOrCleaner, activeTab, buildClosedAndLogReasons]);

  const strategyReasons = useMemo(() => {
    if (isBalancedOrCleaner && activeTab !== 'decisions') return [];
    return [...liveStrategyReasons, ...closedAndLogReasons].sort((a, b) => b.timestamp - a.timestamp);
  }, [isBalancedOrCleaner, activeTab, liveStrategyReasons, closedAndLogReasons]);

  const recentSkipItems = useMemo(() => {
    const cutoff = (lastAuthoritativeUpdateTs || stableFallbackTs || Date.now()) - 15 * 60 * 1000;
    const seen = new Set();
    const out = [];
    for (const r of strategyReasons) {
      if (
        r.outcome === 'rejected' &&
        !r.isRoutine &&
        r.symbol &&
        (r.symbol !== 'STRATEGY' || r.stageNum === '3') &&
        r.symbol !== '---' &&
        r.stageNum !== '6' &&
        r.timestamp >= cutoff
      ) {
        const escapedSymbol = String(r.symbol).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const cleaned = String(r.reason || r.title || '')
          .replace(new RegExp(`^${escapedSymbol}\\s*(?:\\([^)]*\\))?:?\\s*`, 'i'), '')
          .replace(/^(Candidate removed|Entry skipped)\s*[-:]\s*/i, '')
          .replace(/^Rejected:\s*/i, '')
          .replace(/^(Green|Red)\s+bar\s+count\s+is\s+(\d+)\s*\(Entry Window:\s*([^)]+)\)/i, '$1 bar #$2 (win $3)')
          .trim();
        const shortReason = cleaned.length > 72 ? `${cleaned.slice(0, 69)}...` : (cleaned || r.title);
        const dedupKey = `${r.symbol}:${shortReason}`;
        if (!seen.has(dedupKey)) {
          seen.add(dedupKey);
          out.push({ id: r.id, symbol: r.symbol, shortReason, stageNum: r.stageNum, timestamp: r.timestamp });
          if (out.length >= 3) break;
        }
      }
    }
    return out;
  }, [strategyReasons, lastAuthoritativeUpdateTs, stableFallbackTs]);

  const recentSkipEvent = recentSkipItems[0] || null;

  const narrative = useMemo(() => buildStrategyNarrative({
    isStrategyPaused,
    effectiveGate,
    effectiveReason,
    gateUpdatedAt: stratGate.updatedAt,
    timeframeDebugItems,
    strategyActiveTrades,
    bestOpp,
    entryMet,
    firedCount,
    signalsCount,
    strategyConfig,
    isStaticWatchlist,
    staticSymbols,
    lastScanTs,
    streamAgeSec: '0.0',
    recentSkipEvent,
    activeStage3Block: focusedStage3Block,
    closedTrades: sessionClosedTrades,
    nowMs: lastScanTs || undefined,
    otherStrategyTrade: focusedOtherStrategyTrade,
    formatTimeAgo,
    formatClockTime,
  }), [
    isStrategyPaused, effectiveGate, effectiveReason, stratGate.updatedAt,
    timeframeDebugItems, strategyActiveTrades, bestOpp, entryMet, firedCount,
    signalsCount, strategyConfig, isStaticWatchlist, staticSymbols, lastScanTs,
    recentSkipEvent, focusedStage3Block, sessionClosedTrades, focusedOtherStrategyTrade, formatTimeAgo, formatClockTime
  ]);

  const reasonOutcomeCounts = useMemo(() => {
    const counts = { all: 0, allowed: 0, rejected: 0, waiting: 0, routineHidden: 0 };
    for (const r of strategyReasons) {
      if (hideRoutineMisses && r.isRoutine) {
        counts.routineHidden++;
        continue;
      }
      counts.all++;
      if (r.outcome === 'allowed') counts.allowed++;
      else if (r.outcome === 'rejected') counts.rejected++;
      else counts.waiting++;
    }
    return counts;
  }, [strategyReasons, hideRoutineMisses]);

  const availableReasonSymbols = useMemo(() => {
    const set = new Set();
    for (const r of strategyReasons) {
      if (r.symbol && r.symbol !== '---') set.add(r.symbol);
    }
    return Array.from(set).sort();
  }, [strategyReasons]);

  const filteredReasons = useMemo(() => {
    const q = reasonsSearch.trim().toLowerCase();
    return strategyReasons.filter(r => {
      if (hideRoutineMisses && r.isRoutine) return false;
      if (reasonsOutcome !== 'all' && r.outcome !== reasonsOutcome) return false;
      if (reasonsStage !== 'all' && r.stageNum !== reasonsStage) return false;
      if (reasonsSymbol !== 'all' && r.symbol !== reasonsSymbol) return false;
      if (q) {
        const hit =
          (r.symbol && r.symbol.toLowerCase().includes(q)) ||
          (r.title && r.title.toLowerCase().includes(q)) ||
          (r.reason && r.reason.toLowerCase().includes(q)) ||
          (r.stage && r.stage.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  }, [strategyReasons, hideRoutineMisses, reasonsOutcome, reasonsStage, reasonsSymbol, reasonsSearch]);

  const groupedStories = useMemo(() => {
    if (reasonsViewMode !== 'story') return [];
    const map = new Map();
    for (const item of filteredReasons) {
      const key = item.symbol || 'STRATEGY';
      if (!map.has(key)) {
        map.set(key, {
          symbol: key,
          events: [],
          latestTs: item.timestamp,
          latestOutcome: item.outcome,
          latestVerdictStatus: item.verdictStatus || item.outcome,
          latestVerdictLabel: item.verdictLabel,
        });
      }
      const g = map.get(key);
      g.events.push(item);
      if (item.timestamp > g.latestTs) {
        g.latestTs = item.timestamp;
        g.latestOutcome = item.outcome;
        g.latestVerdictStatus = item.verdictStatus || item.outcome;
        g.latestVerdictLabel = item.verdictLabel;
      }
    }
    return Array.from(map.values()).sort((a, b) => b.latestTs - a.latestTs);
  }, [filteredReasons, reasonsViewMode]);

  const selectedTrade = useMemo(() => {
    return (strategyActiveTrades || []).find(t => t.id === selectedTradeId || t.symbol === selectedTradeId);
  }, [strategyActiveTrades, selectedTradeId]);

  const handleCloseTrade = async (symbol) => {
    try {
      await sessionAPI.closeTrade(symbol);
      setSelectedTradeId(null);
      useTradingStore.getState().addAlert({ level: 'success', title: 'Liquidation Started', message: `Manual closure request for ${symbol} sent to exchange.` });
    } catch (e) {
      useTradingStore.getState().addAlert({ level: 'error', title: 'Closure Failed', message: e?.response?.data?.message || e.message || 'Could not close position.' });
    }
  };

  // Manual Kline Backfill / Sync Action
  const handleSyncTimeframe = async (tf, targetSymbol) => {
    const symbol = targetSymbol || bestOpp.symbol;
    if (!symbol || symbol === '---' || !tf) return;

    setSyncingTfMap(prev => ({ ...prev, [tf]: true }));
    try {
      const res = await sessionAPI.backfillKlines(symbol, tf);
      const data = res?.data;

      useTradingStore.getState().addAlert({
        level: data?.isWarmupComplete ? 'success' : 'info',
        title: data?.isWarmupComplete ? 'Warmup Complete' : 'Timeframe Synced',
        message: data?.message || `Synced ${tf} candles for ${symbol}.`
      });
    } catch (err) {
      const msg = err.response?.data?.message || err.message || 'Failed to sync candles.';
      useTradingStore.getState().addAlert({
        level: 'warn',
        title: 'Sync Notice',
        message: msg
      });
    } finally {
      setSyncingTfMap(prev => ({ ...prev, [tf]: false }));
    }
  };

  // Batch sync all evaluation timeframes for current strategy
  const handleBatchSyncTimeframes = async () => {
    const symbol = bestOpp.symbol;
    if (!symbol || symbol === '---') return;

    setIsBatchSyncing(true);
    try {
      const scanTf = strategyConfig.scan_interval || '1m';
      const timeframes = new Set([scanTf]);
      const enabled = [
        ...(strategyConfig.enabled_signals || []),
        ...(strategyConfig.exit_signals || []),
        ...(strategyConfig.trigger_candle_exit_enabled ? ['trigger_candle_exit'] : []),
      ];

      if (strategyConfig.sl_lookback_timeframe && strategyConfig.sl_lookback_timeframe !== 'default') {
        timeframes.add(strategyConfig.sl_lookback_timeframe);
      }

      for (const sig of enabled) {
        let baseSig = sig;
        const lastUnderscore = sig.lastIndexOf('_');
        if (lastUnderscore > 0) {
          const potentialBase = sig.substring(0, lastUnderscore);
          baseSig = potentialBase;
        }
        const rawTf = (strategyConfig.signal_timeframes || {})[sig] || (strategyConfig.signal_timeframes || {})[baseSig];
        const tf = (!rawTf || rawTf === 'default') ? scanTf : rawTf;
        timeframes.add(tf);
      }

      for (const tf of timeframes) {
        await handleSyncTimeframe(tf, symbol);
      }
    } finally {
      setIsBatchSyncing(false);
    }
  };

  // Separated Live Candidate Chips vs Trade Entry Snapshots (including In-Position open trade snapshots)
  const { liveCandidateChips, openSnapshotChips, closedSnapshotChips, allSnapshotChips } = useMemo(() => {
    const seenLive = new Set();
    const live = [];
    const nowCheck = lastAuthoritativeUpdateTs || stableFallbackTs || Date.now();
    const onScannerSet = new Set(proximityLeaderboard.map(o => o.symbol));

    const getCooldownBadge = (sym, oppLastUpdate) => {
      const block = activeStage3BlockBySymbol.get(sym);
      if (!isStage3BlockActive(block, nowCheck, oppLastUpdate)) return null;
      const remSec = block.expiresAt > nowCheck ? Math.ceil((block.expiresAt - nowCheck) / 1000) : null;
      const isCooldown = /cooldown|anti-whipsaw/i.test(block.reason);
      return {
        label: isCooldown ? (remSec ? `Cooldown ${remSec}s` : 'Cooldown') : 'Stage 3 Block',
        reason: block.reason
      };
    };

    for (const t of strategyActiveTrades) {
      if (!seenLive.has(t.symbol)) {
        const inScanner = onScannerSet.has(t.symbol);
        seenLive.add(t.symbol);
        live.push({
          symbol: t.symbol,
          focusKey: inScanner ? t.symbol : `trade:${t.id}`,
          tag: 'In Pos',
          tone: 'text-green',
          title: `Open ${t.direction || 'LONG'} position (Exit Monitor)`
        });
      }
    }

    const maxStatic = showAllStaticSymbols ? staticSymbols.length : 8;
    for (const sym of staticSymbols.slice(0, maxStatic)) {
      if (!seenLive.has(sym)) {
        seenLive.add(sym);
        const info = staticSymbolStatuses[sym];
        const block = getCooldownBadge(sym, info?.opp?.lastUpdate);
        const otherTrade = info?.otherTrade || otherStrategyActiveTradeBySymbol.get(sym) || null;
        const baseLabel = info?.label || 'Static';
        const otherLabel = otherTrade
          ? `Held (${otherTrade.direction || 'OPEN'})`
          : null;
        const otherTitle = otherTrade
          ? `Open ${otherTrade.direction || 'OPEN'} position held by ${otherTrade.strategy_label || 'another strategy'} — entries on ${sym} pause until closed`
          : undefined;
        live.push({
          symbol: sym,
          focusKey: sym,
          tag: otherLabel
            ? `${otherLabel} · ${baseLabel}`
            : (block ? `${block.label} · ${baseLabel}` : baseLabel),
          tone: otherLabel || block
            ? 'text-amber'
            : (info?.state === 'TRIGGERED' ? 'text-green' : info?.state === 'EVALUATING' ? 'text-accent' : 'text-dim'),
          title: otherTitle || block?.reason || undefined
        });
      }
    }

    for (const opp of proximityLeaderboard.slice(0, 8)) {
      if (!seenLive.has(opp.symbol)) {
        seenLive.add(opp.symbol);
        const block = getCooldownBadge(opp.symbol, opp.lastUpdate);
        const otherTrade = otherStrategyActiveTradeBySymbol.get(opp.symbol) || null;
        const rankMeta = formatCandidateRankMeta(opp);
        const proxTag = opp.signalResult?.allFired ? 'Fired' : `${opp.proximity ?? 0}%`;
        const rankChipSuffix = rankMeta.hasRankData && rankMeta.compactLine ? ` · ${rankMeta.compactLine}` : '';
        const otherLabel = otherTrade ? `Held (${otherTrade.direction || 'OPEN'})` : null;
        const otherTitle = otherTrade
          ? `Open ${otherTrade.direction || 'OPEN'} position held by ${otherTrade.strategy_label || 'another strategy'} — entries on ${opp.symbol} pause until closed`
          : undefined;
        const rankTitle = rankMeta.hasRankData
          ? [rankMeta.tierLabel, rankMeta.summaryLine].filter(Boolean).join(' · ')
          : undefined;
        const chipTone = otherLabel || block
          ? 'text-amber'
          : rankMeta.hasRankData && rankMeta.tier <= 2
            ? (rankMeta.tier === 0 ? 'text-red' : 'text-amber')
            : (opp.signalResult?.allFired ? 'text-green' : opp.proximity >= 80 ? 'text-accent' : 'text-dim');
        live.push({
          symbol: opp.symbol,
          focusKey: opp.symbol,
          tag: otherLabel
            ? `${otherLabel} · ${proxTag}`
            : (block ? `${block.label} · ${proxTag}` : `${proxTag}${rankChipSuffix}`),
          tone: chipTone,
          title: otherTitle || block?.reason || rankTitle || undefined
        });
      }
    }

    // In-Position trade entry snapshots (never restricted to closed trades — all open positions can be inspected)
    const openSnaps = [];
    for (const t of strategyActiveTrades) {
      if (!t?.symbol) continue;
      const pnlVal = Number(t.pnl || 0);
      openSnaps.push({
        symbol: t.symbol,
        tradeId: String(t.id),
        focusKey: `snapshot:${t.id}`,
        status: 'open',
        tag: pnlVal !== 0 ? `In Pos · ${fmtUSD(pnlVal)}` : 'In Pos',
        tone: pnlVal >= 0 ? 'text-green' : 'text-red',
        title: `In-Position entry snapshot captured when ${t.symbol} (${t.direction || 'LONG'}) opened`
      });
    }

    // Closed historical trade entry snapshots
    const closedSnaps = [];
    for (const t of strategyTrades) {
      if (closedSnaps.length >= 12) break;
      if (!t?.symbol) continue;
      if (!t.entry_signal_snapshot?.signalResult && !(Number(t.entry_price) > 0)) continue;
      const isWin = Number(t.pnl || 0) >= 0;
      closedSnaps.push({
        symbol: t.symbol,
        tradeId: String(t.id),
        focusKey: `snapshot:${t.id}`,
        status: 'closed',
        tag: `${isWin ? 'Win' : 'Loss'} ${fmtUSD(t.pnl || 0)}`,
        tone: isWin ? 'text-green' : 'text-red',
        title: `Historical closed trade entry snapshot (${t.exit_reason || t.status || 'CLOSED'})`
      });
    }

    return {
      liveCandidateChips: live,
      openSnapshotChips: openSnaps,
      closedSnapshotChips: closedSnaps,
      allSnapshotChips: [...openSnaps, ...closedSnaps],
    };
  }, [
    strategyActiveTrades,
    strategyTrades,
    staticSymbols,
    showAllStaticSymbols,
    staticSymbolStatuses,
    proximityLeaderboard,
    activeStage3BlockBySymbol,
    otherStrategyActiveTradeBySymbol,
    lastAuthoritativeUpdateTs,
    stableFallbackTs
  ]);

  const visibleSnapshotChips = useMemo(() => {
    if (snapshotStatusFilter === 'open') return openSnapshotChips;
    if (snapshotStatusFilter === 'closed') return closedSnapshotChips;
    return allSnapshotChips;
  }, [snapshotStatusFilter, openSnapshotChips, closedSnapshotChips, allSnapshotChips]);

  const handleSelectInspectScope = useCallback((nextScope) => {
    setInspectScope(nextScope);
    if (nextScope === 'snapshots') {
      const targetList = snapshotStatusFilter === 'open'
        ? openSnapshotChips
        : snapshotStatusFilter === 'closed'
          ? closedSnapshotChips
          : allSnapshotChips;
      const alreadyOnVisibleSnapshot = targetList.some(c => c.focusKey === selectedFocusSymbol);
      if (!alreadyOnVisibleSnapshot && targetList.length > 0) {
        setSelectedFocusSymbol(targetList[0].focusKey);
      }
    } else {
      if (selectedFocusSymbol?.startsWith('snapshot:')) {
        const snapTradeId = selectedFocusSymbol.slice(9);
        const matchingActive = strategyActiveTrades.find(t => String(t.id) === snapTradeId);
        if (matchingActive) {
          const liveChip = liveCandidateChips.find(c => c.symbol === matchingActive.symbol);
          setSelectedFocusSymbol(liveChip ? liveChip.focusKey : matchingActive.symbol);
          setRotationMode('pinned');
          setLastRotationReason(`Pinned on ${matchingActive.symbol}`);
        } else {
          setSelectedFocusSymbol(null);
          setRotationMode('auto');
          setRotationNextSwitchAt(Date.now() + ROTATION_INTERVAL_SEC * 1000);
        }
      }
    }
    scrollToInspectLive();
  }, [snapshotStatusFilter, openSnapshotChips, closedSnapshotChips, allSnapshotChips, selectedFocusSymbol, strategyActiveTrades, liveCandidateChips, scrollToInspectLive]);

  const handleSetRotationMode = useCallback((nextMode) => {
    if (inspectScope === 'snapshots' && nextMode !== 'pinned') {
      setInspectScope('live');
    }
    if (nextMode === 'pinned') {
      const sym = bestOpp?.symbol && bestOpp.symbol !== '---' ? bestOpp.symbol : null;
      if (sym) {
        setSelectedFocusSymbol(prev => prev || sym);
        setLastRotationReason(`Pinned on ${sym.replace('USDT', '')} · Auto-rotation paused`);
      }
      setRotationMode('pinned');
      return;
    }
    setSelectedFocusSymbol(null);
    setRotationMode(nextMode);
    if (nextMode === 'auto' && rotatableLivePool[0]) {
      const top = rotatableLivePool[0];
      const rankSuffix = top.rankSummary ? ` · ${top.rankSummary}` : '';
      setAutoHeldSymbol(top.symbol);
      setLastRotationReason(
        top.inPos
          ? 'Active open position'
          : `Top #1 (${top.proximity}%${rankSuffix})`
      );
    } else if (nextMode === 'cycle' && rotatableLivePool.length > 0) {
      const curIdx = rotatableLivePool.findIndex(item => item.symbol === bestOpp?.symbol);
      const startIdx = curIdx >= 0 ? curIdx : 0;
      setAutoHeldSymbol(rotatableLivePool[startIdx].symbol);
      setLastRotationReason(`Auto-cycling (${startIdx + 1}/${rotatableLivePool.length})`);
    }
    setRotationNextSwitchAt(Date.now() + ROTATION_INTERVAL_SEC * 1000);
  }, [inspectScope, bestOpp?.symbol, rotatableLivePool]);

  const handleCycleNextCandidate = useCallback(() => {
    const pool = rotatableLivePoolRef.current;
    if (!pool || pool.length === 0) return;
    const currSym = bestOpp?.symbol;
    const idx = pool.findIndex(item => item.symbol === currSym);
    const nextIdx = idx >= 0 ? (idx + 1) % pool.length : 0;
    const nextItem = pool[nextIdx];
    if (rotationMode === 'pinned') {
      setSelectedFocusSymbol(nextItem.symbol);
      setLastRotationReason(`Manually stepped (${nextIdx + 1}/${pool.length})`);
    } else {
      setSelectedFocusSymbol(null);
      setAutoHeldSymbol(nextItem.symbol);
      setLastRotationReason(`Stepped to ${nextItem.symbol.replace('USDT', '')} (${nextIdx + 1}/${pool.length})`);
      setRotationNextSwitchAt(Date.now() + ROTATION_INTERVAL_SEC * 1000);
    }
  }, [bestOpp?.symbol, rotationMode]);

  const handleSelectNearestCandidate = useCallback((symbol, reasonLabel = '') => {
    if (!symbol) return;
    if (inspectScope === 'snapshots') {
      setInspectScope('live');
    }
    setSelectedFocusSymbol(symbol);
    setRotationMode('pinned');
    setLastRotationReason(
      reasonLabel
        ? `${symbol.replace('USDT', '')} · ${reasonLabel}`
        : `Pinned on ${symbol.replace('USDT', '')}`
    );
  }, [inspectScope]);

  const rotationMeta = useMemo(() => {
    const pool = rotatableLivePool;
    const currSym = bestOpp?.symbol;
    const currIdx = Math.max(0, pool.findIndex(item => item.symbol === currSym));
    let pendingNext = null;
    if (rotationMode === 'cycle' && pool.length > 1) {
      const nextItem = pool[(currIdx + 1) % pool.length];
      pendingNext = {
        symbol: nextItem.symbol,
        willSwitch: nextItem.symbol !== currSym,
        reason: nextItem.inPos ? 'In Pos' : `${nextItem.proximity}%${nextItem.compactRank ? ` · ${nextItem.compactRank}` : ''}`,
      };
    } else if (rotationMode === 'auto' && pool.length > 0) {
      const top = pool[0];
      if (top.symbol !== currSym) {
        pendingNext = {
          symbol: top.symbol,
          willSwitch: true,
          reason: top.inPos
            ? 'active position'
            : top.fired
              ? `signal fired${top.compactRank ? ` · ${top.compactRank}` : ''}`
              : `rank #1 · ${top.proximity}%${top.compactRank ? ` · ${top.compactRank}` : ''}`,
        };
      }
    }
    return { poolSize: pool.length, currentIndex: currIdx, pendingNext };
  }, [rotatableLivePool, bestOpp?.symbol, rotationMode]);

  const handleSelectSnapshotStatusFilter = useCallback((nextStatus) => {
    setSnapshotStatusFilter(nextStatus);
    const nextList = nextStatus === 'open'
      ? openSnapshotChips
      : nextStatus === 'closed'
        ? closedSnapshotChips
        : allSnapshotChips;
    const stillVisible = nextList.some(c => c.focusKey === selectedFocusSymbol);
    if (!stillVisible && nextList.length > 0) {
      setSelectedFocusSymbol(nextList[0].focusKey);
    }
    scrollToInspectLive();
  }, [openSnapshotChips, closedSnapshotChips, allSnapshotChips, selectedFocusSymbol, scrollToInspectLive]);

  const matchingOpenTradeForSymbol = useMemo(() => {
    if (!bestOpp?.symbol || bestOpp.symbol === '---') return null;
    if (selectedFocusSymbol?.startsWith('snapshot:')) {
      const tid = selectedFocusSymbol.slice(9);
      const byId = strategyActiveTrades.find(t => String(t.id) === tid);
      if (byId) return byId;
    }
    return strategyActiveTrades.find(t => t.symbol === bestOpp.symbol) || null;
  }, [bestOpp?.symbol, selectedFocusSymbol, strategyActiveTrades]);

  const gaugeModeSwitchAction = useMemo(() => {
    if (!matchingOpenTradeForSymbol) return null;

    if (focusedTradeForGauge) {
      return (
        <button
          type="button"
          onClick={() => {
            setInspectScope('snapshots');
            setSelectedFocusSymbol(`snapshot:${matchingOpenTradeForSymbol.id}`);
            scrollToInspectLive();
          }}
          className="px-2 py-0.5 rounded-md border border-accent/40 bg-accent/10 hover:bg-accent/20 text-[10px] font-mono font-semibold text-accent transition-colors cursor-pointer whitespace-nowrap"
          title="Inspect the captured Entry Conditions Snapshot for this open position"
        >
          <span data-micro="50">Entry </span>Snap<span data-micro="50">shot</span>
        </button>
      );
    }

    if (isExplicitSnapshotFocus && String(bestOpp?.snapshotTradeId) === String(matchingOpenTradeForSymbol.id)) {
      const liveChip = liveCandidateChips.find(c => c.symbol === matchingOpenTradeForSymbol.symbol);
      return (
        <button
          type="button"
          onClick={() => {
            setInspectScope('live');
            setSelectedFocusSymbol(liveChip ? liveChip.focusKey : matchingOpenTradeForSymbol.symbol);
            scrollToInspectLive();
          }}
          className="px-2 py-0.5 rounded-md border border-green/40 bg-green/10 hover:bg-green/20 text-[10px] font-mono font-semibold text-green transition-colors cursor-pointer whitespace-nowrap"
          title="Return to live Exit Conditions monitoring for this open position"
        >
          Live Exit Monitor →
        </button>
      );
    }

    return null;
  }, [matchingOpenTradeForSymbol, focusedTradeForGauge, isExplicitSnapshotFocus, bestOpp?.snapshotTradeId, liveCandidateChips, scrollToInspectLive]);

  const riskPerTradePct = Number(strategyConfig.risk_pct_per_trade ?? 1.0);
  const riskBaseBal = Number(storeBalance || startingBal || 0);
  const riskPerTradeUsdt = (riskBaseBal * riskPerTradePct) / 100;
  const riskPerTradeFormatted = riskPerTradeUsdt >= 10
    ? `$${riskPerTradeUsdt.toFixed(0)}/tr`
    : `$${riskPerTradeUsdt.toFixed(2)}/tr`;

  const displayedTimelineReasons = useMemo(() => {
    return filteredReasons.slice(0, visibleReasonsLimit);
  }, [filteredReasons, visibleReasonsLimit]);

  const displayedLogItems = useMemo(() => {
    return reasonsViewMode === 'timeline'
      ? displayedTimelineReasons
      : groupedStories.flatMap(g => g.events);
  }, [reasonsViewMode, displayedTimelineReasons, groupedStories]);

  const handleCopyLogScope = useCallback(async (scope) => {
    const targetItems = scope === 'all'
      ? strategyReasons
      : scope === 'filtered'
        ? filteredReasons
        : displayedLogItems;

    if (!targetItems || targetItems.length === 0) return;

    const scopeLabel = scope === 'all'
      ? 'all'
      : scope === 'filtered'
        ? 'filtered'
        : 'visible';

    try {
      const text = formatDecisionLogsForCopy(targetItems, {
        strategyLabel: s?.strategy_label || 'Strategy',
        scope: scopeLabel,
        totalAvailable: strategyReasons.length,
        filters: scope === 'all'
          ? undefined
          : {
              outcome: reasonsOutcome,
              stage: reasonsStage,
              symbol: reasonsSymbol,
              search: reasonsSearch.trim() || undefined,
              hideRoutineMisses,
              viewMode: reasonsViewMode,
              visibleLimit: scope === 'visible' && reasonsViewMode === 'timeline' ? visibleReasonsLimit : undefined,
            },
      });
      await navigator.clipboard.writeText(text);
      setCopiedLogScope(scope);
      setTimeout(() => setCopiedLogScope(prev => (prev === scope ? null : prev)), 1800);
      useTradingStore.getState().addAlert({
        level: 'success',
        title: 'Logs Copied',
        message: `Copied ${targetItems.length} ${scopeLabel} log entr${targetItems.length === 1 ? 'y' : 'ies'} to clipboard.`,
      });
    } catch (e) {
      console.warn('Bulk copy logs failed', e);
      useTradingStore.getState().addAlert({
        level: 'error',
        title: 'Copy Failed',
        message: 'Unable to write decision logs to clipboard.',
      });
    }
  }, [
    strategyReasons, filteredReasons, displayedLogItems, s?.strategy_label,
    reasonsOutcome, reasonsStage, reasonsSymbol, reasonsSearch,
    hideRoutineMisses, reasonsViewMode, visibleReasonsLimit
  ]);

  // Shared display values for both the KPI strip and the diagnostic snapshot.
  const coldUnhydrated = !initialStatusLoaded && !rawLastAuthoritativeUpdateTs || isEngineSwitching;
  const cachedVarPnl = lastKnownPnl?.variants?.[s?.strategy_label];
  const rawActivePnl = Number(s?.activePnl || 0);
  const liveTradesPnl = strategyActiveTrades.reduce((acc, t) => acc + (Number(t?.pnl) || 0), 0);
  const effectiveActivePnl = rawActivePnl !== 0
    ? rawActivePnl
    : (liveTradesPnl !== 0
        ? liveTradesPnl
        : ((showResumingFeedback || activeTradeCount > 0) ? (Number(cachedVarPnl?.activePnl) || 0) : 0));
  const rawTotalPnl = Number(s?.totalPnl || 0);
  const effectiveTotalPnl = rawTotalPnl !== 0
    ? rawTotalPnl
    : (Number(cachedVarPnl?.totalPnl) || (stratPerformance.sumPnl + effectiveActivePnl));
  const rawRealizedPnl = s?.realizedPnl !== undefined && s?.realizedPnl !== null
    ? Number(s.realizedPnl)
    : (effectiveTotalPnl - effectiveActivePnl);
  const effectiveRealizedPnl = rawRealizedPnl !== 0
    ? rawRealizedPnl
    : (Number(cachedVarPnl?.realizedPnl) || (effectiveTotalPnl - effectiveActivePnl));
  const rawRiskPct = Number(s?.totalRiskPct || 0);
  const effectiveRiskPct = rawRiskPct > 0
    ? rawRiskPct
    : ((showResumingFeedback || activeTradeCount > 0)
        ? (Number(cachedVarPnl?.totalRiskPct) || Number(lastKnownPnl?.totalRiskPct) || 0)
        : 0);
  const expectedEntries = Math.max(Number(s?.entryCount || 0), Number(cachedVarPnl?.entryCount || 0));
  const expectedHits = Math.max(Number(s?.hitCount || 0), Number(cachedVarPnl?.hitCount || 0));
  const perfHistoryLoading = coldUnhydrated || (historyLoading && stratPerformance.total === 0 && (expectedEntries > 0 || !initialStatusLoaded));
  const displayTotalTrades = stratPerformance.total > 0 ? stratPerformance.total : expectedEntries;
  const displayWins = stratPerformance.total > 0 ? stratPerformance.wins : expectedHits;
  const displayLosses = stratPerformance.total > 0 ? stratPerformance.losses : Math.max(0, expectedEntries - expectedHits);
  const displayHitRate = stratPerformance.total > 0
    ? stratPerformance.hitRate
    : (expectedEntries > 0 ? Math.min(100, Math.max(0, (expectedHits / expectedEntries) * 100)) : 0);

  const handleExportStrategyDiagnostics = async (action) => {
    const downloading = action === 'download';
    try {
      // Reduced views purposely defer decision parsing. Build it on demand,
      // without opening a tab or triggering a refresh that could change focus.
      const decisions = [...liveStrategyReasons, ...buildClosedAndLogReasons()]
        .sort((a, b) => b.timestamp - a.timestamp);
      const capturedAt = new Date();
      const text = formatStrategyDetailDiagnostic({
        capturedAt,
        strategyLabel: stratName,
        isVariant,
        config: strategyConfig,
        inspectedConfig: diagnosticStrategyConfig,
        runtime: {
          tradingMode: activeTradingMode, sessionActive, sessionPaused,
          strategyPaused: Boolean(isStrategyPaused), gateState: effectiveGate,
          gateReason: effectiveReason, gateUpdatedAt: stratGate.updatedAt,
          wsStatus, isSyncing, isSyncingOnResume, isThrottled, isEngineSwitching,
          initialStatusLoaded, historyLoading, lastScanTs,
          lastAuthoritativeUpdateTs: rawLastAuthoritativeUpdateTs || null,
        },
        view: {
          activeTab, inspectScope, isInspectingSnapshot, selectedFocusSymbol,
          focusedTradeId: focusedTradeForGauge?.id ?? bestOpp?.snapshotTradeId ?? null,
          snapshotStatusFilter, rotationMode, rotationReason: lastRotationReason,
          rotationMeta, viewMode, ruleFilter: rulesMobileSection,
        },
        focusedCandidate: bestOpp,
        candidates: proximityLeaderboard.length ? proximityLeaderboard : strategyScannerResults,
        watchlist: {
          type: isStaticWatchlist ? 'static' : 'dynamic', staticSymbols,
          staticSymbolStatuses: Object.fromEntries(Object.entries(staticSymbolStatuses).map(
            ([symbol, status]) => [symbol, { state: status.state, label: status.label, occupiedByOtherStrategy: Boolean(status.otherTrade) }]
          )),
          regime: regimeInfo,
        },
        pipeline: {
          stage: currentLifecycleStage, milestones: journeyMilestones,
          conditionFormula, scanMet, entryMet, firedCount, signalsCount,
          focusedStage3Block, antiWhipsawLocks: evaluateStrategyAntiWhipsawLocks(
            strategyConfig, sessionClosedTrades, lastScanTs || undefined, activeTradingMode
          ),
          counterpartAntiWhipsaw,
          otherStrategyPosition: focusedOtherStrategyTrade
            ? { symbol: focusedOtherStrategyTrade.symbol, direction: focusedOtherStrategyTrade.direction, status: focusedOtherStrategyTrade.status }
            : null,
        },
        rules: rulesDiagnostics,
        timeframes: timeframeDebugItems,
        narrative,
        performance: {
          ...stratPerformance, startingBalance: startingBal,
          balance: storeBalance,
          displayedKpis: {
            activePnl: effectiveActivePnl, totalPnl: effectiveTotalPnl,
            realizedPnl: effectiveRealizedPnl, totalRiskPct: effectiveRiskPct,
            totalTrades: displayTotalTrades, wins: displayWins, losses: displayLosses,
            winRate: displayHitRate, coldUnhydrated, perfHistoryLoading,
            maxOpenTrades: strategyConfig.max_open_trades || 3,
            maxTotalRiskPct: strategyConfig.max_total_risk_pct || 5,
          },
          rawStrategyStats: { activePnl: s.activePnl, totalPnl: s.totalPnl, realizedPnl: s.realizedPnl, totalRiskPct: s.totalRiskPct },
          openTradeCount: activeTradeCount, riskPerTradePct, riskPerTradeUsdt,
          activePositions: activePositionsSummary,
        },
        positions: strategyActiveTrades,
        closedTrades: strategyTrades,
        decisionReasons: decisions,
        loadedLogCount: logs.length,
      });
      if (downloading) {
        const filename = strategyDiagnosticFilename(stratName, capturedAt);
        if (!downloadTextFile(filename, text)) throw new Error('Download unavailable');
        useTradingStore.getState().addAlert({
          level: 'success', title: 'Diagnostic Download Started',
          message: 'Attach the JSON file to share the complete strategy snapshot.',
        });
        return;
      }
      if (!await copyTextToClipboard(text)) throw new Error('Clipboard unavailable');
      useTradingStore.getState().addAlert({
        level: 'success', title: 'Strategy Diagnostics Copied',
        message: 'Configuration, pipeline, signals, risk, positions, performance and loaded decisions copied.',
      });
    } catch (error) {
      useTradingStore.getState().addAlert({
        level: 'error', title: downloading ? 'Download Failed' : 'Copy Failed',
        message: downloading ? 'Unable to download strategy diagnostics. Please try again.' : 'Unable to copy strategy diagnostics. Please try again.',
      });
    }
  };

  return (
    <div className={cn(
      "max-w-[1300px] w-full min-w-0 overflow-x-clip mx-auto px-2 pt-2 sm:px-4 sm:pt-3 md:px-5 md:pt-4 lg:px-6 lg:pt-5",
      healthEnabled ? "pb-48 sm:pb-48 md:pb-48 lg:pb-16" : "pb-36 sm:pb-36 md:pb-36 lg:pb-16"
    )}>
      <ViewHeader
        icon={Activity}
        title={s.strategy_label}
        subTitle={`${isVariant ? 'Variant' : 'Base'} · ${strategyConfig.scan_interval || '5m'} · ${(strategyConfig.entry_side || 'both').toUpperCase()}`}
        backAction={onBack}
        sticky={false}
        hideMetrics
        mobileOneRow
        wrapTitleOnMobile
      >
        <div className="flex items-center gap-1 sm:gap-2 shrink-0 justify-end flex-nowrap">
          <CopyButton value={s.strategyId} className="p-1.5 hidden sm:inline-flex" />

          {/* Unboxed live telemetry metadata (Desktop) */}
          <div className="hidden md:flex items-center gap-2 text-[11px] font-mono text-dim px-2 shrink-0">
            <StatusBadge status={s.sessionActive} />
            {isStrategyPaused ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-amber">
                <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" />
                PAUSED
              </span>
            ) : isStrategyGated ? (
              <Tooltip content={effectiveReason || 'Scanning & new entries paused by risk guard'}>
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-amber cursor-help">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber animate-pulse shrink-0" />
                  {formatGateBadgeLabel(effectiveGate)}
                </span>
              </Tooltip>
            ) : null}
            <span className="text-dim/40" aria-hidden="true">·</span>
            <LiveStreamAge lastUpdateTs={lastAuthoritativeUpdateTs} />
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 flex-nowrap">
            {sessionActive && (
              <Tooltip content={isStrategyPaused ? "Resume Strategy Automation" : "Pause Strategy Automation"}>
                <button
                  type="button"
                  disabled={isPausing}
                  aria-busy={isPausing}
                  onClick={async () => {
                    if (isPausing) return;
                    setIsPausing(true);
                    try {
                      await onPause(s.strategy_label);
                    } finally {
                      setIsPausing(false);
                    }
                  }}
                  className={cn(
                    "px-2 sm:px-3 h-8 rounded-xl border text-[11px] font-semibold flex items-center gap-1 sm:gap-1.5 transition-all focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none shrink-0 cursor-pointer whitespace-nowrap",
                    isPausing ? "cursor-wait opacity-60 text-dim bg-surface border-border" : (
                      isStrategyPaused
                        ? "bg-green/10 text-green border-green/25 hover:bg-green/20"
                        : "bg-amber/10 text-amber border-amber/25 hover:bg-amber/20"
                    )
                  )}
                  aria-label={isPausing ? (isStrategyPaused ? "Resuming strategy..." : "Pausing strategy...") : (isStrategyPaused ? "Resume strategy" : "Pause strategy")}
                >
                  {isPausing ? <Loader2 size={12} className="animate-spin text-accent shrink-0" /> : (isStrategyPaused ? <Play size={12} fill="currentColor" className="shrink-0" /> : <Pause size={12} fill="currentColor" className="shrink-0" />)}
                  <span>{isPausing ? (isStrategyPaused ? "Resuming..." : "Pausing...") : (isStrategyPaused ? "Resume" : "Pause")}</span>
                </button>
              </Tooltip>
            )}

            <Tooltip content={isVariant ? "Edit Strategy Variant Configuration" : "Edit Base Strategy Configuration"}>
              <button
                type="button"
                onClick={onEdit}
                onMouseEnter={onEditMouseEnter}
                onFocus={onEditMouseEnter}
                className="px-2 sm:px-3 h-8 bg-surface border border-border text-text/90 hover:text-accent hover:border-accent/40 rounded-xl text-[11px] font-semibold flex items-center gap-1 sm:gap-1.5 transition-all focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none shrink-0 cursor-pointer whitespace-nowrap"
                aria-label={isVariant ? "Edit strategy variant configuration" : "Edit base strategy configuration"}
              >
                <Edit3 size={12} className="shrink-0" />
                <span className="sm:hidden">Edit</span>
                <span className="hidden sm:inline">{isVariant ? 'Edit Variant' : 'Edit Config'}</span>
              </button>
            </Tooltip>
          </div>
        </div>
      </ViewHeader>

      {/* Unboxed live telemetry metadata strip below header on mobile/small-tablet so Row 1 stays cleanly single-row */}
      <div
        data-micro={!isStrategyPaused && !isStrategyGated ? '50' : undefined}
        className="flex md:hidden items-center justify-between gap-2 px-1 mb-2 text-[10.5px] font-mono text-dim min-w-0"
      >
        <span className="truncate uppercase font-bold tracking-wider opacity-80 sm:hidden">
          {isVariant ? 'Variant' : 'Base'} · {strategyConfig.scan_interval || '5m'} · {(strategyConfig.entry_side || 'both').toUpperCase()}
        </span>
        <div className="flex items-center gap-1.5 shrink-0 sm:ml-auto">
          <StatusBadge status={s.sessionActive} />
          {isStrategyPaused ? (
            <span className="inline-flex items-center gap-1 text-[9.5px] font-bold uppercase text-amber">
              <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" />
              PAUSED
            </span>
          ) : isStrategyGated ? (
            <Tooltip content={effectiveReason || 'Scanning & new entries paused by risk guard'}>
              <span className="inline-flex items-center gap-1 text-[9.5px] font-bold uppercase text-amber cursor-help">
                <span className="w-1.5 h-1.5 rounded-full bg-amber animate-pulse shrink-0" />
                {formatGateBadgeLabel(effectiveGate)}
              </span>
            </Tooltip>
          ) : null}
          <span data-micro="25" className="text-dim/40" aria-hidden="true">·</span>
          <span data-micro="25"><LiveStreamAge lastUpdateTs={lastAuthoritativeUpdateTs} compact /></span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 mb-2">
        <Tooltip content="Copy a snapshot of this entire strategy, including all tabs and loaded decisions.">
          <button
            type="button"
            onClick={() => handleExportStrategyDiagnostics('copy')}
            aria-label="Copy Strategy Diagnostics"
            className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[32px] px-3 rounded-lg border border-border bg-surface text-xs font-semibold text-text hover:text-accent hover:border-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <Copy size={14} aria-hidden="true" />
            Copy Diagnostics
          </button>
        </Tooltip>
        <Tooltip content="Download the same complete diagnostic as a JSON file for sharing.">
          <button
            type="button"
            onClick={() => handleExportStrategyDiagnostics('download')}
            aria-label="Download Strategy Diagnostics"
            className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[32px] px-3 rounded-lg border border-border bg-surface text-xs font-semibold text-text hover:text-accent hover:border-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <Download size={14} aria-hidden="true" />
            Download JSON
          </button>
        </Tooltip>
      </div>

      {/* Compact 4-Card KPI Strip */}
      <div className="bg-surface/60 border border-border/50 rounded-xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border/25 mb-1.5 sm:mb-2 text-left">
        <CompactKpiCell
          label={isBalancedOrCleaner ? 'P&L' : isStreamlinedOrCleaner ? 'Open P&L' : 'Active P&L'}
          topMeta={`Ses ${fmtUSD(effectiveTotalPnl)}`}
          value={fmtUSD(effectiveActivePnl)}
          valueClass={pnlClass(effectiveActivePnl)}
          rightMeta={`Real ${fmtUSD(effectiveRealizedPnl)}`}
          rightMetaClass="hidden sm:inline"
          valueLoading={coldUnhydrated}
          hasRightMobileBorder
          tooltipText="Unrealized P&L on active positions, total Session Return (realized + unrealized), and cumulative realized strategy P&L."
        />
        <CompactKpiCell
          label={isStreamlinedOrCleaner ? 'Risk' : 'Risk & Slots'}
          topMeta={`${activeTradeCount}/${strategyConfig.max_open_trades || 3} Open`}
          value={`${Number(effectiveRiskPct || 0).toFixed(1)}% / ${strategyConfig.max_total_risk_pct || 5}%`}
          valueClass={effectiveRiskPct > (strategyConfig.max_total_risk_pct || 5) * 0.8 ? "text-amber" : "text-text"}
          rightMeta={riskPerTradeFormatted}
          valueLoading={coldUnhydrated}
          tooltipText="Total active risk exposure against portfolio cap, open trade slots, and configured risk per trade."
        />
        <CompactKpiCell
          label={isBalancedOrCleaner ? 'Win' : 'Win Rate'}
          topMeta={`${displayWins}W/${displayLosses}L`}
          value={`${displayHitRate.toFixed(1)}%`}
          valueClass={displayHitRate >= stratPerformance.recommendedWr ? "text-green" : "text-amber"}
          rightMeta={`Goal ≥${stratPerformance.recommendedWr}%`}
          valueLoading={perfHistoryLoading}
          hasRightMobileBorder
          tooltipText={`Strategy Win Rate (${displayTotalTrades} trades). Breakeven >= ${stratPerformance.breakevenWr}% at ${stratPerformance.targetRr}R, Recommended >= ${stratPerformance.recommendedWr}%.`}
        />
        <CompactKpiCell
          label={isBalancedOrCleaner ? 'PF' : 'Profit Factor'}
          topMeta="Goal ≥1.50"
          value={stratPerformance.total > 0 ? stratPerformance.profitFactor.toFixed(2) : '---'}
          valueClass={stratPerformance.profitFactor >= 1.5 ? "text-green" : stratPerformance.profitFactor >= 1.0 ? "text-amber" : "text-text"}
          rightMeta={`${displayTotalTrades} tr`}
          valueLoading={perfHistoryLoading}
          tooltipText="Profit Factor (Gross Wins / Gross Losses). Recommended: > 1.00 (Profitable), >= 1.50 (Solid), >= 2.00 (Excellent)."
        />
      </div>

      {/* Live Diagnostic Narrative Strip ("What, Why & When") — hidden in 50% mode for routine positive/neutral status; danger/warning always visible */}
      <div
        role="status"
        data-micro={narrative.tone !== 'danger' && narrative.tone !== 'warning' ? '50' : undefined}
        className={cn(
          "mb-1.5 sm:mb-2 px-2.5 py-1 sm:px-3 sm:py-1.5 min-h-[32px] sm:min-h-[34px] rounded-xl border text-left transition-colors flex flex-col justify-center",
          narrative.tone === 'danger' ? "bg-red/5 border-red/30" :
          narrative.tone === 'warning' ? "bg-amber/5 border-amber/30" :
          narrative.tone === 'positive' ? "bg-green/5 border-green/30" :
          "bg-surface/60 border-border/50"
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setIsNarrativeDetailOpen(v => !v)}
            aria-expanded={isNarrativeDetailOpen}
            aria-label={isNarrativeDetailOpen ? "Hide diagnostic details" : "Show diagnostic details"}
            className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1 text-left sm:pointer-events-none cursor-pointer sm:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
          >
            {narrative.tone === 'danger' && <Ban size={13} className="text-red shrink-0" />}
            {narrative.tone === 'warning' && <AlertTriangle size={13} className="text-amber shrink-0" />}
            {narrative.tone === 'positive' && <CheckCircle2 data-micro="25" size={13} className="text-green shrink-0" />}
            {narrative.tone === 'neutral' && <Activity data-micro="25" size={13} className="text-accent shrink-0" />}
            <div className="text-[11.5px] sm:text-xs leading-snug min-w-0 truncate sm:whitespace-normal">
              <span className="font-semibold text-text">{narrative.headline}</span>
              <span data-micro="25" className="text-dim mx-1.5 hidden sm:inline" aria-hidden="true">—</span>
              <span data-micro="25" className="text-dim hidden sm:inline">{narrative.detail}</span>
            </div>
            <ChevronDown data-micro="25" size={12} className={cn("sm:hidden text-dim shrink-0 transition-transform duration-150", isNarrativeDetailOpen && "rotate-180")} />
          </button>
          {narrative.when && !/^Live feed 0\.\ds$/i.test(narrative.when) && (
            <span data-micro="25" className="text-[10.5px] sm:text-[11px] font-mono text-dim tabular-nums whitespace-nowrap shrink-0">
              {narrative.when}
            </span>
          )}
        </div>
        {isNarrativeDetailOpen && (
          <p className="text-[11px] text-dim leading-snug mt-1 pl-[20px] sm:hidden">
            {narrative.detail}
          </p>
        )}
      </div>

      {/* Collapsible On-Demand Active Positions Panel (Collapsed by default to avoid per-second card ticks until expanded) */}
      <SmoothCollapse isOpen={activeTradeCount > 0} innerClassName="mb-2.5 sm:mb-3 text-left">
        <div
          className={cn(
            "rounded-xl border overflow-hidden transition-colors",
            activePositionsSummary.hasBlockedAlert
              ? "bg-red/[0.04] border-red/35"
              : activePositionsSummary.hasExitFiring
                ? "bg-amber/[0.04] border-amber/35"
                : "bg-surface/40 border-border/60"
          )}
          data-testid="strategy-active-positions-section"
        >
          <button
            type="button"
            onClick={() => setIsActivePositionsOpen(v => !v)}
            onMouseEnter={preloadActiveTradeCard}
            onFocus={preloadActiveTradeCard}
            aria-expanded={isActivePositionsOpen}
            aria-controls="strategy-active-positions-panel"
            data-testid="strategy-active-positions-toggle"
            className="w-full min-h-[40px] px-2.5 sm:px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          >
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <span
                className={cn(
                  "w-2 h-2 rounded-full shrink-0",
                  activePositionsSummary.hasBlockedAlert
                    ? "bg-red animate-pulse"
                    : activePositionsSummary.hasExitFiring
                      ? "bg-amber animate-pulse"
                      : activePositionsSummary.totalPnl >= 0
                        ? "bg-green"
                        : "bg-red"
                )}
                aria-hidden="true"
              />
              <span className="text-[11.5px] sm:text-xs font-semibold text-text whitespace-nowrap">
                {isStreamlinedOrCleaner ? 'Positions' : 'Active Positions'}
                <span className="ml-1 font-mono text-dim font-medium tabular-nums">({activeTradeCount})</span>
              </span>
              <span data-micro="50" className="text-[10.5px] font-mono text-dim tabular-nums whitespace-nowrap">
                {activePositionsSummary.longCount > 0 && activePositionsSummary.shortCount > 0
                  ? `${activePositionsSummary.longCount}L · ${activePositionsSummary.shortCount}S`
                  : activePositionsSummary.longCount > 0
                    ? `${activePositionsSummary.longCount}L`
                    : `${activePositionsSummary.shortCount}S`}
              </span>
              {activePositionsSummary.hasBlockedAlert && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red/15 text-red text-[10px] font-mono font-semibold uppercase tracking-wide whitespace-nowrap">
                  <AlertTriangle size={10} className="shrink-0" />
                  Action Needed
                </span>
              )}
              {!activePositionsSummary.hasBlockedAlert && activePositionsSummary.hasExitFiring && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber/15 text-amber text-[10px] font-mono font-semibold uppercase tracking-wide whitespace-nowrap">
                  <Zap size={10} className="shrink-0" />
                  Exit Firing
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="flex items-center gap-1.5 font-mono text-xs font-semibold tabular-nums">
                <span className={pnlClass(activePositionsSummary.totalPnl)}>
                  {fmtUSD(activePositionsSummary.totalPnl, true)}
                </span>
                {activePositionsSummary.totalR !== null && (
                  <span data-micro="25" className="hidden sm:inline text-[10.5px] text-dim font-medium">
                    ({activePositionsSummary.totalR >= 0 ? '+' : ''}{activePositionsSummary.totalR.toFixed(2)}R)
                  </span>
                )}
              </div>
              <span data-micro="25" className="hidden sm:inline text-[10.5px] font-medium text-dim whitespace-nowrap">
                {isActivePositionsOpen ? 'Hide' : 'Expand'}
              </span>
              <ChevronDown
                size={14}
                className={cn(
                  "text-dim shrink-0 transition-transform duration-150",
                  isActivePositionsOpen && "rotate-180"
                )}
              />
            </div>
          </button>

          {/* Compact 1-click quick-inspect trade strip while cards are collapsed */}
          {!isActivePositionsOpen && activePositionsSummary.items.length > 0 && (
            <div
              className="px-2.5 sm:px-3 pb-1.5 pt-0.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar border-t border-border/30"
              data-testid="strategy-active-positions-quick-strip"
            >
              {activePositionsSummary.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedTradeId(item.id)}
                  onMouseEnter={preloadTradeDetailModal}
                  onFocus={preloadTradeDetailModal}
                  className={cn(
                    "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[10.5px] font-mono tabular-nums whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                    item.isBlocked
                      ? "bg-red/10 border-red/35 text-text hover:bg-red/15"
                      : item.isExitFiring
                        ? "bg-amber/10 border-amber/35 text-text hover:bg-amber/15"
                        : "bg-background/60 border-border/50 text-text hover:border-border hover:bg-background"
                  )}
                  title={`Inspect ${item.symbol} (${item.isLong ? 'LONG' : 'SHORT'}) details`}
                >
                  <span className={cn("font-bold", item.isLong ? "text-green" : "text-red")}>
                    {item.isLong ? 'L' : 'S'}
                  </span>
                  <span className="font-semibold text-text">{item.shortSymbol}</span>
                  <span className={cn("font-semibold", pnlClass(item.pnl))}>
                    {fmtUSD(item.pnl, true)}
                  </span>
                  {item.pnlPct !== null && (
                    <span data-micro="25" className="text-[9.5px] text-dim hidden sm:inline">
                      {item.pnlPct >= 0 ? '+' : ''}{item.pnlPct.toFixed(1)}%
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          {/* Heavy ActiveTradeCard grid strictly mounts only when expanded on demand */}
          <SmoothCollapse isOpen={isActivePositionsOpen} id="strategy-active-positions-panel">
            <div className="p-2.5 sm:p-3 border-t border-border/40 bg-background/25">
              <Suspense
                fallback={
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-3">
                    {strategyActiveTrades.map((trade) => (
                      <SkeletonBlock key={trade.id || trade.symbol} className="h-[148px] w-full rounded-xl" />
                    ))}
                  </div>
                }
              >
                <div className="grid grid-cols-1 md:grid-cols-2 auto-rows-fr items-stretch gap-2.5 sm:gap-3">
                  {strategyActiveTrades.map(trade => (
                    <LazyActiveTradeCard
                      key={trade.id || trade.symbol}
                      trade={trade}
                      config={strategyConfig}
                      onClick={() => setSelectedTradeId(trade.id || trade.symbol)}
                      onMouseEnter={preloadTradeDetailModal}
                      isResuming={isResuming}
                      showResumingFeedback={showResumingFeedback}
                    />
                  ))}
                </div>
              </Suspense>
            </div>
          </SmoothCollapse>
        </div>
      </SmoothCollapse>

      {/* Persistent mobile context and tabs when scrolling through diagnostics. */}
      <div className="sticky top-[3px] z-30 bg-background/98 backdrop-blur-xl pt-1 pb-1 md:static md:bg-transparent md:p-0">
        <div className="md:hidden flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 px-1 pb-1.5 min-w-0">
          <span className="text-xs font-semibold text-text strategy-name min-w-0 break-words">{s.strategy_label}</span>
          <span className={cn("text-[11px] shrink-0 font-medium", isStrategyPaused || isStrategyGated ? "text-amber" : "text-dim")}>
            {activeTradingMode === 'paper' ? 'Paper' : activeTradingMode === 'testnet' ? 'Testnet' : activeTradingMode === 'live' ? 'Live' : 'Strategy'} · {isStrategyPaused ? 'Paused' : isStrategyGated ? formatGateBadgeLabel(effectiveGate) : sessionActive ? 'Running' : 'Stopped'}
          </span>
        </div>
      {/* Segmented Navigation Tabs */}
      <div className="grid grid-cols-3 gap-1 p-0.5 bg-surface/50 border border-border/50 rounded-xl mb-1.5 sm:mb-2 text-left" role="tablist" aria-label="Strategy Navigation">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'pipeline'}
          onClick={() => setActiveTab('pipeline')}
          className={cn(
            "relative min-h-[44px] sm:min-h-[32px] py-1 px-1.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 sm:gap-1.5 transition-colors cursor-pointer whitespace-nowrap min-w-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
            activeTab === 'pipeline'
              ? "text-text"
              : "text-dim hover:text-text hover:bg-surface/40"
          )}
        >
          {activeTab === 'pipeline' && (
            <MotionSegmentedPill
              layoutId="strategy-primary-tab"
              className="rounded-lg bg-background border border-border/60 shadow-xs"
            />
          )}
          <ShieldCheck data-micro="25" size={12} className={cn("relative z-10 shrink-0 transition-colors duration-200", activeTab === 'pipeline' ? "text-accent" : "text-dim")} />
          <span className="relative z-10 sm:hidden truncate">Rules</span>
          <span className="relative z-10 hidden sm:inline">{isStreamlinedOrCleaner ? 'Rules' : 'Rules & Diagnostics'}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'decisions'}
          onClick={() => setActiveTab('decisions')}
          className={cn(
            "relative min-h-[44px] sm:min-h-[32px] py-1 px-1.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 sm:gap-1.5 transition-colors cursor-pointer whitespace-nowrap min-w-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
            activeTab === 'decisions'
              ? "text-text"
              : "text-dim hover:text-text hover:bg-surface/40"
          )}
        >
          {activeTab === 'decisions' && (
            <MotionSegmentedPill
              layoutId="strategy-primary-tab"
              className="rounded-lg bg-background border border-border/60 shadow-xs"
            />
          )}
          <FileText data-micro="25" size={12} className={cn("relative z-10 shrink-0 transition-colors duration-200", activeTab === 'decisions' ? "text-accent" : "text-dim")} />
          <span className="relative z-10 sm:hidden">Decisions</span>
          <span className="relative z-10 hidden sm:inline">{isStreamlinedOrCleaner ? 'Log' : 'Decision Log'}</span>
          <span data-micro="50" className="relative z-10 hidden sm:inline text-[10px] font-mono text-dim tabular-nums">({strategyReasons.length})</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'performance'}
          onClick={() => setActiveTab('performance')}
          className={cn(
            "relative min-h-[44px] sm:min-h-[32px] py-1 px-1.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 sm:gap-1.5 transition-colors cursor-pointer whitespace-nowrap min-w-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
            activeTab === 'performance'
              ? "text-text"
              : "text-dim hover:text-text hover:bg-surface/40"
          )}
        >
          {activeTab === 'performance' && (
            <MotionSegmentedPill
              layoutId="strategy-primary-tab"
              className="rounded-lg bg-background border border-border/60 shadow-xs"
            />
          )}
          <BarChart3 data-micro="25" size={12} className={cn("relative z-10 shrink-0 transition-colors duration-200", activeTab === 'performance' ? "text-accent" : "text-dim")} />
          <span className="relative z-10 sm:hidden">Results</span>
          <span className="relative z-10 hidden sm:inline">{isStreamlinedOrCleaner ? 'Perf' : 'Performance & Charts'}</span>
          <span data-micro="50" className="relative z-10 hidden sm:inline text-[10px] font-mono text-dim tabular-nums">({stratPerformance.total})</span>
        </button>
      </div>

      </div>

      {/* Smooth Tab Container (Rules & Diagnostics | Decision Log | Performance & Charts) */}
      <SmoothSwap contentKey={activeTab} duration={0.16} yOffset={4} className="min-h-[360px]">
      {/* TAB 1: Rules & Diagnostics */}
      {activeTab === 'pipeline' && (
        <div className="space-y-2 sm:space-y-2.5 text-left">
          {/* Single-elevation Diagnostic Surface (overflow-x-clip preserves sticky condition widget header while clipping horizontal bleed) */}
          <div ref={inspectLiveRef} className="border border-border/50 bg-surface/30 rounded-xl sm:rounded-2xl overflow-x-clip scroll-mt-16">

            {/* Row 1: Unified Single-Row Live/Snapshots Scope + Buffers/Sync + Inline Candidate Strip */}
            <div className="px-2.5 py-1.5 sm:px-3 sm:py-2 bg-surface/50 border-b border-border/30 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-1 sm:gap-1.5 flex-nowrap min-h-[28px] min-w-0 overflow-x-auto no-scrollbar">
                {/* Left: Segmented Live vs Snapshots Filter */}
                <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 shrink-0">
                  <div
                    role="tablist"
                    aria-label="Inspect filter scope"
                    className="inline-flex items-center gap-0.5 p-0.5 bg-background/70 border border-border/50 rounded-lg shrink-0"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inspectScope === 'live'}
                      onClick={() => handleSelectInspectScope('live')}
                      className={cn(
                        "relative h-6 px-1.5 sm:px-2 rounded-md text-[10px] sm:text-[10.5px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap flex items-center gap-0.5 sm:gap-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                        inspectScope === 'live'
                          ? "text-text"
                          : "text-dim hover:text-text"
                      )}
                    >
                      {inspectScope === 'live' && (
                        <MotionSegmentedPill
                          layoutId="strategy-inspect-scope"
                          duration={0.18}
                          className="rounded-md bg-surface border border-border/60 shadow-xs"
                        />
                      )}
                      <span className="relative z-10">Live</span>
                      <span data-micro="50" className="relative z-10 text-[9.5px] text-dim tabular-nums">({liveCandidateChips.length})</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inspectScope === 'snapshots'}
                      aria-label={`Trade snapshots (${allSnapshotChips.length})`}
                      onClick={() => handleSelectInspectScope('snapshots')}
                      className={cn(
                        "relative h-6 px-1.5 sm:px-2 rounded-md text-[10px] sm:text-[10.5px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap flex items-center gap-0.5 sm:gap-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                        inspectScope === 'snapshots'
                          ? "text-accent"
                          : "text-dim hover:text-text"
                      )}
                    >
                      {inspectScope === 'snapshots' && (
                        <MotionSegmentedPill
                          layoutId="strategy-inspect-scope"
                          duration={0.18}
                          className="rounded-md bg-accent/15 border border-accent/40 shadow-xs"
                        />
                      )}
                      <span className="relative z-10">Snaps</span>
                      <span data-micro="50" className="relative z-10 text-[9.5px] opacity-80 tabular-nums">({allSnapshotChips.length})</span>
                    </button>
                  </div>

                  {/* Secondary Snapshot Sub-Filter: All | In Pos | Closed (compact inline) */}
                  {inspectScope === 'snapshots' && allSnapshotChips.length > 0 && (
                    <div
                      role="group"
                      aria-label="Filter snapshots by trade status"
                      className="inline-flex items-center gap-0.5 p-0.5 bg-background/60 border border-border/40 rounded-lg shrink-0"
                    >
                      {[
                        { id: 'all', label: 'All', count: allSnapshotChips.length },
                        { id: 'open', label: 'Pos', count: openSnapshotChips.length },
                        { id: 'closed', label: 'Cls', count: closedSnapshotChips.length },
                      ].map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={snapshotStatusFilter === opt.id}
                          onClick={() => handleSelectSnapshotStatusFilter(opt.id)}
                          className={cn(
                            "relative h-6 px-1.5 sm:px-2 rounded-md text-[10px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                            snapshotStatusFilter === opt.id
                              ? (opt.id === 'open' ? "text-green" : "text-text")
                              : "text-dim hover:text-text"
                          )}
                        >
                          {snapshotStatusFilter === opt.id && (
                            <MotionSegmentedPill
                              layoutId="strategy-snapshot-status"
                              duration={0.18}
                              className={cn(
                                "rounded-md",
                                opt.id === 'open'
                                  ? "bg-green/15 border border-green/35"
                                  : "bg-surface border border-border/60"
                              )}
                            />
                          )}
                          <span className="relative z-10">{opt.label}</span>
                          <span className="relative z-10 opacity-75 tabular-nums">{opt.count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Right: Compact Buffer Status & Sync on Same Row */}
                <div className="flex items-center gap-2 text-[10.5px] font-mono text-dim shrink-0">
                  <button
                    type="button"
                    data-micro={!anyWarming ? '50' : undefined}
                    onClick={() => setShowWarmupDebug(prev => !(prev === null ? anyWarming : prev))}
                    className={cn(
                      "h-6 px-1.5 rounded flex items-center gap-1 cursor-pointer hover:text-text transition-colors whitespace-nowrap",
                      anyWarming ? "text-amber font-semibold" : "text-dim"
                    )}
                    aria-expanded={isWarmupOpen}
                  >
                    <Clock data-micro="25" size={11} className={anyWarming ? "text-amber" : "text-accent"} />
                    <span className="tabular-nums">
                      {bestOpp.symbol === '---'
                        ? `${timeframeDebugItems.length} TFs`
                        : `${timeframeDebugItems.filter(i => !i.isWarming).length}/${timeframeDebugItems.length} TF`}
                    </span>
                    <ChevronDown data-micro="25" size={11} className={cn("transition-transform duration-150", isWarmupOpen && "rotate-180")} />
                  </button>
                  <button
                    type="button"
                    disabled={isBatchSyncing || bestOpp.symbol === '---'}
                    onClick={handleBatchSyncTimeframes}
                    className={cn(
                      "h-6 px-1.5 rounded text-accent hover:bg-accent/10 flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap transition-colors",
                      isBatchSyncing && "opacity-60 cursor-wait"
                    )}
                    aria-label="Batch sync all evaluation timeframes"
                  >
                    <RefreshCw size={10.5} className={cn(isBatchSyncing && "animate-spin")} />
                    <span data-micro="50" className="hidden sm:inline">{isBatchSyncing ? 'Syncing...' : 'Sync Klines'}</span>
                    <span data-micro="50" className="sm:hidden">{isBatchSyncing ? '...' : 'Sync'}</span>
                  </button>
                </div>
              </div>

              {/* Inline Single-Row Candidate / Snapshot Chip Strip */}
              <SmoothHeightContainer duration={0.2}>
                <div className="min-h-[26px] flex items-center">
                {inspectScope === 'live' ? (
                  <div className="flex items-center gap-1.5 min-w-0 w-full">
                    <span data-micro="25" className="text-[10px] font-semibold text-dim whitespace-nowrap shrink-0">Live:</span>
                    {liveCandidateChips.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {liveCandidateChips.map(c => {
                          const isSelected = selectedFocusSymbol
                            ? selectedFocusSymbol === c.focusKey
                            : bestOpp.symbol === c.symbol && !isInspectingSnapshot;
                          return (
                            <button
                              key={c.focusKey || c.symbol}
                              type="button"
                              title={c.title}
                              onClick={(e) => {
                                if (shouldIgnoreTapClick(e)) return;
                                setSelectedFocusSymbol(c.focusKey || c.symbol);
                                setRotationMode('pinned');
                                setLastRotationReason(`Pinned on ${c.symbol.replace('USDT', '')}`);
                                scrollToInspectLive();
                              }}
                              className={cn(
                                "h-6 px-2 rounded-md text-[10.5px] font-mono transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1 border shrink-0 touch-manipulation",
                                isSelected
                                  ? "bg-accent/15 border-accent/50 text-accent font-semibold"
                                  : "bg-background/40 border-border/40 text-text/80 hover:border-border hover:text-text"
                              )}
                            >
                              <span>{c.symbol.replace('USDT', '')}<span data-micro="25" className="hidden sm:inline text-dim/70">USDT</span></span>
                              <span data-micro={c.tag === 'In Pos' ? '50' : undefined} className={cn("text-[9.5px] tabular-nums", isSelected ? "text-accent" : c.tone)}>{c.tag}</span>
                            </button>
                          );
                        })}
                        {isStaticWatchlist && staticSymbols.length > 8 && (
                          <button
                            type="button"
                            onClick={() => setShowAllStaticSymbols(!showAllStaticSymbols)}
                            className="px-1.5 py-0.5 text-[10px] font-mono text-accent hover:underline cursor-pointer shrink-0 whitespace-nowrap"
                          >
                            {showAllStaticSymbols ? 'Less' : `+${staticSymbols.length - 8}`}
                          </button>
                        )}
                      </div>
                    ) : (
                      <span className="text-[11px] font-mono text-dim truncate">
                        {isStaticWatchlist ? `${staticSymbols.length} targets · awaiting scan` : `Top ${strategyConfig.watchlist_size || 15} · awaiting candidate`}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 min-w-0 w-full">
                    <span data-micro="25" className="text-[10px] font-semibold text-accent whitespace-nowrap shrink-0">Snaps:</span>
                    {visibleSnapshotChips.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {visibleSnapshotChips.map(c => {
                          const isSelected = selectedFocusSymbol === c.focusKey;
                          return (
                            <button
                              key={c.focusKey}
                              type="button"
                              title={c.title}
                              onClick={(e) => {
                                if (shouldIgnoreTapClick(e)) return;
                                setSelectedFocusSymbol(c.focusKey);
                                scrollToInspectLive();
                              }}
                              className={cn(
                                "h-6 px-2 rounded-md text-[10.5px] font-mono transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1 border shrink-0 touch-manipulation",
                                isSelected
                                  ? (c.status === 'open'
                                      ? "bg-green/15 border-green/50 text-green font-semibold"
                                      : "bg-accent/15 border-accent/50 text-accent font-semibold")
                                  : "bg-background/40 border-border/40 text-dim hover:text-text hover:border-border"
                              )}
                            >
                              <span className="text-text/90">{c.symbol.replace('USDT', '')}<span className="hidden sm:inline text-dim/70">USDT</span></span>
                              <span className={cn("text-[9.5px] tabular-nums", isSelected ? (c.status === 'open' ? "text-green" : "text-accent") : c.tone)}>{c.tag}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="text-[11px] font-mono text-dim truncate">
                        {snapshotStatusFilter === 'open'
                          ? 'No active open positions.'
                          : snapshotStatusFilter === 'closed'
                            ? 'No closed snapshots yet.'
                            : 'No trade snapshots captured yet.'}
                      </span>
                    )}
                  </div>
                )}
                </div>
              </SmoothHeightContainer>
            </div>

            {/* Secondary Row: Recent Skip Summary (collapsed smoothly when empty) */}
            <SmoothCollapse isOpen={recentSkipItems.length > 0}>
              <div className="px-3 py-2 sm:px-3.5 bg-background/25 border-b border-border/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-2 text-[11px] font-mono">
                <div className="flex items-center justify-between gap-2 sm:contents">
                  <span className="text-amber font-semibold whitespace-nowrap shrink-0 flex items-center gap-1">
                    <Ban size={11} className="shrink-0" />
                    Recent Skips:
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('decisions');
                      setReasonsOutcome('rejected');
                      setReasonsSymbol('all');
                      setVisibleReasonsLimit(25);
                    }}
                    className="sm:hidden text-[10px] text-accent hover:underline cursor-pointer whitespace-nowrap shrink-0 px-1"
                  >
                    All skips →
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 min-w-0 sm:flex-1">
                  {recentSkipItems.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab('decisions');
                        setReasonsOutcome('rejected');
                        setReasonsSymbol(item.symbol);
                        setVisibleReasonsLimit(25);
                      }}
                      title={`${item.symbol}: ${item.shortReason} (click to open Decision Log)`}
                      className="min-h-[30px] sm:min-h-0 px-2 py-0.5 rounded-md border border-amber/30 bg-amber/5 text-amber/90 hover:bg-amber/15 transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1 shrink-0 max-w-full"
                    >
                      <span className="font-semibold shrink-0">{item.symbol.replace('USDT', '')}</span>
                      <span className="text-[10px] text-dim max-w-[220px] sm:max-w-[200px] truncate">{item.shortReason}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('decisions');
                      setReasonsOutcome('rejected');
                      setReasonsSymbol('all');
                      setVisibleReasonsLimit(25);
                    }}
                    className="hidden sm:inline-block text-[10px] text-accent hover:underline cursor-pointer whitespace-nowrap shrink-0 px-1"
                  >
                    All skips →
                  </button>
                </div>
              </div>
            </SmoothCollapse>

            {/* Expandable Warmup Strip (Auto-highlighted when warming, smoothly collapsible by user) */}
            <SmoothCollapse isOpen={isWarmupOpen}>
              <div className="px-3 py-2.5 sm:px-3.5 bg-background/40 border-b border-border/30 grid grid-cols-1 sm:flex sm:flex-wrap sm:items-center gap-2 sm:gap-3 font-mono text-[11px]">
                {timeframeDebugItems.map(item => {
                  const pct = item.isWarming && item.required > 0 && typeof item.candles === 'number'
                    ? Math.min(100, Math.round((item.candles / item.required) * 100))
                    : null;
                  const isSyncingThis = syncingTfMap[item.tf];
                  return (
                    <div key={item.key} className="flex items-center justify-between sm:justify-start gap-2 sm:pr-3 sm:border-r sm:border-border/30 sm:last:border-r-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-text font-medium truncate">{item.label}</span>
                        <span className="text-dim shrink-0">({item.tf})</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={cn("tabular-nums font-semibold", item.isWarming ? "text-amber" : "text-green")}>
                          {item.statusMsg}{pct !== null ? ` · ${pct}%` : ''}
                        </span>
                        <button
                          type="button"
                          disabled={isSyncingThis || bestOpp.symbol === '---'}
                          onClick={() => handleSyncTimeframe(item.tf, bestOpp.symbol)}
                          className="text-accent hover:underline cursor-pointer disabled:opacity-40 text-[11px] px-1.5 py-0.5"
                          aria-label={`Sync ${item.tf} candles for ${bestOpp.symbol}`}
                        >
                          {isSyncingThis ? 'Syncing' : 'Sync'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </SmoothCollapse>

            {/* Row 2: Ultra-Compact 6-Stage Lifecycle Strip (hidden in 50% Balanced mode to reduce redundant stage chrome) */}
            <div data-micro="50" className="px-2.5 py-1.5 sm:px-3 sm:py-2 bg-background/25 border-b border-border/30">
              {/* Mobile single-row lifecycle summary toggle */}
              <button
                type="button"
                onClick={() => setIsLifecycleExpanded(v => !v)}
                aria-expanded={isLifecycleExpanded}
                className="sm:hidden w-full flex items-center justify-between gap-2 py-0.5 text-left cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded"
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="text-[10.5px] font-mono font-semibold text-text whitespace-nowrap shrink-0 tabular-nums">
                    Stage {currentLifecycleStage.stageNumber}/6
                  </span>
                  <span className="text-[10.5px] text-dim truncate">
                    {journeyMilestones.find(m => m.num === currentLifecycleStage.stageNumber)?.short || 'Pipeline'} · {journeyMilestones.find(m => m.num === currentLifecycleStage.stageNumber)?.status || ''}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div data-micro="25" className="w-14 h-1 bg-background/80 rounded-full overflow-hidden border border-border/30" aria-hidden="true">
                    <div
                      className={cn(
                        "h-full w-full origin-left transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] rounded-full",
                        currentLifecycleStage.stageNumber >= 6 ? "bg-red" :
                        currentLifecycleStage.stageNumber >= 4 ? "bg-green" :
                        currentLifecycleStage.stageNumber === 3 ? "bg-amber" : "bg-accent"
                      )}
                      style={{ transform: `scaleX(${Math.max(0.08, currentLifecycleStage.stageNumber / 6)})` }}
                    />
                  </div>
                  <ChevronDown size={12} className={cn("text-dim transition-transform duration-150", isLifecycleExpanded && "rotate-180")} />
                </div>
              </button>

              {/* Desktop progress rail */}
              <div className="hidden sm:flex items-center justify-between gap-2 mb-1.5 h-3 overflow-hidden">
                <div className="h-1 flex-1 bg-background/70 rounded-full overflow-hidden border border-border/25" aria-hidden="true">
                  <div
                    className={cn(
                      "h-full w-full origin-left transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform rounded-full",
                      currentLifecycleStage.stageNumber >= 6 ? "bg-red" :
                      currentLifecycleStage.stageNumber >= 4 ? "bg-green" :
                      currentLifecycleStage.stageNumber === 3 ? "bg-amber" : "bg-accent"
                    )}
                    style={{ transform: `scaleX(${Math.max(0.08, currentLifecycleStage.stageNumber / 6)})` }}
                  />
                </div>
                {stageTransition && stageTransition.symbol === bestOpp.symbol && (
                  <span className="text-[10px] font-mono font-semibold text-green whitespace-nowrap shrink-0 animate-handoff-slide">
                    Stage {stageTransition.fromStage} → Stage {stageTransition.stageNumber} · {stageTransition.statusLabel}
                  </span>
                )}
              </div>

              <div className={cn(
                "grid-cols-3 sm:grid-cols-6 gap-1",
                isLifecycleExpanded ? "grid mt-1.5 sm:mt-0" : "hidden sm:grid"
              )}>
                {journeyMilestones.map(m => {
                  const isSelected = activeJourneyMilestone === m.num;
                  const isCurrent = currentLifecycleStage.stageNumber === m.num;
                  const isPassed = currentLifecycleStage.stageNumber > m.num;
                  const justArrived = stageTransition && stageTransition.symbol === bestOpp.symbol && stageTransition.stageNumber === m.num;
                  return (
                    <button
                      key={m.num}
                      type="button"
                      onClick={() => setActiveJourneyMilestone(isSelected ? null : m.num)}
                      aria-expanded={isSelected}
                      aria-label={`Milestone ${m.num}: ${m.title} (${m.status})`}
                      className={cn(
                        "relative overflow-hidden px-2 py-1 min-h-[34px] sm:min-h-[28px] rounded-lg border text-left transition-colors cursor-pointer flex flex-col items-start justify-center sm:flex-row sm:items-center sm:justify-between gap-0.5 sm:gap-1 min-w-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                        isSelected
                          ? "bg-accent/15 border-accent text-accent"
                          : isCurrent
                          ? "bg-accent/10 border-accent/55 text-text"
                          : isPassed
                          ? "bg-green/5 border-green/25 text-green"
                          : "bg-surface/40 border-border/40 text-dim hover:text-text hover:border-border",
                        justArrived && "animate-event-arrive ring-1 ring-green/50"
                      )}
                    >
                      {isCurrent && (
                        <MotionSegmentedPill
                          layoutId="strategy-stage-active-rail"
                          duration={0.28}
                          className="!inset-x-1.5 !top-0 !bottom-auto h-[2px] rounded-full bg-accent"
                        />
                      )}
                      <span className="text-[10.5px] font-semibold truncate w-full sm:w-auto leading-tight">{m.num}. {m.short}</span>
                      <span className="text-[9.5px] font-mono tabular-nums opacity-85 truncate w-full sm:w-auto shrink-0 leading-tight">{m.status}</span>
                    </button>
                  );
                })}
              </div>

              {/* Inline Milestone Inspector Drawer (smooth expand/collapse) */}
              {(() => {
                const milestone = activeJourneyMilestone
                  ? journeyMilestones.find(m => m.num === activeJourneyMilestone)
                  : null;
                return (
                  <SmoothCollapse isOpen={Boolean(milestone)}>
                    {milestone && (
                      <div className="mt-2 pt-2 border-t border-border/30 flex flex-col gap-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-xs leading-snug">
                            <span className="font-semibold text-text">{milestone.title}</span>
                            <span className="text-dim mx-1.5 hidden sm:inline" aria-hidden="true">·</span>
                            <span className="text-dim block sm:inline mt-0.5 sm:mt-0">{milestone.desc}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setActiveJourneyMilestone(null)}
                            className="p-1 text-dim hover:text-text cursor-pointer rounded shrink-0"
                            aria-label="Close milestone inspection"
                          >
                            <X size={13} />
                          </button>
                        </div>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs font-mono pt-0.5">
                          {milestone.criteria.map((crit, idx) => (
                            <div key={idx} className="min-w-0">
                              <div className="text-[10px] text-dim truncate">{crit.label}</div>
                              <div className="font-semibold text-text truncate" title={crit.value}>{crit.value}</div>
                            </div>
                          ))}
                        </div>
                        {milestone.protocolNote && (
                          <div>
                            <button
                              type="button"
                              onClick={() => setShowComplianceNotes(!showComplianceNotes)}
                              className="text-[10.5px] text-dim hover:text-accent cursor-pointer flex items-center gap-1 py-0.5"
                            >
                              <span>{showComplianceNotes ? 'Hide Execution Protocol Note' : 'Show Execution Protocol Note'}</span>
                              <ChevronDown size={11} className={cn("transition-transform duration-150", showComplianceNotes && "rotate-180")} />
                            </button>
                            <SmoothCollapse isOpen={showComplianceNotes}>
                              <p className="text-[11px] text-dim mt-1">{milestone.protocolNote}</p>
                            </SmoothCollapse>
                          </div>
                        )}
                      </div>
                    )}
                  </SmoothCollapse>
                );
              })()}
            </div>

            {/* Single-Row Rule Focus Filter Bar (All / Entry / Exit / Risk + Div/Conv + Chart) */}
            <div className="px-2 py-1.5 sm:px-3 bg-surface/35 border-b border-border/30 flex flex-nowrap items-center justify-between gap-1 sm:gap-1.5 min-w-0 overflow-x-auto no-scrollbar">
              <div
                role="tablist"
                aria-label="Filter rules section"
                className="inline-flex items-center gap-0.5 p-0.5 bg-background/60 border border-border/40 rounded-lg shrink-0"
              >
                {[
                  { id: 'all', short: 'All', label: isStreamlinedOrCleaner ? 'All' : 'All Rules', count: null },
                  { id: 'entry', short: 'In', label: isBalancedOrCleaner ? 'In' : 'Entry', count: rulesDiagnostics.entryRules.length },
                  { id: 'exit', short: 'Out', label: isBalancedOrCleaner ? 'Out' : 'Exit', count: rulesDiagnostics.exitRules.length },
                  { id: 'risk', short: 'Risk', label: 'Risk', count: rulesDiagnostics.riskChecks.length },
                ].map(sec => (
                  <button
                    key={sec.id}
                    type="button"
                    role="tab"
                    aria-selected={rulesMobileSection === sec.id}
                    onClick={() => setRulesMobileSection(sec.id)}
                    className={cn(
                      "relative h-6 px-1.5 sm:px-2 rounded-md text-[10px] sm:text-[10.5px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                      rulesMobileSection === sec.id
                        ? "text-text"
                        : "text-dim hover:text-text"
                    )}
                  >
                    {rulesMobileSection === sec.id && (
                      <MotionSegmentedPill
                        layoutId="strategy-rule-filter"
                        duration={0.18}
                        className="rounded-md bg-surface border border-border/60 shadow-xs"
                      />
                    )}
                    <span className="relative z-10 sm:hidden">
                      {sec.short}
                      {sec.count !== null && <span data-micro="50" className="opacity-80">({sec.count})</span>}
                    </span>
                    <span className="relative z-10 hidden sm:inline">
                      {sec.label}
                      {sec.count !== null && <span data-micro="50"> ({sec.count})</span>}
                    </span>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                <button
                  type="button"
                  data-micro="50"
                  onClick={() => setShowMacdRanks(v => !v)}
                  aria-expanded={showMacdRanks}
                  data-testid="strategy-macd-ranks-toggle"
                  title="On-demand MACD Divergence & Convergence pattern ranks (click any ranked symbol to visualize on chart)"
                  className={cn(
                    'inline-flex items-center gap-1 h-6 px-1.5 sm:px-2 rounded-md border text-[10px] sm:text-[10.5px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                    showMacdRanks
                      ? 'bg-accent/15 border-accent/50 text-accent'
                      : 'bg-background/60 border-border/50 text-dim hover:text-text hover:border-border'
                  )}
                >
                  <GitCompareArrows data-micro="25" size={11} className="shrink-0" />
                  <span className="sm:hidden">{showMacdRanks ? 'Ranks' : 'Div'}</span>
                  <span className="hidden sm:inline">{showMacdRanks ? 'Ranks' : 'Div/Conv'}</span>
                </button>
                {(selectedRankedPattern?.symbol || (bestOpp?.symbol && bestOpp.symbol !== '---')) && (
                  <button
                    type="button"
                    onClick={() => setShowInspectChart(v => !v)}
                    aria-expanded={showInspectChart}
                    title={showInspectChart ? 'Hide candlestick chart' : `Open ${selectedRankedPattern?.symbol || bestOpp?.symbol} candlestick chart with strategy indicators`}
                    className={cn(
                      'inline-flex items-center gap-1 h-6 px-1.5 sm:px-2 rounded-md border text-[10px] sm:text-[10.5px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                      showInspectChart
                        ? 'bg-[#f0b90b]/15 border-[#f0b90b]/45 text-[#f0b90b]'
                        : 'bg-background/60 border-border/50 text-dim hover:text-text hover:border-border'
                    )}
                  >
                    <CandlestickChart data-micro="25" size={11} className="shrink-0" />
                    <span>{showInspectChart ? 'Hide' : 'Chart'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* On-Demand MACD Divergence & Convergence Ranker (strictly lazy-loaded when clicked) */}
            {showMacdRanks && (
              <div className="px-3 py-2.5 sm:px-3.5 border-b border-border/30 bg-background/25">
                <Suspense
                  fallback={
                    <div className="rounded-xl border border-border/50 bg-[#0b0e11] py-6 flex items-center justify-center gap-2 text-xs font-mono text-dim">
                      <Loader2 size={14} className="animate-spin text-accent" />
                      <span>Loading MACD Div/Conv ranks…</span>
                    </div>
                  }
                >
                  <LazyMacdDivConvRankPanel
                    defaultInterval={diagnosticStrategyConfig?.scan_interval || diagnosticStrategyConfig?.timeframe || '15m'}
                    strategyConfig={diagnosticStrategyConfig}
                    inlineChart={false}
                    onInspectSymbol={(item) => {
                      setSelectedRankedPattern(item);
                      setShowInspectChart(true);
                    }}
                    onClose={() => setShowMacdRanks(false)}
                  />
                </Suspense>
              </div>
            )}

            {/* On-Demand Interactive Binance-Style Candlestick Chart (Live, Snapshots & Ranked Div/Conv Symbols) */}
            {showInspectChart && (selectedRankedPattern?.symbol || (bestOpp?.symbol && bestOpp.symbol !== '---')) && (() => {
              const targetSymbol = selectedRankedPattern?.symbol || bestOpp?.symbol;
              const isRankedPreview = Boolean(selectedRankedPattern?.symbol);
              const chartTrade = isRankedPreview
                ? (strategyActiveTrades.find(t => String(t.symbol).toUpperCase() === String(targetSymbol).toUpperCase()) || null)
                : (() => {
                    if (focusedTradeForGauge) return focusedTradeForGauge;
                    if (selectedFocusSymbol?.startsWith('snapshot:') || selectedFocusSymbol?.startsWith('trade:')) {
                      const tid = selectedFocusSymbol.startsWith('snapshot:')
                        ? selectedFocusSymbol.slice(9)
                        : selectedFocusSymbol.slice(6);
                      const found = [...strategyActiveTrades, ...strategyTrades].find(t => String(t.id) === tid);
                      if (found) return found;
                    }
                    if (matchingOpenTradeForSymbol) return matchingOpenTradeForSymbol;
                    if (bestOpp?.snapshotTradeId) {
                      const bySnapId = [...strategyActiveTrades, ...strategyTrades].find(t => String(t.id) === String(bestOpp.snapshotTradeId));
                      if (bySnapId) return bySnapId;
                    }
                    return null;
                  })();
              const chartContext = isRankedPreview
                ? `#${selectedRankedPattern.rank} ${selectedRankedPattern.shortLabel} (${selectedRankedPattern.score})`
                : isInspectingSnapshot
                  ? (chartTrade?.exit_ts ? 'Closed Snapshot' : 'Entry Snapshot')
                  : (chartTrade ? 'Live Position' : 'Live Candidate');
              return (
                <div className="px-3 py-2.5 sm:px-3.5 border-b border-border/30 bg-background/25">
                  <Suspense
                    fallback={
                      <div className="rounded-xl border border-border/50 bg-[#0b0e11] h-[280px] flex items-center justify-center gap-2 text-xs font-mono text-dim">
                        <Loader2 size={14} className="animate-spin text-accent" />
                        <span>Loading {targetSymbol} chart…</span>
                      </div>
                    }
                  >
                    <LazyTradeCandlestickChart
                      symbol={targetSymbol}
                      trade={chartTrade}
                      opp={isRankedPreview ? null : bestOpp}
                      strategyConfig={diagnosticStrategyConfig}
                      macdPattern={selectedRankedPattern}
                      showDivConvDefault={isRankedPreview}
                      contextLabel={chartContext}
                      onClose={() => {
                        setShowInspectChart(false);
                        setSelectedRankedPattern(null);
                      }}
                    />
                  </Suspense>
                </div>
              );
            })()}

            {/* Live Capitalize.ai Entry/Exit & Anti-Whipsaw Target Meters (overflow-x-clip allows sticky Condition Widget header) */}
            <div className={cn(
              "relative overflow-x-clip px-2 py-2 sm:px-3 sm:py-2.5 border-b border-border/30 bg-background/15",
              rulesMobileSection === 'risk' && "hidden"
            )}>
              <FocusCueBar
                triggerKey={`${bestOpp?.symbol || 'none'}:${inspectScope}:${rulesMobileSection}:${focusedTradeForGauge ? 'exit' : 'entry'}:${stageTransition?.stageNumber || ''}`}
                tone={focusedTradeForGauge ? 'green' : 'accent'}
              />
              {focusedOtherStrategyTrade && (
                <div className="mb-1.5 px-2.5 py-1.5 rounded-lg border border-amber/35 bg-amber/10 text-[11px] font-mono text-amber flex items-center gap-2">
                  <AlertTriangle size={12} className="shrink-0" />
                  <span className="leading-snug">
                    Entry paused on <strong className="text-text">{focusedOtherStrategyTrade.symbol}</strong> — open {String(focusedOtherStrategyTrade.direction || 'OPEN').toUpperCase()} held by <strong className="text-text">{focusedOtherStrategyTrade.strategy_label || 'another strategy'}</strong>. Live signals continue evaluating.
                  </span>
                </div>
              )}
              <CandidateConditionsGauge
                compact
                opp={bestOpp}
                strategyConfig={diagnosticStrategyConfig}
                activeTrade={focusedTradeForGauge}
                closedTrades={sessionClosedTrades}
                isPaused={isStrategyPaused}
                gateState={effectiveGate}
                gateReason={effectiveReason}
                lastScanTs={lastScanTs}
                tradingMode={activeTradingMode}
                counterpartAntiWhipsaw={counterpartAntiWhipsaw}
                headerAction={gaugeModeSwitchAction}
                ruleFilter={rulesMobileSection}
                entryOpp={matchingOpenTradeForSymbol ? (entrySnapshotOpportunity(matchingOpenTradeForSymbol) || bestOpp) : bestOpp}
                linkedTrade={matchingOpenTradeForSymbol}
                configuredExitRules={rulesDiagnostics.exitRules}
                isSyncing={isBatchSyncing}
                stickyHeader={true}
                hideNearestStrip={true}
                nearestCandidates={isInspectingSnapshot ? [] : nearestCandidatesIndex.topNearest}
                nearestBySignal={isInspectingSnapshot ? {} : nearestCandidatesIndex.nearestBySignal}
                onSelectCandidate={handleSelectNearestCandidate}
                rotationControl={
                  <RotationStatusControl
                    mode={rotationMode}
                    nextSwitchAt={rotationNextSwitchAt}
                    currentReason={lastRotationReason}
                    pendingNext={rotationMeta.pendingNext}
                    poolSize={rotationMeta.poolSize}
                    currentIndex={rotationMeta.currentIndex}
                    isSnapshot={isInspectingSnapshot}
                    onSetMode={handleSetRotationMode}
                    onCycleNext={handleCycleNextCandidate}
                  />
                }
              />
            </div>

            {/* Unified Risk, Stop-Loss & Guard Meters — collapsible by default unless Risk filter is active */}
            {(() => {
              const riskPanelExpanded = rulesMobileSection === 'risk' || isRiskLimitsOpen;
              const rejectedCount = rulesDiagnostics.riskChecks.filter(c => c.status === 'rejected').length;
              const warnCount = rulesDiagnostics.riskChecks.filter(c => c.status === 'clamped' || c.status === 'warning').length;
              const tpRule = rulesDiagnostics.exitRules.find(r => r.key === '_tp_ladder');
              return (
                <div className={cn(
                  "relative overflow-hidden min-w-0",
                  (rulesMobileSection === 'entry' || rulesMobileSection === 'exit') && "hidden"
                )}>
                  <FocusCueBar
                    triggerKey={rulesMobileSection === 'risk' ? `risk:${bestOpp?.symbol || 'portfolio'}` : ''}
                    tone="amber"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (rulesMobileSection === 'risk') {
                        setIsRiskLimitsOpen(true);
                      } else {
                        setIsRiskLimitsOpen(v => !v);
                      }
                    }}
                    aria-expanded={riskPanelExpanded}
                    aria-controls="strategy-risk-limits-panel"
                    data-testid="strategy-risk-limits-toggle"
                    className="w-full px-3 py-2.5 sm:px-3.5 min-h-[42px] flex items-center justify-between gap-2 text-left hover:bg-surface/40 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                  >
                    <div className="flex items-center gap-x-2.5 gap-y-0.5 text-xs font-mono min-w-0 flex-wrap">
                      <ShieldCheck data-micro="25" size={13} className={cn("shrink-0", rejectedCount > 0 ? "text-red" : warnCount > 0 ? "text-amber" : "text-accent")} />
                      <span className="font-bold uppercase tracking-wider text-text font-sans whitespace-nowrap">Risk<span data-micro="50">, SL &amp; Guard</span> Limits</span>
                      <span data-micro="25" className="text-[11px] text-dim hidden sm:inline whitespace-nowrap">{bestOpp.symbol !== '---' ? bestOpp.symbol : 'Portfolio'}</span>
                      {rejectedCount > 0 ? (
                        <span className="text-[10.5px] font-semibold text-red tabular-nums whitespace-nowrap">{rejectedCount} blocked</span>
                      ) : warnCount > 0 ? (
                        <span className="text-[10.5px] font-semibold text-amber tabular-nums whitespace-nowrap">{warnCount} caution</span>
                      ) : (
                        <span className="text-[10.5px] text-green font-semibold whitespace-nowrap"><span data-micro="50">All </span>OK</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {tpRule && (
                        <span data-micro="50" className="text-[10.5px] font-mono text-dim hidden md:inline tabular-nums">
                          {tpRule.label}: <strong className="text-text">{tpRule.paramsText}</strong>
                        </span>
                      )}
                      <ChevronDown size={13} className={cn("text-dim transition-transform duration-150", riskPanelExpanded && "rotate-180")} />
                    </div>
                  </button>

                  <SmoothCollapse isOpen={riskPanelExpanded} id="strategy-risk-limits-panel">
                    <div className="px-3 pb-3 pt-1.5 sm:px-4 sm:pb-3.5 border-t border-border/30 flex flex-col gap-2.5">
                      {tpRule && (
                        <div className="md:hidden text-[11px] font-mono text-dim tabular-nums">
                          {tpRule.label}: <strong className="text-text">{tpRule.paramsText}</strong>
                        </div>
                      )}
                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-5 gap-y-2">
                        {rulesDiagnostics.riskChecks.map(check => {
                          const hasAlert = check.status === 'rejected' || check.status === 'clamped' || check.status === 'warning';
                          let fillScale = null;
                          let barTone = 'bg-accent';
                          if (check.key === 'sl_bounds') {
                            const liveVal = parseFloat(check.liveText);
                            const maxSl = Math.max(0.1, Number(strategyConfig.sl_max_pct ?? 3.0));
                            if (Number.isFinite(liveVal)) {
                              fillScale = Math.max(0, Math.min(1, liveVal / maxSl));
                              barTone = check.status === 'rejected' ? 'bg-red' : check.status === 'clamped' ? 'bg-amber' : 'bg-green';
                            }
                          } else if (check.key === 'risk_cap') {
                            const maxCap = Math.max(0.1, Number(strategyConfig.max_total_risk_pct ?? 5.0));
                            fillScale = Math.max(0, Math.min(1, Number(s.totalRiskPct || 0) / maxCap));
                            barTone = check.status === 'rejected' ? 'bg-red' : check.status === 'warning' ? 'bg-amber' : 'bg-green';
                          } else if (check.key === 'concurrency_whipsaw') {
                            const maxOpen = Math.max(1, Number(strategyConfig.max_open_trades ?? 3));
                            fillScale = Math.max(0, Math.min(1, activeTradeCount / maxOpen));
                            barTone = check.status === 'rejected' ? 'bg-red' : check.status === 'warning' ? 'bg-amber' : 'bg-accent';
                          }

                          return (
                            <div key={check.key} className="py-1 flex flex-col gap-1 text-xs min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <Tooltip content={`${check.configuredText}${check.reasonText ? ` — ${check.reasonText}` : ''}`}>
                                  <span className="font-semibold text-text truncate cursor-help">{check.label}</span>
                                </Tooltip>
                                <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums">
                                  <span className="text-[11px] font-semibold text-text">{check.liveText}</span>
                                  <VerdictTag status={check.status} customLabel={check.verdictLabel} />
                                </div>
                              </div>

                              {fillScale !== null && (
                                <div className="h-1.5 w-full bg-background/80 rounded-full overflow-hidden border border-border/30">
                                  <div
                                    className={cn('h-full w-full origin-left transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform rounded-full', barTone)}
                                    style={{ transform: `scaleX(${fillScale})` }}
                                  />
                                </div>
                              )}

                              <div
                                data-micro={!hasAlert ? '50' : undefined}
                                className={cn(
                                  "text-[11px] font-mono truncate leading-snug",
                                  check.status === 'rejected' ? "text-red font-medium" :
                                  (check.status === 'clamped' || check.status === 'warning') ? "text-amber" :
                                  "text-dim/85"
                                )}
                              >
                                {hasAlert ? check.reasonText : check.configuredText}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </SmoothCollapse>
                </div>
              );
            })()}
          </div>

          {/* Collapsible Live Scanner Preview Bar */}
          <div className="bg-surface/30 border border-border/50 rounded-xl overflow-hidden">
            <button
              type="button"
              onClick={(e) => {
                if (shouldIgnoreTapClick(e)) return;
                setShowScannerPreview(!showScannerPreview);
              }}
              className="w-full px-3 py-2 sm:px-3.5 min-h-[38px] flex items-center justify-between hover:bg-surface/50 transition-colors text-left cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none gap-2 touch-manipulation"
              aria-expanded={showScannerPreview}
            >
              <div className="flex items-center gap-2 text-xs font-mono min-w-0">
                <Zap data-micro="25" size={14} className={cn("shrink-0", (isStrategyPaused || isStrategyGated) ? "text-amber" : "text-accent")} />
                <span className="font-semibold text-text truncate"><span data-micro="50">Live </span>Scanner</span>
                {(isStrategyPaused || isStrategyGated) ? (
                  <span className="text-amber shrink-0">· Paused<span data-micro="50"> ({isStrategyPaused ? 'Manual' : formatGateBadgeLabel(effectiveGate)})</span></span>
                ) : (
                  <span className="text-dim shrink-0">· {strategyScannerResults.length}<span data-micro="50"> pairs</span></span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-accent shrink-0">
                <span data-micro="25">{showScannerPreview ? 'Collapse' : 'Expand'}</span>
                <ChevronDown size={13} className={cn("transition-transform duration-150", showScannerPreview && "rotate-180")} />
              </div>
            </button>
            <SmoothCollapse isOpen={showScannerPreview}>
              <div className="border-t border-border/30">
                <ScannerPreview
                  embedded
                  scannerResults={strategyScannerResults}
                  config={strategyConfig}
                  strategyPaused={isStrategyPaused || isStrategyGated}
                  pauseReason={isStrategyPaused ? 'Strategy automation is paused' : (effectiveReason || '')}
                  onOpen={() => onOpenScanner(s.strategy_label)}
                />
              </div>
            </SmoothCollapse>
          </div>
        </div>
      )}

      {/* TAB 2: Decision Log (Causal Filtering & Trade Story) */}
      {activeTab === 'decisions' && (
        <div className="space-y-2.5 sm:space-y-3 text-left">
          {/* Mobile-First Faceted Filter Bar with Progressive Disclosure */}
          {(() => {
            const secondaryFilterCount =
              (reasonsStage !== 'all' ? 1 : 0) +
              (reasonsSymbol !== 'all' ? 1 : 0) +
              (!hideRoutineMisses ? 1 : 0) +
              (reasonsViewMode !== 'timeline' ? 1 : 0) +
              (reasonsSearch.trim() !== '' ? 1 : 0);
            const hasResettableFilters =
              reasonsOutcome !== 'all' ||
              reasonsStage !== 'all' ||
              reasonsSymbol !== 'all' ||
              reasonsSearch.trim() !== '' ||
              !hideRoutineMisses;
            const handleResetDecisionFilters = () => {
              setReasonsOutcome('all');
              setReasonsStage('all');
              setReasonsSymbol('all');
              setReasonsSearch('');
              setHideRoutineMisses(true);
              setVisibleReasonsLimit(25);
            };

            return (
              <div className="p-2.5 sm:p-3 bg-surface/50 border border-border/50 rounded-xl flex flex-col gap-2">
                {/* Primary Row: Outcome Tabs, Inline Search & Icon-First Filter Controls */}
                {reasonsSearchOpen ? (
                  <InlineSearchBar
                    size="sm"
                    value={reasonsSearch}
                    onChange={setReasonsSearch}
                    onClose={() => setReasonsSearchOpen(false)}
                    placeholder="Filter keyword (SL, MACD, ETH)..."
                    ariaLabel="Filter decision log by keyword"
                    testId="strategy-reasons-search-expanded-bar"
                    doneTestId="strategy-reasons-search-done-btn"
                  />
                ) : (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    {/* Outcome Segmented Filter */}
                    <div className="grid grid-cols-4 sm:inline-flex items-center gap-1 p-1 bg-background/60 border border-border/40 rounded-xl w-full sm:w-auto" role="group" aria-label="Decision outcome">
                      {[
                        { id: 'all', short: 'All', label: 'All', count: reasonOutcomeCounts.all },
                        { id: 'allowed', short: 'Allow', label: 'Allowed / Fired', count: reasonOutcomeCounts.allowed },
                        { id: 'rejected', short: 'Reject', label: 'Rejected / Blocked', count: reasonOutcomeCounts.rejected },
                        { id: 'waiting', short: 'Wait', label: 'Waiting / Miss', count: reasonOutcomeCounts.waiting },
                      ].map(tab => (
                        <button
                          key={tab.id}
                          type="button"
                          aria-pressed={reasonsOutcome === tab.id}
                          onClick={() => {
                            setReasonsOutcome(tab.id);
                            setVisibleReasonsLimit(25);
                          }}
                          className={cn(
                            "min-h-[40px] sm:min-h-[30px] px-2 sm:px-2.5 py-1 text-[11px] sm:text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap flex items-center justify-center gap-1 min-w-0",
                            reasonsOutcome === tab.id
                              ? "bg-surface text-text border border-border/60 shadow-xs"
                              : "text-dim hover:text-text"
                          )}
                        >
                          <span className="sm:hidden truncate">{tab.short}</span>
                          <span className="hidden sm:inline">{tab.label}</span>
                          <span className="text-[10px] sm:text-[11px] font-mono text-dim tabular-nums">{tab.count}</span>
                        </button>
                      ))}
                    </div>

                    {/* Inline Search, Reset & Filter Disclosure Controls */}
                    <div className="flex items-center justify-between sm:justify-end gap-1.5 shrink-0">
                      <div className="sm:hidden flex items-center gap-1.5 text-[11px] font-mono text-dim truncate min-w-0">
                        <span className="tabular-nums">{filteredReasons.length} shown</span>
                        {hideRoutineMisses && reasonOutcomeCounts.routineHidden > 0 && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <span className="truncate">{reasonOutcomeCounts.routineHidden} hidden</span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <InlineSearchTrigger
                          size="sm"
                          shortcutHint
                          value={reasonsSearch}
                          onOpen={() => setReasonsSearchOpen(true)}
                          onClear={() => setReasonsSearch('')}
                          ariaLabel="Filter decision log by keyword"
                          clearAriaLabel="Clear keyword filter"
                          title="Search decision logs"
                          testId="strategy-reasons-search-open-btn"
                        />
                        {hasResettableFilters && (
                          <Tooltip content="Reset decision log filters">
                            <button
                              type="button"
                              onClick={handleResetDecisionFilters}
                              aria-label="Reset decision log filters"
                              className="w-[36px] h-[36px] sm:w-8 sm:h-8 rounded-xl border border-red/25 text-red hover:bg-red/10 flex items-center justify-center cursor-pointer transition-colors shrink-0 focus-visible:ring-2 focus-visible:ring-red focus-visible:outline-none"
                            >
                              <RotateCcw size={13} />
                            </button>
                          </Tooltip>
                        )}
                        <button
                          type="button"
                          data-testid="strategy-decision-filters-toggle"
                          onClick={handleToggleDecisionFilters}
                          aria-expanded={decisionFiltersExpanded}
                          aria-label={decisionFiltersExpanded ? 'Collapse decision log filters' : 'Expand decision log filters'}
                          title="Filter by stage, symbol, and view"
                          className={cn(
                            "min-h-[36px] sm:min-h-[32px] px-2.5 sm:px-3 py-1 rounded-xl border text-[11px] font-semibold flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                            decisionFiltersExpanded || secondaryFilterCount > 0
                              ? "bg-accent/15 border-accent/40 text-accent"
                              : "bg-background/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                          )}
                        >
                          <SlidersHorizontal size={12} className="shrink-0" />
                          <span className="hidden sm:inline">Filters</span>
                          {secondaryFilterCount > 0 && (
                            <span className="font-mono text-[10px] tabular-nums">({secondaryFilterCount})</span>
                          )}
                          <ChevronDown size={12} className={cn("transition-transform duration-200", decisionFiltersExpanded && "rotate-180")} />
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Quiet 1-Line Collapsed Facet Summary + Quick Copy */}
                {!decisionFiltersExpanded && (
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-dim pt-1.5 border-t border-border/25">
                    <div className="flex items-center gap-x-2.5 gap-y-0.5 flex-wrap min-w-0">
                      <span className="whitespace-nowrap">
                        View:{' '}
                        <strong className={cn("font-semibold", reasonsViewMode === 'story' ? "text-accent" : "text-text")}>
                          {reasonsViewMode === 'story' ? 'By Symbol' : 'Timeline'}
                        </strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => setHideRoutineMisses(!hideRoutineMisses)}
                        className="hover:text-text underline decoration-dotted underline-offset-2 cursor-pointer transition-colors whitespace-nowrap"
                      >
                        {hideRoutineMisses
                          ? `Misses hidden (${reasonOutcomeCounts.routineHidden})`
                          : 'Showing misses'}
                      </button>
                      {reasonsStage !== 'all' && (
                        <span className="whitespace-nowrap">Stage: <strong className="text-accent font-semibold">{reasonsStage}</strong></span>
                      )}
                      {reasonsSymbol !== 'all' && (
                        <span className="whitespace-nowrap">Pair: <strong className="text-accent font-semibold">{reasonsSymbol}</strong></span>
                      )}
                      {reasonsSearch.trim() !== '' && (
                        <span className="truncate max-w-[140px] whitespace-nowrap">Match: <strong className="text-accent font-semibold">&ldquo;{reasonsSearch.trim()}&rdquo;</strong></span>
                      )}
                      <span className="hidden sm:inline tabular-nums whitespace-nowrap">{filteredReasons.length} shown</span>
                    </div>

                    <button
                      type="button"
                      disabled={filteredReasons.length === 0}
                      onClick={() => handleCopyLogScope('filtered')}
                      aria-label={copiedLogScope === 'filtered' ? 'Copied filtered logs' : 'Copy filtered logs'}
                      title="Copy filtered logs"
                      className={cn(
                        "min-h-[30px] min-w-[30px] sm:min-h-[26px] sm:min-w-0 px-2 py-0.5 rounded-lg border text-[11px] font-mono transition-colors inline-flex items-center justify-center gap-1 shrink-0 cursor-pointer disabled:opacity-40",
                        copiedLogScope === 'filtered'
                          ? "bg-green/10 border-green/40 text-green font-semibold"
                          : "bg-background/60 border-border/50 text-text/80 hover:text-accent hover:border-accent/40"
                      )}
                    >
                      {copiedLogScope === 'filtered' ? <Check size={12} /> : <Copy size={12} className="text-dim" />}
                      <span className="hidden sm:inline">{copiedLogScope === 'filtered' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                )}

                {/* Progressive Disclosure: Secondary Facets, View Switcher & Bulk Copy */}
                <SmoothCollapse isOpen={decisionFiltersExpanded}>
                  <div className="pt-2 border-t border-border/30 flex flex-col gap-2.5">
                    {/* View Mode & Noise Filter */}
                    <div className="grid grid-cols-2 sm:flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setHideRoutineMisses(!hideRoutineMisses)}
                        aria-pressed={hideRoutineMisses}
                        className={cn(
                          "min-h-[40px] sm:min-h-[32px] px-2.5 py-1 rounded-xl border text-[11px] sm:text-xs font-medium cursor-pointer transition-colors whitespace-nowrap flex items-center justify-center",
                          hideRoutineMisses
                            ? "bg-accent/10 border-accent/40 text-accent"
                            : "bg-background/50 border-border/40 text-dim hover:text-text"
                        )}
                      >
                        {hideRoutineMisses
                          ? `Misses Hidden (${reasonOutcomeCounts.routineHidden})`
                          : 'Show Misses'}
                      </button>

                      <div className="grid grid-cols-2 sm:inline-flex items-center gap-0.5 p-1 bg-background/60 border border-border/40 rounded-xl shrink-0">
                        <button
                          type="button"
                          onClick={() => setReasonsViewMode('timeline')}
                          className={cn(
                            "min-h-[36px] sm:min-h-[26px] px-2.5 py-1 text-[11px] sm:text-xs font-medium rounded-lg cursor-pointer transition-colors whitespace-nowrap",
                            reasonsViewMode === 'timeline' ? "bg-surface text-text shadow-xs" : "text-dim hover:text-text"
                          )}
                        >
                          Timeline
                        </button>
                        <button
                          type="button"
                          onClick={() => setReasonsViewMode('story')}
                          className={cn(
                            "min-h-[36px] sm:min-h-[26px] px-2.5 py-1 text-[11px] sm:text-xs font-medium rounded-lg cursor-pointer transition-colors whitespace-nowrap",
                            reasonsViewMode === 'story' ? "bg-surface text-text shadow-xs" : "text-dim hover:text-text"
                          )}
                        >
                          By Symbol
                        </button>
                      </div>
                    </div>

                    {/* Stage & Symbol Facets */}
                    <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-center">
                      <div className="col-span-1 sm:col-span-5">
                        <BrandedSelect
                          aria-label="Filter by lifecycle stage"
                          value={reasonsStage}
                          onChange={(e) => {
                            setReasonsStage(e.target.value);
                            setVisibleReasonsLimit(25);
                          }}
                          size="md"
                          className="min-h-[38px] sm:min-h-[34px] bg-background/70 font-mono font-medium"
                        >
                          <option value="all">All Stages</option>
                          <option value="1">1. Discovery</option>
                          <option value="2">2. Entry Signals</option>
                          <option value="3">3. Risk &amp; SL</option>
                          <option value="4">4. Execution</option>
                          <option value="5">5. Protection</option>
                          <option value="6">6. Exit</option>
                        </BrandedSelect>
                      </div>

                      <div className="col-span-1 sm:col-span-5">
                        <BrandedSelect
                          aria-label="Filter by symbol"
                          value={reasonsSymbol}
                          onChange={(e) => {
                            setReasonsSymbol(e.target.value);
                            setVisibleReasonsLimit(25);
                          }}
                          size="md"
                          className="min-h-[38px] sm:min-h-[34px] bg-background/70 font-mono font-medium"
                        >
                          <option value="all">All Pairs ({availableReasonSymbols.length})</option>
                          {reasonsSymbol !== 'all' && !availableReasonSymbols.includes(reasonsSymbol) && (
                            <option value={reasonsSymbol}>{reasonsSymbol} (0)</option>
                          )}
                          {availableReasonSymbols.map(sym => (
                            <option key={sym} value={sym}>{sym}</option>
                          ))}
                        </BrandedSelect>
                      </div>

                      <div className="hidden sm:flex sm:col-span-2 items-center justify-end gap-2 text-[11px] font-mono text-dim px-0.5">
                        <span className="tabular-nums">{filteredReasons.length} shown</span>
                        {hasResettableFilters && (
                          <button
                            type="button"
                            onClick={handleResetDecisionFilters}
                            aria-label="Reset all decision filters"
                            title="Reset filters"
                            className="min-h-[28px] px-2 py-1 rounded-lg border border-red/25 text-red hover:bg-red/10 font-semibold cursor-pointer transition-colors inline-flex items-center gap-1"
                          >
                            <RotateCcw size={12} />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Bulk Copy Actions: Visible / Filtered / All */}
                    <div className="pt-2 border-t border-border/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] font-mono">
                      <div className="flex items-center gap-1.5 text-dim min-w-0">
                        <Copy size={12} className="text-accent shrink-0" />
                        <span className="truncate">
                          Copy logs (<span className="tabular-nums text-text/90">{displayedLogItems.length}</span> visible · <span className="tabular-nums text-text/90">{filteredReasons.length}</span> filtered · <span className="tabular-nums text-text/90">{strategyReasons.length}</span> all)
                        </span>
                      </div>
                      <div className="grid grid-cols-3 sm:inline-flex items-center gap-1.5 shrink-0">
                        {[
                          { id: 'visible', label: 'Visible', count: displayedLogItems.length, title: 'Copy currently visible log entries' },
                          { id: 'filtered', label: 'Filtered', count: filteredReasons.length, title: 'Copy all log entries matching active filters' },
                          { id: 'all', label: 'All', count: strategyReasons.length, title: 'Copy all unfiltered decision log entries for this strategy' },
                        ].map(opt => {
                          const isCopied = copiedLogScope === opt.id;
                          const isDisabled = opt.count === 0;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={isDisabled}
                              title={opt.title}
                              onClick={() => handleCopyLogScope(opt.id)}
                              className={cn(
                                "min-h-[38px] sm:min-h-[28px] px-2.5 py-1 rounded-xl border text-[11px] font-mono transition-colors flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                                isCopied
                                  ? "bg-green/10 border-green/40 text-green font-semibold"
                                  : "bg-background/60 border-border/50 text-text/85 hover:text-accent hover:border-accent/40"
                              )}
                            >
                              {isCopied ? <Check size={11} className="shrink-0" /> : <Copy size={11} className="shrink-0 text-dim" />}
                              <span>{isCopied ? 'Copied' : opt.label}</span>
                              <span className="text-[10px] text-dim tabular-nums">({opt.count})</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </SmoothCollapse>
              </div>
            );
          })()}

          {/* Decision Results */}
          {filteredReasons.length === 0 ? (
            <div className="p-6 sm:p-8 text-center bg-surface/30 border border-border/40 rounded-xl">
              <FileText size={22} className="mx-auto text-dim/40 mb-2" />
              <div className="text-xs font-semibold text-text mb-1">No matching decision events</div>
              <p className="text-xs text-dim max-w-md mx-auto">
                Try toggling &ldquo;Show Misses&rdquo; or resetting the stage/pair filters.
              </p>
            </div>
          ) : reasonsViewMode === 'timeline' ? (
            <div className="border border-border/50 bg-surface/20 rounded-xl divide-y divide-border/25 sm:max-h-[540px] sm:overflow-y-auto">
              {displayedTimelineReasons.map(item => {
                const isCopied = copiedReasonId === item.id;
                const isExpanded = !!expandedReasonIds[item.id];
                return (
                  <div key={item.id} className="px-3 py-2.5 sm:px-3.5 hover:bg-surface/40 transition-colors group">
                    {/* Mobile-clean top row: Outcome + Symbol + Direction on left, Age + Copy on right */}
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 min-w-0 font-mono truncate">
                        <VerdictTag status={item.verdictStatus || item.outcome} customLabel={item.verdictLabel} />
                        {item.symbol && item.symbol !== '---' && (
                          <span className="font-semibold text-text truncate">
                            {String(item.symbol).replace(/USDT$/i, '')}
                            {String(item.symbol).endsWith('USDT') && <span data-micro="50">USDT</span>}
                          </span>
                        )}
                        {item.direction && (
                          <span className={cn("font-semibold shrink-0", item.direction === 'LONG' || item.direction === 'long' ? "text-green" : "text-red")}>
                            {item.direction.toUpperCase()}
                          </span>
                        )}
                        <span data-micro="50" className="text-dim hidden sm:inline" aria-hidden="true">·</span>
                        <span data-micro="50" className="text-dim hidden sm:inline shrink-0">{item.stage}</span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 font-mono text-[11px] text-dim">
                        <time dateTime={new Date(item.timestamp).toISOString()} title={new Date(item.timestamp).toLocaleString()} className="tabular-nums cursor-help">
                          <span data-micro="50" className="hidden sm:inline">{formatClockTime(item.timestamp)} · </span><LiveRelativeTime ts={item.timestamp} nowMs={decisionLogNowMs} />
                        </time>
                        <button
                          type="button"
                          data-micro="25"
                          onClick={() => handleCopyReason(item)}
                          className="opacity-100 sm:opacity-0 sm:group-hover:opacity-100 p-1.5 sm:p-1 text-dim hover:text-text cursor-pointer"
                          title="Copy decision details"
                          aria-label="Copy decision details"
                        >
                          {isCopied ? <Check size={12} className="text-green" /> : <Copy size={12} />}
                        </button>
                      </div>
                    </div>

                    {/* Title + Stage on compact mobile row */}
                    <div className="mt-1 flex items-baseline gap-1.5 flex-wrap">
                      <span className="text-xs font-semibold text-text leading-snug">{item.title}</span>
                      <span data-micro="50" className="sm:hidden text-[10px] font-mono text-dim">{item.stage}</span>
                    </div>

                    <p className="text-xs text-text/80 leading-relaxed mt-0.5 break-words">
                      {item.reason}
                    </p>

                    {item.details && Object.keys(item.details).length > 0 && (
                      <div className="mt-1.5">
                        <button
                          type="button"
                          onClick={() => toggleReasonDetails(item.id)}
                          className="text-[11px] font-mono text-dim hover:text-accent flex items-center gap-1 cursor-pointer py-0.5"
                        >
                          <span>{isExpanded ? <>Hide<span data-micro="50"> parameters</span></> : <>Param<span data-micro="50">eters &amp; values</span></>}</span>
                          <ChevronDown size={11} className={cn("transition-transform", isExpanded && "rotate-180")} />
                        </button>
                        <SmoothCollapse isOpen={isExpanded}>
                          <div className="mt-1.5 pt-1.5 border-t border-border/20 grid grid-cols-1 xs:grid-cols-2 sm:flex sm:flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-dim">
                            {Object.entries(item.details).map(([k, v]) => {
                              const formatted = formatDiagnosticDetailEntry(k, v);
                              if (!formatted) return null;
                              return (
                                <span key={k} className="min-w-0 truncate">
                                  <span className="text-dim/80">{formatted.label}:</span>{' '}
                                  <strong className="text-text tabular-nums">{formatted.value}</strong>
                                </span>
                              );
                            })}
                          </div>
                        </SmoothCollapse>
                      </div>
                    )}
                  </div>
                );
              })}

              {filteredReasons.length > displayedTimelineReasons.length && (
                <div className="p-2.5 text-center bg-surface/30">
                  <button
                    type="button"
                    onClick={() => setVisibleReasonsLimit(prev => prev + 25)}
                    className="min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-semibold text-accent hover:bg-accent/10 transition-colors cursor-pointer"
                  >
                    Show more ({filteredReasons.length - displayedTimelineReasons.length} remaining)
                  </button>
                </div>
              )}
            </div>
          ) : (
            /* Grouped By Symbol Story Mode */
            <div className="space-y-2.5 sm:space-y-3 sm:max-h-[540px] sm:overflow-y-auto sm:pr-0.5">
              {groupedStories.map(group => (
                <div key={group.symbol} className="border border-border/50 bg-surface/25 rounded-xl overflow-hidden">
                  <div className="px-3 py-2 sm:px-3.5 bg-surface/50 border-b border-border/30 flex items-center justify-between gap-2 text-xs font-mono">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-bold text-text truncate">{group.symbol}</span>
                      <span className="text-dim shrink-0">· {group.events.length}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <VerdictTag status={group.latestVerdictStatus || group.latestOutcome} customLabel={group.latestVerdictLabel} />
                      <span className="text-dim tabular-nums"><LiveRelativeTime ts={group.latestTs} nowMs={decisionLogNowMs} /></span>
                    </div>
                  </div>
                  <div className="divide-y divide-border/20">
                    {group.events.map(item => (
                      <div key={item.id} className="px-3 py-2 sm:px-3.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                        <div className="min-w-0">
                          <div className="flex items-center justify-between sm:justify-start gap-2 flex-wrap">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <VerdictTag status={item.verdictStatus || item.outcome} customLabel={item.verdictLabel} />
                              <span className="font-mono text-dim shrink-0">{item.stage}</span>
                            </div>
                            <time className="sm:hidden text-[10px] font-mono text-dim tabular-nums shrink-0">
                              {formatClockTime(item.timestamp)}
                            </time>
                          </div>
                          <div className="font-semibold text-text mt-0.5 leading-snug">{item.title}</div>
                          <p className="text-text/80 mt-0.5 leading-snug break-words">{item.reason}</p>
                        </div>
                        <time className="hidden sm:block text-[11px] font-mono text-dim tabular-nums shrink-0">
                          {formatClockTime(item.timestamp)}
                        </time>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Performance & Charts */}
      {activeTab === 'performance' && (
        <div className="space-y-3 sm:space-y-4">
          {/* Quant Metrics Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-5 auto-rows-fr items-stretch gap-2 sm:gap-2.5">
            <StatCard
              compact
              label="Avg R"
              value={stratPerformance.rCount > 0 ? fmtR(stratPerformance.avgR, 2) : '---'}
              color={stratPerformance.rCount > 0 ? (stratPerformance.avgR > 0 ? "text-green" : stratPerformance.avgR < 0 ? "text-red" : "text-text") : "text-dim"}
              subValue={stratPerformance.rCount > 0 ? `Cum ${fmtR(stratPerformance.totalR, 1)} · ${stratPerformance.rCount}R` : 'No R data'}
              tooltipText={stratPerformance.rCount > 0
                ? `Mean realized R-multiple across ${stratPerformance.rCount} closed trades (normalized to 1R initial risk). Avg Win: ${fmtR(stratPerformance.avgWinR, 2)} · Avg Loss: ${fmtR(stratPerformance.avgLossR, 2)} · Total: ${fmtR(stratPerformance.totalR, 2)}.`
                : 'Average realized R-multiple per trade (normalized to 1R initial risk) for size-independent strategy comparison.'}
            />
            <StatCard
              compact
              label="Hit Rate Ratio"
              value={hitRateRatioText}
              color={stratPerformance.hitRateRatio >= 1.15 ? "text-green" : stratPerformance.hitRateRatio <= 0.85 ? "text-amber" : "text-text"}
              subValue={`Base: ${(typeof analytics?.overallWinRate === 'number' ? analytics.overallWinRate : 50).toFixed(0)}% · BE: ${stratPerformance.breakevenWr}%`}
              tooltipText="Hit rate ratio relative to overall performance baseline. Thresholds: >= 1.15 Expansion, <= 0.85 Contraction."
            />
            <StatCard
              compact
              label="Sharpe (Sh)"
              value={stratPerformance.total > 1 ? stratPerformance.sharpe.toFixed(2) : '---'}
              color={stratPerformance.sharpe >= 1.5 ? "text-green" : stratPerformance.sharpe >= 1.0 ? "text-amber" : stratPerformance.sharpe < 0 ? "text-red" : "text-text"}
              subValue="Target: >= 1.50"
              tooltipText="Sharpe Ratio (Risk-Adjusted Return). Recommended: >= 1.00 (Acceptable), >= 1.50 (Good), >= 2.00 (Excellent)."
            />
            <StatCard
              compact
              label="Sortino (So)"
              value={stratPerformance.total > 1 ? stratPerformance.sortino.toFixed(2) : '---'}
              color={stratPerformance.sortino >= 2.0 ? "text-green" : stratPerformance.sortino >= 1.0 ? "text-amber" : stratPerformance.sortino < 0 ? "text-red" : "text-text"}
              subValue="Target: >= 2.00"
              tooltipText="Sortino Ratio (Downside Risk-Adjusted Return). Recommended: >= 1.00 (Acceptable), >= 2.00 (Good), >= 3.00 (Excellent)."
            />
            <StatCard
              compact
              label="Closed Trades"
              value={`${stratPerformance.total}`}
              color="text-text"
              subValue={`${stratPerformance.wins}W · ${stratPerformance.losses}L`}
              tooltipText="Total closed historical executions attributed to this strategy."
            />
          </div>

          <div className="border border-border/50 bg-surface/30 rounded-2xl overflow-hidden flex flex-col gap-3 p-3 sm:p-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 border-b border-border/20">
              <div className="flex items-center gap-2 text-left">
                <BarChart3 size={15} className="text-accent shrink-0" />
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-text">Strategy Performance Overlay</span>
                  <p className="text-[11px] text-dim">Cumulative PnL ($) and rolling Hit Rate (%)</p>
                </div>
              </div>

              <div className="flex flex-wrap sm:inline-flex items-center p-0.5 bg-surface/60 rounded-xl border border-border/40 text-dim gap-0.5 sm:gap-1 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => setShowPnl(!showPnl)}
                  aria-pressed={showPnl}
                  className={cn(
                    "min-h-[34px] sm:min-h-0 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-center whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    showPnl ? "bg-background border border-border/60 text-green" : "text-dim hover:text-text"
                  )}
                >
                  PnL
                </button>
                <button
                  type="button"
                  onClick={() => setShowHitRate(!showHitRate)}
                  aria-pressed={showHitRate}
                  className={cn(
                    "min-h-[34px] sm:min-h-0 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-center whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    showHitRate ? "bg-background border border-border/60 text-accent" : "text-dim hover:text-text"
                  )}
                >
                  <span className="sm:hidden">WR%</span>
                  <span className="hidden sm:inline">Hit Rate</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPf(!showPf)}
                  aria-pressed={showPf}
                  className={cn(
                    "min-h-[34px] sm:min-h-0 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-center whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    showPf ? "bg-background border border-border/60 text-purple" : "text-dim hover:text-text"
                  )}
                >
                  PF
                </button>
                <button
                  type="button"
                  onClick={() => setShowSharpe(!showSharpe)}
                  aria-pressed={showSharpe}
                  className={cn(
                    "min-h-[34px] sm:min-h-0 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-center whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    showSharpe ? "bg-background border border-border/60 text-amber" : "text-dim hover:text-text"
                  )}
                >
                  Sh
                </button>
                <button
                  type="button"
                  onClick={() => setShowSortino(!showSortino)}
                  aria-pressed={showSortino}
                  className={cn(
                    "min-h-[34px] sm:min-h-0 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-center whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    showSortino ? "bg-background border border-border/60 text-accent" : "text-dim hover:text-text"
                  )}
                >
                  So
                </button>
                <button
                  type="button"
                  onClick={() => setShowAvgR(!showAvgR)}
                  aria-pressed={showAvgR}
                  data-testid="perf-overlay-header-avgr"
                  className={cn(
                    "min-h-[34px] sm:min-h-0 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-center whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    showAvgR ? "bg-background border border-accent/50 text-accent" : "text-dim hover:text-text"
                  )}
                >
                  Avg R
                </button>
                <button
                  type="button"
                  onClick={() => setShowStreaks(!showStreaks)}
                  aria-pressed={showStreaks}
                  data-testid="perf-overlay-header-streaks"
                  className={cn(
                    "min-h-[34px] sm:min-h-0 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-center whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    showStreaks ? "bg-background border border-green/50 text-green" : "text-dim hover:text-text"
                  )}
                >
                  Streaks
                </button>
                <button
                  type="button"
                  onClick={() => setShowConfigMarkers(!showConfigMarkers)}
                  aria-pressed={showConfigMarkers}
                  data-testid="perf-overlay-toggle-cfg"
                  className={cn(
                    "min-h-[34px] sm:min-h-0 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-center whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    showConfigMarkers ? "bg-background border border-amber/50 text-amber" : "text-dim hover:text-text"
                  )}
                >
                  Cfg
                </button>
                <button
                  type="button"
                  onClick={() => setShowWhatIf(!showWhatIf)}
                  aria-pressed={showWhatIf}
                  data-testid="perf-overlay-header-whatif"
                  className={cn(
                    "min-h-[34px] sm:min-h-0 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    showWhatIf ? "bg-background border border-purple/50 text-accent" : "text-dim hover:text-text"
                  )}
                >
                  <FlaskConical size={11} />
                  What-If
                </button>
              </div>
            </div>

            {(showPnl || showHitRate || showPf || showSharpe || showSortino || showAvgR || showStreaks) ? (
              <Suspense fallback={<ChartPanelSkeleton height={220} label="Loading strategy performance chart" />}>
                <LazyStrategyPerformanceOverlayChart
                  trades={strategyTrades}
                  height={220}
                  showPnl={showPnl}
                  showHitRate={showHitRate}
                  showPf={showPf}
                  showSharpe={showSharpe}
                  showSortino={showSortino}
                  showAvgR={showAvgR}
                  showStreaks={showStreaks}
                  showConfigMarkers={showConfigMarkers}
                  showWhatIf={showWhatIf}
                  totalConfigChangesCount={strategyConfigOverlayMarkers.length}
                  startingBalance={startingBal}
                  configChanges={showConfigMarkers ? strategyConfigOverlayMarkers : []}
                  strategyConfig={strategyConfig}
                  strategyLabel={stratName}
                  onApplyWhatIfPatch={handleApplySelectivityPatch}
                  onToggleSeries={(key) => {
                    if (key === 'showPnl') setShowPnl((v) => !v);
                    else if (key === 'showHitRate') setShowHitRate((v) => !v);
                    else if (key === 'showPf') setShowPf((v) => !v);
                    else if (key === 'showSharpe') setShowSharpe((v) => !v);
                    else if (key === 'showSortino') setShowSortino((v) => !v);
                    else if (key === 'showAvgR') setShowAvgR((v) => !v);
                    else if (key === 'showStreaks') setShowStreaks((v) => !v);
                    else if (key === 'showConfigMarkers') setShowConfigMarkers((v) => !v);
                    else if (key === 'showWhatIf') setShowWhatIf((v) => !v);
                  }}
                />
              </Suspense>
            ) : (
              <div className="py-6 flex flex-col items-center justify-center text-center bg-background/20 border border-dashed border-border/40 rounded-xl">
                <BarChart3 size={18} className="text-dim/40 mb-1" />
                <span className="text-xs font-medium text-dim">Chart layers hidden</span>
              </div>
            )}

            <div className="pt-2 border-t border-border/20">
              <button
                type="button"
                onClick={() => setIsCalendarOpen(!isCalendarOpen)}
                aria-expanded={isCalendarOpen}
                aria-controls="calendar-content"
                className="w-full min-h-[42px] py-2 flex items-center justify-between text-left hover:bg-surface/50 transition-colors cursor-pointer rounded-xl px-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
              >
                <div className="flex items-center gap-2">
                  <CalendarIcon size={13} className="text-accent" />
                  <span className="text-xs font-semibold text-text">Daily Calendar Breakdown</span>
                </div>
                <ChevronDown size={14} className={cn("text-dim transition-transform duration-150", isCalendarOpen && "rotate-180")} />
              </button>
              <SmoothCollapse isOpen={isCalendarOpen} id="calendar-content">
                <div className="pt-2 overflow-x-auto">
                  <Suspense fallback={<CalendarGridSkeleton />}>
                    <LazyStrategyCalendarPnL trades={strategyTrades} strategyFilter="ALL" strategyConfig={diagnosticStrategyConfig} />
                  </Suspense>
                </div>
              </SmoothCollapse>
            </div>
          </div>

          {strategyTrades.length >= 5 && (
            <div className="bg-surface/30 border border-border/50 rounded-2xl overflow-hidden">
              <button
                type="button"
                onClick={() => setIsSelectivityOpen(v => !v)}
                aria-expanded={isSelectivityOpen}
                aria-controls="strategy-selectivity-content"
                className="w-full min-h-[42px] px-3 py-2 sm:px-4 flex items-center justify-between text-left hover:bg-surface/50 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <SlidersHorizontal size={13} className="text-accent shrink-0" />
                  <span className="text-xs font-semibold text-text truncate">Trade Selectivity &amp; Filter Tuning</span>
                  <span className="text-[10.5px] font-mono text-dim hidden sm:inline">· {strategyTrades.length} trades analyzed</span>
                </div>
                <ChevronDown size={14} className={cn("text-dim shrink-0 transition-transform duration-150", isSelectivityOpen && "rotate-180")} />
              </button>
              <SmoothCollapse isOpen={isSelectivityOpen} id="strategy-selectivity-content">
                <div className="p-2.5 sm:p-3 border-t border-border/30">
                  <TradeSelectivityCard
                    trades={strategyTrades}
                    strategyLabel={s?.strategy_label}
                    hitRateRatio={stratPerformance?.hitRateRatio}
                    onApplyPatch={handleApplySelectivityPatch}
                  />
                </div>
              </SmoothCollapse>
            </div>
          )}

          {strategyTrades.length > 0 && (
            <div className="bg-surface/30 border border-border/50 rounded-2xl overflow-hidden">
              <button
                type="button"
                onClick={() => setIsActivityChartOpen(v => !v)}
                aria-expanded={isActivityChartOpen}
                aria-controls="strategy-activity-chart-content"
                className="w-full min-h-[42px] px-3 py-2 sm:px-4 flex items-center justify-between text-left hover:bg-surface/50 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <BarChart3 size={13} className="text-accent shrink-0" />
                  <span className="text-xs font-semibold text-text truncate">Trade Activity &amp; Config Change Timeline</span>
                </div>
                <ChevronDown size={14} className={cn("text-dim shrink-0 transition-transform duration-150", isActivityChartOpen && "rotate-180")} />
              </button>
              <SmoothCollapse isOpen={isActivityChartOpen} id="strategy-activity-chart-content">
                <div className="p-2.5 sm:p-3 border-t border-border/30">
                  <Suspense fallback={<ChartPanelSkeleton height={215} label="Loading trade activity chart" />}>
                    <LazyTradeActivityConfigChart
                      trades={strategyTrades}
                      promotionEvents={strategyPromotionEvents}
                      strategyLabel={s?.strategy_label}
                      mode={activeTradingMode}
                    />
                  </Suspense>
                </div>
              </SmoothCollapse>
            </div>
          )}
        </div>
      )}
      </SmoothSwap>

      <TradeDetailDrawerHost
        isOpen={!!selectedTrade}
        trade={selectedTrade}
        onClose={() => setSelectedTradeId(null)}
        fallback={<ModalDrawerSkeleton inline />}
      >
        {selectedTrade && (
          <TradeDetailModal
            embedded
            isOpen={!!selectedTrade}
            onClose={() => setSelectedTradeId(null)}
            trade={selectedTrade}
            onTradeClose={handleCloseTrade}
          />
        )}
      </TradeDetailDrawerHost>

    </div>
  )
}

export default StrategyDetailView
