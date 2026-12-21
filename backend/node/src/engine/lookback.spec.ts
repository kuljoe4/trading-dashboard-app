import { KlineStoreService, Candle } from './kline_store.service';
import { RiskEngineService } from './riskEngine';
import { SessionConfig } from '../models/SessionConfig';
import { Repository } from 'typeorm';

describe('Lookback SL Logic', () => {
  let klineStore: KlineStoreService;
  let riskEngine: RiskEngineService;
  let mockRepo: Repository<any>;

  beforeEach(() => {
    mockRepo = {
      upsert: jest.fn(),
      find: jest.fn(),
    } as any;
    klineStore = new KlineStoreService(mockRepo);
    riskEngine = new RiskEngineService();
  });

  describe('KlineStoreService.getLookbackExtremes', () => {
    it('should include the current (forming) candle + N completed candles by default, and exclude forming when includeForming is false', async () => {
      const symbol = 'BTCUSDT';
      const interval = '1m';
      const candles: any[] = [
        [1000, 10, 12, 6, 11, 0, 0, 100], // index 0, Low: 6
        [2000, 11, 13, 9, 12, 0, 0, 100], // index 1, Low: 9
        [3000, 12, 14, 10, 13, 0, 0, 100], // index 2, Low: 10
        [4000, 13, 15, 11, 14, 0, 0, 100], // index 3, Low: 11 (1 prev completed)
        [5000, 14, 16, 7, 15, 0, 0, 100],  // index 4, Low: 7 (Forming candle)
      ];

      for (const c of candles) {
        await klineStore.upsertCandle(symbol, interval, c);
      }

      // Period = 1 (default includeForming = true): aggregates index 3 (Low: 11) + forming index 4 (Low: 7) => minLow: 7, maxHigh: 16
      const period1Result = klineStore.getLookbackExtremes(symbol, interval, 1);
      expect(period1Result.minLow).toBe(7);
      expect(period1Result.maxHigh).toBe(16);

      // Period = 3 (default includeForming = true): aggregates indices 1, 2, 3 + forming index 4 => minLow: 7 (forming), not 6 (index 0)
      const resultWithForming = klineStore.getLookbackExtremes(symbol, interval, 3);
      expect(resultWithForming.minLow).toBe(7);
      expect(resultWithForming.minLow).not.toBe(6);

      // Live tick update on forming candle updates getLookbackExtremes immediately without stale cache poisoning
      await klineStore.upsertCandle(symbol, interval, [5000, 14, 18, 6.5, 15, 0, 0, 120]);
      const resultAfterTick = klineStore.getLookbackExtremes(symbol, interval, 3);
      expect(resultAfterTick.minLow).toBe(6.5);
      expect(resultAfterTick.maxHigh).toBe(18);

      // When includeForming = false (used by breakout_hl signal), excludes forming candle (index 4) and uses only indices 1, 2, 3
      const completedOnly = klineStore.getLookbackExtremes(symbol, interval, 3, false);
      expect(completedOnly.minLow).toBe(9);
      expect(completedOnly.minLow).not.toBe(6.5);
    });

    it('should detect a time gap in consecutive completed candles and return fallback 0', async () => {
      const symbol = 'BTCUSDT';
      const interval = '1m'; // 1m expected delta = 60,000ms

      const gapCandles: any[] = [
        [100000, 10, 12, 6, 11, 0, 0, 100],
        [160000, 11, 13, 9, 12, 0, 0, 100], // delta = 60000 (Expected, no gap)
        [260000, 12, 14, 10, 13, 0, 0, 100], // delta = 100000 (Gap! > 1.5 * 60,000 = 90,000ms)
        [320000, 13, 15, 11, 14, 0, 0, 100], // current/incomplete candle
      ];

      for (const c of gapCandles) {
        await klineStore.upsertCandle(symbol, interval, c);
      }

      const result = klineStore.getLookbackExtremes(symbol, interval, 3);

      // Gap detected, so it should fallback to 0
      expect(result.minLow).toBe(0);
      expect(result.maxHigh).toBe(0);
    });

    it('should detect stale completed candle data and return fallback 0', async () => {
      const symbol = 'BTCUSDT';
      const interval = '1m'; // 1m expected delta = 60,000ms
      const staleTime = Date.now() - (60000 * 3); // 3 minutes ago (stale, max allowed is 2.5 minutes)

      const staleCandles: any[] = [
        [staleTime - 120000, 10, 12, 6, 11, 0, 0, 100],
        [staleTime - 60000, 11, 13, 9, 12, 0, 0, 100],
        [staleTime, 12, 14, 10, 13, 0, 0, 100], // Last completed candle (too old relative to Date.now())
        [Date.now(), 13, 15, 11, 14, 0, 0, 100], // current/incomplete candle
      ];

      for (const c of staleCandles) {
        await klineStore.upsertCandle(symbol, interval, c);
      }

      const result = klineStore.getLookbackExtremes(symbol, interval, 3);

      // Stale data detected, fallback to 0
      expect(result.minLow).toBe(0);
      expect(result.maxHigh).toBe(0);
    });

    it('should return current (incomplete) candle high/low when period is 0 and update on new ticks without stale cache', async () => {
      const symbol = 'BTCUSDT';
      const interval = '1m';

      await klineStore.upsertCandle(symbol, interval, [1000, 10, 12, 6, 11, 0, 0, 100]);
      await klineStore.upsertCandle(symbol, interval, [2000, 11, 15, 9, 13, 0, 0, 100]); // Current candle

      const first = klineStore.getLookbackExtremes(symbol, interval, 0);
      expect(first.minLow).toBe(9);
      expect(first.maxHigh).toBe(15);

      // Update current forming candle with new low/high
      await klineStore.upsertCandle(symbol, interval, [2000, 11, 17, 8, 14, 0, 0, 120]);

      const updated = klineStore.getLookbackExtremes(symbol, interval, 0);
      expect(updated.minLow).toBe(8);
      expect(updated.maxHigh).toBe(17);
    });

    it('should work with only 1 candle when period is 0 and return too_few_candles when empty', async () => {
      const empty = klineStore.getLookbackExtremes('ETHUSDT', '1m', 0);
      expect(empty.reason).toBe('too_few_candles');

      await klineStore.upsertCandle('ETHUSDT', '1m', [2000, 100, 105, 98, 102, 0, 0, 50]);
      const single = klineStore.getLookbackExtremes('ETHUSDT', '1m', 0);
      expect(single.minLow).toBe(98);
      expect(single.maxHigh).toBe(105);
    });
    it('should return too_few_candles when buffer has fewer than period + 1 candles', async () => {
      await klineStore.upsertCandle('SOLUSDT', '5m', [1000, 100, 105, 98, 102, 0, 0, 50]);
      await klineStore.upsertCandle('SOLUSDT', '5m', [301000, 102, 106, 99, 104, 0, 0, 50]);
      const partial = klineStore.getLookbackExtremes('SOLUSDT', '5m', 5);
      expect(partial.reason).toBe('too_few_candles');
      expect(partial.minLow).toBe(0);
    });
  });

  describe('RiskEngineService.computeSl', () => {
    it('should support rejection toggle when SL is out of bounds', () => {
      const config = new SessionConfig();
      config.sl_type = 'lookback_low/high';
      config.sl_min_pct = 1.0;
      config.sl_max_pct = 2.0;
      config.sl_out_of_bounds_action = 'reject';

      const entryPrice = 100;
      const direction = 'LONG';
      const minLow = 95; // 5% distance, should be REJECTED

      const result = riskEngine.computeSl(entryPrice, direction, config, minLow, 105, 'BTCUSDT');

      expect(result.rejected).toBe(true);
      expect(result.reason).toContain('above max 2%');
    });

    it('should still support clamping when configured', () => {
      const config = new SessionConfig();
      config.sl_type = 'lookback_low/high';
      config.sl_min_pct = 1.0;
      config.sl_max_pct = 2.0;
      config.sl_out_of_bounds_action = 'clamp';

      const entryPrice = 100;
      const direction = 'LONG';
      const minLow = 95; // 5% distance

      const result = riskEngine.computeSl(entryPrice, direction, config, minLow, 105, 'BTCUSDT');

      expect(result.rejected).toBe(false);
      expect(result.slPrice).toBe(98); // Clamped to 2% Max
    });

    it('should strictly honor configured lookback_low/high extreme even when a wider MACD PBC slPrice is present', () => {
      const config = new SessionConfig();
      config.sl_type = 'lookback_low/high';
      config.sl_min_pct = 0.3;
      config.sl_max_pct = 3.0;
      config.sl_out_of_bounds_action = 'clamp';

      const entryPrice = 100;
      const direction = 'LONG';
      const minLow = 99.0; // Configured 5m lookback SL = 1.0%
      const macdPbcSlPrice = 97.2; // Wider 10-bar MACD PBC SL = 2.8% (must NOT override lookback!)

      const result = riskEngine.computeSl(
        entryPrice,
        direction,
        config,
        minLow,
        105,
        'LIGHTUSDT',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        macdPbcSlPrice
      );

      expect(result.rejected).toBe(false);
      expect(result.slPrice).toBe(99.0);
    });

    it('should honor sl_min_pct reject/clamp based on lookback extreme instead of silently substituting MACD PBC SL', () => {
      const config = new SessionConfig();
      config.sl_type = 'lookback_low/high';
      config.sl_min_pct = 1.0;
      config.sl_max_pct = 3.0;
      config.sl_out_of_bounds_action = 'reject';

      const entryPrice = 100;
      const minLow = 99.5; // 0.5% < min 1.0%
      const macdPbcSlPrice = 98.5; // 1.5% (must NOT rescue or bypass lookback!)

      const rejected = riskEngine.computeSl(
        entryPrice,
        'LONG',
        config,
        minLow,
        105,
        'BTCUSDT',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        macdPbcSlPrice
      );
      expect(rejected.rejected).toBe(true);
      expect(rejected.reason).toContain('below min 1%');

      config.sl_out_of_bounds_action = 'clamp';
      const clamped = riskEngine.computeSl(
        entryPrice,
        'LONG',
        config,
        minLow,
        105,
        'BTCUSDT',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        macdPbcSlPrice
      );
      expect(clamped.rejected).toBe(false);
      expect(clamped.slPrice).toBe(99.0);
    });

    it('should reject wrong-side lookback extremes when action is reject and clamp to protective minDistance when action is clamp', () => {
      const config = new SessionConfig();
      config.sl_type = 'lookback_low/high';
      config.sl_min_pct = 0.5;
      config.sl_max_pct = 3.0;
      config.sl_out_of_bounds_action = 'reject';

      // LONG where lookback minLow is ABOVE entry (price already broke below completed lookback low)
      const rejectedLong = riskEngine.computeSl(100, 'LONG', config, 102, 105, 'BTCUSDT');
      expect(rejectedLong.rejected).toBe(true);
      expect(rejectedLong.reason).toContain('wrong side of entry');

      // Clamp mode must clamp to protective minDistance (99.5), NEVER mirror 102 -> 98!
      config.sl_out_of_bounds_action = 'clamp';
      const clampedLong = riskEngine.computeSl(100, 'LONG', config, 102, 105, 'BTCUSDT');
      expect(clampedLong.rejected).toBe(false);
      expect(clampedLong.slPrice).toBe(99.5);
    });

    it('should reject wrong-side Supertrend SL when action is reject and clamp to protective side when action is clamp', () => {
      const config = new SessionConfig();
      config.sl_type = 'supertrend';
      config.sl_min_pct = 0.5;
      config.sl_max_pct = 3.0;
      config.sl_out_of_bounds_action = 'reject';

      const rejected = riskEngine.computeSl(100, 'LONG', config, undefined, undefined, 'BTCUSDT', undefined, undefined, undefined, undefined, 101.5);
      expect(rejected.rejected).toBe(true);
      expect(rejected.reason).toContain('wrong side of entry');

      config.sl_out_of_bounds_action = 'clamp';
      const clamped = riskEngine.computeSl(100, 'LONG', config, undefined, undefined, 'BTCUSDT', undefined, undefined, undefined, undefined, 101.5);
      expect(clamped.rejected).toBe(false);
      expect(clamped.slPrice).toBe(99.5);
    });

    it('should reject entry when lookback extremes are unavailable and sl_out_of_bounds_action is reject even if macdPbcSlPrice is passed', () => {
      const config = new SessionConfig();
      config.sl_type = 'lookback_low/high';
      config.sl_min_pct = 1.0;
      config.sl_max_pct = 3.0;
      config.sl_out_of_bounds_action = 'reject';

      const result = riskEngine.computeSl(
        100,
        'LONG',
        config,
        undefined,
        undefined,
        'BTCUSDT',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        98.5
      );

      expect(result.rejected).toBe(true);
      expect(result.reason).toContain('Lookback extremes unavailable');
      expect(result.reason).toContain("sl_out_of_bounds_action is 'reject'");
    });
  });
});
