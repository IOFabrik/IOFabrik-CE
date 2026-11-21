import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { prepareBoundedPreviewComparison } from 'ladder-visualizer';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
import { projectCapturedXMLFixture } from './captured-projection.test-support';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), file: vi.fn(), project: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.file,
  ProjectCapturedACDPreviewXML: (...args: Parameters<typeof projectCapturedXMLFixture>) => bridge.project(...args),
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'hierarchy', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'hierarchy', state: 'unavailable', revision: '', identity: '', error: '' })),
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

const headers = [
  'Name="Folder" UId="folder" UseAsFolder="true"',
  'Name="Child" UId="child" ParentUId="folder"',
  'Name="Missing" ParentUId="absent"',
  'Name="CycleA" UId="a" ParentUId="b" UseAsFolder="true"',
  'Name="CycleB" UId="b" ParentUId="a" UseAsFolder="true"',
  'Name="DuplicateA" UId="duplicate" UseAsFolder="true"',
  'Name="DuplicateB" UId="duplicate" UseAsFolder="true"',
  'Name="Ambiguous" ParentUId="duplicate"',
  'Name="Ordinary" UId="ordinary" UseAsFolder="false"',
  'Name="InvalidFolder" ParentUId="ordinary"',
];
const name = (header: string) => header.match(/Name="([^"]+)"/)![1];
const program = (header: string, value: number) => `<Program ${header}${name(header) === 'Child' ? ` Disabled="${value === 1}"` : ''}><Tags/><Routines/></Program>`;
const task = '<Task Name="Task" Type="CONTINUOUS"><ScheduledPrograms><ScheduledProgram Name="Child"/></ScheduledPrograms></Task>';
const childPath = `${contentRoot}/Programs/Child/Child.xml`;
const extras = (value: number) => Object.fromEntries([
  ...headers.map(header => [`${contentRoot}/Programs/${name(header)}/${name(header)}.xml`, program(header, value)]),
  [`${contentRoot}/Tasks/Task.xml`, task],
]);
const l5x = (value: number) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.00" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs>${headers.map(header => program(header, value)).join('')}</Programs><Tasks>${task}</Tasks></Controller></RSLogix5000Content>`;

beforeEach(() => {
  vi.clearAllMocks();
  bridge.project.mockImplementation(projectCapturedXMLFixture);
  bridge.capture.mockResolvedValue(capture(revision(1, undefined, extras(1)), revision(2, undefined, extras(2)), [stPath, childPath]));
  const side = (value: number) => ({ state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile,
    path: 'Hierarchy.L5X', revision: String(value), content: l5x(value), error: '' });
  bridge.file.mockResolvedValue({ identity: 'hierarchy-l5x', oldRevision: side(1), newRevision: side(2), files: [],
    fileDiff: { path: 'Hierarchy.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '' });
});

it.each(['ACD', 'L5X'])('uses captured hierarchy headers and one tab across Task and Logical Model in the normal %s route', async format => {
  const filePath = format === 'ACD' ? `Projects/Plant.preview/${stPath}` : 'Hierarchy.L5X';
  const view = render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  const context = await screen.findByRole('button', { name: 'Show unchanged context' }, { timeout: 10000 });
  fireEvent.click(context);
  const search = screen.getByRole('textbox', { name: 'Find changed entry' });
  fireEvent.change(search, { target: { value: 'Logical Model' } });
  const folders = screen.getAllByRole('button', { name: 'Folder' });
  const children = screen.getAllByRole('button', { name: 'Child' });
  for (const child of children) expect(Number.parseInt(child.parentElement!.style.paddingLeft)).toBeGreaterThan(Number.parseInt(folders[0].parentElement!.style.paddingLeft));
  for (const entry of ['Missing', 'CycleA', 'CycleB', 'Ambiguous', 'InvalidFolder']) {
    for (const occurrence of screen.getAllByRole('button', { name: entry })) expect(occurrence).toHaveAttribute('title', expect.stringContaining('parent could not be resolved'));
  }
  if (format === 'ACD') {
    const captured = bridge.capture.mock.results[0].value;
    const result = await captured;
    const bytes = result.newRevision.files.find((file: { path: string }) => file.path === `${contentRoot}/Programs/Missing/Missing.xml`)!.contentBase64;
    expect(bridge.project.mock.calls.filter(([source]) => source === bytes).every(([, request]) => ['header', 'metadata'].includes(request.kind))).toBe(true);
  }
  fireEvent.click(children[0]);
  await waitFor(() => expect(screen.getByRole('tab', { name: /^Child/ })).toHaveAttribute('aria-selected', 'true'));
  fireEvent.change(search, { target: { value: 'Tasks' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Child' })[0]);
  expect(screen.getAllByRole('tab', { name: /^Child/ })).toHaveLength(1);
  if (format === 'ACD') {
    await screen.findByRole('region', { name: 'Captured PLC comparison details' });
    const bounded: Awaited<ReturnType<typeof prepareBoundedPreviewComparison>> = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
    expect(vi.mocked(bounded.resolve).mock.calls[0][1]?.aborted).toBe(true);
    expect(bounded.releaseDetail).toHaveBeenCalled();
    expect(bounded.resolve).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(childPath);
    expect(screen.getByRole('group', { name: 'Previous original' })).toHaveTextContent(childPath);
  }
  view.unmount();
  if (format === 'ACD') {
    const bounded: Awaited<ReturnType<typeof prepareBoundedPreviewComparison>> = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
    expect(vi.mocked(bounded.resolve).mock.calls.every(([, signal]) => signal?.aborted)).toBe(true);
  }
});
