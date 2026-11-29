import { BadRequestException } from "@nestjs/common";
import { SessionConfig } from "../models/SessionConfig";

export const DEEP_MERGE_CONFIG_MAP_KEYS = new Set<string>([
  "signal_params",
  "signal_timeframes",
  "exit_signal_delays",
  "exit_signal_actions",
  "scanner_weights",
]);

const DANGEROUS_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

export function isPlainObject(value: unknown): value is Record<string, any> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null || proto?.constructor?.name === "SessionConfig";
}

/**
 * Recursively clones plain JSON-like values while stripping prototype-pollution keys.
 */
export function stripDangerousKeys<T = any>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeys(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [key, entry] of Object.entries(value as Record<string, any>)) {
      if (DANGEROUS_KEYS.has(key) || entry === undefined) {
        continue;
      }
      out[key] = stripDangerousKeys(entry);
    }
    return out as T;
  }
  return value;
}

/**
 * RFC 7396 style deep merge for nested configuration maps (signal_params, scanner_weights, etc.).
 * Setting a sub-key to `null` removes that sub-key from the target map.
 */
function deepMergeMapObject(
  baseObj: Record<string, any> | undefined,
  patchObj: Record<string, any>,
): Record<string, any> {
  const result: Record<string, any> = isPlainObject(baseObj)
    ? stripDangerousKeys(baseObj)
    : {};

  for (const [key, value] of Object.entries(patchObj)) {
    if (DANGEROUS_KEYS.has(key) || value === undefined) {
      continue;
    }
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

function mergeSingleConfig(
  baseConfig: Record<string, any>,
  patchConfig: Record<string, any>,
  options?: { isVariant?: boolean },
): Record<string, any> {
  const merged: Record<string, any> = isPlainObject(baseConfig)
    ? stripDangerousKeys(baseConfig)
    : {};

  const isVariant = Boolean(options?.isVariant);

  for (const [key, value] of Object.entries(patchConfig)) {
    if (DANGEROUS_KEYS.has(key) || value === undefined) {
      continue;
    }
    if (isVariant && key === "strategy_variants") {
      continue;
    }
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

  // Keep trading_mode and paper_mode consistent if only one was supplied in the patch
  const hasTradingMode = Object.prototype.hasOwnProperty.call(patchConfig, "trading_mode");
  const hasPaperMode = Object.prototype.hasOwnProperty.call(patchConfig, "paper_mode");
  if (hasTradingMode && !hasPaperMode) {
    merged.paper_mode = merged.trading_mode === "paper";
  } else if (hasPaperMode && !hasTradingMode) {
    if (merged.paper_mode === true) {
      merged.trading_mode = "paper";
    } else if (merged.trading_mode === "paper") {
      merged.trading_mode = "live";
    }
  }

  return merged;
}

export interface ApplyConfigPatchOptions {
  targetStrategyLabel?: string;
  isVariant?: boolean;
}

/**
 * Applies a partial JSON Merge Patch to a SessionConfig (or a specific variant inside `strategy_variants`).
 * Deep-merges configured map fields (`signal_params`, `signal_timeframes`, `exit_signal_delays`,
 * `exit_signal_actions`, `scanner_weights`), replaces primitives/arrays atomically, and preserves all omitted fields.
 */
export function applyConfigPatch(
  baseConfig: Partial<SessionConfig> | Record<string, any> | undefined,
  rawPatch: Partial<SessionConfig> | Record<string, any>,
  options?: ApplyConfigPatchOptions,
): Record<string, any> {
  if (!rawPatch || typeof rawPatch !== "object" || Array.isArray(rawPatch)) {
    throw new BadRequestException("Patch payload must be a JSON object");
  }

  const cleanBase = isPlainObject(baseConfig) ? stripDangerousKeys(baseConfig) : {};
  const cleanPatch = stripDangerousKeys(rawPatch);

  const rawTarget = options?.targetStrategyLabel;
  if (typeof rawTarget === "string" && rawTarget.trim().length > 0) {
    const target = rawTarget.trim();
    const baseLabel =
      (typeof cleanBase.strategy_label === "string" && cleanBase.strategy_label.trim()) ||
      "Momentum Strategy";

    if (target === baseLabel) {
      return mergeSingleConfig(cleanBase, cleanPatch, { isVariant: false });
    }

    const variants = Array.isArray(cleanBase.strategy_variants)
      ? cleanBase.strategy_variants
      : [];
    const variantIdx = variants.findIndex(
      (v: any) => typeof v?.strategy_label === "string" && v.strategy_label.trim() === target,
    );

    if (variantIdx === -1) {
      throw new BadRequestException(
        `Strategy variant "${target}" not found in configuration`,
      );
    }

    const updatedVariants = variants.map((variant: any, idx: number) =>
      idx === variantIdx
        ? mergeSingleConfig(variant, cleanPatch, { isVariant: true })
        : variant,
    );

    return {
      ...cleanBase,
      strategy_variants: updatedVariants,
    };
  }

  return mergeSingleConfig(cleanBase, cleanPatch, {
    isVariant: Boolean(options?.isVariant),
  });
}
