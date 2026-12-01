import { computeMacdSeries, detectMacdDivConvPattern } from './macd_divergence';
import { Candle } from './kline_store.service';
import { SignalEngineService } from './signalEngine';

function buildCandlesFromCloses(closes: number[], spreadPct = 0.004, startTs = 1_700_000_000_000): Candle[] {
  return closes.map((close, idx) => {
    const open = idx === 0 ? close : closes[idx - 1];
    const high = Math.max(open, close) * (1 + spreadPct);
    const low = Math.min(open, close) * (1 - spreadPct);
    return {
      time: startTs + idx * 900_000,
      open,
      high,
      low,
      close,
      volume: 1000,
    };
  });
}

describe('MACD Divergence & Convergence Engine', () => {
  it('detects a Bullish Regular Divergence with bounded 0-100 4-factor score', () => {
    // Warmup flat -> sharp selloff to deep low (P1) -> bounce -> gentler lower low (P2) -> recovery
    const closes: number[] = [];
    for (let i = 0; i < 36; i++) closes.push(100);
    // Sharp drop to P1 (deep negative MACD)
    const drop1 = [99, 97, 94.5, 92, 90, 88.5, 87, 86];
    closes.push(...drop1);
    // Bounce back up
    const bounce = [88, 90.5, 92.5, 94, 95, 95.5, 94.8, 93.5, 92];
    closes.push(...bounce);
    // Shallower second selloff making lower price low (84.8 < 86) with higher MACD low
    const drop2 = [90.8, 89.2, 87.8, 86.2, 84.8, 86.4, 88.2, 89.8, 91.2];
    closes.push(...drop2);

    const candles = buildCandlesFromCloses(closes);
    const macd = computeMacdSeries(candles.map((c) => c.close), 12, 26, 9);
    const res = detectMacdDivConvPattern(candles, macd, {
      mode: 'regular',
      pivotWindow: 3,
      preferredSide: 'LONG',
    });

    expect(res).not.toBeNull();
    expect(res!.pattern).toBe('bullish_regular');
    expect(res!.direction).toBe('LONG');
    expect(res!.score).toBeGreaterThanOrEqual(45);
    expect(res!.score).toBeLessThanOrEqual(100);
    expect(res!.pivot2.price).toBeLessThan(res!.pivot1.price);
    expect(res!.pivot2.macd).toBeGreaterThan(res!.pivot1.macd);
    // Non-repainting check: P2 must be at least pivotWindow bars before last bar
    expect(res!.barsAgo).toBeGreaterThanOrEqual(3);
    const sum =
      res!.breakdown.slope +
      res!.breakdown.confirmation +
      res!.breakdown.freshness +
      res!.breakdown.spacing;
    expect(res!.score).toBe(Math.min(100, Math.max(0, sum)));
  });

  it('detects a Bearish Regular Divergence on higher price high + lower MACD high', () => {
    const closes: number[] = [];
    for (let i = 0; i < 36; i++) closes.push(100);
    // Sharp initial rally to P1 (high positive MACD peak)
    closes.push(101, 103, 105.5, 108, 110, 111.5, 113, 114);
    // Pullback toward slow EMA so MACD resets downward
    closes.push(112, 109.5, 107.5, 106, 105, 104.5, 105.2, 106.5, 108);
    // Gentler second rally making higher price high (115.2 > 114) with lower MACD peak, then roll over
    closes.push(109.2, 110.8, 112.2, 113.8, 115.2, 113.6, 111.8, 110.2, 108.8);

    const candles = buildCandlesFromCloses(closes);
    const macd = computeMacdSeries(candles.map((c) => c.close), 12, 26, 9);
    const res = detectMacdDivConvPattern(candles, macd, {
      mode: 'regular',
      pivotWindow: 3,
      preferredSide: 'SHORT',
    });

    expect(res).not.toBeNull();
    expect(res!.pattern).toBe('bearish_regular');
    expect(res!.direction).toBe('SHORT');
    expect(res!.pivot2.price).toBeGreaterThan(res!.pivot1.price);
    expect(res!.pivot2.macd).toBeLessThan(res!.pivot1.macd);
    expect(res!.score).toBeGreaterThanOrEqual(45);
    expect(res!.score).toBeLessThanOrEqual(100);
  });

  it('detects MACD Convergence / Compression when volatility and histogram contract toward zero', () => {
    const closes: number[] = [];
    for (let i = 0; i < 30; i++) closes.push(100);
    // Wide swinging wave early
    for (let i = 0; i < 20; i++) {
      closes.push(100 + Math.sin(i * 0.65) * 6.5);
    }
    // Tightening coil toward 100
    for (let i = 0; i < 20; i++) {
      closes.push(100 + Math.sin(i * 0.65) * 0.35);
    }
    const candles = closes.map((close, idx) => {
      const open = idx === 0 ? close : closes[idx - 1];
      const spread = idx < 50 ? 0.015 : 0.002;
      return {
        time: 1_700_000_000_000 + idx * 900_000,
        open,
        high: Math.max(open, close) * (1 + spread),
        low: Math.min(open, close) * (1 - spread),
        close,
        volume: 1000,
      };
    });
    const macd = computeMacdSeries(candles.map((c) => c.close), 12, 26, 9);
    const res = detectMacdDivConvPattern(candles, macd, {
      mode: 'convergence',
      pivotWindow: 3,
      preferredSide: 'BOTH',
    });

    expect(res).not.toBeNull();
    expect(res!.category).toBe('convergence');
    expect(res!.score).toBeGreaterThanOrEqual(45);
    expect(res!.score).toBeLessThanOrEqual(100);
  });

  it('memoizes candle-close evaluation in SignalEngineService without recomputing on intra-candle ticks', () => {
    const mockKlineStore = {
      getRawCandles: jest.fn().mockReturnValue([]),
    } as any;
    const engine = new SignalEngineService(mockKlineStore);

    const closes: number[] = [];
    for (let i = 0; i < 36; i++) closes.push(100);
    closes.push(99, 97, 94.5, 92, 90, 88.5, 87, 86);
    closes.push(88, 90.5, 92.5, 94, 95, 95.5, 94.8, 93.5, 92);
    closes.push(90.8, 89.2, 87.8, 86.2, 84.8, 86.4, 88.2, 89.8, 91.2, 91.5);
    const candles = buildCandlesFromCloses(closes);

    const first = engine.scoreMacdDivConvForSymbol('BTCUSDT', '15m', {
      mode: 'regular',
      pivotWindow: 3,
      preferredSide: 'LONG',
      candles,
    });
    expect(first).not.toBeNull();

    // Mutate ONLY the live forming candle (last index) — must hit cache and return identical object reference
    const mutated = candles.slice();
    mutated[mutated.length - 1] = { ...mutated[mutated.length - 1], close: 92.1 };
    const second = engine.scoreMacdDivConvForSymbol('BTCUSDT', '15m', {
      mode: 'regular',
      pivotWindow: 3,
      preferredSide: 'LONG',
      candles: mutated,
    });
    expect(second).toBe(first);
  });
});
