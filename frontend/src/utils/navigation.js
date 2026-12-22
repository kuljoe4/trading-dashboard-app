/**
 * Reliable in-app hash navigation & back-stack manager.
 *
 * Avoids calling window.history.back() blindly (which can exit iframes, no-op on
 * direct loads, or collide with EngineSwitch's history.pushState entries).
 */

const MAX_STACK_SIZE = 50;

export function safeDecodeURIComponent(value) {
  if (typeof value !== 'string') return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function normalizeHash(rawHash) {
  if (typeof rawHash !== 'string') return '#/';
  const trimmed = rawHash.trim();
  if (!trimmed || trimmed === '#' || trimmed === '#/') return '#/';

  let withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  if (!withHash.startsWith('#/')) {
    withHash = `#/${withHash.slice(1)}`;
  }

  const [pathPart, queryPart] = withHash.split('?');
  let normalizedPath = pathPart.replace(/\/+$/, '') || '#/';
  if (normalizedPath === '#') normalizedPath = '#/';
  if (normalizedPath === '#/dashboard' || normalizedPath === '#/cockpit') {
    normalizedPath = '#/';
  }

  return queryPart ? `${normalizedPath}?${queryPart}` : normalizedPath;
}

export function getViewFromHash(rawHash) {
  const input =
    typeof rawHash === 'string'
      ? rawHash
      : typeof window !== 'undefined'
        ? window.location.hash
        : '#/';

  const normalized = normalizeHash(input);
  const [pathWithHash] = normalized.split('?');
  const path = pathWithHash.replace(/^#\/?/, '');

  if (!path || path === 'dashboard' || path === 'cockpit') {
    return 'cockpit';
  }

  if (path.startsWith('trade/')) {
    const id = safeDecodeURIComponent(path.slice('trade/'.length));
    return id ? `trade/${id}` : 'trades';
  }

  if (path.startsWith('strategy/')) {
    const label = safeDecodeURIComponent(path.slice('strategy/'.length));
    return label ? `strategy/${label}` : 'cockpit';
  }

  return path;
}

export function createNavigationHistory(initialHash = '#/') {
  const stack = [normalizeHash(initialHash)];
  let pendingTarget = null;

  const current = () => stack[stack.length - 1] || '#/';

  const record = (rawHash) => {
    const normalized = normalizeHash(rawHash);
    if (pendingTarget && normalized === pendingTarget) {
      pendingTarget = null;
      return current();
    }
    pendingTarget = null;
    if (stack[stack.length - 1] !== normalized) {
      stack.push(normalized);
      if (stack.length > MAX_STACK_SIZE) {
        stack.splice(0, stack.length - MAX_STACK_SIZE);
      }
    }
    return normalized;
  };

  const popBackTarget = (fallbackHash = '#/') => {
    const normalizedFallback = normalizeHash(fallbackHash);
    if (stack.length > 1) {
      const leaving = stack.pop();
      // Skip any accidental consecutive duplicates of the leaving route
      while (stack.length > 1 && stack[stack.length - 1] === leaving) {
        stack.pop();
      }
      const target = stack[stack.length - 1] || normalizedFallback;
      if (target !== leaving) {
        pendingTarget = target;
        return target;
      }
    }
    // No prior distinct in-app entry: reset stack to fallback
    stack.length = 0;
    stack.push(normalizedFallback);
    pendingTarget = normalizedFallback;
    return normalizedFallback;
  };

  const canGoBack = () => stack.length > 1;
  const getStack = () => [...stack];

  return {
    current,
    record,
    popBackTarget,
    canGoBack,
    getStack,
  };
}

let singletonHistory = null;
let trackerInstalled = false;

function getHistory() {
  if (!singletonHistory) {
    const initial = typeof window !== 'undefined' ? window.location.hash : '#/';
    singletonHistory = createNavigationHistory(initial);
  }
  return singletonHistory;
}

export function installNavigationTracker() {
  if (typeof window === 'undefined' || trackerInstalled) return () => {};
  trackerInstalled = true;
  const history = getHistory();
  history.record(window.location.hash);

  const onRouteSync = () => {
    history.record(window.location.hash);
  };

  window.addEventListener('hashchange', onRouteSync);
  window.addEventListener('popstate', onRouteSync);

  return () => {
    trackerInstalled = false;
    window.removeEventListener('hashchange', onRouteSync);
    window.removeEventListener('popstate', onRouteSync);
  };
}

export function navigateTo(hash) {
  const target = normalizeHash(hash);
  const history = getHistory();
  history.record(target);

  if (typeof window !== 'undefined') {
    const currentNormalized = normalizeHash(window.location.hash);
    if (currentNormalized !== target) {
      window.location.hash = target;
    } else if (window.location.hash !== target) {
      window.location.hash = target;
    }
  }
  return target;
}

export function goBack(fallbackHash = '#/') {
  const history = getHistory();
  const currentNormalized = typeof window !== 'undefined' ? normalizeHash(window.location.hash) : history.current();
  // Ensure stack reflects current location before popping (handles direct hash mutations)
  if (history.current() !== currentNormalized) {
    history.record(currentNormalized);
  }

  const target = history.popBackTarget(fallbackHash);
  if (typeof window !== 'undefined') {
    if (normalizeHash(window.location.hash) !== target) {
      window.location.hash = target;
    } else if (target !== normalizeHash(fallbackHash)) {
      window.location.hash = normalizeHash(fallbackHash);
    }
  }
  return target;
}

export function canGoBackInApp() {
  return getHistory().canGoBack();
}
