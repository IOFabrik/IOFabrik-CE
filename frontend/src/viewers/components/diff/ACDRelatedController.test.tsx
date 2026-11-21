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

it.each(['previous', 'current'] as const)('opens the %s captured Controller Tags collection and reuses its revision tab', async side => {
  const program = '<Program Name="P"><Tags><Tag Name="Value" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="99"/></Data></Tag></Tags><Routines/></Program>';
  const before = revision(1, undefined, { [descriptorPath]: program }), after = revision(2, undefined, { [descriptorPath]: program });
  bridge.capture.mockResolvedValue(capture(before, after, [stPath, tagPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  const view = render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Controller C' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Controller C' })[0]);
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  const context = await screen.findByRole('region', { name: `${label} captured context` });
  const bounded: Awaited<ReturnType<typeof prepareBoundedPreviewComparison>> = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
  const resolvedBeforeOpening = vi.mocked(bounded.resolve).mock.calls.length;
  fireEvent.click(await within(context).findByRole('button', { name: 'Controller Tags' }));
  const title = `Controller Tags · ${label}`;
  expect(screen.getByRole('tab', { name: title })).toHaveAttribute('aria-selected', 'true');
  const expand = await screen.findByRole('button', { name: 'Expand Value' });
  expect(bounded.resolve).toHaveBeenCalledTimes(resolvedBeforeOpening);
  fireEvent.click(expand);
  const selected = await screen.findByRole('region', { name: 'Captured PLC comparison details' });
  const values = within(selected).getByRole('region', { name: `${label} captured context` });
  await waitFor(() => expect(within(values).getByRole('table', { name: 'Tags' })).toHaveTextContent(side === 'previous' ? '1' : '2'));
  expect(values).not.toHaveTextContent('99');
  expect(screen.queryByRole('button', { name: 'Quick Watch Lists' })).not.toBeInTheDocument();
  expect(vi.mocked(bounded.resolve).mock.calls.slice(0, -1).every(([, signal]) => signal?.aborted)).toBe(true);
  expect(bounded.releaseDetail).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent(tagPath);
  const original = (side === 'previous' ? before : after).files.find(file => file.path === tagPath)!;
  expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(Buffer.from(original.contentBase64, 'base64')));
  fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
  fireEvent.click(screen.getByRole('tab', { name: 'C' }));
  fireEvent.click(await within(await screen.findByRole('region', { name: `${label} captured context` })).findByRole('button', { name: 'Controller Tags' }));
  expect(screen.getAllByRole('tab', { name: title })).toHaveLength(1);
  expect(bridge.other).not.toHaveBeenCalled();
  expect(bridge.file).not.toHaveBeenCalled();
  view.unmount();
  expect(vi.mocked(bounded.resolve).mock.calls.every(([, signal]) => signal?.aborted)).toBe(true);
});

it('keeps the paired L5X Controller Tags reference working through the normal captured diff route', async () => {
  const tag = (value: number) => `<Tag Name="Value" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="${value}"/></Data></Tag>`;
  const source = `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.00" TargetType="Controller" TargetName="C"><Controller Name="C"><Tags>${tag(11)}</Tags><Programs><Program Name="P"><Tags>${tag(99)}</Tags><Routines/></Program></Programs></Controller></RSLogix5000Content>`;
  const original = { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, path: 'Controller.L5X', revision: 'captured', content: source, error: '' };
  bridge.file.mockResolvedValue({ identity: 'controller-l5x', oldRevision: original, newRevision: original, files: [],
    fileDiff: { path: 'Controller.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '' });
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'Controller.L5X', absoluteFilePath: '/repo/Controller.L5X', fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }));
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
    expect(within(tags).getByRole('table', { name: 'Tags' })).toHaveTextContent('11');
    expect(tags).not.toHaveTextContent('99');
  }
  expect([...visited].sort()).toEqual(['Current version', 'Previous version']);
  expect(bridge.file).toHaveBeenCalledOnce();
  expect(bridge.capture).not.toHaveBeenCalled();
});

it.each(['previous', 'current'] as const)('opens exact %s Controller Tags Raw when the tag is unchanged', async side => {
  const before = revision(1), after = revision(2, undefined, {
    [tagPath]: Buffer.from(revision(1).files.find(file => file.path === tagPath)!.contentBase64, 'base64').toString('utf8'),
  });
  bridge.capture.mockResolvedValue(capture(before, after, [stPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Controller C' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Controller C' })[0]);
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  const context = await screen.findByRole('region', { name: `${label} captured context` });
  fireEvent.click(await within(context).findByRole('button', { name: 'Controller Tags' }));
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent('RSLogix5000Content/RSLogix5000Content.xml');
  fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Expand Value' }));
  await screen.findByRole('region', { name: 'Captured PLC comparison details' });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent(tagPath);
  const original = (side === 'previous' ? before : after).files.find(file => file.path === tagPath)!;
  expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(Buffer.from(original.contentBase64, 'base64')));
  const raw = screen.getByRole('region', { name: 'Captured context original' });
  expect(raw).not.toHaveTextContent('Modified');
  fireEvent.click(screen.getByRole('button', { name: `Select captured file Projects/Plant.preview/${stPath}` }));
  expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(stPath);
  expect(bridge.other).not.toHaveBeenCalled();
});

it.each(['previous', 'current'] as const)('keeps %s context Raw separate from a copied file matched only in the opposite revision', async side => {
  const otherPath = 'RSLogix5000Content/Tags/Other.xml';
  const other = '<Tag Name="Other" TagType="Base" DataType="DINT"><Data Format="L5K"><![CDATA[77]]></Data></Tag>';
  const before = revision(1, undefined, { [otherPath]: other }), after = revision(2, undefined, { [otherPath]: other });
  const input = capture(before, after, [stPath, side === 'previous' ? tagPath : otherPath]);
  const copied = input.fileDiffs[1];
  const oldPath = side === 'previous' ? otherPath : tagPath;
  const original = before.files.find(file => file.path === oldPath)!;
  copied.file.status = 'copied'; copied.file.oldPath = `${before.previewPath}/${oldPath}`;
  copied.oldRevision = { ...copied.oldRevision, path: copied.file.oldPath, content: Buffer.from(original.contentBase64, 'base64').toString('utf8') };
  copied.oldContentBase64 = original.contentBase64;
  bridge.capture.mockResolvedValue(input);
  const filePath = `Projects/Plant.preview/${stPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Controller C' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Controller C' })[0]);
  const owner = await screen.findByRole('region', { name: `${side === 'previous' ? 'Previous' : 'Current'} version captured context` });
  fireEvent.click(await within(owner).findByRole('button', { name: 'Controller Tags' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Expand Value' }));
  await screen.findByRole('region', { name: 'Captured PLC comparison details' });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent(tagPath);
  expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(Buffer.from((side === 'previous' ? before : after).files.find(file => file.path === tagPath)!.contentBase64, 'base64')));
});

it.each(['previous', 'current'] as const)('keeps %s context bytes available when the physical record marks that side absent', async side => {
  const entryPath = 'RSLogix5000Content/Tags/Entry.xml';
  const entry = (value: number) => `<Tag Name="Entry" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="${value}"/></Data></Tag>`;
  const before = revision(1, undefined, { [entryPath]: entry(1) }), after = revision(2, undefined, { [entryPath]: entry(2) });
  const input = capture(before, after, [entryPath, tagPath]);
  const record = input.fileDiffs[1];
  record.file.status = side === 'previous' ? 'added' : 'deleted';
  const original = side === 'previous' ? record.oldRevision : record.newRevision;
  original.state = 'absent'; original.sourceKind = ComparisonSourceKind.ComparisonSourceAbsent; original.content = '';
  if (side === 'previous') record.oldContentBase64 = ''; else record.newContentBase64 = '';
  bridge.capture.mockResolvedValue(input);
  const filePath = `Projects/Plant.preview/${entryPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }, { timeout: 10000 }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Controller C' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Controller C' })[0]);
  const context = await screen.findByRole('region', { name: `${side === 'previous' ? 'Previous' : 'Current'} version captured context` });
  fireEvent.click(await within(context).findByRole('button', { name: 'Controller Tags' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Expand Value' }));
  await screen.findByRole('region', { name: 'Captured PLC comparison details' });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('button', { name: `Download ${side} original` })).toBeEnabled();
  expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(Buffer.from((side === 'previous' ? before : after).files.find(file => file.path === tagPath)!.contentBase64, 'base64')));
});

it('retains current related collection Raw after Refresh republishes the same capture identity', async () => {
  const entryPath = 'RSLogix5000Content/Tags/Entry.xml';
  const entry = (value: number) => `<Tag Name="Entry" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="${value}"/></Data></Tag>`;
  const before = revision(1, undefined, { [entryPath]: entry(1) }), after = revision(2, undefined, { [entryPath]: entry(2) });
  const input = capture(before, after, [entryPath, tagPath]);
  const record = input.fileDiffs[1];
  record.file.status = 'added';
  record.oldRevision.state = 'absent'; record.oldRevision.sourceKind = ComparisonSourceKind.ComparisonSourceAbsent;
  record.oldRevision.content = ''; record.oldContentBase64 = '';
  bridge.capture.mockResolvedValue(input);
  const filePath = `Projects/Plant.preview/${entryPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }, { timeout: 10000 }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Controller C' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Controller C' })[0]);
  const context = await screen.findByRole('region', { name: 'Current version captured context' });
  fireEvent.click(await within(context).findByRole('button', { name: 'Controller Tags' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Expand Value' }));
  await screen.findByRole('region', { name: 'Captured PLC comparison details' });
  const previousBounded = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
  await waitFor(() => expect(prepareBoundedPreviewComparison).toHaveBeenCalledTimes(2));
  const refreshed = await vi.mocked(prepareBoundedPreviewComparison).mock.results[1].value;
  expect(refreshed).not.toBe(previousBounded);
  expect(refreshed.identity).toBe(previousBounded.identity);
  await waitFor(() => expect(refreshed.resolve).toHaveBeenCalled(), { timeout: 10000 });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh comparison' })).toHaveAttribute('aria-busy', 'false'));
  expect(screen.getByRole('tab', { name: 'Controller Tags · Current version' })).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(tagPath);
  expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(Buffer.from(after.files.find(file => file.path === tagPath)!.contentBase64, 'base64')));
});
