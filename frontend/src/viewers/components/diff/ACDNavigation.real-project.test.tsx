import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findSourceElement, type NormalizedController, type PlcDocument, type PlcSourceOrigin, type PreviewResourcePair } from 'ladder-visualizer';
import type { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildMergeReviewDiffRequest } from '../../registry/diff-request-adapters';
import { capturedOriginal, openCapturedACDComparison, type CapturedACDComparison, type CapturedACDRevision } from './complete-acd-reference.test-support';
import { buildL5XDiffLayoutViewModel } from './l5x-layout-diff/adapter';
import * as comparisonOrganizer from './l5x-layout-diff/comparison-organizer';
import type { L5XDiffChangeEntity, L5XDiffNavigationEntity, L5XDiffRoutineEntity } from './l5x-layout-diff/types';
import { RoutineContentDiff } from './l5x-layout-diff/RoutineContentDiff';
import { NavigationComparisonInspector } from './l5x-layout-diff/NavigationComparisonInspector';
import type { OrganizerNode } from '../shared/l5x-organizer-model';

// Opt in with an external manifest. Private source bodies, values and names
// belong to that external corpus; no private fixture bytes are committed here.
const manifestPath = process.env.IOFABRIK_PLC_NAV_CORPUS;
const json = <T,>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
interface FileOracle { path: string; size: number; sha256: string }
interface Fixture {
  name: string; repoPath: string; capturePath: string;
  request: { kind: string; path: string; oldRef: string; newRef: string };
  oldFiles: FileOracle[]; newFiles: FileOracle[];
}
interface Target { fixture: string; side: 'old' | 'new'; kind: string; name: string; path: string }
interface Plan {
  captures: Record<string, Fixture>; targets: Target[]; originalOraclePath: string;
  repeatedAOIRoutines: Array<{ name: string; owner: string; path: string; descriptorPath: string; type: string }>;
  expected: {
    modules: { module: string; path: string; oldValue: string; newValue: string; unchangedOtherPort: { value: string } };
    moduleMove: { moved: { module: string; oldParent: string; newParent: string; parentPort: string; oldIcpSlot: string; newIcpSlot: string; oldVisualModuleAncestors: string[]; newVisualModuleAncestors: string[] }; removed: { module: string } };
    moduleUnresolved: { unresolved: { module: string; parent: string }; cycle: Array<{ module: string; parent: string }>; affectedPaths: string[] };
    duplicates: { aoi: { owner: string; localTagName: string; relativeSourcePaths: string[] }; udt: { owner: string; memberName: string; relativeSourcePaths: string[] } };
    programMove: { movedProgram: { name: string; oldTask: string; newTask: string }; removedProgram: { name: string } };
    fbdDirect: {
      fbd: { path: string; routine: string; directProperty: string; oldValue: number; newValue: number; element: { id: number } };
      aoi: { name: string; parameter: string; oldUsage: string; newUsage: string; oldDirection: string; newDirection: string };
    };
  };
}
const plan = manifestPath ? json<Plan>(manifestPath) : undefined;
const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (base64: string, request: import('../../../../bindings/iofabrik/services/models').ACDPreviewXMLProjectionRequest) => {
    const pending = import('./captured-projection.test-support').then(({ projectCapturedXMLFixture }) => projectCapturedXMLFixture(base64, request));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.other, ReadFileAtRevisionLarge: bridge.other,
  DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  OpenFile: bridge.other, ReadTextFile: bridge.other, ReadWorkingCopyACDPreview: bridge.other,
  ReadWorkingCopyACDPreviewFile: bridge.other, ReadWorkingCopyACDPreviewXMLHeader: bridge.other,
  ReadWorkingCopyACDPreviewXMLMetadata: bridge.other, ReadWorkingCopyACDPreviewXMLDeclaration: bridge.other,
  ReadWorkingCopyACDPreviewXMLProperties: bridge.other, ReadWorkingCopyACDPreviewXMLSchema: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ generatePreview: vi.fn(), previewNotification: null, operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));

interface Selection { data: { type: string }; value: object; owner?: object; origins: readonly PlcSourceOrigin[] }
interface Destination {
  kind: string; oldSelection?: Selection; newSelection?: Selection;
  pairing: 'matched' | 'old-only' | 'new-only' | 'uncertain';
}
interface Navigation {
  navigationTree: OrganizerNode[]; entitiesByTabId: Record<string, Destination>;
  selectionIdsFor(side: 'old' | 'new', original: object): readonly string[];
}
interface AvailableContext { state: 'available'; controller: NormalizedController; document: PlcDocument; preview: NonNullable<CapturedACDRevision['preview']> }
type Context = AvailableContext | { state: 'unavailable'; reason: string } | { state: 'absent' };
type BuildOrganizer = (input: { oldContext: Context; newContext: Context; changes: readonly L5XDiffChangeEntity[]; pairings: readonly PreviewResourcePair[]; correspondence: unknown[] }) => Navigation;
const opened = new Map<string, Promise<CapturedACDComparison>>();
const organizers = new WeakMap<CapturedACDComparison, Navigation>();
function fixture(key: string) { return plan!.captures[key]; }
function capture(key: string) { return json<ACDComparisonCapture>(fixture(key).capturePath); }
function comparison(key: string) {
  if (!opened.has(key)) opened.set(key, openCapturedACDComparison(capture(key), new AbortController().signal));
  return opened.get(key)!;
}
function context(side: CapturedACDRevision): Context {
  const document = side.preview?.parseResult.data;
  const controller = document?.resources.find(resource => resource.kind === 'controller')?.data;
  if (side.preview && document && controller) return { state: 'available', controller, document, preview: side.preview };
  return side.metadata.state === 'absent' ? { state: 'absent' } : { state: 'unavailable', reason: side.metadata.status };
}
function available(side: CapturedACDRevision): AvailableContext {
  const value = context(side);
  expect(value.state, 'The real complete captured context must open before navigation assertions').toBe('available');
  return value as AvailableContext;
}
function navigation(value: CapturedACDComparison): Navigation {
  const cached = organizers.get(value);
  if (cached) return cached;
  const oldContext = context(value.previous), newContext = context(value.current);
  const changes: L5XDiffChangeEntity[] = [];
  if (oldContext.state === 'available' && newContext.state === 'available') {
    for (const subject of value.subjects) if (subject.scoped?.typed) {
      const model = buildL5XDiffLayoutViewModel({ oldController: oldContext.controller, newController: newContext.controller, diff: subject.scoped.typed });
      changes.push(...Object.values(model.entitiesByTabId).filter((entity): entity is L5XDiffChangeEntity => entity.kind !== 'navigation'));
    }
  }
  const build = (comparisonOrganizer as unknown as { buildComparisonOrganizer?: BuildOrganizer }).buildComparisonOrganizer;
  expect(build, 'Shared organizer must accept the two actual optional contexts and preserve original occurrence selections').toBeTypeOf('function');
  const result = build!({ oldContext, newContext, changes,
    pairings: value.subjects.flatMap(subject => subject.scoped?.entries ?? []),
    correspondence: value.subjects.flatMap(subject => subject.scoped?.correspondence ?? []) });
  organizers.set(value, result);
  return result;
}
function targetValue(controller: NormalizedController, target: Pick<Target, 'kind' | 'name'>): object {
  if (target.kind === 'controller') return controller;
  const values = target.kind === 'task' ? controller.tasks : target.kind === 'program' ? controller.programs
    : target.kind === 'tag' ? controller.tags : target.kind === 'data-type' ? controller.dataTypes
      : target.kind === 'aoi' ? controller.aois : controller.modules;
  const matches = values.filter(value => value.name === target.name);
  expect(matches).toHaveLength(1);
  return matches[0];
}
function selections(model: Navigation, side: 'old' | 'new', value: object): Selection[] {
  const ids = model.selectionIdsFor(side, value);
  expect(ids.length, 'An exact original must have a reachable destination').toBeGreaterThan(0);
  return ids.map(id => {
    const destination = model.entitiesByTabId[id];
    expect(destination).toBeDefined();
    const selection = side === 'old' ? destination.oldSelection : destination.newSelection;
    expect(selection?.value).toBe(value);
    return selection!;
  });
}
function objectPaths(model: Navigation, side: 'old' | 'new', original: object, ancestorsWithNames: readonly object[]): string[][] {
  const ids = new Set(model.selectionIdsFor(side, original));
  const paths: string[][] = [];
  const visit = (nodes: OrganizerNode[], ancestors: string[]) => nodes.forEach(node => {
    const destination = node.selectionId ? model.entitiesByTabId[node.selectionId] : undefined;
    const selected = side === 'old' ? destination?.oldSelection : destination?.newSelection;
    const names = selected && ancestorsWithNames.includes(selected.value) ? [...ancestors, (selected.value as { name: string }).name] : ancestors;
    if (node.selectionId && ids.has(node.selectionId)) paths.push(names);
    if (node.children) visit(node.children, names);
  });
  visit(model.navigationTree, []);
  return paths;
}
beforeEach(() => {
  vi.clearAllMocks();
  // jsdom has no layout observer. This enables component behavior only;
  // actual diagram geometry and viewport state require Chromium evidence.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); opened.clear(); vi.unstubAllGlobals(); });

describe.skipIf(!plan)('real captured PLC navigation, opt-in external corpus', () => {
  describe.each([...new Set(plan?.targets.map(target => target.fixture) ?? [])])('native original fixture %#', key => {
    it('keeps exact native originals and physical origins across all seven layers and private context', async () => {
      for (const target of plan!.targets.filter(target => target.fixture === key)) {
        const pair = await comparison(target.fixture);
        const side = target.side === 'old' ? pair.previous : pair.current;
        const source = available(side), original = targetValue(source.controller, target);
        const model = navigation(pair);
        const matches = target.kind === 'tag'
          ? selections(model, target.side, source.controller).filter(selection => selection.data.type === 'controller-tags')
          : selections(model, target.side, original);
        if (target.kind === 'tag') {
          expect(source.controller.tags).toContain(original);
          expect(model.selectionIdsFor(target.side, original)).toEqual([]);
          expect(matches.length).toBeGreaterThan(0);
        }
        expect(matches.some(selection => selection.origins.some(origin => origin.filePath === target.path))).toBe(true);
      }
    });
  });

  it('keeps real equal-name AOI routines distinct by exact owner and sidecar origin', async () => {
    const pair = await comparison('addon'), source = available(pair.current), model = navigation(pair);
    const identities: string[][] = [];
    for (const expected of plan!.repeatedAOIRoutines) {
      const owner = source.controller.aois.find(aoi => aoi.name === expected.owner)!;
      const routine = owner.routines.find(item => item.name === expected.name)!;
      expect(routine.type).toBe(expected.type);
      const selected = selections(model, 'new', routine);
      expect(selected.every(selection => selection.owner === owner)).toBe(true);
      expect(selected.some(selection => selection.origins.some(origin => origin.filePath === expected.path))).toBe(true);
      identities.push([...model.selectionIdsFor('new', routine)]);
    }
    expect(identities[0].some(id => identities[1].includes(id))).toBe(false);
  });

  it('opens a native AOI local datatype link with the exported original rather than its catalog clone', async () => {
    const pair = await comparison('addon'), source = available(pair.current), model = navigation(pair);
    const originals = json<{ cases: Array<{ source: { sha256: string }; dataTypes: Array<{ name: string }>; aois: Array<{ name: string; localTags: Array<{ name: string; attributes: { DataType: string } }> }> }> }>(plan!.originalOraclePath);
    const native = originals.cases.find(item => item.source.sha256 === capture('addon').oldRevision.sourceSha256)!;
    const expected = native.aois.flatMap(aoi => aoi.localTags.filter(tag => native.dataTypes.some(type => type.name === tag.attributes.DataType))
      .map(tag => ({ owner: aoi.name, declaration: tag.name, type: tag.attributes.DataType })))[0];
    const owner = source.controller.aois.find(aoi => aoi.name === expected.owner)!;
    const declared = source.controller.dataTypes.find(type => type.name === expected.type)!;
    expect(source.controller.dataTypeCatalog!.find(type => type.name === expected.type)).not.toBe(declared);
    const id = model.selectionIdsFor('new', owner).find(id => model.entitiesByTabId[id].newSelection?.data.type === 'aoi-local-tags')!;
    const open = vi.fn();
    render(<NavigationComparisonInspector entity={model.entitiesByTabId[id] as L5XDiffNavigationEntity} isDarkMode={false} onOpen={open} />);
    const declaration = screen.getByText(expected.declaration, { exact: true }).closest('button');
    expect(declaration).not.toBeNull(); fireEvent.click(declaration!);
    fireEvent.click(await screen.findByRole('button', { name: `Open Data type: ${expected.type}` }));
    expect(open).toHaveBeenCalledOnce();
    expect(open.mock.calls[0][2]).toBe(declared);
    expect(open.mock.calls[0][3]).toBe('new');
  });

  it('retains Local slot zero, moved module ancestors and removed original modules', async () => {
    const pair = await comparison('moduleMove'), before = available(pair.previous), after = available(pair.current), model = navigation(pair);
    const expected = plan!.expected.moduleMove;
    const oldMoved = before.controller.modules.find(module => module.name === expected.moved.module)!;
    const newMoved = after.controller.modules.find(module => module.name === expected.moved.module)!;
    expect(oldMoved.parentModuleName).toBe(expected.moved.oldParent);
    expect(newMoved.parentModuleName).toBe(expected.moved.newParent);
    expect(String(oldMoved.parentPortId)).toBe(expected.moved.parentPort);
    expect(String(newMoved.parentPortId)).toBe(expected.moved.parentPort);
    expect(String(oldMoved.slot)).toBe(expected.moved.oldIcpSlot);
    expect(String(newMoved.slot)).toBe(expected.moved.newIcpSlot);
    // The processor is a sibling below its owned backplane, not a visual parent.
    expect(objectPaths(model, 'old', oldMoved, before.controller.modules)).toContainEqual([...expected.moved.oldVisualModuleAncestors, expected.moved.module]);
    expect(objectPaths(model, 'new', newMoved, after.controller.modules)).toContainEqual([...expected.moved.newVisualModuleAncestors, expected.moved.module]);
    const removed = before.controller.modules.find(module => module.name === expected.removed.module)!;
    const removedIds = model.selectionIdsFor('old', removed);
    expect(removedIds.length).toBeGreaterThan(0);
    expect(removedIds.every(id => !model.entitiesByTabId[id].newSelection)).toBe(true);
    const local = after.controller.modules.find(module => module.name === 'Local')!;
    expect(local.slot).toBe(0);
    selections(model, 'new', local);
  });

  it('retains exact cyclic module sources when the public reader marks their typed family unavailable', async () => {
    const pair = await comparison('moduleUnresolved'), source = available(pair.current), model = navigation(pair);
    const expected = plan!.expected.moduleUnresolved;
    expect(source.preview.diagnostics.some(diagnostic => diagnostic.code === 'PREVIEW_MODULE_CYCLE')).toBe(true);
    expect(source.controller.modules).toEqual([]);
    for (const path of expected.affectedPaths) {
      const subject = pair.subjects.find(item => item.record.file.path.endsWith('/' + path));
      expect(subject).toBeDefined();
      expect(capturedOriginal(pair, subject!, 'current')).toBeDefined();
    }
    // Healthy neighboring families remain the actual captured objects.
    selections(model, 'new', source.controller.programs[0]);
  });

  it('retains duplicate declaration references and distinct source occurrences inside exact owners', async () => {
    const pair = await comparison('duplicates'), source = available(pair.current), model = navigation(pair);
    const expected = plan!.expected.duplicates;
    const aoi = source.controller.aois.find(item => item.name === expected.aoi.owner)!;
    const locals = aoi.localTags.filter(tag => tag.name === expected.aoi.localTagName);
    const type = source.controller.dataTypes.find(item => item.name === expected.udt.owner)!;
    const members = type.members.filter(member => member.name === expected.udt.memberName);
    expect(locals).toHaveLength(2); expect(members).toHaveLength(2);
    expect(locals[0]).not.toBe(locals[1]); expect(members[0]).not.toBe(members[1]);
    for (const item of [
      { owner: aoi, values: locals, elementName: 'LocalTag', name: expected.aoi.localTagName, paths: expected.aoi.relativeSourcePaths },
      { owner: type, values: members, elementName: 'Member', name: expected.udt.memberName, paths: expected.udt.relativeSourcePaths },
    ]) {
      const ownerPath = findSourceElement(source.document, item.owner)!.sourcePath;
      const headers = source.document.sourceElements!.filter(element => element.name === item.elementName
        && element.attributes.Name === item.name && element.sourcePath.startsWith(ownerPath + '/'));
      expect(headers.map(header => header.sourcePath)).toEqual(item.paths.map(path => ownerPath + path));
      // Ambiguous child bindings may be absent; they must never collapse to one guessed header.
      const bound = item.values.map(value => findSourceElement(source.document, value)?.sourcePath).filter(Boolean);
      expect(new Set(bound).size).toBe(bound.length);
      expect(bound.every(path => headers.some(header => header.sourcePath === path))).toBe(true);
    }
    selections(model, 'new', aoi); selections(model, 'new', type);
  });

  it('keeps moved and removed task program originals inspectable at their own source locations', async () => {
    const pair = await comparison('programMove'), before = available(pair.previous), after = available(pair.current), model = navigation(pair);
    const expected = plan!.expected.programMove;
    const previousProgram = before.controller.programs.find(program => program.name === expected.movedProgram.name)!;
    const currentProgram = after.controller.programs.find(program => program.name === expected.movedProgram.name)!;
    selections(model, 'old', previousProgram); selections(model, 'new', currentProgram);
    expect(objectPaths(model, 'old', previousProgram, [...before.controller.tasks, ...before.controller.programs]))
      .toContainEqual([expected.movedProgram.oldTask, expected.movedProgram.name]);
    expect(objectPaths(model, 'new', currentProgram, [...after.controller.tasks, ...after.controller.programs]))
      .toContainEqual([expected.movedProgram.newTask, expected.movedProgram.name]);
    for (const [source, side, name] of [[before, 'old', expected.movedProgram.oldTask], [after, 'new', expected.movedProgram.newTask]] as const) {
      const task = source.controller.tasks.find(value => value.name === name)!;
      selections(model, side, task);
    }
    const removed = before.controller.programs.find(program => program.name === expected.removedProgram.name)!;
    const ids = model.selectionIdsFor('old', removed);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every(id => !model.entitiesByTabId[id].newSelection)).toBe(true);
  });

  it('keeps missing historical context unavailable while current exact originals remain selectable', async () => {
    const pair = await comparison('privateMissing');
    expect(context(pair.previous).state).toBe('unavailable');
    const source = available(pair.current), model = navigation(pair);
    const program = source.controller.programs[0];
    const ids = model.selectionIdsFor('new', program);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every(id => !model.entitiesByTabId[id].oldSelection)).toBe(true);
  });

  it('preserves exact captured Raw bytes and physical paths independently of navigation matching', async () => {
    for (const key of ['modules', 'moduleMove', 'moduleUnresolved', 'duplicates', 'programMove', 'fbdDirect']) {
      const pair = await comparison(key), input = fixture(key);
      for (const subject of pair.subjects) for (const side of ['previous', 'current'] as const) {
        const record = side === 'previous' ? subject.record.oldRevision : subject.record.newRevision;
        const body = capturedOriginal(pair, subject, side);
        if (record.state === 'absent') { expect(body).toBeUndefined(); continue; }
        const revision = side === 'previous' ? pair.previous : pair.current;
        expect(record.path.startsWith(revision.metadata.previewPath + '/')).toBe(true);
        const path = record.path.slice(revision.metadata.previewPath.length + 1);
        const expected = (side === 'previous' ? input.oldFiles : input.newFiles).find(file => file.path === path)!;
        expect(expected).toBeDefined(); expect(body).toBeDefined();
        expect(body!.byteLength).toBe(expected.size); expect(sha256(body!)).toBe(expected.sha256);
      }
    }
  });

  it('uses only direct public FBD property records while each full context retains its own AOI definition', async () => {
    const pair = await comparison('fbdDirect'), expected = plan!.expected.fbdDirect;
    const subject = pair.subjects.find(item => item.record.file.path.endsWith('/' + expected.fbd.path))!;
    const routine = subject.scoped!.typed!.programs.flatMap(program => program.routineDiffs)
      .find(item => item.name === expected.fbd.routine)!;
    const diff = routine.fbdDiff!;
    const direct = [...diff.propertyChanges, ...diff.sheets.flatMap(sheet =>
      [...sheet.elements, ...sheet.connections, ...sheet.attachments].flatMap(item => item.propertyChanges))];
    expect(direct.map(change => ({ property: change.property, oldValue: change.oldValue, newValue: change.newValue })))
      .toEqual([{ property: expected.fbd.directProperty, oldValue: String(expected.fbd.oldValue), newValue: String(expected.fbd.newValue) }]);
    for (const [side, usage] of [[pair.previous, expected.aoi.oldUsage], [pair.current, expected.aoi.newUsage]] as const) {
      const aoi = available(side).controller.aois.find(item => item.name === expected.aoi.name)!;
      expect(aoi.parameters.find(parameter => parameter.name === expected.aoi.parameter)!.usage).toBe(usage);
    }
  });

  it('renders supplied FBD direct labels with neutral per-side actual ports and no normalized overlay', async () => {
    const pair = await comparison('fbdDirect'), expected = plan!.expected.fbdDirect;
    const subject = pair.subjects.find(item => item.record.file.path.endsWith('/' + expected.fbd.path))!;
    const model = buildL5XDiffLayoutViewModel({ oldController: available(pair.previous).controller,
      newController: available(pair.current).controller, diff: subject.scoped!.typed! });
    const entity = Object.values(model.entitiesByTabId).find((item): item is L5XDiffRoutineEntity => item.kind === 'routine' && item.routineName === expected.fbd.routine)!;
    const { container } = render(<RoutineContentDiff entity={entity} />);
    const direct = await screen.findByRole('region', { name: 'Direct FBD changes' });
    expect(direct).toHaveTextContent(expected.fbd.directProperty);
    expect(direct).toHaveTextContent(String(expected.fbd.oldValue)); expect(direct).toHaveTextContent(String(expected.fbd.newValue));
    expect(direct).not.toHaveTextContent(expected.aoi.parameter);
    expect(container.querySelector('[aria-label="FBD revision comparison"]')).toBeNull();
    for (const [side, direction] of [['Previous', expected.aoi.oldDirection], ['Current', expected.aoi.newDirection]] as const) {
      const region = await screen.findByRole('region', { name: `${side} version routine` });
      expect(region.querySelector(`[data-element-id="${expected.fbd.element.id}"] [data-port-id="${expected.aoi.parameter}"][data-port-direction="${direction}"]`)).not.toBeNull();
    }
  });

  it('opens the real ACD organizer and unchanged context through production routing with one capture', async () => {
    const input = fixture('modules');
    bridge.capture.mockResolvedValue(capture('modules'));
    render(<DiffRenderer {...buildMergeReviewDiffRequest({ repoPath: input.repoPath, filePath: input.request.path,
      targetRef: input.request.oldRef, sourceRef: input.request.newRef, fileStatus: 'modified', binary: true })} />);
    expect(await screen.findByRole('region', { name: 'PLC entry comparison' })).toBeVisible();
    const toggle = screen.getByRole('button', { name: 'Show unchanged context' });
    fireEvent.click(toggle);
    const organizer = screen.getByRole('navigation', { name: 'Changed project entries' });
    const moduleButtons = within(organizer).getAllByRole('button', { name: new RegExp(plan!.expected.modules.module) })
      .filter(button => button.hasAttribute('aria-pressed'));
    expect(moduleButtons.length).toBeGreaterThan(0);
    expect(moduleButtons[0]).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('region', { name: 'Previous version original source' })).toHaveTextContent(plan!.expected.modules.path);
    expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent(plan!.expected.modules.path);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('browses both exact nested native port addresses independently on each captured side', async () => {
    const input = fixture('modules'), expected = plan!.expected.modules;
    bridge.capture.mockResolvedValue(capture('modules'));
    render(<DiffRenderer {...buildMergeReviewDiffRequest({ repoPath: input.repoPath, filePath: input.request.path,
      targetRef: input.request.oldRef, sourceRef: input.request.newRef, fileStatus: 'modified', binary: true })} />);
    await screen.findByRole('region', { name: 'PLC entry comparison' });
    // The attributes view contains the selected table. Nested physical source
    // remains inspectable through the exact captured originals in Raw.
    expect(screen.queryByRole('textbox', { name: 'Find exported element' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    for (const [side, address] of [['Previous', expected.oldValue], ['Current', expected.newValue]] as const) {
      const original = screen.getByRole('region', { name: `${side} version original source` });
      const source = await within(original).findByText((_, element) => element?.tagName === 'PRE');
      const xml = new DOMParser().parseFromString(source.textContent ?? '', 'text/xml');
      for (const [id, value] of [[1, expected.unchangedOtherPort.value], [2, address]] as const) {
        const port = [...xml.querySelectorAll('Port')].find(port => (port.getAttribute('Id') ?? port.getAttribute('ID')) === String(id));
        expect(port).toBeDefined();
        expect(port!.getAttribute('Address')).toBe(value);
      }
    }
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });
});
