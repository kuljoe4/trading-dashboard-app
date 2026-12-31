import React from 'react'
import { motion } from 'framer-motion'
import { Activity, ArrowRight, ClipboardPaste, Clock, Copy, LayoutGrid, Plus, ShieldCheck, Target, Trash2, Zap } from 'lucide-react'
import { cn, Tooltip } from '../../ui/primitives'
import { SmoothHeightContainer } from '../../ui/SmoothMotion'
import { CONFIG_LIMITS } from '../../../constants/configLimits'
import { fmtUSD } from '../configConstants'
import { formatTakeProfitDescriptor } from '../../../utils/strategySummary.js'
import {
  CollapsibleHelpTitle,
  CollapsibleInfoCard,
  CollapsibleSection,
  InfoDropdownBox,
  InfoHelpButton,
  OptimizationPanel,
  Toggle,
} from '../ConfigPrimitives'

export function RiskTab({
  addAlert,
  cfg,
  expandedHelpMap,
  getSectionErrorInfo,
  handleSortMilestones,
  hasUserLocalOverrideRef,
  lifetimeAnalytics,
  openSectionId,
  orderSectionEntries,
  renderField,
  riskAmount,
  sequence,
  setCfg,
  setField,
  setHasPendingSessionChanges,
  setIsDirty,
  setOpenSectionId,
  suppressDraftSaveRef,
  toggleHelpKey,
}) {
  return (
          <div
            id="config-panel-risk"
            role="tabpanel"
            aria-labelledby="config-tab-risk"
            className="flex flex-col gap-4 lg:gap-6 animate-in fade-in duration-300"
          >
            {orderSectionEntries('risk', {
            risk_guards: (
            <CollapsibleSection
              id="risk_guards"
              icon={ShieldCheck}
              title="Capital Guards"
              subtitle="Global safety limits"
              isOpen={openSectionId === 'risk_guards'}
              onToggle={() => setOpenSectionId(openSectionId === 'risk_guards' ? null : 'risk_guards')}
              {...getSectionErrorInfo('risk_guards')}
            >
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-5">
                {renderField('Risk % Per Trade', 'risk_pct_per_trade', 'number', null, { min: CONFIG_LIMITS.RISK_PER_TRADE_MIN, max: CONFIG_LIMITS.RISK_PER_TRADE_MAX, step: 0.1 })}
                {renderField('Max Total Risk %', 'max_total_risk_pct', 'number', null, { min: CONFIG_LIMITS.MAX_TOTAL_RISK_MIN, max: CONFIG_LIMITS.MAX_TOTAL_RISK_MAX })}
                {renderField('Max Open Trades', 'max_open_trades', 'number', null, { min: CONFIG_LIMITS.MAX_OPEN_TRADES_MIN })}
                {renderField('SL Guard (USDT)', 'total_sl_guard_usdt', 'number', null, { min: 0 })}
                {renderField('Slippage warning (%)', 'slippage_warning_threshold', 'number', null, {
                  min: 0,
                  max: 100,
                  step: 0.1,
                  wrapperClassName: 'col-span-2 sm:col-span-1',
                  helpText: "Warn when execution slippage exceeds this percentage. Invalid legacy values must be corrected before saving; this does not change the separate abort threshold."
                })}
                {renderField('Max Fee Drag (% of 1R)', 'max_fee_drag_pct', 'number', null, {
                  min: 0,
                  max: 50,
                  step: 0.5,
                  placeholder: '5',
                  wrapperClassName: 'col-span-2 sm:col-span-1',
                  helpText: "Skips entries when estimated 0.08% round-trip taker fee exceeds this % of 1R risk (5% requires SL distance ≥ 1.60%). Increase (e.g. 25%) for tight stops or set 0 to disable."
                })}
              </div>

              <div className="p-3 sm:p-4 my-4 bg-surface/40 border border-border/30 rounded-xl hover:border-accent/15 transition-all flex flex-col gap-3.5 sm:gap-4">
                <CollapsibleHelpTitle
                  title="Est. P&L Risk Release"
                  titleClassName="text-[10px] font-black text-dim uppercase tracking-widest"
                  helpText="Release risk lock (risk_usdt = 0) when active estimated P&L reaches a configured USDT or R:R floor, even before the physical stop-loss ratchets."
                  action={
                    <Toggle
                      value={cfg.release_risk_on_est_pnl_be || false}
                      onChange={(v) => setField('release_risk_on_est_pnl_be', v)}
                    />
                  }
                />

                {cfg.release_risk_on_est_pnl_be && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4 pt-2 border-t border-border/20">
                    {renderField('Threshold Unit', 'release_risk_est_pnl_mode', 'text', [
                      { value: 'usdt', label: 'USDT value' },
                      { value: 'rr', label: 'Risk:Reward (R)' },
                    ], { helpText: 'Compare the estimated exit floor as absolute USDT or as a multiple of immutable initial trade risk.' })}
                    {cfg.release_risk_est_pnl_mode === 'rr'
                      ? renderField('Min Estimated R:R', 'release_risk_est_pnl_min_rr', 'number', null, {
                          min: -1000,
                          max: 1000,
                          step: 0.1,
                          inputMode: 'text',
                          placeholder: '0',
                          helpText: 'Estimated P&L divided by initial trade risk. For example, 0.5 releases at +0.5R.'
                        })
                      : renderField('Min Est. P&L (USDT)', 'release_risk_est_pnl_min_usdt', 'number', null, {
                          min: -100000,
                          max: 100000,
                          step: 0.5,
                          inputMode: 'text',
                          placeholder: '0',
                          helpText: 'Use 0 for breakeven, a positive value for a profit buffer, or a negative value to release earlier.'
                        })}
                  </div>
                )}
              </div>

              {/* Dynamic Auto-Adjust Max Open Trades on Zero Risk */}
              <div className="p-3 sm:p-4 my-4 bg-surface/40 border border-border/30 rounded-xl flex flex-col gap-3.5 sm:gap-4">
                <CollapsibleHelpTitle
                  title="Auto-Adjust Max Open Trades (Zero Risk)"
                  icon={Zap}
                  titleClassName="text-[10px] font-black text-dim uppercase tracking-widest"
                  helpText="Dynamically step up max allowed trades when strategy active risk reaches 0 (all open positions risk-protected). Step down when active risk is re-locked."
                  action={
                    <Toggle
                      value={cfg.auto_adjust_max_trades_enabled || false}
                      onChange={(v) => setField('auto_adjust_max_trades_enabled', v)}
                    />
                  }
                />

                {cfg.auto_adjust_max_trades_enabled && (
                  <div className="grid grid-cols-3 gap-4 pt-2 border-t border-border/20">
                    {renderField('Min Limit', 'auto_adjust_max_trades_min', 'number', null, { min: 1, max: 20 })}
                    {renderField('Max Limit', 'auto_adjust_max_trades_max', 'number', null, { min: 1, max: 50 })}
                    {renderField('Step Size', 'auto_adjust_max_trades_step', 'number', null, { min: 1, max: 5 })}
                  </div>
                )}
              </div>

              <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-4 bg-accent/5 border border-accent/20 rounded-2xl flex justify-between items-center">
                  <div className="flex flex-col">
                    <span className="text-[9px] text-dim uppercase font-bold tracking-widest mb-1">Target Risk</span>
                    <span className="text-sm font-bold font-mono text-amber">{fmtUSD(riskAmount)} <span className="text-[10px] opacity-60 font-medium">USD</span></span>
                  </div>
                  <div className="flex flex-col text-right">
                    <span className="text-[9px] text-dim uppercase font-bold tracking-widest mb-1">Return Goal</span>
                    {(() => {
                      const tpInfo = formatTakeProfitDescriptor(cfg);
                      return (
                        <span className="text-sm font-bold font-mono text-accent">
                          {tpInfo.valueText}{' '}
                          <span className="text-[10px] opacity-60 font-medium">{tpInfo.shortLabel.toUpperCase()}</span>
                        </span>
                      );
                    })()}
                  </div>
                </div>

                <div className={cn(
                  "p-3.5 border rounded-2xl flex flex-col justify-center gap-2",
                  cfg.auto_scale_min_notional !== false && (riskAmount / ((cfg.sl_distance_pct || 0.8) / 100)) < 5.05
                    ? "bg-amber/5 border-amber/20 shadow-[0_0_20px_rgba(245,166,35,0.05)]"
                    : "bg-background/40 border-border/40"
                )}>
                  <div className="flex justify-between items-center gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[9px] text-dim uppercase font-bold tracking-widest truncate">Min Notional Guard</span>
                      <span className="text-[8px] text-accent font-bold uppercase tracking-tight shrink-0">$5.05</span>
                      <InfoHelpButton
                        open={!!expandedHelpMap.risk_min_notional}
                        onToggle={() => toggleHelpKey('risk_min_notional')}
                        label="Min Notional Guard"
                      />
                    </div>
                    <Toggle value={cfg.auto_scale_min_notional !== false} onChange={(v) => setField('auto_scale_min_notional', v)} color="bg-accent" />
                  </div>
                  <div className={cn(cfg.auto_scale_min_notional !== false ? "block" : "hidden")}>
                    {renderField('Max Scaled Risk Overshoot (Multiplier)', 'auto_scale_max_overshoot', 'number', null, { min: 1.0, max: 3.0, step: 0.1 })}
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className={cn(
                      "text-sm font-bold font-mono transition-colors",
                      cfg.auto_scale_min_notional !== false && (riskAmount / ((cfg.sl_distance_pct || 0.8) / 100)) < 5.05 ? "text-amber" : "text-text"
                    )}>
                      {fmtUSD(cfg.auto_scale_min_notional !== false ? Math.max(5.05, riskAmount / ((cfg.sl_distance_pct || 0.8) / 100)) : (riskAmount / ((cfg.sl_distance_pct || 0.8) / 100)))}
                      <span className="text-[9px] ml-1.5 opacity-40 font-medium uppercase tracking-tight">Execution</span>
                    </span>
                    {(cfg.auto_scale_min_notional !== false && (riskAmount / ((cfg.sl_distance_pct || 0.8) / 100)) < 5.05) && (
                      <span className="text-[8px] px-1.5 py-0.5 bg-amber text-black font-black rounded-sm uppercase">Auto-Scaled</span>
                    )}
                  </div>
                  {expandedHelpMap.risk_min_notional && (
                    <InfoDropdownBox className="flex flex-col gap-1">
                      <span>Binance Futures requires a minimum position size of $5.00 + $0.05 buffer ($5.05).</span>
                      <span className="font-mono text-text/80">
                        Math: {fmtUSD(riskAmount)} Target Risk / {Number(cfg.sl_distance_pct || 0.8).toFixed(1)}% SL = {fmtUSD(riskAmount / ((cfg.sl_distance_pct || 0.8) / 100))} Notional
                      </span>
                      <span className="text-accent font-bold">
                        {cfg.auto_scale_min_notional === false ? 'Scaling disabled (orders < $5 may fail).' : (riskAmount / ((cfg.sl_distance_pct || 0.8) / 100)) < 5.05 ? 'Scaling up to meet exchange minimum.' : 'Threshold met, using precise sizing.'}
                      </span>
                    </InfoDropdownBox>
                  )}
                </div>

                <div className={cn(
                  "p-3.5 border rounded-2xl flex flex-col justify-center gap-2",
                  cfg.auto_scale_min_notional === false && cfg.risk_hardening_enabled
                    ? "bg-red/5 border-red/20 shadow-[0_0_20px_rgba(239,68,68,0.05)]"
                    : "bg-background/40 border-border/40",
                  cfg.auto_scale_min_notional !== false && "opacity-40 grayscale grayscale-[50%]"
                )}>
                  <div className="flex justify-between items-center gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[9px] text-dim uppercase font-bold tracking-widest truncate">Risk Hardening</span>
                      <InfoHelpButton
                        open={!!expandedHelpMap.risk_hardening}
                        onToggle={() => toggleHelpKey('risk_hardening')}
                        label="Risk Hardening"
                      />
                    </div>
                    <Toggle
                      value={cfg.risk_hardening_enabled === true}
                      onChange={(v) => setField('risk_hardening_enabled', v)}
                      color="bg-red"
                    />
                  </div>
                  <div className={cn(cfg.risk_hardening_enabled ? "block" : "hidden")}>
                    {renderField('Max Single Trade Risk (%)', 'max_single_trade_risk_pct', 'number', null, { min: 0.1, max: 100, step: 0.5 })}
                  </div>
                  {expandedHelpMap.risk_hardening && (
                    <InfoDropdownBox>
                      {cfg.auto_scale_min_notional !== false
                        ? 'Small Account Guard: Only active when Auto-Scale Min Notional is OFF.'
                        : cfg.risk_hardening_enabled
                        ? `Protects small accounts from $5.00 exchange minimum overshoot. Trades will be rejected if they force > ${cfg.max_single_trade_risk_pct}% account risk.`
                        : 'Protects small accounts when Auto-Scale is OFF. Currently disabled — small accounts may take oversized exposure.'}
                    </InfoDropdownBox>
                  )}
                </div>
              </div>

              <CollapsibleInfoCard title="Sizing Guide" icon={Target}>
                 <div className="flex flex-col gap-2">
                    <p className="text-[10px] text-dim leading-relaxed font-medium">
                       Position size (Qty) is derived from <span className="text-text font-bold">Target Risk $ / SL Distance</span>.
                    </p>
                    <div className="bg-background/40 p-2.5 rounded-lg border border-border/30">
                       <div className="flex items-center gap-1.5 mb-1.5">
                          <Zap size={10} className="text-accent" />
                          <span className="text-[9px] text-accent font-black uppercase tracking-widest">Scaling Example</span>
                       </div>
                       <p className="text-[10px] font-mono text-dim leading-tight">
                          $0.10 risk @ 5% SL = $2.00 notional.<br/>
                          <span className={cn(cfg.auto_scale_min_notional === false ? "text-red" : "text-amber", "font-bold")}>
                            {cfg.auto_scale_min_notional === false ? "→ Exchange will REJECT order" : "→ Engine scales entry to $5.05"}
                          </span>
                       </p>
                    </div>
                    <p className="text-[9px] text-dim/60 italic leading-snug">
                       Tight SLs or higher Risk % result in larger positions. Wide SLs or low Risk % result in smaller positions. The engine protects you from exchange rejections by enforcing the $5.05 minimum.
                    </p>
                 </div>
              </CollapsibleInfoCard>

              {(cfg.tp_mode === 'exp_rr_seq' || cfg.tp_mode === 'exp_rr_seq_switch') && (
                <div className="flex flex-col gap-2 mt-6 bg-background/50 p-5 rounded-2xl border border-border/40 shadow-inner">
                  {cfg.tp_mode === 'exp_rr_seq_switch' && (
                    <div className="mb-4 grid grid-cols-2 gap-4 pb-4 border-b border-border/30">
                      {renderField('Peak RR Switch Threshold', 'peak_rr_switch_threshold', 'number', null, { min: 0.1, step: 0.1, tooltip: 'When an active trade reaches this peak RR, all new trades will switch to the alternative guards.' })}
                      {renderField('Peak RR Switch Count', 'peak_rr_switch_count', 'number', null, { min: 1, step: 1, tooltip: 'How many times the strategy must hit the threshold to activate the switch.' })}
                      {renderField('Switched SL Distance %', 'switched_sl_distance_pct', 'number', null, { min: 0.1, step: 0.1, max: 10, tooltip: 'If set, overrides the strategy SL distance % (when using High/Low or fallback Stop Loss) after the switch condition is met. Leave blank to retain default.' })}
                    </div>
                  )}
                  <div className="flex justify-between items-center text-[10px] text-dim font-bold uppercase tracking-widest mb-3 px-1">
                    <div className="flex items-center gap-2">
                      <span>{cfg.tp_mode === 'exp_rr_seq_switch' ? 'Primary RR Milestone (Target)' : 'RR Milestone (Target)'}</span>
                      <span>→ Adjust SL (R)</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Tooltip content="Copy Milestones to Clipboard">
                        <button
                          type="button"
                          onClick={() => {
                            const l = Array.isArray(cfg.live_rr_sequence) ? cfg.live_rr_sequence : [1.0, 2.0, 4.0];
                            const ex = Array.isArray(cfg.exit_rr_sequence) ? cfg.exit_rr_sequence : [0.0, 1.0, 2.0];
                            let text = l.map((trig, idx) => `${trig} -> ${ex[idx] ?? 0}`).join('\n');

                            if (cfg.tp_mode === 'exp_rr_seq_switch') {
                              const swL = Array.isArray(cfg.switched_live_rr_sequence) ? cfg.switched_live_rr_sequence : [1.0, 2.0, 3.0];
                              const swEx = Array.isArray(cfg.switched_exit_rr_sequence) ? cfg.switched_exit_rr_sequence : [0.0, 1.0, 1.5];
                              const swText = swL.map((trig, idx) => `${trig} -> ${swEx[idx] ?? 0}`).join('\n');
                              text = `Baseline:\n${text}\n\nSwitched:\n${swText}`;
                            }

                            navigator.clipboard.writeText(text);
                            addAlert({ level: 'info', title: 'Milestones Copied', message: 'RR Milestones copied to clipboard.' });
                          }}
                          className="px-2 py-1 bg-surface border border-border/60 hover:border-accent/40 rounded text-[9px] font-black uppercase text-dim hover:text-accent flex items-center gap-1 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none"
                          aria-label="Copy Milestones to Clipboard"
                        >
                          <Copy size={10} /> Copy
                        </button>
                      </Tooltip>
                      <Tooltip content="Paste Milestones (e.g., 1 -> 0, 2 -> 1, 4 -> 2)">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const text = await navigator.clipboard.readText();
                              if (!text) return;
                              const lines = text.split(/[\r\n]+/);

                              const parsedBase = [];
                              const parsedSwitched = [];
                              let currentTarget = parsedBase;

                              lines.forEach(line => {
                                const trimmed = line.trim();
                                if (!trimmed) return;

                                if (trimmed.toLowerCase().includes('baseline:')) {
                                  currentTarget = parsedBase;
                                  return;
                                }
                                if (trimmed.toLowerCase().includes('switched:')) {
                                  currentTarget = parsedSwitched;
                                  return;
                                }

                                if (trimmed.includes('->') || trimmed.includes(':') || trimmed.includes(',')) {
                                  const parts = trimmed.split(/->|:|,/);
                                  const trig = parseFloat(parts[0]);
                                  const ex = parseFloat(parts[1] ?? '0');
                                  if (!isNaN(trig)) {
                                    currentTarget.push({ trigger: trig, exit: isNaN(ex) ? 0 : ex });
                                  }
                                } else {
                                  const val = parseFloat(trimmed);
                                  if (!isNaN(val)) {
                                    currentTarget.push({ trigger: val, exit: Math.max(0, val - 1) });
                                  }
                                }
                              });

                              if (parsedBase.length > 0 || parsedSwitched.length > 0) {
                                parsedBase.sort((a, b) => a.trigger - b.trigger);
                                parsedSwitched.sort((a, b) => a.trigger - b.trigger);

                                setCfg(prev => {
                                  const nextState = { ...prev };
                                  if (parsedBase.length > 0) {
                                    nextState.live_rr_sequence = parsedBase.map(p => p.trigger);
                                    nextState.exit_rr_sequence = parsedBase.map(p => p.exit);
                                  }
                                  if (parsedSwitched.length > 0) {
                                    nextState.switched_live_rr_sequence = parsedSwitched.map(p => p.trigger);
                                    nextState.switched_exit_rr_sequence = parsedSwitched.map(p => p.exit);
                                  }
                                  return nextState;
                                });
                                addAlert({ level: 'success', title: 'Milestones Imported', message: `Imported ${parsedBase.length} base and ${parsedSwitched.length} switched milestones.` });
                              }
                            } catch (err) {
                              addAlert({ level: 'warn', title: 'Paste Failed', message: 'Could not read clipboard. Please grant permission or check input.' });
                            }
                          }}
                          className="px-2 py-1 bg-surface border border-border/60 hover:border-accent/40 rounded text-[9px] font-black uppercase text-dim hover:text-accent flex items-center gap-1 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none"
                          aria-label="Paste Milestones from Clipboard"
                        >
                          <ClipboardPaste size={10} /> Paste
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                  {sequence.map(([live, exit], i) => (
                    <div key={i} className="flex items-center gap-3">
                      <div className="relative flex-1">
                        <input type="number" inputMode="decimal" step="0.1" value={live} onChange={(e) => {
                          const next = [...(Array.isArray(cfg.live_rr_sequence) ? cfg.live_rr_sequence : [1.0, 2.0, 4.0])];
                          next[i] = Number(e.target.value);
                          setField('live_rr_sequence', next);
                        }} onBlur={handleSortMilestones} className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pr-6" />
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-dim/40">R</span>
                      </div>
                      <ArrowRight size={13} className="text-dim/20 shrink-0" />
                      <div className="relative flex-1">
                        <input type="number" inputMode="decimal" step="0.1" value={exit} onChange={(e) => {
                          const next = [...(Array.isArray(cfg.exit_rr_sequence) ? cfg.exit_rr_sequence : [0.0, 1.0, 2.0])];
                          next[i] = Number(e.target.value);
                          setField('exit_rr_sequence', next);
                        }} onBlur={handleSortMilestones} className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pr-6" />
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-dim/40">R</span>
                      </div>
                      <Tooltip content="Remove Milestone">
                        <button type="button" onClick={() => {
                          const nextL = [...(cfg.live_rr_sequence || [])];
                          const nextE = [...(cfg.exit_rr_sequence || [])];
                          nextL.splice(i, 1);
                          nextE.splice(i, 1);
                          setCfg(prev => ({ ...prev, live_rr_sequence: nextL, exit_rr_sequence: nextE }));
                        }} aria-label="Remove Milestone" className="p-1.5 text-dim hover:text-red transition-colors rounded-lg hover:bg-red/5"><Trash2 size={14} /></button>
                      </Tooltip>
                    </div>
                  ))}
                  <button type="button" onClick={() => {
                    const nextL = [...(Array.isArray(cfg.live_rr_sequence) ? cfg.live_rr_sequence : [1.0, 2.0, 4.0]), 5.0];
                    const nextE = [...(Array.isArray(cfg.exit_rr_sequence) ? cfg.exit_rr_sequence : [0.0, 1.0, 2.0]), 3.0];
                    const pairs = nextL.map((trigger, idx) => ({
                      trigger: Number(trigger || 0),
                      exit: Number(nextE[idx] || 0)
                    }));
                    pairs.sort((a, b) => a.trigger - b.trigger);
                    setCfg(prev => ({
                      ...prev,
                      live_rr_sequence: pairs.map(p => p.trigger),
                      exit_rr_sequence: pairs.map(p => p.exit)
                    }));
                  }} className="w-full py-2 border border-dashed border-border rounded-lg text-[10px] font-bold uppercase tracking-widest text-dim hover:text-accent hover:border-accent/40 hover:bg-accent/5 transition-all mt-2 group flex items-center justify-center gap-2"><Plus size={13} className="group-hover:scale-110 transition-transform" /> Add RR Milestone</button>

                  {cfg.tp_mode === 'exp_rr_seq_switch' && (
                    <div className="mt-4 pt-4 border-t border-border/30">
                      <div className="flex justify-between items-center text-[10px] text-dim font-bold uppercase tracking-widest mb-3 px-1">
                        <div className="flex items-center gap-2">
                          <span>Switched RR Milestone (Target)</span>
                          <span>→ Adjust SL (R)</span>
                        </div>
                      </div>

                      {(() => {
                        const swSeq = [];
                        const liveSw = Array.isArray(cfg.switched_live_rr_sequence) ? cfg.switched_live_rr_sequence : [1.0, 2.0, 3.0];
                        const exitSw = Array.isArray(cfg.switched_exit_rr_sequence) ? cfg.switched_exit_rr_sequence : [0.0, 1.0, 1.5];
                        for (let i = 0; i < liveSw.length; i++) {
                          swSeq.push([liveSw[i], exitSw[i] !== undefined ? exitSw[i] : 0]);
                        }

                        const handleSortSwitchedMilestones = () => {
                          const pairs = swSeq.map(([trigger, exit]) => ({ trigger, exit }));
                          pairs.sort((a, b) => a.trigger - b.trigger);
                          setCfg(prev => ({
                            ...prev,
                            switched_live_rr_sequence: pairs.map(p => p.trigger),
                            switched_exit_rr_sequence: pairs.map(p => p.exit)
                          }));
                        };

                        return (
                          <div className="flex flex-col gap-2">
                            {swSeq.map(([live, exit], i) => (
                              <div key={i} className="flex items-center gap-3">
                                <div className="relative flex-1">
                                  <input type="number" inputMode="decimal" step="0.1" value={live} onChange={(e) => {
                                    const next = [...liveSw];
                                    next[i] = Number(e.target.value);
                                    setField('switched_live_rr_sequence', next);
                                  }} onBlur={handleSortSwitchedMilestones} className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pr-6" />
                                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-dim/40">R</span>
                                </div>
                                <ArrowRight size={13} className="text-dim/20 shrink-0" />
                                <div className="relative flex-1">
                                  <input type="number" inputMode="decimal" step="0.1" value={exit} onChange={(e) => {
                                    const next = [...exitSw];
                                    next[i] = Number(e.target.value);
                                    setField('switched_exit_rr_sequence', next);
                                  }} onBlur={handleSortSwitchedMilestones} className="w-full bg-surface border border-border rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-mono text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pr-6" />
                                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-dim/40">R</span>
                                </div>
                                <Tooltip content="Remove Switched Milestone">
                                  <button type="button" onClick={() => {
                                    const nextL = [...liveSw];
                                    const nextE = [...exitSw];
                                    nextL.splice(i, 1);
                                    nextE.splice(i, 1);
                                    setCfg(prev => ({ ...prev, switched_live_rr_sequence: nextL, switched_exit_rr_sequence: nextE }));
                                  }} aria-label="Remove Switched Milestone" className="p-1.5 text-dim hover:text-red transition-colors rounded-lg hover:bg-red/5"><Trash2 size={14} /></button>
                                </Tooltip>
                              </div>
                            ))}
                            <button type="button" onClick={() => {
                              const nextL = [...liveSw, 5.0];
                              const nextE = [...exitSw, 3.0];
                              const pairs = nextL.map((trigger, idx) => ({
                                trigger: Number(trigger || 0),
                                exit: Number(nextE[idx] || 0)
                              }));
                              pairs.sort((a, b) => a.trigger - b.trigger);
                              setCfg(prev => ({
                                ...prev,
                                switched_live_rr_sequence: pairs.map(p => p.trigger),
                                switched_exit_rr_sequence: pairs.map(p => p.exit)
                              }));
                            }} className="w-full py-2 border border-dashed border-border rounded-lg text-[10px] font-bold uppercase tracking-widest text-dim hover:text-accent hover:border-accent/40 hover:bg-accent/5 transition-all mt-2 group flex items-center justify-center gap-2"><Plus size={13} className="group-hover:scale-110 transition-transform" /> Add Switched RR Milestone</button>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              )}
            </CollapsibleSection>
            ),

            risk_martingale: (() => {
              const activeRiskMode = cfg.risk_scaling_mode || (cfg.martingale_enabled === true ? 'martingale' : 'fixed');
              const baseRisk = Math.max(0.1, Number(cfg.risk_pct_per_trade) || 1.0);
              const baseMaxTotalRisk = Math.max(0.1, Math.min(100, Number(cfg.max_total_risk_pct) || 5.0));
              const scaleMaxTotalRisk = cfg.adaptive_scale_max_total_risk !== false;
              const calcStepMaxRisk = (m, r) => (
                scaleMaxTotalRisk ? Math.min(100, Math.max(r, baseMaxTotalRisk * m)) : baseMaxTotalRisk
              );
              const setRiskScalingMode = (nextMode) => {
                hasUserLocalOverrideRef.current = true;
                suppressDraftSaveRef.current = false;
                setIsDirty(true);
                setHasPendingSessionChanges(true);
                setCfg((prev) => ({
                  ...prev,
                  risk_scaling_mode: nextMode,
                  martingale_enabled: nextMode === 'martingale',
                }));
              };

              // Live 5-step risk ladder preview for instant operator clarity
              const previewSteps = (() => {
                if (activeRiskMode === 'martingale') {
                  const mult = Number(cfg.martingale_multiplier) || 2.0;
                  const maxS = Math.round(Number(cfg.martingale_max_steps) || 3);
                  const cap = Number(cfg.martingale_reset_threshold_pct) || 4.0;
                  return [0, 1, 2, 3, 4].map((step) => {
                    if (step === 0) return { label: 'Base', mult: 1.0, risk: baseRisk, maxRisk: calcStepMaxRisk(1.0, baseRisk), state: 'neutral' };
                    const effStep = Math.min(step, maxS);
                    const m = Math.pow(mult, effStep);
                    const r = baseRisk * m;
                    if (r > cap) return { label: `${step}L`, mult: 1.0, risk: baseRisk, maxRisk: calcStepMaxRisk(1.0, baseRisk), state: 'reset' };
                    return { label: `${step}L`, mult: m, risk: r, maxRisk: calcStepMaxRisk(m, r), state: 'boost' };
                  });
                }
                if (activeRiskMode === 'anti_martingale') {
                  const mult = Number(cfg.anti_martingale_multiplier) || 1.35;
                  const maxS = Math.round(Number(cfg.anti_martingale_max_steps) || 3);
                  const cap = Number(cfg.anti_martingale_max_risk_pct) || 4.0;
                  return [0, 1, 2, 3, 4].map((step) => {
                    if (step === 0) return { label: 'Base', mult: 1.0, risk: baseRisk, maxRisk: calcStepMaxRisk(1.0, baseRisk), state: 'neutral' };
                    const effStep = Math.min(step, maxS);
                    const m = Math.min(Math.pow(mult, effStep), Math.max(1.0, cap / baseRisk));
                    const r = baseRisk * m;
                    return { label: `${step}W`, mult: m, risk: r, maxRisk: calcStepMaxRisk(m, r), state: 'boost' };
                  });
                }
                if (activeRiskMode === 'cold_throttle') {
                  const factor = Number(cfg.cold_throttle_step_factor) || 0.75;
                  const floor = Number(cfg.cold_throttle_min_multiplier) || 0.35;
                  return [0, 1, 2, 3, 4].map((step) => {
                    if (step === 0) return { label: 'Base', mult: 1.0, risk: baseRisk, maxRisk: calcStepMaxRisk(1.0, baseRisk), state: 'neutral' };
                    const m = Math.max(floor, Math.pow(factor, step));
                    const r = baseRisk * m;
                    return { label: `${step}L`, mult: m, risk: r, maxRisk: calcStepMaxRisk(m, r), state: 'throttle' };
                  });
                }
                if (activeRiskMode === 'regime_scaler') {
                  const boostM = Math.min(Number(cfg.regime_boost_multiplier) || 1.35, Math.max(1.0, (Number(cfg.regime_max_risk_pct) || 4.0) / baseRisk));
                  const cutM = Number(cfg.regime_throttle_multiplier) || 0.4;
                  const pfBoost = Number(cfg.regime_pf_boost_threshold) || 1.6;
                  const pfCut = Number(cfg.regime_pf_cut_threshold) || 1.0;
                  const cutR = baseRisk * cutM;
                  const boostR = baseRisk * boostM;
                  return [
                    { label: `Cold ≤${pfCut.toFixed(1)}`, mult: cutM, risk: cutR, maxRisk: calcStepMaxRisk(cutM, cutR), state: 'throttle' },
                    { label: 'Neutral', mult: 1.0, risk: baseRisk, maxRisk: calcStepMaxRisk(1.0, baseRisk), state: 'neutral' },
                    { label: `Hot ≥${pfBoost.toFixed(1)}`, mult: boostM, risk: boostR, maxRisk: calcStepMaxRisk(boostM, boostR), state: 'boost' },
                  ];
                }
                if (activeRiskMode === 'fractional_kelly') {
                  const frac = Math.max(0.05, Math.min(1.0, Number(cfg.kelly_fraction) || 0.25));
                  const rawMin = Math.max(0.05, Math.min(5.0, Number(cfg.kelly_min_risk_pct) || 0.25));
                  const rawMax = Math.max(0.5, Math.min(20.0, Number(cfg.kelly_max_risk_pct) || 4.0));
                  const kMin = Math.min(rawMin, rawMax);
                  const kMax = Math.max(rawMin, rawMax);
                  const evalKelly = (label, wr, rr) => {
                    const fStar = rr > 0 ? Math.max(0, wr - (1 - wr) / rr) : 0;
                    const r = Math.min(kMax, Math.max(kMin, fStar * 100 * frac));
                    const m = r / baseRisk;
                    const state = m > 1.01 ? 'boost' : m < 0.99 ? 'throttle' : 'neutral';
                    return { label, mult: m, risk: r, maxRisk: calcStepMaxRisk(m, r), state };
                  };
                  return [
                    evalKelly('No Edge', 0.35, 1.0),
                    evalKelly('50% · 1.5R', 0.50, 1.5),
                    evalKelly('60% · 2.0R', 0.60, 2.0),
                  ];
                }
                if (activeRiskMode === 'auto_edge') {
                  const coldFloor = Math.min(Number(cfg.cold_throttle_min_multiplier) || 0.35, Number(cfg.regime_throttle_multiplier) || 0.4);
                  const boostM = Number(cfg.regime_boost_multiplier) || 1.35;
                  const winM = Number(cfg.anti_martingale_multiplier) || 1.35;
                  const maxWinSteps = Math.round(Number(cfg.anti_martingale_max_steps) || 3);
                  const cap = Math.min(Number(cfg.anti_martingale_max_risk_pct) || 4.0, Number(cfg.regime_max_risk_pct) || 4.0);
                  const coldR = baseRisk * coldFloor;
                  const hot1M = Math.min(boostM, Math.max(1.0, cap / baseRisk));
                  const hotStreakM = Math.min(boostM * Math.pow(winM, Math.min(2, maxWinSteps)), Math.max(1.0, cap / baseRisk));
                  const hot1R = baseRisk * hot1M;
                  const hotStreakR = baseRisk * hotStreakM;
                  return [
                    { label: 'Cold', mult: coldFloor, risk: coldR, maxRisk: calcStepMaxRisk(coldFloor, coldR), state: 'throttle' },
                    { label: 'Neutral', mult: 1.0, risk: baseRisk, maxRisk: calcStepMaxRisk(1.0, baseRisk), state: 'neutral' },
                    { label: 'Hot+2W', mult: hotStreakM, risk: hotStreakR, maxRisk: calcStepMaxRisk(hotStreakM, hotStreakR), state: hotStreakM > 1.01 ? 'boost' : 'neutral' },
                  ].map((s, idx) => (idx === 2 && maxWinSteps === 0 ? { ...s, label: 'Hot Edge', mult: hot1M, risk: hot1R, maxRisk: calcStepMaxRisk(hot1M, hot1R) } : s));
                }
                return [];
              })();

              return (
            <CollapsibleSection
              id="risk_martingale"
              icon={Zap}
              title="Adaptive Risk & Streak Sizing"
              subtitle={
                activeRiskMode === 'fixed'
                  ? 'Fixed 1.0x position sizing per trade'
                  : activeRiskMode === 'auto_edge'
                    ? 'Auto streak + edge scaling: cold cuts, neutral 1.0x, hot win-streak boost capped by Kelly'
                    : activeRiskMode === 'martingale'
                      ? 'Loss-streak Martingale escalation with hard reset cap'
                      : activeRiskMode === 'anti_martingale'
                        ? 'Win-streak compounding with instant loss reset'
                        : activeRiskMode === 'cold_throttle'
                          ? 'Cold-streak exposure throttle with recovery wins'
                          : activeRiskMode === 'fractional_kelly'
                            ? 'Fractional Kelly criterion sizing from rolling win rate & payoff ratio'
                            : 'Rolling PF & Win Rate regime scaler'
              }
              isOpen={openSectionId === 'risk_martingale'}
              onToggle={() => setOpenSectionId(openSectionId === 'risk_martingale' ? null : 'risk_martingale')}
              {...getSectionErrorInfo('risk_martingale')}
            >
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2.5 p-3.5 bg-surface/40 border border-border/30 rounded-xl">
                  <CollapsibleHelpTitle
                    title="Risk Sizing Mode"
                    icon={Zap}
                    titleClassName="text-[10px] font-black text-dim uppercase tracking-widest"
                    helpText="Dynamically scales per-trade risk exposure based on consecutive streaks, trailing rolling Profit Factor / Win Rate, Fractional Kelly Criterion, or combined Auto (Edge + Streak) mode."
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-1.5" role="radiogroup" aria-label="Risk Sizing Mode">
                    {[
                      { id: 'fixed', label: 'Fixed 1.0x' },
                      { id: 'auto_edge', label: 'Auto' },
                      { id: 'martingale', label: 'Martingale' },
                      { id: 'anti_martingale', label: 'Anti-Mart.' },
                      { id: 'cold_throttle', label: 'Cold Cut' },
                      { id: 'regime_scaler', label: 'Regime PF' },
                      { id: 'fractional_kelly', label: 'Kelly' },
                    ].map((opt) => {
                      const active = activeRiskMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => setRiskScalingMode(opt.id)}
                          className={cn(
                            'min-h-[38px] sm:min-h-[32px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap truncate',
                            active
                              ? 'bg-accent text-white border-accent'
                              : 'bg-background/50 text-dim border-border/40 hover:text-text hover:border-border',
                          )}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <SmoothHeightContainer>
                  <div className="flex flex-col gap-4">
                    {activeRiskMode === 'auto_edge' && (
                      <div className="flex flex-col gap-3 p-4 bg-surface/20 border border-border/20 rounded-xl">
                        <p className="text-[11px] text-dim leading-relaxed">
                          Automatically cuts risk on cold regimes or loss streaks, holds 1.0x when edge is neutral, and compounds win streaks during hot rolling PF &amp; WR regimes—hard-capped by Fractional Kelly and your Max Risk %.
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                          {renderField('Rolling Window (Trades)', 'regime_window_trades', 'number', null, { helpText: 'Trailing closed trades evaluated for rolling PF, WR, and Kelly edge cap', min: 5, max: 100, step: 1 })}
                          {renderField('Boost PF Threshold', 'regime_pf_boost_threshold', 'number', null, { helpText: 'Rolling PF >= threshold (with WR min) enables hot boost & win-streak compounding', min: 1.0, max: 5.0, step: 0.1 })}
                          {renderField('Throttle PF Threshold', 'regime_pf_cut_threshold', 'number', null, { helpText: 'Rolling PF <= threshold (or f* <= 0) drops exposure to cold probe floor', min: 0.2, max: 2.0, step: 0.05 })}
                          {renderField('Boost Win Rate Min %', 'regime_wr_boost_pct', 'number', null, { helpText: 'Minimum trailing win rate % required to press exposure', min: 20, max: 85, step: 5 })}
                          {renderField('Edge Boost Multiplier', 'regime_boost_multiplier', 'number', null, { helpText: 'Base exposure multiplier in hot rolling edge regimes', min: 1.0, max: 3.0, step: 0.05 })}
                          {renderField('Win Streak Mult', 'anti_martingale_multiplier', 'number', null, { helpText: 'Geometric win-streak multiplier stacked while edge is hot', min: 1.05, max: 3.0, step: 0.05 })}
                          {renderField('Max Win Steps', 'anti_martingale_max_steps', 'number', null, { helpText: 'Maximum consecutive win steps compounded in hot regimes', min: 1, max: 10, step: 1 })}
                          {renderField('Kelly Ceiling (f*)', 'kelly_fraction', 'number', null, { helpText: 'Fraction of full Kelly edge f* capping hot boosts (e.g. 0.25 = Quarter-Kelly)', min: 0.05, max: 1.0, step: 0.05 })}
                          {renderField('Loss Step Factor', 'cold_throttle_step_factor', 'number', null, { helpText: 'Exposure factor per loss during cold streaks or warmup', min: 0.3, max: 0.95, step: 0.05 })}
                          {renderField('Cold Probe Floor', 'cold_throttle_min_multiplier', 'number', null, { helpText: 'Minimum risk floor so live recovery remains observable', min: 0.1, max: 0.95, step: 0.05 })}
                          {renderField('Recovery Wins Needed', 'cold_throttle_recovery_wins', 'number', null, { helpText: 'Consecutive wins required to clear cold-streak throttling', min: 1, max: 5, step: 1 })}
                          {renderField('Max Risk Cap %', 'anti_martingale_max_risk_pct', 'number', null, { helpText: 'Hard ceiling on per-trade risk % during hot boosted streaks', min: 0.1, max: 20.0, step: 0.2 })}
                        </div>
                      </div>
                    )}

                    {activeRiskMode === 'martingale' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 p-4 bg-surface/20 border border-border/20 rounded-xl">
                        {renderField('Multiplier', 'martingale_multiplier', 'number', null, { helpText: 'e.g. 2.0 = double risk per loss', min: 1.0, max: 10.0, step: 0.1 })}
                        {renderField('Max Steps', 'martingale_max_steps', 'number', null, { helpText: 'Maximum consecutive loss multipliers', min: 1, max: 20, step: 1 })}
                        {renderField('Hard Reset Risk %', 'martingale_reset_threshold_pct', 'number', null, { helpText: 'Reset multiplier if new risk exceeds this %', min: 0.1, max: 100.0, step: 0.1 })}
                        {renderField('Post-Reset Behavior', 'martingale_post_reset_behavior', 'text', [
                          { value: 'wait', label: 'Wait for Win (No Multiplier)' },
                          { value: 'restart', label: 'Restart Sequence' },
                        ], { helpText: 'Action to take when capped' })}
                      </div>
                    )}

                    {activeRiskMode === 'anti_martingale' && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-4 bg-surface/20 border border-border/20 rounded-xl">
                        {renderField('Win Multiplier', 'anti_martingale_multiplier', 'number', null, { helpText: 'Scale factor per consecutive win (resets to 1.0x on any loss)', min: 1.05, max: 3.0, step: 0.05 })}
                        {renderField('Max Win Steps', 'anti_martingale_max_steps', 'number', null, { helpText: 'Maximum consecutive winning streak steps to compound', min: 1, max: 10, step: 1 })}
                        {renderField('Max Risk Cap %', 'anti_martingale_max_risk_pct', 'number', null, { helpText: 'Hard ceiling on risk % per trade during win streaks', min: 0.1, max: 20.0, step: 0.2 })}
                      </div>
                    )}

                    {activeRiskMode === 'cold_throttle' && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-4 bg-surface/20 border border-border/20 rounded-xl">
                        {renderField('Loss Step Factor', 'cold_throttle_step_factor', 'number', null, { helpText: 'Exposure factor per loss (e.g. 0.75 cuts risk 25% each loss)', min: 0.3, max: 0.95, step: 0.05 })}
                        {renderField('Probe Floor Multiplier', 'cold_throttle_min_multiplier', 'number', null, { helpText: 'Minimum risk floor so live regime recovery stays observable', min: 0.1, max: 0.95, step: 0.05 })}
                        {renderField('Recovery Wins Needed', 'cold_throttle_recovery_wins', 'number', null, { helpText: 'Consecutive wins required to restore full 1.0x risk', min: 1, max: 5, step: 1 })}
                      </div>
                    )}

                    {activeRiskMode === 'regime_scaler' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 p-4 bg-surface/20 border border-border/20 rounded-xl">
                        {renderField('Rolling Window (Trades)', 'regime_window_trades', 'number', null, { helpText: 'Trailing closed trades evaluated for rolling PF & Win Rate', min: 5, max: 100, step: 1 })}
                        {renderField('Boost PF Threshold', 'regime_pf_boost_threshold', 'number', null, { helpText: 'Rolling PF >= threshold to press exposure in hot regime', min: 1.0, max: 5.0, step: 0.1 })}
                        {renderField('Throttle PF Threshold', 'regime_pf_cut_threshold', 'number', null, { helpText: 'Rolling PF <= threshold to drop exposure to probe floor', min: 0.2, max: 2.0, step: 0.05 })}
                        {renderField('Boost Win Rate Min %', 'regime_wr_boost_pct', 'number', null, { helpText: 'Minimum trailing win rate % required to boost exposure', min: 20, max: 85, step: 5 })}
                        {renderField('Boost Multiplier', 'regime_boost_multiplier', 'number', null, { helpText: 'Exposure multiplier when rolling PF & WR are hot', min: 1.0, max: 3.0, step: 0.05 })}
                        {renderField('Cold Probe Multiplier', 'regime_throttle_multiplier', 'number', null, { helpText: 'Reduced probe exposure during cold rolling regimes', min: 0.1, max: 1.0, step: 0.05 })}
                        {renderField('Max Risk Cap %', 'regime_max_risk_pct', 'number', null, { helpText: 'Hard ceiling on per-trade risk % during hot regime boost', min: 0.1, max: 20.0, step: 0.2 })}
                      </div>
                    )}

                    {activeRiskMode === 'fractional_kelly' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 p-4 bg-surface/20 border border-border/20 rounded-xl">
                        {renderField('Kelly Fraction (f*)', 'kelly_fraction', 'number', null, { helpText: 'Fraction of full Kelly f* = W − (1−W)/R applied (0.25 = Quarter-Kelly, 0.50 = Half-Kelly)', min: 0.05, max: 1.0, step: 0.05 })}
                        {renderField('Kelly Window (Trades)', 'kelly_window_trades', 'number', null, { helpText: 'Trailing closed trades used to estimate win rate W and payoff ratio R', min: 10, max: 200, step: 5 })}
                        {renderField('Min Probe Risk %', 'kelly_min_risk_pct', 'number', null, { helpText: 'Floor risk % per trade when Kelly edge is zero or negative', min: 0.05, max: 5.0, step: 0.05 })}
                        {renderField('Max Risk Cap %', 'kelly_max_risk_pct', 'number', null, { helpText: 'Hard ceiling on per-trade risk % during strong positive Kelly edge', min: 0.5, max: 20.0, step: 0.25 })}
                      </div>
                    )}

                    {activeRiskMode !== 'fixed' && (
                      <div className="flex items-start justify-between gap-3 p-3.5 bg-surface/40 border border-border/30 rounded-xl hover:border-accent/15 transition-all">
                        <div className="flex flex-col gap-0.5 min-w-0">
                          <CollapsibleHelpTitle
                            title="Scale Max Total Risk Accordingly"
                            titleClassName="text-[10px] font-black text-dim uppercase tracking-widest"
                            helpText="Scales your Max Total Risk % portfolio ceiling proportionally with the active adaptive multiplier (boosted during hot/recovery runs and tightened during cold cuts, capped at 100%)."
                          />
                          <span className="text-[11px] text-dim font-mono tabular-nums">
                            {scaleMaxTotalRisk
                              ? `Portfolio cap scales with multiplier from ${baseMaxTotalRisk.toFixed(1)}% base`
                              : `Portfolio cap remains fixed at ${baseMaxTotalRisk.toFixed(1)}%`}
                          </span>
                        </div>
                        <Toggle
                          value={scaleMaxTotalRisk}
                          onChange={(v) => setField('adaptive_scale_max_total_risk', v)}
                        />
                      </div>
                    )}

                    {previewSteps.length > 0 && (
                      <div className="flex flex-col gap-2 px-3.5 py-2.5 bg-background/40 border border-border/30 rounded-xl">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-dim">
                          <span className="font-semibold text-text truncate">Risk Exposure Ladder Preview</span>
                          <span className="font-mono tabular-nums shrink-0">
                            Base {baseRisk.toFixed(2)}% · Cap {baseMaxTotalRisk.toFixed(1)}%
                          </span>
                        </div>
                        <div
                          className={cn(
                            'grid gap-2 font-mono tabular-nums text-[11px]',
                            previewSteps.length === 3 ? 'grid-cols-3' : 'grid-cols-5',
                          )}
                        >
                          {previewSteps.map((s) => (
                            <div key={s.label} className="flex flex-col border-t border-border/30 pt-1.5 min-w-0">
                              <span className="text-dim truncate">{s.label}</span>
                              <span
                                className={cn(
                                  'font-semibold truncate',
                                  s.state === 'reset'
                                    ? 'text-red'
                                    : s.state === 'boost'
                                      ? 'text-green'
                                      : s.state === 'throttle'
                                        ? 'text-amber'
                                        : 'text-text',
                                )}
                              >
                                {s.state === 'reset' ? 'Reset' : `${s.mult.toFixed(2)}x`}
                              </span>
                              <span className="text-dim truncate">{s.risk.toFixed(2)}%</span>
                              <span className="text-[10px] text-dim/80 truncate">Cap {s.maxRisk.toFixed(1)}%</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </SmoothHeightContainer>
              </div>
            </CollapsibleSection>
              );
            })(),

            risk_sl: (
            <CollapsibleSection
              id="risk_sl"
              icon={ShieldCheck}
              title="Stop Loss Strategy"
              subtitle="Risk truncation parameters"
              isOpen={openSectionId === 'risk_sl'}
              onToggle={() => setOpenSectionId(openSectionId === 'risk_sl' ? null : 'risk_sl')}
              {...getSectionErrorInfo('risk_sl')}
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6">
                {renderField('Strategy Type', 'sl_type', 'text', [
                  { value: 'pct', label: 'Fixed Percentage' },
                  { value: 'lookback_low/high', label: 'High/Low Stop' },
                  { value: 'atr_swing', label: 'ATR Pullback Swing' },
                  { value: 'streak_extreme', label: 'Streak Extreme' },
                  { value: 'supertrend', label: 'Supertrend Line' }
                ])}
                {cfg.sl_type !== 'pct' ? renderField('Out of Bounds', 'sl_out_of_bounds_action', 'text', [
                  { value: 'clamp', label: 'Clamp to Limits' },
                  { value: 'reject', label: 'Reject Entry' }
                ]) : <div />}
                {cfg.sl_type !== 'pct' && (
                  <div className="md:col-span-2 p-3 sm:p-3.5 bg-surface/40 border border-border/30 rounded-xl hover:border-accent/15 transition-all">
                    <CollapsibleHelpTitle
                      title="Reject Entry If SL Exceeds Max"
                      titleClassName="text-[10px] font-black text-dim uppercase tracking-widest"
                      helpText="Pre-filter scanner opportunities where calculated prospective SL exceeds the max stop ceiling, rejecting wide high-risk moves to free up slots for better setups."
                      action={
                        <Toggle
                          value={cfg.reject_entry_if_sl_exceeds_max !== false}
                          onChange={(v) => setField('reject_entry_if_sl_exceeds_max', v)}
                        />
                      }
                    />
                  </div>
                )}
                {cfg.sl_type === 'pct' ? (
                  renderField('Distance %', 'sl_distance_pct', 'number', null, { min: CONFIG_LIMITS.SL_DISTANCE_MIN, max: CONFIG_LIMITS.SL_DISTANCE_MAX, step: 0.1 })
                ) : cfg.sl_type === 'atr_swing' ? (
                  <div className="flex flex-col gap-4">
                    <div className="grid grid-cols-2 gap-4">
                      {renderField('ATR Period', 'sl_atr_period', 'number', null, {
                        min: 2,
                        max: 100,
                        step: 1,
                        helpText: "Wilder ATR period used for swing buffer and min/max stop distance bounds (default 14)."
                      })}
                      {renderField('Swing Buffer (ATR)', 'sl_atr_buffer_mult', 'number', null, {
                        min: 0,
                        max: 3,
                        step: 0.05,
                        helpText: "Extra ATR cushion placed beyond pullback swing low/high (e.g. 0.2 ATR)."
                      })}
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      {renderField('Fallback Swing Bars', 'sl_lookback_period', 'number', null, {
                        min: 2,
                        max: 50,
                        step: 1,
                        helpText: "Lookback bars used for swing low/high when signal does not supply a pullback swing."
                      })}
                      {renderField('ATR Timeframe', 'sl_lookback_timeframe', 'text', ['1m', '5m', '15m', '1h', '4h', '1d'])}
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-4">
                    <div className="grid grid-cols-2 gap-4">
                      {renderField('Lookback Period', 'sl_lookback_period', 'number', null, {
                        min: 0,
                        helpText: "Number of completed candles to look back for High/Low stop loss. Set to 0 to use the current (forming) candle's High/Low."
                      })}
                      {renderField('Lookback TF', 'sl_lookback_timeframe', 'text', ['1m', '5m', '15m', '1h', '4h', '1d'])}
                    </div>
                    <div className="p-3 sm:p-3.5 bg-surface/40 border border-border/30 rounded-xl hover:border-accent/15 transition-all">
                      <CollapsibleHelpTitle
                        title="Include Forming Candle in SL Lookback"
                        titleClassName="text-[10px] font-black text-dim uppercase tracking-widest"
                        helpText="When enabled, incorporates the actively forming candle's wick into High/Low extremes. When disabled, uses completed candles only to avoid intrabar wick false breakouts."
                        action={
                          <Toggle
                            value={Boolean(cfg.sl_include_forming_candle)}
                            onChange={(v) => setField('sl_include_forming_candle', v)}
                          />
                        }
                      />
                    </div>
                  </div>
                )}
                {cfg.sl_type === 'atr_swing' ? (
                  <div className="grid grid-cols-2 gap-4">
                    {renderField('Min Stop (ATR)', 'sl_min_atr', 'number', null, {
                      min: 0.1,
                      max: 10,
                      step: 0.1,
                      helpText: "Minimum allowed stop distance in ATR multiples (default 1.2 ATR). Clamps or rejects tighter stops."
                    })}
                    {renderField('Max Stop (ATR)', 'sl_max_atr', 'number', null, {
                      min: 0.2,
                      max: 20,
                      step: 0.1,
                      helpText: "Maximum allowed stop distance in ATR multiples (default 2.5 ATR). Clamps or rejects wider stops."
                    })}
                  </div>
                ) : cfg.sl_type !== 'pct' && (
                  <div className="grid grid-cols-2 gap-4">
                    {renderField('Floor Min %', 'sl_min_pct', 'number', null, {
                      min: 0.05,
                      step: 0.1,
                      helpText: "Minimum allowed structural SL distance (%). In Clamp mode, tighter stops widen to this floor; in Reject mode, tighter setups are skipped."
                    })}
                    {renderField('Ceiling Max %', 'sl_max_pct', 'number', null, {
                      min: 0.1,
                      step: 0.1,
                      helpText: "Maximum allowed structural SL distance (%). In Clamp mode, wider stops cap here; in Reject mode, wide setups are skipped."
                    })}
                  </div>
                )}
                <div className="md:col-span-2">
                  {renderField('Trailing Guard (%)', 'trailing_guard_buffer_pct', 'number', null, {
                    min: CONFIG_LIMITS.TRAILING_GUARD_MIN,
                    max: CONFIG_LIMITS.TRAILING_GUARD_MAX,
                    step: 0.01,
                    helpText: "Safety buffer that prevents trailing stops from being placed too close to the market price. Avoids immediate-trigger rejections during high volatility. Recommended: 0.03% to 0.05%."
                  })}
                </div>
              </div>

              <CollapsibleInfoCard title="Trailing Safety Guide" icon={ShieldCheck}>
                 <div className="flex flex-col gap-3">
                    <p className="text-[11px] text-dim leading-relaxed font-medium">
                       The <span className="text-text font-bold">Trailing Guard</span> prevents exchange rejections (Error -4120) by maintaining a mandatory gap between your Stop Loss and the active Market Price.
                    </p>
                    <div className="bg-background/40 p-3 rounded-xl border border-border/30 relative overflow-hidden group">
                       <div className="absolute top-0 left-0 w-1 h-full bg-accent/30" />
                       <div className="flex items-center gap-1.5 mb-2">
                          <Activity size={10} className="text-accent group-hover:animate-bounce" />
                          <span className="text-[9px] text-accent font-black uppercase tracking-widest">Dynamic Hard-Cap Example</span>
                       </div>
                       <div className="grid grid-cols-2 gap-4">
                          <div className="flex flex-col gap-1">
                             <div className="text-[8px] text-dim/40 font-bold uppercase tracking-tighter text-dim/60">Current Market</div>
                             <div className="text-xs font-mono font-bold text-text/90">0.14302</div>
                          </div>
                          <div className="flex flex-col gap-1 text-right">
                             <div className="text-[8px] text-dim/40 font-bold uppercase tracking-tighter text-dim/60">Engine Response</div>
                             <div className="text-xs font-mono font-bold text-amber">0.14305</div>
                          </div>
                       </div>
                    </div>
                    <p className="text-[10px] text-dim/60 italic leading-snug border-l-2 border-accent/20 pl-3">
                       Essential for SHORT trades near entry and high-volatility LONG trades. Prevents "instant fills" caused by the market spread touching your stop exactly at the moment of update.
                    </p>
                 </div>
              </CollapsibleInfoCard>
            </CollapsibleSection>
            ),

            risk_tp: (
            <CollapsibleSection
              id="risk_tp"
              icon={Target}
              title="Profit Realization"
              subtitle="Locking gains and scaling exits"
              isOpen={openSectionId === 'risk_tp'}
              onToggle={() => setOpenSectionId(openSectionId === 'risk_tp' ? null : 'risk_tp')}
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6">
                {renderField('Exit Strategy', 'tp_mode', 'text', [
                  { value: 'fixed', label: 'Fixed Ratio (TP)' },
                  { value: 'exp_rr_seq', label: 'Dynamic RR Milestone' },
                  { value: 'exp_rr_seq_switch', label: 'Dynamic RR Milestone (Switch)' }
                ])}
                {cfg.tp_mode === 'fixed' ? renderField('Fixed Ratio (R)', 'tp_ratio', 'number', null, { min: 0.1, step: 0.1 }) : <div />}
              </div>

              <OptimizationPanel analytics={lifetimeAnalytics} cfg={cfg} setField={setField} type="rr" />

              <div className="mt-6 pt-5 border-t border-border/40 flex flex-col gap-5">
                 <div className="p-3.5 bg-background/50 rounded-2xl border border-border/50 flex flex-col gap-2 hover:border-accent/30 transition-colors">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-accent/10 flex items-center justify-center text-accent shrink-0"><Activity size={16} /></div>
                        <span className="text-xs font-bold truncate">Dynamic Trailing Stop</span>
                        <InfoHelpButton
                          open={!!expandedHelpMap.risk_dynamic_trailing}
                          onToggle={() => toggleHelpKey('risk_dynamic_trailing')}
                          label="Dynamic Trailing Stop"
                        />
                      </div>
                      <Toggle value={cfg.trailing_stop_enabled === true} onChange={(v) => setField('trailing_stop_enabled', v)} />
                    </div>
                    {expandedHelpMap.risk_dynamic_trailing && (
                      <InfoDropdownBox>Active price chasing to protect unrealized PnL once activation R:R is reached.</InfoDropdownBox>
                    )}
                 </div>

                 {cfg.trailing_stop_enabled && (
                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col gap-4">
                       <div className="mb-2">
                          {renderField("Trailing Execution Mode", "trailing_execution_mode", "text", [{ value: "local", label: "Local" }, { value: "exchange", label: "Exchange" }, { value: "native", label: "Native" }])}
                       </div>
                       <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                          {renderField('Trailing Method', 'trailing_stop_type', 'text', [
                            { value: 'pct', label: 'Percentage Distance (%)' },
                            { value: 'rr', label: 'Risk Multiple (R:R)' }
                          ])}
                          {renderField('Trailing Activation R:R', 'trailing_activation_rr', 'number', null, {
                            min: 0,
                            max: 10,
                            step: 0.1,
                            helpText: 'Required R:R before trailing stop activates (0 = immediate)'
                          })}
                       </div>

                       <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                          {cfg.trailing_stop_type === 'rr' ? (
                            renderField('Trailing Distance (R:R)', 'trailing_stop_rr', 'number', null, {
                              min: 0.1,
                              max: 10,
                              step: 0.1,
                              helpText: 'Distance expressed as a multiple of initial SL risk distance (e.g. 1.0R = initial risk width)'
                            })
                          ) : (
                            renderField('Trailing Distance (%)', 'trailing_stop_distance_pct', 'number', null, {
                              min: 0.1,
                              max: 10,
                              step: 0.1,
                              helpText: 'Distance expressed as percentage of price'
                            })
                          )}
                       </div>
                       <OptimizationPanel analytics={lifetimeAnalytics} cfg={cfg} setField={setField} type="trailing" />
                    </motion.div>
                 )}

                 {/* Optional MFE-Conditional Time Stop */}
                 <div className="p-3.5 bg-background/50 rounded-2xl border border-border/50 flex flex-col gap-3 hover:border-accent/30 transition-colors">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-amber/10 flex items-center justify-center text-amber shrink-0"><Clock size={16} /></div>
                        <div className="min-w-0">
                          <span className="text-xs font-bold block truncate">MFE-Conditional Time Stop</span>
                          <span className="text-[10px] text-muted block truncate">Exit stagnant trades if peak excursion stays below min R after N bars</span>
                        </div>
                      </div>
                      <Toggle value={cfg.time_stop_enabled === true} onChange={(v) => setField('time_stop_enabled', v)} />
                    </div>
                    {cfg.time_stop_enabled && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-border/40">
                        {renderField('Max Stagnant Candles', 'time_stop_candles', 'number', null, {
                          min: 1,
                          max: 200,
                          step: 1,
                          helpText: 'Close trade if this many scan-interval candles pass without reaching the minimum MFE R target (e.g. 12 bars = 1h on 5m).'
                        })}
                        {renderField('Safe MFE Threshold (R)', 'time_stop_min_mfe_r', 'number', null, {
                          min: 0,
                          max: 5,
                          step: 0.1,
                          helpText: 'Once peak Maximum Favourable Excursion reaches this R multiple (e.g. 0.5R), the time stop disarms and lets the trade run.'
                        })}
                      </div>
                    )}
                 </div>
              </div>
            </CollapsibleSection>
            ),

            risk_temporal: (
            <CollapsibleSection
              id="risk_temporal"
              icon={Clock}
              title="Frequency & Temporal Risk"
              subtitle="Execution windows & frequency shaping"
              isOpen={openSectionId === 'risk_temporal'}
              onToggle={() => setOpenSectionId(openSectionId === 'risk_temporal' ? null : 'risk_temporal')}
            >

              <div className="flex flex-col gap-4 mb-6">
                <div className="p-3.5 bg-background/50 rounded-2xl border border-border/50 flex flex-col gap-2 hover:border-accent/30 transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-accent/10 flex items-center justify-center text-accent shrink-0"><Activity size={16} /></div>
                      <span className="text-xs font-bold truncate">Frequency Shaping</span>
                      <InfoHelpButton
                        open={!!expandedHelpMap.risk_freq_shaping}
                        onToggle={() => toggleHelpKey('risk_freq_shaping')}
                        label="Frequency Shaping"
                      />
                    </div>
                    <Toggle value={cfg.frequency_shaping_enabled === true} onChange={(v) => setField('frequency_shaping_enabled', v)} />
                  </div>
                  {expandedHelpMap.risk_freq_shaping && (
                    <InfoDropdownBox>Control trade distribution, minimum entry intervals, and rolling window caps.</InfoDropdownBox>
                  )}
                </div>

                <div className="grid grid-cols-2 md:grid-cols-3 gap-6 p-4 bg-surface/30 rounded-2xl border border-border/40">
                  {renderField('Period Limit', 'max_trades_per_period', 'number', null, { min: 0 })}
                  {renderField('Period (min)', 'trades_period_min', 'number', null, { min: 1 })}
                  {renderField('Max 24h', 'max_trades_24h', 'number', null, { min: 0 })}
                </div>

                {cfg.frequency_shaping_enabled && (
                  <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col gap-4 p-4 bg-surface/30 rounded-2xl border border-border/40">
                    <div className="grid grid-cols-2 md:grid-cols-2 gap-6">
                      {renderField('Min Interval (m)', 'min_trade_interval_min', 'number', null, { min: 0 })}
                      {renderField('Window Jitter (%)', 'trades_jitter_pct', 'number', null, { min: 0, max: 100 })}
                    </div>
                    <div className={cn("pt-3 border-t border-border/40 transition-opacity duration-300", cfg.trades_jitter_pct <= 0 && "opacity-40 pointer-events-none")}>
                      <CollapsibleHelpTitle
                        title="Market-Aware Jitter"
                        icon={Target}
                        titleClassName="text-[10px] font-black uppercase tracking-widest"
                        helpText="Prioritize high-quality signals with less random delay when window jitter is active."
                        action={<Toggle value={cfg.trades_jitter_market_aware === true} onChange={(v) => setField('trades_jitter_market_aware', v)} color="bg-accent" />}
                      />
                    </div>
                  </motion.div>
                )}

                <div className="p-3.5 bg-background/50 rounded-2xl border border-border/50 flex flex-col gap-2 hover:border-accent/30 transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-accent/10 flex items-center justify-center text-accent shrink-0"><LayoutGrid size={16} /></div>
                      <span className="text-xs font-bold truncate">Time-of-Day Guard</span>
                      <InfoHelpButton
                        open={!!expandedHelpMap.risk_tod_guard}
                        onToggle={() => toggleHelpKey('risk_tod_guard')}
                        label="Time-of-Day Guard"
                      />
                    </div>
                    <Toggle value={cfg.risk_use_tod_stats === true} onChange={(v) => setField('risk_use_tod_stats', v)} />
                  </div>
                  {expandedHelpMap.risk_tod_guard && (
                    <InfoDropdownBox>Adaptive risk management based on historical hour-of-day winrate statistics.</InfoDropdownBox>
                  )}
                </div>

                {cfg.risk_use_tod_stats && (
                  <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="p-4 bg-surface/30 rounded-2xl border border-border/40 flex flex-col gap-4">
                    {renderField('Minimum Required TOD Winrate %', 'tod_min_winrate', 'number', null, { min: 0, max: 100 })}

                    {cfg.frequency_shaping_enabled && (
                      <div className="pt-3 border-t border-border/40">
                        <CollapsibleHelpTitle
                          title="Integrated Frequency Guard"
                          titleClassName="text-xs font-bold"
                          helpText="Adaptive trade spacing when historical winrate for the current hour is low."
                          action={<Toggle value={cfg.frequency_tod_integration === true} onChange={(v) => setField('frequency_tod_integration', v)} color="bg-amber" />}
                        />
                      </div>
                    )}
                  </motion.div>
                )}

                <div className="grid grid-cols-2 gap-6 pt-2">
                  {renderField('Max Per Sym', 'max_open_trades_per_symbol', 'number', null, { min: 1 })}
                </div>
              </div>

              {/* Clean Daily Execution Windows Scheduler (UTC) */}
              {(() => {
                const safeWindows = Array.isArray(cfg.trading_windows) ? cfg.trading_windows : [];
                const parseToMin = (t) => {
                  const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/);
                  if (!m) return null;
                  return Math.min(1440, Math.max(0, parseInt(m[1], 10) * 60 + parseInt(m[2], 10)));
                };
                const segments = [];
                safeWindows.forEach((w) => {
                  const s = parseToMin(w?.start);
                  const e = parseToMin(w?.end);
                  if (s === null || e === null || s === e) return;
                  if (e > s) {
                    segments.push({ left: (s / 1440) * 100, width: ((e - s) / 1440) * 100 });
                  } else {
                    // Overnight wrap-around window (e.g. 20:00 -> 04:00 UTC)
                    segments.push({ left: (s / 1440) * 100, width: ((1440 - s) / 1440) * 100 });
                    segments.push({ left: 0, width: (e / 1440) * 100 });
                  }
                });

                const SESSION_PRESETS = [
                  { label: 'Asia', start: '00:00', end: '08:00' },
                  { label: 'London', start: '07:00', end: '16:00' },
                  { label: 'New York', start: '13:30', end: '20:00' },
                  { label: 'US Overnight', start: '20:00', end: '04:00' },
                ];

                return (
                  <div className="flex flex-col gap-3 pt-3 border-t border-border/50">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Clock size={13} className="text-accent" />
                        <span className="text-xs font-semibold text-text">Daily Execution Windows (UTC)</span>
                        <span className="text-[11px] font-mono text-muted">
                          {safeWindows.length === 0 ? '24/7 Active' : `${safeWindows.length} window${safeWindows.length === 1 ? '' : 's'}`}
                        </span>
                      </div>

                      {/* 1-Click Session Presets */}
                      <div className="flex flex-wrap items-center gap-1">
                        {SESSION_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => {
                              const exists = safeWindows.some((w) => w?.start === preset.start && w?.end === preset.end);
                              if (!exists) {
                                setField('trading_windows', [...safeWindows, { start: preset.start, end: preset.end }]);
                              }
                            }}
                            className="px-2 py-0.5 rounded-md border border-border/60 bg-background/50 text-[11px] font-medium text-muted hover:text-text hover:border-accent/40 transition-colors cursor-pointer"
                            title={`Add ${preset.label} session (${preset.start}–${preset.end} UTC)`}
                          >
                            + {preset.label}
                          </button>
                        ))}
                        {safeWindows.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setField('trading_windows', [])}
                            className="px-2 py-0.5 rounded-md border border-border/60 bg-background/50 text-[11px] font-medium text-muted hover:text-red hover:border-red/35 transition-colors cursor-pointer"
                          >
                            24/7 Clear
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Visual 24-Hour UTC Timeline */}
                    <div className="space-y-1">
                      <div className="relative h-2.5 w-full rounded-full bg-background/80 border border-border/60 overflow-hidden">
                        {safeWindows.length === 0 ? (
                          <div className="h-full w-full bg-green/35" />
                        ) : (
                          segments.map((seg, idx) => (
                            <div
                              key={idx}
                              className="absolute top-0 bottom-0 bg-accent/70"
                              style={{ left: `${seg.left}%`, width: `${seg.width}%` }}
                            />
                          ))
                        )}
                      </div>
                      <div className="flex justify-between text-[10px] font-mono text-muted/70 tabular-nums px-0.5">
                        <span>00:00</span>
                        <span>06:00</span>
                        <span>12:00</span>
                        <span>18:00</span>
                        <span>24:00 UTC</span>
                      </div>
                    </div>

                    {/* Window Rows */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {safeWindows.map((w, i) => {
                        const s = parseToMin(w?.start);
                        const e = parseToMin(w?.end);
                        let durLabel = '';
                        if (s !== null && e !== null) {
                          const mins = e >= s ? (e - s) : (1440 - s + e);
                          const hrs = Math.floor(mins / 60);
                          const rem = mins % 60;
                          durLabel = rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
                        }
                        return (
                          <div key={i} className="flex items-center gap-2 px-2.5 py-2 bg-background/50 border border-border/70 rounded-lg">
                            <input
                              type="time"
                              value={w?.start || ''}
                              aria-label={`Window ${i + 1} start UTC`}
                              onChange={(e) => {
                                const wins = [...safeWindows];
                                wins[i] = { ...wins[i], start: e.target.value };
                                setField('trading_windows', wins);
                              }}
                              className="flex-1 min-w-0 bg-surface border border-border/70 rounded-md px-2 py-1 text-xs font-mono text-center text-text focus:border-accent focus-visible:outline-none tabular-nums"
                            />
                            <span className="text-muted text-xs shrink-0">→</span>
                            <input
                              type="time"
                              value={w?.end || ''}
                              aria-label={`Window ${i + 1} end UTC`}
                              onChange={(e) => {
                                const wins = [...safeWindows];
                                wins[i] = { ...wins[i], end: e.target.value };
                                setField('trading_windows', wins);
                              }}
                              className="flex-1 min-w-0 bg-surface border border-border/70 rounded-md px-2 py-1 text-xs font-mono text-center text-text focus:border-accent focus-visible:outline-none tabular-nums"
                            />
                            {durLabel && (
                              <span className="text-[10px] font-mono text-muted shrink-0 tabular-nums">{durLabel}</span>
                            )}
                            <Tooltip content="Remove Window">
                              <button
                                type="button"
                                onClick={() => setField('trading_windows', safeWindows.filter((_, idx) => idx !== i))}
                                aria-label="Remove Window"
                                className="p-1 text-muted hover:text-red transition-colors cursor-pointer shrink-0"
                              >
                                <Trash2 size={13} />
                              </button>
                            </Tooltip>
                          </div>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => setField('trading_windows', [...safeWindows, { start: '09:00', end: '17:00' }])}
                        className="w-full py-2 border border-dashed border-border/70 rounded-lg text-xs font-medium text-muted hover:text-accent hover:border-accent/45 hover:bg-accent/5 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Plus size={13} /> Add Custom Window
                      </button>
                    </div>
                  </div>
                );
              })()}
            </CollapsibleSection>
            ),
            })}
          </div>
  );
}

export default RiskTab;
