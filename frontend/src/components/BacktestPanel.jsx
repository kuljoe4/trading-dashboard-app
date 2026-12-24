import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { SmoothCollapse, MotionSegmentedPill, MOTION_EASE } from './ui/SmoothMotion'
import { fmtUSD, pnlClass } from '../lib/theme'
import { extractTradeR, fmtR } from '../lib/analytics'
import { useTradingStore } from '../store/trading'
import { sessionAPI, presetsAPI } from '../api/client'
import { EquityCurve } from './Analytics'
import { SymbolCatalogPicker } from './SymbolCatalogPicker'
import {
  StatCard, cn, Tooltip, CandlestickChart
} from './ui/primitives'
import { SkeletonBlock, BacktestResultsSkeleton } from './ui/Skeletons'
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from '../utils/strategySummary.js'
import { formatSignalLabel } from '../utils/strategyDiagnostics.js'
import { resolveStrategyConfig } from '../utils/strategyConfig.js'
import { extractHtfEmaCross, formatHtfCrossCompact } from '../utils/htfEmaCross'
import { shouldIgnoreTapClick } from '../utils/tapGuard.js'
import {
  normalizeStreamProgress,
  computeSmoothDisplayPct,
  formatElapsedDuration,
  formatEtaDuration,
  selectAdaptiveTickerMessage,
} from '../utils/streamProgress'
import {
  loadBacktestHistory,
  saveBacktestRun,
  deleteBacktestRun,
  clearBacktestHistory,
} from '../utils/backtestHistory.js'
import { lazyWithRetry } from '../lib/lazy'
import {
  BarChart3, Play, RefreshCw, CheckCircle2, AlertCircle, Search,
  Sliders, Layers, ArrowUpRight, ArrowDownRight, Check, X, RotateCcw, Plus, Info, History, Trash2
} from 'lucide-react'

const AdaptiveRiskVisualizer = lazyWithRetry(() => import('./AdaptiveRiskVisualizer'))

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
  const scannerResults = useTradingStore((state) => state.scannerResults || [])
  const variantScannerResults = useTradingStore((state) => state.variantScannerResults || {})
  const importBulkToWatchlist = useTradingStore((state) => state.importBulkToWatchlist)

  const symbolSearchRef = useRef(null)

  // Strategy Selection State
  const [strategyType, setStrategyType] = useState('active') // 'active' | 'preset' | 'variant'
  const [presets, setPresets] = useState([])
  const [loadingPresets, setLoadingPresets] = useState(false)
  const [selectedPresetName, setSelectedPresetName] = useState('')
  const [selectedVariantIndex, setSelectedVariantIndex] = useState(0)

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

  // Simulation Horizon & Pair Selection Controls
  const [days, setDays] = useState(() => (config?.scan_interval === '1d' ? 180 : 14))
  const [startingBalance, setStartingBalance] = useState(10000)
  const [scanInterval, setScanInterval] = useState(config?.scan_interval || '5m')
  const [selectedSymbols, setSelectedSymbols] = useState(() => resolveStrategySymbols(config))
  const [useGlobalScanner, setUseGlobalScanner] = useState(() => config?.global_scanner_enabled !== false)

  // Execution & Output State + Saved Backtest History
  const [savedRuns, setSavedRuns] = useState(() => loadBacktestHistory())
  const [activeSavedRunId, setActiveSavedRunId] = useState(null)
  const [isExecuting, setIsExecuting] = useState(false)
  const [liveProgress, setLiveProgress] = useState(null)
  const [results, setResults] = useState(null)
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
    }
  }, [])

  // Fetch presets on mount
  useEffect(() => {
    let isMounted = true
    setLoadingPresets(true)
    presetsAPI.list()
      .then((res) => {
        if (!isMounted) return
        const list = Array.isArray(res.data) ? res.data : []
        setPresets(list)
        if (list.length > 0) {
          setSelectedPresetName(list[0].name)
        }
      })
      .catch((err) => {
        console.warn('Failed to load strategy presets for backtest:', err)
      })
      .finally(() => {
        if (isMounted) setLoadingPresets(false)
      })
    return () => { isMounted = false }
  }, [])

  // Resolve currently active target SessionConfig for the backtest
  const targetStrategyConfig = useMemo(() => {
    if (!config) return {}
    if (strategyType === 'preset') {
      const p = presets.find((item) => item.name === selectedPresetName)
      return p?.config || config
    }
    if (strategyType === 'variant') {
      const variants = config.strategy_variants || []
      const v = variants[selectedVariantIndex]
      if (v) {
        return resolveStrategyConfig(config, v)
      }
    }
    return config
  }, [config, strategyType, presets, selectedPresetName, selectedVariantIndex])

  // Sync interval, symbols, scanner gate, and sensible horizon when switching strategy source
  useEffect(() => {
    if (!targetStrategyConfig || Object.keys(targetStrategyConfig).length === 0) return
    const nextInterval = targetStrategyConfig.scan_interval || '5m'
    setScanInterval(nextInterval)
    setSelectedSymbols(resolveStrategySymbols(targetStrategyConfig))
    setUseGlobalScanner(targetStrategyConfig.global_scanner_enabled !== false)
    if (nextInterval === '1d' || nextInterval === '3d' || nextInterval === '1w') {
      setDays((prev) => (prev < 180 ? 365 : prev))
    }
  }, [strategyType, selectedPresetName, selectedVariantIndex, targetStrategyConfig, resolveStrategySymbols])

  // Live metadata lookup for selected pair chips (matches Static Watchlist display)
  const symbolMetaMap = useMemo(() => {
    const map = new Map()
    for (const s of availableSymbols) {
      if (s?.symbol) map.set(s.symbol, s)
    }
    for (const opp of scannerResults) {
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
    Object.values(variantScannerResults || {}).forEach((arr) => {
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
  }, [availableSymbols, scannerResults, variantScannerResults])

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

  // Active static watchlist set (for showing "In Watchlist" vs "+ Pin" in Symbol Breakdown)
  const activeWatchlistSet = useMemo(() => {
    const base = Array.isArray(config?.symbols) ? config.symbols : []
    return new Set(base.map((s) => String(s || '').toUpperCase()))
  }, [config?.symbols])

  const handlePinSymbolsToWatchlist = useCallback(async (symbolsToPin) => {
    if (!Array.isArray(symbolsToPin) || symbolsToPin.length === 0 || typeof importBulkToWatchlist !== 'function') return
    const key = symbolsToPin.length === 1 ? symbolsToPin[0] : '__bulk__'
    setPinningSymbol(key)
    try {
      await importBulkToWatchlist(symbolsToPin, null)
    } finally {
      setPinningSymbol(null)
    }
  }, [importBulkToWatchlist])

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

    setIsExecuting(true)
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
        useGlobalScanner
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
      setSelectedTradeForChart(null)

      const updatedHistory = saveBacktestRun({
        strategyLabel: effectiveConfig?.strategy_label || selectedPresetName || 'Strategy',
        sourceType: strategyType,
        symbols: selectedSymbols,
        days: Number(days) || 14,
        scanInterval,
        startingBalance: Number(startingBalance) || 10000,
        config: effectiveConfig,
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
    strategyType,
    selectedPresetName,
    selectedVariantIndex,
    addAlert,
    scheduleProgressUpdate,
  ])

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

  // Reset pagination window when filter, search, or results change
  useEffect(() => {
    setVisibleTradeCount(TRADE_PAGE_SIZE)
  }, [tradeFilter, searchQuery, results])

  // Single-pass search filter + search-scoped counts so All/Wins/Losses tabs match active query
  const { searchMatchedTrades, searchWinCount, searchLossCount } = useMemo(() => {
    const raw = Array.isArray(results?.trades) ? results.trades : []
    const q = searchQuery.trim().toLowerCase()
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
  }, [results?.trades, searchQuery])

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

  // Compute Backtest Avg R / Cumulative R stats & enrich EquityCurve with cumR for $ vs R comparison
  const { equityCurveData, btAvgR, btTotalR, btRCount } = useMemo(() => {
    const trades = Array.isArray(results?.trades) ? results.trades : []
    const sortedTrades = trades.length > 0
      ? [...trades].sort((a, b) => (Number(a.exit_ts || a.exitTime || 0) - Number(b.exit_ts || b.exitTime || 0)))
      : []

    let totalR = 0
    let rCount = 0
    const tradeRSteps = []
    for (let i = 0; i < sortedTrades.length; i++) {
      const t = sortedTrades[i]
      const rVal = extractTradeR(t)
      if (rVal !== null) {
        totalR += rVal
        rCount += 1
        const ts = Number(t.exit_ts || t.exitTime || t.timestamp || 0)
        tradeRSteps.push({ ts, r: rVal, cumR: totalR })
      }
    }
    const avgR = rCount > 0 ? totalR / rCount : null

    if (!Array.isArray(results?.equityCurve) || results.equityCurve.length === 0) {
      return { equityCurveData: [], btAvgR: avgR, btTotalR: rCount > 0 ? totalR : null, btRCount: rCount }
    }

    const startBal = Number(results.startingBalance) || 0
    let rIdx = 0
    let runningCumR = 0
    const curve = results.equityCurve.map((p) => {
      const ts = Number(p.timestamp || 0)
      let stepR = null
      while (rIdx < tradeRSteps.length && (tradeRSteps[rIdx].ts <= ts || tradeRSteps[rIdx].ts === 0)) {
        runningCumR = tradeRSteps[rIdx].cumR
        stepR = tradeRSteps[rIdx].r
        rIdx += 1
      }
      return rCount > 0
        ? { ts: p.timestamp, pnl: p.balance - startBal, cumR: runningCumR, r: stepR }
        : { ts: p.timestamp, pnl: p.balance - startBal }
    })

    return {
      equityCurveData: curve,
      btAvgR: avgR,
      btTotalR: rCount > 0 ? totalR : null,
      btRCount: rCount,
    }
  }, [results?.equityCurve, results?.startingBalance, results?.trades])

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

  const handleLoadSavedRun = useCallback((run) => {
    if (!run || !run.result) return
    setResults(run.result)
    setActiveSavedRunId(run.id)
    setSelectedTradeForChart(null)
    setTradeFilter('all')
    setSearchQuery('')
    setVisibleTradeCount(TRADE_PAGE_SIZE)
    if (Array.isArray(run.symbols) && run.symbols.length > 0) setSelectedSymbols(run.symbols)
    if (run.days) setDays(run.days)
    if (run.scanInterval) setScanInterval(run.scanInterval)
    if (run.startingBalance) setStartingBalance(run.startingBalance)
  }, [])

  const handleDeleteSavedRun = useCallback((id) => {
    const next = deleteBacktestRun(id)
    setSavedRuns(next)
    if (activeSavedRunId === id) {
      setActiveSavedRunId(null)
    }
  }, [activeSavedRunId])

  const handleClearSavedRuns = useCallback(() => {
    setSavedRuns(clearBacktestHistory())
    setActiveSavedRunId(null)
  }, [])

  return (
    <div className="flex flex-col gap-5 w-full max-w-[1200px] min-w-0 mx-auto">
      {/* Main Setup Card — 3 Clear Sequential Steps */}
      <div className="w-full min-w-0 bg-surface border border-border rounded-2xl p-4 sm:p-5 md:p-6 flex flex-col gap-6 overflow-hidden">
        {/* Card Intro */}
        <div className="flex flex-col gap-1 pb-4 border-b border-border/50">
          <div className="flex items-center gap-2 min-w-0">
            <BarChart3 size={18} className="text-accent shrink-0" />
            <h2 className="text-base sm:text-lg font-bold text-text tracking-tight text-balance">
              Strategy Backtest
            </h2>
          </div>
          <p className="text-xs sm:text-[13px] text-dim leading-relaxed max-w-2xl">
            Replay a strategy on historical Binance Futures candles to check profit, win rate, and drawdown before trading live.
          </p>
        </div>

        {/* STEP 1: CHOOSE STRATEGY */}
        <section className="flex flex-col gap-3.5 min-w-0" aria-labelledby="bt-step-strategy">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0">
            <div className="min-w-0">
              <h3 id="bt-step-strategy" className="text-sm font-semibold text-text">
                1. Choose Strategy
              </h3>
              <p className="text-xs text-dim mt-0.5">
                Test your current strategy, a saved preset, or a configured variant.
              </p>
            </div>

            {/* Responsive 3-Way Source Switcher (fits 360px mobile without ever overflowing) */}
            <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 bg-background/60 border border-border/60 rounded-xl w-full sm:w-auto min-w-0">
              <button
                type="button"
                onClick={() => setStrategyType('active')}
                className={cn(
                  'relative min-h-[38px] sm:min-h-[30px] px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors duration-200 whitespace-nowrap truncate cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center justify-center',
                  strategyType === 'active' ? 'text-white' : 'text-dim hover:text-text'
                )}
              >
                {strategyType === 'active' && (
                  <MotionSegmentedPill layoutId="backtest-source-pill" className="rounded-lg bg-accent" />
                )}
                <span className="relative z-10 truncate">Active</span>
              </button>

              <button
                type="button"
                onClick={() => setStrategyType('preset')}
                className={cn(
                  'relative min-h-[38px] sm:min-h-[30px] px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors duration-200 whitespace-nowrap truncate cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center justify-center gap-1',
                  strategyType === 'preset' ? 'text-white' : 'text-dim hover:text-text'
                )}
              >
                {strategyType === 'preset' && (
                  <MotionSegmentedPill layoutId="backtest-source-pill" className="rounded-lg bg-accent" />
                )}
                <span className="relative z-10 flex items-center gap-1 truncate">
                  <Layers size={12} className="shrink-0 hidden sm:inline" />
                  <span className="truncate">
                    Presets{presets.length > 0 ? ` (${presets.length})` : ''}
                  </span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => setStrategyType('variant')}
                disabled={variantsCount === 0}
                className={cn(
                  'relative min-h-[38px] sm:min-h-[30px] px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors duration-200 whitespace-nowrap truncate cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center justify-center gap-1',
                  strategyType === 'variant' ? 'text-white' : 'text-dim hover:text-text',
                  variantsCount === 0 && 'opacity-40 cursor-not-allowed'
                )}
              >
                {strategyType === 'variant' && (
                  <MotionSegmentedPill layoutId="backtest-source-pill" className="rounded-lg bg-accent" />
                )}
                <span className="relative z-10 flex items-center gap-1 truncate">
                  <Sliders size={12} className="shrink-0 hidden sm:inline" />
                  <span className="truncate">
                    Variants{variantsCount > 0 ? ` (${variantsCount})` : ''}
                  </span>
                </span>
              </button>
            </div>
          </div>

          {/* Preset or Variant Dropdown when selected */}
          {strategyType === 'preset' && (
            <div className="flex flex-col gap-1.5 min-w-0">
              <label htmlFor="bt-preset-select" className="text-xs font-medium text-dim">
                Saved Preset
              </label>
              {loadingPresets ? (
                <SkeletonBlock className="h-[40px] w-full rounded-xl" />
              ) : presets.length === 0 ? (
                <div className="text-xs text-dim py-2.5 px-3 rounded-xl bg-background/40 border border-border/50">
                  No saved presets found yet. Save a preset from Strategy Config to test it here.
                </div>
              ) : (
                <select
                  id="bt-preset-select"
                  value={selectedPresetName}
                  onChange={(e) => setSelectedPresetName(e.target.value)}
                  className="w-full min-h-[40px] bg-background border border-border rounded-xl px-3 py-2 text-xs font-semibold text-text focus:border-accent focus-visible:outline-none"
                >
                  {presets.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}{p.config?.strategy_label && p.config.strategy_label !== p.name ? ` — ${p.config.strategy_label}` : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {strategyType === 'variant' && (
            <div className="flex flex-col gap-1.5 min-w-0">
              <label htmlFor="bt-variant-select" className="text-xs font-medium text-dim">
                Strategy Variant
              </label>
              <select
                id="bt-variant-select"
                value={selectedVariantIndex}
                onChange={(e) => setSelectedVariantIndex(Number(e.target.value))}
                className="w-full min-h-[40px] bg-background border border-border rounded-xl px-3 py-2 text-xs font-semibold text-text focus:border-accent focus-visible:outline-none"
              >
                {(config?.strategy_variants || []).map((v, idx) => (
                  <option key={idx} value={idx}>
                    Variant #{idx + 1}: {v.strategy_label || `Variant ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Clean Structured Strategy Rules Snapshot (no orphan dots, human-readable signals) */}
          <div className="rounded-xl bg-background/50 border border-border/60 p-3.5 sm:p-4 flex flex-col gap-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-border/40 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-sm font-semibold text-text truncate">{strategyTitle}</span>
                <span aria-hidden="true" className="text-dim/50">·</span>
                <span className="text-xs text-dim whitespace-nowrap shrink-0">{strategySourceTag}</span>
              </div>
              <span className="text-xs font-mono font-semibold text-accent whitespace-nowrap shrink-0">
                {formatSideLabel(targetStrategyConfig.entry_side)}
              </span>
            </div>

            <dl className="grid grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-2.5 text-xs min-w-0">
              <div className="min-w-0">
                <dt className="text-[11px] text-dim">Risk per Trade</dt>
                <dd className="font-mono font-semibold text-text tabular-nums mt-0.5">
                  {targetStrategyConfig.risk_pct_per_trade ?? 1.0}%
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[11px] text-dim">Timeframe</dt>
                <dd className="font-mono font-semibold text-text tabular-nums mt-0.5">
                  {scanInterval}
                </dd>
              </div>
              <div className="min-w-0 col-span-2 sm:col-span-1">
                <dt className="text-[11px] text-dim">Stop Loss</dt>
                <dd className="font-mono font-semibold text-text tabular-nums mt-0.5 break-words">
                  {stopLossDesc.fullText}
                </dd>
              </div>
              <div className="min-w-0 col-span-2 sm:col-span-1">
                <dt className="text-[11px] text-dim">Take Profit</dt>
                <dd className="font-mono font-semibold text-text tabular-nums mt-0.5 break-words">
                  {takeProfitDesc.fullText}
                </dd>
              </div>
            </dl>

            {signalItems.length > 0 && (
              <div className="pt-2.5 border-t border-border/40 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-2 text-xs min-w-0">
                <span className="text-[11px] text-dim shrink-0">
                  Entry Signals ({targetStrategyConfig.signal_logic === 'any' ? 'Any matches' : 'All must match'}):
                </span>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-text font-medium min-w-0">
                  {signalItems.map((item, idx) => (
                    <React.Fragment key={item.key}>
                      {idx > 0 && <span aria-hidden="true" className="text-dim/50">·</span>}
                      <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
                        <span>{item.label}</span>
                        <span className="font-mono text-[11px] text-dim">{item.tf}</span>
                      </span>
                    </React.Fragment>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* STEP 2: SELECT PAIRS TO TEST (Exact same selection experience as Static Watchlist) */}
        <section className="flex flex-col gap-3.5 pt-5 border-t border-border/50 min-w-0" aria-labelledby="bt-step-symbols">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 id="bt-step-symbols" className="text-sm font-semibold text-text">
                  2. Select Pairs to Test
                </h3>
                <span className="text-xs font-mono tabular-nums text-accent font-semibold">
                  {selectedSymbols.length} selected
                </span>
              </div>
              <p className="text-xs text-dim mt-0.5">
                Pick Binance Futures pairs from the catalog or import from any strategy, just like Static Watchlist.
              </p>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap shrink-0">
              {!symbolsMatchStrategy && (
                <button
                  type="button"
                  onClick={() => setSelectedSymbols(strategyDefaultSymbols)}
                  className="min-h-[34px] sm:min-h-[28px] px-2.5 py-1 rounded-lg border border-border/70 bg-background/50 text-xs font-medium text-dim hover:text-text hover:border-border transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw size={12} />
                  <span>Use Strategy Pairs</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => handleAddBulkSymbols(TOP_DEFAULT_SYMBOLS)}
                className="min-h-[34px] sm:min-h-[28px] px-2.5 py-1 rounded-lg border border-border/70 bg-background/50 text-xs font-medium text-dim hover:text-text hover:border-border transition-colors cursor-pointer whitespace-nowrap"
              >
                + Top 5
              </button>
              {selectedSymbols.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedSymbols([])}
                  className="min-h-[34px] sm:min-h-[28px] px-2.5 py-1 rounded-lg border border-border/70 bg-background/50 text-xs font-medium text-dim hover:text-red hover:border-red/40 transition-colors cursor-pointer whitespace-nowrap"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Selected Symbols Tray (mirrors Static Watchlist selected pair chips) */}
          {selectedSymbols.length === 0 ? (
            <div className="px-3.5 py-3 rounded-xl border border-dashed border-amber/40 bg-amber/5 flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs text-text">
                No pairs selected. Search below or tap <strong className="font-semibold">Catalog</strong> / <strong className="font-semibold">From Strategy</strong> to add pairs to test.
              </span>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-1.5 min-w-0">
              {selectedSymbols.map((sym) => {
                const meta = symbolMetaMap.get(sym)
                const pct = meta?.pct
                const isPos = (pct || 0) >= 0
                const priceStr = formatPriceCompact(meta?.price)
                const htfInfo = formatHtfCrossCompact(meta?.htf_ema_cross || meta?.htf_ema_cross_perf)
                const scoreTone = !htfInfo
                  ? 'text-dim'
                  : htfInfo.score >= 70
                    ? 'text-green'
                    : htfInfo.score >= 55
                      ? 'text-accent'
                      : 'text-amber'

                return (
                  <div
                    key={sym}
                    className="min-h-[40px] sm:min-h-[32px] flex items-center justify-between sm:justify-start gap-2 pl-2.5 pr-1.5 py-1.5 sm:py-1 rounded-lg border border-border/70 bg-background/60 text-xs font-mono text-text transition-colors min-w-0"
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                      <span className="font-semibold text-text">{sym.replace(/USDT$/, '')}</span>
                      {meta?.assetClass === 'tradfi' && (
                        <span className="text-[10px] text-amber">TradFi</span>
                      )}
                      {priceStr && (
                        <span className="text-[11px] text-dim tabular-nums">{priceStr}</span>
                      )}
                      {pct !== undefined && meta?.price > 0 && (
                        <span className={cn('text-[11px] tabular-nums', isPos ? 'text-green' : 'text-red')}>
                          {isPos ? '+' : ''}{Number(pct).toFixed(1)}%
                        </span>
                      )}
                      {htfInfo && (
                        <span className={cn('text-[10.5px] font-semibold tabular-nums', scoreTone)}>
                          {htfInfo.stateLabel} {htfInfo.dirShort} · {htfInfo.score}/100
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveSymbol(sym)}
                      aria-label={`Remove ${sym} from backtest`}
                      className="p-1 rounded text-dim hover:text-red transition-colors cursor-pointer shrink-0"
                    >
                      <X size={13} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          {/* Unified Binance Futures Catalog & Strategy Copy Picker (identical to Static Watchlist) */}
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

        {/* STEP 3: SIMULATION SETTINGS */}
        <section className="flex flex-col gap-3.5 pt-5 border-t border-border/50 min-w-0" aria-labelledby="bt-step-settings">
          <div className="min-w-0">
            <h3 id="bt-step-settings" className="text-sm font-semibold text-text">
              3. Simulation Settings
            </h3>
            <p className="text-xs text-dim mt-0.5">
              Choose how far back to test, your simulated balance, and candle timeframe.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 min-w-0">
            <div className="flex flex-col gap-1.5 min-w-0">
              <label htmlFor="bt-duration" className="text-xs font-medium text-dim">
                Test Period
              </label>
              <select
                id="bt-duration"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
                className="w-full min-h-[40px] bg-background border border-border rounded-xl px-3 py-2 text-xs font-mono font-semibold text-text focus:border-accent focus-visible:outline-none"
              >
                <option value={1}>1 Day</option>
                <option value={7}>7 Days</option>
                <option value={14}>14 Days</option>
                <option value={30}>30 Days</option>
                <option value={60}>60 Days</option>
                <option value={90}>90 Days</option>
                <option value={180}>180 Days (6 Months)</option>
                <option value={365}>365 Days (1 Year)</option>
                <option value={730}>730 Days (2 Years)</option>
              </select>
            </div>

            <div className="flex flex-col gap-1.5 min-w-0">
              <label htmlFor="bt-balance" className="text-xs font-medium text-dim">
                Starting Capital (USDT)
              </label>
              <input
                id="bt-balance"
                type="number"
                value={startingBalance}
                onChange={(e) => setStartingBalance(Number(e.target.value))}
                className="w-full min-h-[40px] bg-background border border-border rounded-xl px-3 py-2 text-xs font-mono font-semibold text-text tabular-nums focus:border-accent focus-visible:outline-none"
                min={10}
                max={10000000}
              />
            </div>

            <div className="flex flex-col gap-1.5 min-w-0">
              <label htmlFor="bt-interval" className="text-xs font-medium text-dim">
                Candle Interval
              </label>
              <select
                id="bt-interval"
                value={scanInterval}
                onChange={(e) => {
                  const next = e.target.value
                  setScanInterval(next)
                  if ((next === '1d' || next === '3d' || next === '1w') && days < 180) {
                    setDays(365)
                  }
                }}
                className="w-full min-h-[40px] bg-background border border-border rounded-xl px-3 py-2 text-xs font-mono font-semibold text-text focus:border-accent focus-visible:outline-none"
              >
                <option value="1m">1 minute</option>
                <option value="3m">3 minutes</option>
                <option value="5m">5 minutes</option>
                <option value="15m">15 minutes</option>
                <option value="30m">30 minutes</option>
                <option value="1h">1 hour</option>
                <option value="2h">2 hours</option>
                <option value="4h">4 hours</option>
                <option value="6h">6 hours</option>
                <option value="8h">8 hours</option>
                <option value="12h">12 hours</option>
                <option value="1d">1 day</option>
                <option value="3d">3 days</option>
                <option value="1w">1 week</option>
              </select>
            </div>
          </div>

          {/* Scanner Pre-Filter Toggle — always explained clearly on mobile and desktop */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-background/45 border border-border/50 px-3.5 py-3 min-w-0">
            <div className="flex flex-col gap-0.5 min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-text">Momentum Scanner Pre-Filter</span>
                <Tooltip content="When enabled, simulates the live momentum scanner gate before checking entry signals. Disable to test your entry signals directly on every candle.">
                  <span className="text-dim hover:text-text cursor-help inline-flex">
                    <Info size={13} />
                  </span>
                </Tooltip>
              </div>
              <p className="text-[11px] text-dim leading-snug">
                {useGlobalScanner
                  ? `Only checks entries after a ${targetStrategyConfig.scan_pct_threshold ?? 2.0}% move within ${targetStrategyConfig.scan_lookback || 3} candles (matches live scanner).`
                  : 'Direct signal mode — tests your entry signals on every candle with no momentum threshold.'}
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={useGlobalScanner}
              onClick={() => setUseGlobalScanner((v) => !v)}
              className={cn(
                'min-h-[38px] sm:min-h-[32px] px-3 py-1.5 rounded-lg text-xs font-semibold border transition-[background-color,border-color,color] duration-200 cursor-pointer shrink-0 whitespace-nowrap self-start sm:self-center',
                useGlobalScanner
                  ? 'bg-accent/15 border-accent/45 text-accent'
                  : 'bg-surface border-border text-dim hover:text-text'
              )}
            >
              {useGlobalScanner ? 'Scanner Gate: On' : 'Direct Signals Only'}
            </button>
          </div>
        </section>

        {/* Primary Action Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-border/50 min-w-0">
          <div className="text-xs text-dim leading-snug min-w-0">
            {selectedSymbols.length > 0 ? (
              <span>
                Ready to simulate <strong className="text-text font-semibold">{strategyTitle}</strong> on{' '}
                <strong className="text-text font-mono tabular-nums">{selectedSymbols.length}</strong>{' '}
                pair{selectedSymbols.length === 1 ? '' : 's'} ·{' '}
                <span className="font-mono tabular-nums text-text">{formatDurationLabel(days)}</span> ·{' '}
                <span className="font-mono text-text">{scanInterval}</span> ·{' '}
                <span className="font-mono tabular-nums text-text">{fmtUSD(Number(startingBalance) || 10000)}</span>
              </span>
            ) : (
              <span className="text-amber">Add at least one pair in Step 2 to run a backtest.</span>
            )}
          </div>

          <button
            type="button"
            onClick={handleRunBacktest}
            disabled={isExecuting || selectedSymbols.length === 0}
            className={cn(
              'w-full sm:w-auto min-h-[44px] sm:min-h-[40px] px-6 rounded-xl text-xs font-bold tracking-wide transition-[background-color,transform,opacity] duration-200 flex items-center justify-center gap-2 cursor-pointer shrink-0 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
              isExecuting
                ? 'bg-accent/50 text-on-accent cursor-wait'
                : selectedSymbols.length === 0
                  ? 'bg-accent/35 text-on-accent/70 cursor-not-allowed'
                  : 'bg-accent text-on-accent hover:bg-accent-light active:scale-[0.98]'
            )}
          >
            {isExecuting ? (
              <>
                <RefreshCw size={15} className="animate-spin" />
                Running Simulation...
              </>
            ) : (
              <>
                <Play size={15} fill="currentColor" />
                Run Backtest
              </>
            )}
          </button>
        </div>
      </div>

      {/* Execution Error Banner */}
      {executionErr && (
        <div className="bg-red/10 border border-red/30 rounded-2xl p-4 flex items-start gap-3 text-red min-w-0">
          <AlertCircle size={18} className="shrink-0 mt-0.5" />
          <span className="text-xs font-semibold leading-relaxed">{executionErr}</span>
        </div>
      )}

      {/* Saved Backtest History (persisted locally across tab switches & reloads) */}
      {savedRuns.length > 0 && (
        <div className="bg-surface border border-border rounded-2xl p-4 sm:p-5 flex flex-col gap-3 min-w-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <History size={15} className="text-dim shrink-0" />
              <h3 className="text-sm font-semibold text-text truncate">Saved Backtests</h3>
              <span className="text-xs text-dim font-mono tabular-nums">· {savedRuns.length}</span>
            </div>
            <button
              type="button"
              onClick={handleClearSavedRuns}
              className="text-xs font-medium text-dim hover:text-red transition-colors cursor-pointer px-2 py-1 rounded-md hover:bg-surface-elevated/60"
            >
              Clear all
            </button>
          </div>

          <div className="divide-y divide-border/50 max-h-[240px] overflow-y-auto -mx-1 px-1">
            {savedRuns.map((run) => {
              const isSelected = activeSavedRunId === run.id
              const pnl = Number(run.summary?.totalPnl || 0)
              const pnlPct = Number(run.summary?.pnlPct || 0)
              const wr = Number(run.summary?.winRate || 0)
              const count = Number(run.summary?.totalTrades || 0)
              return (
                <div
                  key={run.id}
                  className={cn(
                    'flex items-center justify-between gap-3 py-2.5 px-2.5 rounded-lg transition-colors min-w-0',
                    isSelected ? 'bg-accent/10' : 'hover:bg-surface-elevated/50'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => handleLoadSavedRun(run)}
                    className="flex-1 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4 text-left min-w-0 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-text truncate">
                        {run.strategyLabel}
                      </div>
                      <div className="text-[11px] text-dim font-mono tabular-nums truncate mt-0.5">
                        {formatDurationLabel(run.days)} · {run.scanInterval} · {run.symbols?.length || 0} pairs · {fmtDateTime(run.savedAt)}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-xs">
                      <span className={cn('font-semibold', pnlClass(pnl))}>
                        {fmtUSD(pnl)} ({pnlPct >= 0 ? '+' : ''}{pnlPct}%)
                      </span>
                      <span className="text-[11px] text-dim">
                        {wr}% WR · {count}T
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSavedRun(run.id)}
                    aria-label={`Delete saved backtest ${run.strategyLabel}`}
                    className="p-1.5 rounded-md text-dim hover:text-red hover:bg-red/10 transition-colors shrink-0 cursor-pointer"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Pre-Run Empty State — explains what the user will see after clicking Run Backtest */}
      {!isExecuting && !results && !executionErr && (
        <div className="bg-surface/60 border border-border/60 rounded-2xl p-5 sm:p-6 flex flex-col gap-3 min-w-0">
          <h3 className="text-sm font-semibold text-text">What you’ll see after running</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 text-xs text-dim">
            <div className="space-y-1">
              <div className="font-semibold text-text">Performance Summary</div>
              <p className="leading-relaxed">
                Net profit, win rate, profit factor, max drawdown, and balance curve over your chosen period.
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-text">Best & Worst Pairs</div>
              <p className="leading-relaxed">
                Per-pair breakdown highlighting top performers so you can pin winning pairs to your Static Watchlist.
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-text">Trade-by-Trade Replay</div>
              <p className="leading-relaxed">
                Inspect every simulated trade with entry/exit prices, R:R achieved, and an interactive candlestick chart.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Results Workspace View */}
      {isExecuting ? (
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
      ) : results && (
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: MOTION_EASE.outExpo }}
          className="flex flex-col gap-5 min-w-0 [contain:layout_style]"
        >
          {/* KPI Cards Strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 auto-rows-fr items-stretch gap-3 min-w-0">
            <Tooltip content="Total simulated net profit or loss after fees compared to starting capital.">
              <div className="h-full">
                <StatCard
                  label="Net P&L"
                  value={fmtUSD(results.totalPnl)}
                  color={pnlClass(results.totalPnl)}
                  subValue={`${results.pnlPct >= 0 ? '+' : ''}${results.pnlPct}% · From ${fmtUSD(results.startingBalance)}`}
                />
              </div>
            </Tooltip>
            <Tooltip content="Percentage of simulated trades that closed in profit.">
              <div className="h-full">
                <StatCard
                  label="Win Rate"
                  value={`${results.winRate}%`}
                  color={results.winRate >= 50 ? 'text-green' : 'text-amber'}
                  subValue={`${results.wins}W / ${results.losses}L (${results.totalTrades} trades)`}
                />
              </div>
            </Tooltip>
            <Tooltip content="Gross profits divided by gross losses. Values above 1.2 indicate positive edge.">
              <div className="h-full">
                <StatCard
                  label="Profit Factor"
                  value={`${results.profitFactor} PF`}
                  color={results.profitFactor >= 1.2 ? 'text-green' : 'text-red'}
                  subValue={`W ${fmtUSD(results.avgWin)} · L ${fmtUSD(results.avgLoss)}`}
                />
              </div>
            </Tooltip>
            <Tooltip content="Largest peak-to-trough balance decline experienced during the test period.">
              <div className="h-full">
                <StatCard
                  label="Max Drawdown"
                  value={`${fmtUSD(results.maxDrawdown)}`}
                  color="text-red"
                  subValue={`${results.maxDrawdownPct}% peak-to-trough`}
                />
              </div>
            </Tooltip>
            <Tooltip content="Per-trade risk-adjusted return ratio (mean return / std dev), matching live History analytics.">
              <div className="h-full">
                <StatCard
                  label="Sharpe Ratio"
                  value={`${results.sharpeRatio}`}
                  color={results.sharpeRatio >= 0.5 ? 'text-accent' : 'text-dim'}
                  subValue="Per-trade"
                />
              </div>
            </Tooltip>
            <Tooltip content={btRCount > 0
              ? `Average expected profit or loss per trade. Avg R: ${fmtR(btAvgR, 2)} · Cumulative: ${fmtR(btTotalR, 1)} across ${btRCount} trades.`
              : 'Average expected profit or loss per trade based on win rate and win/loss size.'}
            >
              <div className="h-full">
                <StatCard
                  label="Expectancy"
                  value={`${fmtUSD(results.expectancy)}`}
                  color={results.expectancy >= 0 ? 'text-green' : 'text-red'}
                  subValue={btRCount > 0 ? `Avg ${fmtR(btAvgR, 2)} · ${fmtR(btTotalR, 1)}` : 'Avg per trade'}
                />
              </div>
            </Tooltip>
            <Tooltip content="Simulation runtime and estimated exchange fees deducted across all trades.">
              <div className="h-full col-span-2 md:col-span-2 lg:col-span-1">
                <StatCard
                  label="Fees & Speed"
                  value={`${results.executionTimeMs}ms`}
                  color="text-text"
                  subValue={`Fees: ${fmtUSD(-results.totalFees)}`}
                />
              </div>
            </Tooltip>
          </div>

          {/* Equity Curve & Drawdown Chart */}
          <div className="bg-surface border border-border rounded-2xl p-4 sm:p-5 md:p-6 flex flex-col gap-4 min-w-0 overflow-hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
              <div className="flex flex-col gap-0.5 min-w-0">
                <h3 className="text-sm font-semibold text-text">Equity Curve</h3>
                <span className="text-xs text-dim font-mono tabular-nums">
                  {results.equityCurve?.length || 0} snapshots · {results.totalTrades} simulated trades
                </span>
              </div>

              {onApplyConfig && (
                <button
                  type="button"
                  onClick={() => onApplyConfig(targetStrategyConfig)}
                  className="min-h-[38px] sm:min-h-[32px] px-3.5 py-1.5 bg-accent/15 border border-accent/35 text-accent hover:bg-accent/25 rounded-xl text-xs font-semibold transition-[background-color,border-color,color] duration-200 flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Check size={14} />
                  Apply Strategy to Session
                </button>
              )}
            </div>

            <div className="w-full pt-1 min-w-0">
              <EquityCurve data={equityCurveData} height={220} avgR={btAvgR} totalR={btTotalR} rCount={btRCount} />
            </div>
          </div>

          {/* Synced 3-Panel Adaptive Risk Sizing & Rolling Regime Visualizer (Lazy-Loaded) */}
          {Array.isArray(results.trades) && results.trades.length >= 2 && (
            <React.Suspense fallback={<SkeletonBlock height={340} className="rounded-2xl" />}>
              <AdaptiveRiskVisualizer
                trades={results.trades}
                startingBalance={results.startingBalance || 10000}
                initialConfig={targetStrategyConfig}
                contextLabel={`Backtest · ${targetStrategyConfig.strategy_label || 'Strategy'}`}
                onApplySizing={onApplyConfig ? (patch) => onApplyConfig({ ...targetStrategyConfig, ...patch }) : null}
              />
            </React.Suspense>
          )}

          {/* Symbol Performance Breakdown */}
          {results.symbolPerformance && results.symbolPerformance.length > 0 && (
            <div className="bg-surface border border-border rounded-2xl p-4 sm:p-5 md:p-6 flex flex-col gap-4 min-w-0 overflow-hidden">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-text">Performance by Pair</h3>
                  <p className="text-xs text-dim font-mono tabular-nums mt-0.5">
                    {recommendedPairCount} of {results.symbolPerformance.length} pair{results.symbolPerformance.length === 1 ? '' : 's'} recommended
                  </p>
                </div>

                {recommendedUnpinned.length > 0 && typeof importBulkToWatchlist === 'function' && (
                  <button
                    type="button"
                    disabled={pinningSymbol !== null}
                    onClick={() => handlePinSymbolsToWatchlist(recommendedUnpinned)}
                    className="min-h-[36px] sm:min-h-[30px] px-3 py-1.5 rounded-lg bg-green/12 border border-green/35 text-green hover:bg-green/20 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <Plus size={13} />
                    <span>Pin {recommendedUnpinned.length} Recommended to Watchlist</span>
                  </button>
                )}
              </div>

              {/* Mobile Compact Pair Cards (zero horizontal scrolling) */}
              <div className="flex flex-col gap-2 sm:hidden">
                {results.symbolPerformance.map((sym) => {
                  const alreadyPinned = activeWatchlistSet.has(sym.symbol)
                  return (
                    <div
                      key={sym.symbol}
                      className="rounded-xl border border-border/50 bg-background/45 p-3 flex flex-col gap-2 min-w-0"
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs font-mono font-bold text-text truncate">{sym.symbol}</span>
                          {sym.isRecommended ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-green shrink-0">
                              <CheckCircle2 size={11} /> Top Pick
                            </span>
                          ) : (
                            <span className="text-[11px] text-dim shrink-0">Weak</span>
                          )}
                        </div>
                        <span className={cn('text-xs font-mono font-bold tabular-nums shrink-0', pnlClass(sym.totalPnl))}>
                          {fmtUSD(sym.totalPnl)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-dim">
                        <span>{sym.totalTrades} trades · {sym.winRate}% WR · {sym.profitFactor} PF</span>
                        {alreadyPinned ? (
                          <span className="font-sans text-[11px] text-dim">In Watchlist</span>
                        ) : (
                          <button
                            type="button"
                            disabled={pinningSymbol !== null}
                            onClick={() => handlePinSymbolsToWatchlist([sym.symbol])}
                            className="font-sans px-2 py-0.5 rounded-md border border-border/70 bg-surface text-text text-[11px] font-medium cursor-pointer disabled:opacity-50"
                          >
                            {pinningSymbol === sym.symbol ? 'Pinning…' : '+ Pin'}
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* Desktop Table */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-left text-xs font-mono min-w-[520px]">
                  <thead>
                    <tr className="border-b border-border/50 text-dim text-[11px] font-sans font-semibold">
                      <th className="py-2.5 pr-3">Pair</th>
                      <th className="py-2.5 px-3 text-right">Trades</th>
                      <th className="py-2.5 px-3 text-right">Win Rate</th>
                      <th className="py-2.5 px-3 text-right">Total P&L</th>
                      <th className="py-2.5 px-3 text-right">Profit Factor</th>
                      <th className="py-2.5 px-3">Assessment</th>
                      <th className="py-2.5 pl-3 text-right">Watchlist</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/30">
                    {results.symbolPerformance.map((sym) => {
                      const alreadyPinned = activeWatchlistSet.has(sym.symbol)
                      return (
                        <tr key={sym.symbol} className="hover:bg-background/40 transition-colors">
                          <td className="py-2.5 pr-3 font-bold text-text">{sym.symbol}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{sym.totalTrades}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{sym.winRate}%</td>
                          <td className={cn('py-2.5 px-3 text-right tabular-nums font-bold', pnlClass(sym.totalPnl))}>
                            {fmtUSD(sym.totalPnl)}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{sym.profitFactor}</td>
                          <td className="py-2.5 px-3 font-sans">
                            {sym.isRecommended ? (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-green">
                                <CheckCircle2 size={12} /> Recommended
                              </span>
                            ) : (
                              <span className="text-xs text-dim">Underperforming</span>
                            )}
                          </td>
                          <td className="py-2.5 pl-3 text-right font-sans">
                            {alreadyPinned ? (
                              <span className="text-[11px] text-dim font-medium">In Watchlist</span>
                            ) : (
                              <button
                                type="button"
                                disabled={pinningSymbol !== null}
                                onClick={() => handlePinSymbolsToWatchlist([sym.symbol])}
                                className="px-2 py-1 rounded-md border border-border/70 bg-background/50 hover:border-accent/45 hover:text-accent text-xs font-medium text-text transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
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
              </div>
            </div>
          )}

          {/* Trade Log View & Candlestick Modal */}
          <div className="bg-surface border border-border rounded-2xl p-4 sm:p-5 md:p-6 flex flex-col gap-4 min-w-0 overflow-hidden">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 min-w-0">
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
                      'relative min-h-[34px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors duration-200 cursor-pointer whitespace-nowrap flex items-center justify-center',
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
                      'relative min-h-[34px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors duration-200 cursor-pointer whitespace-nowrap flex items-center justify-center',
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
                      'relative min-h-[34px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors duration-200 cursor-pointer whitespace-nowrap flex items-center justify-center',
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
                <div className="flex flex-col gap-2 sm:hidden max-h-[520px] overflow-y-auto pr-0.5">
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
                          'rounded-xl border p-3 flex flex-col gap-1.5 transition-colors cursor-pointer touch-manipulation min-w-0',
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

                {/* Desktop Full Table */}
                <div className="hidden sm:block overflow-x-auto max-h-[460px] overflow-y-auto">
                  <table className="w-full text-left text-xs font-mono min-w-[760px]">
                    <thead className="sticky top-0 bg-surface border-b border-border/50 text-dim text-[11px] font-sans font-semibold z-10">
                      <tr>
                        <th className="py-2.5 pr-3">Pair</th>
                        <th className="py-2.5 px-3">Side</th>
                        <th className="py-2.5 px-3">Entry Time</th>
                        <th className="py-2.5 px-3 text-right">Entry</th>
                        <th className="py-2.5 px-3">Exit Time</th>
                        <th className="py-2.5 px-3 text-right">Exit</th>
                        <th className="py-2.5 px-3 text-right">Duration</th>
                        <th className="py-2.5 px-3 text-right">P&L ($)</th>
                        <th className="py-2.5 px-3 text-right">P&L (%)</th>
                        <th className="py-2.5 px-3 text-right">R:R</th>
                        <th className="py-2.5 px-3">Exit Reason</th>
                        <th className="py-2.5 pl-3 text-center">Chart</th>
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
                            <td className="py-2.5 pr-3 font-bold text-text group-hover:text-accent transition-colors">
                              {trade.symbol}
                            </td>
                            <td className="py-2.5 px-3">
                              <span className={cn(
                                'text-[11px] font-bold inline-flex items-center gap-0.5',
                                trade.direction === 'LONG' ? 'text-green' : 'text-red'
                              )}>
                                {trade.direction === 'LONG' ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
                                {trade.direction}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-dim text-[11px] whitespace-nowrap tabular-nums">
                              {fmtDateTime(trade.entry_ts)}
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{fmtPrice(trade.entry_price)}</td>
                            <td className="py-2.5 px-3 text-dim text-[11px] whitespace-nowrap tabular-nums">
                              {fmtDateTime(trade.exit_ts)}
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{fmtPrice(trade.exit_price)}</td>
                            <td className="py-2.5 px-3 text-right text-dim text-[11px] whitespace-nowrap tabular-nums">
                              {fmtDurationMs(trade.holding_duration_ms || (trade.exit_ts && trade.entry_ts ? trade.exit_ts - trade.entry_ts : 0))}
                            </td>
                            <td className={cn('py-2.5 px-3 text-right tabular-nums font-bold', pnlClass(trade.pnl))}>
                              {fmtUSD(trade.pnl)}
                            </td>
                            <td className={cn('py-2.5 px-3 text-right tabular-nums font-bold', pnlClass(trade.pnl_pct))}>
                              {trade.pnl_pct >= 0 ? '+' : ''}{trade.pnl_pct}%
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-accent">
                              {trade.rr > 0 ? `+${trade.rr}R` : `${trade.rr}R`}
                            </td>
                            <td className="py-2.5 px-3 text-dim truncate max-w-[150px] font-sans" title={trade.exit_reason}>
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
                            <td className="py-2.5 pl-3 text-center">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setSelectedTradeForChart(isSelected ? null : trade)
                                }}
                                className={cn(
                                  'p-1.5 rounded-lg border transition-[background-color,border-color,color] duration-200 cursor-pointer inline-flex items-center justify-center',
                                  isSelected ? 'bg-accent text-on-accent border-accent' : 'bg-background border-border/50 text-dim hover:text-accent hover:border-accent/40'
                                )}
                                title="Inspect trade chart"
                                aria-label={`Inspect candlestick chart for ${trade.symbol}`}
                              >
                                <BarChart3 size={13} />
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
        </motion.div>
      )}
    </div>
  )
}
