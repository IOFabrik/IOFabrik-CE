import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { CaptureFileComparison } from '../../../../bindings/iofabrik/services/gitservice';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { OpenFile } from '../../../../bindings/iofabrik/services/filesystemservice';

vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('./l5x-layout-diff/L5XLayoutDiffViewer', () => ({ default: () => <div>Captured Pretty comparison</div> }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ CaptureFileComparison: vi.fn(), DiffCommitFileRaw: vi.fn(), DiffMergeReviewFileRaw: vi.fn(), DiffWorkingRaw: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: vi.fn() }));

const patch = 'diff --git a/Main.L5X b/Main.L5X\n--- a/Main.L5X\n+++ b/Main.L5X\n@@ -1 +1 @@\n-old XML\n+new XML\n';
const result = { identity: 'captured', oldRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: 'old XML', path: 'Main.L5X', revision: 'old', error: '' },
  newRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: 'new XML', path: 'Main.L5X', revision: 'working', error: '' }, files: [],
  fileDiff: { path: 'Main.L5X', status: 'modified', binary: false, rawDiff: patch, hasError: false, error: '' }, hasError: false, error: '' };
const request = () => buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'Main.L5X', absoluteFilePath: '/repo/Main.L5X' });
const mockCapture = (value = result) => vi.mocked(CaptureFileComparison).mockResolvedValue(value as Awaited<ReturnType<typeof CaptureFileComparison>>);

beforeEach(() => {
  vi.clearAllMocks();
  mockCapture();
  vi.mocked(OpenFile).mockResolvedValue({ success: true, error: '' });
});

describe('L5X captured diff presentation', () => {
  it('keeps one beta notice and header while switching Pretty and Raw', async () => {
    render(<DiffRenderer {...request()} />);
    await screen.findByText('Captured Pretty comparison');
    const reportLink = screen.getByRole('link', { name: 'report observed bugs here' });
    expect(reportLink).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await screen.findByText('new XML')).toBeVisible();
    expect(screen.getByText('old XML')).toBeVisible();
    expect(reportLink).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Open in Default App' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(screen.getByText('Captured Pretty comparison')).toBeVisible();
    expect(screen.getAllByRole('link', { name: 'report observed bugs here' })).toEqual([reportLink]);
    expect(CaptureFileComparison).toHaveBeenCalledOnce();
  });

  it('shows binary captured patches without routing back into the L5X renderer', async () => {
    mockCapture({ ...result, fileDiff: { ...result.fileDiff, binary: true, rawDiff: '' } });
    render(<DiffRenderer {...request()} />);
    await screen.findByText('Captured Pretty comparison');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Text diff' }));
    expect(await screen.findByText('This file cannot be displayed as a text diff.')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Raw' })).toHaveLength(1);
  });

  it('opens the absolute working path from a Windows repository', async () => {
    const request = buildWorkingTreeDiffRequest({ repoPath: 'C:\\repo', filePath: 'Main.L5X', absoluteFilePath: 'C:\\repo\\Main.L5X' });
    render(<DiffRenderer {...request} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open in Default App' }));
    await waitFor(() => expect(OpenFile).toHaveBeenCalledWith('C:\\repo\\Main.L5X'));
  });

  it('rejects a failed capture in both modes while keeping reload available', async () => {
    mockCapture({ ...result, hasError: true, error: 'fatal: backend failure' });
    render(<DiffRenderer {...request()} />);
    expect(await screen.findByText(/Cannot load the comparison/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('status')).toHaveTextContent('Cannot load the comparison');
    expect(screen.queryByText(/backend failure/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh comparison' })).toBeVisible();
  });
});
