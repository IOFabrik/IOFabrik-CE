import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../../bindings/iofabrik/services/models';
import { buildCommitDiffRequest, buildWorkingTreeDiffRequest } from '../../../registry/diff-request-adapters';

const mocks = vi.hoisted(() => ({
  git: vi.fn(), working: vi.fn(), gitRevision: vi.fn(), workingRevision: vi.fn(), release: vi.fn(), index: vi.fn(),
  event: undefined as undefined | ((event: { data: { path: string; eventType: string } }) => void),
}));
const cancellable = (value: string) => Object.assign(Promise.resolve(value), { cancelOn: () => Promise.resolve(value) });
vi.mock('../../../../../bindings/iofabrik/services/filesystemservice', () => ({
  ReadGitACDPreview: (...args: unknown[]) => mocks.git(...args),
  ReadWorkingCopyACDPreview: (...args: unknown[]) => mocks.working(...args),
  GetGitACDPreviewRevision: (...args: unknown[]) => mocks.gitRevision(...args),
  GetWorkingCopyACDPreviewRevision: (...args: unknown[]) => mocks.workingRevision(...args),
  ReleaseWorkingCopyACDPreview: (...args: unknown[]) => mocks.release(...args),
  ReadWorkingCopyACDPreviewFile: vi.fn(), ReadWorkingCopyACDPreviewXMLHeader: vi.fn(),
  ReadWorkingCopyACDPreviewXMLMetadata: vi.fn(), ReadWorkingCopyACDPreviewXMLSchema: vi.fn(), ReadWorkingCopyACDPreviewXMLDeclarationSchema: vi.fn(),
}));
vi.mock('../../../../shared/runtime/window', () => ({ isWindowsDesktop: () => true }));
vi.mock('../../../../shared/runtime/events', () => ({
  onEvent: (_event: string, callback: typeof mocks.event) => { mocks.event = callback; return () => { mocks.event = undefined; }; },
}));
vi.mock('ladder-visualizer', () => ({ indexExplodedPreview: (...args: unknown[]) => mocks.index(...args) }));
import { useACDComparison } from './useACDComparison';

beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks(); mocks.event = undefined;
  mocks.git.mockResolvedValue(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewVerified, snapshotId: 'git-1', revision: 'tree-1', files: [] }));
  mocks.working.mockResolvedValue(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewVerified, snapshotId: 'disk-1', revision: 'disk-1', files: [] }));
  mocks.gitRevision.mockImplementation(() => cancellable('tree-1'));
  mocks.workingRevision.mockImplementation(() => cancellable('disk-1'));
  mocks.release.mockResolvedValue(undefined);
  mocks.index.mockResolvedValue({ available: true, programs: [], aois: [], diagnostics: [], tasks: [], declarations: [], unscheduledPrograms: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('stops for a new saved version and waits for explicit Refresh before recapturing', async () => {
  mocks.git.mockResolvedValueOnce(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewSourceMissing, revision: 'tree-1' }))
    .mockResolvedValue(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewVerified, snapshotId: 'git-2', revision: 'tree-2' }));
  const request = buildWorkingTreeDiffRequest({ repoPath: 'C:/Project', filePath: 'Controller.ACD', absoluteFilePath: 'C:/Project/Controller.ACD', fileStatus: 'added' });
  const { result } = renderHook(() => useACDComparison(request));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  mocks.gitRevision.mockImplementation(() => cancellable('tree-2'));
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(mocks.gitRevision).toHaveBeenCalledWith('C:/Project', 'HEAD');
  expect(result.current.comparison?.previous.side.kind).toBe('ref');
  expect(result.current.comparison?.previous.snapshot.revision).toBe('tree-1');
  expect(result.current.outdated).toMatch(/saved version.*Refresh/i);
  expect(result.current.comparison?.signal?.aborted).toBe(true);
  expect(mocks.git).toHaveBeenCalledTimes(1);
  await act(async () => { result.current.invalidate(); });
  expect(result.current.outdated).toBeUndefined();
  expect(result.current.comparison?.previous.snapshot.revision).toBe('tree-2');
});

it('stops when a deleted ACD is restored and retains metadata until Refresh', async () => {
  mocks.working.mockResolvedValueOnce(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewSourceMissing, revision: 'disk-missing' }));
  const request = buildWorkingTreeDiffRequest({ repoPath: 'C:/Project', filePath: 'Controller.ACD', absoluteFilePath: 'C:/Project/Controller.ACD', fileStatus: 'deleted' });
  const { result } = renderHook(() => useACDComparison(request));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  await act(async () => {
    mocks.event?.({ data: { path: 'C:/Project/Controller.ACD', eventType: 'create' } });
    await Promise.resolve(); await Promise.resolve();
  });
  expect(mocks.working).toHaveBeenCalledTimes(1);
  expect(result.current.comparison?.current.snapshot.status).toBe('source-missing');
  expect(result.current.outdated).toMatch(/ACD.*Refresh/);
  await act(async () => { result.current.invalidate(); });
  expect(mocks.working).toHaveBeenCalledTimes(2);
  expect(result.current.comparison?.current.snapshot.status).toBe('verified');
});

const workingRequest = () => buildWorkingTreeDiffRequest({ repoPath: 'C:/Project', filePath: 'Controller.ACD', absoluteFilePath: 'C:/Project/Controller.ACD' });

it('aborts item work and releases handles when a preview event stops comparison', async () => {
  const { result } = renderHook(() => useACDComparison(workingRequest()));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const comparison = result.current.comparison;
  expect(comparison?.current.index?.available).toBe(true);
  await act(async () => { mocks.event?.({ data: { path: 'c:\\PROJECT\\Controller.preview\\RSLogix5000Content\\Program.xml', eventType: 'write' } }); });
  expect(result.current.comparison).toBe(comparison);
  expect(result.current.outdated).toMatch(/preview.*Refresh/i);
  expect(comparison?.signal?.aborted).toBe(true);
  expect(mocks.release).toHaveBeenCalledWith('C:/Project', 'Controller.ACD', 'git-1');
  expect(mocks.release).toHaveBeenCalledWith('C:/Project', 'Controller.ACD', 'disk-1');
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(mocks.git).toHaveBeenCalledTimes(1);
  expect(mocks.working).toHaveBeenCalledTimes(1);
});

it('ignores unrelated events and identifies preview metadata changes found by polling', async () => {
  const { result } = renderHook(() => useACDComparison(workingRequest()));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  await act(async () => { mocks.event?.({ data: { path: 'C:/Project/Other.ACD', eventType: 'write' } }); });
  expect(result.current.outdated).toBeUndefined();
  mocks.workingRevision.mockImplementation(() => cancellable('disk-2'));
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(result.current.outdated).toMatch(/ACD or its preview.*Refresh/i);
  expect(mocks.working).toHaveBeenCalledTimes(1);
});

it('stops during initial capture and releases handles that arrive after cancellation', async () => {
  let resolveCapture!: (capture: ACDPreviewSnapshot) => void;
  mocks.working.mockImplementation(() => new Promise<ACDPreviewSnapshot>(resolve => { resolveCapture = resolve; }));
  const { result } = renderHook(() => useACDComparison(workingRequest()));
  await act(async () => { await Promise.resolve(); });
  await act(async () => { mocks.event?.({ data: { path: 'C:/Project/Controller.ACD', eventType: 'write' } }); });
  expect(result.current.outdated).toMatch(/ACD.*Refresh/);
  expect(result.current.checking).toBe(false);
  await act(async () => { resolveCapture(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewVerified, snapshotId: 'late-disk', revision: 'disk-2' })); });
  expect(result.current.comparison).toBeUndefined();
  expect(mocks.release).toHaveBeenCalledWith('C:/Project', 'Controller.ACD', 'late-disk');
  expect(mocks.working).toHaveBeenCalledTimes(1);
});

it('discards metadata parsing that finishes after an input change', async () => {
  const finishIndexes: (() => void)[] = [];
  mocks.index.mockImplementation(() => new Promise(resolve => { finishIndexes.push(() => resolve({ available: true, programs: [], aois: [] })); }));
  const { result } = renderHook(() => useACDComparison(workingRequest()));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(finishIndexes).toHaveLength(2);
  await act(async () => { mocks.event?.({ data: { path: 'C:/Project/Controller.preview', eventType: 'rename' } }); });
  await act(async () => { finishIndexes.forEach(finish => finish()); });
  expect(result.current.comparison).toBeUndefined();
  expect(result.current.outdated).toMatch(/preview.*Refresh/i);
  expect(result.current.checking).toBe(false);
});

it('treats a changed-during-capture status as stopped instead of silently retrying', async () => {
  mocks.working.mockResolvedValue(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewChanged }));
  const { result } = renderHook(() => useACDComparison(workingRequest()));
  await act(async () => { await Promise.resolve(); await vi.advanceTimersByTimeAsync(2000); });
  expect(result.current.outdated).toMatch(/ACD or its preview.*Refresh/i);
  expect(result.current.checking).toBe(false);
  expect(mocks.working).toHaveBeenCalledTimes(1);
});

it('keeps fixed History captures stable when today\'s working files and saved version change', async () => {
  const request = buildCommitDiffRequest({ repoPath: 'C:/Project', filePath: 'Controller.ACD', commitHash: 'fixed-commit', parentHash: 'fixed-parent' });
  const { result } = renderHook(() => useACDComparison(request));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  mocks.gitRevision.mockImplementation(() => cancellable('different-today'));
  await act(async () => {
    mocks.event?.({ data: { path: 'C:/Project/Controller.ACD', eventType: 'write' } });
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(result.current.outdated).toBeUndefined();
  expect(result.current.comparison?.signal?.aborted).toBe(false);
  expect(mocks.gitRevision).not.toHaveBeenCalled();
  expect(mocks.workingRevision).not.toHaveBeenCalled();
  expect(mocks.git).toHaveBeenCalledTimes(2);
});

it('starts a newly selected pair after an outdated pair without requiring Refresh', async () => {
  const first = workingRequest();
  const { result, rerender } = renderHook(({ request }) => useACDComparison(request), { initialProps: { request: first } });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  await act(async () => { result.current.markOutdated('Preview generation finished. Refresh to compare the new preview.'); });
  expect(result.current.outdated).toContain('generation');
  const second = buildCommitDiffRequest({ repoPath: 'C:/Project', filePath: 'Other.ACD', commitHash: 'other-commit', parentHash: null });
  await act(async () => { rerender({ request: second }); });
  expect(result.current.outdated).toBeUndefined();
  expect(result.current.comparison?.current.side.path).toBe('Other.ACD');
  expect(result.current.comparison?.signal?.aborted).toBe(false);
});
