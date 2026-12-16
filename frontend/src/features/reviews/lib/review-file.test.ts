import { describe, expect, it } from 'vitest';
import { reviewFile, reviewVersion } from './review-file';

const version = (path: string) => ({ state: 'present', path, ref: 'save', fingerprint: 'blob', mode: '100644' });
const before = version('Old.L5X');
const after = version('New.L5X');

describe('captured review files', () => {
  it('only labels a clean rename when applying the result will move the file', () => {
    const targetRenamed = reviewFile({
      path: after.path, status: 'modified', conflicted: false, base: before,
      current: after, incoming: before, merged: after,
    });
    expect(targetRenamed.previousPath).toBeUndefined();
    expect(targetRenamed.current.path).toBe(after.path);
    expect(targetRenamed.base.path).toBe(before.path);

    const incomingRenamed = reviewFile({
      path: after.path, status: 'renamed', previousPath: before.path, conflicted: false,
      base: before, current: before, incoming: after, merged: after,
    });
    expect(incomingRenamed.previousPath).toBe(before.path);
    expect(incomingRenamed.current.path).toBe(before.path);
  });

  it('uses the verified base path for a paired comparison and keeps mode separate from content', () => {
    const renamed = version('New.txt');
    const file = reviewFile({
      path: renamed.path, conflicted: true, base: before, current: renamed, incoming: before,
    });
    expect(file.previousPath).toBe(before.path);
    expect(file.format).toBe('l5x');
    expect(reviewVersion({ ...before, mode: '100755' }, before.path)).toMatchObject({
      mode: '100755', fingerprint: before.fingerprint,
    });
  });
});
