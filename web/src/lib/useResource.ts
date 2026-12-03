import { useEffect, useState } from "react";

type Loader<T> = (signal: AbortSignal) => Promise<T>;

interface Result<T> {
  key: string;
  load: Loader<T>;
  data?: T;
  error?: string;
}

// Retain content during same-path refreshes so the scroll container stays in place.
export function useResource<T>(key: string | null, load: Loader<T>) {
  const [result, setResult] = useState<Result<T>>();

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ key, load, data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ key, load, error: error instanceof Error ? error.message : "Unable to load data" });
        }
      },
    );
    return () => controller.abort();
  }, [key, load]);

  const current = result?.key === key ? result : undefined;
  const pending = key !== null && current?.load !== load;
  return { data: current?.data, error: pending ? undefined : current?.error, pending };
}
