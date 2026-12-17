import React from 'react'
import { Activity, ChevronDown, Clock, ShieldCheck, XCircle, Zap } from 'lucide-react'
import { cn } from '../../ui/primitives'
import { isSignalLayer } from '../../../utils/signalIdentity.js'
import { EntrySignalCard, ExitSignalCard } from '../SignalCards'
import {
  SIGNALS,
  TOOLTIPS,
  getBaseSignalType,
  getSignalParamsSchema,
} from '../configConstants'
import {
  CollapsibleHelpTitle,
  CollapsibleInfoCard,
  CollapsibleSection,
  ConfigField,
  InfoDropdownBox,
  InfoHelpButton,
  ListInput,
  SignalListWithCollapse,
  Toggle,
} from '../ConfigPrimitives'

export function StrategyTab({
  cfg,
  errors,
  expandedHelpMap,
  handleAddEntryLayer,
  handleAddLayer,
  handleInputFocus,
  handleRemoveEntryLayer,
  handleRemoveLayer,
  handleToggleEntrySignal,
  handleToggleExitSignal,
  handleToggleRequiredEntry,
  handleToggleRequiredExit,
  handleTrimExclusiveGroup,
  handleUpdateEntryLayer,
  handleUpdateLayer,
  openSectionId,
  orderSectionEntries,
  renderField,
  setField,
  setOpenSectionId,
  toggleHelpKey,
}) {
  return (
          <div
            id="config-panel-strategy"
            role="tabpanel"
            aria-labelledby="config-tab-strategy"
            className="flex flex-col gap-4 lg:gap-6 animate-in fade-in duration-300"
          >
            {orderSectionEntries('strategy', {
            strategy_entry: (
            <CollapsibleSection
              id="strategy_entry"
              icon={Zap}
              title="Entry Signals"
              subtitle="Triggers for opening positions"
              isOpen={openSectionId === 'strategy_entry'}
              onToggle={() => setOpenSectionId(openSectionId === 'strategy_entry' ? null : 'strategy_entry')}
            >
              <div className="flex flex-col gap-2 mb-4">
                <div className="flex justify-between items-center gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[10px] font-black text-dim uppercase tracking-widest truncate">Entry Signal Logic</span>
                    <InfoHelpButton
                      open={!!expandedHelpMap.entry_signal_logic}
                      onToggle={() => toggleHelpKey('entry_signal_logic')}
                      label="Entry Signal Logic"
                    />
                  </div>
                  <div className="flex bg-background p-1 rounded-lg border border-border shadow-inner shrink-0">
                    <button type="button" className={cn("px-3 py-1 rounded text-[9px] font-bold uppercase tracking-wider transition-all", (cfg.signal_logic || 'all') === 'any' ? "bg-accent text-white shadow-sm" : "text-dim hover:text-text")} onClick={() => setField('signal_logic', 'any')}>ANY</button>
                    <button type="button" className={cn("px-3 py-1 rounded text-[9px] font-bold uppercase tracking-wider transition-all", (cfg.signal_logic || 'all') === 'all' ? "bg-accent text-white shadow-sm" : "text-dim hover:text-text")} onClick={() => setField('signal_logic', 'all')}>ALL (AND)</button>
                    <button type="button" className={cn("px-3 py-1 rounded text-[9px] font-bold uppercase tracking-wider transition-all", (cfg.signal_logic || 'all') === 'combo' ? "bg-accent text-white shadow-sm" : "text-dim hover:text-text")} onClick={() => setField('signal_logic', 'combo')}>COMBO</button>
                  </div>
                </div>
                {expandedHelpMap.entry_signal_logic && (
                  <InfoDropdownBox>
                    <strong>ANY:</strong> Enters if any active signal triggers. <strong>ALL (AND):</strong> Every active signal must agree. <strong>COMBO:</strong> Enters when all Required (AND) signals fire + at least one Optional (ANY) signal fires.
                  </InfoDropdownBox>
                )}
              </div>
              <SignalListWithCollapse
                signals={SIGNALS}
                activeSet={new Set(cfg.enabled_signals || [])}
                commonSet={new Set(['momentum_pct', 'momentum_pullback', 'ema_dual_cross', 'supertrend', 'engulfing', 'htf_breakout', 'efficiency_ratio', 'noise_band', 'adx', 'choppiness', 'ema_slope', 'atr_percentile', 'relative_volume', 'vwap_filter'])}
                grouped
                onTrimExclusiveGroup={handleTrimExclusiveGroup}
                renderCard={(signal, groupMeta) => (
                  <EntrySignalCard
                    key={signal[0]}
                    signal={signal}
                    active={(cfg.enabled_signals || []).includes(signal[0])}
                    isComboMode={cfg.signal_logic === 'combo'}
                    isRequired={(cfg.required_signals || []).includes(signal[0])}
                    onToggleRequired={handleToggleRequiredEntry}
                    layers={(cfg.enabled_signals || []).filter(sig => sig === signal[0] || isSignalLayer(sig, signal[0]))}
                    timeframes={cfg.signal_timeframes || {}}
                    scanTimeframe={cfg.scan_interval}
                    onToggle={handleToggleEntrySignal}
                    onAddLayer={handleAddEntryLayer}
                    onRemoveLayer={handleRemoveEntryLayer}
                    onUpdateLayer={handleUpdateEntryLayer}
                    selectionMode={groupMeta?.exclusive ? 'exclusive' : 'multi'}
                    hasExclusiveConflict={Boolean(groupMeta?.hasConflict)}
                    onKeepOnly={groupMeta?.hasConflict ? () => handleTrimExclusiveGroup(groupMeta.groupId, signal[0]) : null}
                  />
                )}
              />
            </CollapsibleSection>
            ),

            strategy_params: (
            <CollapsibleSection
              id="strategy_params"
              icon={Activity}
              title="Signal Parameters"
              subtitle="Technical indicator periods"
              isOpen={openSectionId === 'strategy_params'}
              onToggle={() => setOpenSectionId(openSectionId === 'strategy_params' ? null : 'strategy_params')}
            >
              <div className="flex flex-col gap-6">
                {(() => {
                  const entrySignals = cfg.enabled_signals || [];
                  const exitSignals = cfg.exit_signals || [];
                  const uniqueActiveSignals = Array.from(new Set([...entrySignals, ...exitSignals]));

                  // We always ensure global parameters like ma_period and ema_period are rendered first
                  const globalSchema = [
                    { key: 'signal_params_ma_period', label: 'MA Period', type: 'number', baseParamKey: 'ma_period', defaultValue: 20, attrs: { min: 1 } },
                    { key: 'signal_params_ema_period', label: 'EMA (Global Fallback)', type: 'number', baseParamKey: 'ema_period', defaultValue: 12, attrs: { min: 1 }, tooltip: "Global fallback period used if specific Entry/Exit EMA is not set" }
                  ];

                  // Generate cards for every active signal (including any suffixed layers)
                  const cards = [];

                  uniqueActiveSignals.forEach(sigKey => {
                    const baseType = getBaseSignalType(sigKey);
                    const isEntry = entrySignals.includes(sigKey);
                    const isExit = exitSignals.includes(sigKey);
                    const schema = getSignalParamsSchema(sigKey, baseType, isEntry, isExit);
                    if (schema.length > 0) {
                      const sigInfo = SIGNALS.find(s => s[0] === baseType);
                      const displayLabel = sigInfo ? sigInfo[1] : baseType;
                      const isLayered = sigKey !== baseType;
                      const layerSuffix = isLayered ? ` (Layer: _${sigKey.split('_').pop()})` : '';

                      cards.push({
                        key: sigKey,
                        label: `${displayLabel}${layerSuffix}`,
                        isLayered,
                        schema
                      });
                    }
                  });

                  return (
                    <div className="flex flex-col gap-6 text-left">
                      {/* Global fallback parameters */}
                      <div className="bg-background/20 p-4 rounded-2xl border border-border/50">
                        <div className="text-[9px] font-black text-dim uppercase tracking-[0.2em] mb-4">Global Parameters</div>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
                          {globalSchema.map(field => (
                            <ConfigField
                              label={field.label}
                              id={`config-${field.key}`}
                              name={field.key}
                              key={field.key}
                              type={field.type}
                              value={cfg[field.key] !== undefined ? cfg[field.key] : field.defaultValue}
                              onChange={setField}
                              error={errors[field.key]}
                              warning={errors[`${field.key}_warn`]}
                              helpText={field.tooltip || TOOLTIPS[field.baseParamKey]}
                              attrs={{ ...field.attrs, onFocus: handleInputFocus }}
                            />
                          ))}
                        </div>
                      </div>

                      {/* Active signal-specific dynamic parameter cards */}
                      {[...cards].sort((a, b) => {
                        const aActive = uniqueActiveSignals.includes(a.key) || uniqueActiveSignals.includes(getBaseSignalType(a.key));
                        const bActive = uniqueActiveSignals.includes(b.key) || uniqueActiveSignals.includes(getBaseSignalType(b.key));
                        if (aActive !== bActive) return aActive ? -1 : 1;
                        return 0;
                      }).map(card => {
                        const isBooleanOnly = card.schema.every(s => s.type === 'boolean');
                        return (
                          <div key={card.key} className={cn(
                            "p-4 rounded-2xl border transition-all flex flex-col gap-4 animate-in fade-in slide-in-from-top-2 duration-300",
                            card.isLayered ? "border-purple/30 bg-purple/[0.01]" : "bg-background/20 border-border/50"
                          )}>
                            <div className="flex items-center justify-between">
                              <span className={cn(
                                "text-[9px] font-black uppercase tracking-[0.2em]",
                                card.isLayered ? "text-purple-400" : "text-accent"
                              )}>
                                {card.label}
                              </span>
                            </div>

                            <div className={cn(
                              "grid gap-6",
                              isBooleanOnly ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 md:grid-cols-4"
                            )}>
                              {card.schema.map(field => {
                                const tooltipText = TOOLTIPS[field.baseParamKey];
                                if (field.type === 'boolean') {
                                  return (
                                    <div key={field.key} className="flex flex-col gap-1.5 justify-center h-full min-h-[44px]">
                                      <div className="flex justify-between items-center gap-2">
                                        <CollapsibleHelpTitle
                                          title={field.label}
                                          titleClassName="text-[10px] text-dim font-black tracking-widest uppercase"
                                          helpText={tooltipText}
                                        />
                                        <Toggle
                                          value={cfg[field.key] !== undefined ? cfg[field.key] === true : field.defaultValue}
                                          onChange={(v) => setField(field.key, v)}
                                          color={card.isLayered ? "bg-purple" : "bg-accent"}
                                        />
                                      </div>
                                    </div>
                                  );
                                }

                                return (
                                  <ConfigField
                                    key={field.key}
                                    label={field.label}
                                    id={`config-${field.key}`}
                                    name={field.key}
                                    type={field.type}
                                    value={cfg[field.key] !== undefined ? cfg[field.key] : field.defaultValue}
                                    onChange={setField}
                                    error={errors[field.key]}
                                    warning={errors[`${field.key}_warn`]}
                                    opts={field.opts}
                                    helpText={tooltipText}
                                    attrs={{ ...field.attrs, onFocus: handleInputFocus }}
                                  />
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>

              {(cfg.enabled_signals || []).some(s => s === 'ema_dual' || s === 'ema_dual_close') && (
                <CollapsibleInfoCard title="EMA Dual Logic" icon={Zap} className="mt-5">
                  <p className="text-[11px] text-dim leading-relaxed font-medium">
                    An authoritative trend-following strategy requiring alignment across two time horizons. {cfg.enabled_signals.includes('ema_dual_close') ? 'This variant strictly evaluates at the completed candle close.' : ''}
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3 bg-background/40 border border-border/30 rounded-xl">
                      <div className="text-[9px] font-black text-green uppercase tracking-wider mb-1">Long Entry</div>
                      <div className="text-[10px] font-mono text-text/80">Fast EMA {'>'} Slow EMA</div>
                    </div>
                    <div className="p-3 bg-background/40 border border-border/30 rounded-xl">
                      <div className="text-[9px] font-black text-red uppercase tracking-wider mb-1">Short Entry</div>
                      <div className="text-[10px] font-mono text-text/80">Fast EMA {'<'} Slow EMA</div>
                    </div>
                  </div>
                  <p className="text-[10px] text-dim/70 italic leading-snug border-l-2 border-accent/20 pl-3">
                    Interpreted as a &ldquo;one-way door&rdquo;: if the fast EMA crosses back through the slow EMA, the trend is considered broken and the position is closed.
                  </p>
                </CollapsibleInfoCard>
              )}

            </CollapsibleSection>
            ),

            strategy_exit: (
            <CollapsibleSection
              id="strategy_exit"
              icon={XCircle}
              title="Exit Signals"
              subtitle="Automated early closures"
              isOpen={openSectionId === 'strategy_exit'}
              onToggle={() => setOpenSectionId(openSectionId === 'strategy_exit' ? null : 'strategy_exit')}
            >
              <div className="flex items-start justify-between gap-4 p-3.5 mb-4 bg-surface/40 border border-border/30 rounded-xl hover:border-accent/15 transition-all">
                <CollapsibleHelpTitle
                  title="Exit Logic Override"
                  titleClassName="text-[10px] font-black text-dim uppercase tracking-widest"
                  helpText="Bypass ratcheting/trailing, immediately cancel SL, and drop exit signal delays to 0 when trade profit exceeds exit targets."
                />
                <Toggle
                  value={cfg.exit_signals_override_ratchet || false}
                  onChange={(v) => setField('exit_signals_override_ratchet', v)}
                />
              </div>
              <div className="flex flex-col gap-2 mb-4">
                <div className="flex justify-between items-center gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[10px] font-black text-dim uppercase tracking-widest truncate">Exit Signal Logic</span>
                    <InfoHelpButton
                      open={!!expandedHelpMap.exit_signal_logic}
                      onToggle={() => toggleHelpKey('exit_signal_logic')}
                      label="Exit Signal Logic"
                    />
                  </div>
                  <div className="flex bg-background p-1 rounded-lg border border-border shadow-inner shrink-0">
                    <button type="button" className={cn("px-3 py-1 rounded text-[9px] font-bold uppercase tracking-wider transition-all", (cfg.exit_signal_logic || 'any') === 'any' ? "bg-red text-white shadow-sm" : "text-dim hover:text-text")} onClick={() => setField('exit_signal_logic', 'any')}>ANY</button>
                    <button type="button" className={cn("px-3 py-1 rounded text-[9px] font-bold uppercase tracking-wider transition-all", cfg.exit_signal_logic === 'all' ? "bg-red text-white shadow-sm" : "text-dim hover:text-text")} onClick={() => setField('exit_signal_logic', 'all')}>ALL (AND)</button>
                    <button type="button" className={cn("px-3 py-1 rounded text-[9px] font-bold uppercase tracking-wider transition-all", cfg.exit_signal_logic === 'combo' ? "bg-red text-white shadow-sm" : "text-dim hover:text-text")} onClick={() => setField('exit_signal_logic', 'combo')}>COMBO</button>
                  </div>
                </div>
                {expandedHelpMap.exit_signal_logic && (
                  <InfoDropdownBox>
                    <strong>ANY:</strong> Closes position when any exit signal fires. <strong>ALL (AND):</strong> Requires all selected exit signals to agree. <strong>COMBO:</strong> Closes when all Required (AND) exit signals fire + at least one Optional (ANY) exit signal fires.
                  </InfoDropdownBox>
                )}
              </div>
              <SignalListWithCollapse
                signals={SIGNALS}
                activeSet={new Set(cfg.exit_signals || [])}
                commonSet={new Set(['trigger_candle_exit', 'supertrend', 'engulfing', 'macd_fade', 'noise_band'])}
                renderCard={(signal) => (
                  <ExitSignalCard
                    key={signal[0]}
                    signal={signal}
                    active={(cfg.exit_signals || []).includes(signal[0])}
                    isComboMode={cfg.exit_signal_logic === 'combo'}
                    isRequired={(cfg.required_exit_signals || []).includes(signal[0])}
                    onToggleRequired={handleToggleRequiredExit}
                    layers={(cfg.exit_signals || []).filter(sig => sig === signal[0] || isSignalLayer(sig, signal[0]))}
                    delays={cfg.exit_signal_delays || {}}
                    actions={cfg.exit_signal_actions || {}}
                    timeframes={cfg.signal_timeframes || {}}
                    scanTimeframe={cfg.scan_interval}
                    onToggle={handleToggleExitSignal}
                    onAddLayer={handleAddLayer}
                    onRemoveLayer={handleRemoveLayer}
                    onUpdateLayer={handleUpdateLayer}
                    engulfingMode={cfg.engulfing_mode}
                  />
                )}
              />
            </CollapsibleSection>
            ),

            strategy_whipsaw: (
            <CollapsibleSection
              id="strategy_whipsaw"
              icon={ShieldCheck}
              title="Anti-Whipsaw Re-Entry Gating"
              subtitle="Execution cooldowns between consecutive trades"
              isOpen={openSectionId === 'strategy_whipsaw'}
              onToggle={() => setOpenSectionId(openSectionId === 'strategy_whipsaw' ? null : 'strategy_whipsaw')}
            >
              <div className="flex flex-col gap-4">
                <div className="p-3.5 bg-surface/40 border border-border/30 rounded-xl flex flex-col gap-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {renderField('Anti-Whipsaw Candle Delay', 'anti_whipsaw_candle_delay', 'number', null, {
                      min: 0,
                      max: 20,
                      helpText: "Number of full candles to delay re-entry after an exit or entry on the same symbol (0 = disabled, 1 = default 1-candle delay). Applies to all standard strategy signals."
                    })}
                    {renderField('Anti-Whipsaw Timeframe Delay (min)', 'anti_whipsaw_tf_delay_min', 'number', null, {
                      min: 0,
                      max: 1440,
                      helpText: "Custom time delay (in minutes) after an exit before re-entry is permitted on the symbol. Overrides candle delay if time delay is longer."
                    })}
                    {renderField('Max Anti-Whipsaw Timeframe', 'anti_whipsaw_max_tf', 'text', [
                      { value: '1m', label: '1m' },
                      { value: '3m', label: '3m' },
                      { value: '5m', label: '5m' },
                      { value: '15m', label: '15m' },
                      { value: '30m', label: '30m' },
                      { value: '1h', label: '1h' },
                      { value: '4h', label: '4h (Default - Excludes 1d+ macro)' },
                      { value: '1d', label: '1d' },
                      { value: 'none', label: 'None (No limit)' }
                    ], {
                      helpText: "Maximum signal timeframe evaluated for anti-whipsaw same-candle gating. Signals with larger timeframes (e.g. 1d confirming entry signals) will not lock out re-entries for 24 hours. Default: 4h."
                    })}
                    <div className="flex flex-col gap-1 text-left">
                      <div className="flex items-center gap-1">
                        <label htmlFor="anti-whipsaw-tfs" className="text-[9px] text-dim font-black tracking-widest uppercase">
                          Explicit Timeframes Override
                        </label>
                        <InfoHelpButton
                          open={!!expandedHelpMap.anti_whipsaw_tfs}
                          onToggle={() => toggleHelpKey('anti_whipsaw_tfs')}
                          label="Explicit Timeframes Override"
                        />
                      </div>
                      <ListInput
                        id="anti-whipsaw-tfs"
                        placeholder="e.g. 1m, 1h (leave empty for auto)"
                        value={cfg.anti_whipsaw_timeframes}
                        onChange={(val) => setField('anti_whipsaw_timeframes', val)}
                      />
                      {expandedHelpMap.anti_whipsaw_tfs && (
                        <InfoDropdownBox>Comma-separated timeframes to explicitly enforce whipsaw cooldowns on. Leave empty for automatic detection capped by Max Timeframe.</InfoDropdownBox>
                      )}
                    </div>
                  </div>
                  <div className="flex items-start justify-between gap-3 pt-2 border-t border-border/20">
                    <CollapsibleHelpTitle
                      title="Per-Strategy Cooldown Isolation"
                      titleClassName="text-[10px] font-black text-text uppercase tracking-widest"
                      helpText={'When enabled (default), anti-whipsaw cooldowns apply strictly within this strategy or variant so one strategy never blocks another. Signals above Max Timeframe (e.g. 1d macro) are excluded; Knife Catch trades can bypass via "Allow Knife Re-entry".'}
                    />
                    <Toggle value={cfg.anti_whipsaw_per_strategy !== false} onChange={(v) => setField('anti_whipsaw_per_strategy', v)} />
                  </div>
                  <div className="flex items-start justify-between gap-3 pt-2 border-t border-border/20">
                    <CollapsibleHelpTitle
                      title="Trigger Cooldown After Stop-Loss Only"
                      titleClassName="text-[10px] font-black text-text uppercase tracking-widest"
                      helpText="Optional: when enabled, the candle re-entry cooldown (e.g. 6 candles) activates only after a Stop-Loss exit, allowing immediate re-entry after Take-Profit exits."
                    />
                    <Toggle value={!!cfg.anti_whipsaw_sl_only} onChange={(v) => setField('anti_whipsaw_sl_only', v)} />
                  </div>
                </div>
              </div>
            </CollapsibleSection>
            ),

            strategy_knife: (
            <CollapsibleSection
              id="strategy_knife"
              icon={Zap}
              title="Knife Catch & Risk Bypass"
              subtitle="Velocity ROC trailing, auto-ratchet & gating bypass"
              isOpen={openSectionId === 'strategy_knife'}
              onToggle={() => setOpenSectionId(openSectionId === 'strategy_knife' ? null : 'strategy_knife')}
            >
              <div className="flex flex-col gap-4">
                <div className="p-3.5 bg-amber/5 border border-amber/20 rounded-2xl flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-amber/10 flex items-center justify-center text-amber shrink-0">
                        <Zap size={16} />
                      </div>
                      <span className="text-xs font-bold truncate">Knife Trailing Stop</span>
                      <InfoHelpButton
                        open={!!expandedHelpMap.knife_trailing_toggle}
                        onToggle={() => toggleHelpKey('knife_trailing_toggle')}
                        label="Knife Trailing Stop"
                      />
                    </div>
                    <Toggle value={cfg.knife_trailing_enabled !== false} onChange={(v) => setField('knife_trailing_enabled', v)} color="bg-amber" />
                  </div>
                  {expandedHelpMap.knife_trailing_toggle && (
                    <InfoDropdownBox>High-frequency velocity ROC trailing stop applied specifically to Knife Catch burst entries.</InfoDropdownBox>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {renderField('Knife Trailing Distance (%)', 'knife_trailing_distance_pct', 'number', null, {
                    min: 0.1,
                    max: 10,
                    step: 0.1,
                    helpText: "Dynamic trailing distance (%) applied strictly to high-velocity Knife Catch trades on fast ticks."
                  })}
                  {renderField('Auto-Ratchet Breakeven (RR)', 'knife_auto_ratchet_be_rr', 'number', null, {
                    min: 0.1,
                    max: 10,
                    step: 0.1,
                    helpText: "Target R:R threshold where Stop Loss instantly ratchets to Breakeven (0.0R) upon price crossing velocity threshold."
                  })}
                  {renderField('Auto-Ratchet Lock Profit (RR)', 'knife_auto_ratchet_lock_rr', 'number', null, {
                    min: 0.1,
                    max: 10,
                    step: 0.1,
                    helpText: "Target R:R threshold where Stop Loss instantly ratchets to Lock Profit (0.5R or configured) upon price expansion."
                  })}
                </div>

                <div className="pt-4 border-t border-border/40 flex flex-col gap-3">
                  <div className="p-3.5 bg-surface/40 border border-border/30 rounded-xl flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-3">
                      <CollapsibleHelpTitle
                        title="Allow Knife Re-entry (Bypass)"
                        icon={Zap}
                        titleClassName="text-[10px] font-black text-amber uppercase tracking-widest"
                        helpText="If a trade was closed by Knife Catch engine, allow re-entering the symbol in the same candle provided the candidate is still a Knife Catch trade."
                      />
                      <Toggle value={cfg.anti_whipsaw_allow_knife === true} onChange={(v) => setField('anti_whipsaw_allow_knife', v)} color="bg-amber" />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-border/20">
                      {renderField('Anti-Whipsaw Candle Delay', 'anti_whipsaw_candle_delay', 'number', null, {
                        min: 0,
                        max: 20,
                        helpText: "Number of full candles to delay re-entry after an exit or entry on the same symbol (0 = disabled, 1 = default 1-candle delay)."
                      })}
                      {renderField('Anti-Whipsaw Timeframe Delay (min)', 'anti_whipsaw_tf_delay_min', 'number', null, {
                        min: 0,
                        max: 1440,
                        helpText: "Custom time delay (in minutes) after an exit before re-entry is permitted. Overrides candle delay if time delay is longer."
                      })}
                    </div>
                  </div>

                  <div className="flex items-start justify-between gap-3 p-3.5 bg-surface/40 border border-border/30 rounded-xl hover:border-amber/20 transition-all">
                    <CollapsibleHelpTitle
                      title="Allow 1 Knife Trade When Gated"
                      icon={Zap}
                      titleClassName="text-[10px] font-black text-amber uppercase tracking-widest"
                      helpText="Allow entering up to 1 Knife Catch trade even when strategy gating is active (e.g. max open trades, SL guard, or rolling period limits), provided 0 active knife trades exist."
                    />
                    <Toggle value={cfg.allow_knife_when_gated === true} onChange={(v) => setField('allow_knife_when_gated', v)} color="bg-amber" />
                  </div>
                </div>
              </div>
            </CollapsibleSection>
            ),

            strategy_timeframes: (
            <CollapsibleSection
              id="strategy_timeframes"
              icon={Clock}
              title="Multi-Timeframe Overrides"
              subtitle="Signal-specific timeframe overlays"
              isOpen={openSectionId === 'strategy_timeframes'}
              onToggle={() => setOpenSectionId(openSectionId === 'strategy_timeframes' ? null : 'strategy_timeframes')}
            >
              {(() => {
                const activeEntrySignals = cfg.enabled_signals || [];
                const activeExitSignals = cfg.exit_signals || [];
                const allActiveSignals = Array.from(new Set([...activeEntrySignals, ...activeExitSignals]));

                if (allActiveSignals.length === 0) {
                  return (
                    <div className="flex flex-col items-center justify-center p-5 text-center border border-dashed border-border rounded-2xl bg-surface/30 gap-2">
                      <div className="flex items-center gap-1.5">
                        <Clock className="text-dim opacity-50" size={16} />
                        <span className="text-[10px] text-dim font-bold uppercase tracking-wider">No Active Signals</span>
                        <InfoHelpButton
                          open={!!expandedHelpMap.mtf_empty}
                          onToggle={() => toggleHelpKey('mtf_empty')}
                          label="Multi-Timeframe Overrides"
                        />
                      </div>
                      {expandedHelpMap.mtf_empty && (
                        <InfoDropdownBox className="max-w-xs">Enable Entry or Exit signals above to configure custom timeframe overrides for them.</InfoDropdownBox>
                      )}
                    </div>
                  );
                }

                return (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {allActiveSignals.map((signalKey) => {
                      const sigInfo = SIGNALS.find(s => s[0] === signalKey);
                      const label = sigInfo ? sigInfo[1] : signalKey;

                      const isEntry = activeEntrySignals.includes(signalKey);
                      const isExit = activeExitSignals.includes(signalKey);

                      let usage = '';
                      if (isEntry && isExit) usage = 'Entry & Exit';
                      else if (isEntry) usage = 'Entry Only';
                      else if (isExit) usage = 'Exit Only';

                      const value = (cfg.signal_timeframes || {})[signalKey];

                      return (
                        <div key={signalKey} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-surface border border-border rounded-xl hover:border-border-hover transition-all">
                          <div className="flex flex-col items-start text-left">
                            <span className="text-xs font-bold text-text">{label}</span>
                            <span className="text-[9px] text-accent font-black tracking-wider uppercase mt-0.5">{usage}</span>
                          </div>
                          <div className="relative flex items-center">
                            <select
                              value={value || 'default'}
                              aria-label={`Timeframe override for ${label}`}
                              onChange={(e) => {
                                const val = e.target.value;
                                const current = cfg.signal_timeframes || {};
                                const updated = { ...current };
                                if (val === 'default') {
                                  updated[signalKey] = 'default';
                                } else {
                                  updated[signalKey] = val;
                                }
                                setField('signal_timeframes', updated);
                              }}
                              className="bg-background border border-border rounded-lg pl-2.5 pr-7 py-1 text-xs font-bold text-text focus:border-accent outline-none appearance-none cursor-pointer transition-all hover:border-border-hover min-h-[32px] h-8 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                            >
                              <option value="default">Default ({cfg.scan_interval || 'Default'})</option>
                              <option value="1m">1m</option>
                              <option value="3m">3m</option>
                              <option value="5m">5m</option>
                              <option value="15m">15m</option>
                              <option value="30m">30m</option>
                              <option value="1h">1h</option>
                              <option value="4h">4h</option>
                              <option value="1d">1d</option>
                            </select>
                            <div className="absolute right-2.5 pointer-events-none text-dim">
                              <ChevronDown size={12} />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </CollapsibleSection>
            ),
            })}
          </div>
  );
}

export default StrategyTab;
