import { computeMACD, detectMacdDivConvPattern } from '../frontend/src/utils/candlestickIndicators.js';
import { computeEfficiencyRatio, computeNoiseBand } from '../backend/node/src/engine/efficiency-noise.util';
import {
  evaluateErHysteresis,
  computeADX,
  computeChoppinessIndex,
  computeEmaSlope,
  computeAtrPercentile,
  computeRelativeVolume,
  computeMomentumPullback,
  computeVwapFilter,
  computeWeightedSignalScore,
} from '../backend/node/src/engine/regime-pullback.util';
import {
  computeBnfDeviation,
  computeBnfMaExit,
  BnfMarketRegime,
  BnfVolatilityTier,
} from '../backend/node/src/engine/bnf-mean-reversion.util';
import {
  computeMaCompression,
  MaCompressionType,
} from '../backend/node/src/engine/ma-compression.util';
import {
  PriceInfo,
  SERVER_KLINE_INTERVAL_MS,
  serverErHysteresisCache,
  getServerCachedRegime,
  resolveCfgSignalParam,
  buildServerKlines,
  getCachedServerHtfCross,
  getCachedServerMtfMatrix,
  computeSlForCandidate,
} from './market-math';

export function getScannerOpportunities(
  cfg: any,
  reservedStaticSymbols: Set<string> | undefined,
  deps: { prices: Map<string, PriceInfo>; stateConfig: any; activeTrades: any[] },
) {
  const { prices, stateConfig, activeTrades } = deps;
  const targetConfig = cfg || stateConfig || {};
  const staticSymbols = Array.isArray(targetConfig.symbols) && targetConfig.symbols.length > 0 ? targetConfig.symbols : null;

  if (targetConfig.global_scanner_enabled === false && !staticSymbols) {
    return [];
  }
  const opps: any[] = [];
  let items = Array.from(prices.values());

  if (targetConfig.global_scanner_enabled === false || staticSymbols) {
    if (staticSymbols) {
      const symSet = new Set(staticSymbols.map((s: string) => s.toUpperCase()));
      items = items.filter(item => symSet.has(item.symbol));
    }
  } else {
    if (reservedStaticSymbols && reservedStaticSymbols.size > 0) {
      const ownSsc = new Set(
        (Array.isArray(targetConfig.single_symbol_configs) ? targetConfig.single_symbol_configs : [])
          .filter((e: any) => e && e.enabled !== false && typeof e.symbol === 'string')
          .map((e: any) => e.symbol.trim().toUpperCase()),
      );
      items = items.filter(item => !reservedStaticSymbols.has(item.symbol.toUpperCase()) || ownSsc.has(item.symbol.toUpperCase()));
    }
    const discoveryMode = targetConfig.discovery_mode || 'volume';
    const entrySide = String(targetConfig.entry_side || 'both').toLowerCase();
    if (discoveryMode === 'loss_pct' || discoveryMode === 'losers' || (discoveryMode === 'change_pct' && entrySide === 'short')) {
      items.sort((a, b) => a.momentum - b.momentum);
    } else if (discoveryMode === 'change_pct') {
      items.sort((a, b) => b.momentum - a.momentum);
    } else if (discoveryMode === 'abs_change_pct') {
      items.sort((a, b) => Math.abs(b.momentum) - Math.abs(a.momentum));
    } else {
      items.sort((a, b) => b.volume24h - a.volume24h);
    }
    const watchlistSize = targetConfig.watchlist_size || 25;
    if (discoveryMode !== 'macd_div_conv') {
      items = items.slice(0, watchlistSize);
    }
  }

  const enabledSignals: string[] = Array.isArray(targetConfig.enabled_signals) ? targetConfig.enabled_signals : [];
  const signalLogic = String(targetConfig.signal_logic || 'all').toLowerCase();
  const requiredSignals: string[] = Array.isArray(targetConfig.required_signals) ? targetConfig.required_signals : [];
  const entrySideCfg = String(targetConfig.entry_side || 'both').toLowerCase();
  const isMacdDiscovery = !staticSymbols && (targetConfig.discovery_mode || 'volume') === 'macd_div_conv';
  const isMacdRankingEnabled = isMacdDiscovery || Boolean(targetConfig.macd_watchlist_ranking_enabled);
  const macdFollowDirection = targetConfig.macd_watchlist_follow_direction !== false;
  const macdRequirePattern = isMacdDiscovery || (Boolean(targetConfig.macd_watchlist_ranking_enabled) && Boolean(targetConfig.macd_watchlist_require_pattern));
  const macdMinScore = Math.min(100, Math.max(0, Number(targetConfig.macd_watchlist_min_score ?? 55)));
  const macdMode = ['all', 'both', 'regular', 'hidden', 'convergence'].includes(String(targetConfig.macd_watchlist_mode || 'all').toLowerCase())
    ? String(targetConfig.macd_watchlist_mode || 'all').toLowerCase()
    : 'all';
  const macdPivotWindow = Math.min(5, Math.max(2, Math.floor(Number(targetConfig.macd_watchlist_pivot_window ?? 3))));
  const macdInterval = (targetConfig.macd_watchlist_interval && targetConfig.macd_watchlist_interval !== 'default')
    ? String(targetConfig.macd_watchlist_interval)
    : String(targetConfig.scan_interval || '15m');
  const macdPreferredSide = entrySideCfg === 'long' ? 'LONG' : entrySideCfg === 'short' ? 'SHORT' : 'BOTH';
  const nowTs = Date.now();

  const mtfCandidateFilterEnabled = Boolean(targetConfig.mtf_sync_candidate_filter_enabled);
  const mtfSkipDivergent = targetConfig.mtf_sync_skip_divergent !== false;
  const mtfMinScore = Math.min(100, Math.max(0, Number(targetConfig.mtf_sync_min_score ?? 50)));
  const mtfEntryGuardEnabled = Boolean(targetConfig.mtf_sync_entry_guard_enabled);
  const mtfEntryMode = String(targetConfig.mtf_sync_entry_mode || 'partial_or_full').toLowerCase() === 'full_sync' ? 'full_sync' : 'partial_or_full';
  const mtfCorrGuardEnabled = Boolean(targetConfig.mtf_corr_risk_guard_enabled);
  const mtfCorrMaxOverlap = Math.min(0.98, Math.max(0.3, Number(targetConfig.mtf_corr_max_overlap ?? 0.75)));
  const needsMtfEval = mtfCandidateFilterEnabled || mtfEntryGuardEnabled || mtfCorrGuardEnabled;

  let mtfRowBySymbol: Map<string, any> | null = null;
  let mtfPairMatrix: any = null;
  let mtfPairIndex: Map<string, number> | null = null;
  const activeSymbolsForCorr = mtfCorrGuardEnabled
    ? Array.from(new Set((activeTrades || []).map((t: any) => String(t.symbol || '').toUpperCase()).filter(Boolean)))
    : [];

  if (needsMtfEval && items.length > 0) {
    const evalSyms = Array.from(new Set([...items.map((it) => it.symbol), ...activeSymbolsForCorr])).slice(0, 25);
    const matrix = getCachedServerMtfMatrix(prices, evalSyms, 36, Math.min(25, evalSyms.length));
    mtfRowBySymbol = new Map((matrix.symbols || []).map((r: any) => [r.symbol, r]));
    if (mtfCorrGuardEnabled && matrix.pairwise) {
      mtfPairMatrix = matrix.pairwise.blended || null;
      mtfPairIndex = new Map((matrix.pairwise.symbols || []).map((s: string, idx: number) => [s, idx]));
    }
  }

  let rank = 1;
  const sigParams = (targetConfig.signal_params && typeof targetConfig.signal_params === 'object')
    ? targetConfig.signal_params
    : {};

  for (const item of items) {
    let macdPatternMatch: any = null;
    if (isMacdRankingEnabled) {
      const built = buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[macdInterval] ? macdInterval : '15m', 120, nowTs, NaN);
      if (built.candles && built.candles.length >= 34) {
        const closedSlice = built.candles.slice(0, built.candles.length - 1);
        const macdData = computeMACD(closedSlice.map((c: any) => Number(c.close)), 12, 26, 9);
        const detected = detectMacdDivConvPattern(closedSlice, macdData as any, {
          mode: macdMode,
          pivotWindow: macdPivotWindow,
          preferredSide: macdPreferredSide,
        });
        if (detected && detected.score >= macdMinScore) {
          macdPatternMatch = {
            pattern: detected.pattern,
            category: detected.category,
            direction: detected.direction,
            score: detected.score,
            barsAgo: detected.barsAgo,
            interval: SERVER_KLINE_INTERVAL_MS[macdInterval] ? macdInterval : '15m',
            label: detected.label,
            shortLabel: detected.shortLabel,
          };
        }
      }
    }
    if (macdRequirePattern && !macdPatternMatch) {
      continue;
    }
    const isLong = (macdPatternMatch && macdFollowDirection)
      ? macdPatternMatch.direction === 'LONG'
      : (entrySideCfg === 'long' ? true : entrySideCfg === 'short' ? false : item.momentum >= 0);
    const sideUpper = isLong ? 'LONG' : 'SHORT';
    const thresh = Number(targetConfig.scan_pct_threshold ?? 1.2);
    const scannerFired = Boolean(macdPatternMatch) || Math.abs(item.momentum) >= thresh;

    const signalsMap: Record<string, any> = {
      momentum_pct: {
        label: 'Momentum %',
        value: item.momentum,
        threshold: thresh,
        unit: '%',
        fired: scannerFired,
        active: true,
        description: scannerFired
          ? `Velocity ${Math.abs(item.momentum).toFixed(2)}% >= ${thresh}% threshold`
          : `Velocity ${Math.abs(item.momentum).toFixed(2)}% < ${thresh}% threshold`,
      },
    };

    const ohlc = Array.isArray(item.ohlc_history) && item.ohlc_history.length > 0 ? item.ohlc_history : [];
    const decimals = item.symbol.includes('DOGE') || item.symbol.includes('ADA') || item.symbol.includes('XRP') ? 4 : 2;

    for (const sigKey of enabledSignals) {
      const baseType = sigKey.split(':').shift() || sigKey;
      const resolveSigIv = () => String(
        targetConfig.signal_timeframes?.[sigKey] ||
        targetConfig.signal_timeframes?.[baseType] ||
        targetConfig.scan_interval ||
        '15m',
      );
      const getRegimeCandles = (iv: string, minBars: number) =>
        ohlc.length >= minBars
          ? ohlc
          : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '15m', Math.max(40, minBars), nowTs, item.price).candles || ohlc);

      if (baseType === 'htf_breakout' || baseType === 'prev_day_breakout') {
        const refTf = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_ref_timeframe', '1d'));
        const trigTfRaw = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_trigger_timeframe', targetConfig.kline_interval || '1h'));
        const trigTf = trigTfRaw === 'default' || !trigTfRaw ? String(targetConfig.kline_interval || '1h') : trigTfRaw;
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_mode', 'closed_candle_confirm'));
        const lookback = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_lookback', 1)) || 1;
        const refLevelType = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_reference_level', 'high_low'));
        const bufferPct = Math.max(0, Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_buffer_pct', 0)) || 0);
        const maxExpPct = Math.max(0, Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_max_expansion_pct', targetConfig.htf_breakout_max_expansion_pct ?? 0)) || 0);

        const allCompletedCandles = ohlc.length > 2 ? ohlc.slice(0, -1) : ohlc;
        const completedCandles = allCompletedCandles.slice(-Math.max(1, lookback));
        const formingCandle = ohlc[ohlc.length - 1] || { open: item.price, high: item.price * 1.002, low: item.price * 0.998, close: item.price };
        const prevCompleted = ohlc.length >= 2 ? ohlc[ohlc.length - 2] : formingCandle;

        let refHigh = item.price * 1.012;
        let refLow = item.price * 0.988;
        if (completedCandles.length > 0) {
          let h = -Infinity;
          let l = Infinity;
          for (const c of completedCandles) {
            const cH = refLevelType === 'open_close_body' ? Math.max(c.open, c.close) : refLevelType === 'close_only' ? c.close : c.high;
            const cL = refLevelType === 'open_close_body' ? Math.min(c.open, c.close) : refLevelType === 'close_only' ? c.close : c.low;
            if (cH > h) h = cH;
            if (cL < l) l = cL;
          }
          if (Number.isFinite(h) && Number.isFinite(l) && h > l) {
            refHigh = parseFloat(h.toFixed(Math.max(decimals, 6)));
            refLow = parseFloat(l.toFixed(Math.max(decimals, 6)));
          }
        }

        const evalClose = mode === 'closed_candle_confirm' ? prevCompleted.close : item.price;
        const livePrice = item.price;
        const liveHigh = Math.max(formingCandle.high || livePrice, livePrice);
        const liveLow = Math.min(formingCandle.low || livePrice, livePrice);

        const priceDec = Math.max(decimals, 6);
        const breakoutLevel = sideUpper === 'LONG'
          ? parseFloat((refHigh * (1 + bufferPct / 100)).toFixed(priceDec))
          : parseFloat((refLow * (1 - bufferPct / 100)).toFixed(priceDec));

        const refCandleSpan = refHigh > refLow ? (refHigh - refLow) : 0;
        const activeRefForDist = sideUpper === 'LONG' ? refHigh : refLow;
        const refRangePct = activeRefForDist > 0 && refCandleSpan > 0
          ? parseFloat(((refCandleSpan / activeRefForDist) * 100).toFixed(4))
          : 0;
        const effectiveMaxExpPct = maxExpPct > 0 && refCandleSpan > 0 && activeRefForDist > 0
          ? parseFloat(((refCandleSpan / activeRefForDist) * maxExpPct).toFixed(6))
          : null;
        const expansionCap = maxExpPct > 0 && refCandleSpan > 0
          ? parseFloat((sideUpper === 'LONG'
              ? refHigh + refCandleSpan * (maxExpPct / 100)
              : refLow - refCandleSpan * (maxExpPct / 100)).toFixed(priceDec))
          : null;

        let candleConfirmState: 'closed_beyond' | 'wicked_only' | 'below' = 'below';
        let sigFired = false;
        let sigRejected = false;

        if (sideUpper === 'LONG') {
          if (evalClose > breakoutLevel) {
            candleConfirmState = 'closed_beyond';
            sigFired = true;
          } else if (liveHigh > breakoutLevel || livePrice > breakoutLevel) {
            candleConfirmState = 'wicked_only';
            sigFired = mode === 'wick_break';
          }
          if (expansionCap !== null && (livePrice > expansionCap || evalClose > expansionCap)) {
            sigFired = false;
            sigRejected = true;
          }
        } else {
          if (evalClose < breakoutLevel) {
            candleConfirmState = 'closed_beyond';
            sigFired = true;
          } else if (liveLow < breakoutLevel || livePrice < breakoutLevel) {
            candleConfirmState = 'wicked_only';
            sigFired = mode === 'wick_break';
          }
          if (expansionCap !== null && (livePrice < expansionCap || evalClose < expansionCap)) {
            sigFired = false;
            sigRejected = true;
          }
        }

        const tfUnit = trigTf.slice(-1);
        const tfNum = parseInt(trigTf.slice(0, -1), 10) || 1;
        const tfMs = tfUnit === 'm' ? tfNum * 60000 : tfUnit === 'h' ? tfNum * 3600000 : tfUnit === 'd' ? tfNum * 86400000 : 3600000;
        const trigCloseCountdownMs = Math.max(0, tfMs - (Date.now() % tfMs));

        signalsMap[sigKey] = {
          label: 'HTF Breakout',
          fired: sigFired,
          rejected: sigRejected,
          value: livePrice,
          closed_value: evalClose,
          threshold: breakoutLevel,
          ref_high: refHigh,
          ref_low: refLow,
          pattern_high: refHigh,
          pattern_low: refLow,
          buffer_pct: bufferPct,
          breakout_level: breakoutLevel,
          max_expansion_pct: maxExpPct,
          effective_max_expansion_pct: effectiveMaxExpPct,
          ref_range_pct: refRangePct,
          expansion_cap: expansionCap,
          live_price: livePrice,
          candle_high: liveHigh,
          candle_low: liveLow,
          candle_confirm_state: candleConfirmState,
          trig_close_countdown_ms: trigCloseCountdownMs,
          unit: 'price',
          threshold_is_price: true,
          ref_timeframe: refTf,
          trigger_timeframe: trigTf,
          mode,
          lookback,
          reference_level: refLevelType,
          evaluated_at_ms: Date.now(),
          description: sigRejected
            ? `Rejected: price ${livePrice.toFixed(decimals)} expanded > ${effectiveMaxExpPct !== null ? effectiveMaxExpPct.toFixed(2) : maxExpPct}% (${maxExpPct}% of ${refRangePct.toFixed(2)}% ${refTf} range) beyond ${refTf} level (${expansionCap?.toFixed(decimals)})`
            : sigFired
            ? `${trigTf} close (${evalClose.toFixed(decimals)}) broke ${refTf} ${sideUpper === 'LONG' ? 'high' : 'low'} (${breakoutLevel.toFixed(decimals)})`
            : `Monitoring ${trigTf} close (${livePrice.toFixed(decimals)}) vs prev ${refTf} ${sideUpper === 'LONG' ? 'high' : 'low'} (${breakoutLevel.toFixed(decimals)})`,
        };
      } else if (baseType.startsWith('ema_dual') || baseType === 'ema' || baseType === 'ma') {
        const fastPeriod = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'entry_ema_fast', resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_fast_period', 9))) || 9;
        const slowPeriod = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'entry_ema_slow', resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slow_period', 21))) || 21;
        const closes = ohlc.map((c: any) => c.close);
        const fastSlice = closes.slice(-Math.max(2, Math.min(fastPeriod, closes.length)));
        const slowSlice = closes.slice(-Math.max(3, Math.min(slowPeriod, closes.length)));
        const prevCloses = closes.length > 1 ? closes.slice(0, -1) : closes;
        const prevFastSlice = prevCloses.slice(-Math.max(2, Math.min(fastPeriod, prevCloses.length)));
        const prevSlowSlice = prevCloses.slice(-Math.max(3, Math.min(slowPeriod, prevCloses.length)));
        const emaDec = Math.max(decimals, 4);
        const fastVal = fastSlice.length > 0 ? parseFloat((fastSlice.reduce((a: number, b: number) => a + b, 0) / fastSlice.length).toFixed(emaDec)) : item.price;
        const slowVal = slowSlice.length > 0 ? parseFloat((slowSlice.reduce((a: number, b: number) => a + b, 0) / slowSlice.length).toFixed(emaDec)) : item.price;
        const prevFastVal = prevFastSlice.length > 0 ? parseFloat((prevFastSlice.reduce((a: number, b: number) => a + b, 0) / prevFastSlice.length).toFixed(emaDec)) : fastVal;
        const prevSlowVal = prevSlowSlice.length > 0 ? parseFloat((prevSlowSlice.reduce((a: number, b: number) => a + b, 0) / prevSlowSlice.length).toFixed(emaDec)) : slowVal;

        const isCrossSignal = baseType === 'ema_dual_cross';
        const isOnSatisfiedSide = sideUpper === 'LONG' ? fastVal > slowVal : fastVal < slowVal;
        const isCrossEvent = sideUpper === 'LONG'
          ? (prevFastVal <= prevSlowVal && fastVal > slowVal)
          : (prevFastVal >= prevSlowVal && fastVal < slowVal);
        let sigFired = isCrossSignal ? isCrossEvent : isOnSatisfiedSide;
        let sigRejected = false;
        let macdFilterMeta: any = undefined;

        const macdFilterEnabled = baseType.startsWith('ema_dual') && (
          resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_dual_macd_filter', false) === true ||
          resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_dual_macd_filter', false) === 'true'
        );
        if (macdFilterEnabled) {
          const mFast = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'macd_fast', 12)) || 12;
          const mSlow = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'macd_slow', 26)) || 26;
          const mSig = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'macd_signal', 9)) || 9;
          const mFastSlice = closes.slice(-Math.max(2, Math.min(mFast, closes.length)));
          const mSlowSlice = closes.slice(-Math.max(3, Math.min(mSlow, closes.length)));
          const mFastAvg = mFastSlice.reduce((a: number, b: number) => a + b, 0) / Math.max(1, mFastSlice.length);
          const mSlowAvg = mSlowSlice.reduce((a: number, b: number) => a + b, 0) / Math.max(1, mSlowSlice.length);
          const macdLineVal = mFastAvg - mSlowAvg;
          const histVal = parseFloat((macdLineVal * 0.35).toFixed(6));
          const expectPositive = sideUpper === 'LONG';
          const isAligned = expectPositive ? histVal > 0 : histVal < 0;
          if (sigFired && !isAligned) {
            sigFired = false;
            sigRejected = true;
          }
          macdFilterMeta = {
            enabled: true,
            mode: 'ema_filter',
            fast: mFast,
            slow: mSlow,
            signal: mSig,
            histogram: histVal,
            prev_histogram: parseFloat((histVal * 0.9).toFixed(6)),
            recent_hist: [histVal],
            aligned: isAligned,
            rejected: sigRejected,
            expected_sign: expectPositive ? 'positive' : 'negative',
            expected_label: expectPositive ? 'Green (+Hist)' : 'Red (-Hist)',
          };
        }

        const sigStatus = isCrossSignal
          ? (sigFired ? 'fired' : sigRejected ? 'blocked' : (isOnSatisfiedSide ? 'stale' : 'approaching'))
          : (sigFired ? 'fired' : sigRejected ? 'blocked' : 'approaching');

        const sigDescription = isCrossSignal && sigStatus === 'stale'
          ? `EMA(${fastPeriod}) already crossed EMA(${slowPeriod}) (Fast ${fastVal.toFixed(decimals)} vs Slow ${slowVal.toFixed(decimals)}) — doesn't pass until cross resets`
          : isCrossSignal && sigStatus === 'approaching'
            ? `Awaiting EMA(${fastPeriod}) cross EMA(${slowPeriod}) (Fast ${fastVal.toFixed(decimals)} vs Slow ${slowVal.toFixed(decimals)})`
            : `Fast (${fastPeriod}): ${fastVal.toFixed(decimals)}, Slow (${slowPeriod}): ${slowVal.toFixed(decimals)}`;

        signalsMap[sigKey] = {
          label: isCrossSignal ? 'EMA Crossover' : 'EMA Dual',
          fired: sigFired,
          rejected: sigRejected,
          status: sigStatus,
          value: fastVal,
          threshold: slowVal,
          prevFast: prevFastVal,
          prevSlow: prevSlowVal,
          unit: 'price',
          threshold_is_price: true,
          description: sigDescription,
          ...(macdFilterMeta ? { macd_filter: macdFilterMeta } : {}),
        };
      } else if (baseType === 'efficiency_ratio') {
        const erPeriod = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'er_period', 10)), 10) || 10);
        const erMinThreshold = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'er_min_threshold', 0.35));
        const rawDir = resolveCfgSignalParam(targetConfig, sigKey, baseType, 'er_directional', true);
        const erDirectional = rawDir !== false && rawDir !== 'false';
        const erMode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'er_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const erInterval = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const erCandles = ohlc.length >= erPeriod + 2
          ? ohlc
          : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[erInterval] ? erInterval : '5m', Math.max(40, erPeriod + 10), nowTs, item.price).candles || ohlc);
        const erRes = computeEfficiencyRatio(erCandles, {
          period: erPeriod,
          minThreshold: erMinThreshold,
          directional: erDirectional,
          mode: erMode,
        });
        const dirOk = !erDirectional || erRes.direction === sideUpper;
        const dirBlocked = erDirectional && erRes.direction !== sideUpper;
        const sigFired = erRes.sufficientData && erRes.er >= erRes.threshold && dirOk;
        signalsMap[sigKey] = {
          label: 'Efficiency Ratio',
          metric: 'efficiency_ratio',
          fired: sigFired,
          rejected: erRes.sufficientData && !sigFired && dirBlocked,
          status: sigFired ? 'fired' : dirBlocked ? 'blocked' : 'approaching',
          value: erRes.er,
          threshold: erRes.threshold,
          unit: 'ER',
          er: erRes.er,
          direction: erRes.direction,
          regime: erRes.regime,
          period: erRes.period,
          directional: erDirectional,
          mode: erMode,
          timeframe: erInterval,
          description: sigFired
            ? `ER(${erRes.period}) ${erRes.er.toFixed(2)} >= ${erRes.threshold.toFixed(2)} (${erRes.regime} · ${erRes.direction})`
            : dirBlocked
              ? `ER(${erRes.period}) ${erRes.er.toFixed(2)} aligned ${erRes.direction} (opposes ${sideUpper})`
              : `ER(${erRes.period}) ${erRes.er.toFixed(2)} < ${erRes.threshold.toFixed(2)} (${erRes.regime})`,
        };
      } else if (baseType === 'noise_band') {
        const rawAnchor = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_anchor', 'day_open'));
        const nbAnchor = rawAnchor === 'rolling_open' || rawAnchor === 'prev_close' ? rawAnchor : 'day_open';
        const nbLookback = Math.max(3, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_lookback', 14)), 10) || 14);
        const nbMult = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_multiplier', 1.0));
        const nbVolMethod = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_vol_method', 'avg_abs_move')) === 'atr' ? 'atr' : 'avg_abs_move';
        const rawNbMode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_mode', 'close_break'));
        const nbMode = rawNbMode === 'closed_candle_confirm' || rawNbMode === 'live_break' ? rawNbMode : 'close_break';
        const nbMaxExp = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_max_expansion_pct', 0));
        const nbInterval = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const nbCandles = ohlc.length >= nbLookback + 2
          ? ohlc
          : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[nbInterval] ? nbInterval : '5m', Math.max(48, nbLookback + 12), nowTs, item.price).candles || ohlc);
        const nbRes = computeNoiseBand(nbCandles, {
          anchor: nbAnchor,
          lookback: nbLookback,
          multiplier: nbMult,
          volMethod: nbVolMethod,
          mode: nbMode,
          maxExpansionPct: nbMaxExp,
          purpose: 'entry',
          positionSide: sideUpper as 'LONG' | 'SHORT',
        });
        const sigFired = nbRes.sufficientData && nbRes.fired && nbRes.side === sideUpper;
        const isOverCap = nbRes.overCap && ((sideUpper === 'LONG' && nbRes.evalPrice > nbRes.upperBand) || (sideUpper === 'SHORT' && nbRes.evalPrice < nbRes.lowerBand));
        const targetBand = sideUpper === 'SHORT' ? nbRes.lowerBand : nbRes.upperBand;
        signalsMap[sigKey] = {
          label: 'Noise Band',
          metric: 'noise_band',
          fired: sigFired,
          rejected: isOverCap,
          status: isOverCap ? 'blocked' : sigFired ? 'fired' : 'approaching',
          value: nbRes.evalPrice,
          threshold: targetBand,
          threshold_is_price: true,
          unit: 'USDT',
          anchor: nbRes.anchor,
          anchor_type: nbRes.anchorType,
          upper_band: nbRes.upperBand,
          lower_band: nbRes.lowerBand,
          band_width_pct: nbRes.bandWidthPct,
          vol_metric_pct: nbRes.volMetricPct,
          band_position: nbRes.bandPosition,
          dist_to_upper_pct: nbRes.distToUpperPct,
          dist_to_lower_pct: nbRes.distToLowerPct,
          expansion_pct: nbRes.expansionPct,
          max_expansion_pct: nbRes.maxExpansionPct,
          over_cap: isOverCap,
          nb_state: nbRes.state,
          lookback: nbRes.lookback,
          multiplier: nbRes.multiplier,
          vol_method: nbRes.volMethod,
          mode: nbRes.mode,
          timeframe: nbInterval,
          description: isOverCap
            ? `Noise Band over-cap (${nbRes.expansionPct.toFixed(0)}% > ${nbRes.maxExpansionPct}% cap)`
            : sigFired
              ? `Noise Band ${sideUpper} breakout: ${nbRes.evalPrice.toFixed(decimals)} ${sideUpper === 'LONG' ? '>' : '<'} ${targetBand.toFixed(decimals)} (±${nbRes.bandWidthPct.toFixed(2)}%)`
              : `Inside Noise Band [${nbRes.lowerBand.toFixed(decimals)} – ${nbRes.upperBand.toFixed(decimals)}] (±${nbRes.bandWidthPct.toFixed(2)}%)`,
        };
      } else if (baseType === 'adx') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'adx_period', 14)), 10) || 14);
        const minThr = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'adx_min_threshold', 23));
        const rawDir = resolveCfgSignalParam(targetConfig, sigKey, baseType, 'adx_directional', false);
        const directional = rawDir === true || rawDir === 'true';
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'adx_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '15m');
        const cArr = ohlc.length >= period * 2 + 2
          ? ohlc
          : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '15m', Math.max(60, period * 2 + 12), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const adxRes = getServerCachedRegime(
          `${item.symbol}:${iv}:adx:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${period}:${minThr}:${directional ? 1 : 0}:${mode}`,
          () => computeADX(cArr, { period, minThreshold: minThr, directional, mode }),
        );
        const dirOk = !directional || adxRes.direction === sideUpper;
        const dirBlocked = directional && adxRes.direction !== sideUpper;
        const sigFired = adxRes.sufficientData && adxRes.adx >= adxRes.threshold && dirOk;
        signalsMap[sigKey] = {
          label: 'ADX Trend',
          metric: 'adx',
          fired: sigFired,
          rejected: adxRes.sufficientData && !sigFired && dirBlocked,
          status: sigFired ? 'fired' : dirBlocked ? 'blocked' : 'approaching',
          value: adxRes.adx,
          threshold: adxRes.threshold,
          unit: 'ADX',
          adx: adxRes.adx,
          plus_di: adxRes.plusDi,
          minus_di: adxRes.minusDi,
          direction: adxRes.direction,
          regime: adxRes.regime,
          period,
          directional,
          timeframe: iv,
          description: sigFired
            ? `ADX(${period}) ${adxRes.adx.toFixed(1)} >= ${adxRes.threshold} (+DI ${adxRes.plusDi.toFixed(0)} / -DI ${adxRes.minusDi.toFixed(0)})`
            : dirBlocked
              ? `ADX(${period}) ${adxRes.adx.toFixed(1)} DI opposes ${sideUpper}`
              : `ADX(${period}) ${adxRes.adx.toFixed(1)} < ${adxRes.threshold} (${adxRes.regime})`,
        };
      } else if (baseType === 'choppiness') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'chop_period', 14)), 10) || 14);
        const maxThr = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'chop_max_threshold', 45));
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'chop_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '15m');
        const cArr = ohlc.length >= period + 2
          ? ohlc
          : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '15m', Math.max(40, period + 12), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const chopRes = getServerCachedRegime(
          `${item.symbol}:${iv}:chop:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${period}:${maxThr}:${mode}`,
          () => computeChoppinessIndex(cArr, { period, maxThreshold: maxThr, mode }),
        );
        const sigFired = chopRes.sufficientData && chopRes.fired;
        signalsMap[sigKey] = {
          label: 'Choppiness Index',
          metric: 'choppiness',
          fired: sigFired,
          rejected: chopRes.sufficientData && chopRes.chop >= 61.8,
          status: sigFired ? 'fired' : chopRes.chop >= 61.8 ? 'blocked' : 'approaching',
          value: chopRes.chop,
          threshold: chopRes.threshold,
          unit: 'CHOP',
          chop: chopRes.chop,
          regime: chopRes.regime,
          period,
          timeframe: iv,
          description: sigFired
            ? `Choppiness(${period}) ${chopRes.chop.toFixed(1)} <= ${chopRes.threshold} (${chopRes.regime})`
            : `Choppiness(${period}) ${chopRes.chop.toFixed(1)} > ${chopRes.threshold} (${chopRes.regime})`,
        };
      } else if (baseType === 'ema_slope') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slope_period', 50)), 10) || 50);
        const lookback = Math.max(1, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slope_lookback', 3)), 10) || 3);
        const minSlopePct = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slope_min_pct', 0.05));
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slope_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '15m');
        const cArr = ohlc.length >= period + lookback + 2
          ? ohlc
          : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '15m', Math.max(80, period + lookback + 12), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const slopeRes = getServerCachedRegime(
          `${item.symbol}:${iv}:ema_slope:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${period}:${lookback}:${minSlopePct}:${mode}`,
          () => computeEmaSlope(cArr, { period, lookback, minSlopePct, mode }),
        );
        const sigFired = slopeRes.sufficientData && slopeRes.direction === sideUpper;
        const dirBlocked = slopeRes.sufficientData && slopeRes.direction !== 'FLAT' && slopeRes.direction !== sideUpper;
        const signStr = slopeRes.slopePct >= 0 ? `+${slopeRes.slopePct.toFixed(3)}%` : `${slopeRes.slopePct.toFixed(3)}%`;
        signalsMap[sigKey] = {
          label: `EMA(${period}) Slope`,
          metric: 'ema_slope',
          fired: sigFired,
          rejected: dirBlocked,
          status: sigFired ? 'fired' : dirBlocked ? 'blocked' : 'approaching',
          value: slopeRes.slopePct,
          threshold: slopeRes.minSlopePct,
          unit: '%',
          slope_pct: slopeRes.slopePct,
          ema: slopeRes.ema,
          direction: slopeRes.direction,
          period,
          lookback,
          timeframe: iv,
          description: sigFired
            ? `EMA(${period}) slope ${signStr} aligned ${slopeRes.direction}`
            : dirBlocked
              ? `EMA(${period}) slope ${signStr} (${slopeRes.direction}) opposes ${sideUpper}`
              : `EMA(${period}) slope ${signStr} below ±${slopeRes.minSlopePct}%`,
        };
      } else if (baseType === 'atr_percentile') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_period', 14)), 10) || 14);
        const lookback = Math.max(10, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_lookback', 100)), 10) || 100);
        const minPct = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_min', 30));
        const maxPct = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_max', 90));
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const cArr = ohlc.length >= period + Math.min(20, lookback) + 2
          ? ohlc
          : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '5m', Math.max(120, period + lookback + 10), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const atrRes = getServerCachedRegime(
          `${item.symbol}:${iv}:atr_pct:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${period}:${lookback}:${minPct}:${maxPct}:${mode}`,
          () => computeAtrPercentile(cArr, { period, lookback, minPct, maxPct, mode }),
        );
        const sigFired = atrRes.sufficientData && atrRes.inBand;
        signalsMap[sigKey] = {
          label: 'ATR Percentile',
          metric: 'atr_percentile',
          fired: sigFired,
          rejected: atrRes.sufficientData && atrRes.state === 'EXTREME_VOL',
          status: sigFired ? 'fired' : atrRes.state === 'EXTREME_VOL' ? 'blocked' : 'approaching',
          value: atrRes.percentile,
          threshold: atrRes.minPct,
          unit: 'pctl',
          atr_percentile: atrRes.percentile,
          atr_pct_min: atrRes.minPct,
          atr_pct_max: atrRes.maxPct,
          atr: atrRes.atr,
          atr_pct_of_price: atrRes.atrPctOfPrice,
          vol_state: atrRes.state,
          period,
          lookback: atrRes.lookback,
          timeframe: iv,
          description: sigFired
            ? `ATR(${period}) at ${atrRes.percentile.toFixed(0)}th pctl inside [${atrRes.minPct}–${atrRes.maxPct}]`
            : `ATR(${period}) at ${atrRes.percentile.toFixed(0)}th pctl (${atrRes.state} vs [${atrRes.minPct}–${atrRes.maxPct}])`,
        };
      } else if (baseType === 'relative_volume') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'rvol_period', 20)), 10) || 20);
        const minMult = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'rvol_min_multiplier', 1.3));
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'rvol_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const cArr = ohlc.length >= period + 2
          ? ohlc
          : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '5m', Math.max(40, period + 10), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const rvRes = getServerCachedRegime(
          `${item.symbol}:${iv}:rvol:${cArr.length}:${tip?.time || 0}:${tip?.volume || 0}:${period}:${minMult}:${mode}`,
          () => computeRelativeVolume(cArr, { period, minMultiplier: minMult, mode }),
        );
        const sigFired = rvRes.sufficientData && rvRes.fired;
        signalsMap[sigKey] = {
          label: 'Relative Volume',
          metric: 'relative_volume',
          fired: sigFired,
          status: sigFired ? 'fired' : 'approaching',
          value: rvRes.rvol,
          threshold: rvRes.threshold,
          unit: 'x',
          rvol: rvRes.rvol,
          rvol_state: rvRes.state,
          period,
          timeframe: iv,
          description: sigFired
            ? `RVOL(${period}) ${rvRes.rvol.toFixed(2)}x >= ${rvRes.threshold.toFixed(2)}x (${rvRes.state})`
            : `RVOL(${period}) ${rvRes.rvol.toFixed(2)}x < ${rvRes.threshold.toFixed(2)}x`,
        };
      } else if (baseType === 'momentum_pullback') {
        const impLb = Math.max(5, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_impulse_lookback', 20)), 10) || 20);
        const emaP = Math.max(5, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_ema_period', 20)), 10) || 20);
        const pbMin = Math.max(1, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_pullback_min_bars', 2)), 10) || 2);
        const pbMax = Math.max(pbMin, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_pullback_max_bars', 8)), 10) || 8);
        const rawVolC = resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_require_vol_contraction', true);
        const reqVolC = rawVolC !== false && rawVolC !== 'false';
        const rawVolE = resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_require_trigger_vol_expansion', true);
        const reqVolE = rawVolE !== false && rawVolE !== 'false';
        const maxDist = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_max_ema_atr_dist', 2.0));
        const atrP = Math.max(5, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_atr_period', 14)), 10) || 14);
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const cArr = ohlc.length >= Math.max(impLb + pbMax + 4, emaP + 4)
          ? ohlc
          : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '5m', Math.max(70, impLb + pbMax + 15), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const mpRes = getServerCachedRegime(
          `${item.symbol}:${iv}:mp:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${impLb}:${emaP}:${pbMin}:${pbMax}:${reqVolC ? 1 : 0}:${reqVolE ? 1 : 0}:${maxDist}:${atrP}:${mode}:${sideUpper}`,
          () => computeMomentumPullback(cArr, {
            impulseLookback: impLb, emaPeriod: emaP, pullbackMinBars: pbMin, pullbackMaxBars: pbMax,
            requireVolContraction: reqVolC, requireTriggerVolExpansion: reqVolE, maxEmaAtrDist: maxDist,
            atrPeriod: atrP, mode, preferredSide: sideUpper as 'LONG' | 'SHORT',
          }),
        );
        const sigFired = mpRes.sufficientData && mpRes.fired && mpRes.side === sideUpper;
        signalsMap[sigKey] = {
          label: 'Momentum Pullback',
          metric: 'momentum_pullback',
          fired: sigFired,
          rejected: Boolean(mpRes.overExtended && mpRes.triggerPassed),
          status: (mpRes.overExtended && mpRes.triggerPassed) ? 'blocked' : sigFired ? 'fired' : 'approaching',
          value: mpRes.evalClose,
          threshold: mpRes.triggerLevel,
          threshold_is_price: true,
          unit: 'USDT',
          mp_stage: mpRes.stage,
          mp_stage_label: mpRes.stageLabel,
          impulse_passed: mpRes.impulsePassed,
          impulse_bar_ago: mpRes.impulseBarAgo,
          impulse_level: mpRes.impulseLevel,
          pullback_passed: mpRes.pullbackPassed,
          pullback_bars: mpRes.pullbackBars,
          pullback_min_bars: mpRes.pullbackMinBars,
          pullback_max_bars: mpRes.pullbackMaxBars,
          vol_contracted: mpRes.volContracted,
          trigger_passed: mpRes.triggerPassed,
          trigger_vol_expanded: mpRes.triggerVolExpanded,
          ema: mpRes.ema,
          ema_period: mpRes.emaPeriod,
          atr: mpRes.atr,
          ema_dist_atr: mpRes.emaDistAtr,
          max_ema_atr_dist: mpRes.maxEmaAtrDist,
          over_extended: mpRes.overExtended,
          pattern_low: mpRes.patternLow,
          pattern_high: mpRes.patternHigh,
          impulse_lookback: mpRes.impulseLookback,
          timeframe: iv,
          description: sigFired
            ? `Pullback Continuation ${sideUpper}: ${mpRes.pullbackBars}b PB -> Trigger (${mpRes.emaDistAtr} ATR from EMA${emaP})`
            : (mpRes.overExtended && mpRes.triggerPassed)
              ? `Over-extended: ${mpRes.emaDistAtr} ATR > ${maxDist} ATR cap from EMA${emaP}`
              : mpRes.stage === 2
                ? `Stage 2/3 Pullback (${mpRes.pullbackBars}/${pbMax}b near EMA${emaP}) — awaiting ${mpRes.triggerLevel.toFixed(decimals)}`
                : mpRes.stage === 1
                  ? `Stage 1/3 Impulse (${mpRes.impulseBarAgo}b ago) — awaiting pullback to EMA${emaP}`
                  : `Scanning for ${impLb}-bar breakout impulse`,
        };
      } else if (baseType === 'vwap_filter') {
        const anchor = String(sigParams[`${sigKey}_vwap_anchor`] ?? sigParams.vwap_anchor ?? 'utc_day') === 'rolling' ? 'rolling' : 'utc_day';
        const rp = Math.max(5, parseInt(String(sigParams[`${sigKey}_vwap_rolling_period`] ?? sigParams.vwap_rolling_period ?? 50), 10) || 50);
        const rawMode = String(sigParams[`${sigKey}_vwap_mode`] ?? sigParams.vwap_mode ?? 'trend_side');
        const filterMode = rawMode === 'band_pullback' || rawMode === 'reclaim' ? rawMode : 'trend_side';
        const maxDist = Math.max(0, Number(sigParams[`${sigKey}_vwap_max_dist_pct`] ?? sigParams.vwap_max_dist_pct ?? (filterMode === 'band_pullback' ? 1.5 : 0)));
        const evalMode = String(sigParams[`${sigKey}_vwap_eval_mode`] ?? sigParams.vwap_eval_mode ?? 'completed') === 'live' ? 'live' : 'completed';
        const iv = resolveSigIv();
        const cArr = getRegimeCandles(iv, anchor === 'rolling' ? rp + 10 : 60);
        const lastC = cArr[cArr.length - 1];
        const vRes = getServerCachedRegime(
          `vwap:${item.symbol}:${iv}:${sideUpper}:${anchor}:${rp}:${filterMode}:${maxDist}:${evalMode}:${cArr.length}:${lastC?.time || 0}:${evalMode === 'live' ? lastC?.close : ''}`,
          () => computeVwapFilter(cArr, sideUpper, { anchor, rollingPeriod: rp, filterMode, maxDistPct: maxDist, mode: evalMode }),
        );
        const sigFired = Boolean(vRes.sufficientData && vRes.fired);
        signalsMap[sigKey] = {
          label: 'VWAP Filter',
          metric: 'vwap_filter',
          fired: sigFired,
          rejected: Boolean(vRes.rejected),
          status: !vRes.sufficientData ? 'approaching' : sigFired ? 'fired' : vRes.rejected ? 'blocked' : 'approaching',
          insufficientData: !vRes.sufficientData,
          value: vRes.price,
          threshold: vRes.vwap,
          threshold_is_price: true,
          unit: 'USDT',
          vwap: vRes.vwap,
          vwap_dist_pct: vRes.distPct,
          vwap_abs_dist_pct: vRes.absDistPct,
          vwap_anchor: vRes.anchor,
          vwap_mode: vRes.filterMode,
          vwap_max_dist_pct: vRes.maxDistPct,
          vwap_on_trend_side: vRes.onTrendSide,
          vwap_reclaimed: vRes.reclaimed,
          timeframe: iv,
          description: vRes.reason,
        };
      } else if (baseType === 'bnf_deviation') {
        const maPeriod = Math.max(5, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_ma_period', 25)), 10) || 25);
        const baseThresholdPct = Math.abs(Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_deviation_threshold', 20)) || 20);
        const rawRegime = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_market_regime', 'bull'));
        const marketRegime = (['bull', 'neutral', 'bear', 'panic'].includes(rawRegime) ? rawRegime : 'bull') as BnfMarketRegime;
        const rawVol = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_volatility_tier', 'mega_cap'));
        const volatilityTier = (['mega_cap', 'standard', 'high_vol'].includes(rawVol) ? rawVol : 'mega_cap') as BnfVolatilityTier;
        const useRegime = resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_use_regime_adjust', true) !== false;
        const minRvol = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_min_rvol', 1.5)) || 1.5;
        const minWick = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_min_wick_pct', 35)) || 35;
        const slBuf = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_sl_buffer_pct', 0.5));
        const evalMode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_eval_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = resolveSigIv();
        const cArr = getRegimeCandles(iv, maPeriod + 5);
        const bRes = computeBnfDeviation(cArr, {
          maPeriod,
          baseThresholdPct,
          marketRegime,
          volatilityTier,
          useRegimeAdjustments: useRegime,
          minRvol,
          minLowerWickPct: minWick,
          slBufferPct: Number.isFinite(slBuf) ? slBuf : 0.5,
          mode: evalMode,
          side: sideUpper as 'LONG' | 'SHORT',
        });
        signalsMap[sigKey] = {
          label: `BNF MA(${maPeriod}) Dev`,
          metric: 'bnf_deviation',
          fired: bRes.fired,
          status: bRes.fired ? 'fired' : bRes.oversoldPassed ? 'approaching' : 'blocked',
          insufficientData: !bRes.sufficientData,
          value: bRes.deviationPct,
          threshold: bRes.effectiveThresholdPct,
          unit: '%',
          sma: bRes.sma,
          deviation_pct: bRes.deviationPct,
          effective_threshold_pct: bRes.effectiveThresholdPct,
          rvol: bRes.rvol,
          lower_wick_pct: bRes.lowerWickPct,
          exhaustion_confirmed: bRes.exhaustionConfirmed,
          oversold_passed: bRes.oversoldPassed,
          stage: bRes.stage,
          stage_label: bRes.stageLabel,
          sl_price: bRes.slPrice,
          sl_distance_pct: bRes.slDistancePct,
          target_price: bRes.targetPrice,
          reward_to_risk: bRes.rewardToRisk,
          timeframe: iv,
          description: bRes.reason,
        };
      } else if (baseType === 'bnf_ma_exit') {
        const maPeriod = Math.max(5, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_ma_period', 25)), 10) || 25);
        const targetDev = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_exit_target_dev_pct', -1.0));
        const stallBand = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'bnf_early_stall_band_pct', 3.5));
        const iv = resolveSigIv();
        const cArr = getRegimeCandles(iv, maPeriod + 5);
        const eRes = computeBnfMaExit(cArr, sideUpper as 'LONG' | 'SHORT', {
          maPeriod,
          targetDeviationPct: Number.isFinite(targetDev) ? targetDev : -1.0,
          earlyStallBandPct: Number.isFinite(stallBand) ? stallBand : 3.5,
        });
        signalsMap[sigKey] = {
          label: `BNF MA(${maPeriod}) Exit`,
          metric: 'bnf_ma_exit',
          fired: eRes.shouldExit,
          status: eRes.shouldExit ? 'fired' : 'approaching',
          value: eRes.deviationPct,
          threshold: eRes.targetDeviationPct,
          unit: '%',
          sma: eRes.sma,
          momentum_state: eRes.momentumState,
          exit_action: eRes.exitAction,
          timeframe: iv,
          description: eRes.reason,
        };
      } else if (baseType === 'ma_compression') {
        const rawType = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ma_comp_type', 'ema'));
        const maType: MaCompressionType = rawType === 'sma' ? 'sma' : 'ema';
        const fastPeriod = Math.max(3, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ma_comp_fast', 20)), 10) || 20);
        const slowPeriod = Math.max(fastPeriod + 2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ma_comp_slow', 50)), 10) || 50);
        const boxLookback = Math.max(3, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ma_comp_box_bars', 10)), 10) || 10);
        const maxSpreadPct = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ma_comp_max_spread_pct', 2.0));
        const maxSlowSlopePct = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ma_comp_max_slope_pct', 1.5));
        const maxPriorVolRatio = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ma_comp_max_prior_vol_ratio', 0.95));
        const minBreakoutRvol = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ma_comp_min_rvol', 1.4));
        const slBufferPct = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ma_comp_sl_buffer_pct', 0.3));
        const iv = resolveSigIv();
        const cArr = getRegimeCandles(iv, Math.max(slowPeriod + 6, boxLookback + 20));
        const mRes = computeMaCompression(cArr, sideUpper as 'LONG' | 'SHORT', 'entry', {
          maType,
          fastPeriod,
          slowPeriod,
          boxLookback,
          maxSpreadPct: Number.isFinite(maxSpreadPct) ? maxSpreadPct : 2.0,
          maxSlowSlopePct: Number.isFinite(maxSlowSlopePct) ? maxSlowSlopePct : 1.5,
          maxPriorVolRatio: Number.isFinite(maxPriorVolRatio) ? maxPriorVolRatio : 0.95,
          minBreakoutRvol: Number.isFinite(minBreakoutRvol) ? minBreakoutRvol : 1.4,
          slBufferPct: Number.isFinite(slBufferPct) ? slBufferPct : 0.3,
        });
        signalsMap[sigKey] = {
          label: `${maType.toUpperCase()}(${fastPeriod}/${slowPeriod}) Squeeze`,
          metric: 'ma_compression',
          fired: mRes.fired,
          status: mRes.fired ? 'fired' : mRes.compressed ? 'approaching' : 'blocked',
          insufficientData: !mRes.sufficientData,
          value: mRes.spreadPct,
          threshold: mRes.maxSpreadPct,
          unit: '%',
          fast_ma: mRes.fastMa,
          slow_ma: mRes.slowMa,
          spread_pct: mRes.spreadPct,
          box_high: mRes.boxHigh,
          box_low: mRes.boxLow,
          rvol: mRes.rvol,
          stage: mRes.stage,
          sl_price: mRes.slPrice,
          sl_distance_pct: mRes.slDistancePct,
          timeframe: iv,
          description: mRes.reason,
        };
      } else if (!signalsMap[sigKey]) {
        const sigFired = scannerFired && Math.abs(item.momentum) >= thresh * 1.1;
        signalsMap[sigKey] = {
          label: sigKey,
          fired: sigFired,
          value: item.momentum,
          threshold: thresh,
          unit: '%',
          description: `${sigKey}: ${item.momentum.toFixed(2)}% vs ${thresh}%`,
        };
      }
    }

    const firedSignalsList = enabledSignals.filter(k => signalsMap[k]?.fired);
    let signalsLogicPassed = scannerFired;
    if (enabledSignals.length > 0) {
      if (signalLogic === 'any') {
        signalsLogicPassed = scannerFired && firedSignalsList.length >= 1;
      } else if (signalLogic === 'combo') {
        const reqSet = new Set(requiredSignals);
        const reqList = enabledSignals.filter(k => reqSet.has(k));
        const optList = enabledSignals.filter(k => !reqSet.has(k));
        const allReqFired = reqList.every(k => signalsMap[k]?.fired);
        const anyOptFired = optList.length === 0 || optList.some(k => signalsMap[k]?.fired);
        signalsLogicPassed = scannerFired && allReqFired && anyOptFired;
      } else {
        signalsLogicPassed = scannerFired && enabledSignals.every(k => signalsMap[k]?.fired);
      }
    }

    const mtfRow = mtfRowBySymbol ? mtfRowBySymbol.get(item.symbol) : null;
    if (mtfCandidateFilterEnabled && mtfRow) {
      if (mtfSkipDivergent && mtfRow.syncState === 'divergent') {
        continue;
      }
      if (Number(mtfRow.syncScore || 0) < mtfMinScore) {
        continue;
      }
    }

    let mtfBlockReason: string | null = null;
    let candidateErValue: number | undefined;
    const erFilterEnabled = Boolean(targetConfig.er_filter_enabled);
    if (erFilterEnabled) {
      const erFilterPeriod = Math.max(2, parseInt(String(targetConfig.er_filter_period ?? 10), 10) || 10);
      const erFilterThreshold = Number(targetConfig.er_filter_min_threshold ?? 0.30);
      const erFilterDirectional = Boolean(targetConfig.er_filter_directional ?? false);
      const erFilterMode = targetConfig.er_filter_mode === 'live' ? 'live' : 'completed';
      const erHystEnabled = Boolean(targetConfig.er_hysteresis_enabled ?? false);
      const erHystDisable = Number(targetConfig.er_hysteresis_disable_threshold ?? 0.25);
      const scanIv = String(targetConfig.scan_interval || '5m');
      const erFilterCandles = ohlc.length >= erFilterPeriod + 2
        ? ohlc
        : (buildServerKlines(prices, item.symbol, SERVER_KLINE_INTERVAL_MS[scanIv] ? scanIv : '5m', Math.max(36, erFilterPeriod + 8), nowTs, item.price).candles || ohlc);
      const erRes = computeEfficiencyRatio(erFilterCandles, {
        period: erFilterPeriod,
        minThreshold: erFilterThreshold,
        directional: erFilterDirectional,
        mode: erFilterMode,
      });
      candidateErValue = erRes.sufficientData ? erRes.er : undefined;
      let erRegimeAllowed = erRes.sufficientData && erRes.er >= erRes.threshold;
      let hystState: string | undefined;
      let effDisableThr: number | undefined;
      if (erHystEnabled) {
        const hystKey = `${item.symbol}:${scanIv}:${targetConfig.strategy_label || 'base'}`;
        const prevEn = serverErHysteresisCache.get(hystKey);
        const hyst = evaluateErHysteresis(erRes, prevEn, {
          enableThreshold: erFilterThreshold,
          disableThreshold: erHystDisable,
        });
        if (erRes.sufficientData) serverErHysteresisCache.set(hystKey, hyst.enabled);
        erRegimeAllowed = erRes.sufficientData && hyst.enabled;
        hystState = hyst.state;
        effDisableThr = hyst.disableThreshold;
      }
      const dirOk = !erFilterDirectional || erRes.direction === sideUpper;
      const erPassed = erRegimeAllowed && dirOk;
      signalsMap.er_filter = {
        label: 'ER Chop Filter',
        metric: 'efficiency_ratio',
        fired: erPassed,
        rejected: erRes.sufficientData && !erPassed,
        status: !erRes.sufficientData ? 'approaching' : erPassed ? 'fired' : 'blocked',
        value: erRes.er,
        threshold: erRes.threshold,
        unit: 'ER',
        er: erRes.er,
        direction: erRes.direction,
        regime: erRes.regime,
        period: erRes.period,
        directional: erFilterDirectional,
        mode: erFilterMode,
        hysteresis_enabled: erHystEnabled,
        hysteresis_state: hystState,
        hysteresis_disable_threshold: effDisableThr,
        is_filter: true,
        timeframe: scanIv,
        description: erPassed
          ? erHystEnabled
            ? `ER ${erRes.er.toFixed(2)} ${hystState === 'HOLD_ON' ? `held ON (>${effDisableThr?.toFixed(2)})` : `>= ${erRes.threshold.toFixed(2)}`} (${erRes.regime})`
            : `ER ${erRes.er.toFixed(2)} >= ${erRes.threshold.toFixed(2)} (${erRes.regime})`
          : !dirOk && erRegimeAllowed
            ? `ER ${erRes.er.toFixed(2)} direction ${erRes.direction} opposes ${sideUpper}`
            : erHystEnabled
              ? `Chop filter (${hystState}): ER ${erRes.er.toFixed(2)} (on >= ${erRes.threshold.toFixed(2)}, off <= ${effDisableThr?.toFixed(2)})`
              : `Chop filter blocked: ER ${erRes.er.toFixed(2)} < ${erRes.threshold.toFixed(2)}`,
      };
      if (!erPassed) {
        signalsLogicPassed = false;
        mtfBlockReason = signalsMap.er_filter.description;
      }
    } else {
      const existingErKey = Object.keys(signalsMap).find((k) => k === 'efficiency_ratio' || k.startsWith('efficiency_ratio_'));
      if (existingErKey && Number.isFinite(Number(signalsMap[existingErKey]?.er))) {
        candidateErValue = Number(signalsMap[existingErKey].er);
      }
    }

    if (mtfEntryGuardEnabled && mtfRow) {
      const sState = String(mtfRow.syncState || 'divergent');
      const aligned = isLong
        ? (mtfEntryMode === 'full_sync' ? sState === 'bull_sync' : (sState === 'bull_sync' || sState === 'partial_bull'))
        : (mtfEntryMode === 'full_sync' ? sState === 'bear_sync' : (sState === 'bear_sync' || sState === 'partial_bear'));
      signalsMap.mtf_sync_guard = {
        label: 'MTF 15m/1h/4h Sync',
        fired: aligned,
        value: Number(mtfRow.syncScore || 0),
        threshold: mtfEntryMode === 'full_sync' ? 100 : 60,
        unit: '%',
        description: aligned
          ? `MTF ${mtfRow.syncLabel} (${mtfRow.syncScore}%) aligned with ${sideUpper}`
          : `MTF ${mtfRow.syncLabel} (${mtfRow.syncScore}%) does not match ${sideUpper} (${mtfEntryMode === 'full_sync' ? 'Full 3/3 required' : '2/3+ required'})`,
      };
      if (!aligned) {
        signalsLogicPassed = false;
        if (!mtfBlockReason) mtfBlockReason = signalsMap.mtf_sync_guard.description;
      }
    }

    if (mtfCorrGuardEnabled && mtfPairMatrix && mtfPairIndex && activeSymbolsForCorr.length > 0) {
      const idxA = mtfPairIndex.get(item.symbol);
      let maxAbsR = 0;
      let maxSignedR = 0;
      let worstOpenSym: string | null = null;
      if (idxA !== undefined) {
        for (const openSym of activeSymbolsForCorr) {
          if (openSym === item.symbol) continue;
          const idxB = mtfPairIndex.get(openSym);
          if (idxB === undefined) continue;
          const rVal = Number(mtfPairMatrix?.[idxA]?.[idxB]);
          if (Number.isFinite(rVal) && Math.abs(rVal) > maxAbsR) {
            maxAbsR = Math.abs(rVal);
            maxSignedR = rVal;
            worstOpenSym = openSym;
          }
        }
      }
      const corrPassed = !worstOpenSym || maxAbsR < mtfCorrMaxOverlap;
      signalsMap.mtf_corr_guard = {
        label: 'Open Position Corr Guard',
        fired: corrPassed,
        value: Number(maxAbsR.toFixed(2)),
        threshold: mtfCorrMaxOverlap,
        unit: 'r',
        description: corrPassed
          ? (worstOpenSym ? `Max overlap |r|=${maxAbsR.toFixed(2)} vs ${worstOpenSym} (< ${mtfCorrMaxOverlap})` : 'No correlated open positions')
          : `Blocked: r=${maxSignedR >= 0 ? '+' : ''}${maxSignedR.toFixed(2)} overlap with open ${worstOpenSym} (>= ${mtfCorrMaxOverlap})`,
      };
      if (!corrPassed) {
        signalsLogicPassed = false;
        if (!mtfBlockReason) mtfBlockReason = signalsMap.mtf_corr_guard.description;
      }
    }

    const mpSigKey = Object.keys(signalsMap).find((k) => k === 'momentum_pullback' || k.startsWith('momentum_pullback_'));
    const mpSigDetail = mpSigKey ? signalsMap[mpSigKey] : undefined;
    const slCalc = computeSlForCandidate(item.price, isLong, targetConfig, ohlc, decimals, mpSigDetail?.pattern_low, mpSigDetail?.pattern_high);
    const tpRatio = Number(targetConfig.tp_ratio ?? 2.0) || 2.0;

    const htfPerf = getCachedServerHtfCross(prices, item.symbol, targetConfig);
    const htfBoost = htfPerf
      ? Number(Math.min(25, Math.max(0, (htfPerf.suitability_score || 0) * 0.25)).toFixed(1))
      : 0;

    const macdBoost = macdPatternMatch ? Number(Math.min(35, macdPatternMatch.score * 0.35).toFixed(1)) : 0;
    const mtfBoost = mtfCandidateFilterEnabled && mtfRow
      ? Number(Math.min(12, Math.max(0, (Number(mtfRow.syncScore || 0) / 100) * 12)).toFixed(1))
      : 0;
    const erRankBoost = (targetConfig.er_ranking_boost_enabled !== false && candidateErValue !== undefined)
      ? Number(Math.min(10, Math.max(0, candidateErValue * 10)).toFixed(1))
      : 0;
    const weightedScoringEnabled = Boolean(targetConfig.signal_scoring_enabled);
    const weightedScore = weightedScoringEnabled
      ? computeWeightedSignalScore({
          details: signalsMap,
          direction: sideUpper,
          pctMove: Number(item.momentum || 0),
          scanPctThreshold: Number(targetConfig.scan_pct_threshold ?? 2.0),
          volume24h: Number(item.volume24h || 0),
          minVolumeUsdt: Number(targetConfig.scan_min_volume_usdt ?? 20_000_000),
          spreadPct: undefined,
          maxSpreadPct: Number(targetConfig.scan_max_spread_pct ?? 0.05),
          mtfSyncScore: Number(mtfRow?.syncScore || 0),
          minScore: Number(targetConfig.signal_min_entry_score ?? 75),
          weights: targetConfig.signal_score_weights,
        })
      : undefined;

    if (weightedScore && !weightedScore.passed) {
      signalsLogicPassed = false;
      if (!mtfBlockReason) {
        mtfBlockReason = `Weighted score ${weightedScore.total}/100 < ${weightedScore.minScore}/100 minimum`;
      }
    }

    const finalScore = weightedScore
      ? weightedScore.total
      : macdPatternMatch
        ? Math.min(100, Math.max(Number(item.score || 0) + macdBoost + mtfBoost + erRankBoost, macdPatternMatch.score))
        : Math.min(100, Number(item.score || 0) + mtfBoost + erRankBoost);

    opps.push({
      symbol: item.symbol,
      pct: item.momentum,
      momentum: item.momentum,
      dir: isLong ? 'long' : 'short',
      direction: isLong ? 'long' : 'short',
      vol: item.volume24h,
      volume_usdt: item.volume24h,
      score: finalScore,
      price: item.price,
      volume_rank: rank++,
      history: item.history,
      ...(candidateErValue !== undefined ? { er_value: candidateErValue } : {}),
      ...(weightedScore ? { weighted_score: weightedScore } : {}),
      sl_dist_pct: slCalc.slDistPct,
      raw_sl_dist_pct: slCalc.rawSlDistPct,
      sl_price: slCalc.slPrice,
      prospect_rr: Number((tpRatio / Math.max(0.05, slCalc.slDistPct)).toFixed(2)),
      score_breakdown: {
        momentum: parseFloat((Math.abs(item.momentum) * 10).toFixed(1)),
        volatility: item.volatility,
        trend: item.trend * 10,
        htf_ema_cross: htfBoost,
        ...(macdPatternMatch ? { macd_pattern: macdBoost } : {}),
        ...(mtfBoost > 0 ? { mtf_sync: mtfBoost } : {}),
        ...(erRankBoost > 0 ? { efficiency_ratio: erRankBoost } : {}),
      },
      ...(macdPatternMatch ? { macd_pattern: macdPatternMatch } : {}),
      ...(mtfRow ? {
        mtf_sync: {
          syncState: mtfRow.syncState,
          syncLabel: mtfRow.syncLabel,
          syncScore: mtfRow.syncScore,
          compositeScore: mtfRow.compositeScore,
        },
      } : {}),
      htf_ema_cross_perf: htfPerf,
      lastUpdate: Date.now(),
      signalResult: {
        allFired: signalsLogicPassed,
        scannerFired,
        firedSignals: enabledSignals.length > 0 ? firedSignalsList : (scannerFired ? ['momentum_pct'] : []),
        reason: signalsLogicPassed
          ? 'All entry conditions satisfied'
          : mtfBlockReason
          ? mtfBlockReason
          : !scannerFired
          ? `Velocity ${Math.abs(item.momentum).toFixed(2)}% below ${thresh}% threshold`
          : `Awaiting signal confirmation (${firedSignalsList.length}/${enabledSignals.length} hit)`,
        signals: signalsMap,
      },
    });
  }
  if (isMacdRankingEnabled) {
    opps.sort((a, b) => {
      const aHas = a.macd_pattern ? 1 : 0;
      const bHas = b.macd_pattern ? 1 : 0;
      if (bHas !== aHas) return bHas - aHas;
      const aScore = a.macd_pattern?.score ?? 0;
      const bScore = b.macd_pattern?.score ?? 0;
      if (bScore !== aScore) return bScore - aScore;
      const aBars = a.macd_pattern?.barsAgo ?? 999;
      const bBars = b.macd_pattern?.barsAgo ?? 999;
      if (aBars !== bBars) return aBars - bBars;
      return Number(b.score || 0) - Number(a.score || 0);
    });
    if (isMacdDiscovery) {
      const offset = Math.max(0, Number(targetConfig.watchlist_offset || 0));
      const watchlistSize = Math.max(1, Number(targetConfig.watchlist_size || 25));
      return opps.slice(offset, offset + watchlistSize);
    }
  }
  return opps;
}
