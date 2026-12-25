import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACDComparisonCapture, ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { capture, contentRoot, revision, tagPath } from './acd-comparison-fixtures.test-support';
import { projectCapturedXMLFixture } from './captured-projection.test-support';
import { changedOrganizerTree } from './l5x-layout-diff/comparison-organizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';

const bridge = vi.hoisted(() => ({ project: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ ProjectCapturedACDPreviewXML: (...args: Parameters<typeof projectCapturedXMLFixture>) => bridge.project(...args) }));
beforeEach(() => { vi.clearAllMocks(); bridge.project.mockImplementation(projectCapturedXMLFixture); });

describe('bounded captured ACD adapter', () => {
  it('indexes prepared file headers locally and loads selected declarations', async () => {
    const captured = ACDComparisonCapture.createFrom(capture(revision(1), revision(2), [tagPath]));
    for (const side of [captured.oldRevision, captured.newRevision]) {
      for (const file of side.files.filter(file => file.path.endsWith('.xml'))) {
        const text = Buffer.from(file.contentBase64, 'base64').toString('utf8');
        file.xmlHeaderEnd = Buffer.byteLength(text.slice(0, text.indexOf('>') + 1));
      }
    }
    const comparison = await openBoundedCapturedACDComparison(captured, new AbortController().signal);
    try {
      expect(comparison.subjects[0].summary?.state).toBe('changed');
      expect(comparison.bounded.current.items.map(item => item.name)).toContain('Value');
      const detail = await comparison.bounded.resolve(comparison.subjects[0].id);
      expect(detail.entries[0].previous?.declaration?.model?.value).toMatchObject({ name: 'Value' });
      expect(detail.entries[0].current?.declaration?.model?.value).toMatchObject({ name: 'Value' });
      expect(bridge.project.mock.calls.some(([, request]) => request.kind === 'header')).toBe(false);
      const projections = () => bridge.project.mock.calls.filter(([, request]) => request.kind === 'metadata');
      expect(projections()).toHaveLength(1);
      const reopened = await openBoundedCapturedACDComparison(captured, new AbortController().signal);
      reopened.dispose();
      expect(projections()).toHaveLength(2);
    } finally { comparison.dispose(); }
  });

  it('compares one tag in a project above the library default of 2,048 files', async () => {
    const tags = Object.fromEntries(Array.from({ length: 2_100 }, (_, index) =>
      [`${contentRoot}/Tags/Spare_${index}.xml`, `<Tag Name="Spare_${index}" TagType="Base" DataType="DINT"/>`]));
    const captured = ACDComparisonCapture.createFrom(capture(revision(1, undefined, tags), revision(2, undefined, tags), [tagPath]));
    const comparison = await openBoundedCapturedACDComparison(captured, new AbortController().signal);
    try {
      expect(comparison.bounded.current.diagnostics).toEqual([]);
      expect(comparison.bounded.current.items.filter(item => item.name.startsWith('Spare_'))).toHaveLength(2_100);
      expect(comparison.subjects[0].summary?.state).toBe('changed');
    } finally { comparison.dispose(); }
  });

  it.each(['previous', 'current'] as const)('marks every available structured selection when the %s project is proven absent', async absent => {
    const before = revision(1), after = revision(2);
    const missing = absent === 'previous' ? before : after;
    missing.state = 'absent';
    missing.sourceKind = ComparisonSourceKind.ComparisonSourceAbsent;
    missing.files = [];
    const captured = capture(before, after);
    captured.files.forEach(file => { file.status = absent === 'previous' ? 'added' : 'deleted'; });
    const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(captured), new AbortController().signal);
    try {
      const flatten = (nodes: readonly OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
      const selected = flatten(buildBoundedCapturedACDNavigation(comparison).navigationTree).filter(node => node.selectionId);
      expect(selected.length).toBeGreaterThan(0);
      expect(selected.every(node => node.change?.kind === (absent === 'previous' ? 'added' : 'removed'))).toBe(true);
    } finally { comparison.dispose(); }
  });

  it('compares the timer while retaining large unrelated tags as indexed headers', async () => {
    const timerPath = `${contentRoot}/Tags/TIMER_Heartbeat.xml`;
    const bulkPath = `${contentRoot}/Tags/MBS.xml`, secondPath = `${contentRoot}/Tags/MBS13.xml`;
    const values = Array.from({ length: 67_693 }, (_, index) => `<Element Index="[${index}]" Value="0"/>`).join('');
    const large = `<Tag Name="MBS" TagType="Base" DataType="DINT" Dimensions="67693"><Data Format="Decorated"><Array DataType="DINT" Dimensions="67693">${values}</Array></Data></Tag>`;
    const timer = (value: number) => `<Tag Name="TIMER_Heartbeat" TagType="Base" DataType="TIMER"><Data Format="Decorated"><Structure DataType="TIMER"><DataValueMember Name="PRE" DataType="DINT" Value="${value}"/></Structure></Data></Tag>`;
    const previous = revision(1, undefined, { [bulkPath]: large, [secondPath]: large.replace('Name="MBS"', 'Name="MBS13"'), [timerPath]: timer(500) });
    const current = revision(2, undefined, { [bulkPath]: large, [secondPath]: large.replace('Name="MBS"', 'Name="MBS13"'), [timerPath]: timer(200) });
    const captured = ACDComparisonCapture.createFrom(capture(previous, current, [timerPath]));
    const comparison = await openBoundedCapturedACDComparison(captured, new AbortController().signal);
    expect(comparison.subjects[0].summary?.state).toBe('changed');
    expect(comparison.bounded.previous.items.map(item => item.name)).toEqual(expect.arrayContaining(['MBS', 'MBS13', 'TIMER_Heartbeat']));
    const detail = await comparison.bounded.resolve(comparison.subjects[0].id);
    expect(detail.entries[0].previous?.declaration?.model?.value).toMatchObject({ name: 'TIMER_Heartbeat', data: [{ values: [{ members: [{ name: 'PRE', value: '500' }] }] }] });
    expect(detail.entries[0].current?.declaration?.model?.value).toMatchObject({ name: 'TIMER_Heartbeat', data: [{ values: [{ members: [{ name: 'PRE', value: '200' }] }] }] });
    const original = previous.files.find(file => file.path === bulkPath)!.contentBase64;
    const bulkRequests = bridge.project.mock.calls.filter(([bytes]) => bytes === original);
    expect(bulkRequests.length).toBeGreaterThan(0);
    expect(bulkRequests.every(([, request]) => ['metadata', 'header'].includes(request.kind))).toBe(true);
    const navigation = buildBoundedCapturedACDNavigation(comparison);
    const tree = JSON.stringify(navigation.navigationTree);
    expect(tree).toContain('Controller Tags');
    expect(tree).not.toContain('TIMER_Heartbeat');
    expect(tree).not.toContain('MBS13');
    const collection = [...navigation.selections.values()].find(selection => selection.title === 'Controller Tags');
    expect(collection?.collection?.items.map(item => item.name)).toEqual(expect.arrayContaining(['MBS', 'MBS13', 'TIMER_Heartbeat']));
    expect(new TextDecoder().decode(comparison.current.original(`${current.previewPath}/${timerPath}`))).toBe(timer(200));
    comparison.dispose();
    expect(comparison.current.original(`${current.previewPath}/${timerPath}`)).toBeUndefined();
  });

  it('retains unavailable historical context without inferring additions', async () => {
    const pair = capture();
    pair.oldRevision = { ...pair.oldRevision, state: 'unavailable', status: 'missing', files: [] };
    const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(pair), new AbortController().signal);
    expect(comparison.bounded.previous.state).toBe('unavailable');
    expect(comparison.bounded.current.state).toBe('present');
    expect(comparison.subjects.every(subject => subject.summary?.state === 'unavailable')).toBe(true);
    comparison.dispose();
  });

  it('marks only the changed inline parameter while keeping its sibling and owner neutral', async () => {
    const path = `${contentRoot}/AddOnInstructionDefinitions/Calc/Calc.xml`;
    const source = (usage: string) => `<AddOnInstructionDefinition Name="Calc"><Parameters><Parameter Name="A" DataType="DINT" Usage="${usage}"/><Parameter Name="B" DataType="DINT" Usage="Input"/></Parameters><LocalTags/><Routines/></AddOnInstructionDefinition>`;
    const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
      revision(1, undefined, { [path]: source('Input') }), revision(2, undefined, { [path]: source('Output') }), [path],
    )), new AbortController().signal);
    const summary = comparison.subjects[0].summary!;
    expect(summary.state).toBe('changed');
    const items = comparison.bounded.current.items.filter(item => item.path === path);
    const a = items.find(item => item.kind === 'parameter' && item.name === 'A')!;
    const b = items.find(item => item.kind === 'parameter' && item.name === 'B')!;
    const owner = items.find(item => item.kind === 'aoi')!;
    expect(summary.currentIds).toEqual(expect.arrayContaining([a.id, b.id, owner.id]));
    expect(summary.itemChanges).toContainEqual({ previousId: expect.any(String), currentId: a.id, kind: 'modified' });
    expect(summary.itemChanges.some(change => change.currentId === b.id || change.currentId === owner.id)).toBe(false);
    const navigation = buildBoundedCapturedACDNavigation(comparison);
    const flatten = (nodes: readonly OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
    const all = flatten(navigation.navigationTree);
    expect(all.map(node => node.selectionId)).toContain(owner.id);
    const collection = [...navigation.selections.values()].find(selection => selection.title === 'Calc Parameters')!;
    expect(collection.collection?.items.map(item => item.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(collection.collection?.changes).toEqual([{ subjectId: comparison.subjects[0].id,
      previous: expect.objectContaining({ name: 'A', kind: 'parameter' }), current: a, kind: 'modified' }]);
    expect(all.find(node => node.selectionId === collection.id)?.change?.kind).toBe('modified');
    expect(all.find(node => node.selectionId === owner.id)?.change).toBeUndefined();
    const changed = flatten(changedOrganizerTree(navigation.navigationTree));
    expect(changed.some(node => node.selectionId === collection.id)).toBe(true);
    expect(changed.some(node => node.selectionId === b.id)).toBe(false);
    comparison.dispose();
  });
});
