import { ENTRY_SIGNAL_GROUPS } from './entrySignalGroups.js';

/**
 * Default client-side Filter & Replay What-If parameters.
 * Zero-cost defaults (no modifications active -> isFilterWhatIfActive === false).
 */
export const DEFAULT_FILTER_WHAT_IF = Object.freeze({
  signalLogic: 'actual',        // 'actual' | 'all' | 'any'
  requiredSignals: [],          // signal keys that MUST have fired in entry_signal_snapshot
  excludedSignals: [],          // signal keys that MUST NOT have been the sole/primary trigger
  entrySide: 'actual',          // 'actual' | 'LONG' | 'SHORT'
  requireCapRespected: false,   // exclude trades where entry_signal_snapshot.cap_respected === false
  minScore: 0,                  // minimum candidate_score (0 = disabled)
  tpCapR: null,                 // optional take-profit cap in R (e.g. 2.0)
  slCapR: null,                 // optional tighter stop-loss floor in R (e.g. -0.75)
  breakevenTriggerR: null,      // optional BE ratchet trigger in R (e.g. 1.0)
  riskMultiplier: 1.0,          // optional sizing multiplier (0.25 .. 2.0)
});

/**
 * Friendly display names for entry signals used across Filter & Market Replay pickers.
 */
export const WHAT_IF_SIGNAL_LABELS = Object.freeze({
  adx: 'ADX Trend',
  efficiency_ratio: 'Efficiency Ratio',
  choppiness: 'Choppiness',
  ema_slope: 'EMA Slope',
  relative_volume: 'Relative Vol',
  atr_percentile: 'ATR %ile',
  vwap_filter: 'VWAP Filter',
  noise_band: 'Noise Band',
  macd_impulse: 'MACD Impulse',
  macd_pbc: 'MACD PBC',
  macd_divergence: 'MACD Div',
  macd_fade: 'MACD Fade',
  momentum_pullback: 'Mom Pullback',
  momentum_pct: 'Momentum %',
  engulfing: 'Engulfing',
  knife_catch: 'Knife Catch',
  ema_dual: 'EMA Dual',
  ema_dual_cross: 'EMA Dual Cross',
  ema_dual_close: 'EMA Dual Close',
  ema_close: 'EMA Close',
  ema_price_cross: 'EMA Price Cross',
  ma: 'Moving Avg',
  supertrend: 'Supertrend',
  breakout_hl: 'Breakout H/L',
  htf_breakout: 'HTF Breakout',
  trigger_candle_exit: 'Trigger Candle',
});

export function formatWhatIfSignalLabel(key) {
  if (!key) return '';
  if (WHAT_IF_SIGNAL_LABELS[key]) return WHAT_IF_SIGNAL_LABELS[key];
  const base = String(key).split('__')[0];
  if (WHAT_IF_SIGNAL_LABELS[base]) {
    return key === base ? WHAT_IF_SIGNAL_LABELS[base] : `${WHAT_IF_SIGNAL_LABELS[base]} (${key.slice(base.length + 2)})`;
  }
  return String(key).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Returns true if any client-side Filter What-If parameter deviates from actuals.
 */
export function isFilterWhatIfModified(params) {
  if (!params) return false;
  return (
    (params.signalLogic && params.signalLogic !== 'actual') ||
    (Array.isArray(params.requiredSignals) && params.requiredSignals.length > 0) ||
    (Array.isArray(params.excludedSignals) && params.excludedSignals.length > 0) ||
    (params.entrySide && params.entrySide !== 'actual') ||
    Boolean(params.requireCapRespected) ||
    Number(params.minScore || 0) > 0 ||
    (params.tpCapR !== null && params.tpCapR !== undefined && Number(params.tpCapR) > 0) ||
    (params.slCapR !== null && params.slCapR !== undefined && Number(params.slCapR) < 0) ||
    (params.breakevenTriggerR !== null && params.breakevenTriggerR !== undefined && Number(params.breakevenTriggerR) > 0) ||
    (Number.isFinite(Number(params.riskMultiplier)) && Math.abs(Number(params.riskMultiplier) - 1) > 0.001)
  );
}

function extractTradeRValue(trade) {
  if (!trade) return null;
  const directR = Number(trade.exit_rr ?? trade.rr);
  if (Number.isFinite(directR) && (directR !== 0 || Number(trade.pnl || 0) === 0)) {
    return directR;
  }
  const initRisk = Number(trade.initial_risk_usdt ?? trade.risk_usdt);
  const pnl = Number(trade.pnl);
  if (Number.isFinite(initRisk) && initRisk > 0 && Number.isFinite(pnl)) {
    return pnl / initRisk;
  }
  return null;
}

function extractTradeRiskUsdt(trade, rVal) {
  const initRisk = Number(trade?.initial_risk_usdt ?? trade?.risk_usdt);
  if (Number.isFinite(initRisk) && initRisk > 0) return initRisk;
  const pnl = Number(trade?.pnl);
  if (rVal !== null && Number.isFinite(rVal) && Math.abs(rVal) > 1e-6 && Number.isFinite(pnl)) {
    const inferred = Math.abs(pnl / rVal);
    if (Number.isFinite(inferred) && inferred > 0) return inferred;
  }
  return null;
}

/**
 * Inspects a strategy's trade history once in O(N) to discover:
 * - Observed entry signals (with fired count & evaluated count)
 * - Whether trades carry entry_signal_snapshot / R-multiple / MAE / MFE metadata
 * - Top traded symbols ranked by frequency (for bounded Market Replay defaults)
 * - Exact timestamp range of the trade history
 */
export function extractWhatIfCapabilities(trades) {
  const list = Array.isArray(trades) ? trades : [];
  const signalStats = new Map();
  const symbolCounts = new Map();
  let snapshotCount = 0;
  let rDataCount = 0;
  let mfeMaeCount = 0;
  let capDataCount = 0;
  let scoreDataCount = 0;
  let minTs = Infinity;
  let maxTs = -Infinity;

  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (!t) continue;

    if (t.symbol) {
      const sym = String(t.symbol).trim().toUpperCase();
      if (sym) symbolCounts.set(sym, (symbolCounts.get(sym) || 0) + 1);
    }

    const entryTs = t.entry_ts_ms ?? (t.entry_ts ? Date.parse(t.entry_ts) : NaN);
    const exitTs = t.exit_ts_ms ?? (t.exit_ts ? Date.parse(t.exit_ts) : NaN);
    if (Number.isFinite(entryTs)) {
      if (entryTs < minTs) minTs = entryTs;
      if (entryTs > maxTs) maxTs = entryTs;
    }
    if (Number.isFinite(exitTs)) {
      if (exitTs < minTs) minTs = exitTs;
      if (exitTs > maxTs) maxTs = exitTs;
    }

    const rVal = extractTradeRValue(t);
    if (rVal !== null) rDataCount++;
    if (
      (t.max_rr_achieved !== null && t.max_rr_achieved !== undefined && Number.isFinite(Number(t.max_rr_achieved))) ||
      (t.min_rr_achieved !== null && t.min_rr_achieved !== undefined && Number.isFinite(Number(t.min_rr_achieved)))
    ) {
      mfeMaeCount++;
    }

    const snap = t.entry_signal_snapshot;
    if (snap && typeof snap === 'object') {
      snapshotCount++;
      if (typeof snap.cap_respected === 'boolean') capDataCount++;
      if (Number.isFinite(Number(snap.candidate_score))) scoreDataCount++;

      const sr = snap.signalResult;
      const firedSet = new Set(Array.isArray(sr?.firedSignals) ? sr.firedSignals : []);
      const sigDetails = sr?.signals && typeof sr.signals === 'object' ? sr.signals : null;

      if (sigDetails) {
        const keys = Object.keys(sigDetails);
        for (let k = 0; k < keys.length; k++) {
          const sKey = keys[k];
          const detail = sigDetails[sKey];
          const fired = Boolean(detail?.fired) || firedSet.has(sKey);
          let st = signalStats.get(sKey);
          if (!st) {
            st = { key: sKey, label: formatWhatIfSignalLabel(sKey), evaluated: 0, fired: 0 };
            signalStats.set(sKey, st);
          }
          st.evaluated++;
          if (fired) st.fired++;
        }
      } else if (firedSet.size > 0) {
        for (const sKey of firedSet) {
          let st = signalStats.get(sKey);
          if (!st) {
            st = { key: sKey, label: formatWhatIfSignalLabel(sKey), evaluated: 0, fired: 0 };
            signalStats.set(sKey, st);
          }
          st.evaluated++;
          st.fired++;
        }
      }
    } else if (t.entry_signal_type && t.entry_signal_type !== 'combo') {
      const parts = String(t.entry_signal_type).split(',').map((s) => s.trim()).filter(Boolean);
      for (let p = 0; p < parts.length; p++) {
        const sKey = parts[p];
        let st = signalStats.get(sKey);
        if (!st) {
          st = { key: sKey, label: formatWhatIfSignalLabel(sKey), evaluated: 0, fired: 0 };
          signalStats.set(sKey, st);
        }
        st.evaluated++;
        st.fired++;
      }
    }
  }

  const observedSignals = Array.from(signalStats.values()).sort((a, b) => b.fired - a.fired);
  const topSymbols = Array.from(symbolCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([sym]) => sym);

  return {
    totalTrades: list.length,
    snapshotCount,
    rDataCount,
    mfeMaeCount,
    capDataCount,
    scoreDataCount,
    observedSignals,
    topSymbols,
    minTs: Number.isFinite(minTs) ? minTs : null,
    maxTs: Number.isFinite(maxTs) ? maxTs : null,
  };
}

/**
 * Evaluates whether a single historical trade survives the client-side Filter What-If rules
 * and computes its counterfactual PnL & R-multiple if exit/risk overrides are active.
 */
export function evaluateTradeUnderFilterWhatIf(trade, params) {
  if (!trade) return { kept: false, pnl: 0, r: null, dropReason: 'invalid' };

  // 1. Entry side filter
  if (params.entrySide && params.entrySide !== 'actual') {
    const dir = String(trade.direction || 'LONG').toUpperCase();
    if (dir !== params.entrySide) {
      return { kept: false, pnl: 0, r: null, dropReason: 'side' };
    }
  }

  const snap = trade.entry_signal_snapshot;
  const sr = snap?.signalResult;
  const firedArr = Array.isArray(sr?.firedSignals)
    ? sr.firedSignals
    : (trade.entry_signal_type && trade.entry_signal_type !== 'combo'
        ? String(trade.entry_signal_type).split(',').map((s) => s.trim()).filter(Boolean)
        : []);
  const sigDetails = sr?.signals && typeof sr.signals === 'object' ? sr.signals : null;

  // 2. Cap respected filter
  if (params.requireCapRespected && snap && snap.cap_respected === false) {
    return { kept: false, pnl: 0, r: null, dropReason: 'cap' };
  }

  // 3. Minimum candidate score filter
  const minScore = Number(params.minScore || 0);
  if (minScore > 0 && snap && Number.isFinite(Number(snap.candidate_score))) {
    if (Number(snap.candidate_score) < minScore) {
      return { kept: false, pnl: 0, r: null, dropReason: 'score' };
    }
  }

  // 4. Signal Logic: ALL (every evaluated non-filter signal in the snapshot must have fired)
  if (params.signalLogic === 'all' && sigDetails) {
    const enabledFromSnap = Array.isArray(snap?.config?.enabled_signals) && snap.config.enabled_signals.length > 0
      ? snap.config.enabled_signals
      : Object.keys(sigDetails);

    for (let i = 0; i < enabledFromSnap.length; i++) {
      const k = enabledFromSnap[i];
      const detail = sigDetails[k];
      if (!detail) continue;
      if (!detail.fired && !firedArr.includes(k)) {
        return { kept: false, pnl: 0, r: null, dropReason: 'logic_all' };
      }
    }
  }

  // 5. Required signals filter
  if (Array.isArray(params.requiredSignals) && params.requiredSignals.length > 0) {
    for (let i = 0; i < params.requiredSignals.length; i++) {
      const req = params.requiredSignals[i];
      const fired = firedArr.includes(req) || Boolean(sigDetails?.[req]?.fired);
      if (!fired) {
        return { kept: false, pnl: 0, r: null, dropReason: 'required_signal' };
      }
    }
  }

  // 6. Excluded signals filter (drop trade if an excluded signal fired AND no other non-excluded signal fired)
  if (Array.isArray(params.excludedSignals) && params.excludedSignals.length > 0) {
    const excludedSet = new Set(params.excludedSignals);
    const remainingFired = firedArr.filter((s) => !excludedSet.has(s));
    const hadExcluded = firedArr.some((s) => excludedSet.has(s));
    if (hadExcluded && remainingFired.length === 0) {
      return { kept: false, pnl: 0, r: null, dropReason: 'excluded_signal' };
    }
  }

  // 7. Exit / Risk overrides (MFE/MAE R-multiple clamping + risk scaling)
  const rawPnl = Number(trade.pnl || 0);
  const origR = extractTradeRValue(trade);
  let simR = origR;
  let simPnl = rawPnl;
  let modifyReason = null;

  const tpCapR = params.tpCapR !== null && params.tpCapR !== undefined && Number(params.tpCapR) > 0
    ? Number(params.tpCapR)
    : null;
  const slCapR = params.slCapR !== null && params.slCapR !== undefined && Number(params.slCapR) < 0
    ? Number(params.slCapR)
    : null;
  const beTrigR = params.breakevenTriggerR !== null && params.breakevenTriggerR !== undefined && Number(params.breakevenTriggerR) > 0
    ? Number(params.breakevenTriggerR)
    : null;

  if (simR !== null && (tpCapR !== null || slCapR !== null || beTrigR !== null)) {
    const maxR = Number(trade.max_rr_achieved);
    const minR = Number(trade.min_rr_achieved);
    const hasMaxR = trade.max_rr_achieved !== null && trade.max_rr_achieved !== undefined && Number.isFinite(maxR);
    const hasMinR = trade.min_rr_achieved !== null && trade.min_rr_achieved !== undefined && Number.isFinite(minR);
    const tMae = Number(trade.time_to_mae_ms);
    const tMfe = Number(trade.time_to_mfe_ms);

    const hitTightSl = slCapR !== null && ((hasMinR && minR <= slCapR) || simR < slCapR);
    const hitTpCap = tpCapR !== null && ((hasMaxR && maxR >= tpCapR) || simR > tpCapR);

    if (hitTightSl && hitTpCap) {
      if (Number.isFinite(tMfe) && Number.isFinite(tMae) && tMfe < tMae) {
        simR = tpCapR;
        modifyReason = `TP Cap ${tpCapR}R`;
      } else {
        simR = slCapR;
        modifyReason = `SL Floor ${slCapR}R`;
      }
    } else if (hitTightSl) {
      simR = slCapR;
      modifyReason = `SL Floor ${slCapR}R`;
    } else if (hitTpCap) {
      simR = tpCapR;
      modifyReason = `TP Cap ${tpCapR}R`;
    } else if (beTrigR !== null && hasMaxR && maxR >= beTrigR && simR < 0) {
      simR = 0;
      modifyReason = `BE Ratchet ${beTrigR}R`;
    }

    if (simR !== origR) {
      const riskUsdt = extractTradeRiskUsdt(trade, origR);
      if (riskUsdt !== null) {
        simPnl = simR * riskUsdt;
      } else if (origR !== 0) {
        simPnl = rawPnl * (simR / origR);
      }
    }
  }

  const riskMult = Number(params.riskMultiplier);
  if (Number.isFinite(riskMult) && riskMult > 0 && Math.abs(riskMult - 1) > 0.001) {
    simPnl *= riskMult;
    modifyReason = modifyReason ? `${modifyReason} · ${riskMult}x` : `Risk ${riskMult}x`;
  }

  return { kept: true, pnl: simPnl, r: simR, origR, dropReason: null, modifyReason };
}

/**
 * Computes an accurate counterfactual exit price for a Filter-Replay re-priced trade
 * so the candlestick chart can plot the exact alternate exit level alongside Actuals.
 */
export function computeAlternateExitPrice(trade, simR, origR) {
  const entry = Number(trade?.entry_price ?? trade?.price);
  const exit = Number(trade?.exit_price);
  if (!Number.isFinite(entry) || entry <= 0) return Number.isFinite(exit) && exit > 0 ? exit : null;
  if (simR === null || simR === undefined || !Number.isFinite(Number(simR))) {
    return Number.isFinite(exit) && exit > 0 ? exit : entry;
  }
  const rNum = Number(simR);
  if (Math.abs(rNum) < 1e-6) return entry; // Breakeven exit lands at entry price

  const dir = String(trade?.direction || trade?.side || 'LONG').toUpperCase();
  const isLong = dir === 'LONG' || dir === 'BUY';

  const sl = Number(trade?.initial_sl ?? trade?.current_sl ?? trade?.sl_price ?? trade?.stop_loss ?? trade?.sl);
  if (Number.isFinite(sl) && sl > 0 && Math.abs(entry - sl) > 1e-12) {
    const riskDist = Math.abs(entry - sl);
    const est = isLong ? entry + rNum * riskDist : entry - rNum * riskDist;
    if (Number.isFinite(est) && est > 0) return est;
  }

  if (Number.isFinite(exit) && exit > 0 && origR !== null && Number.isFinite(Number(origR)) && Math.abs(Number(origR)) > 1e-6) {
    const est = entry + (exit - entry) * (rNum / Number(origR));
    if (Number.isFinite(est) && est > 0) return est;
  }

  return Number.isFinite(exit) && exit > 0 ? exit : entry;
}

/**
 * Single-pass O(N) detector for high-value custom What-If branch points:
 * - Worst Drawdown Peak (where equity started sliding down)
 * - Deepest Drawdown Trough (bottom of slump)
 * - Longest Losing Streak Start
 */
export function detectDrawdownForkPoints(rawItems) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  const n = list.length;
  if (n < 3) {
    return { presets: [], maxDrawdownUsd: 0, peakIdx: -1, troughIdx: -1 };
  }

  let cumPnl = 0;
  let peakPnl = 0;
  let peakIdx = 0;
  let worstDd = 0;
  let worstDdPeakIdx = 0;
  let worstDdTroughIdx = 0;

  let curLossLen = 0;
  let curLossStartIdx = 0;
  let bestLossLen = 0;
  let bestLossStartIdx = -1;

  for (let i = 0; i < n; i++) {
    const pnl = Number(list[i]?.trade?.pnl || 0);
    cumPnl += pnl;
    if (cumPnl >= peakPnl) {
      peakPnl = cumPnl;
      peakIdx = i;
    }
    const dd = peakPnl - cumPnl;
    if (dd > worstDd) {
      worstDd = dd;
      worstDdPeakIdx = peakIdx;
      worstDdTroughIdx = i;
    }

    if (pnl < 0) {
      if (curLossLen === 0) curLossStartIdx = i;
      curLossLen++;
      if (curLossLen > bestLossLen) {
        bestLossLen = curLossLen;
        bestLossStartIdx = curLossStartIdx;
      }
    } else if (pnl > 0) {
      curLossLen = 0;
    }
  }

  const presets = [];
  if (worstDd > 0 && worstDdPeakIdx < n - 1) {
    const startIdx = Math.min(n - 1, worstDdPeakIdx + (worstDdPeakIdx === worstDdTroughIdx ? 0 : 1));
    const item = list[startIdx];
    presets.push({
      id: 'drawdown_start',
      label: `Drawdown Start (#${startIdx + 1})`,
      shortLabel: `DD Start · -$${Math.round(worstDd)}`,
      rawIndex: startIdx,
      ts: item.exitTs,
      drawdownUsd: worstDd,
    });
  }

  if (worstDd > 0 && worstDdTroughIdx > 0 && worstDdTroughIdx < n - 1) {
    const item = list[worstDdTroughIdx];
    presets.push({
      id: 'drawdown_trough',
      label: `Drawdown Bottom (#${worstDdTroughIdx + 1})`,
      shortLabel: `DD Trough #${worstDdTroughIdx + 1}`,
      rawIndex: worstDdTroughIdx,
      ts: item.exitTs,
      drawdownUsd: worstDd,
    });
  }

  if (bestLossLen >= 3 && bestLossStartIdx >= 0 && bestLossStartIdx < n - 1) {
    const item = list[bestLossStartIdx];
    const dup = presets.some((p) => Math.abs(p.rawIndex - bestLossStartIdx) <= 1);
    if (!dup) {
      presets.push({
        id: 'loss_streak',
        label: `Loss Streak Start (#${bestLossStartIdx + 1}, ${bestLossLen}L)`,
        shortLabel: `${bestLossLen}L Streak #${bestLossStartIdx + 1}`,
        rawIndex: bestLossStartIdx,
        ts: item.exitTs,
        streakLen: bestLossLen,
      });
    }
  }

  return {
    presets,
    maxDrawdownUsd: worstDd,
    peakIdx: worstDdPeakIdx,
    troughIdx: worstDdTroughIdx,
  };
}

function formatDropReasonLabel(reason) {
  switch (reason) {
    case 'logic_all': return 'Logic ALL unmet';
    case 'required_signal': return 'Missing req signal';
    case 'excluded_signal': return 'Excluded signal';
    case 'side': return 'Side filtered';
    case 'cap': return 'Cap exceeded';
    case 'score': return 'Below min score';
    default: return 'Filtered out';
  }
}

/**
 * Single-pass O(N) client-side What-If simulation aligned 1-to-1 with `filteredTradeItems`
 * and optional bucket ranges, supporting custom `forkTs` branching, symbol breakdowns,
 * and chronological per-trade diffs for candlestick inspection.
 */
export function computeFilterWhatIfSeries(rawItems, params, bucketBounds = null, options = {}) {
  const count = Array.isArray(rawItems) ? rawItems.length : 0;
  const forkTs = Number.isFinite(Number(options?.forkTs)) ? Number(options.forkTs) : null;
  const collectDetails = options?.collectDetails !== false;

  if (count === 0) {
    return {
      alignedPoints: [],
      symbolBreakdown: [],
      tradeDiffs: [],
      summary: {
        totalPnl: 0,
        actualPnl: 0,
        deltaPnl: 0,
        hitRate: 0,
        actualHitRate: 0,
        deltaHitRate: 0,
        avgR: 0,
        keptTrades: 0,
        droppedTrades: 0,
        totalTrades: 0,
        wins: 0,
        losses: 0,
        maxDrawdown: 0,
        actualMaxDrawdown: 0,
        deltaMaxDrawdown: 0,
        postForkActualPnl: 0,
        postForkAltPnl: 0,
      },
    };
  }

  // Pass 1: evaluate every raw trade once (pre-fork trades stay locked to actuals!)
  const evals = new Array(count);
  let actualCumPnl = 0;
  let actualPeakPnl = 0;
  let actualMaxDd = 0;
  let actualWins = 0;
  let wiCumPnl = 0;
  let wiPeakPnl = 0;
  let wiMaxDrawdown = 0;
  let wiWins = 0;
  let wiLosses = 0;
  let wiKept = 0;
  let wiCumR = 0;
  let wiRCount = 0;
  let postForkActualPnl = 0;
  let postForkAltPnl = 0;

  const symbolMap = collectDetails ? new Map() : null;
  const tradeDiffs = collectDetails ? [] : null;

  for (let i = 0; i < count; i++) {
    const item = rawItems[i];
    const t = item?.trade;
    const ap = Number(t?.pnl || 0);
    actualCumPnl += ap;
    if (actualCumPnl > actualPeakPnl) actualPeakPnl = actualCumPnl;
    const actDd = actualPeakPnl - actualCumPnl;
    if (actDd > actualMaxDd) actualMaxDd = actDd;
    if (ap > 0) actualWins++;

    const isPreFork = forkTs !== null && Number(item?.exitTs) < forkTs;
    let ev;
    if (isPreFork) {
      const origR = extractTradeRValue(t);
      ev = { kept: true, pnl: ap, r: origR, origR, dropReason: null, modifyReason: null, preFork: true };
    } else {
      ev = evaluateTradeUnderFilterWhatIf(t, params);
      postForkActualPnl += ap;
      if (ev.kept) postForkAltPnl += ev.pnl;
    }

    evals[i] = ev;
    if (ev.kept) {
      wiKept++;
      wiCumPnl += ev.pnl;
      if (wiCumPnl > wiPeakPnl) wiPeakPnl = wiCumPnl;
      const dd = wiPeakPnl - wiCumPnl;
      if (dd > wiMaxDrawdown) wiMaxDrawdown = dd;
      if (ev.pnl > 0) wiWins++;
      else if (ev.pnl < 0) wiLosses++;
      if (ev.r !== null) {
        wiCumR += ev.r;
        wiRCount++;
      }
    }

    if (collectDetails && !isPreFork && t) {
      const sym = String(t.symbol || 'UNKNOWN').trim().toUpperCase();
      let st = symbolMap.get(sym);
      if (!st) {
        st = {
          symbol: sym,
          actualPnl: 0,
          altPnl: 0,
          actualTrades: 0,
          altTrades: 0,
          skippedTrades: 0,
          modifiedTrades: 0,
          actualWins: 0,
          altWins: 0,
        };
        symbolMap.set(sym, st);
      }
      st.actualPnl += ap;
      st.actualTrades++;
      if (ap > 0) st.actualWins++;

      const altPnlVal = ev.kept ? ev.pnl : 0;
      st.altPnl += altPnlVal;
      if (ev.kept) {
        st.altTrades++;
        if (altPnlVal > 0) st.altWins++;
      } else {
        st.skippedTrades++;
      }

      const deltaPnl = altPnlVal - ap;
      const isModified = ev.kept && (Math.abs(deltaPnl) > 0.01 || Boolean(ev.modifyReason));
      if (isModified) st.modifiedTrades++;

      const status = !ev.kept ? 'skipped' : isModified ? 'modified' : 'same';
      const altExitPrice = ev.kept && isModified ? computeAlternateExitPrice(t, ev.r, ev.origR) : Number(t.exit_price || 0);

      tradeDiffs.push({
        id: t.id || `diff-${i}-${sym}`,
        rawIndex: i,
        tradeNumber: i + 1,
        symbol: sym,
        direction: String(t.direction || 'LONG').toUpperCase(),
        entryTs: item.entryTs,
        exitTs: item.exitTs,
        entryPrice: Number(t.entry_price || t.price || 0),
        exitPrice: Number(t.exit_price || 0),
        actualPnl: ap,
        altPnl: altPnlVal,
        deltaPnl,
        actualR: ev.origR,
        altR: ev.kept ? ev.r : null,
        status,
        reason: !ev.kept ? formatDropReasonLabel(ev.dropReason) : (ev.modifyReason || 'Unchanged'),
        trade: t,
        compareTrade: status === 'same'
          ? null
          : {
              status,
              label: status === 'skipped' ? 'SKIPPED' : (ev.modifyReason || 'ALT'),
              direction: String(t.direction || 'LONG').toUpperCase(),
              entry_price: Number(t.entry_price || t.price || 0),
              exit_price: altExitPrice,
              entry_ts: item.entryTs,
              exit_ts: item.exitTs,
              pnl: altPnlVal,
              rr: ev.kept ? ev.r : null,
              reason: !ev.kept ? formatDropReasonLabel(ev.dropReason) : (ev.modifyReason || 'Re-priced'),
            },
      });
    }
  }

  // Pass 2: aggregate into display points (raw or grouped bucket boundaries)
  const useBuckets = Array.isArray(bucketBounds) && bucketBounds.length > 0;
  const dCount = useBuckets ? bucketBounds.length : count;
  const alignedPoints = new Array(dCount);

  let runPnl = 0;
  let runWins = 0;
  let runKept = 0;
  let runR = 0;
  let runRCount = 0;

  for (let d = 0; d < dCount; d++) {
    const startIdx = useBuckets ? bucketBounds[d].startIdx : d;
    const endIdx = useBuckets ? bucketBounds[d].endIdx : d + 1;
    let chunkPnl = 0;
    let chunkKept = 0;
    let chunkDropped = 0;
    let chunkWins = 0;
    let chunkLosses = 0;

    for (let idx = startIdx; idx < endIdx; idx++) {
      const ev = evals[idx];
      if (ev.kept) {
        chunkKept++;
        chunkPnl += ev.pnl;
        if (ev.pnl > 0) chunkWins++;
        else if (ev.pnl < 0) chunkLosses++;
        if (ev.r !== null) {
          runR += ev.r;
          runRCount++;
        }
      } else {
        chunkDropped++;
      }
    }

    runPnl += chunkPnl;
    runWins += chunkWins;
    runKept += chunkKept;

    alignedPoints[d] = {
      cumPnl: runPnl,
      hitRate: runKept > 0 ? (runWins / runKept) * 100 : 0,
      avgR: runRCount > 0 ? runR / runRCount : 0,
      rCount: runRCount,
      chunkPnl,
      chunkKept,
      chunkDropped,
      chunkWins,
      chunkLosses,
      keptSoFar: runKept,
      ts: rawItems[endIdx - 1].exitTs,
    };
  }

  const symbolBreakdown = collectDetails
    ? Array.from(symbolMap.values())
        .map((s) => ({
          ...s,
          deltaPnl: s.altPnl - s.actualPnl,
          actualWr: s.actualTrades > 0 ? (s.actualWins / s.actualTrades) * 100 : 0,
          altWr: s.altTrades > 0 ? (s.altWins / s.altTrades) * 100 : 0,
        }))
        .sort((a, b) => Math.abs(b.deltaPnl) - Math.abs(a.deltaPnl))
    : [];

  const actualHitRate = count > 0 ? (actualWins / count) * 100 : 0;
  const wiHitRate = wiKept > 0 ? (wiWins / wiKept) * 100 : 0;

  return {
    alignedPoints,
    symbolBreakdown,
    tradeDiffs: tradeDiffs || [],
    summary: {
      totalPnl: wiCumPnl,
      actualPnl: actualCumPnl,
      deltaPnl: wiCumPnl - actualCumPnl,
      hitRate: wiHitRate,
      actualHitRate,
      deltaHitRate: wiHitRate - actualHitRate,
      avgR: wiRCount > 0 ? wiCumR / wiRCount : 0,
      keptTrades: wiKept,
      droppedTrades: count - wiKept,
      totalTrades: count,
      wins: wiWins,
      losses: wiLosses,
      maxDrawdown: wiMaxDrawdown,
      actualMaxDrawdown: actualMaxDd,
      deltaMaxDrawdown: wiMaxDrawdown - actualMaxDd,
      postForkActualPnl,
      postForkAltPnl,
    },
  };
}

/**
 * Aligns a backend Market Replay trade list onto the chart's X coordinate timeline
 * using O(N + M) two-pointer step-interpolation, with optional custom `forkTs` branching
 * (so pre-fork equity stays anchored to Actuals and branches cleanly from `forkTs`),
 * plus per-symbol comparison and paired trade diffs for candlestick inspection.
 */
export function buildMarketReplayOverlaySeries(replayResult, actualPoints, minTs, maxTs, axisMode, options = {}) {
  const replayTradesRaw = Array.isArray(replayResult?.trades) ? replayResult.trades : [];
  if (!actualPoints || actualPoints.length < 2) {
    return { plotPoints: [], alignedAtActual: [], symbolBreakdown: [], tradeDiffs: [], summary: null };
  }

  const forkTs = Number.isFinite(Number(options?.forkTs)) ? Number(options.forkTs) : null;
  const actualRawItems = Array.isArray(options?.actualRawItems) ? options.actualRawItems : [];

  // Sort simulated trades chronologically by exit_ts (post-fork only when forkTs is set)
  const sortedSim = replayTradesRaw
    .map((t, i) => ({
      trade: t,
      entryTs: Number(t?.entry_ts ?? t?.exit_ts ?? i),
      exitTs: Number(t?.exit_ts ?? i),
      pnl: Number(t?.pnl || 0),
      r: Number.isFinite(Number(t?.rr)) ? Number(t.rr) : null,
      symbol: String(t?.symbol || 'UNKNOWN').trim().toUpperCase(),
    }))
    .filter((item) => forkTs === null || item.exitTs >= forkTs)
    .sort((a, b) => a.exitTs - b.exitTs);

  const safeMinTs = Number.isFinite(minTs) ? minTs : actualPoints[0].ts;
  const safeMaxTs = Number.isFinite(maxTs) ? maxTs : actualPoints[actualPoints.length - 1].ts;
  const spanMs = Math.max(1, safeMaxTs - safeMinTs);

  const projectTsToX = (ts) => {
    if (axisMode === 'time') {
      return Math.max(0, Math.min(100, ((ts - safeMinTs) / spanMs) * 100));
    }
    if (ts <= actualPoints[0].ts) return actualPoints[0].x;
    const lastIdx = actualPoints.length - 1;
    if (ts >= actualPoints[lastIdx].ts) return actualPoints[lastIdx].x;

    let lo = 0;
    let hi = lastIdx;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (actualPoints[mid].ts < ts) lo = mid + 1;
      else hi = mid;
    }
    const prev = actualPoints[Math.max(0, lo - 1)];
    const next = actualPoints[lo];
    const seg = Math.max(1, next.ts - prev.ts);
    const frac = Math.max(0, Math.min(1, (ts - prev.ts) / seg));
    return prev.x + frac * (next.x - prev.x);
  };

  // Compute exact pre-fork baseline from actualRawItems (or actualPoints fallback)
  let basePnl = 0;
  let baseWins = 0;
  let baseLosses = 0;
  let baseTrades = 0;
  let baseCumR = 0;
  let baseRCount = 0;
  let peakPnl = 0;
  let maxDd = 0;
  const preForkPlot = [];

  if (forkTs !== null) {
    if (actualRawItems.length > 0) {
      for (let i = 0; i < actualRawItems.length; i++) {
        const it = actualRawItems[i];
        if (it.exitTs >= forkTs) break;
        const p = Number(it.trade?.pnl || 0);
        basePnl += p;
        baseTrades++;
        if (p > 0) baseWins++;
        else if (p < 0) baseLosses++;
        const rv = extractTradeRValue(it.trade);
        if (rv !== null) {
          baseCumR += rv;
          baseRCount++;
        }
        if (basePnl > peakPnl) peakPnl = basePnl;
        const dd = peakPnl - basePnl;
        if (dd > maxDd) maxDd = dd;
      }
    }
    for (let i = 0; i < actualPoints.length; i++) {
      const pt = actualPoints[i];
      if (pt.ts < forkTs) {
        preForkPlot.push({
          ts: pt.ts,
          x: pt.x,
          cumPnl: pt.cumPnl,
          hitRate: pt.hitRate,
          avgR: pt.avgR || 0,
          rCount: pt.rCount || 0,
          tradeCount: pt.tradeIndex || i + 1,
        });
        if (actualRawItems.length === 0) {
          basePnl = pt.cumPnl;
          baseCumR = pt.cumR || 0;
          baseRCount = pt.rCount || 0;
        }
      } else {
        break;
      }
    }
  }

  let cumPnl = basePnl;
  let wins = baseWins;
  let losses = baseLosses;
  let cumR = baseCumR;
  let rCount = baseRCount;

  const fullSimStates = new Array(sortedSim.length);
  for (let i = 0; i < sortedSim.length; i++) {
    const item = sortedSim[i];
    cumPnl += item.pnl;
    if (cumPnl > peakPnl) peakPnl = cumPnl;
    const dd = peakPnl - cumPnl;
    if (dd > maxDd) maxDd = dd;

    if (item.pnl > 0) wins++;
    else if (item.pnl < 0) losses++;
    if (item.r !== null) {
      cumR += item.r;
      rCount++;
    }
    const countSoFar = baseTrades + i + 1;
    fullSimStates[i] = {
      ts: item.exitTs,
      x: projectTsToX(item.exitTs),
      cumPnl,
      hitRate: (wins / countSoFar) * 100,
      avgR: rCount > 0 ? cumR / rCount : 0,
      rCount,
      tradeCount: countSoFar,
    };
  }

  // Downsample plot points (keeping <= 60 total SVG points)
  let plotPoints = [];
  const forkAnchorX = forkTs !== null ? projectTsToX(forkTs) : 0;
  const forkAnchorState = {
    x: forkAnchorX,
    ts: forkTs !== null ? forkTs : safeMinTs,
    cumPnl: basePnl,
    hitRate: baseTrades > 0 ? (baseWins / baseTrades) * 100 : 0,
    avgR: baseRCount > 0 ? baseCumR / baseRCount : 0,
    rCount: baseRCount,
    tradeCount: baseTrades,
  };

  if (preForkPlot.length > 0) {
    const maxPre = 20;
    if (preForkPlot.length <= maxPre) {
      plotPoints.push(...preForkPlot);
    } else {
      const step = preForkPlot.length / (maxPre - 1);
      for (let k = 0; k < maxPre - 1; k++) {
        plotPoints.push(preForkPlot[Math.floor(k * step)]);
      }
      plotPoints.push(preForkPlot[preForkPlot.length - 1]);
    }
  }
  plotPoints.push(forkAnchorState);

  if (fullSimStates.length === 0) {
    plotPoints.push({ ...forkAnchorState, x: 100, ts: safeMaxTs });
  } else {
    const budget = Math.max(16, 58 - plotPoints.length);
    if (fullSimStates.length <= budget) {
      for (let i = 0; i < fullSimStates.length; i++) plotPoints.push(fullSimStates[i]);
    } else {
      const step = fullSimStates.length / (budget - 1);
      for (let k = 0; k < budget - 1; k++) {
        const idx = Math.min(fullSimStates.length - 1, Math.floor(k * step));
        plotPoints.push(fullSimStates[idx]);
      }
      plotPoints.push(fullSimStates[fullSimStates.length - 1]);
    }
    const lastPt = plotPoints[plotPoints.length - 1];
    if (lastPt.x < 99.8) {
      plotPoints.push({ ...lastPt, x: 100, ts: safeMaxTs });
    }
  }

  // O(N + M) two-pointer lookup for tooltip alignment at every actual chart point
  const alignedAtActual = new Array(actualPoints.length);
  let simCursor = 0;
  let lastState = forkAnchorState;
  for (let i = 0; i < actualPoints.length; i++) {
    const pt = actualPoints[i];
    if (forkTs !== null && pt.ts < forkTs) {
      alignedAtActual[i] = {
        cumPnl: pt.cumPnl,
        hitRate: pt.hitRate,
        avgR: pt.avgR || 0,
        rCount: pt.rCount || 0,
        tradeCount: pt.tradeIndex || i + 1,
        preFork: true,
      };
      continue;
    }
    while (simCursor < fullSimStates.length && fullSimStates[simCursor].ts <= pt.ts) {
      lastState = fullSimStates[simCursor];
      simCursor++;
    }
    alignedAtActual[i] = lastState;
  }

  // Build per-symbol breakdown and paired trade diffs (post-fork window)
  const symbolMap = new Map();
  const ensureSym = (sym) => {
    let st = symbolMap.get(sym);
    if (!st) {
      st = {
        symbol: sym,
        actualPnl: 0,
        altPnl: 0,
        actualTrades: 0,
        altTrades: 0,
        skippedTrades: 0,
        modifiedTrades: 0,
        actualWins: 0,
        altWins: 0,
      };
      symbolMap.set(sym, st);
    }
    return st;
  };

  const postForkActuals = [];
  for (let i = 0; i < actualRawItems.length; i++) {
    const it = actualRawItems[i];
    if (forkTs !== null && it.exitTs < forkTs) continue;
    const t = it.trade;
    if (!t) continue;
    const sym = String(t.symbol || 'UNKNOWN').trim().toUpperCase();
    const ap = Number(t.pnl || 0);
    const st = ensureSym(sym);
    st.actualPnl += ap;
    st.actualTrades++;
    if (ap > 0) st.actualWins++;
    postForkActuals.push({ ...it, rawIndex: i, symbol: sym, pnl: ap });
  }

  for (let i = 0; i < sortedSim.length; i++) {
    const s = sortedSim[i];
    const st = ensureSym(s.symbol);
    st.altPnl += s.pnl;
    st.altTrades++;
    if (s.pnl > 0) st.altWins++;
  }

  const symbolBreakdown = Array.from(symbolMap.values())
    .map((s) => ({
      ...s,
      deltaPnl: s.altPnl - s.actualPnl,
      actualWr: s.actualTrades > 0 ? (s.actualWins / s.actualTrades) * 100 : 0,
      altWr: s.altTrades > 0 ? (s.altWins / s.altTrades) * 100 : 0,
    }))
    .sort((a, b) => Math.abs(b.deltaPnl) - Math.abs(a.deltaPnl));

  // Pair simulated trades with overlapping actual trades on the same symbol for candlestick diffs
  const tradeDiffs = [];
  const matchedActualIdx = new Set();
  for (let i = 0; i < sortedSim.length; i++) {
    const s = sortedSim[i];
    const simTrade = s.trade;
    let bestActIdx = -1;
    let bestDist = Infinity;
    for (let j = 0; j < postForkActuals.length; j++) {
      if (matchedActualIdx.has(j)) continue;
      const a = postForkActuals[j];
      if (a.symbol !== s.symbol) continue;
      const overlap = s.entryTs <= a.exitTs && s.exitTs >= a.entryTs;
      const dist = Math.abs(s.entryTs - a.entryTs);
      if (overlap || dist < 4 * 3600000) {
        if (dist < bestDist) {
          bestDist = dist;
          bestActIdx = j;
        }
      }
    }

    if (bestActIdx >= 0) {
      matchedActualIdx.add(bestActIdx);
      const a = postForkActuals[bestActIdx];
      tradeDiffs.push({
        id: `m-pair-${i}-${s.symbol}`,
        rawIndex: a.rawIndex,
        tradeNumber: a.rawIndex + 1,
        symbol: s.symbol,
        direction: String(simTrade.direction || simTrade.side || 'LONG').toUpperCase(),
        entryTs: s.entryTs,
        exitTs: s.exitTs,
        entryPrice: Number(a.trade.entry_price || a.trade.price || 0),
        exitPrice: Number(a.trade.exit_price || 0),
        actualPnl: a.pnl,
        altPnl: s.pnl,
        deltaPnl: s.pnl - a.pnl,
        actualR: extractTradeRValue(a.trade),
        altR: s.r,
        status: 'modified',
        reason: `Replay ${simTrade.exit_reason || 'SIM'}`,
        trade: a.trade,
        compareTrade: {
          status: 'modified',
          label: 'REPLAY',
          direction: String(simTrade.direction || simTrade.side || 'LONG').toUpperCase(),
          entry_price: Number(simTrade.entry_price || 0),
          exit_price: Number(simTrade.exit_price || 0),
          sl_price: Number(simTrade.sl_price || simTrade.initial_sl || 0) || undefined,
          tp_price: Number(simTrade.tp_price || 0) || undefined,
          entry_ts: s.entryTs,
          exit_ts: s.exitTs,
          pnl: s.pnl,
          rr: s.r,
          reason: simTrade.exit_reason || 'Simulated',
        },
      });
    } else {
      const syntheticTrade = {
        id: `sim-${i}-${s.symbol}`,
        symbol: s.symbol,
        direction: String(simTrade.direction || simTrade.side || 'LONG').toUpperCase(),
        entry_price: Number(simTrade.entry_price || 0),
        exit_price: Number(simTrade.exit_price || 0),
        initial_sl: Number(simTrade.sl_price || simTrade.initial_sl || 0) || undefined,
        tp_price: Number(simTrade.tp_price || 0) || undefined,
        entry_ts: s.entryTs,
        exit_ts: s.exitTs,
        pnl: s.pnl,
        rr: s.r,
        exit_reason: simTrade.exit_reason || 'SIM',
      };
      tradeDiffs.push({
        id: `m-new-${i}-${s.symbol}`,
        rawIndex: -1,
        tradeNumber: i + 1,
        symbol: s.symbol,
        direction: syntheticTrade.direction,
        entryTs: s.entryTs,
        exitTs: s.exitTs,
        entryPrice: syntheticTrade.entry_price,
        exitPrice: syntheticTrade.exit_price,
        actualPnl: 0,
        altPnl: s.pnl,
        deltaPnl: s.pnl,
        actualR: null,
        altR: s.r,
        status: 'new',
        reason: `New Replay Entry (${simTrade.exit_reason || 'SIM'})`,
        trade: syntheticTrade,
        compareTrade: {
          status: 'new',
          label: 'NEW SIM',
          ...syntheticTrade,
          reason: simTrade.exit_reason || 'Simulated entry',
        },
      });
    }
  }

  for (let j = 0; j < postForkActuals.length; j++) {
    if (matchedActualIdx.has(j)) continue;
    const a = postForkActuals[j];
    tradeDiffs.push({
      id: `m-skip-${j}-${a.symbol}`,
      rawIndex: a.rawIndex,
      tradeNumber: a.rawIndex + 1,
      symbol: a.symbol,
      direction: String(a.trade.direction || 'LONG').toUpperCase(),
      entryTs: a.entryTs,
      exitTs: a.exitTs,
      entryPrice: Number(a.trade.entry_price || a.trade.price || 0),
      exitPrice: Number(a.trade.exit_price || 0),
      actualPnl: a.pnl,
      altPnl: 0,
      deltaPnl: -a.pnl,
      actualR: extractTradeRValue(a.trade),
      altR: null,
      status: 'skipped',
      reason: 'Not triggered in replay',
      trade: a.trade,
      compareTrade: {
        status: 'skipped',
        label: 'SKIPPED',
        direction: String(a.trade.direction || 'LONG').toUpperCase(),
        entry_price: Number(a.trade.entry_price || a.trade.price || 0),
        exit_price: Number(a.trade.exit_price || 0),
        entry_ts: a.entryTs,
        exit_ts: a.exitTs,
        pnl: 0,
        rr: null,
        reason: 'Not triggered in replay',
      },
    });
  }

  tradeDiffs.sort((a, b) => a.exitTs - b.exitTs);

  const lastActual = actualPoints[actualPoints.length - 1];
  const actualPnl = Number(lastActual?.cumPnl || 0);
  const actualHitRate = Number(lastActual?.hitRate || 0);
  const totalTrades = baseTrades + sortedSim.length;
  const hitRate = totalTrades > 0 ? (wins / totalTrades) * 100 : 0;

  return {
    plotPoints,
    alignedAtActual,
    symbolBreakdown,
    tradeDiffs,
    summary: {
      totalPnl: cumPnl,
      actualPnl,
      deltaPnl: cumPnl - actualPnl,
      hitRate,
      actualHitRate,
      deltaHitRate: hitRate - actualHitRate,
      avgR: rCount > 0 ? cumR / rCount : 0,
      keptTrades: totalTrades,
      droppedTrades: 0,
      totalTrades,
      simulatedTrades: sortedSim.length,
      wins,
      losses,
      maxDrawdown: forkTs === null && Number.isFinite(Number(replayResult?.maxDrawdown)) ? Number(replayResult.maxDrawdown) : maxDd,
      executionTimeMs: Number(replayResult?.executionTimeMs || 0),
    },
  };
}

/**
 * Parses a config change marker's diff strings (e.g. "Entry Signal Logic: ANY → ALL")
 * into Filter What-If overrides AND Market Replay config patch overrides.
 */
export function parseConfigMarkerToWhatIf(marker) {
  const filterPatch = {};
  const configPatch = {};
  if (!marker) return { filterPatch, configPatch };

  const diffs = Array.isArray(marker.diffs) ? marker.diffs : [];
  for (let i = 0; i < diffs.length; i++) {
    const line = String(diffs[i] || '');
    const arrowParts = line.split(/→|->/);
    if (arrowParts.length < 2) continue;
    const afterVal = arrowParts[arrowParts.length - 1].trim();
    const lower = line.toLowerCase();

    if (lower.includes('signal logic')) {
      const norm = afterVal.toLowerCase();
      if (norm === 'all' || norm === 'any' || norm === 'combo') {
        configPatch.signal_logic = norm;
        if (norm === 'all' || norm === 'any') {
          filterPatch.signalLogic = norm;
        }
      }
    } else if (lower.includes('entry side')) {
      const norm = afterVal.toLowerCase();
      if (norm === 'long' || norm === 'short' || norm === 'both') {
        configPatch.entry_side = norm;
        filterPatch.entrySide = norm === 'both' ? 'actual' : norm.toUpperCase();
      }
    } else if (lower.includes('tp ratio') || lower.includes('take profit')) {
      const num = parseFloat(afterVal.replace(/[^0-9.\-]/g, ''));
      if (Number.isFinite(num) && num > 0 && num <= 20) {
        configPatch.tp_ratio = num;
        filterPatch.tpCapR = num;
      }
    } else if (lower.includes('sl distance') || lower.includes('stop loss')) {
      const num = parseFloat(afterVal.replace(/[^0-9.\-]/g, ''));
      if (Number.isFinite(num) && num > 0 && num <= 25) {
        configPatch.sl_distance_pct = num;
      }
    }
  }

  // Also apply any structured raw changes array if present on marker
  if (Array.isArray(marker.rawChanges)) {
    for (let i = 0; i < marker.rawChanges.length; i++) {
      const ch = marker.rawChanges[i];
      if (!ch || !ch.field) continue;
      if (ch.field === 'signal_logic' && (ch.after === 'all' || ch.after === 'any' || ch.after === 'combo')) {
        configPatch.signal_logic = ch.after;
        if (ch.after === 'all' || ch.after === 'any') filterPatch.signalLogic = ch.after;
      } else if (ch.field === 'entry_side' && (ch.after === 'long' || ch.after === 'short' || ch.after === 'both')) {
        configPatch.entry_side = ch.after;
        filterPatch.entrySide = ch.after === 'both' ? 'actual' : ch.after.toUpperCase();
      } else if (ch.field === 'enabled_signals' && Array.isArray(ch.after)) {
        configPatch.enabled_signals = ch.after;
      } else if (ch.field === 'tp_ratio' && Number.isFinite(Number(ch.after))) {
        configPatch.tp_ratio = Number(ch.after);
        filterPatch.tpCapR = Number(ch.after);
      } else if (ch.field === 'sl_distance_pct' && Number.isFinite(Number(ch.after))) {
        configPatch.sl_distance_pct = Number(ch.after);
      }
    }
  }

  return { filterPatch, configPatch };
}

/**
 * Returns grouped selectable signals for the Market Replay signal picker,
 * built directly from ENTRY_SIGNAL_GROUPS without duplicating config schemas.
 */
export function getMarketReplaySignalGroups() {
  return ENTRY_SIGNAL_GROUPS.map((g) => ({
    id: g.id,
    label: g.shortLabel || g.label,
    exclusive: g.exclusive,
    signals: g.signals
      .filter((k) => k !== 'trigger_candle_exit')
      .map((k) => ({ key: k, label: formatWhatIfSignalLabel(k) })),
  }));
}

export const WHAT_IF_SL_TYPES = Object.freeze([
  { id: 'pct', label: 'Fixed %' },
  { id: 'lookback_low/high', label: 'Swing H/L' },
  { id: 'atr_swing', label: 'ATR Swing' },
  { id: 'engulfing_boundary', label: 'Engulfing' },
  { id: 'streak_extreme', label: 'Streak' },
  { id: 'supertrend', label: 'Supertrend' },
  { id: 'trailing', label: 'Trailing SL' },
]);

export const WHAT_IF_TP_MODES = Object.freeze([
  { id: 'fixed', label: 'Fixed R:R' },
  { id: 'exp_rr_seq', label: 'R-Ladder' },
  { id: 'exp_rr_seq_switch', label: 'R-Ladder Switch' },
]);

function safeNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function safeNumArray(arr, fallback) {
  if (!Array.isArray(arr) || arr.length === 0) return [...fallback];
  const parsed = arr.map((v) => Number(v)).filter((n) => Number.isFinite(n));
  return parsed.length > 0 ? parsed : [...fallback];
}

export function parseRrSequenceInput(text, fallback) {
  if (Array.isArray(text)) return safeNumArray(text, fallback);
  const parts = String(text || '')
    .split(/[\s,]+/)
    .map((s) => parseFloat(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= -2 && n <= 50);
  return parts.length > 0 ? parts : [...fallback];
}

export function formatRrSequence(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return '';
  return arr.map((n) => Number(n)).filter(Number.isFinite).join(', ');
}

/**
 * Hydrates a complete strategy-aware Market Replay draft from a strategy's SessionConfig.
 * Adapts to Fixed %, Swing H/L, ATR Swing, Engulfing, Streak, Supertrend, Trailing SL,
 * Fixed R:R vs R-Ladder TP, Trailing Stop, Time Stop, and Trigger Candle Exit.
 */
export function buildMarketReplayDraftFromConfig(cfg) {
  const safe = cfg && typeof cfg === 'object' ? cfg : {};
  return {
    enabled_signals: Array.isArray(safe.enabled_signals) ? [...safe.enabled_signals] : [],
    signal_timeframes: safe.signal_timeframes && typeof safe.signal_timeframes === 'object' ? { ...safe.signal_timeframes } : {},
    required_signals: Array.isArray(safe.required_signals) ? [...safe.required_signals] : undefined,
    signal_logic: safe.signal_logic || 'all',
    entry_side: safe.entry_side || 'both',
    scan_interval: safe.scan_interval || '15m',
    // Stop-Loss (strategy-aware)
    sl_type: safe.sl_type || 'pct',
    sl_distance_pct: safeNum(safe.sl_distance_pct, 1.5),
    sl_lookback_period: safeNum(safe.sl_lookback_period, 5),
    sl_lookback_timeframe: safe.sl_lookback_timeframe || safe.scan_interval || '5m',
    sl_min_pct: safeNum(safe.sl_min_pct, 0.3),
    sl_max_pct: safeNum(safe.sl_max_pct, 3.0),
    sl_atr_period: safeNum(safe.sl_atr_period, 14),
    sl_atr_buffer_mult: safeNum(safe.sl_atr_buffer_mult, 0.2),
    sl_min_atr: safeNum(safe.sl_min_atr, 1.2),
    sl_max_atr: safeNum(safe.sl_max_atr, 2.5),
    // Take-Profit / R-Ladder
    tp_mode: safe.tp_mode || 'fixed',
    tp_ratio: safeNum(safe.tp_ratio, 2.0),
    live_rr_sequence: safeNumArray(safe.live_rr_sequence, [1.0, 2.0, 4.0]),
    exit_rr_sequence: safeNumArray(safe.exit_rr_sequence, [0.0, 1.0, 2.0]),
    peak_rr_switch_threshold: safeNum(safe.peak_rr_switch_threshold, 5.0),
    switched_live_rr_sequence: safeNumArray(safe.switched_live_rr_sequence, [1.0, 2.0, 3.0]),
    switched_exit_rr_sequence: safeNumArray(safe.switched_exit_rr_sequence, [0.0, 1.0, 1.5]),
    // Exit Modifiers
    trailing_stop_enabled: Boolean(safe.trailing_stop_enabled),
    trailing_stop_type: safe.trailing_stop_type || 'pct',
    trailing_stop_distance_pct: safeNum(safe.trailing_stop_distance_pct, 1.0),
    trailing_stop_rr: safeNum(safe.trailing_stop_rr, 1.0),
    trailing_activation_rr: safeNum(safe.trailing_activation_rr, 0.0),
    time_stop_enabled: Boolean(safe.time_stop_enabled),
    time_stop_candles: safeNum(safe.time_stop_candles, 12),
    time_stop_min_mfe_r: safeNum(safe.time_stop_min_mfe_r, 0.5),
    trigger_candle_exit_enabled: Boolean(safe.trigger_candle_exit_enabled),
    trigger_candle_exit_mode: safe.trigger_candle_exit_mode || 'close',
    trigger_candle_exit_n: safeNum(safe.trigger_candle_exit_n, 0),
  };
}

/**
 * Deterministic cache key payload covering all editable Market Replay parameters.
 */
export function buildMarketReplayCacheSignature(draft) {
  const d = buildMarketReplayDraftFromConfig(draft);
  return [
    [...d.enabled_signals].sort(),
    d.signal_logic,
    d.entry_side,
    d.scan_interval,
    d.sl_type,
    d.sl_distance_pct,
    d.sl_lookback_period,
    d.sl_lookback_timeframe,
    d.sl_min_pct,
    d.sl_max_pct,
    d.sl_atr_period,
    d.sl_atr_buffer_mult,
    d.sl_min_atr,
    d.sl_max_atr,
    d.tp_mode,
    d.tp_ratio,
    d.live_rr_sequence,
    d.exit_rr_sequence,
    d.peak_rr_switch_threshold,
    d.switched_live_rr_sequence,
    d.switched_exit_rr_sequence,
    d.trailing_stop_enabled,
    d.trailing_stop_type,
    d.trailing_stop_distance_pct,
    d.trailing_stop_rr,
    d.trailing_activation_rr,
    d.time_stop_enabled,
    d.time_stop_candles,
    d.time_stop_min_mfe_r,
    d.trigger_candle_exit_enabled,
    d.trigger_candle_exit_mode,
    d.trigger_candle_exit_n,
  ];
}

function sameNumberArray(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(Number(a[i]) - Number(b[i])) > 0.001) return false;
  }
  return true;
}

/**
 * Diffs a strategy-aware Market Replay draft against the strategy's baseConfig
 * and returns a SessionConfig-compliant patch + human-readable summary parts.
 */
export function diffMarketDraftToPatch(draft, baseConfig) {
  if (!draft || typeof draft !== 'object') return { patch: {}, parts: [] };
  const base = buildMarketReplayDraftFromConfig(baseConfig);
  const cur = buildMarketReplayDraftFromConfig(draft);
  const patch = {};
  const parts = [];

  const baseSigKey = [...base.enabled_signals].sort().join(',');
  const curSigKey = [...cur.enabled_signals].sort().join(',');
  if (cur.enabled_signals.length > 0 && curSigKey !== baseSigKey) {
    patch.enabled_signals = cur.enabled_signals;
    if (draft.signal_timeframes) patch.signal_timeframes = draft.signal_timeframes;
    parts.push(`${cur.enabled_signals.length} entry signals`);
  }
  if (cur.signal_logic !== base.signal_logic) {
    patch.signal_logic = cur.signal_logic;
    parts.push(`Logic ${cur.signal_logic.toUpperCase()}`);
  }
  if (cur.entry_side !== base.entry_side) {
    patch.entry_side = cur.entry_side;
    parts.push(`Side ${cur.entry_side.toUpperCase()}`);
  }
  if (cur.scan_interval !== base.scan_interval) {
    patch.scan_interval = cur.scan_interval;
    parts.push(`TF ${cur.scan_interval}`);
  }

  // Stop-Loss diffing (only include fields relevant to active SL type)
  if (cur.sl_type !== base.sl_type) {
    patch.sl_type = cur.sl_type;
    const lbl = WHAT_IF_SL_TYPES.find((o) => o.id === cur.sl_type)?.label || cur.sl_type;
    parts.push(`SL ${lbl}`);
  }
  if (cur.sl_type === 'pct' || cur.sl_type === 'trailing') {
    if (Math.abs(cur.sl_distance_pct - base.sl_distance_pct) > 0.001) {
      patch.sl_distance_pct = cur.sl_distance_pct;
      parts.push(`SL ${cur.sl_distance_pct}%`);
    }
  }
  if (cur.sl_type === 'lookback_low/high') {
    if (cur.sl_lookback_period !== base.sl_lookback_period) {
      patch.sl_lookback_period = cur.sl_lookback_period;
      parts.push(`SL ${cur.sl_lookback_period}b`);
    }
    if (cur.sl_lookback_timeframe !== base.sl_lookback_timeframe) {
      patch.sl_lookback_timeframe = cur.sl_lookback_timeframe;
      parts.push(`SL TF ${cur.sl_lookback_timeframe}`);
    }
  }
  if (cur.sl_type === 'atr_swing') {
    if (cur.sl_atr_period !== base.sl_atr_period) {
      patch.sl_atr_period = cur.sl_atr_period;
      parts.push(`ATR ${cur.sl_atr_period}`);
    }
    if (Math.abs(cur.sl_atr_buffer_mult - base.sl_atr_buffer_mult) > 0.001) {
      patch.sl_atr_buffer_mult = cur.sl_atr_buffer_mult;
      parts.push(`ATR buf ${cur.sl_atr_buffer_mult}x`);
    }
    if (Math.abs(cur.sl_min_atr - base.sl_min_atr) > 0.001) {
      patch.sl_min_atr = cur.sl_min_atr;
      parts.push(`Min ${cur.sl_min_atr} ATR`);
    }
    if (Math.abs(cur.sl_max_atr - base.sl_max_atr) > 0.001) {
      patch.sl_max_atr = cur.sl_max_atr;
      parts.push(`Max ${cur.sl_max_atr} ATR`);
    }
  }
  if (['lookback_low/high', 'engulfing_boundary', 'streak_extreme', 'supertrend'].includes(cur.sl_type)) {
    if (Math.abs(cur.sl_min_pct - base.sl_min_pct) > 0.001) {
      patch.sl_min_pct = cur.sl_min_pct;
      parts.push(`SL Min ${cur.sl_min_pct}%`);
    }
    if (Math.abs(cur.sl_max_pct - base.sl_max_pct) > 0.001) {
      patch.sl_max_pct = cur.sl_max_pct;
      parts.push(`SL Max ${cur.sl_max_pct}%`);
    }
  }

  // Take-Profit / R-Ladder diffing
  if (cur.tp_mode !== base.tp_mode) {
    patch.tp_mode = cur.tp_mode;
    const lbl = WHAT_IF_TP_MODES.find((o) => o.id === cur.tp_mode)?.label || cur.tp_mode;
    parts.push(`TP ${lbl}`);
  }
  if (cur.tp_mode === 'fixed') {
    if (Math.abs(cur.tp_ratio - base.tp_ratio) > 0.001) {
      patch.tp_ratio = cur.tp_ratio;
      parts.push(`TP ${cur.tp_ratio}R`);
    }
  } else {
    if (!sameNumberArray(cur.live_rr_sequence, base.live_rr_sequence)) {
      patch.live_rr_sequence = cur.live_rr_sequence;
      parts.push(`Triggers [${cur.live_rr_sequence.join(',')}]R`);
    }
    if (!sameNumberArray(cur.exit_rr_sequence, base.exit_rr_sequence)) {
      patch.exit_rr_sequence = cur.exit_rr_sequence;
      parts.push(`Locks [${cur.exit_rr_sequence.join(',')}]R`);
    }
    if (cur.tp_mode === 'exp_rr_seq_switch' && Math.abs(cur.peak_rr_switch_threshold - base.peak_rr_switch_threshold) > 0.001) {
      patch.peak_rr_switch_threshold = cur.peak_rr_switch_threshold;
      parts.push(`Switch ${cur.peak_rr_switch_threshold}R`);
    }
  }

  // Trailing Stop diffing
  if (cur.trailing_stop_enabled !== base.trailing_stop_enabled) {
    patch.trailing_stop_enabled = cur.trailing_stop_enabled;
    parts.push(cur.trailing_stop_enabled ? 'Trailing ON' : 'Trailing OFF');
  }
  if (cur.trailing_stop_enabled || cur.sl_type === 'trailing') {
    if (cur.trailing_stop_type !== base.trailing_stop_type) {
      patch.trailing_stop_type = cur.trailing_stop_type;
    }
    if (cur.trailing_stop_type === 'rr') {
      if (Math.abs(cur.trailing_stop_rr - base.trailing_stop_rr) > 0.001) {
        patch.trailing_stop_rr = cur.trailing_stop_rr;
        parts.push(`Trail ${cur.trailing_stop_rr}R`);
      }
    } else if (Math.abs(cur.trailing_stop_distance_pct - base.trailing_stop_distance_pct) > 0.001) {
      patch.trailing_stop_distance_pct = cur.trailing_stop_distance_pct;
      parts.push(`Trail ${cur.trailing_stop_distance_pct}%`);
    }
    if (Math.abs(cur.trailing_activation_rr - base.trailing_activation_rr) > 0.001) {
      patch.trailing_activation_rr = cur.trailing_activation_rr;
      parts.push(`Trail Act ${cur.trailing_activation_rr}R`);
    }
  }

  // Time Stop diffing
  if (cur.time_stop_enabled !== base.time_stop_enabled) {
    patch.time_stop_enabled = cur.time_stop_enabled;
    parts.push(cur.time_stop_enabled ? `Time Stop ${cur.time_stop_candles}b` : 'Time Stop OFF');
  }
  if (cur.time_stop_enabled) {
    if (cur.time_stop_candles !== base.time_stop_candles) {
      patch.time_stop_candles = cur.time_stop_candles;
      if (base.time_stop_enabled) parts.push(`Time Stop ${cur.time_stop_candles}b`);
    }
    if (Math.abs(cur.time_stop_min_mfe_r - base.time_stop_min_mfe_r) > 0.001) {
      patch.time_stop_min_mfe_r = cur.time_stop_min_mfe_r;
      parts.push(`Min MFE ${cur.time_stop_min_mfe_r}R`);
    }
  }

  // Trigger Candle Exit diffing
  if (cur.trigger_candle_exit_enabled !== base.trigger_candle_exit_enabled) {
    patch.trigger_candle_exit_enabled = cur.trigger_candle_exit_enabled;
    parts.push(cur.trigger_candle_exit_enabled ? 'Trigger Exit ON' : 'Trigger Exit OFF');
  }
  if (cur.trigger_candle_exit_enabled) {
    if (cur.trigger_candle_exit_mode !== base.trigger_candle_exit_mode) {
      patch.trigger_candle_exit_mode = cur.trigger_candle_exit_mode;
      parts.push(`Trigger ${cur.trigger_candle_exit_mode}`);
    }
    if (cur.trigger_candle_exit_n !== base.trigger_candle_exit_n) {
      patch.trigger_candle_exit_n = cur.trigger_candle_exit_n;
      parts.push(`Trigger N=${cur.trigger_candle_exit_n}`);
    }
  }

  return { patch, parts };
}

