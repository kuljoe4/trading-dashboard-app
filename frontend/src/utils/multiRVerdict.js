/**
 * Pure helper to resolve or synthesize an optional, strategy-aware Multi-R Verdict
 * from RrOptimizationResult (with graceful fallback for older cached snapshots).
 */

const ARCHETYPE_LABELS = {
  trend_breakout: 'Trend / Breakout',
  mean_reversion_knife: 'Mean Reversion / Knife',
  momentum_hybrid: 'Momentum / Swing',
  general: 'General Strategy',
};

export function formatStrategyArchetype(archetype) {
  return ARCHETYPE_LABELS[archetype] || ARCHETYPE_LABELS.general;
}

export function resolveMultiRVerdict(rrOpt) {
  if (!rrOpt || (rrOpt.status !== 'OPTIMAL' && rrOpt.status !== 'PRELIMINARY')) {
    return null;
  }

  if (rrOpt.multiRVerdict && rrOpt.multiRVerdict.profile) {
    return rrOpt.multiRVerdict;
  }

  // Fallback synthesis when rendering a cached analytics snapshot generated before backend upgrade
  const curve = Array.isArray(rrOpt.curve) ? rrOpt.curve : [];
  const sampleSize = Number(rrOpt.sampleSize || 0);
  if (sampleSize < 5 || curve.length === 0) return null;

  const balancedRr = Number(rrOpt.balancedRr || rrOpt.recommendedRr || 1.5);
  const conservativeRr = Number(rrOpt.conservativeRr || Math.min(balancedRr, 1.2));
  const aggressiveRr = Number(rrOpt.aggressiveRr || Math.max(balancedRr, 2.0));
  const maxThreshold = Number(curve[curve.length - 1]?.threshold || aggressiveRr || 2.0);
  const oscRate = Number(rrOpt.ratchetOscillationRate ?? 0);
  const realEff = Number(rrOpt.ratchetProgressionEfficiency ?? 100);
  const trailDist = Number(rrOpt.recommendedTrailingDistance || 1.0);

  const p90Mfe = Number(maxThreshold.toFixed(2));
  const medianMfe = Number(Math.max(0.5, conservativeRr).toFixed(2));
  const p75Mfe = Number(Math.max(medianMfe, balancedRr).toFixed(2));
  const tailRatio = Number((p90Mfe / Math.max(0.25, medianMfe)).toFixed(2));
  const runnerPoint = curve.find((p) => Number(p.threshold) >= 3);
  const runnerHitRatePct = runnerPoint ? Number(Number(runnerPoint.winRate || 0).toFixed(1)) : 0;
  const outlierSharePct = Number(Math.min(95, Math.max(0, runnerHitRatePct * 1.8)).toFixed(1));
  const confidence = sampleSize >= 30 ? 'HIGH' : sampleSize >= 20 ? 'MODERATE' : 'PRELIMINARY';

  const metrics = {
    medianMfe,
    p75Mfe,
    p90Mfe,
    tailRatio,
    outlierSharePct,
    runnerHitRatePct,
    strategyArchetype: 'general',
  };

  if (p90Mfe >= 3.5 && tailRatio >= 2.1) {
    const r1 = Number(Math.max(1.5, Math.min(2.5, medianMfe)).toFixed(1));
    const r2 = Number(Math.max(r1 + 1.5, p75Mfe).toFixed(1));
    const r3 = Number(Math.max(r2 + 2.0, p90Mfe).toFixed(1));
    const lock1 = Number(Math.max(0.5, r1 * 0.55).toFixed(1));
    const lock2 = Number(Math.max(lock1 + 0.8, r2 * 0.65).toFixed(1));
    return {
      profile: 'RUNNER_WIDE_TRAIL',
      label: 'Trend Runner · Wide Trail',
      badge: 'Multi-R Tail',
      confidence,
      summary: `P90 MFE reaches ${p90Mfe.toFixed(1)}R vs ${medianMfe.toFixed(1)}R median (${tailRatio.toFixed(1)}x tail).`,
      rationale: 'Optional for trend strategies: delay early breakeven locks and leave wider room so normal pullbacks do not clip multi-R outliers.',
      optionalPatch: {
        tp_mode: 'exp_rr_seq',
        live_rr_sequence: [r1, r2, r3],
        exit_rr_sequence: [0, lock1, lock2],
        trailing_distance: trailDist,
      },
      patchSummary: `Delay BE to ${r1}R · Ladder [${r1}R, ${r2}R, ${r3}R] → Lock [0R, ${lock1}R, ${lock2}R] · Trail ${trailDist.toFixed(2)}%`,
      metrics,
    };
  }

  if (p90Mfe < 2.2 || (tailRatio < 1.65 && runnerHitRatePct < 10)) {
    const harvestRr = Number(Math.max(0.5, balancedRr || conservativeRr).toFixed(1));
    return {
      profile: 'QUICK_HARVEST_TP',
      label: 'Quick Harvest · Fixed TP',
      badge: 'High-Prob Harvest',
      confidence,
      summary: `P90 MFE tops near ${p90Mfe.toFixed(1)}R (median ${medianMfe.toFixed(1)}R, ${runnerHitRatePct.toFixed(0)}% reach ≥3R).`,
      rationale: 'Optional for scalp / mean-reversion strategies: harvest near the statistical peak rather than holding for rare multi-R runners.',
      optionalPatch: {
        tp_mode: 'fixed',
        tp_ratio: harvestRr,
      },
      patchSummary: `Fixed TP ${harvestRr.toFixed(1)}R`,
      metrics,
    };
  }

  const m1 = Number(Math.max(1.0, Math.min(balancedRr, 1.8)).toFixed(1));
  const m2 = Number(Math.max(m1 + 0.8, balancedRr).toFixed(1));
  const m3 = Number(Math.max(m2 + 1.0, Math.max(aggressiveRr, p90Mfe)).toFixed(1));
  const lock1 = Number(Math.max(0.5, m1 * 0.65).toFixed(1));
  const lock2 = Number(Math.max(lock1 + 0.6, m2 * 0.72).toFixed(1));
  return {
    profile: 'HYBRID_RATCHET_LADDER',
    label: 'Dynamic R:R Ratchet Ladder',
    badge: 'Staged Lock',
    confidence,
    summary: `MFE clusters from ${medianMfe.toFixed(1)}R median to ${p90Mfe.toFixed(1)}R P90 with ${realEff}% MFE realization${oscRate >= 40 ? ` (${oscRate}% oscillation)` : ''}.`,
    rationale: 'Optional for swing / momentum strategies: stepped ratchets bank mid-trend waves while keeping upside open.',
    optionalPatch: {
      tp_mode: 'exp_rr_seq',
      live_rr_sequence: [m1, m2, m3],
      exit_rr_sequence: [0, lock1, lock2],
    },
    patchSummary: `Ladder [${m1}R, ${m2}R, ${m3}R] → Lock [0R, ${lock1}R, ${lock2}R]`,
    metrics,
  };
}
