import { useEffect, useState } from 'react';

const getInitialOnline = () => {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
};

/**
 * Tracks browser online/offline connectivity reactively via window online/offline events.
 */
export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(getInitialOnline);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Sync once on mount in case connectivity changed between initial render and effect mount
    setIsOnline(getInitialOnline());

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

export default useOnlineStatus;
