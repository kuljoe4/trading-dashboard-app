import React, { useState, useEffect, useMemo, memo, useRef, Suspense } from 'react'
import { 
  ShieldCheck, Clock, ArrowUpRight, ArrowDownRight, Activity, Zap, 
  Info, ShieldAlert, CheckCircle2, BarChart3, TrendingUp, XCircle, Loader2, Trash2, ArrowRight,
  Edit3, Sliders, Plus, Trash, Copy, ClipboardPaste, RefreshCw, AlertTriangle, ChevronDown,
  CandlestickChart
} from 'lucide-react'
import { fmtUSD, pnlColor, pnlClass, fmt } from '../../lib/theme'
import { useTradingStore } from '../../store/trading'
import { sessionAPI } from '../../api/client'
import { price, formatDuration, calculateProximity } from '../../lib/formatters'
import { StatCard, SectionLabel, cn, CopyButton, Tooltip, PulseDot, Btn, BrandedSelect } from '../ui/primitives'
import { analyzeTradeDiagnostics } from '../../utils/tradeDiagnostics'
import { SignalGauge } from '../ui/SignalGauge'
import { motion, AnimatePresence } from 'framer-motion'
import { ConfirmationModal } from '../ConfirmationModal'
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from '../../utils/strategySummary.js'
import { lazyWithRetry } from '../../lib/lazy'

const LazyTradeCandlestickChart = lazyWithRetry(() => import('../TradeCandlestickChart'))

const FRIENDLY_SIGNAL_NAMES = {
  ema_close: 'EMA Close',
  ema_dual: 'EMA Dual',
  ema_dual_close: 'EMA Dual Close',
  macd_fade: 'MACD Fade',
  macd_impulse: 'MACD Impulse',
  macd_pbc: 'MACD PBC',
  supertrend: 'Supertrend',
  momentum_pct: 'Momentum %',
  breakout_hl: 'Breakout High/Low',
  engulfing: 'Engulfing Candle',
  ma: 'Moving Average',
  ema: 'Exponential MA',
  ema_cross: 'EMA Cross',
  ema_price_cross: 'EMA Price Cross',
};

const toSafeNum = (val, fallback = 0) => {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
};

const Metric = memo(({ label, value }) => (
  <div className="flex flex-col gap-1.5 group/metric min-w-0">
    <div className="flex items-center gap-1 min-w-0">
      <span className="text-[9px] font-black text-dim uppercase tracking-[0.2em] truncate">{label}</span>
    </div>
    <span className="font-mono text-sm font-bold text-text/90 break-words min-w-0">{value}</span>
  </div>
))
Metric.displayName = 'Metric'

const RRLadder = memo(({ trade, interactiveEnabled }) => {
  const triggers = trade.live_rr_sequence || []
  const exits = trade.exit_rr_sequence || []
  const liveRR = toSafeNum(trade.rr, 0)
  const storedMaxRR = toSafeNum(trade.max_rr ?? trade.max_rr_achieved, 0)
  const maxRR = Math.max(storedMaxRR, liveRR)
  const risk = Math.abs(toSafeNum(trade.entry_price) - toSafeNum(trade.initial_sl || trade.sl_price))
  const activeIdx = triggers.reduce((idx, trigger, i) => maxRR >= trigger ? i : idx, -1)

  const updateActiveTradeConfig = useTradingStore(state => state.updateActiveTradeConfig);
  const [editingMilestone, setEditingMilestone] = useState(null); // { idx, type: 'trigger' | 'exit' }
  const [tempValue, setTempValue] = useState('');

  const handleSaveMilestoneTrigger = async (idx, val) => {
    const num = Number(val);
    if (isNaN(num) || num <= 0) return;

    const currentTriggers = [...triggers];
    currentTriggers[idx] = num;

    // Check strict ascending order constraint
    for (let i = 1; i < currentTriggers.length; i++) {
      if (currentTriggers[i] <= currentTriggers[i - 1]) {
        useTradingStore.getState().addAlert({
          level: 'error',
          title: 'Invalid Order',
          message: 'Guard Ladder triggers must be in strictly ascending order.'
        });
        return;
      }
    }

    const payload = {
      live_rr_sequence: currentTriggers
    };

    const success = await updateActiveTradeConfig(trade.id || trade.symbol, payload);
    if (success) {
      setEditingMilestone(null);
    }
  };

  const handleSaveMilestoneExit = async (idx, val) => {
    const num = Number(val);
    if (isNaN(num) || num < 0) return;

    const currentExits = [...exits];
    currentExits[idx] = num;

    const payload = {
      exit_rr_sequence: currentExits
    };

    const success = await updateActiveTradeConfig(trade.id || trade.symbol, payload);
    if (success) {
      setEditingMilestone(null);
    }
  };

  // Use authoritative current_sl if available, otherwise fall back to ladder recompute
  const currentSl = trade.sl_price || (activeIdx >= 0 ?
    (trade.direction === 'LONG' ? trade.entry_price + risk * exits[activeIdx] : trade.entry_price - risk * exits[activeIdx]) :
    (trade.initial_sl || trade.sl_price))

  const getEstPnl = (price) => {
    if (!price || !trade.entry_price || !trade.qty) return 0
    return (price - trade.entry_price) * trade.qty * (trade.direction === 'LONG' ? 1 : -1)
  }

  return (
    <div className="bg-surface border border-border rounded-xl p-2.5 md:p-3.5 shadow-sm min-w-0 overflow-hidden">
      <div className="flex justify-between items-center gap-2 flex-wrap mb-2 md:mb-3 min-w-0">
         <SectionLabel className="mb-0 min-w-0">
             <Zap size={13} className="text-accent shrink-0" fill="currentColor" /> Guard Ladder
          </SectionLabel>
          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
            <Tooltip content="Copy Guard Ladder Milestones to Clipboard">
              <button
                type="button"
                onClick={() => {
                  const text = triggers.map((trig, idx) => `${trig} -> ${exits[idx] ?? 0}`).join('\n');
                  navigator.clipboard.writeText(text);
                  useTradingStore.getState().addAlert({ level: 'info', title: 'Milestones Copied', message: 'Guard Ladder milestones copied to clipboard.' });
                }}
                className="px-2 py-1 bg-background border border-border/60 hover:border-accent/40 rounded text-[9px] font-black uppercase text-dim hover:text-accent flex items-center gap-1 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none"
                aria-label="Copy Guard Ladder Milestones to Clipboard"
              >
                <Copy size={10} /> Copy
              </button>
            </Tooltip>
            {interactiveEnabled && (
              <Tooltip content="Paste Guard Ladder Milestones (e.g. 1 -> 0, 2 -> 1, 4 -> 2)">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const text = await navigator.clipboard.readText();
                      if (!text) return;
                      const lines = text.split(/[\r\n]+/);
                      const parsedPairs = [];
                      lines.forEach(line => {
                        const trimmed = line.trim();
                        if (!trimmed) return;
                        if (trimmed.includes('->') || trimmed.includes(':') || trimmed.includes(',')) {
                          const parts = trimmed.split(/->|:|,/);
                          const trig = parseFloat(parts[0]);
                          const ex = parseFloat(parts[1] ?? '0');
                          if (!isNaN(trig)) {
                            parsedPairs.push({ trigger: trig, exit: isNaN(ex) ? 0 : ex });
                          }
                        } else {
                          const val = parseFloat(trimmed);
                          if (!isNaN(val)) {
                            parsedPairs.push({ trigger: val, exit: Math.max(0, val - 1) });
                          }
                        }
                      });
                      if (parsedPairs.length > 0) {
                        parsedPairs.sort((a, b) => a.trigger - b.trigger);
                        const payload = {
                          live_rr_sequence: parsedPairs.map(p => p.trigger),
                          exit_rr_sequence: parsedPairs.map(p => p.exit)
                        };
                        const success = await updateActiveTradeConfig(trade.id || trade.symbol, payload);
                        if (success) {
                          useTradingStore.getState().addAlert({ level: 'success', title: 'Milestones Imported', message: `Imported ${parsedPairs.length} milestones to trade.` });
                        }
                      }
                    } catch (err) {
                      useTradingStore.getState().addAlert({ level: 'warn', title: 'Paste Failed', message: 'Could not read clipboard. Please check formatting.' });
                    }
                  }}
                  className="px-2 py-1 bg-background border border-border/60 hover:border-accent/40 rounded text-[9px] font-black uppercase text-dim hover:text-accent flex items-center gap-1 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none"
                  aria-label="Paste Guard Ladder Milestones from Clipboard"
                >
                  <ClipboardPaste size={10} /> Paste
                </button>
              </Tooltip>
            )}
          </div>
      </div>

      <div className="relative flex items-center justify-between gap-2 overflow-x-auto no-scrollbar pb-1 pt-1 w-full">
        {/* Continuous background connector timeline */}
        <div className="absolute left-[30px] right-[30px] top-[39px] h-1 bg-border/40 rounded-full z-0 pointer-events-none" />

        {/* Dynamic colored progress fill based on activeIdx / triggers count */}
        <div
          className="absolute left-[30px] top-[39px] h-1 bg-gradient-to-r from-green to-accent rounded-full z-0 pointer-events-none transition-all duration-500"
          style={{
            width: triggers.length > 1
              ? `calc(${(Math.max(0, activeIdx) / (triggers.length - 1)) * 100}% - ${(Math.max(0, activeIdx) / (triggers.length - 1)) * 12}px)`
              : '0%'
          }}
        />

        {(triggers || []).map((trigger, i) => {
          const done = maxRR >= trigger
          const current = i === activeIdx
          return (
            <div key={`${trigger}-${i}`} className="flex flex-col items-center flex-1 min-w-[70px] z-10 relative">
              {/* Trigger Name / RR target (Inline Editable) */}
              {editingMilestone?.idx === i && editingMilestone?.type === 'trigger' ? (
                <div className="flex items-center gap-1 mb-2 bg-background/80 px-1 py-0.5 rounded border border-border/80">
                  <input
                    type="number"
                    step="any"
                    value={tempValue}
                    onChange={(e) => setTempValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveMilestoneTrigger(i, tempValue);
                      if (e.key === 'Escape') setEditingMilestone(null);
                    }}
                    className="w-10 bg-transparent text-center font-mono text-[9px] font-bold outline-none focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none"
                    aria-label={`Milestone ${i + 1} trigger R value`}
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => handleSaveMilestoneTrigger(i, tempValue)}
                    className="text-green focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none rounded p-0.5"
                    aria-label={`Save milestone ${i + 1} trigger R value`}
                  >
                    <CheckCircle2 size={10} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!interactiveEnabled}
                  onClick={() => {
                    if (!interactiveEnabled) return;
                    setEditingMilestone({ idx: i, type: 'trigger' });
                    setTempValue(String(trigger));
                  }}
                  className={cn(
                    "text-[10px] md:text-xs font-black tracking-tighter mb-2 text-center transition-all duration-300 border-b border-dashed border-transparent flex items-center gap-1 group/trig focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-sm",
                    interactiveEnabled
                      ? "cursor-pointer hover:border-accent hover:text-accent"
                      : "cursor-not-allowed opacity-90",
                    current ? "text-accent scale-110" : done ? "text-green" : "text-dim"
                  )}
                  title={interactiveEnabled ? "Click to edit Trigger R" : "Trigger R (Read-Only)"}
                  aria-label={interactiveEnabled ? `Edit milestone ${i + 1} trigger (current: ${trigger}R)` : `Milestone ${i + 1} trigger ${trigger}R (read only)`}
                >
                  {trigger}R
                  {interactiveEnabled && <Edit3 size={8} className="opacity-0 group-hover/trig:opacity-100 transition-opacity text-accent" />}
                </button>
              )}

              {/* Stepper Node Bubble */}
              <div className={cn(
                "w-5 h-5 rounded-full flex items-center justify-center border-2 transition-all duration-500 shadow-md",
                current
                  ? "bg-surface border-accent text-accent scale-125 ring-4 ring-accent/15"
                  : done
                  ? "bg-green border-green text-surface"
                  : "bg-surface border-border text-dim/60"
              )}>
                {done && !current ? (
                  <CheckCircle2 size={10} className="text-surface fill-current" />
                ) : (
                  <div className={cn(
                    "w-1.5 h-1.5 rounded-full",
                    current ? "bg-accent animate-ping" : "bg-current"
                  )} />
                )}
              </div>

              {/* secured stop representation (Inline Editable) */}
              {editingMilestone?.idx === i && editingMilestone?.type === 'exit' ? (
                <div className="flex items-center gap-1 mt-2.5 bg-background/80 px-1 py-0.5 rounded border border-border/80">
                  <input
                    type="number"
                    step="any"
                    value={tempValue}
                    onChange={(e) => setTempValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveMilestoneExit(i, tempValue);
                      if (e.key === 'Escape') setEditingMilestone(null);
                    }}
                    className="w-10 bg-transparent text-center font-mono text-[9px] font-bold outline-none focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none"
                    aria-label={`Milestone ${i + 1} exit stop loss R value`}
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => handleSaveMilestoneExit(i, tempValue)}
                    className="text-green focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none rounded p-0.5"
                    aria-label={`Save milestone ${i + 1} exit stop loss R value`}
                  >
                    <CheckCircle2 size={10} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!interactiveEnabled}
                  onClick={() => {
                    if (!interactiveEnabled) return;
                    setEditingMilestone({ idx: i, type: 'exit' });
                    setTempValue(String(exits[i] ?? 0));
                  }}
                  className={cn(
                    "text-[9px] md:text-[10px] font-bold mt-2.5 uppercase tracking-widest text-center flex flex-col leading-tight transition-all duration-300 border-b border-dashed border-transparent group/ex focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-sm",
                    interactiveEnabled
                      ? "cursor-pointer hover:border-accent hover:text-accent"
                      : "cursor-not-allowed opacity-95",
                    done ? "text-text font-black" : "text-dim/60"
                  )}
                  title={interactiveEnabled ? "Click to edit Secured Stop R" : "Secured Stop R (Read-Only)"}
                  aria-label={interactiveEnabled ? `Edit milestone ${i + 1} secured stop loss (current: SL ${exits[i] === 0 ? 'BE' : `${exits[i]}R`})` : `Milestone ${i + 1} secured stop loss SL ${exits[i] === 0 ? 'BE' : `${exits[i]}R`} (read only)`}
                >
                  <span className="flex items-center gap-1 justify-center">
                    SL {exits[i] === 0 ? 'BE' : `${exits[i]}R`}
                    {interactiveEnabled && <Edit3 size={8} className="opacity-0 group-hover/ex:opacity-100 transition-opacity text-accent" />}
                  </span>
                  <span className={cn("text-[8px] font-mono", done ? pnlClass(getEstPnl(trade.direction === 'LONG' ? trade.entry_price + risk * exits[i] : trade.entry_price - risk * exits[i])) : "opacity-30")}>
                    {fmtUSD(getEstPnl(trade.direction === 'LONG' ? trade.entry_price + risk * exits[i] : trade.entry_price - risk * exits[i]))}
                  </span>
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
})

const getBaseSignalType = (key) => {
  const signalHandlers = [
    'momentum_pct', 'breakout_hl', 'engulfing', 'ma', 'ema', 'ema_cross',
    'ema_price_cross', 'ema_dual_cross', 'ema_close', 'ema_dual_close',
    'macd_impulse', 'macd_fade', 'macd_pbc', 'supertrend'
  ];
  if (signalHandlers.includes(key)) return key;
  const lastUnderscore = key.lastIndexOf('_');
  if (lastUnderscore > 0) {
    const potentialBase = key.substring(0, lastUnderscore);
    if (signalHandlers.includes(potentialBase)) {
      return potentialBase;
    }
  }
  return key;
};

const resolveSignalParam = (params, signalType, baseSignalType, paramKey, defaultValue) => {
  if (!params) return defaultValue;

  if (signalType === baseSignalType) {
    return params[paramKey] !== undefined ? params[paramKey] : defaultValue;
  }

  const suffix = signalType.substring(baseSignalType.length); // e.g. "_2"

  const suffixedKey = `${paramKey}${suffix}`;
  if (params[suffixedKey] !== undefined) {
    return params[suffixedKey];
  }

  if (paramKey.startsWith(baseSignalType)) {
    const replacedKey = signalType + paramKey.substring(baseSignalType.length);
    if (params[replacedKey] !== undefined) {
      return params[replacedKey];
    }
  }

  return params[paramKey] !== undefined ? params[paramKey] : defaultValue;
};

const getParamStoreKey = (sigKey, baseType, baseParamKey) => {
  if (sigKey === baseType) return baseParamKey;
  const suffix = sigKey.substring(baseType.length); // e.g. '_2'
  if (baseParamKey.startsWith(baseType)) {
    return sigKey + baseParamKey.substring(baseType.length);
  } else {
    return `${baseParamKey}${suffix}`;
  }
};

const getSignalInfo = (key, config) => {
  const base = getBaseSignalType(key);
  let tf = config?.signal_timeframes?.[key] || config?.scan_interval || config?.interval || '1m';
  if (tf === 'default') {
    tf = config?.scan_interval || config?.interval || '1m';
  }
  const params = [];
  const sp = config?.signal_params || {};

  const resolve = (pKey, def) => resolveSignalParam(sp, key, base, pKey, def);

  switch (base) {
    case 'macd_fade':
    case 'macd_impulse':
    case 'macd_pbc':
    case 'macd_divergence':
    case 'macd_convergence': {
      const fast = resolve('macd_fast', 12);
      const slow = resolve('macd_slow', 26);
      const sig = resolve('macd_signal', 9);
      params.push({ label: 'Fast', value: fast, key: 'macd_fast', type: 'number' });
      params.push({ label: 'Slow', value: slow, key: 'macd_slow', type: 'number' });
      params.push({ label: 'Signal', value: sig, key: 'macd_signal', type: 'number' });
      if (base === 'macd_pbc') {
        const trendEma = resolve('macd_pbc_trend_ema', 50);
        const lb = resolve('macd_pbc_lookback', 10);
        const maxCont = resolve('macd_pbc_max_continuation', 2);
        params.push({ label: 'Trend EMA', value: trendEma, key: 'macd_pbc_trend_ema', type: 'number' });
        params.push({ label: 'Lookback', value: lb, key: 'macd_pbc_lookback', type: 'number' });
        params.push({ label: 'Max Continuation Bar', value: maxCont, key: 'macd_pbc_max_continuation', type: 'number' });
      } else if (base === 'macd_impulse') {
        const strict = resolve('macd_strict_expansion', true);
        params.push({ label: 'Strict', value: strict ? 'Yes' : 'No', rawValue: strict, key: 'macd_strict_expansion', type: 'boolean' });
        const maxEntryCandle = resolve('macd_impulse_max_entry_candle', 2);
        params.push({ label: 'Latest Entry Candle', value: maxEntryCandle, key: 'macd_impulse_max_entry_candle', type: 'number' });
        const secondEngulf = String(resolve('macd_impulse_second_candle_engulf', 'off') || 'off').toLowerCase();
        const secondEngulfLabel = secondEngulf === 'body'
          ? 'Body (O/C)'
          : secondEngulf === 'range'
            ? 'Full Range (H/L)'
            : secondEngulf === 'close_range'
              ? 'Close > 1st H/L'
              : 'Off';
        params.push({
          label: '2nd Candle Engulf',
          value: secondEngulfLabel,
          rawValue: secondEngulf,
          key: 'macd_impulse_second_candle_engulf',
          type: 'select',
          options: [
            { value: 'off', label: 'Off (Standard)' },
            { value: 'close_range', label: 'Close > 1st H/L' },
            { value: 'range', label: 'Full Range (H/L)' },
            { value: 'body', label: 'Body (O/C)' },
          ],
        });
        if (secondEngulf !== 'off') {
          const allowFirstOpp = resolve('macd_impulse_first_candle_engulf_opposite', false);
          const allowFirstOppBool = allowFirstOpp === true || allowFirstOpp === 'true';
          params.push({
            label: 'Allow 1st Opp Engulf',
            value: allowFirstOppBool ? 'Yes' : 'No',
            rawValue: allowFirstOppBool,
            key: 'macd_impulse_first_candle_engulf_opposite',
            type: 'boolean',
          });
          const allowFirstAny = resolve('macd_impulse_first_candle_engulf_any', false);
          const allowFirstAnyBool = allowFirstAny === true || allowFirstAny === 'true';
          params.push({
            label: 'Allow 1st Any Engulf',
            value: allowFirstAnyBool ? 'Yes' : 'No',
            rawValue: allowFirstAnyBool,
            key: 'macd_impulse_first_candle_engulf_any',
            type: 'boolean',
          });
        }
      }
      if (base !== 'macd_fade') {
        const maxPb = Number(resolve(`${base}_max_pullbacks`, resolve('macd_max_pullbacks_after_ema_dual', 0))) || 0;
        if (maxPb > 0) {
          const defaultMode = base === 'macd_pbc' ? 'slope_pullback' : 'zero_trough';
          const pbMode = resolve(`${base}_pullback_mode`, resolve('macd_pullback_count_mode', defaultMode));
          params.push({ label: 'Max Pullbacks', value: maxPb, key: `${base}_max_pullbacks`, type: 'number' });
          params.push({
            label: 'Pullback Mode',
            value: pbMode === 'slope_pullback' ? 'Slope Pullbacks' : 'Zero-Line Troughs',
            rawValue: pbMode,
            key: `${base}_pullback_mode`,
            type: 'select',
            options: [
              { value: 'zero_trough', label: 'Zero-Line Troughs' },
              { value: 'slope_pullback', label: 'Slope Pullbacks' },
            ],
          });
        }
      }
      break;
    }
    case 'supertrend': {
      const period = resolve('supertrend_period', 10);
      const mult = resolve('supertrend_multiplier', 3);
      const mode = resolve('supertrend_mode', 'trend');
      params.push({ label: 'Period', value: period, key: 'supertrend_period', type: 'number' });
      params.push({ label: 'Mult', value: mult, key: 'supertrend_multiplier', type: 'number' });
      params.push({
        label: 'Mode',
        value: mode === 'trend' ? 'Trend State' : 'Crossover',
        rawValue: mode,
        key: 'supertrend_mode',
        type: 'select',
        options: [
          { value: 'trend', label: 'Trend State' },
          { value: 'crossover', label: 'Crossover Trigger' }
        ]
      });
      break;
    }
    case 'engulfing': {
      const lookback = resolve('engulfing_lookback', config?.engulfing_lookback ?? 1);
      const streak = resolve('engulfing_streak', config?.engulfing_streak ?? 1);
      const mode = resolve('engulfing_mode', config?.engulfing_mode ?? 'range');
      const volConfirm = resolve('engulfing_volume_confirm', config?.engulfing_volume_confirm ?? false);
      const reqOppositeRaw = resolve('engulfing_require_opposite', config?.engulfing_require_opposite ?? true);
      const reqOpposite = !(reqOppositeRaw === false || reqOppositeRaw === 'false');
      const maxExp = resolve('engulfing_max_expansion_pct', config?.engulfing_max_expansion_pct ?? 0);
      params.push({ label: 'Lookback', value: lookback, key: 'engulfing_lookback', type: 'number' });
      params.push({ label: 'Streak', value: streak, key: 'engulfing_streak', type: 'number' });
      params.push({
        label: 'Mode',
        value: mode,
        key: 'engulfing_mode',
        type: 'select',
        options: [
          { value: 'range', label: 'Range (H/L)' },
          { value: 'body', label: 'Body (O/C)' },
          { value: 'strict', label: 'Strict (Both)' },
          { value: 'close_range', label: 'Close > H/L (Closed)' },
          { value: 'close_body', label: 'Close > Body (Closed)' },
          { value: 'soft_range', label: 'Partial Range (Close > H/L)' },
          { value: 'soft_body', label: 'Partial Body (Close > Body)' }
        ]
      });
      params.push({ label: 'Req Opposite', value: reqOpposite ? 'Yes' : 'Any Dir', rawValue: reqOpposite, key: 'engulfing_require_opposite', type: 'boolean' });
      params.push({ label: 'Vol Conf', value: volConfirm ? 'Yes' : 'No', rawValue: volConfirm, key: 'engulfing_volume_confirm', type: 'boolean' });
      params.push({ label: 'Max Expansion Cap', value: maxExp > 0 ? `${maxExp}%` : 'Disabled', rawValue: maxExp, key: 'engulfing_max_expansion_pct', type: 'number' });
      break;
    }
    case 'ema':
    case 'ema_cross':
    case 'ema_price_cross':
    case 'ema_close': {
      const period = resolve('exit_ema_period', resolve('ema_period', 12));
      params.push({ label: 'Period', value: period, key: 'exit_ema_period', type: 'number' });
      break;
    }
    case 'ema_dual':
    case 'ema_dual_cross':
    case 'ema_dual_close': {
      const fast = resolve('exit_ema_fast', resolve('entry_ema_fast', 9));
      const slow = resolve('exit_ema_slow', resolve('entry_ema_slow', 21));
      params.push({ label: 'Fast', value: fast, key: 'exit_ema_fast', type: 'number' });
      params.push({ label: 'Slow', value: slow, key: 'exit_ema_slow', type: 'number' });
      const macdFilter = resolve('ema_dual_macd_filter', false);
      if (macdFilter) {
        params.push({ label: 'MACD Filter', value: 'Enabled', rawValue: true, key: 'ema_dual_macd_filter', type: 'boolean' });
        const mFast = resolve('macd_fast', 12);
        const mSlow = resolve('macd_slow', 26);
        const mSig = resolve('macd_signal', 9);
        params.push({ label: 'MACD Fast', value: mFast, key: 'macd_fast', type: 'number' });
        params.push({ label: 'MACD Slow', value: mSlow, key: 'macd_slow', type: 'number' });
        params.push({ label: 'MACD Signal', value: mSig, key: 'macd_signal', type: 'number' });
      }
      const maxPb = Number(resolve(`${base}_max_pullbacks`, resolve('macd_max_pullbacks_after_ema_dual', 0))) || 0;
      if (maxPb > 0) {
        const pbMode = resolve(`${base}_pullback_mode`, resolve('macd_pullback_count_mode', 'zero_trough'));
        params.push({ label: 'Max Pullbacks', value: maxPb, key: `${base}_max_pullbacks`, type: 'number' });
        params.push({
          label: 'Pullback Mode',
          value: pbMode === 'slope_pullback' ? 'Slope Pullbacks' : 'Zero-Line Troughs',
          rawValue: pbMode,
          key: `${base}_pullback_mode`,
          type: 'select',
          options: [
            { value: 'zero_trough', label: 'Zero-Line Troughs' },
            { value: 'slope_pullback', label: 'Slope Pullbacks' },
          ],
        });
      }
      break;
    }
    case 'ma': {
      const period = resolve('ma_period', 20);
      params.push({ label: 'Period', value: period, key: 'ma_period', type: 'number' });
      break;
    }
    case 'momentum_pct': {
      const threshold = resolve('scan_pct_threshold', config?.scan_pct_threshold ?? 2.0);
      const lookback = resolve('scan_lookback', config?.scan_lookback ?? 3);
      params.push({ label: 'Threshold', value: `${threshold}%`, rawValue: threshold, key: 'scan_pct_threshold', type: 'number' });
      params.push({ label: 'Lookback', value: lookback, key: 'scan_lookback', type: 'number' });
      break;
    }
    case 'breakout_hl': {
      const lookback = resolve('scan_lookback', config?.scan_lookback ?? 3);
      params.push({ label: 'Lookback', value: lookback, key: 'scan_lookback', type: 'number' });
      break;
    }
    default:
      break;
  }

  return { timeframe: tf, params };
};

const ExitMonitor = memo(({ status, logic, trade, interactiveEnabled, setInteractiveEnabled }) => {
  const [editingDelay, setEditingDelay] = useState(null) // key being edited
  const [tempDelay, setTempDelay] = useState('')
  const [editingParam, setEditingParam] = useState(null) // { sigKey, storeKey }
  const [tempParamVal, setTempParamVal] = useState('')
  const updateActiveTradeConfig = useTradingStore(state => state.updateActiveTradeConfig);
  
  // BOLT OPTIMIZATION: Single-pass loop-fused exit signal evaluation
  // Consolidates entry mapping, progress sorting, required/optional signal grouping, and fired/active count aggregations
  // into a single traversal over status keys, eliminating transient intermediate array allocations (.filter(), .map(), .every(), .some())
  // on high-frequency price ticks.
  const { entries, satisfiedCount, totalCount, allFired, comboSatisfied, criteriaMet } = useMemo(() => {
    if (!status) {
      return { entries: [], satisfiedCount: 0, totalCount: 0, allFired: false, comboSatisfied: false, criteriaMet: false };
    }

    const reqExitSignals = trade?.strategy_config?.required_exit_signals || trade?.required_exit_signals || [];
    const hasReqConfig = reqExitSignals.length > 0;
    const reqSet = hasReqConfig ? new Set(reqExitSignals) : null;

    let satisfied = 0;
    let total = 0;
    let reqCount = 0;
    let reqSatisfiedCount = 0;
    let optCount = 0;
    let optSatisfiedCount = 0;

    const list = [];
    for (const key in status) {
      if (Object.prototype.hasOwnProperty.call(status, key)) {
        const s = status[key];
        const progress = s.distPct ?? 0;
        list.push([key, { ...s, progress }]);

        total++;
        const isFiredActive = Boolean(s.fired && s.active);
        if (isFiredActive) satisfied++;

        const isReq = reqSet ? reqSet.has(key) : !key.includes('_');
        if (isReq) {
          reqCount++;
          if (isFiredActive) reqSatisfiedCount++;
        } else {
          optCount++;
          if (isFiredActive) optSatisfiedCount++;
        }
      }
    }

    list.sort((a, b) => b[1].progress - a[1].progress);

    const allFiredSignal = total > 0 && satisfied === total;
    const reqSatisfiedSignal = hasReqConfig
      ? reqSatisfiedCount === reqExitSignals.length
      : (reqCount === 0 || reqSatisfiedCount === reqCount);

    const optSatisfiedSignal = optCount === 0 || optSatisfiedCount > 0;
    const comboSatisfiedSignal = reqSatisfiedSignal && optSatisfiedSignal;
    const criteriaMetSignal = logic === 'all' ? allFiredSignal : logic === 'combo' ? comboSatisfiedSignal : satisfied > 0;

    return {
      entries: list,
      satisfiedCount: satisfied,
      totalCount: total,
      allFired: allFiredSignal,
      comboSatisfied: comboSatisfiedSignal,
      criteriaMet: criteriaMetSignal
    };
  }, [status, trade?.strategy_config?.required_exit_signals, trade?.required_exit_signals, logic]);

  // These hooks must be called unconditionally
  const handleUpdateDelay = async (key, val) => {
    let newDelay;
    if (typeof val === 'string' && /^\d+c$/.test(val)) {
      newDelay = val;
    } else {
      const parsed = Number(val);
      if (isNaN(parsed) || parsed < 0) return;
      newDelay = parsed;
    }
    
    const currentDelays = trade.strategy_config?.exit_signal_delays || {};
    const payload = {
      strategy_config: {
        exit_signal_delays: { ...currentDelays, [key]: newDelay }
      }
    };
    await updateActiveTradeConfig(trade.id || trade.symbol, payload);
    setEditingDelay(null);
    setTempDelay('');
  };

  const handleUpdateParam = async (sigKey, baseParamKey, val) => {
    const baseType = getBaseSignalType(sigKey);
    const storeKey = getParamStoreKey(sigKey, baseType, baseParamKey);

    let nextVal;
    if (val === 'true' || val === 'false') {
      nextVal = val === 'true';
    } else {
      const num = Number(val);
      nextVal = isNaN(num) || val === '' ? val : num;
    }

    const currentParams = trade.strategy_config?.signal_params || {};
    const payload = {
      strategy_config: {
        signal_params: { ...currentParams, [storeKey]: nextVal }
      }
    };

    try {
      await updateActiveTradeConfig(trade.id || trade.symbol, payload);
    } catch (e) {
      console.error(e);
    }
    setEditingParam(null);
    setTempParamVal('');
  };

  if (!status || entries.length === 0) return null;
  const mark = Number(trade.current_price || trade.mark_price || 0)
  const isLong = trade.direction === 'LONG'
  const entryPrice = Number(trade.entry_price || 0)
  const qty = Number(trade.qty || 0)
  const riskUsdt = Number(trade.initial_risk_usdt || trade.risk_usdt || Math.abs(trade.entry_price - (trade.initial_sl || trade.sl_price)) * trade.qty || 0)

  return (
    <div className="bg-surface border border-border rounded-2xl p-3 md:p-5 shadow-sm flex flex-col text-left min-w-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 flex-wrap mb-2 md:mb-5 min-w-0">
        <div className="flex flex-col gap-0.5 min-w-0">
          <SectionLabel className={cn("mb-0 flex items-center gap-1.5 min-w-0", criteriaMet ? "text-red" : satisfiedCount > 0 ? "text-amber" : "text-dim")}>
            {criteriaMet ? <Zap size={11} className="fill-red shrink-0" /> : satisfiedCount > 0 ? <Activity size={11} className="shrink-0" /> : <ShieldCheck size={11} className="shrink-0" />}
            <span className="md:inline hidden">{criteriaMet ? 'Ready to Exit' : satisfiedCount > 0 ? 'Risk Building' : 'Watching'}</span>
            <span className="md:hidden inline">{criteriaMet ? 'EXIT' : satisfiedCount > 0 ? 'RISK' : 'WAIT'}</span>
          </SectionLabel>
          <div className="text-[7px] md:text-[8px] text-dim font-bold uppercase tracking-widest opacity-60">
            {logic === 'all' ? 'Match All (AND)' : logic === 'combo' ? 'Match Combo (AND + ANY)' : 'Match Any (OR)'}
          </div>
        </div>
        <div className="flex items-center gap-2 md:gap-4 flex-wrap justify-end min-w-0 max-w-full">
           {/* Interactive Mode Toggle switch */}
           <div className="flex items-center gap-1.5 bg-background/40 border border-border/30 rounded-xl px-2 py-0.5 h-6">
             <span className="text-[7px] md:text-[8px] font-black text-dim uppercase tracking-wider select-none">Interactive Editing:</span>
             <button
               type="button"
               onClick={() => setInteractiveEnabled(!interactiveEnabled)}
               className={cn(
                 "relative inline-flex h-3.5 w-6 shrink-0 cursor-pointer rounded-full border border-transparent transition-colors duration-200 ease-in-out focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
                 interactiveEnabled ? "bg-accent" : "bg-surface-light border-border/40"
               )}
               aria-pressed={interactiveEnabled}
               aria-label="Toggle Interactive Editing Mode"
             >
               <span
                 className={cn(
                   "pointer-events-none inline-block h-2.5 w-2.5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out",
                   interactiveEnabled ? "translate-x-2.5" : "translate-x-0"
                 )}
               />
             </button>
           </div>

           <div className="flex items-center gap-2">
             <div className="flex -space-x-1">
                {entries.map(([key, s]) => (
                   <div key={key} className={cn(
                     "w-2 h-2 md:w-3 md:h-3 rounded-full border border-surface transition-all duration-500",
                     s.fired && s.active ? "bg-green shadow-lg shadow-green/20" : "bg-dim/20"
                   )} />
                ))}
             </div>
             <span className={cn("text-[9px] md:text-[10px] font-black uppercase tracking-tighter", satisfiedCount > 0 ? (allFired ? "text-red" : "text-amber") : "text-dim")}>
                {satisfiedCount}/{totalCount}
             </span>
           </div>
        </div>
      </div>

      <div className="flex flex-col gap-1.5 md:gap-4 flex-1">
        {/* Dedicated Trailing Stop Loss Exit Guard Card */}
        {trade.strategy_config?.trailing_stop_enabled && (() => {
          const cfg = trade.strategy_config;
          const trailingType = cfg.trailing_stop_type || 'pct';
          const activationRr = Number(cfg.trailing_activation_rr || 0);
          const currentRr = Number(trade.rr || 0);
          const isActivated = activationRr <= 0 || currentRr >= activationRr;

          const slPrice = Number(trade.sl_price || 0);
          const slDistPct = mark > 0 && slPrice > 0 ? (Math.abs(mark - slPrice) / mark) * 100 : 0;
          const slPnl = slPrice > 0 && entryPrice > 0 && qty > 0
            ? (slPrice - entryPrice) * qty * (isLong ? 1 : -1)
            : null;

          const trailingDistLabel = trailingType === 'rr'
            ? `${cfg.trailing_stop_rr || 1.0} R`
            : `${cfg.trailing_stop_distance_pct || 1.0}%`;

          return (
            <div className="bg-background/60 border border-accent/25 rounded-xl p-2.5 md:p-3 shadow-sm flex flex-col gap-2 min-w-0">
              <div className="flex items-center justify-between gap-2 flex-wrap min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <RefreshCw size={12} className="text-accent animate-spin shrink-0" />
                  <span className="text-xs font-black uppercase tracking-tight text-accent font-mono truncate">
                    Trailing Stop Guard
                  </span>
                  <span className="text-[7.5px] font-mono font-bold bg-accent/15 border border-accent/30 text-accent px-1.5 py-0.2 rounded uppercase shrink-0">
                    {trailingDistLabel}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0 max-w-full">
                  <span className={cn(
                    "text-[7.5px] font-mono font-black uppercase px-1.5 py-0.2 rounded border leading-none truncate max-w-full",
                    isActivated
                      ? "bg-green/10 text-green border-green/30 shadow-[0_0_6px_rgba(0,229,160,0.2)]"
                      : "bg-amber/10 text-amber border-amber/30 animate-pulse"
                  )}>
                    {isActivated ? "⚡ ACTIVE (Trailing)" : `🎯 ACTIVATES AT ${activationRr}R`}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 gap-2 bg-surface/60 rounded-lg p-2 border border-border/40 text-[9px] font-mono">
                <div className="flex flex-col gap-0.5">
                  <span className="text-dim/70 text-[7.5px] uppercase font-black">Live Trailing SL</span>
                  <span className="font-bold text-text">{fmtUSD(slPrice)}</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-dim/70 text-[7.5px] uppercase font-black">Dist to SL</span>
                  <span className="font-bold text-amber">{toSafeNum(slDistPct).toFixed(2)}%</span>
                </div>
                <div className="flex flex-col gap-0.5 col-span-2 md:col-span-1">
                  <span className="text-dim/70 text-[7.5px] uppercase font-black">Floor P&L at Trigger</span>
                  <span className={cn("font-bold", slPnl !== null ? pnlClass(slPnl) : "text-dim")}>
                    {slPnl !== null ? fmtUSD(slPnl) : "---"}
                  </span>
                </div>
              </div>
            </div>
          );
        })()}

        {entries.map(([key, s]) => {
          const isFired = s.fired && s.active
          const threshold = Number(s.threshold) || 0

          // Unified Exit Estimation from backend (if present) or fallback calculation
          const sigEst = trade.exit_estimation?.signalEstimations?.[key];

          const rawEstPnl = sigEst?.estimatedPnl !== undefined && sigEst?.estimatedPnl !== null
            ? sigEst.estimatedPnl
            : (s.threshold_is_price
                ? (threshold - entryPrice) * qty * (isLong ? 1 : -1)
                : null);
          const livePnl = (mark && entryPrice && qty)
            ? (mark - entryPrice) * qty * (isLong ? 1 : -1)
            : null;
          const estPnl = (rawEstPnl !== null && livePnl !== null)
            ? Math.min(rawEstPnl, livePnl)
            : rawEstPnl;
          const estRr = sigEst?.estimatedR !== undefined && sigEst?.estimatedR !== null
            ? sigEst.estimatedR
            : ((estPnl !== null && riskUsdt > 0) ? (estPnl / riskUsdt) : null);

          const { timeframe, params } = getSignalInfo(key, trade.strategy_config);

          return (
            <SignalGauge
              key={key}
              label={s.label || key}
              value={s.value}
              threshold={s.threshold}
              unit={s.unit}
              fired={s.fired}
              active={s.active}
              remainingDelay={s.remaining_delay}
              configDelay={s.config_delay}
              insufficientData={s.insufficientData}
              thresholdIsPrice={s.threshold_is_price}
              isLong={isLong}
              entryPrice={entryPrice}
              markPrice={mark}
              qty={qty}
              riskUsdt={riskUsdt}
              signalKey={s.key || key}
              signal={s}
              signalMetric={s.metric}
              signalDescription={s.description}
              signalEstimation={sigEst}
              strategyConfig={trade.strategy_config}
              type="exit"
            >
              {/* Delay control overrides and inline editing */}
              {s.remaining_delay > 0 && !isFired && (
                <div className="flex items-center justify-between gap-2 flex-wrap text-[9px] font-mono mb-1.5 min-w-0">
                  <span className="text-dim/60 font-black uppercase shrink-0">Delay Override:</span>
                  <div className={cn(
                    "flex items-center gap-1 bg-amber/10 text-amber px-1.5 py-0.5 rounded border border-amber/20 transition-colors",
                    interactiveEnabled ? "cursor-pointer hover:bg-amber/20" : "cursor-not-allowed opacity-80"
                  )}>
                    <Clock size={8} />
                    {editingDelay === key && interactiveEnabled ? (
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          className="w-12 bg-transparent text-amber font-mono outline-none focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none rounded px-1 text-[9px]"
                          value={tempDelay}
                          onChange={(e) => setTempDelay(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleUpdateDelay(key, tempDelay)}
                          aria-label={`Edit exit delay for ${s.label || key}`}
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={() => handleUpdateDelay(key, tempDelay)}
                          className="text-green focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none rounded p-0.5"
                          aria-label={`Save exit delay for ${s.label || key}`}
                        >
                          <CheckCircle2 size={10} />
                        </button>
                      </div>
                    ) : (
                      <span
                        className={cn(
                          "tabular-nums whitespace-nowrap inline-block min-w-[7ch] text-right",
                          interactiveEnabled ? "cursor-pointer hover:underline" : "cursor-not-allowed"
                        )}
                        onClick={() => {
                          if (!interactiveEnabled) return;
                          setEditingDelay(key);
                          setTempDelay(String(s.config_delay || Math.round(s.remaining_delay)));
                        }}
                      >
                        {s.config_delay && typeof s.config_delay === 'string' && s.config_delay.endsWith('c')
                          ? `${s.config_delay} (${formatDuration(s.remaining_delay * 1000)})`
                          : formatDuration(s.remaining_delay * 1000)
                        }
                      </span>
                    )}
                    {editingDelay !== key && interactiveEnabled && (
                      <button
                        type="button"
                        onClick={() => handleUpdateDelay(key, 0)}
                        className="text-[7px] bg-red/20 px-1 rounded hover:bg-red/30 transition-colors focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none"
                        aria-label={`Skip exit delay for ${s.label || key}`}
                      >
                        SKIP
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Technical signal parameters and relevant live details */}
              <div className="flex flex-col gap-1">
                {/* Parameters badges */}
                {params.length > 0 && (
                  <div className="flex flex-wrap gap-1 items-center">
                    <span className="text-[7px] text-dim/50 uppercase font-black tracking-wider">Params:</span>
                    {params.map((p, pIdx) => {
                      const baseType = getBaseSignalType(key);
                      const storeKey = getParamStoreKey(key, baseType, p.key);
                      const isEditing = editingParam?.sigKey === key && editingParam?.storeKey === storeKey;
                      const displayVal = p.rawValue !== undefined ? p.rawValue : p.value;

                      if (isEditing) {
                        return (
                          <div
                            key={pIdx}
                            className="inline-flex items-center gap-1 bg-background border border-accent/40 rounded px-1.5 py-0.5 h-6 shadow-sm"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span className="text-[7px] text-accent font-black uppercase font-mono mr-0.5">{p.label}:</span>
                            {p.type === 'select' ? (
                              <BrandedSelect
                                value={tempParamVal}
                                aria-label={p.label}
                                size="xs"
                                onChange={(e) => {
                                  const next = e.target.value;
                                  setTempParamVal(next);
                                  handleUpdateParam(key, p.key, next);
                                }}
                                className="h-5 min-h-[20px] w-auto min-w-[56px] px-1.5 py-0 rounded bg-surface/90 border-border/60 font-mono text-[9px] font-bold"
                              >
                                {p.options.map(opt => (
                                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                                ))}
                              </BrandedSelect>
                            ) : p.type === 'boolean' ? (
                              <BrandedSelect
                                value={tempParamVal}
                                aria-label={p.label}
                                size="xs"
                                onChange={(e) => {
                                  const next = e.target.value;
                                  setTempParamVal(next);
                                  handleUpdateParam(key, p.key, next);
                                }}
                                className="h-5 min-h-[20px] w-auto min-w-[48px] px-1.5 py-0 rounded bg-surface/90 border-border/60 font-mono text-[9px] font-bold"
                              >
                                <option value="true">Yes</option>
                                <option value="false">No</option>
                              </BrandedSelect>
                            ) : (
                              <input
                                type="text"
                                value={tempParamVal}
                                onChange={(e) => setTempParamVal(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') handleUpdateParam(key, p.key, tempParamVal);
                                  if (e.key === 'Escape') setEditingParam(null);
                                }}
                                onBlur={() => handleUpdateParam(key, p.key, tempParamVal)}
                                className="w-10 bg-transparent font-mono text-[8px] font-bold text-text outline-none border-b border-white/20 px-0.5 h-4 focus-visible:border-accent"
                                autoFocus
                              />
                            )}
                            <button
                              type="button"
                              onClick={() => handleUpdateParam(key, p.key, tempParamVal)}
                              className="text-green hover:text-green p-0.5 focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none"
                              aria-label="Save parameter"
                            >
                              <CheckCircle2 size={10} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingParam(null)}
                              className="text-red hover:text-red p-0.5 focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none"
                              aria-label="Cancel editing"
                            >
                              <XCircle size={10} />
                            </button>
                          </div>
                        );
                      }

                      return (
                        <button
                          key={pIdx}
                          type="button"
                          onClick={(e) => {
                            if (!interactiveEnabled) return;
                            e.stopPropagation();
                            setEditingParam({ sigKey: key, storeKey });
                            setTempParamVal(String(displayVal));
                          }}
                          className={cn(
                            "text-[7.5px] font-mono text-dim/80 bg-white/[0.04] px-1.5 py-0.5 rounded border border-white/[0.05] transition-all duration-200 flex items-center gap-0.5 group/param focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                            interactiveEnabled
                              ? "hover:bg-accent/10 hover:border-accent/30 hover:text-accent hover:shadow-[0_0_8px_rgba(91,111,255,0.1)] cursor-pointer"
                              : "cursor-not-allowed opacity-90"
                          )}
                          aria-label={interactiveEnabled ? `Edit ${p.label} parameter (current: ${p.value})` : `${p.label} parameter: ${p.value}`}
                        >
                          <span className={cn("text-dim/50 uppercase mr-0.5", interactiveEnabled && "group-hover/param:text-accent/50")}>{p.label}:</span>
                          <span className={cn("font-bold text-text/80", interactiveEnabled && "group-hover/param:text-accent")}>{p.value}</span>
                          {interactiveEnabled && <span className="opacity-0 group-hover/param:opacity-100 transition-opacity duration-150 text-[6.5px] text-accent/80 ml-0.5">✎</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
                {/* Live description/relevancy details */}
                {s.description && (
                  <p className="text-[8px] md:text-[9px] text-dim/70 leading-relaxed font-medium">
                    <span className="text-accent/60 mr-1 font-mono">➔</span>
                    {s.description}
                  </p>
                )}
              </div>
            </SignalGauge>
          )
        })}
      </div>

      <div className="mt-2.5 md:mt-6 flex items-center gap-2 md:gap-3 p-2.5 md:p-4 bg-white/[0.03] border border-white/[0.08] rounded-2xl">
        <Info size={10} className="text-dim shrink-0" />
        <p className="text-[7px] md:text-[8px] text-dim font-bold uppercase tracking-widest leading-normal">
          {logic === 'all'
            ? 'All technical conditions must be satisfied simultaneously to trigger an automated exit.'
            : 'Any single technical signal reaching its threshold will trigger an immediate trade liquidation.'}
        </p>
      </div>
    </div>
  )
})

const EntrySignalContext = memo(({ trade, activeSessionConfig }) => {
  const [isSyncingCandles, setIsSyncingCandles] = useState(false);

  const signalParams = trade?.strategy_config?.signal_params || activeSessionConfig?.signal_params;

  const paramEntries = useMemo(() => {
    if (!signalParams) return [];
    return Object.entries(signalParams).filter(([_, v]) => v !== undefined && v !== null && v !== '');
  }, [signalParams]);

  const entryTs = trade?.created_at || trade?.entry_ts;
  const entryTimeFormatted = useMemo(() => {
    if (!entryTs) return 'Live Session';
    try {
      return new Date(entryTs).toLocaleString();
    } catch (e) {
      return String(entryTs);
    }
  }, [entryTs]);

  if (!trade) return null;

  const entryType = trade.entry_signal_type || trade.strategy_label || 'combo';
  const entryReason = trade.entry_reason || trade.entry_signal_reason || 'Signal conditions satisfied on entry evaluation pass';
  const strategyLabel = trade.strategy_label || activeSessionConfig?.strategy_label || 'Momentum Strategy';
  const initialRisk = toSafeNum(trade.initial_risk_usdt || trade.risk_usdt, 0);
  const entryDailyChange = toSafeNum(trade.entry_daily_change_pct, 0);
  const scanInterval = trade.strategy_config?.scan_interval || activeSessionConfig?.scan_interval || '1m';

  return (
    <div className="bg-surface border border-border rounded-2xl p-3 md:p-5 shadow-sm flex flex-col gap-3 min-w-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 flex-wrap mb-0 min-w-0">
        <SectionLabel className="mb-0 flex items-center gap-1.5 text-accent min-w-0">
          <Zap size={14} className="fill-accent text-accent shrink-0" /> <span className="truncate">Entry Signal Context & Execution Metadata</span>
        </SectionLabel>
        <span className="text-[8px] font-mono font-bold bg-accent/10 border border-accent/20 text-accent px-2 py-0.5 rounded-full uppercase max-w-full truncate strategy-name">
          {strategyLabel}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 min-w-0">
        {/* Entry Trigger & Signal Type */}
        <div className="bg-background/50 border border-border/40 rounded-xl p-3 flex flex-col gap-1.5 min-w-0">
          <span className="text-[8px] font-black text-dim uppercase tracking-widest flex items-center gap-1">
            <Activity size={10} className="text-accent shrink-0" /> Trigger Signal
          </span>
          <span className="font-mono text-xs font-bold text-text uppercase tracking-tight break-words">
            {entryType.replace(/_/g, ' ')}
          </span>
          <p className="text-[9px] text-dim/80 font-medium leading-normal mt-0.5 break-words">
            {entryReason}
          </p>
        </div>

        {/* Execution Risk & Sizing Context */}
        <div className="bg-background/50 border border-border/40 rounded-xl p-3 flex flex-col gap-1.5 min-w-0">
          <span className="text-[8px] font-black text-dim uppercase tracking-widest flex items-center gap-1">
            <BarChart3 size={10} className="text-amber shrink-0" /> Execution Risk & Timing
          </span>
          <div className="flex items-center justify-between gap-2 text-xs font-mono min-w-0">
            <span className="text-dim shrink-0">Initial Risk:</span>
            <span className="font-bold text-red truncate">{fmtUSD(initialRisk)}</span>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs font-mono min-w-0">
            <span className="text-dim shrink-0">24h Δ at Entry:</span>
            <span className={cn("font-bold truncate", pnlClass(entryDailyChange))}>
              {entryDailyChange >= 0 ? '+' : ''}{entryDailyChange.toFixed(2)}%
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-[9px] font-mono text-dim/70 mt-0.5 min-w-0">
            <span className="shrink-0">Entered At:</span>
            <span className="text-right break-words min-w-0">{entryTimeFormatted}</span>
          </div>
        </div>

        {/* Timeframe & Candle Warmup Status */}
        {(() => {
          const exitSignals = trade.exit_signals_status || {};
          let warmingItem = null;
          for (const key in exitSignals) {
            if (Object.prototype.hasOwnProperty.call(exitSignals, key)) {
              const s = exitSignals[key];
              if (s && (s.is_warming_up || s.insufficientData)) {
                warmingItem = { key, ...s };
                break;
              }
            }
          }

          let warmupInfo = {
            isWarmingUp: false,
            text: 'Completed',
            detail: 'All indicator buffers converged across entry & exit timeframes.',
          };

          if (warmingItem) {
            const candles = warmingItem.warmup_candles ?? warmingItem.value ?? 0;
            const required = warmingItem.required_warmup ?? warmingItem.threshold ?? 70;
            const tf = warmingItem.warmup_tf || trade.strategy_config?.signal_timeframes?.[warmingItem.key] || scanInterval;
            const pct = required > 0 ? Math.min(100, Math.round((candles / required) * 100)) : 0;
            warmupInfo = {
              isWarmingUp: true,
              tf,
              text: `In Progress (${candles}/${required} - ${tf})`,
              detail: `Exit indicator (${warmingItem.label || warmingItem.key}) warmup in progress: ${candles}/${required} candles (${pct}%) for ${tf}`,
            };
          }

          const handleSyncCandles = async (tf) => {
            if (isSyncingCandles || !trade?.symbol || !tf) return;
            setIsSyncingCandles(true);
            try {
              const res = await sessionAPI.backfillKlines(trade.symbol, tf);
              const data = res?.data;

              if (data?.trade) {
                useTradingStore.setState(st => ({
                  activeTrades: (st.activeTrades || []).map(t =>
                    (t.id === data.trade.id || t.symbol === data.trade.symbol)
                      ? { ...t, ...data.trade }
                      : t
                  )
                }));
              }

              useTradingStore.getState().addAlert({
                level: data?.isWarmupComplete ? 'success' : 'info',
                title: data?.isWarmupComplete ? 'Warmup Complete' : 'Candles Synced',
                message: data?.message || `Synced ${tf} candles for ${trade.symbol}.`
              });
            } catch (err) {
              const msg = err.response?.data?.message || err.message || 'Failed to sync candles.';
              useTradingStore.getState().addAlert({
                level: 'warn',
                title: 'Sync Notice',
                message: msg
              });
            } finally {
              setIsSyncingCandles(false);
            }
          };

          return (
            <div className="bg-background/50 border border-border/40 rounded-xl p-3 flex flex-col gap-1.5 md:col-span-2 lg:col-span-1 min-w-0">
              <span className="text-[8px] font-black text-dim uppercase tracking-widest flex items-center gap-1">
                <Clock size={10} className={warmupInfo.isWarmingUp ? "text-amber shrink-0" : "text-green shrink-0"} /> Timeframe & Warmup Status
              </span>
              <div className="flex items-center justify-between gap-2 text-xs font-mono min-w-0">
                <span className="text-dim shrink-0">Scan Interval:</span>
                <span className="font-bold text-text truncate">{scanInterval}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs font-mono min-w-0">
                <span className="text-dim shrink-0">Warmup Candles:</span>
                <Tooltip content={warmupInfo.detail}>
                  <span className={cn(
                    "font-bold flex items-center gap-1 cursor-help min-w-0 truncate",
                    warmupInfo.isWarmingUp ? "text-amber" : "text-green"
                  )}>
                    {warmupInfo.isWarmingUp ? <Loader2 size={11} className="animate-spin text-amber shrink-0" /> : <CheckCircle2 size={11} className="shrink-0" />}
                    <span className="truncate">{warmupInfo.text}</span>
                  </span>
                </Tooltip>
              </div>
              <span className={cn(
                "text-[8px] uppercase tracking-wider font-bold mt-0.5 break-words",
                warmupInfo.isWarmingUp ? "text-amber/90" : "text-dim/60"
              )}>
                {warmupInfo.isWarmingUp ? `⚠️ ${warmupInfo.detail}` : 'Chart execution timing synced with WebSocket price ticks'}
              </span>

              {warmupInfo.isWarmingUp && (
                <button
                  type="button"
                  disabled={isSyncingCandles}
                  onClick={() => handleSyncCandles(warmupInfo.tf)}
                  className={cn(
                    "mt-1 px-2.5 py-1 bg-amber/10 hover:bg-amber/20 border border-amber/30 text-amber rounded-lg text-[9px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-amber focus-visible:outline-none",
                    isSyncingCandles && "opacity-70 cursor-wait"
                  )}
                  aria-label={`Manually sync ${warmupInfo.tf} candles for ${trade.symbol}`}
                >
                  <RefreshCw size={10} className={cn(isSyncingCandles && "animate-spin")} />
                  {isSyncingCandles ? `Syncing ${warmupInfo.tf}...` : `Sync ${warmupInfo.tf} Candles`}
                </button>
              )}
            </div>
          );
        })()}
      </div>

      {/* Captured Entry Signal Snapshot & Lookback SL Cap Telemetry */}
      {trade.entry_signal_snapshot && (
        <div className="bg-background/40 border border-accent/25 rounded-xl p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[8px] font-black text-accent uppercase tracking-widest">
              Captured Entry Signal Snapshot
            </span>
            <div className="flex items-center gap-1.5 text-[8.5px] font-mono">
              {typeof trade.entry_signal_snapshot.cap_respected === 'boolean' && (
                <span className={cn(
                  'px-1.5 py-0.5 rounded border font-bold',
                  trade.entry_signal_snapshot.cap_respected
                    ? 'bg-green/10 border-green/30 text-green'
                    : 'bg-red/10 border-red/30 text-red'
                )}>
                  Lookback / Expansion Cap {trade.entry_signal_snapshot.cap_respected ? 'Respected ✓' : 'Exceeded'}
                </span>
              )}
              {Number.isFinite(Number(trade.entry_signal_snapshot.candidate_score)) && (
                <span className="px-1.5 py-0.5 rounded bg-surface border border-border/50 text-dim">
                  Score: <strong className="text-text">{Number(trade.entry_signal_snapshot.candidate_score).toFixed(1)}</strong>
                </span>
              )}
            </div>
          </div>
          {trade.entry_signal_snapshot.signalResult?.signals && (
            <div className="flex flex-wrap gap-1.5 min-w-0">
              {Object.entries(trade.entry_signal_snapshot.signalResult.signals).map(([sKey, sObj]) => (
                <span
                  key={sKey}
                  className={cn(
                    'inline-flex flex-wrap items-center gap-1 px-2 py-0.5 rounded border text-[8.5px] font-mono max-w-full break-words',
                    sObj?.fired
                      ? 'bg-green/10 border-green/30 text-green'
                      : 'bg-surface border-border/40 text-dim'
                  )}
                >
                  <strong className="uppercase break-words">{sKey.replace(/_/g, ' ')}</strong>
                  {sObj?.description ? `· ${sObj.description}` : (sObj?.fired ? '✓' : '')}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Configured Signal Parameters */}
      {paramEntries.length > 0 && (
        <div className="bg-background/30 border border-border/30 rounded-xl p-2.5 flex flex-col gap-1.5 min-w-0">
          <span className="text-[7.5px] font-black text-dim/70 uppercase tracking-widest">
            Configured Signal Parameters
          </span>
          <div className="flex flex-wrap gap-1.5 min-w-0">
            {paramEntries.map(([k, v]) => (
              <span key={k} className="inline-flex flex-wrap items-center gap-1 bg-surface border border-border/40 px-2 py-0.5 rounded text-[8px] font-mono max-w-full break-all">
                <span className="text-dim/60 uppercase">{k}:</span>
                <span className="font-bold text-text/90">{String(v)}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
EntrySignalContext.displayName = 'EntrySignalContext';

const ExitSignalSnapshot = memo(({ trade, activeSessionConfig }) => {
  if (!trade) return null;
  const isClosed = trade.status !== 'OPEN' || Boolean(trade.exit_ts);
  const entryPrice = toSafeNum(trade.entry_price, 0);
  const exitOrMarkPrice = toSafeNum(trade.exit_price || trade.current_price || trade.mark_price, entryPrice);
  const initialSl = toSafeNum(trade.initial_sl || trade.sl_price, 0);
  const finalSl = toSafeNum(trade.sl_price || initialSl, 0);
  const isLong = trade.direction !== 'SHORT';
  const slDistPct = entryPrice > 0 && initialSl > 0
    ? (Math.abs(entryPrice - initialSl) / entryPrice) * 100
    : 0;
  const liveSlDistPct = exitOrMarkPrice > 0 && finalSl > 0
    ? (Math.abs(exitOrMarkPrice - finalSl) / exitOrMarkPrice) * 100
    : slDistPct;
  const pnlPctVal = Number.isFinite(Number(trade.pnl_pct))
    ? Number(trade.pnl_pct)
    : (entryPrice > 0 && exitOrMarkPrice > 0
        ? ((isLong ? (exitOrMarkPrice - entryPrice) : (entryPrice - exitOrMarkPrice)) / entryPrice) * 100
        : 0);
  const exitRrVal = toSafeNum(trade.exit_rr ?? trade.rr, 0);
  const maxRrVal = toSafeNum(trade.max_rr_achieved ?? trade.max_rr, exitRrVal);
  const minRrVal = toSafeNum(trade.min_rr_achieved, 0);
  const targetRrVal = Math.max(0.5, toSafeNum(trade.tp_ratio || trade.strategy_config?.tp_ratio || activeSessionConfig?.tp_ratio, 2.0));
  const exitSignalType = (trade.exit_signal_type || trade.exit_reason || (isClosed ? 'CLOSED' : 'ACTIVE_MONITORING')).replace(/_/g, ' ');
  const exitSignalReason = trade.exit_signal_reason || (isClosed ? 'Position closed via strategy exit / stop-loss guard' : 'Live exit monitoring active');
  const exitSignalsStatus = trade.exit_signals_status && typeof trade.exit_signals_status === 'object'
    ? Object.entries(trade.exit_signals_status)
    : [];

  return (
    <div className="bg-surface border border-border rounded-2xl p-3 md:p-5 shadow-sm flex flex-col gap-3 min-w-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 flex-wrap min-w-0">
        <SectionLabel className="mb-0 flex items-center gap-1.5 text-accent min-w-0">
          <ShieldCheck size={14} className="text-accent shrink-0" /> <span className="truncate">{isClosed ? 'Exit Signal Snapshot & Realized Closure' : 'Live Exit Snapshot & Protection Telemetry'}</span>
        </SectionLabel>
        <span className={cn(
          'text-[8px] font-mono font-bold px-2 py-0.5 rounded-full uppercase border max-w-full truncate',
          pnlPctVal >= 0 ? 'bg-green/10 border-green/30 text-green' : 'bg-red/10 border-red/30 text-red'
        )}>
          {isClosed ? 'Closed Snapshot' : 'Live Exit Monitor'} · {pnlPctVal >= 0 ? '+' : ''}{pnlPctVal.toFixed(2)}% ({exitRrVal >= 0 ? '+' : ''}{exitRrVal.toFixed(2)}R)
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 min-w-0">
        <div className="bg-background/50 border border-border/40 rounded-xl p-3 flex flex-col gap-1.5 min-w-0">
          <span className="text-[8px] font-black text-dim uppercase tracking-widest">
            {isClosed ? 'Exit Trigger' : 'Active Exit State'}
          </span>
          <span className="font-mono text-xs font-bold text-text uppercase break-words">
            {exitSignalType}
          </span>
          <p className="text-[9px] text-dim/80 font-medium leading-normal break-words">
            {exitSignalReason}
          </p>
        </div>

        <div className="bg-background/50 border border-border/40 rounded-xl p-3 flex flex-col gap-1.5 font-mono text-xs min-w-0">
          <span className="text-[8px] font-black text-dim uppercase tracking-widest font-sans">
            SL Lookback & Distance Ratio
          </span>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-dim truncate">Initial SL Dist:</span>
            <span className="font-bold text-red shrink-0">-{slDistPct.toFixed(2)}% (1.00R)</span>
          </div>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-dim truncate">Final / Live SL Dist:</span>
            <span className="font-bold text-amber shrink-0">{liveSlDistPct.toFixed(2)}%</span>
          </div>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-dim truncate">{isClosed ? 'Realized PnL %:' : 'Live PnL %:'}</span>
            <span className={cn('font-bold shrink-0', pnlPctVal >= 0 ? 'text-green' : 'text-red')}>
              {pnlPctVal >= 0 ? '+' : ''}{pnlPctVal.toFixed(2)}%
            </span>
          </div>
        </div>

        <div className="bg-background/50 border border-border/40 rounded-xl p-3 flex flex-col gap-1.5 font-mono text-xs min-w-0">
          <span className="text-[8px] font-black text-dim uppercase tracking-widest font-sans">
            R:R Excursion Snapshot
          </span>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-dim truncate">{isClosed ? 'Exit R:R:' : 'Current R:R:'}</span>
            <span className={cn('font-bold shrink-0', exitRrVal >= 0 ? 'text-green' : 'text-red')}>
              {exitRrVal >= 0 ? '+' : ''}{exitRrVal.toFixed(2)}R / {targetRrVal.toFixed(2)}R
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-dim truncate">Peak MFE (Max R):</span>
            <span className="font-bold text-green shrink-0">+{maxRrVal.toFixed(2)}R</span>
          </div>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-dim truncate">Deepest MAE (Min R):</span>
            <span className={cn('font-bold shrink-0', minRrVal < 0 ? 'text-red' : 'text-dim')}>
              {minRrVal >= 0 ? '+' : ''}{minRrVal.toFixed(2)}R
            </span>
          </div>
        </div>
      </div>

      {exitSignalsStatus.length > 0 && (
        <div className="bg-background/35 border border-border/35 rounded-xl p-2.5 flex flex-col gap-1.5 min-w-0">
          <span className="text-[7.5px] font-black text-dim/80 uppercase tracking-widest">
            Recorded Exit Conditions State at Snapshot
          </span>
          <div className="flex flex-wrap gap-1.5 min-w-0">
            {exitSignalsStatus.map(([sigKey, sigVal]) => {
              const isFired = Boolean(sigVal?.fired && sigVal?.active);
              const distPct = Number.isFinite(Number(sigVal?.distPct)) ? Math.round(Number(sigVal.distPct)) : null;
              return (
                <span
                  key={sigKey}
                  className={cn(
                    'inline-flex flex-wrap items-center gap-1 px-2 py-0.5 rounded border text-[8.5px] font-mono max-w-full break-words',
                    isFired
                      ? 'bg-green/12 border-green/30 text-green font-bold'
                      : 'bg-surface border-border/40 text-dim'
                  )}
                >
                  <span className="uppercase">{sigKey.replace(/_/g, ' ')}</span>
                  <span>
                    {isFired ? '· Triggered ✓' : (distPct !== null ? `· ${Math.max(0, 100 - distPct)}% to go` : '')}
                  </span>
                </span>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
ExitSignalSnapshot.displayName = 'ExitSignalSnapshot';

const CollapsibleSection = memo(({ title, icon, badge, children, defaultOpen = false, className = '' }) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  return (
    <div className={cn("bg-surface border border-border/70 rounded-2xl overflow-hidden transition-all duration-200 shadow-sm min-w-0", className)}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        className="w-full px-3.5 sm:px-4 py-3 md:py-3.5 flex items-center justify-between gap-2 text-left hover:bg-white/[0.02] transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer min-w-0"
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="shrink-0 flex items-center">{icon}</span>
          <span className="text-[11px] font-black uppercase tracking-wider text-text/90 truncate min-w-0">{title}</span>
          {badge && (
            <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded-full bg-surface-hover border border-border text-dim max-w-[100px] sm:max-w-[180px] truncate shrink-0">
              {badge}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[9px] font-mono text-dim/60 uppercase hidden sm:inline">{isOpen ? 'Hide' : 'Show Details'}</span>
          <ChevronDown size={14} className={cn("text-dim transition-transform duration-200", isOpen && "rotate-180")} />
        </div>
      </button>
      {isOpen && (
        <div className="px-3.5 sm:px-4 pb-4 pt-2 border-t border-border/40 min-w-0 overflow-hidden">
          {children}
        </div>
      )}
    </div>
  );
});
CollapsibleSection.displayName = 'CollapsibleSection';

export const TradeDetailContent = memo(({ trade, isSyncing, onTradeClose, isClosing, confirmClose, setConfirmClose, layout = "grid" }) => {
  const activeSessionPnl = useTradingStore(state => state.totalPnl);
  const activeSessionConfig = useTradingStore(state => state.config);
  const sessionActive = useTradingStore(state => state.sessionActive);
  const activeSessionBalance = useTradingStore(state => state.balance);
  const updateActiveTradeConfig = useTradingStore(state => state.updateActiveTradeConfig);

  // Master switch to enable/disable touch/click-to-edit inline interactivity
  const [interactiveEnabled, setInteractiveEnabled] = useState(false);
  // Strictly on-demand candlestick chart toggle (zero resource overhead when closed)
  const [showChart, setShowChart] = useState(false);

  const [copiedTrace, setCopiedTrace] = useState(false);
  const diagnostics = useMemo(() => analyzeTradeDiagnostics(trade, activeSessionConfig), [trade, activeSessionConfig]);

  const handleCopyTrace = async () => {
    try {
      await navigator.clipboard.writeText(diagnostics.traceSnippet);
      setCopiedTrace(true);
      useTradingStore.getState().addAlert({
        level: 'success',
        title: 'Trace Copied',
        message: `Diagnostic trace snippet for ${trade?.symbol || 'trade'} copied to clipboard.`
      });
      setTimeout(() => setCopiedTrace(false), 2000);
    } catch (e) {
      useTradingStore.getState().addAlert({
        level: 'error',
        title: 'Copy Failed',
        message: 'Unable to write trace snippet to clipboard.'
      });
    }
  };

  // Inline Stop Loss Editor State
  const [isEditingSl, setIsEditingSl] = useState(false)
  const [tempSl, setTempSl] = useState(trade?.sl_price || trade?.current_sl || 0)

  useEffect(() => {
    if (trade && !isEditingSl) {
      setTempSl(trade.sl_price || trade.current_sl || 0);
    }
  }, [trade, isEditingSl]);

  const handleStartEditSl = () => {
    setTempSl(trade?.sl_price || trade?.current_sl || 0);
    setIsEditingSl(true);
  };

  const handleSaveSl = async () => {
    const nextSl = Number(tempSl);
    if (isNaN(nextSl) || nextSl <= 0) return;
    try {
      const payload = { current_sl: nextSl };
      const success = await updateActiveTradeConfig(trade.id || trade.symbol, payload);
      if (success) {
        setIsEditingSl(false);
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Ref to track if we just completed a successful configuration save to prevent stale overwrites
  const justSavedConfig = useRef(false)

  // Active Trade Customization Form State
  const [isEditing, setIsEditing] = useState(false)
  const [formSl, setFormSl] = useState(trade?.sl_price || trade?.current_sl || 0)

  // Force Risk Release State
  const [formForceRiskRelease, setFormForceRiskRelease] = useState(false)

  // Guard Ladder state representation
  const [formLadder, setFormLadder] = useState([])

  // Overrides configurations
  const [formOverrides, setFormOverrides] = useState({})

  // Exit Signal Delays state
  const [formDelays, setFormDelays] = useState({})

  const [savingConfig, setSavingConfig] = useState(false)

  const activeSignalKeys = useMemo(() => {
    const keys = new Set();
    if (trade?.exit_signals_status) {
      Object.keys(trade.exit_signals_status).forEach(k => keys.add(k));
    }
    if (trade?.strategy_config?.exit_signals) {
      trade.strategy_config.exit_signals.forEach(k => keys.add(k));
    }
    if (activeSessionConfig?.exit_signals) {
      activeSessionConfig.exit_signals.forEach(k => keys.add(k));
    }
    return Array.from(keys);
  }, [trade, activeSessionConfig]);

  // Reset editing mode when switching active trades
  useEffect(() => {
    setIsEditing(false);
  }, [trade?.id]);

  // Sync state with trade details whenever they refresh/mount (skip when actively editing)
  useEffect(() => {
    if (trade && !isEditing) {
      if (justSavedConfig.current) {
        // Skip overwriting local state because we just saved these exact values!
        justSavedConfig.current = false;
        return;
      }
      setFormSl(trade.sl_price || trade.current_sl || 0)
      setFormForceRiskRelease(trade.strategy_config?.force_risk_release === true)

      const triggers = trade.live_rr_sequence || []
      const exits = trade.exit_rr_sequence || []
      const ladderPairs = triggers.map((trigger, idx) => ({
        id: `ladder-${trigger}-${idx}-${Math.random()}`,
        trigger,
        exit: exits[idx] !== undefined ? exits[idx] : 0,
      }))
      setFormLadder(ladderPairs)

      const sc = trade.strategy_config?.signal_params || {}
      const dynamicOverrides = {};
      activeSignalKeys.forEach(sigKey => {
        const baseType = getBaseSignalType(sigKey);
        const { params } = getSignalInfo(sigKey, trade.strategy_config || {});
        params.forEach(p => {
          const storeKey = getParamStoreKey(sigKey, baseType, p.key);
          dynamicOverrides[storeKey] = sc[storeKey] !== undefined ? String(sc[storeKey]) : '';
        });
      });
      setFormOverrides(dynamicOverrides);

      // Initialize delay values for each active signal
      const localDelays = trade.strategy_config?.exit_signal_delays || {}
      const globalDelays = activeSessionConfig?.exit_signal_delays || {}
      const delaysObj = {}
      activeSignalKeys.forEach(key => {
        delaysObj[key] = localDelays[key] !== undefined ? localDelays[key] : (globalDelays[key] ?? 0);
      })
      setFormDelays(delaysObj)
    }
  }, [trade, activeSessionConfig, activeSignalKeys, isEditing])

  const ladderValidationError = useMemo(() => {
    if (formLadder.length === 0) return null;
    for (let i = 0; i < formLadder.length; i++) {
      const row = formLadder[i];
      if (isNaN(row.trigger) || isNaN(row.exit)) {
        return "All triggers and exits must be valid numbers.";
      }
      if (i > 0) {
        if (Number(row.trigger) <= Number(formLadder[i-1].trigger)) {
          return "Guard Ladder triggers must be in strictly ascending order.";
        }
      }
    }
    return null;
  }, [formLadder])

  const handleSortLadder = () => {
    setFormLadder((prev) => {
      return [...prev].sort((a, b) => Number(a.trigger || 0) - Number(b.trigger || 0));
    });
  }

  const handleAddLadderRow = () => {
    const lastRow = formLadder[formLadder.length - 1]
    const nextTrigger = lastRow ? Number(lastRow.trigger) + 1.0 : 1.0
    const nextExit = lastRow ? Number(lastRow.exit) + 0.5 : 0.5
    const newRow = { id: `ladder-add-${Date.now()}-${Math.random()}`, trigger: nextTrigger, exit: nextExit }
    setFormLadder([...formLadder, newRow].sort((a, b) => Number(a.trigger || 0) - Number(b.trigger || 0)))
  }

  const handleRemoveLadderRow = (idx) => {
    setFormLadder(formLadder.filter((_, i) => i !== idx))
  }

  const handleUpdateLadderRow = (idx, field, value) => {
    setFormLadder(formLadder.map((row, i) =>
      i === idx ? { ...row, [field]: Number(value) } : row
    ))
  }

  const handleCopyFormLadderToClipboard = () => {
    const text = formLadder.map(r => `${r.trigger} -> ${r.exit}`).join('\n');
    navigator.clipboard.writeText(text);
    useTradingStore.getState().addAlert({
      level: 'info',
      title: 'Milestones Copied',
      message: 'Guard Ladder milestones copied to clipboard.'
    });
  };

  const handlePasteFormLadderFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return;
      const lines = text.split(/[\r\n]+/);
      const parsedPairs = [];
      lines.forEach(line => {
        const trimmed = line.trim();
        if (!trimmed) return;
        if (trimmed.includes('->') || trimmed.includes(':') || trimmed.includes(',')) {
          const parts = trimmed.split(/->|:|,/);
          const trig = parseFloat(parts[0]);
          const ex = parseFloat(parts[1] ?? '0');
          if (!isNaN(trig)) {
            parsedPairs.push({ trigger: trig, exit: isNaN(ex) ? 0 : ex });
          }
        } else {
          const val = parseFloat(trimmed);
          if (!isNaN(val)) {
            parsedPairs.push({ trigger: val, exit: Math.max(0, val - 1) });
          }
        }
      });
      if (parsedPairs.length > 0) {
        parsedPairs.sort((a, b) => a.trigger - b.trigger);
        const newRows = parsedPairs.map((p, idx) => ({
          id: `ladder-paste-${Date.now()}-${idx}-${Math.random()}`,
          trigger: p.trigger,
          exit: p.exit
        }));
        setFormLadder(newRows);
        useTradingStore.getState().addAlert({
          level: 'success',
          title: 'Milestones Pasted',
          message: `Pasted ${parsedPairs.length} milestones into form.`
        });
      }
    } catch (err) {
      useTradingStore.getState().addAlert({
        level: 'warn',
        title: 'Paste Failed',
        message: 'Could not read clipboard. Please check formatting.'
      });
    }
  };

  const handleCopyEditorConfigToClipboard = async () => {
    try {
      const sortedLadder = [...formLadder].sort((a, b) => Number(a.trigger || 0) - Number(b.trigger || 0));
      const live_rr_sequence = sortedLadder.map(r => Number(r.trigger));
      const exit_rr_sequence = sortedLadder.map(r => Number(r.exit));

      const signal_params = {};
      Object.entries(formOverrides).forEach(([k, v]) => {
        if (v !== '' && v !== null && v !== undefined) {
          const num = Number(v);
          if (!isNaN(num) && v !== '') {
            signal_params[k] = num;
          } else if (v === 'true' || v === 'false') {
            signal_params[k] = v === 'true';
          } else {
            signal_params[k] = v;
          }
        }
      });

      const exit_signal_delays = {};
      Object.entries(formDelays).forEach(([k, v]) => {
        if (v !== '' && v !== null && v !== undefined) {
          if (typeof v === 'string' && /^\d+c$/.test(v)) {
            exit_signal_delays[k] = v;
          } else {
            const num = Number(v);
            if (!isNaN(num) && num >= 0) {
              exit_signal_delays[k] = num;
            }
          }
        }
      });

      const configPayload = {
        current_sl: Number(formSl),
        live_rr_sequence,
        exit_rr_sequence,
        strategy_config: {
          signal_params,
          exit_signal_delays,
          force_risk_release: formForceRiskRelease
        }
      };

      await navigator.clipboard.writeText(JSON.stringify(configPayload, null, 2));
      useTradingStore.getState().addAlert({
        level: 'success',
        title: 'Config Copied',
        message: 'Active Exit Guard configuration JSON copied to clipboard.'
      });
    } catch (e) {
      useTradingStore.getState().addAlert({
        level: 'error',
        title: 'Copy Failed',
        message: 'Unable to write configuration to clipboard.'
      });
    }
  };

  const handlePasteEditorConfigFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        useTradingStore.getState().addAlert({
          level: 'warning',
          title: 'Clipboard Empty',
          message: 'No clipboard content found to paste.'
        });
        return;
      }
      const parsed = JSON.parse(text);

      if (parsed.current_sl && !isNaN(Number(parsed.current_sl))) {
        setFormSl(Number(parsed.current_sl));
      }

      const triggers = Array.isArray(parsed.live_rr_sequence) ? parsed.live_rr_sequence : [];
      const exits = Array.isArray(parsed.exit_rr_sequence) ? parsed.exit_rr_sequence : [];
      if (triggers.length > 0) {
        const newLadder = triggers.map((trigger, idx) => ({
          id: `ladder-paste-cfg-${Date.now()}-${idx}-${Math.random()}`,
          trigger: Number(trigger),
          exit: exits[idx] !== undefined ? Number(exits[idx]) : 0
        })).sort((a, b) => a.trigger - b.trigger);
        setFormLadder(newLadder);
      }

      const sc = parsed.strategy_config || {};
      if (sc.force_risk_release !== undefined) {
        setFormForceRiskRelease(Boolean(sc.force_risk_release));
      }

      if (sc.signal_params && typeof sc.signal_params === 'object') {
        const newOverrides = { ...formOverrides };
        Object.entries(sc.signal_params).forEach(([k, v]) => {
          newOverrides[k] = String(v);
        });
        setFormOverrides(newOverrides);
      }

      if (sc.exit_signal_delays && typeof sc.exit_signal_delays === 'object') {
        const newDelays = { ...formDelays };
        Object.entries(sc.exit_signal_delays).forEach(([k, v]) => {
          newDelays[k] = v;
        });
        setFormDelays(newDelays);
      }

      useTradingStore.getState().addAlert({
        level: 'success',
        title: 'Config Pasted',
        message: 'Active Exit Guard configuration loaded from clipboard.'
      });
    } catch (err) {
      useTradingStore.getState().addAlert({
        level: 'error',
        title: 'Paste Failed',
        message: 'Invalid JSON exit guard configuration in clipboard.'
      });
    }
  };

  const handleSaveTradeConfig = async () => {
    if (ladderValidationError) return;
    setSavingConfig(true)
    try {
      const sortedLadder = [...formLadder].sort((a, b) => Number(a.trigger || 0) - Number(b.trigger || 0))
      const live_rr_sequence = sortedLadder.map(r => Number(r.trigger))
      const exit_rr_sequence = sortedLadder.map(r => Number(r.exit))

      const signal_params = {}
      Object.entries(formOverrides).forEach(([k, v]) => {
        if (v !== '' && v !== null && v !== undefined) {
          const num = Number(v);
          if (!isNaN(num) && v !== '') {
            signal_params[k] = num;
          } else if (v === 'true' || v === 'false') {
            signal_params[k] = v === 'true';
          } else {
            signal_params[k] = v;
          }
        }
      });

      const exit_signal_delays = {}
      Object.entries(formDelays).forEach(([k, v]) => {
        if (v !== '' && v !== null && v !== undefined) {
          if (typeof v === 'string' && /^\d+c$/.test(v)) {
            exit_signal_delays[k] = v;
          } else {
            const num = Number(v);
            if (!isNaN(num) && num >= 0 && num <= 86400) {
              exit_signal_delays[k] = num;
            }
          }
        }
      })

      const initialSlVal = Number(trade?.sl_price ?? trade?.current_sl ?? 0);
      const nextSlVal = Number(formSl);
      const slChanged = formSl !== '' && Number.isFinite(nextSlVal) && Math.abs(nextSlVal - initialSlVal) > 1e-12;

      const payload = {
        ...(slChanged ? { current_sl: nextSlVal } : {}),
        live_rr_sequence,
        exit_rr_sequence,
        strategy_config: {
          signal_params,
          exit_signal_delays,
          force_risk_release: formForceRiskRelease
        }
      }

      const success = await updateActiveTradeConfig(trade.id || trade.symbol, payload)
      if (success) {
        justSavedConfig.current = true
        setIsEditing(false)
      }
    } catch (e) {
      console.error(e)
    } finally {
      setSavingConfig(false)
    }
  }

  const { isLong, pnlPct, progress, entry, mark, sl, initialSl, tp, qty, qtyFormatted, riskFormatted, slDistPct = 0, slInitialDistPct = 0, enhancedExitSignals, estPnlToRealize, targetProjectedPnl, indicatorEstPrice, indicatorEstPos } = useMemo(() => {
    if (!trade) return {
      isLong: true, pnlPct: 0, progress: 50, entry: 0, mark: 0, sl: 0, initialSl: 0, tp: 0, qty: 0,
      qtyFormatted: '0.0000', riskFormatted: '$0.00', slDistPct: 0, slInitialDistPct: 0, enhancedExitSignals: {}, estPnlToRealize: 0, targetProjectedPnl: 0, indicatorEstPrice: null, indicatorEstPos: 0
    }
    const isLong = trade.direction === 'LONG'
    const entry = toSafeNum(trade.entry_price, 0)
    const mark = toSafeNum(trade.current_price || trade.mark_price || trade.exit_price, 0)
    const sl = toSafeNum(trade.sl_price || trade.current_sl, 0)
    const initialSl = toSafeNum(trade.initial_sl || trade.sl_price, 0)
    const tp = toSafeNum(trade.tp_price || trade.tp, 0)

    const fallbackPnlPct = entry > 0 ? ((mark - entry) / entry) * 100 * (isLong ? 1 : -1) : 0
    const pnlPct = mark > 0 ? (trade.pnl_pct != null ? toSafeNum(trade.pnl_pct, fallbackPnlPct) : fallbackPnlPct) : 0

    let progress = 50
    if (entry && mark && sl) {
      if (tp) {
        const totalRange = isLong ? (tp - sl) : (sl - tp)
        const currentFromSl = isLong ? (mark - sl) : (sl - mark)
        progress = totalRange !== 0 ? Math.max(0, Math.min(100, (currentFromSl / totalRange) * 100)) : 50
      } else {
        const currentRR = toSafeNum(trade.rr, 0)
        if (currentRR < 0) {
           const distToSl = Math.abs(entry - sl)
           const distToMark = Math.abs(entry - mark)
           progress = distToSl > 0 ? Math.max(0, 50 - (distToMark / distToSl) * 50) : 50
        } else {
           progress = Math.min(100, 50 + (currentRR / 3) * 50)
        }
      }
    }

    const qtyVal = toSafeNum(trade.qty, 0)
    const qtyFormatted = qtyVal.toFixed(4)
    const riskFormatted = fmtUSD(trade.risk_usdt || 0)

    const slDistPct = mark > 0 ? (Math.abs(mark - sl) / mark) * 100 : 0
    const slInitialDistPct = entry > 0 ? (Math.abs(entry - initialSl) / entry) * 100 : 0

    // Enhanced Exit Signals with proximity (filtered by active config exit signals if defined)
    const exitSignals = trade.exit_signals_status || {}
    const configuredExitSignals = trade.strategy_config?.exit_signals
    const activeExitSet = Array.isArray(configuredExitSignals) && configuredExitSignals.length > 0
      ? new Set(configuredExitSignals)
      : null

    // BOLT OPTIMIZATION: Fused enhancedExitSignals single pass map loop
    // Avoids Object.entries array allocation and .reduce callback closure allocations.
    const enhancedExitSignals = {};
    const keys = Object.keys(exitSignals);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const s = exitSignals[key];
      if (!activeExitSet || activeExitSet.has(key) || activeExitSet.has(getBaseSignalType(key))) {
        const sigEst = trade.exit_estimation?.signalEstimations?.[key];
        const distPct = (sigEst && typeof sigEst.proximity === 'number')
          ? sigEst.proximity
          : calculateProximity(s, mark, entry, isLong, true);

        enhancedExitSignals[key] = {
          ...s,
          distPct,
          label: (s.label || key).replace(/price/gi, '').trim(),
          unit: (s.unit || '').replace(/price/gi, '').trim()
        };
      }
    }

    const estPnlToRealize = Number(trade.est_pnl_to_realize || 0)

    // Compute true projected P&L at target R:R or TP price
    const initialRiskUsdt = Number(trade.initial_risk_usdt || Math.abs(entry - initialSl) * qtyVal || 0)
    let targetProjectedPnl = 0
    if (tp > 0 && entry > 0 && qtyVal > 0) {
      targetProjectedPnl = Math.abs(tp - entry) * qtyVal
    } else {
      const tpRatio = Number(trade.tp_ratio || trade.strategy_config?.tp_ratio || 2.0)
      targetProjectedPnl = initialRiskUsdt * tpRatio
    }


    let indicatorEstPrice = null;
    let indicatorEstPos = 0;

    if (trade.exit_estimation?.signalEstimations) {
      // Find the most relevant estimation (e.g. closest to current price, or just the first valid one)
      // or composite estimation if present
      const composite = trade.exit_estimation;
      if (composite && composite.estimatedExitPrice) {
        indicatorEstPrice = composite.estimatedExitPrice;
      } else {
        // Fallback to highest confidence or first valid
        let bestEst = null;
        for (const key of Object.keys(trade.exit_estimation.signalEstimations)) {
          const est = trade.exit_estimation.signalEstimations[key];
          if (est && est.estimatedExitPrice) {
            if (!bestEst || (est.confidence || 0) > (bestEst.confidence || 0)) {
              bestEst = est;
            }
          }
        }
        if (bestEst) {
          indicatorEstPrice = bestEst.estimatedExitPrice;
        }
      }
    }

    if (indicatorEstPrice !== null && sl > 0) {
      if (tp > 0) {
        const totalRange = isLong ? (tp - sl) : (sl - tp);
        const distFromSl = isLong ? (indicatorEstPrice - sl) : (sl - indicatorEstPrice);
        indicatorEstPos = Math.max(0, Math.min(100, (distFromSl / totalRange) * 100));
      } else {
        // compute based on RR
        const risk = Math.abs(entry - initialSl);
        if (risk > 0) {
          const estPnl = (indicatorEstPrice - entry) * qtyVal * (isLong ? 1 : -1);
          const estRr = estPnl / (risk * qtyVal);
          indicatorEstPos = Math.min(100, Math.max(0, 50 + (estRr / 3) * 50));
        }
      }
    }

    return { isLong, pnlPct, progress, entry, mark, sl, initialSl, tp, qty: qtyVal, qtyFormatted, riskFormatted, slDistPct, slInitialDistPct, enhancedExitSignals, estPnlToRealize, targetProjectedPnl, indicatorEstPrice, indicatorEstPos }
  }, [trade])

  if (!trade) return null

  return (
    <div className="flex flex-col gap-2.5 sm:gap-3.5 w-full min-w-0 overflow-x-hidden">
      {/* Compact Top Diagnostic Control Bar */}
      <div
        data-micro={diagnostics.issues.length === 0 ? '50' : undefined}
        className="flex items-center justify-between gap-2 bg-surface/80 border border-border/60 rounded-xl px-2.5 py-1.5 sm:px-3.5 sm:py-2 min-w-0"
      >
        <SectionLabel className="mb-0 flex items-center gap-1.5 text-text min-w-0">
          <Activity data-micro="25" size={12} className="text-accent shrink-0" /> <span className="truncate">{trade.exit_ts ? 'Trade' : 'Active'}<span data-micro="25"> Trade</span> Diagnostics</span>
        </SectionLabel>

        <Tooltip content="Copy complete Markdown diagnostic trace snippet for this trade to clipboard">
          <Btn
            variant="ghost"
            onClick={handleCopyTrace}
            className="px-2 py-1 text-[9.5px] font-bold border border-accent/30 bg-accent/10 hover:bg-accent/20 text-accent flex items-center gap-1 shrink-0 whitespace-nowrap"
            aria-label="Copy Diagnostic Trace Snippet"
          >
            {copiedTrace ? <CheckCircle2 size={11} className="text-green" /> : <Copy size={11} />}
            {copiedTrace ? "Copied" : "Trace"}
          </Btn>
        </Tooltip>
      </div>

      {/* Discrepancy & Diagnostic Callout Banner */}
      {diagnostics.issues.length > 0 && (
        <div className="flex flex-col gap-1.5 p-2.5 sm:p-3 bg-background/90 border border-border/80 rounded-xl min-w-0 overflow-hidden">
          <div className="flex items-center justify-between gap-2 flex-wrap border-b border-border/40 pb-1.5 min-w-0">
            <div className="flex items-center gap-1.5 font-bold uppercase text-[11px] tracking-wider min-w-0">
              <ShieldAlert size={13} className={cn("shrink-0", diagnostics.hasError ? "text-red" : "text-amber")} />
              <span className={cn("break-words", diagnostics.hasError ? "text-red" : "text-amber")}>
                {diagnostics.hasError ? "Critical Trade Discrepancy Detected" : "Trade Protection & Execution Warnings"}
              </span>
            </div>
            <Btn
              variant="ghost"
              onClick={handleCopyTrace}
              className="px-2 py-0.5 text-[8.5px] font-bold border border-border/60 hover:border-accent/40 text-dim hover:text-accent flex items-center gap-1 shrink-0"
              aria-label="Copy Diagnostic Trace"
            >
              <Copy size={9} /> Copy Trace
            </Btn>
          </div>
          <div className="flex flex-col gap-1.5 text-xs font-mono min-w-0">
            {diagnostics.issues.map((issue, idx) => (
              <div
                key={idx}
                className={cn(
                  "p-2 rounded-lg border flex items-start gap-2 text-[10px] md:text-[11px] min-w-0",
                  issue.type === 'error' ? "bg-red/10 border-red/30 text-red" :
                  issue.type === 'warning' ? "bg-amber/10 border-amber/30 text-amber" :
                  "bg-surface border-border/60 text-dim"
                )}
              >
                <div className="mt-0.5 shrink-0">
                  {issue.type === 'error' ? <ShieldAlert size={12} className="text-red" /> :
                   issue.type === 'warning' ? <AlertTriangle size={12} className="text-amber" /> :
                   <Info size={12} className="text-accent" />}
                </div>
                <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                  <span className="font-bold uppercase tracking-wider text-[9px] break-words">{issue.title}</span>
                  <span className="font-medium text-text/90 leading-snug break-words">{issue.message}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Compact PnL Hero Section */}
      <div className={cn(
        "relative border rounded-xl py-2.5 sm:py-3.5 px-3.5 sm:px-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-4 overflow-hidden",
        trade.pnl >= 0
          ? "bg-green/5 border-green/25"
          : "bg-red/5 border-red/25"
      )}>
        <div className="flex items-baseline justify-between sm:justify-start gap-2.5 min-w-0">
          <span data-micro="50" className="text-[9.5px] font-bold text-dim uppercase tracking-wider shrink-0">
            {trade.exit_ts ? 'Realized P&L' : 'Live Return'}
          </span>
          <div className={cn("text-2xl sm:text-3xl font-black font-mono tracking-tight tabular-nums leading-none", pnlClass(trade.pnl))}>
            {fmtUSD(trade.pnl)}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-between sm:justify-end text-[11px] font-mono font-semibold tabular-nums">
          <span className={cn(pnlClass(trade.pnl))}>
            <span data-micro="25">ROI </span>{toSafeNum(pnlPct) >= 0 ? '+' : ''}{toSafeNum(pnlPct).toFixed(2)}% · {fmt(trade.rr || 0, 2)}R
          </span>
          {trade.is_knife && (
            <>
              <span className="text-dim/40">·</span>
              <span className="text-amber uppercase tracking-wider text-[10px] font-bold">Knife</span>
            </>
          )}
          {trade.is_reconciliation && (
            <>
              <span className="text-dim/40">·</span>
              <span className="text-amber inline-flex items-center gap-1 uppercase tracking-wider text-[10px] font-bold">
                <Activity data-micro="25" size={11} /> Reconciled
              </span>
            </>
          )}
          {trade.strategy_config?.is_nominal_overshoot && (
            <>
              <span className="text-dim/40">·</span>
              <Tooltip content="SCALED RISK: The position notional size was scaled up to meet Binance's minimum order requirements. This forces a higher actual risk percentage than configured. Exercise caution.">
                <span className="text-amber uppercase tracking-wider text-[10px] font-bold cursor-help underline decoration-dotted">
                  Scaled Risk
                </span>
              </Tooltip>
            </>
          )}
        </div>
      </div>

      {/* Price Runway */}
      <div className="flex flex-col gap-1.5 md:gap-2">
        <div className="flex justify-between items-end">
          <div className="flex flex-col gap-0.5">
            <span className={cn(
              "text-[8px] md:text-[9px] font-black uppercase tracking-widest flex items-center gap-1",
              trade.strategy_config?.trailing_stop_enabled
                ? (trade.pnl < 0 ? "text-red font-extrabold" : "text-accent font-extrabold")
                : "text-red"
            )}>
              <ShieldAlert data-micro="25" size={8} className={cn(trade.strategy_config?.trailing_stop_enabled && trade.pnl >= 0 && "animate-pulse")} />
              {trade.strategy_config?.trailing_stop_enabled ? 'Trailing SL' : 'SL'}
              {trade.strategy_config?.trailing_stop_enabled && (
                <span data-micro="50" className={cn(
                  "text-[7.5px] font-mono font-semibold lowercase px-1 py-0.2 rounded border ml-0.5",
                  trade.pnl < 0
                    ? "text-red/90 bg-red/10 border-red/20"
                    : "text-accent/90 bg-accent/10 border-accent/20"
                )}>
                  {trade.strategy_config.trailing_stop_type === 'rr'
                    ? `${trade.strategy_config.trailing_stop_rr || 1.0}R`
                    : `${trade.strategy_config.trailing_stop_distance_pct || 1.0}%`}
                </span>
              )}
            </span>
            {isEditingSl ? (
              <div className="flex items-center gap-1 mt-1.5">
                <span className="text-[10px] font-mono text-dim">$</span>
                <input
                  type="number"
                  step="any"
                  value={tempSl}
                  onChange={(e) => setTempSl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveSl();
                    if (e.key === 'Escape') setIsEditingSl(false);
                  }}
                  className="w-20 bg-background border border-border/80 text-[10px] font-mono font-bold px-1.5 py-0.5 rounded focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none"
                  aria-label="Stop loss price input"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={handleSaveSl}
                  className="text-green hover:scale-115 transition-transform focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none rounded p-0.5"
                  aria-label="Save stop loss price override"
                >
                  <CheckCircle2 size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditingSl(false)}
                  className="text-red hover:scale-115 transition-transform focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none rounded p-0.5"
                  aria-label="Cancel stop loss price override"
                >
                  <XCircle size={12} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={!interactiveEnabled}
                onClick={() => {
                  if (!interactiveEnabled) return;
                  handleStartEditSl();
                }}
                className={cn(
                  "font-mono text-[9px] md:text-[10px] font-bold text-dim leading-none border-b border-dashed border-dim/30 transition-all flex items-center gap-1 mt-1 group/sl focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-sm",
                  interactiveEnabled
                    ? "cursor-pointer hover:border-accent hover:text-accent"
                    : "cursor-not-allowed opacity-95"
                )}
                title={interactiveEnabled ? "Click to edit Stop Loss Price" : "Stop Loss Price (Read-Only)"}
                aria-label={interactiveEnabled ? `Edit stop loss price (current: ${price(sl)})` : `Stop loss price ${price(sl)} (read only)`}
              >
                {price(sl)}
                {interactiveEnabled && <Edit3 size={8} className="opacity-0 group-hover/sl:opacity-100 transition-opacity text-accent" />}
              </button>
            )}
          </div>
          {(trade.strategy_config?.time_stop_enabled || trade.time_stop_progress) && (() => {
            const tsp = trade.time_stop_progress;
            const maxCandles = Math.max(1, Number(tsp?.timeStopCandles ?? tsp?.maxCandles ?? tsp?.max_candles ?? trade.strategy_config?.time_stop_candles ?? 12));
            const minMfeR = Number(tsp?.minMfeR ?? tsp?.min_mfe_r ?? trade.strategy_config?.time_stop_min_mfe_r ?? 0.5);
            let elapsedBars = Number(tsp?.elapsedCandles ?? tsp?.elapsedBars ?? tsp?.elapsed_candles);
            if (!Number.isFinite(elapsedBars)) {
              const tfStr = String(trade.strategy_config?.time_stop_interval || trade.strategy_config?.scan_interval || '5m').toLowerCase();
              const tfMap = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '2h': 7200000, '4h': 14400000, '1d': 86400000 };
              const tfMs = tfMap[tfStr] || 300000;
              const entryMs = trade.entry_time ? new Date(trade.entry_time).getTime() : 0;
              elapsedBars = entryMs > 0 ? Math.max(0, Math.floor((Date.now() - entryMs) / tfMs)) : 0;
            }
            const observedMfe = Number.isFinite(Number(tsp?.peakR ?? tsp?.peak_r))
              ? Number(tsp?.peakR ?? tsp?.peak_r)
              : Math.max(0, toSafeNum(trade.max_rr ?? trade.max_rr_achieved ?? trade.rr, 0));
            const disarmed = Boolean(tsp?.safe || tsp?.disarmed || observedMfe >= minMfeR);
            const nearLimit = !disarmed && elapsedBars >= Math.ceil(maxCandles * 0.65);
            return (
              <Tooltip
                content={
                  disarmed
                    ? `MFE Time Stop disarmed: Peak MFE (+${observedMfe.toFixed(2)}R) exceeded +${minMfeR.toFixed(2)}R.`
                    : `MFE Time Stop: ${elapsedBars}/${maxCandles} candles elapsed. Position exits if Peak MFE (+${observedMfe.toFixed(2)}R) stays below +${minMfeR.toFixed(2)}R.`
                }
              >
                <div
                  data-testid="trade-detail-time-stop-pill"
                  data-micro={disarmed ? '25' : undefined}
                  className={cn(
                    'px-2 py-0.5 rounded border text-[8.5px] font-mono font-bold uppercase tracking-tight cursor-help whitespace-nowrap self-center',
                    disarmed
                      ? 'text-green bg-green/10 border-green/30'
                      : nearLimit
                        ? 'text-amber bg-amber/10 border-amber/35'
                        : 'text-dim bg-surface/70 border-border/50'
                  )}
                >
                  {disarmed
                    ? `Time Stop Safe (≥${minMfeR.toFixed(1)}R)`
                    : `Time Stop ${elapsedBars}/${maxCandles}b · MFE ${observedMfe.toFixed(2)}/${minMfeR.toFixed(1)}R`}
                </div>
              </Tooltip>
            );
          })()}
          <div className="flex flex-col items-end gap-0.5">
            <span className="text-[8px] md:text-[9px] font-black text-green uppercase tracking-widest flex items-center gap-1">
              TP <Zap data-micro="25" size={8} fill="currentColor" />
            </span>
            <span className="font-mono text-[9px] md:text-[10px] font-bold text-dim leading-none">{tp ? price(tp) : 'TRAILED'}</span>
          </div>
        </div>

        <div className="relative pt-3 pb-0.5 min-h-[26px] overflow-x-clip">
          <div
            role="progressbar"
            aria-valuenow={Math.round(progress)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuetext={`Active trade price runway at ${Math.round(progress)}% of exit targets`}
            className="h-2 w-full bg-border/20 rounded-full overflow-hidden relative shadow-[inset_0_1px_2px_rgba(0,0,0,0.3)]"
          >
            <div className="absolute inset-0 bg-gradient-to-r from-red/5 via-transparent to-green/5 opacity-50" />
            <div className="absolute top-0 bottom-0 w-1 bg-white/20 z-10 blur-[1px]" style={{ left: '50%' }} />
            <div
              className={cn(
                "h-full transition-all duration-1000 ease-out relative",
                trade.pnl >= 0 ? "bg-green/80" : "bg-red/80"
              )}
              style={{ width: `${progress}%` }}
            >
               <div className="absolute inset-0 bg-[linear-gradient(45deg,rgba(255,255,255,0.1)_25%,transparent_25%,transparent_50%,rgba(255,255,255,0.1)_50%,rgba(255,255,255,0.1)_75%,transparent_75%,transparent)] bg-[length:1rem_1rem] animate-[move-stripe_1s_linear_infinite]" />
               {/* Beautiful custom tick marker with pulse dot at current leading price edge */}
               <div className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2 z-20">
                 <PulseDot color={trade.pnl >= 0 ? "bg-green" : "bg-red"} />
               </div>
            </div>
          </div>


          {/* Enhanced Exit Signal Markers on Modal Runway Track */}
          {Object.entries(enhancedExitSignals).map(([key, sig]) => {
            if (!sig) return null;
            const sigEst = trade.exit_estimation?.signalEstimations?.[key];
            let sigPrice = null;
            if (sig.threshold_is_price && typeof sig.threshold === 'number' && sig.threshold > 0) {
              sigPrice = sig.threshold;
            } else if (sigEst && typeof sigEst.estimatedExitPrice === 'number' && sigEst.estimatedExitPrice > 0) {
              sigPrice = sigEst.estimatedExitPrice;
            }
            if (!sigPrice || isNaN(sigPrice)) return null;

            let sigPos = 50;
            if (tp > 0 && sl > 0) {
              const totalRange = isLong ? (tp - sl) : (sl - tp);
              if (totalRange > 0) {
                const distFromSl = isLong ? (sigPrice - sl) : (sl - sigPrice);
                sigPos = Math.max(0, Math.min(100, (distFromSl / totalRange) * 100));
              }
            }

            const isFired = !!sig.fired;
            const isHighProx = typeof sig.distPct === 'number' && sig.distPct >= 75;
            const sigAlignClass = sigPos <= 12
              ? "translate-x-0 items-start"
              : sigPos >= 88
                ? "-translate-x-full items-end"
                : "-translate-x-1/2 items-center";

            return (
              <Tooltip
                key={`runway-sig-${key}`}
                content={
                  <div className="flex flex-col gap-1 text-[11px] p-1 font-sans text-left">
                    <div className="font-bold flex items-center justify-between border-b border-white/5 pb-1 mb-1">
                      <span className={isFired ? "text-red font-black" : "text-amber font-bold"}>
                        ⚡ {sig.label || key}
                      </span>
                      <span className={cn(
                        "px-1.5 py-0.5 rounded text-[8px] font-black uppercase tracking-wider",
                        isFired ? "bg-red/20 text-red border border-red/30" : "bg-amber/10 text-amber border border-amber/20"
                      )}>
                        {isFired ? 'FIRED' : `${Math.round(sig.distPct || 0)}% PROXIMITY`}
                      </span>
                    </div>
                    <div className="text-dim">Trigger Level: <span className="text-text font-mono font-semibold">{fmtUSD(sigPrice)}</span></div>
                    {sig.value !== undefined && <div className="text-dim">Current Value: <span className="text-accent font-mono">{typeof sig.value === 'number' && Number.isFinite(sig.value) ? sig.value.toFixed(2) : sig.value} {sig.unit || ''}</span></div>}
                  </div>
                }
              >
                <div
                  className={cn(
                    "absolute top-0 bottom-0 z-20 cursor-help transition-all duration-300 flex flex-col max-w-[45%]",
                    sigAlignClass
                  )}
                  style={{ left: `${sigPos}%` }}
                >
                  <div className={cn(
                    "px-1 py-0.2 text-[6.5px] font-black uppercase rounded tracking-tighter shadow-sm mb-0.5 leading-none transition-all duration-300 flex items-center gap-0.5 whitespace-nowrap max-w-full truncate",
                    isFired
                      ? "bg-red text-white shadow-[0_0_8px_rgba(244,63,94,0.9)] animate-pulse"
                      : isHighProx
                        ? "bg-amber/90 text-black font-extrabold shadow-[0_0_6px_rgba(245,158,11,0.6)]"
                        : "bg-surface/90 border border-amber/40 text-amber/90"
                  )}>
                    ⚡ {sig.label || key}
                  </div>
                  <div className={cn(
                    "flex-1 w-px",
                    isFired ? "bg-red shadow-[0_0_6px_rgba(244,63,94,0.9)]" : "border-l border-dashed border-amber/40"
                  )} />
                </div>
              </Tooltip>
            );
          })}

          {/* Active Trailing Stop Loss Flag Marker on Runway Track */}
          {(trade.strategy_config?.trailing_stop_enabled || trade.strategy_config?.sl_type === 'trailing') && sl > 0 && (() => {
            const isRrType = trade.strategy_config?.trailing_stop_type === 'rr';
            const distanceLabel = isRrType
              ? `${trade.strategy_config?.trailing_stop_rr || 1.0}R`
              : `${trade.strategy_config?.trailing_stop_distance_pct || 1.0}%`;

            let trailingSlPos = 0;
            if (tp > 0) {
              const totalRange = isLong ? (tp - sl) : (sl - tp);
              const distFromSl = isLong ? 0 : totalRange;
              trailingSlPos = Math.max(0, Math.min(100, (distFromSl / totalRange) * 100));
            }
            const trailAlignClass = trailingSlPos <= 12
              ? "translate-x-0 items-start"
              : trailingSlPos >= 88
                ? "-translate-x-full items-end"
                : "-translate-x-1/2 items-center";

            return (
              <Tooltip content={
                <div className="flex flex-col gap-1 text-[11px] p-1 font-sans text-left">
                  <div className="font-bold border-b border-white/5 pb-1 mb-1">Active Trailing Stop Loss</div>
                  <div className="text-dim">Trailing SL Price: <span className="text-accent font-mono font-semibold">{fmtUSD(sl)}</span></div>
                  <div className="text-dim">Trailing Distance: <span className="text-accent font-mono font-semibold">{distanceLabel}</span></div>
                  <div className="text-dim">Status: <span className="text-green font-mono font-semibold">ACTIVE (Dynamic Ratchet Engaged)</span></div>
                </div>
              }>
                <div
                  className={cn(
                    "absolute top-0 bottom-0 z-25 cursor-help transition-all duration-300 flex flex-col",
                    trailAlignClass
                  )}
                  style={{ left: `${trailingSlPos}%` }}
                >
                  <div className={cn(
                    "px-1 py-0.2 text-[6.5px] font-black uppercase rounded tracking-tighter mb-0.5 leading-none transition-all duration-300 flex items-center gap-0.5 text-white animate-pulse whitespace-nowrap",
                    trade.pnl < 0 ? "bg-red shadow-[0_0_8px_rgba(255,0,0,0.8)]" : "bg-purple shadow-[0_0_8px_rgba(168,85,247,0.8)]"
                  )}>
                    🛡️ TRAIL
                  </div>
                  <div className={cn(
                    "flex-1 w-0.5",
                    trade.pnl < 0 ? "bg-red shadow-[0_0_8px_#ff0000]" : "bg-purple shadow-[0_0_8px_#a855f7]"
                  )} />
                </div>
              </Tooltip>
            );
          })()}

          {/* Trailing Stop Activation RR Flag Marker on Runway Track */}
          {trade.strategy_config?.trailing_stop_enabled && toSafeNum(trade.strategy_config?.trailing_activation_rr) > 0 && (() => {
            const activationRr = toSafeNum(trade.strategy_config.trailing_activation_rr);
            const risk = Math.abs(entry - initialSl);
            if (risk <= 0) return null;
            const activationPrice = isLong ? entry + (risk * activationRr) : entry - (risk * activationRr);

            // Compute position on track (0% to 100%) consistent with runway calculation
            let activationPos = 50;
            if (tp > 0) {
              const totalRange = isLong ? (tp - sl) : (sl - tp);
              const distFromSl = isLong ? (activationPrice - sl) : (sl - activationPrice);
              activationPos = totalRange !== 0 ? Math.max(0, Math.min(100, (distFromSl / totalRange) * 100)) : 50;
            } else {
              activationPos = Math.min(100, 50 + (activationRr / 3) * 50);
            }

            const currentRr = toSafeNum(trade.rr, 0);
            const isActivated = currentRr >= activationRr;
            const actAlignClass = activationPos <= 12
              ? "translate-x-0 items-start"
              : activationPos >= 88
                ? "-translate-x-full items-end"
                : "-translate-x-1/2 items-center";

            return (
              <Tooltip content={
                <div className="flex flex-col gap-1 text-[11px] p-1 font-sans text-left">
                  <div className="font-bold border-b border-white/5 pb-1 mb-1">Trailing Activation Threshold</div>
                  <div className="text-dim">Required RR: <span className="text-accent font-mono font-semibold">+{activationRr.toFixed(2)}R</span></div>
                  <div className="text-dim">Activation Price: <span className="text-text font-mono font-semibold">{fmtUSD(activationPrice)}</span></div>
                  <div className="text-dim">Status: <span className={cn("font-mono font-semibold", isActivated ? "text-green" : "text-amber")}>{isActivated ? "ACTIVE (Trailing engaged)" : "PENDING (Awaiting R:R target)"}</span></div>
                </div>
              }>
                <div
                  className={cn(
                    "absolute top-0 bottom-0 z-20 cursor-help transition-all duration-300 flex flex-col",
                    actAlignClass
                  )}
                  style={{ left: `${activationPos}%` }}
                >
                  <div className={cn(
                    "px-1 py-0.2 text-[6.5px] font-black uppercase rounded tracking-tighter shadow-sm mb-0.5 leading-none transition-all duration-300 flex items-center gap-0.5 whitespace-nowrap",
                    isActivated
                      ? "bg-purple text-white shadow-[0_0_8px_rgba(168,85,247,0.8)] animate-pulse"
                      : "bg-surface/90 border border-accent/40 text-accent/80"
                  )}>
                    🎯 {activationRr}R
                  </div>
                  <div className={cn(
                    "flex-1 w-px border-l border-dashed",
                    isActivated ? "border-purple" : "border-accent/40"
                  )} />
                </div>
              </Tooltip>
            );
          })()}
        </div>

        {/* Single Ultra-Compact 1-Row SL ↔ Entry ↔ Exit/Live Ratio & Slim Lookback Candles Bar */}
        {(() => {
          const safeInitSlDist = Math.max(0.05, Math.abs(toSafeNum(slInitialDistPct, slDistPct || 1.0)));
          const safePnlRatioPct = toSafeNum(pnlPct, 0);
          const safeTargetR = Math.max(0.5, toSafeNum(trade.tp_ratio || trade.strategy_config?.tp_ratio, 2.0));
          const safeCurrentR = toSafeNum(trade.exit_rr ?? trade.rr, 0);
          const targetRewardDistPct = safeInitSlDist * safeTargetR;
          const totalWingSpan = safeInitSlDist + Math.max(Math.abs(safePnlRatioPct), targetRewardDistPct);
          const riskWingW = Math.max(22, Math.min(58, Math.round((safeInitSlDist / Math.max(0.05, totalWingSpan)) * 100)));
          const rewardWingW = 100 - riskWingW;
          const rewardFillW = Math.max(6, Math.min(100, Math.round((Math.abs(safePnlRatioPct) / Math.max(0.05, targetRewardDistPct)) * 100)));

          const cAnchorLow = isLong ? (initialSl > 0 ? initialSl : entry * 0.99) : Math.min(entry, mark);
          const cAnchorHigh = isLong ? Math.max(entry, mark) : (initialSl > 0 ? initialSl : entry * 1.01);
          const cSpan = Math.max(Math.abs(cAnchorHigh - cAnchorLow), entry * 0.004, 1e-8);
          const miniCandles = [0.22, 0.45, 0.35, 0.68, 1.0].map((frac, idx) => {
            const isTrig = idx === 4;
            const cOpen = isTrig
              ? entry
              : (isLong ? cAnchorLow + cSpan * Math.max(0.08, frac - 0.14) : cAnchorHigh - cSpan * Math.max(0.08, frac - 0.14));
            const cClose = isTrig
              ? mark
              : (isLong ? cAnchorLow + cSpan * frac : cAnchorHigh - cSpan * frac);
            const cHigh = Math.max(cOpen, cClose) + cSpan * (isTrig ? 0.12 : 0.08);
            const cLow = idx === 0 && initialSl > 0
              ? (isLong ? initialSl : Math.min(cOpen, cClose) - cSpan * 0.08)
              : Math.min(cOpen, cClose) - cSpan * 0.08;
            return {
              open: cOpen,
              close: cClose,
              high: idx === 0 && !isLong && initialSl > 0 ? initialSl : cHigh,
              low: cLow,
              isUp: cClose >= cOpen,
              isTrig,
            };
          });
          const cMin = Math.min(...miniCandles.map(c => c.low));
          const cMax = Math.max(...miniCandles.map(c => c.high));
          const yMini = (v) => {
            const ratio = (cMax - v) / Math.max(1e-9, cMax - cMin);
            return Math.max(2, Math.min(20, 2 + ratio * 18));
          };

          return (
            <div className="mt-1 rounded-lg bg-background/50 border border-border/45 px-2.5 py-1 flex items-center justify-between gap-1.5 sm:gap-2 font-mono text-[9px] tabular-nums min-w-0 overflow-hidden">
              <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 shrink">
                <span className="text-[8px] font-black text-dim uppercase shrink-0">Entry</span>
                <span className="font-bold text-text/90 truncate">{price(entry)}</span>
              </div>

              {/* Proportional Two-Wing SL <-> Entry <-> Exit/Target Bar */}
              <div className="flex-1 min-w-0 max-w-[320px] h-4 rounded bg-surface/85 border border-border/50 overflow-hidden flex items-center">
                <div
                  className="h-full min-w-0 overflow-hidden bg-gradient-to-r from-red/35 to-red/18 border-r-2 border-text/85 flex items-center justify-start pl-1 sm:pl-1.5"
                  style={{ width: `${riskWingW}%` }}
                  title={`Initial Lookback SL Distance: -${safeInitSlDist.toFixed(2)}% (1.00R)`}
                >
                  <span className="text-[7.5px] font-bold text-red truncate">
                    SL -{safeInitSlDist.toFixed(2)}% (1R)
                  </span>
                </div>
                <div
                  className="relative h-full min-w-0 bg-surface/60 flex items-center justify-end pr-1 sm:pr-1.5 overflow-hidden"
                  style={{ width: `${rewardWingW}%` }}
                  title={`PnL % & R:R Ratio: ${safePnlRatioPct >= 0 ? '+' : ''}${safePnlRatioPct.toFixed(2)}% (${safeCurrentR >= 0 ? '+' : ''}${safeCurrentR.toFixed(2)}R / ${safeTargetR.toFixed(1)}R)`}
                >
                  <div
                    className={cn(
                      'absolute inset-y-0 left-0 transition-all duration-300',
                      safePnlRatioPct >= 0 ? 'bg-green/35' : 'bg-red/35'
                    )}
                    style={{ width: `${rewardFillW}%` }}
                  />
                  <span className={cn('relative z-10 text-[7.5px] font-bold truncate', safePnlRatioPct >= 0 ? 'text-green' : 'text-red')}>
                    {safePnlRatioPct >= 0 ? '+' : ''}{safePnlRatioPct.toFixed(2)}% ({safeCurrentR >= 0 ? '+' : ''}{safeCurrentR.toFixed(2)}R/{safeTargetR.toFixed(1)}R)
                  </span>
                </div>
              </div>

              {/* Interactive Mini Lookback Candles + On-Demand Chart Trigger */}
              <button
                type="button"
                onClick={() => setShowChart(v => !v)}
                className={cn(
                  'shrink-0 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 border transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none',
                  showChart
                    ? 'bg-accent/15 border-accent/45 text-accent'
                    : 'bg-surface/75 border-border/45 text-dim hover:text-text hover:border-accent/40'
                )}
                title={showChart ? 'Hide candlestick chart' : 'Open interactive candlestick chart with strategy indicators'}
                aria-expanded={showChart}
              >
                <svg
                  width="36"
                  height="18"
                  viewBox="0 0 46 22"
                  className="shrink-0"
                  aria-hidden="true"
                >
                  {miniCandles.map((mc, idx) => {
                    const cx = 6 + idx * 8.5;
                    const yH = yMini(mc.high);
                    const yL = yMini(mc.low);
                    const yO = yMini(mc.open);
                    const yC = yMini(mc.close);
                    const bTop = Math.min(yO, yC);
                    const bH = Math.max(1.8, Math.abs(yC - yO));
                    const col = mc.isUp ? '#0ecb81' : '#f6465d';
                    return (
                      <g key={idx}>
                        <line
                          x1={cx}
                          y1={yH}
                          x2={cx}
                          y2={yL}
                          stroke={col}
                          strokeWidth={mc.isTrig ? '1.2' : '1'}
                          strokeLinecap="round"
                          strokeOpacity={mc.isTrig ? '0.98' : '0.82'}
                        />
                        <rect
                          x={cx - 1.6}
                          y={bTop}
                          width="3.2"
                          height={bH}
                          rx="0.8"
                          fill={col}
                          fillOpacity={mc.isTrig ? '0.96' : '0.78'}
                          stroke={col}
                          strokeWidth="0.4"
                        />
                      </g>
                    );
                  })}
                </svg>
                <span className="text-[9px] font-mono font-bold uppercase tracking-wider">
                  {showChart ? 'Hide' : 'Chart'}
                </span>
              </button>
            </div>
          );
        })()}
      </div>

      {/* On-Demand Interactive Binance-Style Candlestick Chart (lazy-loaded only when clicked) */}
      {showChart && trade?.symbol && (
        <Suspense
          fallback={
            <div className="rounded-xl border border-border/50 bg-[#0b0e11] h-[280px] flex items-center justify-center gap-2 text-xs font-mono text-dim">
              <Loader2 size={14} className="animate-spin text-accent" />
              <span>Loading chart…</span>
            </div>
          }
        >
          <LazyTradeCandlestickChart
            symbol={trade.symbol}
            trade={trade}
            strategyConfig={activeSessionConfig || trade.strategy_config}
            macdPattern={
              trade.macd_pattern ||
              trade.signal_details?.macd_divergence?.macd_pattern ||
              trade.signal_details?.macd_convergence?.macd_pattern ||
              null
            }
            showDivConvDefault={Boolean(
              trade.macd_pattern ||
              trade.signal_details?.macd_divergence?.macd_pattern ||
              trade.signal_details?.macd_convergence?.macd_pattern
            )}
            contextLabel={trade.exit_ts ? 'Closed Trade' : 'Live Position'}
            onClose={() => setShowChart(false)}
          />
        </Suspense>
      )}

      {/* Primary Metrics Grid */}
       <div className="grid grid-cols-2 lg:grid-cols-4 auto-rows-fr items-stretch gap-2 sm:gap-3">
         <StatCard label="Mark Price" value={price(mark)} color={pnlClass(trade.pnl)} syncing={isSyncing} compact tooltipText="Latest traded mark price from Binance WebSocket" />
         <StatCard label="Position Size" value={qtyFormatted} subValue={trade.symbol.replace('USDT', '')} color="text-text" compact tooltipText="Contract size currently allocated to this trade" />
         <StatCard label="Stop Distance (Live)" value={riskFormatted} subValue={`${toSafeNum(slDistPct).toFixed(2)}% distance`} color="text-red" compact tooltipText="Current dollar risk and percentage distance to the active stop-loss level" />
         <StatCard label="Entry Price" value={price(entry)} color="text-dim" compact tooltipText="Weighted execution fill price at trade open" />
      </div>

      {/* Core Operational Controls: Guard Ladder & Exit Signal Monitors */}
      <div className="flex flex-col gap-2.5 sm:gap-3.5">
        <RRLadder trade={trade} interactiveEnabled={interactiveEnabled} />
        <ExitMonitor status={enhancedExitSignals} logic={trade.exit_signal_logic} trade={trade} interactiveEnabled={interactiveEnabled} setInteractiveEnabled={setInteractiveEnabled} />
      </div>

      {/* Progressive Disclosure Sections for Technical Meta, Logs & Config */}
      <div className="flex flex-col gap-2">
        {/* Entry Signal Context */}
        <CollapsibleSection
          title="Entry Signal Context & Execution Metadata"
          icon={<TrendingUp size={14} className="text-accent" />}
          badge="Entry Signals"
          defaultOpen={false}
        >
          <EntrySignalContext trade={trade} activeSessionConfig={activeSessionConfig} />
        </CollapsibleSection>

        {/* Exit Signal Snapshot & Closure Context */}
        <CollapsibleSection
          title="Exit Signal Snapshot & Closure Context"
          icon={<ShieldCheck size={14} className="text-accent" />}
          badge={trade.status === 'OPEN' ? 'Live Exit Snapshot' : 'Exit Snapshot'}
          defaultOpen={false}
        >
          <ExitSignalSnapshot trade={trade} activeSessionConfig={activeSessionConfig} />
        </CollapsibleSection>

        {/* Technical & Execution Meta */}
        <CollapsibleSection
          title="Technical & Session Execution Meta"
          icon={<Info size={14} className="text-accent" />}
          badge={`${trade.symbol} · ${trade.direction}`}
          defaultOpen={false}
        >
          {(() => {
            const sessionReturnBlock = (() => {
              if (trade.exit_ts || !sessionActive) return null;
              const tradingMode = activeSessionConfig?.trading_mode || (activeSessionConfig?.paper_mode ? 'paper' : 'live');
              const storeBal = toSafeNum(activeSessionBalance, 0);
              const startingBalance = tradingMode === 'paper'
                ? toSafeNum(activeSessionConfig?.paper_starting_balance, 10000)
                : (tradingMode === 'testnet'
                    ? (activeSessionConfig?.testnet_starting_balance && activeSessionConfig.testnet_starting_balance !== 10000
                        ? toSafeNum(activeSessionConfig.testnet_starting_balance, 10000)
                        : (storeBal ? Math.max(1, storeBal - activeSessionPnl) : 10000))
                    : (activeSessionConfig?.live_starting_balance && activeSessionConfig.live_starting_balance !== 10000
                        ? toSafeNum(activeSessionConfig.live_starting_balance, 10000)
                        : (storeBal ? Math.max(1, storeBal - activeSessionPnl) : 10000)));
              const returnPct = startingBalance > 0 ? (toSafeNum(activeSessionPnl) / startingBalance) * 100 : 0;
              const modeLabel = tradingMode === 'paper' ? 'Paper' : tradingMode === 'testnet' ? 'Testnet' : 'Live';
              return {
                label: `Session Return (${modeLabel})`,
                value: `${fmtUSD(activeSessionPnl)} (${returnPct >= 0 ? '+' : ''}${toSafeNum(returnPct).toFixed(2)}%)`,
                color: pnlClass(activeSessionPnl)
              };
            })();
            const safeMinRr = toSafeNum(trade.min_rr_achieved, 0);
            const safePnlPct = toSafeNum(pnlPct, 0);
            const safeSlDistPct = toSafeNum(slDistPct, 0);
            const safeSlInitialDistPct = toSafeNum(slInitialDistPct, 0);
            const safeDailyDelta = toSafeNum(trade.entry_daily_change_pct, 0);
            const safeRiskUsdt = toSafeNum(trade.risk_usdt, 0);
            return (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1">
                 {[
                   sessionReturnBlock && {
                     label: sessionReturnBlock.label,
                     value: sessionReturnBlock.value,
                     color: sessionReturnBlock.color
                   },
                   {
                     label: 'Est. Exit Floor P&L',
                     value: `${fmtUSD(estPnlToRealize)}`,
                     color: estPnlToRealize >= 0 ? 'text-green' : 'text-red',
                     tooltip: 'Guaranteed minimum profit or loss locked by the active stop-loss or exit signal floor.'
                   },
                   {
                     label: 'Projected Target P&L',
                     value: `${fmtUSD(targetProjectedPnl)} (${fmt(trade.tp_ratio || 2.0, 2)}R)`,
                     color: targetProjectedPnl >= 0 ? 'text-purple' : 'text-dim',
                     tooltip: 'Target profit and loss if position reaches full fixed target R:R ratio or Take Profit price.'
                   },
                   {
                     label: 'Min RR (Drawdown)',
                     value: `${safeMinRr >= 0 ? `+${safeMinRr.toFixed(2)}` : safeMinRr.toFixed(2)} R`,
                     color: safeMinRr < 0 ? 'text-red' : 'text-dim',
                     tooltip: 'The lowest RR (deepest drawdown) reached during this trade.'
                   },
                    { label: 'Commission', value: fmtUSD(-(toSafeNum(trade.realized_fee))), color: 'text-red/70', tooltip: 'Realized trading fees.' },
                    { label: 'Funding Fee', value: fmtUSD(-(toSafeNum(trade.funding_fee))), color: toSafeNum(trade.funding_fee) > 0 ? 'text-red/70' : 'text-green/70', tooltip: 'Funding fees paid/received.' },
                   { label: 'ROI from Entry', value: `${safePnlPct.toFixed(2)}%`, color: safePnlPct >= 0 ? 'text-green' : 'text-red', tooltip: 'Percentage return on investment from entry price.' },
                   { label: 'Stop Distance (Live)', value: `${safeSlDistPct.toFixed(2)}%`, tooltip: 'Distance between mark price and current SL.' },
                   trade.strategy_config?.trailing_stop_enabled && {
                     label: 'Trailing Stop',
                     value: trade.strategy_config.trailing_stop_type === 'rr'
                       ? `${trade.strategy_config.trailing_stop_rr || 1.0} R`
                       : `${trade.strategy_config.trailing_stop_distance_pct || 1.0}%`,
                     color: 'text-accent',
                     tooltip: trade.strategy_config.trailing_stop_type === 'rr'
                       ? 'Trailing stop-loss distance expressed as initial R multiple.'
                       : 'Trailing stop-loss distance percentage.'
                   },
                   { label: 'Initial SL Dist', value: `${safeSlInitialDistPct.toFixed(2)}%`, tooltip: 'Initial SL distance percentage from entry.' },
                   { label: 'Max Entry Risk', value: fmtUSD(trade.initial_risk_usdt || trade.risk_usdt || 0), tooltip: 'Maximum risk defined at trade entry.' },
                   {
                     label: 'Risk Lock State',
                     value: safeRiskUsdt === 0 ? `Released (${trade.risk_lock_reason || 'BE'})` : `Locked (${fmtUSD(safeRiskUsdt)})`,
                     color: safeRiskUsdt === 0 ? 'text-green' : 'text-amber',
                     tooltip: `Risk lock state: ${trade.risk_lock_reason || (safeRiskUsdt === 0 ? 'SL at or above breakeven' : 'Active capital at risk')}`
                   },
                   {
                     label: 'Daily Δ at Entry',
                     value: `${safeDailyDelta > 0 ? '▲' : safeDailyDelta < 0 ? '▼' : ''} ${Math.abs(safeDailyDelta).toFixed(2)}%`,
                     color: pnlClass(safeDailyDelta),
                     tooltip: 'Market price change % at trade entry.'
                   },
                   trade.exit_ts && {
                     label: 'Exit Signal',
                     value: (() => {
                        const type = trade.exit_signal_type?.replace(/_/g, ' ') || (trade.exit_reason || 'Manual');
                        const reason = trade.exit_signal_reason || '';
                        if (type === 'STOP LOSS' || type === 'SL HIT' || type === 'TRAILING STOP') {
                          if (reason.includes('INITIAL_SL')) return 'Initial Stop Loss';
                          if (reason.includes('RR_sequence_milestone_0')) return 'Breakeven SL';
                          if (reason.includes('RR_sequence_milestone')) {
                            const match = reason.match(/milestone_(\d+)/);
                            return match ? `Ratchet SL (M${match[1]})` : 'Ratchet SL';
                          }
                          if (type === 'TRAILING STOP') return 'Trailing Stop';
                          return 'Stop Loss';
                        }
                        if (type === 'EXCHANGE MANUAL' || trade.exit_reason === 'EXCHANGE_SL_OR_MANUAL' || trade.exit_reason === 'EXCHANGE_MANUAL') return 'Exchange Manual';
                        if (type === 'EXCHANGE FILL') return 'Exchange Fill';
                        if (type === 'EXCHANGE SYNC' || trade.exit_reason === 'EXCHANGE_SYNC' || trade.exit_reason === 'EXCHANGE_SYNC_RECOVERY' || trade.exit_reason === 'AUTO_RECONCILED_EXIT') return 'Exchange Sync';
                        if (type === 'MANUAL' && (reason.toLowerCase().includes('exchange') || reason.toLowerCase().includes('external'))) return 'Exchange Manual';
                        return type;
                     })(),
                     color: 'text-accent',
                     tooltip: trade.exit_signal_reason || 'Exit signal details.'
                   }
                 ].filter(Boolean).map(item => (
                   <div key={item.label} className="flex justify-between items-center py-1 md:py-2 border-b border-border/40 last:border-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[9px] md:text-[10px] text-dim font-bold uppercase tracking-widest">{item.label}</span>
                        <Tooltip content={item.tooltip || 'No info'}>
                          <Info size={10} className="text-dim/50 hover:text-accent cursor-help" />
                        </Tooltip>
                      </div>
                      <span className={cn("text-xs font-bold font-mono", item.color)}>{item.value}</span>
                   </div>
                 ))}
              </div>
            );
          })()}
        </CollapsibleSection>

        {/* Active Trade Event Log */}
        {(trade.active_trade_events || []).length > 0 && (
          <CollapsibleSection
            title="Active Trade Event Log"
            icon={<Activity size={14} className="text-accent" />}
            badge={`${(trade.active_trade_events || []).length} events`}
            defaultOpen={false}
          >
            <div className="flex flex-col gap-2 max-h-64 overflow-y-auto pr-1 no-scrollbar pt-1">
              {[...(trade.active_trade_events || [])].reverse().map((evt, i) => (
                <div key={i} className="flex flex-col gap-1 text-[10px] bg-white/[0.02] border border-white/[0.05] p-3 md:p-4 rounded-2xl group/evt hover:border-accent/30 transition-colors min-w-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap mb-1 min-w-0">
                     <div className="flex items-center gap-1.5 min-w-0">
                        <span className={cn(
                           "px-1.5 py-0.5 rounded text-[8px] font-black uppercase tracking-widest truncate max-w-full",
                           evt.level === 'error' ? "bg-red/10 text-red" :
                           evt.level === 'warn' ? "bg-amber/10 text-amber" :
                           "bg-accent/10 text-accent"
                        )}>
                           {evt.type}
                        </span>
                     </div>
                     <span className="text-dim/40 font-mono text-[9px] shrink-0">{new Date(evt.timestamp).toLocaleTimeString()}</span>
                  </div>
                  <span className="text-dim/80 text-[10px] leading-relaxed break-words">{evt.message}</span>
                  {evt.details && Object.keys(evt.details).length > 0 && (
                     <div className="mt-2 p-2 bg-black/20 rounded border border-white/[0.02] overflow-hidden">
                       <pre className="text-[8px] font-mono text-dim/60 whitespace-pre-wrap break-words m-0">
                         {JSON.stringify(evt.details, null, 2)}
                       </pre>
                     </div>
                  )}
                </div>
              ))}
            </div>
          </CollapsibleSection>
        )}

        {/* Risk Mitigation Log */}
        {(trade.sl_adjustments || []).length > 0 && (
          <CollapsibleSection
            title="Risk Mitigation Log"
            icon={<ShieldCheck size={14} className="text-accent" />}
            badge={`${(trade.sl_adjustments || []).length} adjustments`}
            defaultOpen={false}
          >
            <div className="flex flex-col gap-2 pt-1">
              {(trade.sl_adjustments || []).slice(-3).reverse().map((adj, i) => (
                <div key={i} className="flex items-center justify-between text-[10px] bg-white/[0.02] border border-white/[0.05] p-3 md:p-4 rounded-2xl group/adj hover:border-accent/30 transition-colors">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-text/90">{price(adj.prev_sl)}</span>
                      <span className="text-dim/30">→</span>
                      <span className="font-mono font-bold text-accent">{price(adj.new_sl)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                       <span className="text-dim/60 text-[9px] uppercase tracking-[0.1em]">{adj.reason}</span>
                       {adj.adaptive && (
                          <span className="bg-amber/10 text-amber px-1.5 py-0.5 rounded text-[7px] font-black uppercase tracking-tighter flex items-center gap-1 border border-amber/20">
                             <Activity size={8} /> Adaptive
                          </span>
                       )}
                    </div>
                  </div>
                  {i === 0 && (
                    <div className="flex flex-col items-end gap-1">
                      <span className="bg-accent/10 text-accent px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-tighter">Current SL</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </CollapsibleSection>
        )}

        {/* Strategy Rules & Execution Config Snapshot (persists in DB across restarts) */}
        {trade.strategy_config && typeof trade.strategy_config === 'object' && Object.keys(trade.strategy_config).length > 0 && (
          <CollapsibleSection
            title="Strategy Rules & Config Snapshot"
            icon={<Sliders size={14} className="text-accent" />}
            badge={trade.strategy_label || trade.strategy_config.strategy_label || 'Saved Snapshot'}
            defaultOpen={trade.status !== 'OPEN'}
          >
            {(() => {
              const sc = trade.strategy_config;
              const entrySigs = Array.isArray(sc.enabled_signals) && sc.enabled_signals.length > 0 ? sc.enabled_signals.join(', ') : 'None';
              const exitSigs = Array.isArray(sc.exit_signals) && sc.exit_signals.length > 0 ? sc.exit_signals.join(', ') : 'None';
              const ladderStr = Array.isArray(sc.live_rr_sequence) && sc.live_rr_sequence.length > 0
                ? sc.live_rr_sequence.map((t, idx) => `${t}R→${(sc.exit_rr_sequence || [])[idx] ?? 0}R`).join(', ')
                : 'Default';
              return (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1">
                  <Metric label="Strategy Label" value={trade.strategy_label || sc.strategy_label || 'Momentum Strategy'} tooltip="Strategy or variant name active when this trade opened" />
                  <Metric label="Mode" value={(sc.trading_mode || (sc.paper_mode === false ? 'live' : 'paper')).toUpperCase()} tooltip="Execution environment recorded at entry" />
                  <Metric label="Scan Interval & Side" value={`${sc.scan_interval || '1m'} · ${(sc.entry_side || 'both').toUpperCase()}`} tooltip="Scanner timeframe and allowed trade direction" />
                  <Metric label="Entry Signals" value={`${entrySigs} (${(sc.signal_logic || 'all').toUpperCase()})`} tooltip="Configured entry signal triggers and combination logic" />
                  <Metric label="Exit Signals" value={`${exitSigs} (${(sc.exit_signal_logic || 'any').toUpperCase()})`} tooltip="Configured exit signals and trigger logic" />
                  <Metric
                    label="SL Model & Bounds"
                    value={(sc.sl_type || 'pct') === 'pct'
                      ? formatStopLossDescriptor(sc).fullText
                      : `${formatStopLossDescriptor(sc).fullText} (${(sc.sl_out_of_bounds_action || 'clamp').toUpperCase()})`}
                    tooltip="Stop-loss computation method and bounds enforcement"
                  />
                  <Metric
                    label="TP Mode & Ladder"
                    value={formatTakeProfitDescriptor(sc).fullText}
                    tooltip="Take-profit / R:R ratchet schedule snapshotted at entry"
                  />
                  <Metric label="Risk & Portfolio Cap" value={`${sc.risk_pct_per_trade ?? 1.0}%/tr · Cap ${sc.max_total_risk_pct ?? 5.0}% (${sc.max_open_trades ?? 3} slots)`} tooltip="Position sizing risk % and maximum concurrent risk limits" />
                </div>
              );
            })()}
          </CollapsibleSection>
        )}
      </div>

      {/* Active Trade Stop Loss & Exit Monitors Configuration Workspace */}
      {trade.status === 'OPEN' && (() => {
        const isTestnet = (activeSessionConfig?.trading_mode === 'testnet');
        const ringColorClass = isTestnet
          ? "focus-visible:ring-2 focus-visible:ring-purple focus-visible:outline-none"
          : "focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none";

        return (
          <div className="mt-4 md:mt-6 pt-5 border-t border-border/40 min-w-0">
            <div className="flex justify-between items-center gap-2 flex-wrap mb-4 min-w-0">
              <SectionLabel className="mb-0 flex items-center gap-1.5 min-w-0">
                <Sliders size={14} className="text-accent shrink-0" /> <span className="truncate">Active Exit Guard Configuration</span>
              </SectionLabel>
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                {isEditing && (
                  <>
                    <Tooltip content="Copy Active Exit Guard Config JSON to Clipboard">
                      <button
                        type="button"
                        onClick={handleCopyEditorConfigToClipboard}
                        className="px-2 py-1 bg-background border border-border/60 hover:border-accent/40 rounded text-[9px] font-black uppercase text-dim hover:text-accent flex items-center gap-1 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none"
                        aria-label="Copy Active Exit Guard Config to Clipboard"
                      >
                        <Copy size={10} /> Copy Config
                      </button>
                    </Tooltip>
                    <Tooltip content="Paste Active Exit Guard Config JSON from Clipboard">
                      <button
                        type="button"
                        onClick={handlePasteEditorConfigFromClipboard}
                        className="px-2 py-1 bg-background border border-border/60 hover:border-accent/40 rounded text-[9px] font-black uppercase text-dim hover:text-accent flex items-center gap-1 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none"
                        aria-label="Paste Active Exit Guard Config from Clipboard"
                      >
                        <ClipboardPaste size={10} /> Paste Config
                      </button>
                    </Tooltip>
                  </>
                )}
                <Btn
                  variant={isEditing ? "ghost" : "primary"}
                  onClick={() => setIsEditing(!isEditing)}
                  className={cn(
                    "px-3.5 py-1.5 h-8 text-[10px] uppercase tracking-wider font-black rounded-lg transition-all duration-300",
                    isEditing
                      ? "bg-accent/10 border-accent/30 text-accent hover:bg-accent/20 hover:text-accent shadow-[0_0_15px_rgba(91,111,255,0.15)]"
                      : "bg-surface hover:bg-accent hover:text-white text-text border border-border/60 hover:border-accent hover:shadow-[0_0_20px_rgba(91,111,255,0.2)]"
                  )}
                >
                  {isEditing ? (
                    <>
                      <Sliders size={11} className="animate-pulse" />
                      <span>Collapse Editor</span>
                    </>
                  ) : (
                    <>
                      <Sliders size={11} />
                      <span>Edit Config</span>
                    </>
                  )}
                </Btn>
              </div>
            </div>

            <AnimatePresence initial={false}>
              {isEditing && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ type: "spring", stiffness: 100, damping: 20 }}
                  className="overflow-hidden"
                >
                  <div className="bg-surface/60 border border-border/80 rounded-2xl p-3.5 sm:p-4 md:p-6 shadow-lg shadow-black/20 backdrop-blur-md flex flex-col gap-5 md:gap-7 mt-3 min-w-0">

                    {/* Part 1: Stop-Loss Override */}
                    <div className="flex flex-col gap-2 min-w-0">
                      <SectionLabel className="text-[10px] text-accent/80 tracking-widest font-black uppercase">
                        Stop-Loss Override
                      </SectionLabel>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center min-w-0">
                        <div className="relative min-w-0">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-dim/60 font-mono text-xs">$</span>
                          <input
                            type="number"
                            step="any"
                            value={formSl}
                            onChange={(e) => setFormSl(e.target.value)}
                            className={cn(
                              "pl-7 pr-3 py-1.5 w-full min-w-0 font-mono text-sm bg-background/50 border border-border/50 text-text rounded-lg transition-all",
                              ringColorClass
                            )}
                            aria-label="Edit stop loss price"
                          />
                        </div>
                        <div className="text-[10px] md:text-xs font-mono text-dim/80 flex flex-col gap-0.5 min-w-0">
                          <div className="flex justify-between gap-2">
                            <span>Risk Distance:</span>
                            <span className="font-bold text-red">
                              {toSafeNum(entry) > 0 ? `${toSafeNum(Math.abs(entry - toSafeNum(formSl)) / entry * 100).toFixed(2)}%` : '0.00%'}
                            </span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span>Projected Risk:</span>
                            <span className="font-bold text-red">
                              {fmtUSD(Math.abs(entry - Number(formSl)) * Number(qty))}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Part 1.5: Force Risk Release Toggle */}
                    <div className="flex items-center justify-between gap-3 p-3.5 bg-background/30 border border-border/40 rounded-xl min-w-0">
                      <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                        <span className="text-[10px] text-accent/80 tracking-widest font-black uppercase">
                          Force Risk Release
                        </span>
                        <span className="text-[9px] text-dim/60 leading-tight break-words">
                          Locks trade risk value to $0.00. Use this if the trade has reached a safe breakeven state or you want to free up active risk allocation.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFormForceRiskRelease(prev => !prev)}
                        className={cn(
                          "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                          formForceRiskRelease ? "bg-accent" : "bg-surface-light border border-border/40"
                        )}
                        aria-pressed={formForceRiskRelease}
                        aria-label="Toggle Force Risk Release"
                      >
                        <span
                          className={cn(
                            "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out",
                            formForceRiskRelease ? "translate-x-4" : "translate-x-0"
                          )}
                        />
                      </button>
                    </div>

                    {/* Part 2: Exponential RR Guard Ladder */}
                    <div className="flex flex-col gap-3 pt-4 border-t border-border/20 min-w-0">
                      <div className="flex justify-between items-center gap-2 flex-wrap min-w-0">
                        <SectionLabel className="text-[10px] text-accent/80 tracking-widest font-black uppercase mb-0 min-w-0">
                          Profit-Locking Guard Ladder Milestones
                        </SectionLabel>
                        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                          <Tooltip content="Copy Guard Ladder Milestones to Clipboard">
                            <button
                              type="button"
                              onClick={handleCopyFormLadderToClipboard}
                              className="px-2 py-1 bg-background border border-border/60 hover:border-accent/40 rounded text-[9px] font-black uppercase text-dim hover:text-accent flex items-center gap-1 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none"
                              aria-label="Copy Guard Ladder Milestones to Clipboard"
                            >
                              <Copy size={10} /> Copy
                            </button>
                          </Tooltip>
                          <Tooltip content="Paste Guard Ladder Milestones from Clipboard (e.g. 1 -> 0, 2 -> 1, 4 -> 2 or 1,2,4)">
                            <button
                              type="button"
                              onClick={handlePasteFormLadderFromClipboard}
                              className="px-2 py-1 bg-background border border-border/60 hover:border-accent/40 rounded text-[9px] font-black uppercase text-dim hover:text-accent flex items-center gap-1 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none"
                              aria-label="Paste Guard Ladder Milestones from Clipboard"
                            >
                              <ClipboardPaste size={10} /> Paste
                            </button>
                          </Tooltip>
                          <Btn
                            variant="ghost"
                            onClick={handleAddLadderRow}
                            className="px-2.5 py-1 h-7 text-[9px] uppercase tracking-wider font-black rounded-lg border border-border/40 hover:border-accent/40 text-accent/80 hover:text-accent hover:bg-accent/5 transition-all duration-300 active:scale-95"
                            icon={Plus}
                          >
                            Add Milestone
                          </Btn>
                        </div>
                      </div>

                      {ladderValidationError && (
                        <div className="bg-red/10 border border-red/20 rounded-xl p-3 text-[10px] text-red uppercase tracking-wider font-black animate-pulse">
                          ⚠ {ladderValidationError}
                        </div>
                      )}

                      <div className="flex flex-col gap-1.5 max-h-[240px] overflow-y-auto no-scrollbar pr-1">
                        <AnimatePresence initial={false}>
                          {formLadder.map((row, idx) => (
                            <motion.div
                              key={row.id || `row-${idx}`}
                              initial={{ opacity: 0, y: -10, height: 0 }}
                              animate={{ opacity: 1, y: 0, height: "auto" }}
                              exit={{ opacity: 0, y: 10, height: 0 }}
                              transition={{ type: "spring", stiffness: 350, damping: 26 }}
                              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_36px] sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_40px] gap-1.5 sm:gap-2 items-center overflow-hidden py-0.5 min-w-0"
                            >
                              <div className="relative min-w-0">
                                <input
                                  type="number"
                                  step="any"
                                  value={row.trigger}
                                  onChange={(e) => handleUpdateLadderRow(idx, "trigger", e.target.value)}
                                  onBlur={handleSortLadder}
                                  placeholder="Trigger RR"
                                  className={cn(
                                    "px-2.5 sm:px-3 pr-14 sm:pr-16 py-1.5 w-full min-w-0 font-mono text-xs sm:text-sm bg-background/50 border border-border/50 text-text rounded-lg transition-all",
                                    ringColorClass
                                  )}
                                  aria-label={`Milestone trigger ${idx + 1}`}
                                />
                                <span className="absolute right-2 sm:right-3 top-1/2 -translate-y-1/2 text-[8px] sm:text-[9px] font-black text-dim/40 font-mono pointer-events-none">Trig R</span>
                              </div>
                              <div className="relative min-w-0">
                                <input
                                  type="number"
                                  step="any"
                                  value={row.exit}
                                  onChange={(e) => handleUpdateLadderRow(idx, "exit", e.target.value)}
                                  onBlur={handleSortLadder}
                                  placeholder="Exit SL RR"
                                  className={cn(
                                    "px-2.5 sm:px-3 pr-12 sm:pr-14 py-1.5 w-full min-w-0 font-mono text-xs sm:text-sm bg-background/50 border border-border/50 text-text rounded-lg transition-all",
                                    ringColorClass
                                  )}
                                  aria-label={`Milestone exit stop loss ${idx + 1}`}
                                />
                                <span className="absolute right-2 sm:right-3 top-1/2 -translate-y-1/2 text-[8px] sm:text-[9px] font-black text-dim/40 font-mono pointer-events-none">Lock R</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleRemoveLadderRow(idx)}
                                className="p-2 h-9 w-10 flex items-center justify-center rounded-lg hover:bg-red/10 text-dim/60 hover:text-red border border-border/40 hover:border-red/20 shrink-0 transition-all duration-200 active:scale-90"
                                aria-label={`Delete milestone row ${idx + 1}`}
                              >
                                <Trash size={13} />
                              </button>
                            </motion.div>
                          ))}
                        </AnimatePresence>

                        {formLadder.length === 0 && (
                          <div className="text-center py-4 text-xs text-dim italic">
                            No guard ladder milestones configured. Add a milestone to enable live ratcheting.
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Part 3: Exit Monitors indicator parameter overrides */}
                    <div className="flex flex-col gap-3 pt-4 border-t border-border/20">
                      <SectionLabel className="text-[10px] text-accent/80 tracking-widest font-black uppercase mb-1">
                        Technical Indicator Overrides
                      </SectionLabel>
                      <div className="flex flex-col gap-4">
                        {activeSignalKeys.map(sigKey => {
                          const baseType = getBaseSignalType(sigKey);
                          const { timeframe, params } = getSignalInfo(sigKey, trade.strategy_config || {});
                          if (params.length === 0) return null;

                          const label = FRIENDLY_SIGNAL_NAMES[baseType] || baseType.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
                          const isLayered = sigKey !== baseType;
                          const suffix = isLayered ? ` (Layer: _${sigKey.split('_').pop()})` : '';

                          return (
                            <div key={sigKey} className="bg-white/[0.01] border border-white/10 p-3 rounded-xl flex flex-col gap-2.5 shadow-sm min-w-0">
                              <div className="flex justify-between items-center gap-2 border-b border-white/[0.02] pb-1.5 min-w-0">
                                <span className="text-[9px] font-black uppercase tracking-wider text-text/95 truncate min-w-0">
                                  {label}{suffix}
                                </span>
                                <span className="text-[8px] font-mono text-accent bg-accent/10 px-1.5 py-0.5 rounded font-bold uppercase shrink-0">
                                  {timeframe}
                                </span>
                              </div>
                              <div className="grid grid-cols-1 xs:grid-cols-2 md:grid-cols-3 gap-3 min-w-0">
                                {params.map(p => {
                                  const storeKey = getParamStoreKey(sigKey, baseType, p.key);
                                  const val = formOverrides[storeKey] ?? '';

                                  return (
                                    <div key={p.key} className="min-w-0">
                                      <label className="text-[8px] font-black text-dim uppercase tracking-wider block mb-1 truncate">
                                        {p.label}
                                      </label>
                                      {p.type === 'select' ? (
                                        <BrandedSelect
                                          value={val}
                                          aria-label={p.label}
                                          size="sm"
                                          onChange={(e) => setFormOverrides({ ...formOverrides, [storeKey]: e.target.value })}
                                          className={cn(
                                            "min-h-[32px] font-mono text-xs bg-background/50 border-border/60 font-medium",
                                            ringColorClass
                                          )}
                                        >
                                          <option value="">Default ({p.value})</option>
                                          {p.options.map(opt => (
                                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                                          ))}
                                        </BrandedSelect>
                                      ) : p.type === 'boolean' ? (
                                        <BrandedSelect
                                          value={val}
                                          aria-label={p.label}
                                          size="sm"
                                          onChange={(e) => setFormOverrides({ ...formOverrides, [storeKey]: e.target.value })}
                                          className={cn(
                                            "min-h-[32px] font-mono text-xs bg-background/50 border-border/60 font-medium",
                                            ringColorClass
                                          )}
                                        >
                                          <option value="">Default ({p.value ? 'Yes' : 'No'})</option>
                                          <option value="true">Yes</option>
                                          <option value="false">No</option>
                                        </BrandedSelect>
                                      ) : (
                                        <input
                                          type="number"
                                          step="any"
                                          placeholder={`Default (${p.value})`}
                                          value={val}
                                          onChange={(e) => setFormOverrides({ ...formOverrides, [storeKey]: e.target.value })}
                                          className={cn(
                                            "px-3 py-1.5 w-full min-w-0 font-mono text-xs bg-background/50 border border-border/50 text-text rounded-lg transition-all",
                                            ringColorClass
                                          )}
                                        />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                        {activeSignalKeys.length === 0 && (
                          <div className="text-center py-4 text-xs text-dim italic">
                            No active indicator overrides available.
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Part 4: Exit Signal Delay Overrides */}
                    <div className="flex flex-col gap-3 pt-4 border-t border-border/20 min-w-0">
                      <SectionLabel className="text-[10px] text-accent/80 tracking-widest font-black uppercase mb-1">
                        Exit Signal Delay Overrides
                      </SectionLabel>
                      <div className="grid grid-cols-1 xs:grid-cols-2 md:grid-cols-3 gap-3 min-w-0">
                        {activeSignalKeys.map((key) => {
                          const val = formDelays[key] ?? 0;
                          const label = FRIENDLY_SIGNAL_NAMES[key] || key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
                          const isCandleType = typeof val === 'string' && /^\d+c$/.test(val);
                          const candleCountValue = isCandleType ? parseInt(val.slice(0, -1), 10) : 1;

                          return (
                            <div key={key} className="flex flex-col gap-1.5 bg-white/[0.01] border border-white/[0.03] p-2.5 rounded-xl min-w-0">
                              <div className="flex items-center justify-between gap-1.5 flex-wrap min-w-0">
                                <label className="text-[8px] font-black text-dim uppercase tracking-wider block truncate min-w-0">
                                  {label} Delay
                                </label>
                                <div className="flex bg-background border border-border/40 rounded-md p-0.5 shrink-0" role="group" aria-label={`Delay mode for ${label}`}>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setFormDelays(prev => ({ ...prev, [key]: 0 }));
                                    }}
                                    className={cn(
                                      "px-1 py-0.5 text-[7px] font-black uppercase rounded transition-all focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none",
                                      !isCandleType
                                        ? "bg-accent/10 text-accent"
                                        : "text-dim hover:text-text"
                                    )}
                                    aria-pressed={!isCandleType}
                                  >
                                    Time
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setFormDelays(prev => ({ ...prev, [key]: "1c" }));
                                    }}
                                    className={cn(
                                      "px-1 py-0.5 text-[7px] font-black uppercase rounded transition-all focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none",
                                      isCandleType
                                        ? "bg-accent/10 text-accent"
                                        : "text-dim hover:text-text"
                                    )}
                                    aria-pressed={isCandleType}
                                  >
                                    Candle
                                  </button>
                                </div>
                              </div>

                              <div className="relative h-8">
                                {!isCandleType ? (
                                  <>
                                    <input
                                      type="number"
                                      min="0"
                                      max="86400"
                                      placeholder="0"
                                      value={val === '' ? '' : val}
                                      onChange={(e) => {
                                        const v = e.target.value === '' ? '' : Math.max(0, Math.min(86400, parseInt(e.target.value) || 0));
                                        setFormDelays(prev => ({ ...prev, [key]: v }));
                                      }}
                                      className={cn(
                                        "px-3 py-1.5 pr-8 w-full font-mono text-xs bg-background/50 border border-border/50 text-text rounded-lg transition-all h-8",
                                        ringColorClass
                                      )}
                                      aria-label={`Exit delay for ${label}`}
                                    />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[9px] font-black text-dim/40 font-mono">s</span>
                                  </>
                                ) : (
                                  <>
                                    <input
                                      type="number"
                                      min="1"
                                      max="1000"
                                      placeholder="1"
                                      value={candleCountValue}
                                      onChange={(e) => {
                                        const v = Math.max(1, parseInt(e.target.value) || 1);
                                        setFormDelays(prev => ({ ...prev, [key]: `${v}c` }));
                                      }}
                                      className={cn(
                                        "px-3 py-1.5 pr-8 w-full font-mono text-xs bg-background/50 border border-border/50 text-text rounded-lg transition-all h-8",
                                        ringColorClass
                                      )}
                                      aria-label={`Exit delay for ${label} in candles`}
                                    />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[9px] font-black text-dim/40 font-mono">candles</span>
                                  </>
                                )}
                              </div>
                              <span className="text-[8px] text-dim/70 font-mono mt-0.5">
                                {!isCandleType ? (val ? formatDuration(val * 1000) : 'Instant (no delay)') : `${candleCountValue} candle${candleCountValue > 1 ? 's' : ''}`}
                              </span>
                            </div>
                          );
                        })}
                        {activeSignalKeys.length === 0 && (
                          <div className="col-span-full text-center py-2 text-xs text-dim italic">
                            No active exit signals configured for this trade.
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Saving Actions */}
                    <div className="flex justify-end gap-3 pt-4 border-t border-border/10">
                      <Btn
                        variant="ghost"
                        onClick={() => setIsEditing(false)}
                        disabled={savingConfig}
                        className="px-4 py-1.5 h-9 text-[10px] uppercase tracking-wider font-black rounded-lg hover:bg-white/5 hover:text-text hover:border-border transition-all"
                      >
                        Cancel
                      </Btn>
                      <Btn
                        variant="primary"
                        onClick={handleSaveTradeConfig}
                        disabled={savingConfig || !!ladderValidationError}
                        loading={savingConfig}
                        className="px-5 py-1.5 h-9 text-[10px] uppercase tracking-wider font-black rounded-lg bg-gradient-to-r from-accent to-indigo-600 hover:from-accent/95 hover:to-indigo-500 shadow-md shadow-accent/20 hover:shadow-lg hover:shadow-accent/30 transition-all duration-300"
                      >
                        Apply Changes
                      </Btn>
                    </div>

                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })()}

      {trade.status === 'OPEN' && (
        <>
          <div className="mt-3 md:mt-5 pt-4 border-t border-border/40">
            <SectionLabel className="mb-2.5 text-red">Danger Zone</SectionLabel>
            <div className="bg-red/5 border border-red/10 rounded-2xl p-4 md:p-5 flex flex-col md:flex-row items-center justify-between gap-4 transition-all hover:bg-red/10">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-red/10 flex items-center justify-center text-red shrink-0">
                  <ShieldAlert size={20} />
                </div>
                <div className="flex flex-col">
                  <h3 className="text-xs font-bold uppercase tracking-tight text-red">Force Liquidation</h3>
                  <p className="text-[9px] text-dim font-medium uppercase mt-0.5">Immediately close this position at current market price. This ignores all strategy logic.</p>
                </div>
              </div>

              <div className="flex flex-col gap-1.5 w-full md:w-auto min-w-0 md:min-w-[180px]">
                {trade.close_blocked && (
                   <div className="bg-red/10 border border-red/20 rounded-xl p-2.5 flex flex-col gap-0.5 items-center text-center animate-pulse mb-1.5">
                      <span className="text-[9px] font-black text-red uppercase tracking-widest flex items-center gap-1">
                         <ShieldAlert size={10} /> Liquidation Blocked
                      </span>
                      <span className="text-[7.5px] text-red/60 font-bold uppercase leading-tight">
                         Max retries exceeded. Manual intervention on Binance is required.
                      </span>
                   </div>
                )}
                {!trade.close_blocked && trade.close_attempts > 0 && (
                   <div className="bg-amber/10 border border-amber/20 rounded-xl p-1.5 flex items-center justify-center gap-1.5 mb-1.5">
                      <Loader2 className="animate-spin text-amber" size={9} />
                      <span className="text-[7.5px] font-black text-amber uppercase tracking-widest">
                         Closure Retry {trade.close_attempts}/5
                      </span>
                   </div>
                )}
                <Btn
                  variant="danger"
                  onClick={() => setConfirmClose(true)}
                  disabled={isClosing}
                  loading={isClosing}
                  className="w-full h-10 py-1 text-[11px] uppercase tracking-widest font-black"
                >
                  <Trash2 size={14} /> Force Close
                </Btn>
              </div>
            </div>
          </div>

          <ConfirmationModal
            isOpen={confirmClose}
            onClose={() => setConfirmClose(false)}
            onConfirm={() => {
              setConfirmClose(false);
              onTradeClose(trade.symbol);
            }}
            title="Force Liquidation?"
            message={`Are you sure you want to immediately close your ${trade.symbol} ${trade.direction} position at market price? This bypasses all exit signals and risk guards.`}
            confirmText="Confirm Liquidation"
            variant="danger"
            loading={isClosing}
          />
        </>
      )}
    </div>
  )
})
TradeDetailContent.displayName = 'TradeDetailContent'
