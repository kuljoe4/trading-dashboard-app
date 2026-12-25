import React, { useState } from 'react'
import { cn } from './ui/primitives'
import { SmoothCollapse } from './ui/SmoothMotion'
import { fmtUSD, pnlClass } from '../lib/theme'
import {
  GitCompareArrows, ArrowUpRight, ArrowDownRight, Minus, Copy, Check, X, ChevronDown, AlertTriangle
} from 'lucide-react'

const VERDICT_TONE = {
  improved: 'text-green',
  regressed: 'text-red',
  mixed: 'text-amber',
  comparable: 'text-dim',
}

export const BacktestDiffCard = ({
  comparison,
  onCopyDiff,
  onClear,
  copiedDiff = false,
}) => {
  const [showConfigChanges, setShowConfigChanges] = useState(true)
  const [showPairImpact, setShowPairImpact] = useState(false)

  if (!comparison) return null

  const headlineMetrics = comparison.metrics.slice(0, 6)
  const hasConfigDiffs = Array.isArray(comparison.configDiffs) && comparison.configDiffs.length > 0
  const hasPairDiffs = Array.isArray(comparison.pairDiffs) && comparison.pairDiffs.length > 0

  return (
    <div
      data-testid="bt-results-diff-card"
      className="bg-surface border border-accent/35 rounded-2xl p-3.5 sm:p-4 flex flex-col gap-3 min-w-0 overflow-hidden"
    >
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-border/50 min-w-0">
        <div className="flex items-start sm:items-center gap-2 min-w-0">
          <GitCompareArrows size={15} className="text-accent shrink-0 mt-0.5 sm:mt-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap text-xs sm:text-sm font-bold text-text min-w-0">
              <span className="truncate max-w-[160px] sm:max-w-[220px] text-dim font-medium" title={comparison.baselineLabel}>
                {comparison.baselineLabel}
              </span>
              <span aria-hidden="true" className="text-dim/60">→</span>
              <span className="truncate max-w-[180px] sm:max-w-[240px]" title={comparison.currentLabel}>
                {comparison.currentLabel}
              </span>
              <span aria-hidden="true" className="text-dim/50">·</span>
              <span className={cn('text-xs font-bold whitespace-nowrap', VERDICT_TONE[comparison.verdict] || 'text-dim')}>
                {comparison.verdictLabel}
              </span>
              {comparison.ruleMatch && Number.isFinite(comparison.ruleMatch.score) && (
                <>
                  <span aria-hidden="true" className="text-dim/50">·</span>
                  <span
                    data-testid="bt-diff-rule-match"
                    className={cn(
                      'text-[11px] font-mono font-semibold tabular-nums whitespace-nowrap',
                      comparison.ruleMatch.tier === 'exact'
                        ? 'text-green'
                        : comparison.ruleMatch.tier === 'close'
                          ? 'text-accent'
                          : 'text-dim'
                    )}
                    title={comparison.ruleMatch.diffSummary}
                  >
                    {comparison.ruleMatch.score}% rule match
                  </span>
                </>
              )}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-dim truncate mt-0.5">
              {comparison.summaryText}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onCopyDiff && (
            <button
              type="button"
              data-testid="bt-copy-diff-btn"
              onClick={onCopyDiff}
              className="min-h-[30px] px-2.5 rounded-lg border border-border/70 bg-background/60 hover:border-accent/50 hover:text-accent text-[11px] font-semibold text-text inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
            >
              {copiedDiff ? <Check size={12} className="text-green" /> : <Copy size={12} />}
              <span>{copiedDiff ? 'Copied Diff' : 'Copy Diff'}</span>
            </button>
          )}
          {onClear && (
            <button
              type="button"
              data-testid="bt-clear-diff-btn"
              onClick={onClear}
              aria-label="Close results comparison"
              className="min-h-[30px] px-2 rounded-lg border border-border/70 bg-background/60 hover:border-red/40 hover:text-red text-[11px] font-semibold text-dim inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
            >
              <X size={12} />
              <span className="hidden sm:inline">Close</span>
            </button>
          )}
        </div>
      </div>

      {/* Comparability Notice (only when test conditions differ) */}
      {Array.isArray(comparison.warnings) && comparison.warnings.length > 0 && (
        <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-amber/10 border border-amber/25 text-[11px] text-amber min-w-0">
          <AlertTriangle size={12} className="shrink-0" />
          <span className="truncate">{comparison.warnings.join(' · ')}</span>
        </div>
      )}

      {/* 6-Metric Before -> After Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 min-w-0">
        {headlineMetrics.map((m) => {
          const isUp = m.direction === 'improved'
          const isDown = m.direction === 'regressed'
          return (
            <div
              key={m.id}
              className="rounded-xl border border-border/50 bg-background/45 px-2.5 py-2 flex flex-col gap-0.5 min-w-0"
            >
              <span className="text-[10.5px] text-dim font-medium truncate">{m.label}</span>
              <span className="text-xs sm:text-sm font-mono font-bold tabular-nums text-text truncate">
                {m.afterShort}
              </span>
              <div className="flex items-center justify-between gap-1 text-[10.5px] font-mono tabular-nums min-w-0">
                <span className={cn(
                  'inline-flex items-center gap-0.5 font-semibold truncate',
                  isUp ? 'text-green' : isDown ? 'text-red' : 'text-dim'
                )}>
                  {isUp ? <ArrowUpRight size={11} className="shrink-0" /> : isDown ? <ArrowDownRight size={11} className="shrink-0" /> : <Minus size={10} className="shrink-0" />}
                  <span className="truncate">{m.deltaShort}</span>
                </span>
                <span className="text-dim/80 truncate text-[10px]" title={`Baseline: ${m.beforeFormatted}`}>
                  was {m.beforeShort}
                </span>
              </div>
            </div>
          )
        })}
      </div>

      {/* What Changed (Config & Setup Diff) */}
      {hasConfigDiffs ? (
        <div className="border-t border-border/40 pt-2 flex flex-col gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => setShowConfigChanges((v) => !v)}
            aria-expanded={showConfigChanges}
            className="flex items-center justify-between gap-2 text-left text-[11px] font-semibold text-dim hover:text-text cursor-pointer"
          >
            <span>Strategy &amp; Setup Changes ({comparison.configDiffs.length})</span>
            <ChevronDown size={13} className={cn('transition-transform duration-200', showConfigChanges && 'rotate-180')} />
          </button>
          <SmoothCollapse isOpen={showConfigChanges} duration={0.18}>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 text-[11px] pt-1">
              {comparison.configDiffs.map((item) => (
                <div key={item.key} className="flex items-baseline gap-1.5 min-w-0">
                  <span className="text-dim shrink-0">{item.label}:</span>
                  <span className="font-mono text-dim/80 truncate">{item.before}</span>
                  <span aria-hidden="true" className="text-accent shrink-0">→</span>
                  <span className="font-mono font-semibold text-text truncate">{item.after}</span>
                </div>
              ))}
            </div>
          </SmoothCollapse>
        </div>
      ) : (
        <div className="border-t border-border/40 pt-2 text-[11px] text-dim">
          Identical strategy &amp; setup rules
        </div>
      )}

      {/* Per-Pair Impact Diff */}
      {hasPairDiffs && (
        <div className="border-t border-border/40 pt-2 flex flex-col gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => setShowPairImpact((v) => !v)}
            aria-expanded={showPairImpact}
            className="flex items-center justify-between gap-2 text-left text-[11px] font-semibold text-dim hover:text-text cursor-pointer"
          >
            <span>Pair Impact ({comparison.pairDiffs.length} pairs)</span>
            <ChevronDown size={13} className={cn('transition-transform duration-200', showPairImpact && 'rotate-180')} />
          </button>
          <SmoothCollapse isOpen={showPairImpact} duration={0.18}>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 pt-1 max-h-[190px] overflow-y-auto">
              {comparison.pairDiffs.slice(0, 12).map((p) => (
                <div
                  key={p.symbol}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/40 bg-background/40 px-2.5 py-1.5 text-[11px] font-mono tabular-nums min-w-0"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-bold text-text truncate">{p.symbol.replace(/USDT$/, '')}</span>
                    {p.status !== 'shared' && (
                      <span className="text-[9.5px] font-sans text-dim">{p.status === 'added' ? 'new' : 'removed'}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-dim text-[10px]">{fmtUSD(p.beforePnl)} → {fmtUSD(p.afterPnl)}</span>
                    <span className={cn('font-bold', pnlClass(p.pnlDelta))}>
                      {p.pnlDelta > 0 ? '+' : ''}{fmtUSD(p.pnlDelta)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </SmoothCollapse>
        </div>
      )}
    </div>
  )
}
