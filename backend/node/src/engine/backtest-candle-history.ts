import type { Candle } from './kline_store.service';

/** Ordinary candle arrays satisfy this read-only historical interface too. */
export interface ReplayCandleHistory extends ArrayLike<Candle> {
  slice(start?: number, end?: number): Candle[];
  timeAt?(index: number): number;
}

// Seven IEEE-754 doubles and one byte of optional-property flags, 57 bytes
// per candle. Never round prices, timestamps, volume, or close time.
const STRIDE = 7;
const HAS_CLOSE_TIME = 1;
const HAS_CLOSED = 2;
const IS_CLOSED = 4;
const HAS_FINAL = 8;
const IS_FINAL = 16;

/**
 * Packed immutable numeric history. Decode only active lookback windows
 * into ordinary Candle objects so existing signal implementations are unchanged.
 * A bounded direct-mapped window cache avoids recreating the same 200 candles
 * on each 5m step. The backing arrays never retain per-row JS objects.
 */
export function packReplayCandles(candles: Candle[], windowSize = 200): ReplayCandleHistory {
  // Exchange history should be chronological. Keep map semantics for duplicate
  // timestamps and ensure a cursor can traverse unusual out-of-order input.
  let ordered = candles;
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].time < ordered[i - 1].time) {
      ordered = candles.slice().sort((a, b) => a.time - b.time);
      break;
    }
  }
  const length = ordered.length;
  const values = new Float64Array(length * STRIDE);
  const flags = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const c = ordered[i];
    const j = i * STRIDE;
    values[j] = c.time;
    values[j + 1] = c.open;
    values[j + 2] = c.high;
    values[j + 3] = c.low;
    values[j + 4] = c.close;
    values[j + 5] = c.volume;
    values[j + 6] = c.closeTime ?? NaN;
    flags[i] = (c.closeTime !== undefined ? HAS_CLOSE_TIME : 0)
      | (c.isClosed !== undefined ? HAS_CLOSED : 0) | (c.isClosed ? IS_CLOSED : 0)
      | (c.isFinal !== undefined ? HAS_FINAL : 0) | (c.isFinal ? IS_FINAL : 0);
  }
  // Stable objects for the bounded window, not the whole history.
  const cacheSize = Math.max(1, Math.min(length || 1, 2048, Math.max(256, windowSize)));
  const cache = new Array<Candle | undefined>(cacheSize);
  const indices = new Int32Array(cacheSize).fill(-1);
  const at = (i: number): Candle | undefined => {
    if (!Number.isInteger(i) || i < 0 || i >= length) return undefined;
    const slot = i % cacheSize;
    if (indices[slot] === i) return cache[slot];
    const j = i * STRIDE;
    const f = flags[i];
    const c: Candle = {
      time: values[j], open: values[j + 1], high: values[j + 2],
      low: values[j + 3], close: values[j + 4], volume: values[j + 5],
    };
    if (f & HAS_CLOSE_TIME) c.closeTime = values[j + 6];
    if (f & HAS_CLOSED) c.isClosed = Boolean(f & IS_CLOSED);
    if (f & HAS_FINAL) c.isFinal = Boolean(f & IS_FINAL);
    indices[slot] = i;
    cache[slot] = c;
    return c;
  };
  const bound = (n: number) => n < 0 ? Math.max(0, length + Math.trunc(n)) : Math.min(length, Math.max(0, Math.trunc(n) || 0));
  const view = {
    length,
    timeAt: (i: number) => i >= 0 && i < length ? values[i * STRIDE] : NaN,
    slice(start = 0, end = length): Candle[] {
      const lo = bound(start), hi = Math.max(lo, bound(end));
      const out = new Array<Candle>(hi - lo);
      for (let i = lo; i < hi; i++) out[i - lo] = at(i)!;
      return out;
    },
  };
  // Only the documented read-only numeric indexing, length and slice surface
  // is exposed; all signal windows materialized via slice are real arrays.
  return new Proxy(view, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) return at(Number(prop));
      return Reflect.get(target, prop, receiver);
    },
    set() { throw new TypeError('Historical replay candles are read-only'); },
  }) as ReplayCandleHistory;
}

export function replayCandleTime(history: ReplayCandleHistory, index: number): number {
  return history.timeAt ? history.timeAt(index) : history[index]?.time ?? NaN;
}

/** The only retained timeline is the unique list of UTC timestamps. */
export function buildReplayTimestampTimeline(
  histories: Map<string, ReplayCandleHistory>, warmups: Map<string, number>,
): number[] {
  const times = new Set<number>();
  for (const [symbol, history] of histories) {
    for (let i = Math.max(1, warmups.get(symbol) || 1); i < history.length; i++) {
      times.add(replayCandleTime(history, i));
    }
  }
  return Array.from(times).sort((a, b) => a - b);
}

/**
 * Advance one monotonically increasing per-symbol cursor. At duplicate times,
 * the last row wins, just like the previous timestamp->index map.
 */
export function findReplayIndex(history: ReplayCandleHistory, start: number, ts: number): { next: number; index?: number } {
  let next = start, index: number | undefined;
  while (next < history.length && replayCandleTime(history, next) <= ts) {
    if (replayCandleTime(history, next) === ts) index = next;
    next++;
  }
  return { next, index };
}
