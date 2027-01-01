import '../store/mock-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createResumeBarrier } from '../utils/resumeSyncGuard.js';
import { useTradingStore } from '../store/trading.js';

test('unversioned status queued immediately before wake cannot release the resume barrier', () => {
  const barrier = createResumeBarrier({ maxBarrierMs: 2200 });
  barrier.shouldAcceptFrame({ type: 'status', _serverTs: 1000, _seq: 1 }, 1000);
  const seq = barrier.beginResume(4000);
  assert.equal(barrier.shouldAcceptFrame({ type: 'status', _serverTs: 3990, _seq: 2 }, 4005).accept, false);
  assert.equal(barrier.getState().pendingResumeSeq, seq);
  assert.equal(barrier.shouldAcceptFrame({ type: 'tick', _serverTs: 3995, _seq: 3 }, 4006).accept, false);
  assert.equal(barrier.shouldAcceptFrame({ type: 'status', _resumeSeq: seq, _serverTs: 4010, _seq: 4 }, 4010).accept, true);
  assert.equal(barrier.getState().pendingResumeSeq, null);
});

test('stale echoed snapshot does not unlock a new resume, even with a matching sequence', () => {
  const barrier = createResumeBarrier();
  barrier.shouldAcceptFrame({ type: 'status', _serverTs: 5000, _seq: 50 }, 5000);
  const seq = barrier.beginResume(5100);
  assert.equal(barrier.shouldAcceptFrame({ type: 'status', _resumeSeq: seq, _serverTs: 4900, _seq: 49 }, 5101).accept, false);
  assert.equal(barrier.getState().pendingResumeSeq, seq);
  assert.equal(barrier.shouldAcceptFrame({ type: 'tick', _serverTs: 5001, _seq: 51 }, 5102).accept, false);
});

test('a late previous resume echo cannot replace a newer accepted resume snapshot', () => {
  const barrier = createResumeBarrier();
  const first = barrier.beginResume(1000);
  const next = barrier.beginResume(2000);
  assert.equal(barrier.shouldAcceptFrame({ type: 'status', _resumeSeq: next, _serverTs: 2010, _seq: 10 }, 2010).accept, true);
  assert.equal(barrier.shouldAcceptFrame({ type: 'status', _resumeSeq: first, _serverTs: 2020, _seq: 11 }, 2020).accept, false);
});

test('REST response begun before wake cannot end synchronization or override a newer resume', () => {
  const barrier = createResumeBarrier();
  barrier.shouldAcceptFrame({ type: 'status', _serverTs: 1000, _seq: 1 }, 1000);
  const seq = barrier.beginResume(2000);
  assert.equal(barrier.shouldAcceptRestStatus({ reqStartedAt: 1500, serverTs: 2100, lastAuthoritativeUpdateTs: 1000 }), false);
  assert.equal(barrier.getState().pendingResumeSeq, seq);
  assert.equal(barrier.shouldAcceptFrame({ type: 'status', _resumeSeq: seq, _serverTs: 2200, _seq: 2 }, 2200).accept, true);
  assert.equal(barrier.shouldAcceptRestStatus({ reqStartedAt: 1500, serverTs: 2300, lastAuthoritativeUpdateTs: 2200 }), false);
  assert.equal(barrier.shouldAcceptRestStatus({ reqStartedAt: 2400, serverTs: 2500, lastAuthoritativeUpdateTs: 2200 }), true);
});

test('resume event followed by visibility effect does not reset syncing or send duplicate activation', () => {
  const prev = globalThis.WebSocket;
  globalThis.WebSocket = class { static OPEN = 1 };
  const sent = [];
  const ws = { readyState: 1, send: (raw) => sent.push(JSON.parse(raw)), close() {} };
  try {
    useTradingStore.setState({ ws, sessionActive: true, isThrottled: false, isSyncingOnResume: false, wsStatus: 'live' });
    useTradingStore.getState().setThrottled(true);
    useTradingStore.getState().setThrottled(false, { forceResync: true, reason: 'resume' });
    const countAfterWake = sent.length;
    assert.equal(useTradingStore.getState().isSyncingOnResume, true);
    useTradingStore.getState().setThrottled(false);
    assert.equal(useTradingStore.getState().isSyncingOnResume, true);
    assert.equal(sent.length, countAfterWake);
    useTradingStore.setState({ isSyncingOnResume: false });
    useTradingStore.getState().setThrottled(false, { forceResync: true, reason: 'pageshow' });
    assert.equal(useTradingStore.getState().isSyncingOnResume, false);
    assert.equal(sent.length, countAfterWake);
  } finally {
    useTradingStore.getState().setThrottled(true);
    useTradingStore.getState().disconnectWS();
    globalThis.WebSocket = prev;
  }
});

test('a superseded socket cannot clear the current connection on delayed close or publish old values', () => {
  const origWebSocket = globalThis.WebSocket;
  const origWindow = globalThis.window;
  globalThis.window = { location: { protocol: 'https:', hostname: 'localhost', host: 'localhost:3000' } };
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    send() {}
    close() {}
  };
  try {
    useTradingStore.setState({ ws: null, wsStatus: 'offline', sessionActive: true, isThrottled: false, balance: 1234 });
    useTradingStore.getState().connectWS();
    const old = useTradingStore.getState().ws;
    useTradingStore.setState({ ws: null });
    useTradingStore.getState().connectWS();
    const current = useTradingStore.getState().ws;
    assert.notEqual(old, current);
    old.onmessage({ data: JSON.stringify({ type: 'balance_update', balance: 42 }) });
    assert.equal(useTradingStore.getState().balance, 1234);
    old.onclose({ code: 1000 });
    assert.equal(useTradingStore.getState().ws, current);
  } finally {
    useTradingStore.getState().disconnectWS();
    globalThis.WebSocket = origWebSocket;
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
  }
});
