import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeBacktestLedger } from '../utils/backtestOverview.js'

test('per-trade Sortino and consecutive losses use complete simulated close ledger', () => {
  const trades = [
    { exit_ts: 4, pnl: 20, pnl_pct: 2 },
    { exit_ts: 2, pnl: -10, pnl_pct: -1 },
    { exit_ts: 1, pnl: -10, pnl_pct: -1 },
    { exit_ts: 3, pnl: 0, pnl_pct: 0 },
    { exit_ts: 5, pnl: 30, pnl_pct: 3 },
  ]
  const result = summarizeBacktestLedger({ totalTrades: 5, trades })
  assert.equal(result.maxLossStreak, 2)
  assert.ok(Math.abs(result.sortino - 0.6 / Math.sqrt(2 / 5)) < 1e-12)
  assert.equal(trades[0].exit_ts, 4, 'never mutate ledger order')
})

test('missing or incomplete legacy ledgers never imply zero losses or zero risk', () => {
  assert.deepEqual(summarizeBacktestLedger({ totalTrades: 3, trades: [{ pnl: 5, pnl_pct: 1, exit_ts: 1 }] }), { sortino: null, maxLossStreak: null })
  assert.deepEqual(summarizeBacktestLedger({ totalTrades: 1, trades: [{ pnl: 5, pnl_pct: 1, exit_ts: 1 }] }), { sortino: null, maxLossStreak: 0 })
  assert.deepEqual(summarizeBacktestLedger({ totalTrades: 1, trades: [{ pnl: 5 }] }), { sortino: null, maxLossStreak: null })
})
