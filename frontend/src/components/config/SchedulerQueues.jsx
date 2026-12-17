import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { X, Plus, Search, RefreshCw, Activity, TrendingUp, ChevronDown } from 'lucide-react'
import { cn, Btn, Tooltip } from '../ui/primitives'
import { sessionAPI } from '../../api/client'
import { useTradingStore } from '../../store/trading'
import { SymbolCatalogPicker } from '../SymbolCatalogPicker'
import {
  extractHtfEmaCross,
  compareByHtfEmaCross,
  rankHtfRotationCandidates,
  formatHtfCrossCompact,
} from '../../utils/htfEmaCross.js'
import { EMPTY_ARRAY, EMPTY_OBJECT } from './configConstants'
import { CollapsibleHelpTitle } from './ConfigPrimitives'

export const SchedulerHtfQueue = React.memo(({
  symbols = [],
  locked = false,
  preferFresh = true,
  freshnessFilter = 'non_stale',
  directionFilter = 'all',
  minHtfScore = 55,
  minScore = 75,
  htfCatalogEnabled = false,
  onSetFreshness,
  onSetDirection,
  onSetMinScore,
  onPinSymbol,
}) => {
  const availableSymbols = useTradingStore(state => state.availableSymbols || EMPTY_ARRAY);
  const scannerResults = useTradingStore(state => state.scannerResults || EMPTY_ARRAY);
  const variantScannerResults = useTradingStore(state => state.variantScannerResults || EMPTY_OBJECT);
  const activeTrades = useTradingStore(state => state.activeTrades || EMPTY_ARRAY);
  const fetchAvailableSymbols = useTradingStore(state => state.fetchAvailableSymbols);

  useEffect(() => {
    if (typeof fetchAvailableSymbols === 'function') {
      fetchAvailableSymbols(false, { includeHtfCross: true });
    }
  }, [fetchAvailableSymbols, htfCatalogEnabled]);

  const rankedCandidates = useMemo(() => {
    const map = new Map();
    for (const s of availableSymbols) {
      if (s?.symbol) map.set(s.symbol, s);
    }
    for (const r of scannerResults) {
      if (r?.symbol) {
        const prev = map.get(r.symbol) || {};
        map.set(r.symbol, {
          ...prev,
          ...r,
          pct: r.pct ?? r.momentum ?? prev.pct,
          htf_ema_cross: extractHtfEmaCross(r) || extractHtfEmaCross(prev) || prev.htf_ema_cross,
        });
      }
    }
    Object.values(variantScannerResults || {}).forEach((arr) => {
      if (Array.isArray(arr)) {
        for (const r of arr) {
          if (r?.symbol) {
            const prev = map.get(r.symbol) || {};
            map.set(r.symbol, {
              ...prev,
              ...r,
              pct: r.pct ?? r.momentum ?? prev.pct,
              htf_ema_cross: extractHtfEmaCross(r) || extractHtfEmaCross(prev) || prev.htf_ema_cross,
            });
          }
        }
      }
    });

    const activeTradeSyms = new Set(activeTrades.map((t) => t.symbol).filter(Boolean));
    return rankHtfRotationCandidates(Array.from(map.values()), {
      rotateMode: 'htf_ema_cross',
      preferFresh,
      freshnessFilter,
      directionFilter,
      minHtfScore,
      currentSymbols: new Set(Array.isArray(symbols) ? symbols : []),
      activeSymbols: activeTradeSyms,
      minScore,
      limit: 5,
    });
  }, [availableSymbols, scannerResults, variantScannerResults, activeTrades, symbols, preferFresh, freshnessFilter, directionFilter, minHtfScore, minScore]);

  return (
    <div className="rounded-lg border border-border/60 bg-background/40 p-2.5 sm:p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-[11px] font-semibold text-text">Scheduler EMA Cross Filters</span>
        <span className="text-[10px] font-mono text-muted tabular-nums">
          Top {rankedCandidates.length} eligible
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5" role="group" aria-label="Scheduler freshness filter type">
        {[
          { id: 'non_stale', label: 'Non-Stale' },
          { id: 'fresh_only', label: 'Fresh Only' },
          { id: 'fresh_or_near', label: 'Fresh + Near' },
          { id: 'all', label: 'Any State' },
        ].map((opt) => (
          <button
            key={opt.id}
            type="button"
            disabled={locked}
            aria-pressed={freshnessFilter === opt.id}
            onClick={() => onSetFreshness(opt.id)}
            className={cn(
              'min-h-[38px] sm:min-h-[28px] px-2 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 flex items-center justify-center',
              freshnessFilter === opt.id
                ? 'bg-accent/15 border-accent/40 text-accent font-semibold'
                : 'bg-surface/40 border-border/50 text-muted hover:text-text'
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        <div className="grid grid-cols-3 gap-1" role="group" aria-label="Scheduler direction filter">
          {[
            { id: 'all', label: 'Any Side' },
            { id: 'LONG', label: 'Long' },
            { id: 'SHORT', label: 'Short' },
          ].map((d) => (
            <button
              key={d.id}
              type="button"
              disabled={locked}
              aria-pressed={directionFilter === d.id}
              onClick={() => onSetDirection(d.id)}
              className={cn(
                'min-h-[38px] sm:min-h-[26px] px-2 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 flex items-center justify-center',
                directionFilter === d.id
                  ? d.id === 'SHORT'
                    ? 'bg-red/15 border-red/40 text-red font-semibold'
                    : d.id === 'LONG'
                    ? 'bg-green/15 border-green/40 text-green font-semibold'
                    : 'bg-surface border-border text-text font-semibold'
                  : 'bg-surface/40 border-border/50 text-muted hover:text-text'
              )}
            >
              {d.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-4 gap-1" role="group" aria-label="Scheduler minimum HTF score">
          {[
            { id: 0, label: 'Min: Any' },
            { id: 55, label: '55+' },
            { id: 70, label: '70+' },
            { id: 80, label: '80+' },
          ].map((m) => (
            <button
              key={m.id}
              type="button"
              disabled={locked}
              aria-pressed={Number(minHtfScore) === m.id}
              onClick={() => onSetMinScore(m.id)}
              className={cn(
                'min-h-[38px] sm:min-h-[26px] px-2 py-1 rounded-md border text-[11px] font-mono tabular-nums transition-colors cursor-pointer disabled:opacity-45 flex items-center justify-center',
                Number(minHtfScore) === m.id
                  ? 'bg-accent/15 border-accent/40 text-accent font-semibold'
                  : 'bg-surface/40 border-border/50 text-muted hover:text-text'
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {rankedCandidates.length > 0 ? (
        <div className="pt-1 space-y-1.5">
          <div className="text-[10px] font-semibold text-muted uppercase tracking-wider">
            Next Ranked Rotation Candidates
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {rankedCandidates.map((cand, idx) => {
              const htf = formatHtfCrossCompact(cand.htf_ema_cross || cand.htf_ema_cross_perf);
              const isPos = Number(cand.pct || 0) >= 0;
              const scoreVal = htf ? htf.score : Math.round(Number(cand.score || 0));
              const scoreTone = scoreVal >= 70 ? 'text-green' : scoreVal >= 55 ? 'text-accent' : 'text-amber';
              return (
                <div
                  key={cand.symbol}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-border/50 bg-surface/50 min-w-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10.5px] font-mono font-bold text-accent tabular-nums">#{idx + 1}</span>
                      <span className="text-xs font-mono font-semibold text-text truncate">{cand.symbol.replace(/USDT$/, '')}</span>
                      <span className={cn('text-[11px] font-mono font-bold tabular-nums', scoreTone)}>
                        {scoreVal}/100
                      </span>
                    </div>
                    <div className="text-[10.5px] font-mono text-muted truncate mt-0.5">
                      {htf ? htf.label : `Score ${scoreVal}`}
                      {cand.price > 0 ? ` · ${isPos ? '+' : ''}${Number(cand.pct || 0).toFixed(1)}%` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onPinSymbol(cand.symbol)}
                    className="min-h-[34px] sm:min-h-[26px] px-2.5 py-1 rounded-md border border-accent/35 bg-accent/12 text-accent text-[11px] font-medium hover:bg-accent/20 cursor-pointer shrink-0 disabled:opacity-45"
                  >
                    + Pin
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-muted pt-0.5">
          No external symbols currently match the selected Scheduler filters.
        </p>
      )}
    </div>
  );
});
SchedulerHtfQueue.displayName = 'SchedulerHtfQueue';

export const SchedulerMacdQueue = React.memo(({
  symbols = [],
  locked = false,
  interval = 'default',
  scanInterval = '15m',
  mode = 'all',
  minScore = 55,
  pivotWindow = 3,
  entrySide = 'both',
  followDirection = true,
  rankingEnabled = false,
  onSetInterval,
  onSetMode,
  onSetMinScore,
  onSetFollowDirection,
  onSetRankingEnabled,
  onPinSymbol,
}) => {
  const activeTrades = useTradingStore((state) => state.activeTrades || EMPTY_ARRAY);
  const [ranks, setRanks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [scannedCount, setScannedCount] = useState(0);

  const effectiveInterval = (!interval || interval === 'default') ? (scanInterval || '15m') : interval;
  const directionParam = entrySide === 'long' ? 'LONG' : entrySide === 'short' ? 'SHORT' : 'all';

  const loadRanks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await sessionAPI.getMacdRanks({
        interval: effectiveInterval,
        mode: mode || 'all',
        direction: directionParam,
        minScore: Number(minScore ?? 55),
        pivotWindow: Number(pivotWindow ?? 3),
        limit: 16,
      });
      setRanks(Array.isArray(res?.data?.ranks) ? res.data.ranks : []);
      setScannedCount(Number(res?.data?.scannedCount || 0));
    } catch {
      setRanks([]);
    } finally {
      setLoading(false);
    }
  }, [effectiveInterval, mode, directionParam, minScore, pivotWindow]);

  useEffect(() => {
    loadRanks();
  }, [loadRanks]);

  const currentSet = useMemo(() => new Set(Array.isArray(symbols) ? symbols : []), [symbols]);
  const activeSet = useMemo(() => new Set(activeTrades.map((t) => t.symbol)), [activeTrades]);

  const eligible = useMemo(
    () => ranks.filter((r) => r?.symbol && !currentSet.has(r.symbol) && !activeSet.has(r.symbol)).slice(0, 6),
    [ranks, currentSet, activeSet],
  );

  return (
    <div className="rounded-xl border border-border/60 bg-background/40 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="text-xs font-semibold text-text">Scheduler MACD Div/Conv Queue</span>
          <span className="text-[10.5px] text-muted block">
            Ranks buffered symbols on {effectiveInterval} (0 API weight) &amp; promotes the #1 pattern match.
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10.5px] font-mono text-muted tabular-nums">
            {loading ? 'Scanning…' : `${eligible.length} ready / ${scannedCount} scanned`}
          </span>
          <button
            type="button"
            onClick={loadRanks}
            disabled={loading}
            className="min-h-[28px] px-2 py-0.5 rounded-md border border-border/60 bg-surface/60 text-[10.5px] text-muted hover:text-text cursor-pointer disabled:opacity-45"
          >
            Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5" role="group" aria-label="Scheduler MACD pattern mode">
        {[
          { id: 'all', label: 'All Patterns' },
          { id: 'regular', label: 'Regular Div' },
          { id: 'hidden', label: 'Hidden Div' },
          { id: 'convergence', label: 'Convergence' },
        ].map((opt) => (
          <button
            key={opt.id}
            type="button"
            disabled={locked}
            aria-pressed={mode === opt.id}
            onClick={() => onSetMode(opt.id)}
            className={cn(
              'min-h-[36px] sm:min-h-[28px] px-2 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 flex items-center justify-center',
              mode === opt.id
                ? 'bg-accent/15 border-accent/40 text-accent font-semibold'
                : 'bg-surface/40 border-border/50 text-muted hover:text-text',
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        <div className="grid grid-cols-5 gap-1" role="group" aria-label="Scheduler MACD timeframe">
          {[
            { id: 'default', label: `Scan (${scanInterval || '15m'})` },
            { id: '5m', label: '5m' },
            { id: '15m', label: '15m' },
            { id: '1h', label: '1h' },
            { id: '4h', label: '4h' },
          ].map((tf) => (
            <button
              key={tf.id}
              type="button"
              disabled={locked}
              aria-pressed={(interval || 'default') === tf.id}
              onClick={() => onSetInterval(tf.id)}
              className={cn(
                'min-h-[34px] sm:min-h-[26px] px-1.5 py-1 rounded-md border text-[10.5px] font-mono transition-colors cursor-pointer disabled:opacity-45 flex items-center justify-center truncate',
                (interval || 'default') === tf.id
                  ? 'bg-accent/15 border-accent/40 text-accent font-semibold'
                  : 'bg-surface/40 border-border/50 text-muted hover:text-text',
              )}
            >
              {tf.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-4 gap-1" role="group" aria-label="Scheduler minimum MACD score">
          {[
            { id: 45, label: '45+' },
            { id: 55, label: '55+' },
            { id: 70, label: '70+' },
            { id: 80, label: '80+' },
          ].map((m) => (
            <button
              key={m.id}
              type="button"
              disabled={locked}
              aria-pressed={Number(minScore) === m.id}
              onClick={() => onSetMinScore(m.id)}
              className={cn(
                'min-h-[34px] sm:min-h-[26px] px-2 py-1 rounded-md border text-[11px] font-mono tabular-nums transition-colors cursor-pointer disabled:opacity-45 flex items-center justify-center',
                Number(minScore) === m.id
                  ? 'bg-accent/15 border-accent/40 text-accent font-semibold'
                  : 'bg-surface/40 border-border/50 text-muted hover:text-text',
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
        <label className="inline-flex items-center gap-2 cursor-pointer text-text/90">
          <input
            type="checkbox"
            checked={followDirection !== false}
            onChange={(e) => {
              onSetFollowDirection(e.target.checked);
              if (e.target.checked && !rankingEnabled && onSetRankingEnabled) {
                onSetRankingEnabled(true);
              }
            }}
            className="rounded border-border bg-surface text-accent focus:ring-accent"
          />
          <span>Follow ranked pattern entry direction (Bullish → LONG, Bearish → SHORT)</span>
        </label>
      </div>

      {eligible.length > 0 ? (
        <div className="pt-1 space-y-1.5">
          <div className="text-[10px] font-semibold text-muted uppercase tracking-wider">
            Next Ranked MACD Div/Conv Candidates
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {eligible.map((cand, idx) => {
              const isLong = cand.direction === 'LONG';
              const scoreVal = Math.round(Number(cand.score || 0));
              const scoreTone = scoreVal >= 75 ? 'text-green' : scoreVal >= 60 ? 'text-accent' : 'text-amber';

              return (
                <div
                  key={cand.symbol}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-border/50 bg-surface/50 min-w-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10.5px] font-mono font-bold text-accent tabular-nums">#{idx + 1}</span>
                      <span className="text-xs font-mono font-semibold text-text truncate">{cand.symbol.replace(/USDT$/, '')}</span>
                      <span className={cn(
                        'px-1.5 py-0.5 rounded text-[9.5px] font-mono font-bold',
                        isLong ? 'bg-green/15 text-green' : 'bg-red/15 text-red',
                      )}>
                        {cand.direction}
                      </span>
                      <span className={cn('text-[11px] font-mono font-bold tabular-nums', scoreTone)}>
                        {scoreVal}/100
                      </span>
                    </div>
                    <div className="text-[10.5px] font-mono text-muted truncate mt-0.5">
                      {cand.shortLabel || cand.label} · {cand.barsAgo}b ago · {effectiveInterval}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onPinSymbol(cand.symbol)}
                    className="min-h-[34px] sm:min-h-[26px] px-2.5 py-1 rounded-md border border-accent/35 bg-accent/12 text-accent text-[11px] font-medium hover:bg-accent/20 cursor-pointer shrink-0 disabled:opacity-45"
                  >
                    + Pin
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-muted pt-0.5">
          {loading ? 'Scanning buffered candles for MACD Div/Conv patterns…' : `No external buffered pairs currently match MACD Div/Conv on ${effectiveInterval} (score ≥ ${minScore}).`}
        </p>
      )}
    </div>
  );
});
SchedulerMacdQueue.displayName = 'SchedulerMacdQueue';

export const WatchlistDropdownInput = React.memo(({
  value = [],
  onChange,
  currentStrategyLabel = null,
  strategiesOverride = null,
  maxLimit = 0,
  rotateMode = 'score',
  htfCatalogEnabled = false,
}) => {
  const scannerResults = useTradingStore(state => state.scannerResults || EMPTY_ARRAY);
  const availableSymbols = useTradingStore(state => state.availableSymbols || EMPTY_ARRAY);
  const fetchAvailableSymbols = useTradingStore(state => state.fetchAvailableSymbols);

  useEffect(() => {
    if ((rotateMode === 'htf_ema_cross' || htfCatalogEnabled) && typeof fetchAvailableSymbols === 'function') {
      fetchAvailableSymbols(false, { includeHtfCross: true });
    }
  }, [fetchAvailableSymbols, rotateMode, htfCatalogEnabled]);

  const metaMap = useMemo(() => {
    const map = new Map();
    for (const s of availableSymbols) {
      if (s?.symbol) map.set(s.symbol, s);
    }
    for (const r of scannerResults) {
      if (r?.symbol) {
        const prev = map.get(r.symbol) || {};
        map.set(r.symbol, {
          ...prev,
          ...r,
          htf_ema_cross: extractHtfEmaCross(r) || extractHtfEmaCross(prev) || prev.htf_ema_cross,
        });
      }
    }
    return map;
  }, [availableSymbols, scannerResults]);

  const htfRankMap = useMemo(() => {
    const scored = [];
    for (const item of metaMap.values()) {
      if (extractHtfEmaCross(item)) scored.push(item);
    }
    scored.sort(compareByHtfEmaCross);
    const rankMap = new Map();
    scored.forEach((item, idx) => {
      rankMap.set(item.symbol, idx + 1);
    });
    return rankMap;
  }, [metaMap]);

  const safeValue = Array.isArray(value) ? value : [];

  const handleAdd = (symbol) => {
    const clean = String(symbol || '').trim().toUpperCase();
    if (!clean) return;
    const finalSym = clean.endsWith('USDT') ? clean : `${clean}USDT`;
    if (safeValue.includes(finalSym)) return;
    if (maxLimit > 0 && safeValue.length >= maxLimit) {
      onChange([...safeValue.slice(0, Math.max(0, maxLimit - 1)), finalSym]);
    } else {
      onChange([...safeValue, finalSym]);
    }
  };

  const handleAddBulk = (symbolsList) => {
    const incoming = (symbolsList || [])
      .map((s) => String(s || '').trim().toUpperCase())
      .filter((s) => s && !safeValue.includes(s));
    if (incoming.length === 0) return;
    let next = [...safeValue, ...incoming];
    if (maxLimit > 0 && next.length > maxLimit) {
      next = next.slice(0, maxLimit);
    }
    onChange(next);
  };

  const handleRemove = (symbol) => {
    onChange(safeValue.filter((s) => s !== symbol));
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Pinned Symbols Strip */}
      <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-1.5">
        {safeValue.length === 0 ? (
          <div className="p-2.5 border border-dashed border-border/50 rounded-lg w-full flex items-center justify-center sm:col-span-full">
            <CollapsibleHelpTitle
              title="No static symbols pinned"
              titleClassName="text-xs text-muted font-medium"
              helpText="Global discovery is used when no symbols are pinned to the static watchlist."
            />
          </div>
        ) : (
          safeValue.map((sym) => {
            const meta = metaMap.get(sym);
            const pct = meta?.pct;
            const hasLivePct = meta?.price > 0 && pct !== undefined && Number.isFinite(Number(pct));
            const isPos = Number(pct || 0) >= 0;
            const pinHtf = formatHtfCrossCompact(meta?.htf_ema_cross || meta?.htf_ema_cross_perf);
            const pinRank = htfRankMap.get(sym);
            const scoreTone = !pinHtf
              ? 'text-muted'
              : pinHtf.score >= 70
              ? 'text-green'
              : pinHtf.score >= 55
              ? 'text-accent'
              : 'text-amber';

            return (
              <div
                key={sym}
                className="min-h-[40px] sm:min-h-[30px] flex items-center justify-between sm:justify-start gap-2 pl-2.5 pr-1.5 py-1.5 sm:py-1 rounded-lg bg-accent/10 border border-accent/35 text-xs font-mono text-text"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                  <div className="flex items-center gap-1.5">
                    {pinRank && (
                      <span className="text-[10.5px] font-bold text-accent tabular-nums">#{pinRank}</span>
                    )}
                    <span className="font-semibold text-accent">{sym.replace(/USDT$/, '')}</span>
                    {meta?.assetClass === 'tradfi' && (
                      <span className="text-[9px] text-amber">TradFi</span>
                    )}
                  </div>
                  {hasLivePct && (
                    <span className={cn('text-[10.5px] tabular-nums', isPos ? 'text-green' : 'text-red')}>
                      {isPos ? '+' : ''}{Number(pct).toFixed(1)}%
                    </span>
                  )}
                  {pinHtf && (
                    <span className={cn('text-[10.5px] font-semibold tabular-nums', scoreTone)}>
                      {pinHtf.stateLabel} {pinHtf.dirShort} · {pinHtf.score}/100
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${sym}`}
                  onClick={() => handleRemove(sym)}
                  className="min-w-[32px] min-h-[32px] sm:min-w-[22px] sm:min-h-[22px] flex items-center justify-center rounded text-muted hover:text-red transition-colors cursor-pointer shrink-0"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Unified Market Catalog & Copy-from-Strategy Picker */}
      <SymbolCatalogPicker
        selectedSymbols={safeValue}
        onAddSymbol={handleAdd}
        onAddBulkSymbols={handleAddBulk}
        onRemoveSymbol={handleRemove}
        currentStrategyLabel={currentStrategyLabel}
        strategiesOverride={strategiesOverride}
        maxLimit={maxLimit}
        defaultExpanded={true}
      />
    </div>
  );
});
WatchlistDropdownInput.displayName = 'WatchlistDropdownInput';
