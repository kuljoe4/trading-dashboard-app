/**
 * Normalizes NDJSON streaming progress payloads from Backtest, Market Replay,
 * and Smart Auto-Optimizer endpoints into a consistent UI model.
 *
 * Accepts both `pct` (backend canonical field) and `percent` (legacy/initial field)
 * so UI progress meters never stall at 0%.
 */

export const clampProgressPct = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(100, num));
};

export const formatElapsedDuration = (ms) => {
  const safe = Number(ms);
  if (!Number.isFinite(safe) || safe <= 0) return '0.0s';
  if (safe < 60000) return `${(safe / 1000).toFixed(1)}s`;
  const mins = Math.floor(safe / 60000);
  const secs = Math.floor((safe % 60000) / 1000);
  return `${mins}m ${secs}s`;
};

/**
 * Formats a completed simulation/execution runtime in human-friendly units:
 * - < 1s: milliseconds (e.g. "420ms")
 * - 1s–59.9s: tenths of a second (e.g. "12.4s")
 * - 1m–59m 59s: minutes & seconds (e.g. "2m 14s", or "2m" when exact)
 * - >= 1h: hours & minutes (e.g. "1h 4m")
 */
export const formatRuntimeDuration = (ms) => {
  const safe = Number(ms);
  if (!Number.isFinite(safe) || safe <= 0) return '0ms';
  if (safe < 1000) return `${Math.round(safe)}ms`;
  if (safe < 60000) {
    const secs = safe / 1000;
    if (secs >= 59.95) return '1m';
    return `${secs.toFixed(1)}s`;
  }
  const totalSecs = Math.round(safe / 1000);
  if (totalSecs < 3600) {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
};

export const formatEtaDuration = (etaMs) => {
  const safe = Number(etaMs);
  if (!Number.isFinite(safe) || safe <= 400) return '';
  if (safe < 60000) return `~${Math.max(1, Math.ceil(safe / 1000))}s left`;
  const mins = Math.floor(safe / 60000);
  const secs = Math.ceil((safe % 60000) / 1000);
  return secs > 0 ? `~${mins}m ${secs}s left` : `~${mins}m left`;
};

/**
 * Generates a human-readable live ticker message from structured progress fields
 * when the stream frame does not supply an explicit `message`.
 */
export const buildProgressTickerMessage = (raw, fallback = 'Processing simulation…') => {
  if (!raw || typeof raw !== 'object') return fallback;
  if (typeof raw.message === 'string' && raw.message.trim()) {
    return raw.message.trim();
  }

  const phase = String(raw.phase || '').toLowerCase();

  // Smart Auto-Optimizer phases
  if (phase === 'preparing') {
    const total = Number(raw.totalIterations) || 0;
    return total > 0 ? `Generating ${total} randomized strategy variations…` : 'Preparing strategy candidates…';
  }
  if (phase === 'evaluating') {
    const iter = Number(raw.iteration) || 0;
    const total = Number(raw.totalIterations) || 0;
    const name = raw.candidateName ? ` · ${raw.candidateName}` : '';
    const tf = raw.candidateInterval ? ` (${raw.candidateInterval})` : '';
    if (iter > 0 && total > 0) {
      return `Testing ${iter}/${total}${name}${tf}…`;
    }
    return `Evaluating strategy variations${name}…`;
  }
  if (phase === 'ranking') {
    const valid = Number(raw.validCount) || 0;
    return valid > 0
      ? `Ranking top strategies from ${valid} qualified candidate${valid === 1 ? '' : 's'}…`
      : 'Ranking top strategies…';
  }

  // Backtest / Market Replay phases
  const symbolsDone = Number(raw.symbolsDone) || 0;
  const symbolsTotal = Number(raw.symbolsTotal) || 0;
  const barsProcessed = Number(raw.barsProcessed) || 0;
  const barsTotal = Number(raw.barsTotal) || 0;
  const tradesClosed = Number(raw.tradesClosed) || 0;
  const openPositions = Number(raw.openPositions) || 0;
  const interval = raw.interval ? ` · ${raw.interval}` : '';

  if (phase === 'fetching' || phase === 'init') {
    if (raw.symbol && symbolsTotal > 0) {
      const idx = Math.min(symbolsTotal, symbolsDone < symbolsTotal ? symbolsDone + 1 : symbolsTotal);
      return `Fetching ${raw.symbol} (${idx}/${symbolsTotal})${interval}…`;
    }
    if (raw.symbol) {
      return `Loading historical candles · ${raw.symbol}${interval}…`;
    }
    if (symbolsTotal > 0) {
      return `Fetching ${symbolsDone}/${symbolsTotal} pairs${interval}…`;
    }
    return 'Loading historical candles…';
  }

  if (phase === 'simulating') {
    if (barsTotal > 0) {
      const openSuffix = openPositions > 0 ? `, ${openPositions} open` : '';
      return `Replaying ${barsProcessed.toLocaleString()}/${barsTotal.toLocaleString()} candles · ${tradesClosed} closed${openSuffix}`;
    }
    return 'Simulating strategy across candles…';
  }

  if (phase === 'finalizing') {
    return tradesClosed > 0
      ? `Finalizing equity curve & metrics (${tradesClosed} trades)…`
      : 'Finalizing equity curve & metrics…';
  }

  return fallback;
};

export const normalizeStreamProgress = (raw, fallbackMessage = 'Processing simulation…') => {
  if (!raw || typeof raw !== 'object') {
    return {
      phase: 'init',
      pct: 0,
      message: fallbackMessage,
      symbol: null,
      interval: null,
      symbolsDone: 0,
      symbolsTotal: 0,
      barsProcessed: 0,
      barsTotal: 0,
      tradesClosed: 0,
      openPositions: 0,
      runningPnl: null,
      iteration: 0,
      totalIterations: 0,
      candidateName: null,
      validCount: 0,
      bestScore: null,
      elapsedMs: 0,
      etaMs: null,
    };
  }

  const rawPct = raw.pct !== undefined && raw.pct !== null ? raw.pct : raw.percent;

  return {
    phase: raw.phase || 'init',
    pct: clampProgressPct(rawPct),
    message: buildProgressTickerMessage(raw, fallbackMessage),
    symbol: raw.symbol || null,
    interval: raw.interval || raw.candidateInterval || null,
    symbolsDone: Number(raw.symbolsDone) || 0,
    symbolsTotal: Number(raw.symbolsTotal) || 0,
    barsProcessed: Number(raw.barsProcessed) || 0,
    barsTotal: Number(raw.barsTotal) || 0,
    tradesClosed: Number(raw.tradesClosed) || 0,
    openPositions: Number(raw.openPositions) || 0,
    runningPnl: raw.runningPnl !== undefined && raw.runningPnl !== null ? Number(raw.runningPnl) : null,
    iteration: Number(raw.iteration) || 0,
    totalIterations: Number(raw.totalIterations) || 0,
    candidateName: raw.candidateName || null,
    validCount: Number(raw.validCount) || 0,
    bestScore: raw.bestScore !== undefined && raw.bestScore !== null ? Number(raw.bestScore) : null,
    elapsedMs: Number(raw.elapsedMs) || 0,
    etaMs: raw.etaMs !== undefined && raw.etaMs !== null ? Number(raw.etaMs) : null,
  };
};

/**
 * Computes a smooth, monotonic display percentage that immediately reflects real
 * backend frames and applies a gentle, bounded visual creep if a single network
 * fetch stalls silently for >1s (e.g. slow Binance klines or non-streaming fallback).
 */
export const computeSmoothDisplayPct = ({
  highWaterPct = 0,
  msSinceLastServerFrame = 0,
  hasServerFrames = false,
}) => {
  const base = clampProgressPct(highWaterPct);
  if (base >= 99) return Math.round(base);

  if (msSinceLastServerFrame <= 900) {
    return Math.max(2, Math.round(base));
  }

  const stallSec = (msSinceLastServerFrame - 900) / 1000;
  // When receiving real streaming frames, allow only a subtle +8% asymptotic cushion
  // (capped at 95%) while waiting on the next Binance kline chunk.
  // When no streaming frames have arrived yet (buffered proxy / non-streaming fallback),
  // advance smoothly on an asymptotic curve up to 88% so the meter stays visibly alive.
  const maxCreep = hasServerFrames
    ? Math.min(95, base + Math.min(8, Math.max(3, (100 - base) * 0.25)))
    : 88;
  const tau = hasServerFrames ? 4.5 : 8.5;
  const crept = base + (maxCreep - base) * (1 - Math.exp(-stallSec / tau));
  return Math.max(2, Math.min(98, Math.round(crept)));
};

/**
 * Builds a concise phase-level summary message for fast/short runs (< 3.5s)
 * so the ticker stays calm and readable instead of flashing 10+ rapid lines.
 */
export const buildSummaryTickerMessage = (normalized, fallback = 'Processing simulation…') => {
  if (!normalized || typeof normalized !== 'object') return fallback;
  const phase = String(normalized.phase || '').toLowerCase();
  const interval = normalized.interval ? ` (${normalized.interval})` : '';

  if (phase === 'preparing') {
    return normalized.totalIterations > 0
      ? `Preparing ${normalized.totalIterations} variations…`
      : 'Preparing variations…';
  }
  if (phase === 'evaluating') {
    return normalized.totalIterations > 0
      ? `Testing ${normalized.totalIterations} strategy variations…`
      : 'Testing strategy variations…';
  }
  if (phase === 'ranking') {
    return 'Ranking top strategies…';
  }
  if (phase === 'fetching' || phase === 'init') {
    if (normalized.symbolsTotal > 0) {
      return `Loading ${normalized.symbolsTotal} pair${normalized.symbolsTotal === 1 ? '' : 's'}${interval}…`;
    }
    return `Loading historical candles${interval}…`;
  }
  if (phase === 'simulating') {
    if (normalized.barsTotal > 0) {
      return `Replaying ${normalized.barsTotal.toLocaleString()} candles${interval}…`;
    }
    return 'Replaying market candles…';
  }
  if (phase === 'finalizing') {
    return 'Finalizing results…';
  }
  return normalized.message || fallback;
};

/**
 * Adaptive ticker pacing controller:
 * - Fast runs (< 3.5s elapsed): shows calm phase summaries, updating only on phase transitions
 *   (min 650ms dwell so a 1.5s cached replay shows 2 crisp messages instead of rapid flashes).
 * - Longer runs (>= 3.5s elapsed): automatically reveals richer per-symbol / per-candle /
 *   per-variation detail, throttled to a comfortable >= 1.35s minimum dwell per message
 *   (or >= 600ms on major phase change).
 */
export const selectAdaptiveTickerMessage = ({
  normalized,
  elapsedMs = 0,
  lastCommittedMessage = '',
  lastCommittedPhase = '',
  msSinceLastCommit = Infinity,
  idleHint = '',
  fallback = 'Processing simulation…',
  detailThresholdMs = 3500,
  phaseDwellMs = 600,
  detailDwellMs = 1350,
}) => {
  const phase = String(normalized?.phase || 'init').toLowerCase();
  const isDetailedMode = elapsedMs >= detailThresholdMs;
  const baseCandidate = isDetailedMode
    ? (normalized?.message || buildProgressTickerMessage(normalized, fallback))
    : buildSummaryTickerMessage(normalized, fallback);
  const candidate = idleHint && isDetailedMode ? `${baseCandidate} · ${idleHint}` : baseCandidate;

  // Always commit immediately on first frame
  if (!lastCommittedMessage) {
    return { message: candidate, phase, changed: true, mode: isDetailedMode ? 'detailed' : 'summary' };
  }

  // No change needed
  if (candidate === lastCommittedMessage) {
    return { message: lastCommittedMessage, phase: lastCommittedPhase || phase, changed: false, mode: isDetailedMode ? 'detailed' : 'summary' };
  }

  const phaseChanged = Boolean(lastCommittedPhase && phase !== lastCommittedPhase);

  // During fast/summary window, suppress intra-phase chatter so fast runs stay ultra-clean
  if (!isDetailedMode && !phaseChanged) {
    return { message: lastCommittedMessage, phase: lastCommittedPhase || phase, changed: false, mode: 'summary' };
  }

  const requiredDwell = phaseChanged ? phaseDwellMs : detailDwellMs;
  if (msSinceLastCommit < requiredDwell) {
    return { message: lastCommittedMessage, phase: lastCommittedPhase || phase, changed: false, mode: isDetailedMode ? 'detailed' : 'summary' };
  }

  return { message: candidate, phase, changed: true, mode: isDetailedMode ? 'detailed' : 'summary' };
};

