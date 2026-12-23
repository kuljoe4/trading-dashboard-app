import { buildIsolatedStrategyExport } from './configPortability.js';
import { buildUniquePresetName } from '../components/config/configConstants.js';

export const COPY_MODE_META = {
  live: { id: 'live', label: 'Live' },
  testnet: { id: 'testnet', label: 'Testnet' },
  paper: { id: 'paper', label: 'Paper' },
};

export function normalizeTradingMode(configOrMode) {
  if (typeof configOrMode === 'string') {
    const lower = configOrMode.trim().toLowerCase();
    if (lower === 'live' || lower === 'testnet' || lower === 'paper') return lower;
  }
  if (configOrMode && typeof configOrMode === 'object') {
    const raw = String(configOrMode.trading_mode || '').trim().toLowerCase();
    if (raw === 'live' || raw === 'testnet' || raw === 'paper') return raw;
    if (configOrMode.paper_mode === true) return 'paper';
    if (configOrMode.paper_mode === false) return 'live';
  }
  return 'paper';
}

export function formatTradingModeLabel(mode) {
  const normalized = normalizeTradingMode(mode);
  return COPY_MODE_META[normalized]?.label || 'Paper';
}

/**
 * Computes valid target modes for "Copy to Mode" based on deployment type:
 * - Dual-engine (`VITE_DUAL_ENGINE=true`): targets cross-engine DBs (`live` <-> `paper`),
 *   and allows converting a mismatched preset to the active engine's mode locally.
 * - Single-engine: targets any mode among `live`, `testnet`, `paper` that differs from
 *   the preset/variant's current mode (or all 3 when `includeCurrentForMixed` is true).
 */
export function getAvailableCopyTargetModes({
  currentMode = null,
  isDualEngine = false,
  activeEngine = null,
  includeCurrentForMixed = false,
} = {}) {
  const normalizedCurrent = currentMode ? normalizeTradingMode(currentMode) : null;

  if (isDualEngine && (activeEngine === 'live' || activeEngine === 'paper')) {
    const dualModes = ['live', 'paper'];
    return dualModes
      .map((mode) => {
        const targetEngine = mode === 'paper' ? 'paper' : 'live';
        const isCrossEngine = targetEngine !== activeEngine;
        return {
          id: mode,
          label: COPY_MODE_META[mode].label,
          targetEngine,
          isCrossEngine,
        };
      })
      .filter((opt) => includeCurrentForMixed || opt.isCrossEngine || (normalizedCurrent && opt.id !== normalizedCurrent));
  }

  return ['live', 'testnet', 'paper']
    .map((mode) => ({
      id: mode,
      label: COPY_MODE_META[mode].label,
      targetEngine: null,
      isCrossEngine: false,
    }))
    .filter((opt) => includeCurrentForMixed || !normalizedCurrent || opt.id !== normalizedCurrent);
}

/**
 * Strips a trailing mode tag like ` (Live)`, ` (Paper)`, ` (Testnet)`, or ` [Paper]`
 * so copying between modes repeatedly never stacks duplicate suffixes.
 */
export function stripTrailingModeSuffix(name) {
  return String(name ?? '')
    .trim()
    .replace(/\s*(?:\((?:live|paper|testnet)\)|\[(?:live|paper|testnet)\]|\b-\s*(?:live|paper|testnet))$/i, '')
    .trim();
}

/**
 * Builds a clean, isolated preset payload converted to `targetMode` with safe
 * zero-overwrite deduplication against `existingTargetNames`.
 */
export function buildModeConvertedPresetPayload({
  sourceConfig,
  fallbackBase = null,
  sourceName = '',
  targetMode,
  existingTargetNames = [],
  isCrossEngine = false,
  maxNameLen = 100,
}) {
  const normalizedMode = normalizeTradingMode(targetMode);
  const modeLabel = formatTradingModeLabel(normalizedMode);
  const rawBaseName = String(sourceName || sourceConfig?.strategy_label || 'Strategy').trim() || 'Strategy';
  const cleanedBase = stripTrailingModeSuffix(rawBaseName) || rawBaseName;

  const existingSet = new Set(
    (Array.isArray(existingTargetNames) ? existingTargetNames : Array.from(existingTargetNames || []))
      .map((n) => String(n || '').trim().toLowerCase())
      .filter(Boolean)
  );

  // Cross-engine copies land in a separate DB, so preserve the exact clean name when available.
  // Same-engine copies share one DB, so tag the target mode clearly (e.g. "My Strat (Live)").
  const desiredBase = isCrossEngine
    ? rawBaseName.slice(0, maxNameLen).trim()
    : `${cleanedBase} (${modeLabel})`;

  let finalName;
  if (desiredBase.length <= maxNameLen && !existingSet.has(desiredBase.toLowerCase())) {
    finalName = desiredBase;
  } else if (!isCrossEngine) {
    // Keep the mode tag intact even when truncated or deduplicated
    const suffix = ` (${modeLabel})`;
    const baseBudget = Math.max(1, maxNameLen - suffix.length);
    const taggedBase = `${cleanedBase.slice(0, baseBudget).trim()}${suffix}`;
    finalName = existingSet.has(taggedBase.toLowerCase())
      ? buildUniquePresetName(taggedBase, existingTargetNames, maxNameLen, 'copy')
      : taggedBase;
  } else {
    finalName = buildUniquePresetName(desiredBase, existingTargetNames, maxNameLen, 'copy');
  }

  const isolated = buildIsolatedStrategyExport(sourceConfig, {
    label: finalName,
    fallbackBase,
    includeVariants: false,
  });

  const convertedConfig = {
    ...isolated,
    strategy_label: finalName,
    trading_mode: normalizedMode,
    paper_mode: normalizedMode === 'paper',
  };

  return {
    name: finalName,
    config: convertedConfig,
    targetMode: normalizedMode,
    renamed: finalName.toLowerCase() !== rawBaseName.toLowerCase(),
  };
}
