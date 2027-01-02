import React, { useEffect, useState } from 'react'
import { ShieldAlert, ChevronDown } from 'lucide-react'
import { cn } from '../ui/primitives'
import { SmoothCollapse } from '../ui/SmoothMotion'

const MAX_DISPLAY_REJECTIONS = 20
const MAX_DISPLAY_SIGNAL_MISSES = 5

const formatRejectionTs = (ts) => {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return '—'
  const iso = new Date(n).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

const formatRejectionTsTooltip = (ts) => {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return 'Historical candle time unavailable'
  const d = new Date(n)
  return `Candle time: ${d.toISOString()} (Local: ${d.toLocaleString()})`
}

const gateAccentClass = (gate) => {
  switch (gate) {
    case 'total_sl_guard':
    case 'total_risk_ceiling':
    case 'equity_depleted':
    case 'fee_drag':
    case 'sl_bounds':
      return 'text-red'
    case 'max_open_trades':
    case 'cooldown':
    case 'mtf_sync':
    case 'mtf_corr':
    case 'signal_score':
    case 'frequency_cap':
      return 'text-amber'
    default:
      return 'text-dim'
  }
}

export const BacktestRejectionsCard = React.memo(function BacktestRejectionsCard({ diagnostics }) {
  const gateRows = Array.isArray(diagnostics?.recentRejections)
    ? diagnostics.recentRejections.filter((r) => r?.gate !== 'scanner').slice(0, MAX_DISPLAY_REJECTIONS)
    : []
  const signalMissRows = Array.isArray(diagnostics?.recentSignalMisses)
    ? diagnostics.recentSignalMisses.slice(0, MAX_DISPLAY_SIGNAL_MISSES)
    : []
  const cap = Math.max(1, Number(diagnostics?.rejectionsCappedAt) || MAX_DISPLAY_REJECTIONS)
  const zeroEntries = Number(diagnostics?.entryFunnel?.entriesOpened ?? 0) === 0

  const [expanded, setExpanded] = useState(zeroEntries)
  const [activeTab, setActiveTab] = useState(gateRows.length > 0 ? 'gates' : 'signals')

  useEffect(() => {
    if (activeTab === 'gates' && gateRows.length === 0 && signalMissRows.length > 0) {
      setActiveTab('signals')
    } else if (activeTab === 'signals' && signalMissRows.length === 0 && gateRows.length > 0) {
      setActiveTab('gates')
    }
  }, [activeTab, gateRows.length, signalMissRows.length])

  useEffect(() => {
    if (zeroEntries) setExpanded(true)
  }, [zeroEntries])

  if (gateRows.length === 0 && signalMissRows.length === 0) return null

  const showingSignals = activeTab === 'signals'
  const visibleRows = showingSignals ? signalMissRows : gateRows
  const hasBothTabs = gateRows.length > 0 && signalMissRows.length > 0

  return (
    <div
      data-testid="bt-rejections-card"
      className="bg-surface border border-border rounded-2xl px-3.5 py-2.5 flex flex-col gap-1.5 min-w-0"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="min-h-11 md:min-h-0 flex items-center justify-between gap-2 text-left cursor-pointer group min-w-0"
      >
        <div className="flex items-center gap-2 min-w-0">
          <ShieldAlert size={14} className={cn('shrink-0', zeroEntries ? 'text-amber' : 'text-dim')} />
          <span className="text-xs sm:text-sm font-semibold text-text whitespace-nowrap">
            Latest Rejections
          </span>
          <span className="text-[11px] font-mono tabular-nums text-dim shrink-0">
            · {gateRows.length > 0 ? `${gateRows.length} / ${cap} max` : `${signalMissRows.length} signal miss${signalMissRows.length === 1 ? '' : 'es'}`}
          </span>
          {gateRows[0] && (
            <span className="hidden sm:inline text-[11px] font-mono tabular-nums text-dim truncate">
              · Latest: {gateRows[0].symbol} · {gateRows[0].reason}
            </span>
          )}
        </div>
        <ChevronDown
          size={13}
          className={cn(
            'text-dim group-hover:text-text transition-transform duration-200 shrink-0',
            expanded && 'rotate-180'
          )}
        />
      </button>

      <SmoothCollapse isOpen={expanded} duration={0.18}>
        <div className="pt-1.5 border-t border-border/40 flex flex-col gap-1.5">
          {hasBothTabs && (
            <div className="flex items-center gap-3 text-[11px] font-semibold pb-0.5">
              <button
                type="button"
                data-testid="bt-rejections-tab-gates"
                onClick={() => setActiveTab('gates')}
                className={cn(
                  'cursor-pointer transition-colors whitespace-nowrap',
                  !showingSignals ? 'text-text underline underline-offset-4 decoration-accent' : 'text-dim hover:text-text'
                )}
              >
                Gate / Risk ({gateRows.length})
              </button>
              <button
                type="button"
                data-testid="bt-rejections-tab-signals"
                onClick={() => setActiveTab('signals')}
                className={cn(
                  'cursor-pointer transition-colors whitespace-nowrap',
                  showingSignals ? 'text-text underline underline-offset-4 decoration-accent' : 'text-dim hover:text-text'
                )}
              >
                Signal misses ({signalMissRows.length})
              </button>
            </div>
          )}

          <div className="divide-y divide-border/35">
            {visibleRows.map((row, idx) => (
              <div
                key={`${row.ts}-${row.symbol}-${row.gate}-${idx}`}
                data-testid="bt-rejection-row"
                className="py-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-0.5 sm:gap-3 text-[11px] min-w-0"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    title={formatRejectionTsTooltip(row.ts)}
                    className="font-mono tabular-nums text-dim shrink-0"
                  >
                    {formatRejectionTs(row.ts)}
                  </span>
                  <span className="font-semibold text-text shrink-0">
                    {row.symbol}
                  </span>
                  {row.direction && (
                    <span
                      className={cn(
                        'font-mono font-semibold shrink-0',
                        row.direction === 'LONG' ? 'text-green' : 'text-red'
                      )}
                    >
                      {row.direction}
                    </span>
                  )}
                  <span className={cn('font-medium truncate', gateAccentClass(row.gate))}>
                    {row.reason}
                  </span>
                </div>
                {row.detail && (
                  <span className="font-mono tabular-nums text-dim shrink-0 sm:text-right truncate max-w-[260px]">
                    {row.detail}
                  </span>
                )}
              </div>
            ))}
          </div>

          <div className="text-[10px] font-mono text-dim/75 pt-0.5">
            {showingSignals
              ? `Historical candle time (UTC) · latest ${signalMissRows.length} signal misses (capped at ${MAX_DISPLAY_SIGNAL_MISSES} separately so gate rejections stay visible).`
              : `Historical candle time (UTC) · newest first · bounded ${cap}-entry ring buffer (post-signal, SL, sizing, risk & cap gates; scanner % & signal misses excluded).`}
          </div>
        </div>
      </SmoothCollapse>
    </div>
  )
})

export default BacktestRejectionsCard
