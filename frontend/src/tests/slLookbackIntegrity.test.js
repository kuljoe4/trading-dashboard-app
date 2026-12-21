import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateSlCheck } from '../utils/candidateConditions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../../..');

test('evaluateSlCheck: lookback_low/high never adopts macd_pbc sig.slPrice and reports warming when sl_lookback_ready=false', () => {
  const warmingRes = evaluateSlCheck({
    opp: {
      sl_lookback_ready: false,
      sl_candle_count: 1,
      sl_required_candles: 4,
      sl_dist_pct: 2.7,
    },
    strategyConfig: {
      sl_type: 'lookback_low/high',
      sl_lookback_timeframe: '5m',
      sl_lookback_period: 3,
      sl_min_pct: 0.18,
      sl_max_pct: 0.8,
      sl_out_of_bounds_action: 'reject',
    },
    livePrice: 0.28,
    isLong: true,
    signalDetail: { slPrice: 0.271 }, // MACD PBC 10-bar low (~3.2% away)
  });

  assert.equal(warmingRes.slWarming, true);
  assert.equal(warmingRes.slStatus, 'warming');
  assert.equal(warmingRes.slRejected, false);
  assert.notEqual(warmingRes.slSource, 'signal_price');

  const noOppRes = evaluateSlCheck({
    opp: null,
    strategyConfig: {
      sl_type: 'lookback_low/high',
      sl_lookback_timeframe: '5m',
      sl_lookback_period: 3,
      sl_min_pct: 0.18,
      sl_max_pct: 0.8,
      sl_out_of_bounds_action: 'reject',
    },
    livePrice: 0.28,
    isLong: true,
    signalDetail: { slPrice: 0.271 },
  });
  assert.notEqual(noOppRes.slSource, 'signal_price');
});

test('evaluateSlCheck: wrong-side structural SL price reports 0% signed distance instead of mirroring', () => {
  const wrongSide = evaluateSlCheck({
    opp: { sl_price: 102 }, // ABOVE entry for a LONG
    strategyConfig: {
      sl_type: 'lookback_low/high',
      sl_lookback_timeframe: '5m',
      sl_lookback_period: 3,
      sl_min_pct: 0.5,
      sl_max_pct: 2.0,
      sl_out_of_bounds_action: 'reject',
    },
    livePrice: 100,
    isLong: true,
  });

  assert.equal(wrongSide.slDistPct, 0);
  assert.equal(wrongSide.slBelowMin, true);
  assert.equal(wrongSide.slRejected, true);
});

test('backend SL lookback & structural guards enforce configured timeframe/period without MACD PBC override or wrong-side mirroring', () => {
  const riskEngine = fs.readFileSync(path.join(ROOT, 'backend/node/src/engine/riskEngine.ts'), 'utf8');
  assert.doesNotMatch(riskEngine, /usingMacdPbcSl/);
  assert.doesNotMatch(riskEngine, /Using MACD PBC SL as structural SL/);
  assert.match(riskEngine, /is on the wrong side of entry/);
  assert.match(riskEngine, /Supertrend stop-loss price unavailable.*sl_out_of_bounds_action is 'reject'/);
  assert.match(riskEngine, /ATR Swing SL data unavailable.*sl_out_of_bounds_action is 'reject'/);

  const klineStore = fs.readFileSync(path.join(ROOT, 'backend/node/src/engine/kline_store.service.ts'), 'utf8');
  assert.match(klineStore, /if \(candles\.length < period \+ 1\)/);

  const scanner = fs.readFileSync(path.join(ROOT, 'backend/node/src/engine/momentum_scanner.service.ts'), 'utf8');
  assert.match(scanner, /if \(slType === 'lookback_low\/high' && !lookbackReady\)/);
  assert.match(scanner, /const signedDist = direction === 'LONG' \? \(entryPrice - extreme\) : \(extreme - entryPrice\)/);

  const execution = fs.readFileSync(path.join(ROOT, 'backend/node/src/engine/execution.service.ts'), 'utf8');
  assert.match(execution, /k === 'supertrend' \|\| k\.startsWith\('supertrend_'\) \|\| k === 'exit_supertrend'/);
  assert.match(execution, /k === 'engulfing' \|\| k\.startsWith\('engulfing_'\)/);
  assert.match(execution, /\[ATR Swing Auto-heal\]/);
  assert.match(execution, /sl_resolved_timeframe: slTimeframe/);

  const backtest = fs.readFileSync(path.join(ROOT, 'backend/node/src/engine/backtest.service.ts'), 'utf8');
  assert.match(backtest, /computeAtrSwingStop/);
  assert.match(backtest, /k === 'supertrend' \|\| k\.startsWith\('supertrend_'\) \|\| k === 'exit_supertrend'/);
  assert.match(backtest, /const startIdx = Math\.max\(0, endCompletedIdx - rawPeriod\)/);
});
