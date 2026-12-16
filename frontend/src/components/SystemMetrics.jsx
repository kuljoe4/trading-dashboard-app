import React from 'react';
import { Drawer } from 'vaul';
import { Activity, Zap, Leaf, ShieldAlert, Cpu, Rocket, Search, CheckCircle2, Copy, Check, Info, X, Filter, Database, Server, Globe, Radio, RefreshCw, Clock, ShieldX } from 'lucide-react';
import { cn, PulseDot, Tooltip, Btn, VisuallyHidden } from './ui/primitives';
import { healthAPI, sessionAPI } from '../api/client';
import { useTradingStore } from '../store/trading';
import { usePersistedFilter } from '../hooks/usePersistedFilter';
import { useDelayedActive } from '../hooks/useDelayedActive';
import { isGatingState } from '../utils/gating';

const SignalBars = React.memo(({ latency }) => {
  if (latency === null || latency === undefined) {
    return (
      <div className="flex items-end gap-0.5 h-3 opacity-30 shrink-0" title="Latency Unknown">
        <div className="w-0.5 h-1 bg-dim rounded-xs" />
        <div className="w-0.5 h-1.5 bg-dim rounded-xs" />
        <div className="w-0.5 h-2 bg-dim rounded-xs" />
        <div className="w-0.5 h-2.5 bg-dim rounded-xs" />
      </div>
    );
  }

  const bars = latency < 60 ? 4 : latency < 120 ? 3 : latency < 250 ? 2 : 1;
  const barColor = latency < 120 ? "bg-green" : latency < 250 ? "bg-amber" : "bg-red";

  return (
    <div className="flex items-end gap-0.5 h-3 shrink-0" title={`Latency: ${latency}ms`}>
      <div className={cn("w-0.5 rounded-xs transition-all", bars >= 1 ? barColor : "bg-border/60", "h-1")} />
      <div className={cn("w-0.5 rounded-xs transition-all", bars >= 2 ? barColor : "bg-border/60", "h-1.5")} />
      <div className={cn("w-0.5 rounded-xs transition-all", bars >= 3 ? barColor : "bg-border/60", "h-2")} />
      <div className={cn("w-0.5 rounded-xs transition-all", bars >= 4 ? barColor : "bg-border/60", "h-2.5")} />
    </div>
  );
});
SignalBars.displayName = 'SignalBars';

// Shared singleton probe state so Sidebar + MobileHealthBar do not duplicate /health/binance calls
const sharedHealthState = {
  data: null,
  lastProbeTs: null,
  loading: false,
  inFlight: null,
  subscribers: new Set(),
  pollTimer: null,
};

function notifyHealthSubscribers() {
  const snapshot = {
    healthData: sharedHealthState.data,
    lastProbeTs: sharedHealthState.lastProbeTs,
    probeLoading: sharedHealthState.loading,
  };
  sharedHealthState.subscribers.forEach(cb => cb(snapshot));
}

async function runSharedHealthProbe(fresh = false) {
  if (sharedHealthState.inFlight) return sharedHealthState.inFlight;
  sharedHealthState.loading = true;
  notifyHealthSubscribers();
  sharedHealthState.inFlight = (async () => {
    try {
      const res = await healthAPI.getBinanceHealth(fresh);
      if (res && res.data) {
        sharedHealthState.data = res.data;
        sharedHealthState.lastProbeTs = Date.now();
      }
    } catch (err) {
      console.warn('Failed to fetch Binance health probe:', err);
    } finally {
      sharedHealthState.loading = false;
      sharedHealthState.inFlight = null;
      notifyHealthSubscribers();
    }
  })();
  return sharedHealthState.inFlight;
}

function useSharedBinanceHealth() {
  const [state, setState] = React.useState(() => ({
    healthData: sharedHealthState.data,
    lastProbeTs: sharedHealthState.lastProbeTs,
    probeLoading: sharedHealthState.loading,
  }));

  React.useEffect(() => {
    sharedHealthState.subscribers.add(setState);
    if (!sharedHealthState.data && !sharedHealthState.inFlight) {
      runSharedHealthProbe(false);
    }
    if (!sharedHealthState.pollTimer) {
      sharedHealthState.pollTimer = setInterval(() => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          runSharedHealthProbe(false);
        }
      }, 120000);
    }
    return () => {
      sharedHealthState.subscribers.delete(setState);
      if (sharedHealthState.subscribers.size === 0 && sharedHealthState.pollTimer) {
        clearInterval(sharedHealthState.pollTimer);
        sharedHealthState.pollTimer = null;
      }
    };
  }, []);

  return { ...state, fetchHealth: runSharedHealthProbe };
}

function formatBanCountdown(ms) {
  if (ms <= 0) return { text: 'Lifted', expired: true };
  const totalSecs = Math.floor(ms / 1000);
  const days = Math.floor(totalSecs / (24 * 3600));
  const hours = Math.floor((totalSecs % (24 * 3600)) / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${String(hours).padStart(days > 0 ? 2 : 1, '0')}h`);
  parts.push(`${String(mins).padStart(hours > 0 || days > 0 ? 2 : 1, '0')}m`);
  parts.push(`${String(secs).padStart(2, '0')}s`);
  return { text: parts.join(' '), expired: false };
}

export const SystemMetric = ({ icon: Icon, label, value, colorClass, compact = false }) => (
  <div className={cn("flex items-center gap-2", compact ? "px-1.5 gap-1.5" : "gap-2.5")}>
    <Icon size={compact ? 12 : 14} className={cn("shrink-0", colorClass || "text-dim")} />
    <div className={cn("flex items-baseline gap-1.5 min-w-0", compact ? "text-[10.5px]" : "flex-1 justify-between text-[11px]")}>
      {!compact && <span className="text-dim font-semibold truncate">{label}</span>}
      <span className={cn("font-mono font-bold shrink-0 tabular-nums", colorClass || "text-text")}>{value}</span>
    </div>
  </div>
);

const LoopVisualizer = ({ pipeline }) => {
  if (!pipeline || pipeline.stage === 'IDLE') return (
    <div className="flex items-center gap-2 text-[11px] text-dim font-medium">
       <Cpu size={12} className="text-dim/70" /> Engine Idling
    </div>
  );

  const stages = [
    { key: 'SCANNING', label: 'Scan', icon: Search },
    { key: 'EVALUATING', label: 'Eval', icon: Activity },
    { key: 'RISK_CHECK', label: 'Risk', icon: ShieldAlert },
    { key: 'EXECUTING', label: 'Exec', icon: Rocket }
  ];

  const currentIdx = stages.findIndex(s => s.key === pipeline.stage);

  return (
    <div className="flex flex-col gap-2 w-full max-w-[260px]">
      <div className="flex justify-between items-center px-0.5">
        <span className="text-[11px] font-bold text-accent uppercase tracking-wide flex items-center gap-1.5">
           <PulseDot color="bg-accent" /> {pipeline.stage}
        </span>
        {pipeline.symbol && (
           <span className="text-[11px] font-mono text-dim font-semibold">{pipeline.symbol}</span>
        )}
      </div>
      <div className="flex items-center gap-1 h-2 w-full bg-surface-elevated rounded-full overflow-hidden p-0.5 border border-border/50">
        {stages.map((s, i) => {
          const isActive = i === currentIdx;
          const isPast = i < currentIdx;

          return (
            <div
              key={s.key}
              className={cn(
                "h-full rounded-full transition-all duration-300",
                isActive ? "flex-[2] bg-accent" :
                isPast ? "flex-1 bg-green opacity-50" : "flex-1 bg-dim/20"
              )}
            />
          );
        })}
      </div>
    </div>
  );
};

export const SystemMetrics = ({ monitoring, rateLimit, rateLimitLastSync, apiStatus, wsStatus, gateState, isEcoMode, activeTrades = [], config = {}, compact = false }) => {
  const [copiedDiag, setCopiedDiag] = React.useState(false);
  const [isMobileDiagOpen, setIsMobileDiagOpen] = React.useState(false);
  const [selectedEndpoint, setSelectedEndpoint] = usePersistedFilter('metrics_rest_endpoint_filter', 'all');
  const [selectedStatus, setSelectedStatus] = usePersistedFilter('metrics_rest_status_filter', 'all');
  const [now, setNow] = React.useState(() => Date.now());
  const { healthData, lastProbeTs, probeLoading, fetchHealth } = useSharedBinanceHealth();
  const delayedTransientWs = useDelayedActive(
    wsStatus === 'connecting' || wsStatus === 'reconnecting',
    1500
  );
  const displayWsStatus = (wsStatus === 'connecting' || wsStatus === 'reconnecting') && !delayedTransientWs
    ? 'live'
    : wsStatus;

  const banUntilMs = apiStatus?.banUntil
    ? new Date(apiStatus.banUntil).getTime()
    : (healthData?.ip_status?.ban_until ? Number(healthData.ip_status.ban_until) : null);
  const isBanned = apiStatus?.isBanned || healthData?.ip_status?.is_banned || false;
  const isGeoBlocked = apiStatus?.isGeoBlocked || healthData?.geo_restricted || false;

  React.useEffect(() => {
    if (!banUntilMs && !isBanned) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [banUntilMs, isBanned]);

  const msRemaining = banUntilMs ? Math.max(0, banUntilMs - now) : 0;
  const banCountdown = formatBanCountdown(msRemaining);

  const liveLatency = healthData?.live?.latency_ms ?? null;
  const testnetLatency = healthData?.testnet?.latency_ms ?? null;
  const pingColor = liveLatency === null ? "text-dim" : liveLatency < 80 ? "text-green" : liveLatency < 180 ? "text-amber" : "text-red";

  const app = monitoring?.application || {};
  const udsStatus = healthData?.uds_status || app.exchange_uds_status || (wsStatus === 'live' ? 'CONNECTED' : 'DISCONNECTED');
  const breakdown = app.api_requests_breakdown || {};
  const rawLogs = app.rest_telemetry_logs || [];
  const cacheMetrics = app.cache_metrics || { hit_ratio_pct: 100, hits_total: 0, misses_total: 0, breakdown: {} };
  const resourceFootprints = app.resource_footprints || { heap_used_mb: 0, heap_total_mb: 0, rss_mb: 0 };
  const recommendations = app.recommendations || [];
  const telemetryEnabled = app.telemetry_enabled !== false && config?.track_binance_rate_limits !== false;

  const endpointOptions = React.useMemo(() => {
    const keys = Object.keys(breakdown);
    if (selectedEndpoint !== 'all' && !keys.includes(selectedEndpoint)) {
      keys.push(selectedEndpoint);
    }
    return ['all', ...keys];
  }, [breakdown, selectedEndpoint]);

  const filteredLogs = React.useMemo(() => {
    return rawLogs.filter(log => {
      const matchEndpoint = selectedEndpoint === 'all' || log.label === selectedEndpoint;
      const matchStatus = selectedStatus === 'all' || log.status === selectedStatus;
      return matchEndpoint && matchStatus;
    });
  }, [rawLogs, selectedEndpoint, selectedStatus]);

  const handleCopyDiagnostics = React.useCallback(async () => {
    try {
      const diagSnippet = [
        `### REST API Telemetry & Diagnostic Snippet`,
        `**Timestamp:** ${new Date().toISOString()}`,
        `**Trading Mode:** ${config?.trading_mode || (config?.paper_mode ? 'paper' : 'live')}`,
        `**WS Status:** ${wsStatus}`,
        `**API Weight:** ${rateLimit?.used_weight_1m ?? 0} / ${rateLimit?.limit ?? 2400}`,
        `**Total REST Calls:** ${app.api_requests_total ?? 0} (Success Rate: ${app.api_success_rate_pct ?? 100}%)`,
        `**Cache Hit Ratio:** ${cacheMetrics.hit_ratio_pct}% (${cacheMetrics.hits_total} hits / ${cacheMetrics.misses_total} misses)`,
        `**Memory Footprint:** ${resourceFootprints.heap_used_mb || 0}MB used / ${resourceFootprints.heap_total_mb || 0}MB heap`,
        `**Active Positions:** ${activeTrades.length}`,
        `**Watchlist Size:** ${config?.symbols?.length || 0}`,
        ``,
        `#### Reconciliation & Audit Architecture:`,
        `- **Audit Strategy:** Smart Hybrid Mode (Bulk positionInformationV3 for N>=2 symbols [5 weight], Targeted open orders [2 weight/sym])`,
        `- **UDS Zero-Weight Audit:** ${wsStatus === 'live' ? 'ACTIVE (WebSocket cache used during steady-state trading; 0 REST weight)' : 'FALLBACK (REST polling active)'}`,
        `- **positionInformationV3:** Position Risk & Ground Truth Sync (Bulk 5 Weight)`,
        `- **currentAllOpenOrders:** Standard Open Orders Verification (1 Weight/sym)`,
        `- **currentAllAlgoOpenOrders:** Algorithmic & Conditional SL/TP Trigger Orders Verification (1 Weight/sym)`,
        ``,
        `#### Endpoint Request Breakdown:`,
        Object.entries(breakdown).map(([label, cnt]) => `- \`${label}\`: ${cnt}`).join('\n') || '- None recorded',
        ``,
        `#### SRE Recommendations:`,
        recommendations.map(r => `- ${r}`).join('\n') || '- System optimal',
        ``,
        `#### Recent REST Call Telemetry Logs:`,
        filteredLogs.map(l => `- [${new Date(l.ts).toISOString().substring(11, 19)}] \`${l.label}\` | ${l.duration}ms | W:${l.weight} | Status: ${l.status.toUpperCase()}${l.errorMsg ? ` (${l.errorMsg})` : ''}`).join('\n') || '- No matching logs'
      ].join('\n');

      await navigator.clipboard.writeText(diagSnippet);
      setCopiedDiag(true);
      setTimeout(() => setCopiedDiag(false), 2000);
    } catch (e) {
      console.error('Failed to copy diagnostics snippet', e);
    }
  }, [app, breakdown, rawLogs, filteredLogs, cacheMetrics, resourceFootprints, recommendations, rateLimit, wsStatus, config, activeTrades]);

  return (
  <div className={cn("flex items-center overflow-hidden", compact ? "justify-between w-full gap-2" : "flex-col w-full gap-2.5")}>
    <div className={cn("flex items-center gap-2 shrink-0", !compact && "w-full justify-between")}>
      <div className={cn("flex items-center gap-2 overflow-hidden", compact ? "" : "px-2.5 py-2 bg-background/50 rounded-xl border border-border/50 flex-1 min-w-0")}>
        <PulseDot
          color={
            displayWsStatus === 'live'
              ? "bg-green"
              : displayWsStatus === 'reconnecting' || displayWsStatus === 'connecting'
              ? "bg-amber animate-pulse"
              : displayWsStatus === 'error'
              ? "bg-red"
              : "bg-dim/50"
          }
        />
        {!compact && (
          <div className="flex flex-col min-w-0">
            <span
              className={cn(
                "font-bold uppercase tracking-wider truncate text-[11px]",
                displayWsStatus === 'live'
                  ? "text-green"
                  : displayWsStatus === 'reconnecting' || displayWsStatus === 'connecting'
                  ? "text-amber"
                  : displayWsStatus === 'error'
                  ? "text-red"
                  : "text-dim"
              )}
            >
              {displayWsStatus === 'live'
                ? 'Live'
                : displayWsStatus === 'reconnecting'
                ? 'Reconnecting'
                : displayWsStatus === 'connecting'
                ? 'Connecting'
                : displayWsStatus === 'error'
                ? 'Failed'
                : 'Offline'}
            </span>
            {isGatingState(gateState) && (
              <span className="text-[10px] text-accent font-semibold tracking-tight truncate">Efficiency Active</span>
            )}
          </div>
        )}
      </div>

      {!telemetryEnabled && !compact && (
        <div className="flex items-center gap-1 px-2 py-1.5 bg-amber/10 rounded-lg border border-amber/25 text-amber text-[10.5px] font-semibold">
          <Database size={11} /> Paused
        </div>
      )}

      {isEcoMode && !compact && (
        <div className="flex items-center gap-1 px-2.5 py-2 bg-green/10 rounded-xl border border-green/25 text-green text-[10.5px] font-bold uppercase tracking-wide">
          <Leaf size={12} fill="currentColor" /> ECO
        </div>
      )}
    </div>
    
    <Tooltip
      side={compact ? "bottom" : "top"}
      content={
        <div className="flex flex-col gap-1.5 p-1 min-w-[220px]">
          <div className="flex items-center justify-between border-b border-border/50 pb-1 mb-0.5">
            <span className="font-bold uppercase tracking-wider text-[10.5px]">Binance API Weight</span>
            <Btn
              variant="ghost"
              onClick={handleCopyDiagnostics}
              className="px-2 py-0.5 text-[10px] font-semibold border border-border/50 hover:border-accent/40 text-dim hover:text-accent flex items-center gap-1 shrink-0"
              aria-label="Copy Diagnostic Telemetry Snippet"
            >
              {copiedDiag ? <Check size={10} className="text-green" /> : <Copy size={10} />}
              {copiedDiag ? "Copied" : "Copy Diag"}
            </Btn>
          </div>
          <div className="flex justify-between gap-6 text-[11px]">
            <span className="text-dim">Used (1m):</span>
            <span className="font-mono font-bold tabular-nums">{rateLimit?.used_weight_1m ?? 0}</span>
          </div>
          <div className="flex justify-between gap-6 text-[11px]">
            <span className="text-dim">Limit:</span>
            <span className="font-mono tabular-nums">{rateLimit?.limit ?? 2400}</span>
          </div>
          <div className="flex justify-between gap-6 text-[11px] pt-1 border-t border-border/30">
            <span className="text-dim">Cache Hit Ratio:</span>
            <span className="font-mono text-green font-bold tabular-nums">{cacheMetrics.hit_ratio_pct}%</span>
          </div>
          {breakdown && Object.keys(breakdown).length > 0 && (
            <div className="mt-1 pt-1 border-t border-border/30 flex flex-col gap-1">
              <span className="text-[10px] font-bold text-dim uppercase tracking-wider">Active REST Calls</span>
              <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto pr-0.5 text-[10px] font-mono">
                {Object.entries(breakdown).map(([label, count]) => (
                  <span key={label} className="px-1.5 py-0.5 rounded bg-surface/80 border border-border/50 text-text flex items-center gap-1">
                    <span className="text-accent font-bold">{count}</span>
                    <span className="truncate max-w-[95px]" title={label}>{label}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
          {rateLimitLastSync && (
            <div className="flex justify-between gap-6 mt-1 pt-1 border-t border-border/30 text-[10.5px]">
              <span className="text-dim">Last Sync:</span>
              <span className="text-accent font-mono">{new Date(rateLimitLastSync).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' })}</span>
            </div>
          )}
        </div>
      }
    >
      <div
        tabIndex={0}
        role="region"
        aria-label={`Binance API Weight: ${rateLimit ? `${rateLimit.used_weight_1m ?? 0} of ${rateLimit.limit ?? 2400} used` : 'Unknown'}`}
        className="w-full cursor-help rounded-lg transition-all focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none p-0.5"
      >
        <SystemMetric
          icon={Activity}
          label="Rate"
          value={rateLimit ? `${rateLimit.used_weight_1m ?? 0}/${rateLimit.limit ?? 2400}` : '---/---'}
          colorClass={rateLimit ? ((rateLimit.used_weight_1m ?? 0) > (rateLimit.limit ?? 2400) * 0.8 ? "text-red" : (rateLimit.used_weight_1m ?? 0) > (rateLimit.limit ?? 2400) * 0.5 ? "text-amber" : "text-green") : "text-dim"}
          compact={compact}
        />
      </div>
    </Tooltip>

    <>
      {!compact && (
        <div className="w-full flex flex-col gap-2">
          {/* Compact Connectivity Summary Strip (full SRE telemetry opens in drawer) */}
          <div className={cn(
            "flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border text-[11px] font-mono",
            (isBanned || isGeoBlocked) ? "border-red/40 bg-red/5" : "border-border/50 bg-background/40"
          )}>
            <div className="flex items-center gap-1.5 min-w-0">
              <SignalBars latency={liveLatency} />
              <span className={cn("font-bold tabular-nums", pingColor)}>
                {liveLatency !== null ? `${liveLatency}ms` : '---'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className={cn("text-[10.5px] font-bold uppercase", udsStatus === 'CONNECTED' ? "text-green" : "text-red")}>
                UDS {udsStatus === 'CONNECTED' ? 'LIVE' : 'OFF'}
              </span>
              <Tooltip content="Probe fresh Live & Testnet REST latency">
                <button
                  type="button"
                  onClick={() => fetchHealth(true)}
                  disabled={probeLoading}
                  aria-label="Probe Fresh"
                  className="p-1 rounded-md border border-border/50 hover:border-accent/40 text-dim hover:text-accent transition-colors cursor-pointer"
                >
                  <RefreshCw size={11} className={cn(probeLoading && "animate-spin text-accent")} />
                </button>
              </Tooltip>
            </div>
          </div>

          {(isBanned || isGeoBlocked || banUntilMs) && (
            <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg bg-red/15 border border-red/35 text-red text-[10.5px] font-mono">
              <span className="flex items-center gap-1 font-bold truncate tabular-nums whitespace-nowrap">
                <ShieldX size={12} className="shrink-0" />
                {isGeoBlocked ? 'Geo-Blocked' : !banCountdown.expired ? `Ban: ${banCountdown.text}` : 'Ban Lifted'}
              </span>
              {isBanned && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await sessionAPI.clearBan();
                      useTradingStore.setState(st => ({
                        apiStatus: { ...st.apiStatus, isBanned: false, isRateLimited: false, banUntil: null }
                      }));
                      fetchHealth(true);
                    } catch (e) {
                      console.error('Failed to clear ban:', e);
                    }
                  }}
                  className="px-2 py-0.5 rounded bg-red/20 border border-red/35 font-bold uppercase text-[10px] hover:bg-red/30 cursor-pointer shrink-0"
                >
                  Clear
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setIsMobileDiagOpen(true)}
            aria-label="Open System Telemetry & Diagnostics"
            className="w-full min-h-[34px] px-2.5 py-1.5 rounded-xl bg-surface-elevated/60 hover:bg-surface-elevated border border-border/60 hover:border-accent/40 text-[11px] font-semibold text-dim hover:text-text flex items-center justify-between gap-2 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <span className="flex items-center gap-1.5 truncate">
              <Server size={13} className="text-accent shrink-0" />
              <span>Diagnostics</span>
            </span>
            <span className="text-[10.5px] font-mono text-dim tabular-nums shrink-0">
              {cacheMetrics.hit_ratio_pct}% hit
            </span>
          </button>
        </div>
      )}

      {compact && (
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <div className="flex items-center gap-1 text-[10.5px] font-mono shrink-0">
            <SignalBars latency={liveLatency} />
            <span className={cn("font-bold tabular-nums", pingColor)}>
              {liveLatency !== null ? `${liveLatency}ms` : '---'}
            </span>
          </div>
          <div className="w-px h-3 bg-border/50" />
          <SystemMetric
            icon={Zap}
            label="REST"
            value={app.api_requests_total ?? '---'}
            colorClass="text-accent"
            compact={compact}
          />
          <div className="w-px h-3 bg-border/50" />
          <div className="flex items-center gap-1.5 shrink-0">
             <span className={cn("text-[10.5px] font-mono font-bold uppercase hidden xs:inline", udsStatus === 'CONNECTED' ? "text-green" : "text-red")}>UDS</span>
             <PulseDot color={udsStatus === 'CONNECTED' ? "bg-green" : "bg-red"} />
             <button
               type="button"
               onClick={() => setIsMobileDiagOpen(true)}
               aria-label="Open system telemetry & diagnostic breakdown"
               className="p-1.5 rounded-md bg-surface border border-border/60 text-dim hover:text-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none transition-colors cursor-pointer"
             >
               <Info size={13} />
             </button>
          </div>
        </div>
      )}
    </>

    {/* Unified Diagnostic & Telemetry Drawer (Desktop & Mobile) */}
    <Drawer.Root open={isMobileDiagOpen} onOpenChange={setIsMobileDiagOpen} repositionInputs={false}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[100]" />
        <Drawer.Content className="bg-background border-t border-border flex flex-col rounded-t-[24px] fixed inset-x-0 bottom-0 max-h-[85vh] max-w-2xl mx-auto z-[101] focus:outline-none shadow-[0_-20px_50px_rgba(0,0,0,0.5)] overflow-hidden">
          <div className="p-3 bg-background rounded-t-[24px] flex flex-col items-center shrink-0 border-b border-border/50">
            <div className="w-10 h-1 bg-border rounded-full mb-2.5" />
            <div className="w-full flex items-center justify-between px-2">
              <div className="flex items-center gap-2 text-sm font-bold text-text">
                <Activity size={16} className="text-accent" /> System Telemetry & Diagnostics
              </div>
              <Drawer.Close asChild>
                <button type="button" aria-label="Close telemetry drawer" className="p-1.5 rounded-lg hover:bg-surface-elevated text-dim hover:text-text transition-colors cursor-pointer">
                  <X size={16} />
                </button>
              </Drawer.Close>
            </div>
            <VisuallyHidden>
              <Drawer.Title>System Telemetry & Diagnostics</Drawer.Title>
              <Drawer.Description>Real-time REST call distribution, cache metrics, pipeline health, and diagnostic snippet exporter.</Drawer.Description>
            </VisuallyHidden>
          </div>

          <div className="p-4 overflow-y-auto flex flex-col gap-4 text-xs">
            <div className="flex items-center justify-between gap-2 p-3 bg-surface border border-border/60 rounded-xl flex-wrap">
              <div className="flex items-center gap-2">
                <PulseDot color={wsStatus === 'live' ? "bg-green" : "bg-amber"} />
                <span className="font-semibold text-xs text-text">{wsStatus === 'live' ? 'WebSocket Live' : 'WebSocket Offline'}</span>
                {lastProbeTs && (
                  <span className="text-[11px] font-mono text-dim">
                    · {new Date(lastProbeTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Btn variant="outline" size="sm" onClick={() => fetchHealth(true)} disabled={probeLoading} className="text-[11px] flex items-center gap-1.5">
                  <RefreshCw size={12} className={cn(probeLoading && "animate-spin text-accent")} />
                  Probe Fresh
                </Btn>
                <Btn variant="ghost" size="sm" onClick={handleCopyDiagnostics} className="text-[11px] border border-accent/35 bg-accent/10 text-accent hover:bg-accent/15 flex items-center gap-1.5">
                  {copiedDiag ? <Check size={12} className="text-green" /> : <Copy size={12} />}
                  {copiedDiag ? "Copied Snippet" : "Copy Diag"}
                </Btn>
              </div>
            </div>

            {(isBanned || isGeoBlocked || banUntilMs) && (
              <div className="p-3 bg-red/15 border border-red/40 rounded-xl flex items-center justify-between gap-2 font-mono text-red">
                <div className="flex items-center gap-2 min-w-0">
                  <Clock size={14} className="shrink-0" />
                  <span className="font-bold text-[11px] uppercase truncate tabular-nums whitespace-nowrap">
                    {isGeoBlocked ? 'Geo-Blocked (451)' : !banCountdown.expired ? `IP Ban Cooldown: ${banCountdown.text}` : 'IP Cooldown Completed'}
                  </span>
                </div>
                {isBanned && (
                  <Btn
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      try {
                        await sessionAPI.clearBan();
                        useTradingStore.setState(st => ({
                          apiStatus: { ...st.apiStatus, isBanned: false, isRateLimited: false, banUntil: null }
                        }));
                        fetchHealth(true);
                      } catch (e) {
                        console.error('Failed to clear ban:', e);
                      }
                    }}
                    className="text-[11px] border-red/40 hover:bg-red/20 text-red shrink-0"
                  >
                    Clear Lock
                  </Btn>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono">
              <div className="p-3 bg-surface border border-border/60 rounded-xl flex flex-col gap-1">
                <span className="text-[10.5px] font-semibold text-dim flex items-center gap-1 font-sans">
                  <Globe size={11} className="text-accent" /> Live REST Ping
                </span>
                <div className="flex items-center justify-between">
                  <span className={cn("text-sm font-bold tabular-nums", pingColor)}>{liveLatency !== null ? `${liveLatency} ms` : '---'}</span>
                  <SignalBars latency={liveLatency} />
                </div>
              </div>
              <div className="p-3 bg-surface border border-border/60 rounded-xl flex flex-col gap-1">
                <span className="text-[10.5px] font-semibold text-dim flex items-center gap-1 font-sans">
                  <Radio size={11} className="text-accent" /> Account Stream
                </span>
                <span className={cn("text-sm font-bold", udsStatus === 'CONNECTED' ? "text-green" : "text-red")}>
                  {udsStatus === 'CONNECTED' ? 'UDS Active' : 'Offline'}
                </span>
              </div>
              <div className="p-3 bg-surface border border-border/60 rounded-xl flex flex-col gap-1">
                <span className="text-[10.5px] font-semibold text-dim font-sans">Testnet Ping</span>
                <span className="text-sm font-bold text-text tabular-nums">{testnetLatency !== null ? `${testnetLatency} ms` : '---'}</span>
              </div>
              <div className="p-3 bg-surface border border-border/60 rounded-xl flex flex-col gap-1">
                <span className="text-[10.5px] font-semibold text-dim font-sans">API Weight (1m)</span>
                <span className="text-sm font-bold text-text tabular-nums">{rateLimit?.used_weight_1m ?? 0} / {rateLimit?.limit ?? 2400}</span>
              </div>
            </div>

            {/* Cache Performance & Memory/Loop Footprints */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3 bg-surface border border-border/60 rounded-xl flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-dim flex items-center gap-1.5">
                    <Database size={12} className="text-accent" /> Cache Performance
                  </span>
                  <span className="font-mono text-[11px] font-bold text-green tabular-nums">
                    {cacheMetrics.hit_ratio_pct}% ({cacheMetrics.hits_total}h / {cacheMetrics.misses_total}m)
                  </span>
                </div>
                <div className="w-full bg-border/40 h-1.5 rounded-full overflow-hidden flex">
                  <div className="bg-green h-full transition-all duration-500" style={{ width: `${cacheMetrics.hit_ratio_pct}%` }} />
                  <div className="bg-amber/60 h-full transition-all duration-500" style={{ width: `${100 - cacheMetrics.hit_ratio_pct}%` }} />
                </div>
                {cacheMetrics.breakdown && Object.keys(cacheMetrics.breakdown).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 text-[10.5px] font-mono pt-0.5">
                    {Object.entries(cacheMetrics.breakdown).map(([domain, data]) => {
                      const tot = (data.hits || 0) + (data.misses || 0);
                      if (tot === 0) return null;
                      const ratio = Math.round(((data.hits || 0) / tot) * 100);
                      return (
                        <span key={domain} className="px-2 py-0.5 rounded-md bg-background border border-border/60 text-dim flex items-center gap-1">
                          <span className="text-text font-semibold">{domain.replace(/_/g, ' ')}:</span>
                          <span className={ratio >= 90 ? "text-green" : "text-amber"}>{ratio}%</span>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="p-3 bg-surface border border-border/60 rounded-xl flex flex-col justify-between gap-2 font-mono text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="font-sans font-semibold text-dim flex items-center gap-1.5">
                    <Server size={12} className="text-accent" /> Memory & Loops
                  </span>
                  <span className="text-text font-bold tabular-nums">{resourceFootprints.heap_used_mb || 0}MB / {resourceFootprints.heap_total_mb || 0}MB</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-dim">
                  <div className="flex justify-between">
                    <span>Hot Loop:</span>
                    <span className={cn("font-bold tabular-nums", app.hot_loop_ms > 100 ? "text-red" : "text-text")}>{app.hot_loop_ms ?? 0}ms</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Main Loop:</span>
                    <span className={cn("font-bold tabular-nums", app.main_loop_ms > 500 ? "text-red" : "text-text")}>{app.main_loop_ms ?? 0}ms</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Calls:</span>
                    <span className="text-accent font-bold tabular-nums">{app.api_requests_total ?? '---'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Success:</span>
                    <span className={cn("font-bold tabular-nums", app.api_success_rate_pct < 95 ? "text-amber" : "text-green")}>
                      {app.api_success_rate_pct ? `${app.api_success_rate_pct}%` : '100%'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-2 border-t border-border/40">
              <span className="text-[11px] font-semibold text-dim">Pipeline Health</span>
              <LoopVisualizer pipeline={app.loop_pipeline} />
            </div>

            {breakdown && Object.keys(breakdown).length > 0 && (
              <div className="flex flex-col gap-2 pt-2 border-t border-border/40">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-dim flex items-center gap-1.5">
                    <Filter size={12} className="text-accent" /> REST Endpoint Call Distribution
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {endpointOptions.map(ep => (
                    <button
                      key={ep}
                      type="button"
                      aria-pressed={selectedEndpoint === ep}
                      onClick={() => setSelectedEndpoint(ep)}
                      className={cn(
                        "min-h-[32px] sm:min-h-[24px] px-2.5 py-1 rounded-lg text-[10px] font-mono font-semibold shrink-0 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                        selectedEndpoint === ep
                          ? "bg-accent text-on-accent shadow-xs"
                          : "bg-surface border border-border/60 text-dim hover:text-text"
                      )}
                    >
                      {ep === 'all' ? 'All Calls' : ep}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                  {Object.entries(breakdown)
                    .filter(([label]) => selectedEndpoint === 'all' || label === selectedEndpoint)
                    .map(([label, count]) => (
                      <span key={label} className="px-2 py-1 rounded-lg bg-surface border border-border/60 text-text flex items-center gap-1.5 tabular-nums">
                        <span className="text-accent font-bold">{count}</span>
                        <span className="truncate max-w-[140px]" title={label}>{label}</span>
                      </span>
                    ))}
                </div>
              </div>
            )}

            {recommendations.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-2 border-t border-border/40">
                <span className="text-[11px] font-semibold text-dim">SRE Guidance</span>
                <div className="flex flex-col gap-1">
                  {recommendations.slice(0, 4).map((rec, idx) => (
                    <span key={idx} className="text-[11px] text-dim leading-snug flex items-start gap-1.5">
                      <span className="text-accent shrink-0">→</span> {rec}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>

  </div>
  );
};
