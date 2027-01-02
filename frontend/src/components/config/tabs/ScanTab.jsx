import React from 'react'
import { motion } from 'framer-motion'
import { Activity, Award, LayoutGrid, Lock, Plus, Search, Settings2, ShieldCheck, Trash2, TrendingUp, X, XCircle, Zap } from 'lucide-react'
import { cn } from '../../ui/primitives'
import { CONFIG_LIMITS } from '../../../constants/configLimits'
import { SmartStrategyNameControl, WatchlistScopeSelector } from '../SmartNamingAndScope'
import {
  Chip,
  CollapsibleHelpTitle,
  CollapsibleSection,
  InfoDropdownBox,
  InfoHelpButton,
  ListInput,
  ManualMonitorInput,
  SectionHeader,
  Toggle,
} from '../ConfigPrimitives'
import {
  SchedulerHtfQueue,
  SchedulerMacdQueue,
  WatchlistDropdownInput,
} from '../SchedulerQueues'

export function ScanTab({
  activeVariants,
  identityLocked = false,
  baseConfig,
  baseConfigBackup,
  cfg,
  expandedHelpMap,
  getSectionErrorInfo,
  handleInputFocus,
  openSectionId,
  orderSectionEntries,
  renderField,
  setField,
  setOpenSectionId,
  toggleHelpKey,
}) {
  return (
          <div
            id="config-panel-scan"
            role="tabpanel"
            aria-labelledby="config-tab-scan"
            className="flex flex-col gap-3 animate-in fade-in duration-300"
          >
            {orderSectionEntries('scan', {
            scan_general: (
            <CollapsibleSection
              id="scan_general"
              icon={Settings2}
              title="General & Smart Naming"
              subtitle="Dynamic strategy identification & character limit"
              isOpen={openSectionId === 'scan_general'}
              onToggle={() => setOpenSectionId(openSectionId === 'scan_general' ? null : 'scan_general')}
            >
              <SmartStrategyNameControl
                cfg={cfg}
                identityLocked={identityLocked}
                setField={setField}
                onInputFocus={handleInputFocus}
              />
            </CollapsibleSection>
            ),

            scan_htf_cross: (
            <CollapsibleSection
              id="scan_htf_cross"
              icon={Award}
              title="HTF EMA Cross Ranking"
              subtitle="4H Higher-Timeframe historical performance score boost"
              isOpen={openSectionId === 'scan_htf_cross'}
              onToggle={() => setOpenSectionId(openSectionId === 'scan_htf_cross' ? null : 'scan_htf_cross')}
            >
              <div className="flex flex-col gap-4">
                <div className="p-3.5 bg-accent/5 border border-accent/20 rounded-2xl flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-accent/10 flex items-center justify-center text-accent shrink-0">
                        <Award size={16} />
                      </div>
                      <span className="text-xs font-bold truncate">HTF EMA Cross Boost</span>
                      <InfoHelpButton
                        open={!!expandedHelpMap.scan_htf_boost}
                        onToggle={() => toggleHelpKey('scan_htf_boost')}
                        label="HTF EMA Cross Boost"
                      />
                    </div>
                    <Toggle value={cfg.htf_ema_cross_boost_enabled !== false} onChange={(v) => setField('htf_ema_cross_boost_enabled', v)} />
                  </div>
                  {expandedHelpMap.scan_htf_boost && (
                    <InfoDropdownBox>Rank symbols by historical 4H EMA cross profit % &amp; R:R.</InfoDropdownBox>
                  )}
                </div>

                <div className={cn("grid grid-cols-1 md:grid-cols-3 gap-6", cfg.htf_ema_cross_boost_enabled === false && "opacity-40 pointer-events-none")}>
                  {renderField('HTF Interval', 'htf_ema_cross_interval', 'text', ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'])}
                  {renderField('Cross Count', 'htf_ema_cross_count', 'number', null, { min: 1, max: 20 })}
                  {renderField('Fast EMA Period', 'htf_ema_fast_period', 'number', null, { min: 2, max: 200 })}
                  {renderField('Slow EMA Period', 'htf_ema_slow_period', 'number', null, { min: 2, max: 200 })}
                  {renderField('Max Score Boost', 'htf_ema_cross_max_boost', 'number', null, { min: 0, max: 50, step: 1 })}
                  {renderField('R:R Score Weight', 'htf_ema_cross_rr_weight', 'number', null, { min: 0, max: 10, step: 0.1 })}
                  {cfg.htf_ema_cross_prefer_fresh !== false &&
                    renderField('Fresh Window (Bars)', 'htf_ema_cross_max_bars', 'number', null, { min: 2, max: 30, step: 1 })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="p-3 bg-background/50 border border-border/60 rounded-xl flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-text block">Prefer Non-Stale Crosses</span>
                      <span className="text-[11px] text-muted block">Dampen extended &amp; older crossovers</span>
                    </div>
                    <Toggle
                      value={cfg.htf_ema_cross_prefer_fresh !== false}
                      onChange={(v) => setField('htf_ema_cross_prefer_fresh', v)}
                    />
                  </div>

                  <div className="p-3 bg-background/50 border border-border/60 rounded-xl flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-text block">Catalog HTF Ranking</span>
                      <span className="text-[11px] text-muted block">Pre-score static catalog (else on-demand)</span>
                    </div>
                    <Toggle
                      value={!!cfg.htf_ema_cross_catalog_enabled}
                      onChange={(v) => setField('htf_ema_cross_catalog_enabled', v)}
                    />
                  </div>
                </div>
              </div>
            </CollapsibleSection>
            ),

            scan_macd_ranking: (
            <CollapsibleSection
              id="scan_macd_ranking"
              icon={Activity}
              title="MACD Div/Conv Watchlist Ranking"
              subtitle="Dynamic & Static pattern ranking · automatically follows ranked pattern LONG/SHORT direction"
              isOpen={openSectionId === 'scan_macd_ranking'}
              onToggle={() => setOpenSectionId(openSectionId === 'scan_macd_ranking' ? null : 'scan_macd_ranking')}
            >
              <div className="flex flex-col gap-4">
                <div className="p-3.5 bg-accent/5 border border-accent/20 rounded-2xl flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-accent/10 flex items-center justify-center text-accent shrink-0">
                        <Activity size={16} />
                      </div>
                      <div className="min-w-0">
                        <span className="text-xs font-bold block truncate">Enable MACD Div/Conv Watchlist Ranking</span>
                        <span className="text-[10.5px] text-muted block truncate">
                          Works for both Dynamic Discovery and Static Watchlists (0 extra API weight)
                        </span>
                      </div>
                    </div>
                    <Toggle
                      value={cfg.discovery_mode === 'macd_div_conv' || !!cfg.macd_watchlist_ranking_enabled}
                      onChange={(v) => {
                        setField('macd_watchlist_ranking_enabled', v);
                        if (!v && cfg.discovery_mode === 'macd_div_conv') {
                          setField('discovery_mode', 'volume');
                        }
                      }}
                    />
                  </div>
                </div>

                <div className={cn(
                  "grid grid-cols-1 md:grid-cols-2 gap-4",
                  !(cfg.discovery_mode === 'macd_div_conv' || cfg.macd_watchlist_ranking_enabled) && "opacity-45 pointer-events-none"
                )}>
                  {renderField('Pattern Timeframe', 'macd_watchlist_interval', 'text', [
                    { value: 'default', label: `Strategy Scan TF (${cfg.scan_interval || '15m'})` },
                    { value: '5m', label: '5m' },
                    { value: '15m', label: '15m' },
                    { value: '30m', label: '30m' },
                    { value: '1h', label: '1h' },
                    { value: '4h', label: '4h' },
                    { value: '1d', label: '1d' },
                  ])}
                  {renderField('Pattern Family', 'macd_watchlist_mode', 'text', [
                    { value: 'all', label: 'All (Regular + Hidden + Convergence)' },
                    { value: 'both', label: 'Divergences Only (Regular + Hidden)' },
                    { value: 'regular', label: 'Regular Divergence (Reversals)' },
                    { value: 'hidden', label: 'Hidden Divergence (Continuations)' },
                    { value: 'convergence', label: 'MACD Convergence (Coils)' },
                  ])}
                  {renderField('Min Pattern Score (0–100)', 'macd_watchlist_min_score', 'number', null, { min: 0, max: 100, step: 1 })}
                  {renderField('Pivot Window (Bars)', 'macd_watchlist_pivot_window', 'number', null, { min: 2, max: 5, step: 1 })}
                </div>

                <div className={cn(
                  "grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1",
                  !(cfg.discovery_mode === 'macd_div_conv' || cfg.macd_watchlist_ranking_enabled) && "opacity-45 pointer-events-none"
                )}>
                  <div className="p-3 bg-background/50 border border-border/60 rounded-xl flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-text block">Follow Pattern Entry Direction</span>
                      <span className="text-[11px] text-muted block">Bullish Div/Conv → LONG · Bearish Div/Conv → SHORT (respects Entry Side)</span>
                    </div>
                    <Toggle
                      value={cfg.macd_watchlist_follow_direction !== false}
                      onChange={(v) => setField('macd_watchlist_follow_direction', v)}
                    />
                  </div>

                  <div className="p-3 bg-background/50 border border-border/60 rounded-xl flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-text block">Require Pattern (Static Gate)</span>
                      <span className="text-[11px] text-muted block">Only evaluate pinned static pairs when a qualifying pattern is active</span>
                    </div>
                    <Toggle
                      value={cfg.discovery_mode === 'macd_div_conv' || !!cfg.macd_watchlist_require_pattern}
                      onChange={(v) => setField('macd_watchlist_require_pattern', v)}
                    />
                  </div>
                </div>
              </div>
            </CollapsibleSection>
            ),

            scan_mtf_correlation: (
            <CollapsibleSection
              id="scan_mtf_correlation"
              icon={LayoutGrid}
              title="MTF Sync & Correlation Guards"
              subtitle="Optional 15m / 1h / 4h candidate filter, entry alignment & overlap risk guard"
              isOpen={openSectionId === 'scan_mtf_correlation'}
              onToggle={() => setOpenSectionId(openSectionId === 'scan_mtf_correlation' ? null : 'scan_mtf_correlation')}
            >
              <div className="flex flex-col gap-3.5">
                <p className="text-[11px] text-muted leading-relaxed">
                  Reads existing in-memory 15m, 1h, and 4h kline buffers (0 extra Binance API weight). Each guard is opt-in and off by default.
                </p>

                {/* 1. Candidate Filter */}
                <div className="p-3 bg-background/50 border border-border/60 rounded-xl flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-text block">Candidate Sync Filter & Score Boost</span>
                      <span className="text-[11px] text-muted block">
                        Prioritize synchronized 15m/1h/4h symbols in the scanner and drop noisy chop
                      </span>
                    </div>
                    <Toggle
                      value={!!cfg.mtf_sync_candidate_filter_enabled}
                      onChange={(v) => setField('mtf_sync_candidate_filter_enabled', v)}
                    />
                  </div>
                  <div className={cn(
                    "grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-border/40",
                    !cfg.mtf_sync_candidate_filter_enabled && "opacity-45 pointer-events-none"
                  )}>
                    <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface/60 border border-border/40">
                      <div className="min-w-0">
                        <span className="text-[11px] font-semibold text-text block">Skip Divergent Symbols</span>
                        <span className="text-[10px] text-muted block">Exclude mixed 15m vs 4h chop</span>
                      </div>
                      <Toggle
                        value={cfg.mtf_sync_skip_divergent !== false}
                        onChange={(v) => setField('mtf_sync_skip_divergent', v)}
                      />
                    </div>
                    {renderField('Min Sync Score (0–100)', 'mtf_sync_min_score', 'number', null, { min: 0, max: 100, step: 5 })}
                  </div>
                </div>

                {/* 2. Entry Sync Guard */}
                <div className="p-3 bg-background/50 border border-border/60 rounded-xl flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-text block">Entry MTF Alignment Guard</span>
                      <span className="text-[11px] text-muted block">
                        Require 15m / 1h / 4h momentum to align with trade direction before opening
                      </span>
                    </div>
                    <Toggle
                      value={!!cfg.mtf_sync_entry_guard_enabled}
                      onChange={(v) => setField('mtf_sync_entry_guard_enabled', v)}
                    />
                  </div>
                  <div className={cn(
                    "pt-1 border-t border-border/40",
                    !cfg.mtf_sync_entry_guard_enabled && "opacity-45 pointer-events-none"
                  )}>
                    {renderField('Required Alignment Mode', 'mtf_sync_entry_mode', 'text', [
                      { value: 'partial_or_full', label: '2/3+ Aligned (Partial or Full Sync)' },
                      { value: 'full_sync', label: 'Strict 3/3 Aligned (Full Sync Only)' },
                    ])}
                  </div>
                </div>

                {/* 3. Open-Position Correlation Overlap Guard */}
                <div className="p-3 bg-background/50 border border-border/60 rounded-xl flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-text block">Open-Position Correlation Guard</span>
                      <span className="text-[11px] text-muted block">
                        Block entries highly correlated (|r|) with an already-open position to prevent hidden double-sizing
                      </span>
                    </div>
                    <Toggle
                      value={!!cfg.mtf_corr_risk_guard_enabled}
                      onChange={(v) => setField('mtf_corr_risk_guard_enabled', v)}
                    />
                  </div>
                  <div className={cn(
                    "pt-1 border-t border-border/40",
                    !cfg.mtf_corr_risk_guard_enabled && "opacity-45 pointer-events-none"
                  )}>
                    {renderField('Max Allowed |r| Overlap (0.30–0.98)', 'mtf_corr_max_overlap', 'number', null, { min: 0.3, max: 0.98, step: 0.05 })}
                  </div>
                </div>

                {/* 4. Kaufman Efficiency Ratio (ER) Chop Filter & Trend Quality Ranking */}
                <div className="p-3 bg-background/50 border border-border/60 rounded-xl flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-text block">Efficiency Ratio (ER) Chop Filter</span>
                      <span className="text-[11px] text-muted block">
                        Gate entries when Kaufman ER drops into sideways chop (O(N) cached, 0 extra API calls)
                      </span>
                    </div>
                    <Toggle
                      value={!!cfg.er_filter_enabled}
                      onChange={(v) => setField('er_filter_enabled', v)}
                    />
                  </div>
                  <div className={cn(
                    "grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-border/40",
                    !cfg.er_filter_enabled && "opacity-45 pointer-events-none"
                  )}>
                    {renderField('ER Period (2–100)', 'er_filter_period', 'number', null, { min: 2, max: 100, step: 1 })}
                    {renderField('Min ER Threshold (0.05–0.95)', 'er_filter_min_threshold', 'number', null, { min: 0.05, max: 0.95, step: 0.05 })}
                    {renderField('Evaluation Candle', 'er_filter_mode', 'text', [
                      { value: 'completed', label: 'Completed Candle (Anti-Whipsaw)' },
                      { value: 'live', label: 'Live Forming Candle' },
                    ])}
                    <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface/60 border border-border/40">
                      <div className="min-w-0">
                        <span className="text-[11px] font-semibold text-text block">Require Side Alignment</span>
                        <span className="text-[10px] text-muted block">ER displacement matches LONG/SHORT</span>
                      </div>
                      <Toggle
                        value={!!cfg.er_filter_directional}
                        onChange={(v) => setField('er_filter_directional', v)}
                      />
                    </div>
                    <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border/30">
                      <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface/60 border border-border/40">
                        <div className="min-w-0">
                          <span className="text-[11px] font-semibold text-text block">Regime Hysteresis (Deadband)</span>
                          <span className="text-[10px] text-muted block">Hold previous regime between disable & enable ER</span>
                        </div>
                        <Toggle
                          value={!!cfg.er_hysteresis_enabled}
                          onChange={(v) => setField('er_hysteresis_enabled', v)}
                        />
                      </div>
                      <div className={cn(!cfg.er_hysteresis_enabled && "opacity-45 pointer-events-none")}>
                        {renderField('Disable Threshold (0.01–0.90)', 'er_hysteresis_disable_threshold', 'number', null, {
                          min: 0.01,
                          max: 0.90,
                          step: 0.05,
                          helpText: 'Below this ER value new trend entries turn OFF. Between Disable and Min ER thresholds, the prior regime state is retained to prevent whipsaw flipping.',
                        })}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/30">
                    <div className="min-w-0">
                      <span className="text-[11px] font-semibold text-text block">Prefer Cleaner Trends in Candidate Ranking</span>
                      <span className="text-[10px] text-muted block">Higher ER candidates win tie-breaks inside the same readiness tier</span>
                    </div>
                    <Toggle
                      value={cfg.er_ranking_boost_enabled !== false}
                      onChange={(v) => setField('er_ranking_boost_enabled', v)}
                    />
                  </div>
                </div>

                {/* Optional Phase 3 Weighted 100-Point Multi-Factor Signal Scoring */}
                <div className="p-3 sm:p-3.5 bg-background/50 border border-border/60 rounded-2xl flex flex-col gap-3">
                  <CollapsibleHelpTitle
                    title="Weighted 100-Point Signal Scoring"
                    titleClassName="text-[11px] font-black uppercase tracking-wider text-text"
                    helpText="Optional quality ranking & entry gate across qualifying setups (HTF Trend 25, Regime 25, Pullback 20, Volume 15, Momentum 10, Liquidity 5). Blocks entries below the minimum score while mandatory regime, risk, and liquidity filters still apply independently. Computed in O(1) from live telemetry with zero extra API calls."
                    action={
                      <Toggle
                        value={!!cfg.signal_scoring_enabled}
                        onChange={(v) => setField('signal_scoring_enabled', v)}
                      />
                    }
                  />
                  <div className={cn("flex flex-col gap-2.5", !cfg.signal_scoring_enabled && "opacity-45 pointer-events-none")}>
                    {renderField('Minimum Entry Score (0–100)', 'signal_min_entry_score', 'number', null, {
                      min: 0,
                      max: 100,
                      step: 1,
                      helpText: 'Minimum composite score required to execute an entry (75/100 recommended).',
                    })}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {renderField('HTF Trend Wt', 'signal_score_w_htf', 'number', null, { min: 0, max: 100, step: 1 })}
                      {renderField('Regime Wt', 'signal_score_w_regime', 'number', null, { min: 0, max: 100, step: 1 })}
                      {renderField('Pullback Wt', 'signal_score_w_pullback', 'number', null, { min: 0, max: 100, step: 1 })}
                      {renderField('Volume Wt', 'signal_score_w_volume', 'number', null, { min: 0, max: 100, step: 1 })}
                      {renderField('Momentum Wt', 'signal_score_w_momentum', 'number', null, { min: 0, max: 100, step: 1 })}
                      {renderField('Liquidity Wt', 'signal_score_w_liquidity', 'number', null, { min: 0, max: 100, step: 1 })}
                    </div>
                  </div>
                </div>
              </div>
            </CollapsibleSection>
            ),

            scan_global: (
            <CollapsibleSection
              id="scan_global"
              icon={Search}
              title="Global Scanner"
              subtitle="Automatic discovery settings"
              isOpen={openSectionId === 'scan_global'}
              onToggle={() => setOpenSectionId(openSectionId === 'scan_global' ? null : 'scan_global')}
              {...getSectionErrorInfo('scan_global')}
            >
              <div className="mb-4 flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <CollapsibleHelpTitle
                    title="Discovery Scope & Mode"
                    open={!!expandedHelpMap.scan_global_toggle}
                    onToggle={() => toggleHelpKey('scan_global_toggle')}
                    textClassName="text-[10px] font-black uppercase tracking-widest text-dim"
                  />
                </div>
                {expandedHelpMap.scan_global_toggle && (
                  <InfoDropdownBox>
                    Choose whether this strategy scans the live Binance market dynamically (Top Volume, Gainers, Losers, Solo #1 Mover, or Ranked MACD Div/Conv Patterns) or restricts entries strictly to your Static Watchlist symbols.
                  </InfoDropdownBox>
                )}
                <WatchlistScopeSelector
                  cfg={cfg}
                  setField={setField}
                  onOpenWatchlistSection={() => setOpenSectionId('scan_watchlist')}
                />
              </div>

              <div className={cn("grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-6", cfg.global_scanner_enabled === false && "opacity-40 pointer-events-none")}>
                {renderField('Timeframe', 'scan_interval', 'text', ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'])}
                {renderField('Discovery Mode', 'discovery_mode', 'text', [
                  { value: 'volume', label: 'Top 24h Volume' },
                  { value: 'change_pct', label: 'Top 24h Gainers (%)' },
                  { value: 'loss_pct', label: 'Top 24h Losers (%)' },
                  { value: 'abs_change_pct', label: 'Top Absolute Movement (Gainers & Losers)' },
                  { value: 'macd_div_conv', label: 'MACD Div / Conv Patterns (Ranked · Pattern Dir)' }
                ], {
                  helpText: "Determines how candidate symbols are selected from Binance market rankings: Top Volume, Top Gainers %, Top Losers %, Top Absolute Movement, or Ranked MACD Divergence/Convergence patterns (follows each ranked pattern's LONG/SHORT direction)."
                })}
                {renderField('% Threshold', 'scan_pct_threshold', 'number', null, { min: CONFIG_LIMITS.SCAN_PCT_THRESHOLD_MIN, step: 0.1 })}
                {renderField('Watchlist size', 'watchlist_size', 'number', null, { min: CONFIG_LIMITS.WATCHLIST_MIN, max: CONFIG_LIMITS.WATCHLIST_MAX })}
                {renderField('Watchlist Offset', 'watchlist_offset', 'number', null, { min: 0, max: 100 })}
                {renderField('Entry side', 'entry_side', 'text', [
                  { value: 'both', label: 'Both (Long & Short)' },
                  { value: 'long', label: 'Long Only' },
                  { value: 'short', label: 'Short Only' },
                ])}
                {renderField('Momentum Lookback', 'scan_lookback', 'number', null, {
                  min: 1,
                  max: 100,
                  helpText: "Number of recent candles evaluated for price momentum percentage change. Shorter lookback captures immediate price velocity, while longer lookback filters short-term wicks."
                })}
                {renderField('Volatility Lookback', 'volatility_lookback', 'number', null, {
                  min: 1,
                  max: 100,
                  helpText: "CRITICAL FOR TARGET EXITS: Evaluates average candle range expansion over recent candles. A higher number of candles (e.g. recommended 48) is advised so volatility measurement is smooth and trades have sufficient price room to reach profit targets (TP/RR) and absorb spread/fees rather than stalling in consolidation."
                })}
                {renderField('Trend Lookback', 'trend_lookback', 'number', null, {
                  min: 2,
                  max: 100,
                  helpText: "Number of recent candles evaluated for consecutive close-to-close directional consistency. Ensures momentum moves have solid trend confirmation instead of single-wick noise."
                })}
                {renderField('Signal Depth', 'scanner_signal_depth', 'number', null, {
                  min: 1,
                  max: 50,
                  helpText: "The scanner will check signals for top candidates up to this depth. If top candidates fail signals, it moves to the next. Set higher for strict signal strategies to prevent stalling."
                })}

                <div className="md:col-span-2 mt-2 flex flex-col gap-3">
                  <div className="p-3.5 bg-background/50 rounded-2xl border border-border/50 flex flex-col gap-2 hover:border-accent/30 transition-colors">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-accent/10 flex items-center justify-center text-accent shrink-0"><Zap size={16} /></div>
                        <span className="text-xs font-bold truncate">Smart Watchlist</span>
                        <InfoHelpButton
                          open={!!expandedHelpMap.smart_watchlist}
                          onToggle={() => toggleHelpKey('smart_watchlist')}
                          label="Smart Watchlist"
                        />
                      </div>
                      <Toggle value={cfg.smart_watchlist_enabled === true} onChange={(v) => setField('smart_watchlist_enabled', v)} />
                    </div>
                    {expandedHelpMap.smart_watchlist && (
                      <InfoDropdownBox>Event-driven discovery: Monitors the real-time !miniTicker stream to catch symbols with high momentum BEFORE they enter the top volume lists without extra API weight.</InfoDropdownBox>
                    )}
                  </div>

                  {cfg.smart_watchlist_enabled && (
                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="p-4 bg-accent/5 rounded-2xl border border-accent/20 flex flex-col gap-3 shadow-sm">
                      <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-accent">
                        <TrendingUp size={12} /> Predictive Discovery
                      </div>
                      {renderField('Discovery Sensitivity', 'smart_watchlist_sensitivity', 'number', null, {
                        min: 0.1,
                        max: 1.0,
                        step: 0.1,
                        helpText: "Expands the candidate pool by identifying movers in the real-time mini-ticker stream before they enter the top volume lists. Lower values are more inclusive."
                      })}
                    </motion.div>
                  )}
                </div>
                {renderField('Min Volume (USDT)', 'scan_min_volume_usdt', 'number', null, { min: 0, step: 100000 })}
                {renderField('Scan Mode', 'scan_mode', 'text', [
                  { value: 'interval', label: 'Fixed Interval' },
                  { value: 'active_window', label: 'Momentum Window' }
                ])}
                {cfg.scan_mode === 'active_window' && (
                  <>
                    {renderField('Window Duration (s)', 'scan_window_duration_sec', 'number', null, { min: 1 })}
                    {renderField('Check Interval (s)', 'scan_check_interval_sec', 'number', null, { min: 1 })}
                  </>
                )}
              </div>

              <div className="mt-8 pt-6 border-t border-border/40">
                <div className="flex justify-between items-start mb-4">
                  <SectionHeader icon={LayoutGrid} title="Scoring Weights" subtitle="Contribution to opportunity score (Sum: 100%)" />
                  <div className="flex flex-wrap gap-2 justify-end">
                    {[
                      { label: 'Balanced', w: [50, 30, 20] },
                      { label: 'Aggressive', w: [80, 10, 10] },
                      { label: 'Trend-Focused', w: [20, 20, 60] }
                    ].map(p => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => {
                          setField('scanner_weights_momentum', p.w[0]);
                          setField('scanner_weights_volatility', p.w[1]);
                          setField('scanner_weights_trend', p.w[2]);
                        }}
                        className="px-2 py-1 rounded bg-accent/5 border border-accent/20 text-[8px] font-black uppercase tracking-widest text-accent hover:bg-accent/10 transition-colors"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {renderField('Momentum %', 'scanner_weights_momentum', 'number', null, { min: 0, max: 100 })}
                  {renderField('Volatility %', 'scanner_weights_volatility', 'number', null, { min: 0, max: 100 })}
                  {renderField('Trend %', 'scanner_weights_trend', 'number', null, { min: 0, max: 100 })}
                </div>
                <div className="mt-4 p-4 bg-background/40 rounded-xl border border-border/40">
                   <div className="flex justify-between items-center text-[10px] font-black uppercase tracking-widest mb-2">
                      <span className="text-dim">Weight Distribution</span>
                      <span className={cn(Math.abs((Number(cfg.scanner_weights_momentum || 0) + Number(cfg.scanner_weights_volatility || 0) + Number(cfg.scanner_weights_trend || 0)) - 100) > 0.1 ? "text-red" : "text-green")}>
                         Sum: {Number(cfg.scanner_weights_momentum || 0) + Number(cfg.scanner_weights_volatility || 0) + Number(cfg.scanner_weights_trend || 0)}%
                      </span>
                   </div>
                   <div className="h-2 bg-white/5 rounded-full overflow-hidden flex border border-white/5">
                      <div className="h-full bg-accent transition-all duration-500" style={{ width: `${cfg.scanner_weights_momentum}%` }} />
                      <div className="h-full bg-amber transition-all duration-500" style={{ width: `${cfg.scanner_weights_volatility}%` }} />
                      <div className="h-full bg-purple transition-all duration-500" style={{ width: `${cfg.scanner_weights_trend}%` }} />
                   </div>
                </div>
              </div>
            </CollapsibleSection>
            ),

            scan_watchlist: (
            <CollapsibleSection
              id="scan_watchlist"
              icon={Plus}
              title="Static Watchlist & Scheduler"
              subtitle="Browse Binance Futures (Crypto & TradFi/Overnight), copy from strategies & set rotation cadence"
              isOpen={openSectionId === 'scan_watchlist'}
              onToggle={() => setOpenSectionId(openSectionId === 'scan_watchlist' ? null : 'scan_watchlist')}
            >
              <div className="flex flex-col gap-4">
                {/* Clean 2-Column Capacity & Rotation Scheduler Bar */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-3.5 border-b border-border/50">
                  {/* Capacity Limit */}
                  <div className="flex flex-col gap-2">
                    <div className="flex justify-between items-center gap-2">
                      <CollapsibleHelpTitle
                        title="Watchlist Limit (Strict Ceiling)"
                        titleClassName="text-xs font-semibold text-text"
                        helpText="Strict cap on pinned pairs. Limit 1 enables Solo Mode where selecting a new pair swaps the active one."
                      />
                      <span className="text-[11px] font-mono text-accent tabular-nums">
                        {Number(cfg.watchlist_max_symbols) > 0 ? `Max ${cfg.watchlist_max_symbols}` : 'Unlimited'}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-1.5">
                      {[
                        { label: '1 (Solo)', val: 1 },
                        { label: '2', val: 2 },
                        { label: '3', val: 3 },
                        { label: '5', val: 5 },
                        { label: '10', val: 10 },
                        { label: 'Unlimited', val: 0 },
                      ].map(p => (
                        <button
                          key={p.val}
                          type="button"
                          onClick={() => {
                            setField('watchlist_max_symbols', p.val);
                            if (p.val > 0 && Array.isArray(cfg.symbols) && cfg.symbols.length > p.val) {
                              setField('symbols', cfg.symbols.slice(0, p.val));
                            }
                          }}
                          className={cn(
                            "min-h-[38px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-[11px] font-mono border transition-colors cursor-pointer flex items-center justify-center",
                            Number(cfg.watchlist_max_symbols || 0) === p.val
                              ? "bg-accent text-background font-semibold border-accent"
                              : "bg-background/50 border-border/60 text-muted hover:text-text"
                          )}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Rotation Scheduler & Freeze Lock */}
                  <div className="flex flex-col gap-2 md:border-l md:border-border/40 md:pl-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CollapsibleHelpTitle
                        title="Rotation Scheduler"
                        titleClassName="text-xs font-semibold text-text"
                        helpText="Periodically promotes top favorable opportunities into this watchlist unless frozen."
                      />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setField('watchlist_auto_rotate', !cfg.watchlist_auto_rotate)}
                          className={cn(
                            "min-h-[34px] sm:min-h-[26px] px-2.5 py-0.5 rounded-md text-[11px] font-medium border transition-colors cursor-pointer",
                            cfg.watchlist_auto_rotate
                              ? "bg-green/15 border-green/35 text-green"
                              : "bg-background/50 border-border/60 text-muted hover:text-text"
                          )}
                        >
                          {cfg.watchlist_auto_rotate ? 'Auto-Rotate On' : 'Auto-Rotate Off'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setField('watchlist_locked', !cfg.watchlist_locked)}
                          className={cn(
                            "min-h-[34px] sm:min-h-[26px] px-2.5 py-0.5 rounded-md text-[11px] font-medium border transition-colors flex items-center gap-1 cursor-pointer",
                            cfg.watchlist_locked
                              ? "bg-amber/15 border-amber/35 text-amber"
                              : "bg-background/50 border-border/60 text-muted hover:text-text"
                          )}
                        >
                          <Lock size={10} />
                          <span>{cfg.watchlist_locked ? 'Frozen' : 'Freeze'}</span>
                        </button>
                      </div>
                    </div>

                    {cfg.watchlist_auto_rotate && !cfg.watchlist_locked && (
                      <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-1.5">
                        {[5, 15, 30, 60, 240, 1440].map(mins => (
                          <button
                            key={mins}
                            type="button"
                            onClick={() => setField('watchlist_rotate_interval_min', mins)}
                            className={cn(
                              "min-h-[38px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-[11px] font-mono border transition-colors cursor-pointer flex items-center justify-center",
                              (Number(cfg.watchlist_rotate_interval_min) || 15) === mins
                                ? "bg-green/15 border-green/40 text-green font-semibold"
                                : "bg-background/50 border-border/60 text-muted hover:text-text"
                            )}
                          >
                            {mins >= 1440 ? '1d' : mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-muted">Rotation Priority</span>
                      <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 bg-background/50 border border-border/50 p-0.5 rounded-lg w-full sm:w-auto shrink-0">
                        {[
                          { id: 'score', label: 'Scanner Score' },
                          { id: 'htf_ema_cross', label: 'Fresh HTF Cross' },
                          { id: 'macd_div_conv', label: 'MACD Div/Conv' },
                        ].map((opt) => {
                          const activeMode = cfg.watchlist_rotate_mode || 'score';
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={cfg.watchlist_locked}
                              aria-pressed={activeMode === opt.id}
                              onClick={() => {
                                setField('watchlist_rotate_mode', opt.id);
                                if (opt.id === 'macd_div_conv') {
                                  setField('macd_watchlist_ranking_enabled', true);
                                  if (cfg.macd_watchlist_follow_direction === undefined) {
                                    setField('macd_watchlist_follow_direction', true);
                                  }
                                }
                              }}
                              className={cn(
                                "min-h-[38px] sm:min-h-[26px] px-2 py-1 rounded-md text-[10.5px] sm:text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45 flex items-center justify-center",
                                activeMode === opt.id
                                  ? "bg-accent text-background font-semibold"
                                  : "text-muted hover:text-text"
                              )}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Optional Phase 2 Dynamic Scanner Hygiene (0 extra REST calls) */}
                    <div className="pt-2.5 mt-1 border-t border-border/40 flex flex-col gap-2.5">
                      <CollapsibleHelpTitle
                        title="Scanner Hygiene & Removal Hysteresis (Optional)"
                        titleClassName="text-[10px] font-black uppercase tracking-widest text-dim"
                        helpText="Leave any field at 0 to disable. Removal Buffer keeps symbols already on your dynamic watchlist until they drop below that rank (e.g. Top 25 with Buffer 35 prevents churn). Max Spread & Min Listing Age use cached exchange/ticker metadata with zero extra API weight."
                      />
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        {renderField('Removal Buffer Rank (0=Off)', 'watchlist_removal_buffer_rank', 'number', null, {
                          min: 0,
                          max: 200,
                          step: 1,
                          helpText: 'Example: 35 for a Top 25 watchlist — symbols stay until falling below rank 35.',
                        })}
                        {renderField('Max Spread % (0=Off)', 'scan_max_spread_pct', 'number', null, {
                          min: 0,
                          max: 5,
                          step: 0.01,
                          helpText: 'Skips illiquid pairs whose live bid-ask spread exceeds this % (e.g. 0.05%).',
                        })}
                        {renderField('Min Listing Age Days (0=Off)', 'scan_min_listing_age_days', 'number', null, {
                          min: 0,
                          max: 3650,
                          step: 1,
                          helpText: 'Skips newly listed futures contracts younger than N days (e.g. 30d).',
                        })}
                      </div>
                    </div>
                  </div>
                </div>

                {(cfg.watchlist_rotate_mode || 'score') === 'htf_ema_cross' && (
                  <SchedulerHtfQueue
                    symbols={cfg.symbols || []}
                    locked={!!cfg.watchlist_locked}
                    preferFresh={cfg.htf_ema_cross_prefer_fresh !== false}
                    freshnessFilter={cfg.watchlist_htf_freshness_filter || 'non_stale'}
                    directionFilter={cfg.watchlist_htf_direction_filter || 'all'}
                    minHtfScore={cfg.watchlist_htf_min_score !== undefined ? Number(cfg.watchlist_htf_min_score) : 55}
                    minScore={Number(cfg.watchlist_min_score ?? 75)}
                    htfCatalogEnabled={!!cfg.htf_ema_cross_catalog_enabled}
                    onSetFreshness={(val) => setField('watchlist_htf_freshness_filter', val)}
                    onSetDirection={(val) => setField('watchlist_htf_direction_filter', val)}
                    onSetMinScore={(val) => setField('watchlist_htf_min_score', val)}
                    onPinSymbol={(sym) => {
                      const clean = String(sym || '').trim().toUpperCase();
                      if (!clean) return;
                      const current = Array.isArray(cfg.symbols) ? cfg.symbols : [];
                      if (current.includes(clean)) return;
                      const limit = Number(cfg.watchlist_max_symbols || 0);
                      if (limit > 0 && current.length >= limit) {
                        setField('symbols', [...current.slice(0, Math.max(0, limit - 1)), clean]);
                      } else {
                        setField('symbols', [...current, clean]);
                      }
                    }}
                  />
                )}

                {(cfg.watchlist_rotate_mode || 'score') === 'macd_div_conv' && (
                  <SchedulerMacdQueue
                    symbols={cfg.symbols || []}
                    locked={!!cfg.watchlist_locked}
                    interval={cfg.macd_watchlist_interval || 'default'}
                    scanInterval={cfg.scan_interval || '15m'}
                    mode={cfg.macd_watchlist_mode || 'all'}
                    minScore={cfg.macd_watchlist_min_score !== undefined ? Number(cfg.macd_watchlist_min_score) : 55}
                    pivotWindow={cfg.macd_watchlist_pivot_window !== undefined ? Number(cfg.macd_watchlist_pivot_window) : 3}
                    entrySide={cfg.entry_side || 'both'}
                    followDirection={cfg.macd_watchlist_follow_direction !== false}
                    rankingEnabled={!!cfg.macd_watchlist_ranking_enabled}
                    onSetInterval={(val) => setField('macd_watchlist_interval', val)}
                    onSetMode={(val) => setField('macd_watchlist_mode', val)}
                    onSetMinScore={(val) => setField('macd_watchlist_min_score', val)}
                    onSetFollowDirection={(val) => setField('macd_watchlist_follow_direction', val)}
                    onSetRankingEnabled={(val) => setField('macd_watchlist_ranking_enabled', val)}
                    onPinSymbol={(sym) => {
                      const clean = String(sym || '').trim().toUpperCase();
                      if (!clean) return;
                      const current = Array.isArray(cfg.symbols) ? cfg.symbols : [];
                      if (current.includes(clean)) return;
                      const limit = Number(cfg.watchlist_max_symbols || 0);
                      if (limit > 0 && current.length >= limit) {
                        setField('symbols', [...current.slice(0, Math.max(0, limit - 1)), clean]);
                      } else {
                        setField('symbols', [...current, clean]);
                      }
                    }}
                  />
                )}

                {/* Unified Catalog + Copy-From-Strategy Picker */}
                <WatchlistDropdownInput
                  value={cfg.symbols || []}
                  onChange={(val) => setField('symbols', val)}
                  currentStrategyLabel={cfg.strategy_label}
                  strategiesOverride={{
                    baseConfig: baseConfigBackup || baseConfig || cfg,
                    variants: Array.isArray(activeVariants) && activeVariants.length > 0
                      ? activeVariants
                      : (Array.isArray(baseConfig?.strategy_variants) ? baseConfig.strategy_variants : []),
                  }}
                  maxLimit={Number(cfg.watchlist_max_symbols || 0)}
                  rotateMode={cfg.watchlist_rotate_mode || 'score'}
                  htfCatalogEnabled={!!cfg.htf_ema_cross_catalog_enabled}
                />

                <div className="pt-3 border-t border-border/40 flex flex-col gap-1.5">
                  <CollapsibleHelpTitle
                    title="Bulk Paste (Comma-Separated)"
                    titleClassName="text-[11px] font-medium text-muted"
                    helpText="Paste a comma-separated list of USDT perpetual symbols (e.g. BTCUSDT, SOLUSDT, XAUUSDT)."
                  />
                  <ListInput placeholder="BTCUSDT, ETHUSDT, SOLUSDT, XAUUSDT..." value={cfg.symbols} onChange={(val) => setField('symbols', val)} />
                </div>
              </div>
            </CollapsibleSection>
            ),

            scan_exclusion: (
            <CollapsibleSection
              id="scan_exclusion"
              icon={XCircle}
              title="Exclusion List"
              subtitle="Symbols to never trade"
              isOpen={openSectionId === 'scan_exclusion'}
              onToggle={() => setOpenSectionId(openSectionId === 'scan_exclusion' ? null : 'scan_exclusion')}
            >
              <ListInput placeholder="BTCUSDT, ETHUSDT..." value={cfg.excluded_symbols} onChange={(val) => setField('excluded_symbols', val)} />
            </CollapsibleSection>
            ),
            })}

            <section className="pt-6 border-t border-border/40">
               <div className="flex justify-between items-center mb-4">
                 <SectionHeader icon={ShieldCheck} title="Manual Monitors" subtitle="Specific symbols to track" />
                 {(Array.isArray(cfg.single_symbol_configs) ? cfg.single_symbol_configs : []).length > 0 && <button type="button" onClick={() => setField('single_symbol_configs', [])} className="text-[10px] font-black uppercase tracking-widest text-red/60 hover:text-red transition-colors flex items-center gap-1.5"><Trash2 size={12} /> Clear All</button>}
               </div>
               <ManualMonitorInput
                 onAdd={(val) => setField('single_symbol_configs', [...(Array.isArray(cfg.single_symbol_configs) ? cfg.single_symbol_configs : []), { symbol: val, enabled: true, follow_schedule: true }])}
               />
               <div className="flex flex-wrap gap-2 mt-4">
                 {(Array.isArray(cfg.single_symbol_configs) ? cfg.single_symbol_configs : []).length === 0 ? (
                   <p className="text-[10px] text-dim/40 font-bold uppercase tracking-widest p-3 border border-dashed border-border/40 rounded-xl w-full text-center">No manual symbols</p>
                 ) : (Array.isArray(cfg.single_symbol_configs) ? cfg.single_symbol_configs : []).map((sc, i) => (
                   <Chip key={i} active activeClass="bg-accent/10 border-accent/40 text-accent" aria-label={`Remove ${sc?.symbol || ''}`} onClick={() => setField('single_symbol_configs', (Array.isArray(cfg.single_symbol_configs) ? cfg.single_symbol_configs : []).filter((_, idx) => idx !== i))}>{sc?.symbol} <X size={10} className="inline ml-1" /></Chip>
                 ))}
               </div>
            </section>
          </div>
  );
}

export default ScanTab;
