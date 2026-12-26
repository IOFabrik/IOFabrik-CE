import { useEffect, useRef } from 'react';

interface UseStatusPollingOptions {
  enabled: boolean;
  repositoryKey?: string | null;
  intervalMs: number;
  onRefreshStatus: () => Promise<void> | void;
}

/** Refreshes the status at a fixed interval. The caller reads the first status itself. */
export function useStatusPolling({
  enabled,
  repositoryKey,
  intervalMs,
  onRefreshStatus,
}: UseStatusPollingOptions): void {
  const refreshStatusRef = useRef(onRefreshStatus);

  useEffect(() => {
    refreshStatusRef.current = onRefreshStatus;
  }, [onRefreshStatus]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let inFlight = false;

    const intervalId = setInterval(async () => {
      if (inFlight) {
        return;
      }

      inFlight = true;

      try {
        await refreshStatusRef.current();
      } finally {
        inFlight = false;
      }
    }, intervalMs);

    return () => clearInterval(intervalId);
  }, [enabled, intervalMs, repositoryKey]);
}
