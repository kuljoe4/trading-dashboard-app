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

  describe('Historical EMA Dual Cross Lookup & Stitching', () => {
    it('reports exactCrossFound: false when EMA Dual is aligned across the entire loaded buffer and true on crossover', () => {
      const alwaysAlignedCandles = makeCandles(
        Array.from({ length: 40 }, (_, i) => 100 + i * 1.2),
        1_700_000_000_000,
        300_000,
      );
      const noCrossRes = findLatestEmaDualCross(alwaysAlignedCandles, 5, 12, 'LONG', false);
      expect(noCrossRes.aligned).toBe(true);
      expect(noCrossRes.crossFound).toBe(true);
      expect(noCrossRes.exactCrossFound).toBe(false);
      expect(noCrossRes.crossIndex).toBe(11);

      const withCrossCandles = makeCandles(
        [
          ...Array.from({ length: 18 }, (_, i) => 120 - i * 0.8),
          ...Array.from({ length: 22 }, (_, i) => 105 + i * 1.5),
        ],
        1_700_000_000_000,
        300_000,
      );
      const exactRes = findLatestEmaDualCross(withCrossCandles, 5, 12, 'LONG', false);
      expect(exactRes.aligned).toBe(true);
      expect(exactRes.exactCrossFound).toBe(true);
      expect(exactRes.crossIndex).toBeGreaterThan(17);
    });

    it('fails closed while locating an older cross, then stitches extended candles to count earlier troughs accurately', () => {
      const stepMs = 300_000;
      const startTime = 1_700_000_000_000;
      // Full 240-bar history:
      // 0..24: downtrend so EMA(9) < EMA(21)
      // 25..149: strong uptrend (EMA(9) crosses above EMA(21) around bar 30 and stays aligned!) with 2 mild pullbacks (65..74, 115..124) -> 2 MACD red troughs before bar 150
      // 150..235: steadily accelerating climb (histogram stays strictly > 0 with 0 troughs)
      // 236..238: 1 mild dip inside hotWindow -> 239 jumps green (only 1 trough in hotWindow, 3 total since cross!)
      const closes: number[] = [];
      let p = 120;
      for (let i = 0; i < 240; i++) {
        if (i < 25) p -= 0.6;
        else if (i < 65) p += 1.5;
        else if (i < 75) p -= 0.15; // Trough #1 (EMA9 stays > EMA21, MACD Hist flips red)
        else if (i < 115) p += 1.5;
        else if (i < 125) p -= 0.15; // Trough #2 (EMA9 stays > EMA21, MACD Hist flips red)
        else if (i < 150) p += 1.5;
        else if (i < 236) p += 0.8 + (i - 150) * 0.025; // accelerating -> stays green > 0
        else if (i < 239) p -= 0.2; // 1 trough inside hotWindow
        else p += 3.0; // Green #1 entry trigger on bar 239
        closes.push(p);
      }
      const fullCandles = makeCandles(closes, startTime, stepMs);
      const hotWindow = fullCandles.slice(150); // last 90 bars (missing cross at ~30 & both earlier troughs)

      const mockKlineStore: Partial<KlineStoreService> = {
        getRawCandles: jest.fn().mockReturnValue(hotWindow),
      };
      const service = new SignalEngineService(mockKlineStore as KlineStoreService);

      let stitchedReady = false;
      let exhausted = false;
      const backfillCalls: any[] = [];
      service.setExtendedHistoryProvider({
        getStitchedCandles: (_sym, _tf, live) => (stitchedReady ? fullCandles : live),
        requestHistoryBackfill: (sym, tf, opts) => {
          backfillCalls.push({ sym, tf, opts });
          return { pending: !exhausted && !stitchedReady, exhausted };
        },
      });

      const cfg = new SessionConfig();
      cfg.enabled_signals = ['ema_dual', 'macd_impulse'];
      cfg.signal_logic = 'all';
      cfg.signal_params = {
        entry_ema_fast: 9,
        entry_ema_slow: 21,
        macd_fast: 5,
        macd_slow: 12,
        macd_signal: 4,
        macd_strict_expansion: false,
        macd_impulse_max_entry_candle: 2,
        macd_impulse_max_pullbacks: 1,
        macd_impulse_pullback_mode: 'zero_trough',
      };

      // Phase 1: Hot buffer only -> cross not in buffer -> triggers async backfill & fails closed ("Locating cross…")
      const searchingRes = service.checkEntry('BTCUSDT', cfg, '5m', 'LONG', 'entry');
      expect(backfillCalls.length).toBeGreaterThan(0);
      expect(searchingRes.allFired).toBe(false);
      expect(searchingRes.details?.macd_impulse?.macd_filter?.searching_cross).toBe(true);
      expect(searchingRes.details?.macd_impulse?.macd_filter?.gates?.some((g: any) => g.value === 'Locating cross…')).toBe(true);

      // Phase 2: Extended history fetched & stitched -> real MACD recomputed -> exact cross found & >=2 troughs caught -> REJECTED!
      stitchedReady = true;
      const resolvedRes = service.checkEntry('BTCUSDT', cfg, '5m', 'LONG', 'entry');
      expect(resolvedRes.allFired).toBe(false);
      expect(resolvedRes.details?.macd_impulse?.rejected).toBe(true);
      expect(resolvedRes.details?.macd_impulse?.macd_filter?.exact_cross_found).toBe(true);
      expect(resolvedRes.details?.macd_impulse?.macd_filter?.pullback_count).toBeGreaterThanOrEqual(2);
      expect(resolvedRes.details?.macd_impulse?.macd_filter?.history_bars_checked).toBe(240);

      // Phase 3: If exchange hits ceiling / exhausted before finding any cross, unlocks with #count+
      stitchedReady = false;
      exhausted = true;
      const exhaustedRes = service.checkEntry('BTCUSDT', cfg, '5m', 'LONG', 'entry');
      expect(exhaustedRes.details?.macd_impulse?.macd_filter?.searching_cross).toBeUndefined();
      expect(exhaustedRes.details?.macd_impulse?.macd_filter?.exact_cross_found).toBe(false);
      expect(exhaustedRes.details?.macd_impulse?.macd_filter?.gates?.some((g: any) => String(g.value).includes('+ / 1'))).toBe(true);

      // Phase 4: Backtest symbol bypasses live extendedHistoryProvider completely
      exhausted = false;
      const btCallsBefore = backfillCalls.length;
      service.checkEntry('__bt__:BTCUSDT', cfg, '5m', 'LONG', 'entry', false, hotWindow);
      expect(backfillCalls.length).toBe(btCallsBefore);
    });

    it('requests MACD timeframe backfill when higher-timeframe EMA Dual cross predates lower-timeframe buffer', () => {
      const hourMs = 3_600_000;
      const fiveMinMs = 300_000;
      const baseTime = 1_700_000_000_000;

      // 1h candles (60 bars): downtrend first 25 bars then uptrend -> exact cross around bar 28 (32h ago)
      const closes1h: number[] = [];
      for (let i = 0; i < 60; i++) {
        closes1h.push(i < 25 ? 120 - i * 0.5 : 107.5 + (i - 24) * 1.2);
      }
      const candles1h = makeCandles(closes1h, baseTime, hourMs);
      const endTime = candles1h[candles1h.length - 1].time;

      // 5m hot buffer only has last 60 bars (5 hours!), which starts LONG AFTER the 1h cross 32h ago
      const short5m = makeCandles(
        Array.from({ length: 60 }, (_, i) => 150 + i * 0.2),
        endTime - 59 * fiveMinMs,
        fiveMinMs,
      );

      const mockKlineStore: Partial<KlineStoreService> = {
        getRawCandles: jest.fn((_sym: string, tf: string) => (tf === '1h' ? candles1h : short5m)),
      };
      const service = new SignalEngineService(mockKlineStore as KlineStoreService);

      const requests: Array<{ tf: string; targetStartTime?: number }> = [];
      service.setExtendedHistoryProvider({
        getStitchedCandles: (_sym, _tf, live) => live,
        requestHistoryBackfill: (_sym, tf, opts) => {
          requests.push({ tf, targetStartTime: opts.targetStartTime });
          return { pending: true, exhausted: false };
        },
      });

      const cfg = new SessionConfig();
      cfg.enabled_signals = ['ema_dual', 'macd_impulse'];
      cfg.signal_logic = 'all';
      cfg.signal_timeframes = { ema_dual: '1h', macd_impulse: '5m' };
      cfg.signal_params = {
        entry_ema_fast: 5,
        entry_ema_slow: 12,
        macd_fast: 5,
        macd_slow: 12,
        macd_signal: 4,
        macd_impulse_max_pullbacks: 1,
      };

      const res = service.checkEntry('ETHUSDT', cfg, '5m', 'LONG', 'entry');
      expect(requests.some((r) => r.tf === '5m' && typeof r.targetStartTime === 'number')).toBe(true);
      expect(res.details?.macd_impulse?.macd_filter?.searching_cross).toBe(true);
      expect(res.details?.macd_impulse?.macd_filter?.exact_cross_found).toBe(true);
    });

    it('MarketFeedService fetches extended history DB-first then weight-2 REST and bridges rolling ring-buffer seams', async () => {
      const { MarketFeedService } = require('./market_feed.service');
      const { KlineStoreService: RealKlineStore } = require('./kline_store.service');

      const stepMs = 300_000;
      const startTime = 1_700_000_000_000;
      const olderCandles = makeCandles(new Array(60).fill(100), startTime, stepMs);
      const liveCandles = makeCandles(new Array(40).fill(105), startTime + 60 * stepMs, stepMs);

      const klineStore = {
        getRawCandles: jest.fn().mockReturnValue(liveCandles),
        getMaxCandles: jest.fn().mockReturnValue(200),
        queryHistoricalFromDb: jest.fn().mockResolvedValue(olderCandles),
        persistHistoricalCandles: jest.fn().mockResolvedValue(undefined),
      };
      const sessionState = {
        config: null,
        isBanned: jest.fn().mockReturnValue(false),
        isGeoBlocked: jest.fn().mockReturnValue(false),
        getBinanceRateLimit: jest.fn().mockReturnValue({ used_weight_1m: 10, weight_limit: 2400 }),
      };
      const genericRequest = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => [],
      });
      const signalEngine = new SignalEngineService(klineStore as any);

      const feed = new MarketFeedService(
        {} as any,
        klineStore as any,
        sessionState as any,
        signalEngine,
        {} as any,
        { emit: jest.fn() } as any,
        { genericRequest, proxyFetch: jest.fn() } as any,
        { findOne: jest.fn() } as any,
      );

      // 1. Trigger DB-first backfill
      const req1 = feed.requestExtendedHistoryBackfill('BTCUSDT', '5m', {
        earliestLoadedTime: liveCandles[0].time,
        currentCount: liveCandles.length,
      });
      expect(req1.pending).toBe(true);
      await (feed as any).extendedHistoryInFlight.get('BTCUSDT_5m');

      expect(klineStore.queryHistoricalFromDb).toHaveBeenCalledTimes(1);
      expect(genericRequest).not.toHaveBeenCalled(); // Zero REST weight when DB satisfies!

      // 2. Stitching merges older + live cleanly with zero gap & O(1) memo hit
      const stitched1 = feed.getStitchedCandlesForSignal('BTCUSDT', '5m', liveCandles);
      expect(stitched1.length).toBe(100);
      expect(stitched1[0].time).toBe(olderCandles[0].time);
      expect(stitched1[99].time).toBe(liveCandles[liveCandles.length - 1].time);
      const stitchedAgain = feed.getStitchedCandlesForSignal('BTCUSDT', '5m', liveCandles);
      expect(stitchedAgain).toBe(stitched1);

      // 3. Simulate hot ring buffer evicting its oldest 3 bars as new bars arrive -> seam bridge preserves zero gap!
      const rolledLive = [
        ...liveCandles.slice(3),
        { ...liveCandles[liveCandles.length - 1], time: liveCandles[liveCandles.length - 1].time + stepMs },
        { ...liveCandles[liveCandles.length - 1], time: liveCandles[liveCandles.length - 1].time + stepMs * 2 },
        { ...liveCandles[liveCandles.length - 1], time: liveCandles[liveCandles.length - 1].time + stepMs * 3 },
      ];
      const stitchedRolled = feed.getStitchedCandlesForSignal('BTCUSDT', '5m', rolledLive);
      expect(stitchedRolled.length).toBe(103);
      for (let i = 1; i < stitchedRolled.length; i++) {
        expect(stitchedRolled[i].time - stitchedRolled[i - 1].time).toBe(stepMs);
      }

      void RealKlineStore;
    });

    it('memoizes EMA cross anchors, gates backfill on signal prerequisites, and caps small trough lookups without REST storms', async () => {
      const { MarketFeedService } = require('./market_feed.service');
      const stepMs = 300_000;
      const startTime = 1_700_000_000_000;
      const uptrend = makeCandles(
        Array.from({ length: 190 }, (_, i) => 100 + i * 0.4),
        startTime,
        stepMs,
      );

      // 1. EMA cross anchor memoization & cache cleanup
      const klineStoreMemo: Partial<KlineStoreService> = {
        getRawCandles: jest.fn().mockReturnValue(uptrend),
      };
      const memoEngine = new SignalEngineService(klineStoreMemo as KlineStoreService);
      const memoCfg = new SessionConfig();
      memoCfg.enabled_signals = ['ema_dual', 'macd_impulse'];
      memoCfg.signal_params = {
        entry_ema_fast: 5,
        entry_ema_slow: 12,
        macd_fast: 5,
        macd_slow: 12,
        macd_signal: 4,
        macd_impulse_max_pullbacks: 2,
      };

      memoEngine.checkEntry('SOLUSDT', memoCfg, '5m', 'LONG', 'entry');
      const sizeAfterFirst = (memoEngine as any).emaCrossAnchorCache.size;
      expect(sizeAfterFirst).toBeGreaterThan(0);

      // Second identical tick reuses cached anchor entries without growing cache
      memoEngine.checkEntry('SOLUSDT', memoCfg, '5m', 'LONG', 'entry');
      expect((memoEngine as any).emaCrossAnchorCache.size).toBe(sizeAfterFirst);

      memoEngine.pruneCaches(new Set(['ETHUSDT']));
      expect((memoEngine as any).emaCrossAnchorCache.size).toBe(0);

      // 2. Prerequisite gating: Trend EMA failing on macd_pbc & stale ema_dual_cross & _skip_history_backfill suppress backfill calls
      const shortDowntrend = makeCandles(
        Array.from({ length: 80 }, (_, i) => 200 - i * 0.5),
        startTime,
        stepMs,
      );
      const gatedKlineStore: Partial<KlineStoreService> = {
        getRawCandles: jest.fn().mockReturnValue(shortDowntrend),
      };
      const gatedEngine = new SignalEngineService(gatedKlineStore as KlineStoreService);
      const gatedRequests: any[] = [];
      gatedEngine.setExtendedHistoryProvider({
        getStitchedCandles: (_s, _tf, live) => live,
        requestHistoryBackfill: (sym, tf, opts) => {
          gatedRequests.push({ sym, tf, opts });
          return { pending: true, exhausted: false };
        },
      });

      const pbcCfg = new SessionConfig();
      pbcCfg.enabled_signals = ['macd_pbc'];
      pbcCfg.signal_params = {
        macd_pbc_trend_ema: 20,
        macd_pbc_max_pullbacks: 2,
      };
      // LONG check on downtrend fails Trend EMA(20) early -> never requests history backfill!
      gatedEngine.checkEntry('XRPUSDT', pbcCfg, '5m', 'LONG', 'entry');
      expect(gatedRequests.length).toBe(0);

      // Stale ema_dual_cross (already aligned, no cross on current bar) skips history backfill
      const staleCrossCfg = new SessionConfig();
      staleCrossCfg.enabled_signals = ['ema_dual_cross'];
      staleCrossCfg.signal_params = {
        entry_ema_fast: 5,
        entry_ema_slow: 12,
        ema_dual_cross_max_pullbacks: 1,
      };
      gatedEngine.checkEntry('XRPUSDT', staleCrossCfg, '5m', 'SHORT', 'entry');
      expect(gatedRequests.length).toBe(0);

      // 3. MarketFeedService: small trough cap (maxPullbacks <= 2) with >= 180 candles checks DB once and invokes 0 REST weight
      const genericRequest = jest.fn().mockResolvedValue({ ok: true, json: async () => [] });
      const dbMock = jest.fn().mockResolvedValue([]);
      const feedStore = {
        getRawCandles: jest.fn().mockReturnValue(uptrend),
        getMaxCandles: jest.fn().mockReturnValue(200),
        getRecentCandles: jest.fn().mockResolvedValue([]),
        loadFromDb: jest.fn().mockResolvedValue(0),
        seedFromRest: jest.fn().mockResolvedValue(undefined),
        queryHistoricalFromDb: dbMock,
        persistHistoricalCandles: jest.fn().mockResolvedValue(undefined),
      };
      const pullbackSessionCfg = new SessionConfig();
      pullbackSessionCfg.signal_params = { macd_impulse_max_pullbacks: 1 };
      const feedState = {
        config: pullbackSessionCfg,
        activeTrades: [],
        isBanned: jest.fn().mockReturnValue(false),
        isGeoBlocked: jest.fn().mockReturnValue(false),
        getBinanceRateLimit: jest.fn().mockReturnValue({ used_weight_1m: 10, weight_limit: 2400 }),
      };
      const feed = new MarketFeedService(
        {} as any,
        feedStore as any,
        feedState as any,
        memoEngine,
        {} as any,
        { emit: jest.fn() } as any,
        { genericRequest, proxyFetch: jest.fn() } as any,
        { findOne: jest.fn() } as any,
      );

      const smallCapReq = feed.requestExtendedHistoryBackfill('SOLUSDT', '5m', {
        earliestLoadedTime: uptrend[0].time,
        currentCount: uptrend.length, // 190 >= 180
        maxPullbacks: 1,
      });
      expect(smallCapReq.pending).toBe(true);
      await (feed as any).extendedHistoryInFlight.get('SOLUSDT_5m');
      expect(dbMock).toHaveBeenCalledTimes(1);
      expect(genericRequest).not.toHaveBeenCalled(); // Zero REST calls when small cap + empty DB!

      // Subsequent call immediately returns exhausted (no "Locating cross…" stall!)
      const smallCapAfter = feed.requestExtendedHistoryBackfill('SOLUSDT', '5m', {
        earliestLoadedTime: uptrend[0].time,
        currentCount: uptrend.length,
        maxPullbacks: 1,
      });
      expect(smallCapAfter).toEqual({ pending: false, exhausted: true });

      // 4. Weight-2 499-bar startup piggyback in loadKlines keeps latest 200 in KlineStore & spills older 299 to extendedHistoryCache
      const raw499 = Array.from({ length: 499 }, (_, idx) => {
        const t = startTime - (499 - idx) * stepMs;
        return [t, '100', '101', '99', String(100 + idx * 0.1), '500'];
      });
      const restLoadMock = jest.fn().mockResolvedValue({
        headers: {},
        data: async () => raw499,
      });
      (feed as any).binanceClient = { restAPI: { klineCandlestickData: restLoadMock } };

      await (feed as any).loadKlines('ADAUSDT', '5m');
      expect(restLoadMock).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'ADAUSDT', interval: '5m', limit: 499 }));
      expect(feedStore.seedFromRest).toHaveBeenCalledWith('ADAUSDT', '5m', expect.any(Array));
      expect(feedStore.seedFromRest.mock.calls[0][2].length).toBe(200);
      const cachedExt = (feed as any).extendedHistoryCache.get('ADAUSDT_5m');
      expect(cachedExt).toBeDefined();
      expect(cachedExt.candles.length).toBe(299);
      expect(feedStore.persistHistoricalCandles).toHaveBeenCalledWith('ADAUSDT', '5m', expect.any(Array));
    });
  });
});
