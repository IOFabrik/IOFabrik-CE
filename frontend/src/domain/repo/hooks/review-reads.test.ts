import { describe, expect, it, vi } from 'vitest';
import { createReviewReads } from './review-reads';

describe('in-flight review reads', () => {
  it('shares an active read, lets a subscriber leave, then drops the payload', async () => {
    const scope = createReviewReads(vi.fn());
    const first = new AbortController();
    const second = new AbortController();
    const load = vi.fn(async (signal: AbortSignal) => {
      signal.throwIfAborted();
      return 'content';
    });
    const one = scope.read('diff:file', first.signal, load);
    const two = scope.read('diff:file', second.signal, load);
    first.abort();
    await expect(two).resolves.toBe('content');
    await one;
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0][0].aborted).toBe(false);
    await scope.read('diff:file', second.signal, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('cancels the last reader and waits for both old and replacement reads to settle before release', async () => {
    const release = vi.fn();
    const scope = createReviewReads(release);
    const first = new AbortController();
    const second = new AbortController();
    let finish!: () => void;
    const load = vi.fn((_signal: AbortSignal) => new Promise<void>(resolve => { finish = resolve; }));
    const old = scope.read('diff:path', first.signal, load);
    await Promise.resolve();
    first.abort();
    await Promise.resolve();
    expect(load.mock.calls[0][0].aborted).toBe(true);
    const next = scope.read('diff:path', second.signal, async () => 'new');
    scope.retire();
    scope.retire();
    await expect(next).resolves.toBe('new');
    expect(release).not.toHaveBeenCalled();
    await expect(scope.read('merged:path', second.signal, load)).rejects.toMatchObject({ name: 'AbortError' });
    finish();
    await old;
    scope.retire();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('does not cache a failure or mix comparison modes', async () => {
    const scope = createReviewReads(vi.fn());
    const { signal } = new AbortController();
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('ok');
    const failing = scope.read('diff:path', signal, load);
    const merged = scope.read('merged:path', signal, load);
    await expect(failing).rejects.toThrow('offline');
    await expect(merged).resolves.toBe('ok');
    await expect(scope.read('diff:path', signal, load)).resolves.toBe('ok');
    expect(load).toHaveBeenCalledTimes(3);
  });
});
