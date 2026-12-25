import { AdaptiveRiskTracker } from '../backend/node/src/engine/adaptive-risk.util';
import { computeEfficiencyRatio, computeNoiseBand } from '../backend/node/src/engine/efficiency-noise.util';
import {
  evaluateErHysteresis,
  computeADX,
  computeChoppinessIndex,
  computeEmaSlope,
  computeAtrPercentile,
  computeRelativeVolume,
  computeMomentumPullback,
  computeAtrSwingStop,
  computeVwapFilter,
} from '../backend/node/src/engine/regime-pullback.util';
import { PriceInfo, parseIntervalMs, sampleTradeCandles } from './market-math';
import {
  BoundedRejectionBuffer,
  MAX_RECENT_REJECTIONS,
  MAX_RECENT_SIGNAL_MISSES,
} from '../backend/node/src/engine/backtest-parity.util';

export async function executeLightweightBacktest(
  body: any,
  deps: { stateConfig: any; prices: Map<string, PriceInfo> },
  options?: { onProgress?: (ev: any) => void; signal?: AbortSignal },
) {
  const { stateConfig, prices } = deps;
  const startMs = Date.now();
  const onProgress = options?.onProgress;
  const signal = options?.signal;
  let lastEmitMs = 0;

  const checkAborted = () => {
    if (signal?.aborted) {
      const err = new Error('Backtest cancelled');
      err.name = 'AbortError';
      throw err;
    }
  };

  const emitProgress = (ev: any, force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastEmitMs < 150) return;
    lastEmitMs = now;
    try {
      onProgress(ev);
    } catch {
      // Ignore stream listener errors
    }
  };

  const cfg = { ...(stateConfig || {}), ...(body?.config || {}) };
  const scanInterval = String(body?.scanInterval || cfg.scan_interval || '5m');
  const intervalMs = parseIntervalMs(scanInterval);
  const reqStartTs = Number.isFinite(Number(body?.startTs)) && Number(body?.startTs) > 0 ? Number(body?.startTs) : null;
  const reqEndTs = Number.isFinite(Number(body?.endTs)) && Number(body?.endTs) > 0 ? Number(body?.endTs) : null;
  const includeTradeCandles = body?.includeTradeCandles !== false;
  const derivedDays = reqStartTs && reqEndTs && reqEndTs > reqStartTs
    ? Math.max(1, Math.ceil((reqEndTs - reqStartTs) / 86_400_000))
    : null;
  const days = Math.min(Math.max(Number(body?.days) || derivedDays || 14, 1), 730);
  const startingBalance = Math.max(Number(body?.startingBalance) || 10000, 10);
  const rawSymbols = Array.isArray(body?.symbols) && body.symbols.length > 0
    ? body.symbols
    : (Array.isArray(cfg.symbols) && cfg.symbols.length > 0 ? cfg.symbols : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT']);
  const symbols: string[] = Array.from(
    new Set<string>(
      rawSymbols
        .map((s: any) => String(s || '').trim().toUpperCase())
        .filter((s: string) => s.endsWith('USDT')),
    ),
  ).slice(0, 50);
  if (symbols.length === 0) symbols.push('BTCUSDT', 'ETHUSDT', 'SOLUSDT');

  const barsTarget = Math.min(2400, Math.max(80, Math.round((days * 86_400_000) / intervalMs)));
  const nowTs = reqEndTs || Date.now();
  const startTs = reqStartTs
    ? Math.min(reqStartTs - Math.min(20, Math.floor(barsTarget / 4)) * intervalMs, nowTs - barsTarget * intervalMs)
    : (nowTs - barsTarget * intervalMs);

  emitProgress({
    phase: 'fetching',
    pct: 2,
    symbol: symbols[0],
    symbolsDone: 0,
    symbolsTotal: symbols.length,
    barsProcessed: 0,
    barsTotal: barsTarget,
    tradesClosed: 0,
    openPositions: 0,
    runningPnl: 0,
    elapsedMs: Date.now() - startMs,
    etaMs: null,
  }, true);

  const symbolCandles = new Map<string, Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>>();
  for (let sIdx = 0; sIdx < symbols.length; sIdx++) {
    checkAborted();
    const sym = symbols[sIdx];
    const pInfo = prices.get(sym);
    const seedPrice = pInfo?.price || (sym.includes('BTC') ? 68000 : sym.includes('ETH') ? 3400 : sym.includes('SOL') ? 165 : sym.includes('BNB') ? 590 : 1.25);
    let seed = 2166136261;
    const keyStr = `${sym}:${scanInterval}:${days}`;
    for (let k = 0; k < keyStr.length; k++) {
      seed ^= keyStr.charCodeAt(k);
      seed = Math.imul(seed, 16777619);
    }
    const rand = () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const volScale = Math.min(0.025, Math.max(0.0025, Math.sqrt(intervalMs / 300_000) * 0.0045));
    const candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }> = new Array(barsTarget);
    let price = seedPrice * (0.94 + rand() * 0.12);
    let drift = 0;
    const dec = price >= 100 ? 2 : price >= 1 ? 3 : 5;
    for (let i = 0; i < barsTarget; i++) {
      if (i % 18 === 0) drift = (rand() - 0.49) * volScale * 0.6;
      const open = price;
      const move = drift + (rand() - 0.5) * volScale * 2;
      const close = Math.max(1e-6, Number((open * (1 + move)).toFixed(dec)));
      const wickUp = Math.abs((rand() * volScale) * 0.8);
      const wickDn = Math.abs((rand() * volScale) * 0.8);
      const high = Number((Math.max(open, close) * (1 + wickUp)).toFixed(dec));
      const low = Math.max(1e-6, Number((Math.min(open, close) * (1 - wickDn)).toFixed(dec)));
      candles[i] = {
        time: startTs + i * intervalMs,
        open,
        high,
        low,
        close,
        volume: Math.round(500 + rand() * 8000),
      };
      price = close;
    }
    symbolCandles.set(sym, candles);

    const fetchPct = Math.max(4, Math.min(35, Math.round(((sIdx + 1) / symbols.length) * 35)));
    emitProgress({
      phase: 'fetching',
      pct: fetchPct,
      symbol: sym,
      symbolsDone: sIdx + 1,
      symbolsTotal: symbols.length,
      barsProcessed: 0,
      barsTotal: barsTarget,
      tradesClosed: 0,
      openPositions: 0,
      runningPnl: 0,
      elapsedMs: Date.now() - startMs,
      etaMs: null,
    }, sIdx === symbols.length - 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  const warmup = Math.min(20, Math.floor(barsTarget / 4));
  const simBars = Math.max(1, barsTarget - warmup);
  const simStartMs = Date.now();
  let lastYieldMs = simStartMs;

  let balance = startingBalance;
  let peakBalance = startingBalance;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  let totalFees = 0;

  const baseRiskPct = Math.min(10, Math.max(0.1, Number(cfg.risk_pct_per_trade) || 1.0));
  const slPct = Math.min(8, Math.max(0.2, Number(cfg.sl_distance_pct) || 0.8)) / 100;
  const tpRatio = Math.min(10, Math.max(0.5, Number(cfg.tp_ratio) || 2.0));
  const maxOpen = Math.min(10, Math.max(1, Number(cfg.max_open_trades) || 3));
  const entrySide = String(cfg.entry_side || 'both').toLowerCase();
  const useGlobalScanner = body?.useGlobalScanner !== undefined ? Boolean(body.useGlobalScanner) : (cfg.global_scanner_enabled !== false);
  const feeRate = 0.0004;
  const adaptiveTracker = new AdaptiveRiskTracker({ ...cfg, risk_pct_per_trade: baseRiskPct });

  const btEnabledSignals: string[] = Array.isArray(cfg.enabled_signals) ? cfg.enabled_signals : [];
  const btExitSignals: string[] = Array.isArray(cfg.exit_signals) ? cfg.exit_signals : [];
  const btSigParams: Record<string, any> = (cfg.signal_params && typeof cfg.signal_params === 'object') ? cfg.signal_params : {};
  const btNoiseBandKey = btEnabledSignals.find((s) => s === 'noise_band' || s.startsWith('noise_band_'));
  const btNoiseBandExitKey = btExitSignals.find((s) => s === 'noise_band' || s.startsWith('noise_band_'));
  const btErSigKey = btEnabledSignals.find((s) => s === 'efficiency_ratio' || s.startsWith('efficiency_ratio_'));
  const btMpKey = btEnabledSignals.find((s) => s === 'momentum_pullback' || s.startsWith('momentum_pullback_'));
  const btAdxKey = btEnabledSignals.find((s) => s === 'adx' || s.startsWith('adx_'));
  const btChopKey = btEnabledSignals.find((s) => s === 'choppiness' || s.startsWith('choppiness_'));
  const btSlopeKey = btEnabledSignals.find((s) => s === 'ema_slope' || s.startsWith('ema_slope_'));
  const btAtrPctKey = btEnabledSignals.find((s) => s === 'atr_percentile' || s.startsWith('atr_percentile_'));
  const btRvolKey = btEnabledSignals.find((s) => s === 'relative_volume' || s.startsWith('relative_volume_'));
  const btVwapKey = btEnabledSignals.find((s) => s === 'vwap_filter' || s.startsWith('vwap_filter_'));

  const btErFilterEnabled = Boolean(cfg.er_filter_enabled);
  const btErHystEnabled = Boolean(cfg.er_hysteresis_enabled);
  const btErHystDisable = Number(cfg.er_hysteresis_disable_threshold ?? 0.25);
  const btErHystMap = new Map<string, boolean>();
  const btErPeriod = Math.max(2, parseInt(String(
    btErSigKey
      ? (btSigParams[`${btErSigKey}_er_period`] ?? btSigParams.er_period ?? 10)
      : (cfg.er_filter_period ?? 10),
  ), 10) || 10);
  const btErThreshold = Number(
    btErSigKey
      ? (btSigParams[`${btErSigKey}_er_min_threshold`] ?? btSigParams.er_min_threshold ?? 0.35)
      : (cfg.er_filter_min_threshold ?? 0.30),
  );
  const btErDirectional = btErSigKey
    ? (btSigParams[`${btErSigKey}_er_directional`] ?? btSigParams.er_directional ?? true) !== false
    : Boolean(cfg.er_filter_directional ?? false);
  const btNbAnchor = (btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_anchor`] ?? btSigParams.noise_band_anchor ?? 'day_open') as any;
  const btNbLookback = Math.max(3, parseInt(String(btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_lookback`] ?? btSigParams.noise_band_lookback ?? 14), 10) || 14);
  const btNbMult = Number(btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_multiplier`] ?? btSigParams.noise_band_multiplier ?? 1.0);
  const btNbVolMethod = (btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_vol_method`] ?? btSigParams.noise_band_vol_method ?? 'avg_abs_move') as any;
  const btNbMode = (btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_mode`] ?? btSigParams.noise_band_mode ?? 'close_break') as any;
  const btNbMaxExp = Number(btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_max_expansion_pct`] ?? btSigParams.noise_band_max_expansion_pct ?? 0);

  const btTimeStopEnabled = Boolean(cfg.time_stop_enabled);
  const btTimeStopCandles = Math.max(1, Number(cfg.time_stop_candles ?? 12));
  const btTimeStopMinMfeR = Math.max(0, Number(cfg.time_stop_min_mfe_r ?? 0.5));
  const btUseAtrSwingSl = String(cfg.sl_type || 'pct') === 'atr_swing';
  const btTpMode = String(cfg.tp_mode || 'fixed').toLowerCase();
  const btUseRrSeq = (btTpMode === 'exp_rr_seq' || btTpMode === 'exp_rr_seq_switch')
    && Array.isArray(cfg.live_rr_sequence) && Array.isArray(cfg.exit_rr_sequence);
  const btLiveRrSeq: number[] = btUseRrSeq ? cfg.live_rr_sequence.map(Number) : [];
  const btExitRrSeq: number[] = btUseRrSeq ? cfg.exit_rr_sequence.map(Number) : [];
  const btTrailingEnabled = cfg.trailing_stop_enabled === true || String(cfg.sl_type || '').toLowerCase() === 'trailing';
  const btTrailingType = String(cfg.trailing_stop_type || 'pct').toLowerCase();
  const btTrailingDistPct = Math.max(0, Number(cfg.trailing_stop_distance_pct ?? 1));
  const btTrailingRr = Math.max(0, Number(cfg.trailing_stop_rr ?? 1));
  const btTrailingActRr = Math.max(0, Number(cfg.trailing_activation_rr ?? 0));
  const btTotalSlGuardUsdt = Number(cfg.total_sl_guard_usdt ?? 0);

  const activePositions = new Map<string, any>();
  const closedTrades: any[] = [];
  const equityCurve: Array<{ timestamp: number; balance: number; equity: number; drawdown: number; drawdownPct: number }> = [];
  const eqStep = Math.max(1, Math.floor(simBars / 100));
  const entryFunnel = {
    barsEvaluated: 0,
    scannerBlocked: 0,
    tradingWindowBlocked: 0,
    frequencyCapBlocked: 0,
    totalSlGuardBlocked: 0,
    totalRiskCeilingBlocked: 0,
    maxOpenTradesBlocked: 0,
    cooldownBlocked: 0,
    afterOpportunityBlocked: 0,
    signalBlocked: 0,
    mtfSyncBlocked: 0,
    mtfCorrBlocked: 0,
    signalScoreBlocked: 0,
    equityDepletedBlocked: 0,
    slBoundsBlocked: 0,
    feeDragBlocked: 0,
    sizingBlocked: 0,
    entriesOpened: 0,
  };
  const exitEvents = {
    slHits: 0,
    slBreakevenHits: 0,
    tpHits: 0,
    timeStopHits: 0,
    exitSignalCloses: 0,
    exitSignalSlLocks: 0,
    forceCloses: 0,
  };
  const recentRejections = new BoundedRejectionBuffer(MAX_RECENT_REJECTIONS);
  const recentSignalMisses = new BoundedRejectionBuffer(MAX_RECENT_SIGNAL_MISSES);

  emitProgress({
    phase: 'simulating',
    pct: 36,
    symbolsDone: symbols.length,
    symbolsTotal: symbols.length,
    barsProcessed: 0,
    barsTotal: simBars,
    tradesClosed: 0,
    openPositions: 0,
    runningPnl: 0,
    elapsedMs: simStartMs - startMs,
    etaMs: null,
  }, true);

  for (let i = warmup; i < barsTarget; i++) {
    let unrealized = 0;
    const barTs = startTs + i * intervalMs;

    for (const sym of symbols) {
      const candles = symbolCandles.get(sym)!;
      const c = candles[i];
      const pos = activePositions.get(sym);

      if (pos) {
        const initRiskDist = Math.max(1e-8, Math.abs(pos.entryPrice - pos.initialSl));
        const barFavDist = pos.direction === 'LONG' ? (c.high - pos.entryPrice) : (pos.entryPrice - c.low);
        const barMfeR = barFavDist / initRiskDist;
        if (barMfeR > (pos.maxMfeR ?? 0)) pos.maxMfeR = barMfeR;

        let closed = false;
        let exitPrice = c.close;
        let exitReason = '';
        if (pos.direction === 'LONG') {
          if (c.low <= pos.sl) {
            closed = true;
            exitPrice = pos.sl;
            exitReason = pos.sl >= pos.entryPrice ? 'STOP_LOSS_BREAKEVEN' : 'SL_HIT';
          } else if (!btUseRrSeq && c.high >= pos.tp) {
            closed = true;
            exitPrice = pos.tp;
            exitReason = 'TP_HIT';
          }
        } else {
          if (c.high >= pos.sl) {
            closed = true;
            exitPrice = pos.sl;
            exitReason = pos.sl <= pos.entryPrice ? 'STOP_LOSS_BREAKEVEN' : 'SL_HIT';
          } else if (!btUseRrSeq && c.low <= pos.tp) {
            closed = true;
            exitPrice = pos.tp;
            exitReason = 'TP_HIT';
          }
        }

        // Apply RR ladder ratchets & trailing stop after intrabar stop check (matches BacktestService)
        if (!closed) {
          if (btUseRrSeq) {
            for (let k = 0; k < btLiveRrSeq.length; k++) {
              if (pos.maxMfeR >= btLiveRrSeq[k]) {
                const lockR = Number.isFinite(btExitRrSeq[k]) ? btExitRrSeq[k] : 0;
                const newSl = pos.direction === 'LONG'
                  ? pos.entryPrice + lockR * initRiskDist
                  : pos.entryPrice - lockR * initRiskDist;
                if (pos.direction === 'LONG' && newSl > pos.sl) pos.sl = newSl;
                else if (pos.direction === 'SHORT' && newSl < pos.sl) pos.sl = newSl;
              }
            }
          }

          if (btTrailingEnabled && (btTrailingActRr > 0 ? pos.maxMfeR >= btTrailingActRr : pos.maxMfeR > 0)) {
            const peakPrice = pos.direction === 'LONG'
              ? Math.max(c.high, pos.entryPrice + initRiskDist * pos.maxMfeR)
              : Math.min(c.low, pos.entryPrice - initRiskDist * pos.maxMfeR);
            const trailSl = btTrailingType === 'rr'
              ? (pos.direction === 'LONG' ? peakPrice - initRiskDist * btTrailingRr : peakPrice + initRiskDist * btTrailingRr)
              : (pos.direction === 'LONG' ? peakPrice * (1 - btTrailingDistPct / 100) : peakPrice * (1 + btTrailingDistPct / 100));
            const beOk = btTrailingActRr > 0 || (pos.direction === 'LONG' ? trailSl >= pos.entryPrice : trailSl <= pos.entryPrice);
            if (beOk) {
              if (pos.direction === 'LONG' && trailSl > pos.sl) pos.sl = trailSl;
              else if (pos.direction === 'SHORT' && trailSl < pos.sl) pos.sl = trailSl;
            }
          }

          const isBeOrBetter = pos.direction === 'LONG' ? pos.sl >= pos.entryPrice : pos.sl <= pos.entryPrice;
          pos.activeRiskUsdt = isBeOrBetter ? 0 : Math.min(pos.riskUsdt, Math.abs(pos.entryPrice - pos.sl) * pos.qty);
        }

        if (!closed && btTimeStopEnabled && (i - pos.entryIndex) >= btTimeStopCandles && (pos.maxMfeR ?? 0) < btTimeStopMinMfeR) {
          closed = true;
          exitPrice = c.close;
          exitReason = 'TIME_STOP_MFE';
        }
        if (!closed && btNoiseBandExitKey && i >= btNbLookback + 2) {
          const nbExit = computeNoiseBand(candles.slice(Math.max(0, i - Math.max(btNbLookback + 8, 60)), i + 1), {
            anchor: btNbAnchor,
            lookback: btNbLookback,
            multiplier: btNbMult,
            volMethod: btNbVolMethod,
            mode: btNbMode,
            purpose: 'exit',
            positionSide: pos.direction,
          });
          if (nbExit.fired) {
            closed = true;
            exitPrice = c.close;
            exitReason = 'NOISE_BAND_EXIT';
          }
        }

        if (closed) {
          const gross = pos.direction === 'LONG' ? (exitPrice - pos.entryPrice) * pos.qty : (pos.entryPrice - exitPrice) * pos.qty;
          const fee = (pos.entryPrice * pos.qty + exitPrice * pos.qty) * feeRate;
          totalFees += fee;
          const netPnl = gross - fee;
          balance += netPnl;
          const notional = Math.max(1e-6, pos.entryPrice * pos.qty);
          const pnlPct = (netPnl / notional) * 100;
          const rr = pos.riskUsdt > 0 ? netPnl / pos.riskUsdt : 0;
          const sliceStart = Math.max(0, pos.entryIndex - 8);
          const sliceEnd = Math.min(candles.length, i + 4);

          closedTrades.push({
            id: pos.id,
            symbol: sym,
            strategy_label: cfg.strategy_label || 'Momentum Strategy',
            direction: pos.direction,
            entry_price: pos.entryPrice,
            exit_price: exitPrice,
            initial_sl: pos.sl,
            tp_price: pos.tp,
            entry_ts: pos.entryTs,
            exit_ts: c.time,
            holding_duration_ms: Math.max(intervalMs, c.time - pos.entryTs),
            qty: Number(pos.qty.toFixed(4)),
            pnl: Number(netPnl.toFixed(2)),
            pnl_pct: Number(pnlPct.toFixed(2)),
            realized_fee: Number(fee.toFixed(4)),
            rr: Number(rr.toFixed(2)),
            max_rr: Number((pos.maxMfeR ?? 0).toFixed(2)),
            exit_reason: exitReason,
            risk_scaling_mode: pos.riskScalingMode,
            risk_multiplier: pos.riskMultiplier,
            risk_step: pos.riskStep,
            regime_state: pos.regimeState,
            martingale_multiplier: pos.riskMultiplier && pos.riskMultiplier !== 1 ? pos.riskMultiplier : undefined,
            martingale_step: pos.riskStep || undefined,
            martingale_threshold_reset: pos.martingaleThresholdReset || undefined,
            candles: includeTradeCandles ? sampleTradeCandles(candles, sliceStart, sliceEnd, 60) : undefined,
          });
          adaptiveTracker.recordClosedTrade(netPnl, rr, pos.martingaleThresholdReset);
          if (exitReason === 'SL_HIT') exitEvents.slHits++;
          else if (exitReason === 'STOP_LOSS_BREAKEVEN') exitEvents.slBreakevenHits++;
          else if (exitReason === 'TP_HIT') exitEvents.tpHits++;
          else if (exitReason === 'TIME_STOP_MFE') exitEvents.timeStopHits++;
          else if (exitReason === 'NOISE_BAND_EXIT') exitEvents.exitSignalCloses++;
          activePositions.delete(sym);
        } else {
          unrealized += pos.direction === 'LONG' ? (c.close - pos.entryPrice) * pos.qty : (pos.entryPrice - c.close) * pos.qty;
        }
      } else if (
        i >= warmup &&
        (reqStartTs === null || c.time >= reqStartTs) &&
        (reqEndTs === null || c.time <= reqEndTs)
      ) {
        entryFunnel.barsEvaluated++;
        if (activePositions.size >= maxOpen) {
          entryFunnel.maxOpenTradesBlocked++;
          recentRejections.push({
            ts: c.time,
            symbol: sym,
            gate: 'max_open_trades',
            reason: 'Max open trades cap',
            detail: `${activePositions.size}/${maxOpen} open`,
          });
          continue;
        }
        let triggerLong = false;
        let triggerShort = false;
        let mpPatternLow: number | undefined;
        let mpPatternHigh: number | undefined;

        if (btMpKey) {
          const mpRes = computeMomentumPullback(candles, {
            impulseLookback: Number(btSigParams[`${btMpKey}_mp_impulse_lookback`] ?? btSigParams.mp_impulse_lookback ?? 20),
            emaPeriod: Number(btSigParams[`${btMpKey}_mp_ema_period`] ?? btSigParams.mp_ema_period ?? 20),
            pullbackMinBars: Number(btSigParams[`${btMpKey}_mp_pullback_min_bars`] ?? btSigParams.mp_pullback_min_bars ?? 2),
            pullbackMaxBars: Number(btSigParams[`${btMpKey}_mp_pullback_max_bars`] ?? btSigParams.mp_pullback_max_bars ?? 8),
            requireVolContraction: (btSigParams[`${btMpKey}_mp_require_vol_contraction`] ?? btSigParams.mp_require_vol_contraction ?? true) !== false,
            requireTriggerVolExpansion: (btSigParams[`${btMpKey}_mp_require_trigger_vol_expansion`] ?? btSigParams.mp_require_trigger_vol_expansion ?? true) !== false,
            maxEmaAtrDist: Number(btSigParams[`${btMpKey}_mp_max_ema_atr_dist`] ?? btSigParams.mp_max_ema_atr_dist ?? 2.0),
            atrPeriod: Number(btSigParams[`${btMpKey}_mp_atr_period`] ?? btSigParams.mp_atr_period ?? 14),
            endIdx: i,
          });
          triggerLong = mpRes.fired && mpRes.side === 'LONG' && (entrySide === 'both' || entrySide === 'long');
          triggerShort = mpRes.fired && mpRes.side === 'SHORT' && (entrySide === 'both' || entrySide === 'short');
          mpPatternLow = mpRes.patternLow;
          mpPatternHigh = mpRes.patternHigh;
        } else if (btNoiseBandKey && i >= btNbLookback + 2) {
          const nbWindow = candles.slice(Math.max(0, i - Math.max(btNbLookback + 8, 96)), i + 1);
          const nbRes = computeNoiseBand(nbWindow, {
            anchor: btNbAnchor,
            lookback: btNbLookback,
            multiplier: btNbMult,
            volMethod: btNbVolMethod,
            mode: btNbMode,
            maxExpansionPct: btNbMaxExp,
            purpose: 'entry',
          });
          triggerLong = nbRes.fired && nbRes.side === 'LONG' && (entrySide === 'both' || entrySide === 'long');
          triggerShort = nbRes.fired && nbRes.side === 'SHORT' && (entrySide === 'both' || entrySide === 'short');
        } else {
          let fastSum = 0;
          let slowSum = 0;
          for (let k = i - 4; k <= i; k++) fastSum += candles[k].close;
          for (let k = i - 14; k <= i; k++) slowSum += candles[k].close;
          const fastMa = fastSum / 5;
          const slowMa = slowSum / 15;
          const prevFast = (fastSum - c.close + candles[i - 5].close) / 5;
          const prevSlow = (slowSum - c.close + candles[i - 15].close) / 15;
          const lookbackMovePct = Math.abs((c.close - candles[i - 3].close) / Math.max(1e-6, candles[i - 3].close)) * 100;
          const gateThreshold = Math.min(1.5, (Number(cfg.scan_pct_threshold) || 1.2) * 0.35);
          const gatePass = !useGlobalScanner || lookbackMovePct >= gateThreshold;
          if (!gatePass) {
            entryFunnel.scannerBlocked++;
            recentRejections.push({
              ts: c.time,
              symbol: sym,
              gate: 'scanner',
              reason: 'Scanner velocity gate',
              detail: `${lookbackMovePct.toFixed(2)}% < ${gateThreshold.toFixed(2)}%`,
            });
            continue;
          }

          triggerLong = gatePass && prevFast <= prevSlow && fastMa > slowMa && (entrySide === 'both' || entrySide === 'long');
          triggerShort = gatePass && prevFast >= prevSlow && fastMa < slowMa && (entrySide === 'both' || entrySide === 'short');
        }

        if ((btErFilterEnabled || btErSigKey) && i >= btErPeriod + 2 && (btErHystEnabled || triggerLong || triggerShort)) {
          const erRes = computeEfficiencyRatio(candles.slice(Math.max(0, i - btErPeriod - 3), i + 1), {
            period: btErPeriod,
            minThreshold: btErThreshold,
            directional: btErDirectional,
            mode: 'completed',
          });
          let erRegimeOk = erRes.sufficientData && erRes.er >= erRes.threshold;
          if (btErHystEnabled) {
            const hyst = evaluateErHysteresis(erRes, btErHystMap.get(sym), {
              enableThreshold: btErThreshold,
              disableThreshold: btErHystDisable,
            });
            if (erRes.sufficientData) btErHystMap.set(sym, hyst.enabled);
            erRegimeOk = erRes.sufficientData && hyst.enabled;
          }
          if (triggerLong || triggerShort) {
            const intendedSide = triggerLong ? 'LONG' : 'SHORT';
            const erOk = erRegimeOk && (!btErDirectional || erRes.direction === intendedSide);
            if (!erOk) { triggerLong = false; triggerShort = false; }
          }
        }

        if ((triggerLong || triggerShort) && btRvolKey) {
          const rv = computeRelativeVolume(candles, {
            period: Number(btSigParams[`${btRvolKey}_rvol_period`] ?? btSigParams.rvol_period ?? 20),
            minMultiplier: Number(btSigParams[`${btRvolKey}_rvol_min_multiplier`] ?? btSigParams.rvol_min_multiplier ?? 1.3),
            endIdx: i,
          });
          if (!rv.sufficientData || !rv.fired) { triggerLong = false; triggerShort = false; }
        }
        if ((triggerLong || triggerShort) && btChopKey) {
          const ch = computeChoppinessIndex(candles, {
            period: Number(btSigParams[`${btChopKey}_chop_period`] ?? btSigParams.chop_period ?? 14),
            maxThreshold: Number(btSigParams[`${btChopKey}_chop_max_threshold`] ?? btSigParams.chop_max_threshold ?? 45),
            endIdx: i,
          });
          if (!ch.sufficientData || !ch.fired) { triggerLong = false; triggerShort = false; }
        }
        if ((triggerLong || triggerShort) && btSlopeKey) {
          const slp = computeEmaSlope(candles, {
            period: Number(btSigParams[`${btSlopeKey}_ema_slope_period`] ?? btSigParams.ema_slope_period ?? 50),
            lookback: Number(btSigParams[`${btSlopeKey}_ema_slope_lookback`] ?? btSigParams.ema_slope_lookback ?? 3),
            minSlopePct: Number(btSigParams[`${btSlopeKey}_ema_slope_min_pct`] ?? btSigParams.ema_slope_min_pct ?? 0.05),
            endIdx: i,
          });
          const intendedSide = triggerLong ? 'LONG' : 'SHORT';
          if (!slp.sufficientData || slp.direction !== intendedSide) { triggerLong = false; triggerShort = false; }
        }
        if ((triggerLong || triggerShort) && btAdxKey) {
          const adx = computeADX(candles, {
            period: Number(btSigParams[`${btAdxKey}_adx_period`] ?? btSigParams.adx_period ?? 14),
            minThreshold: Number(btSigParams[`${btAdxKey}_adx_min_threshold`] ?? btSigParams.adx_min_threshold ?? 23),
            directional: Boolean(btSigParams[`${btAdxKey}_adx_directional`] ?? btSigParams.adx_directional ?? false),
            endIdx: i,
          });
          const intendedSide = triggerLong ? 'LONG' : 'SHORT';
          if (!adx.sufficientData || !adx.fired || (adx.directional && adx.direction !== intendedSide)) {
            triggerLong = false; triggerShort = false;
          }
        }
        if ((triggerLong || triggerShort) && btAtrPctKey) {
          const ap = computeAtrPercentile(candles, {
            period: Number(btSigParams[`${btAtrPctKey}_atr_pct_period`] ?? btSigParams.atr_pct_period ?? 14),
            lookback: Number(btSigParams[`${btAtrPctKey}_atr_pct_lookback`] ?? btSigParams.atr_pct_lookback ?? 100),
            minPct: Number(btSigParams[`${btAtrPctKey}_atr_pct_min`] ?? btSigParams.atr_pct_min ?? 30),
            maxPct: Number(btSigParams[`${btAtrPctKey}_atr_pct_max`] ?? btSigParams.atr_pct_max ?? 90),
            endIdx: i,
          });
          if (!ap.sufficientData || !ap.inBand) { triggerLong = false; triggerShort = false; }
        }
        if ((triggerLong || triggerShort) && btVwapKey) {
          const vAnchor = String(btSigParams[`${btVwapKey}_vwap_anchor`] ?? btSigParams.vwap_anchor ?? 'utc_day') === 'rolling' ? 'rolling' : 'utc_day';
          const vRp = Number(btSigParams[`${btVwapKey}_vwap_rolling_period`] ?? btSigParams.vwap_rolling_period ?? 50);
          const vRawMode = String(btSigParams[`${btVwapKey}_vwap_mode`] ?? btSigParams.vwap_mode ?? 'trend_side');
          const vMode = vRawMode === 'band_pullback' || vRawMode === 'reclaim' ? vRawMode : 'trend_side';
          const vMaxDist = Number(btSigParams[`${btVwapKey}_vwap_max_dist_pct`] ?? btSigParams.vwap_max_dist_pct ?? (vMode === 'band_pullback' ? 1.5 : 0));
          const intendedSide = triggerLong ? 'LONG' : 'SHORT';
          const vw = computeVwapFilter(candles, intendedSide, {
            anchor: vAnchor,
            rollingPeriod: vRp,
            filterMode: vMode,
            maxDistPct: vMaxDist,
            endIdx: i,
          });
          if (!vw.sufficientData || !vw.fired) { triggerLong = false; triggerShort = false; }
        }

        if (triggerLong || triggerShort) {
          const decision = adaptiveTracker.getNextDecision();
          const riskUsdt = Math.max(1, balance * (decision.effectiveRiskPct / 100));
          let openSlRiskUsdt = 0;
          for (const openPos of activePositions.values()) openSlRiskUsdt += openPos.activeRiskUsdt ?? openPos.riskUsdt ?? 0;
          const direction = triggerLong ? 'LONG' : 'SHORT';
          if (btTotalSlGuardUsdt > 0 && openSlRiskUsdt >= btTotalSlGuardUsdt) {
            entryFunnel.totalSlGuardBlocked++;
            recentRejections.push({
              ts: c.time,
              symbol: sym,
              direction,
              gate: 'total_sl_guard',
              reason: 'Total SL guard USDT',
              detail: `$${openSlRiskUsdt.toFixed(2)} >= $${btTotalSlGuardUsdt}`,
            });
            continue;
          }
          const totalRiskPctIfOpened = balance > 0 ? ((openSlRiskUsdt + riskUsdt) / balance) * 100 : 0;
          if (decision.effectiveMaxTotalRiskPct > 0 && totalRiskPctIfOpened > decision.effectiveMaxTotalRiskPct + 0.0001) {
            entryFunnel.totalRiskCeilingBlocked++;
            recentRejections.push({
              ts: c.time,
              symbol: sym,
              direction,
              gate: 'total_risk_ceiling',
              reason: 'Max total risk % cap',
              detail: `${totalRiskPctIfOpened.toFixed(2)}% > ${decision.effectiveMaxTotalRiskPct}%`,
            });
            continue;
          }
          const entryPrice = c.close;
          let slDist = Math.max(1e-6, entryPrice * slPct);
          let sl = Number((direction === 'LONG' ? entryPrice - slDist : entryPrice + slDist).toFixed(entryPrice >= 100 ? 2 : 4));
          if (btUseAtrSwingSl) {
            const atrStop = computeAtrSwingStop(entryPrice, direction, candles, {
              atrPeriod: Number(cfg.sl_atr_period ?? 14),
              swingLookback: Number(cfg.sl_lookback_period ?? 8),
              bufferAtr: Number(cfg.sl_atr_buffer_mult ?? 0.2),
              minAtr: Number(cfg.sl_min_atr ?? 1.2),
              maxAtr: Number(cfg.sl_max_atr ?? 2.5),
              outOfBoundsAction: String(cfg.sl_out_of_bounds_action || 'clamp').toLowerCase() === 'reject' ? 'reject' : 'clamp',
              patternLow: mpPatternLow,
              patternHigh: mpPatternHigh,
              fallbackPct: slPct * 100,
              endIdx: i,
            });
            if (atrStop.rejected) {
              entryFunnel.slBoundsBlocked++;
              recentRejections.push({
                ts: c.time,
                symbol: sym,
                direction,
                gate: 'sl_bounds',
                reason: 'SL min/max bounds',
                detail: 'ATR swing stop out of bounds',
              });
              continue;
            }
            sl = Number(atrStop.slPrice.toFixed(entryPrice >= 100 ? 2 : 4));
            slDist = Math.max(1e-6, Math.abs(entryPrice - sl));
          }
          const tp = Number((direction === 'LONG' ? entryPrice + slDist * tpRatio : entryPrice - slDist * tpRatio).toFixed(entryPrice >= 100 ? 2 : 4));
          const qty = riskUsdt / slDist;
          activePositions.set(sym, {
            id: `bt-${sym}-${i}`,
            direction,
            entryPrice,
            entryTs: c.time,
            entryIndex: i,
            sl,
            initialSl: sl,
            tp,
            qty,
            riskUsdt,
            activeRiskUsdt: riskUsdt,
            maxMfeR: 0,
            riskScalingMode: decision.mode !== 'fixed' ? decision.mode : undefined,
            riskMultiplier: decision.activeMultiplier,
            riskStep: decision.step,
            regimeState: decision.regimeState,
            martingaleThresholdReset: decision.thresholdReset,
          });
          entryFunnel.entriesOpened++;
        } else {
          entryFunnel.signalBlocked++;
          recentSignalMisses.push({
            ts: c.time,
            symbol: sym,
            gate: 'signal',
            reason: 'Entry signals not met',
          });
        }
      }
    }

    const eq = balance + unrealized;
    if (eq > peakBalance) peakBalance = eq;
    const dd = Math.max(0, peakBalance - eq);
    const ddPct = peakBalance > 0 ? (dd / peakBalance) * 100 : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    if ((i - warmup) % eqStep === 0 || i === barsTarget - 1) {
      equityCurve.push({
        timestamp: barTs,
        balance: Number(balance.toFixed(2)),
        equity: Number(eq.toFixed(2)),
        drawdown: Number(dd.toFixed(2)),
        drawdownPct: Number(ddPct.toFixed(2)),
      });
    }

    const barsProcessed = i - warmup + 1;
    if ((barsProcessed & 31) === 0 || i === barsTarget - 1) {
      checkAborted();
      const now = Date.now();
      if (onProgress && (now - lastEmitMs >= 150 || i === barsTarget - 1)) {
        const frac = barsProcessed / simBars;
        const simElapsed = Math.max(1, now - simStartMs);
        const etaMs = frac > 0.03 && frac < 1 ? Math.round((simElapsed / frac) * (1 - frac)) : null;
        emitProgress({
          phase: 'simulating',
          pct: Math.min(97, 36 + Math.round(frac * 61)),
          symbolsDone: symbols.length,
          symbolsTotal: symbols.length,
          barsProcessed,
          barsTotal: simBars,
          tradesClosed: closedTrades.length,
          openPositions: activePositions.size,
          runningPnl: Number((eq - startingBalance).toFixed(2)),
          elapsedMs: now - startMs,
          etaMs,
        }, i === barsTarget - 1);
      }
      if (now - lastYieldMs >= 20) {
        lastYieldMs = now;
        await new Promise<void>((resolve) => setImmediate(resolve));
        checkAborted();
      }
    }
  }

  for (const [sym, pos] of activePositions.entries()) {
    const candles = symbolCandles.get(sym)!;
    const last = candles[candles.length - 1];
    const gross = pos.direction === 'LONG' ? (last.close - pos.entryPrice) * pos.qty : (pos.entryPrice - last.close) * pos.qty;
    const fee = (pos.entryPrice * pos.qty + last.close * pos.qty) * feeRate;
    totalFees += fee;
    const netPnl = gross - fee;
    balance += netPnl;
    const notional = Math.max(1e-6, pos.entryPrice * pos.qty);
    closedTrades.push({
      id: pos.id,
      symbol: sym,
      strategy_label: cfg.strategy_label || 'Momentum Strategy',
      direction: pos.direction,
      entry_price: pos.entryPrice,
      exit_price: last.close,
      initial_sl: pos.sl,
      tp_price: pos.tp,
      entry_ts: pos.entryTs,
      exit_ts: last.time,
      holding_duration_ms: Math.max(intervalMs, last.time - pos.entryTs),
      qty: Number(pos.qty.toFixed(4)),
      pnl: Number(netPnl.toFixed(2)),
      pnl_pct: Number(((netPnl / notional) * 100).toFixed(2)),
      realized_fee: Number(fee.toFixed(4)),
      rr: Number((pos.riskUsdt > 0 ? netPnl / pos.riskUsdt : 0).toFixed(2)),
      exit_reason: 'BACKTEST_END_FORCE_CLOSE',
      candles: includeTradeCandles ? sampleTradeCandles(candles, Math.max(0, pos.entryIndex - 8), candles.length, 60) : undefined,
    });
    exitEvents.forceCloses++;
  }

  emitProgress({
    phase: 'finalizing',
    pct: 99,
    symbolsDone: symbols.length,
    symbolsTotal: symbols.length,
    barsProcessed: simBars,
    barsTotal: simBars,
    tradesClosed: closedTrades.length,
    openPositions: 0,
    runningPnl: Number((balance - startingBalance).toFixed(2)),
    elapsedMs: Date.now() - startMs,
    etaMs: 0,
  }, true);

  let wins = 0;
  let losses = 0;
  let grossWins = 0;
  let grossLosses = 0;
  let sumRet = 0;
  const bySymbol = new Map<string, { totalTrades: number; wins: number; losses: number; totalPnl: number; grossWins: number; grossLosses: number }>();
  for (const sym of symbols) {
    bySymbol.set(sym, { totalTrades: 0, wins: 0, losses: 0, totalPnl: 0, grossWins: 0, grossLosses: 0 });
  }
  for (const t of closedTrades) {
    const s = bySymbol.get(t.symbol) || { totalTrades: 0, wins: 0, losses: 0, totalPnl: 0, grossWins: 0, grossLosses: 0 };
    s.totalTrades++;
    s.totalPnl += t.pnl;
    sumRet += t.pnl_pct;
    if (t.pnl > 0) {
      wins++;
      grossWins += t.pnl;
      s.wins++;
      s.grossWins += t.pnl;
    } else {
      losses++;
      grossLosses += Math.abs(t.pnl);
      s.losses++;
      s.grossLosses += Math.abs(t.pnl);
    }
    bySymbol.set(t.symbol, s);
  }

  const totalTrades = closedTrades.length;
  const winRate = totalTrades > 0 ? Number(((wins / totalTrades) * 100).toFixed(2)) : 0;
  const totalPnl = Number((balance - startingBalance).toFixed(2));
  const pnlPct = Number(((totalPnl / startingBalance) * 100).toFixed(2));
  const profitFactor = grossLosses > 0 ? Number((grossWins / grossLosses).toFixed(2)) : grossWins > 0 ? 99.99 : 0;
  const avgWin = wins > 0 ? Number((grossWins / wins).toFixed(2)) : 0;
  const avgLoss = losses > 0 ? Number((grossLosses / losses).toFixed(2)) : 0;
  const avgTradePnl = totalTrades > 0 ? Number((totalPnl / totalTrades).toFixed(2)) : 0;
  const expectancy = Number((((wins / (totalTrades || 1)) * avgWin) - ((losses / (totalTrades || 1)) * avgLoss)).toFixed(2));

  let sharpeRatio = 0;
  if (totalTrades > 1) {
    const mean = sumRet / totalTrades;
    let varSum = 0;
    for (const t of closedTrades) varSum += (t.pnl_pct - mean) ** 2;
    const sd = Math.sqrt(varSum / totalTrades);
    if (sd > 0) sharpeRatio = Number((mean / sd).toFixed(2));
  }

  const symbolPerformance = Array.from(bySymbol.entries()).map(([symbol, s]) => {
    const pf = s.grossLosses > 0 ? Number((s.grossWins / s.grossLosses).toFixed(2)) : s.grossWins > 0 ? 99.99 : 0;
    const wr = s.totalTrades > 0 ? Number(((s.wins / s.totalTrades) * 100).toFixed(2)) : 0;
    return {
      symbol,
      totalTrades: s.totalTrades,
      wins: s.wins,
      losses: s.losses,
      winRate: wr,
      totalPnl: Number(s.totalPnl.toFixed(2)),
      profitFactor: pf,
      isRecommended: s.totalTrades >= 2 && s.totalPnl > 0 && pf >= 1.15,
    };
  }).sort((a, b) => b.totalPnl - a.totalPnl);

  return {
    totalTrades,
    wins,
    losses,
    winRate,
    totalPnl,
    pnlPct,
    profitFactor,
    maxDrawdown: Number(maxDrawdown.toFixed(2)),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    sharpeRatio,
    expectancy,
    avgTradePnl,
    avgWin,
    avgLoss,
    startingBalance,
    endingBalance: Number(balance.toFixed(2)),
    totalFees: Number(totalFees.toFixed(2)),
    executionTimeMs: Date.now() - startMs,
    config: cfg,
    equityCurve,
    symbolPerformance,
    trades: closedTrades.reverse(),
    diagnostics: {
      schemaVersion: 'bt_diag_v1',
      scanInterval,
      stepInterval: scanInterval,
      useGlobalScanner,
      takerFeeRatePerSide: feeRate,
      fundingModeled: false,
      slippageModeledPct: 0,
      requestedSymbols: [...symbols],
      loadedSymbols: [...symbols],
      skippedSymbols: [],
      requiredTimeframes: [scanInterval],
      timeline: {
        bars: simBars,
        startTs: startTs + warmup * intervalMs,
        endTs: startTs + (barsTarget - 1) * intervalMs,
      },
      symbolCoverage: symbols.map((sym) => {
        const c = symbolCandles.get(sym) || [];
        return {
          symbol: sym,
          candles: c.length,
          warmup,
          simBars,
          firstTs: c.length > 0 ? c[0].time : 0,
          lastTs: c.length > 0 ? c[c.length - 1].time : 0,
        };
      }),
      entryFunnel,
      exitEvents,
      rejectionsCappedAt: MAX_RECENT_REJECTIONS,
      recentRejections: recentRejections.toNewestFirstArray(),
      recentSignalMisses: recentSignalMisses.toNewestFirstArray(),
    },
  };
}
