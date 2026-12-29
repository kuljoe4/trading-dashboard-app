import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canUseBnfOrderLevels,
  fetchBnfScan,
  getBnfScanOrigin,
  runBnfClientUniverseScan,
  submitBnfPaperOrder,
} from '../utils/bnfUniverseClient.js';

const marketScan = {
  summary: { dataOrigin: 'market', totalScanned: 1 },
  candidates: [{ symbol: 'TEST', price: 100, slPrice: 98, targetPrice: 104 }],
  sectorGroups: [],
};
const payload = { symbol: 'TEST', entryPrice: 100, stopLossPrice: 98, targetPrice: 104, quantity: 1 };

test('BNF valid market-data response is retained; paper submission reaches only the mocked action', async () => {
  const params = { maPeriod: 25 };
  const result = await fetchBnfScan(async (query) => {
    assert.equal(query, params);
    return { data: marketScan };
  }, params);
  assert.equal(result, marketScan);
  assert.equal(getBnfScanOrigin(result), 'market');
  const calls = [];
  const response = await submitBnfPaperOrder(result, false, async (body) => {
    calls.push(body);
    return { data: { trade: { id: 'test-only' } } };
  }, payload);
  assert.deepEqual(calls, [payload]);
  assert.equal(response.data.trade.id, 'test-only');
});

test('BNF valid empty API result stays empty, with no fallback or paper request', async () => {
  const empty = { ...marketScan, candidates: [] };
  const result = await fetchBnfScan(async () => ({ data: empty }), {});
  assert.equal(result, empty);
  assert.equal(canUseBnfOrderLevels(result), false);
});

for (const [label, request] of [
  ['failed request', async () => { throw new Error('unavailable'); }],
  ['incorrect response shape', async () => ({ data: { candidates: {} } })],
  ['missing response', async () => undefined],
]) {
  test(`BNF ${label} produces explicitly synthetic data and cannot submit`, async () => {
    const result = await fetchBnfScan(request, { maPeriod: 25 });
    assert.ok(result.candidates.length > 0);
    assert.equal(result.summary.dataOrigin, 'synthetic');
    assert.equal(getBnfScanOrigin(result), 'synthetic');
    assert.equal(canUseBnfOrderLevels(result), false);
    let calls = 0;
    await assert.rejects(submitBnfPaperOrder(result, false, async () => { calls += 1; }, payload), /market-data scan/);
    assert.equal(calls, 0);
  });
}

test('BNF server-generated and untagged results are not considered market data', async () => {
  const synthetic = { ...marketScan, summary: { dataOrigin: 'synthetic' } };
  const untagged = { ...marketScan, summary: {} };
  const legacyLocal = { ...marketScan, summary: { source: 'local' } };
  for (const [candidate, origin] of [[synthetic, 'synthetic'], [untagged, 'unknown'], [legacyLocal, 'synthetic']]) {
    const result = await fetchBnfScan(async () => ({ data: candidate }), {});
    assert.equal(result, candidate);
    assert.equal(getBnfScanOrigin(result), origin);
    let calls = 0;
    await assert.rejects(submitBnfPaperOrder(result, false, async () => { calls += 1; }, payload), /market-data scan/);
    assert.equal(calls, 0);
  }
});

test('BNF retry clears demo status only on a market-data response and loading blocks stale orders', async () => {
  let failed = true;
  const request = async () => {
    if (failed) throw new Error('unavailable');
    return { data: marketScan };
  };
  assert.equal(canUseBnfOrderLevels(await fetchBnfScan(request, {})), false);
  failed = false;
  const recovered = await fetchBnfScan(request, {});
  assert.equal(canUseBnfOrderLevels(recovered, true), false);
  let calls = 0;
  const post = async () => { calls += 1; };
  await assert.rejects(submitBnfPaperOrder(recovered, true, post, payload), /market-data scan/);
  assert.equal(calls, 0);
  await submitBnfPaperOrder(recovered, false, post, payload);
  assert.equal(calls, 1);
});

test('BNF local generator is synthetic and the UI uses the same source guard for button and request', () => {
  assert.equal(getBnfScanOrigin(runBnfClientUniverseScan()), 'synthetic');
  const view = readFileSync(new URL('../views/BnfStrategyView.jsx', import.meta.url), 'utf8');
  assert.match(view, /Demo data: simulated prices and candles/);
  assert.match(view, /DEMO \(simulated prices\)/);
  assert.match(view, /disabled=\{submittingOrder \|\| !positionPlan\?\.valid \|\| !canSubmitPaperOrder\}/);
  assert.match(view, /submitBnfPaperOrder\(scanData, loading,/);
  assert.match(view, /scanRequestRef\.current === requestId/);
  const server = readFileSync(new URL('../../../dev-server/bnf-universe.ts', import.meta.url), 'utf8');
  assert.match(server, /dataOrigin: 'synthetic'/);
});
