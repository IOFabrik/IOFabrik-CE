import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { prepareBoundedPreviewComparison } from 'ladder-visualizer';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, contentRoot, descriptorPath, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { projectCapturedXMLFixture } from './captured-projection.test-support';
import { downloadCapturedOriginal } from './captured-download.test-support';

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

const tag = (name: string, value: number) => `<Tag Name="${name}" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="${value}"/></Data></Tag>`;
const declarations = `<Parameters><Parameter Name="Input" DataType="DINT" Usage="Input"/></Parameters><Tags>${tag('Shared', 11)}</Tags>`;
const program = (routines = '') => `<Program Name="P" MainRoutineName="Logic" PreStateRoutineName="Before" FaultRoutineName="Missing">${declarations}<Routines>${routines}</Routines></Program>`;
const other = (routines = '') => `<Program Name="Q"><Tags>${tag('OtherOwner', 99)}</Tags><Routines>${routines}</Routines></Program>`;
const routine = (name: string, body = '') => `<Routine Name="${name}" Type="ST"><STContent>${body ? `<Line Number="0"><![CDATA[${body}]]></Line>` : ''}</STContent></Routine>`;
const extras = (value: number) => ({
  [descriptorPath]: program(),
  [`${contentRoot}/Programs/Q/Q.xml`]: other(),
  [`${contentRoot}/Programs/P/Routines/Before.xml`]: routine('Before'),
  [`${contentRoot}/Programs/P/Routines/Before.st`]: `Pre := ${value + 10};\n`,
  [`${contentRoot}/Programs/Q/Routines/Logic.xml`]: routine('Logic'),
  [`${contentRoot}/Programs/Q/Routines/Logic.st`]: 'Wrong := 99;\n',
  [`${contentRoot}/Programs/Q/Routines/Missing.xml`]: routine('Missing'),
  [`${contentRoot}/Programs/Q/Routines/Missing.st`]: 'WrongFault := 99;\n',
});

it.each(['previous', 'current'] as const)('opens declarations and owner-scoped program routines at the %s revision', async side => {
  const before = revision(1, undefined, extras(1)), after = revision(2, undefined, extras(2));
  const prePath = `${contentRoot}/Programs/P/Routines/Before.st`;
  bridge.capture.mockResolvedValue(capture(before, after, [stPath, prePath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  const view = render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Unscheduled' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'P' })[0]);
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  const owner = await screen.findByRole('region', { name: `${label} captured context` });
  fireEvent.click(await within(owner).findByRole('button', { name: 'Parameters and Local Tags' }));
  expect(screen.getByRole('tab', { name: `P Parameters and Local Tags · ${label}` })).toHaveAttribute('aria-selected', 'true');
  const declarations = await screen.findByRole('table', { name: `P Parameters and Local Tags · ${label}` });
  expect(declarations).toHaveTextContent('Input');
  expect(declarations).toHaveTextContent('Shared');
  expect(declarations).not.toHaveTextContent('OtherOwner');
  fireEvent.click(screen.getByRole('tab', { name: 'P' }));
  const currentOwner = await screen.findByRole('region', { name: `${label} captured context` });
  expect(within(currentOwner).queryByRole('button', { name: 'Fault routine: Missing' })).not.toBeInTheDocument();
  expect(currentOwner).toHaveTextContent('missing or ambiguous in this program');
  fireEvent.click(await within(currentOwner).findByRole('button', { name: 'Pre-state routine: Before' }));
  const pre = await screen.findByRole('region', { name: `${label} routine source` });
  await waitFor(() => expect(pre).toHaveTextContent(`Pre := ${side === 'previous' ? 11 : 12};`));
  fireEvent.click(screen.getByRole('tab', { name: 'P' }));
  fireEvent.click(await within(await screen.findByRole('region', { name: `${label} captured context` })).findByRole('button', { name: 'Main routine: Logic' }));
  const selected = await screen.findByRole('region', { name: `${label} routine source` });
  await waitFor(() => expect(selected).toHaveTextContent(`Value := ${side === 'previous' ? 1 : 2};`));
  expect(selected).not.toHaveTextContent('Wrong');
  fireEvent.click(screen.getByRole('tab', { name: 'P' }));
  fireEvent.click(await within(await screen.findByRole('region', { name: `${label} captured context` })).findByRole('button', { name: 'Main routine: Logic' }));
  expect(screen.getAllByRole('tab', { name: `Program P / Logic · ${label}` })).toHaveLength(1);
  await screen.findByRole('region', { name: `${label} routine source` });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent(stPath);
  expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(new TextEncoder().encode(`Value := ${side === 'previous' ? 1 : 2};\n`)));
  const bounded: Awaited<ReturnType<typeof prepareBoundedPreviewComparison>> = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
  expect(bounded.releaseDetail).toHaveBeenCalled();
  expect(vi.mocked(bounded.resolve).mock.calls.slice(0, -1).every(([, signal]) => signal?.aborted)).toBe(true);
  view.unmount();
  expect(vi.mocked(bounded.resolve).mock.calls.every(([, signal]) => signal?.aborted)).toBe(true);
  expect(bridge.other).not.toHaveBeenCalled();
});

it('keeps owner-scoped Main routine navigation working in the paired normal L5X route', async () => {
  const source = (value: number) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.00" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs>${program(routine('Logic', `Value := ${value};`) + routine('Before', 'Pre := 11;'))}${other(routine('Logic', 'Wrong := 99;'))}</Programs></Controller></RSLogix5000Content>`;
  const original = (value: number) => ({ state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, path: 'Programs.L5X', revision: String(value), content: source(value), error: '' });
  bridge.file.mockResolvedValue({ identity: 'program-l5x', oldRevision: original(1), newRevision: original(2), files: [],
    fileDiff: { path: 'Programs.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '' });
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'Programs.L5X', absoluteFilePath: '/repo/Programs.L5X', fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Unscheduled' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'P' })[0]);
  const context = screen.getByRole('region', { name: 'P context' });
  fireEvent.click(within(context).getAllByRole('button', { name: 'Main routine: Logic' })[0]);
  const comparison = await screen.findByRole('table', { name: 'Structured Text comparison' });
  expect(comparison).toHaveTextContent('Value := 2;');
  expect(comparison).not.toHaveTextContent('Wrong');
});

it('opens a unique previous Main routine when the current revision has duplicate routine names', async () => {
  const duplicatePath = `${contentRoot}/Programs/P/Routines/Duplicate.xml`;
  const before = revision(1, undefined, extras(1));
  const after = revision(2, undefined, { ...extras(2), [duplicatePath]: routine('Logic'),
    [`${contentRoot}/Programs/P/Routines/Duplicate.st`]: 'Other := 99;\n' });
  bridge.capture.mockResolvedValue(capture(before, after, [tagPath]));
  const filePath = `Projects/Plant.preview/${tagPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Unscheduled' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'P' })[0]);
  const previous = await screen.findByRole('region', { name: 'Previous version captured context' });
  fireEvent.click(await within(previous).findByRole('button', { name: 'Main routine: Logic' }));
  const source = await screen.findByRole('region', { name: 'Previous version routine source' });
  await waitFor(() => expect(source).toHaveTextContent('Value := 1;'));
  expect(source).not.toHaveTextContent('Other := 99;');
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: 'Previous original' })).toHaveTextContent(stPath);
  expect(Array.from(await downloadCapturedOriginal('previous'))).toEqual(Array.from(new TextEncoder().encode('Value := 1;\n')));
  expect(bridge.other).not.toHaveBeenCalled();
});

it('keeps program declaration Raw on its owner before and after a related row expands', async () => {
  const before = revision(1, undefined, extras(1)), after = revision(2, undefined, extras(2));
  bridge.capture.mockResolvedValue(capture(before, after, [stPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Unscheduled' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'P' })[0]);
  const owner = await screen.findByRole('region', { name: 'Current version captured context' });
  fireEvent.click(await within(owner).findByRole('button', { name: 'Parameters and Local Tags' }));
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(descriptorPath);
  const original = after.files.find(file => file.path === descriptorPath)!;
  expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(Buffer.from(original.contentBase64, 'base64')));
  fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Expand Shared' }));
  await screen.findByRole('region', { name: 'Captured PLC comparison details' });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(descriptorPath);
  expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(Buffer.from(original.contentBase64, 'base64')));
});
