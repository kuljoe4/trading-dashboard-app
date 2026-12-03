/**
 * Pure, O(1) helpers for ordering and formatting backend `candidate_rank` metadata
 * without duplicating computation, creating polling, or allocating heavy UI structures.
 */

const SL_STATUS_WEIGHT = {
  within_cap: 2,
  fixed: 2,
  clamped: 1,
  rejected: 0,
};

const PULLBACK_STATUS_WEIGHT = {
  verified: 5,
  disabled: 4,
  searching: 3,
  awaiting_ema: 2,
  unlocated_cross: 1,
  exceeded: 0,
};

const EMPTY_META = Object.freeze({
  hasRankData: false,
  hasSlCap: false,
  hasPullback: false,
  tier: null,
  tierLabel: '',
  tierTone: 'dim',
  slStatus: null,
  slRawPct: null,
  slMaxPct: null,
  slCapUsedPct: null,
  slBarScale: 0,
  slRoomPct: null,
  slShortLabel: '',
  slTone: 'dim',
  pullbackStatus: 'disabled',
  pullbackCount: null,
  maxPullbacks: null,
  crossShortLabel: '',
  crossLongLabel: '',
  crossTone: 'dim',
  summaryLine: '',
  compactLine: '',
});

const fmtPctTrimmed = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return '--';
  if (Math.abs(num) >= 10) return num.toFixed(1);
  return Number(num.toFixed(2)).toString();
};

const breakoutGroupWeight = (rank) => {
  if (!rank) return 1;
  if (rank.status === 'within_cap') return 2;
  if (rank.status === 'past_cap') return 0;
  return 1;
};

/**
 * Mirrors backend `rankCandidatesWithLookbackAndPullbacks` ordering while allowing
 * view-specific final tie-breakers (`score` in ScannerOverlay, `proximity` in StrategyDetailView).
 */
export function compareCandidatesByRank(a, b, tieBreaker = 'score') {
  const ar = a?.candidate_rank;
  const br = b?.candidate_rank;

  if (ar || br) {
    const aTier = ar?.tier ?? (a?.signalResult?.allFired ? 5 : 4);
    const bTier = br?.tier ?? (b?.signalResult?.allFired ? 5 : 4);
    if (bTier !== aTier) return bTier - aTier;

    const slDiff =
      (SL_STATUS_WEIGHT[br?.sl_status || 'fixed'] ?? 0) -
      (SL_STATUS_WEIGHT[ar?.sl_status || 'fixed'] ?? 0);
    if (slDiff !== 0) return slDiff;

    const pbDiff =
      (PULLBACK_STATUS_WEIGHT[br?.pullback_status || 'disabled'] ?? 0) -
      (PULLBACK_STATUS_WEIGHT[ar?.pullback_status || 'disabled'] ?? 0);
    if (pbDiff !== 0) return pbDiff;

    const boDiff = breakoutGroupWeight(b?.breakout_rank) - breakoutGroupWeight(a?.breakout_rank);
    if (boDiff !== 0) return boDiff;

    if (ar?.sl_cap_room_pct !== undefined && br?.sl_cap_room_pct !== undefined) {
      const roomDiff = Number(br.sl_cap_room_pct) - Number(ar.sl_cap_room_pct);
      if (Math.abs(roomDiff) > 1e-6) return roomDiff;
    }

    if (a?.breakout_rank && b?.breakout_rank) {
      const distDiff =
        Number(a.breakout_rank.distance_to_target_pct || 0) -
        Number(b.breakout_rank.distance_to_target_pct || 0);
      if (Math.abs(distDiff) > 1e-9) return distDiff;
    }

    if (ar?.trough_headroom !== undefined && br?.trough_headroom !== undefined) {
      const thDiff = Number(br.trough_headroom) - Number(ar.trough_headroom);
      if (thDiff !== 0) return thDiff;
    }
  }

  if (tieBreaker === 'proximity') {
    const proxDiff = Number(b?.proximity || 0) - Number(a?.proximity || 0);
    if (proxDiff !== 0) return proxDiff;
  }

  return Number(b?.score || 0) - Number(a?.score || 0);
}

/**
 * Formats compact, unboxed ranking telemetry for ScannerRow, ScannerPreview, and StrategyDetailView.
 */
export function formatCandidateRankMeta(opp) {
  if (!opp || typeof opp !== 'object') return EMPTY_META;

  const rank = opp.candidate_rank;
  const rawSlVal = rank?.raw_sl_dist_pct ?? opp.raw_sl_dist_pct ?? rank?.sl_dist_pct ?? opp.sl_dist_pct;
  const maxSlVal = rank?.sl_max_pct ?? opp.sl_max_pct;

  const hasSlCap = maxSlVal !== undefined && maxSlVal !== null && Number.isFinite(Number(maxSlVal)) && Number(maxSlVal) > 0;
  const pullbackStatus = rank?.pullback_status || 'disabled';
  const hasPullback = pullbackStatus !== 'disabled';
  const tier = typeof rank?.tier === 'number' && Number.isFinite(rank.tier) ? rank.tier : null;

  if (!rank && !hasSlCap) return EMPTY_META;

  const slStatus = rank?.sl_status || (hasSlCap ? 'within_cap' : 'fixed');
  const slRawPct = rawSlVal !== undefined && rawSlVal !== null && Number.isFinite(Number(rawSlVal))
    ? Number(rawSlVal)
    : null;
  const slMaxPct = hasSlCap ? Number(maxSlVal) : null;

  let slCapUsedPct = rank?.sl_cap_used_pct !== undefined && Number.isFinite(Number(rank.sl_cap_used_pct))
    ? Number(rank.sl_cap_used_pct)
    : null;
  if (slCapUsedPct === null && hasSlCap && slRawPct !== null && slMaxPct > 0) {
    slCapUsedPct = Number(((slRawPct / slMaxPct) * 100).toFixed(1));
  }

  const slRoomPct = rank?.sl_cap_room_pct !== undefined && Number.isFinite(Number(rank.sl_cap_room_pct))
    ? Number(rank.sl_cap_room_pct)
    : (hasSlCap && slRawPct !== null ? Number((slMaxPct - slRawPct).toFixed(2)) : null);

  const slBarScale = slCapUsedPct !== null
    ? Math.max(0.06, Math.min(1, slCapUsedPct / 100))
    : 0;

  let slShortLabel = '';
  let slTone = 'dim';
  if (hasSlCap) {
    const rawStr = slRawPct !== null ? fmtPctTrimmed(slRawPct) : '--';
    const maxStr = fmtPctTrimmed(slMaxPct);
    if (slStatus === 'rejected') {
      slShortLabel = `${rawStr}>${maxStr}% ×`;
      slTone = 'red';
    } else if (slStatus === 'clamped') {
      slShortLabel = `${rawStr}>${maxStr}%`;
      slTone = 'amber';
    } else {
      slShortLabel = `${rawStr}/${maxStr}%`;
      slTone = slCapUsedPct !== null && slCapUsedPct <= 70 ? 'green' : 'accent';
    }
  }

  const pullbackCount = rank?.pullback_count !== undefined && Number.isFinite(Number(rank.pullback_count))
    ? Number(rank.pullback_count)
    : null;
  const maxPullbacks = rank?.max_pullbacks !== undefined && Number.isFinite(Number(rank.max_pullbacks))
    ? Number(rank.max_pullbacks)
    : null;

  const ratioPrefix = pullbackCount !== null && maxPullbacks !== null
    ? `${pullbackCount}/${maxPullbacks}`
    : '';

  let crossShortLabel = '';
  let crossLongLabel = '';
  let crossTone = 'dim';

  if (hasPullback) {
    switch (pullbackStatus) {
      case 'verified':
        crossShortLabel = ratioPrefix ? `${ratioPrefix}✓` : 'Cross✓';
        crossLongLabel = 'Verified';
        crossTone = 'green';
        break;
      case 'searching':
        crossShortLabel = ratioPrefix ? `${ratioPrefix}…` : 'Locating…';
        crossLongLabel = 'Searching';
        crossTone = 'accent';
        break;
      case 'awaiting_ema':
        crossShortLabel = 'Wait EMA';
        crossLongLabel = 'Awaiting EMA';
        crossTone = 'amber';
        break;
      case 'unlocated_cross':
        crossShortLabel = ratioPrefix ? `${ratioPrefix} stale` : 'Stale';
        crossLongLabel = 'Stale (Deranked)';
        crossTone = 'amber';
        break;
      case 'exceeded':
        crossShortLabel = ratioPrefix ? `${ratioPrefix}!` : 'Cap!';
        crossLongLabel = 'Exceeded';
        crossTone = 'red';
        break;
      default:
        break;
    }
  }

  let tierLabel = '';
  let tierTone = 'dim';
  switch (tier) {
    case 6:
      tierLabel = 'Ready';
      tierTone = 'green';
      break;
    case 5:
      tierLabel = 'Fired*';
      tierTone = 'amber';
      break;
    case 4:
      tierLabel = 'Qualified';
      tierTone = 'accent';
      break;
    case 3:
      tierLabel = 'Wait EMA';
      tierTone = 'amber';
      break;
    case 2:
      tierLabel = 'Deranked';
      tierTone = 'amber';
      break;
    case 1:
      tierLabel = 'Over Cap';
      tierTone = 'amber';
      break;
    case 0:
      tierLabel = 'Blocked';
      tierTone = 'red';
      break;
    default:
      break;
  }

  const parts = [];
  if (slShortLabel) parts.push(slShortLabel);
  if (crossShortLabel) parts.push(crossShortLabel);
  const summaryLine = parts.join(' · ');

  // Ultra-short 1-token label for narrow mobile columns / chips
  let compactLine = '';
  if (tier === 0) compactLine = slStatus === 'rejected' ? slShortLabel : (crossShortLabel || 'Blocked');
  else if (tier === 1) compactLine = slShortLabel || 'Over Cap';
  else if (tier === 2) compactLine = 'Stale';
  else if (tier === 3) compactLine = 'Wait EMA';
  else if (slShortLabel) compactLine = slShortLabel;
  else if (crossShortLabel) compactLine = crossShortLabel;

  const hasRankData = Boolean(
    hasSlCap ||
    hasPullback ||
    (tier !== null && (tier <= 3 || tier >= 5))
  );

  return {
    hasRankData,
    hasSlCap,
    hasPullback,
    tier,
    tierLabel,
    tierTone,
    slStatus,
    slRawPct,
    slMaxPct,
    slCapUsedPct,
    slBarScale,
    slRoomPct,
    slShortLabel,
    slTone,
    pullbackStatus,
    pullbackCount,
    maxPullbacks,
    crossShortLabel,
    crossLongLabel,
    crossTone,
    summaryLine,
    compactLine,
  };
}
