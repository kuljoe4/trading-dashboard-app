import { useState, useEffect } from 'react';

const getInitialHidden = () => {
  if (typeof document === 'undefined') return false;
  return Boolean(document.hidden);
};

/**
 * Tracks page foreground/background state across the full Mobile Page Lifecycle API:
 * - visibilitychange (standard tab switch / app background)
 * - freeze / resume (Android Chrome tab freezer)
 * - pagehide / pageshow (Android/iOS BFCache restore where visibilitychange may not pair cleanly)
 */
export const useVisibility = () => {
  const [isHidden, setIsHidden] = useState(getInitialHidden);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;

    const handleVisibilityChange = () => {
      setIsHidden(Boolean(document.hidden));
    };

    const handleFreeze = () => {
      setIsHidden(true);
    };

    const handleResume = () => {
      setIsHidden(Boolean(document.hidden));
    };

    const handlePageHide = () => {
      setIsHidden(true);
    };

    const handlePageShow = (event) => {
      if (event?.persisted || !document.hidden) {
        setIsHidden(false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('freeze', handleFreeze);
    document.addEventListener('resume', handleResume);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('freeze', handleFreeze);
      document.removeEventListener('resume', handleResume);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  return isHidden;
};

/**
 * Fires a callback on mobile OS wakeup signals that can occur without a hidden->visible flip
 * (e.g. Android Chrome `resume` from frozen state, `pageshow` BFCache restore, or `online` recovery).
 */
export const usePageWakeup = (onWakeup) => {
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined' || typeof onWakeup !== 'function') {
      return undefined;
    }

    const handleResume = () => {
      if (!document.hidden) onWakeup('resume');
    };
    const handlePageShow = (event) => {
      if (event?.persisted && !document.hidden) onWakeup('pageshow');
    };
    const handleOnline = () => {
      if (!document.hidden) onWakeup('online');
    };

    document.addEventListener('resume', handleResume);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('resume', handleResume);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handleOnline);
    };
  }, [onWakeup]);
};

