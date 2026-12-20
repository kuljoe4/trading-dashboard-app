import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { cn } from './primitives';
import {
  normalizeStreamProgress,
  computeSmoothDisplayPct,
  formatElapsedDuration,
  formatEtaDuration,
  selectAdaptiveTickerMessage,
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
  },
  accent: {
    container: 'bg-accent/5 border-accent/25',
    icon: 'text-accent',
    message: 'text-text',
    pct: 'text-accent',
    bar: 'bg-gradient-to-r from-accent via-accent to-blue-400',
  },
};

/**
 * Reusable live streaming progress bar & adaptive, zero-CLS message ticker.
 *
 * - Fast runs (< 3.5s): displays calm, high-level phase summaries instead of rapid chatter
 * - Long runs (>= 3.5s): automatically expands to detailed per-symbol/bar/variation updates
 *   throttled to a readable >= 1.35s dwell per message
 * - Zero CLS: fixed single-line slot heights, fixed-width tabular percentage, and CSS layout containment
 */
export const LiveProgressTicker = ({
  progress = null,
  isRunning = false,
  keepMountedOnStop = false,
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

  const committedMsgRef = useRef('');
  const committedPhaseRef = useRef('');
  const committedAtRef = useRef(0);

  const [tickNow, setTickNow] = useState(() => Date.now());
  const [committedMessage, setCommittedMessage] = useState('');

  // Reset run trackers whenever a new run begins
  useEffect(() => {
    if (!isRunning) {
      if (!keepMountedOnStop) {
        committedMsgRef.current = '';
        committedPhaseRef.current = '';
        committedAtRef.current = 0;
        setCommittedMessage('');
      }
      return;
    }
    const now = Date.now();
    runStartRef.current = now;
    lastServerFrameAtRef.current = now;
    lastServerSignatureRef.current = '';
    highWaterPctRef.current = Math.max(2, normalized.pct || 0);
    hasServerFramesRef.current = Boolean(progress && progress.phase && progress.phase !== 'init');
    committedMsgRef.current = '';
    committedPhaseRef.current = '';
    committedAtRef.current = 0;
    setTickNow(now);
  }, [isRunning, keepMountedOnStop]);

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

  // Lightweight 250ms clock for smooth elapsed timer, progress glide, and dwell-paced message updates
  useEffect(() => {
    if (!isRunning) return undefined;
    const id = setInterval(() => {
      setTickNow(Date.now());
    }, 250);
    return () => clearInterval(id);
  }, [isRunning]);

  // Adaptive ticker message selection (fast = concise summaries, long = detailed with readable dwell)
  useEffect(() => {
    if (!isRunning) return;
    const now = tickNow;
    const elapsedMs = Math.max(0, now - runStartRef.current, normalized.elapsedMs || 0);
    const silentMs = Math.max(0, now - lastServerFrameAtRef.current);
    const hintIdx = silentMs >= 3800 && Array.isArray(idleHints) && idleHints.length > 0
      ? Math.floor((silentMs - 3800) / 3000) % idleHints.length
      : -1;
    const idleHint = hintIdx >= 0 ? idleHints[hintIdx] : '';

    const decision = selectAdaptiveTickerMessage({
      normalized,
      elapsedMs,
      lastCommittedMessage: committedMsgRef.current,
      lastCommittedPhase: committedPhaseRef.current,
      msSinceLastCommit: committedAtRef.current > 0 ? Math.max(0, now - committedAtRef.current) : Infinity,
      idleHint,
      fallback: fallbackMessage,
    });

    if (decision.changed) {
      committedMsgRef.current = decision.message;
      committedPhaseRef.current = decision.phase;
      committedAtRef.current = now;
      setCommittedMessage(decision.message);
    }
  }, [isRunning, tickNow, normalized, idleHints, fallbackMessage]);

  if (!isRunning && !keepMountedOnStop) return null;

  const silentMs = Math.max(0, tickNow - lastServerFrameAtRef.current);
  const displayPct = computeSmoothDisplayPct({
    highWaterPct: Math.max(highWaterPctRef.current, normalized.pct),
    msSinceLastServerFrame: silentMs,
    hasServerFrames: hasServerFramesRef.current,
  });

  const clientElapsedMs = Math.max(0, tickNow - runStartRef.current);
  const effectiveElapsedMs = Math.max(clientElapsedMs, normalized.elapsedMs || 0);
  const etaLabel = formatEtaDuration(normalized.etaMs);
  const activeMessage = committedMessage || normalized.message || fallbackMessage;

  // Compact single-line telemetry (fixed height so it never triggers CLS)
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
        'flex flex-col gap-1.5 min-w-0 [contain:layout_style]',
        bordered && `p-3 rounded-xl border ${palette.container}`,
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 min-w-0 h-[18px]">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {icon === 'sparkles' ? (
            <Sparkles size={12} className={cn('shrink-0 animate-pulse', palette.icon)} />
          ) : (
            <RefreshCw size={12} className={cn('shrink-0 animate-spin', palette.icon)} />
          )}
          <div className="min-w-0 flex-1 overflow-hidden h-[18px] leading-[18px]">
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
        <span className={cn('text-[11px] font-mono font-bold tabular-nums shrink-0 min-w-[3.4ch] text-right', palette.pct)}>
          {displayPct}%
        </span>
      </div>

      {/* GPU-composited scaleX progress bar with smooth shimmer sweep */}
      <div className="w-full h-1.5 rounded-full bg-background/85 border border-border/40 overflow-hidden shrink-0">
        <div
          className={cn(
            'h-full w-full rounded-full origin-left will-change-transform transition-transform duration-300 ease-out live-progress-shimmer',
            palette.bar,
          )}
          style={{ transform: `scaleX(${Math.max(0.03, Math.min(1, displayPct / 100))})` }}
        />
      </div>

      {showTelemetry && (
        <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-dim min-w-0 h-[16px] leading-[16px] overflow-hidden shrink-0">
          <span className="truncate whitespace-nowrap">{telemetryParts.join(' · ')}</span>
          <span
            className={cn(
              'shrink-0 font-semibold min-w-[1px] text-right whitespace-nowrap',
              normalized.runningPnl !== null && normalized.phase === 'simulating'
                ? (normalized.runningPnl >= 0 ? 'text-green' : 'text-red')
                : 'opacity-0 select-none',
            )}
            aria-hidden={!(normalized.runningPnl !== null && normalized.phase === 'simulating')}
          >
            {normalized.runningPnl !== null && normalized.phase === 'simulating'
              ? `${normalized.runningPnl >= 0 ? '+' : '-'}$${Math.abs(normalized.runningPnl).toFixed(2)}`
              : ''}
          </span>
        </div>
      )}
    </div>
  );
};

export default LiveProgressTicker;
