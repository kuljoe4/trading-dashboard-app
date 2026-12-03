import { SignalEngineService } from './signalEngine';
import { Candle, KlineStoreService } from './kline_store.service';
import { SessionConfig } from '../models/SessionConfig';
import {
  countMacdPullbacksSince,
  findLatestEmaDualCross,
  normalizeMacdPullbackMode,
} from './macd_pullback_limit';

function makeCandles(closes: number[], startTime = 1_700_000_000_000, stepMs = 300_000): Candle[] {
  return closes.map((close, idx) => ({
    time: startTime + idx * stepMs,
    open: idx > 0 ? closes[idx - 1] : close,
    high: close * 1.002,
    low: close * 0.998,
    close,
    volume: 1000,
    isClosed: true,
  }));
}

describe('MACD Pullback / Trough Limit After EMA Dual', () => {
  describe('Pure helpers (findLatestEmaDualCross & countMacdPullbacksSince)', () => {
    it('normalizes pullback counting modes with fallback', () => {
      expect(normalizeMacdPullbackMode('zero_trough')).toBe('zero_trough');
      expect(normalizeMacdPullbackMode('slope_pullback')).toBe('slope_pullback');
      expect(normalizeMacdPullbackMode('unknown', 'slope_pullback')).toBe('slope_pullback');
    });

    it('detects latest LONG and SHORT EMA Dual crossovers (live and closed-only)', () => {
      // Downtrend then sharp uptrend so EMA(3) crosses above EMA(6)
      const closes = [100, 99, 98, 97, 96, 95, 94, 93, 96, 101, 105, 108];
      const candles = makeCandles(closes, 1_000_000, 60_000);

      const longAnchor = findLatestEmaDualCross(candles, 3, 6, 'LONG', false);
      expect(longAnchor.aligned).toBe(true);
      expect(longAnchor.crossFound).toBe(true);
      expect(longAnchor.crossIndex).toBeGreaterThanOrEqual(8);
      expect(longAnchor.crossTime).toBe(candles[longAnchor.crossIndex].time);

      const shortAnchor = findLatestEmaDualCross(candles, 3, 6, 'SHORT', false);
      expect(shortAnchor.aligned).toBe(false);

      const closedAnchor = findLatestEmaDualCross(candles, 3, 6, 'LONG', true);
      expect(closedAnchor.aligned).toBe(true);
      expect(closedAnchor.crossIndex).toBe(longAnchor.crossIndex);
    });

    it('counts zero-line troughs accurately for LONG and ignores pre-cross lagged negative bars', () => {
      const candles = makeCandles(new Array(15).fill(100), 0, 60_000);
      // Anchor at bar 4 (time = 240_000):
      // Pre-anchor bars 0..3 had a trough that must NOT be counted.
      // At anchor bar 4..5, histogram is still red (lagged MACD catching up to EMA cross) -> NOT a pullback yet.
      // Bar 6..7 green -> favorable seen.
      // Bar 8..9 red -> Trough #1.
      // Bar 10..11 green.
      // Bar 12..13 red -> Trough #2.
      // Bar 14 green (entry bar).
      const histogram = [
        0.5, -0.5, -0.3, 0.2, // bars 0..3 (before anchor)
        -0.4, -0.2,           // bars 4..5 (lagged red right at anchor; hist[3]=+0.2 so wait: test both!)
        0.3, 0.6,             // bars 6..7
        -0.2, -0.5,           // bars 8..9 (Trough #1)
        0.4, 0.7,             // bars 10..11
        -0.1, -0.4,           // bars 12..13 (Trough #2)
        0.5,                  // bar 14
      ];

      // Make bar 3 negative so bar 4..5 is truly a pre-existing red tail, not a fresh dip from green
      histogram[3] = -0.6;
      expect(countMacdPullbacksSince(candles, histogram, 0, candles[4].time, 'LONG', 'zero_trough')).toBe(2);

      // Stopping at bar 10 (right after Trough #1) yields 1
      expect(countMacdPullbacksSince(candles, histogram, 0, candles[4].time, 'LONG', 'zero_trough', 10)).toBe(1);

      // Stopping at bar 7 (initial impulse, before any trough) yields 0
      expect(countMacdPullbacksSince(candles, histogram, 0, candles[4].time, 'LONG', 'zero_trough', 7)).toBe(0);
    });

    it('counts zero-line green peaks accurately for SHORT', () => {
      const candles = makeCandles(new Array(12).fill(100), 0, 60_000);
      const histogram = [
        0.4, 0.2,           // bars 0..1 (before anchor)
        -0.3, -0.6,         // bars 2..3 (anchor at bar 2, favorable red)
        0.2, 0.5,           // bars 4..5 (Peak #1)
        -0.4, -0.7,         // bars 6..7 (red)
        0.1, 0.3,           // bars 8..9 (Peak #2)
        -0.5, -0.8,         // bars 10..11 (red)
      ];
      expect(countMacdPullbacksSince(candles, histogram, 0, candles[2].time, 'SHORT', 'zero_trough', 6)).toBe(1);
      expect(countMacdPullbacksSince(candles, histogram, 0, candles[2].time, 'SHORT', 'zero_trough', 11)).toBe(2);
    });

    it('counts histogram slope pullbacks even when histogram stays above zero (LONG) or below zero (SHORT)', () => {
      const candles = makeCandles(new Array(12).fill(100), 0, 60_000);
      // All positive (green) after anchor at bar 2, but has 2 distinct contraction waves
      const longHist = [
        0.1, 0.2,           // bars 0..1
        0.3, 0.6, 0.9,      // bars 2..4 expanding
        0.7, 0.5,           // bars 5..6 Pullback #1 (still green!)
        0.8, 1.0,           // bars 7..8 expanding
        0.8, 0.6,           // bars 9..10 Pullback #2 (still green!)
        0.9,                // bar 11 expanding (entry)
      ];
      expect(countMacdPullbacksSince(candles, longHist, 0, candles[2].time, 'LONG', 'zero_trough')).toBe(0);
      expect(countMacdPullbacksSince(candles, longHist, 0, candles[2].time, 'LONG', 'slope_pullback', 7)).toBe(1);
      expect(countMacdPullbacksSince(candles, longHist, 0, candles[2].time, 'LONG', 'slope_pullback', 11)).toBe(2);

      // All negative (red) for SHORT with 2 upward contraction waves
      const shortHist = [
        -0.1, -0.2,
        -0.3, -0.6, -0.9,   // expanding negative
        -0.7, -0.5,         // Pullback #1
        -0.8, -1.0,         // expanding negative
        -0.8, -0.6,         // Pullback #2
        -0.9,               // expanding negative
      ];
      expect(countMacdPullbacksSince(candles, shortHist, 0, candles[2].time, 'SHORT', 'zero_trough')).toBe(0);
      expect(countMacdPullbacksSince(candles, shortHist, 0, candles[2].time, 'SHORT', 'slope_pullback', 7)).toBe(1);
      expect(countMacdPullbacksSince(candles, shortHist, 0, candles[2].time, 'SHORT', 'slope_pullback', 11)).toBe(2);
    });
  });

  describe('SignalEngineService integration across all signals', () => {
    let service: SignalEngineService;
    let mockKlineStore: Partial<KlineStoreService>;

    beforeEach(() => {
      mockKlineStore = {
        getRawCandles: jest.fn().mockReturnValue([]),
      };
      service = new SignalEngineService(mockKlineStore as KlineStoreService);
    });

    function buildBullishCrossCandles(count = 60, startTime = 1_700_000_000_000, stepMs = 300_000): Candle[] {
      // First 20 bars gentle decline so EMA(5) < EMA(12), then steady uptrend so EMA(5) crosses above EMA(12) around bar 24
      const closes: number[] = [];
      for (let i = 0; i < count; i++) {
        if (i < 20) closes.push(100 - i * 0.4);
        else closes.push(92 + (i - 19) * 0.8);
      }
      return makeCandles(closes, startTime, stepMs);
    }

    it('gates macd_impulse on zero_trough cap after EMA Dual (allows #1, rejects #2, off when 0)', () => {
      const candles = buildBullishCrossCandles(60, 1_700_000_000_000, 300_000);
      // Histogram with 2 troughs after the EMA(5/12) cross (~bar 24) and Green #1 strictly expanding at bar 59
      const hist = new Array(60).fill(0.5);
      // Bar 0..24: negative before/into cross
      for (let i = 0; i <= 24; i++) hist[i] = -0.5;
      // Bar 25..34: initial green
      for (let i = 25; i <= 34; i++) hist[i] = 0.6;
      // Bar 35..38: Trough #1 (red)
      for (let i = 35; i <= 38; i++) hist[i] = -0.3;
      // Bar 39..54: green
      for (let i = 39; i <= 54; i++) hist[i] = 0.7;
      // Bar 55..58: Trough #2 (red)
      for (let i = 55; i <= 58; i++) hist[i] = -0.2;
      // Bar 59: Green #1 strictly expanding over -0.2
      hist[59] = 0.45;

      jest.spyOn(service, 'calculateMACD').mockReturnValue({
        macdLine: hist,
        signalLine: new Array(60).fill(0),
        histogram: hist,
        insufficientData: false,
      });

      const baseCfg = new SessionConfig();
      baseCfg.enabled_signals = ['ema_dual', 'macd_impulse'];
      baseCfg.signal_logic = 'all';
      baseCfg.signal_params = {
        entry_ema_fast: 5,
        entry_ema_slow: 12,
        macd_fast: 5,
        macd_slow: 12,
        macd_signal: 4,
        macd_strict_expansion: true,
        macd_impulse_max_entry_candle: 2,
        macd_impulse_max_pullbacks: 1,
        macd_impulse_pullback_mode: 'zero_trough',
      };

      // 2 troughs > max 1 -> REJECTED
      const resRejected = service.checkEntry('BTCUSDT', baseCfg, '5m', 'LONG', 'entry', false, candles);
      expect(resRejected.allFired).toBe(false);
      expect(resRejected.details?.macd_impulse?.fired).toBe(false);
      expect(resRejected.details?.macd_impulse?.rejected).toBe(true);
      expect(resRejected.details?.macd_impulse?.description).toContain('MACD zero-line troughs');
      expect(resRejected.details?.macd_impulse?.description).toContain('#2 (Max: 1)');
      expect(resRejected.details?.macd_impulse?.macd_filter?.pullback_count).toBe(2);
      expect(resRejected.details?.macd_impulse?.macd_filter?.max_pullbacks).toBe(1);
      expect(resRejected.details?.macd_impulse?.macd_filter?.gates?.some((g: any) => g.key === 'pullback_limit' && g.rejected)).toBe(true);

      // Raise limit to 2 -> ALLOWED
      const cfgAllow2 = { ...baseCfg, signal_params: { ...baseCfg.signal_params, macd_impulse_max_pullbacks: 2 } };
      const resAllowed = service.checkEntry('BTCUSDT', cfgAllow2 as any, '5m', 'LONG', 'entry', false, candles);
      expect(resAllowed.allFired).toBe(true);
      expect(resAllowed.details?.macd_impulse?.fired).toBe(true);
      expect(resAllowed.details?.macd_impulse?.macd_filter?.pullback_count).toBe(2);
      expect(resAllowed.details?.macd_impulse?.macd_filter?.gates?.some((g: any) => g.key === 'pullback_limit' && g.passed)).toBe(true);

      // Disabled (0) -> ALLOWED without pullback gate
      const cfgOff = { ...baseCfg, signal_params: { ...baseCfg.signal_params, macd_impulse_max_pullbacks: 0 } };
      const resOff = service.checkEntry('BTCUSDT', cfgOff as any, '5m', 'LONG', 'entry', false, candles);
      expect(resOff.allFired).toBe(true);
      expect(resOff.details?.macd_impulse?.macd_filter?.max_pullbacks).toBeUndefined();
    });

    it('anchors to a higher-timeframe EMA Dual (15m) when macd_impulse runs on 5m via candlesByInterval', () => {
      const startTime = 1_700_000_000_000;
      // 15m candles (40 bars = 10h): EMA(3/6) crosses bullish at 15m bar 30 (time = startTime + 30 * 900_000)
      const closes15m: number[] = [];
      for (let i = 0; i < 40; i++) {
        if (i < 28) closes15m.push(100 - i * 0.3);
        else closes15m.push(91.6 + (i - 27) * 1.2);
      }
      const candles15m = makeCandles(closes15m, startTime, 900_000);
      const anchorCheck = findLatestEmaDualCross(candles15m, 3, 6, 'LONG', false);
      expect(anchorCheck.aligned).toBe(true);
      const crossTime = anchorCheck.crossTime!;

      // 5m candles covering the same 10h span (120 bars)
      const closes5m = new Array(120).fill(100);
      const candles5m = makeCandles(closes5m, startTime, 300_000);
      const cross5mIdx = candles5m.findIndex((c) => c.time >= crossTime);
      expect(cross5mIdx).toBeGreaterThan(20);
      expect(cross5mIdx).toBeLessThan(110);

      // Put 3 troughs BEFORE cross5mIdx (must be ignored!) and ONLY 1 trough AFTER cross5mIdx
      const hist5m = new Array(120).fill(0.5);
      // Pre-cross troughs (bars 10..cross5mIdx-1)
      hist5m[15] = -0.3;
      hist5m[25] = -0.3;
      hist5m[35] = -0.3;
      // After cross: green -> 1 red trough -> green #1 entry at bar 119
      for (let i = cross5mIdx; i < 116; i++) hist5m[i] = 0.6;
      hist5m[116] = -0.2;
      hist5m[117] = -0.25;
      hist5m[118] = -0.15;
      hist5m[119] = 0.4;

      jest.spyOn(service, 'calculateMACD').mockReturnValue({
        macdLine: hist5m,
        signalLine: new Array(120).fill(0),
        histogram: hist5m,
        insufficientData: false,
      });

      const cfg = new SessionConfig();
      cfg.enabled_signals = ['ema_dual', 'macd_impulse'];
      cfg.signal_logic = 'all';
      cfg.signal_timeframes = { ema_dual: '15m', macd_impulse: '5m' };
      cfg.signal_params = {
        entry_ema_fast: 3,
        entry_ema_slow: 6,
        macd_fast: 5,
        macd_slow: 12,
        macd_signal: 4,
        macd_strict_expansion: true,
        macd_impulse_max_entry_candle: 2,
        macd_impulse_max_pullbacks: 1,
        macd_impulse_pullback_mode: 'zero_trough',
      };

      const candlesByInterval = new Map<string, Candle[]>([
        ['5m', candles5m],
        ['15m', candles15m],
      ]);

      const res = service.checkEntry('ETHUSDT', cfg, '5m', 'LONG', 'entry', false, undefined, undefined, candlesByInterval);
      expect(res.allFired).toBe(true);
      expect(res.details?.macd_impulse?.fired).toBe(true);
      expect(res.details?.macd_impulse?.macd_filter?.pullback_count).toBe(1);
      expect(res.details?.macd_impulse?.macd_filter?.pullback_anchor).toContain('15m');
    });

    it('gates macd_pbc using slope_pullback mode by default and respects max_pullbacks', () => {
      const candles = buildBullishCrossCandles(80, 1_700_000_000_000, 300_000);
      // All positive histogram after cross, with 2 slope pullbacks before entry at bar 79
      const hist = new Array(80).fill(0.5);
      for (let i = 0; i < 35; i++) hist[i] = 0.1 + i * 0.01;
      // Pullback #1 (bars 50..52)
      hist[48] = 0.8;
      hist[49] = 1.0;
      hist[50] = 0.7;
      hist[51] = 0.5;
      hist[52] = 0.9;
      // Expand to bar 75
      for (let i = 53; i <= 75; i++) hist[i] = 0.9 + (i - 52) * 0.02;
      // Pullback #2 (bars 76..78)
      hist[76] = 1.1;
      hist[77] = 0.9;
      hist[78] = 0.7;
      // Continuation bar 79
      hist[79] = 1.0;

      jest.spyOn(service, 'calculateMACD').mockReturnValue({
        macdLine: hist,
        signalLine: new Array(80).fill(0),
        histogram: hist,
        insufficientData: false,
      });

      const cfg = new SessionConfig();
      cfg.enabled_signals = ['ema_dual', 'macd_pbc'];
      cfg.signal_logic = 'all';
      cfg.signal_params = {
        entry_ema_fast: 5,
        entry_ema_slow: 12,
        macd_fast: 5,
        macd_slow: 12,
        macd_signal: 4,
        macd_pbc_trend_ema: 20,
        macd_pbc_lookback: 8,
        macd_pbc_max_continuation: 2,
        macd_pbc_max_pullbacks: 1,
      };

      const resBlocked = service.checkEntry('BTCUSDT', cfg, '5m', 'LONG', 'entry', false, candles);
      expect(resBlocked.allFired).toBe(false);
      expect(resBlocked.details?.macd_pbc?.fired).toBe(false);
      expect(resBlocked.details?.macd_pbc?.rejected).toBe(true);
      expect(resBlocked.details?.macd_pbc?.macd_filter?.pullback_mode).toBe('slope_pullback');
      expect(resBlocked.details?.macd_pbc?.macd_filter?.pullback_count).toBe(2);

      // Switching mode to zero_trough -> 0 troughs since histogram stayed positive -> ALLOWED!
      const cfgZeroMode = {
        ...cfg,
        signal_params: {
          ...cfg.signal_params,
          macd_pbc_pullback_mode: 'zero_trough',
        },
      };
      const resZeroAllowed = service.checkEntry('BTCUSDT', cfgZeroMode as any, '5m', 'LONG', 'entry', false, candles);
      expect(resZeroAllowed.allFired).toBe(true);
      expect(resZeroAllowed.details?.macd_pbc?.macd_filter?.pullback_count).toBe(0);
    });

    it('gates ema_dual and ema_dual_close on entry without blocking exit', () => {
      const candles = buildBullishCrossCandles(60, 1_700_000_000_000, 300_000);
      const hist = new Array(60).fill(0.5);
      for (let i = 0; i <= 24; i++) hist[i] = -0.5;
      for (let i = 25; i <= 34; i++) hist[i] = 0.6;
      for (let i = 35; i <= 38; i++) hist[i] = -0.3; // Trough #1
      for (let i = 39; i <= 50; i++) hist[i] = 0.7;
      for (let i = 51; i <= 54; i++) hist[i] = -0.2; // Trough #2
      for (let i = 55; i <= 59; i++) hist[i] = 0.5;

      jest.spyOn(service, 'calculateMACD').mockReturnValue({
        macdLine: hist,
        signalLine: new Array(60).fill(0),
        histogram: hist,
        insufficientData: false,
      });

      const cfg = new SessionConfig();
      cfg.enabled_signals = ['ema_dual', 'ema_dual_close'];
      cfg.signal_logic = 'all';
      cfg.signal_params = {
        entry_ema_fast: 5,
        entry_ema_slow: 12,
        ema_dual_macd_filter: true,
        macd_fast: 5,
        macd_slow: 12,
        macd_signal: 4,
        ema_dual_max_pullbacks: 1,
        ema_dual_pullback_mode: 'zero_trough',
        ema_dual_close_max_pullbacks: 1,
        ema_dual_close_pullback_mode: 'zero_trough',
      };

      const entryRes = service.checkEntry('BTCUSDT', cfg, '5m', 'LONG', 'entry', false, candles);
      expect(entryRes.allFired).toBe(false);
      expect(entryRes.details?.ema_dual?.fired).toBe(false);
      expect(entryRes.details?.ema_dual?.rejected).toBe(true);
      expect(entryRes.details?.ema_dual?.macd_filter?.pullback_count).toBe(2);
      expect(entryRes.details?.ema_dual_close?.fired).toBe(false);
      expect(entryRes.details?.ema_dual_close?.rejected).toBe(true);
      expect(entryRes.details?.ema_dual_close?.macd_filter?.pullback_count).toBe(2);
    });

    it('gates macd_divergence and suffixed macd_impulse_2 layers independently', () => {
      const candles = buildBullishCrossCandles(70, 1_700_000_000_000, 300_000);
      const hist = new Array(70).fill(0.5);
      for (let i = 0; i <= 24; i++) hist[i] = -0.5;
      for (let i = 25; i <= 34; i++) hist[i] = 0.6;
      for (let i = 35; i <= 38; i++) hist[i] = -0.3; // Trough #1
      for (let i = 39; i <= 54; i++) hist[i] = 0.7;
      for (let i = 55; i <= 68; i++) hist[i] = -0.2; // Trough #2
      hist[69] = 0.5;

      jest.spyOn(service, 'calculateMACD').mockReturnValue({
        macdLine: hist,
        signalLine: new Array(70).fill(0),
        histogram: hist,
        insufficientData: false,
      });
      jest.spyOn(service, 'scoreMacdDivConvForSymbol').mockReturnValue({
        kind: 'regular_divergence',
        direction: 'LONG',
        score: 85,
        confidence: 'HIGH',
        description: 'Bullish regular divergence',
      } as any);

      const cfg = new SessionConfig();
      cfg.enabled_signals = ['ema_dual', 'macd_divergence', 'macd_impulse_2'];
      cfg.signal_logic = 'all';
      cfg.signal_params = {
        entry_ema_fast: 5,
        entry_ema_slow: 12,
        macd_fast: 5,
        macd_slow: 12,
        macd_signal: 4,
        macd_div_min_score: 65,
        macd_divergence_max_pullbacks: 1,
        macd_divergence_pullback_mode: 'zero_trough',
        macd_impulse_2_max_pullbacks: 1,
        macd_impulse_2_pullback_mode: 'zero_trough',
      };

      const res = service.checkEntry('BTCUSDT', cfg, '5m', 'LONG', 'entry', false, candles);
      expect(res.allFired).toBe(false);
      expect(res.details?.macd_divergence?.fired).toBe(false);
      expect(res.details?.macd_divergence?.rejected).toBe(true);
      expect(res.details?.macd_divergence?.macd_filter?.pullback_count).toBe(2);
      expect(res.details?.macd_impulse_2?.fired).toBe(false);
      expect(res.details?.macd_impulse_2?.rejected).toBe(true);
      expect(res.details?.macd_impulse_2?.macd_filter?.pullback_count).toBe(2);
    });
  });
});
