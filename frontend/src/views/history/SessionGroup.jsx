import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { fmtUSD, pnlColor, pnlClass, safeNum } from '../../lib/theme'
import { extractTradeR, fmtR, calculatePerformanceMetrics, getExpectancyStatus, getSharpeStatus, getSortinoStatus } from '../../lib/analytics'
import { usePersistedFilter } from '../../hooks/usePersistedFilter'
import { cn, PaperBadge, Tooltip, CopyButton, Btn } from '../../components/ui/primitives'
import { SmoothCollapse, MotionSegmentedPill } from '../../components/ui/SmoothMotion'
import { ChartPanelSkeleton } from '../../components/ui/Skeletons'
import { InlineSearchBar, InlineSearchTrigger } from '../../components/InlineExpandableSearch'
import { PaginationBar, paginateItems } from '../../components/ui/PaginationBar'
import { formatDuration } from '../../lib/formatters'
import { shouldIgnoreTapClick } from '../../utils/tapGuard.js'
import { lazyWithRetry } from '../../lib/lazy'
import { ArrowLeftRight, TrendingUp, TrendingDown, Clock, Shield, ShieldCheck, ChevronRight, ChevronDown, ChevronUp, Zap, BarChart3, Target, Trash2, Search, XCircle, Info, AlertTriangle, Layers, Eye, EyeOff, Copy, CheckCircle2, X, SlidersHorizontal, Activity, RotateCcw } from 'lucide-react'
import { price, strategyLabel, buildCurve, parseTradeTsMs } from './historyHelpers'

const SESSION_TRADES_PAGE_SIZE = 20;

const SessionDetailsModal = lazyWithRetry(() => import('./SessionDetailsModal').then(m => ({ default: m.SessionDetailsModal })))
const RrWinRateCalculator = lazyWithRetry(() => import('./RrWinRateCalculator').then(m => ({ default: m.RrWinRateCalculator })))
const EquityCurve = lazyWithRetry(() => import('../../components/Analytics').then(m => ({ default: m.EquityCurve })))

export const TradeItem = React.memo(({ trade, session = {}, showStrategy = true, onInspectTrade }) => {
  const pnl = safeNum(trade.pnl)
  const entryMs = parseTradeTsMs(trade.entry_ts_ms) || parseTradeTsMs(trade.entry_ts) || parseTradeTsMs(trade.createdAt)
  const exitMs = parseTradeTsMs(trade.exit_ts_ms) || parseTradeTsMs(trade.exit_ts)
  const displayTsMs = entryMs || exitMs
  const durationMs = entryMs > 0 && exitMs >= entryMs ? (exitMs - entryMs) : 0
  const durationStr = durationMs > 0 ? formatDuration(durationMs) : (exitMs ? '<1m' : '—')
  const entryTimeLabel = displayTsMs
    ? new Date(displayTsMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '—'
  const isLong = trade.direction?.toLowerCase() === 'long'
  const stratName = strategyLabel(trade)
  const isBaseStrategy = stratName === 'Momentum Strategy' || stratName === (session?.config?.strategy_label || 'Momentum Strategy')
  const totalFee = safeNum(trade.realized_fee) + safeNum(trade.funding_fee)
  const qtyNum = Number(trade.qty || 0)
  const qtyText = qtyNum > 0
    ? qtyNum.toLocaleString(undefined, { maximumFractionDigits: qtyNum >= 100 ? 1 : qtyNum >= 1 ? 2 : 4 })
    : '0'
  const exitReasonText = (() => {
    const type = trade.exit_signal_type?.replace(/_/g, ' ') || (trade.exit_reason || 'Manual');
    const reason = trade.exit_signal_reason || '';
    if (type === 'STOP LOSS' || type === 'SL HIT' || type === 'TRAILING STOP') {
      if (reason.includes('INITIAL_SL')) return 'Initial SL';
      if (reason.includes('RR_sequence_milestone_0')) return 'Breakeven';
      if (reason.includes('RR_sequence_milestone')) {
        const match = reason.match(/milestone_(\d+)/);
        return match ? `Ratchet M${match[1]}` : 'Ratchet SL';
      }
      if (type === 'TRAILING STOP') return 'Trailing SL';
      return 'Stop Loss';
    }
    if (type === 'EXCHANGE SYNC' || trade.exit_reason === 'EXCHANGE_SYNC' || trade.exit_reason === 'EXCHANGE_SYNC_RECOVERY' || trade.exit_reason === 'AUTO_RECONCILED_EXIT') return 'Exch Sync';
    if (type === 'EXCHANGE MANUAL' || trade.exit_reason === 'EXCHANGE_SL_OR_MANUAL' || trade.exit_reason === 'EXCHANGE_MANUAL') return 'Exch Manual';
    if (type === 'MANUAL' && (reason.toLowerCase().includes('exchange') || reason.toLowerCase().includes('external'))) return 'Exch Manual';
    return type;
  })();

  return (
    <div
      data-trade-item
      role={onInspectTrade ? "button" : undefined}
      tabIndex={onInspectTrade ? 0 : undefined}
      aria-label={onInspectTrade ? `Inspect trade details for ${trade.symbol} ${trade.direction}` : undefined}
      onClick={(e) => {
        if (shouldIgnoreTapClick(e)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onInspectTrade?.(trade);
      }}
      onKeyDown={(e) => {
        if (!onInspectTrade) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onInspectTrade(trade);
        }
      }}
      className={cn(
        "flex flex-col gap-1.5 px-2.5 py-2 sm:px-3 sm:py-2.5 bg-surface border rounded-xl hover:border-accent/35 hover:bg-white/[0.02] transition-colors group/trade relative overflow-hidden",
        pnl > 0 ? "border-green/20" : pnl < 0 ? "border-red/20" : "border-border/45",
        onInspectTrade && "cursor-pointer touch-manipulation focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
      )}
    >
      {/* Row 1: Symbol + Direction + Flags | Net P&L + Fees */}
      <div className="flex items-baseline justify-between gap-2 min-w-0">
        <div className="flex items-baseline gap-1.5 min-w-0 flex-1">
          <span className="text-[13px] font-bold font-mono tracking-tight text-text shrink-0 leading-tight">
            {trade.symbol && String(trade.symbol).endsWith('USDT')
              ? <>{String(trade.symbol).slice(0, -4)}<span data-micro="50">USDT</span></>
              : trade.symbol}
          </span>
          <span className={cn("text-[10px] font-bold font-mono uppercase tracking-wider shrink-0 leading-tight", isLong ? "text-green" : "text-red")}>
            {String(trade.direction || '').toUpperCase() === 'LONG'
              ? <>L<span data-micro="50">ONG</span></>
              : String(trade.direction || '').toUpperCase() === 'SHORT'
                ? <>S<span data-micro="50">HORT</span></>
                : trade.direction}
          </span>
          {trade.is_knife && (
            <span className="text-[9.5px] text-amber font-mono font-bold uppercase shrink-0 leading-tight" title="Knife catch">
              · Knife
            </span>
          )}
          {trade.is_martingale && (
            <span className="text-[9.5px] text-purple font-mono font-bold uppercase shrink-0 leading-tight" title={`Martingale active: Step ${trade.martingale_step || 1}`}>
              · {trade.martingale_multiplier}x
            </span>
          )}
          {trade.martingale_threshold_reset && (
            <span className="text-[9.5px] text-red font-mono font-bold uppercase shrink-0 leading-tight" title="Martingale limit reached, sequence reset or capped">
              · Cap
            </span>
          )}
          <span onClick={(e) => e.stopPropagation()} className="hidden sm:inline-flex self-center">
            <CopyButton value={trade.symbol} tooltip="Copy Symbol" className="opacity-0 group-hover/trade:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 scale-75" />
          </span>
        </div>

        <div className="flex items-baseline gap-1.5 shrink-0 font-mono tabular-nums">
          {(trade.realized_fee > 0 || trade.funding_fee !== 0) && (
            <span data-micro="25" className="inline-flex">
              <Tooltip content={
                <div className="flex flex-col gap-1 text-[10px]">
                   <div className="flex justify-between gap-4"><span>Commission:</span> <span className="text-red/70">{fmtUSD(-(trade.realized_fee || 0))}</span></div>
                   <div className="flex justify-between gap-4"><span>Funding:</span> <span className={trade.funding_fee > 0 ? 'text-red/70' : 'text-green/70'}>{fmtUSD(-(trade.funding_fee || 0))}</span></div>
                </div>
              }>
                <span className="text-[9.5px] text-dim/70 cursor-help border-b border-dotted border-dim/25">
                  {fmtUSD(-totalFee)}
                </span>
              </Tooltip>
            </span>
          )}
          <span className={cn("text-sm sm:text-[15px] font-bold tracking-tight leading-tight", pnlClass(pnl))}>
            {pnl > 0 ? `+${fmtUSD(pnl)}` : fmtUSD(pnl)}
          </span>
        </div>
      </div>

      {/* Row 2: Strategy (left, truncates) | Entry Time · Duration · Exit Reason (right, fixed alignment) */}
      <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums text-dim min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {showStrategy ? (
            <>
              <a
                href={`#/history?session=${trade.sessionId || session?.id}`}
                onClick={(e) => e.stopPropagation()}
                className="font-sans font-medium text-dim hover:text-accent transition-colors truncate strategy-name min-w-0"
              >
                {stratName}
              </a>
              <span data-micro="25" className={cn("text-[9.5px] shrink-0", isBaseStrategy ? "text-dim/60" : "text-accent/80")}>
                {isBaseStrategy ? 'Base' : 'Var'}
              </span>
            </>
          ) : (
            <span data-micro="50" className="shrink-0">{entryTimeLabel}</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {showStrategy && (
            <span data-micro="50" className="shrink-0">{entryTimeLabel}</span>
          )}
          <Tooltip content={
            <div className="flex flex-col gap-1 text-[10px]">
              <div>Entry: {entryMs ? new Date(entryMs).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'Unknown'}</div>
              <div>Exit: {exitMs ? new Date(exitMs).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'Open'}</div>
            </div>
          }>
            <span className="inline-flex items-center justify-end gap-0.5 cursor-help shrink-0 min-w-[3.25rem] text-right text-dim/85">
              <Clock data-micro="25" size={9.5} className="shrink-0 opacity-75" />
              {durationStr}
            </span>
          </Tooltip>
          <Tooltip content={trade.exit_signal_reason || 'No detailed reason provided'}>
            <span className="text-[10px] font-sans font-semibold text-text/80 uppercase truncate max-w-[92px] sm:max-w-[120px] min-w-[68px] text-right shrink-0 cursor-help border-b border-dotted border-dim/25">
              {exitReasonText}
            </span>
          </Tooltip>
        </div>
      </div>

      {/* Row 3: Execution Entry -> Exit + Qty (compact single line) */}
      <div data-micro="50" className="flex items-center justify-between gap-2 pt-1.5 border-t border-border/15 text-[11px] font-mono tabular-nums min-w-0">
        <span className="font-semibold text-text/90 truncate min-w-0">
          {price(trade.entry_price)} <span className="text-dim/60">→</span> {price(trade.exit_price)}
        </span>
        <span className="text-[10px] text-dim shrink-0">
          <span data-micro="25">Qty </span><strong className="text-text/85 font-semibold">{qtyText}</strong>
        </span>
      </div>

      {/* Row 4: 4-Column Aligned R-Multiple & Context Strip */}
      <div data-micro="50" className="grid grid-cols-4 gap-1.5 pt-1 border-t border-border/10 font-mono tabular-nums">
        <div className="flex flex-col min-w-0">
          <span className="text-[8.5px] font-sans text-dim uppercase tracking-wider leading-tight">Exit RR</span>
          <span className={cn("text-[11px] font-semibold truncate", pnlClass(trade.exit_rr))}>
            {trade.exit_rr !== undefined && trade.exit_rr !== null ? `${trade.exit_rr >= 0 ? '+' : ''}${Number(trade.exit_rr).toFixed(2)}R` : '0.00R'}
          </span>
        </div>
        <div className="flex flex-col min-w-0">
          <span className="text-[8.5px] font-sans text-dim uppercase tracking-wider leading-tight">Peak</span>
          <span className="text-[11px] font-semibold text-accent truncate">
            +{Number(trade.max_rr_achieved || 0).toFixed(2)}R
          </span>
        </div>
        <div className="flex flex-col min-w-0">
          <span className="text-[8.5px] font-sans text-dim uppercase tracking-wider leading-tight">MAE</span>
          <span className={cn("text-[11px] font-semibold truncate", (trade.min_rr_achieved || 0) < 0 ? "text-red" : "text-dim")}>
            {trade.min_rr_achieved !== undefined && trade.min_rr_achieved !== null ? `${Number(trade.min_rr_achieved).toFixed(2)}R` : '0.00R'}
          </span>
        </div>
        <div className="flex flex-col items-end min-w-0 text-right">
          <span className="text-[8.5px] font-sans text-dim uppercase tracking-wider leading-tight">24h</span>
          <span className={cn("text-[11px] font-semibold truncate", pnlClass(trade.entry_daily_change_pct))}>
            {(trade.entry_daily_change_pct || 0) > 0 ? '+' : (trade.entry_daily_change_pct || 0) < 0 ? '-' : ''}{Number(Math.abs(trade.entry_daily_change_pct || 0)).toFixed(2)}%
          </span>
        </div>
      </div>
    </div>
  )
})
TradeItem.displayName = 'TradeItem'

export const SessionGroup = React.memo(({ session, trades, expanded, onToggle, onInspectTrade, onInspectSlSensitivity, isCurrent = false }) => {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [tradePage, setTradePage] = useState(1);
  const tradeListRef = React.useRef(null);
  const [sessionStrategyFilter, setSessionStrategyFilter] = useState('ALL');
  const [sessionSymbolFilter, setSessionSymbolFilter] = useState('ALL');
  const [sessionFilterTab, setSessionFilterTab] = usePersistedFilter('history_session_filter_tab', 'strategy', ['strategy', 'symbol', 'combo']); // 'strategy' | 'symbol' | 'combo'
  const [sessionFilterQuery, setSessionFilterQuery] = useState('');
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [showSessionFilters, setShowSessionFilters] = useState(false);
  const [showSessionEquity, setShowSessionEquity] = useState(false);
  const [showSessionExtremes, setShowSessionExtremes] = useState(false);
  const [showSessionRrCalc, setShowSessionRrCalc] = useState(false);

  useEffect(() => {
    setTradePage(1);
  }, [session?.id, sessionStrategyFilter, sessionSymbolFilter, sessionFilterQuery]);

  const handleToggleClick = React.useCallback((e) => {
    if (shouldIgnoreTapClick(e)) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      return;
    }
    if (onToggle) onToggle(session.id);
  }, [onToggle, session.id]);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (onToggle) onToggle(session.id);
    }
  }

  const duration = useMemo(() => {
    if (!session.startTime) return '---'
    const end = session.endTime ? new Date(session.endTime).getTime() : Date.now()
    const start = new Date(session.startTime).getTime()
    return formatDuration(end - start)
  }, [session.startTime, session.endTime])

  // Extract unique strategies, symbols, and combined strategy+symbol pairs across this session's trades
  // PERF: Defer map/set/date allocations until expanded so collapsed session cards stay O(1)
  const { availableSessionStrategies, availableSessionSymbols, availableSessionCombos } = useMemo(() => {
    if (!expanded) {
      return {
        availableSessionStrategies: [],
        availableSessionSymbols: [],
        availableSessionCombos: []
      };
    }

    const stratMap = new Map();
    const symMap = new Map();
    const comboMap = new Map();

    const stratList = [];
    const symList = [];
    const comboList = [];

    const safeTrades = trades || [];
    for (let i = 0; i < safeTrades.length; i++) {
      const t = safeTrades[i];
      const lbl = strategyLabel(t);
      const sym = t.symbol || 'UNKNOWN';
      const comboKey = `${lbl}::${sym}`;

      const pnlVal = safeNum(t.pnl);
      const feeVal = safeNum(t.realized_fee || t.commission || 0);
      const fundingVal = safeNum(t.funding_fee || 0);
      const entryMs = t.entry_ts_ms !== undefined ? t.entry_ts_ms : (t.entry_ts || t.createdAt ? new Date(t.entry_ts || t.createdAt).getTime() : 0);
      const exitMs = t.exit_ts_ms !== undefined ? t.exit_ts_ms : (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);

      // Strategy aggregation
      let sItem = stratMap.get(lbl);
      if (sItem === undefined) {
        sItem = { label: lbl, count: 0, pnl: 0, fees: 0, funding: 0, totalDurationMs: 0, durationCount: 0, minEntryMs: 0, maxExitMs: 0, avgDurationMs: 0, spanMs: 0 };
        stratMap.set(lbl, sItem);
        stratList.push(sItem);
      }
      sItem.count += 1;
      sItem.pnl += pnlVal;
      sItem.fees += feeVal;
      sItem.funding += fundingVal;
      if (entryMs > 0 && (sItem.minEntryMs === 0 || entryMs < sItem.minEntryMs)) {
        sItem.minEntryMs = entryMs;
      }
      if (exitMs > 0 && exitMs > sItem.maxExitMs) {
        sItem.maxExitMs = exitMs;
      }
      if (entryMs > 0 && exitMs > entryMs) {
        sItem.totalDurationMs += (exitMs - entryMs);
        sItem.durationCount += 1;
      }

      // Symbol aggregation
      let symItem = symMap.get(sym);
      if (symItem === undefined) {
        symItem = { symbol: sym, count: 0, pnl: 0, fees: 0, funding: 0 };
        symMap.set(sym, symItem);
        symList.push(symItem);
      }
      symItem.count += 1;
      symItem.pnl += pnlVal;
      symItem.fees += feeVal;
      symItem.funding += fundingVal;

      // Strategy + Symbol Combo aggregation
      let comboItem = comboMap.get(comboKey);
      if (comboItem === undefined) {
        comboItem = { key: comboKey, strategy: lbl, symbol: sym, count: 0, pnl: 0, fees: 0, funding: 0 };
        comboMap.set(comboKey, comboItem);
        comboList.push(comboItem);
      }
      comboItem.count += 1;
      comboItem.pnl += pnlVal;
      comboItem.fees += feeVal;
      comboItem.funding += fundingVal;
    }

    for (let i = 0; i < stratList.length; i++) {
      const sItem = stratList[i];
      sItem.avgDurationMs = sItem.durationCount > 0 ? Math.round(sItem.totalDurationMs / sItem.durationCount) : 0;
      sItem.spanMs = (sItem.minEntryMs > 0 && sItem.maxExitMs > sItem.minEntryMs) ? (sItem.maxExitMs - sItem.minEntryMs) : 0;
    }

    stratList.sort((a, b) => b.count - a.count);
    symList.sort((a, b) => b.count - a.count);
    comboList.sort((a, b) => b.count - a.count);

    return {
      availableSessionStrategies: stratList,
      availableSessionSymbols: symList,
      availableSessionCombos: comboList
    };
  }, [trades, expanded]);

  // Filter session trades by selected session strategy and symbol
  const filteredTrades = useMemo(() => {
    if (!trades || trades.length === 0) return [];
    if (sessionStrategyFilter === 'ALL' && sessionSymbolFilter === 'ALL') return trades;
    return trades.filter(t => {
      const matchStrat = sessionStrategyFilter === 'ALL' || strategyLabel(t) === sessionStrategyFilter;
      const matchSym = sessionSymbolFilter === 'ALL' || t.symbol === sessionSymbolFilter;
      return matchStrat && matchSym;
    });
  }, [trades, sessionStrategyFilter, sessionSymbolFilter]);

  // Calculate top 5 wins and top 5 losses per session (lazy when expanded)
  const { sessionTopWins, sessionTopLosses } = useMemo(() => {
    if (!expanded) {
      return { sessionTopWins: [], sessionTopLosses: [] };
    }
    const winsArr = [];
    const lossesArr = [];
    for (let i = 0; i < filteredTrades.length; i++) {
      const t = filteredTrades[i];
      const pnlVal = safeNum(t.pnl);
      if (pnlVal > 0) {
        let j = 0;
        while (j < winsArr.length && pnlVal <= winsArr[j].pnlVal) j++;
        if (j < 5) {
          winsArr.splice(j, 0, { t, pnlVal });
          if (winsArr.length > 5) winsArr.pop();
        }
      } else if (pnlVal < 0) {
        let j = 0;
        while (j < lossesArr.length && pnlVal >= lossesArr[j].pnlVal) j++;
        if (j < 5) {
          lossesArr.splice(j, 0, { t, pnlVal });
          if (lossesArr.length > 5) lossesArr.pop();
        }
      }
    }
    return {
      sessionTopWins: winsArr.map(w => w.t),
      sessionTopLosses: lossesArr.map(l => l.t)
    };
  }, [filteredTrades, expanded]);

  const metrics = useMemo(() => {
    if (!expanded) {
      let totalPnlSum = 0;
      let winsCount = 0;
      let grossProfit = 0;
      let grossLoss = 0;
      let totalSessionFees = 0;
      let totalSessionFunding = 0;
      let sumR = 0;
      let rCount = 0;
      let sumWinR = 0;
      let winRCount = 0;
      let sumLossR = 0;
      let lossRCount = 0;

      for (let i = 0; i < filteredTrades.length; i++) {
        const t = filteredTrades[i];
        const p = safeNum(t.pnl);
        totalPnlSum += p;
        if (p > 0) {
          winsCount++;
          grossProfit += p;
        } else if (p < 0) {
          grossLoss += Math.abs(p);
        }
        const rVal = extractTradeR(t);
        if (rVal !== null) {
          sumR += rVal;
          rCount++;
          if (rVal > 0) { sumWinR += rVal; winRCount++; }
          else if (rVal < 0) { sumLossR += Math.abs(rVal); lossRCount++; }
        }
        totalSessionFees += safeNum(t.realized_fee || t.commission || 0);
        totalSessionFunding += safeNum(t.funding_fee || 0);
      }

      const losses = filteredTrades.length - winsCount;
      const winRateVal = filteredTrades.length > 0 ? Math.round((winsCount / filteredTrades.length) * 100) : 0;
      const bgWin = winsCount > 0 ? grossProfit / winsCount : 0;
      const bgLoss = losses > 0 ? grossLoss / losses : 0;
      const winLossRatio = bgLoss > 0 ? (bgWin / bgLoss) : (winsCount > 0 ? 100 : 0);
      const winLossRatioStr = bgLoss > 0 ? Number(winLossRatio).toFixed(2) : (winsCount > 0 ? '∞' : '0.00');
      const startingBalance = Number(session.balance) - Number(session.totalPnl);
      const pnlPct = startingBalance > 0 ? (totalPnlSum / startingBalance) * 100 : 0;

      return {
        wins: winsCount,
        winRate: winRateVal,
        winLossRatio,
        winLossRatioStr,
        pnlPct,
        totalPnl: totalPnlSum,
        avgR: rCount > 0 ? sumR / rCount : 0,
        totalR: sumR,
        avgWinR: winRCount > 0 ? sumWinR / winRCount : 0,
        avgLossR: lossRCount > 0 ? sumLossR / lossRCount : 0,
        rCount,
        avgDuration: 0,
        totalSessionFees,
        totalSessionFunding,
        curve: []
      };
    }

    const m = calculatePerformanceMetrics(filteredTrades, session.balance);
    const losses = filteredTrades.length - m.wins;
    const bgWin = m.wins > 0 ? m.grossProfit / m.wins : 0;
    const bgLoss = losses > 0 ? m.grossLoss / losses : 0;
    const winLossRatio = bgLoss > 0 ? (bgWin / bgLoss) : (m.wins > 0 ? 100 : 0);
    const winLossRatioStr = bgLoss > 0 ? Number(winLossRatio).toFixed(2) : (m.wins > 0 ? '∞' : '0.00');
    const startingBalance = Number(session.balance) - Number(session.totalPnl);
    const pnlPct = startingBalance > 0 ? (m.totalPnl / startingBalance) * 100 : 0;

    let totalSessionFees = 0;
    let totalSessionFunding = 0;
    for (let i = 0; i < filteredTrades.length; i++) {
      totalSessionFees += safeNum(filteredTrades[i].realized_fee || filteredTrades[i].commission || 0);
      totalSessionFunding += safeNum(filteredTrades[i].funding_fee || 0);
    }

    return {
      ...m,
      winLossRatio,
      winLossRatioStr,
      pnlPct,
      totalSessionFees,
      totalSessionFunding,
      expectancyStatus: getExpectancyStatus(m.winRate / 100, winLossRatio),
      sharpeStatus: getSharpeStatus(m.sharpe),
      sortinoStatus: getSortinoStatus(m.sortino),
      curve: buildCurve(filteredTrades)
    };
  }, [filteredTrades, session.balance, session.totalPnl, expanded]);

  const { wins, winRate, winLossRatioStr, totalPnl: pnl, avgR = 0, totalR = 0, avgWinR = 0, avgLossR = 0, rCount = 0, avgDuration = 0, totalSessionFees, totalSessionFunding, curve } = metrics;
  const label = strategyLabel(session);

  // BOLT OPTIMIZATION: Loop-fused single-pass set population (no intermediate .map() array allocations)
  const variantsCount = useMemo(() => {
    const labels = new Set();
    const len = trades.length;
    for (let i = 0; i < len; i++) {
      const l = strategyLabel(trades[i]);
      if (l !== label) {
        labels.add(l);
      }
    }
    return labels.size;
  }, [trades, label]);

  // Stacked win/loss distribution calculation - BOLT OPTIMIZATION: Loop-fused single-pass traversal (no array allocations)
  const { winCount, lossCount, scratchCount } = useMemo(() => {
    let w = 0;
    let l = 0;
    let s = 0;
    const len = filteredTrades.length;
    for (let i = 0; i < len; i++) {
      const pnlVal = safeNum(filteredTrades[i].pnl);
      if (pnlVal > 0) w++;
      else if (pnlVal < 0) l++;
      else s++;
    }
    return { winCount: w, lossCount: l, scratchCount: s };
  }, [filteredTrades]);
  const totalTradesCount = filteredTrades.length;

  const winPct = totalTradesCount > 0 ? (winCount / totalTradesCount) * 100 : 0;
  const lossPct = totalTradesCount > 0 ? (lossCount / totalTradesCount) * 100 : 0;
  const scratchPct = totalTradesCount > 0 ? (scratchCount / totalTradesCount) * 100 : 0;
  const envLabel = session.paperMode ? 'PAPER' : (session.config?.trading_mode || 'LIVE').toUpperCase();

  return (
    <div
      id={`session-${session.id}`}
      data-session-card
      data-testid={isCurrent ? 'history-current-session-card' : undefined}
      className={cn(
        "bg-surface border rounded-2xl overflow-hidden mb-2.5 transition-colors hover:border-accent/35 scroll-mt-8",
        isCurrent ? "border-accent/45" : "border-border/60"
      )}
    >
      <div
        data-session-header
        onClick={handleToggleClick}
        onKeyDown={handleKeyDown}
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        className="p-2.5 sm:p-3.5 flex flex-col gap-2 cursor-pointer select-none group focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset focus-visible:outline-none"
      >
        {/* Top Row: Chevron + Strategy Info + Info Trigger + Net P&L */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <div className={cn(
              "w-7 h-7 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl flex items-center justify-center border shrink-0 transition-colors",
              expanded ? "bg-accent/10 border-accent/30" : "bg-background/50 border-border/60 group-hover:border-accent/30"
            )}>
              {expanded ? <ChevronUp size={14} className="text-accent" /> : <ChevronDown size={14} className="text-dim" />}
            </div>
            <div className="flex flex-col gap-0.5 min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[13.5px] sm:text-[15px] font-bold tracking-tight text-text group-hover:text-accent transition-colors truncate strategy-name">
                  {label}
                </span>
                {isCurrent && (
                  <span className="text-[9.5px] font-bold uppercase tracking-wider text-green shrink-0">
                    Active
                  </span>
                )}
                <Tooltip content="View Session Technical Details">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDetailsOpen(true);
                    }}
                    className="min-w-[26px] min-h-[26px] -my-1 flex items-center justify-center hover:bg-white/5 text-dim hover:text-accent rounded-lg transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer shrink-0"
                    aria-label="View technical details"
                  >
                    <Info size={13} />
                  </button>
                </Tooltip>
              </div>
              <div className="text-[10.5px] sm:text-xs text-dim font-mono tabular-nums flex items-center gap-x-2.5 gap-y-0.5 flex-wrap">
                <span className="whitespace-nowrap">{new Date(session.startTime).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                <span data-micro="50" className="whitespace-nowrap">{new Date(session.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                <span className="text-text/80 font-medium whitespace-nowrap">{duration}</span>
                <span className="inline-flex items-center gap-0.5 text-text/80 whitespace-nowrap"><Zap data-micro="25" size={9.5} className="text-accent shrink-0" />{session.config?.scan_interval || '5m'}</span>
                <span data-micro="50" className="whitespace-nowrap">{envLabel}</span>
                {variantsCount > 0 && (
                  <span data-micro="25" className="text-accent whitespace-nowrap">
                    +{variantsCount} {variantsCount === 1 ? 'variant' : 'variants'}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-col items-end shrink-0 text-right tabular-nums">
            <span data-micro="50" className="text-[9px] text-dim font-medium uppercase tracking-wider leading-none mb-0.5">Net P&L</span>
            <span className={cn("text-sm sm:text-base font-bold font-mono tracking-tight leading-none", pnlClass(pnl))}>
              {pnl > 0 ? `+${fmtUSD(pnl)}` : fmtUSD(pnl)}
            </span>
          </div>
        </div>

        {detailsOpen && (
          <React.Suspense fallback={null}>
            <SessionDetailsModal
          isOpen={detailsOpen}
          onClose={() => setDetailsOpen(false)}
          session={session}
          trades={trades}
        />
          </React.Suspense>
        )}

        {/* Compact 4-Column Metric Row (tight 2x2 mobile -> 4x1 desktop) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1.5 pt-1.5 border-t border-border/15 tabular-nums">
          <div className="flex flex-col min-w-0">
            <span data-micro="50" className="text-[9px] text-dim font-medium uppercase tracking-wider leading-tight">Win Rate</span>
            <span className="text-xs font-semibold font-mono text-text truncate">
              {winRate}% <span data-micro="25" className="text-[10px] text-dim font-normal">({wins}/{filteredTrades.length})</span>
            </span>
          </div>
          <div className="flex flex-col items-end sm:items-start text-right sm:text-left min-w-0">
            <Tooltip content={rCount > 0 ? `Mean realized R across ${rCount} trades (Cumulative ${fmtR(totalR)} · Avg Win ${fmtR(avgWinR)} / Avg Loss -${avgLossR.toFixed(2)}R). Normalized to 1R initial risk for fair session comparison.` : 'No R-multiple data recorded for this session.'}>
              <span data-micro="50" className="text-[9px] text-dim font-medium uppercase tracking-wider leading-tight cursor-help">Avg R</span>
            </Tooltip>
            <span className={cn("text-xs font-semibold font-mono truncate", rCount === 0 ? "text-dim" : avgR > 0 ? "text-green" : avgR < 0 ? "text-red" : "text-text")}>
              {rCount > 0 ? fmtR(avgR) : '---'}
              {rCount > 0 && <span data-micro="25" className="text-[10px] text-dim font-normal ml-1">({fmtR(totalR, 1)})</span>}
            </span>
          </div>
          <div data-micro="50" className="flex flex-col min-w-0">
            <span className="text-[9px] text-dim font-medium uppercase tracking-wider leading-tight">W/L Ratio</span>
            <span className="text-xs font-semibold font-mono text-accent truncate">{winLossRatioStr}</span>
          </div>
          <div data-micro="50" className="flex flex-col items-end sm:items-start text-right sm:text-left min-w-0">
            <span className="text-[9px] text-dim font-medium uppercase tracking-wider leading-tight">Fees / Funding</span>
            <span className="text-[11px] font-semibold font-mono text-red/85 truncate">
              {fmtUSD(-totalSessionFees)} / {fmtUSD(-totalSessionFunding)}
            </span>
          </div>
        </div>

        {totalTradesCount > 0 && (
          <Tooltip content={
            <div className="flex flex-col gap-1 text-[10px] font-bold p-1">
              <div className="text-text/70 uppercase tracking-widest text-[8px] mb-1">Trade Composition</div>
              <div className="flex items-center justify-between gap-4">
                <span className="text-green">Wins</span>
                <span className="font-mono tabular-nums">{winCount} ({winPct.toFixed(0)}%)</span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="text-red">Losses</span>
                <span className="font-mono tabular-nums">{lossCount} ({lossPct.toFixed(0)}%)</span>
              </div>
              {scratchCount > 0 && (
                <div className="flex items-center justify-between gap-4">
                  <span className="text-dim">Flat</span>
                  <span className="font-mono tabular-nums">{scratchCount} ({scratchPct.toFixed(0)}%)</span>
                </div>
              )}
              <div className="border-t border-border/20 pt-1 mt-1 text-[8.5px] text-dim uppercase">Total Trades: {totalTradesCount}</div>
            </div>
          }>
            <div data-micro="50" className="h-1.5 w-full rounded-full overflow-hidden bg-border/20 flex cursor-help">
              {winPct > 0 && <div className="bg-green h-full transition-all" style={{ width: `${winPct}%` }} />}
              {scratchPct > 0 && <div className="bg-dim/35 h-full transition-all" style={{ width: `${scratchPct}%` }} />}
              {lossPct > 0 && <div className="bg-red h-full transition-all" style={{ width: `${lossPct}%` }} />}
            </div>
          </Tooltip>
        )}
      </div>

      <SmoothCollapse
        isOpen={expanded}
        duration={0.24}
        className="border-t border-border/10"
      >
            <div className="p-2.5 sm:p-3.5 flex flex-col gap-2.5 bg-background/20">
              {/* Single-Row Aligned On-Demand Session Tools Bar (Horizontal scroll on narrow mobile, single row on desktop) */}
              {(() => {
                const hasFilterOptions = availableSessionStrategies.length > 1 || availableSessionSymbols.length > 1 || availableSessionCombos.length > 1;
                const hasSessionFilter = sessionStrategyFilter !== 'ALL' || sessionSymbolFilter !== 'ALL';
                const hasExtremes = sessionTopWins.length > 0 || sessionTopLosses.length > 0;
                const hasEquity = curve.length >= 2;
                const hasTrades = filteredTrades && filteredTrades.length > 0;
                if (!hasFilterOptions && !hasExtremes && !hasEquity && !hasTrades) return null;
                return (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {hasFilterOptions && (
                      <button
                        type="button"
                        onClick={() => setShowSessionFilters(v => !v)}
                        aria-expanded={showSessionFilters}
                        className={cn(
                          "h-8 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0",
                          showSessionFilters || hasSessionFilter
                            ? "bg-accent/15 border-accent/40 text-accent"
                            : "bg-surface/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                        )}
                      >
                        <Layers size={11} className="shrink-0" />
                        <span>Filter</span>
                        {hasSessionFilter && <span className="font-mono text-[10px] tabular-nums">({filteredTrades.length}/{trades.length})</span>}
                        {showSessionFilters ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                    {hasEquity && (
                      <button
                        type="button"
                        onClick={() => setShowSessionEquity(v => !v)}
                        aria-expanded={showSessionEquity}
                        className={cn(
                          "h-8 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0",
                          showSessionEquity
                            ? "bg-accent/15 border-accent/40 text-accent"
                            : "bg-surface/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                        )}
                      >
                        <Activity size={11} className="shrink-0" />
                        <span>Equity</span>
                        {showSessionEquity ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                    {hasExtremes && (
                      <button
                        type="button"
                        onClick={() => setShowSessionExtremes(v => !v)}
                        aria-expanded={showSessionExtremes}
                        className={cn(
                          "h-8 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0",
                          showSessionExtremes
                            ? "bg-accent/15 border-accent/40 text-accent"
                            : "bg-surface/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                        )}
                      >
                        <TrendingUp size={11} className="shrink-0" />
                        <span className="sm:hidden">Top W/L</span>
                        <span className="hidden sm:inline">Top Wins/Losses</span>
                        {showSessionExtremes ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                    {hasTrades && (
                      <button
                        type="button"
                        onClick={() => setShowSessionRrCalc(v => !v)}
                        aria-expanded={showSessionRrCalc}
                        className={cn(
                          "h-8 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0",
                          showSessionRrCalc
                            ? "bg-accent/15 border-accent/40 text-accent"
                            : "bg-surface/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                        )}
                      >
                        <Target size={11} className="shrink-0" />
                        <span>R:R</span>
                        {showSessionRrCalc ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                    {onInspectSlSensitivity && trades.length > 0 && (
                      <Tooltip content={
                        sessionStrategyFilter !== 'ALL'
                          ? `Analyze SL Sensitivity & Duration vs. Profit Factor for this session (${sessionStrategyFilter})`
                          : 'Analyze SL Sensitivity & Duration vs. Profit Factor for this session'
                      }>
                        <button
                          type="button"
                          onClick={() => onInspectSlSensitivity(session.id, sessionStrategyFilter)}
                          className="h-8 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-semibold text-dim hover:text-accent hover:border-accent/35 bg-surface/60 border border-border/50 transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0 sm:ml-auto"
                          aria-label="Inspect SL sensitivity and duration for this session"
                        >
                          <SlidersHorizontal size={11} className="shrink-0" />
                          <span className="sm:hidden">SL &amp; Dur</span>
                          <span className="hidden sm:inline">SL &amp; Duration</span>
                        </button>
                      </Tooltip>
                    )}
                    {hasSessionFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setSessionStrategyFilter('ALL');
                          setSessionSymbolFilter('ALL');
                          setSessionFilterQuery('');
                          setSessionSearchOpen(false);
                        }}
                        className="h-8 sm:h-7 px-2 rounded-lg text-[11px] font-semibold text-red hover:bg-red/10 border border-red/30 transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                        aria-label="Reset session filters"
                      >
                        <RotateCcw size={11} className="shrink-0" />
                        <span>Reset</span>
                      </button>
                    )}
                  </div>
                );
              })()}

              {/* Collapsible Session Trade Filter Drawer */}
              {showSessionFilters && (availableSessionStrategies.length > 1 || availableSessionSymbols.length > 1 || availableSessionCombos.length > 1) && (() => {
                const hasSessionFilter = sessionStrategyFilter !== 'ALL' || sessionSymbolFilter !== 'ALL';
                const q = sessionFilterQuery.trim().toLowerCase();
                const activeTabItemsCount = sessionFilterTab === 'strategy'
                  ? availableSessionStrategies.length
                  : sessionFilterTab === 'symbol'
                    ? availableSessionSymbols.length
                    : availableSessionCombos.length;
                const filteredStrategyItems = q
                  ? availableSessionStrategies.filter(st => st.label.toLowerCase().includes(q))
                  : availableSessionStrategies;
                const filteredSymbolItems = q
                  ? availableSessionSymbols.filter(sym => sym.symbol.toLowerCase().includes(q))
                  : availableSessionSymbols;
                const filteredComboItems = q
                  ? availableSessionCombos.filter(cb => cb.strategy.toLowerCase().includes(q) || cb.symbol.toLowerCase().includes(q))
                  : availableSessionCombos;

                return (
                  <div className="bg-surface/50 border border-border/50 rounded-xl p-3 flex flex-col gap-2.5">
                    {sessionSearchOpen && activeTabItemsCount > 5 ? (
                      <InlineSearchBar
                        size="sm"
                        value={sessionFilterQuery}
                        onChange={setSessionFilterQuery}
                        onClose={() => setSessionSearchOpen(false)}
                        placeholder={
                          sessionFilterTab === 'strategy'
                            ? 'Filter strategies in session...'
                            : sessionFilterTab === 'symbol'
                              ? 'Filter symbols in session...'
                              : 'Filter strategy or symbol pair...'
                        }
                        ariaLabel="Search session filter options"
                        clearAriaLabel="Clear session filter search"
                        testId="session-filter-search-expanded-bar"
                        doneTestId="session-filter-search-done-btn"
                      />
                    ) : (
                      <div className="flex items-center gap-1.5 w-full flex-wrap">
                        <div className="flex-1 sm:flex-initial grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 rounded-xl bg-background/70 border border-border/50 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              setSessionFilterTab('strategy');
                              setSessionFilterQuery('');
                              setSessionSearchOpen(false);
                            }}
                            aria-pressed={sessionFilterTab === 'strategy'}
                            aria-label="Filter session by strategy"
                            className={cn(
                              "relative overflow-hidden min-h-[32px] sm:min-h-[28px] px-2 sm:px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors duration-200 ease-[var(--ease-out-expo)] cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap",
                              sessionFilterTab === 'strategy' ? "text-white" : "text-dim hover:text-text"
                            )}
                          >
                            {sessionFilterTab === 'strategy' && (
                              <MotionSegmentedPill layoutId={`session-filter-tab-${session.id}`} className="rounded-lg bg-accent shadow-xs z-0" />
                            )}
                            <span className="relative z-10 flex items-center gap-1">
                              <span>Strategy</span>
                              <span className="font-mono text-[10px] opacity-80 tabular-nums">{availableSessionStrategies.length}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSessionFilterTab('symbol');
                              setSessionFilterQuery('');
                              setSessionSearchOpen(false);
                            }}
                            aria-pressed={sessionFilterTab === 'symbol'}
                            aria-label="Filter session by symbol"
                            className={cn(
                              "relative overflow-hidden min-h-[32px] sm:min-h-[28px] px-2 sm:px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors duration-200 ease-[var(--ease-out-expo)] cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap",
                              sessionFilterTab === 'symbol' ? "text-white" : "text-dim hover:text-text"
                            )}
                          >
                            {sessionFilterTab === 'symbol' && (
                              <MotionSegmentedPill layoutId={`session-filter-tab-${session.id}`} className="rounded-lg bg-accent shadow-xs z-0" />
                            )}
                            <span className="relative z-10 flex items-center gap-1">
                              <span>Symbol</span>
                              <span className="font-mono text-[10px] opacity-80 tabular-nums">{availableSessionSymbols.length}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSessionFilterTab('combo');
                              setSessionFilterQuery('');
                              setSessionSearchOpen(false);
                            }}
                            aria-pressed={sessionFilterTab === 'combo'}
                            aria-label="Filter session by strategy and symbol together"
                            className={cn(
                              "relative overflow-hidden min-h-[32px] sm:min-h-[28px] px-2 sm:px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors duration-200 ease-[var(--ease-out-expo)] cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap",
                              sessionFilterTab === 'combo' ? "text-white" : "text-dim hover:text-text"
                            )}
                          >
                            {sessionFilterTab === 'combo' && (
                              <MotionSegmentedPill layoutId={`session-filter-tab-${session.id}`} className="rounded-lg bg-accent shadow-xs z-0" />
                            )}
                            <span className="relative z-10 flex items-center gap-1">
                              <span className="sm:hidden">Pairs</span>
                              <span className="hidden sm:inline">Strategy + Symbol</span>
                              <span className="font-mono text-[10px] opacity-80 tabular-nums">{availableSessionCombos.length}</span>
                            </span>
                          </button>
                        </div>

                        {activeTabItemsCount > 5 && (
                          <InlineSearchTrigger
                            size="sm"
                            value={sessionFilterQuery}
                            onOpen={() => setSessionSearchOpen(true)}
                            onClear={() => setSessionFilterQuery('')}
                            ariaLabel="Search session filter options"
                            clearAriaLabel="Clear session filter search"
                            title="Filter session breakdown"
                            testId="session-filter-search-open-btn"
                            className="sm:ml-auto"
                          />
                        )}
                      </div>
                    )}

                    {hasSessionFilter && (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-accent/8 border border-accent/25 text-[11px] font-mono tabular-nums">
                        <div className="flex items-center gap-x-2 gap-y-0.5 flex-wrap min-w-0 text-text">
                          <span className="text-dim whitespace-nowrap">Active:</span>
                          {sessionStrategyFilter !== 'ALL' && <span className="font-semibold text-accent whitespace-nowrap">{sessionStrategyFilter}</span>}
                          {sessionSymbolFilter !== 'ALL' && <span className="font-semibold text-text whitespace-nowrap">{sessionSymbolFilter}</span>}
                        </div>
                        <span className="text-dim shrink-0">
                          {filteredTrades.length} {filteredTrades.length === 1 ? 'trade' : 'trades'}
                          {avgDuration > 0 ? ` · Avg ${formatDuration(avgDuration)}` : ''}
                        </span>
                      </div>
                    )}

                    <div className={cn(
                      "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5",
                      activeTabItemsCount > 6 && "max-h-[210px] overflow-y-auto pr-0.5 touch-pan-y"
                    )}>
                      {sessionFilterTab === 'strategy' && (
                        filteredStrategyItems.length > 0 ? filteredStrategyItems.map(st => {
                          const isSelected = sessionStrategyFilter === st.label && sessionSymbolFilter === 'ALL';
                          return (
                            <button
                              key={st.label}
                              type="button"
                              onClick={() => {
                                if (isSelected) {
                                  setSessionStrategyFilter('ALL');
                                  setSessionSymbolFilter('ALL');
                                } else {
                                  setSessionStrategyFilter(st.label);
                                  setSessionSymbolFilter('ALL');
                                }
                              }}
                              aria-pressed={isSelected}
                              className={cn(
                                "min-h-[44px] px-2.5 py-1.5 rounded-lg border text-left transition-all flex items-center justify-between gap-2 cursor-pointer min-w-0",
                                isSelected
                                  ? "bg-accent/12 border-accent text-text"
                                  : "bg-background/55 border-border/50 text-text/90 hover:border-accent/40"
                              )}
                            >
                              <div className="min-w-0 flex-1 flex flex-col">
                                <span className={cn("text-xs font-semibold truncate strategy-name", isSelected && "text-accent")}>{st.label}</span>
                                <span className="text-[10.5px] font-mono text-dim tabular-nums truncate">
                                  {st.count} {st.count === 1 ? 'trade' : 'trades'}
                                </span>
                              </div>
                              <span className={cn("text-xs font-mono font-bold tabular-nums shrink-0", pnlClass(st.pnl))}>
                                {st.pnl > 0 ? `+${fmtUSD(st.pnl)}` : fmtUSD(st.pnl)}
                              </span>
                            </button>
                          );
                        }) : (
                          <div className="col-span-full py-3 text-center text-xs text-dim">No strategies matching "{sessionFilterQuery}"</div>
                        )
                      )}

                      {sessionFilterTab === 'symbol' && (
                        filteredSymbolItems.length > 0 ? filteredSymbolItems.map(sym => {
                          const isSelected = sessionSymbolFilter === sym.symbol && sessionStrategyFilter === 'ALL';
                          return (
                            <button
                              key={sym.symbol}
                              type="button"
                              onClick={() => {
                                if (isSelected) {
                                  setSessionSymbolFilter('ALL');
                                  setSessionStrategyFilter('ALL');
                                } else {
                                  setSessionSymbolFilter(sym.symbol);
                                  setSessionStrategyFilter('ALL');
                                }
                              }}
                              aria-pressed={isSelected}
                              className={cn(
                                "min-h-[44px] px-2.5 py-1.5 rounded-lg border text-left transition-all flex items-center justify-between gap-2 cursor-pointer min-w-0",
                                isSelected
                                  ? "bg-accent/12 border-accent text-text"
                                  : "bg-background/55 border-border/50 text-text/90 hover:border-accent/40"
                              )}
                            >
                              <div className="min-w-0 flex-1 flex flex-col">
                                <span className={cn("text-xs font-mono font-semibold truncate", isSelected && "text-accent")}>{sym.symbol}</span>
                                <span className="text-[10.5px] font-mono text-dim tabular-nums truncate">{sym.count} {sym.count === 1 ? 'trade' : 'trades'}</span>
                              </div>
                              <span className={cn("text-xs font-mono font-bold tabular-nums shrink-0", pnlClass(sym.pnl))}>
                                {sym.pnl > 0 ? `+${fmtUSD(sym.pnl)}` : fmtUSD(sym.pnl)}
                              </span>
                            </button>
                          );
                        }) : (
                          <div className="col-span-full py-3 text-center text-xs text-dim">No symbols matching "{sessionFilterQuery}"</div>
                        )
                      )}

                      {sessionFilterTab === 'combo' && (
                        filteredComboItems.length > 0 ? filteredComboItems.map(cb => {
                          const isSelected = sessionStrategyFilter === cb.strategy && sessionSymbolFilter === cb.symbol;
                          return (
                            <button
                              key={cb.key}
                              type="button"
                              onClick={() => {
                                if (isSelected) {
                                  setSessionStrategyFilter('ALL');
                                  setSessionSymbolFilter('ALL');
                                } else {
                                  setSessionStrategyFilter(cb.strategy);
                                  setSessionSymbolFilter(cb.symbol);
                                }
                              }}
                              aria-pressed={isSelected}
                              className={cn(
                                "min-h-[44px] px-2.5 py-1.5 rounded-lg border text-left transition-all flex items-center justify-between gap-2 cursor-pointer min-w-0",
                                isSelected
                                  ? "bg-accent/12 border-accent text-text"
                                  : "bg-background/55 border-border/50 text-text/90 hover:border-accent/40"
                              )}
                            >
                              <div className="min-w-0 flex-1 flex flex-col">
                                <span className={cn("text-xs font-semibold truncate", isSelected && "text-accent")}>{cb.symbol} · {cb.strategy}</span>
                                <span className="text-[10.5px] font-mono text-dim tabular-nums truncate">{cb.count} {cb.count === 1 ? 'trade' : 'trades'}</span>
                              </div>
                              <span className={cn("text-xs font-mono font-bold tabular-nums shrink-0", pnlClass(cb.pnl))}>
                                {cb.pnl > 0 ? `+${fmtUSD(cb.pnl)}` : fmtUSD(cb.pnl)}
                              </span>
                            </button>
                          );
                        }) : (
                          <div className="col-span-full py-3 text-center text-xs text-dim">No pairs matching "{sessionFilterQuery}"</div>
                        )
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Collapsible Session Equity Curve */}
              {showSessionEquity && curve.length >= 2 && (
                <div className="bg-surface/40 border border-border/30 rounded-xl p-3 sm:p-4 overflow-hidden [contain:layout_style]">
                  <React.Suspense fallback={<ChartPanelSkeleton height={260} />}>
                    <EquityCurve
                      data={curve}
                      height={160}
                      avgR={avgR}
                      totalR={totalR}
                      rCount={rCount}
                      totalTrades={filteredTrades.length}
                    />
                  </React.Suspense>
                </div>
              )}

              {/* Collapsible Session Extremes: Top 5 Wins & Top 5 Losses */}
              {showSessionExtremes && (sessionTopWins.length > 0 || sessionTopLosses.length > 0) && (
                <div className="bg-surface/40 border border-border/50 rounded-xl p-3 flex flex-col gap-2.5">
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <div className="text-[9.5px] font-bold uppercase tracking-wider text-green flex items-center justify-between">
                        <span>Top Wins</span>
                        <span>PnL ($)</span>
                      </div>
                      {sessionTopWins.length === 0 ? (
                        <div className="p-2.5 bg-background/20 rounded-lg text-center text-[10px] text-dim uppercase">No wins recorded</div>
                      ) : (
                        sessionTopWins.map((t, idx) => (
                          <button
                            key={t.id || `session-win-${idx}`}
                            type="button"
                            onClick={(e) => {
                              if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                              onInspectTrade?.(t);
                            }}
                            className="w-full min-h-[44px] text-left px-2.5 py-2 bg-surface/60 hover:bg-surface/80 border border-green/20 hover:border-green/40 rounded-lg flex items-center justify-between gap-2 transition-colors cursor-pointer touch-manipulation"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[10px] font-bold font-mono text-green tabular-nums shrink-0">#{idx + 1}</span>
                              <div className="flex flex-col min-w-0">
                                <span className="text-xs font-bold font-mono text-text truncate">{t.symbol} · {t.direction}</span>
                                <span className="text-[10px] text-dim font-mono tabular-nums truncate strategy-name">{strategyLabel(t)} · Peak +{Number(t.max_rr_achieved || 0).toFixed(1)}R</span>
                              </div>
                            </div>
                            <span className={cn("text-xs font-bold font-mono tabular-nums shrink-0", pnlClass(safeNum(t.pnl)))}>{fmtUSD(safeNum(t.pnl))}</span>
                          </button>
                        ))
                      )}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <div className="text-[9.5px] font-bold uppercase tracking-wider text-red flex items-center justify-between">
                        <span>Top Losses</span>
                        <span>PnL ($)</span>
                      </div>
                      {sessionTopLosses.length === 0 ? (
                        <div className="p-2.5 bg-background/20 rounded-lg text-center text-[10px] text-dim uppercase">No losses recorded</div>
                      ) : (
                        sessionTopLosses.map((t, idx) => (
                          <button
                            key={t.id || `session-loss-${idx}`}
                            type="button"
                            onClick={(e) => {
                              if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                              onInspectTrade?.(t);
                            }}
                            className="w-full min-h-[44px] text-left px-2.5 py-2 bg-surface/60 hover:bg-surface/80 border border-red/20 hover:border-red/40 rounded-lg flex items-center justify-between gap-2 transition-colors cursor-pointer touch-manipulation"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[10px] font-bold font-mono text-red tabular-nums shrink-0">#{idx + 1}</span>
                              <div className="flex flex-col min-w-0">
                                <span className="text-xs font-bold font-mono text-text truncate">{t.symbol} · {t.direction}</span>
                                <span className="text-[10px] text-dim font-mono tabular-nums truncate strategy-name">{strategyLabel(t)} · Exit {t.exit_rr !== undefined ? Number(t.exit_rr).toFixed(1) : '0.0'}R</span>
                              </div>
                            </div>
                            <span className="text-xs font-bold font-mono tabular-nums text-red shrink-0">{fmtUSD(safeNum(t.pnl))}</span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Collapsible Session R:R Calculator */}
              {showSessionRrCalc && filteredTrades && filteredTrades.length > 0 && (
                <React.Suspense fallback={<div className="h-14 rounded-xl bg-surface-2/40 animate-pulse" />}>
                  <RrWinRateCalculator trades={filteredTrades} startingBalance={session.balance || 10000} />
                </React.Suspense>
              )}

              {/* Trades List Surfaces Immediately (Paginated) */}
              {(() => {
                const tradePagination = paginateItems(filteredTrades, tradePage, SESSION_TRADES_PAGE_SIZE);
                return (
                  <>
                    <div ref={tradeListRef} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {tradePagination.totalItems === 0 ? (
                        <div className="col-span-full py-8 text-center text-[10.5px] text-dim font-semibold uppercase tracking-wider opacity-60">
                          {isCurrent ? 'No closed trades in the current session yet' : 'No trades recorded for this selection'}
                        </div>
                      ) : (
                        tradePagination.items.map((trade) => (
                          <TradeItem key={trade.id || `trade-${trade.entry_ts}-${trade.symbol || 'unknown'}`} trade={trade} session={session} showStrategy={true} onInspectTrade={onInspectTrade} />
                        ))
                      )}
                    </div>

                    <PaginationBar
                      page={tradePagination.page}
                      pageSize={tradePagination.pageSize}
                      totalItems={tradePagination.totalItems}
                      onPageChange={(nextPage) => {
                        setTradePage(nextPage);
                        if (tradeListRef.current && typeof tradeListRef.current.scrollIntoView === 'function') {
                          tradeListRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }
                      }}
                      testIdPrefix={`session-trades-pagination-${session.id}`}
                      className="pt-2 border-t border-border/20"
                    />
                  </>
                );
              })()}
            </div>
      </SmoothCollapse>
    </div>
  )
})
SessionGroup.displayName = 'SessionGroup'

export default SessionGroup;
