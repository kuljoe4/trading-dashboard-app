import { sanitizeSessionConfig } from '../api/client.js';

const CLOSED_TRADE_LIMIT = 100;
const OMIT_KEYS = new Set([
  'strategyvariants', 'headers', 'request', 'response', 'authorization',
  'cookie', 'setcookie', 'password', 'passphrase', 'credentials', 'token',
  'accesstoken', 'refreshtoken', 'authtoken', 'idtoken', 'signature',
  'userid', 'accountid', 'email', 'privatekey', 'apikey', 'apisecret',
  'secret', 'secretkey', 'clientsecret', 'sessiontoken',
  'constructor', 'prototype', 'proto',
]);

function redactText(value) {
  return value
    .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
    .replace(/(["']?\b(?:api[_ -]?key|api[_ -]?secret|secret[_ -]?key|access[_ -]?token|refresh[_ -]?token|auth[_ -]?token|token|password|passphrase|authorization|signature|cookie)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:Bearer\s+)?[^\s,;&}"']+)/gi, '$1[redacted]');
}

// Copy only plain diagnostic values. Keep signal gates and nested snapshots,
// but never bundle credentials, HTTP objects, unrelated variants or cycles.
function safeValue(value, ancestors = new Set(), depth = 0) {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'bigint') return String(value);
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (typeof value !== 'object') return undefined;
  if (depth > 24 || ancestors.has(value)) return '[omitted nested value]';
  ancestors.add(value);
  let result;
  if (Array.isArray(value)) {
    result = value.map(item => safeValue(item, ancestors, depth + 1));
  } else {
    result = Object.create(null);
    for (const [key, item] of Object.entries(value)) {
      const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (OMIT_KEYS.has(normalized) || /(?:apikey|apisecret|password|privatekey|secretkey|accesstoken|refreshtoken)$/.test(normalized)) continue;
      result[key] = safeValue(item, ancestors, depth + 1);
    }
  }
  ancestors.delete(value);
  return result;
}

function configSnapshot(config) {
  if (!config) return null;
  const { strategy_variants: _variants, ...isolated } = config;
  // A legacy strategy may hold serialized params. Parse first so redacting a
  // credential value cannot invalidate the JSON and discard the real settings.
  if (typeof isolated.signal_params === 'string') {
    try { isolated.signal_params = JSON.parse(isolated.signal_params); }
    catch { isolated.signal_params = {}; }
  }
  return safeValue(sanitizeSessionConfig(safeValue(isolated)));
}

function marketSnapshot(candidate) {
  if (!candidate || !candidate.symbol || candidate.symbol === '---') return null;
  // The sparkline is not diagnostic history; retain candle counts, signal
  // details (including recent histogram/gates), ranks and evaluation metadata.
  const { ohlc_history, history, snapshotConfig, ...rest } = candidate;
  return {
    ...safeValue(rest),
    ...(snapshotConfig ? { snapshotConfig: configSnapshot(snapshotConfig) } : {}),
    sparklineBars: ohlc_history?.length ?? history?.length ?? null,
  };
}

function decisionSnapshot(item) {
  const { details, ...rest } = item;
  // Engine logs can include raw transport metadata; the visible reason already
  // contains their diagnostic message. Synthetic rule/decision details remain.
  const isRawLog = details && (typeof details.msg === 'string' || typeof details.message === 'string');
  return {
    ...rest,
    ...(details && !isRawLog ? { details } : {}),
  };
}

/** Point-in-time copy of the selected strategy, not the global store or DOM. */
export function buildStrategyDetailDiagnostic({
  strategyLabel, isVariant = false, config, inspectedConfig, runtime = {},
  view = {}, focusedCandidate, candidates = [], watchlist = {}, pipeline = {},
  rules, timeframes = [], narrative, performance = {}, positions = [],
  closedTrades = [], decisionReasons = [], loadedLogCount = 0,
  capturedAt = new Date(),
} = {}) {
  const payload = {
    schema: 'momentum_strategy_detail_diagnostic_v1',
    capturedAt: capturedAt.toISOString(),
    strategy: { label: strategyLabel || 'Strategy', kind: isVariant ? 'variant' : 'base' },
    scope: {
      source: 'Currently loaded Strategy Details data (all tabs, regardless of filters)',
      historyLimit: CLOSED_TRADE_LIMIT,
      loadedClosedTrades: closedTrades.length,
      includedClosedTrades: Math.min(CLOSED_TRADE_LIMIT, closedTrades.length),
      loadedEngineLogs: loadedLogCount,
      decisionCount: decisionReasons.length,
      notes: [
        'Logs reflect the locally loaded cache, including shared scanner diagnostics associated with this strategy. Missing logs are not evidence of no decisions.',
        'Closed trade history is limited to the first 100 loaded records; all loaded candidates and open positions are included.',
        'Sensitive credential fields and HTTP metadata are omitted; review account and trade information before sharing.',
      ],
    },
    runtime,
    view,
    configuration: configSnapshot(config),
    ...(inspectedConfig && inspectedConfig !== config ? { inspectedConfiguration: configSnapshot(inspectedConfig) } : {}),
    focus: { candidate: marketSnapshot(focusedCandidate) },
    scanner: { ...watchlist, candidateCount: candidates.length, candidates: candidates.map(marketSnapshot).filter(Boolean) },
    pipeline,
    rules,
    timeframes,
    narrative,
    performance,
    positions,
    closedTrades: closedTrades.slice(0, CLOSED_TRADE_LIMIT),
    decisions: decisionReasons.map(decisionSnapshot),
  };
  return safeValue(payload);
}

export function formatStrategyDetailDiagnostic(options) {
  return JSON.stringify(buildStrategyDetailDiagnostic(options), null, 2);
}

/** A portable filename with the same UTC timestamp as the captured payload. */
export function strategyDiagnosticFilename(label, capturedAt = new Date()) {
  const slug = String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '').slice(0, 80) || 'strategy';
  const timestamp = capturedAt.toISOString().replace(/[:.]/g, '-');
  return `${slug}_diagnostic_${timestamp}.json`;
}
