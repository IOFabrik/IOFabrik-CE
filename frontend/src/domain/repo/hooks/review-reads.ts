// A read is shared only while in flight. Once settled, the viewer owns the
// payload. Retiring a capture never disposes its Git refs underneath a reader.
export function createReviewReads(release: () => void) {
  type Pending = { promise: Promise<unknown>; controller: AbortController; subscribers: number };
  const pending = new Map<string, Pending>();
  let active = 0;
  let retired = false;

  function read<T>(key: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (retired || signal.aborted) return Promise.reject(new DOMException('Review closed', 'AbortError'));
    let entry = pending.get(key);
    if (!entry || entry.controller.signal.aborted) {
      const controller = new AbortController();
      active++;
      const promise = Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return load(controller.signal);
      }).finally(() => {
        if (pending.get(key)?.controller === controller) pending.delete(key);
        if (--active === 0 && retired) release();
      });
      entry = { promise, controller, subscribers: 0 };
      pending.set(key, entry);
    }
    const shared = entry;
    shared.subscribers++;
    const detach = () => {
      if (--shared.subscribers === 0) queueMicrotask(() => {
        if (!shared.subscribers) shared.controller.abort();
      });
    };
    signal.addEventListener('abort', detach, { once: true });
    return (shared.promise as Promise<T>).finally(() => signal.removeEventListener('abort', detach));
  }

  return { read, retire() {
    if (retired) return;
    retired = true;
    if (!active) release();
  } };
}

export type ReviewRead = ReturnType<typeof createReviewReads>['read'];
