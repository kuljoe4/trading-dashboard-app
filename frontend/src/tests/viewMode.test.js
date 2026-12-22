import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VIEW_MODE_STORAGE_KEY,
  VIEW_MODES,
  normalizeViewMode,
  getViewModeMeta,
  getViewReductionPct,
  loadViewMode,
  saveViewMode,
  getNextViewMode,
  isSimplifiedMode,
  isCuratedMode,
  isReducedMode,
} from '../utils/viewMode.js';

function createMockStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

test('VIEW_MODES defines all 6 progressive density levels (95%, 90%, 70%, 50%, 25%, Full)', () => {
  const pcts = VIEW_MODES.map((m) => m.reductionPct);
  assert.deepEqual(pcts, [95, 90, 70, 50, 25, 0]);
  assert.deepEqual(
    VIEW_MODES.map((m) => m.id),
    ['minimal', 'clean', 'focused', 'balanced', 'streamlined', 'full']
  );
});

test('normalizeViewMode handles canonical IDs, percentage aliases, and invalid fallbacks', () => {
  assert.equal(normalizeViewMode('minimal'), 'minimal');
  assert.equal(normalizeViewMode('95%'), 'minimal');
  assert.equal(normalizeViewMode('clean'), 'clean');
  assert.equal(normalizeViewMode('90'), 'clean');
  assert.equal(normalizeViewMode('focused'), 'focused');
  assert.equal(normalizeViewMode('70%'), 'focused');
  assert.equal(normalizeViewMode('balanced'), 'balanced');
  assert.equal(normalizeViewMode('50%'), 'balanced');
  assert.equal(normalizeViewMode('streamlined'), 'streamlined');
  assert.equal(normalizeViewMode('25%'), 'streamlined');
  assert.equal(normalizeViewMode('full'), 'full');
  assert.equal(normalizeViewMode('0%'), 'full');
  assert.equal(normalizeViewMode('unknown', 'focused'), 'focused');
  assert.equal(normalizeViewMode(null, 'full'), 'full');
});

test('tier helpers classify simplified (70/90/95%), curated (25/50%), and reduced modes accurately', () => {
  for (const id of ['minimal', 'clean', 'focused']) {
    assert.equal(isSimplifiedMode(id), true);
    assert.equal(isCuratedMode(id), false);
    assert.equal(isReducedMode(id), true);
  }
  for (const id of ['balanced', 'streamlined']) {
    assert.equal(isSimplifiedMode(id), false);
    assert.equal(isCuratedMode(id), true);
    assert.equal(isReducedMode(id), true);
  }
  assert.equal(isSimplifiedMode('full'), false);
  assert.equal(isCuratedMode('full'), false);
  assert.equal(isReducedMode('full'), false);
  assert.equal(getViewReductionPct('focused'), 70);
  assert.equal(getViewReductionPct('balanced'), 50);
  assert.equal(getViewReductionPct('streamlined'), 25);
  assert.equal(getViewModeMeta('balanced').shortLabel, '50%');
});

test('getNextViewMode cycles cleanly through all 6 modes and wraps back to full', () => {
  const visited = ['full'];
  let curr = 'full';
  for (let i = 0; i < 6; i++) {
    curr = getNextViewMode(curr);
    visited.push(curr);
  }
  assert.deepEqual(visited, [
    'full',
    'streamlined',
    'balanced',
    'focused',
    'clean',
    'minimal',
    'full',
  ]);
});

test('saveViewMode & loadViewMode persist across reloads and update document attribute', () => {
  const prevStorage = globalThis.localStorage;
  const prevDoc = globalThis.document;
  const attrs = {};
  globalThis.localStorage = createMockStorage();
  globalThis.document = {
    documentElement: {
      setAttribute: (k, v) => { attrs[k] = v; },
    },
  };

  try {
    assert.equal(loadViewMode(), 'full');
    for (const mode of ['streamlined', 'balanced', 'focused', 'clean', 'minimal', 'full']) {
      saveViewMode(mode);
      assert.equal(globalThis.localStorage.getItem(VIEW_MODE_STORAGE_KEY), mode);
      assert.equal(loadViewMode(), mode);
      assert.equal(attrs['data-view-mode'], mode);
    }
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.document = prevDoc;
  }
});
