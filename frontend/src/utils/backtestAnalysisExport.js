import { sanitizeSessionConfig } from '../api/client.js';
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from './strategySummary.js';
import { formatSignalLabel } from './strategyDiagnostics.js';
import { extractTradeR } from '../lib/analytics.js';
import { analyzeBacktestIntegrity } from './backtestDiagnostics.js';

const DEFAULT_FALLBACK_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT'];
const VALID_INTERVAL_RE = /^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/;

/**
 * Resolve effective backtest simulation settings for a strategy/preset.
 * Explicit fields inside `strategyConfig.backtest_config` take priority over
 * strategy-derived defaults (`scan_interval`, `symbols`, `global_scanner_enabled`).
 */
export function resolvePresetBacktestSettings(strategyConfig = {}, fallbackSymbols = DEFAULT_FALLBACK_SYMBOLS) {
  const cfg = strategyConfig && typeof strategyConfig === 'object' ? strategyConfig : {};
  const rawBt = cfg.backtest_config && typeof cfg.backtest_config === 'object' && !Array.isArray(cfg.backtest_config)
    ? cfg.backtest_config
    : null;

  const rawInterval = rawBt?.scan_interval ?? rawBt?.scanInterval;
  const hasBtInterval = typeof rawInterval === 'string' && VALID_INTERVAL_RE.test(rawInterval.trim());
  const scanInterval = hasBtInterval
    ? rawInterval.trim()
    : (typeof cfg.scan_interval === 'string' && VALID_INTERVAL_RE.test(cfg.scan_interval) ? cfg.scan_interval : '5m');

  const rawDays = rawBt?.days;
  const parsedDays = rawDays !== undefined && rawDays !== null && rawDays !== '' ? Number(rawDays) : NaN;
  const hasBtDays = Number.isFinite(parsedDays) && parsedDays >= 1;
  const defaultDays = ['1d', '3d', '1w', '1M'].includes(scanInterval) ? 365 : 14;
  const days = hasBtDays ? Math.min(730, Math.max(1, Math.round(parsedDays))) : defaultDays;

  const rawBalance = rawBt?.starting_balance ?? rawBt?.startingBalance;
  const parsedBalance = rawBalance !== undefined && rawBalance !== null && rawBalance !== '' ? Number(rawBalance) : NaN;
  const hasBtBalance = Number.isFinite(parsedBalance) && parsedBalance >= 10;
  const startingBalance = hasBtBalance ? Math.min(100000000, Math.max(10, parsedBalance)) : 10000;

  const rawScanner = rawBt?.use_global_scanner ?? rawBt?.useGlobalScanner;
  const hasBtScanner = typeof rawScanner === 'boolean';
  const useGlobalScanner = hasBtScanner ? rawScanner : cfg.global_scanner_enabled !== false;

  const normalizeSymbols = (list) => {
    if (!Array.isArray(list)) return [];
    return Array.from(new Set(
      list
        .map((s) => String(s || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, ''))
        .filter((s) => s.length >= 2 && s.length <= 20)
        .map((s) => (s.endsWith('USDT') ? s : `${s}USDT`))
        .filter((s) => /^[A-Z0-9_-]{3,20}$/.test(s))
    )).slice(0, 50);
  };

  const btSymbols = normalizeSymbols(rawBt?.symbols);
  const hasBtSymbols = btSymbols.length > 0;

  const strategySymbols = [];
  if (Array.isArray(cfg.symbols)) strategySymbols.push(...cfg.symbols);
  if (Array.isArray(cfg.single_symbol_configs)) {
    for (const sc of cfg.single_symbol_configs) {
      if (sc && sc.enabled !== false && sc.symbol) {
        strategySymbols.push(sc.symbol);
      }
    }
  }
  const normalizedStrategySymbols = normalizeSymbols(strategySymbols);
  const normalizedFallback = normalizeSymbols(fallbackSymbols);
  const symbols = hasBtSymbols
    ? btSymbols
    : (normalizedStrategySymbols.length > 0 ? normalizedStrategySymbols : normalizedFallback);

  const configuredFields = [];
  if (hasBtDays) configuredFields.push('days');
  if (hasBtBalance) configuredFields.push('starting_balance');
  if (hasBtInterval) configuredFields.push('scan_interval');
  if (hasBtScanner) configuredFields.push('use_global_scanner');
  if (hasBtSymbols) configuredFields.push('symbols');

  return {
    days,
    startingBalance,
    scanInterval,
    useGlobalScanner,
    symbols,
    hasPresetBacktestConfig: configuredFields.length > 0,
    configuredFields,
  };
}

/**
 * Build a canonical snake_case `backtest_config` object suitable for saving onto a preset.
 */
export function buildBacktestConfigPayload({
  days,
  startingBalance,
  scanInterval,
  useGlobalScanner,
  symbols,
} = {}) {
  const out = {};
  const nDays = Number(days);
  if (Number.isFinite(nDays) && nDays >= 1) {
    out.days = Math.min(730, Math.max(1, Math.round(nDays)));
  }
  const nBal = Number(startingBalance);
  if (Number.isFinite(nBal) && nBal >= 10) {
    out.starting_balance = Math.min(100000000, Math.max(10, nBal));
  }
  if (typeof scanInterval === 'string' && VALID_INTERVAL_RE.test(scanInterval.trim())) {
    out.scan_interval = scanInterval.trim();
  }
  if (typeof useGlobalScanner === 'boolean') {
    out.use_global_scanner = useGlobalScanner;
  }
  if (Array.isArray(symbols) && symbols.length > 0) {
    const clean = Array.from(new Set(
      symbols
        .map((s) => String(s || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, ''))
        .filter((s) => s.length >= 2 && s.length <= 20)
        .map((s) => (s.endsWith('USDT') ? s : `${s}USDT`))
    )).slice(0, 50);
    if (clean.length > 0) {
      out.symbols = clean;
    }
  }
  return out;
}

/**
 * Returns true if the current simulation form matches what is already saved in `presetConfig.backtest_config`.
 */
export function backtestConfigsMatch(presetConfig = {}, currentSettings = {}) {
  const saved = presetConfig?.backtest_config;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return false;
  const resolved = resolvePresetBacktestSettings(presetConfig);
  const cur = buildBacktestConfigPayload(currentSettings);
  if (resolved.days !== cur.days) return false;
  if (Math.abs((resolved.startingBalance || 0) - (cur.starting_balance || 0)) > 0.001) return false;
  if (resolved.scanInterval !== cur.scan_interval) return false;
  if (Boolean(resolved.useGlobalScanner) !== Boolean(cur.use_global_scanner)) return false;
  const savedSyms = Array.isArray(saved.symbols) ? saved.symbols : [];
  const curSyms = Array.isArray(cur.symbols) ? cur.symbols : [];
  if (savedSyms.length !== curSyms.length) return false;
  return savedSyms.every((s, idx) => String(s).toUpperCase() === curSyms[idx]);
}

/**
 * Resilient clipboard write supporting both modern Clipboard API and sandboxed iframe fallback.
 */
export async function copyTextToClipboard(text) {
  const payload = String(text ?? '');
  if (!payload) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(payload);
      return true;
    }
  } catch {
    // Fall through to legacy execCommand fallback
  }

  try {
    if (typeof document !== 'undefined' && document.body) {
      const textarea = document.createElement('textarea');
      textarea.value = payload;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      textarea.style.left = '-9999px';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      document.body.removeChild(textarea);
      return Boolean(ok);
    }
  } catch {
    return false;
  }
  return false;
}

const fmtUsdPlain = (v) => {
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

const fmtDurationShort = (ms) => {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '<1m';
  const mins = Math.round(n / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
};

const buildCompactConfigForShare = (config, simulation) => {
  const clean = sanitizeSessionConfig(config || {});
  delete clean.strategy_variants;
  delete clean.paused;
  delete clean.paused_strategies;
  const btPayload = buildBacktestConfigPayload({
    days: simulation?.days,
    startingBalance: simulation?.startingBalance,
    scanInterval: simulation?.scanInterval,
    useGlobalScanner: simulation?.useGlobalScanner,
    symbols: simulation?.symbols,
  });
  if (Object.keys(btPayload).length > 0) {
    clean.backtest_config = btPayload;
  }
  return clean;
};

/**
 * Builds a clean, paste-ready Markdown + JSON strategy snapshot (works even before running a backtest).
 */
export function buildStrategySnapshotReport({
  strategyTitle = 'Strategy',
  strategySource = 'Active Strategy',
  config = {},
  simulation = {},
} = {}) {
  const cfg = config && typeof config === 'object' ? config : {};
  const interval = simulation.scanInterval || cfg.scan_interval || '5m';
  const days = Number(simulation.days) || 14;
  const capital = Number(simulation.startingBalance) || 10000;
  const symbols = Array.isArray(simulation.symbols) ? simulation.symbols : [];
  const scannerOn = simulation.useGlobalScanner !== undefined
    ? Boolean(simulation.useGlobalScanner)
    : cfg.global_scanner_enabled !== false;

  const slDesc = formatStopLossDescriptor(cfg);
  const tpDesc = formatTakeProfitDescriptor(cfg);
  const sigs = Array.isArray(cfg.enabled_signals) ? cfg.enabled_signals : [];
  const tfs = cfg.signal_timeframes || {};
  const sigText = sigs.length > 0
    ? sigs.map((s) => {
        const base = s.replace(/_\d+$/, '');
        const rawTf = tfs[s] || tfs[base];
        const tf = (!rawTf || rawTf === 'default') ? interval : rawTf;
        return `${formatSignalLabel(s)} (${tf})`;
      }).join(', ')
    : 'None';

  const lines = [
    `## Strategy Snapshot — ${strategyTitle}`,
    `- **Source**: ${strategySource} · **Direction**: ${String(cfg.entry_side || 'both').toUpperCase()} · **Risk/Trade**: ${cfg.risk_pct_per_trade ?? 1}% (Max Total ${cfg.max_total_risk_pct ?? 5}%, Max Open ${cfg.max_open_trades ?? 5})`,
    `- **Backtest Setup**: ${days}d · ${interval} · ${fmtUsdPlain(capital)} · ${symbols.length} pair${symbols.length === 1 ? '' : 's'} · Scanner Gate: ${scannerOn ? `ON (${cfg.scan_pct_threshold ?? 2}% / ${cfg.scan_lookback ?? 3}c)` : 'OFF (Direct)'}`,
    `- **Stop Loss**: ${slDesc.fullText}`,
    `- **Take Profit**: ${tpDesc.fullText}`,
    `- **Entry Signals (${cfg.signal_logic === 'any' ? 'Any' : 'All'})**: ${sigText}`,
  ];

  if (cfg.time_stop_enabled) {
    lines.push(`- **Time Stop**: ${cfg.time_stop_candles ?? 12} candles if MFE < ${cfg.time_stop_min_mfe_r ?? 0.5}R`);
  }
  if (cfg.risk_scaling_mode && cfg.risk_scaling_mode !== 'fixed') {
    lines.push(`- **Adaptive Sizing**: ${cfg.risk_scaling_mode}`);
  }
  if (symbols.length > 0) {
    const preview = symbols.slice(0, 30).map((s) => s.replace(/USDT$/, '')).join(', ');
    lines.push(`- **Pairs (${symbols.length})**: ${preview}${symbols.length > 30 ? ` (+${symbols.length - 30} more)` : ''}`);
  }

  const shareConfig = buildCompactConfigForShare(cfg, {
    days,
    startingBalance: capital,
    scanInterval: interval,
    useGlobalScanner: scannerOn,
    symbols,
  });

  lines.push('', '### Config JSON (Importable Preset Format)', '```json', JSON.stringify(shareConfig, null, 2), '```');
  return lines.join('\n');
}

/**
 * Builds a complete, structured Markdown diagnostic report (Strategy Snapshot + Backtest KPIs +
 * Long/Short split + Exit Reasons + Top/Bottom Pairs + Outlier Trades + Optional Diff + Config JSON)
 * ready to paste into chat for quantitative strategy analysis and tuning.
 */
export function buildBacktestAnalysisReport({
  strategyTitle = 'Strategy',
  strategySource = 'Active Strategy',
  config = {},
  simulation = {},
  results = null,
  comparison = null,
} = {}) {
  if (!results || typeof results !== 'object') {
    return buildStrategySnapshotReport({ strategyTitle, strategySource, config, simulation });
  }

  const cfg = config && typeof config === 'object' ? config : {};
  const interval = simulation.scanInterval || cfg.scan_interval || '5m';
  const days = Math.max(1, Number(simulation.days) || 14);
  const capital = Number(results.startingBalance || simulation.startingBalance) || 10000;
  const symbols = Array.isArray(simulation.symbols) ? simulation.symbols : [];
  const scannerOn = simulation.useGlobalScanner !== undefined
    ? Boolean(simulation.useGlobalScanner)
    : cfg.global_scanner_enabled !== false;

  const trades = Array.isArray(results.trades) ? results.trades : [];
  const totalTrades = Number(results.totalTrades ?? trades.length) || 0;
  const tradesPerDay = totalTrades / days;
  const totalPnl = Number(results.totalPnl) || 0;
  const totalFees = Math.abs(Number(results.totalFees) || 0);
  const grossProfit = trades.reduce((acc, t) => acc + (Number(t.pnl) > 0 ? Number(t.pnl) : 0), 0);
  const feeDragPct = grossProfit > 0 ? (totalFees / grossProfit) * 100 : null;

  let totalR = 0;
  let rCount = 0;
  const sideStats = {
    LONG: { count: 0, wins: 0, pnl: 0, rSum: 0, rCount: 0 },
    SHORT: { count: 0, wins: 0, pnl: 0, rSum: 0, rCount: 0 },
  };
  const exitStats = new Map();

  for (const t of trades) {
    const pnl = Number(t.pnl) || 0;
    const isWin = pnl > 0;
    const rVal = extractTradeR(t);
    if (rVal !== null) {
      totalR += rVal;
      rCount += 1;
    }

    const dir = String(t.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
    const sb = sideStats[dir];
    sb.count += 1;
    if (isWin) sb.wins += 1;
    sb.pnl += pnl;
    if (rVal !== null) {
      sb.rSum += rVal;
      sb.rCount += 1;
    }

    const reason = String(t.exit_reason || 'CLOSED').trim() || 'CLOSED';
    if (!exitStats.has(reason)) {
      exitStats.set(reason, { reason, count: 0, wins: 0, pnl: 0, rSum: 0, rCount: 0 });
    }
    const eb = exitStats.get(reason);
    eb.count += 1;
    if (isWin) eb.wins += 1;
    eb.pnl += pnl;
    if (rVal !== null) {
      eb.rSum += rVal;
      eb.rCount += 1;
    }
  }

  const avgR = rCount > 0 ? totalR / rCount : null;
  const slDesc = formatStopLossDescriptor(cfg);
  const tpDesc = formatTakeProfitDescriptor(cfg);
  const sigs = Array.isArray(cfg.enabled_signals) ? cfg.enabled_signals : [];
  const tfs = cfg.signal_timeframes || {};
  const sigText = sigs.length > 0
    ? sigs.map((s) => {
        const base = s.replace(/_\d+$/, '');
        const rawTf = tfs[s] || tfs[base];
        const tf = (!rawTf || rawTf === 'default') ? interval : rawTf;
        return `${formatSignalLabel(s)} (${tf})`;
      }).join(', ')
    : 'None';

  const integrity = analyzeBacktestIntegrity(results, cfg);

  const lines = [
    `# Backtest Report — ${strategyTitle}`,
    `- **Setup**: ${strategySource} · ${days}d · ${interval} · Start ${fmtUsdPlain(capital)} · ${symbols.length} pairs · Scanner Gate: ${scannerOn ? `ON (${cfg.scan_pct_threshold ?? 2}%/${cfg.scan_lookback ?? 3}c)` : 'OFF'}`,
    `- **Rules**: ${String(cfg.entry_side || 'both').toUpperCase()} · Risk ${cfg.risk_pct_per_trade ?? 1}% (Max ${cfg.max_total_risk_pct ?? 5}% / ${cfg.max_open_trades ?? 5} open) · SL: ${slDesc.fullText} · TP: ${tpDesc.fullText}${cfg.time_stop_enabled ? ` · Time Stop: ${cfg.time_stop_candles ?? 12}b/<${cfg.time_stop_min_mfe_r ?? 0.5}R` : ''}`,
    `- **Signals (${cfg.signal_logic === 'any' ? 'Any' : 'All'})**: ${sigText}`,
    '',
    '## Performance KPIs',
    `| Metric | Value |`,
    `| --- | --- |`,
    `| Net P&L | ${fmtSignedUsd(totalPnl)} (${Number(results.pnlPct) >= 0 ? '+' : ''}${results.pnlPct ?? 0}%) |`,
  ];

  if (integrity.forceClosedTradesCount > 0) {
    lines.push(
      `| Realized Closed-Only P&L | ${fmtSignedUsd(integrity.closedOnlyPnl)} (${integrity.closedOnlyTradesCount} normally closed) · End-of-Run Force-Close: ${fmtSignedUsd(integrity.forceClosedPnl)} (${integrity.forceClosedTradesCount} open) |`,
    );
  }

  lines.push(
    `| Win Rate | ${results.winRate ?? 0}% (${results.wins ?? 0}W / ${results.losses ?? 0}L · ${totalTrades} trades) |`,
    `| Turnover | ${tradesPerDay.toFixed(2)} trades/day (${totalTrades} over ${days}d) |`,
    `| Profit Factor | ${results.profitFactor ?? 0} PF (Avg Win ${fmtUsdPlain(results.avgWin)} · Avg Loss ${fmtUsdPlain(results.avgLoss)}) |`,
    `| Expectancy | ${fmtSignedUsd(results.expectancy)}${avgR !== null ? ` (Avg ${avgR >= 0 ? '+' : ''}${avgR.toFixed(2)}R · Cum ${totalR >= 0 ? '+' : ''}${totalR.toFixed(1)}R)` : ''} |`,
    `| Max Drawdown | ${fmtUsdPlain(results.maxDrawdown)} (${results.maxDrawdownPct ?? 0}%) |`,
    `| Sharpe Ratio | ${results.sharpeRatio ?? 0} |`,
    `| Fees & Runtime | ${fmtUsdPlain(totalFees)}${feeDragPct !== null ? ` (${feeDragPct.toFixed(1)}% of gross profit)` : ''} · ${results.executionTimeMs ?? 0}ms |`,
  );

  if (integrity.warnings.length > 0) {
    lines.push('', '## Simulation Integrity Checks');
    for (const w of integrity.warnings) {
      const tag = w.severity === 'high' ? '[HIGH]' : w.severity === 'medium' ? '[WARN]' : '[INFO]';
      lines.push(`- **${tag} ${w.title}**: ${w.detail}`);
    }
  }

  // Include active baseline comparison if present
  if (comparison && Array.isArray(comparison.metrics) && comparison.metrics.length > 0) {
    lines.push(
      '',
      `## Baseline Diff (${comparison.baselineLabel} → ${comparison.currentLabel} · Verdict: ${comparison.verdictLabel})`,
    );
    for (const m of comparison.metrics.slice(0, 7)) {
      lines.push(`- **${m.label}**: ${m.beforeFormatted} → ${m.afterFormatted} (${m.deltaFormatted})`);
    }
    if (Array.isArray(comparison.configDiffs) && comparison.configDiffs.length > 0) {
      lines.push('- **Config Changes**: ' + comparison.configDiffs.map((c) => `${c.label}: ${c.before} → ${c.after}`).join(' | '));
    }
  }

  // Long vs Short Breakdown
  if (trades.length > 0) {
    lines.push('', '## Direction Breakdown');
    for (const side of ['LONG', 'SHORT']) {
      const s = sideStats[side];
      if (s.count === 0) continue;
      const wr = ((s.wins / s.count) * 100).toFixed(1);
      const rPart = s.rCount > 0 ? ` · Avg ${(s.rSum / s.rCount) >= 0 ? '+' : ''}${(s.rSum / s.rCount).toFixed(2)}R` : '';
      lines.push(`- **${side}**: ${s.count}T · ${wr}% WR · ${fmtSignedUsd(s.pnl)}${rPart}`);
    }
  }

  // Exit Reason Breakdown
  if (exitStats.size > 0) {
    lines.push('', '## Exit Reason Breakdown');
    const sortedExits = Array.from(exitStats.values()).sort((a, b) => b.count - a.count);
    for (const e of sortedExits) {
      const share = ((e.count / Math.max(1, trades.length)) * 100).toFixed(1);
      const wr = ((e.wins / Math.max(1, e.count)) * 100).toFixed(0);
      const rPart = e.rCount > 0 ? ` · Avg ${(e.rSum / e.rCount) >= 0 ? '+' : ''}${(e.rSum / e.rCount).toFixed(2)}R` : '';
      lines.push(`- **${e.reason}**: ${e.count}T (${share}%) · ${wr}% WR · ${fmtSignedUsd(e.pnl)}${rPart}`);
    }
  }

  // Symbol Performance Breakdown
  const symPerf = Array.isArray(results.symbolPerformance) ? results.symbolPerformance : [];
  if (symPerf.length > 0) {
    const sorted = [...symPerf].sort((a, b) => (Number(b.totalPnl) || 0) - (Number(a.totalPnl) || 0));
    const recCount = sorted.filter((s) => s.isRecommended).length;
    lines.push('', `## Pair Performance (${recCount}/${sorted.length} Recommended)`);
    const top = sorted.slice(0, 6);
    const bottom = sorted.length > 6 ? sorted.slice(-Math.min(5, sorted.length - 6)).reverse() : [];
    for (const s of top) {
      lines.push(`- ${s.symbol}: ${fmtSignedUsd(s.totalPnl)} · ${s.totalTrades}T · ${s.winRate}% WR · ${s.profitFactor} PF${s.isRecommended ? ' [REC]' : ''}`);
    }
    if (bottom.length > 0) {
      lines.push('**Weakest Pairs:**');
      for (const s of bottom) {
        lines.push(`- ${s.symbol}: ${fmtSignedUsd(s.totalPnl)} · ${s.totalTrades}T · ${s.winRate}% WR · ${s.profitFactor} PF`);
      }
    }
  }

  // Outlier Trades
  if (trades.length > 0) {
    const byPnl = [...trades].sort((a, b) => (Number(b.pnl) || 0) - (Number(a.pnl) || 0));
    const winners = byPnl.filter((t) => Number(t.pnl) > 0).slice(0, 3);
    const losers = byPnl.filter((t) => Number(t.pnl) <= 0).slice(-3).reverse();
    if (winners.length > 0 || losers.length > 0) {
      lines.push('', '## Notable Trades');
      const fmtT = (t) => {
        const hold = fmtDurationShort(t.holding_duration_ms || (t.exit_ts && t.entry_ts ? t.exit_ts - t.entry_ts : 0));
        return `${t.symbol} ${t.direction} ${fmtSignedUsd(t.pnl)} (${Number(t.rr) > 0 ? `+${t.rr}R` : `${t.rr ?? 0}R`}, ${hold}, ${t.exit_reason || 'CLOSED'})`;
      };
      if (winners.length > 0) lines.push(`- **Best**: ${winners.map(fmtT).join(' | ')}`);
      if (losers.length > 0) lines.push(`- **Worst**: ${losers.map(fmtT).join(' | ')}`);
    }
  }

  const shareConfig = buildCompactConfigForShare(cfg, {
    days,
    startingBalance: capital,
    scanInterval: interval,
    useGlobalScanner: scannerOn,
    symbols,
  });

  lines.push('', '## Strategy Config Snapshot (JSON)', '```json', JSON.stringify(shareConfig, null, 2), '```');
  return lines.join('\n');
}

/**
 * Builds a concise Before -> After diff report for iterative strategy tuning.
 */
export function buildBacktestDiffReport(comparison) {
  if (!comparison) return '';
  const lines = [
    `# Backtest Diff — ${comparison.baselineLabel} → ${comparison.currentLabel}`,
    `- **Verdict**: ${comparison.verdictLabel} (${comparison.summaryText})`,
  ];
  if (Array.isArray(comparison.warnings) && comparison.warnings.length > 0) {
    lines.push(`- **Comparability Notes**: ${comparison.warnings.join('; ')}`);
  }
  lines.push('', '## Metric Deltas', '| Metric | Baseline | Current | Delta |', '| --- | --- | --- | --- |');
  for (const m of comparison.metrics || []) {
    lines.push(`| ${m.label} | ${m.beforeFormatted} | ${m.afterFormatted} | ${m.deltaFormatted} |`);
  }
  if (Array.isArray(comparison.configDiffs) && comparison.configDiffs.length > 0) {
    lines.push('', '## Strategy & Setup Changes');
    for (const c of comparison.configDiffs) {
      lines.push(`- **${c.label}**: ${c.before} → ${c.after}`);
    }
  }
  if (Array.isArray(comparison.pairDiffs) && comparison.pairDiffs.length > 0) {
    lines.push('', '## Top Pair Shifts');
    for (const p of comparison.pairDiffs.slice(0, 8)) {
      lines.push(`- **${p.symbol}**: ${fmtSignedUsd(p.beforePnl)} → ${fmtSignedUsd(p.afterPnl)} (${fmtSignedUsd(p.pnlDelta)}, WR ${p.beforeWr}% → ${p.afterWr}%)`);
    }
  }
  return lines.join('\n');
}
