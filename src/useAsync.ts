import { useCallback, useEffect, useState } from 'react';

/** Loads data with a reload() handle and surfaced errors. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(fn, deps);
  const reload = useCallback(async () => {
    try { setError(null); setData(await load()); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [load]);
  useEffect(() => { setLoading(true); void reload(); }, [reload]);
  return { data, setData, error, setError, loading, reload };
}
