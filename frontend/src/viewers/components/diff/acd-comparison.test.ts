import { describe, expect, it } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
import { buildCapturedACDNavigation, openCapturedACDComparison } from './acd-comparison';

describe('captured ACD subject ownership', () => {
  it('keeps every ContentRoot extension and excludes unowned preview siblings and metadata', async () => {
    const extra = {
      [`${contentRoot}/notes.bin`]: 'original binary note',
      [`${contentRoot}/drawing.svg`]: '<svg/>',
      'notes.txt': 'ordinary sibling',
      'picture.png': 'ordinary image',
    };
    const pair = capture(revision(1, undefined, extra), revision(2, undefined, extra),
      [stPath, ...Object.keys(extra), 'manifest.json', '.gitattributes']);
    const comparison = await openCapturedACDComparison(ACDComparisonCapture.createFrom(pair), new AbortController().signal);
    expect(comparison.subjects.map(subject => subject.record.file.path)).toEqual([
      `Projects/Plant.preview/${stPath}`,
      `Projects/Plant.preview/${contentRoot}/notes.bin`,
      `Projects/Plant.preview/${contentRoot}/drawing.svg`,
    ]);
  });

  it('keeps exact captured routine and owner objects on source-backed destinations', async () => {
    const comparison = await openCapturedACDComparison(ACDComparisonCapture.createFrom(capture()), new AbortController().signal);
    const navigation = buildCapturedACDNavigation(comparison);
    const previous = comparison.previous.preview!.parseResult.data!.resources.find(resource => resource.kind === 'controller')!.data;
    const current = comparison.current.preview!.parseResult.data!.resources.find(resource => resource.kind === 'controller')!.data;
    const oldRoutine = previous.programs[0].routines[0], newRoutine = current.programs[0].routines[0];
    const destinations = navigation.subjectSelectionIds.get(comparison.subjects[0].id)!;
    const routine = destinations.map(id => navigation.entitiesByTabId[id]).find(entity => entity.kind === 'navigation'
      && entity.oldSelection?.value === oldRoutine && entity.newSelection?.value === newRoutine);
    expect(routine?.kind).toBe('navigation');
    if (routine?.kind !== 'navigation') throw new Error('Missing exact routine destination');
    expect(routine.oldSelection?.owner).toBe(previous.programs[0]);
    expect(routine.newSelection?.owner).toBe(current.programs[0]);
    expect(routine.oldSelection?.origins.some(origin => origin.filePath === stPath)).toBe(true);
    expect(routine.newSelection?.origins.some(origin => origin.filePath === stPath)).toBe(true);
    expect(oldRoutine.stContent?.[0].text).toBe('Value := 1;');
    expect(newRoutine.stContent?.[0].text).toBe('Value := 2;');
  });

  it('retains a healthy current context when historical context is unavailable', async () => {
    const pair = capture();
    pair.oldRevision = { ...pair.oldRevision, state: 'unavailable', status: 'missing', files: [] };
    const comparison = await openCapturedACDComparison(ACDComparisonCapture.createFrom(pair), new AbortController().signal);
    const navigation = buildCapturedACDNavigation(comparison);
    const current = comparison.current.preview!.parseResult.data!.resources.find(resource => resource.kind === 'controller')!.data;
    const ids = navigation.selectionIdsFor('new', current.programs[0]);
    expect(ids.length).toBeGreaterThan(0);
    const entity = navigation.entitiesByTabId[ids[0]];
    expect(entity.kind).toBe('navigation');
    if (entity.kind !== 'navigation') throw new Error('Missing healthy context destination');
    expect(entity.oldContext.state).toBe('unavailable');
    expect(entity.newSelection?.value).toBe(current.programs[0]);
    expect(entity.oldSelection).toBeUndefined();
  });
});
