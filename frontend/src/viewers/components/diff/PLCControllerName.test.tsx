import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DiffRenderer } from '../shared/DiffRenderer';
import { resolveDiffViewer } from '../../registry/diff-registry';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { capturedControllerPair, controllerSource, expectExactControllerRaw, selectCurrentController } from './controller-comparison-fixtures.test-support';

const bridge = vi.hoisted(() => ({ acd: vi.fn(), l5x: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureACDComparison: bridge.acd, CaptureFileComparison: bridge.l5x,
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  ReadFileAtRevisionLarge: bridge.other, DiffWorkingRaw: bridge.other,
  DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: bridge.other, ReadTextFile: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ generatePreview: vi.fn(), previewNotification: null, operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(cleanup);

function open(format: 'ACD' | 'L5X', previous: string, current: string, unavailablePrevious = false) {
  const fixture = capturedControllerPair(format, previous, current, unavailablePrevious);
  (format === 'ACD' ? bridge.acd : bridge.l5x).mockResolvedValueOnce(fixture.pair);
  const request = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: fixture.filePath,
    absoluteFilePath: `/repo/${fixture.filePath}`, fileStatus: 'modified' });
  expect(resolveDiffViewer(request)?.id).toBe(format === 'ACD' ? 'acd' : 'l5x');
  return render(<DiffRenderer {...request} />);
}

for (const format of ['ACD', 'L5X'] as const) {
  it(`compares a controller rename once through the ${format} viewer with exact previous and current names`, async () => {
    const previous = controllerSource('Packaging_Line_A'), current = controllerSource('Packaging_Line_B');
    open(format, previous, current);
    await selectCurrentController('Packaging_Line_B');
    const table = await screen.findByRole('table', { name: format === 'ACD' ? 'Property comparison' : 'Exported property changes' });
    const rows = within(table).getAllByRole('row');
    const changed = rows.filter(row => format === 'ACD' ? row.getAttribute('data-change') === 'modified'
      : ['added', 'removed', 'modified'].some(kind => within(row).queryByRole('cell', { name: kind })));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toHaveTextContent('Packaging_Line_A');
    expect(changed[0]).toHaveTextContent('Packaging_Line_B');
    if (format === 'ACD') expect(rows).toHaveLength(2);
    else {
      expect(within(changed[0]).getByRole('cell', { name: 'Name' })).toBeVisible();
      expect(within(changed[0]).getByRole('cell', { name: 'modified' })).toBeVisible();
      expect(within(table).getByRole('row', { name: 'ProcessorType unchanged 1756-L73 1756-L73' })).toBeVisible();
    }
    expect(screen.getAllByRole('table', { name: format === 'ACD' ? 'Property comparison' : 'Exported property changes' })).toHaveLength(1);
    await expectExactControllerRaw(format, previous, current);
    expect(format === 'ACD' ? bridge.acd : bridge.l5x).toHaveBeenCalledOnce();
    expect(bridge.other).not.toHaveBeenCalled();
  }, 15_000);

  it(`keeps an unavailable previous controller unavailable through the ${format} viewer`, async () => {
    open(format, controllerSource('Packaging_Line_A'), controllerSource('Packaging_Line_B'), true);
    await screen.findByText(format === 'ACD' ? /Previous version:.*No generated preview/ : /Previous version:.*This revision could not be read/);
    expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Exported property changes' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    if (format === 'ACD') expect(await screen.findByRole('group', { name: 'Previous original' })).toHaveTextContent(/unavailable/i);
    else expect(await screen.findByRole('region', { name: 'Previous version original source' })).toHaveTextContent(/unavailable/i);
    expect(format === 'ACD' ? bridge.acd : bridge.l5x).toHaveBeenCalledOnce();
    expect(bridge.other).not.toHaveBeenCalled();
  });
}
