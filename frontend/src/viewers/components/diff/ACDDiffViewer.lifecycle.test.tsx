import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ACDDiffViewer from './ACDDiffViewer';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest, buildCommitDiffRequest } from '../../registry/diff-request-adapters';
import { capture, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn(), generate: vi.fn(),
  repo: { previewNotification: null as null | { operationId: string; repoPath: string; filePath: string; published: boolean; status: string; message: string },
    operationInProgress: false, ldsdkEnabled: false } }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ CaptureACDComparison: bridge.capture,
  CaptureFileComparison: bridge.other, DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: bridge.other, ReadTextFile: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'watching', revision: '1', identity: 'fixture-id', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'watching', revision: '1', identity: 'fixture-id', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ ...bridge.repo, generatePreview: bridge.generate }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));

const request = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: `Projects/Plant.preview/${stPath}`,
  absoluteFilePath: `/repo/Projects/Plant.preview/${stPath}`, fileStatus: 'modified' });
const pair = (identity: string, previous: number, current: number, paths = [stPath, tagPath]) =>
  ({ ...capture(revision(previous), revision(current), paths), identity,
    watchBaseline: { leaseId: 'fixture-watch', revision: '1', identity: 'fixture-id' } });
function deferred() {
  let resolve!: (value: ReturnType<typeof pair>) => void, reject!: (error: Error) => void;
  const cancel = vi.fn();
  const promise = Object.assign(new Promise<ReturnType<typeof pair>>((done, fail) => { resolve = done; reject = fail; }), { cancel });
  return { promise, resolve, reject, cancel };
}
beforeEach(() => {
  vi.clearAllMocks(); bridge.repo.previewNotification = null; bridge.repo.operationInProgress = false; bridge.repo.ldsdkEnabled = false;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  bridge.capture.mockImplementation(() => Object.assign(Promise.resolve(pair('review-A', 1, 2)), { cancel: vi.fn() }));
});

describe('captured ACD review lifetime', () => {
  it('retains the loaded sources and changed files until a complete Refresh succeeds', async () => {
    const next = deferred();
    render(<ACDDiffViewer {...request} />);
    const previousTable = await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(previousTable).toHaveTextContent('Value := 2;');
    bridge.capture.mockReturnValueOnce(next.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    expect(previousTable).toBeVisible();
    expect(screen.getByRole('button', { name: `Select file Projects/Plant.preview/${stPath}` })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByText('Value := 2;')).toBeVisible();
    await act(async () => next.resolve(pair('review-B', 3, 4, [tagPath])));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent('Value="4"'));
    expect(screen.getByRole('region', { name: 'Previous version original source' })).toHaveTextContent('Value="3"');
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(screen.queryByRole('button', { name: `Select file Projects/Plant.preview/${stPath}` })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: `Select file Projects/Plant.preview/${tagPath}` })).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledTimes(2); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('keeps a failed Refresh review usable and outdated until an explicit retry', async () => {
    render(<ACDDiffViewer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    bridge.capture.mockRejectedValueOnce(new Error('private capture diagnostic'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    expect(await screen.findByText(/could not refresh/i)).toBeVisible();
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    expect(screen.getByText(/outdated/i)).toBeVisible();
    expect(screen.queryByText(/private capture diagnostic/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByText('Value := 2;')).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledTimes(2);
  });

  it('rejects a canceled Refresh completion after a newer Refresh has succeeded', async () => {
    const obsolete = deferred();
    render(<ACDDiffViewer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    bridge.capture.mockReturnValueOnce(obsolete.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(bridge.capture).toHaveBeenCalledTimes(2));
    bridge.capture.mockResolvedValueOnce(pair('review-C', 5, 6));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 6;'));
    expect(obsolete.cancel).toHaveBeenCalledOnce();
    await act(async () => obsolete.resolve(pair('obsolete', 7, 8)));
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 6;');
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).not.toHaveTextContent('Value := 8;');
  });

  it('reuses current-source generation and marks publication outdated even after project refresh fails', async () => {
    let finish!: (success: boolean) => void;
    bridge.generate.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
    bridge.repo.ldsdkEnabled = true;
    const initial = pair('missing-working-preview', 1, 2);
    initial.newRevision = { ...initial.newRevision, status: 'missing', sourceKind: ComparisonSourceKind.ComparisonSourceFile };
    bridge.capture.mockResolvedValueOnce(initial);
    const view = render(<ACDDiffViewer {...request} />);
    const generate = await screen.findByRole('button', { name: 'Generate preview' });
    expect(screen.queryByText(/This review is outdated/)).not.toBeInTheDocument();
    fireEvent.click(generate); fireEvent.click(generate);
    expect(bridge.generate).toHaveBeenCalledExactlyOnceWith('/repo/Projects/Plant.ACD');
    await act(async () => finish(false));
    await waitFor(() => expect(generate).toBeEnabled());
    bridge.repo.previewNotification = { operationId: 'published', repoPath: '/repo', filePath: '/repo/Projects/Plant.ACD',
      published: true, status: 'error', message: 'The preview was generated, but the project could not refresh.' };
    view.rerender(<ACDDiffViewer {...request} isActive />);
    expect(await screen.findByText(/This review is outdated/)).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.generate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(bridge.capture).toHaveBeenCalledTimes(2));
    expect(bridge.generate).toHaveBeenCalledOnce();
  });

  it('offers current ACD recovery when the selected physical preview file is deleted', async () => {
    bridge.repo.ldsdkEnabled = true;
    const initial = pair('deleted-working-preview', 1, 2, [stPath]);
    initial.newRevision = { ...initial.newRevision, status: 'missing', files: [] };
    initial.files[0].status = 'deleted';
    initial.fileDiffs[0].file.status = 'deleted';
    initial.fileDiffs[0].fileDiff.status = 'deleted';
    initial.fileDiffs[0].newRevision = { ...initial.fileDiffs[0].newRevision, state: 'absent',
      sourceKind: ComparisonSourceKind.ComparisonSourceAbsent, content: '' };
    initial.fileDiffs[0].newContentBase64 = '';
    bridge.capture.mockResolvedValueOnce(initial);
    const deleted = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: `Projects/Plant.preview/${stPath}`,
      absoluteFilePath: `/repo/Projects/Plant.preview/${stPath}`, fileStatus: 'deleted' });
    render(<ACDDiffViewer {...deleted} />);
    const generate = await screen.findByRole('button', { name: 'Generate preview' });
    fireEvent.click(generate);
    expect(bridge.generate).toHaveBeenCalledExactlyOnceWith('/repo/Projects/Plant.ACD');
    expect(bridge.capture).toHaveBeenCalledOnce();
  });

  it.each([ComparisonSourceKind.ComparisonSourceLFSPointer, ComparisonSourceKind.ComparisonSourceUnavailable,
    ComparisonSourceKind.ComparisonSourceAbsent])('does not offer generation for typed %s source evidence', async sourceKind => {
    bridge.repo.ldsdkEnabled = true;
    const initial = pair('missing-source', 1, 2);
    initial.newRevision = { ...initial.newRevision, status: 'missing', sourceKind };
    bridge.capture.mockResolvedValueOnce(initial);
    render(<ACDDiffViewer {...request} />);
    await screen.findByRole('region', { name: 'PLC file comparison' });
    expect(screen.queryByRole('button', { name: 'Generate preview' })).not.toBeInTheDocument();
    expect(bridge.generate).not.toHaveBeenCalled();
  });

  it('never generates a historical comparison source', async () => {
    bridge.repo.ldsdkEnabled = true;
    const initial = pair('historical', 1, 2);
    initial.newRevision = { ...initial.newRevision, status: 'missing', sourceKind: ComparisonSourceKind.ComparisonSourceFile };
    bridge.capture.mockResolvedValueOnce(initial);
    render(<ACDDiffViewer {...buildCommitDiffRequest({ repoPath: '/repo', filePath: 'Projects/Plant.ACD', commitHash: 'historical-tip', fileStatus: 'modified' })} />);
    await screen.findByRole('region', { name: 'PLC file comparison' });
    expect(screen.queryByRole('button', { name: 'Generate preview' })).not.toBeInTheDocument();
    expect(bridge.generate).not.toHaveBeenCalled();
  });
});
