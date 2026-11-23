import { cleanup, render, screen, within } from '@testing-library/react';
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
  it(`shows one processor field without mirrored vendor metadata through the ${format} viewer`, async () => {
    const previous = controllerSource('C', '1756-L73'), current = controllerSource('C', '1756-L85E');
    open(format, previous, current);
    await selectCurrentController('C');
    const table = await screen.findByRole('table', { name: format === 'ACD' ? 'Property comparison' : 'Exported property changes' });
    const rows = within(table).getAllByRole('row');
    const changedRows = format === 'ACD' ? rows.slice(1)
      : rows.filter(row => within(row).queryByRole('cell', { name: 'modified' }));
    expect(changedRows).toHaveLength(1);
    expect(changedRows[0]).toHaveTextContent(format === 'ACD' ? 'processorType' : 'ProcessorType');
    expect(changedRows[0]).toHaveTextContent('1756-L73');
    expect(changedRows[0]).toHaveTextContent('1756-L85E');
    if (format === 'L5X') {
      const nameRow = within(table).getByRole('cell', { name: 'Name' }).closest('tr')!;
      expect(nameRow).toHaveTextContent('unchanged');
      expect(within(nameRow).getAllByRole('cell', { name: 'C' })).toHaveLength(2);
    }
    expect(table).not.toHaveTextContent('vendorMetadata');
    expect(screen.queryByText('vendorMetadata', { exact: true })).not.toBeInTheDocument();
    await expectExactControllerRaw(format, previous, current);
    expect(format === 'ACD' ? bridge.acd : bridge.l5x).toHaveBeenCalledOnce();
    expect(bridge.other).not.toHaveBeenCalled();
  }, 15_000);
}
