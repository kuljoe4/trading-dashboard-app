import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeHash,
  getViewFromHash,
  createNavigationHistory,
  safeDecodeURIComponent,
} from '../utils/navigation.js';

test('normalizeHash handles empty, bare #, trailing slashes, and cockpit aliases', () => {
  assert.equal(normalizeHash(''), '#/');
  assert.equal(normalizeHash('#'), '#/');
  assert.equal(normalizeHash('#/'), '#/');
  assert.equal(normalizeHash('#/dashboard'), '#/');
  assert.equal(normalizeHash('#/cockpit/'), '#/');
  assert.equal(normalizeHash('#/trades/'), '#/trades');
  assert.equal(normalizeHash('/history'), '#/history');
  assert.equal(normalizeHash('#/history/?session=abc'), '#/history?session=abc');
});

test('getViewFromHash parses all routes including encoded trade and strategy params', () => {
  assert.equal(getViewFromHash(''), 'cockpit');
  assert.equal(getViewFromHash('#'), 'cockpit');
  assert.equal(getViewFromHash('#/'), 'cockpit');
  assert.equal(getViewFromHash('#/trades/'), 'trades');
  assert.equal(getViewFromHash('#/history?session=123'), 'history');
  assert.equal(getViewFromHash('#/settings'), 'settings');
  assert.equal(getViewFromHash('#/trade/BTC%2FUSDT'), 'trade/BTC/USDT');
  assert.equal(getViewFromHash('#/strategy/Momentum%20V2'), 'strategy/Momentum V2');
  // Malformed percent-encoding should not throw
  assert.equal(safeDecodeURIComponent('%E0%A4%A'), '%E0%A4%A');
  assert.equal(getViewFromHash('#/trade/%E0%A4%A'), 'trade/%E0%A4%A');
});

test('createNavigationHistory tracks multi-step routes and pops back cleanly without leaving the app', () => {
  const nav = createNavigationHistory('#/');
  assert.equal(nav.canGoBack(), false);

  nav.record('#/trades');
  nav.record('#/trades'); // duplicate should not push twice
  nav.record('#/trade/BTCUSDT');
  assert.deepEqual(nav.getStack(), ['#/', '#/trades', '#/trade/BTCUSDT']);
  assert.equal(nav.canGoBack(), true);

  // Back from trade detail -> trades
  const back1 = nav.popBackTarget('#/trades');
  assert.equal(back1, '#/trades');
  // Simulated hashchange from back navigation should not re-push
  nav.record('#/trades');
  assert.deepEqual(nav.getStack(), ['#/', '#/trades']);

  // Back from trades -> overview
  const back2 = nav.popBackTarget('#/');
  assert.equal(back2, '#/');
  nav.record('#/');
  assert.deepEqual(nav.getStack(), ['#/']);
  assert.equal(nav.canGoBack(), false);
});

test('createNavigationHistory falls back gracefully on direct deep-link loads', () => {
  const nav = createNavigationHistory('#/trade/ETHUSDT');
  assert.equal(nav.canGoBack(), false);

  const target = nav.popBackTarget('#/trades');
  assert.equal(target, '#/trades');
  assert.deepEqual(nav.getStack(), ['#/trades']);
});
