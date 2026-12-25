import { analyzeBacktestIntegrity } from './backtestDiagnostics.js';
import { analyzeBacktestParity } from './backtestAnalysisExport.js';

const TIMEFRAME_ORDER = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'];

export const HISTORY_OUTCOME_FILTERS = ['all', 'profitable', 'loss', 'selected'];
export const HISTORY_SCANNER_FILTERS = ['all', 'scanner', 'direct'];
export const HISTORY_DURATION_FILTERS = ['all', 'short', 'medium', 'long'];
export const HISTORY_INTEGRITY_FILTERS = ['all', 'clean', 'flagged'];
export const HISTORY_SORT_OPTIONS = [
  'newest',
  'rule_match',
  'pnl_desc',
  'pnl_asc',
  'pf_desc',
  'wr_desc',
  'dd_asc',
  'trades_desc',
  'name_asc',
];

export const HISTORY_SORT_LABELS = {
  newest: 'Newest',
  rule_match: 'Rule Match',
  pnl_desc: 'Best P&L',
  pnl_asc: 'Worst P&L',
  pf_desc: 'Highest PF',
  wr_desc: 'Highest WR',
  dd_asc: 'Lowest DD',
  trades_desc: 'Most Trades',
  name_asc: 'Name A–Z',
};

export const HISTORY_DURATION_LABELS = {
  all: 'All',
  short: '≤ 7d',
  medium: '8–30d',
  long: '31d+',
};

const resolveDurationBucket = (days) => {
  const n = Number(days) || 0;
  if (n <= 7) return 'short';
  if (n <= 30) return 'medium';
  return 'long';
};

const resolveScannerMode = (run) => {
  if (typeof run?.useGlobalScanner === 'boolean') {
    return run.useGlobalScanner ? 'scanner' : 'direct';
  }
  if (typeof run?.result?.diagnostics?.useGlobalScanner === 'boolean') {
    return run.result.diagnostics.useGlobalScanner ? 'scanner' : 'direct';
  }
  if (run?.config && typeof run.config === 'object') {
    return run.config.global_scanner_enabled !== false ? 'scanner' : 'direct';
  }
  return 'scanner';
};

/**
 * Pre-indexes saved backtest runs once per history array change so filtering, sorting,
 * search, and checkbox toggles run in O(N) with zero repeated integrity/parity scans.
 */
export function indexSavedBacktestRuns(runs = []) {
  if (!Array.isArray(runs) || runs.length === 0) return [];

  return runs.filter(Boolean).map((run) => {
    const res = run.result || {};
    const cfg = (run.config && typeof run.config === 'object' ? run.config : res.config) || {};
    const pnl = Number(run.summary?.totalPnl ?? res.totalPnl ?? 0) || 0;
    const pnlPct = Number(run.summary?.pnlPct ?? res.pnlPct ?? 0) || 0;
    const winRate = Number(run.summary?.winRate ?? res.winRate ?? 0) || 0;
    const profitFactor = Number(run.summary?.profitFactor ?? res.profitFactor ?? 0) || 0;
    const maxDrawdownPct = Number(run.summary?.maxDrawdownPct ?? res.maxDrawdownPct ?? 0) || 0;
    const totalTrades = Number(run.summary?.totalTrades ?? res.totalTrades ?? 0) || 0;
    const days = Math.max(1, Number(run.days) || 14);
    const timeframe = String(run.scanInterval || cfg.scan_interval || '5m');
    const scannerMode = resolveScannerMode(run);
    const durationBucket = resolveDurationBucket(days);
    const outcome = pnl > 0 ? 'profitable' : pnl < 0 ? 'loss' : 'flat';

    const integrity = analyzeBacktestIntegrity(res, cfg);
    const parity = analyzeBacktestParity(res, cfg, {
      days,
      scanInterval: timeframe,
      useGlobalScanner: scannerMode === 'scanner',
      symbols: Array.isArray(run.symbols) ? run.symbols : [],
    });

    const highWarnCount =
      integrity.warnings.filter((w) => w.severity === 'high').length +
      parity.warnings.filter((w) => w.severity === 'high').length;
    const warnCount =
      integrity.warnings.filter((w) => w.severity === 'high' || w.severity === 'medium').length +
      parity.warnings.filter((w) => w.severity === 'high' || w.severity === 'medium').length;
    const isFlagged = warnCount > 0;

    const strategyLabel = String(run.strategyLabel || cfg.strategy_label || 'Strategy');
    const symbols = Array.isArray(run.symbols) ? run.symbols : [];

    const searchHaystack = [
      strategyLabel,
      timeframe,
      `${days}d`,
      scannerMode === 'scanner' ? 'scanner dynamic velocity' : 'direct static',
      run.sourceType || '',
      isFlagged ? 'flagged warning parity integrity' : 'clean',
      ...symbols,
    ].join(' ').toLowerCase();

    return {
      id: run.id,
      run,
      strategyLabel,
      pnl,
      pnlPct,
      winRate,
      profitFactor,
      maxDrawdownPct,
      totalTrades,
      days,
      savedAt: Number(run.savedAt) || 0,
      timeframe,
      scannerMode,
      durationBucket,
      outcome,
      isFlagged,
      highWarnCount,
      warnCount,
      searchHaystack,
    };
  });
}

/**
 * Extracts dynamic filter options and tab counts from indexed runs.
 */
export function getSavedRunFilterOptions(indexedRuns = [], selectedIdSet = null) {
  const tfSet = new Set();
  const durationSet = new Set();
  const counts = {
    all: indexedRuns.length,
    profitable: 0,
    loss: 0,
    selected: 0,
    clean: 0,
    flagged: 0,
    scanner: 0,
    direct: 0,
  };

  for (const item of indexedRuns) {
    tfSet.add(item.timeframe);
    durationSet.add(item.durationBucket);
    if (item.outcome === 'profitable') counts.profitable++;
    else if (item.outcome === 'loss') counts.loss++;
    if (selectedIdSet && selectedIdSet.has(item.id)) counts.selected++;
    if (item.isFlagged) counts.flagged++;
    else counts.clean++;
    if (item.scannerMode === 'direct') counts.direct++;
    else counts.scanner++;
  }

  const timeframes = Array.from(tfSet).sort((a, b) => {
    const ia = TIMEFRAME_ORDER.indexOf(a);
    const ib = TIMEFRAME_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  const durationBuckets = ['short', 'medium', 'long'].filter((b) => durationSet.has(b));

  return {
    timeframes,
    durationBuckets,
    counts,
  };
}

export function countActiveHistorySecondaryFilters({
  timeframeFilter = 'all',
  scannerFilter = 'all',
  durationFilter = 'all',
  integrityFilter = 'all',
  sortBy = 'newest',
} = {}) {
  let count = 0;
  if (timeframeFilter && timeframeFilter !== 'all') count++;
  if (scannerFilter && scannerFilter !== 'all') count++;
  if (durationFilter && durationFilter !== 'all') count++;
  if (integrityFilter && integrityFilter !== 'all') count++;
  if (sortBy && sortBy !== 'newest') count++;
  return count;
}

/**
 * Filters and sorts pre-indexed saved backtest runs in a single pass + sort.
 */
export function filterAndSortSavedBacktests(
  indexedRuns = [],
  {
    outcomeFilter = 'all',
    timeframeFilter = 'all',
    scannerFilter = 'all',
    durationFilter = 'all',
    integrityFilter = 'all',
    sortBy = 'newest',
    searchQuery = '',
    selectedIdSet = null,
    similarityById = null,
  } = {},
) {
  const q = String(searchQuery || '').trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

  const matched = [];
  for (const item of indexedRuns) {
    if (outcomeFilter === 'profitable' && item.outcome !== 'profitable') continue;
    if (outcomeFilter === 'loss' && item.outcome !== 'loss') continue;
    if (outcomeFilter === 'selected' && !(selectedIdSet && selectedIdSet.has(item.id))) continue;

    if (timeframeFilter !== 'all' && item.timeframe !== timeframeFilter) continue;
    if (scannerFilter !== 'all' && item.scannerMode !== scannerFilter) continue;
    if (durationFilter !== 'all' && item.durationBucket !== durationFilter) continue;
    if (integrityFilter === 'clean' && item.isFlagged) continue;
    if (integrityFilter === 'flagged' && !item.isFlagged) continue;

    if (tokens.length > 0) {
      let allMatch = true;
      for (const tok of tokens) {
        if (!item.searchHaystack.includes(tok)) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;
    }

    matched.push(item);
  }

  switch (sortBy) {
    case 'rule_match':
      matched.sort((a, b) => {
        const sa = similarityById?.get(a.id);
        const sb = similarityById?.get(b.id);
        const scoreA = sa ? sa.score : -1;
        const scoreB = sb ? sb.score : -1;
        if (scoreB !== scoreA) return scoreB - scoreA;
        const diffA = sa ? sa.diffCount : Number.POSITIVE_INFINITY;
        const diffB = sb ? sb.diffCount : Number.POSITIVE_INFINITY;
        if (diffA !== diffB) return diffA - diffB;
        return b.savedAt - a.savedAt;
      });
      break;
    case 'pnl_desc':
      matched.sort((a, b) => b.pnl - a.pnl || b.savedAt - a.savedAt);
      break;
    case 'pnl_asc':
      matched.sort((a, b) => a.pnl - b.pnl || b.savedAt - a.savedAt);
      break;
    case 'pf_desc':
      matched.sort((a, b) => b.profitFactor - a.profitFactor || b.pnl - a.pnl);
      break;
    case 'wr_desc':
      matched.sort((a, b) => b.winRate - a.winRate || b.totalTrades - a.totalTrades);
      break;
    case 'dd_asc':
      matched.sort((a, b) => a.maxDrawdownPct - b.maxDrawdownPct || b.pnl - a.pnl);
      break;
    case 'trades_desc':
      matched.sort((a, b) => b.totalTrades - a.totalTrades || b.pnl - a.pnl);
      break;
    case 'name_asc':
      matched.sort((a, b) => a.strategyLabel.localeCompare(b.strategyLabel) || b.savedAt - a.savedAt);
      break;
    case 'newest':
    default:
      matched.sort((a, b) => b.savedAt - a.savedAt);
      break;
  }

  return matched;
}
