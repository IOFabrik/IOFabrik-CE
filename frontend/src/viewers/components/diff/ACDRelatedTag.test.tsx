import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { prepareBoundedPreviewComparison } from 'ladder-visualizer';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, descriptorPath, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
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

it.each(['previous', 'current'] as const)('opens the exact %s tag row from an unchanged context collection', async side => {
  const program = '<Program Name="P"><Tags><Tag Name="Value" TagType="Base" DataType="DINT"><Data Format="L5K"><![CDATA[99]]></Data></Tag></Tags><Routines/></Program>';
  const tag = '<Tag Name="Value" TagType="Base" DataType="DINT"><Data Format="L5K"><![CDATA[11]]></Data></Tag>';
  const before = revision(1, undefined, { [descriptorPath]: program, [tagPath]: tag });
  const after = revision(2, undefined, { [descriptorPath]: program, [tagPath]: tag });
  bridge.capture.mockResolvedValue(capture(before, after, [stPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  const view = render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Controller C' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Controller C' })[0]);
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  const context = await screen.findByRole('region', { name: `${label} captured context` });
  fireEvent.click(await within(context).findByRole('button', { name: 'Controller Tags' }));
  const collectionTitle = `Controller Tags · ${label}`;
  fireEvent.click(await screen.findByRole('button', { name: 'Expand Value' }));
  const table = await screen.findByRole('table', { name: 'Tags' });
  const bounded: Awaited<ReturnType<typeof prepareBoundedPreviewComparison>> = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
  const item = bounded[side].items.find(item => item.selection.type === 'declaration' && item.selection.entry.scope === 'controller' && item.name === 'Value')!;
  fireEvent.click(within(table).getByRole('row', { name: /^Value/ }));
  const title = `Value · ${label}`;
  expect(screen.getByRole('tab', { name: title })).toHaveAttribute('aria-selected', 'true');
  await waitFor(() => expect(bounded.resolve).toHaveBeenLastCalledWith(item.id, expect.any(AbortSignal)));
  const selected = await screen.findByRole('region', { name: `${label} captured context` });
  expect(await within(selected).findByRole('table', { name: 'Tags' })).toHaveTextContent('11');
  expect(selected).not.toHaveTextContent('99');
  const resolvesBeforeReuse = vi.mocked(bounded.resolve).mock.calls.length;
  fireEvent.click(within(within(selected).getByRole('table', { name: 'Tags' })).getByRole('row', { name: /^Value/ }));
  expect(screen.getAllByRole('tab', { name: title })).toHaveLength(1);
  expect(bounded.resolve).toHaveBeenCalledTimes(resolvesBeforeReuse);
  expect(vi.mocked(bounded.resolve).mock.calls.slice(0, -1).every(([, signal]) => signal?.aborted)).toBe(true);
  expect(bounded.releaseDetail).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent(tagPath);
  const original = (side === 'previous' ? before : after).files.find(file => file.path === tagPath)!;
  expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(Buffer.from(original.contentBase64, 'base64')));
  expect(screen.getByRole('region', { name: 'Captured context original' })).not.toHaveTextContent('Modified');
  fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
  fireEvent.click(screen.getByRole('tab', { name: collectionTitle }));
  fireEvent.click(await screen.findByRole('button', { name: 'Expand Value' }));
  fireEvent.click(within(await screen.findByRole('table', { name: 'Tags' })).getByRole('row', { name: /^Value/ }));
  expect(screen.getAllByRole('tab', { name: title })).toHaveLength(1);
  expect(bridge.other).not.toHaveBeenCalled();
  expect(bridge.file).not.toHaveBeenCalled();
  view.unmount();
  expect(vi.mocked(bounded.resolve).mock.calls.every(([, signal]) => signal?.aborted)).toBe(true);
});

it('opens the existing L5X motion-tag destination through the normal captured diff route', async () => {
  const tag = (value: number) => `<Tag Name="Value" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="${value}"/></Data></Tag>`;
  const controllerTag = '<Tag Name="Value" TagType="Base" DataType="MOTION_GROUP"><Description>Controller motion group</Description></Tag>';
  const source = `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.00" TargetType="Controller" TargetName="C"><Controller Name="C"><Tags>${controllerTag}</Tags><Programs><Program Name="P"><Tags>${tag(99)}</Tags><Routines/></Program></Programs></Controller></RSLogix5000Content>`;
  const original = { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, path: 'Controller.L5X', revision: 'captured', content: source, error: '' };
  bridge.file.mockResolvedValue({ identity: 'controller-l5x', oldRevision: original, newRevision: original, files: [],
    fileDiff: { path: 'Controller.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '' });
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'Controller.L5X', absoluteFilePath: '/repo/Controller.L5X', fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }, { timeout: 10000 }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Controller C' } });
  const visited = new Set<string>();
  for (const controller of screen.getAllByRole('button', { name: 'Controller C' })) {
    fireEvent.click(controller);
    const context = screen.getByRole('region', { name: 'Controller C context' });
    const link = within(context).getByRole('button', { name: 'Controller Tags' });
    const side = ['Previous version', 'Current version'].find(label => within(context).getByRole('region', { name: label }).contains(link))!;
    visited.add(side);
    fireEvent.click(link);
    const tags = within(screen.getByRole('region', { name: 'Controller Tags context' })).getByRole('region', { name: side });
    expect(within(tags).getByRole('table', { name: 'Tags' })).toHaveTextContent('MOTION_GROUP');
    expect(tags).not.toHaveTextContent('99');
    fireEvent.click(within(tags).getByRole('row', { name: /Value.*MOTION_GROUP/ }));
    const selected = within(screen.getByRole('region', { name: 'Value context' })).getByRole('region', { name: side });
    expect(within(selected).getByRole('table', { name: 'Tags' })).toHaveTextContent('Controller motion group');
    expect(selected).not.toHaveTextContent('99');
  }
  expect([...visited].sort()).toEqual(['Current version', 'Previous version']);
  expect(bridge.file).toHaveBeenCalledOnce();
  expect(bridge.capture).not.toHaveBeenCalled();
});
