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
  formatEtaDuration,
} from '../utils/streamProgress.js';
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

  it('wires LiveProgressTicker and real NDJSON streaming across all simulation panels', () => {
    const whatIfSrc = fs.readFileSync(path.resolve(__dirname, '../components/WhatIfOverlayDrawer.jsx'), 'utf8');
    const workbenchSrc = fs.readFileSync(path.resolve(__dirname, '../components/config/BacktestWorkbenchPanel.jsx'), 'utf8');
    const smartSrc = fs.readFileSync(path.resolve(__dirname, '../components/config/SmartAutoDiscoveryPanel.jsx'), 'utf8');
    const backtestSrc = fs.readFileSync(path.resolve(__dirname, '../components/BacktestPanel.jsx'), 'utf8');

    assert.ok(whatIfSrc.includes('<LiveProgressTicker'), 'WhatIfOverlayDrawer must render LiveProgressTicker');
    assert.ok(!whatIfSrc.includes('progress?.percent || 0'), 'WhatIfOverlayDrawer must not read legacy percent-only field');

    assert.ok(workbenchSrc.includes('sessionAPI.backtestStream'), 'BacktestWorkbenchPanel must use streaming backtestStream');
    assert.ok(workbenchSrc.includes('<LiveProgressTicker'), 'BacktestWorkbenchPanel must render LiveProgressTicker');
    assert.ok(!workbenchSrc.includes('Math.random()'), 'BacktestWorkbenchPanel must not use fake Math.random progress timer');

    assert.ok(smartSrc.includes('smartOptimizerAPI.runStream'), 'SmartAutoDiscoveryPanel must use streaming runStream');
    assert.ok(smartSrc.includes('<LiveProgressTicker'), 'SmartAutoDiscoveryPanel must render LiveProgressTicker');
    assert.ok(smartSrc.includes('handleStopOptimization'), 'SmartAutoDiscoveryPanel must support cancellation');

    assert.ok(backtestSrc.includes('live-progress-shimmer'), 'BacktestPanel must animate shimmer on progress bar');
    assert.ok(backtestSrc.includes('animate-ticker-in'), 'BacktestPanel must animate ticker messages');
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
