import { describe, expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, routinePath, stPath } from './acd-comparison-fixtures.test-support';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison } from './bounded-acd-comparison';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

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
    const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(pair), new AbortController().signal);
    expect(comparison.subjects.map(subject => subject.record.file.path)).toEqual([
      `Projects/Plant.preview/${stPath}`,
      `Projects/Plant.preview/${contentRoot}/notes.bin`,
      `Projects/Plant.preview/${contentRoot}/drawing.svg`,
    ]);
    expect(comparison.rawSubjects.map(subject => subject.record.file.path)).toEqual(comparison.subjects.map(subject => subject.record.file.path));
    expect(comparison.current.original('Projects/Plant.preview/manifest.json')).toBeDefined();
    expect(comparison.current.original('Projects/Plant.preview/notes.txt')).toBeDefined();
  });

  it('keeps exact captured routine, owner, and declaration identities on selected destinations', async () => {
    const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture()), new AbortController().signal);
    const navigation = buildBoundedCapturedACDNavigation(comparison);
    const previous = comparison.bounded.previous, current = comparison.bounded.current;
    const oldRoutine = previous.items.find(item => item.kind === 'routine')!;
    const newRoutine = current.items.find(item => item.kind === 'routine')!;
    expect(comparison.subjects[0].summary?.previousIds).toContain(oldRoutine.id);
    expect(comparison.subjects[0].summary?.currentIds).toContain(newRoutine.id);
    expect(navigation.selections.get(oldRoutine.id)?.previous).toBe(oldRoutine);
    expect(navigation.selections.get(newRoutine.id)?.current).toBe(newRoutine);
    if (oldRoutine.selection.type !== 'routine' || newRoutine.selection.type !== 'routine') throw new Error('Missing exact routine destination');
    expect(oldRoutine.selection.owner).toBe(previous.index!.programs[0]);
    expect(newRoutine.selection.owner).toBe(current.index!.programs[0]);
    expect(oldRoutine.selection.entry).toBe(previous.index!.programs[0].routines[0]);
    expect(newRoutine.selection.entry).toBe(current.index!.programs[0].routines[0]);
    const routine = (await comparison.bounded.resolve(comparison.subjects[0].id)).entries[0];
    expect(routine.previous?.item).toBe(oldRoutine);
    expect(routine.current?.item).toBe(newRoutine);
    expect(routine.previous?.routine?.structuredTextSources?.some(origin => origin.path === stPath)).toBe(true);
    expect(routine.current?.routine?.structuredTextSources?.some(origin => origin.path === stPath)).toBe(true);
    expect(routine.previous?.routine?.routine?.stContent?.[0].text).toBe('Value := 1;');
    expect(routine.current?.routine?.routine?.stContent?.[0].text).toBe('Value := 2;');
    const tag = (await comparison.bounded.resolve(comparison.subjects[1].id)).entries[0];
    expect(previous.items).toContain(tag.previous?.item);
    expect(current.items).toContain(tag.current?.item);
    expect(tag.previous?.declaration?.sourcePath).toBe(tag.previous?.item.path);
    expect(tag.current?.declaration?.sourcePath).toBe(tag.current?.item.path);
    expect(tag.previous?.declaration?.model?.kind).toBe('tag');
    expect(tag.current?.declaration?.model?.kind).toBe('tag');
    expect(tag.changes).toContainEqual(expect.objectContaining({ property: 'data' }));
  });

  it('retains a healthy current context when historical context is unavailable', async () => {
    const pair = capture();
    pair.oldRevision = { ...pair.oldRevision, state: 'unavailable', status: 'missing', files: [] };
    const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(pair), new AbortController().signal);
    const navigation = buildBoundedCapturedACDNavigation(comparison);
    const current = comparison.bounded.current.items.find(item => item.kind === 'program')!;
    const selected = navigation.selections.get(current.id)!;
    expect(selected).toBeDefined();
    expect(comparison.bounded.previous.state).toBe('unavailable');
    expect(comparison.bounded.current.state).toBe('present');
    expect(selected.current).toBe(current);
    expect(selected.previous).toBeUndefined();
    const detail = await comparison.bounded.resolve(current.id);
    expect(detail.state).toBe('unavailable');
    expect(detail.entries[0].current?.item).toBe(current);
    expect(detail.entries[0].previous).toBeUndefined();
  });

  it('keeps descriptor properties and sidecar body records on their own physical file views', async () => {
    const descriptor = (description: string) => `<Routine Name="Logic" Type="ST"><Description><![CDATA[${description}]]></Description><STContent/></Routine>`;
    const pair = capture(revision(1, undefined, { [routinePath]: descriptor('Previous description') }),
      revision(2, undefined, { [routinePath]: descriptor('Current description') }), [routinePath, stPath]);
    const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(pair), new AbortController().signal);
    const descriptorChange = (await comparison.bounded.resolve(comparison.subjects[0].id)).entries[0].routineDiff;
    const sidecarChange = (await comparison.bounded.resolve(comparison.subjects[1].id)).entries[0].routineDiff;
    expect(descriptorChange).toBeDefined();
    expect(sidecarChange).toBeDefined();
    expect(descriptorChange!.propertyChanges).toContainEqual(expect.objectContaining({
      property: 'description', oldValue: 'Previous description', newValue: 'Current description',
    }));
    expect(descriptorChange!.stDiff).toBeUndefined();
    expect(sidecarChange!.stDiff?.oldText).toBe('Value := 1;\n');
    expect(sidecarChange!.stDiff?.newText).toBe('Value := 2;\n');
    expect(sidecarChange!.propertyChanges ?? []).toEqual([]);
  });

  it.each(['added', 'deleted'] as const)('retains the actual whole-routine %s descriptor record and separate sidecar source', async status => {
    const descriptor = `${contentRoot}/Programs/P/Routines/Separate.xml`;
    const sidecar = `${contentRoot}/Programs/P/Routines/Separate.st`;
    const files = { [descriptor]: '<Routine Name="Separate" Type="ST"><STContent/></Routine>', [sidecar]: 'SiblingBody := 7;\n' };
    const pair = capture(revision(1, undefined, status === 'deleted' ? files : {}),
      revision(1, undefined, status === 'added' ? files : {}), [descriptor, sidecar]);
    for (const file of pair.files) file.status = status;
    for (const record of pair.fileDiffs) record.fileDiff.status = status;
    const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(pair), new AbortController().signal);
    const descriptorDetail = (await comparison.bounded.resolve(comparison.subjects[0].id)).entries[0];
    const descriptorDiff = descriptorDetail.routineDiff!;
    expect(descriptorDiff.kind).toBe(status === 'added' ? 'added' : 'removed');
    expect(descriptorDiff.stDiff).toBeUndefined();
    const original = (status === 'added' ? descriptorDetail.current : descriptorDetail.previous)?.routine?.routine;
    expect(original?.stContent?.[0].text).toBe('SiblingBody := 7;');
    const sidecarDetail = await comparison.bounded.resolve(comparison.subjects[1].id);
    expect(comparison.subjects[1].summary?.file.path).toBe(sidecar);
    expect(sidecarDetail.entries.every(entry => !entry.changes.length && !entry.routineDiff?.propertyChanges?.length)).toBe(true);
  });
});
