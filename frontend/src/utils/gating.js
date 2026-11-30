export const GATING_STATES = new Set([
  'max_trades',
  'sl_guard',
  'max_trades_period',
  'max_trades_24h',
  'sleeping',
  'risk_pct',
  'tod_risk',
  'risk',
]);

export function isGatingState(gateState) {
  return Boolean(gateState && GATING_STATES.has(gateState));
}

export function formatGateBadgeLabel(gateState) {
  switch (gateState) {
    case 'sleeping':
      return 'SLEEPING';
    case 'max_trades':
      return 'MAX SLOTS';
    case 'max_trades_24h':
      return '24H LIMIT';
    case 'max_trades_period':
      return 'PACE LIMIT';
    case 'sl_guard':
      return 'SL GUARD';
    case 'risk_pct':
      return 'RISK CAP';
    case 'tod_risk':
      return 'QUIET HR';
    default:
      return 'GATED';
  }
}

export function formatGateWaitDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return '';
  }
  if (seconds >= 3600) {
    const hours = seconds / 3600;
    return `${hours >= 10 ? hours.toFixed(1) : hours.toFixed(1)}h`;
  }
  if (seconds > 60) {
    return `${Math.ceil(seconds / 60)}m`;
  }
  return `${Math.ceil(seconds)}s`;
}
