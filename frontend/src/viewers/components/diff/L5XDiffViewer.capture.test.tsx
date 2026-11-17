import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type DocumentDiff } from 'ladder-visualizer';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildChangeRequestDiffRequest, buildCommitDiffRequest, buildMergeReviewDiffRequest, buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { CaptureFileComparison, DiffCommitFileRaw, DiffMergeReviewFileRaw, DiffWorkingRaw, ReadFileAtRevisionLarge } from '../../../../bindings/iofabrik/services/gitservice';
import { ReadTextFile } from '../../../../bindings/iofabrik/services/filesystemservice';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';

vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureFileComparison: vi.fn(), DiffCommitFileRaw: vi.fn(), DiffMergeReviewFileRaw: vi.fn(), DiffWorkingRaw: vi.fn(), ReadFileAtRevisionLarge: vi.fn(),
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ ReadTextFile: vi.fn(), OpenFile: vi.fn() }));
vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));
vi.mock('./l5x-layout-diff/L5XLayoutDiffViewer', () => ({
  default: ({ comparison }: { comparison: DocumentDiff }) =>
    <section aria-label="Captured Pretty inputs"><pre>{JSON.stringify([comparison.oldRevision, comparison.newRevision])}</pre></section>,
}));

const patch = 'diff --git a/Main.L5X b/Main.L5X\n--- a/Main.L5X\n+++ b/Main.L5X\n@@ -1 +1 @@\n-snapshot A\n+working C\n';
const capture = (old = 'snapshot A', current = 'working C') => ({
  identity: `${old}:${current}`,
  oldRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, path: 'Main.L5X', revision: '1111111', content: old, error: '' },
  newRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, path: 'Main.L5X', revision: 'working', content: current, error: '' },
  files: [{ path: 'Main.L5X', name: 'Main.L5X', status: 'modified' }],
  fileDiff: { path: 'Main.L5X', status: 'modified', binary: false, rawDiff: patch.replace('snapshot A', old).replace('working C', current), hasError: false, error: '' },
  hasError: false, error: '',
});
const workingRequest = () => buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'Main.L5X', absoluteFilePath: '/repo/Main.L5X', fileStatus: 'modified' });
const mockCapture = (value = capture()) => vi.mocked(CaptureFileComparison).mockResolvedValue(value as Awaited<ReturnType<typeof CaptureFileComparison>>);

beforeEach(() => { vi.clearAllMocks(); mockCapture(); });

describe('one captured L5X revision pair', () => {
  it.each(['working', 'history', 'merge', 'change request'])('shares captured Pretty, Raw and original bytes for %s without further reads', async context => {
    const base = { repoPath: '/repo', filePath: 'Main.L5X', oldPath: 'Previous.L5X', fileStatus: 'renamed' };
    const request = context === 'working' ? buildWorkingTreeDiffRequest({ ...base, absoluteFilePath: '/repo/Main.L5X' })
      : context === 'history' ? buildCommitDiffRequest({ ...base, commitHash: 'commit-tip', parentHash: 'commit-parent' })
      : context === 'merge' ? buildMergeReviewDiffRequest({ ...base, targetRef: 'target-tip', sourceRef: 'source-tip' })
      : buildChangeRequestDiffRequest({ ...base, baseRef: 'refs/iofabrik/base', headRef: 'refs/iofabrik/head' });
    render(<DiffRenderer {...request} />);
    const pretty = await screen.findByRole('region', { name: 'Captured Pretty inputs' });
    await waitFor(() => expect(pretty).toHaveTextContent('snapshot A'));
    expect(pretty).toHaveTextContent('working C');
    const expected = context === 'working' ? { kind: 'working', oldRef: '', newRef: '' }
      : context === 'history' ? { kind: 'commit', oldRef: 'commit-parent', newRef: 'commit-tip' }
      : context === 'merge' ? { kind: 'refs', oldRef: 'target-tip', newRef: 'source-tip' }
      : { kind: 'refs', oldRef: 'refs/iofabrik/base', newRef: 'refs/iofabrik/head' };
    expect(CaptureFileComparison).toHaveBeenCalledWith('/repo', { ...expected, path: 'Main.L5X', oldPath: 'Previous.L5X', status: 'renamed', watchLeaseId: 'fixture-watch' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Previous version original source' })).findByText('snapshot A')).toBeVisible();
    expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByText('working C')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Text diff' }));
    expect(await screen.findByText('snapshot A')).toBeVisible();
    expect(screen.getByText('working C')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(pretty).toBeVisible();
    expect(CaptureFileComparison).toHaveBeenCalledOnce();
    for (const read of [ReadFileAtRevisionLarge, ReadTextFile, DiffWorkingRaw, DiffCommitFileRaw, DiffMergeReviewFileRaw]) expect(read).not.toHaveBeenCalled();
  });

  it('captures fresh symbolic revisions when closed and reopened', async () => {
    const request = workingRequest();
    const view = render(<DiffRenderer {...request} />);
    await screen.findByText(/snapshot A/);
    view.unmount();
    mockCapture(capture('new HEAD', 'new working bytes'));
    render(<DiffRenderer {...request} />);
    await screen.findByText(/new HEAD/);
    expect(screen.queryByText(/snapshot A/)).not.toBeInTheDocument();
    expect(CaptureFileComparison).toHaveBeenCalledTimes(2);
  });

  it('ignores a late superseded capture instead of mixing revision bytes', async () => {
    let finish!: (value: Awaited<ReturnType<typeof CaptureFileComparison>>) => void;
    vi.mocked(CaptureFileComparison).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }) as ReturnType<typeof CaptureFileComparison>);
    const view = render(<DiffRenderer {...workingRequest()} />);
    await waitFor(() => expect(CaptureFileComparison).toHaveBeenCalledOnce());
    view.rerender(<DiffRenderer {...buildCommitDiffRequest({ repoPath: '/repo', filePath: 'Main.L5X', commitHash: 'newer' })} />);
    await screen.findByText(/working C/);
    await act(async () => finish(capture('obsolete', 'obsolete') as Awaited<ReturnType<typeof CaptureFileComparison>>));
    expect(screen.queryByText(/obsolete/)).not.toBeInTheDocument();
    expect(screen.getByText(/working C/)).toBeVisible();
  });

  it('preserves unavailable and proven absent states, including empty readable bytes', async () => {
    mockCapture({ ...capture('', ''), oldRevision: { ...capture().oldRevision, state: 'unavailable', content: '', error: 'not readable' }, newRevision: { ...capture().newRevision, state: 'absent', content: '' } });
    render(<DiffRenderer {...workingRequest()} />);
    const pretty = await screen.findByRole('region', { name: 'Captured Pretty inputs' });
    await waitFor(() => expect(pretty).toHaveTextContent('unavailable'));
    expect(pretty).toHaveTextContent('absent');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('region', { name: 'Previous version original source' })).toHaveTextContent('unavailable');
    expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent('File absent');
  });

  it('shows recovery after capture failure without using a stale preloaded patch', async () => {
    vi.mocked(CaptureFileComparison).mockRejectedValueOnce(new Error('fatal: private backend diagnostic'));
    render(<DiffRenderer {...workingRequest()} fileDiff={capture().fileDiff} />);
    expect(await screen.findByText(/Cannot load the comparison/)).toBeVisible();
    expect(screen.queryByText(/private backend diagnostic/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await screen.findByText(/working C/);
    expect(CaptureFileComparison).toHaveBeenCalledTimes(2);
    expect(DiffWorkingRaw).not.toHaveBeenCalled();
  });
  it('preserves oversized-side recovery in Pretty and Raw without reading another patch', async () => {
    const reason = 'This source is unavailable in the text view. Open it in the default app to inspect it.';
    mockCapture({ ...capture(), oldRevision: { ...capture().oldRevision, state: 'unavailable', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: '', error: 'independent backend detail' },
      fileDiff: { ...capture().fileDiff, hasError: true, rawDiff: '', error: 'The text comparison is unavailable because a version could not be read. Reload to try again.' } });
    render(<DiffRenderer {...workingRequest()} />);
    expect(await screen.findByText(`Previous version: ${reason}`)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByText(`Previous version: ${reason}`)).toBeVisible();
    expect(screen.getByRole('region', { name: 'Previous version original source' })).toHaveTextContent(reason);
    fireEvent.click(screen.getByRole('button', { name: 'Text diff' }));
    expect(screen.getAllByText(reason).some(element => !element.closest('[hidden]'))).toBe(true);
    expect(CaptureFileComparison).toHaveBeenCalledOnce();
    expect(DiffWorkingRaw).not.toHaveBeenCalled();
  });

  it.each(['added', 'copied', 'renamed', ''])('forwards the source Git record status %s without reclassifying the file', async status => {
    const oldPath = status === 'copied' || status === 'renamed' ? 'Previous.L5X' : undefined;
    const request = buildMergeReviewDiffRequest({ repoPath: '/repo', filePath: 'Main.L5X',
      oldPath, fileStatus: status || undefined, targetRef: 'before', sourceRef: 'after' });
    render(<DiffRenderer {...request} />);
    await waitFor(() => expect(CaptureFileComparison).toHaveBeenCalledWith('/repo', {
      kind: 'refs', path: 'Main.L5X', oldPath: oldPath ?? '', oldRef: 'before', newRef: 'after', status, watchLeaseId: 'fixture-watch',
    }));
  });

});
