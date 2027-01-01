import React from 'react';
import { Loader2 } from 'lucide-react';
import { fmtUSD, pnlClass, safeNum } from '../../lib/theme';
import { price as fmtPrice } from '../../lib/formatters';
import { cn } from '../ui/utils';
import { useTradingStore } from '../../store/trading';

/**
 * Serene Trade Detail content for 95% Minimal, 90% Clean, and 70% Focused modes
 * (used in both TradeDetailView and TradeDetailModal).
 */
export const SimplifiedTradeDetail = ({
  mode = 'minimal',
  trade,
  duration = null,
  readOnly = false,
  onTradeClose,
  isClosing = false,
  confirmClose = false,
  setConfirmClose,
}) => {
  const setViewMode = useTradingStore((s) => s.setViewMode);
  if (!trade) return null;

  const isMinimal = mode === 'minimal';
  const isFocused = mode === 'focused';
  const isLong = String(trade.direction || 'LONG').toUpperCase() === 'LONG';
  const isClosed = Boolean(readOnly || trade.exit_ts || (trade.status && trade.status !== 'OPEN'));
  const pnl = safeNum(trade.pnl);
  const entry = Number(trade.entry_price || 0);
  const currentOrExit = Number(isClosed ? (trade.exit_price || trade.current_price || 0) : (trade.current_price || trade.mark_price || trade.last_price || 0));
  const sl = Number(trade.current_sl ?? trade.sl_price ?? 0);
  const tp = Number(trade.tp_price || 0);
  const riskUsd = Math.abs(Number(trade.initial_risk_usdt || trade.risk_usdt || 0));
  const rr = riskUsd > 0 ? pnl / riskUsd : null;
  const qty = Number(trade.qty ?? trade.quantity ?? trade.position_size ?? 0);
  const exitReason = trade.exit_reason || trade.close_reason || null;

  const pctMove = entry > 0 && currentOrExit > 0
    ? (isLong ? ((currentOrExit - entry) / entry) * 100 : ((entry - currentOrExit) / entry) * 100)
    : null;

  return (
    <div data-testid="simplified-trade-detail" data-view-mode={mode} className="flex flex-col gap-6">
      {/* P&L Focal Anchor */}
      <section aria-label="Trade performance" className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2 text-xs text-dim">
          <span className={cn('font-semibold font-mono', isLong ? 'text-green' : 'text-red')}>
            {isMinimal ? (isLong ? 'L' : 'S') : (isLong ? 'Long' : 'Short')}
          </span>
          {!isMinimal && (
            <>
              <span aria-hidden="true" className="text-border">·</span>
              <span>{isClosed ? 'Closed' : 'Open'}</span>
            </>
          )}
          {duration && (
            <>
              <span aria-hidden="true" className="text-border">·</span>
              <span className="font-mono tabular-nums">{duration}</span>
            </>
          )}
        </div>

        <div className={cn('text-3xl sm:text-4xl font-bold font-mono tabular-nums tracking-tight', pnlClass(pnl))}>
          {fmtUSD(pnl)}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm font-mono tabular-nums">
          {pctMove !== null && (
            <span className={cn(pctMove >= 0 ? 'text-green' : 'text-red')}>
              {pctMove >= 0 ? '+' : ''}{pctMove.toFixed(2)}%
            </span>
          )}
          {isFocused && rr !== null && (
            <>
              {pctMove !== null && <span aria-hidden="true" className="text-border">·</span>}
              <span className={cn('font-semibold', rr >= 0 ? 'text-green' : 'text-red')}>
                {rr >= 0 ? '+' : ''}{rr.toFixed(2)}R
              </span>
            </>
          )}
        </div>
      </section>

      {/* Core Price Levels — Flat Hairline Rows */}
      <section aria-label="Key price levels" className="divide-y divide-border/35 border-t border-b border-border/40">
        {entry > 0 && (
          <div className="py-3 flex items-center justify-between gap-4">
            <span className="text-xs text-dim">Entry</span>
            <span className="text-sm font-mono font-semibold tabular-nums text-text">{fmtPrice(entry)}</span>
          </div>
        )}
        {currentOrExit > 0 && (
          <div className="py-3 flex items-center justify-between gap-4">
            <span className="text-xs text-dim">{isClosed ? 'Exit' : 'Now'}</span>
            <span className="text-sm font-mono font-semibold tabular-nums text-text">{fmtPrice(currentOrExit)}</span>
          </div>
        )}
        {sl > 0 && (
          <div className="py-3 flex items-center justify-between gap-4">
            <span className="text-xs text-dim">SL</span>
            <span className="text-sm font-mono font-semibold tabular-nums text-text">{fmtPrice(sl)}</span>
          </div>
        )}
        {!isMinimal && tp > 0 && (
          <div className="py-3 flex items-center justify-between gap-4">
            <span className="text-xs text-dim">TP</span>
            <span className="text-sm font-mono font-semibold tabular-nums text-text">{fmtPrice(tp)}</span>
          </div>
        )}
        {isFocused && riskUsd > 0 && (
          <div className="py-3 flex items-center justify-between gap-4">
            <span className="text-xs text-dim">Max Entry Risk</span>
            <span className="text-sm font-mono font-semibold tabular-nums text-text">${riskUsd.toFixed(2)}</span>
          </div>
        )}
        {isFocused && qty > 0 && (
          <div className="py-3 flex items-center justify-between gap-4">
            <span className="text-xs text-dim">Size</span>
            <span className="text-sm font-mono font-semibold tabular-nums text-text">{qty}</span>
          </div>
        )}
        {!isMinimal && trade.strategy_label && (
          <div className="py-3 flex items-center justify-between gap-4">
            <span className="text-xs text-dim">Strategy</span>
            <span className="text-sm font-medium text-text truncate strategy-name">{trade.strategy_label}</span>
          </div>
        )}
        {isFocused && isClosed && exitReason && (
          <div className="py-3 flex items-center justify-between gap-4">
            <span className="text-xs text-dim">Reason</span>
            <span className="text-sm font-medium text-text truncate">{exitReason}</span>
          </div>
        )}
      </section>

      {/* Close Action (Open Trades Only) */}
      {!isClosed && !readOnly && onTradeClose && (
        <div className="flex flex-wrap items-center gap-2.5">
          {confirmClose ? (
            <>
              <button
                type="button"
                disabled={isClosing}
                aria-label={`Confirm market close ${trade.symbol}`}
                onClick={() => onTradeClose(trade.symbol)}
                className="h-9 px-4 rounded-lg bg-red hover:bg-red/90 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-red focus-visible:outline-none"
              >
                {isClosing && <Loader2 size={14} className="animate-spin" />}
                <span>Confirm</span>
              </button>
              <button
                type="button"
                disabled={isClosing}
                onClick={() => setConfirmClose?.(false)}
                className="h-9 px-4 rounded-lg border border-border/70 bg-surface hover:bg-surface-elevated text-text text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              aria-label={`Close ${trade.symbol} position`}
              onClick={() => setConfirmClose?.(true)}
              className="h-9 px-4 rounded-lg border border-red/35 bg-red/10 hover:bg-red/20 text-red text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-red focus-visible:outline-none"
            >
              Close
            </button>
          )}
        </div>
      )}

      {isFocused && (
        <div>
          <button
            type="button"
            onClick={() => setViewMode('full')}
            className="text-xs font-medium text-dim hover:text-text transition-colors cursor-pointer"
          >
            Full view
          </button>
        </div>
      )}
    </div>
  );
};
