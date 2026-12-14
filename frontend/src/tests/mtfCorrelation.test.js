import assert from 'node:assert/strict';
import {
  computePearsonCorrelation,
  evaluateTimeframeMomentum,
  evaluateSymbolMtfSync,
  buildMtfCorrelationMatrix,
} from '../utils/mtfCorrelation.js';

function makeTrendCandles(startPrice, stepPct, count = 60, wobble = 0.001) {
  const out = [];
  let p = startPrice;
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const o = p;
    const wave = Math.sin(i * 0.7) * wobble;
    const c = o * (1 + stepPct + wave);
    out.push({
      time: now - (count - i) * 900_000,
      open: o,
      high: Math.max(o, c) * 1.002,
      low: Math.min(o, c) * 0.998,
      close: c,
      volume: 1000,
    });
    p = c;
  }
  return out;
}

// 1. Pearson correlation invariants
assert.equal(computePearsonCorrelation([1, 2, 3, 4, 5, 6, 7, 8], [2, 4, 6, 8, 10, 12, 14, 16]), 1);
assert.equal(computePearsonCorrelation([1, 2, 3, 4, 5, 6, 7, 8], [-1, -2, -3, -4, -5, -6, -7, -8]), -1);
assert.equal(computePearsonCorrelation([1, 2, 3], [1, 2, 3]), null);

// 2. Single timeframe momentum evaluation
const bullSeries = makeTrendCandles(100, 0.006, 60);
const bearSeries = makeTrendCandles(100, -0.006, 60);
const bullEval = evaluateTimeframeMomentum(bullSeries, 36);
const bearEval = evaluateTimeframeMomentum(bearSeries, 36);

assert.equal(bullEval.available, true);
assert.equal(bullEval.direction, 'bull');
assert.ok(bullEval.score > 40, `Expected strong bull score, got ${bullEval.score}`);
assert.equal(bearEval.direction, 'bear');
assert.ok(bearEval.score < -40, `Expected strong bear score, got ${bearEval.score}`);

// 3. Full Bull Sync vs Full Bear Sync vs Divergent
const bullSync = evaluateSymbolMtfSync('BTCUSDT', {
  '15m': makeTrendCandles(60000, 0.004, 60),
  '1h': makeTrendCandles(58000, 0.005, 60),
  '4h': makeTrendCandles(55000, 0.006, 60),
});
assert.equal(bullSync.syncState, 'bull_sync');
assert.equal(bullSync.agreementPct, 100);
assert.ok(bullSync.syncScore >= 60);

const bearSync = evaluateSymbolMtfSync('ETHUSDT', {
  '15m': makeTrendCandles(3500, -0.004, 60),
  '1h': makeTrendCandles(3600, -0.005, 60),
  '4h': makeTrendCandles(3800, -0.006, 60),
});
assert.equal(bearSync.syncState, 'bear_sync');

const divergent = evaluateSymbolMtfSync('SOLUSDT', {
  '15m': makeTrendCandles(150, 0.007, 60),
  '1h': makeTrendCandles(150, 0.005, 60),
  '4h': makeTrendCandles(180, -0.007, 60),
});
assert.equal(divergent.syncState, 'divergent');
assert.ok(divergent.syncScore < bullSync.syncScore, 'Divergent symbol should score lower than full sync');

// 4. Full Matrix Build & Pairwise Symmetry + High-Overlap Detection
const sharedBullA = makeTrendCandles(100, 0.005, 60, 0.008);
const sharedBullB = makeTrendCandles(200, 0.005, 60, 0.008);
const inverseBear = makeTrendCandles(100, -0.005, 60, -0.008);

const matrix = buildMtfCorrelationMatrix([
  { symbol: 'BTCUSDT', candlesByInterval: { '15m': sharedBullA, '1h': sharedBullA, '4h': sharedBullA } },
  { symbol: 'ETHUSDT', candlesByInterval: { '15m': sharedBullB, '1h': sharedBullB, '4h': sharedBullB } },
  { symbol: 'XAUUSDT', candlesByInterval: { '15m': inverseBear, '1h': inverseBear, '4h': inverseBear } },
]);

assert.deepEqual(matrix.intervals, ['15m', '1h', '4h']);
assert.equal(matrix.rows.length, 3);
assert.equal(matrix.summary.bullSyncCount, 2);
assert.equal(matrix.summary.bearSyncCount, 1);

const btcIdx = matrix.pairwise.symbols.indexOf('BTCUSDT');
const ethIdx = matrix.pairwise.symbols.indexOf('ETHUSDT');
const xauIdx = matrix.pairwise.symbols.indexOf('XAUUSDT');
assert.equal(matrix.pairwise.matrices.blended[btcIdx][btcIdx], 1);
assert.ok(matrix.pairwise.matrices.blended[btcIdx][ethIdx] > 0.95, 'BTC and ETH identical waves should correlate near +1');
assert.equal(
  matrix.pairwise.matrices.blended[btcIdx][ethIdx],
  matrix.pairwise.matrices.blended[ethIdx][btcIdx],
  'Pairwise matrix must be symmetric'
);
assert.ok(matrix.pairwise.matrices.blended[btcIdx][xauIdx] < -0.9, 'Inverse asset should correlate near -1');
assert.ok(matrix.pairwise.highCorrPairs.length >= 1, 'Should surface high-overlap pairs');

console.log('mtfCorrelation.test.js PASSED');
