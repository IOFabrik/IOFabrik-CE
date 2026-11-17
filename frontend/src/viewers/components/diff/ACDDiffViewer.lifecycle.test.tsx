import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ACDDiffViewer from './ACDDiffViewer';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { capture, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ CaptureACDComparison: bridge.capture,
  CaptureFileComparison: bridge.other, DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: bridge.other, ReadTextFile: bridge.other }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));

const request = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: `Projects/Plant.preview/${stPath}`,
  absoluteFilePath: `/repo/Projects/Plant.preview/${stPath}`, fileStatus: 'modified' });
const pair = (identity: string, previous: number, current: number, paths = [stPath, tagPath]) =>
  ({ ...capture(revision(previous), revision(current), paths), identity });
function deferred() {
  let resolve!: (value: ReturnType<typeof pair>) => void, reject!: (error: Error) => void;
  const cancel = vi.fn();
  const promise = Object.assign(new Promise<ReturnType<typeof pair>>((done, fail) => { resolve = done; reject = fail; }), { cancel });
  return { promise, resolve, reject, cancel };
}
beforeEach(() => {
  vi.clearAllMocks();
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
    expect(screen.queryByRole('button', { name: `Select file Projects/Plant.preview/${stPath}` })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent('Value="4"');
    expect(screen.getByRole('region', { name: 'Previous version original source' })).toHaveTextContent('Value="3"');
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
    bridge.capture.mockResolvedValueOnce(pair('review-C', 5, 6));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 6;');
    expect(obsolete.cancel).toHaveBeenCalledOnce();
    await act(async () => obsolete.resolve(pair('obsolete', 7, 8)));
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 6;');
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).not.toHaveTextContent('Value := 8;');
  });
});
