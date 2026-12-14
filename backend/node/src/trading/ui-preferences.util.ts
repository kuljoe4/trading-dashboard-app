export const CONFIG_TAB_SECTION_DEFAULTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  summary: Object.freeze(['summary_env', 'summary_scan', 'summary_entry', 'summary_exit', 'summary_risk']),
  scan: Object.freeze(['scan_general', 'scan_htf_cross', 'scan_macd_ranking', 'scan_mtf_correlation', 'scan_global', 'scan_watchlist', 'scan_exclusion']),
  strategy: Object.freeze(['strategy_entry', 'strategy_params', 'strategy_exit', 'strategy_whipsaw', 'strategy_knife', 'strategy_timeframes']),
  risk: Object.freeze(['risk_guards', 'risk_martingale', 'risk_sl', 'risk_tp', 'risk_temporal']),
  env: Object.freeze(['adv_env', 'adv_capital']),
});

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizeTabSectionIds(tabId: string, rawIds: unknown): string[] {
  const defaults = CONFIG_TAB_SECTION_DEFAULTS[tabId] || [];
  const allowed = new Set(defaults);
  const seen = new Set<string>();
  const normalized: string[] = [];

  if (Array.isArray(rawIds)) {
    for (const item of rawIds) {
      if (typeof item === 'string' && allowed.has(item) && !seen.has(item)) {
        seen.add(item);
        normalized.push(item);
      }
    }
  }

  for (const id of defaults) {
    if (!seen.has(id)) {
      seen.add(id);
      normalized.push(id);
    }
  }

  return normalized;
}

/**
 * Strictly validates and normalizes a client-supplied config_section_order map.
 * Rejects non-objects, unknown tab keys, prototype-polluting keys, non-array tab values,
 * oversized arrays, and non-string section IDs.
 */
export function validateAndNormalizeConfigSectionOrder(input: unknown): Record<string, string[]> {
  if (!isPlainObject(input)) {
    throw new Error('config_section_order must be a plain object');
  }

  const keys = Object.keys(input);
  for (const key of keys) {
    if (FORBIDDEN_OBJECT_KEYS.has(key) || !Object.prototype.hasOwnProperty.call(CONFIG_TAB_SECTION_DEFAULTS, key)) {
      throw new Error(`Unknown config tab key: ${key}`);
    }

    const rawList = input[key];
    if (!Array.isArray(rawList)) {
      throw new Error(`Section order for tab "${key}" must be an array`);
    }

    const defaults = CONFIG_TAB_SECTION_DEFAULTS[key];
    if (rawList.length > defaults.length * 2) {
      throw new Error(`Section order for tab "${key}" exceeds maximum allowed length`);
    }

    for (const item of rawList) {
      if (typeof item !== 'string' || item.length === 0 || item.length > 64) {
        throw new Error(`Invalid section ID in tab "${key}"`);
      }
    }
  }

  const normalized: Record<string, string[]> = {};
  for (const tabId of Object.keys(CONFIG_TAB_SECTION_DEFAULTS)) {
    normalized[tabId] = normalizeTabSectionIds(tabId, input[tabId]);
  }

  return normalized;
}

/**
 * Tolerantly extracts and normalizes stored config_section_order from database jsonb.
 * Returns null if no order has been saved yet.
 */
export function extractStoredConfigSectionOrder(uiPreferences: unknown): Record<string, string[]> | null {
  if (!isPlainObject(uiPreferences)) return null;
  const rawOrder = uiPreferences.config_section_order;
  if (!isPlainObject(rawOrder)) return null;

  const normalized: Record<string, string[]> = {};
  for (const tabId of Object.keys(CONFIG_TAB_SECTION_DEFAULTS)) {
    normalized[tabId] = normalizeTabSectionIds(tabId, rawOrder[tabId]);
  }
  return normalized;
}
