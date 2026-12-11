/**
 * Global touch/scroll gesture guard to prevent accidental click/navigation firing
 * when users scroll over large interactive cards/rows or touch to halt momentum scroll.
 */

export const TAP_GUARD_DEFAULTS = Object.freeze({
  touchMoveThresholdPx: 8,
  mouseDragThresholdPx: 10,
  scrollDeltaThresholdPx: 2,
  momentumScrollGuardMs: 280,
  scrollClickSuppressMs: 450,
  recentScrollGuardMs: 220,
  recentTouchWindowMs: 650,
});

function findScrollableAncestor(node, win) {
  if (!node || typeof node !== 'object') return null;
  const doc = win?.document || (typeof document !== 'undefined' ? document : null);
  let cur = node.nodeType === 1 ? node : node.parentElement;
  while (cur && cur !== doc?.body && cur !== doc?.documentElement) {
    if (
      typeof cur.scrollHeight === 'number' &&
      typeof cur.clientHeight === 'number' &&
      (cur.scrollHeight > cur.clientHeight + 1 || cur.scrollWidth > cur.clientWidth + 1)
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function getWindowScroll(win) {
  if (!win) return { x: 0, y: 0 };
  const docEl = win.document?.documentElement;
  return {
    x: Number(win.scrollX ?? win.pageXOffset ?? docEl?.scrollLeft ?? 0) || 0,
    y: Number(win.scrollY ?? win.pageYOffset ?? docEl?.scrollTop ?? 0) || 0,
  };
}

function getScrollOffset(el) {
  if (!el) return { x: 0, y: 0 };
  return {
    x: Number(el.scrollLeft ?? 0) || 0,
    y: Number(el.scrollTop ?? 0) || 0,
  };
}

function hasActiveTextSelection(win) {
  try {
    const sel = win?.getSelection?.();
    if (!sel) return false;
    if (sel.type && sel.type !== 'Range') return false;
    return String(sel.toString?.() || '').trim().length > 0;
  } catch {
    return false;
  }
}

export function createTapGuardController(options = {}) {
  const cfg = { ...TAP_GUARD_DEFAULTS, ...options };
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const winRef = options.windowRef !== undefined
    ? options.windowRef
    : (typeof window !== 'undefined' ? window : null);

  let lastScrollTs = -Infinity;
  let lastTouchTs = -Infinity;
  let lastTouchEndTs = -Infinity;
  let suppressClickUntilTs = -Infinity;

  const gesture = {
    active: false,
    source: null, // 'touch' | 'pointer-touch' | 'mouse'
    isTouch: false,
    startX: 0,
    startY: 0,
    maxMove: 0,
    startScrollX: 0,
    startScrollY: 0,
    scrollAncestor: null,
    startAncestorScrollX: 0,
    startAncestorScrollY: 0,
    scrolledDuringGesture: false,
    wasScrollingAtStart: false,
    multiTouch: false,
  };

  const didScrollMoveSinceStart = () => {
    const curWin = getWindowScroll(winRef);
    if (
      Math.abs(curWin.y - gesture.startScrollY) > cfg.scrollDeltaThresholdPx ||
      Math.abs(curWin.x - gesture.startScrollX) > cfg.scrollDeltaThresholdPx
    ) {
      return true;
    }
    if (gesture.scrollAncestor) {
      const curAnc = getScrollOffset(gesture.scrollAncestor);
      if (
        Math.abs(curAnc.y - gesture.startAncestorScrollY) > cfg.scrollDeltaThresholdPx ||
        Math.abs(curAnc.x - gesture.startAncestorScrollX) > cfg.scrollDeltaThresholdPx
      ) {
        return true;
      }
    }
    return false;
  };

  const beginGesture = ({ source, isTouch, x, y, target, multiTouch = false }) => {
    const now = nowFn();
    const winScroll = getWindowScroll(winRef);
    const ancestor = findScrollableAncestor(target, winRef);
    const ancScroll = getScrollOffset(ancestor);

    gesture.active = true;
    gesture.source = source;
    gesture.isTouch = isTouch;
    gesture.startX = x;
    gesture.startY = y;
    gesture.maxMove = 0;
    gesture.startScrollX = winScroll.x;
    gesture.startScrollY = winScroll.y;
    gesture.scrollAncestor = ancestor;
    gesture.startAncestorScrollX = ancScroll.x;
    gesture.startAncestorScrollY = ancScroll.y;
    gesture.scrolledDuringGesture = false;
    gesture.wasScrollingAtStart = isTouch && (now - lastScrollTs) < cfg.momentumScrollGuardMs;
    gesture.multiTouch = multiTouch;

    if (isTouch) {
      lastTouchTs = now;
    } else {
      suppressClickUntilTs = -Infinity;
    }
  };

  const updateMove = (x, y) => {
    if (!gesture.active) return;
    const dist = Math.hypot(x - gesture.startX, y - gesture.startY);
    if (dist > gesture.maxMove) {
      gesture.maxMove = dist;
    }
    if (didScrollMoveSinceStart()) {
      gesture.scrolledDuringGesture = true;
    }
  };

  const endGesture = (cancelled = false) => {
    if (!gesture.active) return;
    const now = nowFn();
    if (didScrollMoveSinceStart()) {
      gesture.scrolledDuringGesture = true;
    }

    if (gesture.isTouch) {
      lastTouchEndTs = now;
      lastTouchTs = now;
      const wasScrollOrDrag =
        cancelled ||
        gesture.scrolledDuringGesture ||
        gesture.wasScrollingAtStart ||
        gesture.multiTouch ||
        gesture.maxMove > cfg.touchMoveThresholdPx ||
        (now - lastScrollTs) < 120;

      if (wasScrollOrDrag) {
        suppressClickUntilTs = Math.max(suppressClickUntilTs, now + cfg.scrollClickSuppressMs);
      }
    } else if (cancelled || gesture.scrolledDuringGesture || gesture.maxMove > cfg.mouseDragThresholdPx) {
      suppressClickUntilTs = Math.max(suppressClickUntilTs, now + 200);
    }

    gesture.active = false;
  };

  const onScroll = () => {
    const now = nowFn();
    lastScrollTs = now;
    if (gesture.active) {
      gesture.scrolledDuringGesture = true;
      if (gesture.isTouch) {
        suppressClickUntilTs = Math.max(suppressClickUntilTs, now + cfg.scrollClickSuppressMs);
      }
    }
  };

  const onTouchStart = (e) => {
    const touch = e?.touches?.[0] || e?.changedTouches?.[0];
    if (!touch) return;
    const multiTouch = Boolean(e?.touches && e.touches.length > 1);
    if (multiTouch && gesture.active) {
      gesture.multiTouch = true;
      return;
    }
    beginGesture({
      source: 'touch',
      isTouch: true,
      x: touch.clientX,
      y: touch.clientY,
      target: e.target,
      multiTouch,
    });
  };

  const onTouchMove = (e) => {
    if (!gesture.active || !gesture.isTouch) return;
    if (e?.touches && e.touches.length > 1) {
      gesture.multiTouch = true;
    }
    const touch = e?.touches?.[0] || e?.changedTouches?.[0];
    if (touch) {
      updateMove(touch.clientX, touch.clientY);
    }
  };

  const onTouchEnd = () => {
    if (gesture.source === 'touch') {
      endGesture(false);
    }
  };

  const onTouchCancel = () => {
    if (gesture.source === 'touch') {
      endGesture(true);
    }
  };

  const onPointerDown = (e) => {
    if (!e) return;
    const now = nowFn();
    const isTouchPointer = e.pointerType === 'touch';
    if (isTouchPointer) {
      // Avoid resetting gesture already started by touchstart on the same tap
      if (gesture.active && gesture.source === 'touch') return;
      beginGesture({
        source: 'pointer-touch',
        isTouch: true,
        x: e.clientX,
        y: e.clientY,
        target: e.target,
      });
      return;
    }
    // Ignore browser compatibility mouse pointerdown synthesized right after a touch event
    if (now - lastTouchTs < cfg.recentTouchWindowMs) return;
    if (e.button !== undefined && e.button !== 0) return;
    beginGesture({
      source: 'mouse',
      isTouch: false,
      x: e.clientX,
      y: e.clientY,
      target: e.target,
    });
  };

  const onPointerMove = (e) => {
    if (!e || !gesture.active) return;
    if (gesture.source === 'touch' && e.pointerType === 'touch') {
      updateMove(e.clientX, e.clientY);
      return;
    }
    if (gesture.source === 'pointer-touch' && e.pointerType === 'touch') {
      updateMove(e.clientX, e.clientY);
      return;
    }
    if (gesture.source === 'mouse' && e.pointerType !== 'touch') {
      updateMove(e.clientX, e.clientY);
    }
  };

  const onPointerUp = (e) => {
    if (!e || !gesture.active) return;
    if (gesture.source === 'pointer-touch' && e.pointerType === 'touch') {
      endGesture(false);
    } else if (gesture.source === 'mouse' && e.pointerType !== 'touch') {
      endGesture(false);
    }
  };

  const onPointerCancel = (e) => {
    if (!e || !gesture.active) return;
    if (gesture.source === 'pointer-touch' || gesture.source === 'mouse') {
      endGesture(true);
    }
  };

  const shouldIgnoreTapClick = (event) => {
    if (event?.defaultPrevented) return true;
    const now = nowFn();
    const isRecentTouch =
      gesture.isTouch ||
      (now - lastTouchTs) < cfg.recentTouchWindowMs ||
      (now - lastTouchEndTs) < cfg.recentTouchWindowMs;

    // Allow keyboard activations (Enter/Space on native <button>) when not part of a touch sequence
    if (event && event.detail === 0 && !isRecentTouch) {
      return false;
    }

    if (now < suppressClickUntilTs) {
      return true;
    }

    if (gesture.active && didScrollMoveSinceStart()) {
      gesture.scrolledDuringGesture = true;
    }

    if (isRecentTouch) {
      if (
        gesture.scrolledDuringGesture ||
        gesture.wasScrollingAtStart ||
        gesture.multiTouch ||
        gesture.maxMove > cfg.touchMoveThresholdPx ||
        (now - lastScrollTs) < cfg.recentScrollGuardMs
      ) {
        return true;
      }
    } else {
      if (gesture.scrolledDuringGesture || gesture.maxMove > cfg.mouseDragThresholdPx) {
        return true;
      }
    }

    if (hasActiveTextSelection(winRef)) {
      return true;
    }

    return false;
  };

  let installed = false;
  const install = () => {
    if (installed || !winRef || typeof winRef.addEventListener !== 'function') return () => {};
    installed = true;
    const opts = { capture: true, passive: true };
    winRef.addEventListener('scroll', onScroll, opts);
    winRef.addEventListener('touchstart', onTouchStart, opts);
    winRef.addEventListener('touchmove', onTouchMove, opts);
    winRef.addEventListener('touchend', onTouchEnd, opts);
    winRef.addEventListener('touchcancel', onTouchCancel, opts);
    winRef.addEventListener('pointerdown', onPointerDown, opts);
    winRef.addEventListener('pointermove', onPointerMove, opts);
    winRef.addEventListener('pointerup', onPointerUp, opts);
    winRef.addEventListener('pointercancel', onPointerCancel, opts);

    return () => {
      if (!installed) return;
      installed = false;
      winRef.removeEventListener('scroll', onScroll, opts);
      winRef.removeEventListener('touchstart', onTouchStart, opts);
      winRef.removeEventListener('touchmove', onTouchMove, opts);
      winRef.removeEventListener('touchend', onTouchEnd, opts);
      winRef.removeEventListener('touchcancel', onTouchCancel, opts);
      winRef.removeEventListener('pointerdown', onPointerDown, opts);
      winRef.removeEventListener('pointermove', onPointerMove, opts);
      winRef.removeEventListener('pointerup', onPointerUp, opts);
      winRef.removeEventListener('pointercancel', onPointerCancel, opts);
    };
  };

  return {
    install,
    onScroll,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    shouldIgnoreTapClick,
  };
}

let singletonController = null;

function getSingletonController() {
  if (!singletonController) {
    singletonController = createTapGuardController();
    singletonController.install();
  }
  return singletonController;
}

export function installGlobalTapGuard() {
  return getSingletonController().install();
}

export function shouldIgnoreTapClick(event) {
  return getSingletonController().shouldIgnoreTapClick(event);
}

export function guardTapClick(handler) {
  return (event, ...args) => {
    if (shouldIgnoreTapClick(event)) {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      return;
    }
    return handler?.(event, ...args);
  };
}
