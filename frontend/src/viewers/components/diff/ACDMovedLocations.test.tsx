import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { prepareBoundedPreviewComparison } from 'ladder-visualizer';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
import { downloadCapturedOriginal } from './captured-download.test-support';
import { projectCapturedXMLFixture } from './captured-projection.test-support';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), file: vi.fn(), project: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.file,
  ProjectCapturedACDPreviewXML: (...args: Parameters<typeof projectCapturedXMLFixture>) => bridge.project(...args),
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'moved', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'moved', state: 'unavailable', revision: '', identity: '', error: '' })),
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

const childPath = `${contentRoot}/Programs/Child/Child.xml`;
const localPath = `${contentRoot}/Modules/Local.xml`;
const modulePath = `${contentRoot}/Modules/Drive.xml`;
const folders = '<Program Name="FolderA" UId="a" UseAsFolder="true"><Tags/><Routines/></Program><Program Name="FolderB" UId="b" UseAsFolder="true"><Tags/><Routines/></Program>';
const child = (value: number) => `<Program Name="Child" UId="child" ParentUId="${value === 1 ? 'a' : 'b'}"><Tags/><Routines/></Program>`;
const local = '<Module Name="Local" CatalogNumber="1756-L83E"><Ports><Port Id="1" Type="ICP" Address="0" Upstream="false"><Bus Size="8"/></Port></Ports></Module>';
const module = (value: number) => `<Module Name="Drive" CatalogNumber="1756-IB16" ParentModule="Local" ParentModPortId="1"><Ports><Port Id="1" Type="ICP" Address="${value}" Upstream="true"/></Ports></Module>`;
const extras = (value: number) => ({
  [`${contentRoot}/Programs/FolderA/FolderA.xml`]: folders.slice(0, folders.indexOf('<Program Name="FolderB"')),
  [`${contentRoot}/Programs/FolderB/FolderB.xml`]: folders.slice(folders.indexOf('<Program Name="FolderB"')),
  [childPath]: child(value), [localPath]: local, [modulePath]: module(value),
});
const l5x = (value: number) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.00" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs>${folders}${child(value)}</Programs><Modules>${local}${module(value)}</Modules></Controller></RSLogix5000Content>`;

beforeEach(() => {
  vi.clearAllMocks();
  bridge.project.mockImplementation(projectCapturedXMLFixture);
  bridge.capture.mockResolvedValue(capture(revision(1, undefined, extras(1)), revision(2, undefined, extras(2)), [stPath, childPath, modulePath]));
  const side = (value: number) => ({ state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile,
    path: 'Moved.L5X', revision: String(value), content: l5x(value), error: '' });
  bridge.file.mockResolvedValue({ identity: 'moved-l5x', oldRevision: side(1), newRevision: side(2), files: [],
    fileDiff: { path: 'Moved.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '' });
});

it.each(['ACD', 'L5X'])('keeps both moved program and changed module-slot locations on one verified tab in the normal %s route', async format => {
  const filePath = format === 'ACD' ? `Projects/Plant.preview/${stPath}` : 'Moved.L5X';
  const view = render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }, { timeout: 10000 }));
  const search = screen.getByRole('textbox', { name: 'Find changed entry' });
  const tabs = within(screen.getByRole('tablist', { name: format === 'ACD' ? 'PLC comparisons' : 'L5X views' }));
  const selectedTab = () => tabs.getAllByRole('tab').find(tab => tab.getAttribute('aria-selected') === 'true')!;
  for (const [query, names, path] of [
    ['Logical Model', ['Child', 'Child'], childPath],
    ['I/O Configuration', ['[2] 1756-IB16 Drive', '[1] 1756-IB16 Drive'], modulePath],
  ] as const) {
    fireEvent.change(search, { target: { value: query } });
    const occurrences = names[0] === names[1] ? screen.getAllByRole('button', { name: names[0] })
      : names.map(name => screen.getByRole('button', { name }));
    expect(occurrences).toHaveLength(2);
    if (format === 'ACD' && query === 'I/O Configuration') expect(occurrences.some(button => button.getAttribute('title')?.includes('Previous version location'))).toBe(true);
    fireEvent.click(occurrences[0]);
    const first = selectedTab();
    const count = tabs.getAllByRole('tab').length;
    fireEvent.click(occurrences[1]);
    expect(selectedTab()).toBe(first);
    expect(tabs.getAllByRole('tab')).toHaveLength(count);
    if (format === 'ACD') {
      await screen.findByRole('region', { name: 'Captured PLC comparison details' });
      fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
      for (const side of ['previous', 'current'] as const) {
        expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent(path);
        const original = revision(side === 'previous' ? 1 : 2, undefined, extras(side === 'previous' ? 1 : 2)).files.find(file => file.path === path)!;
        expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(Buffer.from(original.contentBase64, 'base64')));
      }
      fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    }
  }
  if (format === 'ACD') {
    const bounded: Awaited<ReturnType<typeof prepareBoundedPreviewComparison>> = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
    expect(vi.mocked(bounded.resolve).mock.calls.slice(0, -1).every(([, signal]) => signal?.aborted)).toBe(true);
    expect(bounded.releaseDetail).toHaveBeenCalled();
    view.unmount();
    expect(vi.mocked(bounded.resolve).mock.calls.every(([, signal]) => signal?.aborted)).toBe(true);
  } else view.unmount();
});
