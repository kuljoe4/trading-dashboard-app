import type { SessionConfig } from '../models/SessionConfig';

export type RiskScalingMode =
  | 'fixed'
  | 'auto_edge'
  | 'martingale'
  | 'anti_martingale'
  | 'cold_throttle'
  | 'regime_scaler'
  | 'fractional_kelly';

export type RegimeState = 'neutral' | 'boost' | 'throttle' | 'reset';

export interface AdaptiveRiskDecision {
  mode: RiskScalingMode;
  effectiveRiskPct: number;
  baseMaxTotalRiskPct: number;
  effectiveMaxTotalRiskPct: number;
  activeMultiplier: number;
  step: number;
  regimeState: RegimeState;
  martingaleActive: boolean;
  consecutiveLosses: number;
  consecutiveWins: number;
  thresholdReset: boolean;
  rollingPf: number | null;
  rollingWrPct: number | null;
  kellyFullPct?: number | null;
}

export interface AdaptiveClosedTradeLike {
  strategy_label?: string;
  pnl?: number;
  rr?: number;
  risk_usdt?: number;
  initial_risk_usdt?: number | null;
  martingale_threshold_reset?: boolean;
}

const VALID_MODES = new Set<RiskScalingMode>([
  'fixed',
  'auto_edge',
  'martingale',
  'anti_martingale',
  'cold_throttle',
  'regime_scaler',
  'fractional_kelly',
]);

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

/**
 * Resolves the active risk scaling mode with 100% backward compatibility
 * for legacy presets where only `martingale_enabled: true` is set.
 */
export function resolveRiskScalingMode(config?: Partial<SessionConfig> | null): RiskScalingMode {
  const raw = config?.risk_scaling_mode;
  if (raw && VALID_MODES.has(raw as RiskScalingMode)) {
    // Respect explicit non-fixed mode; if explicit 'fixed' AND legacy martingale_enabled is true
    // only treat as martingale if risk_scaling_mode was omitted.
    return raw as RiskScalingMode;
  }
  if (config?.martingale_enabled === true) {
    return 'martingale';
  }
  return 'fixed';
}

/**
 * Extracts a size-invariant signed unit outcome (R-multiple when available, else PnL)
 * so the rolling regime detector reads underlying strategy quality without multiplier feedback distortion.
 */
export function extractTradeSignalUnit(trade: AdaptiveClosedTradeLike): number {
  const pnl = Number(trade.pnl) || 0;
  const riskBase = Number(trade.initial_risk_usdt) || Number(trade.risk_usdt) || 0;
  if (riskBase > 1e-9) {
    return pnl / riskBase;
  }
  const rr = Number(trade.rr);
  if (Number.isFinite(rr) && rr !== 0) {
    return rr;
  }
  return pnl;
}

/**
 * O(1)-step incremental tracker for BacktestService and sequential simulations.
 * Maintains tiny scalar counters and a fixed-size Float64Array ring buffer (zero per-trade allocations).
 */
export class AdaptiveRiskTracker {
  readonly mode: RiskScalingMode;
  private readonly baseRiskPct: number;
  private readonly baseMaxTotalRiskPct: number;
  private readonly scaleMaxTotalRisk: boolean;

  // Martingale params
  private readonly martMult: number;
  private readonly martMaxSteps: number;
  private readonly martResetPct: number;
  private readonly martPostReset: 'restart' | 'wait';

  // Anti-Martingale params
  private readonly antiMult: number;
  private readonly antiMaxSteps: number;
  private readonly antiMaxRiskPct: number;

  // Cold-Throttle params
  private readonly coldFactor: number;
  private readonly coldMinMult: number;
  private readonly coldRecoveryWins: number;

  // Regime Scaler params
  private readonly regimeWindow: number;
  private readonly regimePfBoost: number;
  private readonly regimePfCut: number;
  private readonly regimeWrBoost: number;
  private readonly regimeBoostMult: number;
  private readonly regimeThrottleMult: number;
  private readonly regimeMaxRiskPct: number;
  private readonly regimeMinSample: number;

  // Fractional Kelly Criterion params
  private readonly kellyFraction: number;
  private readonly kellyWindow: number;
  private readonly kellyMinRiskPct: number;
  private readonly kellyMaxRiskPct: number;
  private readonly kellyMinSample: number;

  // Running scalar state
  private consecutiveLosses = 0;
  private consecutiveWins = 0;
  private throttleStep = 0;
  private recoveryWinCount = 0;

  // O(1) circular buffer for Rolling PF / Win Rate / Kelly payoff odds (allocated only when needed)
  private readonly ring: Float64Array | null;
  private readonly ringCapacity: number;
  private ringHead = 0;
  private ringCount = 0;
  private ringGrossWin = 0;
  private ringGrossLoss = 0;
  private ringWinCount = 0;
  private ringLossCount = 0;

  constructor(config?: Partial<SessionConfig> | null) {
    this.mode = resolveRiskScalingMode(config);
    this.baseRiskPct = Math.max(0.05, Number(config?.risk_pct_per_trade) || 1.0);
    this.baseMaxTotalRiskPct = clamp(Number(config?.max_total_risk_pct) || 5.0, 0.1, 100.0);
    this.scaleMaxTotalRisk = config?.adaptive_scale_max_total_risk !== false;

    this.martMult = clamp(Number(config?.martingale_multiplier) || 2.0, 1.0, 10.0);
    this.martMaxSteps = Math.round(clamp(Number(config?.martingale_max_steps) || 3, 1, 20));
    this.martResetPct = clamp(Number(config?.martingale_reset_threshold_pct) || 4.0, 0.1, 100.0);
    this.martPostReset = config?.martingale_post_reset_behavior === 'restart' ? 'restart' : 'wait';

    this.antiMult = clamp(Number(config?.anti_martingale_multiplier) || 1.35, 1.05, 3.0);
    this.antiMaxSteps = Math.round(clamp(Number(config?.anti_martingale_max_steps) || 3, 1, 10));
    this.antiMaxRiskPct = clamp(Number(config?.anti_martingale_max_risk_pct) || 4.0, 0.1, 20.0);

    this.coldFactor = clamp(Number(config?.cold_throttle_step_factor) || 0.75, 0.3, 0.95);
    this.coldMinMult = clamp(Number(config?.cold_throttle_min_multiplier) || 0.35, 0.1, 0.95);
    this.coldRecoveryWins = Math.round(clamp(Number(config?.cold_throttle_recovery_wins) || 2, 1, 5));

    this.regimeWindow = Math.round(clamp(Number(config?.regime_window_trades) || 20, 5, 100));
    this.regimePfBoost = clamp(Number(config?.regime_pf_boost_threshold) || 1.6, 1.0, 5.0);
    this.regimePfCut = clamp(Number(config?.regime_pf_cut_threshold) || 1.0, 0.2, 2.0);
    this.regimeWrBoost = clamp(Number(config?.regime_wr_boost_pct) || 50, 20, 85);
    this.regimeBoostMult = clamp(Number(config?.regime_boost_multiplier) || 1.35, 1.0, 3.0);
    this.regimeThrottleMult = clamp(Number(config?.regime_throttle_multiplier) || 0.4, 0.1, 1.0);
    this.regimeMaxRiskPct = clamp(Number(config?.regime_max_risk_pct) || 4.0, 0.1, 20.0);
    this.regimeMinSample = Math.min(this.regimeWindow, Math.max(3, Math.ceil(this.regimeWindow * 0.25)));

    this.kellyFraction = clamp(Number(config?.kelly_fraction) || 0.25, 0.05, 1.0);
    this.kellyWindow = Math.round(clamp(Number(config?.kelly_window_trades) || 30, 10, 200));
    const rawKellyMin = clamp(Number(config?.kelly_min_risk_pct) || 0.25, 0.05, 5.0);
    const rawKellyMax = clamp(Number(config?.kelly_max_risk_pct) || 4.0, 0.5, 20.0);
    this.kellyMinRiskPct = Math.min(rawKellyMin, rawKellyMax);
    this.kellyMaxRiskPct = Math.max(rawKellyMin, rawKellyMax);
    this.kellyMinSample = Math.min(this.kellyWindow, Math.max(5, Math.ceil(this.kellyWindow * 0.25)));

    if (this.mode === 'regime_scaler' || this.mode === 'auto_edge') {
      this.ringCapacity = this.regimeWindow;
      this.ring = new Float64Array(this.ringCapacity);
    } else if (this.mode === 'fractional_kelly') {
      this.ringCapacity = this.kellyWindow;
      this.ring = new Float64Array(this.ringCapacity);
    } else {
      this.ringCapacity = 0;
      this.ring = null;
    }
  }

  private resolveEffectiveMaxTotalRiskPct(activeMultiplier: number, effectiveRiskPct: number): number {
    if (this.mode === 'fixed' || !this.scaleMaxTotalRisk) {
      return this.baseMaxTotalRiskPct;
    }
    const scaled = this.baseMaxTotalRiskPct * activeMultiplier;
    return round4(clamp(Math.max(effectiveRiskPct, scaled), 0.1, 100.0));
  }

  /**
   * Computes the risk decision for the NEXT trade in O(1) time.
   */
  getNextDecision(): AdaptiveRiskDecision {
    const base = this.baseRiskPct;
    const baseMax = this.baseMaxTotalRiskPct;
    if (this.mode === 'fixed') {
      return {
        mode: 'fixed',
        effectiveRiskPct: base,
        baseMaxTotalRiskPct: baseMax,
        effectiveMaxTotalRiskPct: baseMax,
        activeMultiplier: 1.0,
        step: 0,
        regimeState: 'neutral',
        martingaleActive: false,
        consecutiveLosses: 0,
        consecutiveWins: 0,
        thresholdReset: false,
        rollingPf: null,
        rollingWrPct: null,
      };
    }

    if (this.mode === 'martingale') {
      if (this.consecutiveLosses > 0) {
        const steps = Math.min(this.consecutiveLosses, this.martMaxSteps);
        const mult = Math.pow(this.martMult, steps);
        const newRiskPct = base * mult;
        if (newRiskPct > this.martResetPct) {
          return {
            mode: 'martingale',
            effectiveRiskPct: base,
            baseMaxTotalRiskPct: baseMax,
            effectiveMaxTotalRiskPct: baseMax,
            activeMultiplier: 1.0,
            step: 0,
            regimeState: 'reset',
            martingaleActive: false,
            consecutiveLosses: this.consecutiveLosses,
            consecutiveWins: this.consecutiveWins,
            thresholdReset: true,
            rollingPf: null,
            rollingWrPct: null,
          };
        }
        const activeMult = round4(mult);
        return {
          mode: 'martingale',
          effectiveRiskPct: newRiskPct,
          baseMaxTotalRiskPct: baseMax,
          effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(activeMult, newRiskPct),
          activeMultiplier: activeMult,
          step: steps,
          regimeState: 'boost',
          martingaleActive: true,
          consecutiveLosses: this.consecutiveLosses,
          consecutiveWins: this.consecutiveWins,
          thresholdReset: false,
          rollingPf: null,
          rollingWrPct: null,
        };
      }
      return {
        mode: 'martingale',
        effectiveRiskPct: base,
        baseMaxTotalRiskPct: baseMax,
        effectiveMaxTotalRiskPct: baseMax,
        activeMultiplier: 1.0,
        step: 0,
        regimeState: 'neutral',
        martingaleActive: false,
        consecutiveLosses: 0,
        consecutiveWins: this.consecutiveWins,
        thresholdReset: false,
        rollingPf: null,
        rollingWrPct: null,
      };
    }

    if (this.mode === 'anti_martingale') {
      if (this.consecutiveWins > 0) {
        const steps = Math.min(this.consecutiveWins, this.antiMaxSteps);
        const rawMult = Math.pow(this.antiMult, steps);
        const maxMultByRisk = Math.max(1.0, this.antiMaxRiskPct / base);
        const cappedMult = round4(Math.min(rawMult, maxMultByRisk));
        const effectiveRiskPct = base * cappedMult;
        return {
          mode: 'anti_martingale',
          effectiveRiskPct,
          baseMaxTotalRiskPct: baseMax,
          effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(cappedMult, effectiveRiskPct),
          activeMultiplier: cappedMult,
          step: steps,
          regimeState: cappedMult > 1.0001 ? 'boost' : 'neutral',
          martingaleActive: cappedMult > 1.0001,
          consecutiveLosses: this.consecutiveLosses,
          consecutiveWins: this.consecutiveWins,
          thresholdReset: false,
          rollingPf: null,
          rollingWrPct: null,
        };
      }
      return {
        mode: 'anti_martingale',
        effectiveRiskPct: base,
        baseMaxTotalRiskPct: baseMax,
        effectiveMaxTotalRiskPct: baseMax,
        activeMultiplier: 1.0,
        step: 0,
        regimeState: 'neutral',
        martingaleActive: false,
        consecutiveLosses: this.consecutiveLosses,
        consecutiveWins: 0,
        thresholdReset: false,
        rollingPf: null,
        rollingWrPct: null,
      };
    }

    if (this.mode === 'cold_throttle') {
      if (this.throttleStep > 0) {
        const rawMult = Math.pow(this.coldFactor, this.throttleStep);
        const activeMult = round4(Math.max(this.coldMinMult, rawMult));
        const effectiveRiskPct = base * activeMult;
        return {
          mode: 'cold_throttle',
          effectiveRiskPct,
          baseMaxTotalRiskPct: baseMax,
          effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(activeMult, effectiveRiskPct),
          activeMultiplier: activeMult,
          step: this.throttleStep,
          regimeState: activeMult < 0.9999 ? 'throttle' : 'neutral',
          martingaleActive: activeMult < 0.9999,
          consecutiveLosses: this.consecutiveLosses,
          consecutiveWins: this.consecutiveWins,
          thresholdReset: false,
          rollingPf: null,
          rollingWrPct: null,
        };
      }
      return {
        mode: 'cold_throttle',
        effectiveRiskPct: base,
        baseMaxTotalRiskPct: baseMax,
        effectiveMaxTotalRiskPct: baseMax,
        activeMultiplier: 1.0,
        step: 0,
        regimeState: 'neutral',
        martingaleActive: false,
        consecutiveLosses: this.consecutiveLosses,
        consecutiveWins: this.consecutiveWins,
        thresholdReset: false,
        rollingPf: null,
        rollingWrPct: null,
      };
    }

    if (this.mode === 'fractional_kelly') {
      if (this.ringCount < this.kellyMinSample) {
        return {
          mode: 'fractional_kelly',
          effectiveRiskPct: base,
          baseMaxTotalRiskPct: baseMax,
          effectiveMaxTotalRiskPct: baseMax,
          activeMultiplier: 1.0,
          step: 0,
          regimeState: 'neutral',
          martingaleActive: false,
          consecutiveLosses: this.consecutiveLosses,
          consecutiveWins: this.consecutiveWins,
          thresholdReset: false,
          rollingPf: null,
          rollingWrPct: null,
          kellyFullPct: null,
        };
      }

      const winRate = this.ringWinCount / this.ringCount;
      const rollingWrPct = winRate * 100;
      const rollingPf = this.ringGrossLoss > 1e-9
        ? this.ringGrossWin / this.ringGrossLoss
        : (this.ringGrossWin > 0 ? 99 : 1.0);
      const avgWin = this.ringWinCount > 0 ? this.ringGrossWin / this.ringWinCount : 0;
      const avgLoss = this.ringLossCount > 0 ? this.ringGrossLoss / this.ringLossCount : 0;
      const payoffRatio = avgLoss > 1e-9 ? avgWin / avgLoss : (avgWin > 0 ? 10.0 : 0);
      const fullKelly = payoffRatio > 1e-9 ? (winRate - (1 - winRate) / payoffRatio) : 0;
      const fullKellyPct = fullKelly * 100;
      const rawTargetRiskPct = fullKelly > 0 ? fullKellyPct * this.kellyFraction : 0;
      const effectiveRiskPct = round4(clamp(rawTargetRiskPct, this.kellyMinRiskPct, this.kellyMaxRiskPct));
      const activeMult = round4(effectiveRiskPct / base);
      const regimeState: RegimeState = activeMult > 1.0001
        ? 'boost'
        : activeMult < 0.9999
          ? 'throttle'
          : 'neutral';

      return {
        mode: 'fractional_kelly',
        effectiveRiskPct,
        baseMaxTotalRiskPct: baseMax,
        effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(activeMult, effectiveRiskPct),
        activeMultiplier: activeMult,
        step: regimeState === 'boost' ? 1 : regimeState === 'throttle' ? -1 : 0,
        regimeState,
        martingaleActive: Math.abs(activeMult - 1.0) > 0.0001,
        consecutiveLosses: this.consecutiveLosses,
        consecutiveWins: this.consecutiveWins,
        thresholdReset: false,
        rollingPf: round4(Math.min(rollingPf, 99)),
        rollingWrPct: round4(rollingWrPct),
        kellyFullPct: round4(fullKellyPct),
      };
    }

    if (this.mode === 'auto_edge') {
      if (this.ringCount < this.regimeMinSample) {
        if (this.throttleStep > 0) {
          const activeMult = round4(Math.max(this.coldMinMult, Math.pow(this.coldFactor, this.throttleStep)));
          const effectiveRiskPct = base * activeMult;
          return {
            mode: 'auto_edge',
            effectiveRiskPct,
            baseMaxTotalRiskPct: baseMax,
            effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(activeMult, effectiveRiskPct),
            activeMultiplier: activeMult,
            step: -this.throttleStep,
            regimeState: activeMult < 0.9999 ? 'throttle' : 'neutral',
            martingaleActive: activeMult < 0.9999,
            consecutiveLosses: this.consecutiveLosses,
            consecutiveWins: this.consecutiveWins,
            thresholdReset: false,
            rollingPf: null,
            rollingWrPct: null,
            kellyFullPct: null,
          };
        }
        return {
          mode: 'auto_edge',
          effectiveRiskPct: base,
          baseMaxTotalRiskPct: baseMax,
          effectiveMaxTotalRiskPct: baseMax,
          activeMultiplier: 1.0,
          step: 0,
          regimeState: 'neutral',
          martingaleActive: false,
          consecutiveLosses: this.consecutiveLosses,
          consecutiveWins: this.consecutiveWins,
          thresholdReset: false,
          rollingPf: null,
          rollingWrPct: null,
          kellyFullPct: null,
        };
      }

      const winRate = this.ringWinCount / this.ringCount;
      const rollingWrPct = winRate * 100;
      const rollingPf = this.ringGrossLoss > 1e-9
        ? this.ringGrossWin / this.ringGrossLoss
        : (this.ringGrossWin > 0 ? 99 : 1.0);
      const avgWin = this.ringWinCount > 0 ? this.ringGrossWin / this.ringWinCount : 0;
      const avgLoss = this.ringLossCount > 0 ? this.ringGrossLoss / this.ringLossCount : 0;
      const payoffRatio = avgLoss > 1e-9 ? avgWin / avgLoss : (avgWin > 0 ? 10.0 : 0);
      const fullKelly = payoffRatio > 1e-9 ? (winRate - (1 - winRate) / payoffRatio) : 0;
      const fullKellyPct = fullKelly * 100;

      if (rollingPf <= this.regimePfCut || fullKelly <= 0) {
        const coldFloor = Math.min(this.coldMinMult, this.regimeThrottleMult);
        const streakMult = Math.max(coldFloor, Math.pow(this.coldFactor, Math.max(1, this.throttleStep)));
        const activeMult = round4(Math.min(this.regimeThrottleMult, streakMult));
        const effectiveRiskPct = base * activeMult;
        return {
          mode: 'auto_edge',
          effectiveRiskPct,
          baseMaxTotalRiskPct: baseMax,
          effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(activeMult, effectiveRiskPct),
          activeMultiplier: activeMult,
          step: -Math.max(1, this.throttleStep),
          regimeState: activeMult < 0.9999 ? 'throttle' : 'neutral',
          martingaleActive: activeMult < 0.9999,
          consecutiveLosses: this.consecutiveLosses,
          consecutiveWins: this.consecutiveWins,
          thresholdReset: false,
          rollingPf: round4(Math.min(rollingPf, 99)),
          rollingWrPct: round4(rollingWrPct),
          kellyFullPct: round4(fullKellyPct),
        };
      }

      if (rollingPf >= this.regimePfBoost && rollingWrPct >= this.regimeWrBoost && fullKelly > 0) {
        const kellyCapRiskPct = clamp(fullKellyPct * this.kellyFraction, this.kellyMinRiskPct, this.kellyMaxRiskPct);
        const hardCapRiskPct = Math.min(this.antiMaxRiskPct, this.regimeMaxRiskPct, Math.max(base, kellyCapRiskPct));
        const winSteps = Math.min(this.consecutiveWins, this.antiMaxSteps);
        const streakBoost = winSteps > 0 ? Math.pow(this.antiMult, winSteps) : 1.0;
        const maxMult = Math.max(1.0, hardCapRiskPct / base);
        const activeMult = round4(Math.min(this.regimeBoostMult * streakBoost, maxMult));
        const effectiveRiskPct = base * activeMult;
        return {
          mode: 'auto_edge',
          effectiveRiskPct,
          baseMaxTotalRiskPct: baseMax,
          effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(activeMult, effectiveRiskPct),
          activeMultiplier: activeMult,
          step: activeMult > 1.0001 ? winSteps + 1 : 0,
          regimeState: activeMult > 1.0001 ? 'boost' : 'neutral',
          martingaleActive: activeMult > 1.0001,
          consecutiveLosses: this.consecutiveLosses,
          consecutiveWins: this.consecutiveWins,
          thresholdReset: false,
          rollingPf: round4(Math.min(rollingPf, 99)),
          rollingWrPct: round4(rollingWrPct),
          kellyFullPct: round4(fullKellyPct),
        };
      }

      if (this.throttleStep > 0) {
        const activeMult = round4(Math.max(this.coldMinMult, Math.pow(this.coldFactor, this.throttleStep)));
        const effectiveRiskPct = base * activeMult;
        return {
          mode: 'auto_edge',
          effectiveRiskPct,
          baseMaxTotalRiskPct: baseMax,
          effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(activeMult, effectiveRiskPct),
          activeMultiplier: activeMult,
          step: -this.throttleStep,
          regimeState: activeMult < 0.9999 ? 'throttle' : 'neutral',
          martingaleActive: activeMult < 0.9999,
          consecutiveLosses: this.consecutiveLosses,
          consecutiveWins: this.consecutiveWins,
          thresholdReset: false,
          rollingPf: round4(Math.min(rollingPf, 99)),
          rollingWrPct: round4(rollingWrPct),
          kellyFullPct: round4(fullKellyPct),
        };
      }

      return {
        mode: 'auto_edge',
        effectiveRiskPct: base,
        baseMaxTotalRiskPct: baseMax,
        effectiveMaxTotalRiskPct: baseMax,
        activeMultiplier: 1.0,
        step: 0,
        regimeState: 'neutral',
        martingaleActive: false,
        consecutiveLosses: this.consecutiveLosses,
        consecutiveWins: this.consecutiveWins,
        thresholdReset: false,
        rollingPf: round4(Math.min(rollingPf, 99)),
        rollingWrPct: round4(rollingWrPct),
        kellyFullPct: round4(fullKellyPct),
      };
    }

    // regime_scaler
    if (this.ringCount < this.regimeMinSample) {
      return {
        mode: 'regime_scaler',
        effectiveRiskPct: base,
        baseMaxTotalRiskPct: baseMax,
        effectiveMaxTotalRiskPct: baseMax,
        activeMultiplier: 1.0,
        step: 0,
        regimeState: 'neutral',
        martingaleActive: false,
        consecutiveLosses: this.consecutiveLosses,
        consecutiveWins: this.consecutiveWins,
        thresholdReset: false,
        rollingPf: null,
        rollingWrPct: null,
      };
    }

    const rollingPf = this.ringGrossLoss > 1e-9
      ? this.ringGrossWin / this.ringGrossLoss
      : (this.ringGrossWin > 0 ? 99 : 1.0);
    const rollingWrPct = (this.ringWinCount / this.ringCount) * 100;

    if (rollingPf >= this.regimePfBoost && rollingWrPct >= this.regimeWrBoost) {
      const maxMultByRisk = Math.max(1.0, this.regimeMaxRiskPct / base);
      const activeMult = round4(Math.min(this.regimeBoostMult, maxMultByRisk));
      const effectiveRiskPct = base * activeMult;
      return {
        mode: 'regime_scaler',
        effectiveRiskPct,
        baseMaxTotalRiskPct: baseMax,
        effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(activeMult, effectiveRiskPct),
        activeMultiplier: activeMult,
        step: 1,
        regimeState: activeMult > 1.0001 ? 'boost' : 'neutral',
        martingaleActive: activeMult > 1.0001,
        consecutiveLosses: this.consecutiveLosses,
        consecutiveWins: this.consecutiveWins,
        thresholdReset: false,
        rollingPf: round4(Math.min(rollingPf, 99)),
        rollingWrPct: round4(rollingWrPct),
      };
    }

    if (rollingPf <= this.regimePfCut) {
      const activeMult = round4(this.regimeThrottleMult);
      const effectiveRiskPct = base * activeMult;
      return {
        mode: 'regime_scaler',
        effectiveRiskPct,
        baseMaxTotalRiskPct: baseMax,
        effectiveMaxTotalRiskPct: this.resolveEffectiveMaxTotalRiskPct(activeMult, effectiveRiskPct),
        activeMultiplier: activeMult,
        step: -1,
        regimeState: activeMult < 0.9999 ? 'throttle' : 'neutral',
        martingaleActive: activeMult < 0.9999,
        consecutiveLosses: this.consecutiveLosses,
        consecutiveWins: this.consecutiveWins,
        thresholdReset: false,
        rollingPf: round4(Math.min(rollingPf, 99)),
        rollingWrPct: round4(rollingWrPct),
      };
    }

    return {
      mode: 'regime_scaler',
      effectiveRiskPct: base,
      baseMaxTotalRiskPct: baseMax,
      effectiveMaxTotalRiskPct: baseMax,
      activeMultiplier: 1.0,
      step: 0,
      regimeState: 'neutral',
      martingaleActive: false,
      consecutiveLosses: this.consecutiveLosses,
      consecutiveWins: this.consecutiveWins,
      thresholdReset: false,
      rollingPf: round4(Math.min(rollingPf, 99)),
      rollingWrPct: round4(rollingWrPct),
    };
  }

  /**
   * Records a closed trade in O(1) time with zero heap allocations.
   */
  recordClosedTrade(pnl: number, signalUnit?: number, thresholdReset?: boolean): void {
    if (this.mode === 'fixed') return;

    const p = Number(pnl) || 0;
    if (p > 0) {
      this.consecutiveWins++;
      this.consecutiveLosses = 0;
      if (this.throttleStep > 0) {
        this.recoveryWinCount++;
        if (this.recoveryWinCount >= this.coldRecoveryWins) {
          this.throttleStep = 0;
          this.recoveryWinCount = 0;
        }
      }
    } else if (p < 0) {
      this.consecutiveWins = 0;
      if (thresholdReset && this.martPostReset === 'restart') {
        this.consecutiveLosses = 0;
      } else {
        this.consecutiveLosses++;
      }
      this.recoveryWinCount = 0;
      this.throttleStep = Math.min(this.throttleStep + 1, 20);
    }

    if (this.ring && this.ringCapacity > 0) {
      const unit = Number.isFinite(signalUnit) ? (signalUnit as number) : p;
      if (this.ringCount === this.ringCapacity) {
        const exiting = this.ring[this.ringHead];
        if (exiting > 0) {
          this.ringGrossWin = Math.max(0, this.ringGrossWin - exiting);
          this.ringWinCount = Math.max(0, this.ringWinCount - 1);
        } else if (exiting < 0) {
          this.ringGrossLoss = Math.max(0, this.ringGrossLoss + exiting); // exiting is negative
          this.ringLossCount = Math.max(0, this.ringLossCount - 1);
        }
      } else {
        this.ringCount++;
      }

      this.ring[this.ringHead] = unit;
      if (unit > 0) {
        this.ringGrossWin += unit;
        this.ringWinCount++;
      } else if (unit < 0) {
        this.ringGrossLoss += -unit;
        this.ringLossCount++;
      }
      this.ringHead = (this.ringHead + 1) % this.ringCapacity;
    }
  }
}

/**
 * Bounded live-engine resolver for RiskEngine.
 * Expects `closedTradesNewestFirst` ordered newest -> oldest (matching PositionTracker / DB order).
 * Zero array cloning/sorting; exits immediately in O(1) when mode is 'fixed',
 * and scans at most `maxScan` strategy-matched trades otherwise.
 */
export function evaluateAdaptiveRiskFromHistory(
  config: Partial<SessionConfig>,
  closedTradesNewestFirst: AdaptiveClosedTradeLike[] = [],
  strategyLabel?: string,
): AdaptiveRiskDecision {
  const mode = resolveRiskScalingMode(config);
  const base = Math.max(0.05, Number(config?.risk_pct_per_trade) || 1.0);
  const baseMax = clamp(Number(config?.max_total_risk_pct) || 5.0, 0.1, 100.0);

  if (mode === 'fixed' || closedTradesNewestFirst.length === 0) {
    return {
      mode,
      effectiveRiskPct: base,
      baseMaxTotalRiskPct: baseMax,
      effectiveMaxTotalRiskPct: baseMax,
      activeMultiplier: 1.0,
      step: 0,
      regimeState: 'neutral',
      martingaleActive: false,
      consecutiveLosses: 0,
      consecutiveWins: 0,
      thresholdReset: false,
      rollingPf: null,
      rollingWrPct: null,
    };
  }

  const label = strategyLabel || config.strategy_label || 'default';
  const tracker = new AdaptiveRiskTracker(config);

  // Determine strict bounded tail length to inspect without copying full history
  const maxWindow = mode === 'auto_edge'
    ? Math.max(Math.round(clamp(Number(config.regime_window_trades) || 20, 5, 100)), 40)
    : mode === 'regime_scaler'
      ? Math.round(clamp(Number(config.regime_window_trades) || 20, 5, 100))
      : mode === 'fractional_kelly'
        ? Math.round(clamp(Number(config.kelly_window_trades) || 30, 10, 200))
        : mode === 'martingale'
          ? Math.round(clamp(Number(config.martingale_max_steps) || 3, 1, 20)) + 2
          : mode === 'anti_martingale'
            ? Math.round(clamp(Number(config.anti_martingale_max_steps) || 3, 1, 10)) + 2
            : 40; // cold_throttle bounded tail

  const recoveryWins = Math.round(clamp(Number(config.cold_throttle_recovery_wins) || 2, 1, 5));
  const postReset = config.martingale_post_reset_behavior === 'restart' ? 'restart' : 'wait';

  // Collect matched indices (at most `maxWindow` integers) scanning newest -> oldest
  const matchedIndices: number[] = [];
  let consecutiveWinsSeen = 0;

  for (let i = 0; i < closedTradesNewestFirst.length && matchedIndices.length < maxWindow; i++) {
    const t = closedTradesNewestFirst[i];
    if ((t.strategy_label || 'default') !== label) continue;

    const pnl = Number(t.pnl) || 0;

    if (mode === 'martingale') {
      if (pnl > 0) break;
      if (pnl < 0 && t.martingale_threshold_reset && postReset === 'restart') break;
      matchedIndices.push(i);
      continue;
    }

    if (mode === 'anti_martingale') {
      if (pnl < 0) break;
      matchedIndices.push(i);
      continue;
    }

    if (mode === 'cold_throttle') {
      matchedIndices.push(i);
      if (pnl > 0) {
        consecutiveWinsSeen++;
        if (consecutiveWinsSeen >= recoveryWins) {
          // A full recovery reset occurred here — older trades cannot affect current throttleStep
          break;
        }
      } else if (pnl < 0) {
        consecutiveWinsSeen = 0;
      }
      continue;
    }

    // regime_scaler: need exact trailing W trades
    matchedIndices.push(i);
  }

  // Feed matched trades in chronological (oldest -> newest) order into O(1) tracker
  for (let k = matchedIndices.length - 1; k >= 0; k--) {
    const t = closedTradesNewestFirst[matchedIndices[k]];
    tracker.recordClosedTrade(
      Number(t.pnl) || 0,
      extractTradeSignalUnit(t),
      Boolean(t.martingale_threshold_reset),
    );
  }

  return tracker.getNextDecision();
}
