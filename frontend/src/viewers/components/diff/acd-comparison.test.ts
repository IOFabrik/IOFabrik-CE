import { describe, expect, it } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, routinePath, stPath } from './acd-comparison-fixtures.test-support';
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
    const tagChanges = navigation.subjectEntities.get(comparison.subjects[1].id)!.flatMap(entity => entity.changes)
      .find(change => change.kind === 'controller-tags');
    if (tagChanges?.kind !== 'controller-tags') throw new Error('Missing exact tag source records');
    expect(tagChanges.oldTags[0]).toBe(previous.tags[0]);
    expect(tagChanges.newTags[0]).toBe(current.tags[0]);
    expect(tagChanges.changedTagDiffs[0].oldTag).toBe(previous.tags[0]);
    expect(tagChanges.changedTagDiffs[0].newTag).toBe(current.tags[0]);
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

  it('keeps descriptor properties and sidecar body records on their own physical file views', async () => {
    const descriptor = (description: string) => `<Routine Name="Logic" Type="ST"><Description><![CDATA[${description}]]></Description><STContent/></Routine>`;
    const pair = capture(revision(1, undefined, { [routinePath]: descriptor('Previous description') }),
      revision(2, undefined, { [routinePath]: descriptor('Current description') }), [routinePath, stPath]);
    const comparison = await openCapturedACDComparison(ACDComparisonCapture.createFrom(pair), new AbortController().signal);
    const navigation = buildCapturedACDNavigation(comparison);
    const changes = (id: string) => navigation.subjectEntities.get(id)!.flatMap(entity => entity.changes);
    const descriptorChange = changes(comparison.subjects[0].id).find(change => change.kind === 'routine');
    const sidecarChange = changes(comparison.subjects[1].id).find(change => change.kind === 'routine');
    if (descriptorChange?.kind !== 'routine' || sidecarChange?.kind !== 'routine') throw new Error('Missing routine source records');
    expect(descriptorChange.routineDiff.propertyChanges).toContainEqual(expect.objectContaining({
      property: 'description', oldValue: 'Previous description', newValue: 'Current description',
    }));
    expect(descriptorChange.routineDiff.stDiff).toBeUndefined();
    expect(sidecarChange.routineDiff.stDiff?.oldText).toBe('Value := 1;\n');
    expect(sidecarChange.routineDiff.stDiff?.newText).toBe('Value := 2;\n');
    expect(sidecarChange.routineDiff.propertyChanges).toEqual([]);
  });

  it.each(['added', 'deleted'] as const)('retains the actual whole-routine %s descriptor record and separate sidecar source', async status => {
    const descriptor = `${contentRoot}/Programs/P/Routines/Separate.xml`;
    const sidecar = `${contentRoot}/Programs/P/Routines/Separate.st`;
    const files = { [descriptor]: '<Routine Name="Separate" Type="ST"><STContent/></Routine>', [sidecar]: 'SiblingBody := 7;\n' };
    const pair = capture(revision(1, undefined, status === 'deleted' ? files : {}),
      revision(1, undefined, status === 'added' ? files : {}), [descriptor, sidecar]);
    for (const file of pair.files) file.status = status;
    for (const record of pair.fileDiffs) record.fileDiff.status = status;
    const comparison = await openCapturedACDComparison(ACDComparisonCapture.createFrom(pair), new AbortController().signal);
    const descriptorDiff = comparison.subjects[0].scoped!.routines[0].diff;
    expect(descriptorDiff.kind).toBe(status === 'added' ? 'added' : 'removed');
    expect(descriptorDiff.stDiff).toBeUndefined();
    const original = status === 'added' ? descriptorDiff.newRoutine : descriptorDiff.oldRoutine;
    expect(original?.stContent?.[0].text).toBe('SiblingBody := 7;');
    expect(comparison.subjects[1].scoped!.routines).toEqual([]);
  });
});
