import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BNF_CRYPTO_UNIVERSE,
  clearBnfLiveCandleCache,
  fetchLiveBnfCryptoScan,
  getBnfCacheExpiryMs,
  parseBinanceKlineRows,
} from '../../../backend/node/src/engine/bnf-live-scanner.util.ts';

function makeKlineRows(count = 60, startMs = 1_700_000_000_000, stepMs = 86400_000, base = 100) {
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const openTime = startMs + i * stepMs;
    const drop = i >= count - 5 ? 0.72 : 1.0;
    const close = Number((base * drop).toFixed(4));
    const open = Number((close * 1.01).toFixed(4));
    const high = Number((Math.max(open, close) * 1.015).toFixed(4));
    const low = Number((Math.min(open, close) * 0.94).toFixed(4));
    const volume = i === count - 2 ? 4000 : 1000;
    const closeTime = openTime + stepMs - 1;
    rows.push([openTime, String(open), String(high), String(low), String(close), String(volume), closeTime]);
  }
  return rows;
}

function makeMockResponse(body, { status = 200, weight = 10 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => (String(name).toLowerCase() === 'x-mbx-used-weight-1m' ? String(weight) : null),
    },
    json: async () => body,
  };
}

test('parseBinanceKlineRows filters invalid rows and tags closed candles accurately', () => {
  const rows = makeKlineRows(5, 1_000_000, 3600_000, 50);
  rows.push(['bad', '0', '0', '0', '0', '0', 0]);
  const parsed = parseBinanceKlineRows(rows, 1_000_000 + 3600_000 * 4 + 10);
  assert.equal(parsed.length, 5);
  assert.equal(parsed[0].isClosed, true);
  assert.equal(parsed[4].isClosed, false);
});

test('getBnfCacheExpiryMs caps expiry at the timeframe TTL and next candle boundary', () => {
  const now = 1_700_000_000_000;
  const expiry1h = getBnfCacheExpiryMs('1h', now);
  assert.ok(expiry1h > now);
  assert.ok(expiry1h - now <= 5 * 60_000);
});

test('fetchLiveBnfCryptoScan caches candles across filter changes and supports explicit refresh', async () => {
  clearBnfLiveCandleCache();
  let calls = 0;
  const nowMs = 1_700_000_000_000 + 60 * 86400_000;
  const rows = makeKlineRows(60, 1_700_000_000_000, 86400_000, 120);
  const fetchImpl = async (url) => {
    assert.match(String(url), /^https:\/\/fapi\.binance\.com\/fapi\/v1\/klines\?/);
    calls += 1;
    return makeMockResponse(rows, { status: 200, weight: 20 });
  };

  const first = await fetchLiveBnfCryptoScan({ maPeriod: 25, timeframe: '1d' }, { fetchImpl, delayMs: 0, nowMs });
  assert.equal(first.summary.dataOrigin, 'market');
  assert.equal(first.summary.cached, false);
  assert.equal(first.candidates.length, BNF_CRYPTO_UNIVERSE.length);
  assert.equal(calls, BNF_CRYPTO_UNIVERSE.length);

  // Changing threshold/RVOL/MA within cached bar count makes 0 additional REST calls
  const second = await fetchLiveBnfCryptoScan({ maPeriod: 20, minRvol: 2.0, timeframe: '1d' }, { fetchImpl, delayMs: 0, nowMs: nowMs + 1000 });
  assert.equal(second.summary.dataOrigin, 'market');
  assert.equal(second.summary.cached, true);
  assert.equal(second.summary.restRequestsMade, 0);
  assert.equal(calls, BNF_CRYPTO_UNIVERSE.length);

  // Explicit refresh bypasses cache
  const third = await fetchLiveBnfCryptoScan({ maPeriod: 25, timeframe: '1d', refresh: true }, { fetchImpl, delayMs: 0, nowMs: nowMs + 2000 });
  assert.equal(third.summary.cached, false);
  assert.equal(calls, BNF_CRYPTO_UNIVERSE.length * 2);
});

test('fetchLiveBnfCryptoScan prefers RAM buffer for 0 REST weight and respects skip/rate-limit guards', async () => {
  clearBnfLiveCandleCache();
  let calls = 0;
  const rows = parseBinanceKlineRows(makeKlineRows(60), 1_700_000_000_000 + 70 * 86400_000);
  const fetchImpl = async () => {
    calls += 1;
    return makeMockResponse(makeKlineRows(60), { status: 451 });
  };

  // RAM-first hit makes zero HTTP calls
  const ramResult = await fetchLiveBnfCryptoScan(
    { maPeriod: 25, timeframe: '1d' },
    {
      fetchImpl,
      delayMs: 0,
      getBufferedCandles: () => rows,
    },
  );
  assert.equal(calls, 0);
  assert.equal(ramResult.summary.ramHits, BNF_CRYPTO_UNIVERSE.length);
  assert.equal(ramResult.summary.dataOrigin, 'market');

  // Geo-restricted (HTTP 451) aborts on first failure and rejects with 503 (never fakes market data)
  await assert.rejects(
    fetchLiveBnfCryptoScan({ maPeriod: 25, timeframe: '1d' }, { fetchImpl, delayMs: 0 }),
    (err) => err.statusCode === 503 && /geo-restricted/i.test(err.message),
  );
  assert.equal(calls, 1);

  // shouldSkipRestFetch aborts before making any HTTP calls
  calls = 0;
  await assert.rejects(
    fetchLiveBnfCryptoScan(
      { maPeriod: 25, timeframe: '1d' },
      { fetchImpl, delayMs: 0, shouldSkipRestFetch: () => 'API weight >= 70%' },
    ),
    (err) => err.statusCode === 503 && /70%/.test(err.message),
  );
  assert.equal(calls, 0);
});

test('BnfStrategyView defaults to opt-in demo mode and NestJS controller exposes /api/bnf', () => {
  const view = readFileSync(new URL('../views/BnfStrategyView.jsx', import.meta.url), 'utf8');
  assert.match(view, /useState\('demo'\)/);
  assert.match(view, /Live Crypto/);
  assert.match(view, /Scan Live Crypto/);
  const ctrl = readFileSync(new URL('../../../backend/node/src/trading/bnf.controller.ts', import.meta.url), 'utf8');
  assert.match(ctrl, /@Controller\('api\/bnf'\)/);
  assert.match(ctrl, /@UseGuards\(ApiKeyGuard\)/);
  assert.match(ctrl, /@Get\('scan'\)/);
  assert.match(ctrl, /@Post\('paper-order'\)/);
});
