import { buildAlignedBacktestTimeline, materializeTimeAlignedMap, advanceExtraTimeframeCursors, computeSignedScanMomentumPct } from './backtest-parity.util';
import { packReplayCandles, buildReplayTimestampTimeline, findReplayIndex } from './backtest-candle-history';
import { computeAtrSwingStop } from './regime-pullback.util';
import type { Candle } from './kline_store.service';

const t0 = 1_800_000_000_000;
const step = 300_000;
const bar = (i: number): Candle => ({
  time: t0 + i * step, open: 112.123456789 + i / 100, high: 113.987654321 + i / 100,
  low: 110.123456789 + i / 100, close: 112.23456789 + i / 100, volume: 1e6 + i * 0.123456789,
  ...(i % 3 === 0 ? {} : { closeTime: t0 + (i + 1) * step - 1, isClosed: i % 3 === 1, isFinal: i % 3 === 1 }),
});

describe('packed replay history', () => {
  it('preserves doubles, optional flags, slices and bounded object reuse', () => {
    const candles = Array.from({ length: 600 }, (_, i) => bar(i));
    const packed = packReplayCandles(candles);
    expect(packed.length).toBe(candles.length);
    expect(packed[0]).toEqual(candles[0]);
    expect(packed[299]).toEqual(candles[299]);
    expect(packed.slice(301, 401)).toEqual(candles.slice(301, 401));
    expect(packed.slice(-12)).toEqual(candles.slice(-12));
    expect(packed[301]).toBe(packed[301]);
    expect(packed[600]).toBeUndefined();
  });

  it('produces identical UTC alignment with staggered listings, gaps and duplicates', () => {
    const raw = new Map([
      ['A', [0, 1, 2, 2, 4, 5].map(bar)],
      ['B', [1, 3, 4, 6].map(bar)],
    ]);
    const warmups = new Map([['A', 1], ['B', 1]]);
    const histories = new Map(Array.from(raw, ([k, v]) => [k, packReplayCandles(v)]));
    const legacy = buildAlignedBacktestTimeline(raw, warmups);
    const times = buildReplayTimestampTimeline(histories, warmups);
    expect(times).toEqual(legacy.timestamps);
    for (const [sym, history] of histories) {
      let start = warmups.get(sym)!;
      for (const ts of times) {
        const { next, index } = findReplayIndex(history, start, ts);
        expect(index).toBe(legacy.symbolIndexByTs.get(sym)?.get(ts));
        start = next;
      }
    }
  });

  it('preserves higher-timeframe formation, scanner momentum and ATR stop output', () => {
    const raw = Array.from({ length: 320 }, (_, i) => bar(i));
    const packed = packReplayCandles(raw);
    const htf = [0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 120, 132, 144, 156, 168, 180, 192, 204, 216, 228, 240, 252, 264, 276, 288, 300, 312].map(bar);
    const rawState = new Map([['1h', { candles: htf, intervalMs: 12 * step, warmup: 1, cursor: 0, formingBar: null }]]);
    const packedState = new Map([['1h', { candles: packReplayCandles(htf), intervalMs: 12 * step, warmup: 1, cursor: 0, formingBar: null }]]);
    for (let i = 0; i < raw.length; i++) {
      advanceExtraTimeframeCursors(step, raw[i], rawState);
      advanceExtraTimeframeCursors(step, packed[i], packedState);
      expect(materializeTimeAlignedMap('5m', packed, i, 5, packedState))
        .toEqual(materializeTimeAlignedMap('5m', raw, i, 5, rawState));
      expect(computeSignedScanMomentumPct(packed, i, '5m', '1h', 3, packedState))
        .toBe(computeSignedScanMomentumPct(raw, i, '5m', '1h', 3, rawState));
    }
    expect(computeAtrSwingStop(raw[199].close, 'LONG', packed, { endIdx: 199 }))
      .toEqual(computeAtrSwingStop(raw[199].close, 'LONG', raw, { endIdx: 199 }));
  });
});
