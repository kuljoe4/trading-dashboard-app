// Derived display-only metrics. Never infer an edge from truncated or legacy ledgers.
export function summarizeBacktestLedger(result) {
  const trades = result?.trades
  const complete = Array.isArray(trades) && trades.length > 0 && trades.length === result.totalTrades
  if (!complete) return { sortino: null, maxLossStreak: null }
  const finite = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))
  let sortino = null
  if (trades.length > 1 && trades.every(t => finite(t.pnl_pct))) {
    const returns = trades.map(t => Number(t.pnl_pct))
    const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length
    const downside = Math.sqrt(returns.reduce((sum, value) => sum + Math.min(0, value) ** 2, 0) / returns.length)
    if (downside > 0) sortino = mean / downside
  }
  let maxLossStreak = null
  const timestamp = t => typeof t.exit_ts === 'number' ? t.exit_ts : Date.parse(t.exit_ts)
  if (trades.every(t => finite(t.pnl) && Number.isFinite(timestamp(t)))) {
    maxLossStreak = 0
    let streak = 0
    for (const trade of [...trades].sort((a, b) => timestamp(a) - timestamp(b))) {
      if (Number(trade.pnl) < 0) streak += 1
      else if (Number(trade.pnl) > 0) streak = 0
      maxLossStreak = Math.max(maxLossStreak, streak)
    }
  }
  return { sortino, maxLossStreak }
}
