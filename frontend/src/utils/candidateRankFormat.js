import { calculateProximity, calculateOpportunityProximity } from '../lib/formatters.js';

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

    if (ar?.entry_readiness_pct !== undefined && br?.entry_readiness_pct !== undefined) {
      const readinessDiff = Number(br.entry_readiness_pct) - Number(ar.entry_readiness_pct);
      if (Math.abs(readinessDiff) >= 1) return readinessDiff;
    }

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
 * Checks whether a single signal detail is explicitly blocked, rejected, stale, or past entry window.
 */
function isSignalBlockedOrLate(sigKey, detail) {
  if (!detail || typeof detail !== 'object') return false;
  if (detail.fired === true && detail.active !== false && !detail.rejected) return false;
  const baseType = String(sigKey || '').replace(/_\d+$/, '');
  const mf = detail.macd_filter && typeof detail.macd_filter === 'object' ? detail.macd_filter : null;
  const eng = detail.engulfing_pattern && typeof detail.engulfing_pattern === 'object' ? detail.engulfing_pattern : null;
  const isLateImpulse =
    (baseType === 'macd_impulse' || mf?.mode === 'macd_impulse') &&
    mf &&
    Number.isFinite(Number(mf.bar_count)) &&
    Number.isFinite(Number(mf.max_entry_candle)) &&
    Number(mf.bar_count) > Number(mf.max_entry_candle);
  return Boolean(
    detail.rejected ||
    detail.status === 'blocked' ||
    detail.status === 'stale' ||
    mf?.rejected ||
    isLateImpulse ||
    eng?.over_cap ||
    eng?.state === 'over_cap' ||
    eng?.state === 'late'
  );
}

/**
 * Builds an entry-nearness index over live scanner opportunities:
 * - `ordered`: opportunities ordered by truly nearest actionable entry readiness first (never stuck on late/rejected signals)
 * - `topNearest`: compact summary list of top candidates for the Entry Conditions widget quick-jump strip
 * - `nearestBySignal`: per-signal-key closest actionable candidate (e.g. `macd_impulse` -> SOL 93%)
 */
export function buildNearestCandidatesIndex(opportunities = [], strategyConfig = {}, activeSymbols = null) {
  const list = Array.isArray(opportunities) ? opportunities : [];
  const enabledSignals = Array.isArray(strategyConfig?.enabled_signals) ? strategyConfig.enabled_signals : [];
  const signalLogic = String(strategyConfig?.signal_logic || 'all').toLowerCase();
  const requiredSignals = Array.isArray(strategyConfig?.required_signals) ? strategyConfig.required_signals : [];
  const activeSet = activeSymbols instanceof Set
    ? activeSymbols
    : new Set(Array.isArray(activeSymbols) ? activeSymbols : []);

  const nearestBySignal = {};
  const scored = [];

  for (let i = 0; i < list.length; i++) {
    const opp = list[i];
    if (!opp?.symbol) continue;
    const dirRaw = String(opp.dir || opp.direction || '').toLowerCase();
    const isLong = dirRaw ? dirRaw !== 'short' : (Number(opp.pct ?? opp.momentum ?? 0) >= 0);
    const dir = isLong ? 'LONG' : 'SHORT';
    const sigMap = opp.signalResult?.signals || opp.signalResult?.details || {};
    const keys = enabledSignals.length > 0 ? enabledSignals : Object.keys(sigMap);

    const compositeProx = Number.isFinite(Number(opp.proximity))
      ? Number(opp.proximity)
      : calculateOpportunityProximity(opp, strategyConfig);

    let sumProx = 0;
    let sigCount = 0;
    let anyBlocked = false;
    let allBlocked = keys.length > 0;
    let reqBlocked = false;
    let hasOpt = false;
    let allOptBlocked = true;

    const perSignal = {};
    for (let k = 0; k < keys.length; k++) {
      const sigKey = keys[k];
      const detail = sigMap[sigKey];
      if (!detail || detail.insufficientData) continue;

      const mark = detail.live_price !== undefined && detail.live_price !== null
        ? detail.live_price
        : (detail.value !== undefined && detail.value !== null ? detail.value : (opp.close || opp.price || 0));
      const sigProx = Math.round(
        calculateProximity(detail.key ? detail : { ...detail, key: sigKey }, mark, 0, isLong, false)
      );
      const blocked = isSignalBlockedOrLate(sigKey, detail);
      perSignal[sigKey] = { prox: sigProx, blocked, fired: Boolean(detail.fired && !detail.rejected) };

      sigCount++;
      sumProx += sigProx;
      if (blocked) anyBlocked = true;
      else allBlocked = false;

      if (signalLogic === 'combo') {
        const isReq = requiredSignals.length > 0 ? requiredSignals.includes(sigKey) : k === 0;
        if (isReq) {
          if (blocked) reqBlocked = true;
        } else {
          hasOpt = true;
          if (!blocked) allOptBlocked = false;
        }
      }

      // Track truly nearest actionable candidate for this specific condition widget
      if (!blocked && sigProx > 0) {
        const prev = nearestBySignal[sigKey];
        const candSlOk = opp.candidate_rank?.sl_status !== 'rejected';
        const prevSlOk = prev ? prev._slOk : false;
        const candIsBetter =
          !prev ||
          (candSlOk !== prevSlOk ? candSlOk : false) ||
          (candSlOk === prevSlOk && (
            sigProx > prev.signalPct ||
            (sigProx === prev.signalPct && compositeProx > prev.proximity) ||
            (sigProx === prev.signalPct && compositeProx === prev.proximity && Number(opp.score || 0) > prev._score)
          ));
        if (candIsBetter) {
          nearestBySignal[sigKey] = {
            symbol: opp.symbol,
            dir,
            signalPct: sigProx,
            proximity: compositeProx,
            fired: Boolean(detail.fired && !detail.rejected),
            _slOk: candSlOk,
            _score: Number(opp.score || 0),
          };
        }
      }
    }

    const slRejected = opp.candidate_rank?.sl_status === 'rejected' || opp.sl_rejected === true;
    const pullbackExceeded = opp.candidate_rank?.pullback_status === 'exceeded';
    const breakoutPastCap = opp.breakout_rank?.status === 'past_cap';
    const entryBlockedOrLate = Boolean(
      slRejected ||
      pullbackExceeded ||
      breakoutPastCap ||
      opp.candidate_rank?.entry_signal_state === 'blocked_or_late' ||
      (sigCount > 0 && (
        signalLogic === 'any'
          ? allBlocked
          : signalLogic === 'combo'
            ? (reqBlocked || (hasOpt && allOptBlocked))
            : anyBlocked
      ))
    );

    const meanSignalProx = sigCount > 0 ? Math.round(sumProx / sigCount) : compositeProx;
    const fired = Boolean(opp.signalResult?.allFired && !slRejected && !pullbackExceeded && !breakoutPastCap);

    scored.push({
      opp: { ...opp, proximity: compositeProx },
      symbol: opp.symbol,
      dir,
      proximity: compositeProx,
      meanSignalProx,
      fired,
      blockedOrLate: entryBlockedOrLate,
      inPos: activeSet.has(opp.symbol),
      slWeight: SL_STATUS_WEIGHT[opp.candidate_rank?.sl_status || 'fixed'] ?? 2,
      pbWeight: PULLBACK_STATUS_WEIGHT[opp.candidate_rank?.pullback_status || 'disabled'] ?? 4,
      slRoom: Number(opp.candidate_rank?.sl_cap_room_pct ?? -999),
      score: Number(opp.score || 0),
    });
  }

  scored.sort((a, b) => {
    // 1. Fired actionable candidates first
    if (a.fired !== b.fired) return a.fired ? -1 : 1;
    // 2. Actionable approaching candidates strictly ahead of blocked / late / stale candidates
    if (a.blockedOrLate !== b.blockedOrLate) return a.blockedOrLate ? 1 : -1;
    // 3. Valid SL status ahead of clamped/rejected
    if (a.slWeight !== b.slWeight) return b.slWeight - a.slWeight;
    // 4. Highest true composite entry proximity first
    if (a.proximity !== b.proximity) return b.proximity - a.proximity;
    // 5. Higher mean across individual entry conditions (breaks ties when weakest signal matches)
    if (a.meanSignalProx !== b.meanSignalProx) return b.meanSignalProx - a.meanSignalProx;
    // 6. Better pullback cross verification
    if (a.pbWeight !== b.pbWeight) return b.pbWeight - a.pbWeight;
    // 7. More SL cap room
    if (Math.abs(a.slRoom - b.slRoom) > 1e-6) return b.slRoom - a.slRoom;
    // 8. Generic score tie-breaker
    return b.score - a.score;
  });

  // Strip internal scoring fields from nearestBySignal
  for (const key of Object.keys(nearestBySignal)) {
    const { _slOk, _score, ...clean } = nearestBySignal[key];
    nearestBySignal[key] = clean;
  }

  return {
    ordered: scored.map((s) => s.opp),
    topNearest: scored.slice(0, 6).map((s) => ({
      symbol: s.symbol,
      dir: s.dir,
      proximity: s.proximity,
      meanSignalProx: s.meanSignalProx,
      fired: s.fired,
      blockedOrLate: s.blockedOrLate,
      inPos: s.inPos,
    })),
    nearestBySignal,
  };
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
