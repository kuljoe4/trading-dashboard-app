import React from 'react'
import { LayoutDashboard, List, ChartNoAxesCombined, Settings2, AlertTriangle, ChevronRight, History, BarChart3, Loader2 } from 'lucide-react'
import { cn, Tooltip } from '../ui/primitives'
import { fmtUSD, pnlClass } from '../../lib/theme'
import { formatRuntimeDuration } from '../../utils/streamProgress'

const sections = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'trades', label: 'Trades', icon: List },
  { id: 'analytics', label: 'Analytics', icon: ChartNoAxesCombined },
  { id: 'setup', label: 'Setup', icon: Settings2 },
]

const hasNumber = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
const formatNumber = (value, digits = 2) => hasNumber(value) ? Number(value).toFixed(digits) : '—'
const percent = value => hasNumber(value) ? `${Number(value) > 0 ? '+' : ''}${Number(value).toFixed(2)}%` : '—'
const money = value => hasNumber(value) ? fmtUSD(value) : '—'

export function BacktestMobileWorkspace({ active, onSelect, title, context, status, hasResults, savedCount, integrity, parity, isExecuting }) {
  const warningCount = integrity?.warnings?.length || 0
  return (
    <div data-testid="bt-mobile-workspace" className="md:hidden sticky top-[3px] z-30 bg-background/98 border-b border-border/70 px-1 pb-2 pt-2 backdrop-blur-xl flex flex-col gap-2 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="font-semibold tracking-wide uppercase text-dim">Backtest · Simulation</span>
        <div className="flex items-center gap-1.5">
          <span className={cn('font-semibold rounded-md px-2 py-0.5', isExecuting ? 'bg-accent/15 text-accent' : 'bg-surface text-text')}>{status}</span>
          <button type="button" data-testid="bt-workspace-runs" onClick={() => onSelect('runs')}
            aria-current={active === 'runs' ? 'page' : undefined}
            className={cn('min-h-11 px-2 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 focus-visible:ring-2 focus-visible:ring-accent',
              active === 'runs' ? 'border-accent bg-accent/15 text-text' : 'border-border text-dim hover:text-text')}>
            <History size={14} aria-hidden="true" />Runs <span className="tabular-nums">({savedCount})</span>
          </button>
        </div>
      </div>
      <div>
        <h2 className="text-base font-bold leading-snug text-text strategy-name break-words">{title}</h2>
        <p className="text-xs text-dim mt-1 leading-snug">{context}</p>
      </div>
      <nav aria-label="Backtest workspace" className="grid grid-cols-4 gap-1 rounded-xl bg-surface border border-border/70 p-1">
        {sections.map(({ id, label, icon: Icon }) => {
          return (
            <button key={id} type="button" aria-current={active === id ? 'page' : undefined}
              data-testid={`bt-workspace-${id}`} onClick={() => onSelect(id)}
              className={cn('min-h-12 min-w-0 px-1 flex flex-col items-center justify-center gap-1 text-[11px] font-semibold rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                active === id ? 'bg-accent/15 text-text ring-1 ring-inset ring-accent/70' : 'text-dim hover:text-text hover:bg-background')}>
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
            </button>
          )
        })}
      </nav>
      {hasResults && (warningCount > 0 || !parity) && (
        <button type="button" onClick={() => onSelect('analytics')} data-testid="bt-mobile-integrity-link"
          className={cn('min-h-11 text-left px-2.5 py-1.5 rounded-lg border flex items-center gap-2 text-xs font-medium',
            integrity?.hasHighSeverity ? 'border-red/35 bg-red/10 text-red' : 'border-amber/35 bg-amber/10 text-amber')}>
          <AlertTriangle size={15} className="shrink-0" aria-hidden="true" />
          <span className="flex-1 min-w-0">{warningCount ? `${warningCount} integrity warning${warningCount === 1 ? '' : 's'}` : 'Legacy replay limitations'}{warningCount && !parity ? ' · Legacy replay' : ''}</span>
          <span className="shrink-0">Review</span><ChevronRight size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

// Desktop uses the same workspace state as mobile, with a horizontal navigation
// bar and a deliberate escape hatch for users who prefer the full scrolling report.
export function BacktestDesktopWorkspace({ active, onSelect, allSections, onToggleAll, title, context, status, savedCount, hasResults, integrity, parity, isExecuting }) {
  const warningCount = integrity?.warnings?.length || 0
  const tabs = [sections[3], ...sections.slice(0, 3), { id: 'runs', label: 'Runs', icon: History }]
  return <div data-testid="bt-desktop-workspace" className="hidden md:flex sticky top-[3px] z-30 bg-background/95 backdrop-blur-xl border border-border rounded-xl p-2 flex-col gap-1.5 min-w-0 md:@container/workspace">
    <div className="grid grid-cols-1 @min-[980px]/workspace:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 min-w-0">
      <div className="min-w-0">
        <h2 className="text-sm font-bold text-text whitespace-normal [overflow-wrap:anywhere] leading-snug">{title}</h2>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-dim">
          <span className="font-semibold text-text">{status}</span>
          <p>{context}</p>
        </div>
      </div>
      <nav aria-label="Desktop Backtest workspace" className="grid grid-cols-5 gap-0.5 rounded-lg p-0.5 bg-surface border border-border/60 min-w-0">
        {tabs.map(({id,label,icon:Icon}) => <button key={id} type="button"
          data-testid={`bt-desktop-${id}`} aria-current={!allSections && active===id ? 'page' : undefined}
          onClick={()=>onSelect(id)} className={cn('min-h-8 min-w-0 px-1 rounded-md flex items-center justify-center flex-wrap gap-x-1 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-accent', !allSections && active===id ? 'bg-accent/15 text-text ring-1 ring-inset ring-accent/60' : 'text-dim hover:text-text hover:bg-background')}>
          <Icon size={14} aria-hidden="true" className="shrink-0" />{label}{id==='runs' && <span className="tabular-nums">({savedCount})</span>}
        </button>)}
      </nav>
    </div>
    {hasResults && <div className="flex flex-wrap justify-end items-center gap-1.5">
      {Boolean(warningCount || !parity) && <button type="button" onClick={()=>onSelect('analytics')}
        data-testid="bt-desktop-integrity-link" className={cn('flex-1 min-w-0 text-left min-h-7 px-2 py-1 rounded-md border inline-flex items-center gap-2 text-xs',integrity?.hasHighSeverity?'border-red/35 bg-red/10 text-red':'border-amber/35 bg-amber/10 text-amber')}>
        <AlertTriangle size={14} className="shrink-0" /><span className="min-w-0">{warningCount ? `${warningCount} integrity warning${warningCount===1?'':'s'}` : 'Legacy replay limitations'}{warningCount && !parity ? ' · Legacy replay' : ''}</span><span className="ml-auto font-semibold shrink-0">Review</span><ChevronRight size={14} className="shrink-0"/>
      </button>}
      <button type="button" aria-pressed={allSections} onClick={onToggleAll}
        data-testid="bt-desktop-all" className={cn('min-h-7 rounded-md border px-3 text-xs font-semibold shrink-0 focus-visible:ring-2 focus-visible:ring-accent', allSections ? 'bg-accent/15 border-accent/50 text-text' : 'border-border text-dim hover:text-text')}>
        All sections
      </button>
    </div>}
  </div>
}

function MiniMetric({ label, value, detail, color, tooltip }) {
  return <Tooltip content={tooltip}><div tabIndex={0} className="min-w-0 py-2.5 px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent">
    <div className="text-xs font-medium text-dim">{label}</div>
    <div className={cn('font-mono tabular-nums text-lg font-bold break-words mt-0.5', color || 'text-text')}>{value}</div>
    {detail && <div className="text-xs text-dim leading-snug">{detail}</div>}
  </div></Tooltip>
}

export function BacktestMobileOverview({ result, ledger, onSelect }) {
  return (
    <section aria-label="Backtest performance summary" className="md:hidden bg-surface rounded-2xl border border-border/65 min-w-0 overflow-hidden" data-testid="bt-mobile-summary">
      <div className="p-3.5 grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-3 items-start">
        <div className="min-w-0">
          <div className="text-xs text-dim font-medium">Net return</div>
          <div className={cn('text-2xl min-[380px]:text-3xl font-mono font-bold tabular-nums tracking-tight mt-1 break-words', hasNumber(result.totalPnl) && pnlClass(result.totalPnl))}>{money(result.totalPnl)}</div>
          <span className={cn('text-sm font-semibold tabular-nums', hasNumber(result.pnlPct) && pnlClass(result.pnlPct))}>{percent(result.pnlPct)}</span>
          <div className="text-xs text-dim mt-1">Start {money(result.startingBalance)}</div>
        </div>
        <div tabIndex={0} className="min-w-0 bg-background/70 rounded-xl px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <Tooltip content="Largest peak-to-trough equity decline during the simulation."><div className="text-xs text-dim font-medium">Max drawdown</div></Tooltip>
          <div className="font-mono text-xl font-bold text-red tabular-nums break-words mt-1">{hasNumber(result.maxDrawdownPct) ? `${Math.abs(Number(result.maxDrawdownPct)).toFixed(2)}%` : '—'}</div>
          <div className="text-xs text-dim break-words mt-1">{money(result.maxDrawdown)}</div>
        </div>
      </div>
      <div className="grid grid-cols-2 divide-x divide-border/60 border-y border-border/60">
        <MiniMetric label="Profit factor" value={formatNumber(result.profitFactor)} tooltip="Gross wins divided by gross losses." />
        <MiniMetric label="Win rate" value={hasNumber(result.winRate) ? `${Number(result.winRate).toFixed(1)}%` : '—'} detail={hasNumber(result.totalTrades) ? `${result.totalTrades} trades` : undefined} tooltip="Share of simulated trades closed in profit." />
      </div>
      <div className="grid grid-cols-2 divide-x divide-border/60">
        <MiniMetric label="Sharpe" value={formatNumber(result.sharpeRatio)} detail="Per-trade" tooltip="Mean per-trade return divided by standard deviation; not annualized." />
        <MiniMetric label="Sortino" value={formatNumber(ledger.sortino)} detail="Per-trade" tooltip="Mean per-trade return divided by downside deviation, using the complete ledger and a zero target. Not annualized; unavailable when there is no downside or data is incomplete." />
      </div>
      <div className="border-t border-border/60 flex items-center justify-between gap-2 px-3 py-1.5">
        <div className="min-w-0"><div className="text-xs text-dim">Longest losing streak</div><div className="text-base font-semibold tabular-nums text-text">{ledger.maxLossStreak === null ? '—' : `${ledger.maxLossStreak} trade${ledger.maxLossStreak === 1 ? '' : 's'}`}</div></div>
        <button type="button" className="min-h-11 px-2 text-xs font-semibold text-accent-light flex items-center gap-1" onClick={() => onSelect('analytics')}>Review &amp; export <ChevronRight size={14} /></button>
      </div>
    </section>
  )
}


// Secondary measurements reuse the existing result fields, without duplicating the
// overview or treating absent legacy fields as measured zeros.
export function BacktestMobileEconomics({ result, avgR, rCount }) {
  const rows = [
    ['Closed wins / losses', hasNumber(result.wins) && hasNumber(result.losses) ? `${result.wins} / ${result.losses}` : '—', 'Count of winning and losing simulated trades.'],
    ['Average win', money(result.avgWin), 'Average P&L of positive trades.'],
    ['Average loss', money(result.avgLoss), 'Average loss on negative trades.'],
    ['Expectancy', money(result.expectancy), 'Average expected P&L per simulated trade.'],
    ['Average R', rCount > 0 ? `${avgR.toFixed(2)}R` : '—', 'Average realized R-multiple across trades with risk metadata.'],
    ['Exchange fees', hasNumber(result.totalFees) ? money(-Math.abs(Number(result.totalFees))) : '—', 'Simulated exchange fees deducted.'],
    ['Simulation runtime', hasNumber(result.executionTimeMs) ? formatRuntimeDuration(result.executionTimeMs) : '—', 'Time taken to run the simulation.'],
  ]
  return (
    <section className="md:hidden bg-surface border border-border/65 rounded-xl p-3.5 min-w-0" aria-label="Trade economics">
      <h3 className="font-semibold text-sm text-text">Trade economics</h3>
      <dl className="mt-2 divide-y divide-border/50">
        {rows.map(([label, value, tip]) => <Tooltip key={label} content={tip}>
          <div tabIndex={0} className="min-h-10 flex items-center justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <dt className="text-xs text-dim">{label}</dt>
            <dd className="text-xs text-text font-mono tabular-nums font-semibold text-right min-w-0 break-words">{value}</dd>
          </div>
        </Tooltip>)}
      </dl>
    </section>
  )
}


const emptyCopy = {
  overview: ['No backtest result yet', 'Run a simulation to see your returns, drawdown, Sharpe, Sortino and equity curve.'],
  trades: ['No simulated trades yet', 'Run or reopen a backtest to inspect its trades, exits and symbol performance.'],
  analytics: ['No analytics yet', 'Run or reopen a backtest to see monthly performance, cost and replay diagnostics.'],
  runs: ['No saved backtests yet', 'Results are saved on this device after a simulation completes.'],
}

export function BacktestMobileEmptyState({ pane, loading, savedCount, onSelect, onOpenLatest }) {
  const [heading, description] = emptyCopy[pane] || emptyCopy.overview
  const Icon = loading ? Loader2 : pane === 'runs' ? History : BarChart3
  return <section className="bg-surface rounded-2xl border border-border p-5 md:p-8 text-center flex flex-col items-center gap-3 min-w-0" data-testid="bt-mobile-empty-state" aria-live="polite">
    <div className="bg-accent/10 text-accent rounded-xl p-3"><Icon size={24} aria-hidden="true" className={loading ? 'animate-spin' : undefined} /></div>
    <h3 className="text-base font-bold text-text">{loading ? 'Checking saved backtests…' : heading}</h3>
    <p className="text-sm text-dim leading-relaxed">{loading ? 'Results saved on this device will appear here. You can set up a new test while this loads.' : description}</p>
    {!loading && savedCount > 0 && pane !== 'runs' && <button type="button" onClick={onOpenLatest} className="min-h-11 w-full md:max-w-xs bg-accent/15 text-accent-light border border-accent/40 rounded-xl font-semibold text-sm">Open latest result</button>}
    <button type="button" onClick={() => onSelect('setup')} className="min-h-11 w-full md:max-w-xs bg-accent text-on-accent rounded-xl font-semibold text-sm">Configure backtest</button>
    {pane !== 'runs' && savedCount > 0 && <button type="button" onClick={() => onSelect('runs')} className="min-h-11 w-full md:max-w-xs border border-border rounded-xl text-sm font-semibold text-text">Browse saved runs ({savedCount})</button>}
  </section>
}
