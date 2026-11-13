import { describe, expect, it } from 'vitest';
import type { ExplodedPreviewIndex } from 'ladder-visualizer';
import { buildRoutinePairs, hasIntegrityFailure, isTransientCaptureStatus, normalizeCapturePath } from './model';

const index = (program: string, routine: string, sourcePath: string): ExplodedPreviewIndex => ({
  available: true, programs: [{ kind: 'program', name: program, sourcePath: `${program}.xml`, routines: [
    { id: sourcePath, name: routine, type: 'RLL', sourcePath },
  ] }], aois: [], tasks: [], unscheduledPrograms: [], declarations: [], diagnostics: [],
});

describe('ACD captured comparison evidence', () => {
  it.each([
    ['C://Controller.ACD', 'C:/Controller.ACD'],
    ['D:\\\\Controller.ACD', 'D:\\Controller.ACD'],
    ['\\\\server\\share\\/Controller.ACD', '\\\\server\\share\\Controller.ACD'],
  ])('matches capture events for equivalent separator spelling %s', (captured, changed) => {
    expect(normalizeCapturePath(captured)).toBe(normalizeCapturePath(changed));
  });
  it('pairs exact owner and routine names without merging equal names across program or AOI scopes', () => {
    const previous = index('A', 'Logic', 'old-A.xml');
    const current = index('B', 'Logic', 'new-B.xml');
    const aois = [{ kind: 'aoi' as const, name: 'A', sourcePath: 'AOI.xml', routines: [
      { id: 'aoi.xml', name: 'Logic', type: 'RLL' as const, sourcePath: 'aoi.xml' },
    ] }];
    const pairs = buildRoutinePairs(previous, { ...current, aois });
    expect(pairs.map(pair => [pair.ownerKind, pair.ownerName, pair.previous?.sourcePath, pair.current?.sourcePath])).toEqual([
      ['program', 'A', 'old-A.xml', undefined], ['program', 'B', undefined, 'new-B.xml'], ['aoi', 'A', undefined, 'aoi.xml'],
    ]);
    expect(buildRoutinePairs(index('A', 'Logic', 'old.xml'), index('A', 'logic', 'new.xml'))).toHaveLength(2);
  });

  it('classifies retryable capture failures explicitly and keeps integrity failures out of automatic retry', () => {
    for (const status of ['busy', 'unreadable']) expect(isTransientCaptureStatus(status)).toBe(true);
    for (const status of ['changed', 'stale', 'invalid', 'unsafe', 'untrusted', 'missing', 'source-missing', 'unavailable', 'oversized']) {
      expect(isTransientCaptureStatus(status)).toBe(false);
    }
    for (const status of ['stale', 'invalid', 'unsafe', 'untrusted']) expect(hasIntegrityFailure(status)).toBe(true);
    expect(hasIntegrityFailure('unavailable')).toBe(false);
  });
});
