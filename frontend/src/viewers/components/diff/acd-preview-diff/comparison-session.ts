export interface ComparisonSummary {
  available: boolean;
  changed: number;
  sourceChanged: boolean;
  kind?: 'added' | 'removed' | 'modified';
}

export interface ComparisonItem<T> {
  id: string;
  sourceChanged?: boolean;
  compare: (signal: AbortSignal) => Promise<{ summary: ComparisonSummary; detail: T }>;
}

export interface ComparisonSessionState {
  phase: 'idle' | 'scanning' | 'complete' | 'stopped';
  summaries: ReadonlyMap<string, ComparisonSummary>;
  completed: number;
  total: number;
  processingId?: string;
}

export interface ComparisonSession<T> {
  start: () => Promise<void>;
  request: (id: string) => Promise<T | undefined>;
  peek: (id: string) => T | undefined;
  snapshot: () => ComparisonSessionState;
  stop: () => void;
}

interface SessionOptions<T> {
  signal?: AbortSignal;
  detailLimit?: number;
  detailByteLimit?: number;
  estimateDetailBytes?: (detail: T) => number;
  onUpdate?: (state: ComparisonSessionState) => void;
  yieldControl?: () => Promise<void>;
}

/** Scan one captured pair in sequence, keeping summaries separate from bounded details. */
export function createComparisonSession<T>(items: readonly ComparisonItem<T>[], options: SessionOptions<T> = {}): ComparisonSession<T> {
  const itemById = new Map(items.map(item => [item.id, item]));
  if (itemById.size !== items.length) throw new Error('Comparison item IDs must be unique.');
  const detailLimit = options.detailLimit ?? 8;
  const detailByteLimit = options.detailByteLimit ?? 8 * 1024 * 1024;
  if (![detailLimit, detailByteLimit].every(value => Number.isFinite(value) && value >= 0)) {
    throw new Error('Comparison cache limits must be finite and nonnegative.');
  }
  const controller = new AbortController();
  const summaries = new Map<string, ComparisonSummary>();
  const cache = new Map<string, { detail: T; bytes: number }>();
  const pending = new Set(itemById.keys());
  const priority: string[] = [];
  const queued = new Set<string>();
  const waiters = new Map<string, ((value: T | undefined) => void)[]>();
  const yieldControl = options.yieldControl ?? (() => new Promise<void>(resolve => setTimeout(resolve, 0)));
  let phase: ComparisonSessionState['phase'] = 'idle';
  let processingId: string | undefined;
  let cursor = 0;
  let cachedBytes = 0;
  let pumping = false;
  let resolveInitial!: () => void;
  const initialDone = new Promise<void>(resolve => { resolveInitial = resolve; });

  const snapshot = (): ComparisonSessionState => ({ phase, summaries: new Map(summaries),
    completed: summaries.size, total: items.length, processingId });
  const notify = () => options.onUpdate?.(snapshot());
  const resolveWaiters = (id: string, detail: T | undefined) => {
    const listeners = waiters.get(id);
    waiters.delete(id);
    listeners?.forEach(resolve => resolve(detail));
  };
  const stop = () => {
    if (phase === 'stopped') return;
    phase = 'stopped';
    controller.abort();
    options.signal?.removeEventListener('abort', stop);
    pending.clear();
    queued.clear();
    priority.length = 0;
    processingId = undefined;
    cache.clear();
    cachedBytes = 0;
    for (const id of waiters.keys()) resolveWaiters(id, undefined);
    resolveInitial();
    notify();
  };

  const cacheDetail = (id: string, detail: T) => {
    let bytes: number;
    try {
      bytes = options.estimateDetailBytes ? options.estimateDetailBytes(detail) : (JSON.stringify(detail)?.length ?? 0) * 2;
    } catch { bytes = Infinity; }
    const existing = cache.get(id);
    if (existing) { cachedBytes -= existing.bytes; cache.delete(id); }
    if (!detailLimit || !Number.isFinite(bytes) || bytes < 0 || bytes > detailByteLimit) return;
    cache.set(id, { detail, bytes });
    cachedBytes += bytes;
    while (cache.size > detailLimit || cachedBytes > detailByteLimit) {
      const oldest = cache.keys().next().value!;
      cachedBytes -= cache.get(oldest)!.bytes;
      cache.delete(oldest);
    }
  };

  const nextItem = (): ComparisonItem<T> | undefined => {
    while (priority.length) {
      const id = priority.shift()!;
      if (!queued.delete(id)) continue;
      pending.delete(id);
      return itemById.get(id);
    }
    while (cursor < items.length) {
      const item = items[cursor++];
      if (pending.delete(item.id)) return item;
    }
    return undefined;
  };

  const pump = async () => {
    // A macrotask lets the metadata hierarchy paint before the first parse.
    await yieldControl();
    while (!controller.signal.aborted) {
      const item = nextItem();
      if (!item) return;
      processingId = item.id;
      notify();
      let detail: T | undefined;
      let resultSummary: ComparisonSummary;
      try {
        const result = await item.compare(controller.signal);
        detail = result.detail;
        resultSummary = result.summary;
      } catch {
        resultSummary = { available: false, changed: 0, sourceChanged: item.sourceChanged ?? false };
      }
      if (controller.signal.aborted) return;
      // Process queued file-change events before publishing an in-flight parse.
      // Promise resolution alone does not give the UI a chance to process input.
      await yieldControl();
      // A synchronous parse may finish before cancellation can be observed.
      // Never publish that result after an input change stops this capture pair.
      if (controller.signal.aborted) return;
      summaries.set(item.id, Object.freeze({ ...resultSummary }));
      if (detail !== undefined) cacheDetail(item.id, detail);
      processingId = undefined;
      if (summaries.size === items.length && phase === 'scanning') {
        phase = 'complete';
        resolveInitial();
      }
      resolveWaiters(item.id, detail);
      notify();
    }
  };

  const ensurePump = () => {
    if (pumping || phase === 'stopped' || (!pending.size && !queued.size)) return;
    pumping = true;
    void pump().catch(() => stop()).finally(() => {
      pumping = false;
      if (!controller.signal.aborted && (pending.size || queued.size)) ensurePump();
    });
  };

  const start = () => {
    if (phase === 'idle') {
      phase = items.length ? 'scanning' : 'complete';
      if (!items.length) resolveInitial();
      notify();
      ensurePump();
    }
    return initialDone;
  };

  const request = (id: string): Promise<T | undefined> => {
    if (phase === 'stopped' || !itemById.has(id)) return Promise.resolve(undefined);
    const cached = cache.get(id);
    if (cached) {
      cache.delete(id);
      cache.set(id, cached);
      return Promise.resolve(cached.detail);
    }
    const result = new Promise<T | undefined>(resolve => {
      const listeners = waiters.get(id) ?? [];
      listeners.push(resolve);
      waiters.set(id, listeners);
    });
    if (id !== processingId) {
      if (queued.has(id)) priority.splice(priority.indexOf(id), 1);
      else queued.add(id);
      priority.unshift(id);
    }
    void start();
    ensurePump();
    return result;
  };

  options.signal?.addEventListener('abort', stop, { once: true });
  if (options.signal?.aborted) stop();
  return { start, request, peek: id => cache.get(id)?.detail, snapshot, stop };
}
