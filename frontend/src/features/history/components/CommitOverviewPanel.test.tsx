import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { CommitDetail, GraphCommit } from '../../../context';
vi.mock('../../../viewers/components/shared/DiffRenderer', () => ({ DiffRenderer: () => null }));
import CommitOverviewPanel, { resolveCommitBranchName } from './CommitOverviewPanel';

it('keeps history previews available while disabling snapshot and file restoration', () => {
  const selectFile = vi.fn();
  const restore = vi.fn();
  const commit = {
    hash: 'a'.repeat(40), message: 'Saved project', author: 'Test', date: '2026-10-16T12:00:00Z',
    parentHashes: [], files: [{ path: 'README.txt', status: 'modified', additions: 1, deletions: 0 }],
  } as unknown as CommitDetail;
  const { rerender } = render(<CommitOverviewPanel repoPath="/project" commit={commit} operationInProgress onSelectFile={selectFile} onRestoreCommit={restore} onRestoreFile={restore} />);
  for (const button of screen.getAllByRole('button', { name: /Restore/ })) expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  expect(selectFile).toHaveBeenCalledWith('README.txt');
  expect(restore).not.toHaveBeenCalled();
  rerender(<CommitOverviewPanel repoPath="/project" commit={commit} operationInProgress={false} onSelectFile={selectFile} onRestoreCommit={restore} onRestoreFile={restore} />);
  for (const button of screen.getAllByRole('button', { name: /Restore/ })) expect(button).toBeEnabled();
});

 it('confirms a single-file restore and sends the selected snapshot and path', async () => {
  const restoreFile = vi.fn().mockResolvedValue(true);
  const restoreCommit = vi.fn();
  const commit = {
    hash: 'a'.repeat(40), message: 'Earlier work', date: '2026-10-16T12:00:00Z', parentHashes: [],
    files: [{ path: 'logic.txt', status: 'modified', additions: 1, deletions: 0 }],
  } as unknown as CommitDetail;
  render(<CommitOverviewPanel repoPath="/project" commit={commit} onSelectFile={vi.fn()} onRestoreCommit={restoreCommit} onRestoreFile={restoreFile} />);
  fireEvent.click(screen.getByRole('button', { name: 'Restore logic.txt' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('Review the changes before saving');
  expect(restoreFile).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(restoreFile).toHaveBeenCalledExactlyOnceWith(commit.hash, 'logic.txt'));
  expect(restoreCommit).not.toHaveBeenCalled();
 });

it.each([
  ['refs/heads/Release/2026', 'Release/2026'],
  ['refs/remotes/origin/work', 'origin/work'],
  ['refs/tags/v1.0', 'v1.0'],
])('keeps the commit branch label readable for %s', (ref, expected) => {
  const commit = { hash: 'tip' } as CommitDetail;
  const graph = { hash: 'tip', refs: [ref] } as GraphCommit;
  expect(resolveCommitBranchName({ commit, graphCommits: [graph], branches: null, repoStatus: null, repoInfo: null })).toBe(expected);
});
