import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { prepareBoundedPreviewComparison } from 'ladder-visualizer';
import { ACDComparisonCapture, ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, contentRoot, descriptorPath, revision, stPath } from './acd-comparison-fixtures.test-support';
import { projectCapturedXMLFixture } from './captured-projection.test-support';
import { downloadCapturedOriginal } from './captured-download.test-support';
import { openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { acdRelatedViews } from './acd-context-navigation';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), file: vi.fn(), project: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.file,
  ProjectCapturedACDPreviewXML: (...args: Parameters<typeof projectCapturedXMLFixture>) => bridge.project(...args),
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: vi.fn(), ReadTextFile: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'related', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'related', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ generatePreview: vi.fn(), previewNotification: null, operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return { ...actual, prepareBoundedPreviewComparison: vi.fn(async (...args: Parameters<typeof actual.prepareBoundedPreviewComparison>) => {
    const comparison = await actual.prepareBoundedPreviewComparison(...args);
    return { ...comparison, resolve: vi.fn(comparison.resolve), releaseDetail: vi.fn(comparison.releaseDetail) };
  }) };
});

beforeEach(() => {
  vi.clearAllMocks();
  bridge.project.mockImplementation(projectCapturedXMLFixture);
});

const ownerPath = `${contentRoot}/AddOnInstructionDefinitions/P/P.xml`;
const logicPath = `${contentRoot}/AddOnInstructionDefinitions/P/Routines/Logic.st`;
const owner = '<AddOnInstructionDefinition Name="P"><Parameters><Parameter Name="Input" DataType="DINT" Usage="Input"/></Parameters><LocalTags><LocalTag Name="Local" DataType="DINT"/></LocalTags><Routines/></AddOnInstructionDefinition>';
const descriptor = '<Routine Name="Logic" Type="ST"><STContent/></Routine>';
const program = '<Program Name="P"><Parameters><Parameter Name="ProgramOnly" DataType="DINT" Usage="Input"/></Parameters><Tags/><Routines/></Program>';
const extras = (value: number) => ({ [descriptorPath]: program, [ownerPath]: owner,
  [`${contentRoot}/AddOnInstructionDefinitions/P/Routines/Logic.xml`]: descriptor, [logicPath]: `AOIValue := ${value + 10};\n` });

it.each(['previous', 'current'] as const)('opens the AOI collections and its own Logic at the %s revision', async side => {
  const before = revision(1, undefined, extras(1)), after = revision(2, undefined, extras(2));
  bridge.capture.mockResolvedValue(capture(before, after, [stPath, logicPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  const view = render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Add-On Instructions' } });
  fireEvent.click(screen.getByRole('button', { name: 'P' }));
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  for (const [action, declaration] of [['Parameters', 'Input'], ['Local Tags', 'Local']]) {
    const context = await screen.findByRole('region', { name: `${label} captured context` });
    fireEvent.click(await within(context).findByRole('button', { name: action }));
    const table = await screen.findByRole('table', { name: `P ${action} · ${label}` });
    expect(table).toHaveTextContent(declaration);
    expect(table).not.toHaveTextContent('ProgramOnly');
    fireEvent.click(screen.getByRole('tab', { name: 'P' }));
  }
  fireEvent.click(await within(await screen.findByRole('region', { name: `${label} captured context` })).findByRole('button', { name: 'Routine: Logic' }));
  const routine = await screen.findByRole('region', { name: `${label} routine source` });
  await waitFor(() => expect(routine).toHaveTextContent(`AOIValue := ${side === 'previous' ? 11 : 12};`));
  expect(routine).not.toHaveTextContent('Value := 2;');
  fireEvent.click(screen.getByRole('tab', { name: 'P' }));
  fireEvent.click(await within(await screen.findByRole('region', { name: `${label} captured context` })).findByRole('button', { name: 'Routine: Logic' }));
  expect(screen.getAllByRole('tab', { name: `AOI P / Logic · ${label}` })).toHaveLength(1);
  await screen.findByRole('region', { name: `${label} routine source` });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent(logicPath);
  expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(new TextEncoder().encode(`AOIValue := ${side === 'previous' ? 11 : 12};\n`)));
  const bounded: Awaited<ReturnType<typeof prepareBoundedPreviewComparison>> = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
  expect(bounded.releaseDetail).toHaveBeenCalled();
  view.unmount();
  expect(vi.mocked(bounded.resolve).mock.calls.every(([, signal]) => signal?.aborted)).toBe(true);
  expect(bridge.other).not.toHaveBeenCalled();
});

it('keeps the AOI routine action owner-scoped through the paired normal L5X route', async () => {
  const routine = (body: string) => `<Routine Name="Logic" Type="ST"><STContent><Line Number="0"><![CDATA[${body}]]></Line></STContent></Routine>`;
  const source = (value: number) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.00" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs>${program.replace('<Routines/>', `<Routines>${routine('ProgramOnly := 99;')}</Routines>`)}</Programs><AddOnInstructionDefinitions>${owner.replace('<Routines/>', `<Routines>${routine(`AOIValue := ${value + 10};`)}</Routines>`)}</AddOnInstructionDefinitions></Controller></RSLogix5000Content>`;
  const original = (value: number) => ({ state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, path: 'AOI.L5X', revision: String(value), content: source(value), error: '' });
  bridge.file.mockResolvedValue({ identity: 'aoi-l5x', oldRevision: original(1), newRevision: original(2), files: [],
    fileDiff: { path: 'AOI.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '' });
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'AOI.L5X', absoluteFilePath: '/repo/AOI.L5X', fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Add-On Instructions' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'P' })[0]);
  fireEvent.click(within(screen.getByRole('region', { name: 'P context' })).getAllByRole('button', { name: 'Routine: Logic' })[0]);
  const comparison = await screen.findByRole('table', { name: 'Structured Text comparison' });
  expect(comparison).toHaveTextContent('AOIValue := 12;');
  expect(comparison).not.toHaveTextContent('ProgramOnly');
});

it('opens the exact captured Raw source of an unchanged AOI routine', async () => {
  const unchanged = extras(1);
  bridge.capture.mockResolvedValue(capture(revision(1, undefined, unchanged), revision(2, undefined, unchanged), [stPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Add-On Instructions' } });
  fireEvent.click(screen.getByRole('button', { name: 'P' }));
  const context = await screen.findByRole('region', { name: 'Current version captured context' });
  fireEvent.click(await within(context).findByRole('button', { name: 'Routine: Logic' }));
  await screen.findByRole('tab', { name: 'AOI P / Logic · Current version' });
  const routine = await screen.findByRole('region', { name: 'Current version routine source' });
  await waitFor(() => expect(routine).toHaveTextContent('AOIValue := 11;'));
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(logicPath);
  expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(new TextEncoder().encode('AOIValue := 11;\n')));
  expect(bridge.other).not.toHaveBeenCalled();
});

it('rejects ambiguous AOI routine names and targets from another captured revision', async () => {
  const ambiguous = { ...extras(1), [`${contentRoot}/AddOnInstructionDefinitions/P/Routines/Other.xml`]: '<Routine Name="logic" Type="ST"><STContent/></Routine>' };
  const controller = new AbortController();
  const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, undefined, ambiguous), revision(2, undefined, extras(2)), [stPath],
  )), controller.signal);
  try {
    const item = comparison.bounded.previous.items.find(item => item.kind === 'aoi' && item.selection.type === 'properties')!;
    const actions = acdRelatedViews(comparison, 'previous', item);
    expect(actions.filter(action => action.label.toLowerCase() === 'routine: logic')).toHaveLength(2);
    expect(actions.filter(action => action.label.toLowerCase() === 'routine: logic').every(action => action.target === undefined)).toBe(true);
    expect(acdRelatedViews(comparison, 'current', item)).toEqual([]);
    expect(acdRelatedViews(comparison, 'previous', { ...item })).toEqual([]);
    expect(actions.find(action => action.label === 'Parameters')?.target?.collection?.items.every(item => item.ownerPath === ownerPath)).toBe(true);
  } finally {
    controller.abort();
    comparison.dispose();
  }
});

it('retains the AOI declaration source in Raw before a related collection row is expanded', async () => {
  const unchanged = extras(1);
  bridge.capture.mockResolvedValue(capture(revision(1, undefined, unchanged), revision(2, undefined, unchanged), [stPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Add-On Instructions' } });
  fireEvent.click(screen.getByRole('button', { name: 'P' }));
  const context = await screen.findByRole('region', { name: 'Current version captured context' });
  fireEvent.click(await within(context).findByRole('button', { name: 'Parameters' }));
  await screen.findByRole('table', { name: 'P Parameters · Current version' });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(ownerPath);
  expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(new TextEncoder().encode(owner)));
});

it('opens the previous owned routine even when its current name has duplicate definitions', async () => {
  const current = { ...extras(2), [`${contentRoot}/AddOnInstructionDefinitions/P/Routines/Other.xml`]: descriptor,
    [`${contentRoot}/AddOnInstructionDefinitions/P/Routines/Other.st`]: 'Other := 99;\n' };
  bridge.capture.mockResolvedValue(capture(revision(1, undefined, extras(1)), revision(2, undefined, current), [stPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Add-On Instructions' } });
  fireEvent.click(screen.getByRole('button', { name: 'P' }));
  const context = await screen.findByRole('region', { name: 'Previous version captured context' });
  fireEvent.click(await within(context).findByRole('button', { name: 'Routine: Logic' }));
  await screen.findByRole('tab', { name: 'AOI P / Logic · Previous version' });
  const routine = await screen.findByRole('region', { name: 'Previous version routine source' });
  await waitFor(() => expect(routine).toHaveTextContent('AOIValue := 11;'));
  expect(routine).not.toHaveTextContent('Other := 99;');
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: 'Previous original' })).toHaveTextContent(logicPath);
  expect(Array.from(await downloadCapturedOriginal('previous'))).toEqual(Array.from(new TextEncoder().encode('AOIValue := 11;\n')));
});
