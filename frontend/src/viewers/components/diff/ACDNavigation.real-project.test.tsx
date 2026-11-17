import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findSourceElement, type NormalizedController, type PlcDocument, type PlcSourceOrigin, type PreviewResourcePair } from 'ladder-visualizer';
import type { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildMergeReviewDiffRequest } from '../../registry/diff-request-adapters';
import { capturedOriginal, openCapturedACDComparison, type CapturedACDComparison, type CapturedACDRevision } from './acd-comparison';
import { buildL5XDiffLayoutViewModel } from './l5x-layout-diff/adapter';
import * as comparisonOrganizer from './l5x-layout-diff/comparison-organizer';
import type { L5XDiffChangeEntity } from './l5x-layout-diff/types';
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
  captures: Record<string, Fixture>; targets: Target[];
  repeatedAOIRoutines: Array<{ name: string; owner: string; path: string; descriptorPath: string; type: string }>;
  expected: {
    modules: { module: string; path: string; oldValue: string; newValue: string; unchangedOtherPort: { value: string } };
    moduleMove: { moved: { module: string; oldAncestorNames: string[]; newAncestorNames: string[] }; removed: { module: string } };
    moduleUnresolved: { unresolved: { module: string; parent: string }; cycle: Array<{ module: string; parent: string }> };
    duplicates: { aoi: { owner: string; localTagName: string }; udt: { owner: string; memberName: string } };
    programMove: { movedProgram: { name: string; oldTask: string; newTask: string }; removedProgram: { name: string } };
  };
}
const plan = manifestPath ? json<Plan>(manifestPath) : undefined;
const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.other, ReadFileAtRevisionLarge: bridge.other,
  DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  OpenFile: bridge.other, ReadTextFile: bridge.other, ReadWorkingCopyACDPreview: bridge.other,
  ReadWorkingCopyACDPreviewFile: bridge.other, ReadWorkingCopyACDPreviewXMLHeader: bridge.other,
  ReadWorkingCopyACDPreviewXMLMetadata: bridge.other, ReadWorkingCopyACDPreviewXMLDeclaration: bridge.other,
  ReadWorkingCopyACDPreviewXMLProperties: bridge.other, ReadWorkingCopyACDPreviewXMLSchema: bridge.other,
}));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));

interface Selection { value: object; owner?: object; origins: readonly PlcSourceOrigin[] }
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
  return build!({ oldContext, newContext, changes,
    pairings: value.subjects.flatMap(subject => subject.scoped?.entries ?? []),
    correspondence: value.subjects.flatMap(subject => subject.scoped?.correspondence ?? []) });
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
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe.skipIf(!plan)('real captured PLC navigation, opt-in external corpus', () => {
  it('keeps exact native originals and physical origins across all seven layers and private context', async () => {
    for (const target of plan!.targets) {
      const pair = await comparison(target.fixture);
      const side = target.side === 'old' ? pair.previous : pair.current;
      const source = available(side), original = targetValue(source.controller, target);
      const model = navigation(pair);
      const matches = selections(model, target.side, original);
      expect(matches.some(selection => selection.origins.some(origin => origin.filePath === target.path))).toBe(true);
    }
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

  it('retains Local slot zero, moved module ancestors and removed original modules', async () => {
    const pair = await comparison('moduleMove'), before = available(pair.previous), after = available(pair.current), model = navigation(pair);
    const expected = plan!.expected.moduleMove;
    const oldMoved = before.controller.modules.find(module => module.name === expected.moved.module)!;
    const newMoved = after.controller.modules.find(module => module.name === expected.moved.module)!;
    expect(objectPaths(model, 'old', oldMoved, before.controller.modules)).toContainEqual([...expected.moved.oldAncestorNames, expected.moved.module]);
    expect(objectPaths(model, 'new', newMoved, after.controller.modules)).toContainEqual([...expected.moved.newAncestorNames, expected.moved.module]);
    const removed = before.controller.modules.find(module => module.name === expected.removed.module)!;
    const removedIds = model.selectionIdsFor('old', removed);
    expect(removedIds.length).toBeGreaterThan(0);
    expect(removedIds.every(id => !model.entitiesByTabId[id].newSelection)).toBe(true);
    const local = after.controller.modules.find(module => module.name === 'Local')!;
    expect(local.slot).toBe(0);
    selections(model, 'new', local);
  });

  it('keeps missing and cyclic original module relationships reachable without choosing another parent', async () => {
    const pair = await comparison('moduleUnresolved'), source = available(pair.current), model = navigation(pair);
    const expected = plan!.expected.moduleUnresolved;
    for (const item of [expected.unresolved, ...expected.cycle]) {
      const module = source.controller.modules.find(value => value.name === item.module)!;
      expect(module.parentModuleName).toBe(item.parent);
      selections(model, 'new', module);
    }
    const labels: string[] = [];
    const visit = (nodes: OrganizerNode[]) => nodes.forEach(node => { labels.push(node.label); if (node.children) visit(node.children); });
    visit(model.navigationTree);
    expect(labels).toContain('Unresolved relationships');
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
    for (const values of [locals, members]) {
      const paths = values.map(value => findSourceElement(source.document, value)?.sourcePath);
      expect(paths.every(Boolean)).toBe(true); expect(paths[0]).not.toBe(paths[1]);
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
    for (const key of ['modules', 'moduleMove', 'duplicates', 'programMove']) {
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

  it('opens the real ACD organizer and unchanged context through production routing with one capture', async () => {
    const input = fixture('modules');
    bridge.capture.mockResolvedValue(capture('modules'));
    render(<DiffRenderer {...buildMergeReviewDiffRequest({ repoPath: input.repoPath, filePath: input.request.path,
      targetRef: input.request.oldRef, sourceRef: input.request.newRef, fileStatus: 'modified', binary: true })} />);
    expect(await screen.findByRole('region', { name: 'PLC file comparison' })).toBeVisible();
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

  it('shows both exact nested native port addresses without pairing port occurrences across sides', async () => {
    const input = fixture('modules'), expected = plan!.expected.modules;
    bridge.capture.mockResolvedValue(capture('modules'));
    render(<DiffRenderer {...buildMergeReviewDiffRequest({ repoPath: input.repoPath, filePath: input.request.path,
      targetRef: input.request.oldRef, sourceRef: input.request.newRef, fileStatus: 'modified', binary: true })} />);
    await screen.findByRole('region', { name: 'PLC file comparison' });
    const escapedName = expected.module.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const owners = await screen.findAllByRole('button', { name: new RegExp(`^Open ${escapedName}`) });
    fireEvent.click(owners[0]);
    for (const [side, address] of [['Previous', expected.oldValue], ['Current', expected.newValue]] as const) {
      const ports = await screen.findByRole('region', { name: `${side} version module ports` });
      for (const [id, value] of [[1, expected.unchangedOtherPort.value], [2, address]] as const) {
        const port = within(ports).getByRole('region', { name: new RegExp(`Port ${id} exported properties$`) });
        const row = within(port).getAllByRole('row').find(candidate => within(candidate).queryByText('Address', { exact: true }));
        expect(row).toBeDefined();
        expect(within(row!).getByText(value, { exact: true })).toBeVisible();
      }
    }
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });
});
