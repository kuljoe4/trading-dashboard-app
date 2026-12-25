/**
 * Zero-allocation O(N) Kaufman Efficiency Ratio (ER) and Volatility Noise Band
 * indicator utilities + bounded FIFO cache.
 *
 * Designed for high-frequency multi-symbol scanning and backtesting with zero
 * intermediate array allocations (.map/.slice) and strict memory bounds.
 */

export interface EfficiencyNoiseCandle {
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
    openTime?: number;
    closeTime?: number;
    time?: number;
    timestamp?: number;
    isFinal?: boolean;
    isClosed?: boolean;
}

export type EfficiencyRatioMode = 'completed' | 'live';
export type NoiseBandAnchor = 'day_open' | 'rolling_open' | 'prev_close';
export type NoiseBandVolMethod = 'avg_abs_move' | 'atr';
export type NoiseBandMode = 'close_break' | 'closed_candle_confirm' | 'live_break';

export interface EfficiencyRatioOptions {
    period?: number;
    minThreshold?: number;
    directional?: boolean;
    mode?: EfficiencyRatioMode;
}

export interface EfficiencyRatioResult {
    sufficientData: boolean;
    er: number; // 0..1 (0 = pure chop, 1 = straight directional move)
    threshold: number;
    period: number;
    direction: 'LONG' | 'SHORT' | 'NEUTRAL';
    netChange: number;
    pathSum: number;
    evalClose: number;
    startClose: number;
    fired: boolean;
    side: 'LONG' | 'SHORT' | null;
    directional: boolean;
    mode: EfficiencyRatioMode;
    regime: 'TREND' | 'MODERATE' | 'CHOP';
}

export interface NoiseBandOptions {
    anchor?: NoiseBandAnchor;
    lookback?: number;
    multiplier?: number;
    volMethod?: NoiseBandVolMethod;
    mode?: NoiseBandMode;
    maxExpansionPct?: number; // 0 = disabled; otherwise max % of half-band beyond edge
    purpose?: 'entry' | 'exit';
    positionSide?: 'LONG' | 'SHORT';
}

export interface NoiseBandResult {
    sufficientData: boolean;
    anchor: number;
    anchorType: NoiseBandAnchor;
    upperBand: number;
    lowerBand: number;
    bandHalfWidth: number;
    bandWidthPct: number; // half-band width as % of anchor
    volMetricPct: number; // raw average move or ATR as % of anchor before multiplier
    livePrice: number;
    evalPrice: number;
    distToUpperPct: number; // positive = below upper band, negative = above upper band
    distToLowerPct: number; // positive = above lower band, negative = below lower band
    bandPosition: number; // -1 at lowerBand, 0 at anchor, +1 at upperBand (can exceed +/-1 on breakout)
    expansionPct: number; // % of half-band extended beyond the broken boundary (0 if inside)
    overCap: boolean;
    fired: boolean;
    side: 'LONG' | 'SHORT' | null;
    state: 'BREAKOUT_LONG' | 'BREAKOUT_SHORT' | 'OVER_CAP' | 'INSIDE' | 'EXIT_TRIGGERED' | 'INSUFFICIENT';
    lookback: number;
    multiplier: number;
    volMethod: NoiseBandVolMethod;
    mode: NoiseBandMode;
    maxExpansionPct: number;
}

const MS_PER_UTC_DAY = 86_400_000;

function clamp(val: number, min: number, max: number): number {
    if (!Number.isFinite(val)) return min;
    return val < min ? min : val > max ? max : val;
}

function getCandleTimestampMs(c: EfficiencyNoiseCandle | undefined): number {
    if (!c) return 0;
    const raw = c.openTime ?? c.time ?? c.timestamp ?? c.closeTime ?? 0;
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    // Handle seconds vs milliseconds defensively
    return raw < 1e11 ? raw * 1000 : raw;
}

/**
 * Resolve the index of the latest completed candle without allocating slices.
 * In live feeds the last element is typically the forming candle (`isFinal === false`).
 * If all candles are closed (e.g. historical backtest bar slice), falls back appropriately.
 */
function resolveCompletedEndIndex(candles: readonly EfficiencyNoiseCandle[], mode: 'completed' | 'live'): number {
    const len = candles.length;
    if (len === 0) return -1;
    if (mode === 'live') return len - 1;
    const last = candles[len - 1];
    if (last && (last.isFinal === true || last.isClosed === true)) {
        return len - 1;
    }
    if (last && (last.isFinal === false || last.isClosed === false)) {
        return len - 2;
    }
    // Standard Binance klineStore always appends the live candle at the tail even without isFinal flag.
    // Using len - 2 when len >= 2 guarantees closed-candle determinism when tail closedness is unknown.
    return len >= 2 ? len - 2 : len - 1;
}

/**
 * Compute Kaufman Efficiency Ratio (ER) in a single O(period) scalar pass.
 *
 * ER = |Close[end] - Close[end - N]| / sum_{k = end - N + 1..end} |Close[k] - Close[k - 1]|
 *
 * Time complexity: O(period) (~10 scalar ops)
 * Space complexity: O(1) (zero intermediate allocations)
 */
export function computeEfficiencyRatio(
    candles: readonly EfficiencyNoiseCandle[],
    options: EfficiencyRatioOptions = {}
): EfficiencyRatioResult {
    const period = Math.round(clamp(Number(options.period ?? 10), 2, 100));
    const threshold = clamp(Number(options.minThreshold ?? 0.35), 0.05, 0.95);
    const directional = options.directional !== false;
    const mode: EfficiencyRatioMode = options.mode === 'live' ? 'live' : 'completed';

    const endIdx = resolveCompletedEndIndex(candles, mode);
    const startIdx = endIdx - period;

    if (endIdx < 0 || startIdx < 0) {
        return {
            sufficientData: false,
            er: 0,
            threshold,
            period,
            direction: 'NEUTRAL',
            netChange: 0,
            pathSum: 0,
            evalClose: candles.length > 0 ? Number(candles[candles.length - 1]?.close ?? 0) : 0,
            startClose: 0,
            fired: false,
            side: null,
            directional,
            mode,
            regime: 'CHOP',
        };
    }

    const endClose = Number(candles[endIdx].close);
    const startClose = Number(candles[startIdx].close);
    if (!Number.isFinite(endClose) || !Number.isFinite(startClose) || endClose <= 0 || startClose <= 0) {
        return {
            sufficientData: false,
            er: 0,
            threshold,
            period,
            direction: 'NEUTRAL',
            netChange: 0,
            pathSum: 0,
            evalClose: 0,
            startClose: 0,
            fired: false,
            side: null,
            directional,
            mode,
            regime: 'CHOP',
        };
    }

    let pathSum = 0;
    let prevClose = startClose;
    for (let i = startIdx + 1; i <= endIdx; i++) {
        const c = Number(candles[i].close);
        if (Number.isFinite(c)) {
            pathSum += Math.abs(c - prevClose);
            prevClose = c;
        }
    }

    const netChange = endClose - startClose;
    const absNet = Math.abs(netChange);
    // Flat market (zero movement) => ER = 0 (no trend)
    const rawEr = pathSum > 1e-12 ? absNet / pathSum : 0;
    const er = clamp(rawEr, 0, 1);

    const direction: 'LONG' | 'SHORT' | 'NEUTRAL' =
        netChange > 1e-12 ? 'LONG' : netChange < -1e-12 ? 'SHORT' : 'NEUTRAL';

    const fired = er >= threshold && (!directional || direction !== 'NEUTRAL');
    const side: 'LONG' | 'SHORT' | null = fired
        ? (directional ? (direction === 'NEUTRAL' ? null : direction) : (direction === 'SHORT' ? 'SHORT' : 'LONG'))
        : null;

    const regime: 'TREND' | 'MODERATE' | 'CHOP' =
        er >= Math.max(threshold, 0.45) ? 'TREND' : er >= threshold * 0.7 ? 'MODERATE' : 'CHOP';

    return {
        sufficientData: true,
        er: Number(er.toFixed(4)),
        threshold: Number(threshold.toFixed(4)),
        period,
        direction,
        netChange,
        pathSum,
        evalClose: endClose,
        startClose,
        fired,
        side,
        directional,
        mode,
        regime,
    };
}

/**
 * Compute Volatility Noise Band in a single O(lookback) scalar pass.
 *
 * Adapted from intraday Volatility Noise Area models for 24/7 crypto futures:
 * - Anchor: UTC day open ('day_open'), rolling open N bars ago ('rolling_open'), or prior close ('prev_close')
 * - Volatility Envelope: mean(|close - open| / open) ('avg_abs_move') or Wilder ATR / anchor ('atr')
 * - Upper Band = anchor * (1 + multiplier * volMetric)
 * - Lower Band = anchor * (1 - multiplier * volMetric)
 * - Optional over-extension cap (`maxExpansionPct`) prevents chasing parabolic spikes.
 *
 * Time complexity: O(lookback) + O(bars_in_current_UTC_day) worst case, O(1) memory.
 */
export function computeNoiseBand(
    candles: readonly EfficiencyNoiseCandle[],
    options: NoiseBandOptions = {}
): NoiseBandResult {
    const anchorType: NoiseBandAnchor =
        options.anchor === 'rolling_open' || options.anchor === 'prev_close' ? options.anchor : 'day_open';
    const lookback = Math.round(clamp(Number(options.lookback ?? 14), 3, 100));
    const multiplier = clamp(Number(options.multiplier ?? 1.0), 0.2, 5.0);
    const volMethod: NoiseBandVolMethod = options.volMethod === 'atr' ? 'atr' : 'avg_abs_move';
    const mode: NoiseBandMode =
        options.mode === 'closed_candle_confirm' || options.mode === 'live_break'
            ? options.mode
            : 'close_break';
    const maxExpansionPct = clamp(Number(options.maxExpansionPct ?? 0), 0, 500);
    const purpose = options.purpose === 'exit' ? 'exit' : 'entry';

    const len = candles.length;
    const minBars = lookback + 2;
    const liveCandle = len > 0 ? candles[len - 1] : undefined;
    const livePrice = Number(liveCandle?.close ?? 0);

    if (len < minBars || !Number.isFinite(livePrice) || livePrice <= 0) {
        return {
            sufficientData: false,
            anchor: 0,
            anchorType,
            upperBand: 0,
            lowerBand: 0,
            bandHalfWidth: 0,
            bandWidthPct: 0,
            volMetricPct: 0,
            livePrice: Number.isFinite(livePrice) ? livePrice : 0,
            evalPrice: Number.isFinite(livePrice) ? livePrice : 0,
            distToUpperPct: 0,
            distToLowerPct: 0,
            bandPosition: 0,
            expansionPct: 0,
            overCap: false,
            fired: false,
            side: null,
            state: 'INSUFFICIENT',
            lookback,
            multiplier,
            volMethod,
            mode,
            maxExpansionPct,
        };
    }

    // Completed bar index used for volatility calculation (excludes currently forming bar to avoid distortion)
    const volEndIdx = len - 2;
    const volStartIdx = volEndIdx - lookback + 1;

    // Determine evaluation bar for breakout trigger
    const evalIdx = mode === 'live_break' ? len - 1 : len - 2;
    const evalCandle = candles[evalIdx];
    const evalPrice = Number(evalCandle.close);

    // 1. Resolve Anchor Price in O(1) allocations
    let anchor = 0;
    if (anchorType === 'prev_close') {
        const refIdx = Math.max(0, evalIdx - 1);
        anchor = Number(candles[refIdx].close);
    } else if (anchorType === 'rolling_open') {
        const refIdx = Math.max(0, evalIdx - lookback);
        anchor = Number(candles[refIdx].open);
    } else {
        // 'day_open': locate the first candle in the same UTC day as evalCandle
        const evalTs = getCandleTimestampMs(evalCandle);
        if (evalTs > 0) {
            const evalDay = Math.floor(evalTs / MS_PER_UTC_DAY);
            let dayStartIdx = evalIdx;
            // Scan backward until day changes (bounded by candles.length, typically <= 288 bars on 5m)
            for (let i = evalIdx - 1; i >= 0; i--) {
                const ts = getCandleTimestampMs(candles[i]);
                if (ts <= 0) break;
                if (Math.floor(ts / MS_PER_UTC_DAY) !== evalDay) {
                    break;
                }
                dayStartIdx = i;
            }
            anchor = Number(candles[dayStartIdx].open);
        } else {
            // Fallback when synthetic candles omit timestamps
            const refIdx = Math.max(0, evalIdx - lookback);
            anchor = Number(candles[refIdx].open);
        }
    }

    if (!Number.isFinite(anchor) || anchor <= 0) {
        anchor = Number(candles[Math.max(0, evalIdx - 1)].close) || livePrice;
    }

    // 2. Compute Noise Volatility Metric over `lookback` completed candles in a single O(lookback) loop
    let volRatio = 0; // fractional width relative to anchor (e.g., 0.012 = 1.2%)
    let count = 0;
    if (volMethod === 'atr') {
        let trSum = 0;
        for (let i = Math.max(1, volStartIdx); i <= volEndIdx; i++) {
            const cur = candles[i];
            const prev = candles[i - 1];
            const h = Number(cur.high);
            const l = Number(cur.low);
            const pc = Number(prev.close);
            if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(pc)) continue;
            const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
            trSum += tr;
            count++;
        }
        const atr = count > 0 ? trSum / count : 0;
        volRatio = anchor > 0 ? atr / anchor : 0;
    } else {
        // 'avg_abs_move': average |close - open| / open (plus tiny floor from high-low range for doji resilience)
        let moveSum = 0;
        for (let i = Math.max(0, volStartIdx); i <= volEndIdx; i++) {
            const cur = candles[i];
            const o = Number(cur.open);
            const c = Number(cur.close);
            const h = Number(cur.high);
            const l = Number(cur.low);
            if (!Number.isFinite(o) || o <= 0 || !Number.isFinite(c)) continue;
            const bodyMove = Math.abs(c - o) / o;
            // Blend 70% body noise + 30% bar range noise so pure doji candles never collapse band width to 0
            const rangeMove = Number.isFinite(h) && Number.isFinite(l) && h >= l ? (h - l) / o : bodyMove;
            moveSum += bodyMove * 0.7 + rangeMove * 0.3;
            count++;
        }
        volRatio = count > 0 ? moveSum / count : 0;
    }

    // Enforce safe floor so flat-tick pairs never divide by zero
    const safeVolRatio = Math.max(volRatio, 0.0005);
    const halfWidthRatio = safeVolRatio * multiplier;
    const bandHalfWidth = anchor * halfWidthRatio;
    const upperBand = anchor + bandHalfWidth;
    const lowerBand = Math.max(anchor * 0.01, anchor - bandHalfWidth);
    const bandWidthPct = halfWidthRatio * 100;
    const volMetricPct = safeVolRatio * 100;

    // 3. Evaluate position relative to bands
    const checkPrice = mode === 'live_break' ? livePrice : evalPrice;
    const distToUpperPct = checkPrice > 0 ? ((upperBand - checkPrice) / checkPrice) * 100 : 0;
    const distToLowerPct = checkPrice > 0 ? ((checkPrice - lowerBand) / checkPrice) * 100 : 0;
    const bandPosition = bandHalfWidth > 1e-12 ? (checkPrice - anchor) / bandHalfWidth : 0;

    // Exit mode: exit when price mean-reverts back across the anchor
    if (purpose === 'exit') {
        const posSide = options.positionSide;
        let exitTriggered = false;
        if (posSide === 'LONG') {
            exitTriggered = checkPrice < anchor;
        } else if (posSide === 'SHORT') {
            exitTriggered = checkPrice > anchor;
        } else {
            // Without explicit side, report anchor cross
            exitTriggered = checkPrice < upperBand && checkPrice > lowerBand;
        }
        return {
            sufficientData: true,
            anchor,
            anchorType,
            upperBand,
            lowerBand,
            bandHalfWidth,
            bandWidthPct: Number(bandWidthPct.toFixed(4)),
            volMetricPct: Number(volMetricPct.toFixed(4)),
            livePrice,
            evalPrice: checkPrice,
            distToUpperPct: Number(distToUpperPct.toFixed(4)),
            distToLowerPct: Number(distToLowerPct.toFixed(4)),
            bandPosition: Number(bandPosition.toFixed(4)),
            expansionPct: 0,
            overCap: false,
            fired: exitTriggered,
            side: exitTriggered ? (posSide ?? null) : null,
            state: exitTriggered ? 'EXIT_TRIGGERED' : 'INSIDE',
            lookback,
            multiplier,
            volMethod,
            mode,
            maxExpansionPct,
        };
    }

    // Entry mode: breakout above upperBand (LONG) or below lowerBand (SHORT)
    let brokeLong = checkPrice > upperBand;
    let brokeShort = checkPrice < lowerBand;

    // In 'closed_candle_confirm' mode, require BOTH the closed candle AND the live price to stay outside the band
    if (mode === 'closed_candle_confirm') {
        brokeLong = evalPrice > upperBand && livePrice > upperBand;
        brokeShort = evalPrice < lowerBand && livePrice < lowerBand;
    }

    let expansionPct = 0;
    if (brokeLong && bandHalfWidth > 1e-12) {
        expansionPct = ((checkPrice - upperBand) / bandHalfWidth) * 100;
    } else if (brokeShort && bandHalfWidth > 1e-12) {
        expansionPct = ((lowerBand - checkPrice) / bandHalfWidth) * 100;
    }

    const overCap = maxExpansionPct > 0 && (brokeLong || brokeShort) && expansionPct > maxExpansionPct;
    const fired = (brokeLong || brokeShort) && !overCap;
    const side: 'LONG' | 'SHORT' | null = fired ? (brokeLong ? 'LONG' : 'SHORT') : null;
    const state: NoiseBandResult['state'] = overCap
        ? 'OVER_CAP'
        : brokeLong
            ? 'BREAKOUT_LONG'
            : brokeShort
                ? 'BREAKOUT_SHORT'
                : 'INSIDE';

    return {
        sufficientData: true,
        anchor,
        anchorType,
        upperBand,
        lowerBand,
        bandHalfWidth,
        bandWidthPct: Number(bandWidthPct.toFixed(4)),
        volMetricPct: Number(volMetricPct.toFixed(4)),
        livePrice,
        evalPrice: checkPrice,
        distToUpperPct: Number(distToUpperPct.toFixed(4)),
        distToLowerPct: Number(distToLowerPct.toFixed(4)),
        bandPosition: Number(bandPosition.toFixed(4)),
        expansionPct: Number(Math.max(0, expansionPct).toFixed(2)),
        overCap,
        fired,
        side,
        state,
        lookback,
        multiplier,
        volMethod,
        mode,
        maxExpansionPct,
    };
}

/**
 * Bounded FIFO cache for tip-keyed indicator results.
 * Prevents unbounded heap growth during long-running 24/7 scanning or large backtests.
 */
export class BoundedIndicatorCache<T> {
    private readonly store = new Map<string, T>();
    private readonly maxSize: number;

    constructor(maxSize = 1000) {
        this.maxSize = Math.max(16, maxSize);
    }

    get(key: string): T | undefined {
        return this.store.get(key);
    }

    set(key: string, value: T): void {
        if (this.store.has(key)) {
            this.store.set(key, value);
            return;
        }
        if (this.store.size >= this.maxSize) {
            const oldestKey = this.store.keys().next().value;
            if (oldestKey !== undefined) {
                this.store.delete(oldestKey);
            }
        }
        this.store.set(key, value);
    }

    deleteByPrefix(prefix: string): void {
        for (const key of this.store.keys()) {
            if (key.startsWith(prefix)) {
                this.store.delete(key);
            }
        }
    }

    deleteBySymbol(symbol: string): void {
        const needle = `${symbol}:`;
        for (const key of this.store.keys()) {
            if (key.startsWith(needle) || key.includes(`:${needle}`)) {
                this.store.delete(key);
            }
        }
    }

    pruneByActiveSymbols(activeSymbols: Set<string>): void {
        if (!activeSymbols || activeSymbols.size === 0) return;
        for (const key of Array.from(this.store.keys())) {
            const normalized = key.startsWith('__bt__:') ? key.slice(7) : key;
            const sepIdx = normalized.indexOf(':');
            if (sepIdx > 0) {
                const sym = normalized.slice(0, sepIdx);
                if (!activeSymbols.has(sym)) {
                    this.store.delete(key);
                }
            }
        }
    }

    clear(): void {
        this.store.clear();
    }

    get size(): number {
        return this.store.size;
    }
}
