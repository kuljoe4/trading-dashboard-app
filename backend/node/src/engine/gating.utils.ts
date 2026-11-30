export const STRATEGY_GATING_STATES = new Set<string>([
  'max_trades',
  'sl_guard',
  'max_trades_period',
  'max_trades_24h',
  'sleeping',
  'risk_pct',
  'tod_risk',
  'risk',
]);

export function isGatingState(gateState?: string | null): boolean {
  return Boolean(gateState && STRATEGY_GATING_STATES.has(gateState));
}

export function isStrategyWideGateReason(reason?: string | null): boolean {
  if (!reason) return false;
  if (reason.includes('Max open trades for') || reason.includes('Single trade risk')) {
    return false;
  }
  return (
    reason.includes('Rolling 24h limit') ||
    reason.includes('Max trades per period') ||
    reason.includes('max open trades') ||
    reason.includes('Total SL') ||
    reason.includes('Total risk') ||
    reason.includes('Risk ceiling') ||
    reason.includes('Historical performance') ||
    reason.includes('Trade spacing active')
  );
}
