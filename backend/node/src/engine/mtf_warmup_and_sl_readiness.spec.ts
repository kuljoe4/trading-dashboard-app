import { SignalEngineService } from './signalEngine';
import { MomentumScannerService } from './momentum_scanner.service';
import { ExecutionService } from './execution.service';
import { MarketFeedService } from './market_feed.service';
import { Candle } from './kline_store.service';
import { SessionConfig } from '../models/SessionConfig';

function makeCandles(count: number, startPrice = 100, stepMs = 60_000): Candle[] {
  const out: Candle[] = [];
  const baseTs = 1_700_000_000_000;
  for (let i = 0; i < count; i++) {
    const close = startPrice + Math.sin(i / 4) * 2;
    out.push({
      time: baseTs + i * stepMs,
      open: close - 0.2,
      high: close + 0.5,
      low: close - 0.5,
      close,
      volume: 1000,
    });
  }
  return out;
}

describe('MTF warmup recovery, SL lookback readiness, and signal requiredCandles regressions', () => {
  it('SignalEngineService populates requiredCandles on warming signal details', () => {
    const klineStore: any = {
      getRawCandles: jest.fn((_sym: string, tf: string) => (tf === '1h' ? makeCandles(101, 380, 3_600_000) : [])),
    };
    const signalEngine = new SignalEngineService(klineStore);
    const config: Partial<SessionConfig> = {
      scan_interval: '1h',
      enabled_signals: ['macd_impulse', 'ema_close'],
      signal_logic: 'all',
      signal_timeframes: { macd_impulse: '5m', ema_close: '5m' },
      signal_params: { ema_period: 14 },
    };

    const res = signalEngine.checkEntry('DELLUSDT', config as SessionConfig, '1h', 'LONG', 'entry', false);
    expect(res.allFired).toBe(false);
    expect(res.details?.macd_impulse?.insufficientData).toBe(true);
    expect(res.details?.macd_impulse?.candleCount).toBe(0);
    expect(res.details?.macd_impulse?.requiredCandles).toBeGreaterThanOrEqual(35);
    expect(res.details?.ema_close?.insufficientData).toBe(true);
    expect(res.details?.ema_close?.candleCount).toBe(0);
    expect(res.details?.ema_close?.requiredCandles).toBe(28);
  });

  it('MomentumScannerService marks sl_lookback_ready=false, reports sl_candle_count/sl_required_candles, and queues slTf backfill when 5m buffer is empty', () => {
    const candles1h = makeCandles(40, 380, 3_600_000);
    const klineStore: any = {
      getRawCandles: jest.fn((_sym: string, tf: string) => (tf === '5m' ? [] : candles1h)),
    };
    const queueBackfill = jest.fn();
    const marketFeed: any = {
      resolveInterval: (v: string) => v || '1h',
      queueBackfill,
    };
    const scanner = new MomentumScannerService(klineStore, {} as any, marketFeed);
    const config: Partial<SessionConfig> = {
      scan_interval: '1h',
      sl_type: 'lookback_low/high',
      sl_lookback_period: 3,
      sl_lookback_timeframe: '5m',
      sl_max_pct: 1.2,
      sl_min_pct: 0.3,
      sl_out_of_bounds_action: 'reject',
    };

    const slCheck = (scanner as any).checkSlBounds('DELLUSDT', 380, 'LONG', config as SessionConfig, candles1h);
    expect(slCheck.lookbackReady).toBe(false);
    expect(slCheck.slCandleCount).toBe(0);
    expect(slCheck.slRequiredCandles).toBe(4);
    expect(slCheck.rawSlDistPct).toBeUndefined();
    expect(slCheck.slPrice).toBeUndefined();
    expect(slCheck.rejected).toBe(false);
    expect(queueBackfill).toHaveBeenCalledWith('DELLUSDT', '5m');

    // Once the dedicated 5m buffer is populated, calculate from completed
    // 5m candles rather than the 1h scan buffer or the forming candle.
    const completedLows = [377, 376.5, 377.5, 360];
    const candles5m = makeCandles(4, 380, 300_000).map((candle, index) => ({
      ...candle,
      low: completedLows[index],
    }));
    klineStore.getRawCandles.mockImplementation((_sym: string, tf: string) =>
      tf === '5m' ? candles5m : candles1h,
    );
    queueBackfill.mockClear();

    const ready = (scanner as any).checkSlBounds('DELLUSDT', 380, 'LONG', config as SessionConfig, candles1h);
    expect(ready.lookbackReady).toBe(true);
    expect(ready.slCandleCount).toBe(4);
    expect(ready.slRequiredCandles).toBe(4);
    expect(ready.rawSlDistPct).toBeCloseTo((380 - 376.5) / 380 * 100);
    expect(ready.slPrice).toBeCloseTo(376.5);
    expect(ready.rejected).toBe(false);
    expect(queueBackfill).not.toHaveBeenCalled();
  });

  it('ExecutionService.queueCandidateWarmupBackfills queues non-1m warming timeframes via MarketFeedService.queueBackfill', () => {
    const queueBackfill = jest.fn();
    const marketFeed: any = {
      resolveInterval: (v: string) => v,
      queueBackfill,
    };
    const signalEngine: any = {
      checkEntry: jest.fn(() => ({
        allFired: false,
        firedSignals: ['macd_divergence'],
        reason: 'Indicator warm-up in progress (0/70 candles on 5m for macd_impulse)',
        details: {
          macd_impulse: { insufficientData: true, timeframe: '5m', candleCount: 0, requiredCandles: 70 },
          ema_close: { insufficientData: true, timeframe: '5m', candleCount: 0, requiredCandles: 28 },
          ema_dual: { insufficientData: true, timeframe: '15m', candleCount: 0, requiredCandles: 100 },
        },
      })),
    };
    const sessionState: any = {
      isBanned: () => false,
      isGeoBlocked: () => false,
    };

    const exec = Object.create(ExecutionService.prototype);
    exec.sessionState = sessionState;
    exec.signalEngine = signalEngine;
    exec.marketFeedService = marketFeed;

    (exec as any).queueCandidateWarmupBackfills(
      'DELLUSDT',
      { scan_interval: '1h', enabled_signals: ['macd_impulse', 'ema_close', 'ema_dual'] } as SessionConfig,
      '1h',
      'LONG',
      'Indicator warm-up in progress (0/70 candles on 5m for macd_impulse)',
    );

    expect(queueBackfill).toHaveBeenCalledWith('DELLUSDT', '5m', 70);
    expect(queueBackfill).toHaveBeenCalledWith('DELLUSDT', '15m', undefined);
    expect(queueBackfill).toHaveBeenCalledTimes(2);
  });

  it('MarketFeedService.discoverBufferedMacdSymbols discovers buffered MACD Div/Conv symbols cleanly in-memory', () => {
    // Build synthetic bullish regular divergence series on 1h (lower price low, higher MACD low)
    const closes = [
      120, 118, 116, 114, 112, 110, 108, 106, 105, 104,
      103, 102, 101, 100, 99, 98, 97, 96, 95, 94,
      93, 92, 91, 90, 89, 88, 87, 86, 85, 84,
      83, 82, 81, 80, 79, 78, 77, 76, 75, 74,
      73, 72, 71, 70, 69, 68, 67, 68, 70, 73,
      76, 79, 81, 82, 80, 78, 75, 72, 70, 68,
      66, 65, 66, 67, 68, 69, 70,
    ];
    const baseTs = 1_700_000_000_000;
    const candles: Candle[] = closes.map((c, idx) => ({
      time: baseTs + idx * 3_600_000,
      open: c,
      high: c + 0.6,
      low: c - 0.6,
      close: c,
      volume: 5000,
    }));

    const klineStore: any = {
      getBufferedSymbols: jest.fn((tf: string) => (tf === '1h' ? ['DELLUSDT', 'EXCLUSDT'] : [])),
      getRawCandles: jest.fn((sym: string, tf: string) => (sym === 'DELLUSDT' && tf === '1h' ? candles : [])),
    };

    const feed = Object.create(MarketFeedService.prototype);
    feed.klineStore = klineStore;
    feed.resolveInterval = (tf: string) => tf || '1h';
    feed.getSymbolFilters = (sym: string) => (sym === 'DELLUSDT' ? { tickSize: '0.01' } : undefined);

    const discovered = (feed as any).discoverBufferedMacdSymbols(
      {
        scan_interval: '1h',
        discovery_mode: 'macd_div_conv',
        macd_watchlist_mode: 'all',
        macd_watchlist_min_score: 0,
        macd_watchlist_pivot_window: 3,
        entry_side: 'both',
      } as SessionConfig,
      new Set(['EXCLUSDT']),
      25,
    );

    expect(Array.isArray(discovered)).toBe(true);
    expect(discovered).not.toContain('EXCLUSDT');
    expect(klineStore.getBufferedSymbols).toHaveBeenCalledWith('1h');
  });
});
