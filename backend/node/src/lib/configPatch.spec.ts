import { BadRequestException } from "@nestjs/common";
import { applyConfigPatch, stripDangerousKeys } from "./configPatch";

describe("configPatch", () => {
  it("deep-merges nested map fields while preserving omitted keys and variants", () => {
    const baseConfig = {
      strategy_label: "Top 0.1% 1h 2.7sl",
      scan_interval: "1h",
      sl_distance_pct: 2.7,
      risk_pct_per_trade: 1.5,
      enabled_signals: ["ema_dual", "rsi"],
      signal_params: {
        ema_dual: { fast_period: 9, slow_period: 21 },
        rsi: { period: 14, overbought: 70 },
      },
      signal_timeframes: {
        ema_dual: "1h",
        rsi: "15m",
      },
      scanner_weights: {
        momentum: 0.5,
        volatility: 0.3,
        trend: 0.2,
      },
      strategy_variants: [
        {
          strategy_label: "Variant B",
          sl_distance_pct: 1.8,
          risk_pct_per_trade: 1.0,
        },
      ],
    };

    const patch = {
      sl_distance_pct: 3.1,
      signal_params: {
        ema_dual: { fast_period: 12 },
        rsi: null, // Explicit removal of sub-key per RFC 7396
      },
      scanner_weights: {
        momentum: 0.6,
      },
    };

    const merged = applyConfigPatch(baseConfig, patch);

    expect(merged.strategy_label).toBe("Top 0.1% 1h 2.7sl");
    expect(merged.scan_interval).toBe("1h");
    expect(merged.sl_distance_pct).toBe(3.1);
    expect(merged.risk_pct_per_trade).toBe(1.5);
    expect(merged.enabled_signals).toEqual(["ema_dual", "rsi"]);
    expect(merged.signal_params).toEqual({
      ema_dual: { fast_period: 12, slow_period: 21 },
    });
    expect(merged.signal_timeframes).toEqual({
      ema_dual: "1h",
      rsi: "15m",
    });
    expect(merged.scanner_weights).toEqual({
      momentum: 0.6,
      volatility: 0.3,
      trend: 0.2,
    });
    expect(merged.strategy_variants).toHaveLength(1);
    expect(merged.strategy_variants[0].strategy_label).toBe("Variant B");
  });

  it("replaces arrays atomically rather than concatenating them", () => {
    const baseConfig = {
      enabled_signals: ["ema_dual", "rsi"],
      live_rr_sequence: [1.5, 2.5, 4.0],
    };
    const merged = applyConfigPatch(baseConfig, {
      enabled_signals: ["htf_breakout"],
      live_rr_sequence: [2.0, 3.5],
    });
    expect(merged.enabled_signals).toEqual(["htf_breakout"]);
    expect(merged.live_rr_sequence).toEqual([2.0, 3.5]);
  });

  it("targets a specific variant when targetStrategyLabel matches a variant", () => {
    const baseConfig = {
      strategy_label: "Base Strategy",
      sl_distance_pct: 2.5,
      strategy_variants: [
        {
          strategy_label: "Scalp Variant",
          sl_distance_pct: 1.5,
          signal_params: { rsi: { period: 14, oversold: 30 } },
        },
        {
          strategy_label: "Swing Variant",
          sl_distance_pct: 4.0,
        },
      ],
    };

    const merged = applyConfigPatch(
      baseConfig,
      {
        sl_distance_pct: 1.9,
        signal_params: { rsi: { oversold: 25 } },
        strategy_variants: [{ strategy_label: "Nested Illegal" }],
      },
      { targetStrategyLabel: "Scalp Variant" },
    );

    expect(merged.sl_distance_pct).toBe(2.5);
    expect(merged.strategy_variants[0].sl_distance_pct).toBe(1.9);
    expect(merged.strategy_variants[0].signal_params).toEqual({
      rsi: { period: 14, oversold: 25 },
    });
    expect(merged.strategy_variants[0].strategy_variants).toBeUndefined();
    expect(merged.strategy_variants[1].sl_distance_pct).toBe(4.0);
  });

  it("throws BadRequestException when targetStrategyLabel is not found", () => {
    expect(() =>
      applyConfigPatch(
        { strategy_label: "Base", strategy_variants: [] },
        { sl_distance_pct: 2.0 },
        { targetStrategyLabel: "Missing Variant" },
      ),
    ).toThrow(BadRequestException);
  });

  it("strips prototype-pollution keys recursively", () => {
    const malicious = JSON.parse(
      '{"sl_distance_pct": 2.2, "__proto__": {"polluted": true}, "signal_params": {"constructor": {"prototype": {"bad": 1}}, "ema_dual": {"fast_period": 8}}}',
    );
    const cleaned = stripDangerousKeys(malicious);
    expect(Object.prototype.hasOwnProperty.call(cleaned, "__proto__")).toBe(false);
    expect(({} as any).polluted).toBeUndefined();

    const merged = applyConfigPatch({ signal_params: { ema_dual: { slow_period: 21 } } }, malicious);
    expect(merged.signal_params).toEqual({
      ema_dual: { fast_period: 8, slow_period: 21 },
    });
    expect(({} as any).polluted).toBeUndefined();
    expect(({} as any).bad).toBeUndefined();
  });

  it("throws BadRequestException for non-object patch payloads", () => {
    expect(() => applyConfigPatch({}, null as any)).toThrow(BadRequestException);
    expect(() => applyConfigPatch({}, [] as any)).toThrow(BadRequestException);
  });
});
