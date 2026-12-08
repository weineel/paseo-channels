import { useEffect, useState } from 'react';

export function useResource<T>(load: (() => Promise<T>) | null, intervalMs = 0) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ load: typeof load; data?: T; error?: string }>();
  useEffect(() => {
    if (!load) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function fetchValue() {
      try {
        const data = await load!();
        if (active) setResult({ load, data });
      } catch {
        if (active) setResult({ load, error: '读取失败，请重试。' });
      } finally {
        if (active && intervalMs) timer = setTimeout(fetchValue, intervalMs);
      }
    }
    void fetchValue();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [load, version, intervalMs]);
  return {
    data: result?.load === load ? result?.data : undefined,
    error: result?.load === load ? result?.error : undefined,
    refresh: () => setVersion((value) => value + 1),
  };
}
