/**
 * Client-side pure math helpers for the BNF Mean-Reversion Desk:
 * backward position sizing, asymmetric payoff expectancy curves,
 * and dynamic TradingView Pine Script v5 MA Deviation generator.
 */

export function computeBnfClientPositionSize({
  accountCapital,
  riskPct,
  entryPrice,
  stopLossPrice,
  targetPrice,
}) {
  const cap = Math.max(0, Number(accountCapital) || 0);
  const rPct = Math.max(0.05, Math.min(25, Number(riskPct) || 1));
  const entry = Math.max(0, Number(entryPrice) || 0);
  const sl = Math.max(0, Number(stopLossPrice) || 0);
  const maxRiskDollars = cap * (rPct / 100);

  if (cap <= 0 || entry <= 0 || sl <= 0 || entry === sl) {
    return {
      valid: false,
      accountCapital: cap,
      riskPct: rPct,
      maxRiskDollars,
      entryPrice: entry,
      stopLossPrice: sl,
      stopDistancePct: 0,
      positionNotional: 0,
      quantity: 0,
      exposurePct: 0,
      projectedProfitDollars: 0,
      rewardToRisk: 0,
    };
  }

  const stopDistRatio = Math.abs(entry - sl) / entry;
  const stopDistancePct = stopDistRatio * 100;
  const positionNotional = maxRiskDollars / stopDistRatio;
  const quantity = positionNotional / entry;
  const exposurePct = cap > 0 ? (positionNotional / cap) * 100 : 0;

  let projectedProfitDollars = 0;
  let rewardToRisk = 0;
  if (targetPrice && Number.isFinite(Number(targetPrice)) && Number(targetPrice) > 0) {
    const tp = Number(targetPrice);
    const rewardRatio = Math.max(0, (tp - entry) / entry);
    projectedProfitDollars = positionNotional * rewardRatio;
    rewardToRisk = stopDistRatio > 0 ? rewardRatio / stopDistRatio : 0;
  }

  return {
    valid: true,
    accountCapital: cap,
    riskPct: rPct,
    maxRiskDollars,
    entryPrice: entry,
    stopLossPrice: sl,
    stopDistancePct,
    positionNotional,
    quantity,
    exposurePct,
    projectedProfitDollars,
    rewardToRisk,
  };
}

export function computeBnfPayoffProjection({
  startingCapital = 100000,
  winRatePct = 50,
  avgLossUsd = 1000,
  avgWinUsd = 1600,
  numTrades = 100,
}) {
  const cap = Math.max(100, Number(startingCapital) || 100000);
  const p = Math.max(0.01, Math.min(0.99, (Number(winRatePct) || 50) / 100));
  const loss = Math.max(1, Math.abs(Number(avgLossUsd) || 1000));
  const win = Math.max(1, Math.abs(Number(avgWinUsd) || 1600));
  const trades = Math.max(5, Math.min(500, Math.round(Number(numTrades) || 100)));

  const payoffRatio = win / loss;
  const expectancyUsd = p * win - (1 - p) * loss;
  const expectancyR = expectancyUsd / loss;
  const profitFactor = (p * win) / ((1 - p) * loss);
  const breakEvenWinRatePct = (1 / (1 + payoffRatio)) * 100;

  const curve = [];
  let equity = cap;
  for (let i = 0; i <= trades; i++) {
    if (i > 0) equity += expectancyUsd;
    if (i === 0 || i === trades || i % Math.max(1, Math.floor(trades / 25)) === 0) {
      curve.push({ trade: i, equity: Number(equity.toFixed(2)) });
    }
  }

  // Realistic deterministic sample path demonstrating winning/losing streaks
  let sampleEq = cap;
  const samplePath = [{ trade: 0, equity: cap }];
  const stride = Math.max(1, Math.floor(trades / 50));
  let acc = 0;
  for (let i = 1; i <= trades; i++) {
    // Quasi-uniform sequence matching target win rate p
    acc += p;
    const isWin = acc >= 1;
    if (isWin) acc -= 1;
    // Slight deterministic clustering to illustrate falling-knife loss strings
    const pseudo = ((i * 2654435761) >>> 0) / 4294967296;
    const streakWin = pseudo < p;
    sampleEq += streakWin ? win : -loss;
    if (i === trades || i % stride === 0) {
      samplePath.push({ trade: i, equity: Number(sampleEq.toFixed(2)) });
    }
  }

  const totalProfitUsd = expectancyUsd * trades;
  const endingCapitalUsd = cap + totalProfitUsd;
  const returnPct = (totalProfitUsd / cap) * 100;

  return {
    winRatePct: p * 100,
    avgLossUsd: loss,
    avgWinUsd: win,
    payoffRatio,
    expectancyUsd,
    expectancyR,
    profitFactor,
    breakEvenWinRatePct,
    totalProfitUsd,
    endingCapitalUsd,
    returnPct,
    curve,
    samplePath,
  };
}

export function generateBnfPineScript({
  maPeriod = 25,
  thresholdPct = 20,
  minRvol = 1.5,
  minWickPct = 35,
  slBufferPct = 0.5,
} = {}) {
  const ma = Math.round(Number(maPeriod) || 25);
  const thr = Math.abs(Number(thresholdPct) || 20);
  const rvol = Number(minRvol) || 1.5;
  const wick = Number(minWickPct) || 35;
  const buf = Number(slBufferPct ?? 0.5);

  return `//@version=5
indicator("BNF MA Deviation & Exhaustion (${ma}-day)", overlay=false, precision=2)

// Inputs — syncs with Pine Screener on 1D timeframe
maPeriod      = input.int(${ma}, "MA Period (25 JP / 20 US)", minval=5)
devThreshold  = input.float(-${thr}.0, "Negative Deviation Threshold (%)", step=1.0)
minRvol       = input.float(${rvol.toFixed(1)}, "Min Volume Spike (RVOL x)", step=0.1)
minLowerWick  = input.float(${wick.toFixed(0)}, "Min Lower Wick (% of Range)", step=5.0)
slBufferPct   = input.float(${buf.toFixed(1)}, "Stop-Loss Buffer Below Low (%)", step=0.1)

// Core MA Deviation Rate (%)
smaVal    = ta.sma(close, maPeriod)
devRate   = smaVal > 0 ? ((close - smaVal) / smaVal) * 100.0 : 0.0

// Selling Exhaustion Confirmation (Volume Spike + Lower Wick or Steady Hold)
avgVol    = ta.sma(volume[1], maPeriod - 1)
rvolVal   = avgVol > 0 ? volume / avgVol : 1.0
barRange  = math.max(high - low, syminfo.mintick)
lowerWick = (math.min(open, close) - low) / barRange * 100.0
bodyPct   = math.abs(close - open) / barRange * 100.0
heldSteady = bodyPct <= 35.0 and ((close - low) / barRange) >= 0.45

isOversold     = devRate <= devThreshold
isVolSpike     = rvolVal >= minRvol
isExhausted    = isOversold and isVolSpike and (lowerWick >= minLowerWick or heldSteady)
maReversionHit = devRate >= -1.0

// Stop-loss anchor below signal candle wick tip
wickStopLoss = low * (1.0 - slBufferPct / 100.0)

// Plots
plot(devRate, "Deviation Rate %", color=isExhausted ? color.lime : isOversold ? color.orange : color.new(#5b7cfa, 0), linewidth=2)
hline(0, "MA Mean (0% Target)", color=color.gray, linestyle=hline.style_dashed)
hline(devThreshold, "Oversold Threshold", color=color.red, linestyle=hline.style_dotted)

// Alert conditions for TradingView Pine Screener
alertcondition(isOversold, title="MA Negative Divergence Alert", message="{{ticker}} deviation {{plot_0}}% below MA(${ma})")
alertcondition(isExhausted, title="BNF Exhaustion Buy Signal", message="{{ticker}} exhaustion confirmed · SL below wick: " + str.tostring(wickStopLoss))
alertcondition(maReversionHit, title="BNF MA Reversion Exit", message="{{ticker}} reverted near MA(${ma}) — take profits")`;
}

export function formatAssetPrice(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num === 0) return '—';
  if (num >= 1000) return `$${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (num >= 10) return `$${num.toFixed(2)}`;
  if (num >= 1) return `$${num.toFixed(3)}`;
  return `$${num.toFixed(4)}`;
}

export function formatCompactUsd(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '$0';
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}
