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
  };
}
