import { SignalEngineService } from './signalEngine';
import { KlineStoreService } from './kline_store.service';
import { ConfigService } from '@nestjs/config';

describe('SignalEngineService - EMA Warmup', () => {
  let signalEngine: SignalEngineService;

  beforeEach(() => {
    // Mock KlineStoreService since we don't need its real functionality for getRequiredWarmup
    const mockKlineStore = {} as any;
    signalEngine = new SignalEngineService(mockKlineStore);
  });

  it('should take the max period for ema_close when entry is larger', () => {
    const config = {
      enabled_signals: ['ema_close'],
      exit_signals: ['ema_close'],
      signal_params: {
        entry_ema_period: 50,
        exit_ema_period: 10,
        ema_period: 12
      }
    };
    // 50 * 2 = 100
    expect(signalEngine.getRequiredWarmup(config as any)).toBe(100);
  });

  it('should take the max period for ema_close when exit is larger', () => {
    const config = {
      enabled_signals: ['ema_close'],
      exit_signals: ['ema_close'],
      signal_params: {
        entry_ema_period: 10,
        exit_ema_period: 60,
        ema_period: 12
      }
    };
    // 60 * 2 = 120
    expect(signalEngine.getRequiredWarmup(config as any)).toBe(120);
  });

  it('should take the max period for ema_dual_cross', () => {
    const config = {
      enabled_signals: ['ema_dual_cross'],
      exit_signals: ['ema_dual_cross'],
      signal_params: {
        entry_ema_fast: 9,
        entry_ema_slow: 21,
        exit_ema_fast: 20,
        exit_ema_slow: 50
      }
    };
    // Max of (9, 21, 20, 50) is 50. 50 * 2 = 100
    expect(signalEngine.getRequiredWarmup(config as any)).toBe(100);
  });

  it('should handle missing exit params gracefully by falling back to entry params or defaults', () => {
    const config = {
      enabled_signals: ['ema_dual_close'],
      exit_signals: ['ema_dual_close'],
      signal_params: {
        entry_ema_fast: 15,
        entry_ema_slow: 35
      }
    };
    // Max of (15, 35) is 35. 35 * 2 = 70.
    // Exit params should fall back to 9/21. Max of (15, 35, 9, 21) is 35.
    expect(signalEngine.getRequiredWarmup(config as any)).toBe(70);
  });

  it('should NOT inflate entry warmup with exit_ema_slow (e.g. 3/9 EMA entry on 1d with exit_ema_slow=99)', () => {
    const config = {
      scan_interval: '1h',
      enabled_signals: ['ema_dual_cross'],
      exit_signals: ['ema_dual_cross'],
      signal_timeframes: { ema_dual_cross: '1d' },
      signal_params: {
        entry_ema_fast: 3,
        entry_ema_slow: 9,
        exit_ema_fast: 25,
        exit_ema_slow: 99,
      },
    };

    // Entry evaluates 3/9 EMA -> 9 * 2 = 18 candles, NOT 99 * 2 = 198
    expect(signalEngine.getRequiredWarmupForSignal(config as any, 'ema_dual_cross', 'entry')).toBe(18);
    expect(signalEngine.getRequiredWarmupForInterval(config as any, '1d', 'entry')).toBe(18);
    // Exit evaluates 25/99 EMA -> 99 * 2 = 198 candles
    expect(signalEngine.getRequiredWarmupForSignal(config as any, 'ema_dual_cross', 'exit')).toBe(198);
    expect(signalEngine.getRequiredWarmupForInterval(config as any, '1d', 'exit')).toBe(198);
  });

  it('should ignore stale exit_ema_slow in getRequiredWarmup when ema_dual_cross is entry-only', () => {
    const config = {
      enabled_signals: ['ema_dual_cross'],
      exit_signals: [],
      signal_params: {
        entry_ema_fast: 3,
        entry_ema_slow: 9,
        exit_ema_slow: 99,
      },
    };

    expect(signalEngine.getRequiredWarmup(config as any)).toBe(18);
  });

  it('should isolate single-EMA entry and exit warmup in getRequiredWarmupForSignal', () => {
    const config = {
      enabled_signals: ['ema_close'],
      exit_signals: ['ema_close'],
      signal_params: {
        entry_ema_period: 10,
        exit_ema_period: 99,
      },
    };

    expect(signalEngine.getRequiredWarmupForSignal(config as any, 'ema_close', 'entry')).toBe(20);
    expect(signalEngine.getRequiredWarmupForSignal(config as any, 'ema_close', 'exit')).toBe(198);
  });

  it('should NOT fall back from unset entry_ema_slow/entry_ema_fast to exit_ema_slow/exit_ema_fast', () => {
    const config = {
      scan_interval: '1h',
      enabled_signals: ['ema_dual_cross'],
      exit_signals: ['ema_dual_cross'],
      signal_timeframes: { ema_dual_cross: '1d' },
      signal_params: {
        exit_ema_fast: 25,
        exit_ema_slow: 99,
      },
    };

    expect(signalEngine.getRequiredWarmupForSignal(config as any, 'ema_dual_cross', 'entry')).toBe(42);
    expect(signalEngine.getRequiredWarmupForInterval(config as any, '1d', 'entry')).toBe(42);
    expect(signalEngine.getRequiredWarmupForSignal(config as any, 'ema_dual_cross', 'exit')).toBe(198);
    expect(signalEngine.getRequiredWarmupForInterval(config as any, '1d', 'exit')).toBe(198);
  });
});
