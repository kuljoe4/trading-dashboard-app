import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  normalizeStreamProgress,
  buildProgressTickerMessage,
  computeSmoothDisplayPct,
  formatElapsedDuration,
  formatRuntimeDuration,
  formatEtaDuration,
  buildSummaryTickerMessage,
  selectAdaptiveTickerMessage,
} from '../utils/streamProgress.js';
import {
  buildMarketReplayDraftFromConfig,
  buildMarketReplayCacheSignature,
  diffMarketDraftToPatch,
} from '../utils/whatIfReplay.js';
import { smartOptimizerAPI } from '../api/client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Live Progress Ticker & Stream Normalization', () => {
  it('reads canonical backend pct field (never stuck at 0% when percent is absent)', () => {
    const normalized = normalizeStreamProgress({
      phase: 'fetching',
      pct: 28,
      symbol: 'ETHUSDT',
      symbolsDone: 2,
      symbolsTotal: 8,
      interval: '1h',
    });

    assert.equal(normalized.pct, 28);
    assert.match(normalized.message, /Fetching ETHUSDT \(3\/8\)/);
  });

  it('supports legacy percent field and explicit server messages', () => {
    const normalized = normalizeStreamProgress({
      phase: 'init',
      percent: 12,
      message: 'Custom server status',
    });

    assert.equal(normalized.pct, 12);
    assert.equal(normalized.message, 'Custom server status');
  });

  it('builds descriptive ticker messages for simulation and smart optimizer phases', () => {
    assert.match(
      buildProgressTickerMessage({
        phase: 'simulating',
        barsProcessed: 420,
        barsTotal: 1200,
        tradesClosed: 5,
        openPositions: 1,
      }),
      /Replaying 420\/1,200 candles · 5 closed, 1 open/,
    );

    assert.match(
      buildProgressTickerMessage({
        phase: 'evaluating',
        iteration: 3,
        totalIterations: 15,
        candidateName: 'MACD Impulse',
        candidateInterval: '15m',
      }),
      /Testing 3\/15 · MACD Impulse \(15m\)/,
    );

    assert.equal(formatElapsedDuration(1250), '1.3s');
    assert.equal(formatElapsedDuration(65000), '1m 5s');
    assert.equal(formatRuntimeDuration(0), '0ms');
    assert.equal(formatRuntimeDuration(420), '420ms');
    assert.equal(formatRuntimeDuration(1250), '1.3s');
    assert.equal(formatRuntimeDuration(47820), '47.8s');
    assert.equal(formatRuntimeDuration(59960), '1m');
    assert.equal(formatRuntimeDuration(60000), '1m');
    assert.equal(formatRuntimeDuration(134210), '2m 14s');
    assert.equal(formatRuntimeDuration(3840000), '1h 4m');
    assert.equal(formatEtaDuration(3200), '~4s left');
    assert.equal(formatEtaDuration(200), '');
  });

  it('advances display percent smoothly during silent network fetches without stalling at 0%', () => {
    const fresh = computeSmoothDisplayPct({ highWaterPct: 24, msSinceLastServerFrame: 200, hasServerFrames: true });
    assert.equal(fresh, 24);

    const stalledWithStream = computeSmoothDisplayPct({ highWaterPct: 24, msSinceLastServerFrame: 6000, hasServerFrames: true });
    assert.ok(stalledWithStream > 24 && stalledWithStream <= 32, `Expected bounded creep >24 & <=32, got ${stalledWithStream}`);

    const bufferedProxy = computeSmoothDisplayPct({ highWaterPct: 2, msSinceLastServerFrame: 9000, hasServerFrames: false });
    assert.ok(bufferedProxy > 30 && bufferedProxy <= 88, `Expected smooth fallback progress, got ${bufferedProxy}`);
  });

  it('adapts ticker pacing: concise summaries on fast runs (<3.5s) and throttled live details on longer runs', () => {
    const fetch1 = normalizeStreamProgress({ phase: 'fetching', pct: 10, symbol: 'BTCUSDT', symbolsDone: 0, symbolsTotal: 8, interval: '1h' });
    const fetch2 = normalizeStreamProgress({ phase: 'fetching', pct: 25, symbol: 'ETHUSDT', symbolsDone: 2, symbolsTotal: 8, interval: '1h' });
    const sim1 = normalizeStreamProgress({ phase: 'simulating', pct: 55, barsProcessed: 250, barsTotal: 1000, tradesClosed: 4, interval: '1h' });
    const sim2 = normalizeStreamProgress({ phase: 'simulating', pct: 75, barsProcessed: 700, barsTotal: 1000, tradesClosed: 9, interval: '1h' });

    assert.equal(buildSummaryTickerMessage(fetch1), 'Loading 8 pairs (1h)…');

    // First frame commits immediately in summary mode
    const first = selectAdaptiveTickerMessage({ normalized: fetch1, elapsedMs: 120 });
    assert.equal(first.changed, true);
    assert.equal(first.mode, 'summary');
    assert.equal(first.message, 'Loading 8 pairs (1h)…');

    // Rapid intra-phase update during fast run (<3.5s) is suppressed
    const suppressed = selectAdaptiveTickerMessage({
      normalized: fetch2,
      elapsedMs: 900,
      lastCommittedMessage: first.message,
      lastCommittedPhase: first.phase,
      msSinceLastCommit: 780,
    });
    assert.equal(suppressed.changed, false);
    assert.equal(suppressed.message, first.message);

    // Phase change after >=600ms dwell updates to concise phase summary
    const nextPhase = selectAdaptiveTickerMessage({
      normalized: sim1,
      elapsedMs: 1600,
      lastCommittedMessage: first.message,
      lastCommittedPhase: first.phase,
      msSinceLastCommit: 1480,
    });
    assert.equal(nextPhase.changed, true);
    assert.equal(nextPhase.mode, 'summary');
    assert.equal(nextPhase.message, 'Replaying 1,000 candles (1h)…');

    // Longer run (>=3.5s) switches to detailed mode but respects >=1350ms dwell
    const tooSoonDetail = selectAdaptiveTickerMessage({
      normalized: sim2,
      elapsedMs: 4200,
      lastCommittedMessage: nextPhase.message,
      lastCommittedPhase: nextPhase.phase,
      msSinceLastCommit: 500,
    });
    assert.equal(tooSoonDetail.changed, false);

    const detailed = selectAdaptiveTickerMessage({
      normalized: sim2,
      elapsedMs: 5200,
      lastCommittedMessage: nextPhase.message,
      lastCommittedPhase: nextPhase.phase,
      msSinceLastCommit: 1500,
    });
    assert.equal(detailed.changed, true);
    assert.equal(detailed.mode, 'detailed');
    assert.match(detailed.message, /Replaying 700\/1,000 candles · 9 closed/);
  });

  it('hydrates, hashes, and diffs strategy-aware What-If SL/TP/Exit parameters across diverse strategies', () => {
    const atrLadderBase = {
      enabled_signals: ['macd_pbc', 'ema_dual'],
      signal_logic: 'all',
      entry_side: 'long',
      scan_interval: '1d',
      sl_type: 'atr_swing',
      sl_atr_period: 14,
      sl_atr_buffer_mult: 0.25,
      sl_min_atr: 1.0,
      sl_max_atr: 2.5,
      tp_mode: 'exp_rr_seq',
      live_rr_sequence: [1.0, 2.0, 4.0],
      exit_rr_sequence: [0.0, 1.0, 2.0],
      trailing_stop_enabled: true,
      trailing_stop_type: 'rr',
      trailing_stop_rr: 0.75,
      trailing_activation_rr: 1.5,
      time_stop_enabled: false,
      time_stop_candles: 12,
      time_stop_min_mfe_r: 0.5,
    };

    const draft = buildMarketReplayDraftFromConfig(atrLadderBase);
    assert.equal(draft.sl_type, 'atr_swing');
    assert.equal(draft.tp_mode, 'exp_rr_seq');
    assert.equal(draft.scan_interval, '1d');
    assert.deepEqual(draft.live_rr_sequence, [1.0, 2.0, 4.0]);

    // Unchanged draft yields empty patch
    assert.deepEqual(diffMarketDraftToPatch(draft, atrLadderBase).patch, {});

    // Changing ATR buffer, R-Ladder triggers, and enabling Time Stop with custom bars busts cache & stages valid SessionConfig keys
    const modified = {
      ...draft,
      sl_atr_buffer_mult: 0.5,
      live_rr_sequence: [1.0, 2.5, 5.0],
      trailing_stop_rr: 1.0,
      time_stop_enabled: true,
      time_stop_candles: 8,
    };

    assert.notDeepEqual(
      buildMarketReplayCacheSignature(draft),
      buildMarketReplayCacheSignature(modified),
    );

    const { patch, parts } = diffMarketDraftToPatch(modified, atrLadderBase);
    assert.equal(patch.sl_atr_buffer_mult, 0.5);
    assert.deepEqual(patch.live_rr_sequence, [1.0, 2.5, 5.0]);
    assert.equal(patch.trailing_stop_rr, 1.0);
    assert.equal(patch.time_stop_enabled, true);
    assert.equal(patch.time_stop_candles, 8);
    assert.equal(patch.sl_distance_pct, undefined, 'Fixed SL % must not leak into ATR Swing patch');
    assert.equal(patch.tp_ratio, undefined, 'Fixed TP R:R must not leak into R-Ladder patch');
    assert.ok(parts.length >= 4);
  });

  it('wires LiveProgressTicker, zero-CLS containment, mobile cards, and real NDJSON streaming across panels', () => {
    const whatIfSrc = fs.readFileSync(path.resolve(__dirname, '../components/WhatIfOverlayDrawer.jsx'), 'utf8');
    const tickerSrc = fs.readFileSync(path.resolve(__dirname, '../components/ui/LiveProgressTicker.jsx'), 'utf8');
    const workbenchSrc = fs.readFileSync(path.resolve(__dirname, '../components/config/BacktestWorkbenchPanel.jsx'), 'utf8');
    const smartSrc = fs.readFileSync(path.resolve(__dirname, '../components/config/SmartAutoDiscoveryPanel.jsx'), 'utf8');
    const backtestSrc = fs.readFileSync(path.resolve(__dirname, '../components/BacktestPanel.jsx'), 'utf8');

    assert.ok(whatIfSrc.includes('<LiveProgressTicker'), 'WhatIfOverlayDrawer must render LiveProgressTicker');
    assert.ok(!whatIfSrc.includes('progress?.percent || 0'), 'WhatIfOverlayDrawer must not read legacy percent-only field');
    assert.ok(whatIfSrc.includes('WHAT_IF_SL_TYPES') && whatIfSrc.includes('WHAT_IF_TP_MODES'), 'WhatIfOverlayDrawer must adapt controls to strategy SL/TP modes');
    assert.ok(!whatIfSrc.includes('breakeven_trigger_r'), 'WhatIfOverlayDrawer must not stage non-existent breakeven_trigger_r SessionConfig key');
    assert.ok(whatIfSrc.includes('sm:hidden') && whatIfSrc.includes('hidden sm:block'), 'WhatIfOverlayDrawer must render mobile stacked cards to prevent table clipping');
    assert.ok(whatIfSrc.includes('<SmoothCollapse isOpen={isRunning}>'), 'WhatIfOverlayDrawer must animate ticker entrance/exit without CLS jump');

    assert.ok(tickerSrc.includes('[contain:layout_style]'), 'LiveProgressTicker must apply CSS layout containment to prevent CLS');
    assert.ok(tickerSrc.includes('selectAdaptiveTickerMessage'), 'LiveProgressTicker must use adaptive ticker pacing');

    assert.ok(workbenchSrc.includes('sessionAPI.backtestStream'), 'BacktestWorkbenchPanel must use streaming backtestStream');
    assert.ok(workbenchSrc.includes('<LiveProgressTicker'), 'BacktestWorkbenchPanel must render LiveProgressTicker');
    assert.ok(!workbenchSrc.includes('Math.random()'), 'BacktestWorkbenchPanel must not use fake Math.random progress timer');

    assert.ok(smartSrc.includes('smartOptimizerAPI.runStream'), 'SmartAutoDiscoveryPanel must use streaming runStream');
    assert.ok(smartSrc.includes('<LiveProgressTicker'), 'SmartAutoDiscoveryPanel must render LiveProgressTicker');
    assert.ok(smartSrc.includes('handleStopOptimization'), 'SmartAutoDiscoveryPanel must support cancellation');

    assert.ok(backtestSrc.includes('live-progress-shimmer'), 'BacktestPanel must animate shimmer on progress bar');
    assert.ok(backtestSrc.includes('animate-ticker-in'), 'BacktestPanel must animate ticker messages');
    assert.ok(backtestSrc.includes('selectAdaptiveTickerMessage'), 'BacktestPanel must use adaptive ticker pacing');
    assert.ok(backtestSrc.includes('[contain:layout_style]'), 'BacktestPanel progress container must enforce zero-CLS layout containment');
  });

  it('streams NDJSON optimizer progress frames via smartOptimizerAPI.runStream', async () => {
    const origFetch = globalThis.fetch;
    const progressFrames = [];
    const encoder = new TextEncoder();

    const chunks = [
      encoder.encode('{"type":"progress","phase":"preparing","pct":2,"iteration":0,"totalIterations":5,"validCount":0,"bestScore":null,"message":"Generating 5 strategy variations…"}\n'),
      encoder.encode('{"type":"progress","phase":"evaluating","pct":58,"iteration":3,"totalIterations":5,"candidateName":"EMA Cross","validCount":2,"bestScore":81.5,"message":"Testing 3/5 · EMA Cross"}\n'),
      encoder.encode('{"type":"result","data":{"testedCount":5,"topRecommendations":[],"executionTimeMs":950}}\n'),
    ];

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      body: {
        getReader() {
          let i = 0;
          return {
            async read() {
              if (i >= chunks.length) return { value: undefined, done: true };
              return { value: chunks[i++], done: false };
            },
            releaseLock() {},
          };
        },
      },
    });

    try {
      const data = await smartOptimizerAPI.runStream(
        { iterations: 5, days: 7, symbols: ['BTCUSDT'], baseConfig: {} },
        { onProgress: (f) => progressFrames.push(f) },
      );
      assert.equal(progressFrames.length, 2);
      assert.equal(progressFrames[1].pct, 58);
      assert.equal(progressFrames[1].bestScore, 81.5);
      assert.equal(data.testedCount, 5);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

const restartPanels = [
  ['SmartAutoDiscoveryPanel', 'handleStopOptimization', 'handleRunOptimization', 'runStream'],
  ['BacktestWorkbenchPanel', 'handleStopBacktest', 'handleRunBacktest', 'backtestStream'],
];

for (const [panel, stopName, runName, apiMethod] of restartPanels) {
  it(`${panel} keeps a restarted run visible and stoppable after a delayed abort`, async () => {
    const source = fs.readFileSync(path.resolve(__dirname, `../components/config/${panel}.jsx`), 'utf8');
    const extractHandler = (name) => {
      const start = source.indexOf(`  const ${name} = `);
      const end = source.indexOf('\n  };', start);
      assert.ok(start >= 0 && end > start, `Could not find ${name}`);
      return source.slice(start, end + '\n  };'.length);
    };

    const requests = [];
    const api = {
      [apiMethod](_payload, { signal, onProgress }) {
        return new Promise((resolve, reject) => requests.push({ signal, onProgress, resolve, reject }));
      },
    };
    let running = false;
    let progress = null;
    const context = {
      AbortController,
      abortControllerRef: { current: null },
      symbolsText: 'BTCUSDT',
      symbolText: 'BTCUSDT',
      iterations: 5,
      days: 7,
      startingBalance: 1000,
      useGlobalScanner: false,
      buildConfigToSave: () => ({}),
      setIsRunning: (value) => { running = value; },
      setLiveProgress: (value) => { progress = value; },
      setError: (error) => { assert.equal(error, null); },
      smartOptimizerAPI: api,
      sessionAPI: api,
      addAlert: undefined,
    };
    const { run, stop } = vm.runInNewContext(
      `${extractHandler(stopName)}\n${extractHandler(runName)}\n({ run: ${runName}, stop: ${stopName} });`,
      context,
    );

    const first = run();
    stop();
    assert.equal(requests[0].signal.aborted, true);

    const second = run();
    const frame = { pct: 42 };
    requests[1].onProgress(frame);
    const abort = Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    requests[0].reject(abort);
    await first;

    assert.equal(running, true);
    assert.equal(progress, frame);
    assert.equal(requests[1].signal.aborted, false);
    stop();
    assert.equal(requests[1].signal.aborted, true);
    requests[1].reject(abort);
    await second;

    const third = run();
    assert.equal(running, true);
    requests[2].resolve(null);
    await third;
    assert.equal(running, false);
    assert.equal(progress, null);
    assert.equal(context.abortControllerRef.current, null);
  });
}
