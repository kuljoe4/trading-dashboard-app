import { safeNum } from '../../lib/theme'
import { extractTradeR } from '../../lib/analytics'

export const price = (value) => {
  if (value == null || isNaN(Number(value))) return 'None'
  const n = Number(value)
  return n >= 100 ? `$${n.toFixed(2)}` : `$${n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`
}

export const strategyLabel = (item = {}) => item.strategy_label || item.strategyLabel || item.config?.strategy_label || item.strategy_config?.strategy_label || 'Momentum Strategy'

export const buildCurve = (trades = []) => {
  const safeTrades = Array.isArray(trades) ? trades : [];
  const len = safeTrades.length;
  const result = new Array(len);
  let pnl = 0;
  let cumR = 0;
  for (let i = len - 1; i >= 0; i--) {
    const trade = safeTrades[i];
    pnl += safeNum(trade.pnl);
    const rVal = extractTradeR(trade);
    if (rVal !== null) cumR += rVal;
    result[len - 1 - i] = {
      ts: trade.exit_ts || trade.entry_ts || trade.createdAt,
      pnl,
      cumR: Number(cumR.toFixed(2)),
      ...(rVal !== null ? { r: Number(rVal.toFixed(2)) } : {}),
    };
  }
  return result;
}

export const parseTradeTsMs = (val) => {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return 0;
    const ms = val < 1e11 ? val * 1000 : val;
    return ms >= 946684800000 ? ms : 0; // >= 2000-01-01
  }
  const num = Number(val);
  if (Number.isFinite(num) && num > 0) {
    const ms = num < 1e11 ? num * 1000 : num;
    return ms >= 946684800000 ? ms : 0;
  }
  const parsed = new Date(val).getTime();
  return Number.isFinite(parsed) && parsed >= 946684800000 ? parsed : 0;
};
