import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const diffViewerSpy = vi.fn<(props: unknown) => JSX.Element>((_props) => <div data-testid="diff-viewer" />);

vi.mock('../../../features/explorer/components/DiffViewer', () => ({
  default: (props: unknown) => diffViewerSpy(props),
}));

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  DiffCommitFileRaw: vi.fn(),
  DiffMergeReviewFileRaw: vi.fn(),
  DiffWorkingRaw: vi.fn(),
}));

import {
  DiffCommitFileRaw,
  DiffMergeReviewFileRaw,
  DiffWorkingRaw,
} from '../../../../bindings/iofabrik/services/gitservice';
import TextDiffViewer from './TextDiffViewer';
import { buildChangeRequestDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';

describe('TextDiffViewer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('qualifies exact Change Request revisions at the raw text boundary', async () => {
    const repoPath = '/repo';
    const filePath = 'Docs/review.txt';
    const baseRef = '1'.repeat(40);
    const headRef = '2'.repeat(40);
    vi.mocked(DiffMergeReviewFileRaw).mockResolvedValue({
      path: filePath, status: 'modified', binary: false, rawDiff: '@@ -1 +1 @@', hasError: false,
    });

    render(<DiffRenderer {...buildChangeRequestDiffRequest({ repoPath, filePath, baseRef, headRef })} />);

    await waitFor(() => expect(DiffMergeReviewFileRaw).toHaveBeenCalledWith(
      repoPath, `${baseRef}^{commit}`, `${headRef}^{commit}`, filePath,
    ));
  });

  it('loads working tree diffs from HEAD vs working snapshots', async () => {
    vi.mocked(DiffWorkingRaw).mockResolvedValue({
      path: 'Docs/notes.txt',
      status: 'modified',
      binary: false,
      rawDiff: '@@ -1 +1 @@',
      hasError: false,
      error: '',
    });

    render(
      <TextDiffViewer
        repoPath="/repo"
        filePath="Docs/notes.txt"
        oldSide={{ kind: 'ref', ref: 'HEAD', path: 'Docs/notes.txt' }}
        newSide={{ kind: 'working', absolutePath: '/repo/Docs/notes.txt', path: 'Docs/notes.txt' }}
        fileStatus="modified"
      />,
    );

    await waitFor(() => {
      expect(DiffWorkingRaw).toHaveBeenCalledWith('/repo', 'Docs/notes.txt');
    });
    expect(DiffCommitFileRaw).not.toHaveBeenCalled();
    expect(DiffMergeReviewFileRaw).not.toHaveBeenCalled();
  });

  it('retries a failed text diff for the same snapshots', async () => {
    const result = { path: 'Docs/retry.txt', status: 'modified', binary: false, rawDiff: '', hasError: true, error: 'Could not load comparison.' };
    vi.mocked(DiffWorkingRaw).mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, hasError: false, error: '', rawDiff: '@@ -1 +1 @@' });
    render(<TextDiffViewer repoPath="/repo" filePath={result.path} cacheContents={false} textDiffSource={{ kind: 'working' }} />);

    expect(await screen.findByText(result.error)).toBeInTheDocument();
    expect(screen.queryByTestId('diff-viewer')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry comparison' }));

    expect(await screen.findByTestId('diff-viewer')).toBeInTheDocument();
    expect(vi.mocked(DiffWorkingRaw).mock.calls).toEqual([['/repo', result.path], ['/repo', result.path]]);
  });

  it('asks the capture owner to retry a preloaded failure', () => {
    const captured = { path: 'Docs/captured-error.txt', status: 'modified', binary: false,
      rawDiff: '', hasError: true, error: 'Could not load comparison.' };
    const onRetry = vi.fn();
    render(<TextDiffViewer repoPath="/repo" filePath={captured.path} fileDiff={captured}
      textDiffSource={{ kind: 'working' }} onRetry={onRetry} />);

    fireEvent.click(screen.getByRole('button', { name: 'Retry comparison' }));

    expect(onRetry).toHaveBeenCalledOnce();
    expect(DiffWorkingRaw).not.toHaveBeenCalled();
  });

  it('does not offer retry for preloaded evidence without an owner', () => {
    const captured = { path: 'Docs/captured-error.txt', status: 'modified', binary: false,
      rawDiff: '', hasError: true, error: 'Could not load comparison.' };
    render(<TextDiffViewer repoPath="/repo" filePath={captured.path} fileDiff={captured} textDiffSource={{ kind: 'working' }} />);

    expect(screen.getByText(captured.error)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry comparison' })).not.toBeInTheDocument();
    expect(DiffWorkingRaw).not.toHaveBeenCalled();
  });

  it('loads commit history diffs from parent and commit refs', async () => {
    vi.mocked(DiffCommitFileRaw).mockResolvedValue({
      path: 'Docs/notes.txt',
      status: 'modified',
      binary: false,
      rawDiff: '@@ -1 +1 @@',
      hasError: false,
      error: '',
    });

    render(
      <TextDiffViewer
        repoPath="/repo"
        filePath="Docs/notes.txt"
        oldSide={{ kind: 'ref', ref: 'abc123^', path: 'Docs/notes.txt' }}
        newSide={{ kind: 'ref', ref: 'abc123', path: 'Docs/notes.txt' }}
        fileStatus="modified"
      />,
    );

    await waitFor(() => {
      expect(DiffCommitFileRaw).toHaveBeenCalledWith('/repo', 'abc123', 'Docs/notes.txt');
    });
    expect(DiffWorkingRaw).not.toHaveBeenCalled();
    expect(DiffMergeReviewFileRaw).not.toHaveBeenCalled();
  });

  it('loads explicit-parent history diffs through the commit diff endpoint', async () => {
    vi.mocked(DiffCommitFileRaw).mockResolvedValue({
      path: 'Docs/notes.txt',
      status: 'modified',
      binary: false,
      rawDiff: '@@ -1 +1 @@',
      hasError: false,
      error: '',
    });

    render(
      <TextDiffViewer
        textDiffSource={{ kind: 'commit', commit: 'abc123' }}
        repoPath="/repo"
        filePath="Docs/notes.txt"
        oldSide={{ kind: 'ref', ref: 'deadbeef', path: 'Docs/notes.txt' }}
        newSide={{ kind: 'ref', ref: 'abc123', path: 'Docs/notes.txt' }}
        fileStatus="modified"
      />,
    );

    await waitFor(() => {
      expect(DiffCommitFileRaw).toHaveBeenCalledWith('/repo', 'abc123', 'Docs/notes.txt');
    });
    expect(DiffWorkingRaw).not.toHaveBeenCalled();
    expect(DiffMergeReviewFileRaw).not.toHaveBeenCalled();
  });

  it('uses preloaded merge-review diffs without fetching', async () => {
    render(
      <TextDiffViewer
        repoPath="/repo"
        filePath="Docs/notes.txt"
        oldSide={{ kind: 'ref', ref: 'origin/main', path: 'Docs/notes.txt' }}
        newSide={{ kind: 'ref', ref: 'feature/docs', path: 'Docs/notes.txt' }}
        fileStatus="modified"
        fileDiff={{
          path: 'Docs/notes.txt',
          status: 'modified',
          binary: false,
          rawDiff: '@@ -1 +1 @@',
          hasError: false,
          error: '',
        } as any}
      />,
    );

    await waitFor(() => {
      expect(diffViewerSpy).toHaveBeenCalled();
    });
    expect(DiffWorkingRaw).not.toHaveBeenCalled();
    expect(DiffCommitFileRaw).not.toHaveBeenCalled();
    expect(DiffMergeReviewFileRaw).not.toHaveBeenCalled();
  });

  it('does not mistake two arbitrary revision hashes for a commit and its parent', async () => {
    vi.mocked(DiffMergeReviewFileRaw).mockResolvedValue({
      path: 'Revisions/Main.L5X', status: 'modified', binary: false,
      rawDiff: '@@ -1 +1 @@', hasError: false,
    });
    render(<TextDiffViewer repoPath="/repo" filePath="Revisions/Main.L5X"
      oldSide={{ kind: 'ref', ref: '1111111', path: 'Revisions/Main.L5X' }}
      newSide={{ kind: 'ref', ref: '2222222', path: 'Revisions/Main.L5X' }}
    />);
    await waitFor(() => expect(DiffMergeReviewFileRaw).toHaveBeenCalledWith('/repo', '1111111', '2222222', 'Revisions/Main.L5X'));
    expect(DiffCommitFileRaw).not.toHaveBeenCalled();
  });
  it('keeps a supplied captured patch authoritative across reload tokens', async () => {
    const captured = { path: 'Docs/captured.txt', status: 'modified', binary: false,
      rawDiff: 'captured A versus C', hasError: false, error: '' };
    const props = { repoPath: '/repo', filePath: captured.path,
      textDiffSource: { kind: 'working' as const }, fileDiff: captured };
    const view = render(<TextDiffViewer {...props} reloadToken={1} />);
    await waitFor(() => expect(diffViewerSpy).toHaveBeenLastCalledWith(expect.objectContaining({ fileDiff: expect.objectContaining({ rawDiff: captured.rawDiff }) })));
    view.rerender(<TextDiffViewer {...props} reloadToken={2} />);
    expect(DiffWorkingRaw).not.toHaveBeenCalled();
    expect(DiffCommitFileRaw).not.toHaveBeenCalled();
    expect(DiffMergeReviewFileRaw).not.toHaveBeenCalled();
  });

});
