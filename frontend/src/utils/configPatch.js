export const DEEP_MERGE_CONFIG_MAP_KEYS = new Set([
  'signal_params',
  'signal_timeframes',
  'exit_signal_delays',
  'exit_signal_actions',
  'scanner_weights',
  'signal_score_weights',
]);

export const CORE_FULL_CONFIG_KEYS = [
  'strategy_label',
  'scan_interval',
  'enabled_signals',
  'sl_type',
  'tp_mode',
  'risk_pct_per_trade',
  'max_open_trades',
  'trading_mode',
  'paper_mode',
  'discovery_mode',
];

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Deeply clones plain JSON values while stripping prototype-pollution keys.
 */
export function stripDangerousKeys(value) {
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeys(item));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(key) || entry === undefined) continue;
      out[key] = stripDangerousKeys(entry);
    }
    return out;
  }
  return value;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((val, idx) => deepEqual(val, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

/**
 * RFC 7396 style deep merge for nested map objects (`signal_params`, `scanner_weights`, etc.).
 * A `null` sub-key explicitly deletes that entry from the target map.
 */
function deepMergeMapObject(baseObj, patchObj) {
  const result = isPlainObject(baseObj) ? stripDangerousKeys(baseObj) : {};
  for (const [key, value] of Object.entries(patchObj)) {
    if (DANGEROUS_KEYS.has(key) || value === undefined) continue;
    if (value === null) {
      delete result[key];
      continue;
    }
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMergeMapObject(result[key], value);
    } else {
      result[key] = stripDangerousKeys(value);
    }
  }
  return result;
}

/**
 * Heuristic to detect whether a parsed JSON config snippet is a partial patch
 * rather than a complete exported strategy configuration.
 */
export function isLikelyPartialConfigPatch(parsed) {
  if (!isPlainObject(parsed)) return false;
  const keys = Object.keys(parsed).filter((k) => !DANGEROUS_KEYS.has(k));
  if (keys.length === 0) return true;

  let coreHits = 0;
  for (const coreKey of CORE_FULL_CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(parsed, coreKey)) {
      coreHits += 1;
    }
  }

  if (coreHits >= 8) return false;
  if (coreHits >= 6 && keys.length >= 15) return false;
  return true;
}

function mergeSingleConfig(baseConfig, patchConfig, options = {}) {
  const merged = isPlainObject(baseConfig) ? stripDangerousKeys(baseConfig) : {};
  const isVariant = Boolean(options.isVariant);

  for (const [key, value] of Object.entries(patchConfig)) {
    if (DANGEROUS_KEYS.has(key) || value === undefined) continue;
    if (isVariant && key === 'strategy_variants') continue;

    if (DEEP_MERGE_CONFIG_MAP_KEYS.has(key)) {
      if (value === null) {
        delete merged[key];
      } else if (isPlainObject(value)) {
        merged[key] = deepMergeMapObject(merged[key], value);
      } else {
        merged[key] = stripDangerousKeys(value);
      }
    } else {
      merged[key] = stripDangerousKeys(value);
    }
  }

  const hasTradingMode = Object.prototype.hasOwnProperty.call(patchConfig, 'trading_mode');
  const hasPaperMode = Object.prototype.hasOwnProperty.call(patchConfig, 'paper_mode');
  if (hasTradingMode && !hasPaperMode) {
    merged.paper_mode = merged.trading_mode === 'paper';
  } else if (hasPaperMode && !hasTradingMode) {
    if (merged.paper_mode === true) {
      merged.trading_mode = 'paper';
    } else if (merged.trading_mode === 'paper') {
      merged.trading_mode = 'live';
    }
  }

  return merged;
}

function collectMapDiffEntries(key, baseMap, patchMap) {
  const entries = [];
  const safeBase = isPlainObject(baseMap) ? baseMap : {};
  for (const [subKey, subVal] of Object.entries(patchMap)) {
    if (DANGEROUS_KEYS.has(subKey) || subVal === undefined) continue;
    const path = `${key}.${subKey}`;
    if (subVal === null) {
      if (Object.prototype.hasOwnProperty.call(safeBase, subKey)) {
        entries.push({ path, key, subKey, action: 'removed' });
      }
      continue;
    }
    if (isPlainObject(subVal) && isPlainObject(safeBase[subKey])) {
      const mergedSub = deepMergeMapObject(safeBase[subKey], subVal);
      const changed = !deepEqual(safeBase[subKey], mergedSub);
      entries.push({ path, key, subKey, action: changed ? 'updated' : 'unchanged' });
    } else if (!Object.prototype.hasOwnProperty.call(safeBase, subKey)) {
      entries.push({ path, key, subKey, action: 'added' });
    } else {
      const changed = !deepEqual(safeBase[subKey], subVal);
      entries.push({ path, key, subKey, action: changed ? 'updated' : 'unchanged' });
    }
  }
  return entries;
}

/**
 * Analyzes and applies a partial JSON patch against a canonical (unflattened) strategy config.
 * Supports root patching or targeting a specific variant by `targetStrategyLabel`.
 */
export function analyzeConfigPatch(currentCanonical, rawPatch, options = {}) {
  const { allowedKeys = null, isVariant = false, targetStrategyLabel = null } = options;

  if (!isPlainObject(rawPatch)) {
    return {
      error: 'Patch must be a JSON object (e.g. { "sl_type": "fixed", "sl_distance_pct": 2.7 }).',
      validPatch: {},
      unknownKeys: [],
      ignoredVariantKeys: [],
      changedKeys: [],
      detailedChanges: [],
      patchedKeyCount: 0,
      preservedKeysCount: 0,
      preservedVariantsCount: 0,
      mergedConfig: null,
      targetLabel: null,
      resolvedTarget: null,
      isPartial: false,
    };
  }

  const allowedSet = allowedKeys
    ? (allowedKeys instanceof Set ? allowedKeys : new Set(allowedKeys))
    : null;

  const cleanBase = isPlainObject(currentCanonical) ? stripDangerousKeys(currentCanonical) : {};
  const cleanRawPatch = stripDangerousKeys(rawPatch);
  const isPartial = isLikelyPartialConfigPatch(cleanRawPatch);

  // Resolve target (root vs specific variant)
  let resolvedTarget = isVariant ? 'variant' : 'base';
  let variantIdx = -1;
  let targetBase = cleanBase;
  let targetLabel =
    (typeof cleanBase.strategy_label === 'string' && cleanBase.strategy_label.trim()) ||
    'Momentum Strategy';

  if (
    !isVariant &&
    typeof targetStrategyLabel === 'string' &&
    targetStrategyLabel.trim() &&
    targetStrategyLabel !== '__base__'
  ) {
    const wanted = targetStrategyLabel.trim();
    if (wanted !== targetLabel) {
      const variants = Array.isArray(cleanBase.strategy_variants) ? cleanBase.strategy_variants : [];
      variantIdx = variants.findIndex(
        (v) => typeof v?.strategy_label === 'string' && v.strategy_label.trim() === wanted,
      );
      if (variantIdx === -1) {
        return {
          error: `Strategy variant "${wanted}" not found in active configuration.`,
          validPatch: {},
          unknownKeys: [],
          ignoredVariantKeys: [],
          changedKeys: [],
          detailedChanges: [],
          patchedKeyCount: 0,
          preservedKeysCount: 0,
          preservedVariantsCount: variants.length,
          mergedConfig: null,
          targetLabel: wanted,
          resolvedTarget: 'variant',
          isPartial,
        };
      }
      resolvedTarget = 'variant';
      targetBase = variants[variantIdx] || {};
      targetLabel = wanted;
    }
  }

  const validPatch = {};
  const unknownKeys = [];
  const ignoredVariantKeys = [];

  for (const [key, value] of Object.entries(cleanRawPatch)) {
    if (DANGEROUS_KEYS.has(key) || value === undefined) continue;
    if (allowedSet && !allowedSet.has(key)) {
      unknownKeys.push(key);
      continue;
    }
    if (resolvedTarget === 'variant' && key === 'strategy_variants') {
      ignoredVariantKeys.push(key);
      continue;
    }
    validPatch[key] = value;
  }

  const mergedTarget = mergeSingleConfig(targetBase, validPatch, {
    isVariant: resolvedTarget === 'variant',
  });

  const changedKeys = [];
  const detailedChanges = [];

  for (const [key, value] of Object.entries(validPatch)) {
    if (DEEP_MERGE_CONFIG_MAP_KEYS.has(key) && isPlainObject(value)) {
      const subEntries = collectMapDiffEntries(key, targetBase[key], value);
      detailedChanges.push(...subEntries);
      if (!deepEqual(targetBase[key], mergedTarget[key])) {
        changedKeys.push(key);
      }
    } else {
      const existed = Object.prototype.hasOwnProperty.call(targetBase, key);
      const changed = !deepEqual(targetBase[key], mergedTarget[key]);
      if (changed) changedKeys.push(key);
      detailedChanges.push({
        path: key,
        key,
        action: !existed ? 'added' : changed ? 'updated' : 'unchanged',
      });
    }
  }

  let mergedConfig;
  if (resolvedTarget === 'variant' && variantIdx >= 0) {
    const variants = Array.isArray(cleanBase.strategy_variants) ? cleanBase.strategy_variants : [];
    mergedConfig = {
      ...cleanBase,
      strategy_variants: variants.map((v, idx) => (idx === variantIdx ? mergedTarget : v)),
    };
  } else {
    mergedConfig = mergedTarget;
  }

  const patchedKeySet = new Set(Object.keys(validPatch));
  const preservedKeysCount = Object.keys(targetBase).filter((k) => !patchedKeySet.has(k)).length;
  const preservedVariantsCount = Array.isArray(mergedConfig.strategy_variants)
    ? mergedConfig.strategy_variants.length
    : 0;

  return {
    error: null,
    validPatch,
    unknownKeys,
    ignoredVariantKeys,
    changedKeys,
    detailedChanges,
    patchedKeyCount: Object.keys(validPatch).length,
    preservedKeysCount,
    preservedVariantsCount,
    mergedConfig,
    targetLabel,
    resolvedTarget,
    isPartial,
  };
}

export function applyConfigPatch(currentCanonical, rawPatch, options = {}) {
  const analysis = analyzeConfigPatch(currentCanonical, rawPatch, options);
  if (analysis.error) {
    throw new Error(analysis.error);
  }
  return analysis.mergedConfig;
}
