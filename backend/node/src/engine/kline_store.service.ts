import { Injectable, Logger, OnModuleDestroy, OnApplicationShutdown } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, MoreThanOrEqual, LessThanOrEqual, Between } from 'typeorm';
import { Kline as KlineEntity } from '../models/entities/Kline.entity';

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime?: number;
  isFinal?: boolean;
  isClosed?: boolean;
}

@Injectable()
export class KlineStoreService implements OnModuleDestroy, OnApplicationShutdown {
  private readonly logger = new Logger(KlineStoreService.name);
  private klines: Map<string, Candle[]> = new Map();
  // O(1) secondary index: symbol -> Set of `${symbol}_${interval}` keys in `this.klines`
  private readonly symbolKeys: Map<string, Set<string>> = new Map();
  private readonly MAX_CANDLES = this.readMaxCandles();
  private static readonly HARD_MAX_CANDLES = 500;
  // Per-key retention override when a strategy's required warmup exceeds KLINE_MAX_CANDLES
  private readonly keyMaxCandles: Map<string, number> = new Map();

  // BOLT OPTIMIZATION: Stable caches for completed candles to allow O(1) lookbacks
  private readonly hlStableCache = new Map<string, { time: number; minLow: number; maxHigh: number; count: number; reason?: string }>();

  // BOLT OPTIMIZATION: Cache pre-parsed milliseconds values for interval strings
  private readonly intervalMsCache = new Map<string, number>();

  // DOWNSAMPLING OPTIMIZATION: Metadata cache to make downsampling lazy & O(1) during the same tick
  private readonly synthMeta = new Map<string, { last1mTime: number; last1mClose: number }>();
  // Track which symbol_interval keys contain only 1m-synthesized candles (never seeded by native REST/DB/WS)
  private readonly synthesizedKeys = new Set<string>();
  private readonly lastUpdatedMap = new Map<string, number>();
  private lastPersistErrLogTs = 0;
  private readonly pendingPersistCandles = new Map<string, {
    id: string;
    symbol: string;
    interval: string;
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }>();
  private persistFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private persistFlushing = false;
  private static readonly PERSIST_FLUSH_DELAY_MS = 1500;
  private static readonly PERSIST_MAX_BATCH_BUFFER = 500;
  private static readonly DEFAULT_TTL_MS = 30 * 60 * 1000; // 30 minutes TTL for unmonitored candle buffers
  private static readonly SOFT_1M_RETENTION_MS = 10 * 60 * 1000; // Retain fresh off-watchlist 1m buffers in RAM up to 10m
  private static readonly SOFT_1M_MAX_OFF_WATCHLIST = 30;

  constructor(
    @InjectRepository(KlineEntity)
    private readonly klineRepository: Repository<KlineEntity>,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.flushPendingPersists();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.flushPendingPersists();
  }

  private setKlineBuffer(key: string, candles: Candle[]): void {
    this.klines.set(key, candles);
    const sep = key.lastIndexOf('_');
    if (sep > 0) {
      const symbol = key.slice(0, sep);
      let keys = this.symbolKeys.get(symbol);
      if (!keys) {
        keys = new Set<string>();
        this.symbolKeys.set(symbol, keys);
      }
      keys.add(key);
    }
  }

  private deleteKlineBuffer(key: string): void {
    this.klines.delete(key);
    const sep = key.lastIndexOf('_');
    if (sep > 0) {
      const symbol = key.slice(0, sep);
      const keys = this.symbolKeys.get(symbol);
      if (keys) {
        keys.delete(key);
        if (keys.size === 0) {
          this.symbolKeys.delete(symbol);
        }
      }
    }
  }

  private readMaxCandles(): number {
    const parsed = Number(process.env.KLINE_MAX_CANDLES || 200);
    return Number.isFinite(parsed) ? Math.min(Math.max(Math.floor(parsed), 50), 500) : 200;
  }

  getMaxCandles(): number {
    return this.MAX_CANDLES;
  }

  private getEffectiveMaxCandles(key: string): number {
    return Math.max(this.MAX_CANDLES, this.keyMaxCandles.get(key) || 0);
  }

  /**
   * Ensures a symbol/interval buffer retains at least `minCandles` (capped at HARD_MAX_CANDLES)
   * without inflating memory for symbols/intervals whose strategies fit within MAX_CANDLES.
   */
  ensureCapacity(symbol: string, interval: string, minCandles: number): number {
    const effectiveInterval = (!interval || interval === 'default') ? '1m' : interval;
    const key = `${symbol}_${effectiveInterval}`;
    const parsed = Number(minCandles);
    if (!Number.isFinite(parsed) || parsed <= this.MAX_CANDLES) {
      return this.getEffectiveMaxCandles(key);
    }
    const target = Math.min(KlineStoreService.HARD_MAX_CANDLES, Math.ceil(parsed));
    const current = this.keyMaxCandles.get(key) || this.MAX_CANDLES;
    const next = Math.max(current, target);
    this.keyMaxCandles.set(key, next);
    return next;
  }

  isSynthesizedOnly(symbol: string, interval: string): boolean {
    const effectiveInterval = (!interval || interval === 'default') ? '1m' : interval;
    return this.synthesizedKeys.has(`${symbol}_${effectiveInterval}`);
  }

  getNativeCandleCount(symbol: string, interval: string): number {
    const effectiveInterval = (!interval || interval === 'default') ? '1m' : interval;
    const key = `${symbol}_${effectiveInterval}`;
    if (this.synthesizedKeys.has(key)) return 0;
    return this.klines.get(key)?.length ?? 0;
  }

  /**
   * Returns unique symbols currently buffered in RAM (optionally filtered to a specific interval).
   * Zero DB / exchange calls — used by on-demand pattern rankers.
   */
  getBufferedSymbols(interval?: string): string[] {
    const out = new Set<string>();
    const suffix = interval ? `_${interval}` : null;
    for (const [key, list] of this.klines.entries()) {
      if (!list || list.length === 0) continue;
      if (suffix) {
        if (!key.endsWith(suffix)) continue;
        const sym = key.slice(0, key.length - suffix.length);
        if (sym) out.add(sym);
      } else {
        const sep = key.lastIndexOf('_');
        if (sep > 0) out.add(key.slice(0, sep));
      }
    }
    return Array.from(out);
  }

  private static readonly EMPTY_ARRAY: Candle[] = [];

  async upsertCandle(symbol: string, interval: string, kline: any) {
    const key = `${symbol}_${interval}`;
    this.lastUpdatedMap.set(key, Date.now());
    let existing = this.klines.get(key);
    if (!existing || this.synthesizedKeys.has(key)) {
      existing = [];
      this.setKlineBuffer(key, existing);
      this.synthesizedKeys.delete(key);
    }

    // BOLT OPTIMIZATION: Parse kline data into local variables first to avoid premature object allocation
    // Use open time (t) instead of close time (T) for more reliable interval indexing
    const time = parseInt(kline.t || kline[0] || Date.now(), 10);
    const open = parseFloat(kline.o || kline[1] || 0);
    const high = parseFloat(kline.h || kline[2] || 0);
    const low = parseFloat(kline.l || kline[3] || 0);
    const close = parseFloat(kline.c || kline[4] || 0);
    const volume = parseFloat(kline.q || kline[7] || 0); // Standardize to Quote Volume (USDT)

    // BOLT OPTIMIZATION: Replace [].every() with direct numeric checks to avoid array allocation and functional calls
    const isValidCandle = Number.isFinite(open) && open > 0 &&
                          Number.isFinite(high) && high > 0 &&
                          Number.isFinite(low) && low > 0 &&
                          Number.isFinite(close) && close > 0;

    if (!isValidCandle) {
      this.logger.verbose(
        `Ignoring invalid candle for ${symbol}/${interval} at ${time}: open=${open}, high=${high}, low=${low}, close=${close}`,
      );
      return;
    }

    const lastIdx = existing.length - 1;

    // BOLT OPTIMIZATION: O(1) paths for real-time streams
    if (existing.length > 0) {
      const lastCandle = existing[lastIdx];
      
      if (lastCandle.time === time) {
        // BOLT OPTIMIZATION: Mutate existing object in-place to avoid new allocations for every market tick
        lastCandle.open = open;
        lastCandle.high = high;
        lastCandle.low = low;
        lastCandle.close = close;
        lastCandle.volume = volume;
        return;
      } 
      
      if (time > lastCandle.time) {
        // Persist completed higher-timeframe candle to DB if it's new.
        // Skip 1m candles: they expire within 2m of any restart and account for >90% of DB tuple/WAL churn.
        if (interval !== '1m') {
          this.persistCandle(symbol, interval, lastCandle).catch(() => {});
        }

        // New candle arriving - allocate only once per interval
        existing.push({ time, open, high, low, close, volume });
        const maxForKey = this.getEffectiveMaxCandles(key);
        if (existing.length > maxForKey) {
          existing.shift(); // O(1) removal from start (for small N like 500)
        }
        return;
      }
    } else {
      existing.push({ time, open, high, low, close, volume });
      return;
    }

    // Fallback for out-of-order candles (rare in real-time)
    const idx = existing.findIndex(c => c.time === time);
    if (idx !== -1) {
      const c = existing[idx];
      c.open = open;
      c.high = high;
      c.low = low;
      c.close = close;
      c.volume = volume;
    } else {
      existing.push({ time, open, high, low, close, volume });
      existing.sort((a, b) => a.time - b.time);
      const maxForKey = this.getEffectiveMaxCandles(key);
      if (existing.length > maxForKey) {
        existing.shift();
      }
    }
  }

  /**
   * Synchronizes the forming (latest) candle's close, high, and low with the live ticker price
   * across all cached intervals for a symbol. Also rolls over to a new forming candle bucket when
   * wall-clock time crosses an interval boundary between WebSocket kline frames so completed candle
   * lookbacks never become falsely stale.
   */
  syncLivePrice(symbol: string, price: number): void {
    if (!symbol || !Number.isFinite(price) || price <= 0) return;
    const keys = this.symbolKeys.get(symbol);
    if (!keys || keys.size === 0) return;
    const prefixLen = symbol.length + 1;
    const now = Date.now();
    for (const key of keys) {
      const candles = this.klines.get(key);
      if (!candles || candles.length === 0) continue;
      const last = candles[candles.length - 1];
      if (!last) continue;

      const interval = key.slice(prefixLen);
      if (last.time > 1000000000000 && interval) {
        const intervalMs = this.parseIntervalToMs(interval);
        if (intervalMs > 0) {
          const currentBucketTime = Math.floor(now / intervalMs) * intervalMs;
          if (currentBucketTime > last.time && (currentBucketTime - last.time) <= intervalMs * 2) {
            const openPrice = last.close > 0 ? last.close : price;
            candles.push({
              time: currentBucketTime,
              open: openPrice,
              high: Math.max(openPrice, price),
              low: Math.min(openPrice, price),
              close: price,
              volume: 0,
            });
            const maxForKey = this.getEffectiveMaxCandles(key);
            if (candles.length > maxForKey) {
              candles.shift();
            }
            this.lastUpdatedMap.set(key, now);
            continue;
          }
        }
      }

      last.close = price;
      if (price > last.high) last.high = price;
      if (price < last.low) last.low = price;
    }
  }

  /**
   * Synthesize higher timeframe candles by downsampling 1m candles in memory.
   */
  synthesizeHigherInterval(symbol: string, targetInterval: string, sourceInterval: string = '1m'): Candle[] {
    const sourceKey = `${symbol}_${sourceInterval}`;
    const sourceCandles = this.klines.get(sourceKey);
    if (!sourceCandles || sourceCandles.length === 0) {
      return KlineStoreService.EMPTY_ARRAY;
    }

    const targetMs = this.parseIntervalToMs(targetInterval);
    const sourceMs = this.parseIntervalToMs(sourceInterval);

    if (targetMs <= sourceMs) {
      return sourceCandles;
    }

    const buckets = new Map<number, Candle>();

    for (let i = 0; i < sourceCandles.length; i++) {
      const c = sourceCandles[i];
      const bucketTime = Math.floor(c.time / targetMs) * targetMs;
      let b = buckets.get(bucketTime);
      if (!b) {
        b = {
          time: bucketTime,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        };
        buckets.set(bucketTime, b);
      } else {
        if (c.high > b.high) b.high = c.high;
        if (c.low < b.low) b.low = c.low;
        b.close = c.close;
        b.volume += c.volume;
      }
    }

    const synthesized = Array.from(buckets.values()).sort((a, b) => a.time - b.time);
    // Drop unaligned leading partial bucket so a partial 1m tail never masquerades as a full completed HTF candle
    if (synthesized.length > 1 && sourceCandles[0].time > synthesized[0].time) {
      synthesized.shift();
    }

    const targetKey = `${symbol}_${targetInterval}`;
    const existingNative = this.klines.get(targetKey);
    const hasNative = Boolean(existingNative && existingNative.length > 0 && !this.synthesizedKeys.has(targetKey));
    const last1m = sourceCandles[sourceCandles.length - 1];

    // Never clobber native REST/DB/WS candles with fewer synthesized buckets
    if (hasNative && existingNative && existingNative.length >= synthesized.length) {
      if (last1m) {
        this.updateHTFTailFrom1m(existingNative, targetKey, targetInterval, last1m);
        this.synthMeta.set(targetKey, {
          last1mTime: last1m.time,
          last1mClose: last1m.close,
        });
      }
      return existingNative;
    }

    this.setKlineBuffer(targetKey, synthesized);
    this.synthesizedKeys.add(targetKey);

    // Track metadata for lazy freshness validation
    if (last1m) {
      this.synthMeta.set(targetKey, {
        last1mTime: last1m.time,
        last1mClose: last1m.close,
      });
    }

    return synthesized;
  }

  getRecentCandles(symbol: string, interval: string, count: number): Candle[] {
    const raw = this.getRawCandles(symbol, interval);
    if (!raw || raw.length === 0) return KlineStoreService.EMPTY_ARRAY;
    return raw.slice(-count);
  }

  /**
   * Read-only cache peek that does NOT trigger 1m synthesis or reset pruning TTLs.
   * Used by catalog HTF EMA ranking to stay strictly zero-footprint.
   */
  peekRawCandles(symbol: string, interval: string): Candle[] | undefined {
    return this.klines.get(`${symbol}_${interval}`);
  }

  /**
   * BOLT OPTIMIZATION: Provides direct access to the internal candle array.
   * Synthesizes higher intervals lazily on demand only when native candles are absent.
   */
  getRawCandles(symbol: string, interval: string): Candle[] {
    const key = `${symbol}_${interval}`;
    let candles = this.klines.get(key);
    const isNative = Boolean(candles && candles.length > 0 && !this.synthesizedKeys.has(key));
    if (candles && candles.length > 0) {
      this.lastUpdatedMap.set(key, Date.now());
    }

    if (interval !== '1m') {
      const source1mKey = `${symbol}_1m`;
      const source1m = this.klines.get(source1mKey);

      if (source1m && source1m.length > 0) {
        this.lastUpdatedMap.set(source1mKey, Date.now());
        const last1m = source1m[source1m.length - 1];
        const meta = this.synthMeta.get(key);
        const is1mUpdated = !meta || meta.last1mTime !== last1m.time || meta.last1mClose !== last1m.close;

        // If native candles exist, never overwrite them with 1m synthesis; only tail-update when 1m advances
        if (isNative && candles) {
          if (is1mUpdated) {
            this.updateHTFTailFrom1m(candles, key, interval, last1m);
            this.synthMeta.set(key, { last1mTime: last1m.time, last1mClose: last1m.close });
          }
          return candles;
        }

        // Check if synthesized cache is missing or stale
        if (!candles || is1mUpdated) {
          const synthesized = this.synthesizeHigherInterval(symbol, interval, '1m');
          if (!candles || synthesized.length >= candles.length) {
            candles = synthesized;
            this.lastUpdatedMap.set(key, Date.now());
          } else if (is1mUpdated) {
            this.updateHTFTailFrom1m(candles, key, interval, last1m);
            this.synthMeta.set(key, { last1mTime: last1m.time, last1mClose: last1m.close });
          }
        }
      }
    }

    return candles || KlineStoreService.EMPTY_ARRAY;
  }

  private updateHTFTailFrom1m(candles: Candle[], key: string, interval: string, last1m: Candle) {
    if (!candles || candles.length === 0 || !last1m) return;
    const targetMs = this.parseIntervalToMs(interval);
    const bucketTime = Math.floor(last1m.time / targetMs) * targetMs;
    const lastHTF = candles[candles.length - 1];

    if (bucketTime === lastHTF.time && last1m.time >= lastHTF.time) {
      if (last1m.high > lastHTF.high) lastHTF.high = last1m.high;
      if (last1m.low < lastHTF.low) lastHTF.low = last1m.low;
      lastHTF.close = last1m.close;
    } else if (bucketTime > lastHTF.time) {
      // New HTF bucket started
      candles.push({
        time: bucketTime,
        open: last1m.open,
        high: last1m.high,
        low: last1m.low,
        close: last1m.close,
        volume: last1m.volume,
      });
      const maxForKey = this.getEffectiveMaxCandles(key);
      if (candles.length > maxForKey) {
        candles.shift();
      }
    }
  }

  /**
   * BOLT OPTIMIZATION: Calculate min/max extremes in a single pass with stable caching for completed candles.
   * This turns O(N) into O(1) for the vast majority of calls and eliminates hot-path string allocations/logging.
   */
  public parseIntervalToMs(interval: string): number {
    // Robust Defensive Guard: ensure interval is a valid, non-empty string before slicing or parsing
    if (typeof interval !== 'string' || !interval) {
      return 60 * 1000; // default to 1m
    }

    // BOLT OPTIMIZATION: Return cached parsed ms value if present to skip string slicing/parsing
    const cached = this.intervalMsCache.get(interval);
    if (cached !== undefined) return cached;

    const unit = interval.slice(-1);
    const value = parseInt(interval.slice(0, -1), 10);
    let ms = 60 * 1000; // default to 1m
    if (!isNaN(value) && value > 0) {
      switch (unit) {
        case 'm': ms = value * 60 * 1000; break;
        case 'h': ms = value * 60 * 60 * 1000; break;
        case 'd': ms = value * 24 * 60 * 60 * 1000; break;
        case 'w': ms = value * 7 * 24 * 60 * 60 * 1000; break;
        case 'M': ms = value * 30 * 24 * 60 * 60 * 1000; break;
      }
    }
    this.intervalMsCache.set(interval, ms);
    return ms;
  }

  /**
   * Helper to verify if the last completed candle is too old relative to the expected interval.
   * Returns true if stale, false otherwise.
   */
  private isLookbackStale(
    targetCandle: Candle,
    expectedIntervalMs: number,
    symbol: string,
    interval: string
  ): boolean {
    if (targetCandle.time > 1000000000000) {
      const ageMs = Date.now() - targetCandle.time;
      const maxAgeMs = expectedIntervalMs * 2.5;
      if (ageMs > maxAgeMs) {
        this.logger.warn(
          `[Lookback Validation] STALE_DATA: Completed candle for ${symbol} (${interval}) is too old. Age: ${Math.round(ageMs / 1000)}s (Last Candle Time: ${targetCandle.time}), Max Allowed: ${Math.round(maxAgeMs / 1000)}s. Invalidating lookback extremes (delegating to RiskEngine policy).`,
        );
        return true;
      }
    }
    return false;
  }

  getLookbackExtremes(
    symbol: string,
    interval: string,
    period: number,
    includeForming: boolean = true,
  ): { minLow: number; maxHigh: number; reason?: string } {
    const effectiveInterval = (!interval || interval === 'default') ? '1m' : interval;
    const key = `${symbol}_${effectiveInterval}`;
    const candles = this.getRawCandles(symbol, effectiveInterval);
    if (candles.length > 0) {
      this.lastUpdatedMap.set(key, Date.now());
    }

    if (period === 0) {
      if (candles.length === 0) {
        return { minLow: 0, maxHigh: 0, reason: 'too_few_candles' };
      }
      const currentCandle = candles[candles.length - 1];
      const expectedIntervalMs = this.parseIntervalToMs(effectiveInterval);
      if (this.isLookbackStale(currentCandle, expectedIntervalMs, symbol, effectiveInterval)) {
        return { minLow: 0, maxHigh: 0, reason: 'stale_data' };
      }
      // Do not store in hlStableCache because the current forming candle mutates on every tick
      return { minLow: currentCandle.low, maxHigh: currentCandle.high };
    }

    if (candles.length < period + 1) {
      return { minLow: 0, maxHigh: 0, reason: 'too_few_candles' };
    }

    const endIdx = candles.length - 1;
    const startIdx = Math.max(0, endIdx - period);
    const targetCandle = candles[endIdx - 1];
    const formingCandle = candles[endIdx];

    const expectedIntervalMs = this.parseIntervalToMs(effectiveInterval);

    // BOLT OPTIMIZATION: Try stable cache FIRST before any O(N) loops.
    // Completed candles [startIdx .. endIdx - 1] are immutable, so their extremes remain static
    // while the live forming candle (candles[endIdx]) is merged in O(1) on read.
    const stableKey = `${symbol}:${effectiveInterval}:${period}`;
    const stable = this.hlStableCache.get(stableKey);

    if (stable && stable.time === targetCandle.time && stable.count === period) {
      if (stable.reason) {
        return { minLow: 0, maxHigh: 0, reason: stable.reason };
      }
      if (this.isLookbackStale(targetCandle, expectedIntervalMs, symbol, effectiveInterval)) {
        this.hlStableCache.delete(stableKey);
        return { minLow: 0, maxHigh: 0, reason: 'stale_data' };
      }
      if (includeForming && formingCandle) {
        return {
          minLow: Math.min(stable.minLow, formingCandle.low),
          maxHigh: Math.max(stable.maxHigh, formingCandle.high),
        };
      }
      return { minLow: stable.minLow, maxHigh: stable.maxHigh };
    }

    if (this.isLookbackStale(targetCandle, expectedIntervalMs, symbol, effectiveInterval)) {
      this.hlStableCache.set(stableKey, { time: targetCandle.time, minLow: 0, maxHigh: 0, count: period, reason: 'stale_data' });
      return { minLow: 0, maxHigh: 0, reason: 'stale_data' };
    }

    // 2. Gap Detection & Auto-Repair: Scan consecutive completed candles within the lookback window for time gaps.
    for (let i = startIdx + 1; i < endIdx; i++) {
      const currentCandle = candles[i];
      const prevCandle = candles[i - 1];
      const delta = currentCandle.time - prevCandle.time;

      if (delta > expectedIntervalMs * 1.5) {
        // Auto-repair small gaps (up to 4 intervals e.g. 1-3 missing candles)
        if (delta <= expectedIntervalMs * 4) {
          const missingCount = Math.floor(delta / expectedIntervalMs) - 1;
          if (missingCount > 0 && missingCount <= 3) {
            const repairedCandles: Candle[] = [];
            let lastPrice = prevCandle.close;
            for (let m = 1; m <= missingCount; m++) {
              repairedCandles.push({
                time: prevCandle.time + (m * expectedIntervalMs),
                open: lastPrice,
                high: lastPrice,
                low: lastPrice,
                close: lastPrice,
                volume: 0,
              });
            }
            // Splice synthetic candles into in-memory array
            candles.splice(i, 0, ...repairedCandles);
            this.logger.log(
              `[KlineStoreService] Auto-repaired ${missingCount} missing candle(s) for ${symbol} (${effectiveInterval}) around time ${prevCandle.time}.`,
            );
            // Re-evaluate since array length changed
            return this.getLookbackExtremes(symbol, interval, period, includeForming);
          }
        }

        this.logger.warn(
          `[Lookback Validation] TIME_GAP: Detected data gap of ${Math.round(delta / 1000)}s between consecutive candles at times ${prevCandle.time} and ${currentCandle.time} for ${symbol} (${effectiveInterval}). Expected Interval: ${Math.round(expectedIntervalMs / 1000)}s (Threshold: ${Math.round(expectedIntervalMs * 1.5 / 1000)}s). Lookback period: ${period}. Invalidating lookback extremes (delegating to RiskEngine policy).`,
        );
        this.hlStableCache.set(stableKey, { time: targetCandle.time, minLow: 0, maxHigh: 0, count: period, reason: 'time_gap' });
        return { minLow: 0, maxHigh: 0, reason: 'time_gap' };
      }
    }

    let minLow = Infinity;
    let maxHigh = -Infinity;

    for (let i = startIdx; i < endIdx; i++) {
      const candle = candles[i];
      if (candle.low < minLow) minLow = candle.low;
      if (candle.high > maxHigh) maxHigh = candle.high;
    }

    // Maintain stable cache for completed candles only
    this.hlStableCache.set(stableKey, {
      time: targetCandle.time,
      minLow,
      maxHigh,
      count: period,
    });

    if (this.hlStableCache.size > 1000) {
      const iter = this.hlStableCache.keys();
      for (let i = 0; i < 100; i++) {
        const next = iter.next();
        if (next.done) break;
        this.hlStableCache.delete(next.value);
      }
    }

    if (includeForming && formingCandle) {
      return {
        minLow: Math.min(minLow, formingCandle.low),
        maxHigh: Math.max(maxHigh, formingCandle.high),
      };
    }

    return { minLow, maxHigh };
  }

  private invalidateSymbolIntervalCaches(symbol: string, interval: string) {
    const key = `${symbol}_${interval}`;
    this.synthMeta.delete(key);
    const prefix = `${symbol}:${interval}:`;
    for (const stableKey of Array.from(this.hlStableCache.keys())) {
      if (stableKey.startsWith(prefix)) {
        this.hlStableCache.delete(stableKey);
      }
    }
  }

  async seedFromRest(symbol: string, interval: string, klines: any[]) {
    const key = `${symbol}_${interval}`;
    const candles: Candle[] = klines.map((k: any) => ({
      time: parseInt(k[0], 10),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[7]),
    }));

    // Keep only the last N candles (respecting any dynamic warmup capacity override for this key)
    const maxForKey = this.getEffectiveMaxCandles(key);
    const trimmed = candles.slice(-maxForKey);
    this.setKlineBuffer(key, trimmed);
    this.synthesizedKeys.delete(key);
    this.lastUpdatedMap.set(key, Date.now());
    this.invalidateSymbolIntervalCaches(symbol, interval);
    this.logger.verbose(`Seeded ${trimmed.length} candles for ${symbol}/${interval}`);

    // Persist higher-timeframe candles to DB for future warm boots (skip 1m to avoid DB bloat & TCP egress spikes)
    if (interval !== '1m') {
      this.bulkPersist(symbol, interval, trimmed.slice(-150)).catch(() => {});
    }
  }

  async loadFromDb(symbol: string, interval: string, count: number): Promise<number> {
    if (interval === '1m') return 0;
    try {
      const entities = await this.klineRepository.find({
        where: { symbol, interval },
        order: { time: 'DESC' },
        take: count,
      });

      if (entities.length > 0) {
        const candles: Candle[] = entities.reverse().map(e => ({
          time: Number(e.time),
          open: Number(e.open),
          high: Number(e.high),
          low: Number(e.low),
          close: Number(e.close),
          volume: Number(e.volume),
        }));

        const key = `${symbol}_${interval}`;
        this.setKlineBuffer(key, candles);
        this.synthesizedKeys.delete(key);
        this.lastUpdatedMap.set(key, Date.now());
        this.invalidateSymbolIntervalCaches(symbol, interval);
        return candles.length;
      }
    } catch (err: any) {
      this.logger.error(`Failed to load klines from DB: ${err.message}`);
    }
    return 0;
  }

  /**
   * Read-only historical DB query for interactive chart scroll-back pagination.
   * Never mutates or evicts the hot RAM candle buffer used by live signal evaluation.
   */
  async queryHistoricalFromDb(
    symbol: string,
    interval: string,
    count: number,
    endTime?: number,
    startTime?: number,
  ): Promise<Candle[]> {
    if (interval === '1m') return [];
    try {
      const where: any = { symbol, interval };
      if (startTime !== undefined && endTime !== undefined) {
        where.time = Between(startTime, endTime);
      } else if (endTime !== undefined) {
        where.time = LessThanOrEqual(endTime);
      } else if (startTime !== undefined) {
        where.time = MoreThanOrEqual(startTime);
      }
      const entities = await this.klineRepository.find({
        where,
        order: { time: 'DESC' },
        take: count,
      });
      if (!entities || entities.length === 0) return [];
      return entities.reverse().map(e => ({
        time: Number(e.time),
        open: Number(e.open),
        high: Number(e.high),
        low: Number(e.low),
        close: Number(e.close),
        volume: Number(e.volume || 0),
      }));
    } catch (err: any) {
      this.logger.warn(`Failed historical DB kline query for ${symbol}/${interval}: ${err?.message || err}`);
      return [];
    }
  }

  private logPersistError(action: string, symbol: string, interval: string, err: any) {
    const now = Date.now();
    if (now - this.lastPersistErrLogTs >= 60000) {
      this.lastPersistErrLogTs = now;
      this.logger.warn(`[KlineStore] Failed to ${action} for ${symbol}/${interval}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async persistCandle(symbol: string, interval: string, candle: Candle) {
    const id = `${symbol}_${interval}_${candle.time}`;
    this.pendingPersistCandles.set(id, {
      id,
      symbol,
      interval,
      time: candle.time,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
    });

    if (this.pendingPersistCandles.size >= KlineStoreService.PERSIST_MAX_BATCH_BUFFER) {
      await this.flushPendingPersists();
      return;
    }

    if (!this.persistFlushTimer) {
      this.persistFlushTimer = setTimeout(() => {
        this.persistFlushTimer = null;
        this.flushPendingPersists().catch(() => {});
      }, KlineStoreService.PERSIST_FLUSH_DELAY_MS);
      if (typeof (this.persistFlushTimer as any).unref === 'function') {
        (this.persistFlushTimer as any).unref();
      }
    }
  }

  async flushPendingPersists(): Promise<void> {
    if (this.persistFlushTimer) {
      clearTimeout(this.persistFlushTimer);
      this.persistFlushTimer = null;
    }
    if (this.persistFlushing || this.pendingPersistCandles.size === 0) return;
    const conn = (this.klineRepository as any)?.manager?.connection;
    if (conn && typeof conn.isInitialized === 'boolean' && !conn.isInitialized) {
      this.pendingPersistCandles.clear();
      return;
    }
    this.persistFlushing = true;
    try {
      while (this.pendingPersistCandles.size > 0) {
        const batch = Array.from(this.pendingPersistCandles.values());
        this.pendingPersistCandles.clear();
        for (let i = 0; i < batch.length; i += 100) {
          const chunk = batch.slice(i, i + 100);
          try {
            await this.klineRepository.upsert(chunk, ['id']);
          } catch (err) {
            this.logPersistError('flush batched candles', chunk[0]?.symbol || 'BATCH', chunk[0]?.interval || '*', err);
          }
        }
      }
    } finally {
      this.persistFlushing = false;
    }
  }

  private async bulkPersist(symbol: string, interval: string, candles: Candle[]) {
    try {
      const entities = candles.map(c => ({
        id: `${symbol}_${interval}_${c.time}`,
        symbol,
        interval,
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      }));

      // Chunk large inserts to avoid parameter limits
      for (let i = 0; i < entities.length; i += 100) {
        await this.klineRepository.upsert(entities.slice(i, i + 100), ['id']);
      }
    } catch (err) {
      this.logPersistError('bulk persist candles', symbol, interval, err);
    }
  }

  async persistHistoricalCandles(symbol: string, interval: string, candles: Candle[]): Promise<void> {
    if (!candles || candles.length === 0 || interval === '1m') return;
    await this.bulkPersist(symbol, interval, candles);
  }

  getStats(): { keys: string[]; counts: Record<string, number> } {
    const counts: Record<string, number> = {};
    for (const [key, candles] of this.klines) {
      counts[key] = candles.length;
    }
    return {
      keys: Array.from(this.klines.keys()),
      counts,
    };
  }

  /**
   * Discards stale tails (> 1.5x interval old) or trims older segments prior to an interior time gap
   * so retained buffers never evaluate indicators across an off-stream discontinuity.
   * Returns true if the buffer was cleared or trimmed.
   */
  trimGapsAndStaleTail(symbol: string, interval: string): boolean {
    const key = `${symbol}_${interval}`;
    const candles = this.klines.get(key);
    if (!candles || candles.length === 0) return false;

    const intervalMs = this.parseIntervalToMs(interval);
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return false;

    const now = Date.now();
    const lastCandle = candles[candles.length - 1];
    if (lastCandle && lastCandle.time > 1000000000000 && (now - lastCandle.time) > intervalMs * 2.5) {
      this.deleteKlineBuffer(key);
      this.synthesizedKeys.delete(key);
      this.synthMeta.delete(key);
      this.lastUpdatedMap.delete(key);
      this.invalidateSymbolIntervalCaches(symbol, interval);
      return true;
    }

    for (let i = candles.length - 1; i >= 1; i--) {
      if ((candles[i].time - candles[i - 1].time) > intervalMs * 1.5) {
        const contiguousTail = candles.slice(i);
        this.setKlineBuffer(key, contiguousTail);
        this.invalidateSymbolIntervalCaches(symbol, interval);
        return true;
      }
    }

    return false;
  }

  /**
   * Prune symbol/interval keys that are no longer monitored in the active watchlist
   * to keep heap memory bounded during long multi-strategy runs, while preserving
   * recently active 1m buffers for a 20m soft TTL to avoid REST re-backfills on churn.
   */
  pruneExcept(activeKeys: Set<string>): number {
    let pruned = 0;
    const now = Date.now();
    const retainedKeys = new Set<string>(activeKeys);
    let soft1mRetainedCount = 0;

    for (const key of Array.from(this.klines.keys())) {
      if (retainedKeys.has(key)) continue;

      if (key.endsWith('_1m') && soft1mRetainedCount < KlineStoreService.SOFT_1M_MAX_OFF_WATCHLIST) {
        const candles = this.klines.get(key);
        const lastUpdated = this.lastUpdatedMap.get(key) || 0;
        const lastCandleTime = candles && candles.length > 0 ? candles[candles.length - 1].time : 0;
        if (
          lastCandleTime > 1000000000000 &&
          (now - lastCandleTime) <= KlineStoreService.SOFT_1M_RETENTION_MS &&
          (now - lastUpdated) <= KlineStoreService.SOFT_1M_RETENTION_MS
        ) {
          retainedKeys.add(key);
          soft1mRetainedCount++;
          continue;
        }
      }

      this.deleteKlineBuffer(key);
      this.synthesizedKeys.delete(key);
      this.synthMeta.delete(key);
      this.lastUpdatedMap.delete(key);
      this.keyMaxCandles.delete(key);
      pruned++;
    }
    for (const key of Array.from(this.synthMeta.keys())) {
      if (!retainedKeys.has(key)) {
        this.synthMeta.delete(key);
      }
    }
    for (const key of Array.from(this.lastUpdatedMap.keys())) {
      if (!retainedKeys.has(key)) {
        this.lastUpdatedMap.delete(key);
      }
    }
    for (const stableKey of Array.from(this.hlStableCache.keys())) {
      const firstSep = stableKey.indexOf(':');
      const secondSep = firstSep !== -1 ? stableKey.indexOf(':', firstSep + 1) : -1;
      if (firstSep > 0 && secondSep > firstSep) {
        const pairKey = `${stableKey.slice(0, firstSep)}_${stableKey.slice(firstSep + 1, secondSep)}`;
        if (!retainedKeys.has(pairKey)) {
          this.hlStableCache.delete(stableKey);
        }
      }
    }
    if (pruned > 0) {
      this.logger.verbose(`KlineStore pruned ${pruned} stale symbol/interval buffer(s)`);
    }
    return pruned;
  }

  /**
   * TTL-based eviction for unmonitored or stale candle buffers.
   * Evicts any symbol_interval buffer not updated within ttlMs unless protected by activeKeys.
   */
  pruneStale(ttlMs: number = KlineStoreService.DEFAULT_TTL_MS, protectedKeys?: Set<string>): number {
    const now = Date.now();
    let pruned = 0;
    const evictedPairKeys = new Set<string>();

    for (const [key, candles] of Array.from(this.klines.entries())) {
      if (protectedKeys && protectedKeys.has(key)) continue;
      const lastUpdated = this.lastUpdatedMap.get(key) ?? (candles.length > 0 ? candles[candles.length - 1].time : 0);
      if (now - lastUpdated > ttlMs) {
        this.deleteKlineBuffer(key);
        this.synthesizedKeys.delete(key);
        this.synthMeta.delete(key);
        this.lastUpdatedMap.delete(key);
        this.keyMaxCandles.delete(key);
        evictedPairKeys.add(key);
        pruned++;
      }
    }

    if (evictedPairKeys.size > 0) {
      for (const stableKey of Array.from(this.hlStableCache.keys())) {
        const firstSep = stableKey.indexOf(':');
        const secondSep = firstSep !== -1 ? stableKey.indexOf(':', firstSep + 1) : -1;
        if (firstSep > 0 && secondSep > firstSep) {
          const pairKey = `${stableKey.slice(0, firstSep)}_${stableKey.slice(firstSep + 1, secondSep)}`;
          if (evictedPairKeys.has(pairKey)) {
            this.hlStableCache.delete(stableKey);
          }
        }
      }
      this.logger.verbose(`KlineStore TTL cleanup evicted ${pruned} stale candle buffer(s)`);
    }

    return pruned;
  }

  /**
   * Clear all stored klines to free up memory (Deep Sleep)
   */
  clear() {
    this.klines.clear();
    this.symbolKeys.clear();
    this.synthesizedKeys.clear();
    this.hlStableCache.clear();
    this.synthMeta.clear();
    this.lastUpdatedMap.clear();
    this.keyMaxCandles.clear();
    if (this.persistFlushTimer) {
      clearTimeout(this.persistFlushTimer);
      this.persistFlushTimer = null;
    }
    this.pendingPersistCandles.clear();
    this.logger.verbose('KlineStore cleared');
  }
}
