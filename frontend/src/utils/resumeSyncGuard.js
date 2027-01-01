/**
 * Resume Sync Barrier, Monotonic Server-Clock Guard, and rAF Frame Coalescer.
 *
 * Eliminates rapid value jumping / stale replay when mobile browsers (especially
 * Android Chrome / PWAs) unfreeze a backgrounded renderer and drain queued OS TCP
 * WebSocket frames before the fresh post-resume status snapshot arrives.
 */

const CRITICAL_PASSTHROUGH_TYPES = new Set([
  'trade_event',
  'session_terminated',
  'api_status',
  'alert',
  'gate',
]);

const MONOTONIC_GUARDED_TYPES = new Set([
  'status',
  'session',
  'tick',
  'scanner',
  'balance_update',
]);

const EPHEMERAL_FRAME_TYPES = new Set([
  'tick',
  'scanner',
  'balance_update',
  'log',
]);

export function createResumeBarrier({ maxBarrierMs = 900 } = {}) {
  let resumeSeq = 0;
  let pendingResumeSeq = null;
  let barrierSetAt = 0;
  let lastResumeStartedAt = null;
  let lastServerTs = 0;
  let lastServerSeq = 0;

  return {
    /**
     * Arm a resume barrier before requesting a post-resume authoritative status snapshot.
     * Drops queued pre-resume ephemeral frames until the matching `_resumeSeq` status
     * arrives (or `maxBarrierMs` safety timeout elapses).
     */
    beginResume(nowTs = Date.now()) {
      resumeSeq += 1;
      pendingResumeSeq = resumeSeq;
      barrierSetAt = nowTs;
      lastResumeStartedAt = nowTs;
      return resumeSeq;
    },

    /** Explicitly unlock the barrier (e.g. on clean reconnect snapshot or engine switch). */
    clearBarrier() {
      pendingResumeSeq = null;
      barrierSetAt = 0;
    },

    /** Reset monotonic server clock on new socket connection or engine switch. */
    resetServerClock() {
      lastServerTs = 0;
      lastServerSeq = 0;
      lastResumeStartedAt = null;
    },

    getState() {
      return {
        resumeSeq,
        pendingResumeSeq,
        barrierSetAt,
        lastServerTs,
        lastServerSeq,
      };
    },

    /**
     * Evaluate whether an incoming WebSocket frame should be accepted or dropped.
     * Returns `{ accept: boolean, reason: string, unlocked?: boolean }`.
     */
    shouldAcceptFrame(payload, nowTs = Date.now()) {
      if (!payload || typeof payload !== 'object') {
        return { accept: false, reason: 'invalid_payload' };
      }

      const type = payload.type;

      // Never drop critical lifecycle/trade/ban events
      if (CRITICAL_PASSTHROUGH_TYPES.has(type)) {
        return { accept: true, reason: 'critical_passthrough' };
      }

      let unlocked = false;
      // An older resync can finish asynchronously after a newer one has already
      // been applied, even when its outgoing server timestamp is newer.
      if (
        (type === 'status' || type === 'session') &&
        typeof payload._resumeSeq === 'number' &&
        payload._resumeSeq < resumeSeq
      ) {
        return { accept: false, reason: 'stale_resume_echo' };
      }

      // 1. Active Resume Barrier check
      if (pendingResumeSeq !== null) {
        const elapsed = nowTs - barrierSetAt;

        if (type === 'status' || type === 'session') {
          if (typeof payload._resumeSeq === 'number') {
            if (payload._resumeSeq < pendingResumeSeq) {
              return { accept: false, reason: 'stale_resume_echo' };
            }
            unlocked = true;
          } else if (elapsed >= maxBarrierMs) {
            unlocked = true;
          } else if (payload._forced !== true) {
            // Legacy backend without _resumeSeq support: reject pre-resume buffered status frames
            // older than either our last known server timestamp or 5s before the resume wakeup.
            if (typeof payload._serverTs === 'number') {
              if (lastServerTs > 0 && payload._serverTs < lastServerTs) {
                return { accept: false, reason: 'stale_status_during_barrier' };
              }
              if (lastServerTs > 0 && payload._serverTs < barrierSetAt - 5000) {
                return { accept: false, reason: 'stale_buffered_status_during_barrier' };
              }
            }
            // Even a recently stamped, untagged status may have been queued before
            // resume. Modern servers echo the sequence; legacy servers fall back
            // after the bounded deadline or a fresh REST response.
            return { accept: false, reason: 'untagged_status_during_barrier' };
          } else {
            // A _forced status from a concurrent set_focus_mode while awaiting resume snapshot
            return { accept: false, reason: 'forced_status_during_barrier' };
          }
        } else if (EPHEMERAL_FRAME_TYPES.has(type)) {
          if (elapsed < maxBarrierMs) {
            return { accept: false, reason: 'pre_resume_buffered_frame' };
          }
          // Safety release after maxBarrierMs so live updates never wedge
          unlocked = true;
        }
      }

      // 2. Monotonic server timestamp / sequence check
      if (MONOTONIC_GUARDED_TYPES.has(type)) {
        const incomingTs =
          typeof payload._serverTs === 'number' && Number.isFinite(payload._serverTs) && payload._serverTs > 0
            ? payload._serverTs
            : null;
        const incomingSeq =
          typeof payload._seq === 'number' && Number.isFinite(payload._seq) && payload._seq > 0
            ? payload._seq
            : null;

        if (incomingTs !== null) {
          if (lastServerTs > 0 && incomingTs < lastServerTs) {
            return { accept: false, reason: 'stale_server_ts' };
          }
          if (
            incomingTs === lastServerTs &&
            incomingSeq !== null &&
            lastServerSeq > 0 &&
            incomingSeq < lastServerSeq
          ) {
            return { accept: false, reason: 'stale_server_seq' };
          }
          lastServerTs = incomingTs;
          if (incomingSeq !== null) {
            lastServerSeq = incomingSeq;
          }
        } else if (incomingSeq !== null) {
          if (lastServerSeq > 0 && incomingSeq < lastServerSeq) {
            return { accept: false, reason: 'stale_server_seq' };
          }
          lastServerSeq = incomingSeq;
        }
      }

      // Only a frame that passed freshness checks may release the barrier.
      if (unlocked) {
        pendingResumeSeq = null;
        barrierSetAt = 0;
      }
      return { accept: true, reason: unlocked ? 'resume_unlocked' : 'ok', unlocked };
    },

    /**
     * Guard REST `/session/status` responses from overwriting newer live WebSocket frames.
     */
    shouldAcceptRestStatus({ reqStartedAt, serverTs, lastAuthoritativeUpdateTs }) {
      // A request already in flight when the page woke is not a post-resume
      // snapshot. Keep this guard even after the matching WS echo unlocks.
      if (lastResumeStartedAt !== null && typeof reqStartedAt === 'number' && reqStartedAt < lastResumeStartedAt) {
        return false;
      }
      const incomingTs =
        typeof serverTs === 'number' && Number.isFinite(serverTs) && serverTs > 0
          ? serverTs
          : null;

      if (incomingTs !== null && lastServerTs > 0 && incomingTs < lastServerTs) {
        return false;
      }

      // If no server timestamp is present, fall back to comparing against WS updates received
      // strictly after this REST request was initiated.
      if (
        incomingTs === null &&
        typeof reqStartedAt === 'number' &&
        typeof lastAuthoritativeUpdateTs === 'number' &&
        lastAuthoritativeUpdateTs > reqStartedAt + 150
      ) {
        return false;
      }

      if (incomingTs !== null && incomingTs >= lastServerTs) {
        lastServerTs = incomingTs;
      }
      // A fresh authoritative REST status also satisfies any pending resume barrier
      if (pendingResumeSeq !== null) {
        pendingResumeSeq = null;
        barrierSetAt = 0;
      }
      return true;
    },
  };
}

/**
 * Coalesces rapid bursts of high-frequency ephemeral frames (`tick` & `scanner`)
 * so at most one state commit executes per animation frame (latest frame wins).
 */
export function createFrameCoalescer({ onTick, onScanner, schedule, cancel } = {}) {
  let pendingTick = null;
  let pendingScanner = null;
  let scheduledHandle = null;
  let usingRaf = false;

  const scheduleFlush = (fn) => {
    if (typeof schedule === 'function') {
      usingRaf = false;
      return schedule(fn);
    }
    if (typeof requestAnimationFrame === 'function') {
      usingRaf = true;
      return requestAnimationFrame(fn);
    }
    usingRaf = false;
    return setTimeout(fn, 16);
  };

  const cancelFlush = (handle) => {
    if (handle == null) return;
    if (typeof cancel === 'function') {
      cancel(handle);
      return;
    }
    if (usingRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(handle);
      return;
    }
    clearTimeout(handle);
  };

  const flush = () => {
    scheduledHandle = null;
    const tick = pendingTick;
    const scanner = pendingScanner;
    pendingTick = null;
    pendingScanner = null;

    if (tick && typeof onTick === 'function') {
      onTick(tick.payload, tick.nowTs);
    }
    if (scanner && typeof onScanner === 'function') {
      onScanner(scanner.payload, scanner.nowTs);
    }
  };

  const ensureScheduled = () => {
    if (scheduledHandle === null) {
      scheduledHandle = scheduleFlush(flush);
    }
  };

  return {
    enqueueTick(payload, nowTs = Date.now()) {
      pendingTick = { payload, nowTs };
      ensureScheduled();
    },

    enqueueScanner(payload, nowTs = Date.now()) {
      pendingScanner = { payload, nowTs };
      ensureScheduled();
    },

    /** Discard any queued older tick/scanner frames (e.g. when a newer authoritative status arrives or tab hides). */
    clearPending() {
      pendingTick = null;
      pendingScanner = null;
      if (scheduledHandle !== null) {
        cancelFlush(scheduledHandle);
        scheduledHandle = null;
      }
    },

    /** Synchronously flush queued frames (useful in tests or shutdown). */
    flushNow() {
      if (scheduledHandle !== null) {
        cancelFlush(scheduledHandle);
        scheduledHandle = null;
      }
      flush();
    },

    hasPending() {
      return pendingTick !== null || pendingScanner !== null;
    },
  };
}
