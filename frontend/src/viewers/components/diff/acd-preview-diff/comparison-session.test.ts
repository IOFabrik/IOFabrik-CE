import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComparisonSession, type ComparisonItem, type ComparisonSummary } from './comparison-session';

const summary = (changed = 0): ComparisonSummary => ({ available: true, changed, sourceChanged: false });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

afterEach(() => vi.useRealTimers());

describe('ACD comparison session', () => {
  it('yields before reading and between every item, including unchanged sources', async () => {
    const visits: string[] = [];
    setTimeout(() => visits.push('paint'), 0);
    const items = ['unchanged', 'changed', 'context-dependent'].map(id => ({ id, compare: async () => {
      visits.push(id);
      if (id !== 'context-dependent') setTimeout(() => visits.push('input'), 0);
      return { summary: summary(id === 'changed' ? 1 : 0), detail: id };
    } }));
    const session = createComparisonSession(items);
    const complete = session.start();
    expect(session.snapshot().phase).toBe('scanning');
    expect(visits).toEqual([]);
    await Promise.resolve();
    expect(visits).toEqual([]);
    await complete;
    expect(visits).toEqual(['paint', 'unchanged', 'input', 'changed', 'input', 'context-dependent']);
    expect(session.snapshot()).toMatchObject({ phase: 'complete', completed: 3, total: 3 });
  });

  it('prioritizes the opened pending item after the current item and deduplicates requests', async () => {
    vi.useFakeTimers();
    const first = deferred<{ summary: ComparisonSummary; detail: string }>();
    const visits: string[] = [];
    const items: ComparisonItem<string>[] = ['a', 'b', 'c'].map(id => ({ id, compare: async () => {
      visits.push(id);
      return id === 'a' ? first.promise : { summary: summary(), detail: id };
    } }));
    const session = createComparisonSession(items);
    const complete = session.start();
    await vi.advanceTimersToNextTimerAsync();
    const opened = session.request('c');
    const duplicate = session.request('c');
    const current = session.request('a');
    first.resolve({ summary: summary(1), detail: 'a' });
    await vi.runAllTimersAsync();
    await complete;
    expect(visits).toEqual(['a', 'c', 'b']);
    expect(await opened).toBe('c');
    expect(await duplicate).toBe('c');
    expect(await current).toBe('a');
  });

  it('records a local failure as unavailable and still compares independent items', async () => {
    const session = createComparisonSession([
      { id: 'bad', sourceChanged: true, compare: async () => { throw new Error('bad XML'); } },
      { id: 'good', compare: async () => ({ summary: summary(2), detail: 'good' }) },
    ]);
    const bad = session.request('bad');
    await session.start();
    expect(await bad).toBeUndefined();
    expect(session.snapshot().summaries.get('bad')).toEqual({ available: false, changed: 0, sourceChanged: true });
    expect(session.snapshot().summaries.get('good')).toEqual(summary(2));
    expect(session.snapshot().phase).toBe('complete');
  });

  it('runs the most recently opened item next and promotes an already queued selection', async () => {
    vi.useFakeTimers();
    const first = deferred<{ summary: ComparisonSummary; detail: string }>();
    const visits: string[] = [];
    const session = createComparisonSession(['a', 'b', 'c', 'd'].map(id => ({ id, compare: async () => {
      visits.push(id);
      return id === 'a' ? first.promise : { summary: summary(), detail: id };
    } })));
    const complete = session.start();
    await vi.advanceTimersToNextTimerAsync();
    const b = session.request('b');
    const c = session.request('c');
    const d = session.request('d');
    const reopened = session.request('c');
    first.resolve({ summary: summary(), detail: 'a' });
    await vi.runAllTimersAsync();
    await complete;
    expect(visits).toEqual(['a', 'c', 'd', 'b']);
    expect(await Promise.all([b, c, d, reopened])).toEqual(['b', 'c', 'd', 'c']);
  });

  it('retains compact summaries while bounding full details and reloads evicted selections', async () => {
    const visits: string[] = [];
    const session = createComparisonSession(['a', 'b', 'c'].map(id => ({ id, compare: async () => {
      visits.push(id);
      return { summary: summary(1), detail: id.repeat(6) };
    } })), { detailLimit: 2, detailByteLimit: 10, estimateDetailBytes: value => value.length });
    await session.start();
    expect(session.snapshot().completed).toBe(3);
    expect(session.peek('a')).toBeUndefined();
    expect(session.peek('b')).toBeUndefined();
    expect(session.peek('c')).toBe('cccccc');
    expect(await session.request('a')).toBe('aaaaaa');
    expect(visits).toEqual(['a', 'b', 'c', 'a']);
    expect(session.peek('c')).toBeUndefined();
    expect(session.snapshot().completed).toBe(3);
  });

  it('bounds details by count even when their byte estimates fit', async () => {
    const session = createComparisonSession(['a', 'b', 'c'].map(id => ({ id,
      compare: async () => ({ summary: summary(), detail: id }) })), { detailLimit: 2 });
    await session.start();
    expect(session.peek('a')).toBeUndefined();
    expect(session.peek('b')).toBe('b');
    expect(session.peek('c')).toBe('c');
  });

  it('returns oversized details for the selection without retaining them in the cache', async () => {
    const session = createComparisonSession([{ id: 'large', compare: async () => ({ summary: summary(), detail: 'large' }) }],
      { detailByteLimit: 1 });
    expect(await session.request('large')).toBe('large');
    expect(session.peek('large')).toBeUndefined();
    expect(session.snapshot().completed).toBe(1);
  });

  it('stops queued work, aborts the active loader, and discards its late result', async () => {
    vi.useFakeTimers();
    const active = deferred<{ summary: ComparisonSummary; detail: string }>();
    let signal: AbortSignal | undefined;
    const after = vi.fn(async () => ({ summary: summary(1), detail: 'after' }));
    const updates = vi.fn();
    const session = createComparisonSession([
      { id: 'active', compare: async value => { signal = value; return active.promise; } },
      { id: 'after', compare: after },
    ], { onUpdate: updates });
    const complete = session.start();
    await vi.advanceTimersToNextTimerAsync();
    const selection = session.request('active');
    session.stop();
    const updateCount = updates.mock.calls.length;
    expect(signal?.aborted).toBe(true);
    expect(await selection).toBeUndefined();
    await complete;
    active.resolve({ summary: summary(1), detail: 'obsolete' });
    await vi.runAllTimersAsync();
    expect(after).not.toHaveBeenCalled();
    expect(session.snapshot()).toMatchObject({ phase: 'stopped', completed: 0 });
    expect(session.peek('active')).toBeUndefined();
    expect(updates).toHaveBeenCalledTimes(updateCount);
  });

  it('responds to external cancellation and never starts a cancelled session', async () => {
    const controller = new AbortController();
    controller.abort();
    const compare = vi.fn(async () => ({ summary: summary(), detail: 'a' }));
    const session = createComparisonSession([{ id: 'a', compare }], { signal: controller.signal });
    await session.start();
    expect(compare).not.toHaveBeenCalled();
    expect(await session.request('a')).toBeUndefined();
    expect(session.snapshot().phase).toBe('stopped');
  });

  it('discards a finished parse when its queued input-change event stops the session at the next yield', async () => {
    const controller = new AbortController();
    const session = createComparisonSession([{ id: 'active', compare: async () => {
      setTimeout(() => controller.abort(), 0);
      return { summary: summary(1), detail: 'obsolete' };
    } }], { signal: controller.signal });
    const detail = session.request('active');
    await session.start();
    expect(await detail).toBeUndefined();
    expect(session.snapshot()).toMatchObject({ phase: 'stopped', completed: 0 });
    expect(session.peek('active')).toBeUndefined();
  });

  it('does not expose a mutable summary map and completes an empty inventory', async () => {
    const session = createComparisonSession<string>([]);
    await session.start();
    const snapshot = session.snapshot();
    (snapshot.summaries as Map<string, ComparisonSummary>).set('fake', summary());
    expect(session.snapshot()).toMatchObject({ phase: 'complete', completed: 0, total: 0 });
    expect(session.snapshot().summaries.size).toBe(0);
    expect(await session.request('unknown')).toBeUndefined();
  });
});
