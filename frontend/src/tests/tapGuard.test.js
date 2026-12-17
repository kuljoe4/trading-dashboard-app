import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTapGuardController, TAP_GUARD_DEFAULTS } from '../utils/tapGuard.js';
import { readFileOrModuleTree } from './_readModuleTree.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_SRC = path.resolve(__dirname, '..');

function createMockWindow({ scrollX = 0, scrollY = 0, selectionText = '' } = {}) {
  const listeners = new Map();
  const win = {
    scrollX,
    scrollY,
    document: {
      body: { nodeType: 1, tagName: 'BODY' },
      documentElement: { nodeType: 1, tagName: 'HTML', scrollLeft: scrollX, scrollTop: scrollY },
    },
    getSelection() {
      return {
        type: selectionText ? 'Range' : 'Caret',
        toString: () => selectionText,
      };
    },
    addEventListener(type, fn, opts) {
      listeners.set(type, { fn, opts });
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    _listeners: listeners,
    _setSelection(text) {
      selectionText = text;
    },
  };
  return win;
}

test('TapGuard: allows clean stationary touch tap and clean desktop mouse click', () => {
  let now = 1000;
  const win = createMockWindow();
  const guard = createTapGuardController({ now: () => now, windowRef: win });

  // Clean touch tap (< 8px movement, no scroll)
  guard.onTouchStart({ touches: [{ clientX: 120, clientY: 300 }], target: null });
  now += 40;
  guard.onTouchMove({ touches: [{ clientX: 123, clientY: 302 }] });
  now += 20;
  guard.onTouchEnd();
  now += 15;
  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), false);

  // Advance beyond touch compatibility window, test clean mouse click
  now += 1000;
  guard.onPointerDown({ pointerType: 'mouse', button: 0, clientX: 200, clientY: 200, target: null });
  now += 30;
  guard.onPointerMove({ pointerType: 'mouse', clientX: 202, clientY: 201 });
  now += 20;
  guard.onPointerUp({ pointerType: 'mouse' });
  now += 5;
  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), false);
});

test('TapGuard: blocks touch scroll/drag over card (> 8px) and suppresses delayed synthetic click', () => {
  let now = 2000;
  const win = createMockWindow();
  const guard = createTapGuardController({ now: () => now, windowRef: win });

  // Vertical swipe across StrategyCard (even at scroll top where scroll event might not fire)
  guard.onTouchStart({ touches: [{ clientX: 150, clientY: 400 }], target: null });
  now += 35;
  guard.onTouchMove({ touches: [{ clientX: 152, clientY: 382 }] }); // 18px vertical move
  now += 35;
  guard.onTouchEnd();

  // Immediate synthetic click
  now += 25;
  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), true);

  // Delayed synthetic click (iOS/Android 300ms click)
  now += 280;
  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), true);

  // After suppression + recent touch windows pass, next intentional tap succeeds
  now += TAP_GUARD_DEFAULTS.scrollClickSuppressMs + TAP_GUARD_DEFAULTS.recentTouchWindowMs;
  guard.onTouchStart({ touches: [{ clientX: 150, clientY: 400 }], target: null });
  now += 30;
  guard.onTouchEnd();
  now += 10;
  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), false);
});

test('TapGuard: blocks momentum-scroll catch tap (touchstart shortly after scroll with < 2px move)', () => {
  let now = 5000;
  const win = createMockWindow({ scrollY: 120 });
  const guard = createTapGuardController({ now: () => now, windowRef: win });

  // Page is coasting from momentum scroll
  guard.onScroll();
  win.scrollY = 180;
  now += 90;
  guard.onScroll();

  // User puts finger down on a StrategyCard 120ms later to stop scrolling without moving finger
  now += 120;
  guard.onTouchStart({ touches: [{ clientX: 180, clientY: 260 }], target: null });
  now += 45;
  guard.onTouchEnd();
  now += 10;

  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), true);
});

test('TapGuard: blocks touch gesture when nested scrollable container offset shifts during touch', () => {
  let now = 8000;
  const win = createMockWindow();
  const guard = createTapGuardController({ now: () => now, windowRef: win });

  const scrollContainer = {
    nodeType: 1,
    scrollHeight: 1200,
    clientHeight: 500,
    scrollWidth: 360,
    clientWidth: 360,
    scrollTop: 40,
    scrollLeft: 0,
    parentElement: win.document.body,
  };
  const cardChild = {
    nodeType: 1,
    scrollHeight: 80,
    clientHeight: 80,
    scrollWidth: 340,
    clientWidth: 340,
    parentElement: scrollContainer,
  };

  guard.onTouchStart({ touches: [{ clientX: 100, clientY: 200 }], target: cardChild });
  now += 25;
  // Scroll container shifted by 6px even if finger barely moved on viewport
  scrollContainer.scrollTop = 46;
  guard.onTouchEnd();
  now += 10;

  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), true);
});

test('TapGuard: blocks horizontal scroll inside overflow-x-auto chip rail', () => {
  let now = 9500;
  const win = createMockWindow();
  const guard = createTapGuardController({ now: () => now, windowRef: win });

  const chipRail = {
    nodeType: 1,
    scrollHeight: 40,
    clientHeight: 40,
    scrollWidth: 900,
    clientWidth: 340,
    scrollTop: 0,
    scrollLeft: 0,
    parentElement: win.document.body,
  };
  const chip = {
    nodeType: 1,
    scrollHeight: 34,
    clientHeight: 34,
    scrollWidth: 90,
    clientWidth: 90,
    parentElement: chipRail,
  };

  guard.onTouchStart({ touches: [{ clientX: 250, clientY: 120 }], target: chip });
  now += 30;
  chipRail.scrollLeft = 24;
  guard.onTouchMove({ touches: [{ clientX: 226, clientY: 120 }] });
  now += 20;
  guard.onTouchEnd();
  now += 10;

  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), true);
});

test('TapGuard: blocks multi-touch pinch, mouse drag, and active text selection', () => {
  let now = 12000;
  const win = createMockWindow();
  const guard = createTapGuardController({ now: () => now, windowRef: win });

  // Multi-touch pinch
  guard.onTouchStart({
    touches: [{ clientX: 100, clientY: 100 }, { clientX: 200, clientY: 200 }],
    target: null,
  });
  now += 40;
  guard.onTouchEnd();
  now += 10;
  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), true);

  // Desktop mouse drag (> 10px)
  now += 1500;
  guard.onPointerDown({ pointerType: 'mouse', button: 0, clientX: 100, clientY: 100, target: null });
  now += 40;
  guard.onPointerMove({ pointerType: 'mouse', clientX: 130, clientY: 105 });
  now += 20;
  guard.onPointerUp({ pointerType: 'mouse' });
  now += 5;
  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), true);

  // Clean mouse click while user has active Range text selection
  now += 500;
  win._setSelection('BTCUSDT');
  guard.onPointerDown({ pointerType: 'mouse', button: 0, clientX: 100, clientY: 100, target: null });
  now += 20;
  guard.onPointerUp({ pointerType: 'mouse' });
  now += 5;
  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), true);
});

test('TapGuard: preserves instant desktop mouse clicks after wheel scroll and keyboard activations', () => {
  let now = 20000;
  const win = createMockWindow({ scrollY: 300 });
  const guard = createTapGuardController({ now: () => now, windowRef: win });

  // Mouse wheel scroll on desktop
  guard.onScroll();
  win.scrollY = 420;
  now += 50;

  // Immediate mouse click after wheel scroll must NOT be blocked
  guard.onPointerDown({ pointerType: 'mouse', button: 0, clientX: 300, clientY: 300, target: null });
  now += 25;
  guard.onPointerUp({ pointerType: 'mouse' });
  now += 5;
  assert.equal(guard.shouldIgnoreTapClick({ detail: 1 }), false);

  // Keyboard Enter/Space activation (detail === 0) must NOT be blocked
  assert.equal(guard.shouldIgnoreTapClick({ detail: 0 }), false);
});

test('TapGuard: install attaches passive capture listeners and cleanup removes all of them', () => {
  const win = createMockWindow();
  const guard = createTapGuardController({ windowRef: win });
  const cleanup = guard.install();

  for (const evt of ['scroll', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    const entry = win._listeners.get(evt);
    assert.ok(entry, `Expected ${evt} listener to be attached`);
    assert.equal(entry.opts.capture, true);
    assert.equal(entry.opts.passive, true);
  }

  cleanup();
  assert.equal(win._listeners.size, 0);
});

test('Regression: global tap guard is booted in main.jsx and wired across all scroll-exposed interactive cards/rows', () => {
  const mainSrc = fs.readFileSync(path.join(FRONTEND_SRC, 'main.jsx'), 'utf8');
  assert.match(mainSrc, /installGlobalTapGuard\(/, 'main.jsx must install the global tap guard on boot');

  const guardedFiles = [
    'views/DashboardView.jsx',
    'views/HistoryView.jsx',
    'views/StrategyDetailView.jsx',
    'components/ActiveTradeCard.jsx',
    'components/ConfigModal.jsx',
    'components/BacktestPanel.jsx',
    'components/DecisionLog.jsx',
    'components/ApiHealthWidget.jsx',
    'components/Analytics.jsx',
    'components/TradeSelectivityCard.jsx',
    'components/ui/tooltip.jsx',
  ];

  for (const relPath of guardedFiles) {
    const content = readFileOrModuleTree(path.join(FRONTEND_SRC, relPath));
    assert.match(
      content,
      /shouldIgnoreTapClick\(/,
      `${relPath} must guard scroll-exposed clickable elements with shouldIgnoreTapClick`
    );
  }

  // Verify TooltipProvider dismisses tooltips on scroll
  const tooltipSrc = fs.readFileSync(path.join(FRONTEND_SRC, 'components/ui/tooltip.jsx'), 'utf8');
  assert.match(tooltipSrc, /addEventListener\(['"]scroll['"]/, 'TooltipProvider must dismiss tooltips on scroll');
});
