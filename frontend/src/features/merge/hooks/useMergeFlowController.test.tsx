import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { useRepoMock } = vi.hoisted(() => ({
  useRepoMock: vi.fn(),
}));

vi.mock('../../../context', () => ({
  useRepo: useRepoMock,
}));

import { useMergeFlowController } from './useMergeFlowController';

function createRepoValue(overrides: Record<string, unknown> = {}) {
  return {
    repoPath: null,
    projectDefaultBranch: { identity: 'unknown', effectiveBranch: '' },
    repoInfo: { branch: 'feature/tank-logic' },
    branches: null,
    conflictedFiles: [],
    isCheckingConflicts: false,
    conflictCheckResult: null,
    mergeReviewFiles: [],
    isLoadingMergeReviewFiles: false,
    selectedConflictFile: null,
    setSelectedConflictFile: vi.fn(),
    detectedParentBranch: null,
    fetchParentBranch: vi.fn(),
    checkConflictsOnly: vi.fn(),
    loadMergeReviewFileDiff: vi.fn(),
    startMerge: vi.fn().mockResolvedValue({ success: true }),
    clearConflicts: vi.fn(),
    fileResolutions: {},
    resolveConflict: vi.fn(),
    abortMerge: vi.fn(),
    completeMerge: vi.fn(),
    deleteBranch: vi.fn(),
    isResolvingConflict: false,
    conflictSidesInfo: null,
    refreshBranches: vi.fn(),
    isSquashMerge: true,
    setIsSquashMerge: vi.fn(),
    ...overrides,
  };
}

describe('useMergeFlowController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(['unknown', 'known'])('keeps explicit choices through refresh with an initially %s default', async (identity) => {
    let repo = createRepoValue({
      repoPath: '/project',
      projectDefaultBranch: { identity, effectiveBranch: 'release/2026' },
      branches: { local: [{ name: 'main' }, { name: 'release/2026' }, { name: 'other' }] },
    });
    useRepoMock.mockImplementation(() => repo);
    const { result, rerender } = renderHook(() => useMergeFlowController());
    expect(result.current.targetBranch).toBe(identity === 'known' ? 'release/2026' : '');
    if (identity === 'unknown') {
      await act(async () => { await result.current.handleCheck(); await result.current.handleStartMerge(); });
      expect(repo.checkConflictsOnly).not.toHaveBeenCalled();
      expect(repo.startMerge).not.toHaveBeenCalled();
    }
    act(() => result.current.handleTargetBranchChange('other'));
    repo = createRepoValue({ ...repo, projectDefaultBranch: { identity: 'known', effectiveBranch: 'main' } });
    rerender();
    expect(result.current.effectiveTarget).toBe('other');
    await act(async () => { await result.current.handleCheck(); });
    expect(repo.checkConflictsOnly).toHaveBeenCalledWith('other');
    expect(repo.fetchParentBranch).not.toHaveBeenCalled();
  });

  it.each(['feature/tank-logic', 'remote-only'])('does not suggest the unavailable or current target %s', (effectiveBranch) => {
    useRepoMock.mockReturnValue(createRepoValue({
      repoPath: '/project',
      projectDefaultBranch: { identity: 'known', effectiveBranch },
      branches: { local: [{ name: 'main', isCurrent: false }, { name: 'feature/tank-logic', isCurrent: true }] },
    }));
    const { result } = renderHook(() => useMergeFlowController());
    expect(result.current.effectiveTarget).toBe('');
  });

  it('uses the reviewed destination after a default change and checkout refresh', async () => {
    const repo = createRepoValue({
      repoPath: '/project',
      repoInfo: { branch: 'release/2026' },
      projectDefaultBranch: { identity: 'known', effectiveBranch: 'other' },
      branches: { local: [{ name: 'other', isCurrent: false }] },
      conflictCheckResult: { success: true, targetBranch: 'release/2026', sourceBranch: 'work' },
    });
    useRepoMock.mockReturnValue(repo);
    const { result } = renderHook(() => useMergeFlowController());
    await act(async () => { await result.current.handleStartMerge(); });
    expect(repo.startMerge).toHaveBeenCalledWith('release/2026', 'work', expect.any(Object));
  });

  it.each(['main', 'current'])('uses refreshed checkout identity for cleanup of %s while preserving the reviewed merge', async (sourceBranch) => {
    let repo = createRepoValue({
      repoPath: '/project', repoInfo: { branch: 'destination' },
      projectDefaultBranch: { identity: 'known', effectiveBranch: 'trunk' },
      // The branch list may still describe the checkout before an automatic merge.
      branches: { local: [{ name: sourceBranch, isCurrent: true }, { name: 'destination', isCurrent: false }] },
      conflictCheckResult: { success: true, targetBranch: 'destination', sourceBranch, autoCompleted: true },
    });
    useRepoMock.mockImplementation(() => repo);
    const { result, rerender } = renderHook(() => useMergeFlowController());
    expect(result.current.canDeleteMergedBranch).toBe(true);
    for (const effectiveBranch of [sourceBranch, '']) {
      repo = { ...repo, projectDefaultBranch: { identity: effectiveBranch ? 'known' : 'unknown', effectiveBranch } };
      rerender();
      expect(result.current.canDeleteMergedBranch).toBe(false);
      await act(async () => { expect(await result.current.handleDeleteMergedBranch()).toBe(false); });
      expect(repo.deleteBranch).not.toHaveBeenCalled();
      expect(result.current.effectiveTarget).toBe('destination');
      expect(result.current.mergeOutcomeState).toBe('success');
    }
    repo = { ...repo, projectDefaultBranch: { identity: 'known', effectiveBranch: 'trunk' }, repoInfo: { branch: sourceBranch } };
    rerender();
    expect(result.current.canDeleteMergedBranch).toBe(false);
  });

  it('keeps a merged branch that has a shared connection', async () => {
    const repo = createRepoValue({
      repoPath: '/project', repoInfo: { branch: 'trunk' },
      projectDefaultBranch: { identity: 'known', effectiveBranch: 'trunk' },
      branches: { local: [{ name: 'work', upstream: 'company/work' }, { name: 'trunk', isCurrent: true }] },
      conflictCheckResult: { success: true, targetBranch: 'trunk', sourceBranch: 'work', autoCompleted: true },
    });
    useRepoMock.mockReturnValue(repo);
    const { result } = renderHook(() => useMergeFlowController());
    expect(result.current.canDeleteMergedBranch).toBe(false);
    await act(async () => { expect(await result.current.handleDeleteMergedBranch()).toBe(false); });
    expect(repo.deleteBranch).not.toHaveBeenCalled();
  });

  it('skips repository setup work when disabled', () => {
    const fetchParentBranch = vi.fn();
    const refreshBranches = vi.fn();

    useRepoMock.mockReturnValue(createRepoValue({
      repoPath: '/tmp/repo',
      detectedParentBranch: null,
      branches: null,
      fetchParentBranch,
      refreshBranches,
    }));

    renderHook(() => useMergeFlowController({ enabled: false }));

    expect(fetchParentBranch).not.toHaveBeenCalled();
    expect(refreshBranches).not.toHaveBeenCalled();
  });

  it('uses selective merge when the user narrows the clean review selection', async () => {
    const startMerge = vi.fn().mockResolvedValue({ success: true });

    useRepoMock.mockReturnValue(createRepoValue({
      startMerge,
      conflictCheckResult: {
        success: true,
        hasConflicts: false,
        conflictedFiles: [],
        parentBranch: 'main',
        targetBranch: 'main',
        sourceBranch: 'feature/tank-logic',
        mergeStarted: false,
        isSquashMerge: true,
        liveMergePhase: 'dry-run',
      },
      mergeReviewFiles: [
        { path: 'logic/alpha.L5X' },
        { path: 'logic/beta.L5X' },
      ],
    }));

    const { result } = renderHook(() => useMergeFlowController());

    await waitFor(() => {
      expect(result.current.selectedReviewFiles).toEqual(['logic/alpha.L5X', 'logic/beta.L5X']);
    });

    act(() => {
      result.current.handleToggleReviewFile('logic/beta.L5X');
    });

    await act(async () => {
      await result.current.handleStartMerge();
    });

    expect(startMerge).toHaveBeenCalledWith('main', 'feature/tank-logic', {
      squash: true,
      selective: true,
      selectedFiles: ['logic/alpha.L5X'],
    });
  });

  it('keeps a full clean selection on the regular merge path', async () => {
    const startMerge = vi.fn().mockResolvedValue({ success: true });

    useRepoMock.mockReturnValue(createRepoValue({
      startMerge,
      conflictCheckResult: {
        success: true,
        hasConflicts: false,
        conflictedFiles: [],
        parentBranch: 'main',
        targetBranch: 'main',
        sourceBranch: 'feature/tank-logic',
        mergeStarted: false,
        isSquashMerge: true,
        liveMergePhase: 'dry-run',
      },
      mergeReviewFiles: [
        { path: 'logic/alpha.L5X' },
        { path: 'logic/beta.L5X' },
      ],
    }));

    const { result } = renderHook(() => useMergeFlowController());

    await waitFor(() => {
      expect(result.current.selectedReviewFiles).toEqual(['logic/alpha.L5X', 'logic/beta.L5X']);
    });

    await act(async () => {
      await result.current.handleStartMerge();
    });

    expect(startMerge).toHaveBeenCalledWith('main', 'feature/tank-logic', {
      squash: true,
      selective: false,
      selectedFiles: [],
    });
  });

  it('uses selective merge for conflict merges when the user narrows the file set', async () => {
    const startMerge = vi.fn().mockResolvedValue({ success: true });

    useRepoMock.mockReturnValue(createRepoValue({
      startMerge,
      conflictCheckResult: {
        success: true,
        hasConflicts: true,
        conflictedFiles: [{ path: 'logic/alpha.L5X', status: 'both-modified' }],
        parentBranch: 'main',
        targetBranch: 'main',
        sourceBranch: 'feature/tank-logic',
        mergeStarted: false,
        isSquashMerge: true,
        liveMergePhase: 'dry-run',
      },
      mergeReviewFiles: [
        { path: 'logic/alpha.L5X' },
        { path: 'logic/beta.L5X' },
      ],
    }));

    const { result } = renderHook(() => useMergeFlowController());

    await waitFor(() => {
      expect(result.current.selectedReviewFiles).toEqual(['logic/alpha.L5X', 'logic/beta.L5X']);
    });

    act(() => {
      result.current.handleToggleReviewFile('logic/beta.L5X');
    });

    await act(async () => {
      await result.current.handleStartMerge();
    });

    expect(startMerge).toHaveBeenCalledWith('main', 'feature/tank-logic', {
      squash: true,
      selective: true,
      selectedFiles: ['logic/alpha.L5X'],
    });
    expect(result.current.error).toBeNull();
  });

  it('keeps controller state intact when aborting the merge fails', async () => {
    const abortMerge = vi.fn().mockResolvedValue(false);
    const loadMergeReviewFileDiff = vi.fn().mockResolvedValue({
      path: 'logic/alpha.L5X',
      status: 'modified',
      targetRef: 'main',
      sourceRef: 'feature/tank-logic',
    });

    useRepoMock.mockReturnValue(createRepoValue({
      abortMerge,
      loadMergeReviewFileDiff,
      detectedParentBranch: { name: 'main', source: 'auto-detected' },
      repoPath: '/tmp/repo',
    }));

    const { result } = renderHook(() => useMergeFlowController());

    await act(async () => {
      await result.current.handleReviewFile('logic/alpha.L5X');
    });

    expect(result.current.reviewFilePath).toBe('logic/alpha.L5X');

    let abortResult = true;
    await act(async () => {
      abortResult = await result.current.handleAbort();
    });

    expect(abortResult).toBe(false);
    expect(result.current.reviewFilePath).toBe('logic/alpha.L5X');
  });
});
