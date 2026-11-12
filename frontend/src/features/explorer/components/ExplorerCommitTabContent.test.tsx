import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommitDetail, FileDiff } from '../../../context';

const mocks = vi.hoisted(() => ({ show: vi.fn(), raw: vi.fn(), windows: true, repoPath: 'C:/Project' }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ ShowCommit: (...args: unknown[]) => mocks.show(...args), DiffCommitFileRaw: (...args: unknown[]) => mocks.raw(...args) }));
vi.mock('../../../context', () => ({ useRepo: () => ({ repoPath: mocks.repoPath, graphCommits: [], branches: [], operationInProgress: false }) }));
vi.mock('../../../shared/runtime/window', () => ({ isWindowsDesktop: () => mocks.windows }));
vi.mock('../../history/components/CommitOverviewPanel', () => ({ default: ({ commit, onSelectFile, currentDiff, selectedFilePath }: {
  commit: CommitDetail; onSelectFile: (path: string) => Promise<void>; currentDiff?: FileDiff; selectedFilePath?: string;
}) => <div><p>{commit.hash}</p>{commit.files.map(file => <button key={file.path} onClick={() => void onSelectFile(file.path)}>{file.path}</button>)}
  <output data-testid="selected">{selectedFilePath}</output><output data-testid="raw">{currentDiff?.rawDiff}</output></div> }));
import ExplorerCommitTabContent from './ExplorerCommitTabContent';

const commit = (hash: string) => ({ hash, parentHashes: ['parent-oid'], files: ['Plant.ACD', 'Plant.preview/manifest.json', 'Plant.preview/Embedded.ACD', 'Plant.bak.ACD', 'notes.txt']
  .map(path => ({ path, status: 'modified' })) });

describe('History ACD entry', () => {
  beforeEach(() => {
    vi.resetAllMocks(); mocks.windows = true; mocks.repoPath = 'C:/Project';
    mocks.show.mockImplementation(async (_project: string, hash: string) => commit(hash));
    mocks.raw.mockResolvedValue({ rawDiff: 'ordinary captured text diff' });
  });
  afterEach(cleanup);

  it('opens eligible ACD previews without invoking the ordinary Git raw diff preloader', async () => {
    render(<ExplorerCommitTabContent commitHash="selected-oid" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plant.ACD' }));
    await waitFor(() => expect(screen.getByTestId('selected')).toHaveTextContent('Plant.ACD'));
    expect(mocks.raw).not.toHaveBeenCalled();
  });

  it.each(['Plant.preview/manifest.json', 'Plant.preview/Embedded.ACD', 'Plant.bak.ACD', 'notes.txt'])('retains ordinary raw diffs for %s', async path => {
    render(<ExplorerCommitTabContent commitHash="selected-oid" />);
    fireEvent.click(await screen.findByRole('button', { name: path }));
    await waitFor(() => expect(mocks.raw).toHaveBeenCalledWith('C:/Project', 'selected-oid', path));
  });

  it('retains the ordinary ACD fallback on other platforms', async () => {
    mocks.windows = false;
    render(<ExplorerCommitTabContent commitHash="selected-oid" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plant.ACD' }));
    await waitFor(() => expect(mocks.raw).toHaveBeenCalledWith('C:/Project', 'selected-oid', 'Plant.ACD'));
  });

  it('discards an ordinary diff arriving after the selected snapshot changes', async () => {
    let resolve!: (diff: { rawDiff: string }) => void;
    mocks.raw.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const view = render(<ExplorerCommitTabContent commitHash="old-oid" />);
    fireEvent.click(await screen.findByRole('button', { name: 'notes.txt' }));
    view.rerender(<ExplorerCommitTabContent commitHash="new-oid" />);
    await screen.findByText('new-oid');
    await act(async () => resolve({ rawDiff: 'stale old diff' }));
    expect(screen.getByTestId('raw')).toBeEmptyDOMElement();
  });
});
