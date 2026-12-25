import { formatStopLossDescriptor, formatTakeProfitDescriptor } from './strategySummary.js';
import { extractTradeR } from '../lib/analytics.js';

const fmtUsd = (v) => {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return '$0.00';
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const fmtSignedUsd = (v) => {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return '$0.00';
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const fmtSignedNum = (v, digits = 2, suffix = '') => {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || Math.abs(n) < 1e-9) return `0${suffix}`;
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}${suffix}`;
};

const computeAvgR = (result) => {
  const trades = Array.isArray(result?.trades) ? result.trades : [];
  let sum = 0;
  let count = 0;
  for (const t of trades) {
    const r = extractTradeR(t);
    if (r !== null) {
      sum += r;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
};

const classifyDelta = (delta, polarity, epsilon = 0.005) => {
  if (!Number.isFinite(delta) || Math.abs(delta) <= epsilon) return 'neutral';
  if (polarity === 'info') return 'neutral';
  const isPositive = delta > 0;
  if (polarity === 'lower_better') return isPositive ? 'regressed' : 'improved';
  return isPositive ? 'improved' : 'regressed';
};

/**
 * Computes human-readable parameter differences between two backtest runs (Baseline A vs Current B).
 */
export function computeBacktestConfigDiffs(baselineRun, currentRun) {
  const aCfg = baselineRun?.config || {};
  const bCfg = currentRun?.config || {};
  const diffs = [];

  const pushIfChanged = (key, label, beforeVal, afterVal) => {
    const aStr = String(beforeVal ?? '—');
    const bStr = String(afterVal ?? '—');
    if (aStr !== bStr) {
      diffs.push({ key, label, before: aStr, after: bStr });
    }
  };

  pushIfChanged('scan_interval', 'Interval', baselineRun?.scanInterval || aCfg.scan_interval || '5m', currentRun?.scanInterval || bCfg.scan_interval || '5m');
  pushIfChanged('days', 'Period', `${Number(baselineRun?.days) || 14}d`, `${Number(currentRun?.days) || 14}d`);

  const aScan = baselineRun?.useGlobalScanner !== undefined ? baselineRun.useGlobalScanner : aCfg.global_scanner_enabled !== false;
  const bScan = currentRun?.useGlobalScanner !== undefined ? currentRun.useGlobalScanner : bCfg.global_scanner_enabled !== false;
  pushIfChanged('scanner', 'Scanner Gate', aScan ? 'On' : 'Off', bScan ? 'On' : 'Off');

  if (aCfg && bCfg && Object.keys(aCfg).length > 0 && Object.keys(bCfg).length > 0) {
    pushIfChanged('entry_side', 'Direction', String(aCfg.entry_side || 'both'), String(bCfg.entry_side || 'both'));
    pushIfChanged('risk_pct_per_trade', 'Risk / Trade', `${aCfg.risk_pct_per_trade ?? 1}%`, `${bCfg.risk_pct_per_trade ?? 1}%`);
    pushIfChanged('sl', 'Stop Loss', formatStopLossDescriptor(aCfg).fullText, formatStopLossDescriptor(bCfg).fullText);
    pushIfChanged('tp', 'Take Profit', formatTakeProfitDescriptor(aCfg).fullText, formatTakeProfitDescriptor(bCfg).fullText);

    const aTs = aCfg.time_stop_enabled ? `${aCfg.time_stop_candles ?? 12}b/<${aCfg.time_stop_min_mfe_r ?? 0.5}R` : 'Off';
    const bTs = bCfg.time_stop_enabled ? `${bCfg.time_stop_candles ?? 12}b/<${bCfg.time_stop_min_mfe_r ?? 0.5}R` : 'Off';
    pushIfChanged('time_stop', 'Time Stop', aTs, bTs);

    const aSigs = (Array.isArray(aCfg.enabled_signals) ? aCfg.enabled_signals : []).join(', ') || 'None';
    const bSigs = (Array.isArray(bCfg.enabled_signals) ? bCfg.enabled_signals : []).join(', ') || 'None';
    pushIfChanged('enabled_signals', 'Signals', aSigs, bSigs);

    const aLogic = aCfg.signal_logic === 'any' ? 'Any' : 'All';
    const bLogic = bCfg.signal_logic === 'any' ? 'Any' : 'All';
    pushIfChanged('signal_logic', 'Signal Logic', aLogic, bLogic);

    pushIfChanged('risk_scaling_mode', 'Risk Sizing', aCfg.risk_scaling_mode || 'fixed', bCfg.risk_scaling_mode || 'fixed');

    const formatTrailing = (cfg) => {
      if (cfg.trailing_stop_enabled !== true && cfg.sl_type !== 'trailing') return 'Off';
      const type = String(cfg.trailing_stop_type || 'pct').toLowerCase();
      const dist = type === 'rr'
        ? `${Number(cfg.trailing_stop_rr ?? 1)}R`
        : `${Number(cfg.trailing_stop_distance_pct ?? 1)}%`;
      const act = Number(cfg.trailing_activation_rr || 0);
      return act > 0 ? `On (${dist} @ ${act}R)` : `On (${dist})`;
    };
    if (
      aCfg.trailing_stop_enabled !== undefined ||
      bCfg.trailing_stop_enabled !== undefined ||
      aCfg.sl_type === 'trailing' ||
      bCfg.sl_type === 'trailing'
    ) {
      pushIfChanged('trailing_stop', 'Trailing Stop', formatTrailing(aCfg), formatTrailing(bCfg));
    }

    const aExitSigs = Array.isArray(aCfg.exit_signals) ? [...new Set(aCfg.exit_signals.map(String).filter(Boolean))].sort().join(', ') || 'None' : 'None';
    const bExitSigs = Array.isArray(bCfg.exit_signals) ? [...new Set(bCfg.exit_signals.map(String).filter(Boolean))].sort().join(', ') || 'None' : 'None';
    if (aExitSigs !== 'None' || bExitSigs !== 'None') {
      pushIfChanged('exit_signals', 'Exit Signals', aExitSigs, bExitSigs);
      if (aExitSigs !== 'None' && bExitSigs !== 'None') {
        const aExLogic = aCfg.exit_signal_logic === 'all' ? 'All' : 'Any';
        const bExLogic = bCfg.exit_signal_logic === 'all' ? 'All' : 'Any';
        pushIfChanged('exit_signal_logic', 'Exit Logic', aExLogic, bExLogic);
      }
    }

    if (aCfg.max_open_trades !== undefined || bCfg.max_open_trades !== undefined) {
      pushIfChanged('max_open_trades', 'Max Open', aCfg.max_open_trades ?? '—', bCfg.max_open_trades ?? '—');
    }
    if (aCfg.max_total_risk_pct !== undefined || bCfg.max_total_risk_pct !== undefined) {
      const aMaxRisk = aCfg.max_total_risk_pct !== undefined ? `${aCfg.max_total_risk_pct}%` : '—';
      const bMaxRisk = bCfg.max_total_risk_pct !== undefined ? `${bCfg.max_total_risk_pct}%` : '—';
      pushIfChanged('max_total_risk_pct', 'Max Total Risk', aMaxRisk, bMaxRisk);
    }
    if (aCfg.total_sl_guard_usdt !== undefined || bCfg.total_sl_guard_usdt !== undefined) {
      const aGuard = Number(aCfg.total_sl_guard_usdt) > 0 ? `$${Number(aCfg.total_sl_guard_usdt)}` : 'Off';
      const bGuard = Number(bCfg.total_sl_guard_usdt) > 0 ? `$${Number(bCfg.total_sl_guard_usdt)}` : 'Off';
      pushIfChanged('total_sl_guard_usdt', 'SL Guard', aGuard, bGuard);
    }

    if (aCfg.anti_whipsaw_candle_delay !== undefined || bCfg.anti_whipsaw_candle_delay !== undefined) {
      const aCd = Number(aCfg.anti_whipsaw_candle_delay || 0);
      const bCd = Number(bCfg.anti_whipsaw_candle_delay || 0);
      pushIfChanged('anti_whipsaw_candle_delay', 'Cooldown', aCd > 0 ? `${aCd}b` : 'Off', bCd > 0 ? `${bCd}b` : 'Off');
    }

    if (aScan || bScan) {
      if (aCfg.scan_pct_threshold !== undefined || bCfg.scan_pct_threshold !== undefined) {
        pushIfChanged('scan_pct_threshold', 'Scan Threshold', `${aCfg.scan_pct_threshold ?? '—'}%`, `${bCfg.scan_pct_threshold ?? '—'}%`);
      }
      if (aCfg.scan_lookback !== undefined || bCfg.scan_lookback !== undefined) {
        pushIfChanged('scan_lookback', 'Scan Lookback', `${aCfg.scan_lookback ?? '—'}b`, `${bCfg.scan_lookback ?? '—'}b`);
      }
    }

    const aTfMap = aCfg.signal_timeframes && typeof aCfg.signal_timeframes === 'object' ? aCfg.signal_timeframes : {};
    const bTfMap = bCfg.signal_timeframes && typeof bCfg.signal_timeframes === 'object' ? bCfg.signal_timeframes : {};
    const aBaseTf = String(baselineRun?.scanInterval || aCfg.scan_interval || '5m');
    const bBaseTf = String(currentRun?.scanInterval || bCfg.scan_interval || '5m');
    const tfKeys = Array.from(new Set([...Object.keys(aTfMap), ...Object.keys(bTfMap)])).sort();
    for (const tk of tfKeys) {
      const atf = String(aTfMap[tk] || aBaseTf);
      const btf = String(bTfMap[tk] || bBaseTf);
      if (atf !== btf) {
        pushIfChanged(`signal_timeframes.${tk}`, `${tk.replace(/_/g, ' ')} TF`, atf, btf);
      }
    }

    if (aCfg.er_filter_enabled !== bCfg.er_filter_enabled || aCfg.er_filter_min_threshold !== bCfg.er_filter_min_threshold) {
      pushIfChanged(
        'er_filter',
        'ER Filter',
        aCfg.er_filter_enabled ? `On (>=${aCfg.er_filter_min_threshold ?? 0.3})` : 'Off',
        bCfg.er_filter_enabled ? `On (>=${bCfg.er_filter_min_threshold ?? 0.3})` : 'Off',
      );
    }

    if (aCfg.signal_scoring_enabled !== bCfg.signal_scoring_enabled || aCfg.signal_min_entry_score !== bCfg.signal_min_entry_score) {
      pushIfChanged(
        'signal_scoring',
        'Signal Score',
        aCfg.signal_scoring_enabled ? `>=${aCfg.signal_min_entry_score ?? 75}` : 'Off',
        bCfg.signal_scoring_enabled ? `>=${bCfg.signal_min_entry_score ?? 75}` : 'Off',
      );
    }

    // Check top-level signal_params differences
    const aSp = aCfg.signal_params && typeof aCfg.signal_params === 'object' ? aCfg.signal_params : {};
    const bSp = bCfg.signal_params && typeof bCfg.signal_params === 'object' ? bCfg.signal_params : {};
    const paramKeys = Array.from(new Set([...Object.keys(aSp), ...Object.keys(bSp)])).sort();
    for (const pk of paramKeys) {
      if (JSON.stringify(aSp[pk]) !== JSON.stringify(bSp[pk])) {
        pushIfChanged(`signal_params.${pk}`, pk.replace(/_/g, ' '), aSp[pk] ?? 'unset', bSp[pk] ?? 'unset');
      }
    }
  }

  const aSyms = Array.isArray(baselineRun?.symbols) ? baselineRun.symbols : [];
  const bSyms = Array.isArray(currentRun?.symbols) ? currentRun.symbols : [];
  const aSet = new Set(aSyms);
  const bSet = new Set(bSyms);
  const added = bSyms.filter((s) => !aSet.has(s));
  const removed = aSyms.filter((s) => !bSet.has(s));
  if (added.length > 0 || removed.length > 0) {
    pushIfChanged(
      'symbols',
      'Pairs',
      `${aSyms.length}p`,
      `${bSyms.length}p (${added.length > 0 ? `+${added.length}` : ''}${added.length > 0 && removed.length > 0 ? '/' : ''}${removed.length > 0 ? `-${removed.length}` : ''})`,
    );
  }

  return diffs;
}

const normalizeStringList = (val) => {
  if (!Array.isArray(val)) return [];
  return Array.from(new Set(val.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean))).sort();
};

const normalizeNumberSeq = (val) => {
  if (!Array.isArray(val)) return '';
  return val
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n))
    .map((n) => Number(n.toFixed(4)))
    .join(',');
};

const jaccardSimilarity = (aList, bList) => {
  if (aList.length === 0 && bList.length === 0) return 1;
  const aSet = new Set(aList);
  const bSet = new Set(bList);
  let shared = 0;
  for (const item of aSet) {
    if (bSet.has(item)) shared += 1;
  }
  const union = aSet.size + bSet.size - shared;
  return union > 0 ? shared / union : 1;
};

const normalizeRunConfig = (run) => {
  if (run?.config && typeof run.config === 'object') return run.config;
  if (run?.result?.config && typeof run.result.config === 'object') return run.result.config;
  return {};
};

const resolveRunScannerFlag = (run, cfg) => {
  if (typeof run?.useGlobalScanner === 'boolean') return run.useGlobalScanner;
  if (typeof run?.result?.diagnostics?.useGlobalScanner === 'boolean') return run.result.diagnostics.useGlobalScanner;
  return cfg.global_scanner_enabled !== false;
};

const CONTEXT_ONLY_DIFF_KEYS = new Set(['days', 'symbols']);

/**
 * Computes how closely two backtest runs match based on strategy rules (signals, timeframes,
 * signal_params, direction, SL/TP/ratchet, trailing stop, time stop, exit signals, risk caps,
 * interval, and scanner gate). Higher score (0..100) means fewer rule diffs.
 */
export function computeBacktestRuleSimilarity(referenceRun, candidateRun) {
  const aCfg = normalizeRunConfig(referenceRun);
  const bCfg = normalizeRunConfig(candidateRun);
  const hasFullConfigs = Object.keys(aCfg).length > 0 && Object.keys(bCfg).length > 0;

  let weightedScore = 0;
  let totalWeight = 0;
  let sameCount = 0;

  const addScore = (weight, ratio) => {
    totalWeight += weight;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
    weightedScore += weight * clamped;
    if (clamped >= 0.999) sameCount += 1;
  };

  // Run-level rule context (always available even for older snapshots)
  const aInterval = String(referenceRun?.scanInterval || aCfg.scan_interval || '5m').toLowerCase();
  const bInterval = String(candidateRun?.scanInterval || bCfg.scan_interval || '5m').toLowerCase();
  const aScan = resolveRunScannerFlag(referenceRun, aCfg);
  const bScan = resolveRunScannerFlag(candidateRun, bCfg);
  addScore(3, aInterval === bInterval ? 1 : 0);
  addScore(2, aScan === bScan ? 1 : 0);

  let sharedSignals = [];
  if (hasFullConfigs) {
    // 1. Entry signals (heaviest signal identity factor)
    const aSigs = normalizeStringList(aCfg.enabled_signals);
    const bSigs = normalizeStringList(bCfg.enabled_signals);
    const bSigSet = new Set(bSigs);
    sharedSignals = aSigs.filter((s) => bSigSet.has(s));
    addScore(24, jaccardSimilarity(aSigs, bSigs));

    // 2. Entry signal logic
    const aLogic = aCfg.signal_logic === 'any' ? 'any' : 'all';
    const bLogic = bCfg.signal_logic === 'any' ? 'any' : 'all';
    addScore(4, aLogic === bLogic ? 1 : 0);

    // 3. Per-signal timeframes across union of enabled signals & explicit overrides
    const aTfMap = aCfg.signal_timeframes && typeof aCfg.signal_timeframes === 'object' ? aCfg.signal_timeframes : {};
    const bTfMap = bCfg.signal_timeframes && typeof bCfg.signal_timeframes === 'object' ? bCfg.signal_timeframes : {};
    const tfKeys = Array.from(new Set([...aSigs, ...bSigs, ...Object.keys(aTfMap), ...Object.keys(bTfMap)]));
    if (tfKeys.length > 0) {
      let tfMatches = 0;
      for (const k of tfKeys) {
        const atf = String(aTfMap[k] || aInterval).toLowerCase();
        const btf = String(bTfMap[k] || bInterval).toLowerCase();
        if (atf === btf) tfMatches += 1;
      }
      addScore(10, tfMatches / tfKeys.length);
    }

    // 4. Signal params (union of keys)
    const aSp = aCfg.signal_params && typeof aCfg.signal_params === 'object' ? aCfg.signal_params : {};
    const bSp = bCfg.signal_params && typeof bCfg.signal_params === 'object' ? bCfg.signal_params : {};
    const spKeys = Array.from(new Set([...Object.keys(aSp), ...Object.keys(bSp)]));
    if (spKeys.length > 0) {
      let spMatches = 0;
      for (const k of spKeys) {
        const av = aSp[k];
        const bv = bSp[k];
        if (typeof av === 'number' || typeof bv === 'number') {
          const an = Number(av);
          const bn = Number(bv);
          if (Number.isFinite(an) && Number.isFinite(bn) && Math.abs(an - bn) < 1e-6) {
            spMatches += 1;
          }
        } else if (JSON.stringify(av ?? null) === JSON.stringify(bv ?? null)) {
          spMatches += 1;
        }
      }
      addScore(12, spMatches / spKeys.length);
    } else {
      addScore(12, 1);
    }

    // 5. Entry side
    const aSide = String(aCfg.entry_side || 'both').toLowerCase();
    const bSide = String(bCfg.entry_side || 'both').toLowerCase();
    addScore(5, aSide === bSide ? 1 : 0);

    // 6. Stop loss rule
    const aSlType = String(aCfg.sl_type || 'pct').toLowerCase();
    const bSlType = String(bCfg.sl_type || 'pct').toLowerCase();
    let slScore = 0;
    if (aSlType === bSlType) {
      const aSlDesc = formatStopLossDescriptor(aCfg).fullText;
      const bSlDesc = formatStopLossDescriptor(bCfg).fullText;
      slScore = aSlDesc === bSlDesc ? 1 : 0.6;
    }
    addScore(10, slScore);

    // 7. Take profit / RR ladder rule
    const aTpMode = String(aCfg.tp_mode || 'fixed').toLowerCase();
    const bTpMode = String(bCfg.tp_mode || 'fixed').toLowerCase();
    let tpScore = 0;
    if (aTpMode === bTpMode) {
      if (aTpMode === 'exp_rr_seq' || aTpMode === 'exp_rr_seq_switch') {
        const liveMatch = normalizeNumberSeq(aCfg.live_rr_sequence) === normalizeNumberSeq(bCfg.live_rr_sequence);
        const exitMatch = normalizeNumberSeq(aCfg.exit_rr_sequence) === normalizeNumberSeq(bCfg.exit_rr_sequence);
        tpScore = liveMatch && exitMatch ? 1 : (liveMatch || exitMatch ? 0.7 : 0.45);
      } else {
        const aRatio = Number(aCfg.tp_ratio ?? 2);
        const bRatio = Number(bCfg.tp_ratio ?? 2);
        tpScore = Math.abs(aRatio - bRatio) < 1e-6 ? 1 : 0.6;
      }
    }
    addScore(10, tpScore);

    // 8. Trailing stop rule
    const aTrailOn = aCfg.trailing_stop_enabled === true || aSlType === 'trailing';
    const bTrailOn = bCfg.trailing_stop_enabled === true || bSlType === 'trailing';
    let trailScore = 0;
    if (!aTrailOn && !bTrailOn) {
      trailScore = 1;
    } else if (aTrailOn && bTrailOn) {
      const aType = String(aCfg.trailing_stop_type || 'pct').toLowerCase();
      const bType = String(bCfg.trailing_stop_type || 'pct').toLowerCase();
      const sameType = aType === bType;
      const sameVal = aType === 'rr'
        ? Number(aCfg.trailing_stop_rr ?? 1) === Number(bCfg.trailing_stop_rr ?? 1)
        : Number(aCfg.trailing_stop_distance_pct ?? 1) === Number(bCfg.trailing_stop_distance_pct ?? 1);
      const sameAct = Number(aCfg.trailing_activation_rr || 0) === Number(bCfg.trailing_activation_rr || 0);
      trailScore = sameType && sameVal && sameAct ? 1 : (sameType ? 0.6 : 0.35);
    }
    addScore(6, trailScore);

    // 9. Time stop rule
    const aTsOn = aCfg.time_stop_enabled === true;
    const bTsOn = bCfg.time_stop_enabled === true;
    let tsScore = 0;
    if (!aTsOn && !bTsOn) {
      tsScore = 1;
    } else if (aTsOn && bTsOn) {
      const sameBars = Number(aCfg.time_stop_candles ?? 12) === Number(bCfg.time_stop_candles ?? 12);
      const sameMfe = Math.abs(Number(aCfg.time_stop_min_mfe_r ?? 0.5) - Number(bCfg.time_stop_min_mfe_r ?? 0.5)) < 1e-6;
      tsScore = sameBars && sameMfe ? 1 : (sameBars || sameMfe ? 0.65 : 0.4);
    }
    addScore(5, tsScore);

    // 10. Exit signals rule
    const aEx = normalizeStringList(aCfg.exit_signals);
    const bEx = normalizeStringList(bCfg.exit_signals);
    addScore(4, jaccardSimilarity(aEx, bEx));

    // 11. Risk / sizing / capacity caps
    const riskChecks = [
      Number(aCfg.risk_pct_per_trade ?? 1) === Number(bCfg.risk_pct_per_trade ?? 1),
      String(aCfg.risk_scaling_mode || 'fixed') === String(bCfg.risk_scaling_mode || 'fixed'),
      Number(aCfg.max_open_trades ?? 0) === Number(bCfg.max_open_trades ?? 0),
      Number(aCfg.max_total_risk_pct ?? 0) === Number(bCfg.max_total_risk_pct ?? 0),
      Number(aCfg.total_sl_guard_usdt ?? 0) === Number(bCfg.total_sl_guard_usdt ?? 0),
    ];
    addScore(5, riskChecks.filter(Boolean).length / riskChecks.length);
  }

  const rawScore = totalWeight > 0 ? Math.round((weightedScore / totalWeight) * 100) : 0;
  const configDiffs = computeBacktestConfigDiffs(candidateRun, referenceRun);
  const ruleDiffs = configDiffs.filter((d) => !CONTEXT_ONLY_DIFF_KEYS.has(d.key));
  const diffCount = ruleDiffs.length;

  // Keep 100% strictly reserved for zero rule differences
  const score = diffCount === 0 && hasFullConfigs ? 100 : Math.min(diffCount > 0 ? 99 : 100, rawScore);

  let tier = 'different';
  if (score >= 98 || (hasFullConfigs && diffCount === 0)) tier = 'exact';
  else if (score >= 75) tier = 'close';
  else if (score >= 45) tier = 'partial';

  const diffLabels = ruleDiffs.map((d) => d.label);
  let diffSummary = 'Identical rules';
  if (diffLabels.length > 0) {
    const shown = diffLabels.slice(0, 3);
    const extra = diffLabels.length - shown.length;
    diffSummary = extra > 0 ? `${shown.join(', ')} +${extra}` : shown.join(', ');
  } else if (configDiffs.length > 0) {
    const ctxLabels = configDiffs.map((d) => d.label);
    diffSummary = `Same rules · Δ ${ctxLabels.join(', ')}`;
  }

  const aDays = Number(referenceRun?.days) || 14;
  const bDays = Number(candidateRun?.days) || 14;
  const aSyms = normalizeStringList(referenceRun?.symbols);
  const bSyms = normalizeStringList(candidateRun?.symbols);
  const samePeriod = aDays === bDays;
  const sameUniverse = aSyms.length > 0 && bSyms.length > 0 && aSyms.length === bSyms.length && jaccardSimilarity(aSyms, bSyms) === 1;

  return {
    score,
    tier,
    diffCount,
    totalDiffCount: configDiffs.length,
    diffLabels,
    diffSummary,
    sameCount,
    sharedSignals,
    samePeriod,
    sameUniverse,
    hasFullConfigs,
    configDiffs,
  };
}

/**
 * Ranks candidate backtest runs from closest rule match to least similar relative to referenceRun.
 */
export function sortBacktestRunsByRuleSimilarity(referenceRun, candidateRuns = []) {
  if (!Array.isArray(candidateRuns) || candidateRuns.length === 0) return [];
  if (!referenceRun) {
    return candidateRuns.map((run) => ({ run, similarity: null }));
  }

  return candidateRuns
    .filter(Boolean)
    .map((run) => ({
      run,
      similarity: computeBacktestRuleSimilarity(referenceRun, run),
    }))
    .sort((a, b) => {
      const sa = a.similarity;
      const sb = b.similarity;
      if (sb.score !== sa.score) return sb.score - sa.score;
      if (sa.diffCount !== sb.diffCount) return sa.diffCount - sb.diffCount;
      if (sa.samePeriod !== sb.samePeriod) return sa.samePeriod ? -1 : 1;
      if (sa.sameUniverse !== sb.sameUniverse) return sa.sameUniverse ? -1 : 1;
      return (Number(b.run?.savedAt) || 0) - (Number(a.run?.savedAt) || 0);
    });
}

/**
 * Computes a complete structured Before (Baseline) -> After (Current) comparison across
 * KPIs, verdict, comparability warnings, config diffs, and per-pair impact.
 */
export function computeBacktestComparison(baselineRun, currentRun) {
  const baseRes = baselineRun?.result;
  const currRes = currentRun?.result;
  if (!baseRes || !currRes) return null;

  const baseDays = Math.max(1, Number(baselineRun?.days) || 14);
  const currDays = Math.max(1, Number(currentRun?.days) || 14);
  const baseCap = Number(baseRes.startingBalance ?? baselineRun?.startingBalance) || 10000;
  const currCap = Number(currRes.startingBalance ?? currentRun?.startingBalance) || 10000;

  const basePnl = Number(baseRes.totalPnl) || 0;
  const currPnl = Number(currRes.totalPnl) || 0;
  const pnlDelta = currPnl - basePnl;

  const basePnlPct = Number(baseRes.pnlPct) || 0;
  const currPnlPct = Number(currRes.pnlPct) || 0;
  const pnlPctDelta = currPnlPct - basePnlPct;

  const basePf = Number(baseRes.profitFactor) || 0;
  const currPf = Number(currRes.profitFactor) || 0;
  const pfDelta = currPf - basePf;

  const baseWr = Number(baseRes.winRate) || 0;
  const currWr = Number(currRes.winRate) || 0;
  const wrDelta = currWr - baseWr;

  const baseDdPct = Number(baseRes.maxDrawdownPct) || 0;
  const currDdPct = Number(currRes.maxDrawdownPct) || 0;
  const ddPctDelta = currDdPct - baseDdPct;

  const baseExp = Number(baseRes.expectancy) || 0;
  const currExp = Number(currRes.expectancy) || 0;
  const expDelta = currExp - baseExp;

  const baseAvgR = computeAvgR(baseRes);
  const currAvgR = computeAvgR(currRes);
  const avgRDelta = baseAvgR !== null && currAvgR !== null ? currAvgR - baseAvgR : null;

  const baseSharpe = Number(baseRes.sharpeRatio) || 0;
  const currSharpe = Number(currRes.sharpeRatio) || 0;
  const sharpeDelta = currSharpe - baseSharpe;

  const baseTrades = Number(baseRes.totalTrades ?? baseRes.trades?.length) || 0;
  const currTrades = Number(currRes.totalTrades ?? currRes.trades?.length) || 0;
  const baseTpd = baseTrades / baseDays;
  const currTpd = currTrades / currDays;
  const tpdDelta = currTpd - baseTpd;

  const baseFees = Math.abs(Number(baseRes.totalFees) || 0);
  const currFees = Math.abs(Number(currRes.totalFees) || 0);
  const feesDelta = currFees - baseFees;

  const metrics = [
    {
      id: 'totalPnl',
      label: 'Net P&L',
      before: basePnl,
      after: currPnl,
      delta: pnlDelta,
      beforeFormatted: `${fmtUsd(basePnl)} (${basePnlPct >= 0 ? '+' : ''}${basePnlPct.toFixed(1)}%)`,
      afterFormatted: `${fmtUsd(currPnl)} (${currPnlPct >= 0 ? '+' : ''}${currPnlPct.toFixed(1)}%)`,
      afterShort: fmtUsd(currPnl),
      beforeShort: fmtUsd(basePnl),
      deltaFormatted: `${fmtSignedUsd(pnlDelta)} (${fmtSignedNum(pnlPctDelta, 1, 'pp')})`,
      deltaShort: fmtSignedUsd(pnlDelta),
      direction: classifyDelta(pnlDelta, 'higher_better', 0.01),
    },
    {
      id: 'profitFactor',
      label: 'Profit Factor',
      before: basePf,
      after: currPf,
      delta: pfDelta,
      beforeFormatted: `${basePf.toFixed(2)} PF`,
      afterFormatted: `${currPf.toFixed(2)} PF`,
      afterShort: `${currPf.toFixed(2)} PF`,
      beforeShort: `${basePf.toFixed(2)}`,
      deltaFormatted: fmtSignedNum(pfDelta, 2, ' PF'),
      deltaShort: fmtSignedNum(pfDelta, 2),
      direction: classifyDelta(pfDelta, 'higher_better', 0.01),
    },
    {
      id: 'winRate',
      label: 'Win Rate',
      before: baseWr,
      after: currWr,
      delta: wrDelta,
      beforeFormatted: `${baseWr.toFixed(1)}%`,
      afterFormatted: `${currWr.toFixed(1)}%`,
      afterShort: `${currWr.toFixed(1)}%`,
      beforeShort: `${baseWr.toFixed(1)}%`,
      deltaFormatted: fmtSignedNum(wrDelta, 1, 'pp'),
      deltaShort: fmtSignedNum(wrDelta, 1, 'pp'),
      direction: classifyDelta(wrDelta, 'higher_better', 0.1),
    },
    {
      id: 'maxDrawdownPct',
      label: 'Max Drawdown',
      before: baseDdPct,
      after: currDdPct,
      delta: ddPctDelta,
      beforeFormatted: `${baseDdPct.toFixed(2)}%`,
      afterFormatted: `${currDdPct.toFixed(2)}%`,
      afterShort: `${currDdPct.toFixed(2)}%`,
      beforeShort: `${baseDdPct.toFixed(2)}%`,
      deltaFormatted: fmtSignedNum(ddPctDelta, 2, 'pp'),
      deltaShort: fmtSignedNum(ddPctDelta, 2, 'pp'),
      direction: classifyDelta(ddPctDelta, 'lower_better', 0.05),
    },
    {
      id: 'expectancy',
      label: 'Expectancy',
      before: baseExp,
      after: currExp,
      delta: expDelta,
      beforeFormatted: `${fmtUsd(baseExp)}${baseAvgR !== null ? ` (${fmtSignedNum(baseAvgR, 2, 'R')})` : ''}`,
      afterFormatted: `${fmtUsd(currExp)}${currAvgR !== null ? ` (${fmtSignedNum(currAvgR, 2, 'R')})` : ''}`,
      afterShort: fmtUsd(currExp),
      beforeShort: fmtUsd(baseExp),
      deltaFormatted: `${fmtSignedUsd(expDelta)}${avgRDelta !== null ? ` (${fmtSignedNum(avgRDelta, 2, 'R')})` : ''}`,
      deltaShort: fmtSignedUsd(expDelta),
      direction: classifyDelta(expDelta, 'higher_better', 0.01),
    },
    {
      id: 'turnover',
      label: 'Turnover',
      before: baseTpd,
      after: currTpd,
      delta: tpdDelta,
      beforeFormatted: `${baseTrades}T (${baseTpd.toFixed(2)}/d)`,
      afterFormatted: `${currTrades}T (${currTpd.toFixed(2)}/d)`,
      afterShort: `${currTrades}T · ${currTpd.toFixed(1)}/d`,
      beforeShort: `${baseTrades}T`,
      deltaFormatted: `${currTrades - baseTrades >= 0 ? '+' : ''}${currTrades - baseTrades}T (${fmtSignedNum(tpdDelta, 2, '/d')})`,
      deltaShort: `${currTrades - baseTrades >= 0 ? '+' : ''}${currTrades - baseTrades}T`,
      direction: 'neutral',
    },
    {
      id: 'sharpeRatio',
      label: 'Sharpe Ratio',
      before: baseSharpe,
      after: currSharpe,
      delta: sharpeDelta,
      beforeFormatted: `${baseSharpe.toFixed(2)}`,
      afterFormatted: `${currSharpe.toFixed(2)}`,
      afterShort: `${currSharpe.toFixed(2)}`,
      beforeShort: `${baseSharpe.toFixed(2)}`,
      deltaFormatted: fmtSignedNum(sharpeDelta, 2),
      deltaShort: fmtSignedNum(sharpeDelta, 2),
      direction: classifyDelta(sharpeDelta, 'higher_better', 0.02),
    },
    {
      id: 'totalFees',
      label: 'Total Fees',
      before: baseFees,
      after: currFees,
      delta: feesDelta,
      beforeFormatted: fmtUsd(baseFees),
      afterFormatted: fmtUsd(currFees),
      afterShort: fmtUsd(currFees),
      beforeShort: fmtUsd(baseFees),
      deltaFormatted: fmtSignedUsd(feesDelta),
      deltaShort: fmtSignedUsd(feesDelta),
      direction: classifyDelta(feesDelta, 'lower_better', 0.1),
    },
  ];

  // Weighted score across core quality metrics (Net P&L, PF, Max DD, Expectancy, Sharpe)
  const coreWeights = {
    totalPnl: 2,
    profitFactor: 2,
    maxDrawdownPct: 1.5,
    expectancy: 1.5,
    sharpeRatio: 1,
  };
  let posScore = 0;
  let negScore = 0;
  for (const m of metrics) {
    const w = coreWeights[m.id] || 0;
    if (!w) continue;
    if (m.direction === 'improved') posScore += w;
    else if (m.direction === 'regressed') negScore += w;
  }

  let verdict = 'comparable';
  let verdictLabel = 'Comparable';
  if (posScore > 0 && negScore === 0) {
    verdict = 'improved';
    verdictLabel = 'Improved';
  } else if (negScore > 0 && posScore === 0) {
    verdict = 'regressed';
    verdictLabel = 'Regressed';
  } else if (posScore >= negScore + 2) {
    verdict = 'improved';
    verdictLabel = 'Net Improved';
  } else if (negScore >= posScore + 2) {
    verdict = 'regressed';
    verdictLabel = 'Net Regressed';
  } else if (posScore > 0 || negScore > 0) {
    verdict = 'mixed';
    verdictLabel = 'Mixed Trade-off';
  }

  const summaryBits = [
    `P&L ${fmtSignedUsd(pnlDelta)}`,
    `PF ${fmtSignedNum(pfDelta, 2)}`,
    `DD ${fmtSignedNum(ddPctDelta, 2, 'pp')}`,
  ];

  // Comparability warnings
  const warnings = [];
  if (baseDays !== currDays) {
    warnings.push(`Different periods (${baseDays}d vs ${currDays}d)`);
  }
  if (Math.abs(baseCap - currCap) > 1) {
    warnings.push(`Different capital (${fmtUsd(baseCap)} vs ${fmtUsd(currCap)})`);
  }
  const baseSyms = Array.isArray(baselineRun?.symbols) ? baselineRun.symbols : [];
  const currSyms = Array.isArray(currentRun?.symbols) ? currentRun.symbols : [];
  if (baseSyms.length > 0 && currSyms.length > 0) {
    const bSet = new Set(baseSyms);
    const sameCount = currSyms.filter((s) => bSet.has(s)).length;
    if (sameCount !== baseSyms.length || sameCount !== currSyms.length) {
      warnings.push(`Pair universe changed (${baseSyms.length}p vs ${currSyms.length}p, ${sameCount} shared)`);
    }
  }

  // Per-pair diff across overlapping pairs
  const basePairMap = new Map();
  if (Array.isArray(baseRes.symbolPerformance)) {
    for (const sp of baseRes.symbolPerformance) {
      if (sp?.symbol) basePairMap.set(sp.symbol, sp);
    }
  }
  const currPairMap = new Map();
  if (Array.isArray(currRes.symbolPerformance)) {
    for (const sp of currRes.symbolPerformance) {
      if (sp?.symbol) currPairMap.set(sp.symbol, sp);
    }
  }

  const allSymbols = Array.from(new Set([...basePairMap.keys(), ...currPairMap.keys()]));
  const pairDiffs = allSymbols.map((symbol) => {
    const a = basePairMap.get(symbol);
    const b = currPairMap.get(symbol);
    const beforePnl = Number(a?.totalPnl) || 0;
    const afterPnl = Number(b?.totalPnl) || 0;
    const pnlDiff = afterPnl - beforePnl;
    const beforeWr = Number(a?.winRate) || 0;
    const afterWr = Number(b?.winRate) || 0;
    const beforeTradesCount = Number(a?.totalTrades) || 0;
    const afterTradesCount = Number(b?.totalTrades) || 0;
    return {
      symbol,
      status: a && b ? 'shared' : (b ? 'added' : 'removed'),
      beforePnl,
      afterPnl,
      pnlDelta: pnlDiff,
      beforeWr,
      afterWr,
      wrDelta: afterWr - beforeWr,
      beforeTrades: beforeTradesCount,
      afterTrades: afterTradesCount,
    };
  }).sort((x, y) => Math.abs(y.pnlDelta) - Math.abs(x.pnlDelta));

  const configDiffs = computeBacktestConfigDiffs(baselineRun, currentRun);
  const similarity = computeBacktestRuleSimilarity(currentRun, baselineRun);

  return {
    baselineLabel: baselineRun?.strategyLabel || 'Baseline',
    currentLabel: currentRun?.strategyLabel || 'Current',
    verdict,
    verdictLabel,
    summaryText: summaryBits.join(' · '),
    warnings,
    metrics,
    configDiffs,
    pairDiffs,
    ruleMatch: {
      score: similarity.score,
      tier: similarity.tier,
      diffCount: similarity.diffCount,
      diffSummary: similarity.diffSummary,
      sameCount: similarity.sameCount,
      sharedSignals: similarity.sharedSignals,
    },
  };
}
