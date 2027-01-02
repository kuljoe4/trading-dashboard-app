import React, { useState, useEffect, useMemo, useCallback, useRef, useDeferredValue } from 'react'
import { motion } from 'framer-motion'
import { SmoothCollapse, MotionSegmentedPill, MOTION_EASE } from './ui/SmoothMotion'
import { fmtUSD, pnlClass } from '../lib/theme'
import { fmtR } from '../lib/analytics'
import { useTradingStore } from '../store/trading'
import { sessionAPI, presetsAPI } from '../api/client'
import { getSelectedEngine } from '../utils/engineMode.js'
import { BacktestWatchlistReview } from './backtest/BacktestWatchlistReview'
import { buildStaticWatchlistPatch, scopeSnapshot, hasInheritedScope } from '../utils/backtestWatchlist.js'
import { EquityCurve } from './Analytics'
import { SymbolCatalogPicker } from './SymbolCatalogPicker'
import {
  StatCard, cn, Tooltip, CandlestickChart, BrandedSelect
} from './ui/primitives'
import { AdaptiveRiskSkeleton, BacktestResultsSkeleton, SkeletonBlock } from './ui/Skeletons'
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from '../utils/strategySummary.js'
import { formatSignalLabel } from '../utils/strategyDiagnostics.js'
import { resolveStrategyConfig } from '../utils/strategyConfig.js'
import { extractHtfEmaCross, formatHtfCrossCompact } from '../utils/htfEmaCross'
import { shouldIgnoreTapClick } from '../utils/tapGuard.js'
import {
  normalizeStreamProgress,
  computeSmoothDisplayPct,
  formatElapsedDuration,
  formatRuntimeDuration,
  formatEtaDuration,
  selectAdaptiveTickerMessage,
} from '../utils/streamProgress'
import {
  loadBacktestHistory,
  hydrateBacktestHistory,
  saveBacktestRun,
  deleteBacktestRun,
  deleteBacktestRuns,
  clearBacktestHistory,
} from '../utils/backtestHistory.js'
import {
  loadRecentlyUsedPresetNames,
  loadRecentlyAddedPresetEntries,
  recordRecentlyUsedPresetName,
  organizeBacktestPresets,
} from '../utils/backtestPresetOrganizer.js'
import {
  resolvePresetBacktestSettings,
  buildBacktestConfigPayload,
  backtestConfigsMatch,
  copyTextToClipboard,
  buildStrategySnapshotReport,
  buildBacktestAnalysisReport,
  buildBacktestDiffReport,
  buildBacktestPasteBundle,
  buildBacktestJsonBundle,
  downloadTextFile,
} from '../utils/backtestAnalysisExport.js'
import { computeBacktestComparison, sortBacktestRunsByRuleSimilarity } from '../utils/backtestComparison.js'
import { buildBacktestEquityCurveSeries, analyzeBacktestIntegrity } from '../utils/backtestDiagnostics.js'
import { BacktestDiffCard } from './BacktestDiffCard'
import { BacktestClosestMatchesCard } from './backtest/BacktestClosestMatchesCard'
import { BacktestRejectionsCard } from './backtest/BacktestRejectionsCard'
import { SavedBacktestHistoryPanel } from './backtest/SavedBacktestHistoryPanel'
import { BacktestPeriodicPerformanceCard } from './backtest/BacktestPeriodicPerformanceCard'
import { BacktestMobileWorkspace, BacktestMobileOverview, BacktestMobileEconomics, BacktestMobileEmptyState, BacktestDesktopWorkspace } from './backtest/BacktestMobileWorkspace'
import { summarizeBacktestLedger } from '../utils/backtestOverview.js'
import { BacktestBatchLeaderboard } from './backtest/BacktestBatchLeaderboard'
import {
  BacktestMobilePresetSheet,
  groupPresetOptions,
  getTimelineDotClass,
  getTimelineTextClass,
} from './backtest/BacktestMobilePresetSheet'
import {
  MAX_BATCH_PRESETS,
  planBatchExecutionQueue,
  extractBatchRowSummary,
  sortBatchRows,
  buildBatchLeaderboardMarkdown,
} from '../utils/backtestBatch.js'
import { lazyWithRetry } from '../lib/lazy'
import {
  BarChart3, Play, RefreshCw, CheckCircle2, AlertCircle, AlertTriangle, Search,
  ArrowUpRight, ArrowDownRight, Check, X, RotateCcw, Plus, Info, ChevronDown, Clock,
  Copy, Save, GitCompareArrows, Bookmark, Download, Package
} from 'lucide-react'

const AdaptiveRiskVisualizer = lazyWithRetry(() => import('./AdaptiveRiskVisualizer'))

const STANDARD_PERIOD_OPTIONS = [
  { value: 1, label: '1 Day' },
  { value: 7, label: '7 Days' },
  { value: 14, label: '14 Days' },
  { value: 30, label: '30 Days' },
  { value: 60, label: '60 Days' },
  { value: 90, label: '90 Days' },
  { value: 180, label: '180 Days' },
  { value: 365, label: '1 Year' },
  { value: 730, label: '2 Years' },
]

const TOP_DEFAULT_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT']

const TRADE_PAGE_SIZE = 40

const fmtPrice = (p) => {
  const n = Number(p)
  if (!Number.isFinite(n) || n === 0) return '$0'
  const abs = Math.abs(n)
  if (abs >= 1000) return `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  if (abs >= 1) return `$${Number(n.toFixed(4))}`
  // Strip IEEE-754 trailing artifacts like 0.06049000000000001 -> 0.06049
  return `$${Number(n.toPrecision(5))}`
}

const formatPriceCompact = (p) => {
  const n = Number(p || 0)
  if (!n || n <= 0) return null
  return fmtPrice(n)
}

const formatSideLabel = (side) => {
  const s = String(side || 'both').toLowerCase()
  if (s === 'long') return 'Long Only'
  if (s === 'short') return 'Short Only'
  return 'Long & Short'
}

const formatDurationLabel = (d) => {
  const n = Number(d) || 14
  if (n === 1) return '1 day'
  if (n === 180) return '6 months'
  if (n === 365) return '1 year'
  if (n === 730) return '2 years'
  return `${n} days`
}

export const BacktestPanel = ({ onApplyConfig }) => {
  const config = useTradingStore((state) => state.config)
  const addAlert = useTradingStore((state) => state.addAlert)
  const availableSymbols = useTradingStore((state) => state.availableSymbols || [])
  const importBulkToWatchlist = useTradingStore((state) => state.importBulkToWatchlist)
  const removeFromWatchlist = useTradingStore((state) => state.removeFromWatchlist)

  const symbolSearchRef = useRef(null)
  const lastHydratedSelectionRef = useRef('')
  const copyFeedbackTimerRef = useRef(null)

  // Strategy Selection State
  const [strategyType, setStrategyType] = useState('active') // 'active' | 'preset' | 'variant'
  const [presets, setPresets] = useState([])
  const [loadingPresets, setLoadingPresets] = useState(false)
  const [selectedPresetName, setSelectedPresetName] = useState('')
  const [selectedVariantIndex, setSelectedVariantIndex] = useState(0)
  const [presetFilter, setPresetFilter] = useState('all') // 'all' | 'added' | 'recent' | 'active'
  const [presetGroupBy, setPresetGroupBy] = useState('recency') // 'recency' | 'timeframe' | 'mode'
  const [recentlyUsedPresets, setRecentlyUsedPresets] = useState(() => loadRecentlyUsedPresetNames())
  const [recentlyAddedPresets, setRecentlyAddedPresets] = useState(() => loadRecentlyAddedPresetEntries())
  const [savingPresetBtConfig, setSavingPresetBtConfig] = useState(false)

  // Multi-Preset Batch Backtest State (sequential concurrency=1 runner sharing backend kline cache)
  const [presetSelectionMode, setPresetSelectionMode] = useState('single') // 'single' | 'batch'
  const [batchPresetNames, setBatchPresetNames] = useState([])
  const [batchPresetSearch, setBatchPresetSearch] = useState('')
  const [batchUsePresetIntervals, setBatchUsePresetIntervals] = useState(false)
  const [batchState, setBatchState] = useState(null)
  const batchRunRecordsRef = useRef(new Map())

  // Vertical Density & Collapse Controls
  const [setupCollapsed, setSetupCollapsed] = useState(false)
  const isMobileWorkspace = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  const [workspaceTab, setWorkspaceTab] = useState(() => isMobileWorkspace() ? 'overview' : 'setup')
  const [desktopAllSections, setDesktopAllSections] = useState(false)
  const workspaceChosenRef = useRef(false)
  const initialRestoreAttemptedRef = useRef(false)
  const workspaceStartRef = useRef(null)
  const workspaceScrollRef = useRef({})
  const pendingWorkspaceScrollRef = useRef(undefined)
  const switchWorkspace = useCallback((next) => {
    workspaceChosenRef.current = true
    if (next === workspaceTab && !desktopAllSections) return
    setDesktopAllSections(false)
    workspaceScrollRef.current[workspaceTab] = window.scrollY
    pendingWorkspaceScrollRef.current = desktopAllSections ? null : workspaceScrollRef.current[next] ?? null
    setWorkspaceTab(next)
    if (next === 'setup') setSetupCollapsed(false)
    if (next === 'runs') setSavedRunsExpanded(true)
  }, [workspaceTab, desktopAllSections])
  // Restore scroll after the visible pane has been laid out.
  React.useLayoutEffect(() => {
    if (pendingWorkspaceScrollRef.current === undefined) return
    const frame = requestAnimationFrame(() => {
      const top = workspaceStartRef.current ? workspaceStartRef.current.getBoundingClientRect().top + window.scrollY - 3 : 0
      window.scrollTo({ top: pendingWorkspaceScrollRef.current ?? Math.max(0, top), behavior: 'instant' })
      pendingWorkspaceScrollRef.current = undefined
    })
    return () => cancelAnimationFrame(frame)
  }, [workspaceTab, desktopAllSections])
  const paneClass = (pane) => workspaceTab === pane ? 'contents' : desktopAllSections ? 'hidden md:contents' : 'hidden'
  const [showAllPairs, setShowAllPairs] = useState(false)
  const [savedRunsExpanded, setSavedRunsExpanded] = useState(false)
  const [showAllPerfPairs, setShowAllPerfPairs] = useState(false)

  // Copy Feedback, Baseline Diff & Watchlist Pin Target State
  const [copiedTarget, setCopiedTarget] = useState(null) // 'snapshot' | 'results' | 'diff' | null
  const [baselineRun, setBaselineRun] = useState(null)
  const [activeRunMeta, setActiveRunMeta] = useState(null)
  const [pinTargetId, setPinTargetId] = useState('base')
  const [lastPinFeedback, setLastPinFeedback] = useState(null)
  const [watchlistReview, setWatchlistReview] = useState(null)
  const [replacingWatchlist, setReplacingWatchlist] = useState(false)

  // Resolve symbols from static watchlist + enabled solo single_symbol_configs
  const resolveStrategySymbols = useCallback((cfg) => {
    const out = []
    if (Array.isArray(cfg?.symbols)) {
      cfg.symbols.forEach((s) => {
        if (s) out.push(String(s).trim().toUpperCase())
      })
    }
    if (Array.isArray(cfg?.single_symbol_configs)) {
      cfg.single_symbol_configs.forEach((sc) => {
        if (sc && sc.enabled !== false && sc.symbol) {
          out.push(String(sc.symbol).trim().toUpperCase())
        }
      })
    }
    const unique = Array.from(new Set(out.filter((s) => s.endsWith('USDT'))))
    return unique.length > 0 ? unique : [...TOP_DEFAULT_SYMBOLS]
  }, [])

  // Simulation Horizon & Pair Selection Controls (initialized from active config / backtest_config)
  const initialBtSettings = useMemo(
    () => resolvePresetBacktestSettings(config, TOP_DEFAULT_SYMBOLS),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )
  const [days, setDays] = useState(() => initialBtSettings.days)
  const [startingBalance, setStartingBalance] = useState(() => initialBtSettings.startingBalance)
  const [scanInterval, setScanInterval] = useState(() => initialBtSettings.scanInterval)
  const [liveParity, setLiveParity] = useState(true)
  const [replayInterval, setReplayInterval] = useState('auto')
  const [feePctPerSide, setFeePctPerSide] = useState(0.05)
  const [slippagePctPerSide, setSlippagePctPerSide] = useState(0.05)
  const replayOptions = useMemo(() => ({
    liveParity,
    ...(liveParity ? { feePctPerSide, slippagePctPerSide,
      ...(replayInterval !== 'auto' ? { replayInterval } : {}) } : {}),
  }), [liveParity, feePctPerSide, slippagePctPerSide, replayInterval])
  const [selectedSymbols, setSelectedSymbols] = useState(() => initialBtSettings.symbols)
  const [useGlobalScanner, setUseGlobalScanner] = useState(() => initialBtSettings.useGlobalScanner)

  // Execution & Output State + Saved Backtest History (up to 100 runs via IndexedDB + localStorage)
  const [savedRuns, setSavedRuns] = useState(() => loadBacktestHistory())
  const [historyHydrated, setHistoryHydrated] = useState(false)
  const [activeSavedRunId, setActiveSavedRunId] = useState(null)
  const [isExecuting, setIsExecuting] = useState(false)

  useEffect(() => {
    let active = true
    hydrateBacktestHistory().then((hydrated) => {
      if (active && Array.isArray(hydrated) && hydrated.length > 0) {
        setSavedRuns(hydrated)
      }
    }).catch(() => {
      // Existing synchronous browser history remains available if deep storage fails.
    }).finally(() => {
      if (active) setHistoryHydrated(true)
    })
    return () => { active = false }
  }, [])
  const [liveProgress, setLiveProgress] = useState(null)
  const [results, setResults] = useState(null)
  const [resultFromHistory, setResultFromHistory] = useState(false)
  const [executionErr, setExecutionErr] = useState(null)
  const [tradeFilter, setTradeFilter] = useState('all') // 'all' | 'win' | 'loss'
  const [searchQuery, setSearchQuery] = useState('')
  const [visibleTradeCount, setVisibleTradeCount] = useState(TRADE_PAGE_SIZE)
  const [selectedTradeForChart, setSelectedTradeForChart] = useState(null)
  const [pinningSymbol, setPinningSymbol] = useState(null)

  const abortControllerRef = useRef(null)
  const pendingProgressRef = useRef(null)
  const progressRafRef = useRef(null)
  const runStartRef = useRef(Date.now())
  const lastProgressFrameAtRef = useRef(Date.now())
  const highWaterPctRef = useRef(0)
  const hasServerFramesRef = useRef(false)
  const committedTickerMsgRef = useRef('')
  const committedTickerPhaseRef = useRef('')
  const committedTickerAtRef = useRef(0)
  const [progressClockNow, setProgressClockNow] = useState(() => Date.now())
  const [backtestCommittedMsg, setBacktestCommittedMsg] = useState('')

  const flushProgressFrame = useCallback(() => {
    progressRafRef.current = null
    const next = pendingProgressRef.current
    if (!next) return
    pendingProgressRef.current = null
    lastProgressFrameAtRef.current = Date.now()
    const nextPct = Number(next?.pct ?? next?.percent ?? 0)
    if (Number.isFinite(nextPct) && nextPct > highWaterPctRef.current) {
      highWaterPctRef.current = nextPct
    }
    if (next?.phase && next.phase !== 'init') {
      hasServerFramesRef.current = true
    }
    setLiveProgress(next)
  }, [])

  const scheduleProgressUpdate = useCallback((frame) => {
    pendingProgressRef.current = frame
    // Skip visual DOM commits when tab is hidden; latest frame commits when visible or complete
    if (typeof document !== 'undefined' && document.hidden) return
    if (progressRafRef.current !== null) return
    progressRafRef.current = requestAnimationFrame(flushProgressFrame)
  }, [flushProgressFrame])

  useEffect(() => {
    if (!isExecuting) {
      committedTickerMsgRef.current = ''
      committedTickerPhaseRef.current = ''
      committedTickerAtRef.current = 0
      setBacktestCommittedMsg('')
      return undefined
    }
    const id = setInterval(() => {
      setProgressClockNow(Date.now())
    }, 250)
    return () => clearInterval(id)
  }, [isExecuting])

  const normalizedLiveProgress = useMemo(
    () => normalizeStreamProgress(liveProgress, 'Simulating strategy across candles…'),
    [liveProgress]
  )

  const backtestSilentMs = Math.max(0, progressClockNow - lastProgressFrameAtRef.current)
  const backtestDisplayPct = computeSmoothDisplayPct({
    highWaterPct: Math.max(highWaterPctRef.current, normalizedLiveProgress.pct),
    msSinceLastServerFrame: backtestSilentMs,
    hasServerFrames: hasServerFramesRef.current,
  })
  const backtestElapsedMs = Math.max(
    Math.max(0, progressClockNow - runStartRef.current),
    normalizedLiveProgress.elapsedMs || 0
  )
  const backtestEtaLabel = formatEtaDuration(normalizedLiveProgress.etaMs)

  useEffect(() => {
    if (!isExecuting) return
    const idleHints = [
      'Downloading historical candles from exchange…',
      'Warming up strategy indicators & HTF context…',
      'Evaluating entries, stops & trailing exits…',
    ]
    const hintIdx = backtestSilentMs >= 3800
      ? Math.floor((backtestSilentMs - 3800) / 3000) % idleHints.length
      : -1
    const decision = selectAdaptiveTickerMessage({
      normalized: normalizedLiveProgress,
      elapsedMs: backtestElapsedMs,
      lastCommittedMessage: committedTickerMsgRef.current,
      lastCommittedPhase: committedTickerPhaseRef.current,
      msSinceLastCommit: committedTickerAtRef.current > 0 ? Math.max(0, progressClockNow - committedTickerAtRef.current) : Infinity,
      idleHint: hintIdx >= 0 ? idleHints[hintIdx] : '',
      fallback: 'Simulating strategy across candles…',
    })
    if (decision.changed) {
      committedTickerMsgRef.current = decision.message
      committedTickerPhaseRef.current = decision.phase
      committedTickerAtRef.current = progressClockNow
      setBacktestCommittedMsg(decision.message)
    }
  }, [isExecuting, progressClockNow, normalizedLiveProgress, backtestElapsedMs, backtestSilentMs])

  const backtestTickerMessage = backtestCommittedMsg || normalizedLiveProgress.message

  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
        abortControllerRef.current = null
      }
      if (progressRafRef.current !== null) {
        cancelAnimationFrame(progressRafRef.current)
        progressRafRef.current = null
      }
      if (copyFeedbackTimerRef.current) {
        clearTimeout(copyFeedbackTimerRef.current)
        copyFeedbackTimerRef.current = null
      }
    }
  }, [])

  // Fetch presets on mount and live-sync when presets are added/updated in ConfigModal
  useEffect(() => {
    let isMounted = true
    const refreshPresets = ({ showLoading = false } = {}) => {
      if (showLoading) setLoadingPresets(true)
      setRecentlyAddedPresets(loadRecentlyAddedPresetEntries())
      setRecentlyUsedPresets(loadRecentlyUsedPresetNames())
      presetsAPI.list()
        .then((res) => {
          if (!isMounted) return
          const list = Array.isArray(res.data) ? res.data : []
          setPresets(list)
        })
        .catch((err) => {
          console.warn('Failed to load strategy presets for backtest:', err)
        })
        .finally(() => {
          if (isMounted && showLoading) setLoadingPresets(false)
        })
    }

    refreshPresets({ showLoading: true })

    const handlePresetsUpdated = () => refreshPresets({ showLoading: false })
    const handleStorage = (e) => {
      if (!e?.key || e.key.includes('recently_added_presets') || e.key.includes('recently_used_presets')) {
        setRecentlyAddedPresets(loadRecentlyAddedPresetEntries())
        setRecentlyUsedPresets(loadRecentlyUsedPresetNames())
      }
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('presets:updated', handlePresetsUpdated)
      window.addEventListener('storage', handleStorage)
    }
    return () => {
      isMounted = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('presets:updated', handlePresetsUpdated)
        window.removeEventListener('storage', handleStorage)
      }
    }
  }, [])

  const activeVariantLabels = useMemo(
    () => (Array.isArray(config?.strategy_variants) ? config.strategy_variants.map((v) => v?.strategy_label).filter(Boolean) : []),
    [config?.strategy_variants]
  )

  const organizedPresets = useMemo(
    () => organizeBacktestPresets(presets, {
      filter: presetFilter,
      groupBy: presetGroupBy,
      activeBaseLabel: config?.strategy_label || null,
      activeVariantLabels,
      recentlyUsedNames: recentlyUsedPresets,
      recentlyAddedNames: recentlyAddedPresets.names,
      addedTsByName: recentlyAddedPresets.addedTsByName,
      savedRuns,
    }),
    [presets, presetFilter, presetGroupBy, config?.strategy_label, activeVariantLabels, recentlyUsedPresets, recentlyAddedPresets, savedRuns]
  )

  // Default to the most recently used/tested/updated preset once presets load,
  // and keep selection aligned when switching to a specific filter tab (e.g. Added)
  useEffect(() => {
    if (!selectedPresetName && organizedPresets.defaultPresetName) {
      setSelectedPresetName(organizedPresets.defaultPresetName)
      return
    }
    if (
      presetFilter !== 'all'
      && organizedPresets.options.length > 0
      && !organizedPresets.options.some((o) => o.value === selectedPresetName)
    ) {
      setSelectedPresetName(organizedPresets.options[0].value)
    }
  }, [selectedPresetName, presetFilter, organizedPresets.defaultPresetName, organizedPresets.options])

  const handleSelectPreset = useCallback((nextName) => {
    setSelectedPresetName(nextName)
    if (nextName) {
      setRecentlyUsedPresets(recordRecentlyUsedPresetName(nextName))
    }
  }, [])

  const selectedPresetObj = useMemo(
    () => (strategyType === 'preset' ? presets.find((item) => item.name === selectedPresetName) || null : null),
    [strategyType, presets, selectedPresetName]
  )

  // Resolve currently active target SessionConfig for the backtest
  const targetStrategyConfig = useMemo(() => {
    if (!config) return {}
    if (strategyType === 'preset') {
      return selectedPresetObj?.config || config
    }
    if (strategyType === 'variant') {
      const variants = config.strategy_variants || []
      const v = variants[selectedVariantIndex]
      if (v) {
        return resolveStrategyConfig(config, v)
      }
    }
    return config
  }, [config, strategyType, selectedPresetObj, selectedVariantIndex])

  const isBatchMode = strategyType === 'preset' && presetSelectionMode === 'batch'

  const batchVisibleOptions = useMemo(() => {
    const q = batchPresetSearch.trim().toLowerCase()
    const opts = organizedPresets.options || []
    if (!q) return opts
    return opts.filter((o) => {
      const hay = `${o.label || ''} ${o.meta || ''} ${o.recencyNote || ''} ${o.description || ''} ${o.keywords || ''} ${o.group || ''}`.toLowerCase()
      return hay.includes(q)
    })
  }, [organizedPresets.options, batchPresetSearch])

  const batchVisibleGroups = useMemo(
    () => groupPresetOptions(batchVisibleOptions),
    [batchVisibleOptions]
  )

  const selectedBatchPresetObjects = useMemo(() => {
    if (batchPresetNames.length === 0) return []
    const byName = new Map(presets.map((p) => [p.name, p]))
    return batchPresetNames.map((n) => byName.get(n)).filter(Boolean)
  }, [batchPresetNames, presets])

  const batchPlan = useMemo(
    () => planBatchExecutionQueue(selectedBatchPresetObjects, scanInterval, batchUsePresetIntervals),
    [selectedBatchPresetObjects, scanInterval, batchUsePresetIntervals]
  )

  const toggleBatchPreset = useCallback((name) => {
    if (!name) return
    setBatchPresetNames((prev) => {
      if (prev.includes(name)) return prev.filter((n) => n !== name)
      if (prev.length >= MAX_BATCH_PRESETS) {
        addAlert({
          level: 'warn',
          title: 'Batch Limit Reached',
          message: `Up to ${MAX_BATCH_PRESETS} presets can be queued per batch run to keep memory and rate limits light.`,
        })
        return prev
      }
      return [...prev, name]
    })
  }, [addAlert])

  const handleSelectVisibleBatchPresets = useCallback(() => {
    const visibleNames = batchVisibleOptions.map((o) => o.value).filter(Boolean)
    if (visibleNames.length === 0) return
    setBatchPresetNames((prev) => {
      const merged = [...prev]
      for (const name of visibleNames) {
        if (merged.length >= MAX_BATCH_PRESETS) break
        if (!merged.includes(name)) merged.push(name)
      }
      return merged
    })
  }, [batchVisibleOptions])

  const handleClearBatchPresets = useCallback(() => {
    setBatchPresetNames([])
  }, [])

  const resolvedPresetDefaults = useMemo(
    () => resolvePresetBacktestSettings(targetStrategyConfig, TOP_DEFAULT_SYMBOLS),
    [targetStrategyConfig]
  )

  const applyBacktestDefaultsFromConfig = useCallback((cfg) => {
    const resolved = resolvePresetBacktestSettings(cfg, TOP_DEFAULT_SYMBOLS)
    setScanInterval(resolved.scanInterval)
    setSelectedSymbols(resolved.symbols)
    setUseGlobalScanner(resolved.useGlobalScanner)
    setDays(resolved.days)
    setStartingBalance(resolved.startingBalance)
  }, [])

  // Hydrate simulation settings ONLY when the user switches strategy source / preset / variant
  // (keyed on selection identity so live WebSocket config refreshes never clobber user edits)
  useEffect(() => {
    if (!targetStrategyConfig || Object.keys(targetStrategyConfig).length === 0) return
    const selectionKey = strategyType === 'preset'
      ? `preset::${selectedPresetName}::${selectedPresetObj ? 'loaded' : 'pending'}`
      : strategyType === 'variant'
        ? `variant::${selectedVariantIndex}`
        : `active::${config?.strategy_label || 'base'}`
    if (lastHydratedSelectionRef.current === selectionKey) return
    lastHydratedSelectionRef.current = selectionKey
    applyBacktestDefaultsFromConfig(targetStrategyConfig)
  }, [
    strategyType,
    selectedPresetName,
    selectedPresetObj,
    selectedVariantIndex,
    config?.strategy_label,
    targetStrategyConfig,
    applyBacktestDefaultsFromConfig,
  ])

  const periodOptions = useMemo(() => {
    const numDays = Number(days) || 14
    if (STANDARD_PERIOD_OPTIONS.some((opt) => opt.value === numDays)) {
      return STANDARD_PERIOD_OPTIONS
    }
    return [...STANDARD_PERIOD_OPTIONS, { value: numDays, label: formatDurationLabel(numDays) }]
      .sort((a, b) => a.value - b.value)
  }, [days])

  const presetBacktestConfigMatches = useMemo(() => {
    if (strategyType !== 'preset' || !selectedPresetObj?.config) return false
    return backtestConfigsMatch(selectedPresetObj.config, {
      days,
      startingBalance,
      scanInterval,
      useGlobalScanner,
      symbols: selectedSymbols,
    })
  }, [strategyType, selectedPresetObj, days, startingBalance, scanInterval, useGlobalScanner, selectedSymbols])

  const handleSaveBacktestConfigToPreset = useCallback(async () => {
    if (strategyType !== 'preset' || !selectedPresetName) return
    const btPayload = buildBacktestConfigPayload({
      days,
      startingBalance,
      scanInterval,
      useGlobalScanner,
      symbols: selectedSymbols,
    })
    if (Object.keys(btPayload).length === 0) return
    setSavingPresetBtConfig(true)
    try {
      const res = await presetsAPI.patch(selectedPresetName, { backtest_config: btPayload })
      const updatedPreset = res?.data
      setPresets((prev) => prev.map((p) => (
        p.name === selectedPresetName
          ? (updatedPreset && updatedPreset.config ? updatedPreset : { ...p, config: { ...(p.config || {}), backtest_config: btPayload } })
          : p
      )))
      addAlert({
        level: 'success',
        title: 'Preset Backtest Config Saved',
        message: `Saved ${formatDurationLabel(btPayload.days)} · ${btPayload.scan_interval} · ${btPayload.symbols?.length || 0}p defaults to "${selectedPresetName}".`,
      })
    } catch (err) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to save backtest defaults to preset'
      addAlert({ level: 'error', title: 'Save Failed', message: msg })
    } finally {
      setSavingPresetBtConfig(false)
    }
  }, [strategyType, selectedPresetName, days, startingBalance, scanInterval, useGlobalScanner, selectedSymbols, addAlert])

  // Snapshot live metadata for selected pair chips without subscribing the whole BacktestPanel to hot WS scanner ticks
  const symbolMetaMap = useMemo(() => {
    const map = new Map()
    for (const s of availableSymbols) {
      if (s?.symbol) map.set(s.symbol, s)
    }
    const storeState = typeof useTradingStore.getState === 'function' ? useTradingStore.getState() : null
    const snapScanner = Array.isArray(storeState?.scannerResults) ? storeState.scannerResults : []
    const snapVariantScanner = storeState?.variantScannerResults || {}
    for (const opp of snapScanner) {
      if (opp?.symbol) {
        const prev = map.get(opp.symbol) || {}
        map.set(opp.symbol, {
          ...prev,
          ...opp,
          pct: opp.pct ?? opp.momentum ?? prev.pct,
          htf_ema_cross: extractHtfEmaCross(opp) || extractHtfEmaCross(prev) || prev.htf_ema_cross,
        })
      }
    }
    Object.values(snapVariantScanner).forEach((arr) => {
      if (Array.isArray(arr)) {
        for (const opp of arr) {
          if (opp?.symbol) {
            const prev = map.get(opp.symbol) || {}
            map.set(opp.symbol, {
              ...prev,
              ...opp,
              pct: opp.pct ?? opp.momentum ?? prev.pct,
              htf_ema_cross: extractHtfEmaCross(opp) || extractHtfEmaCross(prev) || prev.htf_ema_cross,
            })
          }
        }
      }
    })
    return map
  }, [availableSymbols, setupCollapsed])

  // Current Strategy Display Title
  const strategyTitle = useMemo(() => {
    if (strategyType === 'preset') {
      return selectedPresetName || 'Strategy Preset'
    }
    if (strategyType === 'variant') {
      const v = (config?.strategy_variants || [])[selectedVariantIndex]
      return v?.strategy_label || `Variant #${selectedVariantIndex + 1}`
    }
    return targetStrategyConfig.strategy_label || 'Active Session Strategy'
  }, [strategyType, selectedPresetName, selectedVariantIndex, targetStrategyConfig, config])

  const strategySourceTag = useMemo(() => {
    if (strategyType === 'preset') return 'Saved Preset'
    if (strategyType === 'variant') return `Variant #${selectedVariantIndex + 1}`
    return 'Active Strategy'
  }, [strategyType, selectedVariantIndex])

  // Strategy's own default symbols (for quick reset comparison)
  const strategyDefaultSymbols = useMemo(
    () => resolveStrategySymbols(targetStrategyConfig),
    [targetStrategyConfig, resolveStrategySymbols]
  )

  const symbolsMatchStrategy = useMemo(() => {
    if (selectedSymbols.length !== strategyDefaultSymbols.length) return false
    return selectedSymbols.every((s, idx) => s === strategyDefaultSymbols[idx])
  }, [selectedSymbols, strategyDefaultSymbols])

  // Symbol Picker Handlers (identical ergonomics to Static Watchlist)
  const handleAddSymbol = useCallback((rawSym) => {
    const clean = String(rawSym || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')
    if (!clean || clean.length < 2) return
    const finalSym = clean.endsWith('USDT') ? clean : `${clean}USDT`
    setSelectedSymbols((prev) => (prev.includes(finalSym) ? prev : [...prev, finalSym]))
  }, [])

  const handleAddBulkSymbols = useCallback((list) => {
    if (!Array.isArray(list) || list.length === 0) return
    setSelectedSymbols((prev) => {
      const set = new Set(prev)
      for (const raw of list) {
        const clean = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')
        if (!clean || clean.length < 2) continue
        set.add(clean.endsWith('USDT') ? clean : `${clean}USDT`)
      }
      return Array.from(set)
    })
  }, [])

  const handleRemoveSymbol = useCallback((sym) => {
    setSelectedSymbols((prev) => prev.filter((s) => s !== sym))
  }, [])

  // Active signal summaries with human-readable labels & resolved timeframes
  const signalItems = useMemo(() => {
    const sigs = Array.isArray(targetStrategyConfig?.enabled_signals) ? targetStrategyConfig.enabled_signals : []
    const tfs = targetStrategyConfig?.signal_timeframes || {}
    return sigs.map((sig) => {
      const base = sig.replace(/_\d+$/, '')
      const rawTf = tfs[sig] || tfs[base]
      const tf = (!rawTf || rawTf === 'default') ? scanInterval : rawTf
      return {
        key: sig,
        label: formatSignalLabel(sig),
        tf,
      }
    })
  }, [targetStrategyConfig, scanInterval])

  const stopLossDesc = useMemo(
    () => formatStopLossDescriptor(targetStrategyConfig),
    [targetStrategyConfig]
  )

  const takeProfitDesc = useMemo(
    () => formatTakeProfitDescriptor(targetStrategyConfig),
    [targetStrategyConfig]
  )

  // Available Watchlist Pin Destinations (Base, Active Variants, or Selected Preset)
  const pinTargets = useMemo(() => {
    const targets = [
      {
        id: 'base',
        kind: 'base',
        label: `Base · ${config?.strategy_label || 'Active Strategy'}`,
        locationHint: 'Strategy Config → Watchlist (Base Static Watchlist)',
        symbols: Array.isArray(config?.symbols) ? config.symbols : [],
        config: config || {},
        targetStrategyLabel: config?.strategy_label || 'Momentum Strategy',
      },
    ]
    const variants = Array.isArray(config?.strategy_variants) ? config.strategy_variants : []
    variants.forEach((v, idx) => {
      const vLabel = v?.strategy_label || `Variant #${idx + 1}`
      targets.push({
        id: `variant:${idx}`,
        kind: 'variant',
        label: `Variant · ${vLabel}`,
        locationHint: `Strategy Config → Watchlist (${vLabel})`,
        symbols: Array.isArray(v?.symbols) ? v.symbols : [],
        config: resolveStrategyConfig(config, v),
        baseExclusions: config?.excluded_symbols || [],
        targetStrategyLabel: vLabel,
      })
    })
    if (strategyType === 'preset' && selectedPresetName) {
      targets.push({
        id: `preset:${selectedPresetName}`,
        kind: 'preset',
        label: `Preset · ${selectedPresetName}`,
        locationHint: `Saved Preset "${selectedPresetName}" Watchlist (Presets Library)`,
        symbols: Array.isArray(selectedPresetObj?.config?.symbols) ? selectedPresetObj.config.symbols : [],
        config: selectedPresetObj?.config || {},
        presetName: selectedPresetName,
      })
    }
    return targets
  }, [config, strategyType, selectedPresetName, selectedPresetObj])

  // Auto-align default pin target with the currently selected strategy source
  useEffect(() => {
    if (strategyType === 'variant') {
      const variantId = `variant:${selectedVariantIndex}`
      if (pinTargets.some((t) => t.id === variantId)) {
        setPinTargetId(variantId)
        return
      }
    }
    if (strategyType === 'preset' && selectedPresetName) {
      const matchingVariantIdx = (config?.strategy_variants || []).findIndex(
        (v) => v?.strategy_label === selectedPresetName || v?.strategy_label === selectedPresetObj?.config?.strategy_label
      )
      if (matchingVariantIdx >= 0) {
        setPinTargetId(`variant:${matchingVariantIdx}`)
        return
      }
      if (config?.strategy_label && (config.strategy_label === selectedPresetName || config.strategy_label === selectedPresetObj?.config?.strategy_label)) {
        setPinTargetId('base')
        return
      }
      setPinTargetId(`preset:${selectedPresetName}`)
      return
    }
    setPinTargetId('base')
  }, [strategyType, selectedVariantIndex, selectedPresetName, selectedPresetObj, config?.strategy_label, config?.strategy_variants, pinTargets])

  const selectedPinTarget = useMemo(
    () => pinTargets.find((t) => t.id === pinTargetId) || pinTargets[0],
    [pinTargets, pinTargetId]
  )

  // Active watchlist set for the chosen Pin Target (shows accurate "Pinned" vs "+ Pin" status)
  const activeWatchlistSet = useMemo(() => {
    const base = Array.isArray(selectedPinTarget?.symbols) ? selectedPinTarget.symbols : []
    return new Set(base.map((s) => String(s || '').toUpperCase()))
  }, [selectedPinTarget])

  const handlePinSymbolsToWatchlist = useCallback(async (symbolsToPin) => {
    if (!Array.isArray(symbolsToPin) || symbolsToPin.length === 0 || !selectedPinTarget) return
    const key = symbolsToPin.length === 1 ? symbolsToPin[0] : '__bulk__'
    setPinningSymbol(key)
    try {
      const cleanSyms = Array.from(new Set(symbolsToPin.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)))
      if (selectedPinTarget.kind === 'preset' && selectedPinTarget.presetName) {
        const existing = Array.isArray(selectedPinTarget.symbols) ? selectedPinTarget.symbols : []
        const combined = Array.from(new Set([...existing.map((s) => String(s).toUpperCase()), ...cleanSyms]))
        const res = await presetsAPI.patch(selectedPinTarget.presetName, { symbols: combined })
        const updatedPreset = res?.data
        setPresets((prev) => prev.map((p) => (
          p.name === selectedPinTarget.presetName
            ? (updatedPreset && updatedPreset.config ? updatedPreset : { ...p, config: { ...(p.config || {}), symbols: combined } })
            : p
        )))
        addAlert({
          level: 'success',
          title: 'Pinned to Preset Watchlist',
          message: `Added ${cleanSyms.length} pair${cleanSyms.length === 1 ? '' : 's'} to Preset "${selectedPinTarget.presetName}" watchlist.`,
        })
      } else if (typeof importBulkToWatchlist === 'function') {
        await importBulkToWatchlist(cleanSyms, selectedPinTarget.targetStrategyLabel)
      }
      setLastPinFeedback({
        action: 'pinned',
        symbols: cleanSyms,
        targetLabel: selectedPinTarget.label,
        locationHint: selectedPinTarget.locationHint,
      })
    } catch (err) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to update watchlist'
      addAlert({ level: 'error', title: 'Pin Failed', message: msg })
    } finally {
      setPinningSymbol(null)
    }
  }, [selectedPinTarget, importBulkToWatchlist, addAlert])

  const handleUnpinSymbolFromWatchlist = useCallback(async (sym) => {
    if (!sym || !selectedPinTarget) return
    const cleanSym = String(sym).trim().toUpperCase()
    setPinningSymbol(cleanSym)
    try {
      if (selectedPinTarget.kind === 'preset' && selectedPinTarget.presetName) {
        const existing = Array.isArray(selectedPinTarget.symbols) ? selectedPinTarget.symbols : []
        const nextSyms = existing.map((s) => String(s).toUpperCase()).filter((s) => s !== cleanSym)
        const res = await presetsAPI.patch(selectedPinTarget.presetName, { symbols: nextSyms })
        const updatedPreset = res?.data
        setPresets((prev) => prev.map((p) => (
          p.name === selectedPinTarget.presetName
            ? (updatedPreset && updatedPreset.config ? updatedPreset : { ...p, config: { ...(p.config || {}), symbols: nextSyms } })
            : p
        )))
        addAlert({
          level: 'info',
          title: 'Removed from Preset Watchlist',
          message: `Removed ${cleanSym} from Preset "${selectedPinTarget.presetName}" watchlist.`,
        })
      } else if (typeof removeFromWatchlist === 'function') {
        await removeFromWatchlist(cleanSym, selectedPinTarget.targetStrategyLabel)
      }
      setLastPinFeedback({
        action: 'removed',
        symbols: [cleanSym],
        targetLabel: selectedPinTarget.label,
        locationHint: selectedPinTarget.locationHint,
      })
    } catch (err) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to remove symbol from watchlist'
      addAlert({ level: 'error', title: 'Remove Failed', message: msg })
    } finally {
      setPinningSymbol(null)
    }
  }, [selectedPinTarget, removeFromWatchlist, addAlert])

  const handleCancelBacktest = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }, [])

  // Execute Backtest with real-time NDJSON streaming progress (falls back cleanly to standard POST)
  const handleRunBacktest = useCallback(async () => {
    if (selectedSymbols.length === 0) {
      setExecutionErr('Select at least one pair in Step 2 before running a backtest.')
      return
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
    }
    const controller = new AbortController()
    abortControllerRef.current = controller

    initialRestoreAttemptedRef.current = true
    setIsExecuting(true)
    setWorkspaceTab('overview')
    workspaceScrollRef.current = {}
    pendingWorkspaceScrollRef.current = null
    setExecutionErr(null)
    runStartRef.current = Date.now()
    lastProgressFrameAtRef.current = Date.now()
    highWaterPctRef.current = 2
    hasServerFramesRef.current = false
    setProgressClockNow(Date.now())
    setLiveProgress({
      phase: 'fetching',
      pct: 2,
      symbol: selectedSymbols[0],
      interval: scanInterval,
      message: selectedSymbols[0]
        ? `Fetching ${selectedSymbols[0]} (1/${selectedSymbols.length}) · ${scanInterval} candles…`
        : `Loading ${selectedSymbols.length} pairs…`,
      symbolsDone: 0,
      symbolsTotal: selectedSymbols.length,
      barsProcessed: 0,
      barsTotal: 0,
      tradesClosed: 0,
      openPositions: 0,
      runningPnl: 0,
      elapsedMs: 0,
      etaMs: null,
    })

    try {
      const effectiveConfig = {
        ...targetStrategyConfig,
        scan_interval: scanInterval
      }

      const payload = {
        config: effectiveConfig,
        scanInterval,
        symbols: selectedSymbols,
        days: Number(days) || 14,
        startingBalance: Number(startingBalance) || 10000,
        useGlobalScanner,
        ...replayOptions,
      }

      if (strategyType === 'preset' && selectedPresetName) {
        payload.presetId = selectedPresetName
      } else if (strategyType === 'variant') {
        payload.variantIndex = selectedVariantIndex
      }

      const data = typeof sessionAPI.backtestStream === 'function'
        ? await sessionAPI.backtestStream(payload, {
            signal: controller.signal,
            onProgress: scheduleProgressUpdate,
          })
        : (await sessionAPI.backtest(payload, { signal: controller.signal })).data

      if (controller.signal.aborted) return

      setResults(data)
      setResultFromHistory(false)
      setWorkspaceTab('overview')
      setSelectedTradeForChart(null)
      setShowAllPerfPairs(false)
      setSetupCollapsed(true)
      setLastPinFeedback(null)

      if (strategyType === 'preset' && selectedPresetName) {
        setRecentlyUsedPresets(recordRecentlyUsedPresetName(selectedPresetName))
      }

      const runMeta = {
        strategyLabel: effectiveConfig?.strategy_label || selectedPresetName || strategyTitle || 'Strategy',
        sourceType: strategyType,
        symbols: [...selectedSymbols],
        days: Number(days) || 14,
        scanInterval,
        startingBalance: Number(startingBalance) || 10000,
        useGlobalScanner,
        config: effectiveConfig,
      }
      setActiveRunMeta(runMeta)

      const updatedHistory = saveBacktestRun({
        ...runMeta,
        result: data,
      })
      setSavedRuns(updatedHistory)
      setActiveSavedRunId(updatedHistory[0]?.id || null)

      addAlert({
        level: 'success',
        title: 'Backtest Complete',
        message: `Simulated ${data.totalTrades} trades across ${selectedSymbols.length} pair${selectedSymbols.length === 1 ? '' : 's'} over ${formatDurationLabel(days)} (saved to Backtest History).`
      })
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        setExecutionErr(null)
        return
      }
      const msg = err?.response?.data?.message || err.message || 'Backtest execution failed'
      setExecutionErr(msg)
      addAlert({
        level: 'error',
        title: 'Backtest Failed',
        message: msg
      })
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null
      }
      if (progressRafRef.current !== null) {
        cancelAnimationFrame(progressRafRef.current)
        progressRafRef.current = null
      }
      pendingProgressRef.current = null
      setIsExecuting(false)
      setLiveProgress(null)
    }
  }, [
    targetStrategyConfig,
    scanInterval,
    selectedSymbols,
    days,
    startingBalance,
    useGlobalScanner,
    replayOptions,
    strategyType,
    selectedPresetName,
    selectedVariantIndex,
    addAlert,
    scheduleProgressUpdate,
  ])

  // Execute Multi-Preset Batch Backtest sequentially (concurrency = 1) grouped by interval
  // so presets sharing timeframes reuse the backend's 10-min superset kline cache with zero extra REST calls.
  const handleRunBatchBacktest = useCallback(async () => {
    if (selectedSymbols.length === 0) {
      setExecutionErr('Select at least one pair in Step 2 before running a batch backtest.')
      return
    }
    if (batchPlan.queue.length === 0) {
      setExecutionErr('Select at least one preset in Step 1 before running a batch backtest.')
      return
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
    }
    const controller = new AbortController()
    abortControllerRef.current = controller

    const queue = batchPlan.queue
    const batchDays = Number(days) || 14
    const batchBalance = Number(startingBalance) || 10000
    const batchSymbols = [...selectedSymbols]
    const daysLabel = formatDurationLabel(batchDays)

    batchRunRecordsRef.current = new Map()
    initialRestoreAttemptedRef.current = true
    setIsExecuting(true)
    setWorkspaceTab('overview')
    workspaceScrollRef.current = {}
    pendingWorkspaceScrollRef.current = null
    setExecutionErr(null)
    setSetupCollapsed(true)
    setLastPinFeedback(null)

    const initialRows = queue.map((item, idx) => ({
      queueIndex: idx,
      presetName: item.name,
      effectiveInterval: item.effectiveInterval,
      signalsLabel: '',
      status: idx === 0 ? 'running' : 'queued',
      error: null,
      savedRunId: null,
      elapsedMs: 0,
      totalTrades: 0,
      totalPnl: 0,
      returnPct: 0,
      profitFactor: 0,
      winRate: 0,
      maxDrawdownPct: 0,
      avgR: 0,
      expectancy: 0,
    }))

    setBatchState({
      running: true,
      rows: initialRows,
      currentIndex: 0,
      currentPresetName: queue[0].name,
      currentPresetPct: 2,
      currentMessage: `Starting ${queue[0].name} (${queue[0].effectiveInterval})…`,
      symbols: batchSymbols,
      symbolsCount: batchSymbols.length,
      days: batchDays,
      daysLabel,
      startingBalance: batchBalance,
      uniqueIntervals: batchPlan.uniqueIntervals,
    })

    const completedRows = []
    let latestSavedHistory = null
    let lastProgressUpdateTs = 0

    try {
      for (let idx = 0; idx < queue.length; idx++) {
        if (controller.signal.aborted) break

        const item = queue[idx]
        const presetCfg = item.preset?.config || config
        const effectiveConfig = {
          ...presetCfg,
          strategy_label: presetCfg?.strategy_label || item.name,
          scan_interval: item.effectiveInterval,
        }

        const itemStart = Date.now()
        setBatchState((prev) => {
          if (!prev) return prev
          const nextRows = prev.rows.map((r, rIdx) =>
            rIdx === idx ? { ...r, status: 'running', error: null } : r
          )
          return {
            ...prev,
            currentIndex: idx,
            currentPresetName: item.name,
            currentPresetPct: 3,
            currentMessage: `Fetching / reusing ${item.effectiveInterval} candles…`,
            rows: nextRows,
          }
        })

        try {
          const payload = {
            config: effectiveConfig,
            scanInterval: item.effectiveInterval,
            symbols: batchSymbols,
            days: batchDays,
            startingBalance: batchBalance,
            useGlobalScanner,
            ...replayOptions,
            presetId: item.name,
          }

          const onPresetProgress = (frame) => {
            const now = Date.now()
            if (now - lastProgressUpdateTs < 120 && frame?.pct < 99) return
            lastProgressUpdateTs = now
            const norm = normalizeStreamProgress(frame)
            setBatchState((prev) => {
              if (!prev || !prev.running || prev.currentIndex !== idx) return prev
              return {
                ...prev,
                currentPresetPct: Math.max(3, Math.min(99, Math.round(norm?.pct ?? prev.currentPresetPct ?? 5))),
                currentMessage: norm?.message || prev.currentMessage,
              }
            })
          }

          const data = typeof sessionAPI.backtestStream === 'function'
            ? await sessionAPI.backtestStream(payload, {
                signal: controller.signal,
                onProgress: onPresetProgress,
              })
            : (await sessionAPI.backtest(payload, { signal: controller.signal })).data

          if (controller.signal.aborted) break

          const elapsedMs = Date.now() - itemStart
          const runMeta = {
            strategyLabel: item.name,
            sourceType: 'preset',
            symbols: batchSymbols,
            days: batchDays,
            scanInterval: item.effectiveInterval,
            startingBalance: batchBalance,
            useGlobalScanner,
            config: effectiveConfig,
          }

          const updatedHistory = saveBacktestRun({ ...runMeta, result: data })
          latestSavedHistory = updatedHistory
          const savedId = updatedHistory[0]?.id || `batch-${idx}-${Date.now()}`
          const fullRecord = {
            ...(updatedHistory[0] || {}),
            id: savedId,
            ...runMeta,
            result: data,
          }
          batchRunRecordsRef.current.set(savedId, fullRecord)
          setSavedRuns(updatedHistory)
          setRecentlyUsedPresets(recordRecentlyUsedPresetName(item.name))

          const summaryRow = {
            queueIndex: idx,
            ...extractBatchRowSummary({
              presetName: item.name,
              effectiveInterval: item.effectiveInterval,
              config: effectiveConfig,
              result: data,
              savedRunId: savedId,
              elapsedMs,
              startingBalance: batchBalance,
            }),
          }
          completedRows.push(summaryRow)

          setBatchState((prev) => {
            if (!prev) return prev
            const nextRows = prev.rows.map((r, rIdx) => (rIdx === idx ? summaryRow : r))
            return { ...prev, currentPresetPct: 100, rows: nextRows }
          })
        } catch (err) {
          if (controller.signal.aborted || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
            break
          }
          const msg = err?.response?.data?.message || err?.message || 'Backtest failed'
          setBatchState((prev) => {
            if (!prev) return prev
            const nextRows = prev.rows.map((r, rIdx) =>
              rIdx === idx ? { ...r, status: 'error', error: msg } : r
            )
            return { ...prev, rows: nextRows }
          })
        }

        // Brief yield so browser paints row update and keeps UI responsive
        if (idx < queue.length - 1 && !controller.signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 60))
        }
      }

      const wasAborted = controller.signal.aborted
      setBatchState((prev) => {
        if (!prev) return prev
        const finalRows = prev.rows.map((r) =>
          r.status === 'queued' || r.status === 'running'
            ? { ...r, status: wasAborted ? 'cancelled' : r.status }
            : r
        )
        return {
          ...prev,
          running: false,
          currentPresetPct: 100,
          currentMessage: null,
          rows: finalRows,
        }
      })

      if (completedRows.length > 0) {
        const ranked = sortBatchRows(completedRows, 'totalPnl', 'desc')
        const topRow = ranked[0]
        const topRecord = topRow?.savedRunId
          ? (batchRunRecordsRef.current.get(topRow.savedRunId) || (latestSavedHistory || []).find((r) => r.id === topRow.savedRunId))
          : null
        if (topRecord?.result) {
          setResults(topRecord.result)
          setResultFromHistory(false)
          setWorkspaceTab('overview')
          setActiveSavedRunId(topRecord.id)
          setActiveRunMeta({
            strategyLabel: topRecord.strategyLabel,
            sourceType: 'preset',
            symbols: topRecord.symbols,
            days: topRecord.days,
            scanInterval: topRecord.scanInterval,
            startingBalance: topRecord.startingBalance,
            useGlobalScanner: topRecord.useGlobalScanner,
            config: topRecord.config,
          })
          setSelectedTradeForChart(null)
          setShowAllPerfPairs(false)
        }
        addAlert({
          level: wasAborted ? 'info' : 'success',
          title: wasAborted ? 'Batch Stopped' : 'Batch Backtest Complete',
          message: `Completed ${completedRows.length}/${queue.length} preset${queue.length === 1 ? '' : 's'} — top ranked: ${topRow.presetName} (${fmtUSD(topRow.totalPnl)}).`,
        })
      } else if (!wasAborted) {
        setExecutionErr('All presets in the batch failed to execute. Check settings or try fewer pairs.')
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null
      }
      setIsExecuting(false)
      setLiveProgress(null)
    }
  }, [
    selectedSymbols,
    batchPlan,
    days,
    startingBalance,
    useGlobalScanner,
    replayOptions,
    config,
    addAlert,
  ])

  const handlePrimaryRunAction = useCallback(() => {
    if (isBatchMode) {
      return handleRunBatchBacktest()
    }
    return handleRunBacktest()
  }, [isBatchMode, handleRunBatchBacktest, handleRunBacktest])

  // Format date helper
  const fmtDateTime = (ts) => {
    if (!ts) return '-'
    const d = new Date(ts)
    if (isNaN(d.getTime())) return String(ts)
    return d.toLocaleString(undefined, {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    })
  }

  const fmtDurationMs = (ms) => {
    if (!ms || ms <= 0) return '< 1m'
    const totalSec = Math.floor(ms / 1000)
    const hours = Math.floor(totalSec / 3600)
    const mins = Math.floor((totalSec % 3600) / 60)
    const secs = totalSec % 60
    if (hours > 0) return `${hours}h ${mins}m`
    if (mins > 0) return `${mins}m ${secs}s`
    return `${secs}s`
  }

  const getTradeCandles = (trade) => {
    if (Array.isArray(trade.candles) && trade.candles.length >= 2) {
      return trade.candles
    }
    const entryTs = Number(trade.entry_ts || (Date.now() - 3600000))
    const exitTs = Number(trade.exit_ts || Date.now())
    const entryPrice = Number(trade.entry_price || 100)
    const exitPrice = Number(trade.exit_price || 100)
    const slPrice = Number(trade.initial_sl || (trade.direction === 'LONG' ? entryPrice * 0.98 : entryPrice * 1.02))

    const count = 20
    const stepMs = Math.max(1000, Math.floor((exitTs - entryTs) / (count - 1)))
    const result = []

    for (let i = 0; i < count; i++) {
      const time = entryTs + (i * stepMs)
      const progress = i / (count - 1)
      const midPrice = entryPrice + (exitPrice - entryPrice) * progress
      const noise = (Math.sin(i * 1.5) * 0.002) * entryPrice
      const open = i === 0 ? entryPrice : result[i - 1].close
      const close = i === count - 1 ? exitPrice : midPrice + noise
      const high = Math.max(open, close) + Math.abs(noise) * 1.2
      const low = Math.min(open, close, slPrice) - Math.abs(noise) * 0.5
      result.push({ time, open, high, low, close })
    }
    return result
  }

  const deferredTradeSearch = useDeferredValue(searchQuery)

  // Reset pagination window when filter, search, or results change
  useEffect(() => {
    setVisibleTradeCount(TRADE_PAGE_SIZE)
  }, [tradeFilter, deferredTradeSearch, results])

  // Single-pass search filter + search-scoped counts so All/Wins/Losses tabs match active query
  const { searchMatchedTrades, searchWinCount, searchLossCount } = useMemo(() => {
    const raw = Array.isArray(results?.trades) ? results.trades : []
    const q = deferredTradeSearch.trim().toLowerCase()
    const matched = []
    let wins = 0
    let losses = 0
    for (let i = 0; i < raw.length; i++) {
      const t = raw[i]
      if (q) {
        const hit =
          t.symbol?.toLowerCase().includes(q) ||
          t.exit_reason?.toLowerCase().includes(q) ||
          t.direction?.toLowerCase().includes(q)
        if (!hit) continue
      }
      matched.push(t)
      if (t.pnl > 0) wins++
      else losses++
    }
    return { searchMatchedTrades: matched, searchWinCount: wins, searchLossCount: losses }
  }, [results?.trades, deferredTradeSearch])

  // Filter closed trades by win/loss tab
  const filteredTrades = useMemo(() => {
    if (tradeFilter === 'win') return searchMatchedTrades.filter((t) => t.pnl > 0)
    if (tradeFilter === 'loss') return searchMatchedTrades.filter((t) => t.pnl <= 0)
    return searchMatchedTrades
  }, [searchMatchedTrades, tradeFilter])

  const visibleTrades = useMemo(
    () => filteredTrades.slice(0, visibleTradeCount),
    [filteredTrades, visibleTradeCount]
  )

  // Compute mark-to-market equity curve series & reconcile terminal P&L + Avg/Cumulative R + Cum Trades
  const { equityCurveData, btAvgR, btTotalR, btRCount, btTotalTrades, usesMarkToMarket } = useMemo(
    () => buildBacktestEquityCurveSeries(results),
    [results]
  )

  const recommendedPairCount = useMemo(() => {
    if (!Array.isArray(results?.symbolPerformance)) return 0
    let count = 0
    for (const s of results.symbolPerformance) {
      if (s.isRecommended) count++
    }
    return count
  }, [results?.symbolPerformance])

  const variantsCount = config?.strategy_variants?.length || 0
  const recommendedUnpinned = useMemo(() => {
    if (!results?.symbolPerformance) return []
    return results.symbolPerformance
      .filter((s) => s.isRecommended && !activeWatchlistSet.has(s.symbol))
      .map((s) => s.symbol)
  }, [results?.symbolPerformance, activeWatchlistSet])

  const handleLoadSavedRun = useCallback((run, { preserveSetup = false, keepPane = false } = {}) => {
    if (!run || !run.result) return
    initialRestoreAttemptedRef.current = true
    setResults(run.result)
    setResultFromHistory(true)
    if (!keepPane) {
      setWorkspaceTab('overview')
      workspaceScrollRef.current = {}
      pendingWorkspaceScrollRef.current = null
    }
    setActiveSavedRunId(run.id)
    setActiveRunMeta({
      strategyLabel: run.strategyLabel || 'Strategy',
      sourceType: run.sourceType || 'active',
      symbols: Array.isArray(run.symbols) ? run.symbols : [],
      days: Number(run.days) || 14,
      scanInterval: run.scanInterval || '5m',
      startingBalance: Number(run.startingBalance) || 10000,
      useGlobalScanner: run.useGlobalScanner,
      config: run.config || null,
    })
    setSelectedTradeForChart(null)
    setTradeFilter('all')
    setSearchQuery('')
    setVisibleTradeCount(TRADE_PAGE_SIZE)
    setShowAllPerfPairs(false)
    setLastPinFeedback(null)
    if (!preserveSetup) {
      setSetupCollapsed(true)
      if (Array.isArray(run.symbols) && run.symbols.length > 0) setSelectedSymbols(run.symbols)
      if (run.days) setDays(run.days)
      if (run.scanInterval) setScanInterval(run.scanInterval)
      if (run.startingBalance) setStartingBalance(run.startingBalance)
      if (typeof run.useGlobalScanner === 'boolean') setUseGlobalScanner(run.useGlobalScanner)
    }
  }, [])

  const handleReviewSavedRun = useCallback(run => handleLoadSavedRun(run, { preserveSetup: true }), [handleLoadSavedRun])

  // Reopen the last viewed (or most recent) stored result after IndexedDB
  // hydration. Only restore display state: never alter the current simulation draft,
  // trigger a request, or take over a run the user already started.
  useEffect(() => {
    if (!historyHydrated || initialRestoreAttemptedRef.current) return
    initialRestoreAttemptedRef.current = true
    if (isExecuting || results) return
    const stored = savedRuns.filter(run => run?.id && run.result && typeof run.result === 'object')
    if (!stored.length) return
    let lastId = null
    try { lastId = localStorage.getItem('momentum_backtest_last_viewed_v1') } catch (_) {}
    const mostRecent = stored.reduce((latest, run) => Number(run.savedAt || 0) > Number(latest.savedAt || 0) ? run : latest)
    handleLoadSavedRun(stored.find(run => run.id === lastId) || mostRecent, { preserveSetup: true, keepPane: isMobileWorkspace() || workspaceChosenRef.current })
  }, [historyHydrated, isExecuting, results, savedRuns, handleLoadSavedRun])

  useEffect(() => {
    if (!activeSavedRunId || !results) return
    try { localStorage.setItem('momentum_backtest_last_viewed_v1', activeSavedRunId) } catch (_) {}
  }, [activeSavedRunId, results])

  const handleInspectBatchRow = useCallback((row) => {
    if (!row?.savedRunId) return
    const record = batchRunRecordsRef.current.get(row.savedRunId) || savedRuns.find((r) => r.id === row.savedRunId)
    if (record?.result) {
      handleLoadSavedRun(record, { preserveSetup: true })
    }
  }, [savedRuns, handleLoadSavedRun])

  const handlePinBatchRow = useCallback((row) => {
    if (!row?.savedRunId) return
    const record = batchRunRecordsRef.current.get(row.savedRunId) || savedRuns.find((r) => r.id === row.savedRunId)
    if (record?.result) {
      setBaselineRun(record)
      addAlert({
        level: 'info',
        title: 'Baseline Pinned',
        message: `Pinned "${row.presetName}" as Baseline A. Click Inspect on another preset row to view the Before → After diff.`,
      })
    }
  }, [savedRuns, addAlert])

  const handleToggleSavedRunsExpanded = useCallback(() => {
    setSavedRunsExpanded((v) => !v)
  }, [])

  const handleDeleteSavedRun = useCallback((id) => {
    const next = deleteBacktestRun(id)
    setSavedRuns(next)
    if (activeSavedRunId === id) {
      setActiveSavedRunId(null)
    }
    if (baselineRun?.id === id) {
      setBaselineRun(null)
    }
  }, [activeSavedRunId, baselineRun?.id])

  const handleDeleteSavedRunsByIds = useCallback((ids) => {
    if (!Array.isArray(ids) || ids.length === 0) return
    const removeSet = new Set(ids)
    const next = deleteBacktestRuns(ids)
    setSavedRuns(next)
    if (activeSavedRunId && removeSet.has(activeSavedRunId)) {
      setActiveSavedRunId(null)
    }
    if (baselineRun?.id && removeSet.has(baselineRun.id)) {
      setBaselineRun(null)
    }
  }, [activeSavedRunId, baselineRun?.id])

  const handleClearSavedRuns = useCallback(() => {
    setSavedRuns(clearBacktestHistory())
    setActiveSavedRunId(null)
    setBaselineRun(null)
  }, [])

  // Build normalized current run record for Copy Analysis & Baseline Diff
  const currentRunRecord = useMemo(() => {
    if (!results) return null
    return {
      id: activeSavedRunId || '__current__',
      strategyLabel: activeRunMeta?.strategyLabel || strategyTitle,
      sourceType: activeRunMeta?.sourceType || strategyType,
      symbols: activeRunMeta?.symbols?.length ? activeRunMeta.symbols : selectedSymbols,
      days: activeRunMeta?.days || Number(days) || 14,
      scanInterval: activeRunMeta?.scanInterval || scanInterval,
      startingBalance: activeRunMeta?.startingBalance || Number(results.startingBalance) || Number(startingBalance) || 10000,
      useGlobalScanner: activeRunMeta?.useGlobalScanner !== undefined ? activeRunMeta.useGlobalScanner : useGlobalScanner,
      config: activeRunMeta?.config || results.config || targetStrategyConfig,
      result: results,
    }
  }, [results, activeSavedRunId, activeRunMeta, strategyTitle, strategyType, selectedSymbols, days, scanInterval, startingBalance, useGlobalScanner, targetStrategyConfig])

  const openWatchlistReview = () => {
    if (!selectedPinTarget || !results) return
    const st = useTradingStore.getState()
    setWatchlistReview({
      target: selectedPinTarget,
      sessionId: st.strategyId,
      engineMode: getSelectedEngine(),
      displayMode: getSelectedEngine() || st.config?.trading_mode || 'unknown',
      result: results,
      sourceLabel: currentRunRecord?.strategyLabel || strategyTitle,
      sourceConfigLabel: currentRunRecord?.config?.strategy_label,
      scope: scopeSnapshot(selectedPinTarget.config),
      rootLabel: st.config?.strategy_label,
    })
  }

  const replaceWatchlist = async (requestedPatch) => {
    const review = watchlistReview
    if (!review || review.result !== results || review.target.id !== selectedPinTarget?.id) {
      throw new Error('The result or destination changed. Open the review again.')
    }
    const st = useTradingStore.getState()
    if (getSelectedEngine() !== review.engineMode || st.strategyId !== review.sessionId || st.config?.strategy_label !== review.rootLabel || (getSelectedEngine() || st.config?.trading_mode || 'unknown') !== review.displayMode) {
      throw new Error('The selected session changed. Open the review again.')
    }
    const target = review.target
    let current = target.kind === 'preset'
      ? presets.find(p => p.name === target.presetName)?.config
      : target.kind === 'variant'
        ? (() => {
            const v = st.config?.strategy_variants?.find(v => v.strategy_label === target.targetStrategyLabel)
            return v ? resolveStrategyConfig(st.config, v) : null
          })()
        : st.config
    if (!current || scopeSnapshot(current) !== review.scope) {
      throw new Error('The destination watchlist changed. Open the review again.')
    }
    if (target.kind !== 'variant' && hasInheritedScope(current)) {
      throw new Error('Another variant inherits this base scope. Use a separate preset or variant to avoid changing it.')
    }
    // Reject a stale result being applied to an unrelated strategy. Preset titles
    // may differ from their config labels, so recognize either verified identity.
    if (![current.strategy_label, target.presetName].filter(Boolean).some(label => label === review.sourceLabel || label === review.sourceConfigLabel)) {
      throw new Error('The backtest strategy does not match this destination.')
    }
    const patch = buildStaticWatchlistPatch(current, requestedPatch.symbols,
      target.kind === 'variant' ? st.config?.excluded_symbols : [])
    setReplacingWatchlist(true)
    try {
      if (target.kind === 'preset') {
        const res = await presetsAPI.patch(target.presetName, patch)
        const saved = res?.data
        if (!saved?.config) throw new Error('Could not verify saved preset. Refresh before retrying.')
        setPresets(prev => prev.map(p => p.name === target.presetName ? saved : p))
      } else {
        if (!review.sessionId || !st.sessionActive) throw new Error('Select a running or paused session, or save to a preset instead.')
        // Targeted merge-patch: never send other strategy identities, entry/exit rules,
        // risk settings, session activation state or orders.
        const res = await sessionAPI.patch(review.sessionId, patch, { targetStrategyLabel: target.targetStrategyLabel })
        const authoritative = res?.data?.config
        if (!authoritative) throw new Error('Could not verify saved session configuration. Refresh before retrying.')
        const latest = useTradingStore.getState()
        if (getSelectedEngine() === review.engineMode && latest.strategyId === review.sessionId) latest.updateConfig(authoritative)
      }
      addAlert({level: 'success', title: 'Static Watchlist Replaced', message: `${patch.symbols.length} static pairs saved to ${target.label}.`})
      setWatchlistReview(null)
    } finally {
      setReplacingWatchlist(false)
    }
  }

  // Audit backtest simulation integrity (force-close P&L distortion, unbounded RR exit trap, funding drag, concentration)
  const backtestIntegrity = useMemo(
    () => (results ? analyzeBacktestIntegrity(results, currentRunRecord?.config || results.config || targetStrategyConfig) : null),
    [results, currentRunRecord?.config, targetStrategyConfig]
  )

  // Compute Before -> After diff whenever a baseline run is pinned (and differs from active run)
  const activeComparison = useMemo(() => {
    if (!baselineRun || !currentRunRecord) return null
    if (baselineRun.id && currentRunRecord.id && baselineRun.id === currentRunRecord.id) return null
    return computeBacktestComparison(baselineRun, currentRunRecord)
  }, [baselineRun, currentRunRecord])

  const comparableSavedRuns = useMemo(
    () => savedRuns.filter((r) => r && r.id !== activeSavedRunId),
    [savedRuns, activeSavedRunId]
  )

  const rankedComparableRuns = useMemo(
    () => sortBacktestRunsByRuleSimilarity(currentRunRecord, comparableSavedRuns),
    [currentRunRecord, comparableSavedRuns]
  )

  const compareSelectOptions = useMemo(() => {
    const opts = [{ value: '', label: 'Compare vs…', group: null }]
    for (const { run, similarity } of rankedComparableRuns) {
      if (!run) continue
      const pnlText = fmtUSD(run.summary?.totalPnl || 0)
      const pfText = `${run.summary?.profitFactor || 0} PF`
      const group = !similarity
        ? 'Saved Runs'
        : similarity.score >= 75
          ? 'Best Rule Matches'
          : similarity.score >= 45
            ? 'Partial Rule Matches'
            : 'Other Strategies'
      const desc = similarity
        ? `${similarity.score}% match · ${similarity.diffSummary} · ${pnlText} · ${pfText}`
        : `${pnlText} · ${pfText}`
      const kw = similarity
        ? `${run.strategyLabel || ''} ${similarity.diffLabels.join(' ')} ${similarity.sharedSignals.join(' ')} ${run.scanInterval || ''}`
        : `${run.strategyLabel || ''} ${run.scanInterval || ''}`
      opts.push({
        value: run.id,
        label: run.strategyLabel || 'Saved Run',
        description: desc,
        keywords: kw,
        group,
      })
    }
    return opts
  }, [rankedComparableRuns])

  const triggerCopyFeedback = useCallback((target) => {
    setCopiedTarget(target)
    if (copyFeedbackTimerRef.current) clearTimeout(copyFeedbackTimerRef.current)
    copyFeedbackTimerRef.current = setTimeout(() => {
      setCopiedTarget(null)
    }, 2200)
  }, [])

  const handleCopyBatchTable = useCallback(async ({ sortKey, sortDir } = {}) => {
    if (!batchState?.rows?.length) return
    const md = buildBatchLeaderboardMarkdown(batchState.rows, {
      symbols: batchState.symbols,
      days: batchState.days,
      daysLabel: batchState.daysLabel,
      startingBalance: batchState.startingBalance,
      sortKey,
      sortDir,
    })
    const ok = await copyTextToClipboard(md)
    if (ok) {
      triggerCopyFeedback('batch-table')
      addAlert({
        level: 'success',
        title: 'Leaderboard Copied',
        message: `Copied ${batchState.rows.length}-preset Markdown comparison table to clipboard.`,
      })
    } else {
      addAlert({ level: 'error', title: 'Copy Failed', message: 'Unable to write batch table to clipboard.' })
    }
  }, [batchState, triggerCopyFeedback, addAlert])

  const handleCopyStrategySnapshot = useCallback(async () => {
    const text = buildStrategySnapshotReport({
      strategyTitle,
      strategySource: strategySourceTag,
      config: targetStrategyConfig,
      simulation: {
        days: Number(days) || 14,
        scanInterval,
        startingBalance: Number(startingBalance) || 10000,
        useGlobalScanner,
        symbols: selectedSymbols,
      },
    })
    const ok = await copyTextToClipboard(text)
    if (ok) {
      triggerCopyFeedback('snapshot')
      addAlert({ level: 'success', title: 'Snapshot Copied', message: `Copied strategy snapshot & importable JSON for "${strategyTitle}".` })
    } else {
      addAlert({ level: 'error', title: 'Copy Failed', message: 'Unable to write strategy snapshot to clipboard.' })
    }
  }, [strategyTitle, strategySourceTag, targetStrategyConfig, days, scanInterval, startingBalance, useGlobalScanner, selectedSymbols, triggerCopyFeedback, addAlert])

  const handleCopyFullResults = useCallback(async () => {
    if (!currentRunRecord) return
    const text = buildBacktestAnalysisReport({
      strategyTitle: currentRunRecord.strategyLabel,
      strategySource: currentRunRecord.sourceType === 'preset' ? 'Saved Preset' : currentRunRecord.sourceType === 'variant' ? 'Strategy Variant' : 'Active Strategy',
      config: currentRunRecord.config,
      simulation: {
        days: currentRunRecord.days,
        scanInterval: currentRunRecord.scanInterval,
        startingBalance: currentRunRecord.startingBalance,
        useGlobalScanner: currentRunRecord.useGlobalScanner,
        symbols: currentRunRecord.symbols,
      },
      results: currentRunRecord.result,
      comparison: activeComparison,
    })
    const ok = await copyTextToClipboard(text)
    if (ok) {
      triggerCopyFeedback('results')
      addAlert({ level: 'success', title: 'Results Copied', message: 'Copied full backtest analysis report & strategy config JSON to clipboard.' })
    } else {
      addAlert({ level: 'error', title: 'Copy Failed', message: 'Unable to write backtest report to clipboard.' })
    }
  }, [currentRunRecord, activeComparison, triggerCopyFeedback, addAlert])

  const handleCopyDiffReport = useCallback(async () => {
    if (!activeComparison) return
    const text = buildBacktestDiffReport(activeComparison)
    const ok = await copyTextToClipboard(text)
    if (ok) {
      triggerCopyFeedback('diff')
      addAlert({ level: 'success', title: 'Diff Report Copied', message: 'Copied Before → After backtest diff report to clipboard.' })
    } else {
      addAlert({ level: 'error', title: 'Copy Failed', message: 'Unable to write diff report to clipboard.' })
    }
  }, [activeComparison, triggerCopyFeedback, addAlert])

  const handleCopyReviewBundle = useCallback(async (runsToExport, feedbackKey = 'bundle') => {
    const list = (Array.isArray(runsToExport) ? runsToExport : [runsToExport]).filter(Boolean)
    if (list.length === 0) return
    const text = buildBacktestPasteBundle(list, { mode: 'compact' })
    const ok = await copyTextToClipboard(text)
    if (ok) {
      const kb = (text.length / 1024).toFixed(1)
      triggerCopyFeedback(feedbackKey)
      addAlert({
        level: 'success',
        title: 'Review Bundle Copied',
        message: `Copied ${list.length}-run parity & integrity bundle (${kb} KB) — ready to paste in chat.`,
      })
    } else {
      addAlert({ level: 'error', title: 'Copy Failed', message: 'Unable to write review bundle to clipboard.' })
    }
  }, [triggerCopyFeedback, addAlert])

  const handleDownloadReviewBundle = useCallback((runsToExport) => {
    const list = (Array.isArray(runsToExport) ? runsToExport : [runsToExport]).filter(Boolean)
    if (list.length === 0) return
    const { filename, jsonText } = buildBacktestJsonBundle(list)
    const ok = downloadTextFile(filename, jsonText, 'application/json;charset=utf-8')
    if (ok) {
      const kb = (jsonText.length / 1024).toFixed(1)
      addAlert({
        level: 'success',
        title: 'Bundle Downloaded',
        message: `Saved ${filename} (${list.length} run${list.length === 1 ? '' : 's'}, ${kb} KB, full trade ledger & parity diagnostics).`,
      })
    } else {
      addAlert({ level: 'error', title: 'Download Failed', message: 'Unable to download review bundle JSON.' })
    }
  }, [addAlert])

  const handlePinCurrentAsBaseline = useCallback(() => {
    if (!currentRunRecord) return
    setBaselineRun({ ...currentRunRecord, id: activeSavedRunId || `baseline-${Date.now()}` })
    addAlert({
      level: 'info',
      title: 'Baseline Pinned',
      message: `Pinned "${currentRunRecord.strategyLabel}" as Baseline. Run an updated strategy to see the results diff automatically.`,
    })
  }, [currentRunRecord, activeSavedRunId, addAlert])

  const COMPACT_PAIR_LIMIT = 8
  const visibleSelectedSymbols = showAllPairs || selectedSymbols.length <= COMPACT_PAIR_LIMIT
    ? selectedSymbols
    : selectedSymbols.slice(0, COMPACT_PAIR_LIMIT)
  const hiddenPairCount = Math.max(0, selectedSymbols.length - visibleSelectedSymbols.length)

  const ledgerMetrics = useMemo(() => summarizeBacktestLedger(results), [results])
  const viewingResult = Boolean(results) && !isExecuting && ['overview', 'trades', 'analytics'].includes(workspaceTab)
  const workspaceTitle = workspaceTab === 'runs' ? 'Saved backtests' : viewingResult ? currentRunRecord?.strategyLabel || strategyTitle : isBatchMode ? `Batch · ${batchPlan.queue.length} presets` : strategyTitle
  const pairCountLabel = (count) => `${count} pair${count === 1 ? '' : 's'}`
  const workspaceContext = workspaceTab === 'runs' ? `${savedRuns.length} saved run${savedRuns.length === 1 ? '' : 's'} on this device` : viewingResult
    ? `${formatDurationLabel(currentRunRecord?.days || days)} · ${currentRunRecord?.scanInterval || scanInterval} · ${pairCountLabel(currentRunRecord?.symbols?.length || 0)}${results.diagnostics?.stepInterval ? ` · ${results.diagnostics.stepInterval} replay` : ''}`
    : `${formatDurationLabel(days)} · ${isBatchMode && batchUsePresetIntervals ? 'Preset timeframes' : scanInterval} · ${pairCountLabel(selectedSymbols.length)}`

  return (
    <div className="flex flex-col gap-2.5 sm:gap-3 md:gap-2 w-full max-w-[1440px] min-w-0 mx-auto">
      <div ref={workspaceStartRef} className="h-0" aria-hidden="true" />
      <BacktestMobileWorkspace active={workspaceTab} onSelect={switchWorkspace}
        title={workspaceTitle} context={workspaceContext}
        status={isExecuting ? 'Running' : workspaceTab === 'runs' ? 'History' : viewingResult ? (resultFromHistory ? 'Saved result' : 'Completed') : workspaceTab === 'overview' && batchState ? 'Batch completed' : workspaceTab === 'setup' ? 'Setup' : 'No result'}
        hasResults={Boolean(results) && !isExecuting} savedCount={savedRuns.length}
        integrity={backtestIntegrity} parity={results?.diagnostics?.liveParity} isExecuting={isExecuting}
      />
      <BacktestDesktopWorkspace active={workspaceTab} onSelect={switchWorkspace}
        allSections={desktopAllSections} onToggleAll={() => setDesktopAllSections(v => !v)}
        title={desktopAllSections && results ? currentRunRecord?.strategyLabel || strategyTitle : workspaceTitle}
        context={desktopAllSections && results ? `${formatDurationLabel(currentRunRecord?.days || days)} · ${currentRunRecord?.scanInterval || scanInterval} · ${pairCountLabel(currentRunRecord?.symbols?.length || 0)}` : workspaceContext}
        status={isExecuting ? 'Running' : desktopAllSections ? 'Full report' : workspaceTab === 'runs' ? 'History' : viewingResult ? (resultFromHistory ? 'Saved result' : 'Completed') : workspaceTab === 'setup' ? 'Setup' : 'No result'}
        hasResults={Boolean(results) && !isExecuting} savedCount={savedRuns.length}
        integrity={backtestIntegrity} parity={results?.diagnostics?.liveParity} isExecuting={isExecuting}
      />
      <div className={paneClass('setup')}>
      {/* Main Setup Card — Compact 3-Step Flow (2-Col Desktop Split, Collapsible once results exist) */}
      <div className="w-full min-w-0 bg-surface border border-border rounded-2xl p-3 sm:p-3.5 md:p-3 flex flex-col gap-2.5 md:gap-2 overflow-hidden">
        {/* Compact Card Header */}
        <div className={cn(
          'flex items-center justify-between gap-2 min-w-0',
          !setupCollapsed && 'pb-2 border-b border-border/50'
        )}>
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <BarChart3 size={15} className="text-accent shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-text tracking-tight truncate">
                  Strategy Backtest
                </h2>
                {setupCollapsed && (
                  <span className="hidden sm:inline text-xs text-dim font-mono truncate">
                    · {isBatchMode ? `Batch (${batchPlan.queue.length} presets)` : strategyTitle} · {selectedSymbols.length}p · {formatDurationLabel(days)} · {isBatchMode && batchUsePresetIntervals ? 'Own TFs' : scanInterval}
                  </span>
                )}
              </div>
              {setupCollapsed && (
                <div className="sm:hidden text-[11px] text-dim font-mono truncate strategy-name mt-0.5">
                  {isBatchMode ? `Batch (${batchPlan.queue.length})` : strategyTitle} · {selectedSymbols.length}p · {formatDurationLabel(days)} · {isBatchMode && batchUsePresetIntervals ? 'Own TFs' : scanInterval}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {setupCollapsed && (
              <button
                type="button"
                onClick={handlePrimaryRunAction}
                disabled={isExecuting || selectedSymbols.length === 0 || (isBatchMode && batchPlan.queue.length === 0)}
                className="min-h-[44px] md:min-h-[30px] px-2.5 rounded-lg bg-accent text-on-accent hover:bg-accent-light text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <Play size={11} fill="currentColor" />
                <span>{isBatchMode ? `Re-run Batch (${batchPlan.queue.length})` : 'Re-run'}</span>
              </button>
            )}
            {(results || isExecuting) && (
              <button
                type="button"
                data-testid="bt-toggle-setup"
                onClick={() => setSetupCollapsed((v) => !v)}
                aria-expanded={!setupCollapsed}
                className="min-h-[44px] md:min-h-[30px] px-2.5 rounded-lg border border-border/70 bg-background/60 hover:border-border-hover text-[11px] font-semibold text-dim hover:text-text inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <span>{setupCollapsed ? 'Edit Setup' : 'Compact'}</span>
                <ChevronDown size={13} className={cn('transition-transform duration-200', !setupCollapsed && 'rotate-180')} />
              </button>
            )}
          </div>
        </div>

        <SmoothCollapse isOpen={!setupCollapsed} duration={0.22} innerClassName="flex flex-col gap-2.5 sm:gap-3 md:gap-2">
          {/* Keep strategy and the pairs/settings stack independent to eliminate empty vertical space. */}
          <div className="@container/backtest min-w-0">
          <div className="grid grid-cols-1 @min-[880px]/backtest:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-3 @min-[880px]/backtest:gap-3 items-start min-w-0">
          {/* STEP 1: CHOOSE STRATEGY */}
          <section className="flex flex-col gap-2 md:gap-1.5 min-w-0" aria-labelledby="bt-step-strategy">
            <div className="flex flex-col gap-1.5 min-w-0">
              <h3 id="bt-step-strategy" className="text-xs sm:text-sm font-semibold text-text">
                1. Choose Strategy
              </h3>

              {/* Responsive 3-Way Source Switcher (fits 360px mobile without ever overflowing) */}
              <div className="grid grid-cols-3 items-stretch gap-1 p-1 bg-background/60 border border-border/60 rounded-xl w-full min-w-0">
                <button
                  type="button"
                  onClick={() => setStrategyType('active')}
                  className={cn(
                    'relative min-h-[44px] sm:min-h-[28px] px-1.5 sm:px-2 py-1 rounded-lg text-xs font-semibold transition-colors duration-200 whitespace-normal break-words min-w-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center justify-center',
                    strategyType === 'active' ? 'text-on-accent' : 'text-dim hover:text-text'
                  )}
                >
                  {strategyType === 'active' && (
                    <MotionSegmentedPill layoutId="backtest-source-pill" className="rounded-lg bg-accent" />
                  )}
                  <span className="relative z-10 min-w-0">Active</span>
                </button>

                <button
                  type="button"
                  onClick={() => setStrategyType('preset')}
                  className={cn(
                    'relative min-h-[44px] sm:min-h-[28px] px-1.5 sm:px-2 py-1 rounded-lg text-xs font-semibold transition-colors duration-200 whitespace-normal break-words min-w-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center justify-center gap-1',
                    strategyType === 'preset' ? 'text-on-accent' : 'text-dim hover:text-text'
                  )}
                >
                  {strategyType === 'preset' && (
                    <MotionSegmentedPill layoutId="backtest-source-pill" className="rounded-lg bg-accent" />
                  )}
                  <span className="relative z-10 min-w-0">
                    <span className="break-words">
                      Presets{presets.length > 0 ? ` (${presets.length})` : ''}
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setStrategyType('variant')}
                  disabled={variantsCount === 0}
                  className={cn(
                    'relative min-h-[44px] sm:min-h-[28px] px-1.5 sm:px-2 py-1 rounded-lg text-xs font-semibold transition-colors duration-200 whitespace-normal break-words min-w-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center justify-center gap-1',
                    strategyType === 'variant' ? 'text-on-accent' : 'text-dim hover:text-text',
                    variantsCount === 0 && 'opacity-40 cursor-not-allowed'
                  )}
                >
                  {strategyType === 'variant' && (
                    <MotionSegmentedPill layoutId="backtest-source-pill" className="rounded-lg bg-accent" />
                  )}
                  <span className="relative z-10 min-w-0">
                    <span className="break-words">
                      Variants{variantsCount > 0 ? ` (${variantsCount})` : ''}
                    </span>
                  </span>
                </button>
              </div>
            </div>

            {/* Preset Picker with Recency Filter, Group Mode & Live Search */}
            {strategyType === 'preset' && (
              <div className="flex flex-col gap-1.5 min-w-0">
                {loadingPresets ? (
                  <SkeletonBlock className="h-[38px] w-full rounded-xl" />
                ) : presets.length === 0 ? (
                  <div className="text-xs text-dim py-2 px-3 rounded-xl bg-background/40 border border-border/50">
                    No saved presets found yet. Save a preset from Strategy Config to test it here.
                  </div>
                ) : (
                  <>
                    {/* Two distinct rows avoid overlapping controls in a narrow desktop column. */}
                    <div className="flex flex-col gap-1.5 min-w-0">
                      <div
                        className="grid grid-cols-4 items-stretch gap-0.5 p-0.5 rounded-lg bg-background/60 border border-border/50 w-full min-w-0"
                        role="group"
                        aria-label="Filter backtest presets"
                      >
                        {[
                          { id: 'all', label: 'All', count: organizedPresets.counts.all },
                          { id: 'added', label: 'Added', count: organizedPresets.counts.added },
                          { id: 'recent', label: 'Recent', count: organizedPresets.counts.recent },
                          { id: 'active', label: 'Active', count: organizedPresets.counts.active },
                        ].map((tab) => {
                          const isCurrent = presetFilter === tab.id
                          const isEmpty = tab.id !== 'all' && organizedPresets.counts[tab.id] === 0
                          return (
                            <button
                              key={tab.id}
                              type="button"
                              data-testid={`bt-preset-filter-${tab.id}`}
                              disabled={isEmpty}
                              onClick={() => setPresetFilter(tab.id)}
                              className={cn(
                                'px-1 py-0.5 min-h-[32px] sm:min-h-[28px] rounded-md text-[11px] font-semibold transition-colors cursor-pointer flex flex-wrap items-center justify-center gap-x-1 min-w-0',
                                isCurrent
                                  ? 'bg-accent/15 text-accent'
                                  : tab.id === 'added' && !isEmpty
                                    ? 'text-accent/85 hover:text-accent'
                                    : 'text-dim hover:text-text',
                                isEmpty && 'opacity-40 cursor-not-allowed'
                              )}
                            >
                              <span>{tab.label}</span>
                              <span className="text-[10px] font-mono tabular-nums opacity-80">({tab.count})</span>
                            </button>
                          )
                        })}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                        {/* Single vs Multi-Preset Batch Mode Switch */}
                        <div
                          className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-background/60 border border-border/50"
                          role="group"
                          aria-label="Preset backtest selection mode"
                        >
                          <button
                            type="button"
                            data-testid="bt-preset-mode-single"
                            onClick={() => setPresetSelectionMode('single')}
                            className={cn(
                              'px-2.5 sm:px-2 py-0.5 min-h-[28px] sm:min-h-[24px] rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer',
                              presetSelectionMode === 'single' ? 'bg-accent text-on-accent' : 'text-dim hover:text-text'
                            )}
                          >
                            Single
                          </button>
                          <button
                            type="button"
                            data-testid="bt-preset-mode-batch"
                            onClick={() => {
                              setPresetSelectionMode('batch')
                              setBatchPresetNames((prev) => {
                                if (prev.length > 0) return prev
                                return selectedPresetName ? [selectedPresetName] : []
                              })
                            }}
                            className={cn(
                              'px-2.5 sm:px-2 py-0.5 min-h-[28px] sm:min-h-[24px] rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer',
                              presetSelectionMode === 'batch' ? 'bg-accent text-on-accent' : 'text-dim hover:text-text'
                            )}
                          >
                            Batch{batchPresetNames.length > 0 ? ` (${batchPresetNames.length})` : ''}
                          </button>
                        </div>

                        <div className="inline-flex items-center gap-1 min-w-0">
                          <Clock size={11} className="text-dim" />
                          <span className="text-[10.5px] font-medium text-dim">Group</span>
                          <BrandedSelect
                            id="bt-preset-group-by"
                            data-testid="bt-preset-group-by"
                            aria-label="Group presets by"
                            size="xs"
                            align="end"
                            value={presetGroupBy}
                            onChange={(e) => setPresetGroupBy(e.target.value)}
                            className="w-auto min-w-[92px] min-h-[28px] sm:min-h-[26px] bg-background/70 text-[11px]"
                          >
                            <option value="recency">Recency</option>
                            <option value="timeframe">Timeframe</option>
                            <option value="mode">Mode</option>
                          </BrandedSelect>
                        </div>
                      </div>
                    </div>

                    {presetSelectionMode === 'single' ? (
                      <>
                        {/* Mobile-optimized full-height bottom-sheet recency timeline picker */}
                        <BacktestMobilePresetSheet
                          options={organizedPresets.options}
                          counts={organizedPresets.counts}
                          filter={presetFilter}
                          onFilterChange={setPresetFilter}
                          groupBy={presetGroupBy}
                          onGroupByChange={setPresetGroupBy}
                          value={selectedPresetName}
                          onSelect={handleSelectPreset}
                          emptyMessage={
                            presetFilter === 'all'
                              ? 'No presets available'
                              : presetFilter === 'added'
                                ? 'No recently added presets (last 7 days)'
                                : `No ${presetFilter} presets found`
                          }
                        />
                        {/* Desktop searchable grouped dropdown */}
                        <div className="hidden sm:block">
                          <BrandedSelect
                            id="bt-preset-select"
                            wrapLabel
                            data-testid="bt-preset-select"
                            aria-label="Saved Preset"
                            size="md"
                            searchable
                            searchPlaceholder="Search presets by name, TF, or signal…"
                            emptyMessage={
                              presetFilter === 'all'
                                ? 'No presets available'
                                : presetFilter === 'added'
                                  ? 'No recently added presets (last 7 days)'
                                  : `No ${presetFilter} presets found`
                            }
                            value={selectedPresetName}
                            onChange={(e) => handleSelectPreset(e.target.value)}
                            options={organizedPresets.options}
                            className="min-h-[38px]"
                          />
                        </div>
                      </>
                    ) : (
                      <div
                        data-testid="bt-batch-preset-picker"
                        className="rounded-xl bg-background/45 border border-border/60 overflow-hidden flex flex-col min-w-0"
                      >
                        {/* Search + Quick Selection Controls */}
                        <div className="px-2.5 py-2 border-b border-border/50 flex flex-wrap items-center gap-1.5 justify-between">
                          <div className="relative flex-1 basis-40 min-w-0">
                            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dim pointer-events-none" />
                            <input
                              type="text"
                              value={batchPresetSearch}
                              onChange={(e) => setBatchPresetSearch(e.target.value)}
                              placeholder="Filter presets to queue…"
                              aria-label="Filter presets for batch backtest"
                              className="w-full min-h-[32px] sm:min-h-[28px] pl-7 pr-2.5 py-1 text-xs bg-surface border border-border/70 rounded-lg text-text placeholder:text-dim focus:border-accent focus:outline-none"
                            />
                          </div>
                          <div className="flex items-center justify-between sm:justify-end gap-1.5 text-[11px] shrink-0">
                            <span className="font-mono tabular-nums text-dim whitespace-nowrap">
                              {batchPresetNames.length}/{MAX_BATCH_PRESETS}
                            </span>
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={handleSelectVisibleBatchPresets}
                                disabled={batchVisibleOptions.length === 0 || batchPresetNames.length >= MAX_BATCH_PRESETS}
                                className="px-2 py-1 sm:py-0.5 rounded-md border border-border/70 bg-surface text-dim hover:text-text hover:border-border-hover font-semibold cursor-pointer whitespace-nowrap disabled:opacity-40"
                              >
                                Select visible
                              </button>
                              <button
                                type="button"
                                onClick={handleClearBatchPresets}
                                disabled={batchPresetNames.length === 0}
                                className="px-2 py-1 sm:py-0.5 rounded-md border border-border/70 bg-surface text-dim hover:text-text hover:border-border-hover font-semibold cursor-pointer whitespace-nowrap disabled:opacity-40"
                              >
                                Clear
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Grouped Recency Timeline Checklist */}
                        <div className="max-h-[260px] sm:max-h-[220px] overflow-y-auto overscroll-contain p-2 space-y-2.5">
                          {batchVisibleOptions.length === 0 ? (
                            <div className="px-3 py-4 text-xs text-dim text-center">
                              No presets match the current filter.
                            </div>
                          ) : (
                            batchVisibleGroups.map((group) => (
                              <div key={group.groupLabel} className="space-y-1">
                                <div className="flex items-center gap-1.5 px-1">
                                  <Clock size={10} className="text-dim shrink-0" />
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-dim">
                                    {group.groupLabel}
                                  </span>
                                </div>
                                <div className="relative pl-4 space-y-1">
                                  <span
                                    aria-hidden="true"
                                    className="absolute left-[5px] top-2.5 bottom-2.5 w-px bg-border/75"
                                  />
                                  {group.items.map((opt) => {
                                    const checked = batchPresetNames.includes(opt.value)
                                    return (
                                      <label
                                        key={`${group.groupLabel}-${opt.value}`}
                                        className={cn(
                                          'relative px-2.5 py-2 sm:py-1.5 rounded-lg border flex items-start gap-2.5 cursor-pointer transition-colors min-w-0',
                                          checked
                                            ? 'bg-accent/10 border-accent/40'
                                            : 'bg-surface/40 border-border/45 hover:bg-surface-elevated/45'
                                        )}
                                      >
                                        <span
                                          aria-hidden="true"
                                          className={cn(
                                            'absolute -left-[14px] top-3 w-2 h-2 rounded-full ring-2 ring-background',
                                            getTimelineDotClass(opt.timelineKind)
                                          )}
                                        />
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={() => toggleBatchPreset(opt.value)}
                                          className="w-4 h-4 sm:w-3.5 sm:h-3.5 mt-0.5 rounded accent-accent shrink-0 cursor-pointer"
                                        />
                                        <div className="min-w-0 flex-1">
                                          <div className="strategy-name text-xs font-semibold text-text leading-snug break-words">
                                            {opt.label}
                                          </div>
                                          {opt.recencyNote && (
                                            <div
                                              className={cn(
                                                'text-[10.5px] font-mono tabular-nums font-medium mt-0.5 leading-tight',
                                                getTimelineTextClass(opt.timelineKind)
                                              )}
                                            >
                                              {opt.recencyNote}
                                            </div>
                                          )}
                                          {(opt.meta || opt.description) && (
                                            <div className="text-[10px] text-dim font-mono leading-snug mt-0.5">
                                              {opt.meta || opt.description}
                                            </div>
                                          )}
                                        </div>
                                      </label>
                                    )
                                  })}
                                </div>
                              </div>
                            ))
                          )}
                        </div>

                        {/* Cache-Efficiency Footer */}
                        <div className="px-2.5 py-1.5 border-t border-border/50 bg-surface/60 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-[11px]">
                          <label className="inline-flex items-center gap-1.5 text-dim cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={batchUsePresetIntervals}
                              onChange={(e) => setBatchUsePresetIntervals(e.target.checked)}
                              className="w-3.5 h-3.5 rounded accent-accent cursor-pointer"
                            />
                            <span>Use each preset’s own interval</span>
                          </label>
                          <span className="font-mono tabular-nums text-dim truncate">
                            {batchPlan.queue.length === 0
                              ? 'Sequential queue · shared kline cache'
                              : `${batchPlan.estimatedFetchGroups} fetch${batchPlan.estimatedFetchGroups === 1 ? '' : 'es'} · ${batchPlan.estimatedCachedRuns} cached run${batchPlan.estimatedCachedRuns === 1 ? '' : 's'}`}
                          </span>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {strategyType === 'variant' && (
              <div className="min-w-0">
                <BrandedSelect
                  id="bt-variant-select"
                  wrapLabel
                  aria-label="Strategy Variant"
                  size="md"
                  value={selectedVariantIndex}
                  onChange={(e) => setSelectedVariantIndex(Number(e.target.value))}
                  className="min-h-[38px]"
                >
                  {(config?.strategy_variants || []).map((v, idx) => (
                    <option key={idx} value={idx}>
                      Variant #{idx + 1}: {v.strategy_label || `Variant ${idx + 1}`}
                    </option>
                  ))}
                </BrandedSelect>
              </div>
            )}

            {/* Compact Strategy Rules Snapshot (hidden in Batch mode to keep vertical height compact) */}
            {!isBatchMode && (
            <div className="rounded-xl bg-background/45 border border-border/55 px-2.5 py-2 flex flex-col gap-1.5 min-w-0">
              <div className="flex items-center justify-between gap-2 min-w-0 flex-wrap">
                <div className="flex flex-col md:flex-row md:flex-wrap md:items-baseline gap-x-2 gap-y-0.5 min-w-0 w-full">
                  <span className="text-xs font-semibold text-text whitespace-normal [overflow-wrap:anywhere] strategy-name">{strategyTitle}</span>
                  <span className="text-[11px] text-dim">{strategySourceTag}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] min-w-0">
                  <span className="text-dim tabular-nums">{targetStrategyConfig.risk_pct_per_trade ?? 1.0}% · {scanInterval}</span>
                  <span className="font-semibold text-accent whitespace-nowrap">
                    {formatSideLabel(targetStrategyConfig.entry_side)}
                  </span>
                  <button
                    type="button"
                    data-testid="bt-copy-snapshot-btn"
                    onClick={handleCopyStrategySnapshot}
                    title="Copy strategy rules & importable JSON snapshot to share for analysis"
                    className="font-sans px-2 py-0.5 min-h-[22px] rounded-md border border-border/70 bg-surface hover:border-accent/50 hover:text-accent text-[10.5px] font-semibold text-dim inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                  >
                    {copiedTarget === 'snapshot' ? <Check size={11} className="text-green" /> : <Copy size={11} />}
                    <span>{copiedTarget === 'snapshot' ? 'Copied' : 'Copy Snapshot'}</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] border-t border-border/35 pt-1 min-w-0">
                <div className="flex items-baseline gap-1.5 min-w-0">
                  <span className="text-dim shrink-0">SL:</span>
                  <span className="font-mono font-semibold text-text tabular-nums whitespace-normal [overflow-wrap:anywhere]" title={stopLossDesc.fullText}>
                    {stopLossDesc.fullText}
                  </span>
                </div>
                <div className="flex items-baseline gap-1.5 min-w-0">
                  <span className="text-dim shrink-0">TP:</span>
                  <span className="font-mono font-semibold text-text tabular-nums whitespace-normal [overflow-wrap:anywhere]" title={takeProfitDesc.fullText}>
                    {takeProfitDesc.fullText}
                  </span>
                </div>
              </div>

              {signalItems.length > 0 && (
                <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[11px] border-t border-border/35 pt-1 min-w-0">
                  <span className="text-dim shrink-0">
                    Signals ({targetStrategyConfig.signal_logic === 'any' ? 'Any' : 'All'}):
                  </span>
                  {signalItems.map((item, idx) => (
                    <React.Fragment key={item.key}>
                      {idx > 0 && <span aria-hidden="true" className="text-dim/50">·</span>}
                      <span className="inline-flex items-baseline gap-1 whitespace-nowrap font-medium text-text">
                        <span>{item.label}</span>
                        <span className="font-mono text-[10px] text-dim">{item.tf}</span>
                      </span>
                    </React.Fragment>
                  ))}
                </div>
              )}
            </div>
            )}
          </section>

          <div className="flex flex-col gap-3 md:gap-2 min-w-0 @min-[880px]/backtest:border-l @min-[880px]/backtest:border-border/50 @min-[880px]/backtest:pl-3">
          {/* STEP 2: SELECT PAIRS TO TEST (Dense Chip Strip + Collapsible Overflow) */}
          <section className="flex flex-col gap-2 md:gap-1.5 pt-2.5 border-t border-border/50 @min-[880px]/backtest:pt-0 @min-[880px]/backtest:border-t-0 min-w-0" aria-labelledby="bt-step-symbols">
            <div className="flex items-center justify-between gap-2 flex-wrap min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h3 id="bt-step-symbols" className="text-xs sm:text-sm font-semibold text-text">
                  2. Select Pairs to Test
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-accent font-semibold">
                  {selectedSymbols.length} selected
                </span>
              </div>

              <div className="flex items-center gap-1 flex-wrap shrink-0">
                {!symbolsMatchStrategy && (
                  <button
                    type="button"
                    onClick={() => setSelectedSymbols(strategyDefaultSymbols)}
                    className="min-h-[28px] px-2 py-0.5 rounded-lg border border-border/70 bg-background/50 text-[11px] font-medium text-dim hover:text-text hover:border-border transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw size={11} />
                    <span>Strategy Pairs</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleAddBulkSymbols(TOP_DEFAULT_SYMBOLS)}
                  className="min-h-[28px] px-2 py-0.5 rounded-lg border border-border/70 bg-background/50 text-[11px] font-medium text-dim hover:text-text hover:border-border transition-colors cursor-pointer whitespace-nowrap"
                >
                  + Top 5
                </button>
                {selectedSymbols.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedSymbols([])}
                    className="min-h-[28px] px-2 py-0.5 rounded-lg border border-border/70 bg-background/50 text-[11px] font-medium text-dim hover:text-red hover:border-red/40 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {/* Dense Wrapping Selected Symbols Strip (prevents 30-row mobile scroll walls) */}
            {selectedSymbols.length === 0 ? (
              <div className="px-3 py-2 rounded-xl border border-dashed border-amber/40 bg-amber/5 text-xs text-text">
                No pairs selected. Use the catalog or strategy picker below to add pairs.
              </div>
            ) : (
              <div className={cn("flex flex-wrap items-center gap-1.5 min-w-0", showAllPairs && "md:max-h-36 md:overflow-y-auto md:overscroll-contain md:content-start")} data-testid="bt-selected-pairs-strip">
                {visibleSelectedSymbols.map((sym) => {
                  const meta = symbolMetaMap.get(sym)
                  const pct = meta?.pct
                  const isPos = (pct || 0) >= 0
                  const priceStr = formatPriceCompact(meta?.price)
                  const htfInfo = formatHtfCrossCompact(meta?.htf_ema_cross || meta?.htf_ema_cross_perf)
                  const tooltipParts = [sym]
                  if (meta?.assetClass === 'tradfi') tooltipParts.push('TradFi')
                  if (priceStr) tooltipParts.push(priceStr)
                  if (pct !== undefined && meta?.price > 0) tooltipParts.push(`${isPos ? '+' : ''}${Number(pct).toFixed(1)}%`)
                  if (htfInfo) tooltipParts.push(`${htfInfo.stateLabel} ${htfInfo.dirShort} · ${htfInfo.score}/100`)

                  return (
                    <div
                      key={sym}
                      title={tooltipParts.join(' · ')}
                      className="h-[28px] inline-flex items-center gap-1.5 pl-2 pr-1 rounded-lg border border-border/70 bg-background/60 text-[11px] font-mono text-text max-w-full"
                    >
                      <span className="font-semibold text-text">{sym.replace(/USDT$/, '')}</span>
                      {meta?.assetClass === 'tradfi' && (
                        <span className="text-[9.5px] font-sans font-semibold text-amber">TF</span>
                      )}
                      {pct !== undefined && meta?.price > 0 && (
                        <span className={cn('text-[10px] tabular-nums', isPos ? 'text-green' : 'text-red')}>
                          {isPos ? '+' : ''}{Number(pct).toFixed(1)}%
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveSymbol(sym)}
                        aria-label={`Remove ${sym} from backtest`}
                        className="p-0.5 rounded text-dim hover:text-red transition-colors cursor-pointer shrink-0"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  )
                })}

                {hiddenPairCount > 0 && (
                  <button
                    type="button"
                    data-testid="bt-pairs-expand-toggle"
                    onClick={() => setShowAllPairs(true)}
                    className="h-[28px] px-2.5 rounded-lg border border-accent/35 bg-accent/10 text-accent hover:bg-accent/15 text-[11px] font-mono font-semibold cursor-pointer transition-colors"
                  >
                    +{hiddenPairCount} more
                  </button>
                )}

                {showAllPairs && selectedSymbols.length > COMPACT_PAIR_LIMIT && (
                  <button
                    type="button"
                    data-testid="bt-pairs-expand-toggle"
                    onClick={() => setShowAllPairs(false)}
                    className="h-[28px] px-2.5 rounded-lg border border-border/70 bg-surface text-dim hover:text-text text-[11px] font-semibold cursor-pointer transition-colors"
                  >
                    Show less
                  </button>
                )}
              </div>
            )}

            {/* Unified Binance Futures Catalog & Strategy Copy Picker */}
            <SymbolCatalogPicker
              selectedSymbols={selectedSymbols}
              onAddSymbol={handleAddSymbol}
              onAddBulkSymbols={handleAddBulkSymbols}
              onRemoveSymbol={handleRemoveSymbol}
              currentStrategyLabel={null}
              compact
              defaultExpanded={selectedSymbols.length === 0}
              inputRef={symbolSearchRef}
            />
          </section>

          {/* STEP 3: SIMULATION SETTINGS (Unified Single-Row Desktop Grid + Inline Scanner Switch) */}
          <section className="@container/settings flex flex-col gap-2 md:gap-1.5 pt-2.5 md:pt-2 border-t border-border/50 min-w-0" aria-labelledby="bt-step-settings">
            <div className="flex items-center justify-between gap-2 flex-wrap min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h3 id="bt-step-settings" className="text-xs sm:text-sm font-semibold text-text">
                  3. Simulation Settings
                </h3>
                {resolvedPresetDefaults.hasPresetBacktestConfig && (
                  <span className="text-[10.5px] font-mono text-accent truncate">
                    · Preset defaults loaded
                  </span>
                )}
              </div>

              {strategyType === 'preset' && selectedPresetName && (
                <div className="flex items-center gap-1.5 shrink-0">
                  {resolvedPresetDefaults.hasPresetBacktestConfig && !presetBacktestConfigMatches && (
                    <button
                      type="button"
                      onClick={() => applyBacktestDefaultsFromConfig(targetStrategyConfig)}
                      className="min-h-[24px] px-2 rounded-lg border border-border/70 bg-background/50 hover:border-border-hover text-[11px] font-medium text-dim hover:text-text inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                    >
                      <RotateCcw size={11} />
                      <span>Reset</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="bt-save-preset-bt-config"
                    disabled={savingPresetBtConfig || presetBacktestConfigMatches}
                    onClick={handleSaveBacktestConfigToPreset}
                    title="Save current period, capital, interval, pairs, and scanner gate directly into this preset so it auto-loads next time"
                    className={cn(
                      'min-h-[24px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap transition-colors',
                      presetBacktestConfigMatches
                        ? 'border-green/35 bg-green/10 text-green cursor-default'
                        : 'border-accent/40 bg-accent/10 text-accent hover:bg-accent/15 cursor-pointer disabled:opacity-50'
                    )}
                  >
                    {presetBacktestConfigMatches ? <Check size={11} /> : <Save size={11} />}
                    <span>
                      {savingPresetBtConfig
                        ? 'Saving…'
                        : presetBacktestConfigMatches
                          ? 'Saved to Preset'
                          : 'Save to Preset'}
                    </span>
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 @min-[560px]/settings:grid-cols-12 gap-2 sm:gap-2.5 items-end min-w-0">
              <div className="flex flex-col gap-1 @min-[560px]/settings:col-span-3 min-w-0">
                <label htmlFor="bt-duration" className="text-[11px] font-medium text-dim truncate">
                  Period
                </label>
                <BrandedSelect
                  id="bt-duration"
                  size="sm"
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                  className="min-h-[34px] font-mono px-2 sm:px-2.5"
                >
                  {periodOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </BrandedSelect>
              </div>

              <div className="flex flex-col gap-1 @min-[560px]/settings:col-span-3 min-w-0">
                <label htmlFor="bt-balance" className="text-[11px] font-medium text-dim truncate">
                  Capital ($)
                </label>
                <input
                  id="bt-balance"
                  type="number"
                  value={startingBalance}
                  onChange={(e) => setStartingBalance(Number(e.target.value))}
                  className="w-full min-h-[34px] bg-surface/95 border border-border/85 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] rounded-lg px-2 sm:px-2.5 py-1 text-xs font-mono font-semibold text-text tabular-nums hover:border-border-hover focus:border-accent focus:outline-none"
                  min={10}
                  max={10000000}
                />
              </div>

              <div className="flex flex-col gap-1 @min-[560px]/settings:col-span-2 min-w-0">
                <label htmlFor="bt-interval" className="text-[11px] font-medium text-dim truncate">
                  Interval
                </label>
                <BrandedSelect
                  id="bt-interval"
                  size="sm"
                  align="end"
                  value={scanInterval}
                  onChange={(e) => {
                    const next = e.target.value
                    setScanInterval(next)
                    if ((next === '1d' || next === '3d' || next === '1w') && days < 180) {
                      setDays(365)
                    }
                  }}
                  className="min-h-[34px] font-mono px-2 sm:px-2.5"
                >
                  <option value="1m">1m</option>
                  <option value="3m">3m</option>
                  <option value="5m">5m</option>
                  <option value="15m">15m</option>
                  <option value="30m">30m</option>
                  <option value="1h">1h</option>
                  <option value="2h">2h</option>
                  <option value="4h">4h</option>
                  <option value="6h">6h</option>
                  <option value="8h">8h</option>
                  <option value="12h">12h</option>
                  <option value="1d">1d</option>
                  <option value="3d">3d</option>
                  <option value="1w">1w</option>
                </BrandedSelect>
              </div>

              {/* Inline Scanner Gate Switch (sits on same row on desktop, full-width compact bar on mobile) */}
              <div className="col-span-3 @min-[560px]/settings:col-span-4 flex items-center justify-between gap-2 rounded-lg bg-background/45 border border-border/50 px-2.5 min-h-[34px] py-1 min-w-0">
                <div className="flex items-center flex-wrap gap-x-1.5 gap-y-0 min-w-0">
                  <span className="text-xs font-semibold text-text whitespace-nowrap">Scanner Gate</span>
                  <Tooltip content="When enabled, simulates the live momentum scanner gate before checking entry signals. Disable to replay the selected symbols as static targets in cost-aware mode, or test signals directly in legacy mode.">
                    <span className="text-dim hover:text-text cursor-help inline-flex shrink-0">
                      <Info size={12} />
                    </span>
                  </Tooltip>
                  <span className="text-[11px] text-dim font-mono whitespace-nowrap">
                    · {useGlobalScanner
                      ? `${targetStrategyConfig.scan_pct_threshold ?? 2.0}%/${targetStrategyConfig.scan_lookback || 3}c`
                      : 'Direct'}
                  </span>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={useGlobalScanner}
                  aria-label="Toggle Momentum Scanner Pre-Filter"
                  onClick={() => setUseGlobalScanner((v) => !v)}
                  className={cn(
                    'inline-flex h-[20px] w-9 shrink-0 items-center rounded-full border transition-all duration-200 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                    useGlobalScanner
                      ? 'bg-accent border-accent/90 shadow-inner'
                      : 'bg-surface-elevated border-border-hover/75 hover:border-accent/50'
                  )}
                >
                  <span className={cn(
                    'block h-3.5 w-3.5 rounded-full bg-on-accent shadow-sm transition-transform duration-200 ease-[var(--ease-out-expo)]',
                    useGlobalScanner ? 'translate-x-[18px]' : 'translate-x-[2px]'
                  )} />
                </button>
              </div>
            </div>
            <div className="rounded-lg border border-border/50 bg-background/45 p-2 flex flex-col gap-2 md:gap-1 min-w-0">
              <label className="flex items-center justify-between gap-2 text-xs font-semibold text-text">
                <span>Cost-aware live replay</span>
                <input type="checkbox" checked={liveParity} onChange={(e) => setLiveParity(e.target.checked)}
                  disabled={isExecuting} className="accent-accent w-4 h-4 shrink-0" />
              </label>
              {liveParity ? (
                <>
                  <div className="grid grid-cols-3 gap-2 min-w-0">
                    <label className="text-[11px] text-dim min-w-0">
                      Fee/side (%)
                      <input type="number" min="0" max="1" step="0.01" value={feePctPerSide}
                        onChange={(e) => setFeePctPerSide(Math.max(0, Math.min(1, Number(e.target.value))))}
                        disabled={isExecuting} className="w-full rounded border border-border bg-surface text-text px-2 py-1 mt-1" />
                    </label>
                    <label className="text-[11px] text-dim min-w-0">
                      Slip/side (%)
                      <input type="number" min="0" max="5" step="0.01" value={slippagePctPerSide}
                        onChange={(e) => setSlippagePctPerSide(Math.max(0, Math.min(5, Number(e.target.value))))}
                        disabled={isExecuting} className="w-full rounded border border-border bg-surface text-text px-2 py-1 mt-1" />
                    </label>
                    <label className="text-[11px] text-dim min-w-0">
                      Replay step
                      <BrandedSelect size="sm" value={replayInterval} onChange={(e) => setReplayInterval(e.target.value)}
                        disabled={isExecuting} className="w-full rounded border border-border bg-surface text-text px-1 py-1 mt-1">
                        <option value="auto">Auto</option><option value="1h">1h</option>
                        <option value="15m">15m</option><option value="5m">5m</option><option value="1m">1m</option>
                      </BrandedSelect>
                    </label>
                  </div>
                  <p className="text-[11px] leading-snug text-dim">Actual funding, modeled fills, live-style direction, knife and re-entry rules. Fixed symbol cohort, not tick-by-tick. Auto: 5m for small/short tests, at least hourly for longer tests. Scanner Gate off uses static pairs.</p>
                </>
              ) : (
                <p className="text-[11px] leading-snug text-amber">Legacy signal-only replay. No funding or slippage. Use only to reproduce older results.</p>
              )}
            </div>
          </section>
          </div>
          </div>
          </div>

          {/* Compact Primary Action Footer */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2.5 border-t border-border/50 min-w-0">
            <div className="text-[11px] text-dim leading-snug min-w-0 whitespace-normal [overflow-wrap:anywhere]">
              {selectedSymbols.length === 0 ? (
                <span className="text-amber">Add at least one pair in Step 2 to run a backtest.</span>
              ) : isBatchMode ? (
                batchPlan.queue.length > 0 ? (
                  <span>
                    <strong className="text-text font-semibold">Batch ({batchPlan.queue.length} presets)</strong> ·{' '}
                    <span className="font-mono tabular-nums text-text">{selectedSymbols.length}p</span> ·{' '}
                    <span className="font-mono tabular-nums text-text">{formatDurationLabel(days)}</span> ·{' '}
                    <span className="font-mono text-text">
                      {batchUsePresetIntervals ? `${batchPlan.uniqueIntervals.length} TF${batchPlan.uniqueIntervals.length === 1 ? '' : 's'}` : `${scanInterval} shared`}
                    </span>{' '}
                    · <span className="font-mono tabular-nums text-text">{fmtUSD(Number(startingBalance) || 10000)}</span>
                  </span>
                ) : (
                  <span className="text-amber">Select at least one preset in Step 1 to run a batch backtest.</span>
                )
              ) : (
                <span>
                  <strong className="text-text font-semibold">{strategyTitle}</strong> ·{' '}
                  <span className="font-mono tabular-nums text-text">{selectedSymbols.length}p</span> ·{' '}
                  <span className="font-mono tabular-nums text-text">{formatDurationLabel(days)}</span> ·{' '}
                  <span className="font-mono text-text">{scanInterval}</span> ·{' '}
                  <span className="font-mono tabular-nums text-text">{fmtUSD(Number(startingBalance) || 10000)}</span>
                </span>
              )}
            </div>

            <button
              type="button"
              data-testid="bt-run-primary-btn"
              onClick={handlePrimaryRunAction}
              disabled={isExecuting || selectedSymbols.length === 0 || (isBatchMode && batchPlan.queue.length === 0)}
              className={cn(
                'w-full sm:w-auto min-h-[44px] sm:min-h-[34px] px-5 rounded-xl text-xs font-bold tracking-wide transition-[background-color,transform,opacity] duration-200 flex items-center justify-center gap-2 cursor-pointer shrink-0 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                isExecuting
                  ? 'bg-accent/50 text-on-accent cursor-wait'
                  : (selectedSymbols.length === 0 || (isBatchMode && batchPlan.queue.length === 0))
                    ? 'bg-accent/35 text-on-accent/70 cursor-not-allowed'
                    : 'bg-accent text-on-accent hover:bg-accent-light active:scale-[0.98]'
              )}
            >
              {isExecuting ? (
                <>
                  <RefreshCw size={14} className="animate-spin" />
                  {batchState?.running
                    ? `Running Batch (${(batchState.currentIndex ?? 0) + 1}/${batchState.rows.length})...`
                    : 'Running Simulation...'}
                </>
              ) : (
                <>
                  <Play size={14} fill="currentColor" />
                  {isBatchMode ? `Run Batch (${batchPlan.queue.length})` : 'Run Backtest'}
                </>
              )}
            </button>
          </div>
        </SmoothCollapse>
      </div>
      {resultFromHistory && currentRunRecord && !isExecuting && (
        <div className="rounded-xl border border-border bg-surface p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex-1 min-w-0">
            <div className="text-xs font-semibold text-text [overflow-wrap:anywhere]">Reviewing: {currentRunRecord.strategyLabel}</div>
            <p className="text-xs text-dim">Reuse its period, pairs, interval, capital and scanner gate without changing the selected strategy or live session.</p>
          </div>
          <button type="button" data-testid="bt-reuse-saved-inputs" onClick={() => {
            handleLoadSavedRun(currentRunRecord, { keepPane: true })
            setSetupCollapsed(false)
          }} className="min-h-9 rounded-lg border border-border px-3 text-xs font-semibold text-text hover:border-accent">Reuse test inputs</button>
        </div>
      )}
      {results && onApplyConfig && !isExecuting && (
        <div className="rounded-xl border border-border bg-surface p-3 flex flex-col gap-2">
          <div className="text-sm font-semibold text-text">Session configuration</div>
          <p className="text-xs leading-relaxed text-dim">Apply the currently selected setup to the trading session. This is separate from viewing a historical result.</p>
          <button type="button" onClick={() => onApplyConfig(targetStrategyConfig)}
            className="min-h-11 rounded-lg border border-border px-3 text-sm font-semibold text-text hover:border-accent">
            Apply selected setup to session
          </button>
        </div>
      )}

      </div>

      {/* Execution Error Banner */}
      {executionErr && (
        <div className="bg-red/10 border border-red/30 rounded-2xl p-3.5 flex items-start gap-2.5 text-red min-w-0">
          <AlertCircle size={16} className="shrink-0 mt-0.5" />
          <span className="text-xs font-semibold leading-relaxed">{executionErr}</span>
        </div>
      )}

      <div className={paneClass('runs')}>
      {/* Saved Backtest History (Memoized, Windowed, Multi-Facet Filterable, up to 100 runs) */}
      <SavedBacktestHistoryPanel
        savedRuns={savedRuns}
        expanded={savedRunsExpanded}
        onToggleExpanded={handleToggleSavedRunsExpanded}
        hasActiveResults={Boolean(results)}
        activeSavedRunId={activeSavedRunId}
        baselineRunId={baselineRun?.id || null}
        referenceRun={currentRunRecord}
        copiedTarget={copiedTarget}
        onLoadRun={handleReviewSavedRun}
        onToggleBaseline={setBaselineRun}
        onDeleteRun={handleDeleteSavedRun}
        onDeleteRuns={handleDeleteSavedRunsByIds}
        onClearAll={handleClearSavedRuns}
        onCopyBundle={handleCopyReviewBundle}
        onDownloadBundle={handleDownloadReviewBundle}
      />

      </div>

      {!isExecuting && ((workspaceTab !== 'setup' && workspaceTab !== 'runs' && !results && !(workspaceTab === 'overview' && batchState)) ||
        (workspaceTab === 'runs' && savedRuns.length === 0)) && (
        <BacktestMobileEmptyState pane={workspaceTab} loading={!historyHydrated}
          savedCount={savedRuns.length} onSelect={switchWorkspace}
          onOpenLatest={() => {
            const latest = savedRuns.reduce((best, run) => !best || Number(run.savedAt || 0) > Number(best.savedAt || 0) ? run : best, null)
            if (latest) handleLoadSavedRun(latest, { preserveSetup: true })
          }} />
      )}

      {/* Results Workspace View */}
      {isExecuting && !batchState?.running ? (
        <div className="flex flex-col gap-5 min-w-0">
          {/* Lightweight Real-Time Streaming Progress Card (GPU-composited scaleX, animated ticker & shimmer) */}
          <div
            role="status"
            aria-live="polite"
            className="bg-surface border border-accent/35 rounded-2xl p-4 sm:p-5 flex flex-col gap-4 min-w-0 overflow-hidden [contain:layout_style]"
          >
              <div className="flex items-start justify-between gap-3 min-w-0">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <RefreshCw size={16} className="text-accent animate-spin shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="overflow-hidden h-[20px] leading-[20px]">
                      <span
                        key={backtestTickerMessage}
                        className="block text-sm font-semibold text-text truncate animate-ticker-in"
                        title={backtestTickerMessage}
                      >
                        {backtestTickerMessage}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-dim mt-0.5 h-[16px] leading-[16px] truncate">
                      {`${formatElapsedDuration(backtestElapsedMs)} elapsed`}
                      {backtestEtaLabel ? ` · ${backtestEtaLabel}` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-sm font-mono font-bold tabular-nums text-accent min-w-[3.6ch] text-right">
                    {backtestDisplayPct}%
                  </span>
                  <button
                    type="button"
                    onClick={handleCancelBacktest}
                    className="min-h-[36px] sm:min-h-[30px] px-2.5 py-1 rounded-lg border border-border/70 bg-background/60 text-xs font-semibold text-dim hover:text-red hover:border-red/40 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>

              {/* Compositor-only Progress Bar (zero layout reflows + smooth active shimmer) */}
              <div className="w-full h-2 rounded-full bg-background/80 border border-border/40 overflow-hidden">
                <div
                  className="h-full w-full bg-gradient-to-r from-accent via-accent to-accent origin-left will-change-transform transition-transform duration-300 ease-out live-progress-shimmer"
                  style={{ transform: `scaleX(${Math.max(0.03, Math.min(1, backtestDisplayPct / 100))})` }}
                />
              </div>

              {/* Compact Live Counters */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
                <div className="rounded-xl bg-background/50 border border-border/40 px-3 py-2 min-w-0">
                  <div className="text-[10px] font-sans text-dim">Pairs</div>
                  <div className="font-semibold text-text truncate mt-0.5">
                    {liveProgress?.symbolsDone ?? 0} / {liveProgress?.symbolsTotal ?? selectedSymbols.length}
                  </div>
                </div>
                <div className="rounded-xl bg-background/50 border border-border/40 px-3 py-2 min-w-0">
                  <div className="text-[10px] font-sans text-dim">Candles Processed</div>
                  <div className="font-semibold text-text truncate mt-0.5">
                    {(liveProgress?.barsProcessed ?? 0).toLocaleString()}
                    {liveProgress?.barsTotal ? ` / ${liveProgress.barsTotal.toLocaleString()}` : ''}
                  </div>
                </div>
                <div className="rounded-xl bg-background/50 border border-border/40 px-3 py-2 min-w-0">
                  <div className="text-[10px] font-sans text-dim">Trades Found</div>
                  <div className="font-semibold text-text truncate mt-0.5">
                    {liveProgress?.tradesClosed ?? 0} closed
                    {liveProgress?.openPositions ? ` · ${liveProgress.openPositions} open` : ''}
                  </div>
                </div>
                <div className="rounded-xl bg-background/50 border border-border/40 px-3 py-2 min-w-0">
                  <div className="text-[10px] font-sans text-dim">Running P&amp;L</div>
                  <div className={cn('font-semibold truncate mt-0.5', pnlClass(liveProgress?.runningPnl || 0))}>
                    {fmtUSD(liveProgress?.runningPnl || 0)}
                  </div>
                </div>
              </div>
          </div>

          <BacktestResultsSkeleton />
        </div>
      ) : !isExecuting && results && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
          className="flex flex-col gap-3 min-w-0 [contain:layout_style]"
        >
          <div className={paneClass('overview')}>
            <BacktestMobileOverview result={results} ledger={ledgerMetrics} onSelect={switchWorkspace} />
          </div>
          <div className={paneClass('analytics')}>
          {results?.diagnostics?.liveParity ? (
            <div className="rounded-xl border border-border bg-surface/80 p-3 text-xs text-dim flex flex-col gap-1">
              <strong className="text-text">Cost-aware replay · {results.diagnostics.stepInterval} execution bars</strong>
              <span>Fee {((results.diagnostics.takerFeeRatePerSide || 0) * 100).toFixed(3)}% / side · Slippage {results.diagnostics.slippageModeledPct}% / side · Funding {fmtUSD(results.diagnostics.totalFundingPnl || 0)}</span>
              {(results.diagnostics.replayLimitations || []).map((note) => <span key={note}>{note}</span>)}
            </div>
          ) : (
            <div className="rounded-xl border border-amber/30 bg-surface p-2 text-xs text-amber">
              Legacy replay · funding and adverse-fill modeling not included. Rerun with cost-aware replay to compare.
            </div>
          )}

          {/* Simulation Integrity Banner (Force-Close Distortion, Exit Traps, Funding Drag, Concentration) */}
          {backtestIntegrity && backtestIntegrity.warnings.length > 0 && (
            <div
              data-testid="bt-integrity-banner"
              className={cn(
                'rounded-2xl border px-3 py-2 flex flex-col gap-1.5 min-w-0',
                backtestIntegrity.hasHighSeverity
                  ? 'border-red/35 bg-red/8'
                  : backtestIntegrity.hasMediumSeverity
                    ? 'border-amber/35 bg-amber/8'
                    : 'border-border bg-surface/80'
              )}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle
                    size={14}
                    className={cn(
                      'shrink-0',
                      backtestIntegrity.hasHighSeverity
                        ? 'text-red'
                        : backtestIntegrity.hasMediumSeverity
                          ? 'text-amber'
                          : 'text-accent'
                    )}
                  />
                  <span className="text-xs font-bold text-text truncate">
                    Simulation Integrity Check ({backtestIntegrity.warnings.length})
                  </span>
                </div>

                {backtestIntegrity.forceClosedTradesCount > 0 && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono tabular-nums shrink-0">
                    <span className="text-dim">
                      Closed-only:{' '}
                      <strong className={cn('font-semibold', pnlClass(backtestIntegrity.closedOnlyPnl))}>
                        {fmtUSD(backtestIntegrity.closedOnlyPnl)}
                      </strong>
                      <span className="text-dim/80"> ({backtestIntegrity.closedOnlyTradesCount}T)</span>
                    </span>
                    <span className="text-dim">
                      Force-closed:{' '}
                      <strong className={cn('font-semibold', pnlClass(backtestIntegrity.forceClosedPnl))}>
                        {fmtUSD(backtestIntegrity.forceClosedPnl)}
                      </strong>
                      <span className="text-dim/80"> ({backtestIntegrity.forceClosedTradesCount}T)</span>
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-1 border-t border-border/35 pt-1.5">
                {backtestIntegrity.warnings.map((w) => (
                  <div key={w.id} className="text-[11.5px] leading-snug min-w-0">
                    <span
                      className={cn(
                        'font-semibold',
                        w.severity === 'high' ? 'text-red' : w.severity === 'medium' ? 'text-amber' : 'text-text'
                      )}
                    >
                      {w.title}:
                    </span>{' '}
                    <span className="text-dim">{w.detail}</span>{' '}
                    <span className="text-text/85">{w.fixHint}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Compact Results Action Bar: Copy for Analysis & Before/After Diff */}
          <div
            data-testid="bt-results-toolbar"
            className="bg-surface border border-border rounded-2xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 min-w-0"
          >
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-xs font-bold text-text strategy-name [overflow-wrap:anywhere]">
                {currentRunRecord?.strategyLabel || strategyTitle}
              </span>
              <span className="text-[11px] font-mono tabular-nums text-dim truncate">
                · {formatDurationLabel(currentRunRecord?.days || days)} · {currentRunRecord?.scanInterval || scanInterval} · {currentRunRecord?.symbols?.length || selectedSymbols.length}p
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              <button
                type="button"
                data-testid="bt-copy-bundle-btn"
                onClick={() => handleCopyReviewBundle(currentRunRecord, 'bundle')}
                title="Copy paste-ready Parity, Integrity & Funnel Review Bundle for this run"
                className="min-h-[44px] md:min-h-[32px] px-2.5 rounded-lg bg-accent/15 border border-accent/40 text-accent hover:bg-accent/20 text-[11px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
              >
                {copiedTarget === 'bundle' ? <Check size={12} className="text-green" /> : <Package size={12} />}
                <span>{copiedTarget === 'bundle' ? 'Bundle Copied' : 'Copy Review Bundle'}</span>
              </button>

              <button
                type="button"
                data-testid="bt-download-bundle-btn"
                onClick={() => handleDownloadReviewBundle(currentRunRecord)}
                title="Download complete JSON bundle with all trades, symbol coverage, and parity diagnostics"
                className="min-h-[44px] md:min-h-[32px] px-2.5 rounded-lg border border-border/70 bg-background/60 text-dim hover:text-text hover:border-border-hover text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
              >
                <Download size={11} />
                <span>JSON</span>
              </button>

              <button
                type="button"
                data-testid="bt-copy-results-btn"
                onClick={handleCopyFullResults}
                title="Copy concise Markdown backtest report + strategy config JSON"
                className="min-h-[44px] md:min-h-[32px] px-2.5 rounded-lg border border-border/70 bg-background/60 text-dim hover:text-text hover:border-border-hover text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
              >
                {copiedTarget === 'results' ? <Check size={12} className="text-green" /> : <Copy size={12} />}
                <span>{copiedTarget === 'results' ? 'Copied Report' : 'Copy Report'}</span>
              </button>

              <button
                type="button"
                data-testid="bt-pin-baseline-btn"
                onClick={handlePinCurrentAsBaseline}
                title="Pin this result as Baseline A so your next backtest run shows an automatic Before → After diff"
                className={cn(
                  'min-h-[44px] md:min-h-[32px] min-w-[116px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap transition-colors',
                  baselineRun?.id && baselineRun.id === activeSavedRunId
                    ? 'border-green/40 bg-green/12 text-green'
                    : 'border-border/70 bg-background/60 text-dim hover:text-text hover:border-border-hover'
                )}
              >
                <Bookmark size={11} />
                <span>{baselineRun?.id && baselineRun.id === activeSavedRunId ? 'Pinned Baseline' : 'Pin Baseline'}</span>
              </button>

              {rankedComparableRuns.length > 0 && (
                <div className="inline-flex items-center gap-1 min-w-0">
                  <GitCompareArrows size={12} className="text-dim shrink-0 hidden sm:inline" />
                  <BrandedSelect
                    id="bt-compare-select"
                    data-testid="bt-compare-select"
                    aria-label="Compare against baseline run sorted by rule match"
                    size="xs"
                    align="end"
                    searchable={true}
                    searchPlaceholder="Search runs or diffs…"
                    options={compareSelectOptions}
                    value={baselineRun?.id && comparableSavedRuns.some((r) => r.id === baselineRun.id) ? baselineRun.id : ''}
                    onChange={(e) => {
                      const id = e.target.value
                      if (!id) {
                        setBaselineRun(null)
                      } else {
                        const found = comparableSavedRuns.find((r) => r.id === id)
                        if (found) setBaselineRun(found)
                      }
                    }}
                    className="w-auto min-w-[140px] max-w-[220px] min-h-[32px] bg-background/70 text-[11px]"
                    contentClassName="min-w-[290px] sm:min-w-[340px]"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Before -> After Results Diff Panel */}
          {activeComparison && (
            <BacktestDiffCard
              comparison={activeComparison}
              onCopyDiff={handleCopyDiffReport}
              onClear={() => setBaselineRun(null)}
              copiedDiff={copiedTarget === 'diff'}
            />
          )}

          {/* Closest Rule Matches Sorted by Similarity with Inline Diffs */}
          {rankedComparableRuns.length > 0 && (
            <BacktestClosestMatchesCard
              rankedRuns={rankedComparableRuns}
              currentRun={currentRunRecord}
              activeBaselineId={baselineRun?.id || null}
              onSelectBaseline={setBaselineRun}
            />
          )}

          {/* Bounded Latest Rejections (max 20 gate/risk rejections, separate 5 signal misses) */}
          <BacktestRejectionsCard diagnostics={results?.diagnostics} />

          {/* Overview holds the decision metrics; keep secondary economics in Analytics. */}
          <BacktestMobileEconomics result={results} avgR={btAvgR} rCount={btRCount} />
          </div>
          <div className={paneClass('overview')}>
          {/* Desktop decision metrics: four-column maximum keeps cards readable. */}
          <div className="hidden md:block md:@container/summary min-w-0">
          <div className="grid grid-cols-2 @min-[700px]/summary:grid-cols-4 auto-rows-fr items-stretch gap-2.5 min-w-0" data-testid="bt-desktop-summary">
            <Tooltip content="Total simulated net profit or loss after fees compared to starting capital.">
              <div className="h-full">
                <StatCard compact
                  label="Net P&L"
                  value={fmtUSD(results.totalPnl)}
                  color={pnlClass(results.totalPnl)}
                  subValue={`${results.pnlPct >= 0 ? '+' : ''}${results.pnlPct}% · Base $${Number(results.startingBalance || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}`}
                />
              </div>
            </Tooltip>
            <Tooltip content="Percentage of simulated trades that closed in profit.">
              <div className="h-full">
                <StatCard compact
                  label="Win Rate"
                  value={`${results.winRate}%`}
                  color={results.winRate >= 50 ? 'text-green' : 'text-amber'}
                  subValue={`${results.wins}W / ${results.losses}L · ${results.totalTrades}T`}
                />
              </div>
            </Tooltip>
            <Tooltip content="Gross profits divided by gross losses. Values above 1.2 indicate positive edge.">
              <div className="h-full">
                <StatCard compact
                  label="Profit Factor"
                  value={`${results.profitFactor} PF`}
                  color={results.profitFactor >= 1.2 ? 'text-green' : 'text-red'}
                  subValue={`W ${fmtUSD(results.avgWin)} · L ${fmtUSD(results.avgLoss)}`}
                />
              </div>
            </Tooltip>
            <Tooltip content="Largest peak-to-trough balance decline experienced during the test period.">
              <div className="h-full">
                <StatCard compact
                  label="Max Drawdown"
                  value={`${fmtUSD(results.maxDrawdown)}`}
                  color="text-red"
                  subValue={`${results.maxDrawdownPct}% peak-to-trough`}
                />
              </div>
            </Tooltip>
            <Tooltip content="Per-trade Sharpe: mean return divided by standard deviation. Sortino uses downside deviation and a zero target; neither is annualized.">
              <div className="h-full">
                <StatCard compact
                  label="Sharpe Ratio"
                  value={`${results.sharpeRatio}`}
                  color={results.sharpeRatio >= 0.5 ? 'text-accent' : 'text-dim'}
                  subValue={ledgerMetrics.sortino === null ? "Per-trade" : `Sortino ${ledgerMetrics.sortino.toFixed(2)} · per-trade`}
                  wrapSubValue
                />
              </div>
            </Tooltip>
            <Tooltip content={btRCount > 0
              ? `Average expected profit or loss per trade. Avg R: ${fmtR(btAvgR, 2)} · Cumulative: ${fmtR(btTotalR, 1)} across ${btRCount} trades.`
              : 'Average expected profit or loss per trade based on win rate and win/loss size.'}
            >
              <div className="h-full">
                <StatCard compact
                  label="Expectancy"
                  value={`${fmtUSD(results.expectancy)}`}
                  color={results.expectancy >= 0 ? 'text-green' : 'text-red'}
                  subValue={btRCount > 0 ? `Avg ${fmtR(btAvgR, 2)} · ${fmtR(btTotalR, 1)}` : 'Avg per trade'}
                />
              </div>
            </Tooltip>
            <Tooltip content="Longest consecutive losing trade streak from the complete simulated trade ledger.">
              <div className="h-full">
                <StatCard compact label="Loss Streak" value={ledgerMetrics.maxLossStreak === null ? '—' : `${ledgerMetrics.maxLossStreak} trade${ledgerMetrics.maxLossStreak === 1 ? '' : 's'}`} subValue="Longest losing streak" wrapSubValue />
              </div>
            </Tooltip>
            <Tooltip
              content={(() => {
                const absFees = Math.abs(Number(results.totalFees) || 0);
                const grossProfit = Number(results.grossProfit) || 0;
                const feeDragNote = grossProfit > 0 && absFees > 0
                  ? ` (${((absFees / grossProfit) * 100).toFixed(1)}% of gross profit)`
                  : '';
                const rawMs = Math.max(0, Math.round(Number(results.executionTimeMs) || 0));
                const formattedRuntime = formatRuntimeDuration(rawMs);
                const runtimeDetail = rawMs >= 1000
                  ? `${formattedRuntime} (${rawMs.toLocaleString()}ms)`
                  : formattedRuntime;
                return `Estimated exchange fees deducted across all trades${feeDragNote}. Simulation runtime: ${runtimeDetail}.`;
              })()}
            >
              <div className="h-full">
                <StatCard compact
                  label="Fees & Speed"
                  value={fmtUSD(-Math.abs(Number(results.totalFees) || 0))}
                  color={Math.abs(Number(results.totalFees) || 0) > 0 ? 'text-text' : 'text-dim'}
                  subValue={`Ran in ${formatRuntimeDuration(results.executionTimeMs)}`}
                />
              </div>
            </Tooltip>
          </div>
          </div>

          </div>
          {/* Equity Curve & Periodic Performance — Side-by-Side on Desktop, separate mobile panes */}

          <div className={cn('contents md:block md:@container/results min-w-0', !['overview','analytics'].includes(workspaceTab) && (desktopAllSections ? 'hidden md:block' : 'hidden'))}>
          <div className={cn('contents', (desktopAllSections || workspaceTab === 'overview') && 'md:grid md:grid-cols-1 @min-[880px]/results:grid-cols-12 gap-3 items-stretch min-w-0')}>
            <div className={paneClass('overview')}>
            <div className="@min-[880px]/results:col-span-7 bg-surface border border-border rounded-2xl p-3 sm:p-4 flex flex-col gap-2.5 min-w-0 overflow-hidden h-full">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
                  <h3 className="text-sm font-semibold text-text">Equity Curve</h3>
                  <span className="text-[11px] text-dim font-mono tabular-nums">
                    {usesMarkToMarket ? 'Mark-to-market · ' : ''}{equityCurveData.length || 0} snapshots · {results.totalTrades} trades
                  </span>
                </div>

              </div>

              <div className="w-full min-w-0">
                <EquityCurve
                  data={equityCurveData}
                  height={220}
                  avgR={btAvgR}
                  totalR={btTotalR}
                  rCount={btRCount}
                  totalTrades={btTotalTrades}
                />
              </div>
            </div>

            </div>
            <div className={workspaceTab === 'overview' ? 'hidden md:contents' : paneClass('analytics')}>
            <div className={cn('min-w-0', (desktopAllSections || workspaceTab === 'overview') && '@min-[880px]/results:col-span-5')}>
              <BacktestPeriodicPerformanceCard
                trades={results.trades}
                equityCurve={equityCurveData}
                startingBalance={results.startingBalance || startingBalance || 10000}
                days={currentRunRecord?.days || days}
                runKey={activeSavedRunId || `${results.totalTrades}-${results.executionTimeMs}`}
              />
            </div>
          </div>

          </div>
          </div>
          <div className={paneClass('analytics')}>
          {/* Synced 3-Panel Adaptive Risk Sizing & Rolling Regime Visualizer (Lazy-Loaded) */}
          {Array.isArray(results.trades) && results.trades.length >= 2 && (
            <React.Suspense fallback={<AdaptiveRiskSkeleton />}>
              <AdaptiveRiskVisualizer
                trades={results.trades}
                startingBalance={results.startingBalance || 10000}
                initialConfig={targetStrategyConfig}
                contextLabel={`Backtest · ${targetStrategyConfig.strategy_label || 'Strategy'}`}
                onApplySizing={onApplyConfig ? (patch) => onApplyConfig({ ...targetStrategyConfig, ...patch }) : null}
              />
            </React.Suspense>
          )}

          </div>
          <div className={paneClass('trades')}>
          {/* Symbol Performance Breakdown */}
          {results.symbolPerformance && results.symbolPerformance.length > 0 && (
            <div className="bg-surface border border-border rounded-2xl p-3 sm:p-4 flex flex-col gap-2.5 min-w-0 overflow-hidden">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
                  <h3 className="text-sm font-semibold text-text">Performance by Pair</h3>
                  <span className="text-[11px] text-dim font-mono tabular-nums">
                    {recommendedPairCount}/{results.symbolPerformance.length} recommended
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <div className="inline-flex items-center gap-1.5 min-w-0">
                    <span className="text-[11px] font-medium text-dim whitespace-nowrap">Pin to</span>
                    <BrandedSelect
                      id="bt-pin-target-select"
                      data-testid="bt-pin-target-select"
                      aria-label="Watchlist pin destination"
                      size="xs"
                      align="end"
                      value={selectedPinTarget?.id || 'base'}
                      disabled={replacingWatchlist}
                      onChange={(e) => {
                        setPinTargetId(e.target.value)
                        setWatchlistReview(null)
                        setLastPinFeedback(null)
                      }}
                      className="w-auto min-w-[140px] max-w-[230px] min-h-[28px] bg-background/70 text-[11px]"
                    >
                      {pinTargets.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label} ({t.symbols.length})
                        </option>
                      ))}
                    </BrandedSelect>
                  </div>

                  <button type="button" data-testid="bt-replace-watchlist-btn"
                    disabled={pinningSymbol !== null || replacingWatchlist}
                    onClick={openWatchlistReview}
                    className="min-h-[36px] px-3 rounded-lg border border-accent/50 text-accent text-xs font-semibold">
                    Replace static list
                  </button>
                  {recommendedUnpinned.length > 0 && (
                    <button
                      type="button"
                      data-testid="bt-pin-all-recommended-btn"
                      disabled={pinningSymbol !== null || replacingWatchlist}
                      onClick={() => handlePinSymbolsToWatchlist(recommendedUnpinned)}
                      title={`Adds ${recommendedUnpinned.length} recommended pair(s) to ${selectedPinTarget?.locationHint || 'Static Watchlist'}`}
                      className="min-h-[30px] sm:min-h-[28px] px-2.5 py-0.5 rounded-lg bg-green/12 border border-green/35 text-green hover:bg-green/20 text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <Plus size={12} />
                      <span>Pin {recommendedUnpinned.length} Recommended</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Clean Single-Line Watchlist Destination Hint & Pin Confirmation */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[11px] text-dim min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Info size={11} className="text-accent shrink-0" />
                  <span className="truncate">
                    Pinned pairs save to <strong className="text-text font-semibold">{selectedPinTarget?.locationHint}</strong> ({activeWatchlistSet.size} pinned)
                  </span>
                </div>
                {lastPinFeedback && (
                  <span className={cn(
                    'font-semibold shrink-0 truncate',
                    lastPinFeedback.action === 'pinned' ? 'text-green' : 'text-dim'
                  )}>
                    {lastPinFeedback.action === 'pinned'
                      ? `✓ Added ${lastPinFeedback.symbols.length === 1 ? lastPinFeedback.symbols[0] : `${lastPinFeedback.symbols.length} pairs`} to ${lastPinFeedback.targetLabel}`
                      : `Removed ${lastPinFeedback.symbols[0]} from ${lastPinFeedback.targetLabel}`}
                  </span>
                )}
              </div>

              {watchlistReview && watchlistReview.result === results && watchlistReview.target.id === selectedPinTarget?.id && (
                <BacktestWatchlistReview key={watchlistReview.target.id} results={results}
                  target={watchlistReview.target} sourceLabel={watchlistReview.sourceLabel}
                  engineMode={watchlistReview.displayMode} busy={replacingWatchlist}
                  blockedReason={
                    ![watchlistReview.target.config?.strategy_label, watchlistReview.target.presetName].filter(Boolean).some(label => label === watchlistReview.sourceLabel || label === watchlistReview.sourceConfigLabel)
                      ? 'Choose the destination that matches this backtest strategy.'
                      : watchlistReview.target.kind !== 'variant' && hasInheritedScope(watchlistReview.target.config)
                        ? 'A variant inherits this base scope. Use a separate preset or variant instead.'
                        : watchlistReview.target.kind !== 'preset' && (!watchlistReview.sessionId || !useTradingStore.getState().sessionActive)
                          ? 'No active session selected. Choose a saved preset instead.' : null
                  }
                  onCancel={() => setWatchlistReview(null)} onApply={replaceWatchlist} />
              )}

              {/* Mobile Compact Pair Cards (capped to 6 by default to save vertical space) */}
              <div className="flex flex-col gap-1.5 sm:hidden">
                {(showAllPerfPairs ? results.symbolPerformance : results.symbolPerformance.slice(0, 6)).map((sym) => {
                  const alreadyPinned = activeWatchlistSet.has(sym.symbol)
                  const isForceCloseSkewed = !sym.isRecommended && sym.forceClosedTrades > 0 && Number.isFinite(Number(sym.closedOnlyPnl)) && Number(sym.closedOnlyPnl) <= 0
                  return (
                    <div
                      key={sym.symbol}
                      className="rounded-xl border border-border/50 bg-background/45 px-3 py-2 flex flex-col gap-1 min-w-0"
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs font-mono font-bold text-text truncate">{sym.symbol}</span>
                          {sym.isRecommended ? (
                            <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-green shrink-0 whitespace-nowrap">
                              <CheckCircle2 size={11} /> Top Pick
                            </span>
                          ) : isForceCloseSkewed ? (
                            <span className="text-[10.5px] font-medium text-amber shrink-0 whitespace-nowrap">Force-close skewed</span>
                          ) : (
                            <span className="text-[10.5px] text-dim shrink-0 whitespace-nowrap">Weak</span>
                          )}
                        </div>
                        <span className={cn('text-xs font-mono font-bold tabular-nums shrink-0', pnlClass(sym.totalPnl))}>
                          {fmtUSD(sym.totalPnl)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-dim min-w-0">
                        <span className="truncate">
                          {sym.totalTrades}T · {sym.winRate}% WR · {sym.profitFactor} PF
                        </span>
                        {alreadyPinned ? (
                          <div className="inline-flex items-center gap-1 font-sans shrink-0 whitespace-nowrap">
                            <span className="text-[10.5px] font-semibold text-green inline-flex items-center gap-0.5">
                              <Check size={10} /> Pinned
                            </span>
                            <button
                              type="button"
                              disabled={pinningSymbol !== null || replacingWatchlist}
                              onClick={() => handleUnpinSymbolFromWatchlist(sym.symbol)}
                              aria-label={`Remove ${sym.symbol} from ${selectedPinTarget?.label || 'watchlist'}`}
                              className="p-0.5 rounded text-dim hover:text-red cursor-pointer disabled:opacity-50"
                            >
                              <X size={11} />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={pinningSymbol !== null || replacingWatchlist}
                            onClick={() => handlePinSymbolsToWatchlist([sym.symbol])}
                            className="font-sans px-2 py-0.5 rounded-md border border-border/70 bg-surface text-text text-[10.5px] font-medium cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                          >
                            {pinningSymbol === sym.symbol ? 'Pinning…' : '+ Pin'}
                          </button>
                        )}
                      </div>
                      {isForceCloseSkewed && (
                        <div className="text-[10.5px] font-mono tabular-nums text-dim">
                          Closed-only:{' '}
                          <span className={cn('font-semibold', pnlClass(sym.closedOnlyPnl))}>
                            {fmtUSD(sym.closedOnlyPnl)}
                          </span>
                        </div>
                      )}
                    </div>
                  )
                })}
                {results.symbolPerformance.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setShowAllPerfPairs((v) => !v)}
                    className="w-full min-h-[34px] rounded-xl border border-border/70 bg-background/50 text-xs font-semibold text-accent hover:bg-accent/10 transition-colors cursor-pointer"
                  >
                    {showAllPerfPairs ? 'Show top 6 pairs' : `Show all ${results.symbolPerformance.length} pairs`}
                  </button>
                )}
              </div>

              {/* Desktop Table (capped to top 8 rows by default to avoid vertical scroll walls) */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-left text-xs font-mono min-w-[520px]">
                  <thead>
                    <tr className="border-b border-border/50 text-dim text-[11px] font-sans font-semibold">
                      <th className="py-1.5 pr-3">Pair</th>
                      <th className="py-1.5 px-3 text-right">Trades</th>
                      <th className="py-1.5 px-3 text-right">Win Rate</th>
                      <th className="py-1.5 px-3 text-right">Total P&L</th>
                      <th className="py-1.5 px-3 text-right">Profit Factor</th>
                      <th className="py-1.5 px-3">Assessment</th>
                      <th className="py-1.5 pl-3 text-right">Watchlist</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/30">
                    {(showAllPerfPairs ? results.symbolPerformance : results.symbolPerformance.slice(0, 8)).map((sym) => {
                      const alreadyPinned = activeWatchlistSet.has(sym.symbol)
                      return (
                        <tr key={sym.symbol} className="hover:bg-background/40 transition-colors">
                          <td className="py-1.5 pr-3 font-bold text-text">{sym.symbol}</td>
                          <td className="py-1.5 px-3 text-right tabular-nums">{sym.totalTrades}</td>
                          <td className="py-1.5 px-3 text-right tabular-nums">{sym.winRate}%</td>
                          <td className={cn('py-1.5 px-3 text-right tabular-nums font-bold', pnlClass(sym.totalPnl))}>
                            {fmtUSD(sym.totalPnl)}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums">{sym.profitFactor}</td>
                          <td className="py-1.5 px-3 font-sans">
                            {sym.isRecommended ? (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-green">
                                <CheckCircle2 size={12} /> Recommended
                              </span>
                            ) : sym.forceClosedTrades > 0 && Number.isFinite(Number(sym.closedOnlyPnl)) && Number(sym.closedOnlyPnl) <= 0 ? (
                              <Tooltip content={`End-of-test force-close masked realized closed-trade P&L of ${fmtUSD(sym.closedOnlyPnl)}.`}>
                                <span className="text-xs font-medium text-amber cursor-help">
                                  Force-close skewed
                                </span>
                              </Tooltip>
                            ) : (
                              <span className="text-xs text-dim">Underperforming</span>
                            )}
                          </td>
                          <td className="py-1.5 pl-3 text-right font-sans">
                            {alreadyPinned ? (
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <span className="text-[11px] text-green font-semibold inline-flex items-center gap-0.5">
                                  <Check size={11} /> Pinned
                                </span>
                                <button
                                  type="button"
                                  disabled={pinningSymbol !== null || replacingWatchlist}
                                  onClick={() => handleUnpinSymbolFromWatchlist(sym.symbol)}
                                  title={`Remove ${sym.symbol} from ${selectedPinTarget?.label || 'watchlist'}`}
                                  className="px-1.5 py-0.5 rounded border border-border/60 text-[10.5px] text-dim hover:text-red hover:border-red/40 cursor-pointer transition-colors disabled:opacity-50"
                                >
                                  Remove
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={pinningSymbol !== null || replacingWatchlist}
                                onClick={() => handlePinSymbolsToWatchlist([sym.symbol])}
                                title={`Pin ${sym.symbol} to ${selectedPinTarget?.locationHint || 'Static Watchlist'}`}
                                className="px-2 py-0.5 rounded-md border border-border/70 bg-background/50 hover:border-accent/45 hover:text-accent text-[11px] font-medium text-text transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                              >
                                {pinningSymbol === sym.symbol ? 'Pinning...' : '+ Pin'}
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                {results.symbolPerformance.length > 8 && (
                  <div className="pt-2 border-t border-border/40 flex items-center justify-between text-[11px]">
                    <span className="text-dim font-mono tabular-nums">
                      Showing {showAllPerfPairs ? results.symbolPerformance.length : 8} of {results.symbolPerformance.length} pairs
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllPerfPairs((v) => !v)}
                      className="text-accent hover:underline font-semibold cursor-pointer"
                    >
                      {showAllPerfPairs ? 'Show top 8 pairs' : `Show all ${results.symbolPerformance.length} pairs`}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Trade Log View & Candlestick Modal */}
          <div className="bg-surface border border-border rounded-2xl p-3 sm:p-4 flex flex-col gap-2.5 min-w-0 overflow-hidden">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 min-w-0">
              <div className="flex items-baseline gap-2 min-w-0">
                <h3 className="text-sm font-semibold text-text">Simulated Trade Log</h3>
                <span className="text-xs font-mono tabular-nums text-dim">
                  {filteredTrades.length} trade{filteredTrades.length === 1 ? '' : 's'}
                </span>
              </div>

              {/* Search & Win / Loss Filter Controls */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
                <div className="relative min-w-0 sm:w-48">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dim pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter pair or exit..."
                    aria-label="Filter simulated trades"
                    className="w-full min-h-[36px] sm:min-h-[32px] bg-background/60 border border-border/60 rounded-lg pl-8 pr-8 py-1 text-xs font-mono text-text placeholder:text-dim/60 focus:border-accent focus-visible:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear trade search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-dim hover:text-text cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-0.5 bg-background/50 border border-border/50 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setTradeFilter('all')}
                    className={cn(
                      'relative min-h-[44px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors duration-200 cursor-pointer whitespace-nowrap flex items-center justify-center',
                      tradeFilter === 'all' ? 'text-white' : 'text-dim hover:text-text'
                    )}
                  >
                    {tradeFilter === 'all' && (
                      <MotionSegmentedPill layoutId="backtest-trade-filter" className="rounded-md bg-accent" />
                    )}
                    <span className="relative z-10">All ({searchMatchedTrades.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTradeFilter('win')}
                    className={cn(
                      'relative min-h-[44px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors duration-200 cursor-pointer whitespace-nowrap flex items-center justify-center',
                      tradeFilter === 'win' ? 'text-white' : 'text-dim hover:text-text'
                    )}
                  >
                    {tradeFilter === 'win' && (
                      <MotionSegmentedPill layoutId="backtest-trade-filter" className="rounded-md bg-green" />
                    )}
                    <span className="relative z-10">Wins ({searchWinCount})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTradeFilter('loss')}
                    className={cn(
                      'relative min-h-[44px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors duration-200 cursor-pointer whitespace-nowrap flex items-center justify-center',
                      tradeFilter === 'loss' ? 'text-white' : 'text-dim hover:text-text'
                    )}
                  >
                    {tradeFilter === 'loss' && (
                      <MotionSegmentedPill layoutId="backtest-trade-filter" className="rounded-md bg-red" />
                    )}
                    <span className="relative z-10">Losses ({searchLossCount})</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Selected Trade Candlestick Chart View Overlay */}
            <SmoothCollapse isOpen={Boolean(selectedTradeForChart)} duration={0.26}>
              {selectedTradeForChart && (
                <div className="bg-background/90 border border-accent/35 rounded-xl p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2 border-b border-border/40 pb-3">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                      <span className="text-sm font-bold font-mono text-text">{selectedTradeForChart.symbol}</span>
                      <span className={cn(
                        'text-xs font-mono font-bold inline-flex items-center gap-0.5',
                        selectedTradeForChart.direction === 'LONG' ? 'text-green' : 'text-red'
                      )}>
                        {selectedTradeForChart.direction === 'LONG' ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
                        {selectedTradeForChart.direction}
                      </span>
                      <span aria-hidden="true" className="text-dim/50">·</span>
                      <span className={cn('text-xs font-mono font-bold tabular-nums', pnlClass(selectedTradeForChart.pnl))}>
                        {fmtUSD(selectedTradeForChart.pnl)} ({selectedTradeForChart.pnl_pct >= 0 ? '+' : ''}{selectedTradeForChart.pnl_pct}%)
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSelectedTradeForChart(null)}
                      aria-label="Close trade chart"
                      className="p-1.5 hover:bg-surface rounded-lg text-dim hover:text-text transition-colors cursor-pointer shrink-0"
                    >
                      <X size={16} />
                    </button>
                  </div>

                  {/* Trade Execution Metadata Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono bg-surface/50 p-3 rounded-xl border border-border/30">
                    <div>
                      <span className="text-[11px] font-sans text-dim block">Entry Time</span>
                      <span className="font-semibold text-text tabular-nums">{fmtDateTime(selectedTradeForChart.entry_ts)}</span>
                    </div>
                    <div>
                      <span className="text-[11px] font-sans text-dim block">Exit Time</span>
                      <span className="font-semibold text-text tabular-nums">{fmtDateTime(selectedTradeForChart.exit_ts)}</span>
                    </div>
                    <div>
                      <span className="text-[11px] font-sans text-dim block">Hold Duration</span>
                      <span className="font-semibold text-accent tabular-nums">{fmtDurationMs(selectedTradeForChart.holding_duration_ms)}</span>
                    </div>
                    <div>
                      <span className="text-[11px] font-sans text-dim block">Exit Reason</span>
                      <span className="font-semibold text-text truncate block">{selectedTradeForChart.exit_reason?.replace(/_/g, ' ') || 'Closed'}</span>
                    </div>
                  </div>

                  {/* Interactive Candlestick Chart Plotting */}
                  <div className="flex flex-col gap-1.5 pt-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-dim px-1">
                      <span className="tabular-nums">
                        Entry {fmtPrice(selectedTradeForChart.entry_price)} · Exit {fmtPrice(selectedTradeForChart.exit_price)}
                      </span>
                      <span className="text-accent font-semibold tabular-nums">
                        R:R Achieved: {selectedTradeForChart.rr > 0 ? `+${selectedTradeForChart.rr}R` : `${selectedTradeForChart.rr}R`}
                      </span>
                    </div>

                    <div className="h-[200px] w-full bg-background border border-border/40 rounded-xl p-2 relative overflow-hidden">
                      <CandlestickChart
                        data={getTradeCandles(selectedTradeForChart)}
                        height={180}
                        entryPrice={selectedTradeForChart.entry_price}
                        slPrice={selectedTradeForChart.initial_sl}
                        isLong={selectedTradeForChart.direction === 'LONG'}
                        decisionMarkers={[
                          {
                            time: selectedTradeForChart.entry_ts,
                            price: selectedTradeForChart.entry_price,
                            type: selectedTradeForChart.direction === 'LONG' ? 'BUY' : 'SELL',
                            label: `Entry ${fmtPrice(selectedTradeForChart.entry_price)}`
                          },
                          {
                            time: selectedTradeForChart.exit_ts,
                            price: selectedTradeForChart.exit_price,
                            type: selectedTradeForChart.pnl >= 0 ? 'TP' : 'SL',
                            label: `Exit ${fmtPrice(selectedTradeForChart.exit_price)}`
                          }
                        ]}
                      />
                    </div>
                  </div>
                </div>
              )}
            </SmoothCollapse>

            {filteredTrades.length === 0 ? (
              <div className="text-center py-8 text-xs text-dim font-medium">
                No trades match the selected filter or search query.
              </div>
            ) : (
              <>
                {/* Mobile Scannable Trade Cards (zero horizontal scrolling, crisp formatted prices) */}
                <div className="flex flex-col gap-1.5 sm:hidden max-h-[460px] overflow-y-auto pr-0.5">
                  {visibleTrades.map((trade) => {
                    const isSelected = selectedTradeForChart?.id === trade.id
                    const holdStr = fmtDurationMs(trade.holding_duration_ms || (trade.exit_ts && trade.entry_ts ? trade.exit_ts - trade.entry_ts : 0))
                    return (
                      <div
                        key={trade.id}
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          if (shouldIgnoreTapClick(e)) {
                            e.preventDefault()
                            e.stopPropagation()
                            return
                          }
                          setSelectedTradeForChart(isSelected ? null : trade)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setSelectedTradeForChart(isSelected ? null : trade)
                          }
                        }}
                        className={cn(
                          'rounded-xl border px-2.5 py-2 flex flex-col gap-1 transition-colors cursor-pointer touch-manipulation min-w-0',
                          isSelected
                            ? 'bg-accent/10 border-accent/45'
                            : 'bg-background/45 border-border/50 sm:active:bg-background/70'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-xs font-mono font-bold text-text truncate">{trade.symbol}</span>
                            <span className={cn(
                              'text-[11px] font-mono font-bold inline-flex items-center gap-0.5 shrink-0',
                              trade.direction === 'LONG' ? 'text-green' : 'text-red'
                            )}>
                              {trade.direction === 'LONG' ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
                              {trade.direction}
                            </span>
                          </div>
                          <div className="flex items-baseline gap-1.5 font-mono tabular-nums shrink-0">
                            <span className={cn('text-xs font-bold', pnlClass(trade.pnl))}>
                              {fmtUSD(trade.pnl)}
                            </span>
                            <span className="text-[11px] font-semibold text-accent">
                              {trade.rr > 0 ? `+${trade.rr}R` : `${trade.rr}R`}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-dim min-w-0">
                          <span className="truncate">
                            {fmtPrice(trade.entry_price)} → {fmtPrice(trade.exit_price)}
                          </span>
                          <span className="shrink-0">{holdStr}</span>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[11px] min-w-0">
                          <span className="font-mono tabular-nums text-dim truncate">
                            {fmtDateTime(trade.exit_ts)}
                          </span>
                          <span className={cn(
                            'font-medium truncate shrink-0 max-w-[140px]',
                            trade.exit_reason?.includes('SL')
                              ? 'text-red'
                              : trade.exit_reason?.includes('TP')
                                ? 'text-green'
                                : 'text-dim'
                          )}>
                            {trade.exit_reason?.replace(/_/g, ' ') || 'Closed'}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Desktop High-Density Table */}
                <div className="hidden sm:block overflow-x-auto max-h-[420px] overflow-y-auto">
                  <table className="w-full text-left text-xs font-mono min-w-[760px]">
                    <thead className="sticky top-0 bg-surface border-b border-border/50 text-dim text-[11px] font-sans font-semibold z-10">
                      <tr>
                        <th className="py-1.5 pr-3">Pair</th>
                        <th className="py-1.5 px-2.5">Side</th>
                        <th className="py-1.5 px-2.5">Entry Time</th>
                        <th className="py-1.5 px-2.5 text-right">Entry</th>
                        <th className="py-1.5 px-2.5">Exit Time</th>
                        <th className="py-1.5 px-2.5 text-right">Exit</th>
                        <th className="py-1.5 px-2.5 text-right">Duration</th>
                        <th className="py-1.5 px-2.5 text-right">P&L ($)</th>
                        <th className="py-1.5 px-2.5 text-right">P&L (%)</th>
                        <th className="py-1.5 px-2.5 text-right">R:R</th>
                        <th className="py-1.5 px-2.5">Exit Reason</th>
                        <th className="py-1.5 pl-2.5 text-center">Chart</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/25">
                      {visibleTrades.map((trade) => {
                        const isSelected = selectedTradeForChart?.id === trade.id
                        return (
                          <tr
                            key={trade.id}
                            className={cn(
                              'hover:bg-background/50 transition-colors cursor-pointer group',
                              isSelected && 'bg-accent/10'
                            )}
                            onClick={(e) => {
                              if (shouldIgnoreTapClick(e)) {
                                e.preventDefault()
                                e.stopPropagation()
                                return
                              }
                              setSelectedTradeForChart(trade)
                            }}
                          >
                            <td className="py-1.5 pr-3 font-bold text-text group-hover:text-accent transition-colors">
                              {trade.symbol}
                            </td>
                            <td className="py-1.5 px-2.5">
                              <span className={cn(
                                'text-[11px] font-bold inline-flex items-center gap-0.5',
                                trade.direction === 'LONG' ? 'text-green' : 'text-red'
                              )}>
                                {trade.direction === 'LONG' ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
                                {trade.direction}
                              </span>
                            </td>
                            <td className="py-1.5 px-2.5 text-dim text-[11px] whitespace-nowrap tabular-nums">
                              {fmtDateTime(trade.entry_ts)}
                            </td>
                            <td className="py-1.5 px-2.5 text-right tabular-nums font-semibold">{fmtPrice(trade.entry_price)}</td>
                            <td className="py-1.5 px-2.5 text-dim text-[11px] whitespace-nowrap tabular-nums">
                              {fmtDateTime(trade.exit_ts)}
                            </td>
                            <td className="py-1.5 px-2.5 text-right tabular-nums font-semibold">{fmtPrice(trade.exit_price)}</td>
                            <td className="py-1.5 px-2.5 text-right text-dim text-[11px] whitespace-nowrap tabular-nums">
                              {fmtDurationMs(trade.holding_duration_ms || (trade.exit_ts && trade.entry_ts ? trade.exit_ts - trade.entry_ts : 0))}
                            </td>
                            <td className={cn('py-1.5 px-2.5 text-right tabular-nums font-bold', pnlClass(trade.pnl))}>
                              {fmtUSD(trade.pnl)}
                            </td>
                            <td className={cn('py-1.5 px-2.5 text-right tabular-nums font-bold', pnlClass(trade.pnl_pct))}>
                              {trade.pnl_pct >= 0 ? '+' : ''}{trade.pnl_pct}%
                            </td>
                            <td className="py-1.5 px-2.5 text-right tabular-nums font-semibold text-accent">
                              {trade.rr > 0 ? `+${trade.rr}R` : `${trade.rr}R`}
                            </td>
                            <td className="py-1.5 px-2.5 text-dim truncate max-w-[150px] font-sans" title={trade.exit_reason}>
                              <span className={cn(
                                'text-[11px] font-medium truncate block',
                                trade.exit_reason?.includes('SL')
                                  ? 'text-red'
                                  : trade.exit_reason?.includes('TP')
                                    ? 'text-green'
                                    : 'text-dim'
                              )}>
                                {trade.exit_reason?.replace(/_/g, ' ') || 'Closed'}
                              </span>
                            </td>
                            <td className="py-1.5 pl-2.5 text-center">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setSelectedTradeForChart(isSelected ? null : trade)
                                }}
                                className={cn(
                                  'p-1 rounded-md border transition-[background-color,border-color,color] duration-200 cursor-pointer inline-flex items-center justify-center',
                                  isSelected ? 'bg-accent text-on-accent border-accent' : 'bg-background border-border/50 text-dim hover:text-accent hover:border-accent/40'
                                )}
                                title="Inspect trade chart"
                                aria-label={`Inspect candlestick chart for ${trade.symbol}`}
                              >
                                <BarChart3 size={12} />
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Windowed Pagination Footer (keeps DOM light on large multi-month backtests) */}
                {filteredTrades.length > visibleTradeCount && (
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/40 text-xs">
                    <span className="text-dim font-mono tabular-nums">
                      Showing {visibleTrades.length} of {filteredTrades.length}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setVisibleTradeCount((c) => c + TRADE_PAGE_SIZE)}
                        className="px-3 py-1.5 rounded-lg border border-border/70 bg-background/60 text-text font-semibold hover:border-accent/45 hover:text-accent transition-colors cursor-pointer"
                      >
                        Show {Math.min(TRADE_PAGE_SIZE, filteredTrades.length - visibleTradeCount)} more
                      </button>
                      <button
                        type="button"
                        onClick={() => setVisibleTradeCount(filteredTrades.length)}
                        className="px-2.5 py-1.5 rounded-lg text-dim hover:text-text font-medium cursor-pointer"
                      >
                        All
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
          </div>
        </motion.div>
      )}
      <div className={isExecuting ? 'contents' : paneClass('overview')}>
      {/* Multi-Preset Batch Leaderboard (live updating during sequential run & interactive afterward) */}
      {batchState && (
        <BacktestBatchLeaderboard
          batchState={batchState}
          activeSavedRunId={activeSavedRunId}
          baselineRunId={baselineRun?.id || null}
          copiedTarget={copiedTarget}
          onInspectRow={handleInspectBatchRow}
          onPinRow={handlePinBatchRow}
          onStopBatch={handleCancelBacktest}
          onCopyTable={handleCopyBatchTable}
          onDismiss={() => setBatchState(null)}
        />
      )}

      </div>
    </div>
  )
}
