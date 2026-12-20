import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { cn } from './primitives';
import {
  normalizeStreamProgress,
  computeSmoothDisplayPct,
  formatElapsedDuration,
  formatEtaDuration,
} from '../../utils/streamProgress';

const DEFAULT_IDLE_HINTS = [
  'Downloading historical candles from exchange…',
  'Warming up strategy indicators & filters…',
  'Aligning multi-timeframe candle windows…',
  'Evaluating entries, stops & trailing exits…',
];

const ACCENT_STYLES = {
  purple: {
    container: 'bg-purple/5 border-purple/25',
    icon: 'text-purple-300',
    message: 'text-purple-200',
    pct: 'text-purple-300',
    bar: 'bg-gradient-to-r from-purple-500 via-purple-400 to-fuchsia-400',
    dot: 'bg-purple-400',
  },
  accent: {
    container: 'bg-accent/5 border-accent/25',
    icon: 'text-accent',
    message: 'text-text',
    pct: 'text-accent',
    bar: 'bg-gradient-to-r from-accent via-accent to-blue-400',
    dot: 'bg-accent',
  },
};

/**
 * Reusable live streaming progress bar & animated message ticker.
 *
 * - Smooth GPU-composited `scaleX` bar with subtle `.live-progress-shimmer` highlight
 * - Animated `.animate-ticker-in` message swaps as backend stages/symbols/bars stream
 * - Live client-side elapsed timer & monotonic progress smoothing so multi-second
 *   Binance kline fetches never appear frozen at 0%
 */
export const LiveProgressTicker = ({
  progress = null,
  isRunning = false,
  accent = 'accent',
  icon = 'spinner',
  fallbackMessage = 'Processing simulation…',
  idleHints = DEFAULT_IDLE_HINTS,
  showTelemetry = true,
  bordered = true,
  className = '',
}) => {
  const palette = ACCENT_STYLES[accent] || ACCENT_STYLES.accent;
  const normalized = useMemo(
    () => normalizeStreamProgress(progress, fallbackMessage),
    [progress, fallbackMessage],
  );

  const runStartRef = useRef(Date.now());
  const lastServerFrameAtRef = useRef(Date.now());
  const lastServerSignatureRef = useRef('');
  const highWaterPctRef = useRef(0);
  const hasServerFramesRef = useRef(false);

  const [tickNow, setTickNow] = useState(() => Date.now());
  const [hintIdx, setHintIdx] = useState(0);

  // Reset run trackers whenever a new run begins
  useEffect(() => {
    if (!isRunning) return;
    const now = Date.now();
    runStartRef.current = now;
    lastServerFrameAtRef.current = now;
    lastServerSignatureRef.current = '';
    highWaterPctRef.current = Math.max(2, normalized.pct || 0);
    hasServerFramesRef.current = Boolean(progress && progress.phase && progress.phase !== 'init');
    setTickNow(now);
    setHintIdx(0);
  }, [isRunning]);

  // Track real incoming backend progress frames monotonically
  useEffect(() => {
    if (!isRunning || !progress) return;
    const sig = `${normalized.phase}|${normalized.pct}|${normalized.message}|${normalized.symbolsDone}|${normalized.barsProcessed}|${normalized.iteration}`;
    if (sig !== lastServerSignatureRef.current) {
      lastServerSignatureRef.current = sig;
      lastServerFrameAtRef.current = Date.now();
      if (normalized.phase !== 'init' && normalized.pct > 0) {
        hasServerFramesRef.current = true;
      }
      if (normalized.pct > highWaterPctRef.current) {
        highWaterPctRef.current = normalized.pct;
      }
    }
  }, [isRunning, progress, normalized]);

  // Lightweight 250ms ticker clock for smooth elapsed timer, progress glide, and idle hint rotation
  useEffect(() => {
    if (!isRunning) return undefined;
    const id = setInterval(() => {
      const now = Date.now();
      setTickNow(now);
      const silentMs = now - lastServerFrameAtRef.current;
      if (silentMs >= 3200 && Array.isArray(idleHints) && idleHints.length > 0) {
        setHintIdx(Math.floor((silentMs - 3200) / 2800) % idleHints.length);
      } else {
        setHintIdx(0);
      }
    }, 250);
    return () => clearInterval(id);
  }, [isRunning, idleHints]);

  if (!isRunning) return null;

  const silentMs = Math.max(0, tickNow - lastServerFrameAtRef.current);
  const displayPct = computeSmoothDisplayPct({
    highWaterPct: Math.max(highWaterPctRef.current, normalized.pct),
    msSinceLastServerFrame: silentMs,
    hasServerFrames: hasServerFramesRef.current,
  });

  const clientElapsedMs = Math.max(0, tickNow - runStartRef.current);
  const effectiveElapsedMs = Math.max(clientElapsedMs, normalized.elapsedMs || 0);
  const etaLabel = formatEtaDuration(normalized.etaMs);

  const showIdleHint = silentMs >= 3200 && Array.isArray(idleHints) && idleHints.length > 0;
  const activeMessage = showIdleHint
    ? `${normalized.message} · ${idleHints[hintIdx]}`
    : normalized.message;

  // Build compact inline telemetry details from available structured fields
  const telemetryParts = [];
  if (normalized.totalIterations > 0) {
    telemetryParts.push(`Var ${Math.min(normalized.totalIterations, Math.max(1, normalized.iteration))}/${normalized.totalIterations}`);
    if (normalized.validCount > 0) {
      telemetryParts.push(`${normalized.validCount} qualified`);
    }
    if (normalized.bestScore !== null) {
      telemetryParts.push(`Best ${normalized.bestScore.toFixed(1)}`);
    }
  } else {
    if (normalized.symbolsTotal > 0) {
      telemetryParts.push(`${normalized.symbolsDone}/${normalized.symbolsTotal} pairs`);
    }
    if (normalized.barsTotal > 0) {
      telemetryParts.push(`${normalized.barsProcessed.toLocaleString()}/${normalized.barsTotal.toLocaleString()} bars`);
    }
    if (normalized.tradesClosed > 0 || normalized.openPositions > 0) {
      telemetryParts.push(`${normalized.tradesClosed} trade${normalized.tradesClosed === 1 ? '' : 's'}`);
    }
  }
  telemetryParts.push(formatElapsedDuration(effectiveElapsedMs));
  if (etaLabel) telemetryParts.push(etaLabel);

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'flex flex-col gap-1.5 min-w-0',
        bordered && `p-3 rounded-xl border ${palette.container}`,
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {icon === 'sparkles' ? (
            <Sparkles size={12} className={cn('shrink-0 animate-pulse', palette.icon)} />
          ) : (
            <RefreshCw size={12} className={cn('shrink-0 animate-spin', palette.icon)} />
          )}
          <div className="min-w-0 flex-1 overflow-hidden h-[17px] leading-[17px]">
            <span
              key={activeMessage}
              className={cn(
                'block text-[11px] font-medium truncate animate-ticker-in',
                palette.message,
              )}
              title={activeMessage}
            >
              {activeMessage}
            </span>
          </div>
        </div>
        <span className={cn('text-[11px] font-mono font-bold tabular-nums shrink-0', palette.pct)}>
          {displayPct}%
        </span>
      </div>

      {/* GPU-composited scaleX progress bar with smooth shimmer sweep */}
      <div className="w-full h-1.5 rounded-full bg-background/85 border border-border/40 overflow-hidden">
        <div
          className={cn(
            'h-full w-full rounded-full origin-left will-change-transform transition-transform duration-300 ease-out live-progress-shimmer',
            palette.bar,
          )}
          style={{ transform: `scaleX(${Math.max(0.03, Math.min(1, displayPct / 100))})` }}
        />
      </div>

      {showTelemetry && telemetryParts.length > 0 && (
        <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-dim min-w-0">
          <span className="truncate">{telemetryParts.join(' · ')}</span>
          {normalized.runningPnl !== null && normalized.phase === 'simulating' && (
            <span
              className={cn(
                'shrink-0 font-semibold',
                normalized.runningPnl >= 0 ? 'text-green' : 'text-red',
              )}
            >
              {normalized.runningPnl >= 0 ? '+' : '-'}${Math.abs(normalized.runningPnl).toFixed(2)}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

export default LiveProgressTicker;
