import { sanitizeSessionConfig, sessionConfigAllowedKeys } from '../api/client.js';
import {
  isPlainObject,
  isLikelyPartialConfigPatch,
  stripDangerousKeys,
} from './configPatch.js';
import { resolveStrategyConfig } from './strategyConfig.js';
import { coerceAndSanitizeConfig, flattenConfig } from '../components/config/configConstants.js';

const PORTABLE_CONFIG_ALLOWED_SET = new Set(sessionConfigAllowedKeys);

/**
 * Strip UI-only/flattened keys, database metadata, prototype-pollution keys,
 * and nested `strategy_variants` to produce a clean, standalone single-strategy
 * config object that will never leak base variants or unrelated defaults.
 */
export function buildIsolatedStrategyExport(rawConfig, options = {}) {
  const {
    label = '',
    fallbackBase = null,
    includeVariants = false,
  } = options;

  const cleanRaw = stripDangerousKeys(isPlainObject(rawConfig) ? rawConfig : {});
  const normalizedOverride = { ...cleanRaw };

  // If caller passed a flattened override alongside a canonical fallbackBase,
  // fold flat weight keys into canonical maps first so resolveStrategyConfig deep-merges
  // without clobbering fallbackBase values or losing falsy 0 overrides.
  if (fallbackBase && isPlainObject(fallbackBase)) {
    const scoreKeyMap = [
      ['signal_score_w_htf', 'htf_trend'],
      ['signal_score_w_regime', 'regime_quality'],
      ['signal_score_w_pullback', 'pullback_quality'],
      ['signal_score_w_volume', 'volume_confirm'],
      ['signal_score_w_momentum', 'relative_momentum'],
      ['signal_score_w_liquidity', 'liquidity_quality'],
    ];
    let foldedScoreWeights = null;
    for (const [flatKey, canonKey] of scoreKeyMap) {
      if (Object.prototype.hasOwnProperty.call(normalizedOverride, flatKey) && normalizedOverride[flatKey] !== undefined && normalizedOverride[flatKey] !== '') {
        if (!foldedScoreWeights) {
          foldedScoreWeights = isPlainObject(normalizedOverride.signal_score_weights)
            ? { ...normalizedOverride.signal_score_weights }
            : {};
        }
        const n = Number(normalizedOverride[flatKey]);
        if (Number.isFinite(n)) foldedScoreWeights[canonKey] = Math.max(0, n);
        delete normalizedOverride[flatKey];
      }
    }
    if (foldedScoreWeights) normalizedOverride.signal_score_weights = foldedScoreWeights;

    const scanKeyMap = [
      ['scanner_weights_momentum', 'momentum'],
      ['scanner_weights_volatility', 'volatility'],
      ['scanner_weights_trend', 'trend'],
    ];
    let foldedScanWeights = null;
    for (const [flatKey, canonKey] of scanKeyMap) {
      if (Object.prototype.hasOwnProperty.call(normalizedOverride, flatKey) && normalizedOverride[flatKey] !== undefined && normalizedOverride[flatKey] !== '') {
        if (!foldedScanWeights) {
          foldedScanWeights = isPlainObject(normalizedOverride.scanner_weights)
            ? { ...normalizedOverride.scanner_weights }
            : {};
        }
        const n = Number(normalizedOverride[flatKey]);
        if (Number.isFinite(n)) foldedScanWeights[canonKey] = n / 100;
        delete normalizedOverride[flatKey];
      }
    }
    if (foldedScanWeights) normalizedOverride.scanner_weights = foldedScanWeights;
    delete normalizedOverride.__flattened;
  }

  const source = fallbackBase && isPlainObject(fallbackBase)
    ? resolveStrategyConfig(stripDangerousKeys(fallbackBase), normalizedOverride)
    : normalizedOverride;

  const isNested = !includeVariants;
  const sanitized = coerceAndSanitizeConfig(source, isNested);
  const resolvedLabel = String(
    label || sanitized.strategy_label || cleanRaw.strategy_label || ''
  ).trim();
  if (resolvedLabel) {
    sanitized.strategy_label = resolvedLabel;
  }

  const allowed = sanitizeSessionConfig(sanitized);

  if (!includeVariants) {
    // Isolated single preset / variant exports must NEVER bundle strategy_variants
    delete allowed.strategy_variants;
  } else if (Array.isArray(allowed.strategy_variants)) {
    allowed.strategy_variants = allowed.strategy_variants
      .filter(Boolean)
      .map((v) => {
        const cleanVar = sanitizeSessionConfig(coerceAndSanitizeConfig(v, true));
        delete cleanVar.strategy_variants;
        return cleanVar;
      });
  }

  // Strip ephemeral runtime pause state so exported strategies stay clean
  delete allowed.paused;
  delete allowed.paused_strategies;

  return allowed;
}

/**
 * Build a clean portable preset entry `{ name, config }` for library export
 * without DB internals (`id`, `created_at`, `updated_at`) or unrelated base state.
 */
export function buildIsolatedPresetRecord(presetOrConfig, options = {}) {
  const { fallbackBase = null, includeOwnVariants = false } = options;
  const isWrapped = isPlainObject(presetOrConfig) && isPlainObject(presetOrConfig.config);
  const rawConfig = isWrapped ? presetOrConfig.config : presetOrConfig;
  const name = String(
    options.name ||
    (isWrapped ? presetOrConfig.name : '') ||
    rawConfig?.strategy_label ||
    'Strategy'
  ).trim() || 'Strategy';

  const hasOwnVariants = includeOwnVariants &&
    Array.isArray(rawConfig?.strategy_variants) &&
    rawConfig.strategy_variants.length > 0;

  const config = buildIsolatedStrategyExport(rawConfig, {
    label: name,
    fallbackBase,
    includeVariants: hasOwnVariants,
  });

  return { name, config };
}

/**
 * Build a safe downloadable filename slug from a strategy/preset label.
 */
export function buildExportFilename(label, suffix = 'config') {
  const slug = String(label || 'strategy')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'strategy';
  return `${slug}_${suffix}.json`;
}

/**
 * Classify and safely unwrap any imported/pasted JSON payload:
 * - Preset array: `[{ name, config }, ...]`
 * - Single wrapped preset: `{ name, config }`
 * - Partial config patch: `{ sl_distance_pct: 2.0, ... }`
 * - Single standalone strategy config: `{ strategy_label, scan_interval, ... }` (no non-empty strategy_variants)
 * - Full session bundle: `{ strategy_label, ..., strategy_variants: [...] }`
 */
export function classifyImportedPayload(rawParsed) {
  const safe = stripDangerousKeys(rawParsed);

  if (Array.isArray(safe)) {
    const validPresets = safe
      .filter((item) => isPlainObject(item) && typeof item.name === 'string' && item.name.trim() && isPlainObject(item.config))
      .map((item) => ({
        name: item.name.trim(),
        config: stripDangerousKeys(item.config),
      }));

    if (validPresets.length === 0) {
      return {
        kind: 'invalid',
        error: 'JSON array must contain preset objects with { name, config }.',
      };
    }

    return {
      kind: 'preset_array',
      items: validPresets,
      presets: validPresets,
      suggestedName: validPresets.length === 1 ? validPresets[0].name : 'Imported Presets',
      singleConfig: validPresets.length === 1
        ? { ...validPresets[0].config, strategy_label: validPresets[0].config.strategy_label || validPresets[0].name }
        : null,
      singleName: validPresets.length === 1 ? validPresets[0].name : null,
      variantCount: 0,
    };
  }

  if (!isPlainObject(safe)) {
    return {
      kind: 'invalid',
      error: 'Configuration JSON must be a JSON object ({ ... }) or preset array ([{ name, config }]).',
    };
  }

  // Handle single wrapped preset record `{ name, config }` (e.g. copied single preset record)
  if (
    typeof safe.name === 'string' &&
    safe.name.trim() &&
    isPlainObject(safe.config) &&
    !Object.prototype.hasOwnProperty.call(safe, 'scan_interval') &&
    !Object.prototype.hasOwnProperty.call(safe, 'risk_pct_per_trade')
  ) {
    const unwrappedConfig = {
      ...safe.config,
      strategy_label: safe.config.strategy_label || safe.name.trim(),
    };
    const variantCount = Array.isArray(unwrappedConfig.strategy_variants)
      ? unwrappedConfig.strategy_variants.filter(Boolean).length
      : 0;
    const hasVariants = variantCount > 0;
    const trimmedName = safe.name.trim();
    return {
      kind: 'preset_record',
      name: trimmedName,
      suggestedName: trimmedName,
      config: unwrappedConfig,
      isPartial: isLikelyPartialConfigPatch(unwrappedConfig),
      hasVariants,
      variantCount,
    };
  }

  // Handle raw strategy config object or partial patch
  const variantCount = Array.isArray(safe.strategy_variants)
    ? safe.strategy_variants.filter(Boolean).length
    : 0;
  const hasVariants = variantCount > 0;
  const isPartial = isLikelyPartialConfigPatch(safe);
  const label = typeof safe.strategy_label === 'string' && safe.strategy_label.trim() ? safe.strategy_label.trim() : null;
  return {
    kind: isPartial ? 'partial_patch' : (hasVariants ? 'session_bundle' : 'single_strategy'),
    name: label,
    suggestedName: label || 'Imported Strategy',
    config: safe,
    isPartial,
    hasVariants,
    variantCount,
  };
}

/**
 * Safely prepare a replacement config for either the active Variant editor
 * or the active Base editor WITHOUT corrupting sibling variants, base config,
 * active trading mode (when locked by edit/session), or prototype chain.
 */
export function buildSafeReplacementConfig({
  importedConfig,
  currentCfg,
  baseConfigBackup = null,
  isEditingVariant = false,
  preserveSessionMode = false,
  preserveExistingVariants = true,
  protectedVariantLabels = new Set(),
}) {
  const cleanIncoming = stripDangerousKeys(isPlainObject(importedConfig) ? importedConfig : {});

  // Keep only recognized keys (plus flat UI keys if present, which coerceAndSanitizeConfig handles)
  const incomingCanonical = coerceAndSanitizeConfig(cleanIncoming, isEditingVariant);
  const allowedIncoming = sanitizeSessionConfig(incomingCanonical);

  // Preserve session trading_mode/paper_mode when editing or when a session is active
  const currentMode = currentCfg?.trading_mode || (currentCfg?.paper_mode ? 'paper' : 'live');
  const currentPaper = currentMode === 'paper';

  if (isEditingVariant) {
    // Strictly isolate variant replacement: never inject nested strategy_variants,
    // keep the base's variants list reference on cfg so ConfigModal's activeVariants stays intact,
    // and never mutate baseConfigBackup.
    const existingVariants = Array.isArray(baseConfigBackup?.strategy_variants)
      ? baseConfigBackup.strategy_variants
      : (Array.isArray(currentCfg?.strategy_variants) ? currentCfg.strategy_variants : []);

    const nextVariant = {
      ...allowedIncoming,
      strategy_label: allowedIncoming.strategy_label || currentCfg?.strategy_label || 'Variant',
      strategy_variants: existingVariants,
    };

    if (preserveSessionMode) {
      nextVariant.trading_mode = currentMode;
      nextVariant.paper_mode = currentPaper;
    }

    return {
      flattened: flattenConfig(nextVariant),
      preservedVariantsCount: existingVariants.length,
      preservedProtectedCount: 0,
      didReplaceVariants: false,
    };
  }

  // Replacing Base config
  const existingVariants = Array.isArray(currentCfg?.strategy_variants)
    ? currentCfg.strategy_variants.filter(Boolean)
    : [];
  const incomingVariants = Array.isArray(cleanIncoming.strategy_variants)
    ? cleanIncoming.strategy_variants.filter(Boolean).map((v) => {
        const cleanV = sanitizeSessionConfig(coerceAndSanitizeConfig(v, true));
        delete cleanV.strategy_variants;
        return cleanV;
      })
    : [];

  const nextBaseLabel = allowedIncoming.strategy_label || currentCfg?.strategy_label || 'Momentum Strategy';
  let finalVariants;
  let didReplaceVariants = false;
  let preservedProtectedCount = 0;

  if (incomingVariants.length > 0 && !preserveExistingVariants) {
    // Full bundle replacement: still protect running/in-trade variants!
    didReplaceVariants = true;
    const protectedExisting = existingVariants.filter((v) => {
      const lbl = v?.strategy_label;
      return lbl && lbl !== nextBaseLabel && protectedVariantLabels.has(lbl);
    });
    preservedProtectedCount = protectedExisting.length;
    const seen = new Set(protectedExisting.map((v) => v.strategy_label));
    finalVariants = [...protectedExisting];
    for (const iv of incomingVariants) {
      const lbl = iv?.strategy_label;
      if (!lbl || lbl === nextBaseLabel || seen.has(lbl)) continue;
      seen.add(lbl);
      finalVariants.push(iv);
    }
  } else {
    // Single strategy import onto Base: NEVER wipe existing staged variants!
    finalVariants = existingVariants
      .filter((v) => v && v.strategy_label !== nextBaseLabel)
      .map((v) => {
        const cleanV = sanitizeSessionConfig(coerceAndSanitizeConfig(v, true));
        delete cleanV.strategy_variants;
        return cleanV;
      });
  }

  const nextBase = {
    ...allowedIncoming,
    strategy_label: nextBaseLabel,
    strategy_variants: finalVariants,
  };

  if (preserveSessionMode) {
    nextBase.trading_mode = currentMode;
    nextBase.paper_mode = currentPaper;
  }

  delete nextBase.paused;
  delete nextBase.paused_strategies;

  return {
    flattened: flattenConfig(nextBase),
    preservedVariantsCount: finalVariants.length,
    preservedProtectedCount,
    didReplaceVariants,
  };
}

/**
 * Filter a raw object to only recognized session config keys (prototype-safe).
 */
export function filterRecognizedConfigKeys(rawObj) {
  const safe = stripDangerousKeys(isPlainObject(rawObj) ? rawObj : {});
  const out = {};
  for (const [k, v] of Object.entries(safe)) {
    if (PORTABLE_CONFIG_ALLOWED_SET.has(k)) {
      out[k] = v;
    }
  }
  return out;
}
