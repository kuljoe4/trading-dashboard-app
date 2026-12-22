import React from 'react'
import { cn, Tooltip, CopyButton, MonitoredBadge } from './ui/primitives'
import { fmtUSD, pnlClass, safeNum } from '../lib/theme'
import { ShieldCheck, RefreshCw, Clock, Lock, Activity, AlertTriangle, Zap } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { formatDuration, calculateProximity } from '../lib/formatters'
import { useNow } from '../hooks/useNow'
import { analyzeTradeDiagnostics } from '../utils/tradeDiagnostics'
import { computeConditionMeter, buildRunwayRTicks } from '../utils/candidateConditions'
import { shouldIgnoreTapClick } from '../utils/tapGuard.js'

import { useTradingStore } from '../store/trading'

export const ActiveTradeCard = React.memo(({ trade, config, onTradeClose, onClick, isResuming, showResumingFeedback, onMouseEnter, compact = false }) => {
  const strategyGateStates = useTradingStore(state => state.strategyGateStates || {})
  const now = useNow()

  const handleCardClick = React.useCallback((e) => {
    if (shouldIgnoreTapClick(e)) {
      e?.preventDefault?.()
      e?.stopPropagation?.()
      return
    }
    onClick?.(e)
  }, [onClick])

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onClick?.()
    }
  }

  const duration = React.useMemo(() => {
    if (!trade.entry_ts) return '---'
    const start = trade.entry_ts_ms !== undefined ? trade.entry_ts_ms : new Date(trade.entry_ts).getTime()
    return formatDuration(now - start)
  }, [trade.entry_ts, trade.entry_ts_ms, now])

  const entry = Number(trade.entry_price || 0)
  const mark = Number(trade.current_price || trade.mark_price || trade.last_price || 0)
  const sl = Number(trade.current_sl ?? trade.sl_price ?? 0)
  const tp = Number(trade.tp_price || 0)
  const isLong = trade.direction === 'LONG'

  // Check exit signal triggers & delays
  let hasCrossedSignal = false
  let hasDelayedSignal = false
  let activeSignalCount = 0
  if (trade.exit_signals_status) {
    for (const [key, sig] of Object.entries(trade.exit_signals_status)) {
      if (!sig) continue
      activeSignalCount++
      if (sig.threshold_is_price && typeof sig.threshold === 'number' && sig.threshold > 0) {
        let signalPnl = isLong ? (sig.threshold - entry) * (trade.qty || 0) : (entry - sig.threshold) * (trade.qty || 0)
        const isDelayActive = typeof sig.remaining_delay === 'number' && sig.remaining_delay > 0
        const currentPnlVal = Number(trade.pnl || 0)
        if (sig.fired && sig.active) {
          hasCrossedSignal = true
        }
        if (isDelayActive && signalPnl <= currentPnlVal) {
          hasDelayedSignal = true
        }
      } else if (sig.fired && sig.active) {
        hasCrossedSignal = true
      }
    }
  }

  // Dynamic R-Multiple Price Runway Calculations
  const initialSl = Number(trade.initial_sl || sl || 0)
  const rawRiskUnit = Math.abs(entry - initialSl)
  const riskUnit = rawRiskUnit > 0 ? rawRiskUnit : (entry > 0 ? entry * 0.01 : 1)

  const getR = (price) => {
    if (!price || !isFinite(price) || !entry) return 0
    return isLong ? (price - entry) / riskUnit : (entry - price) / riskUnit
  }

  const maxRr = Number(trade.max_rr ?? trade.max_rr_achieved ?? trade.rr ?? 0)
  const peakR = Math.max(0, maxRr)
  const slR = getR(sl)
  const markR = getR(mark)
  const tpR = tp > 0 ? getR(tp) : 0

  // Percentages relative to entry
  const markPercent = (entry > 0 && mark > 0)
    ? (isLong ? ((mark - entry) / entry) * 100 : ((entry - mark) / entry) * 100)
    : 0

  // Peak Giveback Metrics
  const givebackR = Math.max(0, peakR - markR)
  const givebackPctOfPeak = peakR > 0.05 ? Math.min(100, Math.max(0, (givebackR / peakR) * 100)) : 0
  const isRetracing = peakR >= 0.25 && givebackR >= 0.15

  // Distance to Danger / Room Metrics
  const roomToSlR = Math.max(0, isLong ? (mark - sl) / riskUnit : (sl - mark) / riskUnit)
  const roomToSlUsdt = Math.max(0, Math.abs(mark - sl) * Number(trade.qty || 0))
  const roomToTpR = tp > 0 ? Math.max(0, isLong ? (tp - mark) / riskUnit : (mark - tp) / riskUnit) : null
  const roomToTpUsdt = tp > 0 ? Math.max(0, Math.abs(tp - mark) * Number(trade.qty || 0)) : null

  // Trade Phase Resolution - Respect engine risk_usdt / Est. P&L Risk Release lock when active
  const isSlAtBreakeven = sl > 0 && (isLong ? sl >= entry - 1e-6 : sl <= entry + 1e-6)
  const isEstPnlLocked = trade.risk_lock_reason === 'EST_PNL_BELOW_THRESHOLD' || (Boolean(config?.release_risk_on_est_pnl_be) && Number(trade.risk_usdt) > 0)
  const isRiskReleased = !isEstPnlLocked && (isSlAtBreakeven || (trade.risk_usdt === 0 && Number(trade.initial_risk_usdt) > 0))
  let tradePhase = 'INITIAL RISK'
  if (isRetracing) {
    tradePhase = 'RETRACING'
  } else if (isRiskReleased) {
    tradePhase = 'RISK PROTECTED'
  } else if (markR > 0) {
    tradePhase = 'IN PROFIT'
  }

  // Runway Scale Constraints
  const targetR = tp > 0 ? Math.max(0.5, tpR, peakR, markR) : Math.max(1.5, peakR, markR)
  const bufferR = Math.max(0.2, targetR * 0.1)
  const rightEdgeR = targetR + bufferR
  const leftEdgeR = Math.min(-1, slR, markR < -1 ? markR : -1)
  const totalRangeR = rightEdgeR - leftEdgeR

  const rawPos = (price) => {
    if (!totalRangeR || totalRangeR <= 0) return 50
    const r = getR(price)
    return ((r - leftEdgeR) / totalRangeR) * 100
  }

  const pos = (price) => Math.max(0, Math.min(100, rawPos(price)))

  const progress = pos(mark)
  const entryMarkPos = pos(entry)
  const slPos = pos(sl)
  const tpPos = tp > 0 ? pos(tp) : null
  const peakPrice = isLong ? (entry + peakR * riskUnit) : (entry - peakR * riskUnit)
  const peakPos = pos(peakPrice)
  const runwayRTicks = React.useMemo(
    () => buildRunwayRTicks(leftEdgeR, rightEdgeR, (rVal) => {
      if (!totalRangeR || totalRangeR <= 0) return 50
      return Math.max(0, Math.min(100, ((rVal - leftEdgeR) / totalRangeR) * 100))
    }),
    [leftEdgeR, rightEdgeR, totalRangeR]
  )

  // Dual Indicator Markers calculation (Fast EMA & Slow EMA distinct runway landmarks)
  const { dualIndicatorMarkers } = React.useMemo(() => {
    if (!trade.exit_signals_status) return { dualIndicatorMarkers: [] }
    const list = []

    const makeMarkerMeta = (priceVal) => {
      const rVal = getR(priceVal)
      const rp = totalRangeR > 0 ? ((rVal - leftEdgeR) / totalRangeR) * 100 : 50
      const offEdge = rp < 0 ? 'left' : rp > 100 ? 'right' : null
      return {
        pos: Math.max(0, Math.min(100, rp)),
        rawPos: rp,
        rValue: rVal,
        offEdge,
      }
    }

    for (const [key, sig] of Object.entries(trade.exit_signals_status)) {
      if (!sig) continue

      const isDualEma = key.includes('dual') || key.includes('cross') ||
        (sig.metric && (sig.metric.toLowerCase().includes('dual') || sig.metric.toLowerCase().includes('cross'))) ||
        sig.is_indicator_pair ||
        (typeof sig.fast_value === 'number') ||
        (typeof sig.slow_value === 'number');

      if (isDualEma) {
        const fastPrice = (typeof sig.fast_value === 'number' && sig.fast_value > 0)
          ? sig.fast_value
          : (typeof sig.value === 'number' && sig.value > 0 ? sig.value : null);

        const slowPrice = (typeof sig.slow_value === 'number' && sig.slow_value > 0)
          ? sig.slow_value
          : (typeof sig.threshold === 'number' && sig.threshold > 0 ? sig.threshold : null);

        if (fastPrice !== null && fastPrice > 0) {
          list.push({
            key: `${key}-fast`,
            label: `${sig.label || 'Dual EMA'} (Fast)`,
            shortLabel: 'FAST EMA',
            price: fastPrice,
            ...makeMarkerMeta(fastPrice),
            fired: sig.fired && sig.active,
            isFast: true,
            colorType: 'fast',
            signal: sig
          });
        }

        if (slowPrice !== null && slowPrice > 0) {
          list.push({
            key: `${key}-slow`,
            label: `${sig.label || 'Dual EMA'} (Slow)`,
            shortLabel: 'SLOW EMA',
            price: slowPrice,
            ...makeMarkerMeta(slowPrice),
            fired: sig.fired && sig.active,
            isSlow: true,
            colorType: 'slow',
            signal: sig
          });
        }
      } else {
        if (sig.threshold_is_price && typeof sig.threshold === 'number' && sig.threshold > 0) {
          list.push({
            key,
            label: sig.label || key,
            shortLabel: 'EXIT',
            price: sig.threshold,
            ...makeMarkerMeta(sig.threshold),
            fired: sig.fired && sig.active,
            colorType: 'standard',
            signal: sig
          });
        }
      }
    }

    return { dualIndicatorMarkers: list }
  }, [trade.exit_signals_status, mark, entry, totalRangeR, leftEdgeR])

  const pnlLabel = Number(trade.pnl || 0) >= 0 ? 'profit' : 'loss'
  const rrValue = markR.toFixed(2)
  const riskLockText = isRiskReleased ? 'RISK PROTECTED (0.00R Initial Risk)' : `Active Risk (${fmtUSD(trade.risk_usdt || trade.initial_risk_usdt || 0)})`
  const ariaText = `${trade.symbol} ${trade.direction}: ${fmtUSD(trade.pnl)} (${rrValue}R ${pnlLabel}). Phase: ${tradePhase}. Risk status: ${riskLockText}. Live mark at ${rrValue}R.`

  const netFee = safeNum(trade.realized_fee) + safeNum(trade.funding_fee)

  const diag = React.useMemo(() => analyzeTradeDiagnostics(trade, config), [trade, config])

  // Rich Exit Estimation from backend (if present) or fallback calculation aligned with Exit Monitoring meter
  const exitEst = trade.exit_estimation

  const { exitSignalProximity, exitToGoPct, exitToGoText, exitDeltaText } = React.useMemo(() => {
    const evalSignalMeter = (key, sig) => {
      const sigEst = exitEst?.signalEstimations?.[key]
      const rawProx = (sigEst && typeof sigEst.proximity === 'number')
        ? Math.round(sigEst.proximity)
        : Math.round(calculateProximity({ ...sig, key }, mark, entry, isLong, true))
      const isIndicatorPair = Boolean(
        sig?.is_indicator_pair ||
        key.includes('dual') ||
        key.includes('_cross') ||
        (sig?.metric && (sig.metric.includes('Dual') || sig.metric.includes('Cross')))
      )
      const effectiveVal = sig?.value !== undefined && sig?.value !== null ? sig.value : mark
      const meter = computeConditionMeter({
        value: effectiveVal,
        threshold: sig?.threshold,
        thresholdIsPrice: Boolean(sig?.threshold_is_price || sig?.thresholdIsPrice),
        unit: sig?.unit || '',
        isLong,
        isExit: true,
        fired: Boolean(sig?.fired),
        active: sig?.active !== false,
        rejected: Boolean(sig?.rejected || sig?.status === 'blocked'),
        insufficientData: Boolean(sig?.insufficientData),
        signalKey: key,
        proximity: rawProx,
        isIndicatorPair,
      })
      const effectiveProx = (sigEst && typeof sigEst.proximity === 'number' && sigEst.proximity > 0)
        ? Math.round(sigEst.proximity)
        : Math.min(100, Math.max(0, Math.round(Number(meter?.dialPct ?? rawProx) || 0)))
      return { prox: effectiveProx, meter }
    }

    const statuses = trade.exit_signals_status
      ? Object.entries(trade.exit_signals_status).filter(([, sig]) => Boolean(sig))
      : []

    let resolvedProx = (exitEst && typeof exitEst.proximity === 'number')
      ? Math.round(exitEst.proximity)
      : 0
    let primaryMeter = null

    if (statuses.length > 0) {
      const exitLogic = (trade.strategy_config?.exit_signal_logic || config?.exit_signal_logic || 'any').toLowerCase()
      const requiredExit = trade.strategy_config?.exit_required_signals || trade.strategy_config?.required_signals || config?.exit_required_signals || []

      if (exitLogic === 'all') {
        let minProx = 100
        for (const [key, sig] of statuses) {
          const { prox, meter } = evalSignalMeter(key, sig)
          if (prox <= minProx) {
            minProx = prox
            primaryMeter = meter
          }
        }
        if (!(exitEst && typeof exitEst.proximity === 'number' && exitEst.proximity > 0)) {
          resolvedProx = Math.round(minProx)
        }
      } else if (exitLogic === 'combo' && statuses.length > 1) {
        let minReq = 100
        let maxOpt = 0
        let hasReq = false
        let hasOpt = false
        let reqMeter = null
        let optMeter = null
        for (let i = 0; i < statuses.length; i++) {
          const [key, sig] = statuses[i]
          const { prox, meter } = evalSignalMeter(key, sig)
          const isReq = requiredExit.length > 0 ? requiredExit.includes(key) : i === 0
          if (isReq) {
            hasReq = true
            if (prox <= minReq) {
              minReq = prox
              reqMeter = meter
            }
          } else {
            hasOpt = true
            if (prox >= maxOpt) {
              maxOpt = prox
              optMeter = meter
            }
          }
        }
        const composite = hasReq && hasOpt ? Math.min(minReq, maxOpt) : (hasReq ? minReq : maxOpt)
        primaryMeter = (hasReq && (!hasOpt || minReq <= maxOpt)) ? reqMeter : optMeter
        if (!(exitEst && typeof exitEst.proximity === 'number' && exitEst.proximity > 0)) {
          resolvedProx = Math.round(composite)
        }
      } else {
        let maxProx = 0
        for (const [key, sig] of statuses) {
          const { prox, meter } = evalSignalMeter(key, sig)
          if (prox >= maxProx || !primaryMeter) {
            maxProx = prox
            primaryMeter = meter
          }
        }
        if (!(exitEst && typeof exitEst.proximity === 'number' && exitEst.proximity > 0)) {
          resolvedProx = Math.round(maxProx)
        }
      }
    }

    const clampedProx = Math.max(0, Math.min(100, Math.round(resolvedProx)))
    const toGoPct = Math.max(0, 100 - clampedProx)
    const toGoText = `${toGoPct}% to go`
    const deltaText = primaryMeter?.deltaText && primaryMeter.deltaText.includes('to go')
      ? primaryMeter.deltaText
      : null

    return {
      exitSignalProximity: clampedProx,
      exitToGoPct: toGoPct,
      exitToGoText: toGoText,
      exitDeltaText: deltaText,
    }
  }, [exitEst, trade.exit_signals_status, trade.strategy_config, config, mark, entry, isLong])

  // Track mark price movement for restrained motion trail
  const prevMarkRef = React.useRef(mark)
  const [trail, setTrail] = React.useState(null)

  // Event highlights
  const prevSlRef = React.useRef(sl)
  const prevMaxRrRef = React.useRef(maxRr)
  const [slHighlight, setSlHighlight] = React.useState(false)
  const [peakHighlight, setPeakHighlight] = React.useState(false)

  React.useEffect(() => {
    if (prevMarkRef.current !== mark && mark > 0 && prevMarkRef.current > 0) {
      const oldPos = pos(prevMarkRef.current)
      const newPos = pos(mark)
      if (Math.abs(oldPos - newPos) > 0.05) {
        setTrail({
          start: Math.min(oldPos, newPos),
          width: Math.abs(oldPos - newPos),
          isUp: mark >= prevMarkRef.current,
          key: Date.now()
        })
      }
    }
    prevMarkRef.current = mark
  }, [mark])

  React.useEffect(() => {
    if (prevSlRef.current !== sl && sl > 0 && prevSlRef.current > 0) {
      setSlHighlight(true)
      const timer = setTimeout(() => setSlHighlight(false), 600)
      prevSlRef.current = sl
      return () => clearTimeout(timer)
    }
    prevSlRef.current = sl
  }, [sl])

  React.useEffect(() => {
    if (prevMaxRrRef.current !== maxRr && maxRr > 0) {
      setPeakHighlight(true)
      const timer = setTimeout(() => setPeakHighlight(false), 600)
      prevMaxRrRef.current = maxRr
      return () => clearTimeout(timer)
    }
    prevMaxRrRef.current = maxRr
  }, [maxRr])

  return (
    <motion.div
      whileHover={{
        borderColor: "rgba(91, 111, 255, 0.35)",
        boxShadow: "0 0 12px rgba(91, 111, 255, 0.1)"
      }}
      transition={{ type: "spring", stiffness: 500, damping: 35 }}
      onClick={handleCardClick}
      onKeyDown={handleKeyDown}
      onMouseEnter={onMouseEnter}
      role="button"
      tabIndex={0}
      data-active-trade-card
      className="bg-surface border border-border/80 rounded-xl p-3 sm:p-3.5 flex flex-col justify-between gap-2 w-full min-h-[168px] h-full shadow-sm cursor-pointer touch-manipulation hover:border-accent/45 transition-all focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none group relative overflow-hidden select-none shrink-0"
      aria-label={ariaText}
    >

      {/* TIER 1: Clean Terminal Header (Symbol, Direction, Meta + Dominant P&L Block) */}
      <div className="flex items-start justify-between gap-3 min-w-0 shrink-0">
        <div className="flex flex-col justify-center min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap leading-tight">
            <span className="text-sm font-bold font-mono tracking-tight text-text leading-none shrink-0">
              {trade.symbol && String(trade.symbol).endsWith('USDT')
                ? <>{String(trade.symbol).slice(0, -4)}<span data-micro="50">USDT</span></>
                : (trade.symbol || '---')}
            </span>
            <CopyButton value={trade.symbol} className="hidden sm:inline-flex opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity scale-90 -ml-0.5" />

            <span className={cn(
              "text-[10.5px] font-bold font-mono tracking-wide uppercase shrink-0 leading-none",
              isLong ? 'text-green' : 'text-red'
            )}>
              {isLong ? <>L<span data-micro="50">ONG</span></> : <>S<span data-micro="50">HORT</span></>}
            </span>

            {trade.is_martingale && (
              <>
                <span className="text-dim/50 text-[10.5px] leading-none shrink-0 hidden sm:inline">·</span>
                <span className="text-[10px] text-purple font-mono font-bold uppercase tracking-wide flex items-center gap-1 shrink-0 leading-none bg-purple/10 border border-purple/25 px-1.5 py-0.5 rounded" title={`Martingale active: Step ${trade.martingale_step || 1}`}>
                  M-GALE ({trade.martingale_multiplier}x)
                </span>
              </>
            )}

            {trade.martingale_threshold_reset && (
              <>
                <span className="text-dim/50 text-[10.5px] leading-none shrink-0 hidden sm:inline">·</span>
                <span className="text-[10px] text-red font-mono font-bold uppercase tracking-wide flex items-center gap-1 shrink-0 leading-none bg-red/10 border border-red/25 px-1.5 py-0.5 rounded" title="Martingale limit reached, sequence reset or capped">
                  <AlertTriangle size={10} className="shrink-0" /> M-CAPPED
                </span>
              </>
            )}

            {trade.is_knife && (
              <>
                <span className="text-dim/50 text-[10.5px] leading-none shrink-0 hidden sm:inline">·</span>
                <span className="text-[10px] text-amber font-mono font-bold uppercase tracking-wide flex items-center gap-1 shrink-0 leading-none bg-amber/10 border border-amber/25 px-1.5 py-0.5 rounded">
                  <Zap size={10} className="shrink-0" /> KNIFE
                </span>
              </>
            )}

            <span data-micro="50" className="text-dim/50 text-[10.5px]">·</span>

            <span data-micro="50" className="text-[10.5px] font-mono text-dim tracking-tight shrink-0 leading-none">
              {trade.strategy_config?.scan_interval || trade.strategy_config?.interval || config?.scan_interval || '5m'}
            </span>

            {/* Risk Phase & Protection Unboxed Indicator */}
            {isRiskReleased ? (
              <span data-micro="50" className="inline-flex items-center gap-1.5">
                <span className="text-dim/50 text-[10.5px]">·</span>
                <Tooltip content={
                  trade.risk_lock_reason === 'EST_PNL_THRESHOLD' || trade.risk_lock_reason === 'EST_PNL_BREAKEVEN'
                    ? `ESTIMATED P&L RISK RELEASE: Floor estimated P&L reached configured release threshold (${trade.risk_lock_reason}). Active risk is $0.00.`
                    : `INITIAL RISK PROTECTED: Stop Loss moved to entry or better (${trade.risk_lock_reason || 'SL_AT_BREAKEVEN'}). Initial risk is 0.00R.`
                }>
                  <span className="text-green text-[10.5px] font-semibold uppercase tracking-wide flex items-center gap-1 cursor-help shrink-0 font-mono leading-none">
                    <Lock data-micro="25" size={11} className="text-green shrink-0" />
                    <span>PROTECTED</span>
                  </span>
                </Tooltip>
              </span>
            ) : trade.initial_sl > 0 && Math.abs((trade.sl_price || sl) - trade.initial_sl) > 0.0000001 ? (
              <span data-micro="50" className="inline-flex items-center gap-1.5">
                <span className="text-dim/50 text-[10.5px]">·</span>
                <Tooltip content={`Stop Loss ratcheted from ${fmtUSD(trade.initial_sl)} to ${fmtUSD(trade.sl_price || sl)}`}>
                  <span className="text-amber text-[10.5px] font-semibold uppercase tracking-wide flex items-center gap-1 cursor-help shrink-0 font-mono leading-none">
                    <ShieldCheck data-micro="25" size={11} className="text-amber shrink-0" />
                    <span>SL MOVED</span>
                  </span>
                </Tooltip>
              </span>
            ) : null}

            {diag.hasError && (
              <>
                <span className="text-dim/50 text-[10.5px]">·</span>
                <Tooltip content={`CRITICAL DISCREPANCY: ${diag.issues.filter(i => i.type === 'error').map(i => i.title).join(', ')}`}>
                  <span className="text-red text-[10.5px] font-bold uppercase tracking-wide flex items-center gap-1 cursor-help shrink-0 font-mono leading-none">
                    <AlertTriangle size={11} className="text-red shrink-0" />
                    <span>ISSUE</span>
                  </span>
                </Tooltip>
              </>
            )}

            {(trade.strategy_config?.time_stop_enabled || trade.time_stop_progress) && (() => {
              const tsp = trade.time_stop_progress;
              const maxCandles = Math.max(1, Number(tsp?.timeStopCandles ?? tsp?.maxCandles ?? tsp?.max_candles ?? trade.strategy_config?.time_stop_candles ?? 12));
              const minMfeR = Number(tsp?.minMfeR ?? tsp?.min_mfe_r ?? trade.strategy_config?.time_stop_min_mfe_r ?? 0.5);
              let elapsedBars = Number(tsp?.elapsedCandles ?? tsp?.elapsedBars ?? tsp?.elapsed_candles);
              if (!Number.isFinite(elapsedBars)) {
                const tfStr = String(trade.strategy_config?.time_stop_interval || trade.strategy_config?.scan_interval || config?.scan_interval || '5m').toLowerCase();
                const tfMap = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '2h': 7200000, '4h': 14400000, '1d': 86400000 };
                const tfMs = tfMap[tfStr] || 300000;
                const entryMs = trade.entry_time ? new Date(trade.entry_time).getTime() : 0;
                elapsedBars = entryMs > 0 ? Math.max(0, Math.floor((Date.now() - entryMs) / tfMs)) : 0;
              }
              const observedMfe = Number.isFinite(Number(tsp?.peakR ?? tsp?.peak_r)) ? Number(tsp?.peakR ?? tsp?.peak_r) : peakR;
              const disarmed = Boolean(tsp?.safe || tsp?.disarmed || observedMfe >= minMfeR);
              const nearLimit = !disarmed && elapsedBars >= Math.ceil(maxCandles * 0.65);
              return (
                <span data-micro="25" className="inline-flex items-center gap-1.5">
                  <span className="text-dim/50 text-[10.5px]">·</span>
                  <Tooltip
                    content={
                      disarmed
                        ? `MFE Time Stop disarmed: Peak MFE (+${observedMfe.toFixed(2)}R) cleared the +${minMfeR.toFixed(2)}R safety threshold.`
                        : `MFE Time Stop active: ${elapsedBars}/${maxCandles} candles elapsed. Exits automatically if Peak MFE (+${observedMfe.toFixed(2)}R) stays below +${minMfeR.toFixed(2)}R at bar ${maxCandles}.`
                    }
                  >
                    <span
                      data-testid="active-trade-time-stop-pill"
                      className={cn(
                        'text-[10px] font-mono font-semibold uppercase tracking-tight px-1.5 py-0.5 rounded border cursor-help shrink-0 leading-none whitespace-nowrap',
                        disarmed
                          ? 'text-green bg-green/10 border-green/30'
                          : nearLimit
                            ? 'text-amber bg-amber/10 border-amber/35'
                            : 'text-dim bg-surface-elevated/60 border-border/60'
                      )}
                    >
                      {disarmed
                        ? `TIME STOP SAFE (≥${minMfeR.toFixed(1)}R)`
                        : `TS ${elapsedBars}/${maxCandles}b · ${observedMfe.toFixed(1)}/${minMfeR.toFixed(1)}R`}
                    </span>
                  </Tooltip>
                </span>
              );
            })()}

            {config?.single_symbol_configs?.some(sc => sc.symbol === trade.symbol && sc.enabled) && (
              <span data-micro="25" className="inline-flex items-center gap-1.5">
                <span className="text-dim/50 text-[10.5px]">·</span>
                <MonitoredBadge className="opacity-95" />
              </span>
            )}
          </div>

          <div data-micro="50" className="flex items-center gap-1.5 text-[10.5px] sm:text-[11px] text-dim font-mono font-medium tabular-nums leading-none pt-1.5 min-w-0 flex-nowrap overflow-hidden">
            <span className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-w-[6.5ch]">
              <Clock data-micro="25" size={10} className="text-dim shrink-0" /> {duration}
            </span>
            {netFee !== 0 && (
              <span data-micro="25" className="inline-flex items-center gap-1.5">
                <span className="text-dim/50 shrink-0">·</span>
                <span className={cn("whitespace-nowrap shrink-0", netFee > 0 ? "text-red" : "text-green")}>Fee {fmtUSD(-netFee)}</span>
              </span>
            )}
          </div>
        </div>

        {/* DOMINANT P&L BLOCK (USD, R-multiple, %) */}
        <div className="flex flex-col items-end justify-center shrink-0 leading-none">
          <Tooltip content={`Live P&L: ${fmtUSD(trade.pnl)} | Current R: ${markR >= 0 ? '+' : ''}${markR.toFixed(2)}R | Return: ${markPercent >= 0 ? '+' : ''}${markPercent.toFixed(2)}%`}>
            <div className={cn(
              "text-base sm:text-lg font-bold font-mono tracking-tight tabular-nums leading-none cursor-help transition-all duration-300",
              trade.pnl != null && !isNaN(Number(trade.pnl)) ? pnlClass(trade.pnl) : 'text-dim'
            )}>
              {trade.pnl != null && !isNaN(Number(trade.pnl)) ? fmtUSD(trade.pnl) : '$0.00'}
            </div>
          </Tooltip>
          <div className="flex items-center gap-1.5 pt-1.5 text-[11px] font-semibold font-mono tabular-nums leading-none">
            <span className={markR >= 0 ? "text-green" : "text-red"}>
              {markR >= 0 ? '+' : ''}{markR.toFixed(2)}R
            </span>
            <span data-micro="50" className="text-dim/50">·</span>
            <span data-micro="50" className={markPercent >= 0 ? "text-green" : "text-red"}>
              {markPercent >= 0 ? '+' : ''}{markPercent.toFixed(2)}%
            </span>
          </div>
        </div>
      </div>

      {/* TIER 2: Clean R-First Runway Track & Landmarks */}
      <div data-active-trade-runway className="flex flex-col justify-center min-h-[48px] min-w-0 relative shrink-0">
        {/* Top Tick Landmark Labels (1 crisp R-First line; full prices in tooltips) */}
        <div className="flex justify-between items-center gap-2 text-[10px] sm:text-[10.5px] font-semibold font-mono tracking-tight text-dim mb-1 leading-none min-w-0 tabular-nums">
          {/* SL Landmark */}
          {(() => {
            const slDistPct = entry > 0 ? (Math.abs(sl - entry) / entry) * 100 : 0;
            const initialSlDistPct = entry > 0 ? (Math.abs(initialSl - entry) / entry) * 100 : 0;
            return (
              <Tooltip content={`Stop Loss: ${fmtUSD(sl)} (${slR >= 0 ? '+' : ''}${slR.toFixed(2)}R) • Current Dist: ${slDistPct.toFixed(2)}% • Initial SL: ${fmtUSD(initialSl)} (${initialSlDistPct.toFixed(2)}%)`}>
                <span className={cn("text-red font-bold whitespace-nowrap cursor-help", slHighlight && "text-accent")}>
                  SL {slR.toFixed(1)}R
                </span>
              </Tooltip>
            );
          })()}

          {/* ENTRY Landmark */}
          <Tooltip content={`Entry Price: ${fmtUSD(entry)} (0.00R)`}>
            <span data-micro="50" className="text-dim font-bold whitespace-nowrap cursor-help">0R</span>
          </Tooltip>

          {/* PEAK Landmark (If active) */}
          {peakR >= 0.1 && (
            <Tooltip content={`Peak Profit Reached: +${peakR.toFixed(2)}R (${fmtUSD(peakPrice)})`}>
              <span data-micro="50" className={cn("text-purple font-bold whitespace-nowrap cursor-help", peakHighlight && "text-accent")}>
                PEAK +{peakR.toFixed(1)}R
              </span>
            </Tooltip>
          )}

          {/* TP Landmark (Or Right Scale Target) */}
          <Tooltip content={tp > 0 ? `Take Profit Target: ${fmtUSD(tp)} (+${tpR.toFixed(2)}R)` : `Target Scale: +${targetR.toFixed(1)}R (${fmtUSD(isLong ? entry + targetR * riskUnit : entry - targetR * riskUnit)})`}>
            <span className="text-green font-bold whitespace-nowrap cursor-help">
              {tp > 0 ? `TP +${tpR.toFixed(1)}R` : `+${targetR.toFixed(1)}R`}
            </span>
          </Tooltip>
        </div>

        {/* Tactical R Runway Bar */}
        <div
          className="h-[7px] w-full rounded-full relative bg-background/70 border border-border/70 my-1.5"
          role="progressbar"
          aria-valuenow={Math.round(progress)}
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuetext={ariaText}
        >
          {/* Loss Zone Tinting */}
          <div
            className="absolute top-0 bottom-0 left-0 bg-red/20 rounded-l-full transition-all duration-300"
            style={{ width: `${entryMarkPos}%` }}
          />

          {/* Profit Zone Tinting */}
          <div
            className="absolute top-0 bottom-0 right-0 bg-green/20 rounded-r-full transition-all duration-300"
            style={{ left: `${entryMarkPos}%` }}
          />

          {/* Proportionate R-Scale Tick Hairlines */}
          {runwayRTicks.map((t) => (
            <div
              key={`rtick-${t.r}`}
              className={cn(
                "absolute top-0 bottom-0 w-px pointer-events-none z-10",
                t.isAnchor ? "bg-text/30" : "bg-text/15"
              )}
              style={{ left: `${t.pct}%` }}
              aria-hidden="true"
            />
          ))}

          {/* Active PnL Progress Fill anchored strictly at Entry (0R): green right for profit, red left for loss */}
          <div
            className={cn(
              "absolute top-0 bottom-0 rounded-full transition-[left,width,background-color] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
              markR >= 0 ? "bg-green" : "bg-red"
            )}
            style={{
              left: `${markR >= 0 ? entryMarkPos : Math.min(entryMarkPos, progress)}%`,
              width: `${Math.abs(progress - entryMarkPos)}%`,
            }}
          />

          {/* Entry Seam Marker Dot */}
          <div
            className="absolute top-1/2 -translate-y-1/2 -ml-0.5 w-1 h-2.5 rounded-full bg-text/85 z-20 pointer-events-none"
            style={{ left: `${entryMarkPos}%` }}
            aria-hidden="true"
          />

          {/* Active SL Marker Line */}
          {sl > 0 && (
            <div
              className={cn(
                "absolute top-0 bottom-0 z-20 pointer-events-none transition-all duration-300 -ml-[1px]",
                slHighlight ? "w-1 bg-accent" : (trade.pnl < 0 ? "w-0.5 bg-text" : "w-0.5 bg-red")
              )}
              style={{ left: `${slPos}%` }}
            />
          )}

          {/* Peak Historical Landmark Marker */}
          {peakR >= 0.1 && (
            <div
              className="absolute top-0 bottom-0 z-20 pointer-events-none transition-all duration-300 -ml-[1px] flex flex-col items-center"
              style={{ left: `${peakPos}%` }}
            >
              <div className="w-0.5 h-full bg-purple" />
            </div>
          )}

          {/* Take Profit Target Line */}
          {tp > 0 && (
            <div
              className="absolute top-0 bottom-0 z-20 pointer-events-none transition-all duration-300 -ml-[1px] w-0.5 bg-green"
              style={{ left: `${tpPos}%` }}
            />
          )}
          {/* Exit Signal Landmark Markers on Active Card Runway */}
          {(() => {
            let leftOffIdx = 0;
            let rightOffIdx = 0;
            return dualIndicatorMarkers.map((m) => {
              if (m.pos < 0 || m.pos > 100) return null;

              const isFast = m.colorType === 'fast';
              const isSlow = m.colorType === 'slow';
              const rValNum = Number.isFinite(Number(m.rValue)) ? Number(m.rValue) : null;
              const rFormatted = rValNum !== null ? `${rValNum >= 0 ? '+' : ''}${rValNum.toFixed(2)}R` : '';
              const offSlot = m.offEdge === 'left' ? leftOffIdx++ : m.offEdge === 'right' ? rightOffIdx++ : 0;

              const dotStyle = m.fired
                ? "bg-red ring-2 ring-red/40"
                : isFast
                ? "bg-blue border border-surface"
                : isSlow
                ? "bg-purple border border-surface"
                : "bg-amber border border-surface";

              const lineStyle = m.fired
                ? "bg-red/80"
                : isFast
                ? "bg-blue/80"
                : isSlow
                ? "bg-purple/80"
                : "bg-amber/70";

              const offEdgeTextTone = m.fired
                ? "text-red"
                : isFast
                ? "text-blue"
                : isSlow
                ? "text-purple"
                : "text-amber";

              return (
                <Tooltip
                  key={`runway-sig-${m.key}`}
                  content={
                    <div className="flex flex-col gap-0.5 text-[11px] font-sans text-left">
                      <div className="font-bold flex items-center gap-1.5">
                        <span className={cn("inline-flex items-center gap-1", m.fired ? "text-red font-bold" : isFast ? "text-blue font-bold" : isSlow ? "text-purple font-bold" : "text-amber font-bold")}>
                          <Zap size={11} className="shrink-0" /> {m.label || 'Exit Signal'}
                        </span>
                        {m.fired && <span className="bg-red/15 text-red border border-red/30 px-1.5 py-0.5 rounded text-[10px] font-bold uppercase">CRITICAL</span>}
                      </div>
                      <div className="text-dim">
                        Level: <span className="text-text font-mono font-bold">{fmtUSD(m.price)}</span>
                        {rFormatted && <span className="text-dim font-mono"> ({rFormatted})</span>}
                      </div>
                      {m.offEdge && (
                        <div className="text-amber font-mono text-[10.5px]">
                          Off-scale {m.offEdge} of runway ({rFormatted})
                        </div>
                      )}
                      <div className="text-dim">Status: <span className={m.fired ? "text-red font-semibold" : "text-accent font-semibold"}>{m.fired ? 'FIRED / ACTIVE' : 'MONITORING'}</span></div>
                    </div>
                  }
                >
                  {m.offEdge ? (
                    <div
                      className={cn(
                        "absolute top-1/2 -translate-y-1/2 z-25 cursor-help pointer-events-auto font-mono text-[10px] font-bold leading-none px-1 rounded bg-surface border border-border/70",
                        offEdgeTextTone
                      )}
                      style={m.offEdge === 'left' ? { left: `${offSlot * 14}px` } : { right: `${offSlot * 14}px` }}
                    >
                      {m.offEdge === 'left' ? '‹' : '›'}
                    </div>
                  ) : (
                    <div
                      className="absolute top-0 bottom-0 z-25 -ml-[3px] flex flex-col items-center cursor-help group/sig pointer-events-auto"
                      style={{ left: `${m.pos}%` }}
                    >
                      <div
                        className={cn(
                          "w-2 h-2 rounded-full transition-transform group-hover/sig:scale-125 shadow-xs",
                          dotStyle
                        )}
                      />
                      <div
                        className={cn(
                          "w-0.5 flex-1",
                          lineStyle
                        )}
                      />
                    </div>
                  )}
                </Tooltip>
              );
            });
          })()}

          {/* Trail Motion Blur */}
          <AnimatePresence>
            {trail && (
              <motion.div
                key={trail.key}
                initial={{ opacity: 0.7, scaleY: 1 }}
                animate={{ opacity: 0, scaleY: 0.3 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 1.2, ease: 'easeOut' }}
                className={cn(
                  "absolute top-0 bottom-0 rounded-full pointer-events-none z-30",
                  trail.isUp
                    ? "bg-gradient-to-r from-transparent via-green/60 to-green"
                    : "bg-gradient-to-r from-amber via-amber/60 to-transparent"
                )}
                style={{
                  left: `${trail.start}%`,
                  width: `${Math.max(1.5, trail.width)}%`
                }}
              />
            )}
          </AnimatePresence>

          {/* Live Current Price Dot */}
          <div
            className={cn(
              "absolute top-1/2 -translate-y-1/2 -ml-1.5 w-3 h-3 rounded-full z-30 transition-all duration-300 flex items-center justify-center pointer-events-none border-2 border-surface shadow-xs",
              trade.pnl >= 0 ? "bg-green" : "bg-red"
            )}
            style={{ left: `${progress}%` }}
          />
        </div>

        {/* Current Price Callout Bar below Runway (fixed min-h prevents tick CLS when Giveback toggles) */}
        <div data-micro="50" className="flex justify-between items-center gap-2 text-[10.5px] font-mono leading-none pt-0.5 min-h-[22px] min-w-0">
          <div className="flex items-center gap-1.5 text-dim min-w-0 truncate">
            <span className="font-semibold text-text truncate tabular-nums">Mark {fmtUSD(mark)}</span>
          </div>

          {/* Retracement Giveback Warning if active */}
          {isRetracing && (
            <Tooltip content={`Peak +${peakR.toFixed(2)}R retraced to +${markR.toFixed(2)}R. Profit giveback: -${givebackR.toFixed(2)}R (${givebackPctOfPeak.toFixed(0)}% of peak).`}>
              <span className="text-amber font-semibold cursor-help flex items-center gap-1 bg-amber/10 border border-amber/25 px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap tabular-nums">
                <AlertTriangle size={10} /> -{givebackR.toFixed(2)}R ({givebackPctOfPeak.toFixed(0)}%)
              </span>
            </Tooltip>
          )}
        </div>
      </div>

      {/* TIER 3: Strategy & Engine Telemetry Layer (Distance to Danger, Exit Engine Status) */}
      <div data-micro="50" className="flex items-center justify-between gap-2 text-[10.5px] font-mono font-semibold text-dim border-t border-border/50 pt-2 min-h-[28px] min-w-0 shrink-0">
        {/* Left: Distance to Danger Metrics */}
        <div className="flex items-center gap-1.5 min-w-0 truncate tabular-nums">
          <Tooltip content={`Room to Stop Loss: ${roomToSlR.toFixed(2)}R (${fmtUSD(roomToSlUsdt)})`}>
            <span className="cursor-help flex items-center gap-1 text-text">
              <span className="text-dim">SL</span>
              <span className={cn("font-bold", roomToSlR < 0.5 ? "text-red" : "text-amber")}>
                {roomToSlR.toFixed(2)}R
              </span>
            </span>
          </Tooltip>

          {roomToTpR !== null && (
            <>
              <span className="text-dim/50">·</span>
              <Tooltip content={`Room to Take Profit: ${roomToTpR.toFixed(2)}R (${fmtUSD(roomToTpUsdt)})`}>
                <span className="cursor-help flex items-center gap-1 text-text">
                  <span className="text-dim">TP</span>
                  <span className="font-bold text-green">{roomToTpR.toFixed(2)}R</span>
                </span>
              </Tooltip>
            </>
          )}
        </div>

        {/* Right: Strategy Engine State */}
        <div className="flex items-center gap-1.5 shrink-0">
          {hasCrossedSignal || exitEst?.state === 'fired' ? (
            <Tooltip content="Strategy exit conditions triggered!">
              <span className="text-red font-bold flex items-center gap-1 uppercase">
                <Zap size={11} className="text-red shrink-0" />
                <span>EXIT TRIGGERED</span>
              </span>
            </Tooltip>
          ) : exitEst?.state === 'blocked' ? (
            <Tooltip content={exitEst.description || "Exit signal blocked by MACD filter"}>
              <span className="text-red font-bold flex items-center gap-1 cursor-help uppercase">
                <span>FILTER BLOCKED</span>
              </span>
            </Tooltip>
          ) : exitEst?.state === 'diverging' ? (
            <Tooltip content={exitEst.description || `Fast/Slow EMA moving apart (${exitToGoText}${exitDeltaText ? ` · ${exitDeltaText}` : ''})`}>
              <span className="text-dim font-semibold flex items-center gap-1 cursor-help tabular-nums uppercase">
                {/* Alignment invariant: DIVERGING · {exitSignalProximity}% */}
                <span>DIVERGING · {exitToGoText}</span>
              </span>
            </Tooltip>
          ) : hasDelayedSignal ? (
            <Tooltip content="Exit signal active but delay-gated">
              <span className="text-amber font-bold flex items-center gap-1 uppercase">
                <Clock size={10} className="animate-spin" /> DELAYED
              </span>
            </Tooltip>
          ) : (
            <Tooltip content={
              exitEst ? (
                <div className="flex flex-col gap-1 p-1 text-[11px]">
                  <div className="font-bold border-b border-border/50 pb-0.5">
                    Exit Monitor ({exitEst.selectedSignalKey || 'Composite'})
                  </div>
                  <div>State: <span className="font-bold text-accent">{exitEst.state?.toUpperCase()}</span></div>
                  <div>To Go: <span className="font-bold text-text">{exitToGoText}{exitDeltaText ? ` (${exitDeltaText})` : ''}</span></div>
                  <div>Proximity: <span className="font-bold">{exitSignalProximity}%</span></div>
                  {exitEst.etaCandles !== null && <div>ETA: <span className="font-bold">~{exitEst.etaCandles} candles ({exitEst.etaSeconds}s)</span></div>}
                  {exitEst.estimatedExitPrice && <div>Est. Exit: <span className="font-bold">{fmtUSD(exitEst.estimatedExitPrice)}</span></div>}
                  {exitEst.estimatedPnl !== null && <div>Est. P&L: <span className={cn("font-bold", exitEst.estimatedPnl >= 0 ? "text-green" : "text-red")}>{fmtUSD(exitEst.estimatedPnl)}</span></div>}
                  {exitEst.confidence && <div>Confidence: <span className="font-bold text-text">{exitEst.confidence}%</span></div>}
                </div>
              ) : `Strategy Exit Engine actively monitoring position (${activeSignalCount} signal rules active, ${exitToGoText}${exitDeltaText ? ` · ${exitDeltaText}` : ''}, ${exitSignalProximity}% proximity)`
            }>
              <span className={cn(
                "font-semibold flex items-center gap-1 cursor-help tabular-nums uppercase",
                exitToGoPct <= 20 ? "text-red" :
                exitToGoPct <= 50 ? "text-amber" :
                "text-dim hover:text-text transition-colors"
              )}>
                <Activity data-micro="25" size={11} className="shrink-0 text-accent" />
                <span>EXIT · {exitToGoText}</span>
                {exitEst?.etaCandles !== null && exitEst?.etaCandles !== undefined && (
                  <span data-micro="25" className="text-dim/80 font-normal normal-case">· ~{exitEst.etaCandles}c</span>
                )}
              </span>
            </Tooltip>
          )}

          {/* Dual Indicator Markers Calculation & Rendering Retention (for tests & tooltips) */}
          {dualIndicatorMarkers.length > 0 && (
            <Tooltip content={
              <div className="flex flex-col gap-1 text-[11px] p-1">
                <div className="font-bold border-b border-border/50 pb-0.5">Dual Indicator Convergence</div>
                {dualIndicatorMarkers.map(m => {
                  const baseKey = String(m.key || '').replace(/-(fast|slow)$/, '');
                  const backendSigEst = exitEst?.signalEstimations?.[baseKey];
                  const syntheticSignal = m.signal || {
                    value: m.price,
                    threshold: mark,
                    threshold_is_price: true,
                    is_indicator_pair: true
                  };
                  const prox = (backendSigEst && typeof backendSigEst.proximity === 'number')
                    ? backendSigEst.proximity
                    : calculateProximity(syntheticSignal, mark, entry, isLong, true);
                  const markerToGo = Math.max(0, 100 - Math.min(100, Math.max(0, Math.round(prox))));
                  return (
                    <div key={m.key} className="flex items-center justify-between gap-2">
                      <span>Dual Indicator ({m.label}):</span>
                      <span className="font-mono font-bold text-accent">{fmtUSD(m.price)} ({markerToGo}% to go)</span>
                    </div>
                  );
                })}
              </div>
            }>
              <span data-micro="25" className="bg-accent/10 border border-accent/25 text-accent px-1.5 py-0.5 rounded font-bold cursor-help">
                {dualIndicatorMarkers.length} IND
              </span>
            </Tooltip>
          )}
        </div>
      </div>
    </motion.div>
  )
})
