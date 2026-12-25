import { BadRequestException } from "@nestjs/common";
import { SessionConfig } from "../models/SessionConfig";
import { CONFIG_LIMITS } from "../models/constants";

export function validateSessionConfig(config: Partial<SessionConfig>): void {
  if (!config) throw new BadRequestException("Configuration is required");

  // SENTINEL: Recursively validate nested strategy variants and guard against duplicate strategy labels
  if (config.strategy_variants && Array.isArray(config.strategy_variants)) {
    const baseLabel = config.strategy_label || "Momentum Strategy";
    const seenLabels = new Set<string>([baseLabel]);

    for (const variant of config.strategy_variants) {
      if (variant) {
        if (variant.strategy_label) {
          if (seenLabels.has(variant.strategy_label)) {
            throw new BadRequestException(
              `Duplicate strategy_label "${variant.strategy_label}" detected between base strategy and strategy_variants`,
            );
          }
          seenLabels.add(variant.strategy_label);
        }
        const mergedVariant = {
          ...variant,
          strategy_variants: [],
          signal_params: {
            ...(config.signal_params || {}),
            ...(variant.signal_params || {}),
          },
        };
        validateSessionConfig(mergedVariant);
      }
    }
  }

  if (config.single_symbol_configs && Array.isArray(config.single_symbol_configs)) {
    for (const ssc of config.single_symbol_configs) {
      if (ssc && ssc.use_custom_config && ssc.custom_config) {
        const mergedCustomConfig = {
          ...ssc.custom_config,
          strategy_variants: [],
          signal_params: {
            ...(config.signal_params || {}),
            ...(ssc.custom_config.signal_params || {}),
          },
        };
        validateSessionConfig(mergedCustomConfig);
      }
    }
  }

  // 1. Scan Mode Dependencies
  if (config.scan_mode === "active_window") {
    if (!config.scan_window_duration_sec) {
      throw new BadRequestException(
        "Window duration is required for Active Window mode",
      );
    }
    if (!config.scan_check_interval_sec) {
      throw new BadRequestException(
        "Check interval is required for Active Window mode",
      );
    }
  }

  // 2. Stop Loss Dependencies
  if (config.sl_type === "lookback_low/high") {
    if (
      config.sl_lookback_period === undefined ||
      config.sl_lookback_period === null ||
      !Number.isFinite(Number(config.sl_lookback_period)) ||
      config.sl_lookback_period < 0
    ) {
      throw new BadRequestException(
        "Valid lookback period is required for Lookback SL type",
      );
    }
  }

  // 3. Take Profit Dependencies
  if (config.tp_mode === "exp_rr_seq" || config.tp_mode === "exp_rr_seq_switch") {
    if (!config.live_rr_sequence || config.live_rr_sequence.length === 0) {
      throw new BadRequestException(
        "Live RR sequence is required for Exponential RR mode",
      );
    }
    if (
      !config.exit_rr_sequence ||
      config.exit_rr_sequence.length !== config.live_rr_sequence.length
    ) {
      throw new BadRequestException(
        "Exit RR sequence must match Live RR sequence length",
      );
    }
  }

  if (config.tp_mode === "exp_rr_seq_switch") {
    if (
      config.peak_rr_switch_threshold === undefined ||
      config.peak_rr_switch_threshold <= 0
    ) {
      throw new BadRequestException(
        "Peak RR Switch Threshold must be > 0 for Dynamic RR Milestone (Switch) mode",
      );
    }
  }

  // 4. Signal Parameter Dependencies
  const signalParams = config.signal_params || {};

  const allEnabled = [
    ...(config.enabled_signals || []),
    ...(config.exit_signals || []),
  ];

  const getBaseSignalType = (sig: string): string => {
    if (
      sig === "ema_dual" ||
      sig === "ema_dual_cross" ||
      sig === "ema_dual_close"
    ) {
      return sig;
    }
    const lastUnderscore = sig.lastIndexOf("_");
    if (lastUnderscore > 0) {
      const base = sig.substring(0, lastUnderscore);
      if (
        base === "ema_dual" ||
        base === "ema_dual_cross" ||
        base === "ema_dual_close"
      ) {
        return base;
      }
    }
    return sig;
  };

  const resolveDualEmaPeriods = (sig: string, purpose: "entry" | "exit") => {
    const baseType = getBaseSignalType(sig);
    const suffix = sig === baseType ? "" : sig.substring(baseType.length);

    const resolveKey = (key: string): string | undefined => {
      if (!signalParams) return undefined;
      if (suffix) {
        const suffixedKey = `${key}${suffix}`;
        if (
          signalParams[suffixedKey] !== undefined &&
          signalParams[suffixedKey] !== null &&
          String(signalParams[suffixedKey]).trim() !== ""
        ) {
          return String(signalParams[suffixedKey]);
        }
        if (key.startsWith(baseType)) {
          const replacedKey = sig + key.substring(baseType.length);
          if (
            signalParams[replacedKey] !== undefined &&
            signalParams[replacedKey] !== null &&
            String(signalParams[replacedKey]).trim() !== ""
          ) {
            return String(signalParams[replacedKey]);
          }
        }
      }
      if (
        signalParams[key] !== undefined &&
        signalParams[key] !== null &&
        String(signalParams[key]).trim() !== ""
      ) {
        return String(signalParams[key]);
      }
      return undefined;
    };

    const isEntry = purpose === "entry";
    const primaryFastKey = isEntry ? "entry_ema_fast" : "exit_ema_fast";
    const fallbackFastKey = isEntry ? undefined : "entry_ema_fast";

    const primarySlowKey = isEntry ? "entry_ema_slow" : "exit_ema_slow";
    const fallbackSlowKey = isEntry ? undefined : "entry_ema_slow";

    const fastStr =
      resolveKey(primaryFastKey) ??
      (fallbackFastKey ? resolveKey(fallbackFastKey) : undefined) ??
      resolveKey("ema_fast") ??
      resolveKey(`${baseType}_fast`) ??
      resolveKey("fast_ema") ??
      "9";

    const slowStr =
      resolveKey(primarySlowKey) ??
      (fallbackSlowKey ? resolveKey(fallbackSlowKey) : undefined) ??
      resolveKey("ema_slow") ??
      resolveKey(`${baseType}_slow`) ??
      resolveKey("slow_ema") ??
      "21";

    return {
      fast: parseInt(fastStr, 10),
      slow: parseInt(slowStr, 10),
    };
  };

  const enabledEntries = config.enabled_signals || [];
  const enabledExits = config.exit_signals || [];

  const validateDualEma = (sig: string, purpose: "entry" | "exit") => {
    const { fast, slow } = resolveDualEmaPeriods(sig, purpose);
    if (isNaN(fast) || fast <= 0 || isNaN(slow) || slow <= 0) {
      throw new BadRequestException(
        "EMA Dual requires both fast and slow periods (e.g., 9 and 21)",
      );
    }
    if (fast >= slow) {
      throw new BadRequestException(
        "EMA Dual: Fast period must be less than slow period",
      );
    }
  };

  for (const sig of enabledEntries) {
    const base = getBaseSignalType(sig);
    if (
      base === "ema_dual" ||
      base === "ema_dual_cross" ||
      base === "ema_dual_close"
    ) {
      validateDualEma(sig, "entry");
    }
  }

  for (const sig of enabledExits) {
    const base = getBaseSignalType(sig);
    if (
      base === "ema_dual" ||
      base === "ema_dual_cross" ||
      base === "ema_dual_close"
    ) {
      validateDualEma(sig, "exit");
    }
  }

  if (allEnabled.includes("ma") && !signalParams.ma_period) {
    throw new BadRequestException(
      "MA Cross signal requires ma_period in signal_params",
    );
  }

  if (
    (allEnabled.includes("ema") || allEnabled.includes("ema_close")) &&
    !signalParams.ema_period &&
    !signalParams.entry_ema_period &&
    !signalParams.exit_ema_period
  ) {
    throw new BadRequestException(
      "EMA signals require an EMA period to be defined",
    );
  }

  // DATA-02: Indicator Convergence validation
  const maxCandles = parseInt(process.env.KLINE_MAX_CANDLES || "200", 10);

  // Proactively scan all keys in signalParams for any indicator periods to protect against convergence failures
  const indicatorPeriods: number[] = [];
  for (const [key, val] of Object.entries(signalParams)) {
    const lowerKey = key.toLowerCase();
    const isPeriodKey =
      lowerKey.includes("period") ||
      lowerKey.includes("slow") ||
      lowerKey.includes("fast") ||
      lowerKey.includes("_ema");
    if (isPeriodKey) {
      const parsed = parseInt(String(val), 10);
      if (!isNaN(parsed)) {
        indicatorPeriods.push(parsed);

        // If this is a supertrend period (including layered supertrend like supertrend_2_period), enforce the 5x warmup limit
        if (lowerKey.includes("supertrend")) {
          if (parsed * 5 >= maxCandles) {
            throw new BadRequestException(
              `Supertrend ATR period ${parsed} is too large for current KLINE_MAX_CANDLES (${maxCandles}). The required warmup (${parsed * 5} candles) exceeds or equals KLINE_MAX_CANDLES. Please use an ATR Period < ${Math.floor(maxCandles / 5)} or increase KLINE_MAX_CANDLES.`,
            );
          }
        }
      }
    }
  }

  for (const p of indicatorPeriods) {
    if (p >= maxCandles * 0.5) {
      throw new BadRequestException(
        `Indicator period ${p} is too large for current KLINE_MAX_CANDLES (${maxCandles}). Values may not converge for reliable signals. Use a period < ${Math.floor(maxCandles * 0.5)} or increase KLINE_MAX_CANDLES.`,
      );
    }
  }

  // Validate composite multi-parameter warmups against KlineStore's hard cap (500).
  // Strategies requiring between KLINE_MAX_CANDLES and 500 candles are allowed and dynamically expanded in KlineStore.
  const hardMaxCandles = 500;
  const macdWarmupKeys = Object.keys(signalParams).filter((k) => /^macd_slow(?:_\d+)?$/i.test(k));
  for (const slowKey of macdWarmupKeys) {
    const suffix = slowKey.slice('macd_slow'.length);
    const fast = parseInt(String(signalParams[`macd_fast${suffix}`] ?? signalParams.macd_fast ?? 12), 10) || 12;
    const slow = parseInt(String(signalParams[slowKey] ?? 26), 10) || 26;
    const sig = parseInt(String(signalParams[`macd_signal${suffix}`] ?? signalParams.macd_signal ?? 9), 10) || 9;
    const macdReq = (Math.max(fast, slow) + sig) * 2;
    if (macdReq > hardMaxCandles) {
      throw new BadRequestException(
        `MACD warmup (${macdReq} candles for ${fast}/${slow}/${sig}) exceeds the maximum supported buffer (${hardMaxCandles} candles). Reduce MACD Slow or Signal period.`,
      );
    }
  }
  const slopeWarmupKeys = Object.keys(signalParams).filter((k) => /^ema_slope_period(?:_\d+)?$/i.test(k));
  for (const pKey of slopeWarmupKeys) {
    const suffix = pKey.slice('ema_slope_period'.length);
    const p = Math.max(2, parseInt(String(signalParams[pKey] ?? 50), 10) || 50);
    const lb = Math.max(1, parseInt(String(signalParams[`ema_slope_lookback${suffix}`] ?? signalParams.ema_slope_lookback ?? 3), 10) || 3);
    const slopeReq = p + lb + 2;
    if (slopeReq > hardMaxCandles) {
      throw new BadRequestException(
        `EMA Slope warmup (${slopeReq} candles) exceeds the maximum supported buffer (${hardMaxCandles} candles). Reduce EMA Period or Lookback.`,
      );
    }
  }

  if (
    config.slippage_warning_threshold != null &&
    (!Number.isFinite(config.slippage_warning_threshold) ||
      config.slippage_warning_threshold < 0 ||
      config.slippage_warning_threshold > 1)
  ) {
    throw new BadRequestException(
      "Slippage warning threshold must be between 0 and 1 (0–100%). Repair the saved threshold before applying this configuration.",
    );
  }

  if (
    config.max_fee_drag_pct != null &&
    (!Number.isFinite(config.max_fee_drag_pct) ||
      config.max_fee_drag_pct < 0 ||
      config.max_fee_drag_pct > 50)
  ) {
    throw new BadRequestException(
      "Max fee drag (% of 1R) must be between 0 (disabled) and 50.",
    );
  }

  // 5. Risk Constraints
  const riskPerTrade = config.risk_pct_per_trade ?? 0;
  const maxTotalRisk = config.max_total_risk_pct ?? 100;
  if (riskPerTrade > maxTotalRisk) {
    throw new BadRequestException(
      "Risk per trade cannot exceed maximum total risk",
    );
  }

  if (
    config.slippage_abort_threshold != null &&
    config.slippage_abort_threshold > CONFIG_LIMITS.SLIPPAGE_ABORT_MAX
  ) {
    throw new BadRequestException(
      `Slippage abort threshold cannot exceed ${CONFIG_LIMITS.SLIPPAGE_ABORT_MAX * 100}%`,
    );
  }

  // SENTINEL: Validate Record properties to prevent Stored XSS, injection, or DoS
  const validateRecord = (
    name: string,
    record: any,
    maxKeys: number,
    valueValidator: (val: any) => boolean,
    valError: string,
  ) => {
    if (!record || typeof record !== "object" || Array.isArray(record)) return;
    const keys = Object.keys(record);
    if (keys.length > maxKeys) {
      throw new BadRequestException(`${name} cannot exceed ${maxKeys} entries`);
    }
    for (const k of keys) {
      if (
        k.length > 50 ||
        !/^[a-zA-Z0-9_\-]*$/.test(k) ||
        /<[a-zA-Z!/]/.test(k)
      ) {
        throw new BadRequestException(`Invalid key format in ${name}`);
      }
      if (!valueValidator(record[k])) {
        throw new BadRequestException(`${valError} for key "${k}"`);
      }
    }
  };

  validateRecord(
    "exit_signal_delays",
    config.exit_signal_delays,
    50,
    (v) =>
      (typeof v === "number" && !isNaN(v) && v >= 0 && v <= 86400) ||
      (typeof v === "string" && /^\d+c$/.test(v)),
    "exit_signal_delays values must be numbers between 0 and 86400 or a valid candle delay format like '3c'",
  );

  validateRecord(
    "exit_signal_actions",
    config.exit_signal_actions,
    50,
    (v) => v === "close" || v === "lock_sl",
    "exit_signal_actions values must be 'close' or 'lock_sl'",
  );

  validateRecord(
    "signal_timeframes",
    config.signal_timeframes,
    50,
    (v) =>
      typeof v === "string" &&
      v.length <= 10 &&
      /^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M|default)$/.test(v),
    "signal_timeframes values must be valid Binance kline intervals",
  );

  validateRecord(
    "scanner_weights",
    config.scanner_weights,
    10,
    (v) => typeof v === "number" && !isNaN(v) && v >= 0 && v <= 100,
    "scanner_weights values must be numbers between 0 and 100",
  );

  if (
    config.signal_params &&
    typeof config.signal_params === "object" &&
    !Array.isArray(config.signal_params)
  ) {
    const keys = Object.keys(config.signal_params);
    if (keys.length > 200) {
      throw new BadRequestException("signal_params cannot exceed 200 entries");
    }
    const valPrimitive = (v: any): boolean => {
      if (v === null || v === undefined) return true;
      const t = typeof v;
      if (t === "boolean" || t === "number") return !isNaN(v);
      if (t === "string") return v.length <= 100 && !/<[a-zA-Z!/]/.test(v);
      return false;
    };
    for (const k of keys) {
      if (
        k.length > 50 ||
        !/^[a-zA-Z0-9_\-]*$/.test(k) ||
        /<[a-zA-Z!/]/.test(k)
      ) {
        throw new BadRequestException("Invalid key format in signal_params");
      }
      const v = config.signal_params[k];
      if (Array.isArray(v)) {
        if (v.length > 50) {
          throw new BadRequestException(
            `Array values in signal_params for key "${k}" cannot exceed 50 items`,
          );
        }
        for (const item of v) {
          if (!valPrimitive(item)) {
            throw new BadRequestException(
              `Invalid value in signal_params array for key "${k}"`,
            );
          }
        }
      } else if (v && typeof v === "object") {
        throw new BadRequestException(
          `Nested objects in signal_params are not allowed for key "${k}"`,
        );
      } else {
        if (!valPrimitive(v)) {
          throw new BadRequestException(
            `Invalid value in signal_params for key "${k}"`,
          );
        }
      }
    }
  }
}

export function sanitizeSavedConfigForResume(
  rawConfig: any,
  mode: string,
  paperMode: boolean,
): any {
  const clean =
    rawConfig && typeof rawConfig === "object" ? { ...rawConfig } : {};
  clean.trading_mode = mode;
  clean.paper_mode = paperMode;
  clean.scan_interval = clean.scan_interval || "5m";
  clean.strategy_label = clean.strategy_label || "Momentum Strategy";

  for (const mapKey of [
    "signal_timeframes",
    "exit_signal_delays",
    "exit_signal_actions",
    "scanner_weights",
  ] as const) {
    if (
      clean[mapKey] &&
      typeof clean[mapKey] === "object" &&
      !Array.isArray(clean[mapKey])
    ) {
      const filtered: Record<string, any> = {};
      for (const [k, v] of Object.entries(clean[mapKey])) {
        if (v !== null && v !== undefined && v !== "") {
          filtered[k] = v;
        }
      }
      clean[mapKey] = filtered;
    }
  }

  if (typeof clean.signal_params === "string") {
    try {
      clean.signal_params = JSON.parse(clean.signal_params || "{}");
    } catch {
      clean.signal_params = {};
    }
  }

  return clean;
}

export function deepMergeConfig(target: any, source: any): any {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return source;
  }
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    return source;
  }

  const output = { ...target };
  Object.keys(source).forEach((key) => {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      return;
    }
    if (source[key] instanceof Object && !Array.isArray(source[key])) {
      if (key in target) {
        output[key] = deepMergeConfig(target[key], source[key]);
      } else {
        output[key] = deepMergeConfig({}, source[key]);
      }
    } else {
      output[key] = source[key];
    }
  });
  return output;
}
