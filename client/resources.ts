import { useEffect, useRef, useState } from 'react';

export function useResource<T>(
  load: (() => Promise<T>) | null,
  intervalMs = 0,
  { retainDataOnError = false } = {},
) {
  const [version, setVersion] = useState(0);
  const refreshVersion = useRef(0);
  const [result, setResult] = useState<{ load: typeof load; data?: T; error?: true }>();
  function refresh() {
    refreshVersion.current += 1;
    setVersion(refreshVersion.current);
  }
  useEffect(() => {
    if (!load) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const isCurrent = () => active && refreshVersion.current === version;
    async function fetchValue() {
      try {
        const data = await load!();
        if (isCurrent()) setResult({ load, data });
      } catch {
        if (isCurrent()) setResult((previous) => ({
          load,
          error: true,
          data: retainDataOnError && previous?.load === load ? previous.data : undefined,
        }));
      } finally {
        if (isCurrent() && intervalMs) timer = setTimeout(fetchValue, intervalMs);
      }
    }
    void fetchValue();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [load, version, intervalMs, retainDataOnError]);
  return {
    data: result?.load === load ? result?.data : undefined,
    error: result?.load === load ? result?.error : undefined,
    updateData(update: (current: T | undefined) => T) {
      setResult((previous) => ({ load, data: update(previous?.load === load ? previous?.data : undefined) }));
      refresh();
    },
    refresh,
  };
}
