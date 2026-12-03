import { SessionConfig } from '../models/SessionConfig';
import type { BreakoutRank } from './breakout-ranking';

export type SlCapRankStatus = 'within_cap' | 'clamped' | 'rejected' | 'fixed';

export type PullbackCrossRankStatus =
  | 'verified'
  | 'searching'
  | 'awaiting_ema'
  | 'unlocated_cross'
  | 'exceeded'
  | 'disabled';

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
}

export interface RankableCandidate {
  symbol: string;
  price?: number;
  score: number;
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
  if ((slType === 'supertrend' || slType === 'macd_pbc') && price > 0 && candidate.signalResult?.details) {
    const matchingKey = Object.keys(candidate.signalResult.details).find(
      (k) => k === slType || k.startsWith(`${slType}_`),
    );
    const dynamicSlPrice = matchingKey ? Number(candidate.signalResult.details[matchingKey]?.slPrice) : NaN;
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
  const details = candidate.signalResult?.details;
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
  // exceeded > unlocated_cross > awaiting_ema > searching > verified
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

function computeTier(
  allFired: boolean,
  slStatus: SlCapRankStatus,
  pullbackStatus: PullbackCrossRankStatus,
  breakoutRank?: BreakoutRank,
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
 * 5. Lookback SL cap headroom (`sl_cap_room_pct` toward `sl_max_pct`), breakout proximity, trough headroom, and composite score.
 */
export function rankCandidatesWithLookbackAndPullbacks<T extends RankableCandidate>(
  opportunities: T[],
  config: SessionConfig,
): Array<T & { candidate_rank: CandidateRankSummary }> {
  const enriched = opportunities.map((opp) => {
    const slEval = evaluateSlRank(opp, config);
    const pbEval = evaluatePullbackRank(opp);
    const allFired = Boolean(opp.signalResult?.allFired);
    const tier = computeTier(allFired, slEval.status, pbEval.status, opp.breakout_rank);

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

    // 5. Lookback SL cap ranking: higher remaining room below sl_max_pct (or tighter clamped excess) first
    if (ar.sl_cap_room_pct !== undefined && br.sl_cap_room_pct !== undefined) {
      const roomDiff = br.sl_cap_room_pct - ar.sl_cap_room_pct;
      if (Math.abs(roomDiff) > 1e-6) return roomDiff;
    }

    // 6. Breakout distance to target if both have breakout_rank
    if (a.breakout_rank && b.breakout_rank) {
      const distDiff = a.breakout_rank.distance_to_target_pct - b.breakout_rank.distance_to_target_pct;
      if (Math.abs(distDiff) > 1e-9) return distDiff;
    }

    // 7. More trough headroom remaining (when both verified)
    if (ar.trough_headroom !== undefined && br.trough_headroom !== undefined) {
      if (br.trough_headroom !== ar.trough_headroom) {
        return br.trough_headroom - ar.trough_headroom;
      }
    }

    // 8. Composite scanner score tie-breaker
    return (b.score || 0) - (a.score || 0);
  });

  return enriched;
}
