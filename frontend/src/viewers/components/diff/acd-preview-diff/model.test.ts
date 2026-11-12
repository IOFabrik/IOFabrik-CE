import { describe, expect, it } from 'vitest';
import type { ExplodedPreviewIndex } from 'ladder-visualizer';
import { ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../../bindings/iofabrik/services/models';
import { buildFileGroups, buildRoutinePairs, hasIntegrityFailure, isTransientCaptureStatus, normalizeCapturePath } from './model';

const capture = (status: ACDPreviewStatus, files: Array<{ path: string; sha256: string; size: number }>) => new ACDPreviewSnapshot({ status, files });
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
  it('groups only changed authenticated originals and metadata using inventory hashes', () => {
    const previous = capture(ACDPreviewStatus.ACDPreviewVerified, [
      { path: 'manifest.json', sha256: 'old', size: 20 },
      { path: 'RSLogix5000Content/Logic.xml', sha256: 'old', size: 30 },
      { path: 'RSLogix5000Content/Same.xml', sha256: 'same', size: 40 },
    ]);
    const current = capture(ACDPreviewStatus.ACDPreviewVerified, [
      { path: 'manifest.json', sha256: 'new', size: 20 },
      { path: 'RSLogix5000Content/Logic.xml', sha256: 'new', size: 30 },
      { path: 'RSLogix5000Content/Same.xml', sha256: 'same', size: 40 },
    ]);
    const groups = buildFileGroups(previous, current);
    expect(groups.originals.map(file => [file.path, file.change])).toEqual([['RSLogix5000Content/Logic.xml', 'modified']]);
    expect(groups.metadata.map(file => [file.path, file.change])).toEqual([['manifest.json', 'modified']]);
  });

  it.each([ACDPreviewStatus.ACDPreviewMissing, ACDPreviewStatus.ACDPreviewInvalid, ACDPreviewStatus.ACDPreviewUnavailable])(
    'does not infer additions or removals from a %s side', status => {
      const previous = capture(status, [{ path: 'manifest.json', sha256: 'old', size: 20 }]);
      const current = capture(ACDPreviewStatus.ACDPreviewVerified, [{ path: 'RSLogix5000Content/Logic.xml', sha256: 'new', size: 30 }]);
      const groups = buildFileGroups(previous, current);
      expect([...groups.originals, ...groups.metadata].every(file => file.change === 'unavailable')).toBe(true);
    },
  );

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
    for (const status of ['changed', 'busy', 'unreadable']) expect(isTransientCaptureStatus(status)).toBe(true);
    for (const status of ['stale', 'invalid', 'unsafe', 'untrusted', 'missing', 'source-missing', 'unavailable', 'oversized']) {
      expect(isTransientCaptureStatus(status)).toBe(false);
    }
    for (const status of ['stale', 'invalid', 'unsafe', 'untrusted']) expect(hasIntegrityFailure(status)).toBe(true);
    expect(hasIntegrityFailure('unavailable')).toBe(false);
  });
});
