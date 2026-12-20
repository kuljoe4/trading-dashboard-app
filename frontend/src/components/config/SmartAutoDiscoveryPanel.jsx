import React, { useState, useEffect, useRef } from 'react'
import { Zap, Sparkles, RefreshCw, Check, Save, Award, AlertTriangle, TrendingUp, Activity, Target, ShieldCheck, Layers, SlidersHorizontal, ChevronDown, ChevronRight, XCircle, Trash2 } from 'lucide-react'
import { cn, Btn, Tooltip } from '../ui/primitives'
import { LiveProgressTicker } from '../ui/LiveProgressTicker'
import { SmoothCollapse } from '../ui/SmoothMotion'
import { smartOptimizerAPI, formatApiErrorMessage } from '../../api/client'
import { useTradingStore } from '../../store/trading'
import { fmtUSD } from './configConstants'
import { InfoHelpButton, InfoDropdownBox } from './ConfigPrimitives'

export const SmartAutoDiscoveryPanel = React.memo(({ cfg, buildConfigToSave, onLoadRecommendation, savePreset, onOpenSaveAsNew }) => {
  const [iterations, setIterations] = useState(15);
  const [days, setDays] = useState(14);
  const [startingBalance, setStartingBalance] = useState(10000);
  const [symbolsText, setSymbolsText] = useState('BTCUSDT, ETHUSDT, SOLUSDT');
  const [isRunning, setIsRunning] = useState(false);
  const [liveProgress, setLiveProgress] = useState(null);
  const [recommendations, setRecommendations] = useState([]);
  const [error, setError] = useState(null);
  const [showHeaderInfo, setShowHeaderInfo] = useState(false);
  const [showEmptyInfo, setShowEmptyInfo] = useState(false);
  const abortControllerRef = useRef(null);
  const addAlert = useTradingStore(state => state.addAlert);

  useEffect(() => () => {
    abortControllerRef.current?.abort();
  }, []);

  useEffect(() => {
    const fetchRecs = async () => {
      try {
        const res = await smartOptimizerAPI.getRecommendations();
        if (res?.data?.recommendations) {
          setRecommendations(res.data.recommendations);
        }
      } catch (err) {
        console.warn('[SmartOptimizer] Failed to fetch top recommendations:', err);
      }
    };
    fetchRecs();
  }, []);

  const handleStopOptimization = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsRunning(false);
    setLiveProgress(null);
    if (addAlert) {
      addAlert({ level: 'info', title: 'Optimizer Cancelled', message: 'Smart strategy optimization stopped by user.' });
    }
  };

  const handleRunOptimization = async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const parsedSymbols = symbolsText.split(',').map(s => s.trim().toUpperCase()).filter(s => s.endsWith('USDT'));
    const targetSymbols = parsedSymbols.length > 0 ? parsedSymbols : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
    const totalIters = Number(iterations) || 15;

    setIsRunning(true);
    setError(null);
    setLiveProgress({
      phase: 'preparing',
      pct: 2,
      iteration: 0,
      totalIterations: totalIters,
      validCount: 0,
      bestScore: null,
      message: `Generating ${totalIters} strategy variations across ${targetSymbols.length} pairs…`,
    });

    try {
      const sanitizedBaseConfig = typeof buildConfigToSave === 'function' ? buildConfigToSave() : cfg;
      const payload = {
        iterations: totalIters,
        days: Number(days),
        startingBalance: Number(startingBalance),
        symbols: targetSymbols,
        baseConfig: sanitizedBaseConfig,
        topCount: 5,
      };

      const data = typeof smartOptimizerAPI.runStream === 'function'
        ? await smartOptimizerAPI.runStream(payload, {
            signal: controller.signal,
            onProgress: (frame) => {
              if (!controller.signal.aborted) {
                setLiveProgress(frame);
              }
            },
          })
        : (await smartOptimizerAPI.run(payload, { signal: controller.signal }))?.data;

      if (controller.signal.aborted) return;

      if (data?.topRecommendations) {
        setRecommendations(data.topRecommendations);
        if (addAlert) {
          addAlert({
            level: 'success',
            title: 'Smart Optimization Complete',
            message: `Evaluated ${data.testedCount} randomized strategy candidates in ${data.executionTimeMs}ms! Top strategy recommendations updated in memory.`,
          });
        }
      }
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError' || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
        return;
      }
      console.error('[SmartOptimizer] Run error:', err);
      const msg = formatApiErrorMessage(err, 'Smart optimization failed.');
      setError(msg);
      if (addAlert) {
        addAlert({ level: 'error', title: 'Optimizer Error', message: msg });
      }
    } finally {
      // A stopped request may settle after another run has started.
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsRunning(false);
        setLiveProgress(null);
      }
    }
  };

  const handleClear = async () => {
    try {
      await smartOptimizerAPI.clearRecommendations();
      setRecommendations([]);
      if (addAlert) {
        addAlert({ level: 'info', title: 'Recommendations Cleared', message: 'In-memory top strategy recommendations cleared.' });
      }
    } catch (err) {
      console.error('[SmartOptimizer] Clear error:', err);
    }
  };

  return (
    <div
      id="config-panel-smart"
      role="tabpanel"
      aria-labelledby="config-tab-smart"
      className="flex flex-col gap-4 lg:gap-6 animate-in fade-in duration-300"
    >
      <div className="p-4 bg-background/50 border border-border/60 rounded-2xl flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-accent/10 flex items-center justify-center text-accent shrink-0">
              <Sparkles size={16} />
            </div>
            <h3 className="text-xs font-black uppercase tracking-tight truncate">Smart Auto-Optimizer</h3>
            <InfoHelpButton
              open={showHeaderInfo}
              onToggle={() => setShowHeaderInfo(v => !v)}
              label="Smart Auto-Optimizer"
            />
          </div>
          {isRunning ? (
            <Btn
              variant="ghost"
              onClick={handleStopOptimization}
              className="px-3.5 py-2 text-xs font-bold bg-red/10 border border-red/30 text-red hover:bg-red/20 flex items-center gap-1.5 shrink-0"
            >
              <XCircle size={14} /> Stop Optimizer
            </Btn>
          ) : (
            <Btn
              variant="primary"
              onClick={handleRunOptimization}
              className="px-4 py-2 text-xs font-bold bg-accent text-white hover:bg-accent/90 shadow-[0_0_20px_rgba(91,111,255,0.2)] shrink-0"
            >
              ⚡ Run Optimizer
            </Btn>
          )}
        </div>
        {showHeaderInfo && (
          <InfoDropdownBox>
            Generates & paper-tests randomized strategy variations to find top performers.
          </InfoDropdownBox>
        )}

        <SmoothCollapse isOpen={isRunning}>
          <LiveProgressTicker
            isRunning={isRunning}
            keepMountedOnStop
            progress={liveProgress}
            accent="accent"
            icon="sparkles"
            fallbackMessage="Testing randomized strategy variations…"
            idleHints={[
              'Downloading & caching historical candles…',
              'Testing entry signals, stops & trailing rules…',
              'Scoring win rate, profit factor & drawdown…',
            ]}
          />
        </SmoothCollapse>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 pt-2 border-t border-border/40">
          <div>
            <label htmlFor="smart-iterations" className="text-[9px] text-dim font-black uppercase tracking-widest block mb-1">Randomized Variations</label>
              <select
              id="smart-iterations"
              value={iterations}
              onChange={(e) => setIterations(Number(e.target.value))}
              className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono font-bold text-text outline-none focus:border-accent cursor-pointer"
            >
              <option value={10}>10 Variations (Fast)</option>
              <option value={15}>15 Variations (Recommended)</option>
              <option value={25}>25 Variations (Thorough)</option>
              <option value={50}>50 Variations (Deep Search)</option>
            </select>
          </div>

          <div>
            <label htmlFor="smart-days" className="text-[9px] text-dim font-black uppercase tracking-widest block mb-1">Testing Period (Days)</label>
            <select
              id="smart-days"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono font-bold text-text outline-none focus:border-accent cursor-pointer"
            >
              <option value={7}>7 Days (1 Week)</option>
              <option value={14}>14 Days (2 Weeks)</option>
              <option value={30}>30 Days (1 Month)</option>
              <option value={60}>60 Days (2 Months)</option>
            </select>
          </div>

          <div>
            <label htmlFor="smart-balance" className="text-[9px] text-dim font-black uppercase tracking-widest block mb-1">Paper Capital ($)</label>
            <input
              id="smart-balance"
              type="number"
              inputMode="decimal"
              min={10}
              step={1000}
              value={startingBalance}
              onChange={(e) => setStartingBalance(Number(e.target.value))}
              className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono font-bold text-text outline-none focus:border-accent"
            />
          </div>

          <div>
            <label htmlFor="smart-symbols" className="text-[9px] text-dim font-black uppercase tracking-widest block mb-1">Target Symbols</label>
            <input
              id="smart-symbols"
              type="text"
              autoCapitalize="characters"
              autoCorrect="off"
              placeholder="BTCUSDT, ETHUSDT..."
              value={symbolsText}
              onChange={(e) => setSymbolsText(e.target.value)}
              className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono font-bold text-text outline-none focus:border-accent"
            />
          </div>
        </div>

        {error && (
          <div className="p-3 bg-red/10 border border-red/30 rounded-xl text-xs text-red font-semibold flex items-center gap-2">
            <XCircle size={14} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Leaderboard of Top In-Memory Recommendations */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <Award size={14} className="text-accent" />
            <span className="text-xs font-black uppercase tracking-widest text-text">Top Recommended Strategies (In-Memory Leaderboard)</span>
            <span className="text-[9px] text-dim font-bold font-mono">({recommendations.length})</span>
          </div>
          {recommendations.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              className="text-[9px] font-black uppercase tracking-widest text-red/70 hover:text-red transition-colors flex items-center gap-1"
            >
              <Trash2 size={11} /> Clear Leaderboard
            </button>
          )}
        </div>

        {recommendations.length === 0 ? (
          <div className="p-6 border border-dashed border-border/60 rounded-2xl text-center flex flex-col items-center gap-2">
            <Sparkles size={24} className="text-dim/30 animate-pulse" />
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-dim uppercase">No Recommendations Yet</span>
              <InfoHelpButton
                open={showEmptyInfo}
                onToggle={() => setShowEmptyInfo(v => !v)}
                label="Empty Recommendations"
              />
            </div>
            {showEmptyInfo && (
              <InfoDropdownBox className="max-w-sm">
                Click Run Optimizer above to paper-test randomized setting candidates and discover top strategy configurations.
              </InfoDropdownBox>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {recommendations.map((rec) => {
              const isTopRank = rec.rank === 1;
              return (
                <div
                  key={rec.id}
                  className={cn(
                    "p-4 rounded-2xl border transition-all flex flex-col gap-3 bg-background/60",
                    isTopRank
                      ? "border-accent/50 shadow-[0_0_20px_rgba(91,111,255,0.1)] bg-accent/[0.02]"
                      : "border-border/60 hover:border-border-hover"
                  )}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border/30 pb-2">
                    <div className="flex items-center gap-2.5">
                      <span className={cn(
                        "w-6 h-6 rounded-lg text-xs font-black flex items-center justify-center font-mono",
                        isTopRank ? "bg-accent text-white" : "bg-surface border border-border text-dim"
                      )}>
                        #{rec.rank}
                      </span>
                      <div>
                        <h4 className="text-xs font-bold font-mono text-text flex items-center gap-2">
                          {rec.name}
                          {isTopRank && (
                            <span className="text-[8px] px-1.5 py-0.5 rounded bg-accent/20 text-accent font-black uppercase">
                              ★ Top Recommendation
                            </span>
                          )}
                        </h4>
                        <p className="text-[9px] text-dim/80 font-mono">
                          Score: <strong className="text-accent">{rec.score}</strong> · Timeframe: <strong className="text-text">{rec.config.scan_interval}</strong> · SL: <strong className="text-text">{rec.config.sl_distance_pct}%</strong> ({rec.config.sl_type}) · TP: <strong className="text-text">{rec.config.tp_ratio}R</strong>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <Btn
                        variant="primary"
                        onClick={() => onLoadRecommendation(rec.config)}
                        className="px-3 py-1.5 text-[10px] font-bold bg-accent text-white hover:bg-accent/90 flex items-center gap-1"
                      >
                        <Zap size={12} /> Apply Settings
                      </Btn>

                      <Btn
                        variant="ghost"
                        onClick={() => {
                          if (onOpenSaveAsNew) {
                            onOpenSaveAsNew({ name: rec.name, config: rec.config });
                          } else {
                            savePreset(rec.name);
                          }
                        }}
                        className="px-3 py-1.5 text-[10px] font-bold border border-border hover:border-accent/40 text-dim hover:text-text flex items-center gap-1"
                      >
                        <Save size={12} /> Save as Preset
                      </Btn>
                    </div>
                  </div>

                  {/* Metrics Badges Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 pt-1">
                    <div className="bg-surface/50 p-2 rounded-xl border border-border/30 text-center">
                      <span className="text-[8px] text-dim font-black uppercase block tracking-wider">Win Rate</span>
                      <span className="text-xs font-bold font-mono text-accent">{rec.metrics.winRate}%</span>
                    </div>

                    <div className="bg-surface/50 p-2 rounded-xl border border-border/30 text-center">
                      <span className="text-[8px] text-dim font-black uppercase block tracking-wider">Profit Factor</span>
                      <span className="text-xs font-bold font-mono text-purple-400">{rec.metrics.profitFactor}</span>
                    </div>

                    <div className="bg-surface/50 p-2 rounded-xl border border-border/30 text-center">
                      <span className="text-[8px] text-dim font-black uppercase block tracking-wider">Total PnL</span>
                      <span className={cn("text-xs font-bold font-mono", rec.metrics.totalPnl >= 0 ? "text-green" : "text-red")}>
                        {fmtUSD(rec.metrics.totalPnl)}
                      </span>
                    </div>

                    <div className="bg-surface/50 p-2 rounded-xl border border-border/30 text-center">
                      <span className="text-[8px] text-dim font-black uppercase block tracking-wider">Expectancy</span>
                      <span className="text-xs font-bold font-mono text-text">${rec.metrics.expectancy}</span>
                    </div>

                    <div className="bg-surface/50 p-2 rounded-xl border border-border/30 text-center">
                      <span className="text-[8px] text-dim font-black uppercase block tracking-wider">Max Drawdown</span>
                      <span className="text-xs font-bold font-mono text-red">{rec.metrics.maxDrawdownPct}%</span>
                    </div>

                    <div className="bg-surface/50 p-2 rounded-xl border border-border/30 text-center">
                      <span className="text-[8px] text-dim font-black uppercase block tracking-wider">Sharpe Ratio</span>
                      <span className="text-xs font-bold font-mono text-text">{rec.metrics.sharpeRatio}</span>
                    </div>

                    <div className="bg-surface/50 p-2 rounded-xl border border-border/30 text-center col-span-2 sm:col-span-1">
                      <span className="text-[8px] text-dim font-black uppercase block tracking-wider">Trades Count</span>
                      <span className="text-xs font-bold font-mono text-text">{rec.metrics.totalTrades} ({rec.metrics.wins}W/{rec.metrics.losses}L)</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});
SmartAutoDiscoveryPanel.displayName = 'SmartAutoDiscoveryPanel';

export default SmartAutoDiscoveryPanel;
