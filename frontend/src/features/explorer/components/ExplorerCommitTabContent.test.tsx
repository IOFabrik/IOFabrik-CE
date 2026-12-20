import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DiffRenderRequest } from '../../../viewers/registry/diff-registry';

const { ShowCommit, DiffCommitFileRaw, startRestore } = vi.hoisted(() => ({
  ShowCommit: vi.fn(),
  startRestore: vi.fn(),
  DiffCommitFileRaw: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ ShowCommit, DiffCommitFileRaw }));
vi.mock('../../integration', () => ({ useIntegrationSession: () => ({ startRestore, isSaveBlocked: false }) }));
vi.mock('../../../context', () => ({
  useRepo: () => ({
    repoPath: '/project', graphCommits: [], branches: null, repoStatus: null, repoInfo: null,
    restoreFileAtCommit: vi.fn(), operationInProgress: false,
  }),
}));
vi.mock('../../../viewers/components/shared/DiffRenderer', () => ({
  DiffRenderer: ({ filePath, fileDiff, textDiffSource }: DiffRenderRequest) => (
    <output data-testid="diff" data-raw={JSON.stringify(fileDiff)} data-source={JSON.stringify(textDiffSource)}>{filePath}</output>
  ),
}));

import ExplorerCommitTabContent from './ExplorerCommitTabContent';

beforeEach(() => {
  vi.clearAllMocks();
  DiffCommitFileRaw.mockImplementation(() => new Promise(() => {}));
});

function showFile(path: string): void {
  ShowCommit.mockResolvedValue({
    hash: 'saved', message: 'Saved project', author: 'Test', date: '2026-11-27T12:00:00Z',
    parentHashes: ['previous'], files: [{ path, status: 'modified', additions: 1, deletions: 1 }],
  });
  render(<ExplorerCommitTabContent commitHash="saved" />);
}

it.each(['Controller.ACD', 'Controller.preview/RSLogix5000Content/Tags/Heartbeat.xml'])(
  'opens the captured history viewer for %s without awaiting a preliminary Raw query', async path => {
    showFile(path);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    const diff = await screen.findByTestId('diff');
    expect(diff).toHaveTextContent(path);
    expect(diff).toHaveAttribute('data-raw', 'null');
    expect(diff).toHaveAttribute('data-source', JSON.stringify({ kind: 'commit', commit: 'saved' }));
    expect(DiffCommitFileRaw).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
  },
);

it.each(['README.txt', 'Standalone.L5X', 'Controller.preview/manifest.json'])(
  'keeps preliminary Raw loading for %s', async path => {
    let finish!: (value: { rawDiff: string }) => void;
    DiffCommitFileRaw.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    showFile(path);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    expect(DiffCommitFileRaw).toHaveBeenCalledExactlyOnceWith('/project', 'saved', path);
    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.queryByTestId('diff')).not.toBeInTheDocument();
    await act(async () => { finish({ rawDiff: 'ordinary patch' }); });
    await waitFor(() => expect(screen.getByTestId('diff')).toHaveAttribute('data-raw', JSON.stringify({ rawDiff: 'ordinary patch' })));
  },
);

it('sends the selected save to the isolated restore review', async () => {
  startRestore.mockResolvedValue(true);
  showFile('logic.txt');
  fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
  expect(startRestore).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Review restore' }));
  await waitFor(() => expect(startRestore).toHaveBeenCalledExactlyOnceWith('saved'));
});
