import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { diffDocuments } from 'ladder-visualizer';
import L5XDiffViewer from './L5XDiffViewer';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { FileComparisonCapture } from '../../../../bindings/iofabrik/services/models';

const mocks = vi.hoisted(() => ({ capture: vi.fn(), acquire: vi.fn(), check: vi.fn(), release: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ CaptureFileComparison: mocks.capture,
  DiffWorkingRaw: mocks.other, DiffCommitFileRaw: mocks.other, DiffMergeReviewFileRaw: mocks.other }));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: mocks.other }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({ AcquireComparisonWatch: mocks.acquire,
  CheckComparisonWatch: mocks.check, ReleaseComparisonWatch: mocks.release }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));
vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return { ...actual, diffDocuments: vi.fn(actual.diffDocuments) };
});
const source = (value: number) => `<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs><Program Name="P"><Routines><Routine Name="Logic" Type="ST"><STContent><Line Number="9"><![CDATA[Value := ${value};]]></Line></STContent></Routine></Routines></Program></Programs></Controller></RSLogix5000Content>`;
const request = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'Main.L5X', absoluteFilePath: '/repo/Main.L5X', fileStatus: 'modified' });
const watch = (leaseId: string) => ({ leaseId, state: 'watching', revision: '1', identity: `identity-${leaseId}`, error: '', changed: false });
function pair(identity: string, previous: number, current: number, leaseId: string) {
  return FileComparisonCapture.createFrom({ identity,
    oldRevision: { state: 'present', sourceKind: 'file', content: source(previous), path: 'Main.L5X', revision: `previous-${identity}`, error: '' },
    newRevision: { state: 'present', sourceKind: 'file', content: source(current), path: 'Main.L5X', revision: 'working', error: '' },
    files: [{ path: 'Main.L5X', name: 'Main.L5X', status: 'modified' }],
    fileDiff: { path: 'Main.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' },
    watchBaseline: watch(leaseId), hasError: false, error: '' });
}
let sequence = 0;
beforeEach(() => {
  vi.clearAllMocks(); sequence = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  mocks.acquire.mockImplementation(async () => watch(`lease-${++sequence}`));
  mocks.check.mockImplementation(async (id: string) => watch(id)); mocks.release.mockResolvedValue({ success: true });
  mocks.capture.mockImplementation(async (_repo: string, next: { watchLeaseId: string }) => pair('A', 1, 2, next.watchLeaseId));
});

describe('prepared L5X review lifetime', () => {
  it('keeps Pretty and exact originals on one loaded pair until an explicit Refresh publishes the prepared result', async () => {
    let resolve!: (value: FileComparisonCapture) => void;
    render(<L5XDiffViewer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(diffDocuments).toHaveBeenCalledOnce();
    mocks.capture.mockReturnValueOnce(new Promise<FileComparisonCapture>(done => { resolve = done; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(mocks.capture).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByText(source(2))).toBeVisible();
    await act(async () => resolve(pair('B', 3, 4, 'lease-2')));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent(source(4)));
    expect(screen.getByRole('region', { name: 'Previous version original source' })).toHaveTextContent(source(3));
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 4;');
    expect(diffDocuments).toHaveBeenCalledTimes(2); expect(mocks.other).not.toHaveBeenCalled();
  });

  it('marks an actual identity change outdated on focus without recapturing or reparsing the loaded text', async () => {
    render(<L5XDiffViewer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    mocks.check.mockImplementationOnce(async (id: string) => ({ ...watch(id), identity: 'changed HEAD with same branch name', changed: true }));
    act(() => window.dispatchEvent(new Event('focus')));
    expect(await screen.findByText(/This review is outdated/)).toBeVisible();
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    expect(mocks.capture).toHaveBeenCalledOnce(); expect(diffDocuments).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByText(source(2))).toBeVisible();
  });

  it('keeps the loaded Open target until Refresh publishes a captured working rename', async () => {
    mocks.other.mockResolvedValue({ success: true });
    mocks.other.mockResolvedValue({ success: true });
    let resolve!: (value: FileComparisonCapture) => void;
    render(<L5XDiffViewer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    mocks.capture.mockReturnValueOnce(new Promise<FileComparisonCapture>(done => { resolve = done; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(mocks.capture).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(mocks.other).toHaveBeenLastCalledWith('/repo/Main.L5X');

    const replacement = pair('moved-B', 3, 4, 'lease-2');
    replacement.newRevision.path = 'Moved/Third.L5X';
    replacement.files[0].path = 'Moved/Third.L5X';
    replacement.files[0].oldPath = 'Main.L5X';
    replacement.files[0].status = 'renamed';
    replacement.fileDiff.path = 'Moved/Third.L5X';
    replacement.fileDiff.oldPath = 'Main.L5X';
    replacement.fileDiff.status = 'renamed';
    await act(async () => resolve(replacement));
    await waitFor(() => expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 4;'));
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(mocks.other).toHaveBeenLastCalledWith('/repo/Moved/Third.L5X');
  });
});
