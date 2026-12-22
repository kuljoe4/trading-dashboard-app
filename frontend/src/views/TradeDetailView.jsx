import React, { useState, useEffect, useMemo } from 'react'
import { shallow } from 'zustand/shallow'
import { useTradingStore, normalizeTrade } from '../store/trading'
import {
  StatusBadge, PaperBadge, DemoBadge, LiveBadge, cn, CopyButton, ViewHeader
} from '../components/ui/primitives'
import { ChevronLeft, ArrowLeft, Activity, Clock } from 'lucide-react'
import { sessionAPI } from '../api/client'
import { useResourceFocus } from '../hooks/useResourceFocus'
import { TradeDetailContent } from '../components/trade/TradeDetailContent'
import { TradeDetailSkeleton } from '../components/ui/Skeletons'
import { formatDuration } from '../lib/formatters'
import { useNow } from '../hooks/useNow'
import { isSimplifiedMode } from '../utils/viewMode.js'
import { goBack } from '../utils/navigation.js'
import { SimplePageHeader } from '../components/simplified/SimplePageHeader'
import { SimplifiedTradeDetail } from '../components/simplified/SimplifiedTradeDetail'

const TradeDetailView = ({ tradeId }) => {
  const { activeTrade, wsStatus, updateStats, addAlert, config, viewMode } = useTradingStore(
    (state) => ({
      activeTrade: (state.activeTrades || []).find(t => t.id === tradeId || t.symbol === tradeId) || null,
      wsStatus: state.wsStatus,
      updateStats: state.updateStats,
      addAlert: state.addAlert,
      config: state.config,
      viewMode: state.viewMode || 'full',
    }),
    shallow
  )
  const [historicalTrade, setHistoricalTrade] = useState(null)
  const trade = activeTrade || historicalTrade
  const [hydrating, setHydrating] = useState(() => Boolean(tradeId && !activeTrade))
  const [isClosing, setIsClosing] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const now = useNow()

  const duration = useMemo(() => {
    if (!trade?.entry_ts) return '---'
    const start = new Date(trade.entry_ts).getTime()
    const end = trade.exit_ts ? new Date(trade.exit_ts).getTime() : now
    return formatDuration(Math.max(0, end - start))
  }, [trade?.entry_ts, trade?.exit_ts, now])

  // Lifecycle-scoped subscription contract
  useResourceFocus('trade', tradeId);

  useEffect(() => {
    if (!tradeId) {
      setHydrating(false);
      return;
    }
    let cancelled = false;
    setHydrating(true);
    // REST Hydration: Fetch immediate state (active OR persisted historical trade)
    sessionAPI.getTrade(tradeId).then(res => {
      if (cancelled) return;
      if (res.data) {
        if (res.data.status && res.data.status !== 'OPEN') {
          const normalized = normalizeTrade(res.data, null, false);
          if (normalized) setHistoricalTrade({ ...normalized, _is_full: true });
          return;
        }
        const currentState = useTradingStore.getState();
        // Map current active trades, replacing the hydrated one if it matches
        const nextTrades = currentState.activeTrades.map(t => {
          if (t.id === res.data.id || t.symbol === res.data.symbol) {
            const normalized = normalizeTrade(res.data, t, false);
            return normalized ? { ...t, ...normalized, _is_full: true } : { ...t, ...res.data, _is_full: true };
          }
          return t;
        });
        // If it wasn't in activeTrades yet and is OPEN, add it
        if (!nextTrades.some(t => t.id === res.data.id || t.symbol === res.data.symbol)) {
          const normalized = normalizeTrade(res.data, null, false);
          if (normalized) nextTrades.push({ ...normalized, _is_full: true });
        }
        updateStats({ activeTrades: nextTrades });
      }
    }).catch(() => {}).finally(() => {
      if (!cancelled) setHydrating(false);
    });
    return () => {
      cancelled = true;
    };
  }, [tradeId, updateStats]);

  if (!trade && hydrating) {
    return <TradeDetailSkeleton />;
  }

  const handleBack = () => goBack('#/trades')

  if (!trade) {
    if (isSimplifiedMode(viewMode)) {
      return (
        <div className={cn(
          'w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-28 lg:pb-16',
          viewMode === 'minimal' ? 'max-w-[720px]' : viewMode === 'focused' ? 'max-w-[960px]' : 'max-w-[880px]'
        )}>
          <SimplePageHeader
            title={tradeId || 'Trade'}
            subtitle="Not found"
            backAction={handleBack}
          />
          <div className="py-10 border-t border-b border-border/40 flex flex-col items-start gap-4">
            <p className="text-sm text-dim max-w-md">
              This position may have been closed or is still syncing from the backend.
            </p>
            <button
              type="button"
              onClick={handleBack}
              className="h-9 px-4 rounded-lg border border-border/70 bg-surface hover:bg-surface-elevated text-text text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Go Back</span>
            </button>
          </div>
        </div>
      )
    }
    return (
      <div className="max-w-[1200px] w-full min-w-0 mx-auto px-2.5 pt-2.5 sm:px-4 sm:pt-4 md:px-8 md:pt-8 pb-24">
        <ViewHeader
          title={tradeId || 'Trade Not Found'}
          subTitle="Unavailable"
          mobileOneRow
          backAction={handleBack}
        />
        <div className="min-h-[60vh] flex flex-col items-center justify-center p-8 text-center">
          <div className="w-16 h-16 rounded-full bg-surface border border-border flex items-center justify-center mb-6 text-dim/20">
            <Activity size={32} />
          </div>
          <h2 className="text-xl font-bold mb-2">Trade Not Found</h2>
          <p className="text-dim text-sm max-w-xs mb-8">This position may have been closed or is being synchronized from the backend.</p>
          <button
            type="button"
            onClick={handleBack}
            className="flex items-center gap-2 text-accent font-bold uppercase text-[11px] tracking-widest hover:underline cursor-pointer"
          >
            <ArrowLeft size={14} /> Go Back
          </button>
        </div>
      </div>
    )
  }

  const handleClose = async (symbol) => {
    setIsClosing(true)
    try {
      await sessionAPI.closeTrade(symbol)
      addAlert({ level: 'success', title: 'Liquidation Started', message: `Manual closure request for ${symbol} sent to exchange.` });
      goBack('#/trades')
    } catch (e) {
      addAlert({ level: 'error', title: 'Closure Failed', message: e?.response?.data?.message || e.message || 'Could not close position.' });
    } finally {
      setIsClosing(false)
    }
  }

  const isSyncing = wsStatus !== 'live' || !trade._is_full;
  const tradingMode = trade.paper_mode ? 'paper' : (trade.strategy_config?.trading_mode || 'live');
  const isVariant = trade && config && trade.strategy_label !== config.strategy_label;

  if (isSimplifiedMode(viewMode)) {
    return (
      <div className={cn(
        'w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-28 lg:pb-16',
        viewMode === 'minimal' ? 'max-w-[720px]' : viewMode === 'focused' ? 'max-w-[960px]' : 'max-w-[880px]'
      )}>
        <SimplePageHeader
          title={trade.symbol}
          subtitle={trade.strategy_label || undefined}
          backAction={handleBack}
        />
        <SimplifiedTradeDetail
          mode={viewMode}
          trade={trade}
          duration={duration}
          onTradeClose={handleClose}
          isClosing={isClosing}
          confirmClose={confirmClose}
          setConfirmClose={setConfirmClose}
        />
      </div>
    )
  }

  return (
    <div className="max-w-[1200px] w-full min-w-0 overflow-x-clip mx-auto px-2.5 pt-2.5 sm:px-4 sm:pt-4 md:px-8 md:pt-8 pb-36 sm:pb-36 md:pb-36 lg:pb-16">
      <ViewHeader
        title={trade.symbol}
        subTitle={`${trade.strategy_label} · ${duration}`}
        mobileOneRow
        backAction={handleBack}
      >
        <div className="flex items-center gap-1.5 sm:gap-2.5 h-8 flex-nowrap">
          {tradingMode === 'paper' && <PaperBadge />}
          {tradingMode === 'testnet' && <DemoBadge />}
          {tradingMode === 'live' && <LiveBadge />}
          {isVariant && (
            <span className="hidden xs:inline text-[10px] font-mono font-bold text-purple uppercase tracking-wider whitespace-nowrap">
              · Variant
            </span>
          )}
          <span className={cn("text-[10px] font-mono font-bold tracking-wider whitespace-nowrap", trade.direction === 'LONG' ? 'text-green' : 'text-red')}>
            · {trade.direction}
          </span>
          <div className="hidden sm:flex items-center gap-1.5 text-[10px] text-dim font-bold font-mono whitespace-nowrap">
            ID: {trade.id?.substring(0, 8)}
            <CopyButton value={trade.id} className="p-1" />
          </div>
        </div>
      </ViewHeader>

      <TradeDetailContent 
        trade={trade}
        isSyncing={isSyncing}
        onTradeClose={handleClose}
        isClosing={isClosing}
        confirmClose={confirmClose}
        setConfirmClose={setConfirmClose}
        layout="grid"
      />
    </div>
  )
}

export default TradeDetailView
