import type { SessionConfig } from '../models/SessionConfig';
import type { BreakoutRank } from './breakout-ranking';
import { computeWeightedSignalScore, type WeightedSignalScoreResult } from './regime-pullback.util.ts';

export type SlCapRankStatus = 'within_cap' | 'clamped' | 'rejected' | 'fixed';

export type PullbackCrossRankStatus =
  | 'verified'
  | 'searching'
  | 'awaiting_ema'
  | 'unlocated_cross'
  | 'exceeded'
  | 'disabled';

export type EntrySignalReadinessState = 'fired' | 'approaching' | 'blocked_or_late' | 'neutral';

export interface CandidateRankSummary {
  tier: number;
  sl_status: SlCapRankStatus;
  sl_dist_pct?: number;
  raw_sl_dist_pct?: number;
  sl_max_pct?: number;
  sl_cap_used_pct?: number;
  sl_cap_room_pct?: number;
  pullback_status: PullbackCrossRankStatus;
  pullback_count?: number;
  max_pullbacks?: number;
  exact_cross_found?: boolean;
  trough_headroom?: number;
  entry_readiness_pct?: number;
  entry_signal_state?: EntrySignalReadinessState;
  er_value?: number;
  er_blocked?: boolean;
  noise_band_dist_pct?: number;
  weighted_score?: WeightedSignalScoreResult;
}

export interface RankableCandidate {
  symbol: string;
  direction?: string;
  dir?: string;
  pct?: number;
  momentum?: number;
  price?: number;
  score: number;
  er_value?: number;
  sl_dist_pct?: number;
  raw_sl_dist_pct?: number;
  sl_max_pct?: number;
  sl_min_pct?: number;
  sl_cap_used_pct?: number;
  sl_cap_room_pct?: number;
  sl_exceeds_max?: boolean;
  sl_below_min?: boolean;
  sl_clamped?: boolean;
  sl_rejected?: boolean;
  sl_lookback_ready?: boolean;
  breakout_rank?: BreakoutRank;
  signalResult?: {
    allFired?: boolean;
    details?: Record<string, any>;
    signals?: Record<string, any>;
  };
  candidate_rank?: CandidateRankSummary;
}

function getEffectiveSlMaxPct(candidate: RankableCandidate, config: SessionConfig): number | undefined {
  if (candidate.sl_max_pct !== undefined && Number.isFinite(Number(candidate.sl_max_pct))) {
    return Number(candidate.sl_max_pct);
  }
  const slType = config?.sl_type ?? 'pct';
  if (slType === 'pct') return undefined;
  const rawMax = config?.sl_max_pct;
  const hasMax = rawMax !== undefined && rawMax !== null && (rawMax as any) !== '' && Number.isFinite(Number(rawMax));
  const rawMin = config?.sl_min_pct;
  const hasMin = rawMin !== undefined && rawMin !== null && (rawMin as any) !== '' && Number.isFinite(Number(rawMin));
  const minPct = Math.max(0.01, hasMin ? Number(rawMin) : 0.3);
  return Math.max(minPct, hasMax ? Number(rawMax) : 3.0);
}

function evaluateSlRank(candidate: RankableCandidate, config: SessionConfig): {
  status: SlCapRankStatus;
  slDistPct?: number;
  rawSlDistPct?: number;
  slMaxPct?: number;
  slCapUsedPct?: number;
  slCapRoomPct?: number;
} {
  const slType = String(config?.sl_type ?? 'pct');
  if (slType === 'pct') {
    const fixedDist = candidate.sl_dist_pct !== undefined ? Number(candidate.sl_dist_pct) : config?.sl_distance_pct;
    return {
      status: 'fixed',
      slDistPct: Number.isFinite(fixedDist) ? Number(fixedDist) : undefined,
      rawSlDistPct: Number.isFinite(fixedDist) ? Number(fixedDist) : undefined,
    };
  }

  const slMaxPct = getEffectiveSlMaxPct(candidate, config);
  const price = Number(candidate.price || 0);
  let rawSlDistPct = candidate.raw_sl_dist_pct !== undefined
    ? Number(candidate.raw_sl_dist_pct)
    : candidate.sl_dist_pct !== undefined
      ? Number(candidate.sl_dist_pct)
      : undefined;

  // For dynamic signal-provided SLs (supertrend / macd_pbc), refine distance using live signal slPrice when available
  const sigDetails = candidate.signalResult?.details || candidate.signalResult?.signals;
  if ((slType === 'supertrend' || slType === 'macd_pbc') && price > 0 && sigDetails) {
    const matchingKey = Object.keys(sigDetails).find(
      (k) => k === slType || k.startsWith(`${slType}_`),
    );
    const dynamicSlPrice = matchingKey ? Number(sigDetails[matchingKey]?.slPrice) : NaN;
    if (Number.isFinite(dynamicSlPrice) && dynamicSlPrice > 0) {
      rawSlDistPct = (Math.abs(price - dynamicSlPrice) / price) * 100;
    }
  }

  const action = config?.sl_out_of_bounds_action || 'clamp';
  const shouldReject = action === 'reject' || (config?.reject_entry_if_sl_exceeds_max === true && action !== 'clamp');
  const exceedsMax = candidate.sl_exceeds_max === true ||
    (slMaxPct !== undefined && rawSlDistPct !== undefined && rawSlDistPct > slMaxPct);

  const rejected = candidate.sl_rejected === true || (exceedsMax && shouldReject);
  const clamped = !rejected && (candidate.sl_clamped === true || exceedsMax);

  let status: SlCapRankStatus = 'within_cap';
  if (rejected) status = 'rejected';
  else if (clamped) status = 'clamped';

  const slCapUsedPct = slMaxPct && slMaxPct > 0 && rawSlDistPct !== undefined && Number.isFinite(rawSlDistPct)
    ? Number(((rawSlDistPct / slMaxPct) * 100).toFixed(1))
    : candidate.sl_cap_used_pct;
  const slCapRoomPct = slMaxPct !== undefined && rawSlDistPct !== undefined && Number.isFinite(rawSlDistPct)
    ? Number((slMaxPct - rawSlDistPct).toFixed(2))
    : candidate.sl_cap_room_pct;

  return {
    status,
    slDistPct: candidate.sl_dist_pct !== undefined ? Number(candidate.sl_dist_pct) : rawSlDistPct,
    rawSlDistPct: rawSlDistPct !== undefined && Number.isFinite(rawSlDistPct) ? Number(rawSlDistPct.toFixed(4)) : undefined,
    slMaxPct,
    slCapUsedPct,
    slCapRoomPct,
  };
}

function evaluatePullbackRank(candidate: RankableCandidate): {
  status: PullbackCrossRankStatus;
  pullbackCount?: number;
  maxPullbacks?: number;
  exactCrossFound?: boolean;
  troughHeadroom?: number;
} {
  const details = candidate.signalResult?.details || candidate.signalResult?.signals;
  if (!details || typeof details !== 'object') {
    return { status: 'disabled' };
  }

  const activePullbacks: Array<{
    count: number;
    max: number;
    exactCrossFound: boolean;
    searchingCross: boolean;
    awaitingEma: boolean;
    exceeded: boolean;
  }> = [];

  for (const key of Object.keys(details)) {
    const mf = details[key]?.macd_filter;
    if (!mf || typeof mf !== 'object') continue;
    const maxPullbacks = Number(mf.max_pullbacks);
    if (!Number.isFinite(maxPullbacks) || maxPullbacks <= 0) continue;

    const count = Number.isFinite(Number(mf.pullback_count)) ? Number(mf.pullback_count) : 0;
    const gates = Array.isArray(mf.gates) ? mf.gates : [];
    const pullbackGate = gates.find((g: any) => g?.key === 'pullback_limit');
    const awaitingEma = pullbackGate?.value === 'Awaiting EMA Dual';
    const searchingCross = Boolean(mf.searching_cross || pullbackGate?.value === 'Locating cross…');
    const exceeded = count > maxPullbacks;
    const exactCrossFound = mf.exact_cross_found === true;

    activePullbacks.push({
      count,
      max: maxPullbacks,
      exactCrossFound,
      searchingCross,
      awaitingEma,
      exceeded,
    });
  }

  if (activePullbacks.length === 0) {
    return { status: 'disabled' };
  }

  // Pick the most constraining pullback status across active signals:
  // exceeded > searching > awaiting_ema > unlocated_cross > verified
  const exceededOne = activePullbacks.find((p) => p.exceeded);
  if (exceededOne) {
    return {
      status: 'exceeded',
      pullbackCount: exceededOne.count,
      maxPullbacks: exceededOne.max,
      exactCrossFound: exceededOne.exactCrossFound,
      troughHeadroom: exceededOne.max - exceededOne.count,
    };
  }

  const searchingOne = activePullbacks.find((p) => p.searchingCross);
  if (searchingOne) {
    return {
      status: 'searching',
      pullbackCount: searchingOne.count,
      maxPullbacks: searchingOne.max,
      exactCrossFound: searchingOne.exactCrossFound,
      troughHeadroom: searchingOne.max - searchingOne.count,
    };
  }

  const awaitingOne = activePullbacks.find((p) => p.awaitingEma);
  if (awaitingOne) {
    return {
      status: 'awaiting_ema',
      pullbackCount: 0,
      maxPullbacks: awaitingOne.max,
      exactCrossFound: false,
      troughHeadroom: awaitingOne.max,
    };
  }

  const unlocatedOne = activePullbacks.find((p) => !p.exactCrossFound);
  if (unlocatedOne) {
    return {
      status: 'unlocated_cross',
      pullbackCount: unlocatedOne.count,
      maxPullbacks: unlocatedOne.max,
      exactCrossFound: false,
      troughHeadroom: unlocatedOne.max - unlocatedOne.count,
    };
  }

  // All verified: pick lowest remaining headroom so the tightest constraint drives tie-breaks
  let worst = activePullbacks[0];
  for (const p of activePullbacks) {
    if (p.max - p.count < worst.max - worst.count) {
      worst = p;
    }
  }
  return {
    status: 'verified',
    pullbackCount: worst.count,
    maxPullbacks: worst.max,
    exactCrossFound: true,
    troughHeadroom: worst.max - worst.count,
  };
}

function getBaseSignalName(sigKey: string): string {
  return String(sigKey || '').replace(/_\d+$/, '');
}

/**
 * Computes true 0-100 nearness for a single entry condition signal detail using its live telemetry.
 * Returns `hasSignalData: false` when the payload has no numeric/histogram telemetry (e.g., sparse mocks)
 * so legacy tie-break ordering remains untouched.
 */
function scoreSingleEntrySignal(
  sigKey: string,
  detail: any,
  isLong: boolean,
  candidate: RankableCandidate,
): { pct: number; blockedOrLate: boolean; hasSignalData: boolean } {
  if (!detail || typeof detail !== 'object' || detail.insufficientData) {
    return { pct: 0, blockedOrLate: false, hasSignalData: false };
  }

  if (detail.fired === true && detail.active !== false && !detail.rejected) {
    return { pct: 100, blockedOrLate: false, hasSignalData: true };
  }

  const baseType = getBaseSignalName(sigKey);
  const mf = detail.macd_filter && typeof detail.macd_filter === 'object' ? detail.macd_filter : null;
  const eng = detail.engulfing_pattern && typeof detail.engulfing_pattern === 'object' ? detail.engulfing_pattern : null;

  // Explicit rejected / blocked / stale states are NOT near actionable entry
  const isLateImpulse =
    baseType === 'macd_impulse' &&
    mf &&
    Number.isFinite(Number(mf.bar_count)) &&
    Number.isFinite(Number(mf.max_entry_candle)) &&
    Number(mf.bar_count) > Number(mf.max_entry_candle);
  const isOverCapEngulfing = Boolean(eng && (eng.over_cap || eng.state === 'over_cap' || eng.state === 'late'));
  const isBlockedOrStale = Boolean(
    detail.rejected ||
    detail.status === 'blocked' ||
    detail.status === 'stale' ||
    mf?.rejected ||
    isLateImpulse ||
    isOverCapEngulfing,
  );
  if (isBlockedOrStale) {
    return { pct: 0, blockedOrLate: true, hasSignalData: true };
  }

  // 1. MACD Impulse: score real histogram contraction toward the zero-line flip (or window readiness)
  if (baseType === 'macd_impulse' || mf?.mode === 'macd_impulse') {
    const currHist = Number(mf?.histogram);
    const prevHist = Number(mf?.prev_histogram);
    if (!Number.isFinite(currHist)) {
      return { pct: 0, blockedOrLate: false, hasSignalData: false };
    }
    const expectPos = mf?.expected_sign ? mf.expected_sign !== 'negative' : isLong;
    const isAlignedSide = expectPos ? currHist > 0 : currHist < 0;

    if (isAlignedSide) {
      const barCount = Number(mf?.bar_count ?? detail.value ?? 1);
      const maxCandle = Math.max(1, Number(mf?.max_entry_candle ?? detail.threshold ?? 2));
      if (barCount > maxCandle) {
        return { pct: 0, blockedOrLate: true, hasSignalData: true };
      }
      // Inside entry window (candle 1 or 2) but waiting on strict expansion or cross verification
      if (Number.isFinite(prevHist)) {
        const refAbs = Math.max(1e-12, Math.abs(prevHist));
        const ratio = Math.min(0.99, Math.abs(currHist) / refAbs);
        return { pct: Math.max(70, Math.min(97, Math.round(65 + ratio * 32))), blockedOrLate: false, hasSignalData: true };
      }
      return { pct: 86, blockedOrLate: false, hasSignalData: true };
    }

    // Opposite-side histogram approaching zero-line flip!
    const recent = Array.isArray(mf?.recent_hist)
      ? mf.recent_hist.map(Number).filter((n: number) => Number.isFinite(n))
      : [];
    const peakAbs = Math.max(
      1e-12,
      Math.abs(currHist),
      Number.isFinite(prevHist) ? Math.abs(prevHist) : 0,
      ...recent.map((n: number) => Math.abs(n)),
    );
    const absCurr = Math.abs(currHist);
    const zeroCloseness = Math.max(0, Math.min(1, 1 - absCurr / peakAbs));
    const isContracting = Number.isFinite(prevHist) ? absCurr < Math.abs(prevHist) : false;

    if (isContracting) {
      // Actively shrinking toward zero flip: 48% -> 97% as histogram approaches 0
      return {
        pct: Math.max(48, Math.min(97, Math.round(48 + zeroCloseness * 49))),
        blockedOrLate: false,
        hasSignalData: true,
      };
    }
    // Still expanding away from zero: low readiness (8%..34%)
    return {
      pct: Math.max(8, Math.min(34, Math.round(8 + zeroCloseness * 26))),
      blockedOrLate: false,
      hasSignalData: true,
    };
  }

  // 2. MACD PBC / Fade: blend passed sub-gates + histogram contraction/expansion proximity
  if (baseType === 'macd_pbc' || baseType === 'macd_fade' || mf?.mode === 'macd_pbc' || mf?.mode === 'macd_fade') {
    const gates = Array.isArray(mf?.gates) ? mf.gates : [];
    const currHist = Number(mf?.histogram);
    const prevHist = Number(mf?.prev_histogram);
    const hasHist = Number.isFinite(currHist);
    if (!hasHist && gates.length === 0) {
      return { pct: 0, blockedOrLate: false, hasSignalData: false };
    }
    let gateScore = 0;
    if (gates.length > 0) {
      const passed = gates.filter((g: any) => g?.passed).length;
      gateScore = (passed / gates.length) * 85;
    }
    if (detail.threshold_is_price && Number.isFinite(Number(detail.value)) && Number.isFinite(Number(detail.threshold)) && Number(detail.threshold) > 0) {
      const distRatio = Math.abs(Number(detail.value) - Number(detail.threshold)) / Number(detail.threshold);
      const priceProx = 96 / (1 + 35 * distRatio);
      return {
        pct: Math.max(5, Math.min(96, Math.round(gates.length > 0 ? gateScore * 0.55 + priceProx * 0.45 : priceProx))),
        blockedOrLate: false,
        hasSignalData: true,
      };
    }
    if (hasHist && Number.isFinite(prevHist)) {
      const recent = Array.isArray(mf?.recent_hist) ? mf.recent_hist.map(Number).filter(Number.isFinite) : [];
      const peakAbs = Math.max(1e-12, Math.abs(currHist), Math.abs(prevHist), ...recent.map((n: number) => Math.abs(n)));
      const slopeToward = isLong ? currHist > prevHist : currHist < prevHist;
      const histProx = slopeToward
        ? 55 + (1 - Math.min(1, Math.abs(currHist) / peakAbs)) * 40
        : Math.max(10, (1 - Math.min(1, Math.abs(currHist) / peakAbs)) * 35);
      return {
        pct: Math.max(5, Math.min(96, Math.round(gates.length > 0 ? Math.max(gateScore, histProx * 0.85) : histProx))),
        blockedOrLate: false,
        hasSignalData: true,
      };
    }
    return { pct: Math.round(Math.min(95, gateScore)), blockedOrLate: false, hasSignalData: true };
  }

  // 3. Engulfing: combine streak progress & distance to breakout boundary
  if (baseType === 'engulfing' || eng) {
    const streakReq = Math.max(1, Number(eng?.streak_required || 1));
    const streakFound = Math.max(0, Number(eng?.streak_found || 0));
    const streakRatio = Math.min(1, streakFound / streakReq);
    const livePx = Number(detail.live_price ?? detail.value ?? candidate.price);
    const boundary = Number(
      isLong
        ? (detail.pattern_high ?? detail.threshold)
        : (detail.pattern_low ?? detail.threshold),
    );
    if (Number.isFinite(livePx) && Number.isFinite(boundary) && boundary > 0) {
      const alignedPast = isLong ? livePx >= boundary : livePx <= boundary;
      const distRatio = alignedPast ? 0 : Math.abs(livePx - boundary) / boundary;
      const priceProx = alignedPast ? 94 : 94 / (1 + 45 * distRatio);
      const blended = streakFound > 0 ? priceProx * 0.75 + streakRatio * 25 : priceProx * 0.55;
      return { pct: Math.max(5, Math.min(96, Math.round(blended))), blockedOrLate: false, hasSignalData: true };
    }
    if (eng) {
      return { pct: Math.round(streakRatio * 75), blockedOrLate: false, hasSignalData: true };
    }
    return { pct: 0, blockedOrLate: false, hasSignalData: false };
  }

  // 4. HTF / Prev-Day Breakout: use breakout_rank distance_to_target_pct when available
  if (baseType === 'htf_breakout' || baseType === 'prev_day_breakout') {
    if (candidate.breakout_rank) {
      if (candidate.breakout_rank.status === 'past_cap') {
        return { pct: 0, blockedOrLate: true, hasSignalData: true };
      }
      const distPct = Math.max(0, Number(candidate.breakout_rank.distance_to_target_pct || 0));
      const prox = Math.round(98 / (1 + 0.35 * distPct));
      return { pct: Math.max(5, Math.min(98, prox)), blockedOrLate: false, hasSignalData: true };
    }
  }

  // 4b. Kaufman Efficiency Ratio (standalone signal or strategy chop filter)
  if (baseType === 'efficiency_ratio' || sigKey === 'er_filter' || detail.metric === 'efficiency_ratio') {
    const er = Number(detail.er ?? detail.value);
    const thr = Math.max(0.05, Number(detail.threshold ?? 0.35));
    if (!Number.isFinite(er)) {
      return { pct: 0, blockedOrLate: false, hasSignalData: false };
    }
    const pct = Math.max(0, Math.min(98, Math.round((er / thr) * 100)));
    return { pct, blockedOrLate: false, hasSignalData: true };
  }

  // 4c. Volatility Noise Band breakout proximity
  if (baseType === 'noise_band' || detail.metric === 'noise_band') {
    if (detail.over_cap || detail.nb_state === 'OVER_CAP') {
      return { pct: 0, blockedOrLate: true, hasSignalData: true };
    }
    const distRaw = isLong ? detail.dist_to_upper_pct : detail.dist_to_lower_pct;
    const distPct = Number(distRaw);
    if (Number.isFinite(distPct)) {
      const clampedDist = Math.max(0, distPct);
      const prox = Math.round(97 / (1 + 0.45 * clampedDist));
      return { pct: Math.max(5, Math.min(97, prox)), blockedOrLate: false, hasSignalData: true };
    }
    const bandPos = Number(detail.band_position);
    if (Number.isFinite(bandPos)) {
      const alignedPos = isLong ? bandPos : -bandPos;
      const prox = Math.max(5, Math.min(97, Math.round(50 + alignedPos * 47)));
      return { pct: prox, blockedOrLate: false, hasSignalData: true };
    }
  }

  // 4d. Momentum Pullback Continuation (3-stage readiness: Impulse -> Pullback -> Trigger)
  if (baseType === 'momentum_pullback' || detail.metric === 'momentum_pullback') {
    if (detail.over_extended) {
      return { pct: 0, blockedOrLate: true, hasSignalData: true };
    }
    const stage = Number(detail.mp_stage ?? 0);
    if (stage >= 3) return { pct: 96, blockedOrLate: false, hasSignalData: true };
    if (stage === 2) {
      const pbBars = Number(detail.pullback_bars ?? 0);
      const minBars = Math.max(1, Number(detail.pullback_min_bars ?? 2));
      const ratio = Math.min(1, pbBars / minBars);
      return { pct: Math.round(68 + ratio * 24), blockedOrLate: false, hasSignalData: true };
    }
    if (stage === 1) return { pct: 42, blockedOrLate: false, hasSignalData: true };
    return { pct: 12, blockedOrLate: false, hasSignalData: true };
  }

  // 4e. ADX Trend Strength
  if (baseType === 'adx' || detail.metric === 'adx') {
    const adxVal = Number(detail.adx ?? detail.value);
    const thr = Math.max(5, Number(detail.threshold ?? 23));
    if (Number.isFinite(adxVal)) {
      return { pct: Math.max(0, Math.min(98, Math.round((adxVal / thr) * 100))), blockedOrLate: false, hasSignalData: true };
    }
  }

  // 4f. Choppiness Index (inverted: lower is trendier; <= threshold fires)
  if (baseType === 'choppiness' || detail.metric === 'choppiness') {
    const chop = Number(detail.chop ?? detail.value);
    const thr = Math.max(10, Number(detail.threshold ?? 45));
    if (Number.isFinite(chop)) {
      const dist = Math.max(0, chop - thr);
      const pct = Math.max(5, Math.min(98, Math.round(98 - dist * 2.2)));
      return { pct, blockedOrLate: false, hasSignalData: true };
    }
  }

  // 4g. ATR Percentile Volatility Band
  if (baseType === 'atr_percentile' || detail.metric === 'atr_percentile') {
    const pctVal = Number(detail.atr_percentile ?? detail.value);
    const minP = Number(detail.atr_pct_min ?? 30);
    const maxP = Number(detail.atr_pct_max ?? 90);
    if (Number.isFinite(pctVal)) {
      if (pctVal >= minP && pctVal <= maxP) return { pct: 100, blockedOrLate: false, hasSignalData: true };
      const dist = pctVal < minP ? (minP - pctVal) : (pctVal - maxP);
      return { pct: Math.max(5, Math.min(92, Math.round(92 - dist * 2.0))), blockedOrLate: false, hasSignalData: true };
    }
  }

  // 4h. Relative Volume (RVOL)
  if (baseType === 'relative_volume' || detail.metric === 'relative_volume') {
    const rvol = Number(detail.rvol ?? detail.value);
    const thr = Math.max(0.2, Number(detail.threshold ?? 1.3));
    if (Number.isFinite(rvol)) {
      return { pct: Math.max(0, Math.min(98, Math.round((rvol / thr) * 100))), blockedOrLate: false, hasSignalData: true };
    }
  }

  // 4i. EMA Slope Alignment
  if (baseType === 'ema_slope' || detail.metric === 'ema_slope') {
    const slope = Number(detail.slope_pct ?? detail.value);
    const minSlope = Math.max(0.005, Number(detail.threshold ?? 0.05));
    if (Number.isFinite(slope)) {
      const signedAligned = isLong ? slope : -slope;
      if (signedAligned <= 0) return { pct: 10, blockedOrLate: false, hasSignalData: true };
      return { pct: Math.max(15, Math.min(98, Math.round((signedAligned / minSlope) * 100))), blockedOrLate: false, hasSignalData: true };
    }
  }

  // 4j. VWAP Trend / Pullback / Reclaim Filter
  if (baseType === 'vwap_filter' || detail.metric === 'vwap_filter') {
    const distPct = Number(detail.vwap_dist_pct);
    const maxDist = Number(detail.vwap_max_dist_pct ?? 0);
    if (Number.isFinite(distPct)) {
      const alignedDist = isLong ? distPct : -distPct;
      if (maxDist > 0 && alignedDist > maxDist) {
        return { pct: 0, blockedOrLate: true, hasSignalData: true };
      }
      if (alignedDist >= 0) {
        return { pct: 95, blockedOrLate: false, hasSignalData: true };
      }
      const prox = Math.round(95 / (1 + 2.2 * Math.abs(alignedDist)));
      return { pct: Math.max(5, Math.min(94, prox)), blockedOrLate: false, hasSignalData: true };
    }
  }

  // 5. Wait-close confirmation (EMA close / dual close / Supertrend close)
  if (detail.candle_confirm_state === 'wait_close' || detail.candle_confirm_state === 'wicked_only') {
    return { pct: 92, blockedOrLate: false, hasSignalData: true };
  }

  // 6. Indicator pairs & price-based signals (EMA Dual, EMA Close, Supertrend, etc.)
  const rawVal = detail.live_price !== undefined && detail.live_price !== null ? Number(detail.live_price) : Number(detail.value);
  const rawThr = Number(detail.threshold);
  const hasNumericPair = Number.isFinite(rawVal) && Number.isFinite(rawThr) && (rawVal !== 0 || rawThr !== 0);
  if (!hasNumericPair) {
    return { pct: 0, blockedOrLate: false, hasSignalData: false };
  }

  const isPair = Boolean(
    detail.is_indicator_pair ||
    sigKey.includes('dual') ||
    sigKey.includes('_cross'),
  );
  const isEventCross = Boolean(sigKey.includes('_cross'));

  if (detail.threshold_is_price || detail.thresholdIsPrice || isPair) {
    if (rawThr === 0) return { pct: 0, blockedOrLate: false, hasSignalData: false };
    const isSatisfied = isLong ? rawVal >= rawThr : rawVal <= rawThr;
    if (isSatisfied) {
      if (isEventCross) {
        return { pct: 0, blockedOrLate: true, hasSignalData: true };
      }
      return { pct: 94, blockedOrLate: false, hasSignalData: true };
    }
    const relSpread = Math.abs(rawThr - rawVal) / Math.max(Math.abs(rawVal), Math.abs(rawThr), 1e-8);
    const factor = isPair ? 118.75 : 35;
    const prox = Math.round(98 / (1 + factor * relSpread));
    return { pct: Math.max(1, Math.min(98, prox)), blockedOrLate: false, hasSignalData: true };
  }

  // 7. Generic scalar indicator (RSI, ADX, Volume, ROC, MACD Div/Conv score, etc.)
  if (rawThr === 0) {
    const prox = Math.round(98 / (1 + 10 * Math.abs(rawVal)));
    return { pct: Math.max(1, Math.min(98, prox)), blockedOrLate: false, hasSignalData: true };
  }
  if (isLong) {
    if (rawThr > 0) {
      if (rawVal <= 0) return { pct: 0, blockedOrLate: false, hasSignalData: true };
      return { pct: Math.min(98, Math.round((rawVal / rawThr) * 100)), blockedOrLate: false, hasSignalData: true };
    }
    const prox = rawVal <= rawThr ? 98 : Math.round((rawThr / Math.min(rawVal, -1e-8)) * 100);
    return { pct: Math.max(0, Math.min(98, prox)), blockedOrLate: false, hasSignalData: true };
  } else {
    if (rawThr < 0) {
      if (rawVal >= 0) return { pct: 0, blockedOrLate: false, hasSignalData: true };
      return { pct: Math.min(98, Math.round((rawVal / rawThr) * 100)), blockedOrLate: false, hasSignalData: true };
    }
    if (rawVal >= 0) return { pct: 0, blockedOrLate: false, hasSignalData: true };
    return { pct: Math.min(98, Math.round((Math.abs(rawVal) / rawThr) * 100)), blockedOrLate: false, hasSignalData: true };
  }
}

function evaluateEntrySignalReadiness(
  candidate: RankableCandidate,
  config: SessionConfig,
): {
  readinessPct?: number;
  state: EntrySignalReadinessState;
  hasSignalData: boolean;
} {
  if (candidate.signalResult?.allFired) {
    return { readinessPct: 100, state: 'fired', hasSignalData: true };
  }

  const details = candidate.signalResult?.details || candidate.signalResult?.signals;
  if (!details || typeof details !== 'object') {
    return { state: 'neutral', hasSignalData: false };
  }

  const enabled = Array.isArray(config?.enabled_signals) && config.enabled_signals.length > 0
    ? config.enabled_signals
    : Object.keys(details);
  if (enabled.length === 0) {
    return { state: 'neutral', hasSignalData: false };
  }

  const dirRaw = String(candidate.direction || candidate.dir || '').toLowerCase();
  const isLong = dirRaw ? dirRaw !== 'short' : (Number(candidate.momentum ?? candidate.pct ?? 0) >= 0);
  const logic = String(config?.signal_logic || 'all').toLowerCase();
  const requiredSigs = Array.isArray(config?.required_signals) ? config.required_signals : [];

  let anyData = false;
  let minAll = Infinity;
  let maxAll = -Infinity;
  let sumAll = 0;
  let countAll = 0;
  let anyBlockedAll = false;
  let allBlockedAny = true;

  let minReq = Infinity;
  let maxOpt = -Infinity;
  let hasReq = false;
  let hasOpt = false;
  let reqBlocked = false;
  let allOptBlocked = true;

  for (let i = 0; i < enabled.length; i++) {
    const key = enabled[i];
    const detail = details[key];
    if (!detail) continue;
    const res = scoreSingleEntrySignal(key, detail, isLong, candidate);
    if (!res.hasSignalData) continue;

    anyData = true;
    countAll++;
    sumAll += res.pct;
    if (res.pct < minAll) minAll = res.pct;
    if (res.pct > maxAll) maxAll = res.pct;
    if (res.blockedOrLate) anyBlockedAll = true;
    else allBlockedAny = false;

    if (logic === 'combo') {
      const isReq = requiredSigs.length > 0 ? requiredSigs.includes(key) : countAll === 1;
      if (isReq) {
        hasReq = true;
        if (res.pct < minReq) minReq = res.pct;
        if (res.blockedOrLate) reqBlocked = true;
      } else {
        hasOpt = true;
        if (res.pct > maxOpt) maxOpt = res.pct;
        if (!res.blockedOrLate) allOptBlocked = false;
      }
    }
  }

  const erFilterDetail = details['er_filter'];
  const erFilterBlocked = Boolean(
    erFilterDetail &&
    !erFilterDetail.insufficientData &&
    (erFilterDetail.fired === false || erFilterDetail.rejected === true || erFilterDetail.status === 'blocked')
  );

  if (!anyData || countAll === 0) {
    if (erFilterBlocked) {
      return { readinessPct: 0, state: 'blocked_or_late', hasSignalData: true };
    }
    return { state: 'neutral', hasSignalData: false };
  }

  let readiness = 0;
  let blockedOrLate = false;
  if (logic === 'any') {
    readiness = maxAll;
    blockedOrLate = allBlockedAny;
  } else if (logic === 'combo') {
    const r = hasReq ? minReq : 100;
    const o = hasOpt ? maxOpt : 100;
    readiness = Math.min(r, o);
    blockedOrLate = reqBlocked || (hasOpt && allOptBlocked);
  } else {
    // 'all': bottlenecked by weakest signal, with slight tie-break boost from mean readiness
    // so a candidate at [100%, 88%] outranks [88%, 88%] when both share the same bottleneck
    const mean = sumAll / countAll;
    readiness = minAll + (mean - minAll) * 0.12;
    blockedOrLate = anyBlockedAll;
  }

  if (erFilterBlocked) {
    blockedOrLate = true;
    const erScore = scoreSingleEntrySignal('er_filter', { ...erFilterDetail, rejected: false, status: 'approaching' }, isLong, candidate).pct;
    readiness = Math.min(readiness, erScore);
  }

  const clampedPct = Math.max(0, Math.min(99, Math.round(readiness)));
  return {
    readinessPct: clampedPct,
    state: blockedOrLate ? 'blocked_or_late' : 'approaching',
    hasSignalData: true,
  };
}

function computeTier(
  allFired: boolean,
  slStatus: SlCapRankStatus,
  pullbackStatus: PullbackCrossRankStatus,
  breakoutRank?: BreakoutRank,
  entrySignalState?: EntrySignalReadinessState,
): number {
  if (
    slStatus === 'rejected' ||
    pullbackStatus === 'exceeded' ||
    breakoutRank?.status === 'past_cap'
  ) {
    return 0;
  }

  const slValid = slStatus === 'within_cap' || slStatus === 'fixed';

  if (allFired) {
    if (slValid && (pullbackStatus === 'verified' || pullbackStatus === 'disabled')) {
      return 6;
    }
    return 5;
  }

  if (slValid) {
    if (pullbackStatus === 'verified' || pullbackStatus === 'disabled' || pullbackStatus === 'searching') {
      // Late / rejected / stale entry signal (e.g., MACD Impulse bar #7/2 or Engulfing over cap)
      // stays below actively approaching Tier 4 candidates while remaining above clamped SL (Tier 1).
      if (entrySignalState === 'blocked_or_late') {
        return 2;
      }
      return 4;
    }
    if (pullbackStatus === 'awaiting_ema') {
      return 3;
    }
    // unlocated_cross: deranked below verified & active awaiting candidates,
    // while still ahead of over-cap clamped SL candidates
    return 2;
  }

  // slStatus === 'clamped' (raw lookback SL exceeded sl_max_pct and was clamped)
  return 1;
}

function pullbackQualityScore(status: PullbackCrossRankStatus): number {
  switch (status) {
    case 'verified':
      return 5;
    case 'disabled':
      return 4;
    case 'searching':
      return 3;
    case 'awaiting_ema':
      return 2;
    case 'unlocated_cross':
      return 1;
    case 'exceeded':
    default:
      return 0;
  }
}

function breakoutGroupScore(rank?: BreakoutRank): number {
  if (!rank) return 1;
  if (rank.status === 'within_cap') return 2;
  if (rank.status === 'past_cap') return 0;
  return 1;
}

/**
 * Unified candidate ranking combining:
 * 1. Entry eligibility (SL bounds rejection, trough limit exhaustion, breakout past_cap -> Tier 0)
 * 2. Fired readiness (`allFired` prioritized above scanning candidates)
 * 3. Lookback SL cap compliance (`within_cap` strictly above `clamped` and `rejected`)
 * 4. Post-EMA Dual cross verification (`verified` > `awaiting_ema` > `unlocated_cross` deranked)
 * 5. True entry-condition proximity (`entry_readiness_pct` across MACD Impulse, PBC, Fade, Engulfing, EMA, Supertrend, Breakout)
 *    so genuinely approaching candidates bubble to the top while late/blocked signals are deranked.
 * 6. Lookback SL cap headroom (`sl_cap_room_pct` toward `sl_max_pct`), breakout proximity, trough headroom, and composite score.
 */
export function rankCandidatesWithLookbackAndPullbacks<T extends RankableCandidate>(
  opportunities: T[],
  config: SessionConfig,
): Array<T & { candidate_rank: CandidateRankSummary }> {
  const erRankingBoostEnabled = (config as any)?.er_ranking_boost_enabled !== false;
  const weightedScoringEnabled = Boolean((config as any)?.signal_scoring_enabled);
  const weightedMinScore = Number((config as any)?.signal_min_entry_score ?? 75);
  const weightedWeights = (config as any)?.signal_score_weights;

  const enriched = opportunities.map((opp) => {
    const slEval = evaluateSlRank(opp, config);
    const pbEval = evaluatePullbackRank(opp);
    const sigEval = evaluateEntrySignalReadiness(opp, config);
    const allFired = Boolean(opp.signalResult?.allFired);

    // Extract Efficiency Ratio & Noise Band telemetry for ranking tie-breakers without extra compute
    const details = opp.signalResult?.details || opp.signalResult?.signals || {};
    const dirRaw = String(opp.direction || opp.dir || '').toLowerCase();
    const isLong = dirRaw ? dirRaw !== 'short' : (Number(opp.momentum ?? opp.pct ?? 0) >= 0);

    const weightedScore = weightedScoringEnabled
      ? computeWeightedSignalScore({
          details,
          direction: isLong ? 'LONG' : 'SHORT',
          pctMove: Number(opp.momentum ?? opp.pct ?? 0),
          scanPctThreshold: Number(config?.scan_pct_threshold ?? 2.0),
          volume24h: Number((opp as any).volume_24h ?? 0),
          minVolumeUsdt: Number(config?.scan_min_volume_usdt ?? 20_000_000),
          spreadPct: Number.isFinite(Number((opp as any).spread_pct)) ? Number((opp as any).spread_pct) : undefined,
          maxSpreadPct: Number((config as any)?.scan_max_spread_pct ?? 0.05),
          entryReadinessPct: sigEval.readinessPct,
          mtfSyncScore: Number((opp as any).mtf_sync?.syncScore ?? 0),
          minScore: weightedMinScore,
          weights: weightedWeights,
        })
      : undefined;

    let tier = computeTier(allFired, slEval.status, pbEval.status, opp.breakout_rank, sigEval.state);
    if (weightedScore && allFired && !weightedScore.passed) {
      tier = 0;
    }

    let erValue: number | undefined = Number.isFinite(Number(opp.er_value)) ? Number(opp.er_value) : undefined;
    let erBlocked = false;
    let noiseBandDistPct: number | undefined;

    if (details && typeof details === 'object') {
      const erFilter = details['er_filter'];
      if (erFilter && !erFilter.insufficientData) {
        const v = Number(erFilter.er ?? erFilter.value);
        if (Number.isFinite(v)) erValue = v;
        if (erFilter.fired === false || erFilter.rejected === true || erFilter.status === 'blocked') {
          erBlocked = true;
        }
      }
      for (const k of Object.keys(details)) {
        const d = details[k];
        if (!d || d.insufficientData) continue;
        const base = getBaseSignalName(k);
        if (erValue === undefined && (base === 'efficiency_ratio' || d.metric === 'efficiency_ratio')) {
          const v = Number(d.er ?? d.value);
          if (Number.isFinite(v)) erValue = v;
        }
        if (noiseBandDistPct === undefined && (base === 'noise_band' || d.metric === 'noise_band')) {
          const dist = Number(isLong ? d.dist_to_upper_pct : d.dist_to_lower_pct);
          if (Number.isFinite(dist)) noiseBandDistPct = Math.max(0, dist);
        }
      }
    }

    const candidateRank: CandidateRankSummary = {
      tier,
      sl_status: slEval.status,
      ...(slEval.slDistPct !== undefined ? { sl_dist_pct: slEval.slDistPct } : {}),
      ...(slEval.rawSlDistPct !== undefined ? { raw_sl_dist_pct: slEval.rawSlDistPct } : {}),
      ...(slEval.slMaxPct !== undefined ? { sl_max_pct: slEval.slMaxPct } : {}),
      ...(slEval.slCapUsedPct !== undefined ? { sl_cap_used_pct: slEval.slCapUsedPct } : {}),
      ...(slEval.slCapRoomPct !== undefined ? { sl_cap_room_pct: slEval.slCapRoomPct } : {}),
      pullback_status: pbEval.status,
      ...(pbEval.pullbackCount !== undefined ? { pullback_count: pbEval.pullbackCount } : {}),
      ...(pbEval.maxPullbacks !== undefined ? { max_pullbacks: pbEval.maxPullbacks } : {}),
      ...(pbEval.exactCrossFound !== undefined ? { exact_cross_found: pbEval.exactCrossFound } : {}),
      ...(pbEval.troughHeadroom !== undefined ? { trough_headroom: pbEval.troughHeadroom } : {}),
      ...(sigEval.hasSignalData && sigEval.readinessPct !== undefined
        ? {
            entry_readiness_pct: sigEval.readinessPct,
            entry_signal_state: sigEval.state,
          }
        : {}),
      ...(erValue !== undefined ? { er_value: Number(erValue.toFixed(4)) } : {}),
      ...(erBlocked ? { er_blocked: true } : {}),
      ...(noiseBandDistPct !== undefined ? { noise_band_dist_pct: Number(noiseBandDistPct.toFixed(4)) } : {}),
      ...(weightedScore ? { weighted_score: weightedScore } : {}),
    };

    return {
      ...opp,
      ...(slEval.slMaxPct !== undefined && opp.sl_max_pct === undefined ? { sl_max_pct: slEval.slMaxPct } : {}),
      ...(slEval.slCapUsedPct !== undefined && opp.sl_cap_used_pct === undefined ? { sl_cap_used_pct: slEval.slCapUsedPct } : {}),
      ...(slEval.slCapRoomPct !== undefined && opp.sl_cap_room_pct === undefined ? { sl_cap_room_pct: slEval.slCapRoomPct } : {}),
      candidate_rank: candidateRank,
    };
  });

  enriched.sort((a, b) => {
    const ar = a.candidate_rank;
    const br = b.candidate_rank;

    // 1. Primary tier separation
    if (br.tier !== ar.tier) {
      return br.tier - ar.tier;
    }

    // 2. Within Tier 5 / Tier 1 / Tier 0: valid SL beats clamped SL; clamped beats rejected
    const slRankWeight = (s: SlCapRankStatus) => (s === 'within_cap' || s === 'fixed' ? 2 : s === 'clamped' ? 1 : 0);
    const slDiff = slRankWeight(br.sl_status) - slRankWeight(ar.sl_status);
    if (slDiff !== 0) return slDiff;

    // 3. Within same tier: better cross/pullback quality beats degraded/unlocated
    const pbDiff = pullbackQualityScore(br.pullback_status) - pullbackQualityScore(ar.pullback_status);
    if (pbDiff !== 0) return pbDiff;

    // 4. Preserve breakout cap group if present
    const boDiff = breakoutGroupScore(b.breakout_rank) - breakoutGroupScore(a.breakout_rank);
    if (boDiff !== 0) return boDiff;

    // 4b. When optional 100-point weighted signal scoring is enabled, rank by weighted score first within tier
    if (weightedScoringEnabled && ar.weighted_score && br.weighted_score) {
      const wsDiff = br.weighted_score.total - ar.weighted_score.total;
      if (Math.abs(wsDiff) >= 1) return wsDiff;
    }

    // 5. True entry-condition proximity when live signal telemetry is present
    // (When both candidates have real signal readiness telemetry, truly nearest candidates bubble up first
    // so late/far symbols never starve the Top 15 broadcast or stick in the Entry Conditions widget.)
    if (ar.entry_readiness_pct !== undefined && br.entry_readiness_pct !== undefined) {
      const readinessDiff = br.entry_readiness_pct - ar.entry_readiness_pct;
      if (Math.abs(readinessDiff) >= 1) return readinessDiff;
    }

    // 5b. Efficiency Ratio trend-cleanliness tie-breaker (when ER telemetry is present and enabled)
    if (erRankingBoostEnabled && ar.er_value !== undefined && br.er_value !== undefined) {
      const erDiff = br.er_value - ar.er_value;
      if (Math.abs(erDiff) >= 0.05) return erDiff;
    }

    // 6. Lookback SL cap ranking: higher remaining room below sl_max_pct (or tighter clamped excess) first
    if (ar.sl_cap_room_pct !== undefined && br.sl_cap_room_pct !== undefined) {
      const roomDiff = br.sl_cap_room_pct - ar.sl_cap_room_pct;
      if (Math.abs(roomDiff) > 1e-6) return roomDiff;
    }

    // 7. Breakout distance to target if both have breakout_rank
    if (a.breakout_rank && b.breakout_rank) {
      const distDiff = a.breakout_rank.distance_to_target_pct - b.breakout_rank.distance_to_target_pct;
      if (Math.abs(distDiff) > 1e-9) return distDiff;
    }

    // 7b. Noise Band breakout proximity if both have noise_band_dist_pct
    if (ar.noise_band_dist_pct !== undefined && br.noise_band_dist_pct !== undefined) {
      const nbDistDiff = ar.noise_band_dist_pct - br.noise_band_dist_pct;
      if (Math.abs(nbDistDiff) > 1e-4) return nbDistDiff;
    }

    // 8. More trough headroom remaining (when both verified)
    if (ar.trough_headroom !== undefined && br.trough_headroom !== undefined) {
      if (br.trough_headroom !== ar.trough_headroom) {
        return br.trough_headroom - ar.trough_headroom;
      }
    }

    // 9. Composite scanner score tie-breaker
    return (b.score || 0) - (a.score || 0);
  });

  return enriched;
}
