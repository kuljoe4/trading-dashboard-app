import { SessionConfig } from '../models/SessionConfig';
import { Candle } from './kline_store.service';
import type { ReplayCandleHistory } from './backtest-candle-history';
import {
  MTF_INTERVALS,
  evaluateSymbolMtfSync,
  computeBlendedPairCorrelation,
} from './mtf-correlation.util';

const VALID_INTERVAL_RE = /^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/;

export interface ParityPositionState {
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entry_price: number;
  entry_ts: number;
  qty: number;
  initial_sl: number;
  current_sl: number;
  initial_risk_usdt: number;
  active_risk_usdt: number;
  peak_rr: number;
  is_knife?: boolean;
}

export interface ExitSignalEvaluationOutcome {
  action: 'none' | 'close' | 'lock_sl';
  firedSignals: string[];
  reason?: string;
  proposedSl?: number;
}

export interface MtfGuardOutcome {
  allowed: boolean;
  syncScore: number | null;
  reason?: string;
}

/**
 * Resolves the fastest active timeframe referenced by entry/exit signals, SL lookback,
 * trigger-candle exit, or scan_interval across all per-symbol configs so lower-timeframe
 * signals (e.g. 5m EMA under a 1h scan_interval) step bar-by-bar with zero lookahead.
 */
export function resolveBacktestStepInterval(
  configs: SessionConfig[],
  scanInterval: string,
  parseIntervalToMs: (tf: string) => number,
): string {
  let fastestTf = VALID_INTERVAL_RE.test(scanInterval) ? scanInterval : '5m';
  let fastestMs = parseIntervalToMs(fastestTf);

  const consider = (tf?: string) => {
    if (!tf || tf === 'default' || !VALID_INTERVAL_RE.test(tf)) return;
    const ms = parseIntervalToMs(tf);
    if (ms > 0 && ms < fastestMs) {
      fastestMs = ms;
      fastestTf = tf;
    }
  };

  for (const cfg of configs) {
    if (!cfg) continue;
    consider(cfg.scan_interval);

    const allSignals = [
      ...(cfg.enabled_signals || []),
      ...(cfg.exit_signals || []),
    ];
    const params: any = cfg.signal_params || {};

    for (const sig of allSignals) {
      const baseType = sig.replace(/_\d+$/, '');
      consider(cfg.signal_timeframes?.[sig]);
      consider(cfg.signal_timeframes?.[baseType]);
      if (baseType === 'htf_breakout' || baseType === 'prev_day_breakout') {
        consider(params.htf_breakout_trigger_timeframe || (cfg as any).htf_breakout_trigger_timeframe);
      }
    }

    if (cfg.sl_type === 'lookback_low/high' || cfg.sl_type === 'atr_swing') {
      consider(cfg.sl_lookback_timeframe);
    }

    if (cfg.trigger_candle_exit_enabled) {
      consider(cfg.trigger_candle_exit_timeframe);
    }
  }

  return fastestTf;
}

/**
 * Builds a chronologically sorted, deduplicated timestamp timeline across all symbols
 * (after each symbol's warmup) along with O(1) per-symbol timestamp->index lookup maps.
 * Prevents multi-symbol timestamp skew when coins have different listing dates or gaps.
 */
export function buildAlignedBacktestTimeline(
  symbolCandlesMap: Map<string, Candle[]>,
  symbolWarmupMap: Map<string, number>,
): {
  timestamps: number[];
  symbolIndexByTs: Map<string, Map<number, number>>;
} {
  const tsSet = new Set<number>();
  const symbolIndexByTs = new Map<string, Map<number, number>>();

  for (const [symbol, candles] of symbolCandlesMap) {
    const warmup = Math.max(1, symbolWarmupMap.get(symbol) || 1);
    const idxMap = new Map<number, number>();
    for (let idx = warmup; idx < candles.length; idx++) {
      const t = candles[idx].time;
      idxMap.set(t, idx);
      tsSet.add(t);
    }
    symbolIndexByTs.set(symbol, idxMap);
  }

  const timestamps = Array.from(tsSet).sort((a, b) => a - b);
  return { timestamps, symbolIndexByTs };
}

/**
 * Parses an exit_signal_delays entry (numeric seconds or candle notation like "3c")
 * into milliseconds, matching OrderManagerService.checkExitSignals.
 */
export function parseExitDelayToMs(
  delay: number | string | undefined | null,
  signalTfMs: number,
): number {
  if (delay === undefined || delay === null) return 0;
  if (typeof delay === 'number') {
    return Number.isFinite(delay) && delay > 0 ? delay * 1000 : 0;
  }
  const str = String(delay).trim().toLowerCase();
  if (!str) return 0;
  const candleMatch = str.match(/^(\d+(?:\.\d+)?)c$/);
  if (candleMatch) {
    const count = parseFloat(candleMatch[1]);
    return Number.isFinite(count) && count > 0 ? count * Math.max(1000, signalTfMs) : 0;
  }
  const num = parseFloat(str);
  return Number.isFinite(num) && num > 0 ? num * 1000 : 0;
}

/**
 * Evaluates exit_signal_delays, exit_signals_override_ratchet, exit_signal_logic
 * ('any' | 'all' | 'combo'), required_exit_signals, and exit_signal_actions ('close' | 'lock_sl')
 * over SignalEngine's exit evaluation result.
 */
export function evaluateBacktestExitSignals(
  pos: ParityPositionState,
  currentPrice: number,
  currentTs: number,
  config: SessionConfig,
  exitCheck: { allFired: boolean; firedSignals: string[]; details?: Record<string, any> },
  stepInterval: string,
  parseIntervalToMs: (tf: string) => number,
): ExitSignalEvaluationOutcome {
  const details = exitCheck?.details || {};
  const configuredExits = Array.isArray(config.exit_signals) ? config.exit_signals : [];
  const delays: Record<string, any> = (config as any).exit_signal_delays || {};
  const actions: Record<string, string> = (config as any).exit_signal_actions || {};
  const logic = (config.exit_signal_logic || 'any').toLowerCase();
  const requiredSet = new Set<string>(Array.isArray(config.required_exit_signals) ? config.required_exit_signals : []);

  const detailKeys = Object.keys(details);
  const candidateKeys = detailKeys.length > 0 ? detailKeys : (exitCheck?.firedSignals || []);
  if (candidateKeys.length === 0) {
    return { action: 'none', firedSignals: [] };
  }

  const elapsedMs = Math.max(0, currentTs - pos.entry_ts);
  const activeFiredKeys: string[] = [];
  let totalExpectedSignals = 0;

  for (const key of candidateKeys) {
    const detail = details[key];
    const baseType = key.replace(/_\d+$/, '');
    const sigTf = config.signal_timeframes?.[key] || config.signal_timeframes?.[baseType] || config.scan_interval || stepInterval;
    const effectiveTf = sigTf === 'default' ? (config.scan_interval || stepInterval) : sigTf;
    const sigTfMs = parseIntervalToMs(effectiveTf);

    const rawDelay = delays[key] ?? delays[baseType] ?? 0;
    let delayMs = parseExitDelayToMs(rawDelay, sigTfMs);

    // Override delay to 0 when exit_signals_override_ratchet is enabled and price is past threshold in profit
    if (
      delayMs > 0 &&
      config.exit_signals_override_ratchet &&
      detail &&
      detail.threshold_is_price &&
      typeof detail.threshold === 'number' &&
      detail.threshold > 0
    ) {
      const inProfitPastThreshold = pos.direction === 'LONG'
        ? currentPrice > pos.entry_price && detail.threshold >= pos.entry_price
        : currentPrice < pos.entry_price && detail.threshold <= pos.entry_price;
      if (inProfitPastThreshold) {
        delayMs = 0;
      }
    }

    const isTriggerCandle = key === 'trigger_candle_exit';
    const isTrackedSignal = isTriggerCandle || configuredExits.includes(key) || configuredExits.includes(baseType);
    if (isTrackedSignal) totalExpectedSignals++;

    const isFired = detail ? Boolean(detail.fired) : (exitCheck.firedSignals || []).includes(key);
    if (isFired && elapsedMs >= delayMs) {
      activeFiredKeys.push(key);
    }
  }

  if (activeFiredKeys.length === 0) {
    return { action: 'none', firedSignals: [] };
  }

  // Evaluate exit_signal_logic ('any' | 'all' | 'combo')
  let triggered = false;
  if (logic === 'all') {
    const requiredCount = Math.max(configuredExits.length, totalExpectedSignals, 1);
    triggered = activeFiredKeys.length >= requiredCount;
  } else if (logic === 'combo') {
    if (requiredSet.size > 0) {
      let allRequiredMet = true;
      for (const req of requiredSet) {
        if (!activeFiredKeys.includes(req)) {
          allRequiredMet = false;
          break;
        }
      }
      triggered = allRequiredMet && activeFiredKeys.length > 0;
    } else {
      triggered = activeFiredKeys.length > 0;
    }
  } else {
    // 'any'
    triggered = activeFiredKeys.length > 0;
  }

  if (!triggered) {
    return { action: 'none', firedSignals: [] };
  }

  // Determine whether any active fired signal requests a market close vs lock_sl
  let hasCloseAction = false;
  for (const k of activeFiredKeys) {
    const baseType = k.replace(/_\d+$/, '');
    const act = actions[k] ?? actions[baseType] ?? 'close';
    if (act !== 'lock_sl') {
      hasCloseAction = true;
      break;
    }
  }

  if (hasCloseAction || logic === 'all' || logic === 'combo') {
    return {
      action: 'close',
      firedSignals: activeFiredKeys,
      reason: `EXIT_SIGNAL: ${activeFiredKeys.join(', ')}`,
    };
  }

  // Only 'lock_sl' actions fired: compute tightened SL level without crossing current price
  let bestSl: number | undefined;
  for (const k of activeFiredKeys) {
    const detail = details[k];
    let proposed = detail && detail.threshold_is_price && typeof detail.threshold === 'number' && detail.threshold > 0
      ? detail.threshold
      : (detail && typeof detail.value === 'number' && detail.value > 0 ? detail.value : currentPrice);

    if (!Number.isFinite(proposed) || proposed <= 0) {
      proposed = currentPrice;
    }

    // Clamp to stay strictly protective relative to currentPrice (avoid crossing market price)
    if (pos.direction === 'LONG') {
      const capped = Math.min(proposed, currentPrice * 0.9995);
      if (capped > pos.current_sl && (bestSl === undefined || capped > bestSl)) {
        bestSl = capped;
      }
    } else {
      const capped = Math.max(proposed, currentPrice * 1.0005);
      if (capped < pos.current_sl && (bestSl === undefined || capped < bestSl)) {
        bestSl = capped;
      }
    }
  }

  if (bestSl !== undefined) {
    return {
      action: 'lock_sl',
      firedSignals: activeFiredKeys,
      proposedSl: bestSl,
    };
  }

  return { action: 'none', firedSignals: activeFiredKeys };
}

/**
 * Computes live active risk (USDT) for a simulated position, honoring:
 * - force_risk_release
 * - Breakeven / profitable physical SL ratchet (releases risk to 0)
 * - release_risk_on_est_pnl_be (USDT or R:R threshold using SL + exit signal thresholds)
 * Immutable pos.initial_risk_usdt is preserved for all R:R calculations.
 */
export function computeBacktestActiveRisk(
  pos: ParityPositionState,
  config: SessionConfig,
  exitDetails?: Record<string, any>,
): number {
  if ((config as any).force_risk_release === true) {
    return 0;
  }

  const entry = pos.entry_price;
  const sl = pos.current_sl;
  const qty = pos.qty;
  const initRisk = pos.initial_risk_usdt;

  const isBreakevenOrBetter = pos.direction === 'LONG'
    ? sl >= entry
    : sl <= entry;

  if (isBreakevenOrBetter) {
    return 0;
  }

  const physicalRisk = Math.min(initRisk, Math.max(0, Math.abs(entry - sl) * qty));

  if ((config as any).release_risk_on_est_pnl_be === true && initRisk > 0) {
    let bestEstPnl = pos.direction === 'LONG'
      ? (sl - entry) * qty
      : (entry - sl) * qty;

    if (exitDetails) {
      for (const k in exitDetails) {
        if (!Object.prototype.hasOwnProperty.call(exitDetails, k)) continue;
        const d = exitDetails[k];
        if (d && d.threshold_is_price && typeof d.threshold === 'number' && d.threshold > 0 && Number.isFinite(d.threshold)) {
          const sigPnl = pos.direction === 'LONG'
            ? (d.threshold - entry) * qty
            : (entry - d.threshold) * qty;
          if (sigPnl > bestEstPnl) {
            bestEstPnl = sigPnl;
          }
        }
      }
    }

    const mode = (config as any).release_risk_est_pnl_mode === 'rr' ? 'rr' : 'usdt';
    if (mode === 'rr') {
      const minRr = Number((config as any).release_risk_est_pnl_min_rr ?? 0);
      const estRr = bestEstPnl / initRisk;
      if (estRr >= minRr) return 0;
    } else {
      const minUsdt = Number((config as any).release_risk_est_pnl_min_usdt ?? 0);
      if (bestEstPnl >= minUsdt) return 0;
    }
  }

  return physicalRisk;
}

/**
 * Computes effective max open trades, supporting auto_adjust_max_trades_enabled
 * (unlocks extra slots as existing positions become risk-free via BE ratchet).
 */
export function computeEffectiveMaxOpenTrades(
  activePositions: Iterable<ParityPositionState>,
  config: SessionConfig,
): number {
  const baseLimit = Math.max(1, Number(config.max_open_trades ?? 5));
  if (!config.auto_adjust_max_trades_enabled) {
    return baseLimit;
  }

  let riskFreeCount = 0;
  for (const pos of activePositions) {
    if ((pos.active_risk_usdt ?? pos.initial_risk_usdt) <= 0.0001) {
      riskFreeCount++;
    }
  }

  const minLimit = Math.max(1, Number(config.auto_adjust_max_trades_min ?? Math.min(1, baseLimit)));
  const maxLimit = Math.max(baseLimit, Number(config.auto_adjust_max_trades_max ?? Math.max(5, baseLimit + 2)));
  const step = Math.max(1, Number(config.auto_adjust_max_trades_step ?? 1));

  return Math.min(maxLimit, Math.max(minLimit, baseLimit + riskFreeCount * step));
}

/**
 * Evaluates knife-catch auto-ratchet milestones (knife_auto_ratchet_be_rr -> breakeven,
 * knife_auto_ratchet_lock_rr -> +0.5R), matching PositionTrackerService.checkKnifeTrailingStop.
 */
export function applyKnifeAutoRatchet(
  pos: ParityPositionState,
  config: SessionConfig,
): void {
  if (!pos.is_knife) return;
  const initialRiskDist = Math.abs(pos.entry_price - pos.initial_sl);
  if (initialRiskDist <= 0) return;

  const beRr = Number((config as any).knife_auto_ratchet_be_rr ?? 0.5);
  const lockRr = Number((config as any).knife_auto_ratchet_lock_rr ?? 1.0);

  if (lockRr > 0 && pos.peak_rr >= lockRr) {
    const lockedSl = pos.direction === 'LONG'
      ? pos.entry_price + initialRiskDist * 0.5
      : pos.entry_price - initialRiskDist * 0.5;
    if ((pos.direction === 'LONG' && lockedSl > pos.current_sl) || (pos.direction === 'SHORT' && lockedSl < pos.current_sl)) {
      pos.current_sl = lockedSl;
    }
  } else if (beRr > 0 && pos.peak_rr >= beRr) {
    const beSl = pos.entry_price;
    if ((pos.direction === 'LONG' && beSl > pos.current_sl) || (pos.direction === 'SHORT' && beSl < pos.current_sl)) {
      pos.current_sl = beSl;
    }
  }
}

/**
 * Checks whether a UTC timestamp falls within any configured trading_windows
 * (format: [{ start: "HH:MM", end: "HH:MM" }]), supporting overnight wrap.
 */
export function isTimestampInTradingWindows(
  tsMs: number,
  tradingWindows?: Array<{ start?: string; end?: string }> | null,
): boolean {
  if (!Array.isArray(tradingWindows) || tradingWindows.length === 0) {
    return true;
  }

  const validWindows = tradingWindows.filter(
    (w) => w && typeof w.start === 'string' && typeof w.end === 'string' && w.start.includes(':') && w.end.includes(':'),
  );
  if (validWindows.length === 0) return true;

  const dt = new Date(tsMs);
  const curMin = dt.getUTCHours() * 60 + dt.getUTCMinutes();

  const parseHHMM = (s: string): number => {
    const [hStr, mStr] = s.split(':');
    const h = Number(hStr);
    const m = Number(mStr);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return -1;
    return h * 60 + m;
  };

  for (const w of validWindows) {
    const startMin = parseHHMM(w.start!);
    const endMin = parseHHMM(w.end!);
    if (startMin < 0 || endMin < 0) continue;
    if (startMin === endMin) return true;
    if (startMin < endMin) {
      if (curMin >= startMin && curMin < endMin) return true;
    } else {
      // Overnight window (e.g. 22:00 - 02:00 UTC)
      if (curMin >= startMin || curMin < endMin) return true;
    }
  }

  return false;
}

/**
 * Enforces max_trades_per_period (over trades_period_min) and max_trades_24h.
 */
export function isEntryBlockedByFrequencyCaps(
  entryTimestamps: number[],
  nowMs: number,
  config: SessionConfig,
): boolean {
  const maxPerPeriod = Number(config.max_trades_per_period ?? 0);
  const periodMin = Math.max(1, Number(config.trades_period_min ?? 60));
  const max24h = Number(config.max_trades_24h ?? 0);

  if (maxPerPeriod <= 0 && max24h <= 0) return false;

  const periodCutoff = nowMs - periodMin * 60_000;
  const dayCutoff = nowMs - 86_400_000;

  let periodCount = 0;
  let dayCount = 0;

  for (let i = entryTimestamps.length - 1; i >= 0; i--) {
    const ts = entryTimestamps[i];
    if (ts < dayCutoff && ts < periodCutoff) break;
    if (ts >= periodCutoff) periodCount++;
    if (ts >= dayCutoff) dayCount++;
  }

  if (maxPerPeriod > 0 && periodCount >= maxPerPeriod) return true;
  if (max24h > 0 && dayCount >= max24h) return true;
  return false;
}

/**
 * Computes effective per-symbol anti-whipsaw cooldown in ms, supporting:
 * - anti_whipsaw_candle_delay * scanIntervalMs
 * - min_trade_interval_min * 60_000
 * - multi-timeframe anti_whipsaw_timeframes + anti_whipsaw_tf_delay_min
 * - anti_whipsaw_sl_only
 */
export function computeAntiWhipsawCooldownMs(
  lastExit: { time: number; reason: string } | undefined,
  config: SessionConfig,
  scanIntervalMs: number,
  parseIntervalToMs: (tf: string) => number,
): number {
  if (!lastExit) return 0;

  const lastExitWasStopLoss = lastExit.reason === 'STOP_LOSS' || lastExit.reason === 'STOP_LOSS_BREAKEVEN';
  const slOnlyBlocked = Boolean(config.anti_whipsaw_sl_only) && !lastExitWasStopLoss;

  let antiWhipsawMs = 0;
  if (!slOnlyBlocked) {
    const candleDelayBars = Math.max(0, Number(config.anti_whipsaw_candle_delay ?? 1));
    antiWhipsawMs = candleDelayBars * scanIntervalMs;

    const multiTfs: string[] = Array.isArray((config as any).anti_whipsaw_timeframes)
      ? (config as any).anti_whipsaw_timeframes
      : [];
    const tfDelayMinMap: Record<string, number> = (config as any).anti_whipsaw_tf_delay_min || {};

    for (const tf of multiTfs) {
      if (!tf || !VALID_INTERVAL_RE.test(tf)) continue;
      const explicitMin = Number(tfDelayMinMap[tf]);
      const tfCooldownMs = Number.isFinite(explicitMin) && explicitMin > 0
        ? explicitMin * 60_000
        : parseIntervalToMs(tf) * Math.max(1, candleDelayBars);
      if (tfCooldownMs > antiWhipsawMs) {
        antiWhipsawMs = tfCooldownMs;
      }
    }
  }

  const minTradeIntervalMs = Math.max(0, Number(config.min_trade_interval_min || 0)) * 60_000;
  return Math.max(antiWhipsawMs, minTradeIntervalMs);
}

/**
 * Mirrors execution.service.ts "after_opportunity" engulfing timing guard:
 * requires the previous completed scan-interval candle to have moved >= scan_pct_threshold
 * in the entry direction.
 */
export function passesAfterOpportunityTiming(
  scanCandles: Candle[] | undefined,
  direction: 'LONG' | 'SHORT',
  config: SessionConfig,
): boolean {
  if (config.engulfing_timing !== 'after_opportunity') return true;
  if (!Array.isArray(config.enabled_signals) || !config.enabled_signals.includes('engulfing')) return true;
  if (!scanCandles || scanCandles.length < 3) return false;

  const prevCandle = scanCandles[scanCandles.length - 2];
  const prevPrevCandle = scanCandles[scanCandles.length - 3];
  if (!prevCandle || !prevPrevCandle || !prevPrevCandle.close || prevPrevCandle.close <= 0) return false;

  const prevMomentum = ((prevCandle.close - prevPrevCandle.close) / prevPrevCandle.close) * 100;
  const threshold = Number(config.scan_pct_threshold ?? 0);
  return direction === 'LONG' ? prevMomentum >= threshold : prevMomentum <= -threshold;
}

/**
 * Mirrors execution.service.ts max_fee_drag_pct gate:
 * rejects entries where round-trip taker fees (0.08% default) consume too much of 1R risk.
 */
export function passesFeeDragGate(
  entryPrice: number,
  initialSl: number,
  qty: number,
  config: SessionConfig,
  roundTripFeeRate = 0.0008,
): boolean {
  const maxFeeDragPct = Number(config.max_fee_drag_pct ?? 5);
  if (!Number.isFinite(maxFeeDragPct) || maxFeeDragPct <= 0) return true;

  const prospectiveRiskUsdt = Math.abs(entryPrice - initialSl) * qty;
  if (prospectiveRiskUsdt <= 0) return true;

  const notional = entryPrice * qty;
  const estimatedFeeUsdt = notional * roundTripFeeRate;
  const feeDragPct = (estimatedFeeUsdt / prospectiveRiskUsdt) * 100;
  return feeDragPct <= maxFeeDragPct;
}

/**
 * Mirrors execution.service.ts MTF 15m/1h/4h Entry Sync Guard and Open-Position
 * Correlation Overlap Guard using time-aligned historical slices (zero lookahead).
 */
export function evaluateBacktestMtfGuards(
  symbol: string,
  direction: 'LONG' | 'SHORT',
  currentPrice: number,
  config: SessionConfig,
  symbolAlignedMap: Map<string, Candle[]> | undefined,
  allSymbolAlignedMaps: Map<string, Map<string, Candle[]>>,
  activePositions: Map<string, ParityPositionState>,
): MtfGuardOutcome {
  let syncScore: number | null = null;

  if (config.mtf_sync_entry_guard_enabled && symbolAlignedMap) {
    const candlesByInterval: Record<string, Candle[]> = {};
    let readyTfs = 0;
    for (const tf of MTF_INTERVALS) {
      const tfCandles = symbolAlignedMap.get(tf) || [];
      candlesByInterval[tf] = tfCandles;
      if (tfCandles.length >= 12) readyTfs++;
    }

    if (readyTfs >= 2) {
      const mtfEval = evaluateSymbolMtfSync({
        symbol,
        price: currentPrice,
        candlesByInterval,
      });
      syncScore = Number(mtfEval.syncScore ?? 0);
      const isLong = direction === 'LONG';
      const entryMode = config.mtf_sync_entry_mode === 'full_sync' ? 'full_sync' : 'partial_or_full';
      const aligned = isLong
        ? (entryMode === 'full_sync'
          ? mtfEval.syncState === 'bull_sync'
          : (mtfEval.syncState === 'bull_sync' || mtfEval.syncState === 'partial_bull'))
        : (entryMode === 'full_sync'
          ? mtfEval.syncState === 'bear_sync'
          : (mtfEval.syncState === 'bear_sync' || mtfEval.syncState === 'partial_bear'));

      if (!aligned) {
        return { allowed: false, syncScore, reason: 'mtf_sync_guard' };
      }
    }
  }

  if (config.mtf_corr_risk_guard_enabled && activePositions.size > 0 && symbolAlignedMap) {
    const maxOverlap = Math.min(0.98, Math.max(0.3, Number(config.mtf_corr_max_overlap ?? 0.75)));
    const candByTf: Record<string, Candle[]> = {};
    for (const tf of MTF_INTERVALS) {
      candByTf[tf] = symbolAlignedMap.get(tf) || [];
    }

    for (const openSym of activePositions.keys()) {
      if (!openSym || openSym === symbol) continue;
      const openMap = allSymbolAlignedMaps.get(openSym);
      if (!openMap) continue;
      const openByTf: Record<string, Candle[]> = {};
      for (const tf of MTF_INTERVALS) {
        openByTf[tf] = openMap.get(tf) || [];
      }
      const corrRes = computeBlendedPairCorrelation(candByTf, openByTf, 36);
      if (corrRes.blended !== null && Math.abs(corrRes.blended) >= maxOverlap) {
        return { allowed: false, syncScore, reason: 'mtf_corr_guard' };
      }
    }
  }

  return { allowed: true, syncScore };
}

export interface ExtraTimeframeCursorState {
  candles: ReplayCandleHistory;
  intervalMs: number;
  cursor: number;
  warmup: number;
  minWindowBars?: number;
  formingBar: Candle | null;
}

/**
 * Computes the minimum historical candle slice length needed for indicators running on `targetInterval`
 * without truncating UTC-day anchors (`noise_band` day_open, `vwap_filter` utc_day) or long rolling
 * lookbacks (`atr_percentile`, rolling VWAP) under the 200-bar fast-slice cap.
 */
export function computeMinHistoryWindowBars(
  config: SessionConfig,
  targetInterval: string,
  intervalMs: number,
  requiredWarmup: number,
): number {
  let minBars = Math.max(requiredWarmup * 2, 200);
  const allSignals = [
    ...(config.enabled_signals || []),
    ...(config.exit_signals || []),
  ];
  if (allSignals.length === 0) return minBars;

  const params: any = config.signal_params || {};
  const fallbackTf = config.scan_interval || targetInterval;
  const safeIntervalMs = Math.max(60_000, intervalMs || 300_000);
  const utcDayBars = Math.min(1450, Math.ceil(86_400_000 / safeIntervalMs) + 6);

  const resolveParam = (sig: string, base: string, key: string, def: any) => {
    const layered = params?.by_signal?.[sig]?.[key] ?? params?.by_signal?.[base]?.[key];
    if (layered !== undefined && layered !== null && layered !== '') return layered;
    if (params?.[key] !== undefined && params?.[key] !== null && params?.[key] !== '') return params[key];
    return def;
  };

  for (const sig of allSignals) {
    const baseType = sig.replace(/_\d+$/, '');
    let sigTf = config.signal_timeframes?.[sig] || config.signal_timeframes?.[baseType] || fallbackTf;
    if (!sigTf || sigTf === 'default') sigTf = fallbackTf;
    if (sigTf !== targetInterval) continue;

    if (baseType === 'noise_band') {
      const anchor = String(resolveParam(sig, baseType, 'noise_band_anchor', 'day_open'));
      if (anchor === 'day_open') {
        minBars = Math.max(minBars, utcDayBars);
      }
    } else if (baseType === 'vwap_filter') {
      const anchor = String(resolveParam(sig, baseType, 'vwap_anchor', 'utc_day'));
      if (anchor === 'utc_day') {
        minBars = Math.max(minBars, utcDayBars);
      } else {
        const rollingPeriod = Math.max(5, parseInt(String(resolveParam(sig, baseType, 'vwap_rolling_period', 50)), 10) || 50);
        minBars = Math.max(minBars, rollingPeriod + 6);
      }
    } else if (baseType === 'atr_percentile') {
      const period = Math.max(2, parseInt(String(resolveParam(sig, baseType, 'atr_pct_period', 14)), 10) || 14);
      const lookback = Math.max(10, parseInt(String(resolveParam(sig, baseType, 'atr_pct_lookback', 100)), 10) || 100);
      minBars = Math.max(minBars, period + lookback + 6);
    }
  }

  return minBars;
}

export interface SupersetCandleCacheEntry {
  candles: Candle[];
  fetchedAt: number;
  exhausted?: boolean;
}

/**
 * Builds a superset cache key scoped to (restBase, symbol, interval) so different backtest
 * durations or indicator warmup counts reuse the same cached candle history.
 */
export function buildCandleCacheKey(restBase: string, symbol: string, interval: string): string {
  return `${restBase}_${symbol}_${interval}`;
}

/**
 * Looks up a fresh superset candle entry and returns the exact trailing `totalCount` candles
 * (zero-copy when cached length <= totalCount, shallow tail slice when cached is a strict superset).
 */
export function lookupSupersetCandleCache(
  cacheMap: Map<string, SupersetCandleCacheEntry>,
  cacheKey: string,
  totalCount: number,
  now: number,
  ttlMs: number,
): Candle[] | null {
  const cached = cacheMap.get(cacheKey);
  if (!cached || (now - cached.fetchedAt) >= ttlMs) return null;
  if (cached.candles.length < totalCount && !cached.exhausted) return null;
  return cached.candles.length <= totalCount
    ? cached.candles
    : cached.candles.slice(-totalCount);
}

/**
 * Stores candles in the superset cache while preserving any larger fresh superset and enforcing
 * both max entry count and total candle memory budget via TTL + FIFO eviction.
 */
export function storeSupersetCandleCache(
  cacheMap: Map<string, SupersetCandleCacheEntry>,
  totalCachedCandles: number,
  cacheKey: string,
  candles: Candle[],
  now: number,
  exhausted: boolean,
  limits: { maxCandles: number; maxEntries: number; ttlMs: number },
): number {
  let nextTotal = totalCachedCandles;
  if (candles.length === 0 || candles.length > limits.maxCandles) return nextTotal;

  const existing = cacheMap.get(cacheKey);
  if (existing) {
    const isExistingFresh = (now - existing.fetchedAt) < limits.ttlMs;
    if (isExistingFresh && existing.candles.length > candles.length) {
      return nextTotal;
    }
    nextTotal = Math.max(0, nextTotal - existing.candles.length);
    cacheMap.delete(cacheKey);
  }

  if (cacheMap.size >= limits.maxEntries || nextTotal + candles.length > limits.maxCandles) {
    for (const [k, v] of cacheMap.entries()) {
      if (now - v.fetchedAt > limits.ttlMs) {
        nextTotal = Math.max(0, nextTotal - v.candles.length);
        cacheMap.delete(k);
      }
    }
  }

  while (
    cacheMap.size > 0 &&
    (cacheMap.size >= limits.maxEntries || nextTotal + candles.length > limits.maxCandles)
  ) {
    const oldestKey = cacheMap.keys().next().value;
    if (!oldestKey) break;
    const oldest = cacheMap.get(oldestKey);
    if (oldest) {
      nextTotal = Math.max(0, nextTotal - oldest.candles.length);
    }
    cacheMap.delete(oldestKey);
  }

  cacheMap.set(cacheKey, { candles, fetchedAt: now, exhausted });
  return nextTotal + candles.length;
}

/**
 * O(1) zero-allocation advancement of monotonic cursors and active higher-timeframe forming bars.
 * Runs on every bar so forming HTF candles remain bit-for-bit accurate with zero lookahead
 * without allocating Maps or array slices on idle bars.
 */
export function advanceExtraTimeframeCursors(
  baseIntervalMs: number,
  currentCandle: Candle,
  extraTfStates: Map<string, ExtraTimeframeCursorState>,
): void {
  const currentTs = currentCandle.time;
  const currentCloseTs = currentTs + baseIntervalMs - 1;

  for (const state of extraTfStates.values()) {
    const tfCandles = state.candles;
    const tfMs = state.intervalMs;

    while (state.cursor < tfCandles.length) {
      const c = tfCandles[state.cursor];
      const cClose = c.time + tfMs - 1;
      if (cClose <= currentCloseTs) {
        state.cursor++;
        if (state.formingBar && state.formingBar.time === c.time) {
          state.formingBar = null;
        }
      } else {
        break;
      }
    }

    if (tfMs > baseIntervalMs && state.cursor < tfCandles.length && tfCandles[state.cursor].time <= currentTs) {
      const bucketCandle = tfCandles[state.cursor];
      if (!state.formingBar || state.formingBar.time !== bucketCandle.time) {
        state.formingBar = {
          time: bucketCandle.time,
          open: currentCandle.open,
          high: currentCandle.high,
          low: currentCandle.low,
          close: currentCandle.close,
          volume: currentCandle.volume,
        };
      } else {
        state.formingBar.high = Math.max(state.formingBar.high, currentCandle.high);
        state.formingBar.low = Math.min(state.formingBar.low, currentCandle.low);
        state.formingBar.close = currentCandle.close;
        state.formingBar.volume += currentCandle.volume;
      }
    } else {
      state.formingBar = null;
    }
  }
}

/**
 * Lazily materializes bounded time-aligned candle slices for all timeframes on demand.
 */
export function materializeTimeAlignedMap(
  baseInterval: string,
  baseCandles: ReplayCandleHistory,
  currentIndex: number,
  baseWarmup: number,
  extraTfStates: Map<string, ExtraTimeframeCursorState>,
  baseMinWindowBars?: number,
): Map<string, Candle[]> {
  const map = new Map<string, Candle[]>();
  const baseMaxWindow = Math.max(baseWarmup * 2, 200, baseMinWindowBars ?? 0);
  const baseSliceStart = Math.max(0, currentIndex + 1 - baseMaxWindow);
  map.set(baseInterval, baseCandles.slice(baseSliceStart, currentIndex + 1));

  for (const [tf, state] of extraTfStates) {
    const tfCandles = state.candles;
    const maxWindow = Math.max(state.warmup * 2, 200, state.minWindowBars ?? 0);
    const sliceStart = Math.max(0, state.cursor - maxWindow);
    const completedSlice = tfCandles.slice(sliceStart, state.cursor);

    if (state.formingBar) {
      completedSlice.push({
        time: state.formingBar.time,
        open: state.formingBar.open,
        high: state.formingBar.high,
        low: state.formingBar.low,
        close: state.formingBar.close,
        volume: state.formingBar.volume,
        isFinal: false,
        isClosed: false,
      });
    }

    map.set(tf, completedSlice);
  }

  return map;
}

/**
 * Computes signed scanner momentum percentage in O(1) directly from cursor/forming state without slicing.
 * Matches live MomentumScannerService.calculateMomentum sign convention (>0 bullish, <0 bearish).
 * Returns null when fewer than (lookback + 1) candles are available.
 */
export function computeSignedScanMomentumPct(
  candles: ReplayCandleHistory,
  currentIndex: number,
  stepInterval: string,
  scanInterval: string,
  lookback: number,
  extraTfStates?: Map<string, ExtraTimeframeCursorState>,
): number | null {
  if (scanInterval !== stepInterval && extraTfStates && extraTfStates.has(scanInterval)) {
    const state = extraTfStates.get(scanInterval)!;
    const maxWindow = Math.max(state.warmup * 2, 200);
    const sliceStart = Math.max(0, state.cursor - maxWindow);
    const completedCount = state.cursor - sliceStart;
    const hasForming = state.formingBar !== null;
    const scanLen = completedCount + (hasForming ? 1 : 0);
    if (scanLen <= lookback) return null;

    const lastClose = hasForming
      ? state.formingBar!.close
      : state.candles[state.cursor - 1].close;
    const firstIdx = hasForming
      ? state.cursor - lookback
      : state.cursor - 1 - lookback;
    const firstClose = state.candles[firstIdx].close;
    return firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0;
  }

  const scanLen = currentIndex + 1;
  if (scanLen <= lookback) return null;
  const firstClose = candles[currentIndex - lookback].close;
  const lastClose = candles[currentIndex].close;
  return firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0;
}

/**
 * Computes unsigned scanner momentum percentage in O(1) directly from cursor/forming state without slicing.
 * Returns null when fewer than (lookback + 1) candles are available.
 */
export function computeScanMomentumPct(
  candles: ReplayCandleHistory,
  currentIndex: number,
  stepInterval: string,
  scanInterval: string,
  lookback: number,
  extraTfStates?: Map<string, ExtraTimeframeCursorState>,
): number | null {
  const signed = computeSignedScanMomentumPct(
    candles,
    currentIndex,
    stepInterval,
    scanInterval,
    lookback,
    extraTfStates,
  );
  return signed === null ? null : Math.abs(signed);
}

/**
 * Resolves which entry sides ('LONG' / 'SHORT') are eligible on a backtest bar,
 * mirroring live MomentumScannerService direction selection:
 * - Respects config.entry_side ('both' | 'long' | 'short').
 * - When useGlobalScanner is active with scan_pct_threshold > 0 and MACD Div/Conv
 *   reversal-direction override is NOT active, locks direction to the sign of
 *   signedScanMomPct (>= 0 -> LONG, < 0 -> SHORT) just like live scanning.
 */
export function resolveBacktestAllowedEntrySides(
  symCfg: Partial<SessionConfig>,
  useGlobalScanner: boolean,
  signedScanMomPct: number | null,
): Array<'LONG' | 'SHORT'> {
  const entrySide = String(symCfg.entry_side || 'both').toLowerCase();
  const allowsLong = entrySide === 'both' || entrySide === 'long';
  const allowsShort = entrySide === 'both' || entrySide === 'short';

  const scanThreshold = symCfg.scan_pct_threshold ?? 2.0;
  const allowsMacdReversalDirection =
    symCfg.discovery_mode === 'macd_div_conv' ||
    (Boolean(symCfg.macd_watchlist_ranking_enabled) && symCfg.macd_watchlist_follow_direction !== false);

  if (useGlobalScanner && scanThreshold > 0 && signedScanMomPct !== null && !allowsMacdReversalDirection) {
    const momSide: 'LONG' | 'SHORT' = signedScanMomPct >= 0 ? 'LONG' : 'SHORT';
    if (momSide === 'LONG') return allowsLong ? ['LONG'] : [];
    return allowsShort ? ['SHORT'] : [];
  }

  const sides: Array<'LONG' | 'SHORT'> = [];
  if (allowsLong) sides.push('LONG');
  if (allowsShort) sides.push('SHORT');
  return sides;
}

export const MAX_RECENT_REJECTIONS = 20;
export const MAX_RECENT_SIGNAL_MISSES = 5;

export interface BacktestRejectionEntry {
  ts: number;
  symbol: string;
  direction?: 'LONG' | 'SHORT';
  gate: string;
  reason: string;
  detail?: string;
}

/**
 * Fixed-capacity O(1) ring buffer retaining only the latest N rejection records.
 * Avoids unbounded memory growth and array shifting during high-bar-count backtests.
 */
export class BoundedRejectionBuffer {
  private readonly slots: Array<BacktestRejectionEntry | undefined>;
  private writeIndex = 0;
  private count = 0;
  public readonly capacity: number;

  constructor(capacity: number = MAX_RECENT_REJECTIONS) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.slots = new Array(this.capacity);
  }

  push(entry: BacktestRejectionEntry): void {
    this.slots[this.writeIndex] = entry;
    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }
  }

  get size(): number {
    return this.count;
  }

  /** Returns retained entries ordered newest-first (at most `capacity` items). */
  toNewestFirstArray(): BacktestRejectionEntry[] {
    if (this.count === 0) return [];
    const result: BacktestRejectionEntry[] = new Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const idx = (this.writeIndex - 1 - i + this.capacity) % this.capacity;
      result[i] = this.slots[idx]!;
    }
    return result;
  }
}

/** Replay a fixed list as the live scanner's explicit targets, not as two independent signal probes. */
export function resolveLiveReplayEntrySides(
  config: Partial<SessionConfig>, explicit: boolean, momentum: number | null,
): Array<'LONG' | 'SHORT'> {
  const side = String(config.entry_side || 'both').toLowerCase();
  const directionDiscovery = (config.discovery_mode === 'change_pct' && side === 'long')
    || (config.discovery_mode === 'loss_pct' && side === 'short');
  const pinned = explicit || config.watchlist_size === 1
    || (directionDiscovery && (config.scan_pct_threshold ?? 0) <= 0);
  if (momentum === null) return [];
  // MACD ranking is not reconstructed from historical watchlist state. Do not
  // pretend its direction is known; retain the signal-side fallback and disclose it.
  if ((!explicit && config.discovery_mode === 'macd_div_conv')
    || (config.macd_watchlist_ranking_enabled && config.macd_watchlist_follow_direction !== false)) {
    return resolveBacktestAllowedEntrySides(config, false, momentum);
  }
  if (pinned && side === 'long') return ['LONG'];
  if (pinned && side === 'short') return ['SHORT'];
  const direction = momentum >= 0 ? 'LONG' : 'SHORT';
  return side === 'both' || side === direction.toLowerCase() ? [direction] : [];
}

export interface ReplayClosedTrade {
  entry_ts: number;
  exit_ts: number;
  exit_reason: string;
  pnl: number;
  is_knife?: boolean;
}

/** Mirrors the live wall-clock candle gate, plus the independent minimum interval. */
export function isLiveReplayCooldownBlocked(
  trades: readonly ReplayClosedTrade[], config: SessionConfig, now: number,
  candidateKnife: boolean, parseInterval: (tf: string) => number,
): boolean {
  const last = trades[trades.length - 1];
  if (!last) return false;
  if (now < last.exit_ts + Math.max(0, Number(config.min_trade_interval_min || 0)) * 60_000) return true;
  const bars = Math.max(0, Number(config.anti_whipsaw_candle_delay ?? 1));
  const delay = Math.max(0, Number(config.anti_whipsaw_tf_delay_min ?? 0)) * 60_000;
  if (!bars && !delay) return false;
  const explicit = Array.isArray(config.anti_whipsaw_timeframes) ? config.anti_whipsaw_timeframes : [];
  const timeframes = new Set<string>(explicit.filter(tf => VALID_INTERVAL_RE.test(tf)));
  if (!timeframes.size) {
    timeframes.add(config.scan_interval || '1m');
    const maxTf = config.anti_whipsaw_max_tf || '4h';
    const cap = maxTf === 'none' ? Infinity : parseInterval(maxTf);
    for (const sig of config.enabled_signals || []) {
      const tf = config.signal_timeframes?.[sig];
      if (tf && VALID_INTERVAL_RE.test(tf) && parseInterval(tf) <= cap) timeframes.add(tf);
    }
  }
  let floor = now - delay;
  for (const tf of timeframes) {
    const ms = parseInterval(tf);
    if (bars > 0 && ms > 0) floor = Math.min(floor, Math.floor(now / ms) * ms - (bars - 1) * ms);
  }
  for (let i = trades.length - 1; i >= 0; i--) {
    const t = trades[i];
    if (t.exit_ts < floor) break;
    if (config.anti_whipsaw_allow_knife && candidateKnife && t.is_knife) continue;
    const reason = String(t.exit_reason).toUpperCase();
    if (config.anti_whipsaw_sl_only && !reason.includes('SL') && !reason.includes('STOP')
      && !(t.pnl < 0 && !reason.includes('TP') && !reason.includes('TAKE_PROFIT'))) continue;
    for (const ts of [t.entry_ts, t.exit_ts]) {
      if (ts > now) continue;
      if (delay > 0 && now < ts + delay) return true;
      if (bars > 0) for (const tf of timeframes) {
        const ms = parseInterval(tf);
        if (ms > 0 && ts >= Math.floor(now / ms) * ms - (bars - 1) * ms) return true;
      }
    }
  }
  return false;
}

export interface HistoricalFundingEvent {
  time: number;
  rate: number;
  markPrice: number;
}
export function fundingCashflow(direction: 'LONG' | 'SHORT', qty: number, event: HistoricalFundingEvent): number {
  return (direction === 'LONG' ? -1 : 1) * qty * event.markPrice * event.rate;
}
/** Adverse fill model, not an observed historical order-book execution. */
export function adverseFill(price: number, direction: 'LONG' | 'SHORT', entry: boolean, slippagePct: number): number {
  const buy = (direction === 'LONG') === entry;
  return price * (1 + (buy ? 1 : -1) * slippagePct / 100);
}
