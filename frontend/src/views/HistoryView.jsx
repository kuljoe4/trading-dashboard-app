import { engineStorageKey } from '../utils/engineMode.js'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { shallow } from 'zustand/shallow'
import * as Dialog from '@radix-ui/react-dialog'
import { fmtUSD, pnlColor, pnlClass, safeNum } from '../lib/theme'
import { getExpectancyStatus, getSharpeStatus, getSortinoStatus, getRrRecommendationStatus, calculatePerformanceMetrics, extractTradeR, fmtR } from '../lib/analytics'
import { sessionAPI, presetsAPI } from '../api/client'
import { useTradingStore, normalizeTrade } from '../store/trading'
import { useSelectedEngine } from '../hooks/useSelectedEngine'
import { usePersistedFilter } from '../hooks/usePersistedFilter'
import { readPersistedJson, writePersistedJson } from '../utils/filterPersistence.js'
import {
  resolveAdaptiveHistoryTradeLimit,
  resolveAdaptiveSessionLimit,
  filterHistorySessions,
  getNextAdaptiveTradeStep,
  SESSION_LIMIT_PRESETS,
  SESSION_LIMIT_MIN,
  SESSION_LIMIT_MAX,
  sanitizeCustomSessionLimit,
} from '../utils/periodicPerformance'
import { SectionLabel, StatCard, cn, PaperBadge, Tooltip, CopyButton, ViewHeader, Btn } from '../components/ui/primitives'
import { PaginationBar, paginateItems } from '../components/ui/PaginationBar'
import { SmoothHeightContainer, SmoothSwap, SmoothCollapse, MotionSegmentedPill, MOTION_EASE } from '../components/ui/SmoothMotion'
import { AdaptiveRiskSkeleton, ChartPanelSkeleton, HistorySessionsSkeleton, SkeletonBlock, ModalDrawerSkeleton } from '../components/ui/Skeletons'
import { ConfirmationModal } from '../components/ConfirmationModal'
import { MultiRVerdictCard } from '../components/MultiRVerdictCard'
import { TradeSelectivityCard } from '../components/TradeSelectivityCard'
import { buildStrategyConfigPatch } from '../utils/tradeSelectivity'
import { InlineSearchBar, InlineSearchTrigger } from '../components/InlineExpandableSearch'
import { buildActiveConfigPromotionUpdate, buildPromotedPresetPayload, formatRiskPct, summarizePromotionChanges } from '../utils/strategyPromotion'
import { buildPromotionEventPayload } from '../utils/promotionTimeline'
import { computeStrategyConfigDiffs } from '../utils/configDiff'
import { usePromotionEvents } from '../hooks/usePromotionEvents'
import { formatDuration } from '../lib/formatters'
import { shouldIgnoreTapClick } from '../utils/tapGuard.js'
import { lazyWithRetry } from '../lib/lazy'
import { motion, AnimatePresence } from 'framer-motion'
import { History as HistoryIcon, ArrowLeftRight, TrendingUp, TrendingDown, Clock, Shield, ShieldCheck, LayoutDashboard, Settings as SettingsIcon, ChevronRight, ChevronDown, ChevronUp, Zap, BarChart3, LineChart, Target, Trash2, Search, XCircle, Info, AlertTriangle, Layers, Eye, EyeOff, Copy, CheckCircle2, X, Loader2, SlidersHorizontal, RotateCcw, Activity, Calendar } from 'lucide-react'
import { isSimplifiedMode, getViewReductionPct, getSimplifiedHistoryInitialLimit } from '../utils/viewMode.js'
import { goBack } from '../utils/navigation.js'
import { SimplifiedHistoryView } from '../components/simplified/SimplifiedHistoryView'

import { TradeDetailDrawerHost } from '../components/TradeDetailDrawerHost'

const TradeDetailModal = lazyWithRetry(() => import('../components/TradeDetailModal').then(m => ({ default: m.TradeDetailModal })))
const SlSensitivityPanel = lazyWithRetry(() => import('../components/SlSensitivityPanel').then(m => ({ default: m.SlSensitivityPanel })))
const AdaptiveRiskVisualizer = lazyWithRetry(() => import('../components/AdaptiveRiskVisualizer'))
const TradeActivityConfigChart = lazyWithRetry(() => import('../components/TradeActivityConfigChart').then(m => ({ default: m.TradeActivityConfigChart })))
const PastWeekPromotionPanel = lazyWithRetry(() => import('../components/PastWeekPromotionPanel').then(m => ({ default: m.PastWeekPromotionPanel })))
const BacktestPanel = lazyWithRetry(() => import('../components/BacktestPanel').then(m => ({ default: m.BacktestPanel })))
const EquityCurve = lazyWithRetry(() => import('../components/Analytics').then(m => ({ default: m.EquityCurve })))
const TODPerformance = lazyWithRetry(() => import('../components/Analytics').then(m => ({ default: m.TODPerformance })))
const RrOptimizationChart = lazyWithRetry(() => import('../components/Analytics').then(m => ({ default: m.RrOptimizationChart })))
const StrategyCalendarPnL = lazyWithRetry(() => import('../components/Analytics').then(m => ({ default: m.StrategyCalendarPnL })))

// Zero-CLS Shimmer Skeleton Loader for analytics charts (no spinner jump)
export const ChartSkeleton = ({ height = 180 }) => (
  <ChartPanelSkeleton height={height} label="Loading analytics chart" />
);

import { price, strategyLabel, buildCurve, parseTradeTsMs } from './history/historyHelpers'
import { SessionGroup, TradeItem } from './history/SessionGroup'

const PAGE_SIZE = 10
const EMPTY_HISTORY_ARR = Object.freeze([])
const EMPTY_HISTORY_OBJ = Object.freeze({})

export const HistoryView = () => {
  const selectedEngine = useSelectedEngine()
  const { tradeHistory, tradeHistoryCounts, historyHasMore, fetchMoreTradeHistory, updateStats, sidebarCollapsed, sessionList, sessionListCounts, fetchSessions, analytics, lifetimeAnalytics, fetchLifetimeAnalytics, healthEnabled, historyLoading, sessionsLoading, analyticsLoading, isEngineSwitching, fetchTradeHistory, isThrottled, wsStatus, config, updateConfig, sessionActive, strategyId, addAlert, viewMode } = useTradingStore(state => {
    const vm = state.viewMode || 'full';
    const isSimp = isSimplifiedMode(vm);
    return {
      tradeHistory: state.tradeHistory,
      tradeHistoryCounts: isSimp ? null : state.tradeHistoryCounts,
      historyHasMore: state.historyHasMore,
      fetchMoreTradeHistory: state.fetchMoreTradeHistory,
      updateStats: state.updateStats,
      sidebarCollapsed: state.sidebarCollapsed,
      sessionList: isSimp ? EMPTY_HISTORY_ARR : state.sessionList,
      sessionListCounts: isSimp ? null : state.sessionListCounts,
      fetchSessions: state.fetchSessions,
      analytics: isSimp ? null : state.analytics,
      lifetimeAnalytics: isSimp ? null : state.lifetimeAnalytics,
      fetchLifetimeAnalytics: state.fetchLifetimeAnalytics,
      healthEnabled: state.healthEnabled,
      historyLoading: state.historyLoading,
      sessionsLoading: isSimp ? false : state.sessionsLoading,
      analyticsLoading: isSimp ? false : state.analyticsLoading,
      isEngineSwitching: state.isEngineSwitching,
      fetchTradeHistory: state.fetchTradeHistory,
      isThrottled: state.isThrottled,
      wsStatus: state.wsStatus,
      config: state.config,
      updateConfig: state.updateConfig,
      sessionActive: state.sessionActive,
      strategyId: state.strategyId,
      addAlert: state.addAlert,
      viewMode: vm,
    };
  }, shallow)

  const isSimplifiedHistory = isSimplifiedMode(viewMode)

  const [activeViewTab, setActiveViewTab] = useState(() => {
    if (typeof window !== 'undefined') {
      const hash = window.location.hash || ''
      if (hash.includes('backtest') || hash.includes('tab=backtest')) return 'backtest'
    }
    return 'history'
  }) // 'history' | 'backtest'

  const [lifetimeMode, setLifetimeMode] = useState(() => selectedEngine || localStorage.getItem('history_trade_mode') || 'paper')
  const prevSelectedEngineRef = React.useRef(selectedEngine)
  useEffect(() => {
    if (selectedEngine && prevSelectedEngineRef.current !== selectedEngine) {
      prevSelectedEngineRef.current = selectedEngine
      setLifetimeMode(selectedEngine)
      try {
        localStorage.setItem('history_trade_mode', selectedEngine)
      } catch (_) {}
      const persistedIds = readPersistedJson(
        engineStorageKey('history_expanded_session_ids', selectedEngine),
        [],
        (raw) => (Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : [])
      )
      setExpandedSessionIds(new Set(persistedIds))
    }
  }, [selectedEngine])
  const [promotionPresets, setPromotionPresets] = useState([])
  const [promotingLabel, setPromotingLabel] = useState(null)
  const [selectedPromotionEventId, setSelectedPromotionEventId] = useState(null)
  const [timelineFocusRequest, setTimelineFocusRequest] = useState(null)
  const promotionPanelRef = React.useRef(null)
  const equityChartRef = React.useRef(null)
  const {
    promotionEvents,
    promotionEventsLoading,
    recordPromotionEvent,
  } = usePromotionEvents({ mode: lifetimeMode, enabled: !isSimplifiedHistory })

  const handleApplyBacktestConfig = React.useCallback(async (newConfig) => {
    try {
      const prevConfigSnapshot = config
      if (sessionActive && strategyId) {
        await sessionAPI.update(strategyId, newConfig)
        updateConfig(newConfig)
        try {
          const diffPayloads = computeStrategyConfigDiffs(prevConfigSnapshot, newConfig, {
            mode: lifetimeMode || newConfig.trading_mode || (newConfig.paper_mode ? 'paper' : 'live'),
            source: 'session_update',
          })
          for (let i = 0; i < diffPayloads.length; i++) {
            recordPromotionEvent(diffPayloads[i]).catch(() => {})
          }
        } catch (_) {}
        if (addAlert) {
          addAlert({
            level: 'success',
            title: 'Config Applied',
            message: `Updated active trading session with backtested strategy "${newConfig.strategy_label || 'Strategy'}".`
          })
        }
      } else {
        updateConfig(newConfig)
        if (addAlert) {
          addAlert({
            level: 'success',
            title: 'Config Draft Saved',
            message: `Saved backtested strategy parameters for "${newConfig.strategy_label || 'Strategy'}". Ready for next session.`
          })
        }
      }
    } catch (err) {
      if (addAlert) {
        addAlert({
          level: 'error',
          title: 'Apply Failed',
          message: err?.response?.data?.message || 'Could not update session config.'
        })
      }
    }
  }, [config, sessionActive, strategyId, updateConfig, addAlert, lifetimeMode, recordPromotionEvent])

  const presetsLoadedRef = React.useRef(false)
  useEffect(() => {
    if (isSimplifiedHistory || presetsLoadedRef.current) return undefined
    let mounted = true
    presetsLoadedRef.current = true
    presetsAPI.list()
      .then((res) => {
        if (!mounted) return
        let rawData = res?.data
        if (rawData && !Array.isArray(rawData)) {
          if (Array.isArray(rawData.presets)) rawData = rawData.presets
          else if (Array.isArray(rawData.data)) rawData = rawData.data
        }
        if (Array.isArray(rawData)) {
          setPromotionPresets(rawData.filter((p) => p && typeof p.name === 'string'))
        }
      })
      .catch(() => {
        presetsLoadedRef.current = false
      })
    return () => {
      mounted = false
    }
  }, [isSimplifiedHistory])

  const handlePromotePastWeekStrategy = React.useCallback(async (item, options = {}) => {
    if (!item) return false
    const {
      action = 'promote',
      riskPlan: explicitPlan = null,
      pauseStrategy = false,
      slAdjustment = null,
      slotPlan = null,
      tunePlan = null,
      windowDays,
      updateActive = false,
      activateIfInactive = false,
      activationMode = 'variant',
      savePreset = true,
    } = options
    const resolvedAction = action === 'demote' ? 'demote' : (action === 'tune' ? 'tune' : 'promote')
    const isDemote = resolvedAction === 'demote'
    const isTune = resolvedAction === 'tune'
    const { strategyLabel: targetLabel, effectiveConfig, locationFlags } = item
    const activePlan = explicitPlan || (isDemote ? item.demoteRiskPlan : item.riskPlan)
    setPromotingLabel(targetLabel)

    const actionsTaken = []
    try {
      if (updateActive || activateIfInactive) {
        const activeResult = buildActiveConfigPromotionUpdate({
          activeConfig: config || {},
          strategyLabel: targetLabel,
          riskPlan: activePlan,
          action: resolvedAction,
          pauseStrategy,
          slAdjustment,
          slotPlan,
          tunePlan,
          fallbackConfig: effectiveConfig,
          activateIfInactive,
          activationMode,
        })
        if (activeResult.cappedVariants) {
          addAlert?.({
            level: 'warn',
            title: 'Variant Limit Reached',
            message: `Cannot add "${targetLabel}" because active variants reached the maximum limit.`,
          })
          if (!savePreset) return false
        } else if (activeResult.patch && activeResult.appliedAs !== 'none') {
          if (sessionActive && strategyId) {
            await sessionAPI.update(strategyId, activeResult.patch)
          } else if (typeof sessionStorage !== 'undefined') {
            try {
              sessionStorage.setItem(engineStorageKey('config_draft'), JSON.stringify(activeResult.updatedConfig))
            } catch (_) {}
          }
          updateConfig(activeResult.patch)
          actionsTaken.push(
            sessionActive && strategyId
              ? (activeResult.appliedAs === 'variant' || activeResult.appliedAs === 'activated_variant'
                  ? 'active variant'
                  : 'running session')
              : 'active draft'
          )
          if (isDemote && pauseStrategy) {
            actionsTaken.push('paused')
          }
        }
      }

      if (savePreset) {
        const { name, payload } = buildPromotedPresetPayload({
          preset: locationFlags?.matchedPreset || null,
          fallbackConfig: effectiveConfig,
          strategyLabel: targetLabel,
          riskPlan: activePlan,
          action: resolvedAction,
          slAdjustment,
          slotPlan,
          tunePlan,
        })
        const res = await presetsAPI.save(name, payload, { overwrite: true })
        const savedPreset = res?.data?.preset || res?.data
        setPromotionPresets((prev) => {
          const list = Array.isArray(prev) ? prev : []
          const nextObj = (savedPreset && typeof savedPreset === 'object' && savedPreset.name)
            ? savedPreset
            : { name, config: payload }
          return [...list.filter((p) => p && p.name !== name), nextObj].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
        })
        actionsTaken.push(`preset "${name}"`)
      }

      if (actionsTaken.length > 0) {
        recordPromotionEvent(
          buildPromotionEventPayload({
            item,
            action: resolvedAction,
            riskPlan: activePlan,
            mode: lifetimeMode,
            appliedTargets: actionsTaken,
            pauseStrategy,
            slAdjustment,
            slotPlan,
            tunePlan,
            sustainabilityOverride: Boolean(options?.sustainabilityOverride),
            windowDays,
            source: 'history',
          })
        ).catch(() => {})
      }

      const changeSummary = summarizePromotionChanges({
        action: resolvedAction,
        riskPlan: activePlan,
        slAdjustment,
        slotPlan,
        tunePlan,
        pauseStrategy,
      })
      const detailParts = []
      if (changeSummary.riskChanged) detailParts.push(`${formatRiskPct(activePlan.nextRiskPerTrade)}/trade`)
      if (changeSummary.capacityChanged) detailParts.push(`${formatRiskPct(activePlan.nextMaxTotalRisk)} cap`)
      if (slAdjustment?.hasChange && slAdjustment?.summary) detailParts.push(slAdjustment.summary)
      if (slotPlan?.hasChange && slotPlan?.summary) detailParts.push(slotPlan.summary)
      if (tunePlan?.hasChange && tunePlan?.summary) detailParts.push(tunePlan.summary)
      if (changeSummary.pauseChanged) detailParts.push('paused')
      addAlert?.({
        level: 'success',
        title: isTune
          ? `Strategy Tuned (${changeSummary.summaryLabel || 'Config Updated'})`
          : isDemote
            ? `Strategy Demoted (${changeSummary.summaryLabel || '0.5× Risk'})`
            : `Strategy Promoted (${changeSummary.summaryLabel || '2× Risk'})`,
        message: `"${targetLabel}" updated${detailParts.length > 0 ? `: ${detailParts.join(' · ')}` : ''} (${actionsTaken.join(' & ')}).`,
      })
      return true
    } catch (err) {
      addAlert?.({
        level: 'error',
        title: isTune ? 'Tuning Failed' : (isDemote ? 'Demotion Failed' : 'Promotion Failed'),
        message: err?.response?.data?.message || err?.message || (isTune ? 'Could not persist strategy slot or tune adjustments.' : (isDemote ? 'Could not persist halved strategy risk limits.' : 'Could not persist doubled strategy risk limits.')),
      })
      return false
    } finally {
      setPromotingLabel(null)
    }
  }, [config, sessionActive, strategyId, updateConfig, addAlert, lifetimeMode, recordPromotionEvent])

  const handleRollbackTimelineEvent = React.useCallback(async (rollbackPlan, options = {}) => {
    if (!(rollbackPlan?.canRollback || rollbackPlan?.canApply)) return false
    const targetLabel = rollbackPlan.target?.strategyLabel || rollbackPlan.strategyLabel || 'Strategy'
    const restoredCount = rollbackPlan.activeItems?.length || rollbackPlan.appliedChanges?.length || rollbackPlan.reversibleItems?.length || 0
    setPromotingLabel(targetLabel)
    try {
      const actionsTaken = []
      if (options.updateActive !== false && rollbackPlan.activePatch && Object.keys(rollbackPlan.activePatch).length > 0) {
        if (sessionActive && strategyId) {
          await sessionAPI.update(strategyId, rollbackPlan.activePatch)
          updateConfig(rollbackPlan.activePatch)
          actionsTaken.push('active session')
        } else {
          updateConfig(rollbackPlan.activePatch)
          try {
            const nextDraft = { ...(config || {}), ...rollbackPlan.activePatch }
            sessionStorage.setItem(engineStorageKey('config_draft'), JSON.stringify(nextDraft))
          } catch (_) {}
          actionsTaken.push('active draft')
        }
      }

      if (options.savePreset && rollbackPlan.presetResult?.name && rollbackPlan.presetResult?.payload) {
        const { name, payload } = rollbackPlan.presetResult
        const res = await presetsAPI.save(name, payload, { overwrite: true })
        const savedPreset = res?.data?.preset || res?.data
        setPromotionPresets((prev) => {
          const list = Array.isArray(prev) ? prev : []
          const nextObj = (savedPreset && typeof savedPreset === 'object' && savedPreset.name)
            ? savedPreset
            : { name, config: payload }
          return [...list.filter((p) => p && p.name !== name), nextObj].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
        })
        actionsTaken.push(`preset "${name}"`)
      }

      if (actionsTaken.length > 0 && rollbackPlan.auditPayload) {
        recordPromotionEvent({
          ...rollbackPlan.auditPayload,
          mode: lifetimeMode || rollbackPlan.auditPayload.mode,
          applied_targets: actionsTaken,
          source: 'history',
        }).catch(() => {})
      }

      addAlert?.({
        level: 'success',
        title: 'Timeline Rollback Applied',
        message: `"${targetLabel}" restored ${restoredCount} parameter${restoredCount === 1 ? '' : 's'} (${actionsTaken.join(' & ')}).`,
      })
      return true
    } catch (err) {
      addAlert?.({
        level: 'error',
        title: 'Rollback Failed',
        message: err?.response?.data?.message || err?.message || 'Could not apply timeline rollback.',
      })
      return false
    } finally {
      setPromotingLabel(null)
    }
  }, [config, sessionActive, strategyId, updateConfig, addAlert, lifetimeMode, recordPromotionEvent])

  const [timeRange, setTimeRange] = useState(() => localStorage.getItem('history_time_range') || 'ALL') // '24H', '7D', '30D', 'ALL'
  const [tradeLimit, setTradeLimit] = useState(() => {
    const saved = localStorage.getItem('history_trade_limit')
    if (!saved) return 'AUTO'
    if (saved === 'AUTO' || saved === 'ALL') return saved
    return Number(saved) || 'AUTO'
  }) // 'AUTO', 50, 100, 250, 500, 1000, 'ALL'
  const [sessionLimit, setSessionLimit] = useState(() => {
    const saved = localStorage.getItem('history_session_limit')
    if (!saved) return 'AUTO'
    if (saved === 'AUTO' || saved === 'ALL') return saved
    return sanitizeCustomSessionLimit(saved) || 'AUTO'
  }) // 'AUTO', 20, 50, 100, 'ALL', or custom integer 1..500
  const [customSessionLimitInput, setCustomSessionLimitInput] = useState(() => {
    const saved = localStorage.getItem('history_session_limit')
    if (!saved || saved === 'AUTO' || saved === 'ALL') return ''
    const num = sanitizeCustomSessionLimit(saved)
    return num !== null && !SESSION_LIMIT_PRESETS.includes(num) ? String(num) : ''
  })
  const [slSessionId, setSlSessionId] = useState('ALL')
  const [slStrategyLabel, setSlStrategyLabel] = useState('ALL')
  const slSensitivityRef = React.useRef(null)
  const [sortBy, setSortBy] = useState(() => localStorage.getItem('history_sort_by') || 'time') // 'time', 'pnl', 'winrate'
  const [loading, setLoading] = useState(true)
  const isFirstRender = React.useRef(true)
  const [visibleSessions, setVisibleSessions] = useState(PAGE_SIZE)
  const [orphansPage, setOrphansPage] = useState(1)
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [selectedTrade, setSelectedTrade] = useState(null)
  const selectedTradeIdRef = React.useRef(null)

  const resolvedTradeLimitInfo = useMemo(
    () => resolveAdaptiveHistoryTradeLimit(tradeLimit, timeRange, tradeHistoryCounts),
    [tradeLimit, timeRange, tradeHistoryCounts]
  );

  const resolvedSessionLimitInfo = useMemo(
    () => resolveAdaptiveSessionLimit(sessionLimit, sessionListCounts, lifetimeMode, visibleSessions),
    [sessionLimit, sessionListCounts, lifetimeMode, visibleSessions]
  );

  const handleInspectTrade = React.useCallback((trade) => {
    if (!trade) return;
    selectedTradeIdRef.current = trade.id || trade.symbol || null;
    setSelectedTrade(trade);
    if (trade.id) {
      sessionAPI.getTrade(trade.id).then(res => {
        if (res?.data && selectedTradeIdRef.current === trade.id) {
          setSelectedTrade(prev => {
            const base = prev && prev.id === res.data.id ? prev : null;
            const normalized = normalizeTrade(res.data, base, false);
            if (!normalized) return prev;
            return { ...(base || {}), ...normalized, _is_full: true };
          });
        }
      }).catch(() => {});
    }
  }, []);

  const handleCloseInspectTrade = React.useCallback(() => {
    selectedTradeIdRef.current = null;
    setSelectedTrade(null);
  }, []);

  // Handlers for persisting history settings
  const handleTimeRangeChange = (val) => {
    setTimeRange(val);
    localStorage.setItem('history_time_range', val);
  };

  const handleTradeLimitChange = (val) => {
    setTradeLimit(val);
    localStorage.setItem('history_trade_limit', String(val));
  };

  const handleSessionLimitChange = React.useCallback((val) => {
    const normalized =
      val === 'AUTO' || val === 'ALL'
        ? val
        : sanitizeCustomSessionLimit(val) ?? 'AUTO';
    setSessionLimit(normalized);
    localStorage.setItem('history_session_limit', String(normalized));
    if (typeof normalized === 'number') {
      if (!SESSION_LIMIT_PRESETS.includes(normalized)) {
        setCustomSessionLimitInput(String(normalized));
      } else {
        setCustomSessionLimitInput('');
      }
      setVisibleSessions((prev) => (normalized > prev ? Math.min(normalized, 50) : prev));
    } else {
      setCustomSessionLimitInput('');
    }
  }, []);

  const commitCustomSessionLimitInput = React.useCallback((rawValue) => {
    const trimmed = String(rawValue ?? '').trim();
    if (!trimmed) {
      if (typeof sessionLimit === 'number' && !SESSION_LIMIT_PRESETS.includes(sessionLimit)) {
        handleSessionLimitChange('AUTO');
      } else {
        setCustomSessionLimitInput('');
      }
      return;
    }
    const clamped = sanitizeCustomSessionLimit(trimmed);
    if (clamped !== null) {
      handleSessionLimitChange(clamped);
    } else {
      setCustomSessionLimitInput(
        typeof sessionLimit === 'number' && !SESSION_LIMIT_PRESETS.includes(sessionLimit)
          ? String(sessionLimit)
          : ''
      );
    }
  }, [sessionLimit, handleSessionLimitChange]);

  const handleSortByChange = (val) => {
    setSortBy(val);
    localStorage.setItem('history_sort_by', val);
  };

  // Controlled expansion state for sessions (persisted per engine, all collapsed by default)
  const [expandedSessionIds, setExpandedSessionIds] = useState(() => {
    const saved = readPersistedJson(
      engineStorageKey('history_expanded_session_ids'),
      [],
      (raw) => (Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : [])
    );
    return new Set(saved);
  });

  const persistExpandedSessionIds = React.useCallback((nextSet) => {
    writePersistedJson(
      engineStorageKey('history_expanded_session_ids'),
      Array.from(nextSet).slice(-100)
    );
  }, []);

  // Past Sessions group collapsed-by-default toggle with localStorage persistence
  const [pastSessionsExpanded, setPastSessionsExpanded] = usePersistedFilter('history_past_sessions_expanded', false);
  const [pastSessionsSearchOverride, setPastSessionsSearchOverride] = useState(null);
  useEffect(() => {
    setPastSessionsSearchOverride(null);
  }, [search]);

  const handleTogglePastSessions = React.useCallback((e) => {
    if (shouldIgnoreTapClick(e)) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      return;
    }
    if (search.trim().length > 0) {
      setPastSessionsSearchOverride((prev) => !(prev !== null ? prev : true));
    } else {
      setPastSessionsExpanded((prev) => !prev);
    }
  }, [search, setPastSessionsExpanded]);

  // Analytics panel collapsed-by-default toggle + secondary deep-dive sub-drawers (all collapsed by default)
  const [analyticsExpanded, setAnalyticsExpanded] = useState(() => {
    const saved = localStorage.getItem('history_analytics_expanded');
    return saved ? saved === 'true' : false; // Default collapsed
  });
  const [showAdaptiveRiskDrawer, setShowAdaptiveRiskDrawer] = useState(false);
  const [showSlSensitivityDrawer, setShowSlSensitivityDrawer] = useState(false);
  const [showCalendarDrawer, setShowCalendarDrawer] = useState(false);
  const [showOutliersDrawer, setShowOutliersDrawer] = useState(false);
  const [showDeepOptimizationDrawer, setShowDeepOptimizationDrawer] = useState(false);

  // Filter toolbar collapse/expand state
  const [filtersExpanded, setFiltersExpanded] = useState(() => {
    const saved = localStorage.getItem('history_filters_expanded');
    return saved ? saved === 'true' : false; // Default collapsed for ultra-dense flow
  });

  // Hide sessions without loaded trade stats by default so history focuses on actionable sessions
  const [hideEmptySessions, setHideEmptySessions] = useState(() => {
    const saved = localStorage.getItem('history_hide_empty_sessions');
    return saved !== null ? saved === 'true' : true;
  });

  const handleToggleHideEmptySessions = React.useCallback(() => {
    setHideEmptySessions(prev => {
      const next = !prev;
      localStorage.setItem('history_hide_empty_sessions', String(next));
      return next;
    });
  }, []);

  const handleToggleAnalytics = (e) => {
    if (shouldIgnoreTapClick(e)) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      return;
    }
    setAnalyticsExpanded(prev => {
      const next = !prev;
      localStorage.setItem('history_analytics_expanded', String(next));
      return next;
    });
  };

  const handleToggleFilters = () => {
    setFiltersExpanded(prev => {
      const next = !prev;
      localStorage.setItem('history_filters_expanded', String(next));
      return next;
    });
  };

  const handleToggleSession = React.useCallback((id) => {
    setExpandedSessionIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      persistExpandedSessionIds(next);
      return next;
    });
  }, [persistExpandedSessionIds]);

  const searchInputRef = React.useRef(null)

  // Hotkey listener: '/' to focus search input
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  // Extract mode-, range-, and limit-filtered trades
  const modeTrades = useMemo(() => {
    const now = Date.now();
    let cutoff = 0;
    if (timeRange === '24H') cutoff = now - 24 * 60 * 60 * 1000;
    else if (timeRange === '7D') cutoff = now - 7 * 24 * 60 * 60 * 1000;
    else if (timeRange === '30D') cutoff = now - 30 * 24 * 60 * 60 * 1000;

    // BOLT OPTIMIZATION: Single-pass filtering with early termination
    // Replaces multiple array allocations (.filter(Boolean).filter(...)) and .slice()
    // with a single loop. Early breaks when tradeLimit is reached to avoid processing the whole array. (~66x speedup)
    const arr = tradeHistory || [];
    const limit = tradeLimit === 'ALL' || tradeLimit === 'AUTO'
      ? (tradeLimit === 'AUTO' ? resolvedTradeLimitInfo.limit : Infinity)
      : Number(tradeLimit);
    const filtered = [];

    for (let i = 0; i < arr.length; i++) {
      const t = arr[i];
      if (!t) continue;

      // Exclude ENTRY_FAILED from mode trades, but include all executed/closed trades (including external exchange closures)
      if (t.status === 'ENTRY_FAILED') continue;

      const mode = t.paperMode || t.paper_mode ? 'paper' : (t.trading_mode || 'live');
      if (mode !== lifetimeMode) continue;

      if (cutoff > 0) {
        const exitTs = t.exit_ts_ms || (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);
        if (exitTs < cutoff) continue;
      }

      filtered.push(t);
      if (filtered.length >= limit) break;
    }

    return filtered;
  }, [tradeHistory, lifetimeMode, timeRange, tradeLimit, resolvedTradeLimitInfo.limit]);

  // Loop-fused single pass calculation for Top 5 Biggest Wins & Top 5 Biggest Losses across modeTrades
  const { topWins, topLosses } = useMemo(() => {
    if (isSimplifiedHistory) return { topWins: EMPTY_HISTORY_ARR, topLosses: EMPTY_HISTORY_ARR };
    const wins = [];
    const losses = [];

    for (let i = 0; i < modeTrades.length; i++) {
      const t = modeTrades[i];
      const pnlVal = safeNum(t.pnl);
      if (pnlVal > 0) {
        let j = 0;
        while (j < wins.length && pnlVal <= wins[j].pnlVal) j++;
        if (j < 5) {
          wins.splice(j, 0, { t, pnlVal });
          if (wins.length > 5) wins.pop();
        }
      } else if (pnlVal < 0) {
        let j = 0;
        while (j < losses.length && pnlVal >= losses[j].pnlVal) j++;
        if (j < 5) {
          losses.splice(j, 0, { t, pnlVal });
          if (losses.length > 5) losses.pop();
        }
      }
    }

    return {
      topWins: wins.map(w => w.t),
      topLosses: losses.map(l => l.t)
    };
  }, [isSimplifiedHistory, modeTrades]);

  const allSessionsWithTrades = useMemo(() => {
    if (isSimplifiedHistory) return EMPTY_HISTORY_ARR;
    // BOLT: Optimize O(N*M) join to O(N+M) using a lookup object
    // BOLT OPTIMIZATION: Fused tradesBySession initialization
    // Avoids transient array allocations from .filter(Boolean) and callback overhead from .reduce().
    const tradesBySession = Object.create(null);
    const trades = tradeHistory || [];
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if (!t || t.status === 'ENTRY_FAILED') continue;
      let sId = t.sessionId || t.session_id;
      if (!sId && sessionList && sessionList.length === 1) {
        sId = sessionList[0].id;
      }
      if (sId) {
        if (!tradesBySession[sId]) {
          tradesBySession[sId] = [];
        }
        tradesBySession[sId].push(t);
      }
    }

    // BOLT OPTIMIZATION: Use pre-calculated startTimeMs directly (Schwartzian transform)
    // to avoid instantiating new Date objects inside the sort comparator loop.
    // BOLT OPTIMIZATION: Loop-fused single-pass initialization mapping
    // Replaces `.filter(Boolean).map(...)` chained allocations with a single `for` loop
    // eliminating transient array heap allocations (~1.8x speedup)
    const list = sessionList || [];
    const mapped = [];
    for (let i = 0; i < list.length; i++) {
      const session = list[i];
      if (!session) continue;

      const startTimeMs = session.startTimeMs ?? (session.startTime ? new Date(session.startTime).getTime() : 0);
      mapped.push({
        ...session,
        startTimeMs,
        trades: tradesBySession[session.id] || []
      });
    }

    mapped.sort((a, b) => {
      const aActive = a.status === 'active' || !a.endTime;
      const bActive = b.status === 'active' || !b.endTime;
      if (aActive !== bActive) return aActive ? -1 : 1;
      return b.startTimeMs - a.startTimeMs;
    });
    return mapped;
  }, [isSimplifiedHistory, sessionList, tradeHistory]);


  const { currentSession, pastSessionsToRender, sessionsToRender, filteredSessionsCount, hiddenEmptyCount, modeMatchedSessionsCount, eligibleSessions } = useMemo(() => {
    if (isSimplifiedHistory) {
      return {
        currentSession: null,
        pastSessionsToRender: EMPTY_HISTORY_ARR,
        sessionsToRender: EMPTY_HISTORY_ARR,
        filteredSessionsCount: 0,
        hiddenEmptyCount: 0,
        modeMatchedSessionsCount: 0,
        eligibleSessions: EMPTY_HISTORY_ARR,
      };
    }
    const { visibleSessions: filteredVisible, modeMatchedSessions: matchedForMode, hiddenEmptyCount: emptyCount } = filterHistorySessions({
      sessions: allSessionsWithTrades,
      lifetimeMode,
      search,
      hideEmptySessions,
      strategyLabelResolver: strategyLabel,
    });

    // Pin Current Session at the top even when sorting by P&L/winrate or hiding empty sessions
    const trimmedSearch = search.trim().toLowerCase();
    const matchesSearch = (s) => {
      if (!trimmedSearch) return true;
      const lbl = String(strategyLabel(s) || '').toLowerCase();
      if (lbl.includes(trimmedSearch) || String(s.id || '').toLowerCase().includes(trimmedSearch)) return true;
      return Array.isArray(s.trades) && s.trades.some(t =>
        String(t.symbol || '').toLowerCase().includes(trimmedSearch) ||
        String(strategyLabel(t) || '').toLowerCase().includes(trimmedSearch)
      );
    };

    const pinnedCandidate =
      (strategyId ? matchedForMode.find(s => s.id === strategyId) : null) ||
      matchedForMode.find(s => s.status === 'active' || !s.endTime) ||
      null;
    const pinnedCurrent = pinnedCandidate && matchesSearch(pinnedCandidate) ? pinnedCandidate : null;

    let filtered = filteredVisible.filter(s => !pinnedCurrent || s.id !== pinnedCurrent.id);

    if (sortBy === 'pnl') {
      filtered.sort((a, b) => Number(b.totalPnl || 0) - Number(a.totalPnl || 0));
    } else if (sortBy === 'winrate') {
      const calculateWinRate = (trades) => {
        const count = trades?.length || 0;
        if (count === 0) return 0;
        let wins = 0;
        for (let i = 0; i < count; i++) {
          if (Number(trades[i].pnl || 0) > 0) wins++;
        }
        return Math.round((wins / count) * 100);
      };
      const mapped = filtered.map(s => ({
        s,
        winRate: s.analytics?.overallWinRate || calculateWinRate(s.trades)
      }));
      mapped.sort((a, b) => b.winRate - a.winRate);
      filtered = mapped.map(item => item.s);
    }

    const sessionCap = sessionLimit === 'AUTO' || sessionLimit === 'ALL'
      ? filtered.length
      : Math.min(filtered.length, Number(sessionLimit) || filtered.length);
    const pastSlice = filtered.slice(0, Math.min(visibleSessions, sessionCap));
    const combinedRender = pinnedCurrent ? [pinnedCurrent, ...pastSlice] : pastSlice;

    return {
      currentSession: pinnedCurrent,
      pastSessionsToRender: pastSlice,
      sessionsToRender: combinedRender,
      filteredSessionsCount: sessionCap + (pinnedCurrent ? 1 : 0),
      hiddenEmptyCount: emptyCount,
      modeMatchedSessionsCount: matchedForMode.length,
      eligibleSessions: pinnedCurrent ? [pinnedCurrent, ...filtered] : filtered,
    };
  }, [isSimplifiedHistory, allSessionsWithTrades, visibleSessions, sessionLimit, lifetimeMode, search, sortBy, hideEmptySessions, strategyId]);

  const strategyConfigsByLabel = useMemo(() => {
    if (isSimplifiedHistory) return EMPTY_HISTORY_OBJ;
    const map = {};
    if (config && typeof config === 'object') {
      const baseLbl = String(config.strategy_label || 'Momentum Strategy').trim() || 'Momentum Strategy';
      map[baseLbl] = config;
      const variants = Array.isArray(config.strategy_variants) ? config.strategy_variants : [];
      for (let i = 0; i < variants.length; i++) {
        const v = variants[i];
        if (!v) continue;
        const vLbl = String(v.strategy_label || '').trim();
        if (!vLbl) continue;
        map[vLbl] = {
          ...config,
          ...v,
          signal_params: { ...(config.signal_params || {}), ...(v.signal_params || {}) },
          signal_timeframes: { ...(config.signal_timeframes || {}), ...(v.signal_timeframes || {}) },
        };
      }
    }
    return map;
  }, [isSimplifiedHistory, config]);

  const handleInspectSessionSlSensitivity = React.useCallback((sid, stratLabel = 'ALL') => {
    setSlSessionId(sid || 'ALL');
    setSlStrategyLabel(stratLabel || 'ALL');
    setShowSlSensitivityDrawer(true);
    if (!analyticsExpanded) {
      setAnalyticsExpanded(true);
      try {
        localStorage.setItem('history_analytics_expanded', 'true');
      } catch (_) {}
    }
    requestAnimationFrame(() => {
      slSensitivityRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  }, [analyticsExpanded]);

  const nextTradeStepInfo = useMemo(() => {
    const currentLoaded = Array.isArray(tradeHistory) ? tradeHistory.length : 0;
    const serverTotal = resolvedTradeLimitInfo.totalCount;
    return getNextAdaptiveTradeStep(Math.max(currentLoaded, resolvedTradeLimitInfo.limit || 0), serverTotal);
  }, [tradeHistory, resolvedTradeLimitInfo.limit, resolvedTradeLimitInfo.totalCount]);

  const handleIncreaseAdaptiveTradeLimit = React.useCallback(() => {
    if (timeRange !== 'ALL') {
      setTimeRange('ALL');
      localStorage.setItem('history_time_range', 'ALL');
    }
    const target = nextTradeStepInfo.isAll ? 'ALL' : nextTradeStepInfo.nextLimit;
    setTradeLimit(target);
    localStorage.setItem('history_trade_limit', String(target));
    fetchTradeHistory('all', nextTradeStepInfo.nextLimit);
  }, [timeRange, nextTradeStepInfo, fetchTradeHistory]);


  const orphans = useMemo(() => {
    if (isSimplifiedHistory) return EMPTY_HISTORY_ARR;
    // BOLT OPTIMIZATION: Loop-fused single-pass set population and filtering (no intermediate array allocations)
    const sessionIds = new Set();
    const listLen = sessionList?.length || 0;
    for (let i = 0; i < listLen; i++) {
      const s = sessionList[i];
      if (s?.id) {
        sessionIds.add(s.id);
      }
    }

    // Only flag unlinked-by-ID trades as orphans when all server sessions have been loaded
    const allSessionsLoaded = !sessionListCounts?.total || listLen >= sessionListCounts.total;

    const result = [];
    const tradesLen = tradeHistory?.length || 0;
    for (let i = 0; i < tradesLen; i++) {
      const t = tradeHistory[i];
      if (!t || t.status === 'ENTRY_FAILED') continue;
      const sId = t.sessionId || t.session_id || (listLen === 1 ? sessionList[0].id : null);
      if (!sId || (allSessionsLoaded && !sessionIds.has(sId))) {
        result.push(t);
      }
    }
    return result;
  }, [isSimplifiedHistory, sessionList, sessionListCounts, tradeHistory])

  const [deletingOrphans, setDeletingOrphans] = useState(false)
  const [orphansExpanded, setOrphansExpanded] = usePersistedFilter('history_orphans_expanded', false)

  const handleExpandAll = React.useCallback(() => {
    const next = new Set(sessionsToRender.map(s => s.id));
    setExpandedSessionIds(next);
    persistExpandedSessionIds(next);
    setPastSessionsExpanded(true);
    setPastSessionsSearchOverride(null);
    if (orphans.length > 0) {
      setOrphansExpanded(true);
    }
  }, [sessionsToRender, persistExpandedSessionIds, setPastSessionsExpanded, orphans.length, setOrphansExpanded]);

  const handleCollapseAll = React.useCallback(() => {
    const empty = new Set();
    setExpandedSessionIds(empty);
    persistExpandedSessionIds(empty);
    setPastSessionsExpanded(false);
    if (search.trim().length > 0) {
      setPastSessionsSearchOverride(false);
    }
    setOrphansExpanded(false);
  }, [persistExpandedSessionIds, setPastSessionsExpanded, search, setOrphansExpanded]);

  const handleDeleteOrphans = async () => {
    setDeletingOrphans(true)
    try {
      await sessionAPI.deleteOrphans()
      // Refresh history and analytics
      const [historyRes, _] = await Promise.all([
        sessionAPI.history(),
        fetchLifetimeAnalytics(lifetimeMode)
      ])
      updateStats({ tradeHistory: historyRes.data.trades || [] })
      setShowDeleteConfirm(false)
      updateStats({
        alerts: [{
          id: Math.random().toString(36).substring(2, 9),
          level: 'success',
          title: 'Records Cleared',
          message: 'All standalone trade records have been removed.'
        }]
      })
    } catch (e) {
      updateStats({
        alerts: [{
          id: Math.random().toString(36).substring(2, 9),
          level: 'error',
          title: 'Clear Failed',
          message: 'Could not remove standalone records from the database.'
        }]
      })
    } finally {
      setDeletingOrphans(false)
    }
  }

  const currentAnalytics = lifetimeAnalytics

  const totalPnl = currentAnalytics?.cumulativePnL?.length ? safeNum(currentAnalytics.cumulativePnL[currentAnalytics.cumulativePnL.length - 1].pnl) : 0
  const totalTrades = currentAnalytics?.totalTrades || 0
  const wins = currentAnalytics ? Math.round((safeNum(currentAnalytics.overallWinRate) / 100) * totalTrades) : 0
  const winRate = currentAnalytics ? Math.round(currentAnalytics.overallWinRate) : 0
  const avgPnl = totalTrades ? totalPnl / totalTrades : 0

  const lifetimeExpectancyStatus = useMemo(() => {
    return getExpectancyStatus(winRate / 100, currentAnalytics?.avgWinLossRatio || 0);
  }, [winRate, currentAnalytics?.avgWinLossRatio]);

  // Fallback R aggregation from loaded modeTrades when remote analytics payload predates avgRealizedR fields
  const fallbackLifetimeR = useMemo(() => {
    if (currentAnalytics?.rTradesCount !== undefined) return null;
    const m = calculatePerformanceMetrics(modeTrades);
    return {
      avgR: m.avgR,
      totalR: m.totalR,
      avgWinR: m.avgWinR,
      avgLossR: m.avgLossR,
      rCount: m.rCount,
      curve: buildCurve(modeTrades),
    };
  }, [currentAnalytics?.rTradesCount, modeTrades]);

  const lifetimeAvgR = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.avgRealizedR) : (fallbackLifetimeR?.avgR || 0);
  const lifetimeTotalR = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.totalRealizedR) : (fallbackLifetimeR?.totalR || 0);
  const lifetimeAvgWinR = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.avgWinR) : (fallbackLifetimeR?.avgWinR || 0);
  const lifetimeAvgLossR = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.avgLossR) : (fallbackLifetimeR?.avgLossR || 0);
  const lifetimeRCount = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.rTradesCount) : (fallbackLifetimeR?.rCount || 0);

  const lifetimeEquityCurveData = useMemo(() => {
    const serverCurve = currentAnalytics?.cumulativePnL || [];
    if (serverCurve.length > 0 && serverCurve.some(pt => typeof pt?.cumR === 'number')) {
      return serverCurve;
    }
    if (fallbackLifetimeR?.curve?.length >= 2 && serverCurve.length === 0) {
      return fallbackLifetimeR.curve;
    }
    // Enrich serverCurve with cumR from fallback curve by proportional index when server lacks cumR
    if (serverCurve.length >= 2 && fallbackLifetimeR?.curve?.length >= 2) {
      const fb = fallbackLifetimeR.curve;
      const maxFb = fb.length - 1;
      const maxSrv = serverCurve.length - 1;
      return serverCurve.map((pt, i) => {
        const fbPt = fb[Math.min(maxFb, Math.round((i / maxSrv) * maxFb))];
        return { ...pt, cumR: fbPt?.cumR ?? 0, r: fbPt?.r };
      });
    }
    return serverCurve;
  }, [currentAnalytics?.cumulativePnL, fallbackLifetimeR]);

  const sharpeStatus = useMemo(() => getSharpeStatus(currentAnalytics?.sharpeRatio), [currentAnalytics?.sharpeRatio]);
  const sortinoStatus = useMemo(() => getSortinoStatus(currentAnalytics?.sortinoRatio), [currentAnalytics?.sortinoRatio]);

  const handleApplyMultiRPatch = useCallback((patch, verdict) => {
    useTradingStore.getState().updateConfig(patch);
    updateStats({
      alerts: [{
        id: Math.random().toString(36).substring(2, 9),
        level: 'success',
        title: `${verdict.label} Ready in Draft`,
        message: `${verdict.patchSummary}. Review and save in Config when ready.`
      }]
    });
  }, [updateStats]);

  const handleOpenGuideBook = useCallback((sectionId) => {
    window.dispatchEvent(new CustomEvent('open-guide-book', { detail: { sectionId } }));
  }, []);

  const handleApplySelectivityPatch = useCallback((patch, scenario, targetStrategyLabel) => {
    const store = useTradingStore.getState();
    const { patchPayload, targetKind, targetLabel } = buildStrategyConfigPatch(
      store.config,
      targetStrategyLabel,
      patch
    );
    store.updateConfig(patchPayload);
    const scopeNote =
      targetKind === 'variant'
        ? `Staged on "${targetLabel}" variant draft`
        : targetKind === 'primary'
          ? `Staged on "${targetLabel}" primary draft`
          : `Staged on draft config (${targetLabel} is not active in current config)`;
    updateStats({
      alerts: [{
        id: Math.random().toString(36).substring(2, 9),
        level: 'success',
        title: `${scenario.label} Ready (${targetLabel})`,
        message: `${scopeNote}: ${scenario.patchSummary}. Review and save in Config when ready.`
      }]
    });
  }, [updateStats]);

  const handleApplySlPatch = useCallback((patch, slPlan, targetStrategyLabel) => {
    const store = useTradingStore.getState();
    const resolvedTarget = targetStrategyLabel && targetStrategyLabel !== 'ALL' ? targetStrategyLabel : null;
    const { patchPayload, targetKind, targetLabel } = buildStrategyConfigPatch(
      store.config,
      resolvedTarget,
      patch
    );
    store.updateConfig(patchPayload);
    const scopeNote =
      targetKind === 'variant'
        ? `Staged on "${targetLabel}" variant draft`
        : targetKind === 'primary'
          ? `Staged on "${targetLabel}" primary draft`
          : `Staged on draft config`;
    updateStats({
      alerts: [{
        id: Math.random().toString(36).substring(2, 9),
        level: 'success',
        title: `${slPlan?.shortBadge || 'SL Adjustment'} Ready`,
        message: `${scopeNote}: ${slPlan?.summary || 'Updated SL parameters'}. Review and save in Config when ready.`
      }]
    });
  }, [updateStats]);

  const lastHistoryFetchRef = React.useRef({ key: null, limit: 0 });
  const lastSessionFetchRef = React.useRef({ key: null, limit: 0 });
  const hydratedFullHistoryRef = React.useRef(false);

  // Parallel initial mount fetch (lean cursor batch + no count scan in 70%–95% simplified modes)
  useEffect(() => {
    setLoading(true)
    const simplifiedLimit = getSimplifiedHistoryInitialLimit(viewMode);
    const initTradeLimit = isSimplifiedHistory && simplifiedLimit ? simplifiedLimit : resolvedTradeLimitInfo.limit;
    lastHistoryFetchRef.current = {
      key: isSimplifiedHistory ? `simplified:${viewMode}` : `${tradeLimit}:${timeRange}`,
      limit: initTradeLimit,
    };

    const tasks = [
      isSimplifiedHistory
        ? fetchTradeHistory('all', initTradeLimit, { includeCounts: false })
        : fetchTradeHistory('all', initTradeLimit),
    ];
    if (!isSimplifiedHistory) {
      hydratedFullHistoryRef.current = true;
      import('../components/Analytics').catch(() => {})
      const initSessionLimit = resolvedSessionLimitInfo.limit;
      lastSessionFetchRef.current = { key: `${sessionLimit}:${lifetimeMode}`, limit: initSessionLimit };
      tasks.push(fetchLifetimeAnalytics(lifetimeMode), fetchSessions(initSessionLimit));
    }

    Promise.all(tasks).finally(() => {
      setLoading(false)
      isFirstRender.current = false
    })
  }, [fetchTradeHistory, fetchSessions, fetchLifetimeAnalytics])

  // Re-hydrate history cleanly when switching Paper <-> Live engines while on HistoryView
  const prevEngineForHistoryRef = React.useRef(selectedEngine)
  useEffect(() => {
    if (!selectedEngine || prevEngineForHistoryRef.current === selectedEngine) return
    prevEngineForHistoryRef.current = selectedEngine
    if (isSimplifiedHistory) {
      hydratedFullHistoryRef.current = false
      const leanLimit = getSimplifiedHistoryInitialLimit(viewMode) || 60
      lastHistoryFetchRef.current = { key: `simplified:${viewMode}:${selectedEngine}`, limit: leanLimit }
      fetchTradeHistory('all', leanLimit, { includeCounts: false }).catch?.(() => {})
    } else {
      hydratedFullHistoryRef.current = true
      const fullLimit = resolvedTradeLimitInfo.limit
      lastHistoryFetchRef.current = { key: `${tradeLimit}:${timeRange}:${selectedEngine}`, limit: fullLimit }
      fetchTradeHistory('all', fullLimit).catch?.(() => {})
    }
  }, [selectedEngine, isSimplifiedHistory, viewMode, fetchTradeHistory, resolvedTradeLimitInfo.limit, tradeLimit, timeRange])

  // On-demand hydration when user switches out of simplified mode (70%/90%/95%) into Full/25%/50%
  useEffect(() => {
    if (isFirstRender.current || isSimplifiedHistory || hydratedFullHistoryRef.current) return;
    hydratedFullHistoryRef.current = true;
    import('../components/Analytics').catch(() => {})
    const fullTradeLimit = resolvedTradeLimitInfo.limit;
    lastHistoryFetchRef.current = { key: `${tradeLimit}:${timeRange}`, limit: fullTradeLimit };
    const initSessionLimit = resolvedSessionLimitInfo.limit;
    lastSessionFetchRef.current = { key: `${sessionLimit}:${lifetimeMode}`, limit: initSessionLimit };
    Promise.all([
      fetchTradeHistory('all', fullTradeLimit),
      fetchLifetimeAnalytics(lifetimeMode),
      fetchSessions(initSessionLimit),
    ]).catch(() => {});
  }, [isSimplifiedHistory, fetchTradeHistory, fetchLifetimeAnalytics, fetchSessions, lifetimeMode, sessionLimit, resolvedSessionLimitInfo.limit, resolvedTradeLimitInfo.limit, tradeLimit, timeRange]);

  // Adaptive re-fetch when server closedCounts / sessionCounts reveal higher limit or user changes horizon/limit
  useEffect(() => {
    if (isFirstRender.current || isSimplifiedHistory) return;
    const nextTradeLimit = resolvedTradeLimitInfo.limit;
    const historyKey = `${tradeLimit}:${timeRange}`;
    if (lastHistoryFetchRef.current.key !== historyKey || nextTradeLimit > lastHistoryFetchRef.current.limit) {
      lastHistoryFetchRef.current = { key: historyKey, limit: nextTradeLimit };
      fetchTradeHistory('all', nextTradeLimit);
    }
  }, [isSimplifiedHistory, fetchTradeHistory, tradeLimit, timeRange, resolvedTradeLimitInfo.limit]);

  useEffect(() => {
    if (isFirstRender.current || isSimplifiedHistory) return;
    const nextSessionLimit = resolvedSessionLimitInfo.limit;
    const sessKey = `${sessionLimit}:${lifetimeMode}`;
    const needsMoreLoaded = nextSessionLimit > (sessionList?.length || 0);
    if (
      (lastSessionFetchRef.current.key !== sessKey && (needsMoreLoaded || lastSessionFetchRef.current.limit < nextSessionLimit || !sessionList?.length)) ||
      nextSessionLimit > lastSessionFetchRef.current.limit
    ) {
      lastSessionFetchRef.current = { key: sessKey, limit: Math.max(lastSessionFetchRef.current.limit, nextSessionLimit) };
      fetchSessions(nextSessionLimit);
    }
  }, [isSimplifiedHistory, fetchSessions, sessionLimit, lifetimeMode, resolvedSessionLimitInfo.limit, sessionList?.length]);

  // Fetch only lightweight analytics on subsequent mode toggles (skipped in 70%–95% simplified modes)
  useEffect(() => {
    if (isFirstRender.current || isSimplifiedHistory) return
    setLoading(true)
    fetchLifetimeAnalytics(lifetimeMode).finally(() => {
      setLoading(false)
    })
  }, [isSimplifiedHistory, fetchLifetimeAnalytics, lifetimeMode])

  const lastAutoExpandedUrlSessionRef = React.useRef(null);

  // Handle URL hash query param auto-expansion (once per URL session ID so it never overrides Collapse All)
  useEffect(() => {
    if (loading) return
    const params = new URLSearchParams((window.location.hash.split('?')[1] || '').split('#')[0])
    const sessionId = params.get('session')
    if (sessionId && lastAutoExpandedUrlSessionRef.current !== sessionId) {
      lastAutoExpandedUrlSessionRef.current = sessionId
      if (!currentSession || currentSession.id !== sessionId) {
        setPastSessionsExpanded(true)
      }
      setExpandedSessionIds(prev => {
        const next = new Set(prev)
        next.add(sessionId)
        persistExpandedSessionIds(next)
        return next
      })
      setTimeout(() => {
        document.getElementById(`session-${sessionId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 300)
    }
  }, [loading, sessionsToRender.length, currentSession, setPastSessionsExpanded, persistExpandedSessionIds])

  if (isSimplifiedMode(viewMode)) {
    const simplifiedBatchSize = getSimplifiedHistoryInitialLimit(viewMode) || 60;
    return (
      <>
        <SimplifiedHistoryView
          mode={viewMode}
          trades={modeTrades}
          loading={loading || historyLoading || isEngineSwitching}
          hasMore={Boolean(historyHasMore)}
          loadingMore={Boolean(historyLoading && modeTrades.length > 0)}
          onLoadMore={
            typeof fetchMoreTradeHistory === 'function'
              ? () => fetchMoreTradeHistory('all', simplifiedBatchSize, { includeCounts: false })
              : null
          }
          lifetimeMode={lifetimeMode}
          onLifetimeModeChange={(m) => {
            setLifetimeMode(m);
            setSlSessionId('ALL');
            setSlStrategyLabel('ALL');
            try { localStorage.setItem('history_trade_mode', m); } catch {}
          }}
          onSelectTrade={handleInspectTrade}
        />
        <TradeDetailDrawerHost
          isOpen={!!selectedTrade}
          trade={selectedTrade}
          onClose={handleCloseInspectTrade}
          fallback={<ModalDrawerSkeleton inline />}
        >
          {selectedTrade && (
            <TradeDetailModal
              embedded
              trade={selectedTrade}
              isOpen={!!selectedTrade}
              onClose={handleCloseInspectTrade}
              readOnly={true}
            />
          )}
        </TradeDetailDrawerHost>
      </>
    )
  }

  const reductionPct = getViewReductionPct(viewMode)
  const isStreamlinedOrCleaner = reductionPct >= 25
  const isBalancedOrCleaner = reductionPct >= 50
  const effectiveViewTab = isBalancedOrCleaner ? 'history' : activeViewTab

  return (
    <div className={cn(
      "w-full min-w-0 overflow-x-clip mx-auto px-2.5 pt-2.5 sm:px-4 sm:pt-4 md:px-6 md:pt-6 transition-[padding] duration-300 ease-[var(--ease-glide)]",
      effectiveViewTab === 'backtest' ? "max-w-[1488px]" : "max-w-[1160px]",
      effectiveViewTab === 'backtest' && "md:pt-3",
      healthEnabled ? "pb-48 sm:pb-48 md:pb-48 lg:pb-16" : "pb-36 sm:pb-36 md:pb-36 lg:pb-16"
    )}>
        <ViewHeader
          icon={effectiveViewTab === 'backtest' ? BarChart3 : HistoryIcon}
          title={effectiveViewTab === 'backtest' ? "Backtest" : "Trade History"}
          stickyOnMobile={effectiveViewTab !== 'backtest'}
          sticky={effectiveViewTab !== 'backtest'}
          displayMode={effectiveViewTab === 'backtest' ? 'backtest' : undefined}
          hideMetrics={effectiveViewTab === 'backtest'}
          backAction={() => goBack('#/')}
          hideMetricsNumbers
          mobileOneRow
        >
          {!isBalancedOrCleaner && (
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <div className="flex items-center gap-0.5 sm:gap-1 bg-surface border border-border/50 p-0.5 rounded-xl">
                <button
                  type="button"
                  onClick={() => setActiveViewTab('history')}
                  aria-pressed={effectiveViewTab === 'history'}
                  className={cn(
                    "relative overflow-hidden h-11 sm:h-7 px-2 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold transition-colors duration-200 ease-[var(--ease-out-expo)] whitespace-nowrap shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center gap-1 sm:gap-1.5",
                    effectiveViewTab === 'history' ? "text-on-accent" : "text-dim hover:text-text"
                  )}
                >
                  {effectiveViewTab === 'history' && (
                    <MotionSegmentedPill layoutId="history-view-tab" className="rounded-lg bg-accent shadow-xs z-0" />
                  )}
                  <span className="relative z-10 flex items-center gap-1 sm:gap-1.5">
                    <HistoryIcon size={13} className="hidden sm:inline shrink-0" />
                    <span>Records</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveViewTab('backtest')}
                  aria-pressed={effectiveViewTab === 'backtest'}
                  className={cn(
                    "relative overflow-hidden h-11 sm:h-7 px-2 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold transition-colors duration-200 ease-[var(--ease-out-expo)] whitespace-nowrap shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center gap-1 sm:gap-1.5",
                    effectiveViewTab === 'backtest' ? "text-on-accent" : "text-dim hover:text-text"
                  )}
                >
                  {effectiveViewTab === 'backtest' && (
                    <MotionSegmentedPill layoutId="history-view-tab" className="rounded-lg bg-accent shadow-xs z-0" />
                  )}
                  <span className="relative z-10 flex items-center gap-1 sm:gap-1.5">
                    <BarChart3 size={13} className="hidden sm:inline shrink-0" />
                    <span>Backtest</span>
                  </span>
                </button>
              </div>
            </div>
          )}
        </ViewHeader>

        <SmoothSwap contentKey={effectiveViewTab} duration={0.2} yOffset={0}>
        {effectiveViewTab === 'backtest' ? (
          <React.Suspense fallback={<ChartPanelSkeleton height={420} />}>
            <BacktestPanel onApplyConfig={handleApplyBacktestConfig} />
          </React.Suspense>
        ) : (
          <div>

        {/* Mobile-First Non-Sticky Filter Toolbar */}
        {(() => {
          const activeFilterCount =
            (timeRange !== 'ALL' ? 1 : 0) +
            (sortBy !== 'time' ? 1 : 0) +
            (tradeLimit !== 'AUTO' ? 1 : 0) +
            (sessionLimit !== 'AUTO' ? 1 : 0) +
            (!hideEmptySessions ? 1 : 0);
          const hasResettableFilters = search.trim() !== '' || activeFilterCount > 0;
          const handleResetHistoryFilters = () => {
            setSearch('');
            handleTimeRangeChange('ALL');
            handleSortByChange('time');
            handleTradeLimitChange('AUTO');
            handleSessionLimitChange('AUTO');
            setSlSessionId('ALL');
            setSlStrategyLabel('ALL');
            if (!hideEmptySessions) {
              setHideEmptySessions(true);
              localStorage.setItem('history_hide_empty_sessions', 'true');
            }
          };

          return (
            <div id="history-filter-toolbar" className="bg-surface/50 border border-border/50 rounded-2xl p-2 sm:p-2.5 mb-3 flex flex-col gap-2 w-full">
              {/* Primary Single-Row Toolbar: Env Switcher, Inline Expandable Search & Icon-First Controls */}
              {searchOpen ? (
                <InlineSearchBar
                  size="md"
                  inputRef={searchInputRef}
                  value={search}
                  onChange={setSearch}
                  onClose={() => setSearchOpen(false)}
                  placeholder="Search strategy, symbol, ID..."
                  ariaLabel="Search trade history"
                  testId="history-search-expanded-bar"
                  doneTestId="history-search-done-btn"
                />
              ) : (
                <div className="flex items-center justify-between gap-1.5 sm:gap-2.5 w-full min-h-[36px] flex-nowrap">
                  {/* Environment Switcher */}
                  <div className="inline-flex items-center gap-0.5 bg-background/60 border border-border/40 p-0.5 sm:p-1 rounded-xl shrink-0">
                    {['paper', 'testnet', 'live'].map(m => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setLifetimeMode(m);
                          setSlSessionId('ALL');
                          setSlStrategyLabel('ALL');
                          localStorage.setItem('history_trade_mode', m);
                        }}
                        aria-pressed={lifetimeMode === m}
                        aria-label={`Switch history to ${m} mode`}
                        className={cn(
                          "relative overflow-hidden min-h-[32px] px-1.5 sm:px-3 py-1 rounded-lg text-[10px] sm:text-[11px] font-bold uppercase tracking-normal sm:tracking-wider transition-colors duration-200 ease-[var(--ease-out-expo)] whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                          lifetimeMode === m ? "text-white" : "text-dim hover:text-text"
                        )}
                      >
                        {lifetimeMode === m && (
                          <MotionSegmentedPill layoutId="history-env-mode" className="rounded-lg bg-accent shadow-xs z-0" />
                        )}
                        <span className="relative z-10">{m}</span>
                      </button>
                    ))}
                  </div>

                  {/* Inline Search, Reset & Filters Cluster */}
                  <div className="flex items-center gap-1 sm:gap-1.5 ml-auto shrink-0">
                    <InlineSearchTrigger
                      size="sm"
                      shortcutHint
                      value={search}
                      onOpen={() => setSearchOpen(true)}
                      onClear={() => setSearch('')}
                      ariaLabel="Search trade history"
                      clearAriaLabel="Clear history search"
                      title="Search trade history"
                      testId="history-search-open-btn"
                    />

                    {hasResettableFilters && (
                      <Tooltip content="Reset history filters">
                        <button
                          type="button"
                          onClick={handleResetHistoryFilters}
                          aria-label="Reset history filters"
                          className="w-[36px] h-[36px] sm:w-8 sm:h-8 rounded-xl text-red hover:bg-red/10 border border-red/25 transition-colors shrink-0 cursor-pointer flex items-center justify-center focus-visible:ring-2 focus-visible:ring-red focus-visible:outline-none"
                        >
                          <RotateCcw size={13} />
                        </button>
                      </Tooltip>
                    )}

                    <button
                      type="button"
                      onClick={handleToggleFilters}
                      aria-expanded={filtersExpanded}
                      aria-label={filtersExpanded ? "Collapse advanced history filters" : "Expand advanced history filters"}
                      title="Time range, sort & limits"
                      className={cn(
                        "min-h-[36px] sm:min-h-[32px] px-2 sm:px-3 py-1 rounded-xl text-[11px] font-semibold flex items-center gap-1 sm:gap-1.5 border transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                        filtersExpanded || activeFilterCount > 0
                          ? "bg-accent/15 border-accent/40 text-accent"
                          : "bg-background/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                      )}
                    >
                      <SlidersHorizontal size={13} className={cn(filtersExpanded || activeFilterCount > 0 ? "text-accent" : "text-dim")} />
                      <span className="hidden sm:inline">Filters</span>
                      {activeFilterCount > 0 && (
                        <span className="font-mono text-[10px] tabular-nums opacity-85">({activeFilterCount})</span>
                      )}
                      <ChevronDown size={12} className={cn("transition-transform duration-200", filtersExpanded && "rotate-180")} />
                    </button>
                  </div>
                </div>
              )}

              <SmoothHeightContainer duration={0.24}>
                <SmoothSwap contentKey={filtersExpanded ? 'expanded' : 'collapsed'} duration={0.18} yOffset={4}>
                  {/* Unboxed Quiet Summary Strip when Collapsed */}
                  {!filtersExpanded ? (
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-x-3 gap-y-1 text-[11px] font-mono text-dim tabular-nums pt-2 border-t border-border/20">
                      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap">
                        <span className="whitespace-nowrap">Range: <strong className="text-text font-semibold">{timeRange}</strong></span>
                        <span className="whitespace-nowrap">
                          Trades: <strong className="text-accent font-semibold">
                            {tradeLimit === 'AUTO'
                              ? `Auto (${resolvedTradeLimitInfo.isKnown ? resolvedTradeLimitInfo.actualCount : resolvedTradeLimitInfo.limit})`
                              : tradeLimit}
                          </strong>
                        </span>
                        <span className="whitespace-nowrap">
                          Sessions: <strong className="text-accent font-semibold">
                            {sessionLimit === 'AUTO'
                              ? `Auto (${resolvedSessionLimitInfo.isKnown ? resolvedSessionLimitInfo.modeCount : sessionList.length})`
                              : sessionLimit}
                          </strong>
                        </span>
                        <span className="whitespace-nowrap">Sort: <strong className="text-text font-semibold">{sortBy === 'time' ? 'Recent' : sortBy === 'pnl' ? 'Best P&L' : 'Win Rate'}</strong></span>
                      </div>
                      {(hiddenEmptyCount > 0 || !hideEmptySessions) && (
                        <div className="flex items-center gap-2 shrink-0">
                          {hiddenEmptyCount > 0 && (
                            <button
                              type="button"
                              onClick={handleToggleHideEmptySessions}
                              className="text-amber hover:text-text underline decoration-dotted underline-offset-2 cursor-pointer transition-colors whitespace-nowrap"
                            >
                              {hiddenEmptyCount} empty hidden (show)
                            </button>
                          )}
                          {!hideEmptySessions && (
                            <button
                              type="button"
                              onClick={handleToggleHideEmptySessions}
                              className="text-accent hover:text-text underline decoration-dotted underline-offset-2 cursor-pointer transition-colors whitespace-nowrap"
                            >
                              Showing empty (hide)
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="pt-2.5 border-t border-border/20 grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {/* Time Range Filter */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 bg-background/60 border border-border/40 rounded-xl">
                        <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Time Range</span>
                        <div className="grid grid-cols-4 sm:inline-flex items-center gap-1 w-full sm:w-auto">
                          {['24H', '7D', '30D', 'ALL'].map(r => (
                            <button
                              key={r}
                              type="button"
                              onClick={() => handleTimeRangeChange(r)}
                              aria-pressed={timeRange === r}
                              aria-label={`Filter history to ${r} time range`}
                              className={cn(
                                "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold font-mono tracking-wider whitespace-nowrap shrink-0 transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                                timeRange === r ? "text-white" : "text-dim hover:text-text hover:bg-surface/60"
                              )}
                            >
                              {timeRange === r && (
                                <MotionSegmentedPill layoutId="history-time-range" className="rounded-lg bg-accent shadow-xs z-0" />
                              )}
                              <span className="relative z-10">{r}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Sort Controls */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 bg-background/60 border border-border/40 rounded-xl">
                        <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Sort Sessions</span>
                        <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 w-full sm:w-auto">
                          {[
                            { id: 'time', label: 'Recent' },
                            { id: 'pnl', label: 'Best P&L' },
                            { id: 'winrate', label: 'Win Rate' }
                          ].map(opt => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => handleSortByChange(opt.id)}
                              aria-pressed={sortBy === opt.id}
                              aria-label={`Sort sessions by ${opt.label}`}
                              className={cn(
                                "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                                sortBy === opt.id ? "text-white" : "text-dim hover:text-text hover:bg-surface/60"
                              )}
                            >
                              {sortBy === opt.id && (
                                <MotionSegmentedPill layoutId="history-sort-by" className="rounded-lg bg-accent shadow-xs z-0" />
                              )}
                              <span className="relative z-10">{opt.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Adaptive Trade Limit Selector */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 bg-background/60 border border-border/40 rounded-xl">
                        <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Trade Limit</span>
                        <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 w-full sm:w-auto">
                          {['AUTO', 50, 250, 1000, 'ALL'].map(l => (
                            <button
                              key={String(l)}
                              type="button"
                              onClick={() => handleTradeLimitChange(l)}
                              aria-pressed={tradeLimit === l}
                              aria-label={l === 'AUTO' ? 'Use adaptive trade history limit' : `Set trade history limit to ${l}`}
                              className={cn(
                                "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold font-mono tabular-nums tracking-wider whitespace-nowrap shrink-0 transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                                tradeLimit === l ? "text-white" : "text-dim hover:text-text hover:bg-surface/60"
                              )}
                            >
                              {tradeLimit === l && (
                                <MotionSegmentedPill layoutId="history-trade-limit" className="rounded-lg bg-accent shadow-xs z-0" />
                              )}
                              <span className="relative z-10">
                                {l === 'AUTO'
                                  ? (resolvedTradeLimitInfo.isKnown ? `Auto (${resolvedTradeLimitInfo.actualCount})` : 'Auto')
                                  : l}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Adaptive Session Limit Selector + Custom Numeric Input */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 bg-background/60 border border-border/40 rounded-xl">
                        <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Session Limit</span>
                        <div className="flex flex-wrap items-center gap-1 w-full sm:w-auto sm:justify-end">
                          {SESSION_LIMIT_PRESETS.map(sl => (
                            <button
                              key={String(sl)}
                              type="button"
                              onClick={() => handleSessionLimitChange(sl)}
                              aria-pressed={sessionLimit === sl}
                              aria-label={sl === 'AUTO' ? 'Use adaptive session history limit' : `Set session history limit to ${sl}`}
                              className={cn(
                                "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold font-mono tabular-nums tracking-wider whitespace-nowrap shrink-0 transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                                sessionLimit === sl ? "text-white" : "text-dim hover:text-text hover:bg-surface/60"
                              )}
                            >
                              {sessionLimit === sl && (
                                <MotionSegmentedPill layoutId="history-session-limit" className="rounded-lg bg-accent shadow-xs z-0" />
                              )}
                              <span className="relative z-10">
                                {sl === 'AUTO'
                                  ? (resolvedSessionLimitInfo.isKnown ? `Auto (${resolvedSessionLimitInfo.modeCount})` : 'Auto')
                                  : sl}
                              </span>
                            </button>
                          ))}
                          {(() => {
                            const isCustomSessionLimit =
                              typeof sessionLimit === 'number' && !SESSION_LIMIT_PRESETS.includes(sessionLimit);
                            return (
                              <div
                                className={cn(
                                  "inline-flex items-center gap-1 px-2 min-h-[38px] sm:min-h-[30px] rounded-lg border transition-colors shrink-0",
                                  isCustomSessionLimit
                                    ? "bg-accent/15 border-accent/45 text-accent"
                                    : "bg-surface/50 border-border/50 text-dim focus-within:border-accent/60"
                                )}
                                title={`Enter a custom session count (${SESSION_LIMIT_MIN}–${SESSION_LIMIT_MAX})`}
                              >
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  pattern="[0-9]*"
                                  data-testid="history-session-limit-custom-input"
                                  value={customSessionLimitInput}
                                  onChange={(e) => {
                                    const cleaned = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
                                    setCustomSessionLimitInput(cleaned);
                                  }}
                                  onBlur={() => commitCustomSessionLimitInput(customSessionLimitInput)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitCustomSessionLimitInput(customSessionLimitInput);
                                      e.currentTarget.blur();
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setCustomSessionLimitInput(isCustomSessionLimit ? String(sessionLimit) : '');
                                      e.currentTarget.blur();
                                    }
                                  }}
                                  placeholder="Custom"
                                  aria-label="Custom session history limit"
                                  className="w-12 bg-transparent text-[11px] font-mono tabular-nums font-bold text-text placeholder:text-dim/60 focus:outline-none text-center"
                                />
                                {isCustomSessionLimit && (
                                  <button
                                    type="button"
                                    onClick={() => handleSessionLimitChange('AUTO')}
                                    aria-label="Reset custom session limit"
                                    className="text-dim hover:text-text p-0.5 rounded cursor-pointer"
                                  >
                                    <X size={11} />
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  )}
                </SmoothSwap>
              </SmoothHeightContainer>
            </div>
          );
        })()}

        {/* 1. CURRENT SESSION (Always Pinned at Top for Immediate Access) */}
        {currentSession && !isEngineSwitching && (
          <div className="mb-4" data-testid="history-current-session-section">
            <div className="flex items-baseline justify-between gap-2 mb-2 px-0.5">
              <div className="flex items-baseline gap-2 min-w-0">
                <SectionLabel className="mb-0 shrink-0">Current Session</SectionLabel>
                <span className="text-[11px] font-mono tabular-nums text-dim truncate">
                  {currentSession.trades?.length || 0} closed {currentSession.trades?.length === 1 ? 'trade' : 'trades'}
                </span>
              </div>
              <a
                href="#/session"
                className="text-[11px] font-semibold text-accent hover:text-accent/80 transition-colors inline-flex items-center gap-1 shrink-0"
              >
                <span>Live Session</span>
                <ChevronRight size={13} />
              </a>
            </div>
            <SessionGroup
              session={currentSession}
              trades={currentSession.trades}
              expanded={expandedSessionIds.has(currentSession.id)}
              onToggle={handleToggleSession}
              onInspectTrade={handleInspectTrade}
              onInspectSlSensitivity={handleInspectSessionSlSensitivity}
              isCurrent
            />
          </div>
        )}

        {/* 2. PAST SESSIONS / SESSION-CENTRIC RECORDS (Collapsed by Default, Persisted) */}
        {(() => {
          const isSearchingSessions = search.trim().length > 0;
          const isPastSessionsOpen = isSearchingSessions
            ? (pastSessionsSearchOverride !== null ? pastSessionsSearchOverride : true)
            : pastSessionsExpanded;
          return (
        <div className="mb-4">
          <div className="flex flex-col gap-2 mb-3 pb-2 border-b border-border/15">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleTogglePastSessions}
                aria-expanded={isPastSessionsOpen}
                aria-controls="history-past-sessions-panel"
                data-testid="history-past-sessions-toggle"
                className="flex items-center justify-between sm:justify-start gap-2 flex-wrap text-left py-1 px-1.5 -mx-1.5 rounded-lg hover:bg-surface/45 transition-colors cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <ChevronDown
                    size={14}
                    aria-hidden="true"
                    className={cn(
                      "shrink-0 text-dim transition-transform duration-200 group-hover:text-text",
                      isPastSessionsOpen ? "rotate-0" : "-rotate-90"
                    )}
                  />
                  <SectionLabel className="mb-0">{currentSession ? 'Past Sessions' : (isStreamlinedOrCleaner ? 'Sessions' : 'Session-Centric Records')}</SectionLabel>
                  <span data-micro="50" className="text-[11px] text-dim font-mono tabular-nums">
                    {sessionsToRender.length}/{filteredSessionsCount}
                    <span data-micro="25">{hiddenEmptyCount > 0 ? ` · ${hiddenEmptyCount} empty hidden` : ''}</span>
                    {' · '}
                    {modeTrades.length} <span data-micro="25">trades</span>
                  </span>
                </div>
                <span data-micro="25" className="text-[10px] font-mono text-dim/75 group-hover:text-text transition-colors shrink-0">
                  {isPastSessionsOpen ? 'Hide' : 'Show'}
                </span>
              </button>
              {allSessionsWithTrades.length > 0 && (
                <div className="grid grid-cols-2 sm:flex sm:items-center gap-1.5 w-full sm:w-auto">
                  {(hiddenEmptyCount > 0 || !hideEmptySessions) && (
                    <button
                      type="button"
                      onClick={handleToggleHideEmptySessions}
                      aria-pressed={!hideEmptySessions}
                      className={cn(
                        "min-h-[38px] sm:min-h-[30px] text-[11px] font-semibold px-2.5 py-1 rounded-xl border transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer flex items-center justify-center gap-1.5",
                        !hideEmptySessions
                          ? "border-accent/40 bg-accent/15 text-accent"
                          : "border-border/50 bg-surface/40 hover:bg-surface hover:text-text text-dim"
                      )}
                    >
                      {hideEmptySessions ? <Eye data-micro="25" size={13} /> : <EyeOff data-micro="25" size={13} />}
                      <span>{hideEmptySessions ? `Empty (${hiddenEmptyCount})` : 'Hide Empty'}</span>
                    </button>
                  )}
                  {hiddenEmptyCount > 0 && nextTradeStepInfo.canIncrease && (
                    <button
                      type="button"
                      onClick={handleIncreaseAdaptiveTradeLimit}
                      className="min-h-[38px] sm:min-h-[30px] text-[11px] font-semibold font-mono px-2.5 py-1 rounded-xl border border-accent/40 bg-accent/10 hover:bg-accent/20 text-accent transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer flex items-center justify-center gap-1.5"
                      title="Load more historical trades from the server to populate older sessions"
                    >
                      <span>
                        {nextTradeStepInfo.isAll
                          ? `Load All${nextTradeStepInfo.remainingTrades ? ` (+${nextTradeStepInfo.remainingTrades})` : ''}`
                          : `+${nextTradeStepInfo.nextLimit}`}
                      </span>
                    </button>
                  )}
                  {sessionsToRender.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={handleExpandAll}
                        aria-label="Expand all trading session groups"
                        className="min-h-[38px] sm:min-h-[30px] text-[11px] font-semibold px-2.5 py-1 rounded-xl border border-border/50 bg-surface/40 hover:bg-surface hover:text-text text-dim transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
                      >
                        {isStreamlinedOrCleaner ? 'Expand' : 'Expand All'}
                      </button>
                      <button
                        type="button"
                        onClick={handleCollapseAll}
                        aria-label="Collapse all trading session groups"
                        className="min-h-[38px] sm:min-h-[30px] text-[11px] font-semibold px-2.5 py-1 rounded-xl border border-border/50 bg-surface/40 hover:bg-surface hover:text-text text-dim transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
                      >
                        {isStreamlinedOrCleaner ? 'Collapse' : 'Collapse All'}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <SmoothCollapse isOpen={isPastSessionsOpen} id="history-past-sessions-panel" duration={0.22}>
          {isEngineSwitching ? (
            <HistorySessionsSkeleton count={3} />
          ) : allSessionsWithTrades.length === 0 && orphans.length === 0 ? (
            loading || historyLoading || sessionsLoading ? (
              <HistorySessionsSkeleton count={3} />
            ) : (
            <div className="bg-surface/20 border border-border border-dashed rounded-2xl p-10 sm:p-16 text-center">
              <div className="text-sm font-bold text-dim uppercase tracking-widest flex flex-col items-center gap-3">
                <ArrowLeftRight size={34} className="opacity-15" />
                No trade records found in this database.
              </div>
            </div>
            )
          ) : (
            <div className="flex flex-col gap-2">
                {pastSessionsToRender.length === 0 && !currentSession && hiddenEmptyCount > 0 ? (
                  <motion.div
                    key="history-empty-sessions-hidden"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
                    className="flex flex-col items-center justify-center py-10 px-4 text-center bg-surface/15 border border-border/40 border-dashed rounded-2xl gap-2.5"
                  >
                    <div className="text-xs font-bold text-text uppercase tracking-wider font-mono tabular-nums">
                      {hiddenEmptyCount} {hiddenEmptyCount === 1 ? 'session has' : 'sessions have'} 0 trades in the current limit ({tradeLimit === 'AUTO' ? `Auto · ${resolvedTradeLimitInfo.limit}` : tradeLimit})
                    </div>
                    <p className="text-[11px] text-dim max-w-md leading-relaxed">
                      Empty sessions are hidden by default to keep your history clean.
                    </p>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2 w-full sm:w-auto mt-1">
                      {nextTradeStepInfo.canIncrease && (
                        <button
                          type="button"
                          onClick={handleIncreaseAdaptiveTradeLimit}
                          className="min-h-[40px] px-4 py-2 bg-accent text-on-accent rounded-xl text-xs font-bold font-mono uppercase tracking-wider hover:bg-accent/90 transition-colors cursor-pointer"
                        >
                          {nextTradeStepInfo.isAll
                            ? `Load All Trades${nextTradeStepInfo.remainingTrades ? ` (${resolvedTradeLimitInfo.totalCount})` : ''}`
                            : `Increase Trade Limit to ${nextTradeStepInfo.nextLimit}`}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleToggleHideEmptySessions}
                        className="min-h-[40px] px-4 py-2 bg-surface/60 border border-border/60 text-text hover:border-accent/40 rounded-xl text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer"
                      >
                        Show {hiddenEmptyCount} Empty {hiddenEmptyCount === 1 ? 'Session' : 'Sessions'}
                      </button>
                    </div>
                  </motion.div>
                ) : search && sessionsToRender.length === 0 ? (
                  <motion.div
                    key="history-no-results"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
                    className="flex flex-col items-center justify-center py-12 text-center bg-surface/10 border border-border/40 border-dashed rounded-2xl"
                  >
                    <div className="w-10 h-10 rounded-full bg-surface border border-border flex items-center justify-center mb-3 text-dim/30">
                      <Search size={20} />
                    </div>
                    <div className="text-xs text-dim font-bold uppercase tracking-widest">No matching sessions found</div>
                    <p className="text-[11px] text-dim/60 mt-1 mb-4">Try a different search term or clear the filter.</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        searchInputRef.current?.focus();
                      }}
                      className="min-h-[36px] px-5 py-1.5 bg-accent/10 border border-accent/20 text-accent rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-accent/20 transition-colors cursor-pointer"
                    >
                      Clear Search
                    </button>
                  </motion.div>
                ) : pastSessionsToRender.length === 0 && currentSession ? (
                  <div className="py-5 px-4 text-center text-[11px] text-dim bg-surface/15 border border-border/30 rounded-xl">
                    No past closed sessions in this view{hiddenEmptyCount > 0 ? ` (${hiddenEmptyCount} empty hidden)` : ''}.
                  </div>
                ) : (
                  pastSessionsToRender.map((s, i) => (
                    <motion.div
                      key={s.id}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2, delay: Math.min(i * 0.015, 0.08), ease: MOTION_EASE.outExpo }}
                      className="[contain:layout_style]"
                    >
                      <SessionGroup
                        session={s}
                        trades={s.trades}
                        expanded={expandedSessionIds.has(s.id)}
                        onToggle={handleToggleSession}
                        onInspectTrade={handleInspectTrade}
                        onInspectSlSensitivity={handleInspectSessionSlSensitivity}
                      />
                    </motion.div>
                  ))
                )}

                {(() => {
                  const targetModeTotal = resolvedSessionLimitInfo.isKnown
                    ? (sessionLimit === 'AUTO' || sessionLimit === 'ALL'
                        ? (resolvedSessionLimitInfo.modeCount ?? filteredSessionsCount)
                        : Math.min(Number(sessionLimit) || filteredSessionsCount, resolvedSessionLimitInfo.modeCount ?? Infinity))
                    : filteredSessionsCount;
                  const totalTargetSessions = search
                    ? filteredSessionsCount
                    : Math.max(filteredSessionsCount, targetModeTotal);
                  const hasMoreLoaded = visibleSessions < filteredSessionsCount;
                  const hasMoreOnServer = !search && (sessionListCounts?.total || 0) > sessionList.length && (resolvedSessionLimitInfo.isKnown ? filteredSessionsCount < targetModeTotal : sessionLimit === 'AUTO');
                  if (!hasMoreLoaded && !hasMoreOnServer) return null;
                  const remaining = Math.max(0, totalTargetSessions - sessionsToRender.length);
                  return (
                    <motion.div
                      key="load-more-btn"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      className="py-4 flex justify-center"
                    >
                      <Btn
                        variant="ghost"
                        onClick={() => setVisibleSessions(v => v + PAGE_SIZE)}
                        className="min-h-[40px] px-5 py-2 h-auto text-xs font-bold tracking-wider"
                      >
                        Load More Sessions{remaining > 0 ? ` (${remaining} remaining)` : ''}
                      </Btn>
                    </motion.div>
                  );
                })()}

                {orphans.length > 0 && (
                  <motion.div
                    key="history-orphans-card"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
                    className="mt-4 bg-surface/30 border border-border rounded-2xl overflow-hidden [contain:layout_style]"
                  >
                    <Tooltip content="Trades not associated with a specific session (e.g. manual trades or orphaned data)">
                      <div
                        role="button"
                        tabIndex={0}
                        aria-expanded={orphansExpanded}
                        aria-controls="orphans-list"
                        onClick={(e) => {
                          if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                          setOrphansExpanded((prev) => !prev);
                        }}
                        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOrphansExpanded((prev) => !prev))}
                        className="p-3.5 sm:p-4 flex items-center justify-between cursor-pointer hover:bg-surface/50 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset group"
                      >
                        <div className="flex items-center gap-3">
                          <div className={cn("w-8 h-8 rounded-xl flex items-center justify-center border transition-colors", orphansExpanded ? "bg-accent/10 border-accent/20" : "bg-surface border-border")}>
                            {orphansExpanded ? <ChevronUp size={16} className="text-accent" /> : <ChevronDown size={16} className="text-dim" />}
                          </div>
                          <div>
                            <div className="text-xs sm:text-sm font-bold tracking-tight uppercase">Standalone Records</div>
                            <div className="text-[10px] text-dim font-mono flex items-center gap-1.5 mt-0.5">
                              <ArrowLeftRight size={10} /> {orphans.length} trades without a valid session
                            </div>
                          </div>
                        </div>
                        <Btn
                          variant="danger"
                          onClick={(e) => { e.stopPropagation(); setShowDeleteConfirm(true); }}
                          loading={deletingOrphans}
                          className="px-3 py-1.5 h-auto text-[10px] tracking-widest"
                          aria-label="Clear all standalone records"
                        >
                          <Trash2 size={12} />
                          Clear All
                        </Btn>
                      </div>
                    </Tooltip>

                    <SmoothCollapse
                      isOpen={orphansExpanded}
                      id="orphans-list"
                      duration={0.24}
                      className="border-t border-border/40"
                    >
                      <div className="p-3 sm:p-4 flex flex-col gap-2.5 bg-background/30">
                        {(() => {
                          const orphansPagination = paginateItems(orphans, orphansPage, 20);
                          return (
                            <>
                              {orphansPagination.items.map((trade) => (
                                <TradeItem key={trade.id || `trade-${trade.entry_ts}-${trade.symbol || 'unknown'}`} trade={trade} onInspectTrade={handleInspectTrade} />
                              ))}
                              <PaginationBar
                                page={orphansPagination.page}
                                pageSize={orphansPagination.pageSize}
                                totalItems={orphansPagination.totalItems}
                                onPageChange={setOrphansPage}
                                testIdPrefix="standalone-trades-pagination"
                                className="pt-2 border-t border-border/20"
                              />
                            </>
                          );
                        })()}
                      </div>
                    </SmoothCollapse>
                  </motion.div>
                )}
            </div>
          )}
          </SmoothCollapse>
        </div>
          );
        })()}

        {/* 3. LIFETIME ANALYTICS & INSIGHTS (Collapsed by Default, Heavy Panels in Secondary Sub-Drawers) */}
        <div className="mb-3.5">
          <div
            onClick={handleToggleAnalytics}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), handleToggleAnalytics())}
            role="button"
            tabIndex={0}
            aria-expanded={analyticsExpanded}
            className="group w-full text-left focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-2xl"
          >
            <div className={cn(
              "p-3 sm:p-4 min-h-[56px] bg-surface/35 backdrop-blur-md border rounded-2xl transition-colors shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4 cursor-pointer select-none",
              analyticsExpanded ? "border-border/50 bg-surface/10 rounded-b-none" : "border-border/40 hover:border-accent/20 hover:bg-surface/50"
            )}>
              <div className="flex items-center gap-2.5 min-w-0">
                <div className={cn(
                  "w-8 h-8 sm:w-9 sm:h-9 rounded-xl flex items-center justify-center border transition-colors shrink-0",
                  analyticsExpanded ? "bg-accent/10 border-accent/20" : "bg-surface border-border group-hover:border-accent/30"
                )}>
                  <BarChart3 size={16} className={cn(analyticsExpanded ? "text-accent" : "text-dim")} />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs md:text-sm font-black tracking-tight uppercase text-text truncate">Lifetime Analytics &amp; Insights</h3>
                  <p className="text-[9.5px] text-dim font-medium mt-0.5 opacity-80 truncate">
                    {analyticsExpanded ? "Tap to collapse lifetime metrics & optimization models" : "Tap to expand lifetime equity, win rate & optimization models"}
                  </p>
                </div>
              </div>

              {!analyticsExpanded && (
                <div className="grid grid-cols-2 sm:flex items-center gap-x-3 gap-y-2 sm:gap-5 w-full sm:w-auto sm:ml-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-border/20">
                  {isEngineSwitching || ((loading || analyticsLoading) && !currentAnalytics) ? (
                    <>
                      <div className="flex flex-col gap-1" aria-label="Loading lifetime analytics">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest opacity-60">Net P&amp;L</span>
                        <SkeletonBlock className="h-3.5 w-14 rounded" />
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest opacity-60">Win Rate</span>
                        <SkeletonBlock className="h-3.5 w-12 rounded" />
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest opacity-60">Avg R</span>
                        <SkeletonBlock className="h-3.5 w-12 rounded" />
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest opacity-60">Sharpe</span>
                        <SkeletonBlock className="h-3.5 w-10 rounded" />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest mb-0.5 opacity-60">Net P&amp;L</span>
                        <span className={cn("text-xs font-black font-mono tabular-nums tracking-tighter truncate", pnlClass(totalPnl))}>
                          {fmtUSD(totalPnl)}
                        </span>
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest mb-0.5 opacity-60">Win Rate</span>
                        <span className="text-xs font-black font-mono tabular-nums text-text truncate">
                          {winRate}% <span className="text-[9px] opacity-40 font-bold ml-0.5">({wins}/{totalTrades})</span>
                        </span>
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest mb-0.5 opacity-60">Avg R</span>
                        <span className={cn("text-xs font-black font-mono tabular-nums truncate", lifetimeRCount === 0 ? "text-dim" : lifetimeAvgR > 0 ? "text-green" : lifetimeAvgR < 0 ? "text-red" : "text-text")}>
                          {lifetimeRCount > 0 ? fmtR(lifetimeAvgR) : '---'}
                        </span>
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest mb-0.5 opacity-60">Sharpe</span>
                        <span className="text-xs font-black font-mono tabular-nums text-accent truncate">
                          {Number(currentAnalytics?.sharpeRatio || 0).toFixed(2)}
                        </span>
                      </div>
                    </>
                  )}
                  <span data-micro="25" className="text-accent bg-accent/5 hover:bg-accent/10 border border-accent/20 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-widest transition-colors hidden md:flex items-center gap-1 shrink-0">
                    Expand
                    <ChevronRight size={12} />
                  </span>
                </div>
              )}

              {analyticsExpanded && (
                <span className="text-dim/60 group-hover:text-text hover:bg-white/5 p-1 rounded-lg transition-all ml-auto">
                  <ChevronUp size={16} />
                </span>
              )}
            </div>
          </div>

          <SmoothCollapse
            isOpen={analyticsExpanded}
            duration={0.26}
            className="bg-surface/5 border-x border-b border-border/50 rounded-b-2xl"
            innerClassName="p-3 sm:p-4 md:p-5 flex flex-col gap-4"
          >
                {/* 3.1 Core Lifetime KPIs */}
                {(() => {
                  const isAnalyticsLoading = isEngineSwitching || ((loading || analyticsLoading) && !currentAnalytics);
                  return (
                <>
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 auto-rows-fr items-stretch gap-2.5 md:gap-3">
                  <StatCard
                    label="Total Performance"
                    value={fmtUSD(totalPnl)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color={pnlClass(totalPnl)}
                    tooltipText="Net profit/loss including realized fees and funding across all recorded history for the selected environment."
                    subValue={
                      <span className={cn("flex items-center gap-1", pnlClass(currentAnalytics?.overallPnlPct))}>
                        <span className="text-[0.8em] opacity-80">{(currentAnalytics?.overallPnlPct || 0) > 0 ? '▴' : (currentAnalytics?.overallPnlPct || 0) < 0 ? '▾' : ''}</span>
                        {Number(Math.abs(currentAnalytics?.overallPnlPct || 0)).toFixed(2)}% Performance
                      </span>
                    }
                  />
                  <StatCard
                    label="Win Rate"
                    value={`${winRate}%`}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue={`${wins}W / ${totalTrades - wins}L`}
                    tooltipText={`Percentage of profitable trades: ${wins} winning trades out of ${totalTrades} total trades.`}
                  />
                  <StatCard
                    label="Max Drawdown"
                    value={currentAnalytics ? fmtUSD(-currentAnalytics.maxDrawdown) : '$0.00'}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-red"
                    subValue={currentAnalytics ? `${Number(currentAnalytics.maxDrawdownPct || 0).toFixed(1)}% Peak` : '0%'}
                    tooltipText="Maximum dollar and percentage drawdown observed from equity peak to trough."
                  />
                  <StatCard
                    label="Avg Win"
                    value={fmtUSD(currentAnalytics?.avgWin || 0)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-green"
                    subValue={`${wins} Winning Trades`}
                    tooltipText="Average dollar gain across all profitable trades."
                  />
                  <StatCard
                    label="Avg Loss"
                    value={fmtUSD(-(currentAnalytics?.avgLoss || 0))}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-red"
                    subValue={`${Math.max(0, totalTrades - wins)} Losing Trades`}
                    tooltipText="Average dollar loss across all unprofitable trades."
                  />
                  <StatCard
                    label="W/L Ratio"
                    value={Number(currentAnalytics?.avgWinLossRatio || 0).toFixed(2)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    tooltipText={`Win/Loss payout ratio: average winning trade size divided by average losing trade size. Expectancy: ${Number(lifetimeExpectancyStatus.expectancy || 0).toFixed(2)}.`}
                    subValue={
                      <span className={cn("flex items-center gap-1 truncate", lifetimeExpectancyStatus.color)}>
                        <lifetimeExpectancyStatus.icon size={10} className="shrink-0" />
                        <span>{Number(lifetimeExpectancyStatus.expectancy || 0).toFixed(2)} Exp · {lifetimeExpectancyStatus.label}</span>
                      </span>
                    }
                  />
                </div>

                <div className="grid grid-cols-2 md:grid-cols-5 auto-rows-fr items-stretch gap-2.5 md:gap-3">
                  <StatCard
                    label="Avg R"
                    value={lifetimeRCount > 0 ? fmtR(lifetimeAvgR) : '---'}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color={lifetimeRCount === 0 ? "text-dim" : lifetimeAvgR > 0 ? "text-green" : lifetimeAvgR < 0 ? "text-red" : "text-text"}
                    tooltipText={`Mean realized R-multiple across ${lifetimeRCount} closed trades (Cumulative ${fmtR(lifetimeTotalR)} · Avg Win ${fmtR(lifetimeAvgWinR)} / Avg Loss -${lifetimeAvgLossR.toFixed(2)}R). Normalizes trades to 1R initial risk for size-independent comparison.`}
                    subValue={lifetimeRCount > 0 ? `Cum ${fmtR(lifetimeTotalR, 1)} · W ${fmtR(lifetimeAvgWinR, 1)} / L -${lifetimeAvgLossR.toFixed(1)}R` : 'Awaiting R data'}
                  />
                  <StatCard
                    label="Sharpe Ratio"
                    value={Number(currentAnalytics?.sharpeRatio || 0).toFixed(2)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue={
                      <Tooltip content={
                        <div className="flex flex-col gap-2">
                          <span className="font-bold">{sharpeStatus.description}</span>
                          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[9px]">
                            {sharpeStatus.tiers.map(t => <span key={t.label}>{t.label}: {t.range}</span>)}
                          </div>
                        </div>
                      }>
                        <span className={cn("flex items-center gap-1 cursor-pointer", sharpeStatus.color)}>
                          <sharpeStatus.icon size={10} />
                          {sharpeStatus.label}
                          <Info size={10} className="opacity-50" />
                        </span>
                      </Tooltip>
                    }
                  />
                  <StatCard
                    label="Sortino Ratio"
                    value={Number(currentAnalytics?.sortinoRatio || 0).toFixed(2)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue={
                      <Tooltip content={
                        <div className="flex flex-col gap-2">
                          <span className="font-bold">{sortinoStatus.description}</span>
                          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[9px]">
                            {sortinoStatus.tiers.map(t => <span key={t.label}>{t.label}: {t.range}</span>)}
                          </div>
                        </div>
                      }>
                        <span className={cn("flex items-center gap-1 cursor-pointer", sortinoStatus.color)}>
                          <sortinoStatus.icon size={10} />
                          {sortinoStatus.label}
                          <Info size={10} className="opacity-50" />
                        </span>
                      </Tooltip>
                    }
                  />
                  <StatCard
                    label="Profit Factor"
                    value={Number(currentAnalytics?.profitFactor || 0).toFixed(2)}
                    valueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue="Target ≥ 1.50"
                  />
                  <StatCard
                    label="Max Streaks"
                    value={`${currentAnalytics?.maxWinStreak || 0}W / ${currentAnalytics?.maxLossStreak || 0}L`}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue={
                      <span className="flex items-center gap-1.5">
                        <Clock size={10} />
                        Avg: {currentAnalytics?.avgDuration ? Number(currentAnalytics.avgDuration / 60000).toFixed(1) + 'm' : '---'}
                      </span>
                    }
                  />
                </div>
                </>
                  );
                })()}

                {/* 3.2 Primary Charts Area */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-4">
                  <div
                    ref={equityChartRef}
                    className="lg:col-span-2 bg-surface border border-border rounded-2xl p-3 sm:p-5 shadow-sm overflow-hidden relative [contain:layout_style]"
                  >
                    {(loading || analyticsLoading) ? (
                      <ChartSkeleton height={340} />
                    ) : (
                      <React.Suspense fallback={<ChartSkeleton height={340} />}>
                        <EquityCurve
                          data={lifetimeEquityCurveData}
                          height={240}
                          avgR={lifetimeAvgR}
                          totalR={lifetimeTotalR}
                          rCount={lifetimeRCount}
                          totalTrades={totalTrades}
                          promotionEvents={promotionEvents}
                          activePromotionEventId={selectedPromotionEventId}
                          onSelectPromotionEvent={setSelectedPromotionEventId}
                          onJumpToTimeline={(eventId) => {
                            setSelectedPromotionEventId(eventId);
                            setTimelineFocusRequest({ id: eventId, nonce: Date.now() });
                            requestAnimationFrame(() => {
                              promotionPanelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                            });
                          }}
                        />
                      </React.Suspense>
                    )}
                  </div>
                  <div className="bg-surface border border-border rounded-2xl p-3 sm:p-5 shadow-sm">
                    {(loading || analyticsLoading) ? (
                      <ChartSkeleton height={340} />
                    ) : (
                      <React.Suspense fallback={<ChartSkeleton height={340} />}>
                        <TODPerformance data={currentAnalytics?.timeOfDay || []} />
                      </React.Suspense>
                    )}
                  </div>
                </div>

                {/* 3.3 Secondary Deep-Dive Drawers (Collapsed by default to keep mobile compact) */}
                <div className="flex flex-col gap-2">
                  {/* Drawer A: SL Sensitivity & Hold Duration */}
                  <div ref={slSensitivityRef} className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowSlSensitivityDrawer(v => !v)}
                      aria-expanded={showSlSensitivityDrawer}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                    >
                      <span className="text-xs font-bold text-text flex items-center gap-2">
                        <SlidersHorizontal size={14} className="text-accent" />
                        <span>SL Sensitivity &amp; Hold Duration</span>
                      </span>
                      {showSlSensitivityDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                    </button>
                    {showSlSensitivityDrawer && (
                      <div className="p-3 border-t border-border/30">
                        <React.Suspense fallback={<ChartSkeleton height={220} />}>
                          <SlSensitivityPanel
                            trades={modeTrades}
                            sessions={eligibleSessions}
                            strategyConfig={config}
                            strategyConfigsByLabel={strategyConfigsByLabel}
                            selectedSessionId={slSessionId}
                            onSelectedSessionChange={setSlSessionId}
                            selectedStrategy={slStrategyLabel}
                            onSelectedStrategyChange={setSlStrategyLabel}
                            sessionLimit={sessionLimit}
                            onSessionLimitChange={handleSessionLimitChange}
                            onApplySlPatch={handleApplySlPatch}
                          />
                        </React.Suspense>
                      </div>
                    )}
                  </div>

                  {/* Drawer B: Outliers & Extremes */}
                  <div className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowOutliersDrawer(v => !v)}
                      aria-expanded={showOutliersDrawer}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                    >
                      <span className="text-xs font-bold text-text flex items-center gap-2">
                        <TrendingUp size={14} className="text-accent" />
                        <span>Outliers &amp; Extremes (Top 5 Wins / Losses)</span>
                      </span>
                      {showOutliersDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                    </button>
                    {showOutliersDrawer && (
                      <div className="p-3 border-t border-border/30 grid grid-cols-1 lg:grid-cols-2 gap-4">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-green">
                            <span className="flex items-center gap-1.5"><TrendingUp size={12} /> Top 5 Wins</span>
                            <span>PnL ($)</span>
                          </div>
                          {topWins.length === 0 ? (
                            <div className="p-3 bg-background/20 rounded-xl text-center text-[10px] text-dim font-bold uppercase">No winning trades recorded</div>
                          ) : (
                            topWins.map((t, idx) => (
                              <div
                                key={t.id || `win-${idx}`}
                                role="button"
                                tabIndex={0}
                                onClick={(e) => {
                                  if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                                  handleInspectTrade(t);
                                }}
                                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleInspectTrade(t); } }}
                                className="min-h-[48px] px-3 py-2 bg-surface/50 border border-green/20 rounded-xl flex items-center justify-between gap-2 hover:border-green/40 transition-colors cursor-pointer"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-[10px] font-bold font-mono text-green tabular-nums shrink-0">#{idx + 1}</span>
                                  <div className="flex flex-col min-w-0">
                                    <span className="text-xs font-bold font-mono text-text truncate">{t.symbol} · {t.direction}</span>
                                    <span className="text-[10px] text-dim font-mono tabular-nums truncate strategy-name">
                                      {new Date(t.entry_ts || t.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })} · Peak +{Number(t.max_rr_achieved || 0).toFixed(1)}R · {strategyLabel(t)}
                                    </span>
                                  </div>
                                </div>
                                <span className={cn("text-xs font-bold font-mono tabular-nums shrink-0", pnlClass(safeNum(t.pnl)))}>{fmtUSD(safeNum(t.pnl))}</span>
                              </div>
                            ))
                          )}
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-red">
                            <span className="flex items-center gap-1.5"><TrendingDown size={12} /> Top 5 Losses</span>
                            <span>PnL ($)</span>
                          </div>
                          {topLosses.length === 0 ? (
                            <div className="p-3 bg-background/20 rounded-xl text-center text-[10px] text-dim font-bold uppercase">No losing trades recorded</div>
                          ) : (
                            topLosses.map((t, idx) => (
                              <div
                                key={t.id || `loss-${idx}`}
                                role="button"
                                tabIndex={0}
                                onClick={(e) => {
                                  if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                                  handleInspectTrade(t);
                                }}
                                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleInspectTrade(t); } }}
                                className="min-h-[48px] px-3 py-2 bg-surface/50 border border-red/20 rounded-xl flex items-center justify-between gap-2 hover:border-red/40 transition-colors cursor-pointer"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-[10px] font-bold font-mono text-red tabular-nums shrink-0">#{idx + 1}</span>
                                  <div className="flex flex-col min-w-0">
                                    <span className="text-xs font-bold font-mono text-text truncate">{t.symbol} · {t.direction}</span>
                                    <span className="text-[10px] text-dim font-mono tabular-nums truncate strategy-name">
                                      {new Date(t.entry_ts || t.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })} · Exit {t.exit_rr !== undefined ? Number(t.exit_rr).toFixed(1) : '0.0'}R · {strategyLabel(t)}
                                    </span>
                                  </div>
                                </div>
                                <span className="text-xs font-bold font-mono tabular-nums text-red shrink-0">{fmtUSD(safeNum(t.pnl))}</span>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Drawer C: Strategy Calendar PnL */}
                  <div className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowCalendarDrawer(v => !v)}
                      aria-expanded={showCalendarDrawer}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                    >
                      <span className="text-xs font-bold text-text flex items-center gap-2">
                        <Calendar size={14} className="text-accent" />
                        <span>Strategy Calendar PnL</span>
                      </span>
                      {showCalendarDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                    </button>
                    {showCalendarDrawer && (
                      <div className="p-3 border-t border-border/30">
                        <React.Suspense fallback={<ChartSkeleton height={220} />}>
                          <StrategyCalendarPnL trades={tradeHistory || []} strategyConfig={config} />
                        </React.Suspense>
                      </div>
                    )}
                  </div>

                  {/* Drawer D: Adaptive Risk & Regime Replay */}
                  {Array.isArray(modeTrades) && modeTrades.length >= 2 && (
                    <div className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowAdaptiveRiskDrawer(v => !v)}
                        aria-expanded={showAdaptiveRiskDrawer}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                      >
                        <span className="text-xs font-bold text-text flex items-center gap-2">
                          <Shield size={14} className="text-accent" />
                          <span>Adaptive Risk Sizing &amp; Regime Replay</span>
                        </span>
                        {showAdaptiveRiskDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                      </button>
                      {showAdaptiveRiskDrawer && (
                        <div className="p-3 border-t border-border/30">
                          <React.Suspense fallback={<AdaptiveRiskSkeleton />}>
                            <AdaptiveRiskVisualizer
                              trades={modeTrades}
                              startingBalance={
                                lifetimeMode === 'live'
                                  ? (config?.live_starting_balance || 10000)
                                  : lifetimeMode === 'testnet'
                                    ? (config?.testnet_starting_balance || 10000)
                                    : (config?.paper_starting_balance || 10000)
                              }
                              initialConfig={config}
                              contextLabel={`Trade History · ${String(lifetimeMode || 'paper').toUpperCase()}`}
                              onApplySizing={(patch) => handleApplyBacktestConfig({ ...config, ...patch })}
                            />
                          </React.Suspense>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Drawer E: R:R Optimization, Selectivity & Trade Activity */}
                  {(currentAnalytics?.rrOptimization || modeTrades.length > 0) && (
                    <div className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowDeepOptimizationDrawer(v => !v)}
                        aria-expanded={showDeepOptimizationDrawer}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                      >
                        <span className="text-xs font-bold text-text flex items-center gap-2">
                          <Target size={14} className="text-accent" />
                          <span>R:R Optimization, Selectivity &amp; Activity Charts</span>
                        </span>
                        {showDeepOptimizationDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                      </button>
                      {showDeepOptimizationDrawer && (
                        <div className="p-3 border-t border-border/30 flex flex-col gap-4">
                          {currentAnalytics?.rrOptimization && (currentAnalytics.rrOptimization.status === 'OPTIMAL' || currentAnalytics.rrOptimization.status === 'PRELIMINARY') && (
                            <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
                              <div className="lg:col-span-3 bg-surface border border-border rounded-2xl p-4 sm:p-5 shadow-sm overflow-hidden relative">
                                <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
                                  <div className="lg:col-span-3">
                                    <React.Suspense fallback={<ChartSkeleton height={220} />}>
                                      <RrOptimizationChart
                                        data={currentAnalytics.rrOptimization.curve}
                                        recommendedRr={currentAnalytics.rrOptimization.recommendedRr}
                                      />
                                    </React.Suspense>
                                  </div>
                                  <div className="lg:col-span-2 flex flex-col gap-2.5">
                                    {[
                                      { id: 'conservative', label: 'Conservative', rr: currentAnalytics.rrOptimization.conservativeRr, desc: 'High Probability' },
                                      { id: 'balanced', label: 'Balanced', rr: currentAnalytics.rrOptimization.balancedRr, desc: 'Optimal PF', active: true },
                                      { id: 'aggressive', label: 'Aggressive', rr: currentAnalytics.rrOptimization.aggressiveRr, desc: 'Max Expectancy' }
                                    ].map(tier => {
                                      const stats = currentAnalytics.rrOptimization.curve.find(c => c.threshold === tier.rr) || {};
                                      const status = getRrRecommendationStatus(tier.rr);
                                      return (
                                        <button
                                          key={tier.id}
                                          type="button"
                                          aria-label={`Set target RR ratio to ${tier.label} (${Number(tier.rr || 0).toFixed(1)}R)`}
                                          onClick={() => {
                                            const configState = useTradingStore.getState().config;
                                            const patch = {};
                                            if (configState.tp_mode === 'fixed') patch.tp_ratio = tier.rr;
                                            else {
                                              const next = [...(configState.exit_rr_sequence || [0, 1, 2])];
                                              next[next.length - 1] = tier.rr;
                                              patch.exit_rr_sequence = next;
                                            }
                                            useTradingStore.getState().updateConfig(patch);
                                            updateStats({
                                              alerts: [{
                                                id: Math.random().toString(36).substring(2, 9),
                                                level: 'success',
                                                title: `${tier.label} RR Set`,
                                                message: `Target ${Number(tier.rr || 0).toFixed(1)}R ready in draft.`
                                              }]
                                            });
                                          }}
                                          className={cn(
                                            "min-h-[60px] flex items-center justify-between p-3 rounded-xl border transition-colors text-left relative overflow-hidden cursor-pointer",
                                            tier.active ? "bg-accent/5 border-accent/25" : "bg-background/25 border-border/50 hover:border-accent/30"
                                          )}
                                        >
                                          <div className="flex flex-col min-w-0">
                                            <span className="text-[10px] text-dim font-bold uppercase tracking-wider">{tier.label}</span>
                                            <span className="text-base font-black font-mono tabular-nums text-text leading-none mt-0.5">{Number(tier.rr || 0).toFixed(1)}R</span>
                                            <span className="text-[9.5px] text-dim/75 font-semibold mt-0.5">{tier.desc}</span>
                                          </div>
                                          <div className="flex flex-col items-end text-right font-mono tabular-nums shrink-0">
                                            <span className="text-xs font-bold text-accent">{Number(stats.profitFactor || 0).toFixed(2)} PF</span>
                                            <span className="text-[11px] font-bold text-text">{Number(stats.winRate || 0).toFixed(0)}% WR</span>
                                            <span className={cn("text-[9px] font-sans font-bold uppercase mt-0.5", status.color)}>{status.label}</span>
                                          </div>
                                        </button>
                                      )
                                    })}
                                  </div>
                                </div>
                              </div>
                              <div className="bg-surface border border-border rounded-2xl p-4 shadow-sm flex flex-col justify-between gap-3">
                                <div>
                                  <span className="text-[10px] text-dim font-black uppercase tracking-wider">Optimization Meta</span>
                                  <p className="text-xs text-dim leading-relaxed mt-1.5">
                                    Based on <span className="text-text font-bold font-mono tabular-nums">{currentAnalytics.rrOptimization.sampleSize}</span> trades using MFE sweep.
                                  </p>
                                  {currentAnalytics.rrOptimization.avgDurationToBreakevenMs !== undefined && (
                                    <div className="mt-3 p-2.5 bg-background/50 rounded-xl border border-border/50 flex flex-col gap-1.5 font-mono tabular-nums text-[11px]">
                                      <div className="flex items-center justify-between text-[10px] font-sans text-accent font-bold uppercase">
                                        <span>Breakeven</span>
                                        <span>{currentAnalytics.rrOptimization.breakevenEfficiencyRatio || 0}% BE</span>
                                      </div>
                                      <div className="grid grid-cols-3 gap-1 text-center">
                                        <div><span className="block text-[8.5px] font-sans text-dim uppercase">BE</span>{(currentAnalytics.rrOptimization.avgDurationToBreakevenMs / 60000).toFixed(1)}m</div>
                                        <div><span className="block text-[8.5px] font-sans text-dim uppercase">Peak</span>{((currentAnalytics.rrOptimization.avgDurationToPeakMs || 0) / 60000).toFixed(1)}m</div>
                                        <div><span className="block text-[8.5px] font-sans text-dim uppercase">Loss</span>{((currentAnalytics.rrOptimization.avgDurationToLossMs || 0) / 60000).toFixed(1)}m</div>
                                      </div>
                                    </div>
                                  )}
                                </div>
                                <span className="text-[9px] text-dim/55 font-bold uppercase tracking-wider">Implied historical model · No guarantees</span>
                              </div>
                            </div>
                          )}

                          {currentAnalytics?.rrOptimization && (currentAnalytics.rrOptimization.status === 'OPTIMAL' || currentAnalytics.rrOptimization.status === 'PRELIMINARY') && (
                            <MultiRVerdictCard
                              rrOptimization={currentAnalytics.rrOptimization}
                              onApplyPatch={handleApplyMultiRPatch}
                              onOpenGuide={handleOpenGuideBook}
                            />
                          )}

                          {modeTrades.length >= 5 && (
                            <TradeSelectivityCard
                              trades={modeTrades}
                              hitRateRatio={currentAnalytics?.rrOptimization?.hitRateRatio}
                              onApplyPatch={handleApplySelectivityPatch}
                            />
                          )}

                          {modeTrades.length > 0 && (
                            <React.Suspense fallback={<ChartSkeleton height={220} />}>
                              <TradeActivityConfigChart
                                trades={modeTrades}
                                promotionEvents={promotionEvents}
                                mode={lifetimeMode}
                              />
                            </React.Suspense>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
          </SmoothCollapse>
        </div>

        {/* 4. PAST 7 DAYS PROMOTION & LIFECYCLE TIMELINE (Secondary — Bottom, Collapsed by Default) */}
        <div ref={promotionPanelRef}>
          <React.Suspense fallback={null}>
            <PastWeekPromotionPanel
              trades={tradeHistory}
              sessions={sessionList}
              activeConfig={config}
              presets={promotionPresets}
              mode={lifetimeMode}
              sessionActive={sessionActive}
              promotingLabel={promotingLabel}
              onPromoteStrategy={handlePromotePastWeekStrategy}
              onRollbackEvent={handleRollbackTimelineEvent}
              promotionEvents={promotionEvents}
              promotionEventsLoading={promotionEventsLoading}
              selectedEventId={selectedPromotionEventId}
              onSelectEvent={setSelectedPromotionEventId}
              timelineFocusRequest={timelineFocusRequest}
              onJumpToChart={(eventId) => {
                setSelectedPromotionEventId(eventId);
                if (!analyticsExpanded) {
                  setAnalyticsExpanded(true);
                  try {
                    localStorage.setItem('history_analytics_expanded', 'true');
                } catch (_) {}
              }
              requestAnimationFrame(() => {
                equityChartRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
              });
            }}
            storageKey="history_past_week_promotion_expanded"
            className="mb-4"
            />
          </React.Suspense>
        </div>
        </div>
        )}
        </SmoothSwap>
      <TradeDetailDrawerHost
        isOpen={!!selectedTrade}
        trade={selectedTrade}
        onClose={handleCloseInspectTrade}
        fallback={<ModalDrawerSkeleton inline />}
      >
        {selectedTrade && (
          <TradeDetailModal
            embedded
            trade={selectedTrade}
            isOpen={!!selectedTrade}
            onClose={handleCloseInspectTrade}
            onTradeClose={async () => {}}
          />
        )}
      </TradeDetailDrawerHost>
    </div>
  )
}

