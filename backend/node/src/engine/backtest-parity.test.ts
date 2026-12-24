import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveBacktestStepInterval,
  buildAlignedBacktestTimeline,
  parseExitDelayToMs,
  evaluateBacktestExitSignals,
  computeBacktestActiveRisk,
  computeEffectiveMaxOpenTrades,
  applyKnifeAutoRatchet,
  isTimestampInTradingWindows,
  isEntryBlockedByFrequencyCaps,
  computeAntiWhipsawCooldownMs,
  passesAfterOpportunityTiming,
  passesFeeDragGate,
  evaluateBacktestMtfGuards,
  ParityPositionState,
} from './backtest-parity.util';
import { Candle } from './kline_store.service';
import { SessionConfig } from '../models/SessionConfig';

const TF_MS: Record<string, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};
const parseIntervalToMs = (tf: string): number => TF_MS[tf] ?? 300_000;

function makeCandle(time: number, close: number, spread = 0.5): Candle {
  return {
    time,
    open: close - spread * 0.2,
    high: close + spread,
    low: close - spread,
    close,
    volume: 1000,
    isFinal: true,
  };
}

function makeTrendCandles(
  count: number,
  startTs: number,
  stepMs: number,
  startPrice: number,
  deltaPerBar: number,
): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const close = Math.max(1, startPrice + deltaPerBar * i);
    const open = i === 0 ? close - deltaPerBar * 0.5 : out[i - 1].close;
    out.push({
      time: startTs + i * stepMs,
      open,
      high: Math.max(open, close) + Math.abs(deltaPerBar) * 0.4 + 0.1,
      low: Math.min(open, close) - Math.abs(deltaPerBar) * 0.4 - 0.1,
      close,
      volume: 1000 + i * 10,
      isFinal: true,
    });
  }
  return out;
}

function makeBasePos(overrides: Partial<ParityPositionState> = {}): ParityPositionState {
  return {
    symbol: 'BTCUSDT',
    direction: 'LONG',
    entry_price: 100,
    entry_ts: 1_700_000_000_000,
    qty: 10,
    initial_sl: 98,
    current_sl: 98,
    initial_risk_usdt: 20,
    active_risk_usdt: 20,
    peak_rr: 0,
    is_knife: false,
    ...overrides,
  };
}

describe('Backtest Engine Live-Strategy Parity Helpers', () => {
  test('resolveBacktestStepInterval selects fastest active timeframe across signals and keeps scanInterval when slowest', () => {
    const cfgWithFastSubTf = {
      scan_interval: '1h',
      enabled_signals: ['ema_dual', 'rsi'],
      exit_signals: ['psar'],
      signal_timeframes: { ema_dual: '5m', rsi: '15m', psar: '1h' },
    } as unknown as SessionConfig;

    assert.equal(
      resolveBacktestStepInterval([cfgWithFastSubTf], '1h', parseIntervalToMs),
      '5m',
    );

    const cfgOnlyHigherTfs = {
      scan_interval: '1h',
      enabled_signals: ['ema_dual'],
      signal_timeframes: { ema_dual: '4h' },
    } as unknown as SessionConfig;

    assert.equal(
      resolveBacktestStepInterval([cfgOnlyHigherTfs], '1h', parseIntervalToMs),
      '1h',
    );

    const cfgWithTriggerExit = {
      scan_interval: '15m',
      enabled_signals: ['ema_dual'],
      trigger_candle_exit_enabled: true,
      trigger_candle_exit_timeframe: '3m',
    } as unknown as SessionConfig;

    assert.equal(
      resolveBacktestStepInterval([cfgWithTriggerExit], '15m', parseIntervalToMs),
      '3m',
    );
  });

  test('buildAlignedBacktestTimeline aligns symbols with offset start times by exact UTC timestamp', () => {
    const t0 = 1_700_000_000_000;
    const step = 300_000;
    const btc = [0, 1, 2, 3, 4].map((i) => makeCandle(t0 + i * step, 100 + i));
    const eth = [2, 3, 4, 5].map((i) => makeCandle(t0 + i * step, 50 + i));

    const map = new Map<string, Candle[]>([
      ['BTCUSDT', btc],
      ['ETHUSDT', eth],
    ]);
    const warmups = new Map<string, number>([
      ['BTCUSDT', 1],
      ['ETHUSDT', 1],
    ]);

    const { timestamps, symbolIndexByTs } = buildAlignedBacktestTimeline(map, warmups);

    assert.deepEqual(timestamps, [
      t0 + 1 * step,
      t0 + 2 * step,
      t0 + 3 * step,
      t0 + 4 * step,
      t0 + 5 * step,
    ]);
    assert.equal(symbolIndexByTs.get('BTCUSDT')?.get(t0 + 3 * step), 3);
    assert.equal(symbolIndexByTs.get('ETHUSDT')?.get(t0 + 3 * step), 1);
    assert.equal(symbolIndexByTs.get('ETHUSDT')?.get(t0 + 1 * step), undefined);
    assert.equal(symbolIndexByTs.get('BTCUSDT')?.get(t0 + 5 * step), undefined);
  });

  test('parseExitDelayToMs supports numeric seconds and candle notation ("2c")', () => {
    assert.equal(parseExitDelayToMs(120, 300_000), 120_000);
    assert.equal(parseExitDelayToMs('2c', 300_000), 600_000);
    assert.equal(parseExitDelayToMs('1.5c', 60_000), 90_000);
    assert.equal(parseExitDelayToMs(0, 300_000), 0);
  });

  test('evaluateBacktestExitSignals enforces delays, override_ratchet, and lock_sl vs close actions', () => {
    const pos = makeBasePos({ entry_price: 100, current_sl: 98, entry_ts: 1_000_000 });
    const baseCfg = {
      scan_interval: '5m',
      exit_signals: ['ema_dual'],
      exit_signal_logic: 'any',
      exit_signal_delays: { ema_dual: '2c' }, // 600_000ms
      exit_signal_actions: { ema_dual: 'close' },
      exit_signals_override_ratchet: false,
    } as unknown as SessionConfig;

    const exitCheck = {
      allFired: true,
      firedSignals: ['ema_dual'],
      details: {
        ema_dual: { fired: true, threshold: 102, threshold_is_price: true, value: 101.5 },
      },
    };

    // Before delay expires (only 300s elapsed < 600s) -> blocked
    const early = evaluateBacktestExitSignals(pos, 103, 1_300_000, baseCfg, exitCheck, '5m', parseIntervalToMs);
    assert.equal(early.action, 'none');

    // With exit_signals_override_ratchet = true and price in profit past threshold -> overrides delay
    const overrideCfg = { ...baseCfg, exit_signals_override_ratchet: true } as SessionConfig;
    const overridden = evaluateBacktestExitSignals(pos, 103, 1_300_000, overrideCfg, exitCheck, '5m', parseIntervalToMs);
    assert.equal(overridden.action, 'close');
    assert.deepEqual(overridden.firedSignals, ['ema_dual']);

    // After delay expires with action = 'lock_sl' -> returns lock_sl with tightened SL instead of closing
    const lockSlCfg = {
      ...baseCfg,
      exit_signal_actions: { ema_dual: 'lock_sl' },
    } as unknown as SessionConfig;
    const locked = evaluateBacktestExitSignals(pos, 103, 1_700_000, lockSlCfg, exitCheck, '5m', parseIntervalToMs);
    assert.equal(locked.action, 'lock_sl');
    assert.equal(locked.proposedSl, 102);

    // 'all' logic requires every configured exit signal to pass its delay
    const allCfg = {
      scan_interval: '5m',
      exit_signals: ['ema_dual', 'rsi'],
      exit_signal_logic: 'all',
      exit_signal_delays: { ema_dual: 0, rsi: 0 },
    } as unknown as SessionConfig;
    const partialCheck = {
      allFired: false,
      firedSignals: ['ema_dual'],
      details: {
        ema_dual: { fired: true },
        rsi: { fired: false },
      },
    };
    assert.equal(
      evaluateBacktestExitSignals(pos, 101, 1_700_000, allCfg, partialCheck, '5m', parseIntervalToMs).action,
      'none',
    );
  });

  test('computeBacktestActiveRisk and computeEffectiveMaxOpenTrades release risk on BE/Est PnL and unlock slots', () => {
    const posRisky = makeBasePos({ entry_price: 100, current_sl: 98, qty: 10, initial_risk_usdt: 20 });
    const baseCfg = {
      max_open_trades: 3,
      auto_adjust_max_trades_enabled: true,
      auto_adjust_max_trades_min: 1,
      auto_adjust_max_trades_max: 6,
      auto_adjust_max_trades_step: 1,
    } as unknown as SessionConfig;

    assert.equal(computeBacktestActiveRisk(posRisky, baseCfg), 20);

    // Breakeven SL releases active risk to 0
    const posBe = makeBasePos({ entry_price: 100, current_sl: 100, qty: 10, initial_risk_usdt: 20 });
    assert.equal(computeBacktestActiveRisk(posBe, baseCfg), 0);

    // Est. P&L BE release in USDT mode via exit signal threshold
    const estUsdtCfg = {
      ...baseCfg,
      release_risk_on_est_pnl_be: true,
      release_risk_est_pnl_mode: 'usdt',
      release_risk_est_pnl_min_usdt: 5,
    } as unknown as SessionConfig;
    assert.equal(
      computeBacktestActiveRisk(posRisky, estUsdtCfg, {
        ema_dual: { threshold_is_price: true, threshold: 100.6 }, // +$6 est PnL >= $5
      }),
      0,
    );

    // Est. P&L BE release in R:R mode
    const estRrCfg = {
      ...baseCfg,
      release_risk_on_est_pnl_be: true,
      release_risk_est_pnl_mode: 'rr',
      release_risk_est_pnl_min_rr: 0.5,
    } as unknown as SessionConfig;
    assert.equal(
      computeBacktestActiveRisk(posRisky, estRrCfg, {
        ema_dual: { threshold_is_price: true, threshold: 101.0 }, // +$10 / $20 = 0.5R
      }),
      0,
    );

    // Auto-adjust max trades expands base 3 + 2 risk-free = 5 (clamped to max 6)
    const active = [
      makeBasePos({ symbol: 'A', active_risk_usdt: 0 }),
      makeBasePos({ symbol: 'B', active_risk_usdt: 0 }),
      makeBasePos({ symbol: 'C', active_risk_usdt: 20 }),
    ];
    assert.equal(computeEffectiveMaxOpenTrades(active, baseCfg), 5);
  });

  test('applyKnifeAutoRatchet moves SL to BE at 0.5R and +0.5R at 1.0R for knife positions only', () => {
    const cfg = { knife_auto_ratchet_be_rr: 0.5, knife_auto_ratchet_lock_rr: 1.0 } as unknown as SessionConfig;

    const normalPos = makeBasePos({ is_knife: false, peak_rr: 1.5, current_sl: 98 });
    applyKnifeAutoRatchet(normalPos, cfg);
    assert.equal(normalPos.current_sl, 98);

    const knifePos = makeBasePos({ is_knife: true, entry_price: 100, initial_sl: 98, current_sl: 98, peak_rr: 0.6 });
    applyKnifeAutoRatchet(knifePos, cfg);
    assert.equal(knifePos.current_sl, 100);

    knifePos.peak_rr = 1.1;
    applyKnifeAutoRatchet(knifePos, cfg);
    assert.equal(knifePos.current_sl, 101); // entry + 0.5 * (100 - 98)
  });

  test('isTimestampInTradingWindows handles intraday and overnight UTC windows', () => {
    const windows = [{ start: '08:00', end: '12:00' }, { start: '22:00', end: '02:00' }];
    assert.equal(isTimestampInTradingWindows(Date.UTC(2026, 0, 1, 9, 30), windows), true);
    assert.equal(isTimestampInTradingWindows(Date.UTC(2026, 0, 1, 15, 0), windows), false);
    assert.equal(isTimestampInTradingWindows(Date.UTC(2026, 0, 1, 23, 15), windows), true);
    assert.equal(isTimestampInTradingWindows(Date.UTC(2026, 0, 2, 1, 45), windows), true);
    assert.equal(isTimestampInTradingWindows(Date.UTC(2026, 0, 2, 3, 0), windows), false);
  });

  test('isEntryBlockedByFrequencyCaps enforces max_trades_per_period and max_trades_24h', () => {
    const now = 1_700_000_000_000;
    const cfg = { max_trades_per_period: 2, trades_period_min: 60, max_trades_24h: 3 } as unknown as SessionConfig;

    // 2 entries within last 60m -> blocked by period cap
    assert.equal(isEntryBlockedByFrequencyCaps([now - 40 * 60_000, now - 10 * 60_000], now, cfg), true);
    // 1 entry in last 60m, 2 older within 24h -> 3 total in 24h -> blocked by 24h cap
    assert.equal(
      isEntryBlockedByFrequencyCaps([now - 5 * 3_600_000, now - 3 * 3_600_000, now - 10 * 60_000], now, cfg),
      true,
    );
    // 1 entry in last 60m, 1 older within 24h, 1 >24h old -> allowed
    assert.equal(
      isEntryBlockedByFrequencyCaps([now - 26 * 3_600_000, now - 3 * 3_600_000, now - 10 * 60_000], now, cfg),
      false,
    );
  });

  test('computeAntiWhipsawCooldownMs supports multi-TF overrides and anti_whipsaw_sl_only', () => {
    const cfg = {
      anti_whipsaw_candle_delay: 1,
      anti_whipsaw_sl_only: true,
      anti_whipsaw_timeframes: ['15m', '1h'],
      anti_whipsaw_tf_delay_min: { '15m': 20, '1h': 90 },
      min_trade_interval_min: 5,
    } as unknown as SessionConfig;

    // On STOP_LOSS -> takes max(5m, 20m, 90m, 5m) = 90m
    assert.equal(
      computeAntiWhipsawCooldownMs({ time: 0, reason: 'STOP_LOSS' }, cfg, 300_000, parseIntervalToMs),
      90 * 60_000,
    );
    // On EXIT_SIGNAL with sl_only=true -> skips anti-whipsaw, still respects min_trade_interval_min (5m)
    assert.equal(
      computeAntiWhipsawCooldownMs({ time: 0, reason: 'EXIT_SIGNAL: rsi' }, cfg, 300_000, parseIntervalToMs),
      5 * 60_000,
    );
  });

  test('passesAfterOpportunityTiming and passesFeeDragGate mirror live guards', () => {
    const cfg = {
      enabled_signals: ['engulfing'],
      engulfing_timing: 'after_opportunity',
      scan_pct_threshold: 2.0,
      max_fee_drag_pct: 5,
    } as unknown as SessionConfig;

    const candlesStrongUp = [
      makeCandle(1, 100),
      makeCandle(2, 103), // +3% >= 2%
      makeCandle(3, 104),
    ];
    const candlesWeakUp = [
      makeCandle(1, 100),
      makeCandle(2, 100.5), // +0.5% < 2%
      makeCandle(3, 101),
    ];

    assert.equal(passesAfterOpportunityTiming(candlesStrongUp, 'LONG', cfg), true);
    assert.equal(passesAfterOpportunityTiming(candlesWeakUp, 'LONG', cfg), false);

    // Fee drag: 0.08% fee on $1000 notional = $0.80.
    // Tight 1% SL ($10 risk) -> 8% fee drag > 5% -> rejected.
    assert.equal(passesFeeDragGate(100, 99, 10, cfg), false);
    // 2% SL ($20 risk) -> 4% fee drag <= 5% -> allowed.
    assert.equal(passesFeeDragGate(100, 98, 10, cfg), true);
  });

  test('evaluateBacktestMtfGuards blocks counter-trend sync mismatch and high correlation overlap', () => {
    const startTs = 1_700_000_000_000;
    const bull15m = makeTrendCandles(40, startTs, 900_000, 100, 1.5);
    const bull1h = makeTrendCandles(40, startTs, 3_600_000, 100, 2.0);
    const bull4h = makeTrendCandles(40, startTs, 14_400_000, 100, 3.0);

    const btcMap = new Map<string, Candle[]>([
      ['15m', bull15m],
      ['1h', bull1h],
      ['4h', bull4h],
    ]);
    // ETH perfectly correlated with BTC (scaled by 0.5)
    const ethMap = new Map<string, Candle[]>([
      ['15m', bull15m.map((c) => ({ ...c, open: c.open * 0.5, high: c.high * 0.5, low: c.low * 0.5, close: c.close * 0.5 }))],
      ['1h', bull1h.map((c) => ({ ...c, open: c.open * 0.5, high: c.high * 0.5, low: c.low * 0.5, close: c.close * 0.5 }))],
      ['4h', bull4h.map((c) => ({ ...c, open: c.open * 0.5, high: c.high * 0.5, low: c.low * 0.5, close: c.close * 0.5 }))],
    ]);

    const allMaps = new Map<string, Map<string, Candle[]>>([
      ['BTCUSDT', btcMap],
      ['ETHUSDT', ethMap],
    ]);

    const syncCfg = {
      mtf_sync_entry_guard_enabled: true,
      mtf_sync_entry_mode: 'partial_or_full',
      mtf_corr_risk_guard_enabled: false,
    } as unknown as SessionConfig;

    // Bullish MTF trend rejects SHORT and allows LONG
    const shortRes = evaluateBacktestMtfGuards(
      'BTCUSDT',
      'SHORT',
      bull15m[bull15m.length - 1].close,
      syncCfg,
      btcMap,
      allMaps,
      new Map(),
    );
    assert.equal(shortRes.allowed, false);
    assert.equal(shortRes.reason, 'mtf_sync_guard');

    const longRes = evaluateBacktestMtfGuards(
      'BTCUSDT',
      'LONG',
      bull15m[bull15m.length - 1].close,
      syncCfg,
      btcMap,
      allMaps,
      new Map(),
    );
    assert.equal(longRes.allowed, true);

    // High correlation overlap blocks ETHUSDT when BTCUSDT is open
    const corrCfg = {
      mtf_sync_entry_guard_enabled: false,
      mtf_corr_risk_guard_enabled: true,
      mtf_corr_max_overlap: 0.75,
    } as unknown as SessionConfig;
    const active = new Map<string, ParityPositionState>([
      ['BTCUSDT', makeBasePos({ symbol: 'BTCUSDT' })],
    ]);
    const corrRes = evaluateBacktestMtfGuards(
      'ETHUSDT',
      'LONG',
      ethMap.get('15m')![39].close,
      corrCfg,
      ethMap,
      allMaps,
      active,
    );
    assert.equal(corrRes.allowed, false);
    assert.equal(corrRes.reason, 'mtf_corr_guard');
  });
});
