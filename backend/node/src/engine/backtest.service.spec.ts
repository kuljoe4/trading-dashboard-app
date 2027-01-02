import { SessionController } from '../trading/session.controller';
import { Test, TestingModule } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BacktestService, RunBacktestDto } from './backtest.service';
import { SignalEngineService } from './signalEngine';
import { KlineStoreService } from './kline_store.service';
import { BinanceClientFactory } from '../lib/binanceClientFactory';
import { SessionConfig } from '../models/SessionConfig';
import { knifeCatchSignal } from './signal-engine.filters';
import * as packedHistory from './backtest-candle-history';

describe('BacktestService', () => {
  let service: BacktestService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BacktestService,
        {
          provide: SignalEngineService,
          useValue: {
            getRequiredWarmup: jest.fn().mockReturnValue(5),
            knifeCatchSignal: jest.fn((symbol, config, interval, side, purpose, candles, minimal) =>
              knifeCatchSignal({ resolveSignalParam: (params, signalType, base, key, fallback) =>
                params[key] ?? fallback } as any, symbol, config, interval, side, purpose, candles, minimal)),
            checkEntry: jest.fn().mockImplementation((symbol, config, interval, side, purpose) => {
              if (purpose === 'entry') {
                return { allFired: true, firedSignals: ['momentum_pct'], reason: 'Triggered' };
              }
              return { allFired: false, firedSignals: [], reason: 'No exit' };
            }),
          },
        },
        {
          provide: KlineStoreService,
          useValue: {
            candlesMap: new Map(),
            getRawCandles: jest.fn().mockReturnValue([]),
          },
        },
        {
          provide: BinanceClientFactory,
          useValue: {
            genericRequest: jest.fn(async (fn: any) => (typeof fn === 'function' ? fn() : undefined)),
          },
        },
      ],
    }).compile();

    service = module.get<BacktestService>(BacktestService);

    // Mock fetch for historical candles
    global.fetch = jest.fn().mockImplementation(async () => {
      const now = Date.now();
      const rawCandles: any[][] = [];
      for (let i = 0; i < 20; i++) {
        rawCandles.push([
          now - (20 - i) * 300000,
          '100',
          String(105 + i),
          '98',
          (100 + i).toString(),
          '1000',
          now - (20 - i) * 300000 + 299999,
        ]);
      }
      return {
        ok: true,
        json: async () => rawCandles,
      };
    }) as any;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects an oversized cost-aware replay before fetching any market data', async () => {
    jest.spyOn(service as any, 'getReplayCandleBudget').mockReturnValue(250_000);
    const config = Object.assign(new SessionConfig(), { scan_interval: '1d', enabled_signals: ['supertrend'] });
    const symbols = Array.from({ length: 50 }, (_, i) => `COIN${i}USDT`);
    await expect(service.runBacktest({ config, symbols, days: 365, liveParity: true, replayInterval: '1h' }))
      .rejects.toThrow(/safe historical-data budget/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('includes additional signal timeframes in the budget before fetching', async () => {
    jest.spyOn(service as any, 'getReplayCandleBudget').mockReturnValue(980);
    const config = Object.assign(new SessionConfig(), {
      scan_interval: '1h', enabled_signals: ['supertrend', 'ema_dual_cross'],
      signal_timeframes: { supertrend: '1d', ema_dual_cross: '4h' },
      sl_type: 'fixed_pct',
    });
    await expect(service.runBacktest({ config, symbols: ['BTCUSDT'], days: 30, liveParity: true, replayInterval: '1h' }))
      .rejects.toThrow(/safe historical-data budget/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('rejects concurrent backtests and releases the lock after failure', async () => {
    let rejectRun: (err: Error) => void;
    const stalled = new Promise((_, reject) => { rejectRun = reject; });
    const execute = jest.spyOn(service as any, 'executeBacktest').mockReturnValueOnce(stalled);
    const payload = { config: new SessionConfig(), days: 1, symbols: ['BTCUSDT'] };
    const first = service.runBacktest(payload);
    await expect(service.runBacktest(payload)).rejects.toThrow(/already running/);
    rejectRun!(new Error('cancelled'));
    await expect(first).rejects.toThrow('cancelled');
    execute.mockRestore();
    await expect(service.runBacktest(payload)).resolves.toHaveProperty('totalTrades');
  });

  it('stops a run under memory pressure before fetching and permits retry', async () => {
    const guard = jest.spyOn(service as any, 'assertReplayMemoryHeadroom')
      .mockImplementationOnce(() => { throw new Error('Backtest stopped to protect the live engine'); });
    const payload = { config: new SessionConfig(), days: 1, symbols: ['BTCUSDT'] };
    await expect(service.runBacktest(payload)).rejects.toThrow(/protect the live engine/);
    expect(global.fetch).not.toHaveBeenCalled();
    guard.mockRestore();
    await expect(service.runBacktest(payload)).resolves.toHaveProperty('totalTrades');
  });

  it('stops a replay on container RSS pressure even with free V8 heap', async () => {
    const rssGuard = jest.spyOn(service as any, 'replayRssHeadroom').mockReturnValue(40 * 1024 ** 2);
    // Simulate the budget having been admitted before pressure rises.
    jest.spyOn(service as any, 'getReplayCandleBudget').mockReturnValue(250_000);
    await expect(service.runBacktest({ config: new SessionConfig(), days: 1, symbols: ['BTCUSDT'] }))
      .rejects.toThrow(/protect the live engine/);
    expect(global.fetch).not.toHaveBeenCalled();
    rssGuard.mockRestore();
  });

  it('produces identical trades and equity with packed and object-array storage', async () => {
    const start = Date.UTC(2026, 0, 1);
    const step = 300000;
    const candles = Array.from({ length: 32 }, (_, i) => ({
      time: start + i * step, open: 100 + i, high: 105 + i, low: 98 + i, close: 100 + i, volume: 1000,
      closeTime: start + (i + 1) * step - 1, isClosed: true, isFinal: true,
    }));
    jest.spyOn(service as any, 'fetchHistoricalCandles').mockImplementation(async (symbol) => ({
      candles: symbol === 'BTCUSDT' ? candles : candles.slice(3).filter((_, i) => i !== 5),
    }));
    jest.spyOn(service as any, 'fetchHistoricalFunding').mockResolvedValue([]);
    const config = Object.assign(new SessionConfig(), {
      scan_interval: '5m', entry_side: 'long', enabled_signals: ['ema_dual_cross'],
      sl_type: 'pct', sl_distance_pct: 5, tp_mode: 'fixed', tp_ratio: 2,
      global_scanner_enabled: false, max_fee_drag_pct: 0, knife_trailing_enabled: false,
    });
    const payload = { config, symbols: ['BTCUSDT', 'ETHUSDT'], days: 1, liveParity: true, replayInterval: '5m', useGlobalScanner: false };
    const packed = await service.runBacktest(payload);
    const unpack = jest.spyOn(packedHistory, 'packReplayCandles').mockImplementation(c => c);
    const array = await service.runBacktest(payload);
    unpack.mockRestore();
    expect(packed.totalTrades).toBeGreaterThan(0);
    expect(packed.trades).toEqual(array.trades);
    expect(packed.equityCurve).toEqual(array.equityCurve);
    expect(packed.totalPnl).toEqual(array.totalPnl);
  });

  it('should run backtest successfully over historical candles and compute performance metrics', async () => {
    const config = new SessionConfig();
    config.symbols = ['BTCUSDT'];
    config.scan_interval = '5m';
    config.risk_pct_per_trade = 1.0;
    config.sl_distance_pct = 2; // Exercise fills above the fee-drag threshold.
    config.global_scanner_enabled = false;

    const result = await service.runBacktest({
      config,
      symbols: ['BTCUSDT'],
      days: 1,
      startingBalance: 10000,
    });

    expect(result).toBeDefined();
    expect(result.startingBalance).toBe(10000);
    expect(result.totalTrades).toBeGreaterThanOrEqual(1);
    expect(result.equityCurve).toBeDefined();
    expect(result.equityCurve.length).toBeGreaterThan(0);
    expect(result.winRate).toBeGreaterThanOrEqual(0);
    expect(result.totalFees).toBeGreaterThanOrEqual(0);
    expect(result.executionTimeMs).toBeGreaterThanOrEqual(0);
  });

  it('keeps buffer bars out of the selected day and exits inside the end cutoff', async () => {
    const start = Date.UTC(2026, 0, 1);
    const hour = 3600000;
    const candles = Array.from({length: 48}, (_, i) => ({
      time: start + i * hour, open: 100, high: 100.1, low: 99.9, close: 100, volume: 10,
    }));
    jest.spyOn(service as any, 'fetchHistoricalCandles').mockImplementation(async () => ({candles}));
    const config = Object.assign(new SessionConfig(), {
      scan_interval: '1h', entry_side: 'long', sl_distance_pct: 2, risk_pct_per_trade: 1,
    });
    const endTs = start + 39 * hour;
    const dto = {config, symbols: ['BTCUSDT'], days: 1, useGlobalScanner: false, endTs};
    const panel = await service.runBacktest(dto);
    const bounded = await service.runBacktest({...dto, startTs: start + 16 * hour});
    expect(panel.trades.length).toBeGreaterThan(0);
    expect(panel.trades).toEqual(bounded.trades);
    expect(panel.trades[0].entry_ts).toBe(start + 16 * hour);
    expect(panel.trades.every(t => t.exit_ts <= endTs)).toBe(true);
    expect(panel.trades[panel.trades.length - 1].exit_ts).toBe(endTs);
    expect(candles.length).toBe(48);
  });

  it.each([
    { slOnly: false, minMinutes: 0, afterProfit: 2, afterStop: 2 },
    { slOnly: true, minMinutes: 0, afterProfit: 0, afterStop: 2 },
    { slOnly: true, minMinutes: 15, afterProfit: 3, afterStop: 3 },
  ])('applies per-symbol re-entry cooldowns ($slOnly, $minMinutes minutes)', async ({
    slOnly, minMinutes, afterProfit, afterStop,
  }) => {
    const start = Date.UTC(2026, 0, 1);
    const bar = 5 * 60 * 1000;
    const symbols = ['BTCUSDT', 'ETHUSDT'];
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      const symbol = new URL(url).searchParams.get('symbol');
      const candles = Array.from({ length: 14 }, (_, i) => [
        start + i * bar, '100',
        i === 6 && symbol === 'BTCUSDT' ? '103' : '100.1',
        i === 6 && symbol === 'ETHUSDT' ? '97' : '99.9',
        '100', '1000', start + (i + 1) * bar - 1,
      ]);
      return { ok: true, json: async () => candles };
    });
    const config = new SessionConfig();
    Object.assign(config, {
      symbols, scan_interval: '5m', entry_side: 'long', sl_type: 'pct',
      sl_distance_pct: 1, max_fee_drag_pct: 0, tp_mode: 'fixed', tp_ratio: 2,
      risk_pct_per_trade: 1, anti_whipsaw_candle_delay: 2,
      anti_whipsaw_sl_only: slOnly, min_trade_interval_min: minMinutes,
    });

    const { trades } = await service.runBacktest({ config, symbols, days: 1, useGlobalScanner: false });
    for (const [symbol, firstExit, reentryDelay] of [
      ['BTCUSDT', 'TAKE_PROFIT', afterProfit],
      ['ETHUSDT', 'STOP_LOSS', afterStop],
    ] as const) {
      const [first, second] = trades.filter((trade) => trade.symbol === symbol);
      expect(first).toMatchObject({ entry_ts: start + 5 * bar, exit_ts: start + 6 * bar, exit_reason: firstExit });
      expect(second?.entry_ts).toBe(start + (6 + reentryDelay) * bar);
    }
  });

  it.each([true, false])('cost-aware replay applies proactive knife, recorded funding and modeled fills (knife enabled=%s)', async (knifeEnabled) => {
    const start = Date.UTC(2026, 0, 1);
    const hour = 3600000;
    const candles = Array.from({length: 12}, (_, i) => ({
      time: start + i * hour, open: i === 5 ? 102.5 : i === 6 ? 103 : 100,
      high: i === 5 ? 103.5 : i === 6 ? 104 : 103,
      low: i === 5 ? 99 : i === 6 ? 100 : 99.9,
      close: i === 5 ? 103 : i === 6 ? 101.5 : 100, volume: 10,
    }));
    jest.spyOn(service as any, 'fetchHistoricalCandles').mockResolvedValue({candles});
    const fundTime = start + 6 * hour;
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      expect(url).toContain('/fapi/v1/fundingRate');
      return {ok: true, json: async () => [{symbol: 'BTCUSDT', fundingTime: fundTime,
        fundingRate: '0.001', markPrice: '103'}]};
    });
    const config = Object.assign(new SessionConfig(), {
      symbols: ['BTCUSDT'], scan_interval: '1h', entry_side: 'long',
      enabled_signals: ['supertrend'], sl_type: 'pct', sl_distance_pct: 5,
      tp_mode: 'fixed', tp_ratio: 3, risk_pct_per_trade: 1, max_fee_drag_pct: 0,
      knife_trailing_enabled: knifeEnabled, trailing_stop_enabled: false,
      min_trade_interval_min: 10000, max_open_trades: 1, max_total_risk_pct: 5,
      anti_whipsaw_candle_delay: 0,
    });
    const result = await service.runBacktest({
      config, symbols: ['BTCUSDT'], days: 1, useGlobalScanner: false,
      liveParity: true, replayInterval: '1h', feePctPerSide: 0.05, slippagePctPerSide: 0.15,
    });
    const [trade] = result.trades;
    expect(trade.is_knife).toBe(true); // Entry signal is NOT explicit knife.
    expect(trade.entry_price).toBeCloseTo(103 * 1.0015);
    expect(trade.funding_pnl).toBeCloseTo(-trade.qty * 103 * .001, 5);
    expect(trade.funding_fee).toBeCloseTo(trade.qty * 103 * .001, 5);
    expect(result.diagnostics).toMatchObject({liveParity: true, fundingModeled: true, slippageModeledPct: .15, fundingEvents: 1});
    if (knifeEnabled) {
      expect(trade.exit_ts).toBe(start + 7 * hour - 1);
      expect(trade.exit_price).toBeCloseTo(101.5 * .9985);
      expect(trade.exit_reason).not.toBe('BACKTEST_END_FORCE_CLOSE');
    } else {
      expect(trade.exit_reason).toBe('BACKTEST_END_FORCE_CLOSE');
      expect(trade.exit_price).toBeCloseTo(100 * .9985);
      expect(trade.final_sl).toBeCloseTo(trade.initial_sl!);
    }
    const expected = (trade.exit_price - trade.entry_price) * trade.qty - trade.realized_fee + trade.funding_pnl!;
    expect(trade.pnl).toBeCloseTo(expected, 1);
    expect(result.endingBalance - result.startingBalance).toBeCloseTo(trade.pnl, 1);
    expect(result.totalPnl).toBeCloseTo(trade.pnl);
  });

  it('uses only observed intraday data when replaying daily scanner candles', async () => {
    const start = Date.UTC(2026, 0, 10);
    const hour = 3600000;
    const day = 24 * hour;
    const hourly = Array.from({length: 10}, (_, i) => ({
      time: start + i*hour, open: 100, high: 103, low: 99, close: 102, volume: 10,
    }));
    const daily = Array.from({length: 10}, (_, i) => ({
      time: start + (i-9)*day, open: 100, high: i === 9 ? 400 : 101, low: 99, close: i === 9 ? 350 : 100, volume: 10,
    }));
    jest.spyOn(service as any, 'fetchHistoricalCandles').mockImplementation(async (_symbol, tf) =>
      ({candles: tf === '1d' ? daily : hourly}));
    (global.fetch as jest.Mock).mockResolvedValue({ok:true,json:async()=>[]});
    const engine = (service as any).signalEngine;
    const config = Object.assign(new SessionConfig(), {
      scan_interval:'1d', symbols:['BTCUSDT'], entry_side:'both', scan_lookback:3,
      sl_type:'pct', sl_distance_pct:5, enabled_signals:['supertrend'], max_fee_drag_pct:0,
    });
    const result = await service.runBacktest({config, symbols:['BTCUSDT'], days:1, useGlobalScanner:false,
      liveParity:true, replayInterval:'1h'});
    const calls = engine.knifeCatchSignal.mock.calls;
    expect(result.diagnostics?.stepInterval).toBe('1h');
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call[2]).toBe('1d');
      expect(call[3]).toBe('LONG'); // Positive observed 3-day momentum.
      const last = call[5].at(-1);
      expect(last).toMatchObject({time:start, close:102, high:103, isClosed:false});
    }
  });

  it('cost-aware replay refuses unknown funding rather than reporting a zero funding backtest', async () => {
    const start = Date.UTC(2026, 0, 1);
    const hour = 3600000;
    const candles = Array.from({length: 40}, (_, i) => ({
      time: start + i * hour, open: 100, high: 101, low: 99, close: 100, volume: 10,
    }));
    jest.spyOn(service as any, 'fetchHistoricalCandles').mockResolvedValue({candles});
    (global.fetch as jest.Mock).mockResolvedValue({ok: true, json: async () => []});
    const config = Object.assign(new SessionConfig(), { symbols: ['BTCUSDT'], scan_interval: '1h' });
    await expect(service.runBacktest({config, symbols: ['BTCUSDT'], days: 1, liveParity: true, replayInterval: '1h'}))
      .rejects.toThrow('funding history could not be verified');
  });

  it('should filter out non-USDT symbols safely', async () => {
    const config = new SessionConfig();
    const result = await service.runBacktest({
      config,
      symbols: ['BTCUSDC', 'ETHUSDT'],
      days: 1,
      startingBalance: 5000,
    });

    expect(result).toBeDefined();
    expect(result.startingBalance).toBe(5000);
  });

  it('should throw BadRequestException if no historical candle data could be retrieved', async () => {
    global.fetch = jest.fn().mockImplementation(async () => ({
      ok: false,
      status: 400,
    })) as any;

    const config = new SessionConfig();
    await expect(
      service.runBacktest({
        config,
        symbols: ['INVALIDPAIR'],
        days: 1,
      })
    ).rejects.toThrow();
  });

  describe('RunBacktestDto Security Schema Validation', () => {
    it('should validate valid RunBacktestDto payloads successfully', async () => {
      const dto = plainToInstance(RunBacktestDto, {
        symbols: ['BTCUSDT', 'ETHUSDT'],
        days: 7,
        startingBalance: 10000,
        useGlobalScanner: true,
      });
      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it('should reject symbol arrays exceeding 50 items to prevent DoS', async () => {
      const hugeSymbols = Array.from({ length: 51 }, (_, i) => `SYM${i}USDT`);
      const dto = plainToInstance(RunBacktestDto, {
        symbols: hugeSymbols,
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some(e => e.property === 'symbols')).toBe(true);
    });

    it('should reject malformed symbols containing script injection or invalid characters', async () => {
      const dto = plainToInstance(RunBacktestDto, {
        symbols: ['<script>alert(1)</script>', 'BTCUSDT;DROP TABLE trades;'],
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some(e => e.property === 'symbols')).toBe(true);
    });

    it('should reject startingBalance exceeding max upper bound', async () => {
      const dto = plainToInstance(RunBacktestDto, {
        startingBalance: 9999999999,
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some(e => e.property === 'startingBalance')).toBe(true);
    });

    it('should accept extended 365/730 day horizons and 1d scanInterval', async () => {
      const dto = plainToInstance(RunBacktestDto, {
        symbols: ['BTCUSDT'],
        days: 365,
        scanInterval: '1d',
        startingBalance: 10000,
        useGlobalScanner: false,
      });
      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });
  });

  describe('End-to-End Solo Symbol & Multi-Timeframe Parity (Real SignalEngineService)', () => {
    let realService: BacktestService;
    let realSignalEngine: SignalEngineService;
    let proxyFetchMock: jest.Mock;

    const buildWaveKlines = (
      count: number,
      intervalMs: number,
      startTs: number,
      wavePeriodBars: number,
      amplitude = 18,
    ): any[][] => {
      const rows: any[][] = [];
      for (let i = 0; i < count; i++) {
        const openTime = startTs + i * intervalMs;
        const close = 100 + Math.sin((i / wavePeriodBars) * Math.PI * 2) * amplitude + i * 0.05;
        const prevClose = i === 0 ? close : 100 + Math.sin(((i - 1) / wavePeriodBars) * Math.PI * 2) * amplitude + (i - 1) * 0.05;
        const high = Math.max(openTime ? prevClose : close, close) * 1.008;
        const low = Math.min(prevClose, close) * 0.992;
        rows.push([
          openTime,
          prevClose.toFixed(4),
          high.toFixed(4),
          low.toFixed(4),
          close.toFixed(4),
          '1500',
          openTime + intervalMs - 1,
        ]);
      }
      return rows;
    };

    beforeEach(async () => {
      proxyFetchMock = jest.fn();
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          BacktestService,
          SignalEngineService,
          {
            provide: KlineStoreService,
            useValue: {
              candlesMap: new Map(),
              getRawCandles: jest.fn().mockReturnValue([]),
            },
          },
          {
            provide: BinanceClientFactory,
            useValue: {
              genericRequest: jest.fn(async (fn: any) => (typeof fn === 'function' ? fn() : undefined)),
              proxyFetch: proxyFetchMock,
            },
          },
        ],
      }).compile();

      realService = module.get<BacktestService>(BacktestService);
      realSignalEngine = module.get<SignalEngineService>(SignalEngineService);
    });

    it.each([false, true])('replays real momentum entries with scanner enabled=%s', async (useGlobalScanner) => {
      const barMs = 5 * 60 * 1000;
      const klines = buildWaveKlines(340, barMs, Date.UTC(2024, 0, 1), 32);
      proxyFetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => klines });

      const config = Object.assign(new SessionConfig(), {
        symbols: ['BTCUSDT'],
        scan_interval: '5m',
        scan_lookback: 3,
        scan_pct_threshold: 2,
        enabled_signals: ['momentum_pct'],
        entry_side: 'long',
        sl_type: 'pct',
        sl_distance_pct: 3,
        tp_mode: 'fixed',
        tp_ratio: 2,
      });

      const controller = new SessionController(null as any, realService, null as any);
      const result = await controller.runBacktest({
        config, useGlobalScanner, days: 1, startingBalance: 10000,
      });

      expect(proxyFetchMock).toHaveBeenCalled();
      expect(result.symbolPerformance.map(row => row.symbol)).toEqual(['BTCUSDT']);
      expect(result.totalTrades).toBeGreaterThan(0);
      expect(result.trades.every(trade => trade.direction === 'LONG' && trade.exit_ts >= trade.entry_ts)).toBe(true);
    });

    it('runs solo-symbol ema_dual_cross on 1d over 365 days via single_symbol_configs and isolates live caches', async () => {
      const dayMs = 24 * 60 * 60 * 1000;
      const startTs = Date.UTC(2024, 0, 1);
      const dailyKlines = buildWaveKlines(430, dayMs, startTs, 32, 22);

      proxyFetchMock.mockImplementation(async (url: string) => {
        expect(url).toContain('symbol=BTCUSDT');
        expect(url).toContain('interval=1d');
        return { ok: true, status: 200, json: async () => dailyKlines };
      });

      const config = new SessionConfig();
      config.symbols = [];
      config.single_symbol_configs = [{ symbol: 'BTCUSDT', enabled: true, follow_schedule: true, use_custom_config: false }];
      config.global_scanner_enabled = false;
      config.scan_interval = '1d';
      config.enabled_signals = ['ema_dual_cross'];
      config.exit_signals = ['ema_dual_cross'];
      config.signal_params = { entry_ema_fast: 5, entry_ema_slow: 12, exit_ema_fast: 5, exit_ema_slow: 12 };
      config.sl_type = 'pct';
      config.sl_distance_pct = 5.0;
      config.tp_mode = 'fixed';
      config.tp_ratio = 2.0;
      config.risk_pct_per_trade = 1.0;

      const result = await realService.runBacktest({
        config,
        days: 365,
        startingBalance: 10000,
      });

      expect(proxyFetchMock).toHaveBeenCalled();
      expect(result.symbolPerformance.map(s => s.symbol)).toEqual(['BTCUSDT']);
      expect(result.totalTrades).toBeGreaterThanOrEqual(2);

      // Verify backtest cleaned up all __bt__: cache entries
      const emaCacheKeys = Array.from((realSignalEngine as any).emaCache.keys()) as string[];
      const emaDualKeys = Array.from((realSignalEngine as any).emaDualCache.keys()) as string[];
      const stableKeys = Array.from((realSignalEngine as any).emaStableCache.keys()) as string[];
      expect(emaCacheKeys.some(k => k.startsWith('__bt__:'))).toBe(false);
      expect(emaDualKeys.some(k => k.startsWith('__bt__:'))).toBe(false);
      expect(stableKeys.some(k => k.startsWith('__bt__:'))).toBe(false);
    });

    it('runs solo-symbol macd_impulse with EMA cross on 1h and honors multi-timeframe signal_timeframes', async () => {
      const hourMs = 60 * 60 * 1000;
      const fourHourMs = 4 * hourMs;
      const startTs = Date.UTC(2025, 0, 1);

      // Macro uptrend with 24h pullback waves so 4h EMA(5)>EMA(12) stays bullish while 1h MACD impulse fires on pullback bounces
      const hourlyKlines: any[][] = [];
      let prevClose = 100;
      for (let i = 0; i < 420; i++) {
        const ts = startTs + i * hourMs;
        const close = 100 + i * 0.18 + Math.sin((i * 2 * Math.PI) / 24) * 5;
        const open = prevClose;
        const high = Math.max(open, close) * 1.004;
        const low = Math.min(open, close) * 0.996;
        hourlyKlines.push([ts, String(open), String(high), String(low), String(close), '250', ts + hourMs - 1]);
        prevClose = close;
      }

      // Aggregate matching 4h candles directly from the 1h series
      const fourHourKlines: any[][] = [];
      for (let i = 0; i < hourlyKlines.length; i += 4) {
        const group = hourlyKlines.slice(i, i + 4);
        if (group.length < 4) break;
        const ts = group[0][0];
        const open = group[0][1];
        const high = String(Math.max(...group.map(g => parseFloat(g[2]))));
        const low = String(Math.min(...group.map(g => parseFloat(g[3]))));
        const close = group[group.length - 1][4];
        fourHourKlines.push([ts, open, high, low, close, '1000', ts + fourHourMs - 1]);
      }

      const requestedIntervals = new Set<string>();
      proxyFetchMock.mockImplementation(async (url: string) => {
        const match = url.match(/interval=([^&]+)/);
        const tf = match ? match[1] : '1h';
        requestedIntervals.add(tf);
        return {
          ok: true,
          status: 200,
          json: async () => (tf === '4h' ? fourHourKlines : hourlyKlines),
        };
      });

      const config = new SessionConfig();
      config.symbols = ['ETHUSDT'];
      config.global_scanner_enabled = false;
      config.scan_interval = '1h';
      config.enabled_signals = ['macd_impulse', 'ema_dual'];
      config.signal_logic = 'all';
      config.signal_timeframes = {
        macd_impulse: '1h',
        ema_dual: '4h',
      };
      config.signal_params = {
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        macd_strict_expansion: false,
        macd_impulse_max_entry_candle: 2,
        entry_ema_fast: 5,
        entry_ema_slow: 12,
      };
      config.sl_type = 'pct';
      config.sl_distance_pct = 2.0;
      config.tp_mode = 'fixed';
      config.tp_ratio = 1.5;

      const result = await realService.runBacktest({
        config,
        symbols: ['ETHUSDT'],
        days: 10,
        startingBalance: 10000,
        useGlobalScanner: false,
      });

      expect(requestedIntervals.has('1h')).toBe(true);
      expect(requestedIntervals.has('4h')).toBe(true);
      expect(result.symbolPerformance.map(s => s.symbol)).toEqual(['ETHUSDT']);
      expect(result.totalTrades).toBeGreaterThanOrEqual(1);
    });

    it('surfaces HTTP 451 geo-restriction errors clearly when proxyFetch returns 451', async () => {
      proxyFetchMock.mockResolvedValue({
        ok: false,
        status: 451,
      });

      const config = new SessionConfig();
      config.scan_interval = '1d';
      config.enabled_signals = ['ema_dual_cross'];

      await expect(
        realService.runBacktest({
          config,
          symbols: ['BTCUSDT'],
          days: 90,
          useGlobalScanner: false,
        })
      ).rejects.toThrow(/HTTP 451.*Geo-Restriction/i);
    });
  });
});
