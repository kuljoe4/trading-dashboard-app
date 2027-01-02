import { getEngineDatabaseUrl } from '../lib/engine-mode';
import { SessionService } from './session.service';
import { BinanceRequestQueue } from '../lib/binanceClientFactory';
import { SessionConfig } from '../models/SessionConfig';
import { Session as SessionEntity } from '../models/entities/Session.entity';
import { TradeEntity } from '../models/entities/Trade.entity';

describe('SessionService Validation', () => {
  let service: SessionService;

  const mockRepository = {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    update: jest.fn(),
    increment: jest.fn(),
  } as any;

  const mockTradingSessionService = {
    start: jest.fn(),
    stop: jest.fn(),
    setBalanceUpdateCallback: jest.fn(),
    setTradeUpdateCallback: jest.fn(),
    updateConfig: jest.fn(),
    setBinanceClient: jest.fn(),
    fetchPosition: jest.fn(),
    getTrade: jest.fn(),
    reconcileMilestoneFromSl: jest.fn().mockReturnValue(0),
    getStatus: jest.fn().mockReturnValue({ running: false, activeTrades: [] }),
  } as any;

  const mockAnalyticsService = {
    calculateAnalytics: jest.fn(),
  } as any;

  const mockBinanceClientFactory = {
    createClient: jest.fn(),
  } as any;

  const mockAuditLogService = {
    log: jest.fn(),
  } as any;

  const mockOrderManagerService = {
    cancelBinanceOrder: jest.fn(),
  } as any;

  const mockTradeRepository = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    update: jest.fn(),
  } as any;

  const mockLogRepository = {
    find: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
    insert: jest.fn().mockResolvedValue({}),
    delete: jest.fn().mockResolvedValue({}),
    findOne: jest.fn().mockResolvedValue(null),
  } as any;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SessionService(
      mockRepository, // Session
      mockTradeRepository, // Trade
      mockLogRepository, // Log
      mockRepository, // Settings
      mockRepository, // BalanceHistory
      mockTradingSessionService,
      mockOrderManagerService,
      { fetchExchangeInfo: jest.fn().mockResolvedValue({}) } as any, // marketFeed
      { emit: jest.fn() } as any, // EventEmitter2
      mockAnalyticsService,
      { calculateRrOptimization: jest.fn() } as any,
      mockBinanceClientFactory,
      mockAuditLogService,
      { get: jest.fn().mockReturnValue('postgres://user:pass@localhost:5432/db') } as any // ConfigService
    );
  });

  it('keeps Live running when the independently started Paper session stops', async () => {
    const originalEnv = process.env;
    const buildEngine = (mode: 'live' | 'paper', balance: number) => {
      process.env = { ...originalEnv, TRADING_ENGINE_MODE: mode, ENCRYPTION_KEY: 'fixture-encryption-key' };
      const repository = {
        create: jest.fn(record => ({ ...record, id: `${mode}-session` })),
        save: jest.fn(async record => record),
        update: jest.fn(),
        findOne: jest.fn().mockResolvedValue({
          live_balance: balance,
          paper_balance: balance,
          binance_api_key: 'fixture-key',
          binance_api_secret: 'fixture-secret',
        }),
      };
      const runtime = {
        start: jest.fn(), stop: jest.fn(), setBinanceClient: jest.fn(),
        sessionState: { balanceLive: 0 },
        initializeStopVerification: jest.fn(),
        fetchAllPositions: jest.fn().mockResolvedValue([{ symbol: 'OTHERUSDT', positionAmt: '-2', positionSide: 'BOTH' }]),
        startUds: jest.fn(), startBuffering: jest.fn(), replayBuffer: jest.fn(),
      };
      const factory = { createClient: jest.fn().mockReturnValue({}) };
      const session = new SessionService(
        repository as any, mockTradeRepository, mockLogRepository, repository as any,
        repository as any, runtime as any, mockOrderManagerService,
        { fetchExchangeInfo: jest.fn() } as any, { emit: jest.fn() } as any,
        mockAnalyticsService, {} as any, factory as any, mockAuditLogService,
        { get: jest.fn() } as any,
      );
      return { session, runtime, factory, repository };
    };

    try {
      const live = buildEngine('live', 2500);
      const paper = buildEngine('paper', 10000);
      const liveConfig = Object.assign(new SessionConfig(), { trading_mode: 'live', paper_mode: false });
      const paperConfig = Object.assign(new SessionConfig(), { trading_mode: 'paper', paper_mode: true });

      await expect(paper.session.startSession(liveConfig, false)).rejects.toThrow('only runs paper');
      await expect(live.session.startSession(paperConfig, true)).rejects.toThrow('only runs live');
      const liveStart = live.session.startSession(liveConfig, false);
      const paperStart = paper.session.startSession(paperConfig, true);
      await expect(paper.session.startSession(paperConfig, true)).rejects.toThrow('already running or starting');
      await expect(Promise.all([liveStart, paperStart])).resolves.toEqual([
        { strategyId: 'live-session', status: 'started' },
        { strategyId: 'paper-session', status: 'started' },
      ]);

      expect(live.session.isSessionRunning()).toBe(true);
      expect(paper.session.isSessionRunning()).toBe(true);
      expect(live.runtime.start.mock.calls[0][4]).toBe(2500);
      expect(paper.runtime.start.mock.calls[0][4]).toBe(10000);
      expect(live.runtime.startUds).toHaveBeenCalledTimes(1);
      expect(live.runtime.fetchAllPositions).toHaveBeenCalledTimes(1);
      expect(live.runtime.initializeStopVerification).toHaveBeenCalledWith(new Map([['OTHERUSDT', -2]]));
      expect(paper.runtime.initializeStopVerification).not.toHaveBeenCalled();
      expect(paper.runtime.fetchAllPositions).not.toHaveBeenCalled();
      expect(paper.factory.createClient).not.toHaveBeenCalled();
      expect(paper.runtime.startUds).not.toHaveBeenCalled();

      await expect(paper.session.stopSession()).resolves.toEqual({ status: 'stopped' });
      expect(paper.runtime.stop).toHaveBeenCalledTimes(1);
      expect(paper.session.isSessionRunning()).toBe(false);
      expect(live.session.isSessionRunning()).toBe(true);
      expect(live.runtime.stop).not.toHaveBeenCalled();
      expect(live.repository.update).not.toHaveBeenCalled();
    } finally {
      process.env = originalEnv;
    }
  });

  it('requires a distinct Paper database', () => {
    const live = 'postgres://localhost/live';
    const paper = 'postgres://localhost/paper';
    expect(getEngineDatabaseUrl('live', live, paper)).toBe(live);
    expect(getEngineDatabaseUrl('paper', live, paper)).toBe(paper);
    expect(() => getEngineDatabaseUrl('paper', live)).toThrow('PAPER_DATABASE_URL');
    expect(() => getEngineDatabaseUrl('paper', live, 'postgres://other@localhost/%6cive'))
      .toThrow('different PostgreSQL database names');
  });

  describe('validateConfig', () => {
    it('throws error if config is missing', () => {
      expect(() => (service as any).validateConfig(null)).toThrow('Configuration is required');
    });

    it('throws error for invalid scan mode dependencies', () => {
      const config = new SessionConfig();
      config.scan_mode = 'active_window';
      config.scan_window_duration_sec = undefined;
      expect(() => (service as any).validateConfig(config)).toThrow('Window duration is required');
    });

    it('allows sl_lookback_period = 0 and throws error for negative SL lookback period', () => {
      const config = new SessionConfig();
      config.sl_type = 'lookback_low/high';
      config.sl_lookback_period = 0;
      expect(() => (service as any).validateConfig(config)).not.toThrow();

      config.sl_lookback_period = -1;
      expect(() => (service as any).validateConfig(config)).toThrow('Valid lookback period is required');
    });

    it('throws error for invalid TP sequence dependencies', () => {
      const config = new SessionConfig();
      config.tp_mode = 'exp_rr_seq';
      config.live_rr_sequence = [1, 2];
      config.exit_rr_sequence = [0];
      expect(() => (service as any).validateConfig(config)).toThrow('Exit RR sequence must match Live RR sequence length');
    });

    it('throws error for invalid EMA Dual Cross parameters', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['ema_dual_cross'];
      config.signal_params = { entry_ema_fast: 21, entry_ema_slow: 9 };
      expect(() => (service as any).validateConfig(config)).toThrow('EMA Dual: Fast period must be less than slow period');
    });

    it('validates EMA Dual Cross & Dual Close with various parameter key aliases', () => {
      const config1 = new SessionConfig();
      config1.enabled_signals = ['ema_dual_cross'];
      config1.signal_params = { ema_fast: 9, ema_slow: 21 };
      expect(() => (service as any).validateConfig(config1)).not.toThrow();

      const config2 = new SessionConfig();
      config2.exit_signals = ['ema_dual_close'];
      config2.signal_params = { exit_ema_fast: 9, exit_ema_slow: 21 };
      expect(() => (service as any).validateConfig(config2)).not.toThrow();
    });

    it('validates EMA Dual Cross when signal_params is empty by using default fast/slow fallbacks', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['ema_dual_cross'];
      config.signal_params = {};
      expect(() => (service as any).validateConfig(config)).not.toThrow();
    });

    it('validates suffixed EMA Dual Cross signal keys and parameter aliases', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['ema_dual_cross_2'];
      config.signal_params = { entry_ema_fast_2: 12, entry_ema_slow_2: 26 };
      expect(() => (service as any).validateConfig(config)).not.toThrow();

      const invalidConfig = new SessionConfig();
      invalidConfig.enabled_signals = ['ema_dual_cross_2'];
      invalidConfig.signal_params = { entry_ema_fast_2: 26, entry_ema_slow_2: 12 };
      expect(() => (service as any).validateConfig(invalidConfig)).toThrow('EMA Dual: Fast period must be less than slow period');
    });

    it('validates strategy variants inheriting base signal_params for EMA Dual Cross without throwing duplicate label errors', () => {
      const config = new SessionConfig();
      config.strategy_label = 'Base Dual Strategy';
      config.enabled_signals = ['momentum_pct'];
      config.signal_params = { entry_ema_fast: 9, entry_ema_slow: 21 };
      config.strategy_variants = [
        {
          strategy_label: 'PBC 0.4Tr LH',
          enabled_signals: ['ema_dual_cross'],
          signal_params: {},
        } as any,
      ];
      expect(() => (service as any).validateConfig(config)).not.toThrow();
    });

    it('throws error if duplicate strategy_label exists between base strategy and strategy_variants', () => {
      const config = new SessionConfig();
      config.strategy_label = 'PBC 0.4Tr LH';
      config.strategy_variants = [
        {
          strategy_label: 'PBC 0.4Tr LH',
          enabled_signals: ['momentum_pct'],
        } as any,
      ];
      expect(() => (service as any).validateConfig(config)).toThrow('Duplicate strategy_label "PBC 0.4Tr LH" detected between base strategy and strategy_variants');
    });

    it('throws error when exit EMA Dual Cross has invalid fast/slow relationship', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['momentum_pct'];
      config.exit_signals = ['ema_dual_cross'];
      config.signal_params = { exit_ema_fast: 21, exit_ema_slow: 9 };
      expect(() => (service as any).validateConfig(config)).toThrow('EMA Dual: Fast period must be less than slow period');
    });

    it('throws error when EMA Dual Cross fast or slow period is zero, negative, or invalid', () => {
      const config = new SessionConfig();
      config.enabled_signals = ['ema_dual_cross'];
      config.signal_params = { entry_ema_fast: 0, entry_ema_slow: 21 };
      expect(() => (service as any).validateConfig(config)).toThrow('EMA Dual requires both fast and slow periods (e.g., 9 and 21)');
    });

    it('throws error if risk per trade exceeds max total risk', () => {
      const config = new SessionConfig();
      config.risk_pct_per_trade = 5;
      config.max_total_risk_pct = 2;
      expect(() => (service as any).validateConfig(config)).toThrow('Risk per trade cannot exceed maximum total risk');
    });

    it('passes for a valid config', () => {
      const config = new SessionConfig();
      config.scan_mode = 'interval';
      config.sl_type = 'pct';
      config.tp_mode = 'fixed';
      config.risk_pct_per_trade = 1;
      config.max_total_risk_pct = 5;
      expect(() => (service as any).validateConfig(config)).not.toThrow();
    });

    it('throws error for invalid slippage_abort_threshold (FIX VERIFICATION)', () => {
      const config = new SessionConfig();
      config.slippage_abort_threshold = 0.5; // Max is 0.15
      expect(() => (service as any).validateConfig(config)).toThrow('Slippage abort threshold cannot exceed 15%');
    });

    it('throws error if dynamic records contain too many keys', () => {
      const config = new SessionConfig();
      config.exit_signal_delays = {};
      for (let i = 0; i < 51; i++) {
        config.exit_signal_delays[`sig_${i}`] = 10;
      }
      expect(() => (service as any).validateConfig(config)).toThrow('exit_signal_delays cannot exceed 50 entries');
    });

    it('allows >50 valid signal_params entries for multi-layer/variant presets and rejects >200 entries', () => {
      const configOk = new SessionConfig();
      configOk.signal_params = {};
      for (let i = 0; i < 65; i++) {
        configOk.signal_params[`param_${i}`] = i;
      }
      expect(() => (service as any).validateConfig(configOk)).not.toThrow();

      const configTooMany = new SessionConfig();
      configTooMany.signal_params = {};
      for (let i = 0; i < 201; i++) {
        configTooMany.signal_params[`param_${i}`] = i;
      }
      expect(() => (service as any).validateConfig(configTooMany)).toThrow('signal_params cannot exceed 200 entries');
    });

    it('throws error for invalid key names or HTML tags in records', () => {
      const config = new SessionConfig();
      config.exit_signal_delays = { 'invalid<tag>': 10 };
      expect(() => (service as any).validateConfig(config)).toThrow('Invalid key format in exit_signal_delays');

      const config2 = new SessionConfig();
      config2.signal_timeframes = { ['too_long_key_'.repeat(10)]: '1m' };
      expect(() => (service as any).validateConfig(config2)).toThrow('Invalid key format in signal_timeframes');
    });

    it('throws error for invalid types or values in exit_signal_delays', () => {
      const config = new SessionConfig();
      config.exit_signal_delays = { ema_cross: -10 };
      expect(() => (service as any).validateConfig(config)).toThrow('exit_signal_delays values must be numbers between 0 and 86400');

      const config2 = new SessionConfig();
      config2.exit_signal_delays = { ema_cross: '10' as any };
      expect(() => (service as any).validateConfig(config2)).toThrow('exit_signal_delays values must be numbers between 0 and 86400');
    });

    it('throws error for invalid exit_signal_actions values', () => {
      const config = new SessionConfig();
      config.exit_signal_actions = { ema_cross: 'invalid_action' as any };
      expect(() => (service as any).validateConfig(config)).toThrow("exit_signal_actions values must be 'close' or 'lock_sl'");
    });

    it('throws error for invalid signal_timeframes values', () => {
      const config = new SessionConfig();
      config.signal_timeframes = { ema_cross: '10m' }; // '10m' is not a valid Binance interval
      expect(() => (service as any).validateConfig(config)).toThrow('signal_timeframes values must be valid Binance kline intervals');
    });

    it('throws error for nested objects or arrays of non-primitives in signal_params', () => {
      const config = new SessionConfig();
      config.signal_params = { nested: { some: 'object' } };
      expect(() => (service as any).validateConfig(config)).toThrow('Nested objects in signal_params are not allowed for key "nested"');
    });

    it('throws error for HTML strings or too long strings in signal_params values', () => {
      const config = new SessionConfig();
      config.signal_params = { custom_string: '<script>alert(1)</script>' };
      expect(() => (service as any).validateConfig(config)).toThrow('Invalid value in signal_params for key "custom_string"');

      const config2 = new SessionConfig();
      config2.signal_params = { custom_string: 'a'.repeat(101) };
      expect(() => (service as any).validateConfig(config2)).toThrow('Invalid value in signal_params for key "custom_string"');
    });

    it('allows valid dynamic configurations', () => {
      const config = new SessionConfig();
      config.exit_signal_delays = { ema_cross: 30 };
      config.exit_signal_actions = { ema_cross: 'close' };
      config.signal_timeframes = { ema_cross: 'default' };
      config.scanner_weights = { momentum: 0.5, volatility: 0.3, trend: 0.2 };
      config.signal_params = { my_param: 'valid_string', my_num: 123, my_bool: true, arr: [1, 'ok'] };
      expect(() => (service as any).validateConfig(config)).not.toThrow();
    });
  });

  describe('startSession Security Enforcement', () => {
    it('throws ConfigValidationException if starting a live session without ENCRYPTION_KEY', async () => {
      const config = new SessionConfig();
      config.trading_mode = 'live';

      const originalEnv = process.env.ENCRYPTION_KEY;
      process.env.ENCRYPTION_KEY = ''; // Empty string simulates missing env

      try {
        await service.startSession(config, false);
        throw new Error('Should have thrown ConfigValidationException');
      } catch (e: any) {
        expect(e.message).toContain('ENCRYPTION_KEY must be set to start a session in live or testnet mode');
      } finally {
        process.env.ENCRYPTION_KEY = originalEnv;
      }
    });

    it('throws ConfigValidationException if starting a testnet session without ENCRYPTION_KEY', async () => {
      const config = new SessionConfig();
      config.trading_mode = 'testnet';

      const originalEnv = process.env.ENCRYPTION_KEY;
      process.env.ENCRYPTION_KEY = ''; // Empty string simulates missing env

      try {
        await service.startSession(config, false);
        throw new Error('Should have thrown ConfigValidationException');
      } catch (e: any) {
        expect(e.message).toContain('ENCRYPTION_KEY must be set to start a session in live or testnet mode');
      } finally {
        process.env.ENCRYPTION_KEY = originalEnv;
      }
    });

    it('allows starting a paper session without ENCRYPTION_KEY', async () => {
      const config = new SessionConfig();
      config.trading_mode = 'paper';

      mockRepository.save.mockResolvedValue({ id: 'paper-uuid', balance: 10000, running: true });
      mockRepository.findOne.mockResolvedValue({ paper_balance: 10000.0 });

      const originalEnv = process.env.ENCRYPTION_KEY;
      delete process.env.ENCRYPTION_KEY;

      try {
        await service.startSession(config, true);
        expect(mockTradingSessionService.start).toHaveBeenCalled();
      } finally {
        process.env.ENCRYPTION_KEY = originalEnv;
      }
    });
  });

  describe('getStatus', () => {
    it('filters out invalid active trades from database', async () => {
      const mockTradeRepository = {
        find: jest.fn().mockResolvedValue([
          { symbol: 'BTCUSDT', status: 'OPEN', entry_price: 50000, qty: 1 },
          { symbol: 'ETHUSDT', status: 'OPEN', entry_price: NaN, qty: 1 },
          { symbol: 'SOLUSDT', status: 'OPEN', entry_price: 100, qty: undefined },
        ]),
      } as any;
      
      const mockTradingSessionService = {
        getStatus: jest.fn().mockReturnValue({ running: false, activeTrades: [] }),
      } as any;
      
      const mockLogRepository = {
        find: jest.fn().mockResolvedValue([]),
      } as any;
      
      const service = new SessionService(
        mockRepository, // Session
        mockTradeRepository, // Trade
        mockLogRepository, // Log
        mockRepository, // Settings
        mockRepository, // BalanceHistory
        mockTradingSessionService,
        mockOrderManagerService,
        {} as any, // marketFeed
        { emit: jest.fn() } as any, // EventEmitter2
        mockAnalyticsService,
        { calculateRrOptimization: jest.fn() } as any,
        mockBinanceClientFactory,
        mockAuditLogService,
        { get: jest.fn().mockReturnValue('postgres://user:pass@localhost:5432/db') } as any // ConfigService
      );
      
      (service as any).currentSessionId = 'test-id';
      // Mock sessionRepository.findOne to return a valid session
      mockRepository.findOne.mockResolvedValue({ id: 'test-id', running: true });
      
      const result = await (service as any).getStatus();
      
      expect(result.activeTrades).toHaveLength(1);
      expect(result.activeTrades[0].symbol).toBe('BTCUSDT');
    });

    it('returns engineMode-scoped lastSession summary when no session is running', async () => {
      const originalEnv = process.env;
      process.env = { ...originalEnv, TRADING_ENGINE_MODE: 'paper' };
      try {
        const sessionRepo = {
          findOne: jest.fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({
              id: 'paper-last-1',
              running: false,
              paperMode: true,
              tradingMode: 'paper',
              strategyLabel: 'Mom 2% 5m 2R',
              startTime: new Date('2026-11-26T10:00:00Z'),
              endTime: new Date('2026-11-26T12:00:00Z'),
              config: { strategy_label: 'Mom 2% 5m 2R', paper_mode: true, trading_mode: 'paper' },
            }),
        } as any;
        const settingsRepo = {
          findOne: jest.fn().mockResolvedValue({ paper_balance: 10250, live_balance: 5000, testnet_balance: 1000 }),
        } as any;

        const scopedService = new SessionService(
          sessionRepo,
          mockTradeRepository,
          mockLogRepository,
          settingsRepo,
          mockRepository,
          mockTradingSessionService,
          mockOrderManagerService,
          {} as any,
          { emit: jest.fn() } as any,
          mockAnalyticsService,
          { calculateRrOptimization: jest.fn() } as any,
          mockBinanceClientFactory,
          mockAuditLogService,
          { get: jest.fn().mockReturnValue('postgres://user:pass@localhost:5432/db') } as any
        );

        const result = await scopedService.getStatus();
        expect(sessionRepo.findOne).toHaveBeenNthCalledWith(2, {
          where: { tradingMode: 'paper' },
          order: { startTime: 'DESC' },
        });
        expect(result.running).toBe(false);
        expect(result.balance).toBe(10250);
        expect(result.tradingMode).toBe('paper');
        expect(result.lastSession).toEqual(
          expect.objectContaining({
            id: 'paper-last-1',
            strategyLabel: 'Mom 2% 5m 2R',
            paperMode: true,
            tradingMode: 'paper',
            status: 'stopped',
          }),
        );
      } finally {
        process.env = originalEnv;
      }
    });
  });

  describe('startSession PnL continuity', () => {
    it('correctly recovers starting balance from totalPnl on restart if missing in config', async () => {
      const existingSession = {
        id: 'test-uuid',
        balance: 11000,
        totalPnl: 1000,
        paperMode: true,
        config: {},
        running: false
      };
      mockRepository.findOne.mockResolvedValue(existingSession);
      mockRepository.save.mockResolvedValue({ ...existingSession, id: 'test-uuid', running: true });

      await service.startSession(new SessionConfig(), true, 'test-uuid');

      const restartCall = mockTradingSessionService.start.mock.calls[0];
      expect(restartCall[0].paper_starting_balance).toBe(10000);
    });

    it('initializes starting balance in config for new sessions', async () => {
      mockRepository.save.mockResolvedValue({ id: 'new-uuid', balance: 10000, running: true });
      mockRepository.findOne.mockResolvedValue({ paper_balance: 10000.0 }); // Settings mock

      const config = new SessionConfig();
      config.paper_starting_balance = undefined;

      await service.startSession(config, true);

      const startCall = mockTradingSessionService.start.mock.calls[mockTradingSessionService.start.mock.calls.length - 1];
      expect(startCall[0].paper_starting_balance).toBe(10000);
    });

    it('retains the paused and paused_strategies config settings on resume', async () => {
      const config = new SessionConfig();
      config.paused = true;
      config.paused_strategies = ['Base Strategy', 'Variant Strategy'];

      const existingSession = {
        id: 'test-resume-pause',
        balance: 10000,
        totalPnl: 0,
        paperMode: true,
        config,
        running: false
      };
      mockRepository.findOne.mockResolvedValue(existingSession);
      mockRepository.save.mockResolvedValue({ ...existingSession, running: true });

      await service.startSession(config, true, 'test-resume-pause');

      const restartCall = mockTradingSessionService.start.mock.calls[mockTradingSessionService.start.mock.calls.length - 1];
      expect(restartCall[0].paused).toBe(true);
      expect(restartCall[0].paused_strategies).toContain('Base Strategy');
      expect(restartCall[0].paused_strategies).toContain('Variant Strategy');
    });

    it('normalizes legacy null/empty map fields on resume without failing validation', async () => {
      const existingSession = {
        id: 'test-legacy-resume',
        balance: 10000,
        totalPnl: 0,
        paperMode: true,
        tradingMode: 'paper',
        config: {
          signal_timeframes: { rsi: '', ema: null, macd: '5m' },
          exit_signal_delays: { ema_cross: null },
        },
        running: false,
      };
      mockRepository.findOne.mockResolvedValue(existingSession);
      mockRepository.save.mockResolvedValue({ ...existingSession, running: true });

      const strippedClientConfig = new SessionConfig();
      await service.startSession(strippedClientConfig, true, 'test-legacy-resume');

      const restartCall = mockTradingSessionService.start.mock.calls[mockTradingSessionService.start.mock.calls.length - 1];
      expect(restartCall[0].signal_timeframes).toEqual({ macd: '5m' });
      expect(restartCall[0].exit_signal_delays).toEqual({});
    });

    it('rolls back sessionRunning and DB running flag if engine startup throws', async () => {
      const existingSession = {
        id: 'test-rollback',
        balance: 10000,
        totalPnl: 0,
        paperMode: true,
        tradingMode: 'paper',
        config: { scan_interval: '5m', strategy_label: 'Rollback Test' },
        running: false,
      };
      mockRepository.findOne.mockResolvedValue(existingSession);
      mockRepository.save.mockResolvedValue({ ...existingSession, running: true });
      mockRepository.update = jest.fn().mockResolvedValue({ affected: 1 });
      (mockTradingSessionService as any).rollbackStartup = jest.fn().mockResolvedValue(undefined);
      mockTradingSessionService.start.mockRejectedValueOnce(new Error('Simulated UDS failure'));

      await expect(service.startSession(new SessionConfig(), true, 'test-rollback')).rejects.toThrow('Simulated UDS failure');

      expect((service as any).sessionRunning).toBe(false);
      expect((service as any).currentSessionId).toBeNull();
      expect(mockRepository.update).toHaveBeenCalledWith('test-rollback', { running: false });
      expect((mockTradingSessionService as any).rollbackStartup).toHaveBeenCalledTimes(1);

      // Next attempt must NOT fail with ConflictException("Session already running")
      mockTradingSessionService.start.mockResolvedValueOnce({ status: 'started' });
      await expect(service.startSession(new SessionConfig(), true, 'test-rollback')).resolves.toEqual({
        strategyId: 'test-rollback',
        status: 'started',
      });
    });
  });

  describe('saveTradeAtomic', () => {
    let mockQueryRunner: any;

    beforeEach(() => {
      mockQueryRunner = {
        connect: jest.fn().mockResolvedValue(undefined),
        startTransaction: jest.fn().mockResolvedValue(undefined),
        commitTransaction: jest.fn().mockResolvedValue(undefined),
        rollbackTransaction: jest.fn().mockResolvedValue(undefined),
        release: jest.fn().mockResolvedValue(undefined),
        manager: {
          save: jest.fn(),
          increment: jest.fn(),
          update: jest.fn(),
          findOne: jest.fn(),
          createQueryBuilder: jest.fn(),
        },
      };
      mockRepository.manager = {
        connection: {
          createQueryRunner: jest.fn().mockReturnValue(mockQueryRunner),
        },
      };
    });

    it('should rollback transaction and throw error if trade save fails', async () => {
      const trade = { symbol: 'BTCUSDT', status: 'CLOSED', entry_price: 50000, qty: 1, pnl: 100 } as any;
      mockQueryRunner.manager.findOne.mockResolvedValue({ id: 'session-123', paperMode: true });
      mockQueryRunner.manager.save.mockRejectedValue(new Error('DB SAVE FAILED'));
      (service as any).currentSessionId = 'session-123';

      await expect(service.saveTradeAtomic(trade, 10100)).rejects.toThrow('DB SAVE FAILED');

      expect(mockQueryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(mockQueryRunner.commitTransaction).not.toHaveBeenCalled();
      expect(mockQueryRunner.manager.increment).not.toHaveBeenCalled();
    });

    it('should commit transaction if all steps succeed', async () => {
      const trade = { symbol: 'BTCUSDT', status: 'CLOSED', entry_price: 50000, qty: 1, pnl: 100 } as any;
      (service as any).currentSessionId = 'session-123';

      const mockQueryBuilder = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ sum: '100' }),
      };
      mockQueryRunner.manager.createQueryBuilder = jest.fn().mockReturnValue(mockQueryBuilder);
      mockQueryRunner.manager.findOne.mockResolvedValue({ id: 'session-123', paperMode: true });

      await service.saveTradeAtomic(trade, 10100);

      expect(mockQueryRunner.commitTransaction).toHaveBeenCalled();
      expect(mockQueryRunner.manager.update).toHaveBeenCalledWith(SessionEntity, 'session-123', {
        balance: 10100,
        totalPnl: 100
      });
    });

    it('should be idempotent and not double count PnL if called twice', async () => {
      const trade = { symbol: 'BTCUSDT', status: 'CLOSED', entry_price: 50000, qty: 1, pnl: 100 } as any;
      (service as any).currentSessionId = 'session-123';

      const mockQueryBuilder = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ sum: '100' }),
      };
      mockQueryRunner.manager.createQueryBuilder = jest.fn().mockReturnValue(mockQueryBuilder);
      mockQueryRunner.manager.findOne.mockResolvedValue({ id: 'session-123', paperMode: true });

      // Call twice
      await service.saveTradeAtomic(trade, 10100);
      await service.saveTradeAtomic(trade, 10100);

      // totalPnl should still be 100 because it's recomputed from the database SUM
      expect(mockQueryRunner.manager.update).toHaveBeenCalledWith(SessionEntity, 'session-123', {
        balance: 10100,
        totalPnl: 100
      });
    });

    it('should persist exit_signal_type and exit_signal_reason', async () => {
      const trade = {
        symbol: 'BTCUSDT',
        status: 'CLOSED_SIGNAL',
        entry_price: 50000,
        qty: 1,
        pnl: 100,
        exit_signal_type: 'EMA_CROSS',
        exit_signal_reason: 'Fast EMA crossed below slow EMA'
      } as any;
      (service as any).currentSessionId = 'session-123';

      mockTradeRepository.create.mockImplementation((d: any) => d);

      const mockQueryBuilder = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ sum: '100' }),
      };
      mockQueryRunner.manager.createQueryBuilder = jest.fn().mockReturnValue(mockQueryBuilder);
      mockQueryRunner.manager.findOne.mockResolvedValue({ id: 'session-123', paperMode: true });

      await service.saveTradeAtomic(trade, 10100);

      expect(mockQueryRunner.manager.save).toHaveBeenCalledWith(TradeEntity, expect.objectContaining({
        exit_signal_type: 'EMA_CROSS',
        exit_signal_reason: 'Fast EMA crossed below slow EMA'
      }));
    });

    it('should persist new debugging fields (signal confidence, prices, status)', async () => {
      const trade = {
        symbol: 'BTCUSDT',
        status: 'OPEN',
        entry_price: 50000,
        qty: 1,
        entry_signal_type: 'breakout',
        entry_signal_confidence: 0.85,
        mark_price: 50100,
        last_price: 50050,
        exit_signals_status: { 'EMA_CROSS': { fired: false, active: true } },
        last_close_attempt_ts: 1624250300000,
        _sig_json: '{"EMA_CROSS":{"fired":false,"active":true}}'
      } as any;
      (service as any).currentSessionId = 'session-123';

      mockTradeRepository.create.mockImplementation((d: any) => d);

      const mockQueryBuilder = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ sum: '0' }),
      };
      mockQueryRunner.manager.createQueryBuilder = jest.fn().mockReturnValue(mockQueryBuilder);
      mockQueryRunner.manager.findOne.mockResolvedValue({ id: 'session-123', paperMode: true });

      await service.saveTradeAtomic(trade, 10000);

      expect(mockTradeRepository.save).toHaveBeenCalledWith(expect.objectContaining({
        entry_signal_type: 'breakout',
        entry_signal_confidence: 0.85,
        mark_price: 50100,
        last_price: 50050,
        exit_signals_status: { 'EMA_CROSS': { fired: false, active: true } },
        last_close_attempt_ts: 1624250300000,
      }));
      const savedArg = mockTradeRepository.save.mock.calls[0][0];
      expect(savedArg._sig_json).toBeUndefined();
    });
  });

  describe('logMessage rate limiting', () => {
    beforeEach(() => {
      mockLogRepository.insert.mockClear();
      mockLogRepository.count.mockClear();
      mockLogRepository.delete.mockClear();
      mockLogRepository.find.mockClear();
      (service as any).logRateLimits.clear();
      (service as any).recentLogs.clear();
      (service as any).sessionLogCounts.clear();
      (service as any).logWriteQueue = [];
      (service as any).isFlushingLogs = false;
      if ((service as any).logFlushTimer) {
        clearTimeout((service as any).logFlushTimer);
        (service as any).logFlushTimer = null;
      }
    });

    it('should rate limit logs per minute', async () => {
      (service as any).currentSessionId = 'session-123';
      (service as any).logWriteQueue = [];
      const insertSpy = mockLogRepository.insert;

      // Send 60 logs
      for (let i = 0; i < 60; i++) {
        await (service as any).logMessage(`log ${i}`);
      }

      // Await flush
      await (service as any).flushLogQueue();

      // Check total inserted in all calls to insert
      let totalInserted = 0;
      for (const call of insertSpy.mock.calls) {
        totalInserted += call[0].length;
      }
      expect(totalInserted).toBe(60);

      insertSpy.mockClear();

      // Send 61st log - should be rate limited
      await (service as any).logMessage('log 61');
      await (service as any).flushLogQueue();

      let newInserted = 0;
      for (const call of insertSpy.mock.calls) {
        newInserted += call[0].length;
      }
      expect(newInserted).toBe(0);
    });

    it('should use in-memory counter for 2000 log cap', async () => {
      (service as any).currentSessionId = 'session-cap';
      (service as any).logWriteQueue = [];

      // Mock initial count
      mockLogRepository.count.mockResolvedValue(1999);

      // 1st log - should pass and increment to 2000
      await (service as any).logMessage('log 1');
      await (service as any).flushLogQueue();

      expect(mockLogRepository.insert).toHaveBeenCalled();
      expect(mockLogRepository.count).toHaveBeenCalledTimes(1);

      // 2nd log (info) - should be blocked by cap
      jest.clearAllMocks();
      await (service as any).logMessage('log 2', 'info');
      await (service as any).flushLogQueue();
      expect(mockLogRepository.insert).not.toHaveBeenCalled();
      // Should NOT call count() again since it's cached in memory
      expect(mockLogRepository.count).not.toHaveBeenCalled();

      // 3rd log (error) - should pass and trigger pruning because logCount >= 2000
      jest.clearAllMocks();
      mockLogRepository.find.mockResolvedValue([{ id: 'old-log-1' }]);

      await (service as any).logMessage('log 3', 'error');
      await (service as any).flushLogQueue();

      expect(mockLogRepository.insert).toHaveBeenCalled();
      expect(mockLogRepository.delete).toHaveBeenCalledWith(['old-log-1']);
      expect(mockLogRepository.count).not.toHaveBeenCalled();
    });
  });

  describe('updateSession merging and protection', () => {
    let mockQueryRunner: any;

    beforeEach(() => {
      mockQueryRunner = {
        connect: jest.fn().mockResolvedValue(undefined),
        startTransaction: jest.fn().mockResolvedValue(undefined),
        commitTransaction: jest.fn().mockResolvedValue(undefined),
        rollbackTransaction: jest.fn().mockResolvedValue(undefined),
        release: jest.fn().mockResolvedValue(undefined),
        manager: {
          update: jest.fn(),
          findOne: jest.fn(),
        },
      };
      mockRepository.manager = {
        connection: {
          createQueryRunner: jest.fn().mockReturnValue(mockQueryRunner),
        },
      };
    });

    it('should perform a shallow merge and preserve trading mode', async () => {
      const sessionId = 'session-id';
      const existingSession = {
        id: sessionId,
        tradingMode: 'live',
        paperMode: false,
        config: {
          strategy_label: 'Original',
          max_trades_24h: 50,
          trading_mode: 'live',
          paper_mode: false
        }
      };

      mockQueryRunner.manager.findOne.mockResolvedValue(existingSession);

      const partialConfig = { max_trades_24h: 100, trading_mode: 'paper' } as any;
      await (service as any).updateSession(sessionId, partialConfig);

      expect(mockQueryRunner.manager.update).toHaveBeenCalledWith(SessionEntity, sessionId, {
        config: expect.objectContaining({
          strategy_label: 'Original',
          max_trades_24h: 100,
          trading_mode: 'live',
          paper_mode: false
        })
      });
    });

    it('should block modification of starting balances while session is running', async () => {
      const sessionId = 'active-session-id';
      const existingSession = {
        id: sessionId,
        tradingMode: 'paper',
        paperMode: true,
        config: {
          trading_mode: 'paper',
          paper_mode: true,
          paper_starting_balance: 10000
        }
      };

      mockQueryRunner.manager.findOne.mockResolvedValue(existingSession);
      (service as any).sessionRunning = true;
      (service as any).currentSessionId = sessionId;

      const partialConfig = { paper_starting_balance: 20000 } as any;
      await expect(service.updateSession(sessionId, partialConfig)).rejects.toThrow('Cannot modify paper_starting_balance while session is running');
    });

    it('should allow hot-reloading strategy parameters on active running session with trading_mode in partialConfig', async () => {
      const sessionId = 'active-running-id';
      const existingSession = {
        id: sessionId,
        tradingMode: 'live',
        paperMode: false,
        config: {
          strategy_label: 'Live Strategy',
          trading_mode: 'live',
          paper_mode: false,
          max_trades_24h: 50,
          risk_pct_per_trade: 1
        }
      };

      mockQueryRunner.manager.findOne.mockResolvedValue(existingSession);
      (service as any).sessionRunning = true;
      (service as any).currentSessionId = sessionId;

      const partialConfig = {
        max_trades_24h: 100,
        risk_pct_per_trade: 2,
        trading_mode: 'paper' // Preset or form contains trading_mode: 'paper'
      } as any;

      const result = await service.updateSession(sessionId, partialConfig);

      expect(result.status).toBe('updated');
      expect(result.config.max_trades_24h).toBe(100);
      expect(result.config.risk_pct_per_trade).toBe(2);
      // Strictly preserves active session running mode 'live'
      expect(result.config.trading_mode).toBe('live');
      expect(result.config.paper_mode).toBe(false);
    });

    it.each(['live', 'testnet', 'paper'])('locks the persisted active %s base even with zero positions, when paused, and on a non-owning instance', async (mode) => {
      const sessionId = 'locked-base';
      const existingSession = {
        id: sessionId, running: true, strategyLabel: 'Stable Base',
        tradingMode: mode, paperMode: mode === 'paper',
        config: { strategy_label: 'Stable Base', trading_mode: mode, paper_mode: mode === 'paper', paused: true },
      };
      mockQueryRunner.manager.findOne.mockResolvedValue(existingSession);
      for (const options of [undefined, { patch: true }, { patch: true, targetStrategyLabel: 'Stable Base' }]) {
        await expect(service.updateSession(sessionId, { strategy_label: 'Replacement' }, undefined, undefined, options))
          .rejects.toThrow('Base strategy is locked while the session is active');
      }
      await expect(service.updateSession(sessionId, { strategy_label: '' })).rejects.toThrow('Base strategy is locked');
      expect(mockQueryRunner.manager.update).not.toHaveBeenCalled();
      expect(mockTradingSessionService.updateConfig).not.toHaveBeenCalled();
      expect(mockQueryRunner.rollbackTransaction).toHaveBeenCalled();
    });

    it('allows edits and appending variants while preserving base identity and execution mode', async () => {
      const sessionId = 'active-append';
      const existing = {
        id: sessionId, running: true, strategyLabel: 'Stable Base', tradingMode: 'live', paperMode: false,
        config: { strategy_label: 'Stable Base', trading_mode: 'live', paper_mode: false,
          risk_pct_per_trade: 1, strategy_variants: [{ strategy_label: 'First' }] },
      };
      mockQueryRunner.manager.findOne.mockResolvedValue(existing);
      (service as any).sessionRunning = true;
      (service as any).currentSessionId = sessionId;
      const result = await service.updateSession(sessionId, {
        strategy_label: 'Stable Base', risk_pct_per_trade: 2,
        strategy_variants: [{ strategy_label: 'First', risk_pct_per_trade: 0.5 }, { strategy_label: 'New' }],
      } as any);
      expect(result.config).toMatchObject({ strategy_label: 'Stable Base', trading_mode: 'live', paper_mode: false, risk_pct_per_trade: 2 });
      expect(result.config.strategy_variants.map(v => v.strategy_label)).toEqual(['First', 'New']);
      expect(mockTradingSessionService.updateConfig).toHaveBeenCalledWith(expect.objectContaining({ strategy_label: 'Stable Base' }));
      expect(mockTradeRepository.update).not.toHaveBeenCalled();
    });

    it('blocks removing a running variant and a paused variant with an open trade', async () => {
      const sessionId = 'active-variant-removal';
      const current = { id: sessionId, running: true, tradingMode: 'paper', paperMode: true,
        config: { strategy_label: 'Stable Base', strategy_variants: [{ strategy_label: 'First' }] } };
      mockQueryRunner.manager.findOne.mockResolvedValue(current);
      await expect(service.updateSession(sessionId, { strategy_variants: [] })).rejects.toThrow('Pause it before removing');
      mockQueryRunner.manager.findOne.mockResolvedValue({ ...current,
        config: { ...current.config, paused_strategies: ['First'] } });
      mockQueryRunner.manager.count = jest.fn().mockResolvedValue(1);
      await expect(service.updateSession(sessionId, { strategy_variants: [] })).rejects.toThrow('has open trades');
      expect(mockQueryRunner.manager.update).not.toHaveBeenCalled();
      mockQueryRunner.manager.count.mockResolvedValue(0);
      const result = await service.updateSession(sessionId, { strategy_variants: [] });
      expect(result.config.strategy_variants).toEqual([]);
    });

    it('allows changing the base of a stopped session and prevents deleting persisted running sessions', async () => {
      const sessionId = 'stopped-base';
      mockQueryRunner.manager.findOne.mockResolvedValue({ id: sessionId, running: false, tradingMode: 'paper', paperMode: true,
        config: { strategy_label: 'Original' } });
      const result = await service.updateSession(sessionId, { strategy_label: 'New Base' });
      expect(result.config.strategy_label).toBe('New Base');
      mockRepository.findOne.mockResolvedValue({ id: 'active-persisted', running: true });
      await expect(service.deleteSession('active-persisted')).rejects.toThrow('Cannot delete an active trading session');
    });

    it('should reject updates with extraneous, un-decorated keys inside config', async () => {
      const sessionId = 'session-id';
      const existingSession = {
        id: sessionId,
        tradingMode: 'live',
        paperMode: false,
        config: {
          strategy_label: 'Original',
          max_trades_24h: 50,
          trading_mode: 'live',
          paper_mode: false
        }
      };

      mockQueryRunner.manager.findOne.mockResolvedValue(existingSession);

      const partialConfig = {
        max_trades_24h: 100,
        malicious_extraneous_key: 'hacked_payload_or_sql_injection'
      } as any;

      await expect(service.updateSession(sessionId, partialConfig)).rejects.toThrow();
    });

    it('should deep-merge nested maps and preserve variants when patch option is true', async () => {
      const sessionId = 'patch-session-id';
      const existingSession = {
        id: sessionId,
        tradingMode: 'paper',
        paperMode: true,
        config: {
          strategy_label: 'Top 0.1% 1h 2.7sl',
          trading_mode: 'paper',
          paper_mode: true,
          sl_distance_pct: 2.7,
          signal_params: {
            ema_fast_period: 9,
            ema_slow_period: 21,
            rsi_period: 14,
          },
          scanner_weights: {
            momentum: 0.5,
            volatility: 0.3,
            trend: 0.2,
          },
          strategy_variants: [
            { strategy_label: 'Variant Alpha', sl_distance_pct: 1.5, risk_pct_per_trade: 1.0 },
          ],
        },
      };

      mockQueryRunner.manager.findOne.mockResolvedValue(existingSession);

      const result = await service.updateSession(
        sessionId,
        {
          sl_distance_pct: 3.1,
          signal_params: { ema_fast_period: 12, rsi_period: null },
          scanner_weights: { momentum: 0.6 },
        } as any,
        '127.0.0.1',
        undefined,
        { patch: true },
      );

      expect(result.status).toBe('updated');
      expect(result.config.sl_distance_pct).toBe(3.1);
      expect(result.config.signal_params).toEqual({
        ema_fast_period: 12,
        ema_slow_period: 21,
      });
      expect(result.config.scanner_weights).toEqual({
        momentum: 0.6,
        volatility: 0.3,
        trend: 0.2,
      });
      expect(result.config.strategy_variants).toHaveLength(1);
      expect(result.config.trading_mode).toBe('paper');
      expect(result.config.paper_mode).toBe(true);
    });

    it('should patch only the targeted variant when targetStrategyLabel is supplied', async () => {
      const sessionId = 'patch-variant-id';
      const existingSession = {
        id: sessionId,
        tradingMode: 'paper',
        paperMode: true,
        config: {
          strategy_label: 'Base Strategy',
          trading_mode: 'paper',
          paper_mode: true,
          sl_distance_pct: 2.7,
          strategy_variants: [
            { strategy_label: 'Variant Alpha', sl_distance_pct: 1.5, risk_pct_per_trade: 1.0 },
          ],
        },
      };

      mockQueryRunner.manager.findOne.mockResolvedValue(existingSession);

      const result = await service.updateSession(
        sessionId,
        { sl_distance_pct: 2.2 } as any,
        '127.0.0.1',
        undefined,
        { patch: true, targetStrategyLabel: 'Variant Alpha' },
      );

      expect(result.status).toBe('updated');
      expect(result.config.sl_distance_pct).toBe(2.7);
      expect(result.config.strategy_variants[0].sl_distance_pct).toBe(2.2);
      expect(result.config.strategy_variants[0].risk_pct_per_trade).toBe(1.0);
    });
  });

  describe('updateTradeConfig Validation', () => {
    const mockTrade = {
      id: 'trade-id-123',
      symbol: 'BTCUSDT',
      status: 'OPEN',
      current_sl: 50000,
      sessionId: 'session-id-123',
      strategy_config: {
        strategy_label: 'Original Label',
        max_trades_24h: 10,
      },
    } as any;

    const mockSession = {
      id: 'session-id-123',
      tradingMode: 'paper',
      paperMode: true,
      config: {
        strategy_label: 'Original Label',
        max_trades_24h: 10,
      },
    };

    beforeEach(() => {
      mockTradeRepository.findOne.mockResolvedValue(mockTrade);
      mockRepository.findOne.mockResolvedValue(mockSession);
    });

    it('should successfully update strategy_config with valid overrides', async () => {
      const dto = {
        strategy_config: {
          strategy_label: 'New Valid Label',
          max_trades_24h: 20,
        },
      };

      const result = await service.updateTradeConfig('trade-id-123', dto);
      expect(result.status).toBe('updated');
      expect(result.trade.strategy_config).toEqual(expect.objectContaining({
        strategy_label: 'New Valid Label',
        max_trades_24h: 20,
      }));
    });

    it('should reject updates if strategy_config contains extraneous/un-decorated keys', async () => {
      const dto = {
        strategy_config: {
          strategy_label: 'New Label',
          malicious_key: 'malicious_content',
        },
      };

      await expect(service.updateTradeConfig('trade-id-123', dto as any)).rejects.toThrow();
    });

    it('should reject updates if strategy_config contains invalid parameter formats/constraints', async () => {
      const dto = {
        strategy_config: {
          strategy_label: '<script>alert("xss")</script>', // XSS payload rejected by regex
        },
      };

      await expect(service.updateTradeConfig('trade-id-123', dto as any)).rejects.toThrow();
    });

    it('should reject updates if sequences exceed 10 elements', async () => {
      const dto = {
        live_rr_sequence: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      };
      await expect(service.updateTradeConfig('trade-id-123', dto)).rejects.toThrow();
    });

    it('should reject updates if sequences have mismatching lengths', async () => {
      const dto = {
        live_rr_sequence: [1, 2],
        exit_rr_sequence: [1],
      };
      await expect(service.updateTradeConfig('trade-id-123', dto)).rejects.toThrow();
    });

    it('should safely ignore prototype pollution keys in deepMerge during updateTradeConfig', async () => {
      const dto = {
        strategy_config: JSON.parse('{"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}}, "max_trades_24h": 15}')
      };

      const result = await service.updateTradeConfig('trade-id-123', dto);
      expect(result.status).toBe('updated');
      expect((({} as any)).polluted).toBeUndefined();
      expect(result.trade.strategy_config.max_trades_24h).toBe(15);
    });
  });

  describe('deepMerge Helper Security', () => {
    it('prevents prototype pollution when merging malicious objects', () => {
      const target = { existingKey: 'value' };
      const source = JSON.parse('{"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}}, "prototype": {"polluted": true}, "safeKey": "safeValue"}');

      const merged = (service as any).deepMerge(target, source);

      expect((({} as any)).polluted).toBeUndefined();
      expect(merged.safeKey).toBe('safeValue');
      expect(merged.existingKey).toBe('value');
      expect(merged.__proto__).toBe(Object.prototype);
    });
  });

  describe('Manual Position Reconciliation & Adoption', () => {
    it('getUntrackedPositions should return untracked positions with suggested strategy labels', async () => {
      // Set up in-service states
      (service as any).sessionRunning = true;
      (service as any).currentSessionId = 'session-123';

      mockRepository.findOne.mockResolvedValue({
        id: 'session-123',
        tradingMode: 'live',
        paperMode: false,
        config: new SessionConfig()
      });

      // Mock discoverPositionStrategy to simulate finding a historical strategy match
      (service as any).discoverPositionStrategy = jest.fn().mockResolvedValue({
        startedByUs: true,
        strategyLabel: 'Macd 1hr'
      });

      mockTradingSessionService.fetchAllPositions = jest.fn().mockResolvedValue([
        { symbol: 'BTCUSDT', positionAmt: '1.5', entryPrice: '50000', markPrice: '50100' }
      ]);
      mockTradingSessionService.getActiveTradesRaw = jest.fn().mockReturnValue([]);

      mockOrderManagerService.fetchAllOpenOrders = jest.fn().mockResolvedValue([]);

      const res = await service.getUntrackedPositions();
      expect(res.positions).toHaveLength(1);
      expect(res.positions[0].symbol).toBe('BTCUSDT');
      expect(res.positions[0].notional).toBe(75000);
      expect(res.positions[0].startedByUs).toBe(true);
      expect(res.positions[0].suggestedStrategyLabel).toBe('Macd 1hr');
    });

    it('adoptPositionManually should successfully adopt untracked positions with selected strategy config override', async () => {
      (service as any).sessionRunning = true;
      (service as any).currentSessionId = 'session-123';

      const mockConfig = new SessionConfig();
      mockConfig.strategy_label = 'Momentum Strategy';
      mockConfig.strategy_variants = [
        { strategy_label: 'Macd 1hr', enabled: true, scan_interval: '1h' } as any
      ];

      mockRepository.findOne.mockResolvedValue({
        id: 'session-123',
        tradingMode: 'live',
        paperMode: false,
        config: mockConfig
      });

      mockTradingSessionService.getActiveTradesRaw = jest.fn().mockReturnValue([]);
      mockOrderManagerService.fetchPosition = jest.fn().mockResolvedValue({
        symbol: 'BTCUSDT',
        positionAmt: '1.5',
        entryPrice: '50000',
        markPrice: '50100'
      });
      mockOrderManagerService.fetchOpenOrders = jest.fn().mockResolvedValue([]);
      mockOrderManagerService.placeStopLoss = jest.fn().mockImplementation((trade: any, slPrice: number) => ({
        orderId: 'sl-order-123',
        price: slPrice
      }));

      // Mock save to return a TradeEntity
      mockTradeRepository.create.mockImplementation((dto: any) => dto);
      mockTradeRepository.save.mockResolvedValue({});

      mockTradingSessionService.addTrade = jest.fn();
      mockTradingSessionService.seedActiveTrades = jest.fn();

      const res = await service.adoptPositionManually('BTCUSDT', 'Macd 1hr');
      expect(res.status).toBe('adopted');
      expect(res.trade.symbol).toBe('BTCUSDT');
      expect(res.trade.strategy_label).toBe('Macd 1hr');
      expect(res.trade.strategy_config.scan_interval).toBe('1h'); // Successfully rehydrated target variant config!
    });

    it('adoptPositionManually should successfully adopt untracked positions with manual initial and current SL price overrides', async () => {
      (service as any).sessionRunning = true;
      (service as any).currentSessionId = 'session-123';

      const mockConfig = new SessionConfig();
      mockConfig.strategy_label = 'Momentum Strategy';

      mockRepository.findOne.mockResolvedValue({
        id: 'session-123',
        tradingMode: 'live',
        paperMode: false,
        config: mockConfig
      });

      mockTradingSessionService.getActiveTradesRaw = jest.fn().mockReturnValue([]);
      mockOrderManagerService.fetchPosition = jest.fn().mockResolvedValue({
        symbol: 'BTCUSDT',
        positionAmt: '1.5',
        entryPrice: '50000',
        markPrice: '50100'
      });
      mockOrderManagerService.fetchOpenOrders = jest.fn().mockResolvedValue([]);
      mockOrderManagerService.placeStopLoss = jest.fn().mockImplementation((trade: any, slPrice: number) => ({
        orderId: 'sl-order-123',
        price: slPrice
      }));

      // Mock save to return a TradeEntity
      mockTradeRepository.create.mockImplementation((dto: any) => dto);
      mockTradeRepository.save.mockResolvedValue({});

      mockTradingSessionService.addTrade = jest.fn();
      mockTradingSessionService.seedActiveTrades = jest.fn();

      const manualInitialSl = 48500;
      const manualCurrentSl = 49500;

      const res = await service.adoptPositionManually('BTCUSDT', 'Momentum Strategy', manualInitialSl, manualCurrentSl);
      expect(res.status).toBe('adopted');
      expect(res.trade.symbol).toBe('BTCUSDT');
      expect(res.trade.initial_sl).toBe(manualInitialSl); // Manual initial SL is respected!
      expect(res.trade.current_sl).toBe(manualCurrentSl); // Manual current SL is respected!
    });

    it('adoptPositionManually should pass a fully initialized tempTrade with id and binance_order_id to placeStopLoss', async () => {
      (service as any).sessionRunning = true;
      (service as any).currentSessionId = 'session-123';

      const mockConfig = new SessionConfig();
      mockConfig.strategy_label = 'Momentum Strategy';

      mockRepository.findOne.mockResolvedValue({
        id: 'session-123',
        tradingMode: 'live',
        paperMode: false,
        config: mockConfig
      });

      mockTradingSessionService.getActiveTradesRaw = jest.fn().mockReturnValue([]);
      mockOrderManagerService.fetchPosition = jest.fn().mockResolvedValue({
        symbol: 'XMRUSDT',
        positionAmt: '-0.052',
        entryPrice: '517.41',
        markPrice: '515.00'
      });
      mockOrderManagerService.fetchOpenOrders = jest.fn().mockResolvedValue([]);

      let capturedTempTrade: any = null;
      mockOrderManagerService.placeStopLoss = jest.fn().mockImplementation((trade: any, slPrice: number) => {
        capturedTempTrade = trade;
        return {
          orderId: 'sl-order-999',
          price: slPrice
        };
      });

      mockTradeRepository.create.mockImplementation((dto: any) => dto);
      mockTradeRepository.save.mockResolvedValue({});

      mockTradingSessionService.addTrade = jest.fn();
      mockTradingSessionService.seedActiveTrades = jest.fn();

      const res = await service.adoptPositionManually('XMRUSDT', 'Momentum Strategy');
      expect(res.status).toBe('adopted');
      expect(capturedTempTrade).not.toBeNull();
      expect(capturedTempTrade.id).toBeDefined();
      expect(typeof capturedTempTrade.id).toBe('string');
      expect(capturedTempTrade.binance_order_id).toContain('RECON-');
      expect(capturedTempTrade.is_reconciliation).toBe(true);
    });

    it('cleanupOldData should prune balance history records using a 3-day retention cutoff', async () => {
      const mockExecute = jest.fn().mockResolvedValue({ affected: 15 });
      const mockAndWhere = jest.fn().mockReturnValue({ execute: mockExecute });
      const mockWhere = jest.fn().mockReturnValue({ execute: mockExecute, andWhere: mockAndWhere });
      const mockDelete = jest.fn().mockReturnValue({ where: mockWhere });
      const mockQueryBuilder = { delete: mockDelete, from: jest.fn().mockReturnThis(), where: mockWhere };

      const mockBalanceHistoryRepo = {
        createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder)
      };
      (service as any).balanceHistoryRepository = mockBalanceHistoryRepo;
      (service as any).tradeRepository = { createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder) };
      (service as any).logRepository = { createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder) };
      (service as any).sessionRepository = {
        find: jest.fn().mockResolvedValue([]),
        manager: { createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder) }
      };

      await (service as any).cleanupOldData();

      expect(mockDelete).toHaveBeenCalled();
      expect(mockWhere).toHaveBeenCalledWith('timestamp < :cutoff', expect.objectContaining({
        cutoff: expect.any(Date)
      }));
      const callArgs = mockWhere.mock.calls.find(call => call[0] === 'timestamp < :cutoff');
      if (callArgs) {
        const cutoffDate: Date = callArgs[1].cutoff;
        const diffMs = Date.now() - cutoffDate.getTime();
        const expectedMs = 3 * 24 * 60 * 60 * 1000;
        expect(Math.abs(diffMs - expectedMs)).toBeLessThan(5000); // within 5s
      }
    });

    it('getHistory returns exact closedCounts per horizon, excludes entry_signal_snapshot by default, and uses 1000-row keyset cursor pagination', async () => {
      const listQb = {
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          { id: 't-1', symbol: 'BTCUSDT', status: 'CLOSED_TP', pnl: 50, exit_ts: new Date('2026-07-15T10:00:00Z'), session: { id: 's1', tradingMode: 'paper', paperMode: true } }
        ]),
      };
      const countQb = {
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        setParameters: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({
          total: '6420',
          d7: '140',
          d14: '280',
          d30: '610',
          m6: '3900',
          y1: '6420',
        }),
      };

      (service as any).tradeRepository = {
        createQueryBuilder: jest.fn()
          .mockReturnValueOnce(listQb)
          .mockReturnValueOnce(countQb),
      };

      const res = await service.getHistory('all', 80000);
      expect(listQb.take).toHaveBeenCalledWith(1001);
      expect(listQb.select.mock.calls[0][0]).not.toContain('trade.entry_signal_snapshot');
      expect(res.totalCount).toBe(6420);
      expect(res.hasMore).toBe(false);
      expect(res.nextCursor).toBeNull();
      expect(res.closedCounts).toEqual({
        total: 6420,
        '7D': 140,
        '14D': 280,
        '4W': 610,
        '30D': 610,
        '6M': 3900,
        '1Y': 6420,
      });
      expect(res.trades).toHaveLength(1);
      expect(res.trades[0].trading_mode).toBe('paper');
    });

    it('clearBan resets BinanceRequestQueue cooldown and emits binance.api_limit_cleared without throwing', () => {
      const futureTs = Date.now() + 60000;
      BinanceRequestQueue.setCooldownUntil(futureTs);
      expect(BinanceRequestQueue.isCurrentlyBanned()).toBe(true);

      expect(() => service.clearBan()).not.toThrow();
      expect(BinanceRequestQueue.isCurrentlyBanned()).toBe(false);
      expect((service as any).eventEmitter.emit).toHaveBeenCalledWith('binance.api_limit_cleared');
    });

    it('hasMatchingOrProtectiveOrder recognizes Binance Algo SL orders (algoId, clientAlgoId prefix) and directional protective stops', () => {
      const trade = {
        id: '12345678-abcd-efgh-ijkl-1234567890ab',
        symbol: 'PAXGUSDT',
        direction: 'LONG' as const,
        binance_order_id: 'entry-111',
        binance_stop_order_id: '300000987654321',
      };

      // Matches via Algo orderId (algoId)
      expect(
        (service as any).hasMatchingOrProtectiveOrder(trade, [
          { symbol: 'PAXGUSDT', algoId: '300000987654321', algoType: 'CONDITIONAL' },
        ]),
      ).toBe(true);

      // Matches via timestamped clientAlgoId (sl-<id8>-<suffix>)
      expect(
        (service as any).hasMatchingOrProtectiveOrder(
          { ...trade, binance_stop_order_id: 'old-or-cleared' },
          [{ symbol: 'PAXGUSDT', algoId: '999', clientAlgoId: 'sl-12345678-m9x123' }],
        ),
      ).toBe(true);

      // Matches untracked exchange closePosition/reduceOnly STOP/CONDITIONAL on closing side
      expect(
        (service as any).hasMatchingOrProtectiveOrder(
          { ...trade, binance_stop_order_id: undefined },
          [{ symbol: 'PAXGUSDT', algoId: '777', type: 'STOP_MARKET', side: 'SELL', closePosition: true }],
        ),
      ).toBe(true);

      // Does NOT treat wrong-direction or non-protective orders as valid SL protection
      expect(
        (service as any).hasMatchingOrProtectiveOrder(
          { ...trade, binance_stop_order_id: undefined },
          [{ symbol: 'PAXGUSDT', orderId: '555', type: 'STOP_MARKET', side: 'BUY', closePosition: true }],
        ),
      ).toBe(false);
      expect((service as any).hasMatchingOrProtectiveOrder(trade, [])).toBe(false);
    });
  });
});
