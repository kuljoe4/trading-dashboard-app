import React, { useState, useEffect, memo } from 'react'
import { Drawer } from 'vaul'
import { X, ArrowUpRight, ArrowDownRight, RefreshCw } from 'lucide-react'
import { cn, CopyButton, VisuallyHidden, ModalAlertTicker } from './ui/primitives'
import { TradeDetailContent } from './trade/TradeDetailContent'
import { shallow } from 'zustand/shallow'
import { useTradingStore } from '../store/trading'
import { useDelayedActive } from '../hooks/useDelayedActive'
import { isSimplifiedMode } from '../utils/viewMode.js'
import { SimplifiedTradeDetail } from './simplified/SimplifiedTradeDetail'
import { ViewModeSwitcher } from './ViewModeSwitcher'

export const TradeDetailModal = memo(({ trade, isOpen, onClose, onTradeClose, readOnly = false, embedded = false }) => {
  const [isClosing, setIsClosing] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const { addAlert, isThrottled, wsStatus, isSyncingOnResume, sessionActive, config, viewMode } = useTradingStore(state => ({
    addAlert: state.addAlert,
    isThrottled: state.isThrottled,
    wsStatus: state.wsStatus,
    isSyncingOnResume: state.isSyncingOnResume,
    sessionActive: state.sessionActive,
    config: state.config,
    viewMode: state.viewMode || 'full',
  }), shallow);

  const isResuming = isThrottled || wsStatus !== 'live' || isSyncingOnResume;
  const showDelayedResuming = useDelayedActive(sessionActive && isResuming, 1500);
  const showResumingFeedback = sessionActive && (wsStatus === 'error' || showDelayedResuming);

  useEffect(() => {
    if (!isOpen) return
    return () => {
      setConfirmClose(false)
    }
  }, [isOpen])

  if (!trade) return null

  const isLong = String(trade.direction || 'LONG').toUpperCase() === 'LONG'
  const simplified = isSimplifiedMode(viewMode)

  const handleForceClose = async (symbol) => {
    if (readOnly || !onTradeClose) return
    setIsClosing(true)
    try {
      await onTradeClose(symbol)
      addAlert({ level: 'info', title: 'Close Initiated', message: `Sending market close order for ${symbol} to Binance.` });
      onClose()
    } catch (e) {
      console.error('Failed to force close trade from modal:', e)
      addAlert({ level: 'error', title: 'Close Failed', message: `Could not close ${symbol}. Check logs for exchange error.` });
    } finally {
      setIsClosing(false)
    }
  }

  const innerBody = simplified ? (
              <div className="max-w-[680px] mx-auto">
                <div className="flex items-center justify-between gap-3 mb-6 sticky -top-2 bg-background/95 backdrop-blur-sm z-20 py-2.5 border-b border-border/40 min-w-0">
                  <div className="min-w-0 flex-1">
                    <h2 id="modal-title" className="text-lg font-bold tracking-tight text-text font-mono truncate">
                      {trade.symbol}
                    </h2>
                    {trade.strategy_label && (
                      <p className="text-xs text-dim truncate strategy-name mt-0.5">{trade.strategy_label}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <ViewModeSwitcher variant="popover" size="sm" showLabelsOnMobile />
                    <Drawer.Close asChild>
                      <button
                        type="button"
                        title="Close details"
                        aria-label="Close Details"
                        className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg border border-border/60 bg-surface/60 hover:bg-surface text-dim hover:text-text transition-colors active:scale-95 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
                      >
                        <X size={15} />
                      </button>
                    </Drawer.Close>
                  </div>
                </div>
                <SimplifiedTradeDetail
                  mode={viewMode}
                  trade={trade}
                  readOnly={readOnly}
                  onTradeClose={readOnly ? undefined : handleForceClose}
                  isClosing={isClosing}
                  confirmClose={confirmClose}
                  setConfirmClose={setConfirmClose}
                />
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 mb-2 sticky -top-2 bg-background/90 backdrop-blur-sm z-20 py-1.5 min-w-0 border-b border-border/20">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <div className={cn(
                      "w-7 h-7 rounded-lg flex items-center justify-center shrink-0",
                      isLong ? "bg-green/10 text-green" : "bg-red/10 text-red"
                    )}>
                      {isLong ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
                    </div>
                    <div className="flex flex-col min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <h2 id="modal-title" className="text-base font-black tracking-tighter truncate min-w-0">{trade.symbol}</h2>
                        <CopyButton value={trade.symbol} className="opacity-40 hover:opacity-100 shrink-0" />
                      </div>
                      <div className="flex items-center gap-1.5 text-[8px] md:text-[9px] font-black uppercase tracking-[0.2em] min-h-[14px] min-w-0 flex-wrap">
                        <span className={cn("font-bold font-mono tracking-wider shrink-0", isLong ? 'text-green' : 'text-red')}>
                          {trade.direction}
                        </span>
                        {trade.strategy_label && (
                          <>
                            <span className="text-dim/40 font-mono shrink-0">·</span>
                            <span className="text-dim/80 font-mono tracking-normal truncate strategy-name max-w-[140px] sm:max-w-[260px]">
                              via {trade.strategy_label}
                            </span>
                          </>
                        )}
                        {trade.strategy_label && config && (
                          <>
                            <span className="text-dim/40 font-mono shrink-0">·</span>
                            <span className="text-dim/60 font-mono text-[8px] uppercase tracking-wider shrink-0">
                              {trade.strategy_label === (config.strategy_label || 'Momentum Strategy') ? 'Base' : 'Variant'}
                            </span>
                          </>
                        )}
                        <span
                          aria-hidden={!showResumingFeedback}
                          title="Syncing feed"
                          className={cn(
                            "inline-flex items-center gap-1 text-accent font-mono tracking-normal shrink-0 transition-opacity duration-200",
                            showResumingFeedback ? "opacity-100" : "opacity-0 pointer-events-none"
                          )}
                        >
                          <RefreshCw size={9} className={showResumingFeedback ? "animate-spin" : ""} />
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <ViewModeSwitcher variant="popover" size="sm" showLabelsOnMobile />
                    <Drawer.Close asChild>
                      <button
                        type="button"
                        title="Close details"
                        className="p-1.5 shrink-0 hover:bg-white/5 rounded-xl transition-[background-color,color,transform] duration-150 text-dim hover:text-text active:scale-90 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
                        aria-label="Close Details"
                      >
                        <X size={15} />
                      </button>
                    </Drawer.Close>
                  </div>
                </div>
                <ModalAlertTicker />
                <TradeDetailContent
                  trade={trade}
                  isSyncing={showResumingFeedback}
                  onTradeClose={readOnly ? undefined : handleForceClose}
                  isClosing={isClosing}
                  confirmClose={confirmClose}
                  setConfirmClose={setConfirmClose}
                  layout="modal"
                />
              </>
            )

  if (embedded) {
    return innerBody
  }

  return (
    <Drawer.Root open={isOpen} onOpenChange={onClose} repositionInputs={false} noBodyStyles>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100]" />
        <Drawer.Content
          className={cn(
            "bg-background border-t border-border flex flex-col rounded-t-[32px] fixed inset-x-0 bottom-0 top-[3dvh] w-full max-w-full z-[101] focus:outline-none shadow-[0_-20px_50px_rgba(0,0,0,0.6)] lg:inset-x-auto lg:left-1/2 lg:-translate-x-1/2 lg:top-[4dvh] lg:bottom-[4dvh] lg:rounded-3xl lg:border lg:border-border/70 lg:shadow-[0_25px_80px_rgba(0,0,0,0.85)] h-auto overflow-hidden",
            simplified ? "lg:max-w-[760px]" : "lg:max-w-[1140px] xl:max-w-[1260px]"
          )}
        >
          {/* Drawer Handle */}
          <div className="pt-1.5 pb-1 bg-background rounded-t-[32px] lg:rounded-t-3xl flex flex-col items-center shrink-0">
            <div className="w-10 h-1 bg-border rounded-full" />
            <VisuallyHidden>
              <Drawer.Title>Trade Details for {trade.symbol}</Drawer.Title>
              <Drawer.Description id="modal-description">
                Detailed view of the trade for {trade.symbol}, including P&L and price levels.
              </Drawer.Description>
            </VisuallyHidden>
          </div>

          {/* Drawer scrollable content */}
          <div className="flex-1 min-h-0 w-full overflow-y-auto overflow-x-hidden no-scrollbar px-3 sm:px-5 pt-1.5 lg:px-6 lg:pt-3 pb-16 lg:pb-10 overscroll-contain" data-vaul-no-drag>
            {innerBody}
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  )
})
TradeDetailModal.displayName = 'TradeDetailModal'
