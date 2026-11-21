import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { prepareBoundedPreviewComparison } from 'ladder-visualizer';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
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

const outerPath = `${contentRoot}/DataTypes/Outer.xml`, innerPath = `${contentRoot}/DataTypes/physical-inner.xml`;
const member = (name: string, type: string) => `<Member Name="${name}" DataType="${type}" Dimension="0" Radix="Decimal" Hidden="false"/>`;
const type = (name: string, members: string) => `<DataType Name="${name}" Family="NoFamily" Class="User"><Members>${members}</Members></DataType>`;
const inner = (value: number) => type('Inner', member('Value', value === 1 ? 'DINT' : 'REAL'));
const extras = (value: number) => ({ [outerPath]: type('Outer', member('Nested', 'Inner') + member('Missing', 'Ghost') + member('Ambiguous', 'Duplicate')),
  [innerPath]: inner(value), [`${contentRoot}/DataTypes/duplicate-a.xml`]: type('Duplicate', member('A', 'DINT')),
  [`${contentRoot}/DataTypes/duplicate-b.xml`]: type('Duplicate', member('B', 'DINT')),
});

it.each(['previous', 'current'] as const)('opens the %s captured Inner definition from its loaded catalog reference', async side => {
  const before = revision(1, undefined, extras(1)), after = revision(2, undefined, extras(2));
  bridge.capture.mockResolvedValue(capture(before, after, [stPath, innerPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  const view = render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Outer' } });
  fireEvent.click(screen.getByRole('button', { name: 'Outer' }));
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  const context = await screen.findByRole('region', { name: `${label} captured context` });
  const openInner = await within(context).findByRole('button', { name: 'Open Inner' });
  expect(within(context).queryByRole('button', { name: 'Open Ghost' })).not.toBeInTheDocument();
  expect(within(context).queryByRole('button', { name: 'Open Duplicate' })).not.toBeInTheDocument();
  expect(context).toHaveTextContent('The data type Ghost has no unambiguous captured definition.');
  expect(context).toHaveTextContent('The data type Duplicate has no unambiguous captured definition.');
  fireEvent.click(openInner);
  const selected = await screen.findByRole('region', { name: `${label} captured context` });
  await within(selected).findByRole('row', { name: new RegExp(`Value ${side === 'previous' ? 'DINT' : 'REAL'}`) });
  expect(screen.getByRole('tab', { name: `Inner · ${label}` })).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(screen.getByRole('tab', { name: 'Outer' }));
  fireEvent.click(await within(await screen.findByRole('region', { name: `${label} captured context` })).findByRole('button', { name: 'Open Inner' }));
  expect(screen.getAllByRole('tab', { name: `Inner · ${label}` })).toHaveLength(1);
  await screen.findByRole('region', { name: `${label} captured context` });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent(innerPath);
  expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(new TextEncoder().encode(inner(side === 'previous' ? 1 : 2))));
  const bounded: Awaited<ReturnType<typeof prepareBoundedPreviewComparison>> = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
  expect(bounded.releaseDetail).toHaveBeenCalled();
  view.unmount();
  expect(vi.mocked(bounded.resolve).mock.calls.every(([, signal]) => signal?.aborted)).toBe(true);
  expect(bridge.other).not.toHaveBeenCalled();
});

it('keeps nested type navigation working through the paired normal L5X route', async () => {
  const source = (value: number) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.00" TargetType="Controller" TargetName="C"><Controller Name="C"><DataTypes>${type('Outer', member('Nested', 'Inner'))}${inner(value)}</DataTypes></Controller></RSLogix5000Content>`;
  const original = (value: number) => ({ state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, path: 'Types.L5X', revision: String(value), content: source(value), error: '' });
  bridge.file.mockResolvedValue({ identity: 'type-l5x', oldRevision: original(1), newRevision: original(2), files: [],
    fileDiff: { path: 'Types.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '' });
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'Types.L5X', absoluteFilePath: '/repo/Types.L5X', fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Outer' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Outer' })[0]);
  const outer = screen.getByRole('region', { name: 'Outer context' });
  fireEvent.click(within(outer).getAllByRole('button', { name: 'Member structure' })[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Open Inner' }));
  expect(screen.getByRole('tab', { name: 'Inner members' })).toHaveAttribute('aria-selected', 'true');
  expect(bridge.file).toHaveBeenCalledOnce();
  expect(bridge.capture).not.toHaveBeenCalled();
});
