export const VIEW_MODE_STORAGE_KEY = 'momentum_view_mode';

export const VIEW_MODES = [
  {
    id: 'minimal',
    label: '95% Less',
    shortLabel: '95%',
    name: 'Minimal',
    reductionPct: 95,
    tier: 'simplified',
    description: 'Pure numbers, symbols, and 1-word actions',
  },
  {
    id: 'clean',
    label: '90% Less',
    shortLabel: '90%',
    name: 'Clean',
    reductionPct: 90,
    tier: 'simplified',
    description: 'Essential figures, prices, and strategies — no filler words',
  },
  {
    id: 'focused',
    label: '70% Less',
    shortLabel: '70%',
    name: 'Focused',
    reductionPct: 70,
    tier: 'simplified',
    description: 'Short labels, risk cap, win rates, and quick filters',
  },
  {
    id: 'balanced',
    label: '50% Less',
    shortLabel: '50%',
    name: 'Balanced',
    reductionPct: 50,
    tier: 'curated',
    description: 'Cards stripped of sub-lines, micro-badges, and footers',
  },
  {
    id: 'streamlined',
    label: '25% Less',
    shortLabel: '25%',
    name: 'Streamlined',
    reductionPct: 25,
    tier: 'curated',
    description: 'Full layout minus helper text, copy icons, and extra tags',
  },
  {
    id: 'full',
    label: 'Full',
    shortLabel: 'Full',
    name: 'Full',
    reductionPct: 0,
    tier: 'full',
    description: 'All metrics, labels, charts, and diagnostics',
  },
];

const VALID_VIEW_MODES = new Set(VIEW_MODES.map((m) => m.id));
const MODE_BY_ID = Object.fromEntries(VIEW_MODES.map((m) => [m.id, m]));
const CYCLE_ORDER = ['full', 'streamlined', 'balanced', 'focused', 'clean', 'minimal'];

const ALIAS_MAP = {
  '95': 'minimal',
  '95%': 'minimal',
  zen: 'minimal',
  ultra: 'minimal',
  '90': 'clean',
  '90%': 'clean',
  simple: 'clean',
  simplified: 'clean',
  '70': 'focused',
  '70%': 'focused',
  focus: 'focused',
  '50': 'balanced',
  '50%': 'balanced',
  half: 'balanced',
  medium: 'balanced',
  '25': 'streamlined',
  '25%': 'streamlined',
  light: 'streamlined',
  compact: 'streamlined',
  '0': 'full',
  '0%': 'full',
  pro: 'full',
  default: 'full',
};

export function normalizeViewMode(value, fallback = 'full') {
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (VALID_VIEW_MODES.has(lower)) return lower;
    if (ALIAS_MAP[lower]) return ALIAS_MAP[lower];
  }
  return VALID_VIEW_MODES.has(fallback) ? fallback : 'full';
}

export function getViewModeMeta(mode) {
  const normalized = normalizeViewMode(mode, 'full');
  return MODE_BY_ID[normalized] || MODE_BY_ID.full;
}

export function getViewReductionPct(mode) {
  return getViewModeMeta(mode).reductionPct;
}

export function loadViewMode() {
  try {
    if (typeof localStorage === 'undefined') return 'full';
    return normalizeViewMode(localStorage.getItem(VIEW_MODE_STORAGE_KEY), 'full');
  } catch {
    return 'full';
  }
}

export function saveViewMode(mode) {
  const normalized = normalizeViewMode(mode, 'full');
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
  applyViewModeAttribute(normalized);
  return normalized;
}

export function applyViewModeAttribute(mode) {
  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.setAttribute('data-view-mode', normalizeViewMode(mode, 'full'));
    }
  } catch {
    // Ignore SSR/non-DOM environments
  }
}

export function getNextViewMode(current) {
  const normalized = normalizeViewMode(current, 'full');
  const idx = CYCLE_ORDER.indexOf(normalized);
  return CYCLE_ORDER[(idx + 1) % CYCLE_ORDER.length];
}

/**
 * True for the dedicated simplified layouts (95% minimal, 90% clean, 70% focused).
 */
export function isSimplifiedMode(mode) {
  const normalized = normalizeViewMode(mode, 'full');
  return normalized === 'minimal' || normalized === 'clean' || normalized === 'focused';
}

/**
 * True for curated reductions of the operational layout (50% balanced, 25% streamlined).
 */
export function isCuratedMode(mode) {
  const normalized = normalizeViewMode(mode, 'full');
  return normalized === 'balanced' || normalized === 'streamlined';
}

/**
 * True whenever any reduction level (25% through 95%) is active.
 */
export function isReducedMode(mode) {
  return getViewReductionPct(mode) > 0;
}

/**
 * Maps UI view density to the backend WebSocket channel profile so unused
 * streams (scanner, logs, system monitoring) are suppressed at the source.
 */
export function getClientStreamProfile(mode) {
  const normalized = normalizeViewMode(mode, 'full');
  if (isSimplifiedMode(normalized)) {
    return {
      viewMode: normalized,
      scannerEnabled: false,
      logsEnabled: false,
      monitoringEnabled: false,
    };
  }
  if (normalized === 'balanced') {
    return {
      viewMode: normalized,
      scannerEnabled: true,
      logsEnabled: false,
      monitoringEnabled: false,
    };
  }
  return {
    viewMode: normalized,
    scannerEnabled: true,
    logsEnabled: true,
    monitoringEnabled: true,
  };
}

/**
 * Initial Postgres fetch size for simplified paginated History views
 * (3 UI pages up front; older pages load on demand via cursor pagination).
 */
export function getSimplifiedHistoryInitialLimit(mode) {
  const normalized = normalizeViewMode(mode, 'full');
  if (normalized === 'minimal') return 45;
  if (normalized === 'clean') return 60;
  if (normalized === 'focused') return 75;
  return null;
}
