import React, { useState, useMemo, useEffect, useRef } from 'react'
import { Activity, Zap, RefreshCw, Save, AlertTriangle, Check, CheckCircle2, XCircle, TrendingUp, Target, ShieldCheck, Layers, Clock, ChevronDown, ChevronRight, Sparkles, Award, X, Search, Plus } from 'lucide-react'
import { cn, Btn, Tooltip, StatCard } from '../ui/primitives'
import { LiveProgressTicker } from '../ui/LiveProgressTicker'
import { SmoothCollapse } from '../ui/SmoothMotion'
import { sessionAPI, formatApiErrorMessage } from '../../api/client'
import { useTradingStore } from '../../store/trading'
import { SymbolCatalogPicker } from '../SymbolCatalogPicker'
import { EMPTY_ARRAY, fmtUSD } from './configConstants'
import { InfoHelpButton, InfoDropdownBox, Chip, CollapsibleHelpTitle, Toggle } from './ConfigPrimitives'

export const BacktestWorkbenchPanel = React.memo(({ cfg, setField, buildConfigToSave, onSave, onOpenSaveAsNew }) => {
  const [days, setDays] = useState(() => (cfg?.scan_interval === '1d' || cfg?.scan_interval === '3d' || cfg?.scan_interval === '1w' ? 365 : 14));
  const [startingBalance, setStartingBalance] = useState(10000);
  const [symbolText, setSymbolSearchText] = useState(() => {
    const combined = [];
    if (Array.isArray(cfg?.symbols)) combined.push(...cfg.symbols);
    else if (typeof cfg?.symbols === 'string' && cfg.symbols.trim()) combined.push(...cfg.symbols.split(','));
    if (Array.isArray(cfg?.single_symbol_configs)) {
      cfg.single_symbol_configs.forEach(sc => {
        if (sc && sc.enabled !== false && sc.symbol) combined.push(sc.symbol);
      });
    }
    const unique = Array.from(new Set(combined.map(s => String(s).trim().toUpperCase()).filter(s => s.endsWith('USDT'))));
    return unique.length > 0 ? unique.join(', ') : 'BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT';
  });
  const [useGlobalScanner, setUseGlobalScanner] = useState(() => cfg?.global_scanner_enabled !== false);
  const [isRunning, setIsRunning] = useState(false);
  const [liveProgress, setLiveProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [showBacktestInfo, setShowBacktestInfo] = useState(false);
  const abortControllerRef = useRef(null);
  const addAlert = useTradingStore(state => state.addAlert);

  useEffect(() => () => {
    abortControllerRef.current?.abort();
  }, []);

  const handleStopBacktest = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsRunning(false);
    setLiveProgress(null);
    if (addAlert) {
      addAlert({ level: 'info', title: 'Backtest Cancelled', message: 'Historical simulation stopped by user.' });
    }
  };

  const handleRunBacktest = async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const parsedSymbols = symbolText.split(',').map(s => s.trim().toUpperCase()).filter(s => s.endsWith('USDT'));
    const targetSymbols = parsedSymbols.length > 0 ? parsedSymbols : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

    setIsRunning(true);
    setError(null);
    setLiveProgress({
      phase: 'fetching',
      pct: 2,
      symbol: targetSymbols[0],
      symbolsDone: 0,
      symbolsTotal: targetSymbols.length,
      message: `Fetching ${targetSymbols[0]} (1/${targetSymbols.length})…`,
    });

    try {
      const configToRun = buildConfigToSave();
      const payload = {
        config: configToRun,
        symbols: targetSymbols,
        days: Number(days),
        startingBalance: Number(startingBalance),
        useGlobalScanner: Boolean(useGlobalScanner),
      };

      const data = typeof sessionAPI.backtestStream === 'function'
        ? await sessionAPI.backtestStream(payload, {
            signal: controller.signal,
            onProgress: (frame) => {
              if (!controller.signal.aborted) {
                setLiveProgress(frame);
              }
            },
          })
        : (await sessionAPI.backtest(payload, { signal: controller.signal }))?.data;

      if (controller.signal.aborted) return;

      if (data) {
        setResult(data);
        if (addAlert) {
          addAlert({
            level: 'success',
            title: 'Backtest Completed',
            message: `Completed in ${data.executionTimeMs}ms across ${data.totalTrades} trades! Total PnL: ${fmtUSD(data.totalPnl)}`,
          });
        }
      }
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'CanceledError' || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        return;
      }
      console.error('[Backtest] Run error:', err);
      const msg = formatApiErrorMessage(err, 'Backtest failed.');
      setError(msg);
      if (addAlert) {
        addAlert({ level: 'error', title: 'Backtest Error', message: msg });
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

  const handleInjectSymbol = (sym) => {
    const currentSymbols = cfg.symbols || [];
    if (!currentSymbols.includes(sym)) {
      const updated = [...currentSymbols, sym];
      setField('symbols', updated);
      if (addAlert) {
        addAlert({ level: 'success', title: 'Symbol Injected', message: `Added ${sym} to Static Watchlist.` });
      }
    }
  };

  const handleAutoInjectRecommended = () => {
    if (!result?.symbolPerformance) return;
    const recommendedList = result.symbolPerformance.filter(sp => sp.isRecommended).map(sp => sp.symbol);
    if (recommendedList.length === 0) {
      if (addAlert) {
        addAlert({ level: 'info', title: 'No Recommendations', message: 'No backtested symbols met top recommendation threshold.' });
      }
      return;
    }
    const currentSymbols = cfg.symbols || [];
    const merged = Array.from(new Set([...currentSymbols, ...recommendedList]));
    setField('symbols', merged);
    if (addAlert) {
      addAlert({
        level: 'success',
        title: 'Auto-Injected Recommended Symbols',
        message: `Injected ${recommendedList.length} top performing symbol(s) [${recommendedList.join(', ')}] into Static Watchlist.`,
      });
    }
  };

  return (
    <div
      id="config-panel-backtest"
      role="tabpanel"
      aria-labelledby="config-tab-backtest"
      className="flex flex-col gap-4 lg:gap-6 animate-in fade-in duration-300"
    >
      <div className="p-4 bg-background/50 border border-border/60 rounded-2xl flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-accent/10 flex items-center justify-center text-accent shrink-0">
              <TrendingUp size={16} />
            </div>
            <h3 className="text-xs font-black uppercase tracking-tight truncate">Backtesting Workbench</h3>
            <InfoHelpButton
              open={showBacktestInfo}
              onToggle={() => setShowBacktestInfo(v => !v)}
              label="Backtesting Workbench"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenSaveAsNew && (
              <Btn
                variant="ghost"
                onClick={() => onOpenSaveAsNew(null)}
                className="px-3 py-2 text-xs font-bold border border-border hover:border-accent/40 text-dim hover:text-text flex items-center gap-1.5"
                title="Save current configuration as a preset"
              >
                <Save size={13} />
                <span className="hidden sm:inline">Save As</span>
              </Btn>
            )}
            {isRunning ? (
              <Btn
                variant="ghost"
                onClick={handleStopBacktest}
                className="px-4 py-2 text-xs font-bold bg-red/10 border border-red/30 text-red hover:bg-red/20 flex items-center gap-1.5"
              >
                <XCircle size={14} /> Stop Simulation
              </Btn>
            ) : (
              <Btn
                variant="primary"
                onClick={handleRunBacktest}
                className="px-4 py-2 text-xs font-bold bg-accent text-white hover:bg-accent/90 shadow-[0_0_20px_rgba(91,111,255,0.2)]"
              >
                Run Backtest
              </Btn>
            )}
          </div>
        </div>
        {showBacktestInfo && (
          <InfoDropdownBox>Simulate strategy on Binance historical klines</InfoDropdownBox>
        )}

        <SmoothCollapse isOpen={isRunning}>
          <LiveProgressTicker
            isRunning={isRunning}
            keepMountedOnStop
            progress={liveProgress}
            accent="accent"
            fallbackMessage="Fetching historical klines from Binance…"
          />
        </SmoothCollapse>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-border/40">
          <div>
            <label htmlFor="backtest-days" className="text-[9px] text-dim font-black uppercase tracking-widest block mb-1">Time Horizon (Days)</label>
            <select
              id="backtest-days"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono font-bold text-text outline-none focus:border-accent cursor-pointer"
            >
              <option value={7}>7 Days (1 Week)</option>
              <option value={14}>14 Days (2 Weeks)</option>
              <option value={30}>30 Days (1 Month)</option>
              <option value={60}>60 Days (2 Months)</option>
              <option value={90}>90 Days (3 Months)</option>
              <option value={180}>180 Days (6 Months)</option>
              <option value={365}>365 Days (1 Year)</option>
              <option value={730}>730 Days (2 Years)</option>
            </select>
          </div>

          <div>
            <label htmlFor="backtest-balance" className="text-[9px] text-dim font-black uppercase tracking-widest block mb-1">Starting Capital ($)</label>
            <input
              id="backtest-balance"
              type="number"
              inputMode="decimal"
              min={10}
              step={100}
              value={startingBalance}
              onChange={(e) => setStartingBalance(Number(e.target.value))}
              className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono font-bold text-text outline-none focus:border-accent"
            />
          </div>

          <div>
            <label htmlFor="backtest-symbols" className="text-[9px] text-dim font-black uppercase tracking-widest block mb-1">Target Symbol(s)</label>
            <input
              id="backtest-symbols"
              type="text"
              autoCapitalize="characters"
              autoCorrect="off"
              placeholder="BTCUSDT (solo) or BTCUSDT, ETHUSDT..."
              value={symbolText}
              onChange={(e) => setSymbolSearchText(e.target.value)}
              className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono font-bold text-text outline-none focus:border-accent"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 p-3 bg-surface/40 border border-border/30 rounded-xl">
          <CollapsibleHelpTitle
            title="Momentum Scanner Pre-Filter"
            titleClassName="text-[10px] font-black uppercase tracking-widest text-text"
            helpText="Require candidate bars to meet the configured momentum % threshold before evaluating entry signals. Disable for direct solo-symbol signal testing."
          />
          <Toggle value={useGlobalScanner} onChange={setUseGlobalScanner} color="bg-accent" />
        </div>

        {error && (
          <div className="p-3 bg-red/10 border border-red/30 rounded-xl text-xs text-red font-semibold flex items-center gap-2">
            <XCircle size={14} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {result && (
        <div className="flex flex-col gap-4 animate-in fade-in slide-in-from-top-2 duration-300">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 auto-rows-fr items-stretch gap-3">
            <StatCard label="Total PnL" value={`${fmtUSD(result.totalPnl)}`} subValue={`${result.pnlPct >= 0 ? '+' : ''}${result.pnlPct}%`} color={result.totalPnl >= 0 ? 'text-green' : 'text-red'} />
            <StatCard label="Win Rate" value={`${result.winRate}%`} subValue={`${result.wins}W / ${result.losses}L (${result.totalTrades} Total)`} color="text-accent" />
            <StatCard label="Profit Factor" value={`${result.profitFactor}`} subValue={`Avg Win: $${result.avgWin}`} color="text-purple-400" />
            <StatCard label="Max Drawdown" value={`${result.maxDrawdownPct}%`} subValue={`$${result.maxDrawdown}`} color="text-red" />
            <StatCard label="Expectancy" value={`$${result.expectancy}`} subValue={`Avg Trade: $${result.avgTradePnl}`} color="text-text" />
            <StatCard label="Sharpe Ratio" value={`${result.sharpeRatio}`} subValue={`Fees: $${result.totalFees}`} color="text-text" />
          </div>

          {(() => {
            const pfNum = Number(result.profitFactor || 0);
            const avgWinNum = Math.abs(Number(result.avgWin || 0));
            const avgLossNum = Math.abs(Number(result.avgLoss || 0));
            const realizedRr = avgLossNum > 0 ? avgWinNum / avgLossNum : (Number(result.avgRr || 0));
            const ddNum = Math.abs(Number(result.maxDrawdownPct || 0));
            const totalTradesNum = Number(result.totalTrades || 0);
            const checks = [
              {
                label: 'Net Profit Factor',
                value: pfNum.toFixed(2),
                target: '≥ 1.50 (Pref 2.0+)',
                tier: pfNum >= 2.0 ? 'strong' : pfNum >= 1.5 ? 'pass' : 'fail',
              },
              {
                label: 'Realized Avg R:R',
                value: `${realizedRr.toFixed(2)}R`,
                target: '≥ 2.0R',
                tier: realizedRr >= 2.0 ? 'strong' : realizedRr >= 1.5 ? 'pass' : 'fail',
              },
              {
                label: 'Max Drawdown',
                value: `${ddNum.toFixed(1)}%`,
                target: '< 10%',
                tier: ddNum < 10 ? 'strong' : ddNum <= 15 ? 'pass' : 'fail',
              },
              {
                label: 'Sample Depth',
                value: `${totalTradesNum}`,
                target: '≥ 500 trades',
                tier: totalTradesNum >= 500 ? 'strong' : totalTradesNum >= 100 ? 'pass' : 'fail',
              },
            ];
            const passedCount = checks.filter((c) => c.tier !== 'fail').length;
            return (
              <div className="p-3 bg-background/50 border border-border/60 rounded-2xl flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-black uppercase tracking-widest text-dim">Deployment Acceptance Benchmarks</span>
                  <span className={cn(
                    "text-[10px] font-mono font-bold px-2 py-0.5 rounded-md border",
                    passedCount === 4 ? "bg-green/10 border-green/30 text-green" : passedCount >= 2 ? "bg-amber/10 border-amber/30 text-amber" : "bg-red/10 border-red/30 text-red"
                  )}>
                    {passedCount}/4 Criteria Met
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {checks.map((chk) => (
                    <div key={chk.label} className="px-2.5 py-2 rounded-xl bg-surface/60 border border-border/40 flex flex-col gap-0.5">
                      <span className="text-[9px] font-bold uppercase tracking-wider text-dim">{chk.label}</span>
                      <div className="flex items-baseline justify-between gap-1">
                        <span className={cn(
                          "text-xs font-mono font-black",
                          chk.tier === 'strong' ? "text-green" : chk.tier === 'pass' ? "text-amber" : "text-red"
                        )}>
                          {chk.value}
                        </span>
                        <span className="text-[9px] font-mono text-muted">{chk.target}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          {result.equityCurve && result.equityCurve.length > 0 && (
            <div className="p-4 bg-background/50 border border-border/60 rounded-2xl flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-widest text-dim">Simulated Equity Curve ($)</span>
                <span className="text-[10px] font-mono text-accent font-bold">End Balance: {fmtUSD(result.endingBalance)}</span>
              </div>
              <div className="h-28 w-full flex items-end gap-1 pt-2 px-1">
                {result.equityCurve.map((pt, idx) => {
                  const minBal = Math.min(...result.equityCurve.map(p => p.equity));
                  const maxBal = Math.max(...result.equityCurve.map(p => p.equity));
                  const range = Math.max(1, maxBal - minBal);
                  const heightPct = Math.max(8, ((pt.equity - minBal) / range) * 100);
                  const isUp = pt.equity >= result.startingBalance;

                  return (
                    <Tooltip key={idx} content={`$${pt.equity} (${pt.drawdownPct}% DD)`}>
                      <div
                        className={cn(
                          "flex-1 rounded-t-sm transition-all hover:opacity-100 opacity-70",
                          isUp ? "bg-accent" : "bg-red"
                        )}
                        style={{ height: `${heightPct}%` }}
                      />
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          )}

          {/* Symbol Performance Breakdown & Auto/Manual Injection Leaderboard */}
          {result.symbolPerformance && result.symbolPerformance.length > 0 && (
            <div className="p-4 bg-background/50 border border-border/60 rounded-2xl flex flex-col gap-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <CollapsibleHelpTitle
                  title="Symbol Performance & Recommendations"
                  titleClassName="text-[10px] font-black uppercase tracking-widest text-dim"
                  helpText="Inject top backtested symbols into your active strategy watchlist."
                />

                {result.symbolPerformance.some(sp => sp.isRecommended) && (
                  <Btn
                    variant="primary"
                    onClick={handleAutoInjectRecommended}
                    className="px-3 py-1.5 text-[10px] font-bold bg-accent/20 border border-accent/40 text-accent hover:bg-accent/30 flex items-center gap-1 shrink-0"
                  >
                    <Plus size={12} /> Auto-Inject Top Recommended
                  </Btn>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 pt-1">
                {result.symbolPerformance.map((sp) => {
                  const inWatchlist = (cfg.symbols || []).includes(sp.symbol);
                  return (
                    <div
                      key={sp.symbol}
                      className={cn(
                        "p-3 rounded-xl border flex flex-col justify-between gap-2 transition-all bg-surface/50",
                        sp.isRecommended ? "border-accent/40 bg-accent/[0.02]" : "border-border/40"
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-mono font-bold text-text">{sp.symbol}</span>
                          {sp.isRecommended && (
                            <span className="text-[8px] font-black uppercase px-1.5 py-0.5 rounded bg-green/10 text-green border border-green/20">
                              ★ Recommended
                            </span>
                          )}
                        </div>
                        <span className={cn("text-xs font-mono font-bold", sp.totalPnl >= 0 ? "text-green" : "text-red")}>
                          {sp.totalPnl >= 0 ? '+' : ''}${sp.totalPnl}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[9px] font-mono text-dim/80 pt-1 border-t border-border/20">
                        <span>{sp.winRate}% WR ({sp.wins}W/{sp.losses}L)</span>
                        <span>PF: {sp.profitFactor}</span>
                      </div>

                      <div className="pt-1">
                        {inWatchlist ? (
                          <span className="w-full block py-1 text-center text-[9px] font-bold uppercase text-dim/50 bg-surface rounded-lg border border-border/20 select-none">
                            In Watchlist
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleInjectSymbol(sp.symbol)}
                            className="w-full py-1 rounded-lg text-[9px] font-black uppercase tracking-wider bg-accent/10 border border-accent/30 text-accent hover:bg-accent/20 transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none flex items-center justify-center gap-1"
                          >
                            <Plus size={10} /> Inject Symbol
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {result.trades && result.trades.length > 0 && (
            <div className="p-4 bg-background/50 border border-border/60 rounded-2xl flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-widest text-dim">Simulated Trade Log ({result.trades.length})</span>
                <span className="text-[9px] text-dim font-bold">Taker Fee: 0.04% / side</span>
              </div>

              <div className="max-h-64 overflow-y-auto no-scrollbar flex flex-col gap-1.5 pr-1">
                {result.trades.map((t) => {
                  const isWin = t.pnl >= 0;
                  return (
                    <div key={t.id} className="flex items-center justify-between p-2.5 bg-surface/60 border border-border/40 rounded-xl text-xs font-mono">
                      <div className="flex items-center gap-2">
                        <span className={cn(
                          "px-1.5 py-0.5 rounded text-[8px] font-black uppercase tracking-wider",
                          t.direction === 'LONG' ? "bg-green/10 text-green" : "bg-red/10 text-red"
                        )}>
                          {t.direction}
                        </span>
                        <span className="font-bold text-text">{t.symbol}</span>
                        {t.is_knife && <span className="text-[9px]">🔪</span>}
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="text-[9px] text-dim/70 truncate max-w-[120px]">{t.exit_reason}</span>
                        <span className={cn("font-bold font-mono", isWin ? "text-green" : "text-red")}>
                          {isWin ? '+' : ''}${t.pnl} ({t.pnl_pct}%)
                        </span>
                        <span className="text-[9px] text-dim/60 font-mono w-10 text-right">{t.rr}R</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
BacktestWorkbenchPanel.displayName = 'BacktestWorkbenchPanel';

export default BacktestWorkbenchPanel;
