import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  RefreshCw,
  Copy,
  Check,
  ArrowUpRight,
  ArrowDownRight,
  SlidersHorizontal,
  TrendingUp,
  Layers,
  Calculator,
  Code2,
  CheckCircle2,
  Clock,
  Minus,
  ShieldCheck,
  ChevronDown,
  BookOpen,
} from 'lucide-react';
import api from '../api/client';
import { shallow } from 'zustand/shallow';
import { useTradingStore } from '../store/trading';
import { cn, BrandedSelect } from '../components/ui/primitives';
import {
  computeBnfClientPositionSize,
  computeBnfPayoffProjection,
  generateBnfPineScript,
  formatAssetPrice,
  formatCompactUsd,
} from '../utils/bnfMath';
import { canUseBnfOrderLevels, fetchBnfScan, getBnfScanOrigin, runBnfClientUniverseScan, submitBnfPaperOrder } from '../utils/bnfUniverseClient';
import { navigateTo } from '../utils/navigation.js';

const TABS = [
  { id: 'screener', label: '4-Step Screener', icon: SlidersHorizontal },
  { id: 'laggards', label: 'Sector Laggards', icon: Layers },
  { id: 'payoff', label: 'Payoff & Sizing', icon: Calculator },
  { id: 'pine', label: 'Pine Screener', icon: Code2 },
];

const REGIME_OPTIONS = [
  { value: 'bull', label: 'Bull', sub: '-20%' },
  { value: 'neutral', label: 'Neutral', sub: '-25%' },
  { value: 'bear', label: 'Bear', sub: '-30%' },
  { value: 'panic', label: 'Panic', sub: '-35%' },
];

const VOL_OPTIONS = [
  { value: 'auto', label: 'Auto by Asset' },
  { value: 'mega_cap', label: 'Mega-Cap (+0%)' },
  { value: 'standard', label: 'Standard (+3%)' },
  { value: 'high_vol', label: 'High-Vol (+10%)' },
];

const STAGE_LABEL_MAP = {
  EXHAUSTION_READY: { text: 'Exhaustion Ready', cls: 'text-green font-semibold' },
  OVERSOLD_WAIT: { text: 'Oversold · Wait', cls: 'text-amber font-semibold' },
  APPROACHING: { text: 'Approaching', cls: 'text-blue' },
  EXTENDED: { text: 'Normal Range', cls: 'text-dim' },
  INSUFFICIENT: { text: 'Pending Data', cls: 'text-dim' },
};

/** Clean inline SVG showing the 25/20-day MA vs price trajectory and deviation gap */
const DeviationChart = ({ candles = [], maPeriod = 25, sma = 0, slPrice = 0, targetPrice = 0 }) => {
  if (!Array.isArray(candles) || candles.length < 4) {
    return (
      <div className="h-[190px] flex items-center justify-center text-xs text-dim border border-border rounded-lg bg-background/40">
        Waiting for daily candles
      </div>
    );
  }

  const W = 520;
  const H = 190;
  const PAD = { top: 18, right: 58, bottom: 26, left: 10 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const vals = [];
  candles.forEach((c) => {
    vals.push(Number(c.high), Number(c.low));
  });
  if (sma > 0) vals.push(sma);
  if (slPrice > 0) vals.push(slPrice);
  if (targetPrice > 0) vals.push(targetPrice);
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const pad = Math.max((rawMax - rawMin) * 0.1, rawMin * 0.01);
  const minP = rawMin - pad;
  const maxP = rawMax + pad;
  const span = Math.max(1e-9, maxP - minP);

  const yOf = (p) => PAD.top + plotH - ((p - minP) / span) * plotH;
  const xStep = plotW / Math.max(1, candles.length);

  // Rolling simple moving average preview across shown bars
  const maLinePoints = candles
    .map((c, idx) => {
      const start = Math.max(0, idx - Math.min(maPeriod, 12) + 1);
      const slice = candles.slice(start, idx + 1);
      const avg = slice.reduce((acc, b) => acc + Number(b.close), 0) / slice.length;
      const x = PAD.left + idx * xStep + xStep * 0.5;
      return `${x.toFixed(1)},${yOf(idx === candles.length - 2 && sma > 0 ? sma : avg).toFixed(1)}`;
    })
    .join(' ');

  const targetY = targetPrice > 0 ? yOf(targetPrice) : null;
  const slY = slPrice > 0 ? yOf(slPrice) : null;
  const lastClose = candles[candles.length - 2]?.close ?? candles[candles.length - 1]?.close ?? 0;
  const closeY = yOf(lastClose);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full h-[190px] block select-none"
      role="img"
      aria-label={`Daily candlestick chart vs ${maPeriod}-day moving average`}
    >
      {/* Subtle horizontal grid */}
      {[0.2, 0.5, 0.8].map((frac) => {
        const gy = PAD.top + plotH * frac;
        const gp = maxP - span * frac;
        return (
          <g key={frac}>
            <line x1={PAD.left} y1={gy} x2={W - PAD.right} y2={gy} stroke="var(--color-border)" strokeWidth="1" strokeDasharray="3 4" opacity="0.6" />
            <text x={W - PAD.right + 6} y={gy + 3} fontSize="10" fill="var(--color-dim)" className="font-mono tabular-nums">
              {gp >= 100 ? gp.toFixed(0) : gp >= 1 ? gp.toFixed(2) : gp.toFixed(4)}
            </text>
          </g>
        );
      })}

      {/* MA reversion target line */}
      {targetY !== null && (
        <g>
          <line x1={PAD.left} y1={targetY} x2={W - PAD.right} y2={targetY} stroke="var(--color-accent)" strokeWidth="1.2" strokeDasharray="4 3" opacity="0.9" />
          <text x={PAD.left + 4} y={Math.max(PAD.top + 10, targetY - 5)} fontSize="9.5" fill="var(--color-accent-light)" className="font-mono">
            MA({maPeriod}) Target
          </text>
        </g>
      )}

      {/* Strict stop-loss line below signal candle wick */}
      {slY !== null && (
        <g>
          <line x1={PAD.left} y1={slY} x2={W - PAD.right} y2={slY} stroke="var(--color-red)" strokeWidth="1.2" strokeDasharray="4 3" opacity="0.9" />
          <text x={PAD.left + 4} y={Math.min(H - PAD.bottom - 3, slY + 11)} fontSize="9.5" fill="var(--color-red)" className="font-mono">
            Wick Stop-Loss
          </text>
        </g>
      )}

      {/* Gap connector between signal close and MA target */}
      {targetY !== null && (
        <line
          x1={PAD.left + (candles.length - 1.5) * xStep}
          y1={closeY}
          x2={PAD.left + (candles.length - 1.5) * xStep}
          y2={targetY}
          stroke="var(--color-accent)"
          strokeWidth="1"
          opacity="0.45"
        />
      )}

      {/* Moving Average curve */}
      <polyline
        fill="none"
        stroke="var(--color-accent-light)"
        strokeWidth="1.5"
        strokeLinejoin="round"
        opacity="0.7"
        points={maLinePoints}
      />

      {/* Candlesticks */}
      {candles.map((c, idx) => {
        const cx = PAD.left + idx * xStep + xStep * 0.5;
        const bodyW = Math.max(3, Math.min(9, xStep * 0.56));
        const isBull = Number(c.close) >= Number(c.open);
        const isSignal = idx === candles.length - 2;
        const col = isBull ? 'var(--color-green)' : 'var(--color-red)';
        const yHigh = yOf(Number(c.high));
        const yLow = yOf(Number(c.low));
        const yOpen = yOf(Number(c.open));
        const yClose = yOf(Number(c.close));
        const bodyTop = Math.min(yOpen, yClose);
        const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
        return (
          <g key={idx}>
            {isSignal && (
              <rect
                x={cx - bodyW * 0.85}
                y={PAD.top}
                width={bodyW * 1.7}
                height={plotH}
                fill="var(--color-accent)"
                opacity="0.08"
              />
            )}
            <line x1={cx} y1={yHigh} x2={cx} y2={yLow} stroke={col} strokeWidth={isSignal ? 1.8 : 1.1} />
            <rect
              x={cx - bodyW / 2}
              y={bodyTop}
              width={bodyW}
              height={bodyH}
              fill={col}
              opacity={idx === candles.length - 1 ? 0.5 : 0.92}
              rx="0.8"
            />
          </g>
        );
      })}

      {/* X axis caption */}
      <text x={PAD.left} y={H - 8} fontSize="10" fill="var(--color-dim)" className="font-mono">
        -{candles.length} bars
      </text>
      <text x={W - PAD.right} y={H - 8} fontSize="10" fill="var(--color-dim)" textAnchor="end" className="font-mono">
        Signal candle highlighted
      </text>
    </svg>
  );
};

/** Magnified Signal Candle Geometry + Relative Volume spike comparison */
const SignalCandleAnatomy = ({ asset }) => {
  const high = Number(asset.evalHigh || asset.price);
  const low = Number(asset.evalLow || asset.price);
  const open = Number(asset.evalOpen || asset.price);
  const close = Number(asset.evalClose || asset.price);
  const range = Math.max(1e-6, high - low);
  const yPct = (v) => 16 + ((high - v) / range) * 116;

  const yHigh = yPct(high);
  const yLow = yPct(low);
  const yOpen = yPct(open);
  const yClose = yPct(close);
  const bodyTop = Math.min(yOpen, yClose);
  const bodyH = Math.max(6, Math.abs(yClose - yOpen));
  const isBull = close >= open;
  const candleColor = isBull ? 'var(--color-green)' : 'var(--color-red)';

  const rvolRatio = Math.min(3.5, Math.max(0.2, Number(asset.rvol) || 1));
  const barMaxW = 100;
  const avgBarW = (1 / 3.5) * barMaxW;
  const curBarW = (rvolRatio / 3.5) * barMaxW;

  return (
    <div className="grid grid-cols-2 gap-4 items-center">
      <svg viewBox="0 0 180 156" className="w-full h-[146px] block" aria-label="Signal candle lower wick anatomy">
        <line x1="60" y1={yHigh} x2="60" y2={yLow} stroke={candleColor} strokeWidth="2.5" />
        <rect x="44" y={bodyTop} width="32" height={bodyH} fill={candleColor} rx="2" />
        {/* High label */}
        <text x="86" y={yHigh + 4} fontSize="10" fill="var(--color-dim)" className="font-mono tabular-nums">
          H {formatAssetPrice(high)}
        </text>
        {/* Close label */}
        <text x="86" y={Math.max(yHigh + 15, Math.min(yLow - 16, yClose + 4))} fontSize="10" fill="var(--color-text)" className="font-mono tabular-nums font-semibold">
          C {formatAssetPrice(close)}
        </text>
        {/* Lower wick callout */}
        <line x1="40" y1={Math.max(yOpen, yClose)} x2="26" y2={Math.max(yOpen, yClose)} stroke="var(--color-dim)" strokeWidth="1" opacity="0.6" />
        <line x1="40" y1={yLow} x2="26" y2={yLow} stroke="var(--color-dim)" strokeWidth="1" opacity="0.6" />
        <line x1="26" y1={Math.max(yOpen, yClose)} x2="26" y2={yLow} stroke="var(--color-accent)" strokeWidth="1.5" />
        <text x="86" y={yLow + 4} fontSize="10" fill="var(--color-red)" className="font-mono tabular-nums">
          L {formatAssetPrice(low)}
        </text>
        <text x="60" y="148" textAnchor="middle" fontSize="10" fill="var(--color-dim)" className="font-mono tabular-nums">
          Lower wick: {asset.lowerWickPct}%
        </text>
      </svg>

      <div className="space-y-3 text-xs">
        <div>
          <div className="flex justify-between text-dim mb-1">
            <span>Volume Spike</span>
            <span className={cn('font-mono tabular-nums font-semibold', asset.volumeSpikePassed ? 'text-green' : 'text-amber')}>
              {Number(asset.rvol).toFixed(2)}x avg
            </span>
          </div>
          <div className="space-y-1.5">
            <div className="h-2 rounded-sm bg-background border border-border overflow-hidden">
              <div className="h-full bg-dim/45" style={{ width: `${Math.min(100, avgBarW)}%` }} />
            </div>
            <div className="h-2 rounded-sm bg-background border border-border overflow-hidden">
              <div
                className={cn('h-full', asset.volumeSpikePassed ? 'bg-green' : 'bg-amber')}
                style={{ width: `${Math.min(100, curBarW)}%` }}
              />
            </div>
          </div>
          <div className="flex justify-between text-[10.5px] text-dim mt-1 font-mono tabular-nums">
            <span>Avg: 1.00x</span>
            <span>Req: {Number(asset.minRvol).toFixed(1)}x</span>
          </div>
        </div>

        <div className="pt-2 border-t border-border/60 grid grid-cols-2 gap-2 font-mono tabular-nums text-[11px]">
          <div>
            <div className="text-dim">Body</div>
            <div className="text-text font-semibold">{asset.bodyPct}%</div>
          </div>
          <div>
            <div className="text-dim">Close Pos</div>
            <div className="text-text font-semibold">{asset.closeLocationPct}%</div>
          </div>
        </div>
      </div>
    </div>
  );
};

/** SVG Equity Curve for Asymmetric Payoff Lab */
const PayoffEquityChart = ({ curve = [], samplePath = [] }) => {
  if (curve.length < 2) return null;
  const W = 680;
  const H = 220;
  const PAD = { top: 18, right: 20, bottom: 28, left: 68 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const allY = [...curve.map((d) => d.equity), ...samplePath.map((d) => d.equity)];
  const minY = Math.min(...allY) * 0.96;
  const maxY = Math.max(...allY) * 1.04;
  const maxTrade = curve[curve.length - 1].trade || 100;
  const xOf = (t) => PAD.left + (t / maxTrade) * plotW;
  const yOf = (e) => PAD.top + plotH - ((e - minY) / Math.max(1, maxY - minY)) * plotH;

  const linePts = curve.map((d) => `${xOf(d.trade).toFixed(1)},${yOf(d.equity).toFixed(1)}`).join(' ');
  const samplePts = samplePath.map((d) => `${xOf(d.trade).toFixed(1)},${yOf(d.equity).toFixed(1)}`).join(' ');

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[220px] block" aria-label="Expected compounding equity curve">
      {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
        const y = PAD.top + plotH * frac;
        const val = maxY - (maxY - minY) * frac;
        return (
          <g key={frac}>
            <line x1={PAD.left} y1={y} x2={W - PAD.right} y2={y} stroke="var(--color-border)" strokeWidth="1" strokeDasharray="3 4" opacity="0.55" />
            <text x={PAD.left - 8} y={y + 4} textAnchor="end" fontSize="10" fill="var(--color-dim)" className="font-mono tabular-nums">
              {formatCompactUsd(val)}
            </text>
          </g>
        );
      })}
      <polyline fill="none" stroke="var(--color-dim)" strokeWidth="1.2" opacity="0.45" strokeLinejoin="round" points={samplePts} />
      <polyline fill="none" stroke="var(--color-accent)" strokeWidth="2.2" strokeLinejoin="round" points={linePts} />
      <text x={PAD.left} y={H - 8} fontSize="10" fill="var(--color-dim)" className="font-mono">Trade 0</text>
      <text x={PAD.left + plotW / 2} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--color-dim)" className="font-mono">Trade {Math.round(maxTrade / 2)}</text>
      <text x={W - PAD.right} y={H - 8} textAnchor="end" fontSize="10" fill="var(--color-dim)" className="font-mono">Trade {maxTrade}</text>
    </svg>
  );
};

export const BnfStrategyView = () => {
  const { patchConfig, updateStats, addAlert, balance } = useTradingStore(
    (s) => ({
      patchConfig: s.patchConfig,
      updateStats: s.updateStats,
      addAlert: s.addAlert,
      balance: s.balance,
    }),
    shallow,
  );

  const [activeTab, setActiveTab] = useState('screener');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [scanData, setScanData] = useState({ summary: null, candidates: [], sectorGroups: [] });
  const scanRequestRef = useRef(0);
  const scanOrigin = getBnfScanOrigin(scanData);
  const canSubmitPaperOrder = canUseBnfOrderLevels(scanData, loading);
  const [selectedSymbol, setSelectedSymbol] = useState(null);
  const [stageFilter, setStageFilter] = useState('all');
  const [copiedPine, setCopiedPine] = useState(false);
  const [copiedLevels, setCopiedLevels] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [applyingPreset, setApplyingPreset] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true));

  const openRiskGuards = useCallback(() => {
    const target = { tab: 'risk', sectionId: 'risk_guards' };
    try {
      localStorage.setItem('config_last_edited_location', JSON.stringify(target));
      sessionStorage.setItem('pending_open_config_location', JSON.stringify(target));
    } catch {}
    navigateTo('#/');
    window.dispatchEvent(new CustomEvent('open-strategy-settings', { detail: target }));
  }, []);

  const openGuide = useCallback(() => {
    window.dispatchEvent(new CustomEvent('open-guide-book', { detail: { sectionId: 'bnf-guide' } }));
  }, []);

  const notify = useCallback(
    (level, title, message) => {
      setNotice({ level, title, message });
      if (typeof addAlert === 'function') {
        addAlert({ level, title, message });
      }
    },
    [addAlert],
  );

  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  // Opt-in data source: defaults to local 'demo' (0 network/API cost until user picks 'live')
  const [sourceMode, setSourceMode] = useState('demo');

  // Screener controls
  const [maPeriod, setMaPeriod] = useState(25);
  const [baseThresholdPct, setBaseThresholdPct] = useState(20);
  const [marketRegime, setMarketRegime] = useState('bull');
  const [volatilityTier, setVolatilityTier] = useState('auto');
  const [timeframe, setTimeframe] = useState('1d');
  const [minRvol, setMinRvol] = useState(1.5);
  const [minLowerWickPct, setMinLowerWickPct] = useState(35);
  const [slBufferPct, setSlBufferPct] = useState(0.5);
  const [leaderSurgePct, setLeaderSurgePct] = useState(3.0);

  // Step 3 Backward Position Sizer controls
  const [accountCapital, setAccountCapital] = useState(100000);
  const [riskPct, setRiskPct] = useState(1.0);

  // Payoff Lab controls (exact BNF example defaults: $1,000 loss / $1,600 win @ 50%)
  const [payoffCapital, setPayoffCapital] = useState(100000);
  const [payoffWinRate, setPayoffWinRate] = useState(50);
  const [payoffAvgLoss, setPayoffAvgLoss] = useState(1000);
  const [payoffAvgWin, setPayoffAvgWin] = useState(1600);
  const [payoffTrades, setPayoffTrades] = useState(100);

  const fetchScan = useCallback(async ({ forceRefresh = false, overrideSource } = {}) => {
    const activeSource = overrideSource || sourceMode;
    const requestId = ++scanRequestRef.current;
    setLoading(true);
    setError(null);
    const params = {
      maPeriod,
      baseThresholdPct,
      marketRegime,
      volatilityTier,
      minRvol,
      minLowerWickPct,
      slBufferPct,
      timeframe,
      leaderSurgePct,
      useRegimeAdjustments: 'true',
      source: activeSource,
      ...(activeSource === 'live' && forceRefresh ? { refresh: 'true' } : {}),
    };
    const applyScanResult = (data) => {
      const normalized = data && Array.isArray(data.candidates)
        ? data
        : { summary: null, candidates: [], sectorGroups: [] };
      setScanData(normalized);
      setSelectedSymbol((prev) => {
        if (prev && normalized.candidates.some((c) => c.symbol === prev)) return prev;
        return normalized.candidates[0]?.symbol || null;
      });
    };
    try {
      if (activeSource === 'demo') {
        // Strictly local synthetic preview: 0 backend requests, 0 Binance weight
        const localDemo = runBnfClientUniverseScan(params);
        if (scanRequestRef.current === requestId) applyScanResult(localDemo);
        return;
      }

      const result = await api.get('/api/bnf/scan', { params, silentNonJson: true });
      const payload = result?.data;
      if (!Array.isArray(payload?.candidates)) {
        throw new Error('Unexpected response format from /api/bnf/scan.');
      }
      if (scanRequestRef.current === requestId) {
        applyScanResult(payload);
      }
    } catch (e) {
      if (scanRequestRef.current === requestId) {
        const msg =
          e?.response?.data?.error ||
          e?.response?.data?.message ||
          e?.message ||
          'Unable to load live Binance Futures candles.';
        setError(msg);
        if (activeSource === 'live') {
          applyScanResult(null);
        }
      }
    } finally {
      if (scanRequestRef.current === requestId) setLoading(false);
    }
  }, [sourceMode, maPeriod, baseThresholdPct, marketRegime, volatilityTier, minRvol, minLowerWickPct, slBufferPct, timeframe, leaderSurgePct]);

  useEffect(() => {
    fetchScan();
    return () => { scanRequestRef.current += 1; };
  }, [fetchScan]);

  const filteredCandidates = useMemo(() => {
    const list = scanData.candidates || [];
    if (stageFilter === 'all') return list;
    return list.filter((c) => c.stage === stageFilter);
  }, [scanData.candidates, stageFilter]);

  const selectedAsset = useMemo(() => {
    const list = scanData.candidates || [];
    return list.find((c) => c.symbol === selectedSymbol) || list[0] || null;
  }, [scanData.candidates, selectedSymbol]);

  const positionPlan = useMemo(() => {
    if (!selectedAsset) return null;
    return computeBnfClientPositionSize({
      accountCapital,
      riskPct,
      entryPrice: selectedAsset.price,
      stopLossPrice: selectedAsset.slPrice,
      targetPrice: selectedAsset.targetPrice,
    });
  }, [selectedAsset, accountCapital, riskPct]);

  const payoffProjection = useMemo(
    () =>
      computeBnfPayoffProjection({
        startingCapital: payoffCapital,
        winRatePct: payoffWinRate,
        avgLossUsd: payoffAvgLoss,
        avgWinUsd: payoffAvgWin,
        numTrades: payoffTrades,
      }),
    [payoffCapital, payoffWinRate, payoffAvgLoss, payoffAvgWin, payoffTrades],
  );

  const pineScript = useMemo(
    () =>
      generateBnfPineScript({
        maPeriod,
        thresholdPct: baseThresholdPct + (marketRegime === 'neutral' ? 5 : marketRegime === 'bear' ? 10 : marketRegime === 'panic' ? 15 : 0),
        minRvol,
        minLowerWickPct,
        slBufferPct,
      }),
    [maPeriod, baseThresholdPct, marketRegime, minRvol, minLowerWickPct, slBufferPct],
  );

  const handleApplyPreset = async () => {
    setApplyingPreset(true);
    try {
      const cfg = {
        strategy_label: `BNF Mean-Reversion (${maPeriod}-MA, -${baseThresholdPct}%)`,
        scan_interval: timeframe,
        entry_side: 'long',
        enabled_signals: ['bnf_deviation'],
        exit_signals: ['bnf_ma_exit'],
        signal_logic: 'all',
        signal_timeframes: { bnf_deviation: timeframe, bnf_ma_exit: timeframe },
        signal_params: {
          bnf_ma_period: maPeriod,
          bnf_deviation_threshold: baseThresholdPct,
          bnf_market_regime: marketRegime,
          bnf_volatility_tier: volatilityTier === 'auto' ? 'mega_cap' : volatilityTier,
          bnf_use_regime_adjust: true,
          bnf_min_rvol: minRvol,
          bnf_min_wick_pct: minLowerWickPct,
          bnf_steady_body_max_pct: 35,
          bnf_sl_buffer_pct: slBufferPct,
          bnf_exit_target_dev_pct: -1.0,
          bnf_early_stall_band_pct: 3.5,
          bnf_eval_mode: 'completed',
        },
        sl_type: 'bnf_wick',
        sl_min_pct: 1.5,
        sl_max_pct: 15.0,
        sl_out_of_bounds_action: 'reject',
        tp_mode: 'fixed',
        tp_ratio: 1.6,
        risk_pct_per_trade: riskPct,
      };
      if (typeof patchConfig === 'function') {
        await patchConfig(cfg);
      }
      notify('success', 'BNF Strategy Applied', `Applied BNF ${maPeriod}-MA strategy to engine config.`);
    } catch (e) {
      notify('error', 'Preset Error', e?.message || 'Failed to apply BNF preset.');
    } finally {
      setApplyingPreset(false);
    }
  };

  const handleCopyPine = async () => {
    try {
      await navigator.clipboard.writeText(pineScript);
      setCopiedPine(true);
      notify('success', 'Copied', 'Pine Script v5 indicator copied to clipboard.');
      setTimeout(() => setCopiedPine(false), 1800);
    } catch {
      notify('error', 'Copy Failed', 'Clipboard copy unavailable.');
    }
  };

  const handleCopyLevels = async () => {
    if (loading || !selectedAsset || !positionPlan?.valid) return;
    const prefix = scanOrigin === 'synthetic' ? 'DEMO (simulated prices) | ' : scanOrigin === 'unknown' ? 'UNVERIFIED DATA | ' : '';
    const text = `${prefix}${selectedAsset.symbol} BNF Plan | Entry: ${formatAssetPrice(selectedAsset.price)} | Wick SL: ${formatAssetPrice(selectedAsset.slPrice)} (-${positionPlan.stopDistancePct.toFixed(2)}%) | MA(${maPeriod}) Target: ${formatAssetPrice(selectedAsset.targetPrice)} | Risk: $${positionPlan.maxRiskDollars.toFixed(0)} | Size: $${positionPlan.positionNotional.toFixed(0)} (${positionPlan.quantity} units)`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLevels(true);
      notify('success', 'Copied', 'Order levels copied.');
      setTimeout(() => setCopiedLevels(false), 1800);
    } catch {
      notify('error', 'Copy Failed', 'Clipboard copy unavailable.');
    }
  };

  const handleOpenPaperPosition = async () => {
    if (!selectedAsset || !positionPlan?.valid || submittingOrder || !canSubmitPaperOrder) return;
    setSubmittingOrder(true);
    try {
      const res = await submitBnfPaperOrder(scanData, loading, (payload) => api.post('/api/bnf/paper-order', payload), {
        symbol: selectedAsset.symbol,
        entryPrice: selectedAsset.price,
        stopLossPrice: selectedAsset.slPrice,
        targetPrice: selectedAsset.targetPrice,
        quantity: positionPlan.quantity,
        notional: positionPlan.positionNotional,
        maxRiskDollars: positionPlan.maxRiskDollars,
        strategyLabel: `BNF ${maPeriod}-MA (${marketRegime})`,
      });
      if (res.data?.trade) {
        const statusRes = await api.get('/session/status').catch(() => null);
        if (statusRes?.data && typeof updateStats === 'function') {
          updateStats({ ...statusRes.data, _authoritative: true });
        }
        notify('success', 'Paper Position Opened', `Opened paper long on ${selectedAsset.symbol}.`);
      }
    } catch (e) {
      notify('error', 'Order Failed', e?.response?.data?.error || 'Could not open paper position.');
    } finally {
      setSubmittingOrder(false);
    }
  };

  const summary = scanData.summary;

  return (
    <div className="max-w-[1440px] mx-auto px-3 sm:px-5 lg:px-6 pt-3 pb-20 lg:pb-8 space-y-3">
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            'flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-xs',
            notice.level === 'error'
              ? 'border-red/35 bg-red/10 text-red'
              : 'border-green/35 bg-green/10 text-green',
          )}
        >
          <span className="font-medium truncate">
            {notice.title}: {notice.message}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-current/80 hover:text-current font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}
      {/* Compact header */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 border-b border-border">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-text leading-tight">
            <span className="sm:hidden">BNF Desk</span>
            <span className="hidden sm:inline">BNF Mean-Reversion Desk</span>
          </h1>
          <p className="text-[11px] sm:text-xs text-dim mt-0.5 truncate">
            {maPeriod}-day MA deviation · Selling exhaustion · Backward sizing
          </p>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 flex-wrap">
          <div
            role="group"
            aria-label="BNF scan data source"
            className="inline-flex items-center p-0.5 bg-surface border border-border rounded-lg shrink-0"
          >
            {[
              { id: 'demo', label: 'Demo' },
              { id: 'live', label: 'Live Crypto' },
            ].map((opt) => {
              const active = sourceMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSourceMode(opt.id)}
                  aria-pressed={active}
                  title={opt.id === 'demo' ? 'Local simulated demo data (0 API calls)' : 'On-demand cached Binance Futures candles'}
                  className={cn(
                    'px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer',
                    active
                      ? opt.id === 'live'
                        ? 'bg-green/15 text-green border border-green/35'
                        : 'bg-surface-elevated text-text'
                      : 'text-dim hover:text-text',
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={openGuide}
            title="Open BNF Mean-Reversion Guide (Chapter 09) [G]"
            aria-label="Open BNF Strategy Guide"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-text bg-surface border border-border rounded-lg hover:bg-surface-elevated hover:border-accent/40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BookOpen size={13} className="text-accent shrink-0" />
            <span>Guide</span>
          </button>
          <button
            type="button"
            onClick={openRiskGuards}
            title="Open Config → Risk → Capital Guards (Fee Drag & SL Guard)"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-text bg-surface border border-border rounded-lg hover:bg-surface-elevated hover:border-accent/40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShieldCheck size={13} className="text-accent shrink-0" />
            <span>Guards</span>
          </button>
          <button
            type="button"
            onClick={() => fetchScan({ forceRefresh: sourceMode === 'live' })}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-text bg-surface border border-border rounded-lg hover:bg-surface-elevated transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Rescan</span>
          </button>
          <button
            type="button"
            onClick={handleApplyPreset}
            disabled={applyingPreset}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-on-accent bg-accent rounded-lg hover:bg-accent-light transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <span>{applyingPreset ? 'Applying...' : 'Apply Preset'}</span>
          </button>
        </div>
      </header>

      {scanOrigin !== 'market' && (scanData.summary || scanData.candidates.length > 0) && (
        <div role="status" className="border border-amber/40 bg-amber/10 text-amber text-xs rounded-lg px-3 py-2 flex items-center justify-between gap-3 flex-wrap">
          <span>
            <strong>{scanOrigin === 'synthetic' ? 'Demo data: simulated prices and candles.' : 'Unverified scan source.'}</strong>
            {' '}Paper orders are disabled until a market-data scan is available.
          </span>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setSourceMode('live')}
              disabled={loading}
              className="font-semibold underline whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              Scan Live Crypto
            </button>
            <button
              type="button"
              onClick={() => fetchScan({ forceRefresh: sourceMode === 'live' })}
              disabled={loading}
              className="underline whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              Retry scan
            </button>
          </div>
        </div>
      )}
      {scanOrigin === 'market' && scanData.summary && (
        <div role="status" className="border border-green/30 bg-green/10 text-green text-xs rounded-lg px-3 py-1.5 flex items-center justify-between gap-3 flex-wrap">
          <span>
            <strong>Live Binance Futures</strong>
            {' · '}
            {scanData.summary.totalScanned}/{scanData.summary.universeSize ?? scanData.summary.totalScanned} pairs
            {' · '}
            {scanData.summary.cached ? 'Cached' : `Fetched (${scanData.summary.restRequestsMade ?? 0} req)`}
            {scanData.summary.updatedAt ? ` · ${new Date(scanData.summary.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
            {scanData.summary.warning ? ` · ${scanData.summary.warning}` : ''}
          </span>
          <button
            type="button"
            onClick={() => fetchScan({ forceRefresh: true })}
            disabled={loading}
            className="underline whitespace-nowrap cursor-pointer disabled:opacity-60"
          >
            Refresh candles
          </button>
        </div>
      )}
      {/* Compact summary metrics strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-surface border border-border rounded-xl lg:divide-x divide-border/60 overflow-hidden">
        {[
          { label: 'Universe', value: summary ? summary.totalScanned : '—', meta: `${timeframe.toUpperCase()} · MA(${maPeriod})` },
          { label: 'Exhaustion Ready', value: summary ? summary.exhaustionReadyCount : '—', meta: 'Dev + Vol + Wick', tone: 'text-green' },
          { label: 'Oversold · Wait', value: summary ? summary.oversoldWaitCount : '—', meta: 'Avoid falling knife', tone: 'text-amber' },
          { label: 'Sector Laggards', value: summary ? summary.sectorLaggardCount : '—', meta: `${summary?.activeSurgeSectors ?? 0} surging sector${summary?.activeSurgeSectors === 1 ? '' : 's'}`, tone: 'text-accent-light' },
        ].map((kpi, idx) => (
          <div
            key={kpi.label}
            className={cn(
              'px-3 py-2 flex items-center justify-between gap-2 min-w-0',
              idx >= 2 ? 'border-t lg:border-t-0 border-border/60' : '',
              idx % 2 === 1 ? 'border-l lg:border-l-0 border-border/60' : '',
            )}
          >
            <div className="min-w-0">
              <div className="text-[11px] text-dim truncate">{kpi.label}</div>
              <div className="text-[10.5px] text-dim/75 truncate hidden sm:block">{kpi.meta}</div>
            </div>
            <div className={cn('text-lg sm:text-xl font-bold font-mono tabular-nums shrink-0', kpi.tone || 'text-text')}>
              {kpi.value}
            </div>
          </div>
        ))}
      </div>

      {/* Compact segmented tab switcher */}
      <div className="grid grid-cols-2 sm:flex sm:items-center gap-0.5 p-0.5 bg-surface border border-border rounded-lg w-full sm:w-fit">
        {TABS.map((t) => {
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={cn(
                'inline-flex items-center justify-center sm:justify-start gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                active ? 'bg-accent text-on-accent' : 'text-dim hover:text-text hover:bg-surface-elevated',
              )}
            >
              <t.icon size={13} className="shrink-0" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {error && (
        <div className="bg-surface border border-red/40 text-red text-xs rounded-lg px-3 py-2 flex items-center justify-between gap-3 flex-wrap">
          <span>{error}</span>
          <div className="flex items-center gap-3 shrink-0">
            {sourceMode === 'live' && (
              <button
                type="button"
                onClick={() => setSourceMode('demo')}
                className="underline whitespace-nowrap cursor-pointer text-dim hover:text-text"
              >
                Use Demo
              </button>
            )}
            <button type="button" onClick={() => fetchScan({ forceRefresh: sourceMode === 'live' })} className="underline whitespace-nowrap cursor-pointer">
              Retry
            </button>
          </div>
        </div>
      )}

      {/* TAB 1: 4-STEP SCREENER & EXECUTION DESK */}
      {activeTab === 'screener' && (
        <div className="space-y-3">
          {/* Compact collapsible parameter toolbar */}
          <section className="bg-surface border border-border rounded-xl overflow-hidden">
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              aria-expanded={filtersOpen}
              className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-surface-elevated/40 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0 text-xs">
                <SlidersHorizontal size={13} className="text-dim shrink-0" />
                <span className="font-semibold text-text shrink-0">Filters</span>
                <span className="text-[11px] font-mono text-dim truncate">
                  MA({maPeriod}) · {marketRegime.toUpperCase()} · {timeframe.toUpperCase()} · -{baseThresholdPct}% · {minRvol.toFixed(1)}x · W{minLowerWickPct}%
                </span>
              </div>
              <ChevronDown
                size={14}
                className={cn('text-dim shrink-0 transition-transform duration-200', filtersOpen ? 'rotate-180' : 'rotate-0')}
              />
            </button>
            {filtersOpen && (
              <div className="px-3 pb-3 pt-2 border-t border-border/60">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-2.5">
              {/* MA Period */}
              <div>
                <label className="block text-xs text-dim mb-1.5">MA Period</label>
                <div className="flex items-center gap-1 p-0.5 bg-background border border-border rounded-lg">
                  {[25, 20].map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setMaPeriod(p)}
                      className={cn(
                        'flex-1 py-1.5 text-xs font-mono tabular-nums font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap',
                        maPeriod === p ? 'bg-surface-elevated text-text' : 'text-dim hover:text-text',
                      )}
                    >
                      {p} {p === 25 ? 'JP' : 'US'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Market Sentiment — 2x2 grid on narrow phones so all 4 buttons fit cleanly */}
              <div className="md:col-span-2 lg:col-span-2">
                <label className="block text-xs text-dim mb-1.5">Market Sentiment Threshold</label>
                <div className="grid grid-cols-2 sm:flex sm:items-center gap-1 p-0.5 bg-background border border-border rounded-lg">
                  {REGIME_OPTIONS.map((r) => (
                    <button
                      key={r.value}
                      type="button"
                      onClick={() => setMarketRegime(r.value)}
                      className={cn(
                        'flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap',
                        marketRegime === r.value ? 'bg-surface-elevated text-text' : 'text-dim hover:text-text',
                      )}
                    >
                      {r.label} <span className="font-mono text-[11px] opacity-75">{r.sub}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Volatility Tier */}
              <div>
                <label className="block text-xs text-dim mb-1.5" htmlFor="bnf-vol-tier">Volatility Tier</label>
                <BrandedSelect
                  id="bnf-vol-tier"
                  aria-label="Volatility Tier"
                  value={volatilityTier}
                  onValueChange={setVolatilityTier}
                  options={VOL_OPTIONS}
                  className="w-full"
                  size="sm"
                />
              </div>

              {/* Timeframe */}
              <div>
                <label className="block text-xs text-dim mb-1.5">Timeframe</label>
                <div className="flex items-center gap-1 p-0.5 bg-background border border-border rounded-lg">
                  {['1d', '4h', '1h'].map((tf) => (
                    <button
                      key={tf}
                      type="button"
                      onClick={() => setTimeframe(tf)}
                      className={cn(
                        'flex-1 py-1.5 text-xs font-mono font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap uppercase',
                        timeframe === tf ? 'bg-surface-elevated text-text' : 'text-dim hover:text-text',
                      )}
                    >
                      {tf}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-4 pt-4 border-t border-border/60">
              <div className="flex flex-col justify-between gap-1.5 min-w-0">
                <label className="flex items-baseline justify-between gap-2 text-xs text-dim whitespace-nowrap" htmlFor="bnf-base-dev">
                  <span className="truncate">Base Deviation</span>
                  <span className="font-mono tabular-nums text-text shrink-0">-{baseThresholdPct}%</span>
                </label>
                <input id="bnf-base-dev" type="range" min="10" max="40" step="1" value={baseThresholdPct} onChange={(e) => setBaseThresholdPct(Number(e.target.value))} className="w-full" />
              </div>
              <div className="flex flex-col justify-between gap-1.5 min-w-0">
                <label className="flex items-baseline justify-between gap-2 text-xs text-dim whitespace-nowrap" htmlFor="bnf-min-rvol">
                  <span className="truncate">Volume Spike</span>
                  <span className="font-mono tabular-nums text-text shrink-0">{minRvol.toFixed(1)}x</span>
                </label>
                <input id="bnf-min-rvol" type="range" min="1" max="3.5" step="0.1" value={minRvol} onChange={(e) => setMinRvol(Number(e.target.value))} className="w-full" />
              </div>
              <div className="flex flex-col justify-between gap-1.5 min-w-0">
                <label className="flex items-baseline justify-between gap-2 text-xs text-dim whitespace-nowrap" htmlFor="bnf-min-wick">
                  <span className="truncate">Lower Wick</span>
                  <span className="font-mono tabular-nums text-text shrink-0">{minLowerWickPct}%</span>
                </label>
                <input id="bnf-min-wick" type="range" min="15" max="70" step="5" value={minLowerWickPct} onChange={(e) => setMinLowerWickPct(Number(e.target.value))} className="w-full" />
              </div>
              <div className="flex flex-col justify-between gap-1.5 min-w-0">
                <label className="flex items-baseline justify-between gap-2 text-xs text-dim whitespace-nowrap" htmlFor="bnf-sl-buf">
                  <span className="truncate">SL Buffer</span>
                  <span className="font-mono tabular-nums text-text shrink-0">{slBufferPct.toFixed(1)}%</span>
                </label>
                <input id="bnf-sl-buf" type="range" min="0" max="3" step="0.1" value={slBufferPct} onChange={(e) => setSlBufferPct(Number(e.target.value))} className="w-full" />
              </div>
            </div>
              </div>
            )}
          </section>

          {/* Main Grid: Screener Table */}
          <section className="bg-surface border border-border rounded-xl overflow-hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2 border-b border-border">
              <div className="text-sm font-semibold text-text">
                Step 1 & 2 · Oversold Deviation Screener
              </div>
              <div className="grid grid-cols-2 sm:flex sm:items-center gap-1 p-0.5 bg-background border border-border rounded-lg">
                {[
                  { id: 'all', label: 'All' },
                  { id: 'EXHAUSTION_READY', label: 'Exhaustion Ready' },
                  { id: 'OVERSOLD_WAIT', label: 'Oversold · Wait' },
                  { id: 'APPROACHING', label: 'Approaching' },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setStageFilter(f.id)}
                    className={cn(
                      'px-2.5 py-1.5 sm:py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer text-center',
                      stageFilter === f.id ? 'bg-surface-elevated text-text' : 'text-dim hover:text-text',
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-border text-dim text-left">
                    <th className="py-2.5 px-4 font-medium whitespace-nowrap">Symbol</th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">Sector</th>
                    <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Close</th>
                    <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">MA({maPeriod})</th>
                    <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Deviation</th>
                    <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Req Thr</th>
                    <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Lower Wick</th>
                    <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">RVOL</th>
                    <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">R:R to MA</th>
                    <th className="py-2.5 px-4 font-medium whitespace-nowrap">Stage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {filteredCandidates.map((row) => {
                      const selected = selectedAsset?.symbol === row.symbol;
                      const st = STAGE_LABEL_MAP[row.stage] || STAGE_LABEL_MAP.EXTENDED;
                      return (
                        <tr
                          key={row.symbol}
                          onClick={() => setSelectedSymbol(row.symbol)}
                          className={cn(
                            'cursor-pointer transition-colors',
                            selected ? 'bg-accent/10' : 'hover:bg-surface-elevated/60',
                          )}
                        >
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <div className="font-mono font-semibold text-text">{row.symbol}</div>
                            <div className="text-[11px] text-dim">{row.market}</div>
                          </td>
                          <td className="py-2.5 px-3 text-dim whitespace-nowrap">{row.sector}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-text whitespace-nowrap">
                            {formatAssetPrice(row.price)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-dim whitespace-nowrap">
                            {formatAssetPrice(row.sma)}
                          </td>
                          <td className={cn(
                            'py-2.5 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap',
                            row.oversoldPassed ? 'text-red' : row.deviationPct < 0 ? 'text-amber' : 'text-green',
                          )}>
                            {row.deviationPct > 0 ? '+' : ''}{row.deviationPct.toFixed(1)}%
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-dim whitespace-nowrap">
                            {row.effectiveThresholdPct.toFixed(0)}%
                          </td>
                          <td className={cn(
                            'py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap',
                            row.wickRejectionPassed ? 'text-green font-semibold' : 'text-dim',
                          )}>
                            {row.lowerWickPct.toFixed(0)}%
                          </td>
                          <td className={cn(
                            'py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap',
                            row.volumeSpikePassed ? 'text-green font-semibold' : 'text-dim',
                          )}>
                            {row.rvol.toFixed(2)}x
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-text whitespace-nowrap">
                            {row.rewardToRisk > 0 ? `${row.rewardToRisk.toFixed(2)}R` : '—'}
                          </td>
                          <td className={cn('py-2.5 px-4 whitespace-nowrap', st.cls)}>
                            {st.text}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
            {loading && filteredCandidates.length === 0 ? (
              <div className="py-10 px-4 text-center text-xs text-dim">
                Scanning universe for MA({maPeriod}) deviation setups...
              </div>
            ) : filteredCandidates.length === 0 ? (
              <div className="py-10 px-4 text-center text-xs text-dim">
                No symbols match the selected stage filter. Lower the threshold or switch to All.
              </div>
            ) : null}
          </section>

          {/* Selected Asset: Steps 2, 3, 4 Execution Desk */}
          {selectedAsset && (
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
              {/* Left 7 cols: Chart & Selling Exhaustion Checklist */}
              <div className="lg:col-span-7 bg-surface border border-border rounded-xl p-5 flex flex-col gap-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-border/60">
                  <div>
                    <h2 className="text-base font-bold text-text">
                      {selectedAsset.symbol} <span className="font-normal text-dim">· {selectedAsset.name}</span>
                    </h2>
                    <div className="text-xs text-dim mt-0.5">
                      {selectedAsset.sector} · {selectedAsset.volatilityTier.replace('_', ' ')} tier · {selectedAsset.deviationPct.toFixed(2)}% from MA({maPeriod})
                    </div>
                  </div>
                  <div className={cn('text-xs', STAGE_LABEL_MAP[selectedAsset.stage]?.cls)}>
                    {selectedAsset.stageLabel}
                  </div>
                </div>

                <DeviationChart
                  candles={selectedAsset.recentCandles}
                  maPeriod={maPeriod}
                  sma={selectedAsset.sma}
                  slPrice={selectedAsset.slPrice}
                  targetPrice={selectedAsset.targetPrice}
                />

                <div className="pt-4 border-t border-border/60 grid grid-cols-1 sm:grid-cols-2 gap-5 items-center">
                  <SignalCandleAnatomy asset={selectedAsset} />
                  <div className="space-y-2.5 text-xs">
                    <div className="font-semibold text-text mb-1">Step 2 · Execution Checklist</div>
                    {[
                      {
                        ok: selectedAsset.oversoldPassed,
                        title: 'Oversold Deviation Gate',
                        detail: `${selectedAsset.deviationPct.toFixed(1)}% vs ${selectedAsset.effectiveThresholdPct.toFixed(0)}% threshold`,
                      },
                      {
                        ok: selectedAsset.volumeSpikePassed,
                        title: 'Volume Spike Absorption',
                        detail: `${selectedAsset.rvol.toFixed(2)}x vs ${selectedAsset.minRvol.toFixed(1)}x avg volume`,
                      },
                      {
                        ok: selectedAsset.wickRejectionPassed || selectedAsset.steadyAbsorptionPassed,
                        title: 'Wick Rejection / Steady Hold',
                        detail: selectedAsset.wickRejectionPassed
                          ? `Long lower wick (${selectedAsset.lowerWickPct}%)`
                          : selectedAsset.steadyAbsorptionPassed
                            ? `Steady body hold (${selectedAsset.bodyPct}%)`
                            : `Wick ${selectedAsset.lowerWickPct}% · awaiting absorption`,
                      },
                      {
                        ok: selectedAsset.eodConfirmed,
                        title: 'End-of-Day Confirmation',
                        detail: 'Evaluated on completed signal candle close',
                      },
                    ].map((item) => (
                      <div key={item.title} className="flex items-start gap-2">
                        {item.ok ? (
                          <CheckCircle2 size={14} className="text-green shrink-0 mt-0.5" />
                        ) : (
                          <Clock size={14} className="text-dim shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0">
                          <div className={cn('font-medium', item.ok ? 'text-text' : 'text-dim')}>{item.title}</div>
                          <div className="text-[11px] text-dim font-mono tabular-nums">{item.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Right 5 cols: Step 3 Backward Position Sizer & Step 4 Exit Plan */}
              <div className="lg:col-span-5 bg-surface border border-border rounded-xl p-5 flex flex-col justify-between gap-5">
                <div className="space-y-4">
                  <div className="pb-3 border-b border-border/60">
                    <h2 className="text-base font-bold text-text">Step 3 · Backward Position Sizer</h2>
                    <p className="text-xs text-dim mt-0.5">
                      Stop-loss sits below the signal candle wick tip. Size is derived backward from max dollar risk.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-dim mb-1" htmlFor="bnf-cap-input">Account Capital ($)</label>
                      <input
                        id="bnf-cap-input"
                        type="number"
                        min="100"
                        step="1000"
                        value={accountCapital}
                        onChange={(e) => setAccountCapital(Number(e.target.value))}
                        className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-background border border-border rounded-lg text-text focus:outline-none focus:border-accent"
                      />
                      {balance > 0 && (
                        <button
                          type="button"
                          onClick={() => setAccountCapital(Math.round(balance))}
                          className="text-[11px] text-accent-light hover:underline mt-1 cursor-pointer"
                        >
                          Use engine balance ({formatCompactUsd(balance)})
                        </button>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs text-dim mb-1" htmlFor="bnf-risk-input">Risk per Trade (%)</label>
                      <input
                        id="bnf-risk-input"
                        type="number"
                        min="0.25"
                        max="10"
                        step="0.25"
                        value={riskPct}
                        onChange={(e) => setRiskPct(Number(e.target.value))}
                        className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-background border border-border rounded-lg text-text focus:outline-none focus:border-accent"
                      />
                      <div className="flex items-center gap-1.5 mt-1">
                        {[1, 2, 3, 5].map((pct) => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => setRiskPct(pct)}
                            className={cn(
                              'text-[11px] font-mono tabular-nums hover:text-text cursor-pointer',
                              riskPct === pct ? 'text-accent-light font-semibold' : 'text-dim',
                            )}
                          >
                            {pct}%
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {positionPlan && positionPlan.valid && (
                    <div className="divide-y divide-border/60 text-xs font-mono tabular-nums pt-2">
                      <div className="flex justify-between py-2">
                        <span className="font-sans text-dim">Entry Price (Signal Close)</span>
                        <span className="text-text font-semibold">{formatAssetPrice(selectedAsset.price)}</span>
                      </div>
                      <div className="flex justify-between py-2">
                        <span className="font-sans text-dim">Strict Wick Stop-Loss (-{slBufferPct}%)</span>
                        <span className="text-red font-semibold">
                          {formatAssetPrice(selectedAsset.slPrice)} (-{positionPlan.stopDistancePct.toFixed(2)}%)
                        </span>
                      </div>
                      <div className="flex justify-between py-2">
                        <span className="font-sans text-dim">Max Acceptable Loss</span>
                        <span className="text-red font-semibold">
                          ${positionPlan.maxRiskDollars.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                        </span>
                      </div>
                      <div className="flex justify-between py-2.5">
                        <span className="font-sans text-text font-semibold">Position Size (Backward)</span>
                        <span className="text-text font-bold text-sm">
                          ${positionPlan.positionNotional.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                        </span>
                      </div>
                      <div className="flex justify-between py-2">
                        <span className="font-sans text-dim">Units / Shares</span>
                        <span className="text-text">
                          {positionPlan.quantity.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                        </span>
                      </div>
                      <div className="flex justify-between py-2">
                        <span className="font-sans text-dim">Account Exposure</span>
                        <span className="text-dim">{positionPlan.exposurePct.toFixed(1)}% of capital</span>
                      </div>
                    </div>
                  )}

                  {/* Step 4 Primary Target */}
                  <div className="pt-3 border-t border-border/60 space-y-2">
                    <div className="text-sm font-bold text-text">Step 4 · Take Profits Near MA({maPeriod})</div>
                    <div className="flex justify-between text-xs font-mono tabular-nums">
                      <span className="font-sans text-dim">MA Target (0% Deviation)</span>
                      <span className="text-green font-semibold">
                        {formatAssetPrice(selectedAsset.targetPrice)} (+{selectedAsset.targetUpsidePct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="flex justify-between text-xs font-mono tabular-nums">
                      <span className="font-sans text-dim">Projected Profit at MA</span>
                      <span className="text-green font-semibold">
                        +${Math.round(positionPlan?.projectedProfitDollars || 0).toLocaleString()} ({(positionPlan?.rewardToRisk || 0).toFixed(2)}R)
                      </span>
                    </div>
                    <p className="text-[11px] text-dim leading-relaxed pt-1">
                      {selectedAsset.exitAssessment?.reason || 'Exit near the moving average once the mean-reversion premise has played out. Detach from further upside.'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={handleOpenPaperPosition}
                    disabled={submittingOrder || !positionPlan?.valid || !canSubmitPaperOrder}
                    className="flex-1 py-2.5 px-4 text-xs font-semibold text-on-accent bg-accent rounded-lg hover:bg-accent-light transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    {submittingOrder ? 'Placing Paper Order...' : 'Open Paper Position'}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyLevels}
                    disabled={loading || !positionPlan?.valid}
                    className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3.5 text-xs font-medium text-text bg-background border border-border rounded-lg hover:bg-surface-elevated transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedLevels ? <Check size={14} className="text-green" /> : <Copy size={14} />}
                    <span>{copiedLevels ? 'Copied' : 'Copy Plan'}</span>
                  </button>
                </div>
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 2: BONUS STRATEGY — SECTOR LAGGARDS */}
      {activeTab === 'laggards' && (
        <div className="space-y-5">
          <div className="bg-surface border border-border rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-bold text-text">Bonus Strategy · Sector Laggards (Sympathy Moves)</h2>
              <p className="text-xs text-dim mt-0.5">
                When a sector leader surges sharply, avoid chasing it. Focus on correlated peers in the exact same sector that have not caught up yet.
              </p>
            </div>
            <div className="w-full sm:w-56 shrink-0">
              <label className="flex justify-between text-xs text-dim mb-1" htmlFor="bnf-leader-surge">
                <span>Leader Surge Gate</span>
                <span className="font-mono tabular-nums text-text">+{leaderSurgePct.toFixed(1)}%</span>
              </label>
              <input
                id="bnf-leader-surge"
                type="range"
                min="1"
                max="10"
                step="0.5"
                value={leaderSurgePct}
                onChange={(e) => setLeaderSurgePct(Number(e.target.value))}
                className="w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {(scanData.sectorGroups || []).map((group) => (
              <section key={group.sector} className="bg-surface border border-border rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-border flex items-baseline justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-text">{group.sector}</h3>
                    <div className="text-[11px] text-dim mt-0.5 font-mono tabular-nums">
                      Leader: {group.leader.symbol} ({group.leader.changePct >= 0 ? '+' : ''}{group.leader.changePct.toFixed(1)}%) · Spread {group.spreadPct.toFixed(1)}%
                    </div>
                  </div>
                  <span className={cn('text-xs whitespace-nowrap', group.leaderSurgeActive ? 'text-green font-semibold' : 'text-dim')}>
                    {group.leaderSurgeActive ? `${group.laggards.length} laggard${group.laggards.length === 1 ? '' : 's'}` : 'Quiet'}
                  </span>
                </div>

                <div className="divide-y divide-border/60">
                  {group.peers.map((peer) => {
                    const isLeader = peer.symbol === group.leader.symbol;
                    return (
                      <div
                        key={peer.symbol}
                        onClick={() => {
                          setSelectedSymbol(peer.symbol);
                          setActiveTab('screener');
                        }}
                        className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-surface-elevated/60 cursor-pointer transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold text-text">{peer.symbol}</span>
                            <span className="text-[11px] text-dim">
                              {isLeader ? 'Sector Leader' : peer.isLaggard ? 'Sympathy Laggard' : 'Peer'}
                            </span>
                          </div>
                          <div className="text-[11px] text-dim font-mono tabular-nums">
                            {formatAssetPrice(peer.price)} · MA dev {Number(peer.deviationPct || 0).toFixed(1)}%
                          </div>
                        </div>

                        <div className="text-right font-mono tabular-nums shrink-0">
                          <div className={cn('font-semibold flex items-center justify-end gap-0.5', peer.changePct > 0 ? 'text-green' : peer.changePct < 0 ? 'text-red' : 'text-dim')}>
                            {peer.changePct > 0 ? <ArrowUpRight size={13} /> : peer.changePct < 0 ? <ArrowDownRight size={13} /> : <Minus size={13} />}
                            <span>{peer.changePct >= 0 ? '+' : ''}{peer.changePct.toFixed(1)}%</span>
                          </div>
                          <div className="text-[11px] text-dim">
                            {isLeader ? 'Reference' : `Gap ${peer.gapToLeaderPct.toFixed(1)}%`}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: ASYMMETRIC PAYOFF & COMPOUNDING LAB */}
      {activeTab === 'payoff' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            <section className="lg:col-span-4 bg-surface border border-border rounded-xl p-5 space-y-4">
              <div>
                <h2 className="text-base font-bold text-text">Asymmetric Payoff Inputs</h2>
                <p className="text-xs text-dim mt-0.5">
                  Even at a 50% win rate, capping losers strictly while winners outsize them compounds steadily over hundreds of trades.
                </p>
              </div>

              <div className="space-y-3.5 text-xs">
                <div>
                  <label className="flex justify-between text-dim mb-1" htmlFor="payoff-cap">
                    <span>Starting Capital</span>
                    <span className="font-mono tabular-nums text-text">${payoffCapital.toLocaleString()}</span>
                  </label>
                  <input id="payoff-cap" type="number" step="5000" min="1000" value={payoffCapital} onChange={(e) => setPayoffCapital(Number(e.target.value))} className="w-full h-9 px-3 font-mono tabular-nums bg-background border border-border rounded-lg text-text" />
                </div>
                <div>
                  <label className="flex justify-between text-dim mb-1" htmlFor="payoff-wr">
                    <span>Win Rate</span>
                    <span className="font-mono tabular-nums text-text">{payoffWinRate}%</span>
                  </label>
                  <input id="payoff-wr" type="range" min="25" max="75" step="1" value={payoffWinRate} onChange={(e) => setPayoffWinRate(Number(e.target.value))} className="w-full" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-dim mb-1" htmlFor="payoff-loss">Avg Loss ($)</label>
                    <input id="payoff-loss" type="number" step="100" min="50" value={payoffAvgLoss} onChange={(e) => setPayoffAvgLoss(Number(e.target.value))} className="w-full h-9 px-3 font-mono tabular-nums bg-background border border-border rounded-lg text-text" />
                  </div>
                  <div>
                    <label className="block text-dim mb-1" htmlFor="payoff-win">Avg Win ($)</label>
                    <input id="payoff-win" type="number" step="100" min="50" value={payoffAvgWin} onChange={(e) => setPayoffAvgWin(Number(e.target.value))} className="w-full h-9 px-3 font-mono tabular-nums bg-background border border-border rounded-lg text-text" />
                  </div>
                </div>
                <div>
                  <label className="flex justify-between text-dim mb-1" htmlFor="payoff-trades">
                    <span>Trade Horizon</span>
                    <span className="font-mono tabular-nums text-text">{payoffTrades} trades</span>
                  </label>
                  <input id="payoff-trades" type="range" min="20" max="300" step="10" value={payoffTrades} onChange={(e) => setPayoffTrades(Number(e.target.value))} className="w-full" />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPayoffCapital(100000);
                    setPayoffWinRate(50);
                    setPayoffAvgLoss(1000);
                    setPayoffAvgWin(1600);
                    setPayoffTrades(100);
                  }}
                  className="text-xs text-accent-light hover:underline cursor-pointer"
                >
                  Reset to BNF baseline ($1,000 loss / $1,600 win · 50%)
                </button>
              </div>
            </section>

            <section className="lg:col-span-8 bg-surface border border-border rounded-xl p-5 flex flex-col justify-between gap-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-4 border-b border-border/60 font-mono tabular-nums">
                <div>
                  <div className="font-sans text-xs text-dim">Expectancy / Trade</div>
                  <div className={cn('text-xl font-bold mt-0.5', payoffProjection.expectancyUsd >= 0 ? 'text-green' : 'text-red')}>
                    {payoffProjection.expectancyUsd >= 0 ? '+' : ''}${Math.round(payoffProjection.expectancyUsd).toLocaleString()}
                  </div>
                  <div className="text-[11px] text-dim">{payoffProjection.expectancyR >= 0 ? '+' : ''}{payoffProjection.expectancyR.toFixed(2)}R</div>
                </div>
                <div>
                  <div className="font-sans text-xs text-dim">Payoff Ratio</div>
                  <div className="text-xl font-bold text-text mt-0.5">{payoffProjection.payoffRatio.toFixed(2)}x</div>
                  <div className="text-[11px] text-dim">PF {payoffProjection.profitFactor.toFixed(2)}</div>
                </div>
                <div>
                  <div className="font-sans text-xs text-dim">Break-Even WR</div>
                  <div className="text-xl font-bold text-text mt-0.5">{payoffProjection.breakEvenWinRatePct.toFixed(1)}%</div>
                  <div className="text-[11px] text-dim">Edge {(payoffProjection.winRatePct - payoffProjection.breakEvenWinRatePct).toFixed(1)}%</div>
                </div>
                <div>
                  <div className="font-sans text-xs text-dim">Ending Capital</div>
                  <div className={cn('text-xl font-bold mt-0.5', payoffProjection.returnPct >= 0 ? 'text-green' : 'text-red')}>
                    {formatCompactUsd(payoffProjection.endingCapitalUsd)}
                  </div>
                  <div className="text-[11px] text-dim">{payoffProjection.returnPct >= 0 ? '+' : ''}{payoffProjection.returnPct.toFixed(1)}%</div>
                </div>
              </div>

              <PayoffEquityChart curve={payoffProjection.curve} samplePath={payoffProjection.samplePath} />

              <div className="flex items-center gap-5 text-[11px] text-dim">
                <span className="inline-flex items-center gap-1.5"><span className="w-3 h-0.5 bg-accent inline-block" /> Expected Value Line</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-3 h-0.5 bg-dim/60 inline-block" /> Sample Trade Sequence</span>
              </div>
            </section>
          </div>

          {/* Win-rate vs Reward-to-Risk Expectancy Matrix */}
          <section className="bg-surface border border-border rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-border text-sm font-semibold text-text">
              Expectancy Sensitivity Matrix ($ per trade on ${payoffAvgLoss.toLocaleString()} risk unit)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono tabular-nums border-collapse">
                <thead>
                  <tr className="border-b border-border text-dim">
                    <th className="py-2.5 px-4 text-left font-sans font-medium">Win Rate</th>
                    {[1.2, 1.4, 1.6, 2.0, 2.5].map((rr) => (
                      <th key={rr} className="py-2.5 px-4 text-right font-medium">{rr.toFixed(1)}R (${Math.round(payoffAvgLoss * rr).toLocaleString()})</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {[40, 45, 50, 55, 60].map((wr) => (
                    <tr key={wr} className={wr === 50 ? 'bg-accent/5' : ''}>
                      <td className="py-2.5 px-4 font-semibold text-text">{wr}%</td>
                      {[1.2, 1.4, 1.6, 2.0, 2.5].map((rr) => {
                        const ev = (wr / 100) * (payoffAvgLoss * rr) - (1 - wr / 100) * payoffAvgLoss;
                        const highlight = wr === 50 && rr === 1.6;
                        return (
                          <td
                            key={rr}
                            className={cn(
                              'py-2.5 px-4 text-right',
                              ev > 0 ? 'text-green' : ev < 0 ? 'text-red' : 'text-dim',
                              highlight && 'font-bold underline decoration-accent underline-offset-4',
                            )}
                          >
                            {ev >= 0 ? '+' : ''}${Math.round(ev).toLocaleString()}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: TRADINGVIEW PINE SCREENER AUTOMATION */}
      {activeTab === 'pine' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <section className="lg:col-span-4 bg-surface border border-border rounded-xl p-5 space-y-4">
            <h2 className="text-base font-bold text-text">Automating the Daily Screen</h2>
            <p className="text-xs text-dim leading-relaxed">
              Replicate BNF’s manual 600-stock daily scan inside TradingView Pine Screener using your active parameters.
            </p>
            <ol className="space-y-3.5 text-xs text-dim list-decimal list-inside">
              <li className="leading-relaxed">
                <span className="text-text font-medium">Add the indicator to a 1D chart:</span> paste the script into Pine Editor, set MA period to <span className="font-mono text-text">{maPeriod}</span> and deviation threshold to <span className="font-mono text-text">-{baseThresholdPct}%</span>, then star it to save to Favorites.
              </li>
              <li className="leading-relaxed">
                <span className="text-text font-medium">Open Pine Screener:</span> navigate to Products → Screeners → Pine, pick your stock universe (e.g., S&amp;P 500 or Nikkei 225), and load your favorited MA deviation indicator on the <span className="font-mono text-text">1D</span> timeframe.
              </li>
              <li className="leading-relaxed">
                <span className="text-text font-medium">Filter &amp; scan:</span> select the <span className="font-mono text-text">MA Negative Divergence Alert</span> (or <span className="font-mono text-text">BNF Exhaustion Buy Signal</span>) and run the scan near market close to avoid intrabar wick reversals.
              </li>
            </ol>

            <div className="pt-3 border-t border-border/60">
              <button
                type="button"
                onClick={() => navigateTo('#/')}
                className="inline-flex items-center gap-1.5 text-xs text-accent-light hover:underline cursor-pointer"
              >
                <TrendingUp size={13} />
                <span>Back to Momentum Cockpit</span>
              </button>
            </div>
          </section>

          <section className="lg:col-span-8 bg-surface border border-border rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3">
              <div className="text-xs font-semibold text-text font-mono">
                bnf_ma_deviation_{maPeriod}d.pine
              </div>
              <button
                type="button"
                onClick={handleCopyPine}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-text bg-background border border-border rounded-lg hover:bg-surface-elevated transition-colors cursor-pointer whitespace-nowrap"
              >
                {copiedPine ? <Check size={13} className="text-green" /> : <Copy size={13} />}
                <span>{copiedPine ? 'Copied' : 'Copy Pine Script'}</span>
              </button>
            </div>
            <pre className="p-4 text-[11.5px] leading-relaxed font-mono text-text/90 bg-background/60 overflow-x-auto max-h-[520px]">
              {pineScript}
            </pre>
          </section>
        </div>
      )}
    </div>
  );
};

export default BnfStrategyView;
