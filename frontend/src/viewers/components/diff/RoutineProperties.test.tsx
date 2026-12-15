import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
import { routineXml, sourceXml } from './l5x-layout-diff/routine-fixtures.test-support';

const bridge = vi.hoisted(() => ({ acd: vi.fn(), file: vi.fn(), other: vi.fn(), projection: vi.fn() }));
const properties = vi.hoisted(() => ({ mounts: vi.fn(), resolves: vi.fn(), releases: vi.fn(), direct: false, developerModeEnabled: false }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    bridge.projection(...args);
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  CaptureACDComparison: bridge.acd, CaptureFileComparison: bridge.file,
  ReadFileAtRevisionLarge: bridge.other, DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  OpenFile: vi.fn(), ReadTextFile: bridge.other, ReadWorkingCopyACDPreview: bridge.other,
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
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: properties.developerModeEnabled, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));

vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return { ...actual, prepareBoundedPreviewComparison: async (...args: Parameters<typeof actual.prepareBoundedPreviewComparison>) => {
    const comparison = await actual.prepareBoundedPreviewComparison(...args);
    return { ...comparison,
      resolve: (...selected: Parameters<typeof comparison.resolve>) => { properties.resolves(); return comparison.resolve(...selected); },
      releaseDetail: () => { properties.releases(); comparison.releaseDetail(); },
    };
  } };
});

vi.mock('./l5x-layout-diff/SourceAttributeComparison', async importOriginal => {
  const actual = await importOriginal<typeof import('./l5x-layout-diff/SourceAttributeComparison')>();
  return { ...actual,
    SourceAttributeComparison: (props: ComponentProps<typeof actual.SourceAttributeComparison>) => {
      properties.mounts(); return <actual.SourceAttributeComparison {...props} />;
    },
    ResolvedSourceAttributeComparison: (props: ComponentProps<typeof actual.ResolvedSourceAttributeComparison>) => {
      properties.mounts(); return <actual.ResolvedSourceAttributeComparison {...props} />;
    },
  };
});
vi.mock('./l5x-layout-diff/comparison-organizer', async importOriginal => {
  const actual = await importOriginal<typeof import('./l5x-layout-diff/comparison-organizer')>();
  return { ...actual, buildComparisonOrganizer: (input: Parameters<typeof actual.buildComparisonOrganizer>[0]) => {
    if (!properties.direct) return actual.buildComparisonOrganizer(input);
    // Exercise the retained direct entity path with the real adapter's selected changes.
    return { navigationTree: [], tabs: input.changes.map(change => change.tab),
      entitiesByTabId: Object.fromEntries(input.changes.map(change => [change.tab.id, change])),
      initialTabId: input.changes[0]?.tab.id ?? null, selectionIdsFor: () => [] };
  } };
});

beforeEach(() => {
  vi.clearAllMocks(); properties.direct = false;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

describe('lazy changed routine Properties through the normal viewer', () => {
  it.each(['ACD', 'L5X organizer', 'L5X direct entity'] as const)('mounts %s Properties only while open and retains the body', async route => {
    properties.direct = route === 'L5X direct entity';
    properties.developerModeEnabled = route === 'ACD';
    const descriptor = (side: string) => `<Routine Name="Logic" Type="ST" FutureRoutine="${side}"><Description>${side} supplied description</Description><STContent/></Routine>`;
    const routinePath = `${contentRoot}/Programs/P/Routines/Logic.xml`;
    const acd = capture(revision(1, undefined, { [routinePath]: descriptor('Previous') }),
      revision(2, undefined, { [routinePath]: descriptor('Current') }), [stPath, routinePath]);
    bridge.acd.mockResolvedValue(acd);
    const xml = (side: 'Previous' | 'Current') => sourceXml('program', routineXml('ST', side === 'Previous' ? 'old' : 'new')
      .replace('<Routine ', `<Routine FutureRoutine="${side}" `)
      .replace('<STContent>', `<Description>${side} supplied description</Description><STContent>`));
    const path = route === 'ACD' ? acd.files[0].path : 'Routine.L5X';
    bridge.file.mockResolvedValue({ identity: route,
      oldRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: xml('Previous'), path, revision: 'old', error: '' },
      newRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: xml('Current'), path, revision: 'new', error: '' },
      files: [], fileDiff: { path, status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '',
    });
    render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: path,
      absoluteFilePath: `/repo/${path}`, fileStatus: 'modified' })} />);
    const body = await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 10000 });
    expect(body).toHaveTextContent(route === 'ACD' ? 'Value := 1;' : 'Output := 1;');
    expect(body).toHaveTextContent(route === 'ACD' ? 'Value := 2;' : 'Output := 2;');
    const summary = screen.getByText('Properties', { selector: 'summary' });
    const disclosure = summary.closest('details')!;
    expect(disclosure).not.toHaveAttribute('open');
    expect(screen.queryByRole('region', { name: 'Exported property comparison' })).not.toBeInTheDocument();
    expect(screen.queryByText('Previous supplied description')).not.toBeInTheDocument();
    expect(screen.queryByText('Current supplied description')).not.toBeInTheDocument();
    expect(properties.mounts).not.toHaveBeenCalled();
    const projections = bridge.projection.mock.calls.length;
    const resolves = properties.resolves.mock.calls.length, releases = properties.releases.mock.calls.length;
    fireEvent.click(summary);
    const inspector = await screen.findByRole('region', { name: 'Exported property comparison' });
    expect(within(inspector).getByRole('region', { name: 'Previous description' })).toHaveTextContent('Previous supplied description');
    expect(within(inspector).getByRole('region', { name: 'Current description' })).toHaveTextContent('Current supplied description');
    expect(screen.getAllByText('Previous supplied description')).toHaveLength(1);
    expect(screen.getAllByText('Current supplied description')).toHaveLength(1);
    expect(within(inspector).getByRole('row', { name: 'FutureRoutine modified Previous Current' })).toBeVisible();
    expect(properties.mounts).toHaveBeenCalledOnce();
    expect(disclosure.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(summary);
    await waitFor(() => expect(inspector).not.toBeInTheDocument());
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toBe(body);
    fireEvent.click(summary);
    await screen.findByRole('region', { name: 'Exported property comparison' });
    expect(properties.mounts).toHaveBeenCalledTimes(2);
    expect(bridge.projection).toHaveBeenCalledTimes(projections);
    expect(properties.resolves).toHaveBeenCalledTimes(resolves);
    expect(properties.releases).toHaveBeenCalledTimes(releases);
    if (route === 'ACD') { expect(bridge.acd).toHaveBeenCalledOnce(); expect(bridge.file).not.toHaveBeenCalled(); }
    else expect(bridge.file).toHaveBeenCalledOnce();
    expect(bridge.other).not.toHaveBeenCalled();
  });
});
