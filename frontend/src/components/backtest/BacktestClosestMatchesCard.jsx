import React, { useState } from 'react'
import { GitCompareArrows, ChevronDown } from 'lucide-react'
import { cn } from '../ui/primitives'
import { SmoothCollapse } from '../ui/SmoothMotion'
import { fmtUSD, pnlClass } from '../../lib/theme'

const INITIAL_VISIBLE = 6

const formatDuration = (days) => {
  const n = Number(days)
  if (!Number.isFinite(n) || n <= 0) return '14d'
  if (n === 365) return '1y'
  if (n === 730) return '2y'
  return `${n}d`
}

const formatSignedUsd = (v) => {
  const n = Number(v || 0)
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return '$0.00'
  return `${n > 0 ? '+' : '-'}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export const BacktestClosestMatchesCard = React.memo(function BacktestClosestMatchesCard({
  rankedRuns,
  currentRun,
  activeBaselineId,
  onSelectBaseline,
}) {
  const [expanded, setExpanded] = useState(() => typeof window === 'undefined' || !window.matchMedia('(max-width: 767px)').matches)
  const [showAll, setShowAll] = useState(false)

  if (!Array.isArray(rankedRuns) || rankedRuns.length === 0) return null

  const currentPnl = Number(currentRun?.result?.totalPnl ?? 0)
  const top = rankedRuns[0]
  const visible = showAll ? rankedRuns : rankedRuns.slice(0, INITIAL_VISIBLE)
  const remaining = Math.max(0, rankedRuns.length - visible.length)

  return (
    <div
      data-testid="bt-closest-matches-card"
      className="bg-surface border border-border rounded-2xl px-3.5 py-2.5 flex flex-col gap-1.5 min-w-0"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="min-h-11 md:min-h-0 flex items-center justify-between gap-2 text-left cursor-pointer group min-w-0"
      >
        <div className="flex items-center gap-2 min-w-0">
          <GitCompareArrows size={14} className="text-accent shrink-0" />
          <span className="text-xs sm:text-sm font-semibold text-text whitespace-nowrap">
            Closest Rule Matches
          </span>
          <span className="text-[11px] font-mono tabular-nums text-dim shrink-0">
            · {rankedRuns.length}
          </span>
          {top?.similarity && (
            <span className="hidden sm:inline text-[11px] font-mono tabular-nums text-dim truncate">
              · Top: {top.run.strategyLabel} ({top.similarity.score}% match)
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
        <div className="pt-1.5 border-t border-border/40 divide-y divide-border/40">
          {visible.map(({ run, similarity }) => {
            if (!run) return null
            const isSelected = Boolean(activeBaselineId && activeBaselineId === run.id)
            const pnl = Number(run.summary?.totalPnl ?? run.result?.totalPnl ?? 0)
            const pf = Number(run.summary?.profitFactor ?? run.result?.profitFactor ?? 0)
            const wr = Number(run.summary?.winRate ?? run.result?.winRate ?? 0)
            const dd = Number(run.summary?.maxDrawdownPct ?? run.result?.maxDrawdownPct ?? 0)
            const pnlDelta = currentPnl - pnl
            const scannerOn = run.useGlobalScanner !== undefined
              ? run.useGlobalScanner
              : run.config?.global_scanner_enabled !== false
            const ruleDiffs = Array.isArray(similarity?.configDiffs)
              ? similarity.configDiffs.filter((d) => d.key !== 'days' && d.key !== 'symbols')
              : []
            const shownDiffs = ruleDiffs.slice(0, 4)
            const extraDiffCount = Math.max(0, ruleDiffs.length - shownDiffs.length)

            return (
              <div
                key={run.id}
                data-testid="bt-closest-match-row"
                className={cn(
                  'py-2 px-2 -mx-2 rounded-lg flex flex-col lg:flex-row lg:items-center justify-between gap-2 transition-colors min-w-0',
                  isSelected ? 'bg-accent/10' : 'hover:bg-surface-elevated/40'
                )}
              >
                <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                    <span className="text-xs font-semibold text-text truncate strategy-name max-w-[300px]">
                      {run.strategyLabel}
                    </span>
                    {similarity && (
                      <span
                        className={cn(
                          'text-[10.5px] font-mono font-bold tabular-nums shrink-0',
                          similarity.tier === 'exact'
                            ? 'text-green'
                            : similarity.tier === 'close'
                              ? 'text-accent'
                              : 'text-dim'
                        )}
                      >
                        · {similarity.score}% match
                      </span>
                    )}
                    <span className="text-[10.5px] font-mono tabular-nums text-dim shrink-0">
                      · {formatDuration(run.days)} · {run.scanInterval || run.config?.scan_interval || '5m'} · {scannerOn ? 'Scan' : 'Direct'} · {run.symbols?.length || 0}p
                    </span>
                  </div>

                  <div className="text-[10.5px] font-mono text-dim leading-snug break-words">
                    {ruleDiffs.length === 0 ? (
                      <span className="text-green/90">Identical strategy &amp; setup rules</span>
                    ) : (
                      <>
                        {shownDiffs.map((d, idx) => (
                          <React.Fragment key={d.key}>
                            {idx > 0 && <span className="text-dim/50"> · </span>}
                            <span>{d.label}: </span>
                            <span className="text-dim/80">{d.before}</span>
                            <span className="text-accent"> → </span>
                            <span className="text-text font-medium">{d.after}</span>
                          </React.Fragment>
                        ))}
                        {extraDiffCount > 0 && (
                          <span className="text-dim/75"> · +{extraDiffCount} more</span>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between lg:justify-end gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 text-[11px] font-mono tabular-nums">
                    <div className="flex flex-col lg:items-end leading-tight">
                      <span className={cn('font-semibold', pnlClass(pnl))}>{fmtUSD(pnl)}</span>
                      <span className={cn('text-[9.5px]', pnlClass(pnlDelta))} title="Current run minus this baseline">
                        Δ {formatSignedUsd(pnlDelta)}
                      </span>
                    </div>
                    <span className="text-dim">{pf.toFixed(2)} PF</span>
                    <span className="text-dim hidden sm:inline">{wr.toFixed(1)}% WR</span>
                    <span className="text-dim hidden md:inline">{dd.toFixed(1)}% DD</span>
                  </div>

                  <button
                    type="button"
                    data-testid="bt-closest-match-compare-btn"
                    onClick={() => onSelectBaseline(isSelected ? null : run)}
                    className={cn(
                      'min-h-[28px] px-2.5 rounded-lg border text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors shrink-0',
                      isSelected
                        ? 'border-green/40 bg-green/15 text-green'
                        : 'border-border/70 bg-background/60 text-text hover:border-accent/50 hover:text-accent'
                    )}
                  >
                    {isSelected ? 'Comparing' : 'Compare'}
                  </button>
                </div>
              </div>
            )
          })}

          {remaining > 0 && (
            <div className="pt-2 flex justify-center">
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="text-[11px] font-semibold text-dim hover:text-accent cursor-pointer transition-colors"
              >
                Show {remaining} more match{remaining === 1 ? '' : 'es'}
              </button>
            </div>
          )}
        </div>
      </SmoothCollapse>
    </div>
  )
})

export default BacktestClosestMatchesCard
