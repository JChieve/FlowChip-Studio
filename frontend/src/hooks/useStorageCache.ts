import { useCallback, useState } from 'react';
import { cleanupStorageCache, fetchStorageStats } from '../api';
import type { StorageCleanupResult, StorageStats } from '../types';

export function useStorageCache() {
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [lastCleanup, setLastCleanup] = useState<StorageCleanupResult | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchStorageStats();
      setStats(data);
    } finally {
      setLoading(false);
    }
  }, []);

  const cleanup = useCallback(
    async (keepLatestJobs = 3) => {
      setCleaning(true);
      try {
        const res = await cleanupStorageCache(keepLatestJobs);
        setLastCleanup(res);
        await refresh();
        return res;
      } finally {
        setCleaning(false);
      }
    },
    [refresh]
  );

  return { stats, loading, cleaning, lastCleanup, refresh, cleanup };
}
