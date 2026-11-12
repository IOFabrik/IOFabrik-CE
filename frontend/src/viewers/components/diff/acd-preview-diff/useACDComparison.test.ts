import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../../registry/diff-request-adapters';

const mocks = vi.hoisted(() => ({
  git: vi.fn(), working: vi.fn(), gitRevision: vi.fn(), workingRevision: vi.fn(),
  event: undefined as undefined | ((event: { data: { path: string; eventType: string } }) => void),
}));
const cancellable = (value: string) => Object.assign(Promise.resolve(value), { cancelOn: () => Promise.resolve(value) });
vi.mock('../../../../../bindings/iofabrik/services/filesystemservice', () => ({
  ReadGitACDPreview: (...args: unknown[]) => mocks.git(...args),
  ReadWorkingCopyACDPreview: (...args: unknown[]) => mocks.working(...args),
  GetGitACDPreviewRevision: (...args: unknown[]) => mocks.gitRevision(...args),
  GetWorkingCopyACDPreviewRevision: (...args: unknown[]) => mocks.workingRevision(...args),
  ReleaseWorkingCopyACDPreview: () => Promise.resolve(),
  ReadWorkingCopyACDPreviewFile: vi.fn(), ReadWorkingCopyACDPreviewXMLHeader: vi.fn(),
  ReadWorkingCopyACDPreviewXMLMetadata: vi.fn(), ReadWorkingCopyACDPreviewXMLSchema: vi.fn(), ReadWorkingCopyACDPreviewXMLDeclarationSchema: vi.fn(),
}));
vi.mock('../../../../shared/runtime/window', () => ({ isWindowsDesktop: () => true }));
vi.mock('../../../../shared/runtime/events', () => ({
  onEvent: (_event: string, callback: typeof mocks.event) => { mocks.event = callback; return () => { mocks.event = undefined; }; },
}));
vi.mock('ladder-visualizer', () => ({ indexExplodedPreview: async () => ({
  available: true, programs: [], aois: [], diagnostics: [], tasks: [], declarations: [], unscheduledPrograms: [],
}) }));
import { useACDComparison } from './useACDComparison';

beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks(); mocks.event = undefined;
  mocks.git.mockResolvedValue(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewVerified, snapshotId: 'git-1', revision: 'tree-1', files: [] }));
  mocks.working.mockResolvedValue(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewVerified, snapshotId: 'disk-1', revision: 'disk-1', files: [] }));
  mocks.gitRevision.mockImplementation(() => cancellable('tree-1'));
  mocks.workingRevision.mockImplementation(() => cancellable('disk-1'));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('polls HEAD for an added ACD and refreshes when saved into HEAD without disk changes', async () => {
  mocks.git.mockResolvedValueOnce(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewSourceMissing, revision: 'tree-1' }))
    .mockResolvedValue(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewVerified, snapshotId: 'git-2', revision: 'tree-2' }));
  const request = buildWorkingTreeDiffRequest({ repoPath: 'C:/Project', filePath: 'Controller.ACD', absoluteFilePath: 'C:/Project/Controller.ACD', fileStatus: 'added' });
  const { result } = renderHook(() => useACDComparison(request));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  mocks.gitRevision.mockImplementation(() => cancellable('tree-2'));
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(mocks.gitRevision).toHaveBeenCalledWith('C:/Project', 'HEAD');
  expect(result.current.comparison?.previous.side.kind).toBe('ref');
  expect(result.current.comparison?.previous.snapshot.revision).toBe('tree-2');
});

it('rechecks a deleted ACD after its disk path is restored', async () => {
  mocks.working.mockResolvedValueOnce(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewSourceMissing, revision: 'disk-missing' }));
  const request = buildWorkingTreeDiffRequest({ repoPath: 'C:/Project', filePath: 'Controller.ACD', absoluteFilePath: 'C:/Project/Controller.ACD', fileStatus: 'deleted' });
  const { result } = renderHook(() => useACDComparison(request));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  await act(async () => {
    mocks.event?.({ data: { path: 'C:/Project/Controller.ACD', eventType: 'create' } });
    await Promise.resolve(); await Promise.resolve();
  });
  expect(mocks.working).toHaveBeenCalledTimes(2);
  expect(result.current.comparison?.current.snapshot.status).toBe('verified');
});
