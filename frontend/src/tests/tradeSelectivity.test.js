import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeTradeSelectivity,
  analyzeTradeSelectivityByStrategy,
  buildStrategyConfigPatch,
  SELECTIVITY_TARGETS,
} from '../utils/tradeSelectivity.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_SRC = path.resolve(__dirname, '..');

const BASE_TS = Date.parse('2026-06-01T10:00:00Z');
const MIN = 60_000;

function makeTrade({
  offsetMin = 0,
  durationMin = 5,
  symbol = 'BTCUSDT',
  strategy_label = 'Momentum Strategy',
  pnl = 10,
  risk = 10,
  fee = 1,
  status = 'CLOSED',
  is_reconciliation = false,
} = {}) {
  const entry = BASE_TS + offsetMin * MIN;
  return {
    symbol,
    strategy_label,
    pnl,
    initial_risk_usdt: risk,
    realized_fee: fee,
    status,
    is_reconciliation,
    entry_ts_ms: entry,
    exit_ts_ms: entry + durationMin * MIN,
  };
}

test('analyzeTradeSelectivity returns null when fewer than 5 valid closed trades exist', () => {
  const trades = [
    makeTrade({ offsetMin: 0, pnl: 20 }),
    makeTrade({ offsetMin: 30, pnl: -10 }),
    makeTrade({ offsetMin: 60, pnl: 15 }),
    makeTrade({ offsetMin: 90, pnl: 10, status: 'OPEN' }),
    makeTrade({ offsetMin: 120, pnl: 10, status: 'ENTRY_FAILED' }),
    makeTrade({ offsetMin: 150, pnl: 10, is_reconciliation: true }),
  ];

  assert.equal(analyzeTradeSelectivity(trades), null);
});

test('analyzeTradeSelectivity computes baseline metrics, conservative win rate, and 60m burst decay accurately', () => {
  const trades = [
    makeTrade({ offsetMin: 0, pnl: 30, risk: 10, fee: 2 }),
    makeTrade({ offsetMin: 10, pnl: 20, risk: 10, fee: 2 }),
    makeTrade({ offsetMin: 20, pnl: -10, risk: 10, fee: 2 }),
    makeTrade({ offsetMin: 140, pnl: 0.2, risk: 10, fee: 1 }),
    makeTrade({ offsetMin: 150, pnl: 25, risk: 10, fee: 2 }),
    makeTrade({ offsetMin: 160, pnl: -15, risk: 10, fee: 2 }),
  ];

  const result = analyzeTradeSelectivity(trades);
  assert.ok(result);
  assert.equal(result.sampleSize, 6);
  assert.equal(result.baseline.wins, 3);
  assert.equal(result.baseline.losses, 2);
  assert.equal(result.baseline.scratches, 1);
  assert.equal(result.baseline.winRate, 50.0);
  assert.equal(result.baseline.netPnl, 50.2);
  assert.equal(result.baseline.profitFactor, 3.01);
  assert.equal(result.baseline.feeDragPct, 14.6);
  assert.equal(result.burstDecay.earlyCount, 4);
  assert.equal(result.burstDecay.lateCount, 2);
  assert.ok(result.burstDecay.earlyExpectancyR > result.burstDecay.lateExpectancyR);
});

test('overtrading burst churn triggers TIGHTEN_FREQUENCY with higher counterfactual PnL and valid draft patch', () => {
  const trades = [
    makeTrade({ offsetMin: 0, symbol: 'BTCUSDT', pnl: 25, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 5, symbol: 'ETHUSDT', pnl: -15, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 90, symbol: 'SOLUSDT', pnl: 25, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 95, symbol: 'XRPUSDT', pnl: -15, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 180, symbol: 'BNBUSDT', pnl: 25, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 185, symbol: 'ADAUSDT', pnl: -15, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 270, symbol: 'DOGEUSDT', pnl: 25, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 275, symbol: 'LINKUSDT', pnl: -15, risk: 10, fee: 3 }),
  ];

  const result = analyzeTradeSelectivity(trades);
  assert.ok(result);
  assert.equal(result.status, 'TIGHTEN_FREQUENCY');
  assert.ok(result.recommendedScenario);
  assert.equal(result.recommendedScenario.skippedCount, 4);
  assert.equal(result.recommendedScenario.keptCount, 4);
  assert.equal(result.recommendedScenario.pnlDelta, 60);
  assert.equal(result.recommendedScenario.feesSaved, 12);
  assert.equal(result.recommendedScenario.winRate, 100);
});

test('same-symbol loss lock skips rapid re-entry on losing symbol while keeping unrelated symbols', () => {
  const trades = [
    makeTrade({ offsetMin: 0, durationMin: 5, symbol: 'BTCUSDT', pnl: -10, risk: 10, fee: 1 }),
    makeTrade({ offsetMin: 15, durationMin: 5, symbol: 'BTCUSDT', pnl: -12, risk: 10, fee: 1 }),
    makeTrade({ offsetMin: 25, durationMin: 5, symbol: 'ETHUSDT', pnl: 20, risk: 10, fee: 1 }),
    makeTrade({ offsetMin: 100, durationMin: 5, symbol: 'BTCUSDT', pnl: 18, risk: 10, fee: 1 }),
    makeTrade({ offsetMin: 170, durationMin: 5, symbol: 'SOLUSDT', pnl: 15, risk: 10, fee: 1 }),
  ];

  const result = analyzeTradeSelectivity(trades);
  assert.ok(result);
  const lossLock = result.scenarios.find((s) => s.id === 'symbol_loss_60m');
  assert.ok(lossLock);
  assert.equal(lossLock.skippedCount, 1);
  assert.equal(lossLock.keptCount, 4);
  assert.equal(lossLock.pnlDelta, 12);
  assert.deepEqual(lossLock.optionalPatch, {
    anti_whipsaw_enabled: true,
    anti_whipsaw_cooldown_min: 60,
  });
});

test('high-efficiency well-spaced trades trigger ROOM_TO_SCALE', () => {
  const trades = [
    makeTrade({ offsetMin: 0, pnl: 30, risk: 10, fee: 1.5 }),
    makeTrade({ offsetMin: 90, pnl: 25, risk: 10, fee: 1.5 }),
    makeTrade({ offsetMin: 180, pnl: -10, risk: 10, fee: 1.5 }),
    makeTrade({ offsetMin: 270, pnl: 35, risk: 10, fee: 1.5 }),
    makeTrade({ offsetMin: 360, pnl: 20, risk: 10, fee: 1.5 }),
    makeTrade({ offsetMin: 450, pnl: -8, risk: 10, fee: 1.5 }),
  ];

  const result = analyzeTradeSelectivity(trades, { hitRateRatio: 1.25 });
  assert.ok(result);
  assert.equal(result.status, 'ROOM_TO_SCALE');
  assert.ok(result.baseline.expectancyR >= SELECTIVITY_TARGETS.expectancyRHigh);
  assert.ok(result.baseline.profitFactor >= SELECTIVITY_TARGETS.profitFactorHigh);
  assert.ok(result.baseline.feeDragPct < SELECTIVITY_TARGETS.feeDragGoodPct);
  assert.match(result.rationale, /1\.25x/);
});

test('sample-floor guard prevents cherry-picking scenarios that drop more than 55% of trades', () => {
  const trades = [
    makeTrade({ offsetMin: 0, pnl: 20, risk: 10, fee: 1 }),
    ...Array.from({ length: 9 }, (_, i) =>
      makeTrade({ offsetMin: (i + 1) * 2, symbol: `SYM${i}USDT`, pnl: -10, risk: 10, fee: 1 })
    ),
  ];

  const result = analyzeTradeSelectivity(trades);
  assert.ok(result);
  const cap1 = result.scenarios.find((s) => s.id === 'cap_1_60m');
  assert.ok(cap1);
  assert.equal(cap1.keptCount, 1);
  assert.equal(cap1.meetsSampleFloor, false);
  assert.equal(cap1.improvedNetPnl, false);
  assert.equal(result.bestCounterfactual, null);
});

test('analyzeTradeSelectivityByStrategy isolates strategies so cooldowns never cross-contaminate', () => {
  const mixedTrades = [
    // Strategy A ("Scalp Engulfing"): rapid 5m losing follow-ups -> TIGHTEN_FREQUENCY
    makeTrade({ offsetMin: 0, strategy_label: 'Scalp Engulfing', symbol: 'BTCUSDT', pnl: 25, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 5, strategy_label: 'Scalp Engulfing', symbol: 'ETHUSDT', pnl: -15, risk: 10, fee: 3 }),
    // Strategy B ("Breakout Trend") interleaved right at minute 2 & 92 (spaced 90m apart within Strategy B!) -> ROOM_TO_SCALE
    makeTrade({ offsetMin: 2, strategy_label: 'Breakout Trend', symbol: 'SOLUSDT', pnl: 30, risk: 10, fee: 1.5 }),
    makeTrade({ offsetMin: 90, strategy_label: 'Scalp Engulfing', symbol: 'SOLUSDT', pnl: 25, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 92, strategy_label: 'Breakout Trend', symbol: 'BTCUSDT', pnl: 28, risk: 10, fee: 1.5 }),
    makeTrade({ offsetMin: 95, strategy_label: 'Scalp Engulfing', symbol: 'XRPUSDT', pnl: -15, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 180, strategy_label: 'Scalp Engulfing', symbol: 'BNBUSDT', pnl: 25, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 182, strategy_label: 'Breakout Trend', symbol: 'ETHUSDT', pnl: -10, risk: 10, fee: 1.5 }),
    makeTrade({ offsetMin: 185, strategy_label: 'Scalp Engulfing', symbol: 'ADAUSDT', pnl: -15, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 270, strategy_label: 'Scalp Engulfing', symbol: 'DOGEUSDT', pnl: 25, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 272, strategy_label: 'Breakout Trend', symbol: 'AVAXUSDT', pnl: 35, risk: 10, fee: 1.5 }),
    makeTrade({ offsetMin: 275, strategy_label: 'Scalp Engulfing', symbol: 'LINKUSDT', pnl: -15, risk: 10, fee: 3 }),
    makeTrade({ offsetMin: 362, strategy_label: 'Breakout Trend', symbol: 'LINKUSDT', pnl: 24, risk: 10, fee: 1.5 }),
    // Strategy C ("New Pullback"): only 2 trades -> under-sampled
    makeTrade({ offsetMin: 400, strategy_label: 'New Pullback', symbol: 'BTCUSDT', pnl: 15, risk: 10, fee: 1 }),
    makeTrade({ offsetMin: 460, strategy_label: 'New Pullback', symbol: 'ETHUSDT', pnl: -10, risk: 10, fee: 1 }),
  ];

  const grouped = analyzeTradeSelectivityByStrategy(mixedTrades, 1.2);
  assert.ok(grouped);
  assert.equal(grouped.strategies.length, 2);
  assert.equal(grouped.underSampledStrategies.length, 1);
  assert.equal(grouped.underSampledStrategies[0].strategyLabel, 'New Pullback');
  assert.equal(grouped.underSampledStrategies[0].tradeCount, 2);

  // Actionable TIGHTEN_FREQUENCY strategy ranks first by default
  assert.equal(grouped.defaultStrategyLabel, 'Scalp Engulfing');
  assert.equal(grouped.strategies[0].strategyLabel, 'Scalp Engulfing');
  assert.equal(grouped.strategies[0].status, 'TIGHTEN_FREQUENCY');
  assert.equal(grouped.strategies[0].recommendedScenario.pnlDelta, 60);

  // Breakout Trend is completely unaffected by Scalp Engulfing's interleaved timestamps
  assert.equal(grouped.strategies[1].strategyLabel, 'Breakout Trend');
  assert.equal(grouped.strategies[1].status, 'ROOM_TO_SCALE');
  assert.equal(grouped.strategies[1].sampleSize, 5);
  assert.equal(grouped.strategies[1].bestCounterfactual, null);
});

test('buildStrategyConfigPatch targets only matching variant or primary config', () => {
  const baseConfig = {
    strategy_label: 'Momentum Primary',
    min_trade_interval_min: 0,
    strategy_variants: [
      { strategy_label: 'Scalp Engulfing', min_trade_interval_min: 0, max_open_trades: 2 },
      { strategy_label: 'Breakout Trend', min_trade_interval_min: 5, max_open_trades: 3 },
    ],
  };

  // Patching a variant only mutates that variant entry
  const variantRes = buildStrategyConfigPatch(baseConfig, 'Scalp Engulfing', { min_trade_interval_min: 15 });
  assert.equal(variantRes.targetKind, 'variant');
  assert.equal(variantRes.targetLabel, 'Scalp Engulfing');
  assert.equal(variantRes.patchPayload.min_trade_interval_min, undefined);
  assert.equal(variantRes.patchPayload.strategy_variants[0].min_trade_interval_min, 15);
  assert.equal(variantRes.patchPayload.strategy_variants[0].max_open_trades, 2);
  assert.equal(variantRes.patchPayload.strategy_variants[1].min_trade_interval_min, 5);

  // Patching the primary strategy updates top-level fields without touching strategy_variants
  const primaryRes = buildStrategyConfigPatch(baseConfig, 'Momentum Primary', { min_trade_interval_min: 30 });
  assert.equal(primaryRes.targetKind, 'primary');
  assert.deepEqual(primaryRes.patchPayload, { min_trade_interval_min: 30 });

  // Patching an archived strategy falls back cleanly to draft root
  const fallbackRes = buildStrategyConfigPatch(baseConfig, 'Old Archived Strat', { min_trade_interval_min: 15 });
  assert.equal(fallbackRes.targetKind, 'draft_fallback');
  assert.equal(fallbackRes.targetLabel, 'Old Archived Strat');
});

test('analyzeTradeSelectivityByStrategy handles 5,000 multi-strategy trades fast in O(N) with zero Array.shift() calls', () => {
  const stratNames = ['Alpha Scalp', 'Beta Breakout', 'Gamma Squeeze', 'Delta Pullback', 'Epsilon Trend'];
  const bigBatch = Array.from({ length: 5000 }, (_, i) =>
    makeTrade({
      offsetMin: i * 3,
      strategy_label: stratNames[i % stratNames.length],
      symbol: i % 2 === 0 ? 'BTCUSDT' : 'ETHUSDT',
      pnl: i % 3 === 0 ? 22 : -9,
      risk: 10,
      fee: 1.2,
    })
  );

  const start = performance.now();
  const result = analyzeTradeSelectivityByStrategy(bigBatch, 1.12);
  const elapsedMs = performance.now() - start;

  assert.ok(result);
  assert.equal(result.strategies.length, 5);
  assert.equal(result.totalClosedTrades, 5000);
  assert.ok(elapsedMs < 150, `Expected <150ms for 5,000 multi-strategy trades, took ${elapsedMs.toFixed(1)}ms`);

  const engineSrc = fs.readFileSync(path.join(FRONTEND_SRC, 'utils/tradeSelectivity.js'), 'utf8');
  const codeOnly = engineSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(codeOnly, /\.shift\(/, 'Sliding windows must use O(1) head pointers, not Array.shift()');
});

test('HistoryView and StrategyDetailView wire per-strategy TradeSelectivityCard with mobile-native controls', () => {
  const historySrc = fs.readFileSync(path.join(FRONTEND_SRC, 'views/HistoryView.jsx'), 'utf8');
  const strategyDetailSrc = fs.readFileSync(path.join(FRONTEND_SRC, 'views/StrategyDetailView.jsx'), 'utf8');
  const cardSrc = fs.readFileSync(path.join(FRONTEND_SRC, 'components/TradeSelectivityCard.jsx'), 'utf8');

  assert.match(historySrc, /import\s+\{\s*TradeSelectivityCard\s*\}\s+from\s+'\.\.\/components\/TradeSelectivityCard'/);
  assert.match(historySrc, /buildStrategyConfigPatch/);
  assert.match(historySrc, /<TradeSelectivityCard[\s\S]*trades=\{modeTrades\}[\s\S]*hitRateRatio=\{currentAnalytics\?\.rrOptimization\?\.hitRateRatio\}[\s\S]*onApplyPatch=\{handleApplySelectivityPatch\}/);

  assert.match(strategyDetailSrc, /import\s+\{\s*TradeSelectivityCard\s*\}\s+from\s+'\.\.\/components\/TradeSelectivityCard'/);
  assert.match(strategyDetailSrc, /buildStrategyConfigPatch/);
  assert.match(strategyDetailSrc, /<TradeSelectivityCard[\s\S]*trades=\{strategyTrades\}[\s\S]*strategyLabel=\{s\?\.strategy_label\}/);

  assert.match(cardSrc, /overflow-hidden/);
  assert.match(cardSrc, /max-w-full/);
  assert.match(cardSrc, /min-w-0/);
  assert.match(cardSrc, /\[contain:layout_style\]/);
  assert.match(cardSrc, /data-testid="selectivity-strategy-switcher"/);
  assert.match(cardSrc, /data-testid="selectivity-strategy-mobile-select"/);
  assert.match(cardSrc, /data-testid="selectivity-replay-mobile"/);
  assert.match(cardSrc, /tabular-nums/);
  assert.match(cardSrc, /<Tooltip/);
});
