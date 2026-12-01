import { useCallback, useEffect, useState } from 'react';
import { sessionAPI } from '../api/client';
import {
  mergePromotionEvents,
  normalizePromotionEvent,
  readLocalPromotionEvents,
  writeLocalPromotionEvents,
} from '../utils/promotionTimeline';

// Lightweight shared in-memory store so DashboardView, HistoryView & ConfigModal stay instantly in sync
// without redundant network fetches or polling.
let sharedEventsCache = readLocalPromotionEvents();
const listeners = new Set();

function notifySubscribers(nextEvents) {
  sharedEventsCache = nextEvents;
  writeLocalPromotionEvents(nextEvents);
  listeners.forEach((fn) => {
    try {
      fn(nextEvents);
    } catch (_) {}
  });
}

/**
 * Imperative optimistic recorder for promotions, demotions, and config_change diffs.
 * Safe to invoke from DashboardView (e.g. handleConfigSave) without mounting a polling hook.
 * Updates UI cache in 0ms and persists asynchronously to /session/promotion-events.
 */
export async function recordTimelineEvent(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const optimistic = normalizePromotionEvent({
    ...payload,
    id:
      payload.id ||
      `local-${payload.timestamp || Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  });
  if (optimistic) {
    notifySubscribers(mergePromotionEvents([], [optimistic, ...sharedEventsCache], 200));
  }
  try {
    const res = await sessionAPI.recordPromotionEvent(payload);
    const saved = res?.data?.event ? normalizePromotionEvent(res.data.event) : null;
    if (saved) {
      notifySubscribers(mergePromotionEvents([saved], sharedEventsCache, 200));
      return saved;
    }
  } catch (_) {
    // Local optimistic copy already persisted as fallback
  }
  return optimistic;
}

/**
 * Shared, abort-safe hook for loading & recording strategy evolution events
 * (promotions, demotions, and config changes).
 * - Zero polling: fetches once per mode/mount (or on explicit refresh).
 * - Optimistic write: UI reflects new changes in 0ms and persists to backend + bounded local fallback.
 */
export function usePromotionEvents({ mode = 'paper', enabled = true } = {}) {
  const normalizedMode = mode && mode !== 'all' ? String(mode).toLowerCase() : 'all';
  const [events, setEvents] = useState(() => sharedEventsCache);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const onUpdate = (next) => setEvents(next);
    listeners.add(onUpdate);
    // Sync in case cache updated before mount
    setEvents(sharedEventsCache);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const fetchEvents = useCallback(
    async (signal) => {
      if (!enabled) return;
      setLoading(true);
      try {
        const res = await sessionAPI.getPromotionEvents(
          { mode: normalizedMode, limit: 200 },
          signal ? { signal } : {}
        );
        const serverList = Array.isArray(res?.data?.events)
          ? res.data.events
          : Array.isArray(res?.data)
            ? res.data
            : [];
        if (signal?.aborted) return;
        const merged = mergePromotionEvents(serverList, sharedEventsCache, 200);
        notifySubscribers(merged);
      } catch (_) {
        // Silently keep local fallback cache when backend endpoint is unreachable
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [enabled, normalizedMode]
  );

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    fetchEvents(controller.signal);
    return () => controller.abort();
  }, [enabled, fetchEvents]);

  const recordEvent = useCallback((payload) => recordTimelineEvent(payload), []);

  const refreshEvents = useCallback(() => {
    return fetchEvents();
  }, [fetchEvents]);

  return {
    promotionEvents: events,
    promotionEventsLoading: loading,
    recordPromotionEvent: recordEvent,
    refreshPromotionEvents: refreshEvents,
  };
}
