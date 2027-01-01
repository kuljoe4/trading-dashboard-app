import { sanitizeSessionConfig } from '../api/client.js';
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from './strategySummary.js';
import { formatSignalLabel } from './strategyDiagnostics.js';
import { extractTradeR } from '../lib/analytics.js';
import { analyzeBacktestIntegrity } from './backtestDiagnostics.js';
import { formatRuntimeDuration } from './streamProgress.js';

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
    `| Fees & Runtime | ${fmtUsdPlain(totalFees)}${feeDragPct !== null ? ` (${feeDragPct.toFixed(1)}% of gross profit)` : ''} · ${formatRuntimeDuration(results.executionTimeMs)} |`,
  );

  if (integrity.warnings.length > 0) {
    lines.push('', '## Simulation Integrity Checks');
    for (const w of integrity.warnings) {
      const tag = w.severity === 'high' ? '[HIGH]' : w.severity === 'medium' ? '[WARN]' : '[INFO]';
      lines.push(`- **${tag} ${w.title}**: ${w.detail}`);
    }
  }

  const parity = analyzeBacktestParity(results, cfg, {
    days,
    scanInterval: interval,
    startingBalance: capital,
    useGlobalScanner: scannerOn,
    symbols,
  });

  if (parity.warnings.length > 0) {
    lines.push('', '## Live vs Backtest Parity Checks');
    for (const w of parity.warnings) {
      const tag = w.severity === 'high' ? '[HIGH]' : w.severity === 'medium' ? '[WARN]' : '[INFO]';
      lines.push(`- **${tag} ${w.title}**: ${w.detail}`);
    }
  }

  if (parity.funnelSummary) {
    lines.push('', '## Entry Gate Funnel', `- ${parity.funnelSummary}`);
  }

  const recentRejections = Array.isArray(results?.diagnostics?.recentRejections)
    ? results.diagnostics.recentRejections.filter((r) => r?.gate !== 'scanner').slice(0, 20)
    : [];
  const recentSignalMisses = Array.isArray(results?.diagnostics?.recentSignalMisses)
    ? results.diagnostics.recentSignalMisses.slice(0, 5)
    : [];
  if (recentRejections.length > 0 || (Number(results?.totalTrades ?? trades.length) === 0 && recentSignalMisses.length > 0)) {
    const shownRejections = recentRejections.length > 0 ? recentRejections : recentSignalMisses;
    const sectionHeading = recentRejections.length > 0
      ? `## Latest Gate Rejections (newest ${shownRejections.length}, max 20)`
      : `## Latest Signal Misses (newest ${shownRejections.length}, max 5)`;
    lines.push('', sectionHeading);
    for (const r of shownRejections) {
      const tsLabel = Number.isFinite(Number(r?.ts)) && Number(r.ts) > 0
        ? `${new Date(Number(r.ts)).toISOString().slice(0, 16).replace('T', ' ')} UTC`
        : '—';
      const dirPart = r?.direction ? ` ${r.direction}` : '';
      const detailPart = r?.detail ? ` (${r.detail})` : '';
      lines.push(`- \`${tsLabel}\` **${r?.symbol || '—'}**${dirPart} · ${r?.reason || r?.gate || 'rejected'}${detailPart}`);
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
        const peakPart = Number.isFinite(Number(t.peak_rr)) ? `, peak ${Number(t.peak_rr).toFixed(2)}R` : '';
        return `${t.symbol} ${t.direction} ${fmtSignedUsd(t.pnl)} (${Number(t.rr) > 0 ? `+${t.rr}R` : `${t.rr ?? 0}R`}${peakPart}, ${hold}, ${t.exit_reason || 'CLOSED'})`;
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
 * Audits live-vs-backtest parity, execution assumptions, symbol coverage, and entry funnel bottlenecks.
 */
export function analyzeBacktestParity(results = null, config = {}, simulation = {}) {
  const cfg = (config && typeof config === 'object' ? config : results?.config) || {};
  const diag = results?.diagnostics && typeof results.diagnostics === 'object' ? results.diagnostics : null;
  const symbols = Array.isArray(simulation.symbols)
    ? simulation.symbols
    : (Array.isArray(diag?.loadedSymbols) ? diag.loadedSymbols : []);

  const liveScannerEnabled = cfg.global_scanner_enabled !== false;
  const btScannerEnabled = diag?.useGlobalScanner !== undefined
    ? Boolean(diag.useGlobalScanner)
    : (simulation.useGlobalScanner !== undefined ? Boolean(simulation.useGlobalScanner) : liveScannerEnabled);

  const scanInterval = diag?.scanInterval || simulation.scanInterval || cfg.scan_interval || '5m';
  const stepInterval = diag?.stepInterval || scanInterval;
  const warnings = [];

  // 1. Scanner Gate Parity (Live vs Backtest)
  if (liveScannerEnabled !== btScannerEnabled) {
    warnings.push({
      id: 'scanner_gate_mismatch',
      severity: 'high',
      title: `Scanner Gate mismatch: Backtest ${btScannerEnabled ? 'ON' : 'OFF'} vs Live Config ${liveScannerEnabled ? 'ON' : 'OFF'}`,
      detail: btScannerEnabled
        ? 'Backtest applied the velocity scanner gate, but this strategy disables global_scanner_enabled in live mode.'
        : 'Backtest bypassed the velocity scanner gate (Direct), while live mode has global_scanner_enabled=true and will filter entries by scan_pct_threshold.',
    });
  }

  // 2. Dynamic Live Universe vs Small Static Backtest Sample
  if (liveScannerEnabled && symbols.length > 0 && symbols.length < 10) {
    warnings.push({
      id: 'static_sample_vs_dynamic_live',
      severity: 'info',
      title: `Dynamic live scanner tested on ${symbols.length} static pair${symbols.length === 1 ? '' : 's'}`,
      detail: 'Live Dynamic Scanner evaluates volatile movers across Binance Futures; a small fixed pair basket may under/overstate signal frequency and tail dispersion.',
    });
  }

  // 3. VWAP Reclaim / Band Pullback vs High Scanner Velocity Tension
  const enabledSignals = Array.isArray(cfg.enabled_signals) ? cfg.enabled_signals : [];
  const hasVwap = enabledSignals.some((s) => String(s || '').replace(/_\d+$/, '') === 'vwap_filter');
  const vwapMode = String(cfg.signal_params?.vwap_filter_mode || cfg.signal_params?.by_signal?.vwap_filter?.vwap_filter_mode || 'trend_side');
  const scanPct = Number(cfg.scan_pct_threshold ?? 2.0);
  if (hasVwap && btScannerEnabled && scanPct >= 1.5 && (vwapMode === 'reclaim' || vwapMode === 'band_pullback')) {
    warnings.push({
      id: 'vwap_velocity_tension',
      severity: 'medium',
      title: `VWAP ${vwapMode} paired with high scanner velocity (${scanPct}%)`,
      detail: 'High scan_pct_threshold requires strong recent displacement, which frequently conflicts with mean-reversion/VWAP-reclaim proximity filters in live scanning.',
    });
  }

  // 4. Skipped Symbols / Warmup Truncation
  const skipped = Array.isArray(diag?.skippedSymbols) ? diag.skippedSymbols : [];
  if (skipped.length > 0) {
    warnings.push({
      id: 'skipped_symbols_warmup',
      severity: skipped.length >= Math.max(1, Math.ceil((diag?.requestedSymbols?.length || symbols.length || 1) / 2)) ? 'high' : 'medium',
      title: `${skipped.length} requested pair${skipped.length === 1 ? '' : 's'} skipped during warmup/fetch`,
      detail: skipped.slice(0, 5).join('; ') + (skipped.length > 5 ? ` (+${skipped.length - 5} more)` : ''),
    });
  }

  // 5. Entry Funnel Bottleneck Analysis
  const funnel = diag?.entryFunnel && typeof diag.entryFunnel === 'object' ? diag.entryFunnel : null;
  let funnelSummary = null;
  let topBottlenecks = [];
  if (funnel && Number(funnel.barsEvaluated) > 0) {
    const gateLabels = [
      ['scannerBlocked', 'Scanner velocity gate'],
      ['signalBlocked', 'Entry signals'],
      ['cooldownBlocked', 'Anti-whipsaw cooldown'],
      ['maxOpenTradesBlocked', 'Max open trades cap'],
      ['totalRiskCeilingBlocked', 'Max total risk % cap'],
      ['totalSlGuardBlocked', 'Total SL guard USDT'],
      ['mtfSyncBlocked', 'MTF sync guard'],
      ['mtfCorrBlocked', 'MTF correlation guard'],
      ['signalScoreBlocked', 'Weighted signal score'],
      ['feeDragBlocked', 'Fee drag gate'],
      ['slBoundsBlocked', 'SL min/max bounds'],
      ['afterOpportunityBlocked', 'After-opportunity timing'],
      ['tradingWindowBlocked', 'Trading hours window'],
      ['frequencyCapBlocked', 'Frequency caps (24h/period)'],
      ['sizingBlocked', 'Position sizing'],
      ['equityDepletedBlocked', 'Depleted equity'],
    ];
    topBottlenecks = gateLabels
      .map(([key, label]) => ({
        gate: key,
        label,
        count: Number(funnel[key] || 0),
        pctOfBars: Number(((Number(funnel[key] || 0) / Math.max(1, Number(funnel.barsEvaluated))) * 100).toFixed(1)),
      }))
      .filter((x) => x.count > 0)
      .sort((a, b) => b.count - a.count);

    const topParts = topBottlenecks.slice(0, 4).map((b) => `${b.label}: ${b.count.toLocaleString()} (${b.pctOfBars}%)`);
    funnelSummary = `Evaluated ${Number(funnel.barsEvaluated).toLocaleString()} idle symbol-bars → ${Number(funnel.entriesOpened || 0)} entries opened` +
      (topParts.length > 0 ? ` · Top gates: ${topParts.join(', ')}` : '');

    if (Number(funnel.entriesOpened || 0) === 0 && topBottlenecks.length > 0) {
      const primary = topBottlenecks[0];
      warnings.push({
        id: 'zero_entries_bottleneck',
        severity: 'high',
        title: `0 entries opened — primary gate: ${primary.label}`,
        detail: `${primary.label} rejected ${primary.count.toLocaleString()} checks (${primary.pctOfBars}% of evaluated bars).`,
      });
    } else if (Number(funnel.feeDragBlocked || 0) >= Math.max(3, Number(funnel.entriesOpened || 0))) {
      warnings.push({
        id: 'heavy_fee_drag_rejections',
        severity: 'medium',
        title: `Fee drag gate blocked ${funnel.feeDragBlocked} candidate entries`,
        detail: 'SL distances are tight enough that round-trip taker fees (0.08%) exceed max_fee_drag_pct.',
      });
    }
  }

  return {
    scannerModeParity: {
      backtestUseGlobalScanner: btScannerEnabled,
      liveGlobalScannerEnabled: liveScannerEnabled,
      aligned: liveScannerEnabled === btScannerEnabled,
    },
    timeframes: {
      scanInterval,
      stepInterval,
      multiTfStepping: stepInterval !== scanInterval,
      requiredTimeframes: Array.isArray(diag?.requiredTimeframes) ? diag.requiredTimeframes : [scanInterval],
    },
    executionModel: {
      takerFeeRatePerSide: diag?.takerFeeRatePerSide ?? 0.0004,
      roundTripFeePct: Number((((diag?.takerFeeRatePerSide ?? 0.0004) * 2) * 100).toFixed(4)),
      slippageModeledPct: diag?.slippageModeledPct ?? 0,
      fundingModeled: Boolean(diag?.fundingModeled),
      intrabarOrdering: 'SL_checked_before_TP_on_same_bar',
      fillModel: diag?.liveParity ? 'bar_close_adverse_slippage_gap_aware_stop_and_confirmed_retracement' : 'candle_close_entries_and_signal_exits_exact_SL_TP',
      liveParity: Boolean(diag?.liveParity),
      fundingEvents: diag?.fundingEvents ?? 0,
      totalFundingPnl: diag?.totalFundingPnl ?? 0,
      replayLimitations: diag?.replayLimitations ?? [],
    },
    coverage: {
      requestedCount: Array.isArray(diag?.requestedSymbols) ? diag.requestedSymbols.length : symbols.length,
      loadedCount: Array.isArray(diag?.loadedSymbols) ? diag.loadedSymbols.length : symbols.length,
      skippedSymbols: skipped,
      timelineBars: diag?.timeline?.bars ?? null,
      startTs: diag?.timeline?.startTs ?? null,
      endTs: diag?.timeline?.endTs ?? null,
    },
    topBottlenecks,
    funnelSummary,
    warnings,
    hasHighSeverity: warnings.some((w) => w.severity === 'high'),
  };
}

const compactTradeForBundle = (t) => {
  const holdMs = Number(t.holding_duration_ms)
    || (t.exit_ts && t.entry_ts ? Math.max(0, Number(t.exit_ts) - Number(t.entry_ts)) : 0);
  const out = {
    sym: t.symbol,
    dir: t.direction,
    entryTs: t.entry_ts ?? null,
    exitTs: t.exit_ts ?? null,
    holdMin: holdMs > 0 ? Math.round(holdMs / 60000) : 0,
    entry: t.entry_price,
    exit: t.exit_price,
    initSl: t.initial_sl ?? null,
    ...(t.final_sl !== undefined ? { finalSl: t.final_sl } : {}),
    ...(t.tp_price !== undefined && t.tp_price !== null ? { tp: t.tp_price } : {}),
    qty: t.qty,
    pnl: Number(t.pnl) || 0,
    pnlPct: Number(t.pnl_pct) || 0,
    fee: Number(t.realized_fee) || 0,
    ...(Number.isFinite(Number(t.funding_pnl)) && t.funding_pnl != null ? { fundingPnl: Number(t.funding_pnl) } : {}),
    ...(t.is_knife !== undefined ? { isKnife: Boolean(t.is_knife) } : {}),
    rr: extractTradeR(t),
    ...(Number.isFinite(Number(t.peak_rr)) ? { peakRr: Number(t.peak_rr) } : {}),
    ...(Number.isFinite(Number(t.initial_risk_usdt)) ? { initRisk: Number(t.initial_risk_usdt) } : {}),
    reason: t.exit_reason || 'CLOSED',
  };
  if (t.risk_multiplier && t.risk_multiplier !== 1) out.riskMult = t.risk_multiplier;
  if (t.regime_state && t.regime_state !== 'neutral') out.regime = t.regime_state;
  return out;
};

const selectTradesForBundle = (trades, mode, runCount) => {
  if (!Array.isArray(trades) || trades.length === 0) {
    return { included: [], omittedCount: 0, selectionPolicy: 'all' };
  }
  if (mode === 'full') {
    return {
      included: trades.map(compactTradeForBundle),
      omittedCount: 0,
      selectionPolicy: 'all',
    };
  }
  const maxTrades = runCount <= 1 ? 35 : runCount <= 4 ? 14 : 8;
  if (trades.length <= maxTrades) {
    return {
      included: trades.map(compactTradeForBundle),
      omittedCount: 0,
      selectionPolicy: 'all',
    };
  }
  const pickedIdx = new Set();
  const byPnlDesc = trades.map((t, idx) => ({ idx, pnl: Number(t.pnl) || 0 })).sort((a, b) => b.pnl - a.pnl);
  const topCount = Math.max(2, Math.floor(maxTrades * 0.3));
  const worstCount = Math.max(2, Math.floor(maxTrades * 0.3));

  for (const item of byPnlDesc.slice(0, topCount)) pickedIdx.add(item.idx);
  for (const item of byPnlDesc.slice(-worstCount)) pickedIdx.add(item.idx);
  // Always include force-closed trades (critical for integrity debugging)
  for (let i = 0; i < trades.length && pickedIdx.size < maxTrades; i++) {
    if (String(trades[i].exit_reason || '').toUpperCase() === 'BACKTEST_END_FORCE_CLOSE') {
      pickedIdx.add(i);
    }
  }
  // Fill remaining slots with most recent trades
  for (let i = trades.length - 1; i >= 0 && pickedIdx.size < maxTrades; i--) {
    pickedIdx.add(i);
  }
  const sortedIdx = Array.from(pickedIdx).sort((a, b) => a - b);
  return {
    included: sortedIdx.map((i) => compactTradeForBundle(trades[i])),
    omittedCount: Math.max(0, trades.length - sortedIdx.length),
    selectionPolicy: 'outliers_force_closed_and_latest',
  };
};

const computeRunStreaksAndEfficiency = (trades) => {
  let curWin = 0;
  let curLoss = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;
  let winRSum = 0;
  let winRCount = 0;
  let lossRSum = 0;
  let lossRCount = 0;
  let peakRSum = 0;
  let realizedOnPeakSum = 0;
  let peakRCount = 0;
  let grossProfit = 0;
  const winPnls = [];

  for (const t of trades) {
    const pnl = Number(t.pnl) || 0;
    const r = extractTradeR(t);
    if (pnl > 0) {
      curWin++;
      curLoss = 0;
      if (curWin > maxWinStreak) maxWinStreak = curWin;
      grossProfit += pnl;
      winPnls.push(pnl);
      if (r !== null) { winRSum += r; winRCount++; }
    } else {
      curLoss++;
      curWin = 0;
      if (curLoss > maxLossStreak) maxLossStreak = curLoss;
      if (r !== null) { lossRSum += r; lossRCount++; }
    }
    if (Number.isFinite(Number(t.peak_rr))) {
      peakRSum += Number(t.peak_rr);
      if (r !== null) realizedOnPeakSum += r;
      peakRCount++;
    }
  }

  winPnls.sort((a, b) => b - a);
  const top1Pct = grossProfit > 0 && winPnls.length > 0 ? Number(((winPnls[0] / grossProfit) * 100).toFixed(1)) : 0;
  const top3Sum = winPnls.slice(0, 3).reduce((a, b) => a + b, 0);
  const top3Pct = grossProfit > 0 ? Number(((top3Sum / grossProfit) * 100).toFixed(1)) : 0;

  return {
    maxWinStreak,
    maxLossStreak,
    avgWinR: winRCount > 0 ? Number((winRSum / winRCount).toFixed(2)) : null,
    avgLossR: lossRCount > 0 ? Number((lossRSum / lossRCount).toFixed(2)) : null,
    avgPeakR: peakRCount > 0 ? Number((peakRSum / peakRCount).toFixed(2)) : null,
    avgGivebackR: peakRCount > 0 ? Number(((peakRSum - realizedOnPeakSum) / peakRCount).toFixed(2)) : null,
    top1WinGrossSharePct: top1Pct,
    top3WinsGrossSharePct: top3Pct,
  };
};

const computeCrossRunConfigDiffs = (runEntries) => {
  if (runEntries.length < 2) return [];
  const allKeys = new Set();
  for (const r of runEntries) {
    if (r.config && typeof r.config === 'object') {
      for (const k of Object.keys(r.config)) allKeys.add(k);
    }
  }
  const diffs = [];
  for (const key of Array.from(allKeys).sort()) {
    const serializedVals = runEntries.map((r) => JSON.stringify(r.config?.[key] ?? null));
    const unique = new Set(serializedVals);
    if (unique.size > 1) {
      const byRun = {};
      runEntries.forEach((r, idx) => {
        byRun[r.bundleKey] = r.config?.[key] ?? null;
      });
      diffs.push({ key, values: byRun });
    }
  }
  return diffs;
};

/**
 * Builds a structured JSON Backtest Review, Parity & Integrity Bundle for 1 or more selected runs.
 * - `mode: 'compact'` keeps trade samples concise for direct pasting in chat.
 * - `mode: 'full'` preserves every trade, full symbol coverage, and full diagnostics for `.json` export.
 */
export function buildBacktestReviewBundle(runs = [], { mode = 'compact' } = {}) {
  const validRuns = (Array.isArray(runs) ? runs : [runs]).filter((r) => r && r.result && typeof r.result === 'object');
  const runCount = validRuns.length;

  const builtRuns = validRuns.map((run, idx) => {
    const res = run.result;
    const cfg = (run.config && typeof run.config === 'object' ? run.config : res.config) || {};
    const days = Math.max(1, Number(run.days) || 14);
    const interval = run.scanInterval || cfg.scan_interval || '5m';
    const capital = Number(res.startingBalance || run.startingBalance) || 10000;
    const symbols = Array.isArray(run.symbols) && run.symbols.length > 0
      ? run.symbols
      : (Array.isArray(res.diagnostics?.loadedSymbols) ? res.diagnostics.loadedSymbols : []);
    const scannerOn = run.useGlobalScanner !== undefined
      ? Boolean(run.useGlobalScanner)
      : (res.diagnostics?.useGlobalScanner !== undefined ? Boolean(res.diagnostics.useGlobalScanner) : cfg.global_scanner_enabled !== false);

    const simulation = {
      days,
      scanInterval: interval,
      stepInterval: res.diagnostics?.stepInterval || interval,
      startingBalance: capital,
      useGlobalScanner: scannerOn,
      symbolCount: symbols.length,
      symbols,
    };

    const trades = Array.isArray(res.trades) ? res.trades : [];
    const totalTrades = Number(res.totalTrades ?? trades.length) || 0;
    const totalFees = Math.abs(Number(res.totalFees) || 0);
    const grossProfit = trades.reduce((acc, t) => acc + (Number(t.pnl) > 0 ? Number(t.pnl) : 0), 0);
    const feeDragPct = grossProfit > 0 ? Number(((totalFees / grossProfit) * 100).toFixed(1)) : null;

    let rSum = 0;
    let rCount = 0;
    const byDirection = {
      LONG: { count: 0, wins: 0, pnl: 0, rSum: 0, rCount: 0 },
      SHORT: { count: 0, wins: 0, pnl: 0, rSum: 0, rCount: 0 },
    };
    const exitMap = new Map();

    for (const t of trades) {
      const pnl = Number(t.pnl) || 0;
      const isWin = pnl > 0;
      const rVal = extractTradeR(t);
      if (rVal !== null) { rSum += rVal; rCount++; }

      const dir = String(t.direction || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
      const sb = byDirection[dir];
      sb.count++;
      if (isWin) sb.wins++;
      sb.pnl += pnl;
      if (rVal !== null) { sb.rSum += rVal; sb.rCount++; }

      const reason = String(t.exit_reason || 'CLOSED').trim() || 'CLOSED';
      if (!exitMap.has(reason)) exitMap.set(reason, { reason, count: 0, wins: 0, pnl: 0, rSum: 0, rCount: 0 });
      const eb = exitMap.get(reason);
      eb.count++;
      if (isWin) eb.wins++;
      eb.pnl += pnl;
      if (rVal !== null) { eb.rSum += rVal; eb.rCount++; }
    }

    const integrity = analyzeBacktestIntegrity(res, cfg);
    const parity = analyzeBacktestParity(res, cfg, simulation);
    const streaks = computeRunStreaksAndEfficiency(trades);
    const tradeSelection = selectTradesForBundle(trades, mode, runCount);
    const symPerf = Array.isArray(res.symbolPerformance) ? res.symbolPerformance : [];
    const sortedSymPerf = [...symPerf].sort((a, b) => (Number(b.totalPnl) || 0) - (Number(a.totalPnl) || 0));
    const bundledSymPerf = (mode === 'full' || sortedSymPerf.length <= 16)
      ? sortedSymPerf
      : [...sortedSymPerf.slice(0, 8), ...sortedSymPerf.slice(-6)];

    const shareConfig = buildCompactConfigForShare(cfg, simulation);
    const label = String(run.strategyLabel || cfg.strategy_label || `Run ${idx + 1}`);
    const bundleKey = runCount > 1 ? `R${idx + 1}: ${label}` : label;

    return {
      bundleKey,
      id: run.id || `run-${idx + 1}`,
      savedAt: run.savedAt ? new Date(run.savedAt).toISOString() : null,
      strategyLabel: label,
      sourceType: run.sourceType || 'active',
      simulation,
      kpis: {
        netPnl: Number(res.totalPnl) || 0,
        pnlPct: Number(res.pnlPct) || 0,
        closedOnlyPnl: integrity.closedOnlyPnl,
        closedOnlyTrades: integrity.closedOnlyTradesCount,
        forceClosedPnl: integrity.forceClosedPnl,
        forceClosedTrades: integrity.forceClosedTradesCount,
        totalTrades,
        wins: Number(res.wins) || 0,
        losses: Number(res.losses) || 0,
        winRate: Number(res.winRate) || 0,
        tradesPerDay: Number((totalTrades / days).toFixed(2)),
        profitFactor: Number(res.profitFactor) || 0,
        expectancy: Number(res.expectancy) || 0,
        avgR: rCount > 0 ? Number((rSum / rCount).toFixed(2)) : null,
        cumR: rCount > 0 ? Number(rSum.toFixed(2)) : null,
        avgWin: Number(res.avgWin) || 0,
        avgLoss: Number(res.avgLoss) || 0,
        maxDrawdown: Number(res.maxDrawdown) || 0,
        maxDrawdownPct: Number(res.maxDrawdownPct) || 0,
        sharpeRatio: Number(res.sharpeRatio) || 0,
        totalFees: Number(totalFees.toFixed(2)),
        feeDragOfGrossProfitPct: feeDragPct,
        avgHoldMin: integrity.avgHoldMs > 0 ? Math.round(integrity.avgHoldMs / 60000) : 0,
        maxHoldMin: integrity.maxHoldMs > 0 ? Math.round(integrity.maxHoldMs / 60000) : 0,
        estimatedFundingDragUsdt: integrity.estimatedFundingDragUsdt,
        executionTimeMs: Number(res.executionTimeMs) || 0,
      },
      parityAudit: {
        scannerModeParity: parity.scannerModeParity,
        timeframes: parity.timeframes,
        executionModel: parity.executionModel,
        coverage: parity.coverage,
        topBottlenecks: parity.topBottlenecks.slice(0, 6),
        parityWarnings: parity.warnings,
        integrityWarnings: integrity.warnings,
      },
      ...(res.diagnostics ? {
        engineDiagnostics: {
          entryFunnel: res.diagnostics.entryFunnel,
          exitEvents: res.diagnostics.exitEvents,
          ...(Array.isArray(res.diagnostics.recentRejections)
            ? (() => {
                const filtered = res.diagnostics.recentRejections.filter((r) => r?.gate !== 'scanner').slice(0, 20);
                return filtered.length > 0 ? { recentRejections: filtered } : {};
              })()
            : {}),
          ...(Array.isArray(res.diagnostics.recentSignalMisses) && res.diagnostics.recentSignalMisses.length > 0
            ? { recentSignalMisses: res.diagnostics.recentSignalMisses.slice(0, 5) }
            : {}),
          ...(mode === 'full' ? { symbolCoverage: res.diagnostics.symbolCoverage } : {}),
        },
      } : {}),
      breakdowns: {
        byDirection: Object.fromEntries(
          ['LONG', 'SHORT'].map((side) => {
            const s = byDirection[side];
            return [side, {
              count: s.count,
              wins: s.wins,
              winRate: s.count > 0 ? Number(((s.wins / s.count) * 100).toFixed(1)) : 0,
              pnl: Number(s.pnl.toFixed(2)),
              avgR: s.rCount > 0 ? Number((s.rSum / s.rCount).toFixed(2)) : null,
            }];
          }),
        ),
        byExitReason: Array.from(exitMap.values())
          .sort((a, b) => b.count - a.count)
          .map((e) => ({
            reason: e.reason,
            count: e.count,
            sharePct: Number(((e.count / Math.max(1, trades.length)) * 100).toFixed(1)),
            winRate: Number(((e.wins / Math.max(1, e.count)) * 100).toFixed(1)),
            pnl: Number(e.pnl.toFixed(2)),
            avgR: e.rCount > 0 ? Number((e.rSum / e.rCount).toFixed(2)) : null,
          })),
        bySymbol: bundledSymPerf,
        streaksAndEfficiency: streaks,
      },
      tradesMeta: {
        totalCount: trades.length,
        includedCount: tradeSelection.included.length,
        omittedCount: tradeSelection.omittedCount,
        selectionPolicy: tradeSelection.selectionPolicy,
      },
      trades: tradeSelection.included,
      config: shareConfig,
    };
  });

  const crossRunComparison = builtRuns.length >= 2
    ? {
        leaderboard: builtRuns.map((r) => ({
          run: r.bundleKey,
          setup: `${r.simulation.days}d · ${r.simulation.scanInterval} · ${r.simulation.symbolCount}p · ${r.simulation.useGlobalScanner ? 'Scanner ON' : 'Direct'}`,
          netPnl: r.kpis.netPnl,
          closedOnlyPnl: r.kpis.closedOnlyPnl,
          winRate: r.kpis.winRate,
          profitFactor: r.kpis.profitFactor,
          avgR: r.kpis.avgR,
          maxDrawdownPct: r.kpis.maxDrawdownPct,
          totalTrades: r.kpis.totalTrades,
          parityFlags: r.parityAudit.parityWarnings.length,
          integrityFlags: r.parityAudit.integrityWarnings.length,
        })),
        configDiffs: computeCrossRunConfigDiffs(builtRuns),
      }
    : null;

  return {
    schema: 'momentum_backtest_review_bundle_v1',
    exportedAt: new Date().toISOString(),
    bundleMode: mode,
    runCount: builtRuns.length,
    ...(crossRunComparison ? { crossRunComparison } : {}),
    runs: builtRuns,
  };
}

/**
 * Builds a paste-ready Markdown + JSON review bundle for 1 or more selected backtest runs.
 */
export function buildBacktestPasteBundle(runs = [], { mode = 'compact' } = {}) {
  const bundle = buildBacktestReviewBundle(runs, { mode });
  if (bundle.runCount === 0) return '';

  const lines = [
    bundle.runCount === 1
      ? `# Backtest Review & Parity Bundle — ${bundle.runs[0].strategyLabel}`
      : `# Backtest Review & Parity Bundle (${bundle.runCount} Selected Runs)`,
    `- **Schema**: \`${bundle.schema}\` · **Mode**: ${bundle.bundleMode} · **Exported**: ${bundle.exportedAt}`,
  ];

  if (bundle.crossRunComparison) {
    lines.push(
      '',
      '## Selected Runs Comparison',
      '| Run | Setup | Net P&L | Closed-Only | WR | PF | Avg R | Max DD | Trades | Flags |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const row of bundle.crossRunComparison.leaderboard) {
      const avgRText = row.avgR !== null ? `${row.avgR >= 0 ? '+' : ''}${row.avgR}R` : '—';
      lines.push(
        `| ${row.run} | ${row.setup} | ${fmtSignedUsd(row.netPnl)} | ${fmtSignedUsd(row.closedOnlyPnl)} | ${row.winRate}% | ${row.profitFactor} | ${avgRText} | ${row.maxDrawdownPct}% | ${row.totalTrades} | ${row.parityFlags}P/${row.integrityFlags}I |`,
      );
    }
    if (bundle.crossRunComparison.configDiffs.length > 0) {
      lines.push('', '## Config Differences Across Selected Runs');
      for (const diff of bundle.crossRunComparison.configDiffs.slice(0, 25)) {
        const parts = Object.entries(diff.values).map(([k, v]) => `${k}=\`${JSON.stringify(v)}\``);
        lines.push(`- **${diff.key}**: ${parts.join(' | ')}`);
      }
      if (bundle.crossRunComparison.configDiffs.length > 25) {
        lines.push(`- _+${bundle.crossRunComparison.configDiffs.length - 25} more differing keys in JSON bundle below_`);
      }
    }
  }

  lines.push('', '## Parity, Integrity & Funnel Highlights');
  for (const r of bundle.runs) {
    const allFlags = [...r.parityAudit.parityWarnings, ...r.parityAudit.integrityWarnings];
    const flagSummary = allFlags.length > 0
      ? allFlags.map((w) => `[${String(w.severity || 'info').toUpperCase()}] ${w.title}`).join('; ')
      : 'No parity or integrity warnings detected';
    const topGate = r.parityAudit.topBottlenecks[0]
      ? ` · Top gate: ${r.parityAudit.topBottlenecks[0].label} (${r.parityAudit.topBottlenecks[0].count.toLocaleString()})`
      : '';
    lines.push(
      `- **${r.bundleKey}** (${r.simulation.days}d · ${r.simulation.scanInterval}→step ${r.simulation.stepInterval} · ${r.kpis.totalTrades}T · ${fmtSignedUsd(r.kpis.netPnl)}): ${flagSummary}${topGate}`,
    );
  }

  lines.push('', '## Machine-Readable Bundle (JSON)', '```json', JSON.stringify(bundle, null, 2), '```');
  return lines.join('\n');
}

/**
 * Builds a complete `.json` file payload (mode='full', all trades & diagnostics) + safe filename.
 */
export function buildBacktestJsonBundle(runs = []) {
  const bundle = buildBacktestReviewBundle(runs, { mode: 'full' });
  const datePart = new Date().toISOString().slice(0, 10);
  const slugBase = bundle.runCount === 1
    ? String(bundle.runs[0]?.strategyLabel || 'backtest').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36)
    : `${bundle.runCount}-runs`;
  const filename = `backtest-review-bundle-${slugBase || 'export'}-${datePart}.json`;
  return {
    filename,
    bundle,
    jsonText: JSON.stringify(bundle, null, 2),
  };
}

/**
 * Triggers a client-side file download safely without popups.
 */
export function downloadTextFile(filename, content, mimeType = 'application/json;charset=utf-8') {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  try {
    const blob = new Blob([String(content ?? '')], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'export.json';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch { /* noop */ }
    }, 1000);
    return true;
  } catch {
    return false;
  }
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
  if (comparison.ruleMatch && Number.isFinite(comparison.ruleMatch.score)) {
    const rm = comparison.ruleMatch;
    lines.push(`- **Rule Match**: ${rm.score}% (${rm.diffCount === 0 ? 'identical rules' : `${rm.diffCount} rule diff${rm.diffCount === 1 ? '' : 's'}: ${rm.diffSummary}`})`);
  }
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
