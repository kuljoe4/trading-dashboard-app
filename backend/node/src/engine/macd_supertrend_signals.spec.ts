import { Test, TestingModule } from '@nestjs/testing';
import { SignalEngineService } from './signalEngine';
import { RiskEngineService } from './riskEngine';
import { KlineStoreService, Candle } from './kline_store.service';
import { SessionConfig } from '../models/SessionConfig';

describe('MACD and Supertrend Signal Engine Tests', () => {
  let service: SignalEngineService;
  let klineStore: jest.Mocked<KlineStoreService>;

  beforeEach(async () => {
    klineStore = {
      getRawCandles: jest.fn(),
      getLookbackExtremes: jest.fn(),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SignalEngineService,
        { provide: KlineStoreService, useValue: klineStore },
      ],
    }).compile();

    service = module.get<SignalEngineService>(SignalEngineService);
  });

  const generateCandles = (prices: number[]): Candle[] => {
    return prices.map((price, i) => ({
      time: i * 60000,
      open: price - 1,
      high: price + 1,
      low: price - 2,
      close: price,
      volume: 1000 + i,
      isCompleted: true,
    }));
  };

  describe('MACD Calculation directly', () => {
    it('should calculate MACD Line, Signal Line, and Histogram correctly', () => {
      const prices = Array(100).fill(100);
      for (let i = 50; i < 100; i++) {
        prices[i] = 100 + (i - 50) * 2; // steady uptrend
      }
      const candles = generateCandles(prices);
      const result = service.calculateMACD(candles, 12, 26, 9, 'BTCUSDT', '1m');
      expect(result.macdLine).toBeDefined();
      expect(result.signalLine).toBeDefined();
      expect(result.histogram).toBeDefined();
      expect(result.macdLine.length).toBe(100);
    });

    it('reuses stable MACD results and matches a cold calculation without cross-asset collisions', () => {
      const prices = Array(200).fill(100);
      for (let i = 50; i < 200; i++) {
        prices[i] = 100 + (i - 50) * 1.5;
      }
      const candlesBTC = generateCandles(prices);
      const candlesETH = generateCandles(prices).map((c) => ({ ...c, close: c.close * 0.5 }));

      // Calculate for BTC
      const resultBTC = service.calculateMACD(candlesBTC, 12, 26, 9, 'BTCUSDT', '1m');
      // Calculate for ETH (distinct symbol, same length/times)
      const resultETH = service.calculateMACD(candlesETH, 12, 26, 9, 'ETHUSDT', '1m');

      // Verify that cache separation works and does not collide
      expect(resultBTC.macdLine[199]).not.toBe(resultETH.macdLine[199]);

      // Repeating an unchanged request must reuse the cached result for each asset.
      expect(service.calculateMACD(candlesBTC, 12, 26, 9, 'BTCUSDT', '1m')).toBe(resultBTC);
      expect(service.calculateMACD(candlesETH, 12, 26, 9, 'ETHUSDT', '1m')).toBe(resultETH);

      const revised = candlesBTC.map((candle, index) =>
        index === candlesBTC.length - 1 ? { ...candle, close: candle.close + 12 } : candle,
      );
      const updated = service.calculateMACD(revised, 12, 26, 9, 'BTCUSDT', '1m');
      // A different cache key forces the full calculation for the same candles.
      const cold = service.calculateMACD(revised, 12, 26, 9, 'FRESHUSDT', '1m');
      expect(updated.histogram[199]).not.toBe(resultBTC.histogram[199]);
      expect(updated).toEqual(cold);
      expect(service.calculateMACD(revised, 12, 26, 9, 'BTCUSDT', '1m')).toBe(updated);
      expect(service.calculateMACD(candlesETH, 12, 26, 9, 'ETHUSDT', '1m')).toBe(resultETH);
    });

    it('should verify calculateMACDLast matches calculateMACD scalar outputs exactly', () => {
      const prices = Array(150).fill(100);
      for (let i = 0; i < 150; i++) prices[i] = 100 + Math.sin(i / 5) * 20 + i * 0.5;
      const candles = generateCandles(prices);

      const fullRes = service.calculateMACD(candles, 12, 26, 9, 'TESTUSDT', '1m');

      const last0 = service.calculateMACDLast(candles, 12, 26, 9, 'TESTUSDT', '1m', 0);
      const last1 = service.calculateMACDLast(candles, 12, 26, 9, 'TESTUSDT', '1m', 1);

      expect(last0.insufficientData).toBe(false);
      expect(last0.histogram).toBe(fullRes.histogram[fullRes.histogram.length - 1]);
      expect(last0.macdLine).toBe(fullRes.macdLine[fullRes.macdLine.length - 1]);
      expect(last0.signalLine).toBe(fullRes.signalLine[fullRes.signalLine.length - 1]);

      expect(last1.insufficientData).toBe(false);
      expect(last1.histogram).toBe(fullRes.histogram[fullRes.histogram.length - 2]);
      expect(last1.macdLine).toBe(fullRes.macdLine[fullRes.macdLine.length - 2]);
      expect(last1.signalLine).toBe(fullRes.signalLine[fullRes.signalLine.length - 2]);
    });
  });

  describe('MACD Impulse entry signal (Phase 4)', () => {
    it('honors first-only versus first-or-second entry windows for layered MACD signals', () => {
      const candles = generateCandles(Array(100).fill(100));
      klineStore.getRawCandles.mockReturnValue(candles);
      jest.spyOn(service, 'calculateMACD').mockReturnValue({
        macdLine: Array(100).fill(0),
        signalLine: Array(100).fill(0),
        histogram: [...Array(97).fill(-1), -0.5, 0.6, 0.8],
        insufficientData: false,
      });

      const firstOnly = new SessionConfig();
      firstOnly.enabled_signals = ['macd_impulse_2'];
      firstOnly.signal_params = {
        macd_fast_2: 12,
        macd_slow_2: 26,
        macd_signal_2: 9,
        macd_strict_expansion_2: false,
        macd_impulse_2_max_entry_candle: 1,
      };
      const firstOnlyResult = service.checkEntry('BTCUSDT', firstOnly, '1m', 'LONG');
      expect(firstOnlyResult.details?.macd_impulse_2?.fired).toBe(false);
      expect(firstOnlyResult.details?.macd_impulse_2?.description).toContain('Entry Window: 1-1');

      const firstOrSecond = new SessionConfig();
      firstOrSecond.enabled_signals = ['macd_impulse_2'];
      firstOrSecond.signal_params = {
        ...firstOnly.signal_params,
        macd_impulse_2_max_entry_candle: 2,
      };
      const secondResult = service.checkEntry('BTCUSDT', firstOrSecond, '1m', 'LONG');
      expect(secondResult.details?.macd_impulse_2?.fired).toBe(true);
      expect(secondResult.details?.macd_impulse_2?.macd_filter?.bar_count).toBe(2);
      expect(secondResult.details?.macd_impulse_2?.macd_filter?.max_entry_candle).toBe(2);
    });

    it('should correctly count green histogram bars on color transition', () => {
      const prices = Array(100).fill(100);
      // Create a flat line of 100s, then rise sharply on the last 2 candles
      prices[98] = 120;
      prices[99] = 140;

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.enabled_signals = ['macd_impulse'];
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_strict_expansion: false,
      };

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG');
      expect(result.details).toBeDefined();
      const details = result.details?.macd_impulse;
      expect(details).toBeDefined();
      expect(details?.fired).toBe(true);
      expect(details?.value).toBeLessThanOrEqual(2);
    });

    it('should reject green count >= 3 to capture early impulse only', () => {
      const prices = Array(100).fill(100);
      for (let i = 70; i < 100; i++) {
        prices[i] = 100 + (i - 70) * 10; // long sustained uptrend
      }

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.enabled_signals = ['macd_impulse'];
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_strict_expansion: false,
      };

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG');
      // The green count will be high (around 15-20), so it must reject
      expect(result.details?.macd_impulse?.fired).toBe(false);
      expect(result.details?.macd_impulse?.description).toContain('Rejected: Green bar count is');
    });

    it('should enforce strict expanding histogram checks when enabled', () => {
      const prices = Array(100).fill(100);
      for (let i = 90; i < 98; i++) {
        prices[i] = 100 + (i - 90) * 15; // sharp rise
      }
      prices[98] = 210; // peak
      prices[99] = 210.1; // flat

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.enabled_signals = ['macd_impulse'];
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_strict_expansion: true,
      };

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG');
      const impulseDetails = result.details?.macd_impulse;
      expect(impulseDetails?.fired).toBe(false);
      expect(impulseDetails?.description).toContain('Rejected:');
    });

    it('should wait on bar #1 and fire on bar #2 when 2nd-candle engulfing passes (body, range, close_range) regardless of bar #1 direction', () => {
      // Build a price series that produces a clear bearish-to-bullish MACD histogram flip
      const basePrices = Array(80).fill(100);
      for (let i = 40; i < 75; i++) {
        basePrices[i] = 100 - (i - 40) * 1.2; // downtrend -> negative MACD hist
      }
      for (let i = 75; i < 80; i++) {
        basePrices[i] = basePrices[74] + (i - 74) * 3.5; // sharp bounce -> histogram flips positive
      }

      const fullCandles = generateCandles(basePrices);
      // Find the exact first green bar index using calculateMACD
      const { histogram } = (service as any).calculateMACD(fullCandles, 12, 26, 9, 'BTCUSDT', '1m');
      let firstGreenIdx = -1;
      for (let i = 50; i < histogram.length - 2; i++) {
        if (histogram[i - 1] <= 0 && histogram[i] > 0 && histogram[i + 1] > 0) {
          firstGreenIdx = i;
          break;
        }
      }
      expect(firstGreenIdx).toBeGreaterThan(50);

      // 1) Bar #1 alone: armed & waiting (NOT fired, NOT rejected)
      const bar1Candles = fullCandles.slice(0, firstGreenIdx + 1).map((c) => ({ ...c }));
      // Make bar #1 a bullish (same-direction) candle
      bar1Candles[bar1Candles.length - 1] = {
        ...bar1Candles[bar1Candles.length - 1],
        open: bar1Candles[bar1Candles.length - 1].close - 1,
        low: bar1Candles[bar1Candles.length - 1].close - 1.5,
        high: bar1Candles[bar1Candles.length - 1].close + 0.5,
      };
      klineStore.getRawCandles.mockReturnValue(bar1Candles);

      const cfgBody = new SessionConfig();
      cfgBody.enabled_signals = ['macd_impulse'];
      cfgBody.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_strict_expansion: false,
        macd_impulse_max_entry_candle: 1, // should auto-expand to 2 when 2nd-candle engulf is enabled
        macd_impulse_second_candle_engulf: 'body',
      };

      const resBar1 = service.checkEntry('BTCUSDT', cfgBody, '1m', 'LONG');
      expect(resBar1.details?.macd_impulse?.fired).toBe(false);
      expect(resBar1.details?.macd_impulse?.rejected).toBe(false);
      expect(resBar1.details?.macd_impulse?.description).toContain('waiting for candle #2');

      // 2) Bar #2 with body engulfing of same-direction bullish bar #1 -> FIRES
      const bar2Candles = fullCandles.slice(0, firstGreenIdx + 2).map((c) => ({ ...c }));
      const c1 = bar2Candles[bar2Candles.length - 2];
      const c2 = bar2Candles[bar2Candles.length - 1];
      c1.open = c1.close - 1.0; // bullish bar #1 (same direction!)
      c1.low = c1.open - 0.5;
      c1.high = c1.close + 0.5;
      // c2 body engulfs c1 body (open <= c1.open, close > c1.close)
      c2.open = c1.open - 0.2;
      c2.low = c1.low + 0.1; // low does NOT engulf c1.low yet
      c2.high = c2.close + 0.2;
      klineStore.getRawCandles.mockReturnValue(bar2Candles);

      const resBodyPass = service.checkEntry('BTCUSDT', cfgBody, '1m', 'LONG');
      expect(resBodyPass.details?.macd_impulse?.fired).toBe(true);
      expect(resBodyPass.details?.macd_impulse?.macd_filter?.second_candle_engulf).toBe('body');
      expect(resBodyPass.details?.macd_impulse?.macd_filter?.second_candle_engulf_passed).toBe(true);

      // 3) Full Range (H/L) mode fails when c2.low >= c1.low, and passes when c2.high > c1.high && c2.low < c1.low
      const cfgRange = new SessionConfig();
      cfgRange.enabled_signals = ['macd_impulse'];
      cfgRange.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_strict_expansion: false,
        macd_impulse_second_candle_engulf: 'range',
      };
      const resRangeFail = service.checkEntry('BTCUSDT', cfgRange, '1m', 'LONG');
      expect(resRangeFail.details?.macd_impulse?.fired).toBe(false);
      expect(resRangeFail.details?.macd_impulse?.rejected).toBe(false);

      c2.low = c1.low - 0.5;
      c2.high = Math.max(c2.close + 0.5, c1.high + 0.5);
      klineStore.getRawCandles.mockReturnValue(bar2Candles);
      const resRangePass = service.checkEntry('BTCUSDT', cfgRange, '1m', 'LONG');
      expect(resRangePass.details?.macd_impulse?.fired).toBe(true);

      // 4) Close > 1st H/L mode: passes purely when c2.close > c1.high (even without low engulfing)
      const cfgCloseRange = new SessionConfig();
      cfgCloseRange.enabled_signals = ['macd_impulse'];
      cfgCloseRange.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_strict_expansion: false,
        macd_impulse_second_candle_engulf: 'close_range',
      };
      c2.low = c1.open; // no low engulf
      c1.high = c2.close - 0.5; // c2.close > c1.high
      klineStore.getRawCandles.mockReturnValue(bar2Candles);
      const resCloseRangePass = service.checkEntry('BTCUSDT', cfgCloseRange, '1m', 'LONG');
      expect(resCloseRangePass.details?.macd_impulse?.fired).toBe(true);

      c1.high = c2.close + 0.5; // c2.close < c1.high -> wait
      klineStore.getRawCandles.mockReturnValue(bar2Candles);
      const resCloseRangeWait = service.checkEntry('BTCUSDT', cfgCloseRange, '1m', 'LONG');
      expect(resCloseRangeWait.details?.macd_impulse?.fired).toBe(false);
      expect(resCloseRangeWait.details?.macd_impulse?.rejected).toBe(false);

      // 5) Opposite-direction (bearish) candle #1 ALSO works for LONG body engulfing
      c1.open = c1.close + 0.8; // bearish bar #1
      c2.open = c1.close - 0.2;
      klineStore.getRawCandles.mockReturnValue(bar2Candles);
      const resOppBar1Pass = service.checkEntry('BTCUSDT', cfgBody, '1m', 'LONG');
      expect(resOppBar1Pass.details?.macd_impulse?.fired).toBe(true);
    });

    it.each([
      ['body', { open: 0.1, low: -0.2, high: 0.2 }, { open: 1.1, low: -0.2, high: 1.2 }],
      ['range', { open: 1.1, low: -0.2, high: 1.2 }, { open: 1.1, low: -0.6, high: 1.7 }],
      ['close_range', { open: 1.1, low: -0.2, high: 1.2 }, { open: 1.1, low: -0.6, high: 1.7 }],
    ] as const)('applies the %s confirmation to SHORT entries without changing exits', (mode, failing, passing) => {
      const prices = Array<number>(80).fill(100);
      for (let i = 40; i < 75; i++) prices[i] = 100 + (i - 40) * 1.2;
      for (let i = 75; i < 80; i++) prices[i] = prices[74] - (i - 74) * 3.5;
      const candles = generateCandles(prices);
      const { histogram } = service.calculateMACD(candles, 12, 26, 9, 'ETHUSDT', '1m');
      const firstIndex = histogram.findIndex((value, i) =>
        i > 50 && histogram[i - 1] >= 0 && value < 0 && histogram[i + 1] < 0 && histogram[i + 2] < 0,
      );
      expect(firstIndex).toBeGreaterThan(50);
      const config = new SessionConfig();
      config.enabled_signals = ['macd_impulse'];
      config.exit_signals = ['macd_impulse'];
      config.signal_params = {
        macd_strict_expansion: false,
        macd_impulse_max_entry_candle: 1,
        macd_impulse_second_candle_engulf: mode,
      };

      const first = candles[firstIndex];
      first.open = first.close + 1;
      first.high = first.close + 1.5;
      first.low = first.close - 0.5;
      klineStore.getRawCandles.mockReturnValue(candles.slice(0, firstIndex + 1));
      expect(service.checkEntry('ETHUSDT', config, '1m', 'SHORT', 'entry', true).allFired).toBe(false);
      expect(service.checkEntry('ETHUSDT', config, '1m', 'SHORT', 'exit').allFired).toBe(true);
      const offConfig = { ...config, signal_params: { ...config.signal_params, macd_impulse_second_candle_engulf: 'off' } };
      expect(service.checkEntry('ETHUSDT', offConfig, '1m', 'SHORT').allFired).toBe(true);

      const second = candles[firstIndex + 1];
      const originalClose = second.close;
      const setCandle = (shape: { open: number; low: number; high: number }) => {
        second.open = first.close + shape.open;
        second.close = originalClose;
        second.low = Math.min(second.close, first.close + shape.low);
        second.high = first.close + shape.high;
      };
      setCandle(failing);
      // When a wick cannot be absent because the close is already beyond it,
      // fail range via the high and close-range via the first candle's low.
      if (mode === 'close_range') first.low = originalClose;
      klineStore.getRawCandles.mockReturnValue(candles.slice(0, firstIndex + 2));
      const before = service.checkEntry('ETHUSDT', config, '1m', 'SHORT');
      expect(before.details?.macd_impulse).toMatchObject({ fired: false, rejected: false });
      expect(before.details?.macd_impulse?.macd_filter?.second_candle_engulf_passed).toBe(false);

      first.low = first.close - 0.5;
      setCandle(passing);
      const confirmed = service.checkEntry('ETHUSDT', config, '1m', 'SHORT');
      expect(confirmed.details?.macd_impulse?.macd_filter?.second_candle_engulf_passed).toBe(true);
      expect(confirmed.allFired).toBe(true);
      expect(service.checkEntry('ETHUSDT', config, '1m', 'SHORT', 'entry', true).allFired).toBe(true);

      klineStore.getRawCandles.mockReturnValue(candles.slice(0, firstIndex + 3));
      const expired = service.checkEntry('ETHUSDT', config, '1m', 'SHORT');
      expect(expired.details?.macd_impulse).toMatchObject({ fired: false, rejected: true, value: 3 });
    });

    it('allows candle #1 to fire immediately when macd_impulse_first_candle_engulf_opposite is enabled and it engulfs an opposite preceding candle', () => {
      // LONG flip series
      const longPrices = Array(80).fill(100);
      for (let i = 40; i < 75; i++) longPrices[i] = 100 - (i - 40) * 1.2;
      for (let i = 75; i < 80; i++) longPrices[i] = longPrices[74] + (i - 74) * 3.5;
      const longCandles = generateCandles(longPrices);
      const { histogram: longHist } = service.calculateMACD(longCandles, 12, 26, 9, 'BTCUSDT', '1m');
      const firstLongIdx = longHist.findIndex((v, i) => i > 50 && longHist[i - 1] <= 0 && v > 0);
      expect(firstLongIdx).toBeGreaterThan(50);

      const sliceLong = longCandles.slice(0, firstLongIdx + 1).map((c) => ({ ...c }));
      const c0 = sliceLong[sliceLong.length - 2];
      const c1 = sliceLong[sliceLong.length - 1];
      // Make c0 bearish (opposite for LONG) and c1 bullish engulfing c0 body & range
      c0.open = c0.close + 1.0;
      c0.high = c0.open + 0.3;
      c0.low = c0.close - 0.3;
      c1.open = c0.close - 0.4;
      c1.low = c0.low - 0.4;
      c1.high = Math.max(c1.close + 0.4, c0.high + 0.4);
      klineStore.getRawCandles.mockReturnValue(sliceLong);

      const cfgOff = new SessionConfig();
      cfgOff.enabled_signals = ['macd_impulse'];
      cfgOff.signal_params = {
        macd_strict_expansion: false,
        macd_impulse_second_candle_engulf: 'body',
        macd_impulse_first_candle_engulf_opposite: false,
      };
      // Default off: bar #1 stays armed even when engulfing opposite c0
      const resOff = service.checkEntry('BTCUSDT', cfgOff, '1m', 'LONG');
      expect(resOff.details?.macd_impulse?.fired).toBe(false);
      expect(resOff.details?.macd_impulse?.rejected).toBe(false);

      // Option enabled: bar #1 fires immediately when engulfing opposite bearish c0
      const cfgOn = new SessionConfig();
      cfgOn.enabled_signals = ['macd_impulse'];
      cfgOn.signal_params = {
        macd_strict_expansion: false,
        macd_impulse_second_candle_engulf: 'body',
        macd_impulse_first_candle_engulf_opposite: true,
      };
      const resOppPass = service.checkEntry('BTCUSDT', cfgOn, '1m', 'LONG');
      expect(resOppPass.details?.macd_impulse?.fired).toBe(true);
      expect(resOppPass.details?.macd_impulse?.macd_filter?.first_candle_engulf_opposite).toBe(true);
      expect(resOppPass.details?.macd_impulse?.macd_filter?.first_candle_engulf_passed).toBe(true);
      expect(resOppPass.details?.macd_impulse?.macd_filter?.second_candle_engulf_passed).toBe(true);

      // If c0 is bullish (same direction as LONG), bar #1 must NOT fast-track — stays armed for bar #2
      c0.open = c0.close - 0.5;
      klineStore.getRawCandles.mockReturnValue(sliceLong);
      const resSameDirWait = service.checkEntry('BTCUSDT', cfgOn, '1m', 'LONG');
      expect(resSameDirWait.details?.macd_impulse?.fired).toBe(false);
      expect(resSameDirWait.details?.macd_impulse?.rejected).toBe(false);
      expect(resSameDirWait.details?.macd_impulse?.macd_filter?.first_candle_engulf_passed).toBe(false);

      // SHORT flip series: opposite bullish c0 engulfed by bearish bar #1 (close_range)
      const shortPrices = Array(80).fill(100);
      for (let i = 40; i < 75; i++) shortPrices[i] = 100 + (i - 40) * 1.2;
      for (let i = 75; i < 80; i++) shortPrices[i] = shortPrices[74] - (i - 74) * 3.5;
      const shortCandles = generateCandles(shortPrices);
      const { histogram: shortHist } = service.calculateMACD(shortCandles, 12, 26, 9, 'ETHUSDT', '1m');
      const firstShortIdx = shortHist.findIndex((v, i) => i > 50 && shortHist[i - 1] >= 0 && v < 0);
      expect(firstShortIdx).toBeGreaterThan(50);

      const sliceShort = shortCandles.slice(0, firstShortIdx + 1).map((c) => ({ ...c }));
      const s0 = sliceShort[sliceShort.length - 2];
      const s1 = sliceShort[sliceShort.length - 1];
      s0.open = s0.close - 0.8; // bullish (opposite for SHORT)
      s0.low = s0.open - 0.2;
      s1.open = s0.close + 0.3;
      klineStore.getRawCandles.mockReturnValue(sliceShort);

      const cfgShortClose = new SessionConfig();
      cfgShortClose.enabled_signals = ['macd_impulse'];
      cfgShortClose.signal_params = {
        macd_strict_expansion: false,
        macd_impulse_second_candle_engulf: 'close_range',
        macd_impulse_first_candle_engulf_opposite: true,
      };
      const resShortOppPass = service.checkEntry('ETHUSDT', cfgShortClose, '1m', 'SHORT');
      expect(resShortOppPass.details?.macd_impulse?.fired).toBe(true);
      expect(resShortOppPass.details?.macd_impulse?.macd_filter?.first_candle_engulf_passed).toBe(true);

      // Same-direction bearish s0 should stay armed on bar #1 when only first_candle_engulf_opposite is enabled
      s0.open = s0.close + 0.8;
      klineStore.getRawCandles.mockReturnValue(sliceShort);
      const resShortSameWait = service.checkEntry('ETHUSDT', cfgShortClose, '1m', 'SHORT');
      expect(resShortSameWait.details?.macd_impulse?.fired).toBe(false);
      expect(resShortSameWait.details?.macd_impulse?.rejected).toBe(false);
    });

    it('allows candle #1 to fire immediately on any preceding candle direction when macd_impulse_first_candle_engulf_any is enabled', () => {
      // LONG flip with same-direction bullish c0 engulfed by bullish c1
      const longPrices = Array(80).fill(100);
      for (let i = 40; i < 75; i++) longPrices[i] = 100 - (i - 40) * 1.2;
      for (let i = 75; i < 80; i++) longPrices[i] = longPrices[74] + (i - 74) * 3.5;
      const longCandles = generateCandles(longPrices);
      const { histogram: longHist } = service.calculateMACD(longCandles, 12, 26, 9, 'BTCUSDT', '1m');
      const firstLongIdx = longHist.findIndex((v, i) => i > 50 && longHist[i - 1] <= 0 && v > 0);
      expect(firstLongIdx).toBeGreaterThan(50);

      const sliceLong = longCandles.slice(0, firstLongIdx + 1).map((c) => ({ ...c }));
      const c0 = sliceLong[sliceLong.length - 2];
      const c1 = sliceLong[sliceLong.length - 1];
      // Make c0 bullish (same direction as LONG) and c1 bullish engulfing c0 body & range
      c0.open = c0.close - 0.8;
      c0.low = c0.open - 0.2;
      c0.high = c0.close + 0.2;
      c1.open = c0.open - 0.3;
      c1.low = c0.low - 0.3;
      c1.high = Math.max(c1.close + 0.4, c0.high + 0.4);
      klineStore.getRawCandles.mockReturnValue(sliceLong);

      const cfgAny = new SessionConfig();
      cfgAny.enabled_signals = ['macd_impulse'];
      cfgAny.signal_params = {
        macd_strict_expansion: false,
        macd_impulse_second_candle_engulf: 'body',
        macd_impulse_first_candle_engulf_any: true,
      };
      const resLongAny = service.checkEntry('BTCUSDT', cfgAny, '1m', 'LONG');
      expect(resLongAny.details?.macd_impulse?.fired).toBe(true);
      expect(resLongAny.details?.macd_impulse?.macd_filter?.first_candle_engulf_any).toBe(true);
      expect(resLongAny.details?.macd_impulse?.macd_filter?.first_candle_engulf_passed).toBe(true);
      expect(resLongAny.details?.macd_impulse?.macd_filter?.second_candle_engulf_passed).toBe(true);
      expect(resLongAny.details?.macd_impulse?.macd_filter?.second_candle_engulf_ref?.ref_source).toBe('c0_any');

      // SHORT flip with same-direction bearish s0 engulfed by bearish s1
      const shortPrices = Array(80).fill(100);
      for (let i = 40; i < 75; i++) shortPrices[i] = 100 + (i - 40) * 1.2;
      for (let i = 75; i < 80; i++) shortPrices[i] = shortPrices[74] - (i - 74) * 3.5;
      const shortCandles = generateCandles(shortPrices);
      const { histogram: shortHist } = service.calculateMACD(shortCandles, 12, 26, 9, 'ETHUSDT', '1m');
      const firstShortIdx = shortHist.findIndex((v, i) => i > 50 && shortHist[i - 1] >= 0 && v < 0);
      expect(firstShortIdx).toBeGreaterThan(50);

      const sliceShort = shortCandles.slice(0, firstShortIdx + 1).map((c) => ({ ...c }));
      const s0 = sliceShort[sliceShort.length - 2];
      const s1 = sliceShort[sliceShort.length - 1];
      s0.open = s0.close + 0.8; // bearish (same direction as SHORT)
      s0.high = s0.open + 0.2;
      s1.open = s0.open + 0.3;
      klineStore.getRawCandles.mockReturnValue(sliceShort);

      const cfgShortAny = new SessionConfig();
      cfgShortAny.enabled_signals = ['macd_impulse'];
      cfgShortAny.signal_params = {
        macd_strict_expansion: false,
        macd_impulse_second_candle_engulf: 'close_range',
        macd_impulse_first_candle_engulf_any: true,
      };
      const resShortAny = service.checkEntry('ETHUSDT', cfgShortAny, '1m', 'SHORT');
      expect(resShortAny.details?.macd_impulse?.fired).toBe(true);
      expect(resShortAny.details?.macd_impulse?.macd_filter?.first_candle_engulf_any).toBe(true);
      expect(resShortAny.details?.macd_impulse?.macd_filter?.first_candle_engulf_passed).toBe(true);
      expect(resShortAny.details?.macd_impulse?.macd_filter?.second_candle_engulf_ref?.ref_source).toBe('c0_any');
    });
  });

  describe('MACD Pullback-to-Continuation (PBC) Signal', () => {
    it('should fire on LONG when price is above Trend EMA and histogram slope reverses positive (within 2 candles)', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['macd_pbc'];
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_pbc_trend_ema: 50,
        macd_pbc_lookback: 5,
      };

      // Generate prices steadily above 50 EMA (represented by slow growth)
      const prices = Array(120).fill(100);
      for (let i = 0; i < 120; i++) {
        prices[i] = 100 + i * 2; // steady uptrend, close is always above 50 EMA
      }

      // Pullback & Continuation on last candles (1st or 2nd continuation candle)
      prices[116] = 300;
      prices[117] = 295; // pullback low
      prices[118] = 330; // continuation 1 (reversal)
      prices[119] = 380; // continuation 2

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG');
      expect(result.details?.macd_pbc?.fired).toBe(true);
      expect(result.details?.macd_pbc?.slPrice).toBeDefined();
      expect(result.details?.macd_pbc?.slPrice).toBeLessThan(330);
      expect(result.details?.macd_pbc?.pattern_low).toBe(378);
      expect(result.details?.macd_pbc?.pattern_high).toBe(381);
      expect(result.details?.macd_pbc?.body_low).toBe(379);
      expect(result.details?.macd_pbc?.body_high).toBe(380);
    });

    it('should emit trigger candle pattern_low/high and allow RiskEngine engulfing_boundary to set SL strictly at trigger candle extreme with macd_pbc_max_continuation: 1', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['macd_pbc'];
      config.sl_type = 'engulfing_boundary';
      config.sl_min_pct = 0.1;
      config.sl_max_pct = 5.0;
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_pbc_trend_ema: 50,
        macd_pbc_lookback: 5,
        macd_pbc_max_continuation: 1,
      };

      const prices = Array(120).fill(100);
      for (let i = 0; i < 120; i++) {
        prices[i] = 100 + i * 2;
      }

      // Macro pullback swing low at 295, then exactly 1 continuation candle at 330
      prices[117] = 300;
      prices[118] = 295; // Macro pullback low: candle 118 has low 293
      prices[119] = 330; // Trigger candle: open 329, close 330, high 331, low 328

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG');
      expect(result.details?.macd_pbc?.fired).toBe(true);

      const macdDetail = result.details!.macd_pbc;
      // Macro swing low over the 5-bar lookback window is from candle 118 (low = 293)
      expect(macdDetail.slPrice).toBe(293);

      // Trigger candle individual boundaries
      expect(macdDetail.pattern_low).toBe(328);
      expect(macdDetail.pattern_high).toBe(331);
      expect(macdDetail.body_low).toBe(329);
      expect(macdDetail.body_high).toBe(330);

      // Feed into RiskEngine computeSl under 'engulfing_boundary'
      const riskEngine = new RiskEngineService();
      const slResult = riskEngine.computeSl(
        330,
        'LONG',
        config,
        undefined,
        undefined,
        'BTCUSDT',
        macdDetail.pattern_low,
        macdDetail.pattern_high,
        macdDetail.body_low,
        macdDetail.body_high,
        undefined,
        macdDetail.slPrice,
      );

      // Verify SL is placed strictly at trigger candle pattern_low (328) instead of macro swing low (293)
      expect(slResult.slPrice).toBe(328);
      expect(slResult.rejected).toBe(false);
    });

    it('should reject LONG when continuation candle count is greater than 2', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['macd_pbc'];
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_pbc_trend_ema: 50,
        macd_pbc_lookback: 5,
      };

      // Generate prices steadily above 50 EMA
      const prices = Array(120).fill(100);
      for (let i = 0; i < 120; i++) {
        prices[i] = 100 + i * 2;
      }

      // Pullback & Continuation: 3 consecutive expanding candles
      prices[115] = 300;
      prices[116] = 295; // pullback low
      prices[117] = 330; // continuation 1 (reversal)
      prices[118] = 380; // continuation 2
      prices[119] = 450; // continuation 3

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG');
      expect(result.details?.macd_pbc?.fired).toBe(false);
      expect(result.details?.macd_pbc?.description).toContain('Rejected: MACD PBC continuation candle count is 3 (Entry Window: 1-2)');
    });

    it('should reject LONG when price is below Trend EMA', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['macd_pbc'];
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_pbc_trend_ema: 50,
        macd_pbc_lookback: 5,
      };

      // Generate prices steadily below 50 EMA
      const prices = Array(120).fill(100);
      for (let i = 0; i < 120; i++) {
        prices[i] = 1000 - i * 5; // massive downtrend
      }

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG');
      expect(result.details?.macd_pbc?.fired).toBe(false);
      expect(result.details?.macd_pbc?.description).toContain('is below Trend EMA');
    });

    it('should compute MACD PBC on relaxed candle counts (between absoluteMin and minRequired) and set insufficientData: true', () => {
      const config = new SessionConfig();
      config.exit_signals = ['macd_pbc'];
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_pbc_trend_ema: 20,
        macd_pbc_lookback: 5,
      };

      // requiredWarmup for macd_pbc with trend EMA 20 is max((26+9)*2, 20*2) = 70.
      // minRequired inside macdPbcSignal is max((26+9)*2, 20*2) = 70... wait, minRequired = max(70, 40) = 70.
      // But if we generate 75 candles, candles.length < minRequired (where minRequired is trendEmaPeriod*2 = 100 when trendEma=50).
      // With trendEma=20, minRequired = 70, but absoluteMin = max(35, 21) = 35.
      // Let's test with trendEma 20 and 75 candles.
      const prices = Array(75).fill(100);
      for (let i = 0; i < 75; i++) {
        prices[i] = 100 + i * 2; // price steadily above EMA
      }

      // Pullback & Continuation on last candles
      prices[70] = 200;
      prices[71] = 150; // sharp drop
      prices[72] = 250; // strong reversal rise 1
      prices[73] = 380; // continuation rise 2
      prices[74] = 450; // continuation rise 3

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'exit');
      expect(result.details?.macd_pbc).toBeDefined();
      expect(result.details?.macd_pbc?.fired).toBe(true);
    });

    it('should gracefully resolve "default" timeframe configuration back to session interval', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['macd_pbc'];
      config.signal_timeframes = {
        macd_pbc: 'default',
      };
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_pbc_trend_ema: 50,
        macd_pbc_lookback: 5,
      };

      const prices = Array(120).fill(100);
      for (let i = 0; i < 120; i++) {
        prices[i] = 100 + i * 2;
      }
      prices[117] = 300;
      prices[118] = 330;
      prices[119] = 380;

      const candles = generateCandles(prices);
      // Mock candles returned for '1m'
      klineStore.getRawCandles.mockImplementation((sym, tf) => {
        if (tf === '1m') return candles;
        return []; // if it queried 'default', it would get [] and fail with "Insufficient candle data"
      });

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG');
      expect(result.details?.macd_pbc).toBeDefined();
      expect(result.details?.macd_pbc?.fired).toBe(true);
      expect(result.details?.macd_pbc?.description).not.toContain('Insufficient candle data');
    });
  });

  describe('MACD Fade exit signal (Phase 5)', () => {
    it('should fire on 2 consecutive contracting histogram bars or color flip', () => {
      const config = new SessionConfig();
      config.exit_signals = ['macd_fade'];
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
      };

      const prices = Array(100).fill(100);
      for (let i = 80; i < 96; i++) {
        prices[i] = 100 + (i - 80) * 10;
      }
      prices[96] = 250;
      prices[97] = 240; // drop 1
      prices[98] = 220; // drop 2
      prices[99] = 190; // drop 3

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'exit');
      expect(result.details?.macd_fade?.fired).toBe(true);
    });
  });

  describe('Supertrend Signal (Entry & Exit)', () => {
    it('should correctly calculate Supertrend LONG entry signals (trend and crossover)', () => {
      const prices = Array(100).fill(200);
      // To establish 'down' direction first, set prices to 100 for index 0 to 80,
      // then rise to 200 for index 81 to 97 (this is the flat 'up' state). Wait,
      // actually if we want a BULLISH crossover at 98, we should set index 0-97 to 100 ('down'),
      // then rise sharply to 200 at 98. Since default is 'down', flat 100 means index 97 is 'down'.
      // Then index 98 goes to 200 which is higher than upper band, flipping direction to 'up'.
      for (let i = 0; i <= 97; i++) {
        prices[i] = 100;
      }
      prices[98] = 200;
      prices[99] = 200;

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.enabled_signals = ['supertrend'];
      config.signal_params = {
        supertrend_period: 10,
        supertrend_multiplier: 1.5,
        supertrend_mode: 'trend',
      };

      // 1. LONG entry in trend mode should fire because trend is bullish at 98
      const trendResult = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'entry');
      expect(trendResult.details?.supertrend?.fired).toBe(true);
      expect(trendResult.details?.supertrend?.description).toContain('is bullish');

      // 2. LONG entry in crossover mode should fire because direction flipped from down to up
      config.signal_params.supertrend_mode = 'crossover';
      const crossoverResult = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'entry');
      expect(crossoverResult.details?.supertrend?.fired).toBe(true);
      expect(crossoverResult.details?.supertrend?.description).toContain('crossed bullish');
    });

    it('should correctly calculate Supertrend LONG exit signals (trend and crossover)', () => {
      const prices = Array(100).fill(100);
      // To establish 'up' direction first, set prices to 100 for index 0 to 70,
      // then rise to 200 for index 71 to 97 (this triggers and sustains the bullish 'up' state).
      // Then drop to 100 at 98 (triggers bearish 'down' state).
      for (let i = 0; i <= 70; i++) prices[i] = 100;
      for (let i = 71; i <= 97; i++) prices[i] = 200;
      prices[98] = 100;
      prices[99] = 100;

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.exit_signals = ['supertrend'];
      config.signal_params = {
        supertrend_period: 10,
        supertrend_multiplier: 1.5,
        supertrend_mode: 'trend',
      };

      // 3. LONG exit in trend mode should fire because trend turned bearish
      const trendResult = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'exit');
      expect(trendResult.details?.supertrend?.fired).toBe(true);
      expect(trendResult.details?.supertrend?.description).toContain('Exit Supertrend is bearish');

      // 4. LONG exit in crossover mode should fire because direction flipped from up to down
      config.signal_params.supertrend_mode = 'crossover';
      const crossoverResult = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'exit');
      expect(crossoverResult.details?.supertrend?.fired).toBe(true);
      expect(crossoverResult.details?.supertrend?.description).toContain('Exit Supertrend crossed bearish');
    });

    it('should correctly calculate Supertrend SHORT entry signals (trend and crossover)', () => {
      const prices = Array(100).fill(100);
      // To establish 'up' direction first, set prices to 100 for index 0 to 70,
      // then rise to 200 for index 71 to 97 (bullish 'up' state).
      // Then drop to 100 at 98 (triggers bearish 'down' state).
      for (let i = 0; i <= 70; i++) prices[i] = 100;
      for (let i = 71; i <= 97; i++) prices[i] = 200;
      prices[98] = 100;
      prices[99] = 100;

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.enabled_signals = ['supertrend'];
      config.signal_params = {
        supertrend_period: 10,
        supertrend_multiplier: 1.5,
        supertrend_mode: 'trend',
      };

      // 5. SHORT entry in trend mode should fire because trend is bearish
      const trendResult = service.checkEntry('BTCUSDT', config, '1m', 'SHORT', 'entry');
      expect(trendResult.details?.supertrend?.fired).toBe(true);
      expect(trendResult.details?.supertrend?.description).toContain('is bearish');

      // 6. SHORT entry in crossover mode should fire because direction flipped from up to down
      config.signal_params.supertrend_mode = 'crossover';
      const crossoverResult = service.checkEntry('BTCUSDT', config, '1m', 'SHORT', 'entry');
      expect(crossoverResult.details?.supertrend?.fired).toBe(true);
      expect(crossoverResult.details?.supertrend?.description).toContain('crossed bearish');
    });

    it('should correctly calculate Supertrend SHORT exit signals (trend and crossover)', () => {
      const prices = Array(100).fill(200);
      // Establish 'down' direction first: flat 100 means index 97 is 'down'.
      // Then index 98 goes to 200 (triggers bullish 'up' state).
      for (let i = 0; i <= 97; i++) {
        prices[i] = 100;
      }
      prices[98] = 200;
      prices[99] = 200;

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.exit_signals = ['supertrend'];
      config.signal_params = {
        supertrend_period: 10,
        supertrend_multiplier: 1.5,
        supertrend_mode: 'trend',
      };

      // 7. SHORT exit in trend mode should fire because trend turned bullish
      const trendResult = service.checkEntry('BTCUSDT', config, '1m', 'SHORT', 'exit');
      expect(trendResult.details?.supertrend?.fired).toBe(true);
      expect(trendResult.details?.supertrend?.description).toContain('Exit Supertrend is bullish');

      // 8. SHORT exit in crossover mode should fire because direction flipped from down to up
      config.signal_params.supertrend_mode = 'crossover';
      const crossoverResult = service.checkEntry('BTCUSDT', config, '1m', 'SHORT', 'exit');
      expect(crossoverResult.details?.supertrend?.fired).toBe(true);
      expect(crossoverResult.details?.supertrend?.description).toContain('Exit Supertrend crossed bullish');
    });

    it('should suppress Supertrend trend-mode exit on pre-existing opposing trend until a post-entry reversal', () => {
      const config = new SessionConfig();
      config.exit_signals = ['supertrend'];
      config.signal_params = {
        supertrend_period: 10,
        supertrend_multiplier: 1.5,
        supertrend_mode: 'trend',
      };

      // Case 1: Completed bar 98 is already bearish before trade entry (during forming bar 99)
      const bearishPrices = Array(100).fill(100);
      for (let i = 0; i <= 70; i++) bearishPrices[i] = 100;
      for (let i = 71; i <= 97; i++) bearishPrices[i] = 200;
      bearishPrices[98] = 100; // completed bearish
      bearishPrices[99] = 110; // forming
      const bearishCandles = generateCandles(bearishPrices);
      klineStore.getRawCandles.mockReturnValue(bearishCandles);

      const midBarEntryTrade = { entry_ts: new Date(bearishCandles[99].time + 10_000) };
      const preEntryRes = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'exit', false, undefined, midBarEntryTrade);
      expect(preEntryRes.details?.supertrend?.fired).toBe(false);
      expect(preEntryRes.details?.supertrend?.supertrend_meta?.awaiting_post_entry_flip).toBe(true);

      // Case 2: Next candle closes still bearish without ever turning bullish since entry
      const stayBearishPrices = [...bearishPrices, 100];
      const stayBearishCandles = generateCandles(stayBearishPrices);
      klineStore.getRawCandles.mockReturnValue(stayBearishCandles);
      const stillPreExistingTrade = { entry_ts: new Date(stayBearishCandles[99].time + 10_000) };
      const stillOpposingRes = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'exit', false, undefined, stillPreExistingTrade);
      expect(stillOpposingRes.details?.supertrend?.fired).toBe(false);
      expect(stillOpposingRes.details?.supertrend?.supertrend_meta?.awaiting_post_entry_flip).toBe(true);

      // Case 3: Entered while already bearish (bar 98), turned bullish (bar 99), then flipped bearish (bar 100)
      const reversalPrices = [...bearishPrices];
      reversalPrices[99] = 220; // closes bullish after entry
      reversalPrices.push(100); // bar 100 closes bearish -> true reversal
      reversalPrices.push(100); // bar 101 forming
      const reversalCandles = generateCandles(reversalPrices);
      klineStore.getRawCandles.mockReturnValue(reversalCandles);
      const reversalTrade = { entry_ts: new Date(reversalCandles[99].time - 5_000) };
      const reversalRes = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'exit', false, undefined, reversalTrade);
      expect(reversalRes.details?.supertrend?.fired).toBe(true);
      expect(reversalRes.details?.supertrend?.description).toContain('Exit Supertrend is bearish');

      // Case 4: Entered while bullish (bar 97), then bar 98 flips bearish -> exit fires immediately
      const alignedEntryTrade = { entry_ts: new Date(bearishCandles[97].time + 10_000) };
      klineStore.getRawCandles.mockReturnValue(bearishCandles);
      const alignedExitRes = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'exit', false, undefined, alignedEntryTrade);
      expect(alignedExitRes.details?.supertrend?.fired).toBe(true);
      expect(alignedExitRes.details?.supertrend?.description).toContain('Exit Supertrend is bearish');
    });

    it('should gracefully handle 0, empty, and default parameters without crashing (P3)', () => {
      const prices = Array(100).fill(100);
      prices[98] = 200;
      prices[99] = 200;

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.enabled_signals = ['supertrend'];
      config.signal_params = {
        supertrend_period: '', // Empty
        supertrend_multiplier: null, // Null
        supertrend_mode: 'trend',
      };

      // Should default to period 10, multiplier 3, and evaluate correctly
      const trendResult = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'entry');
      expect(trendResult.details?.supertrend?.fired).toBe(true);
      expect(trendResult.details?.supertrend?.description).toContain('is bullish');
    });

    it('should expose live macd_filter telemetry on ema_dual_cross even before crossover and when rejected by MACD histogram', () => {
      const prices = Array(100).fill(100);
      // Slight downtrend so MACD histogram is negative
      for (let i = 60; i < 98; i++) {
        prices[i] = 100 - (i - 60) * 0.5;
      }
      // Small uptick on last candle (not enough to flip slow MACD positive, or test approaching)
      prices[98] = 82;
      prices[99] = 83;

      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.enabled_signals = ['ema_dual_cross'];
      config.signal_params = {
        entry_ema_fast: 9,
        entry_ema_slow: 21,
        ema_dual_macd_filter: true,
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
      };

      const result = service.checkEntry('BTCUSDT', config, '1m', 'LONG', 'entry');
      const detail = result.details?.ema_dual_cross as any;
      expect(detail).toBeDefined();
      expect(detail.macd_filter).toBeDefined();
      expect(detail.macd_filter.enabled).toBe(true);
      expect(detail.macd_filter.mode).toBe('ema_filter');
      expect(typeof detail.macd_filter.histogram).toBe('number');
      expect(Array.isArray(detail.macd_filter.recent_hist)).toBe(true);
      expect(detail.macd_filter.recent_hist.length).toBeGreaterThan(0);
      expect(Array.isArray(detail.macd_filter.gates)).toBe(true);
      expect(detail.macd_filter.gates[0].key).toBe('macd_hist');
    });

    it('should preserve adaptive precision for small-price MACD filter rejections (never -0.00)', () => {
      // Downtrend followed by sharp single-bar bounce on a low-priced ~$0.04 asset so EMA 2>5 crosses above while MACD hist stays negative
      const prices = Array.from({ length: 80 }, (_, i) =>
        i < 60 ? 0.05 : (i < 79 ? 0.05 - (i - 59) * 0.0004 : 0.0445),
      );
      const candles = generateCandles(prices);
      klineStore.getRawCandles.mockReturnValue(candles);

      const config = new SessionConfig();
      config.enabled_signals = ['ema_dual'];
      config.signal_params = {
        entry_ema_fast: 2,
        entry_ema_slow: 5,
        ema_dual_macd_filter: true,
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
      };

      const result = service.checkEntry('1000LUNCUSDT', config, '1h', 'LONG', 'entry');
      const detail = result.details?.ema_dual as any;
      expect(detail).toBeDefined();
      expect(detail.rejected).toBe(true);
      expect(detail.description).toMatch(/Rejected by MACD \(-0\.0\d+\)/);
      expect(detail.description).not.toContain('(-0.00)');
    });
  });
});
