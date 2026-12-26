import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import LocalMergeReview from './LocalMergeReview';

const repo = vi.hoisted(() => ({
  projectDefaultBranch: { identity: 'known', effectiveBranch: 'main' },
  repoStatus: { branch: 'old-status', hasChanges: false },
  ldsdkEnabled: true,
  refreshAll: vi.fn(),
  refreshBranches: vi.fn(),
}));

const service = vi.hoisted(() => ({
  GetLocalMergeBranches: vi.fn(),
  GetLocalMergeReviewStatus: vi.fn(),
  PrepareLocalMergeReview: vi.fn(),
  PlanLocalMergeRebuild: vi.fn(),
  ApplyLocalMergeReview: vi.fn(),
}));
const builder = vi.hoisted(() => ({ BuildACD: vi.fn(), OpenBuiltACD: vi.fn() }));

vi.mock('../../../../bindings/iofabrik/services/previewgenerationservice', () => builder);
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => () => {} }));
vi.mock('../../../shared/runtime/window', () => ({ isWindowsDesktop: () => true }));

vi.mock('../../../../bindings/iofabrik/services/integrationsessionservice', () => service);
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureACDComparison: () => ({ cancelOn: async () => ({ hasError: true, error: 'Preview unavailable' }) }),
  CaptureFileComparison: () => ({ cancelOn: async () => ({ hasError: true, error: 'Diff unavailable' }) }),
}));
vi.mock('../../../context', () => ({
  useRepo: () => repo,
  useLayout: () => ({ sidebarCollapsed: false, setSidebarCollapsed: vi.fn() }),
}));

const props = {
  repoPath: '/project', onBack: vi.fn(),
  renderShell: ({ sidebar, main }: { sidebar: ReactNode; main: ReactNode }) => <>{sidebar}{main}</>,
};
const merge = () => screen.getByRole('button', { name: 'Merge' });

async function openReview() {
  const page = render(<LocalMergeReview {...props} />);
  await act(async () => {});
  return page;
}

describe('local merge target', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    repo.projectDefaultBranch = { identity: 'known', effectiveBranch: 'main' };
    repo.repoStatus.branch = 'old-status';
    repo.repoStatus.hasChanges = false;
    service.GetLocalMergeBranches.mockResolvedValue({ sourceBranch: 'checked-out', targets: ['main', 'release'] });
    service.PrepareLocalMergeReview.mockResolvedValue({ id: 'draft', files: [] });
    service.GetLocalMergeReviewStatus.mockResolvedValue({ state: 'ready' });
    service.PlanLocalMergeRebuild.mockResolvedValue({ success: true, tree: 'tree', projects: [] });
  });

  it('keeps the suggested target when a newer default arrives during review', async () => {
    const { rerender } = await openReview();
    expect(merge()).toBeEnabled();

    repo.projectDefaultBranch = { identity: 'known', effectiveBranch: 'release' };
    rerender(<LocalMergeReview {...props} />);

    expect(screen.getByRole('combobox', { name: 'Target branch' })).toHaveValue('main');
    expect(service.PrepareLocalMergeReview).toHaveBeenCalledExactlyOnceWith('/project', 'checked-out', 'main');
  });

  it('submits each Git conflict separately even when the controller preview is unavailable', async () => {
    const controller = 'Mixer.ACD';
    const xml = 'Mixer.preview/RSLogix5000Content/A.xml';
    const clean = 'Mixer.preview/RSLogix5000Content/B.xml';
    const files = [controller, xml, clean].map(path => {
      const version = (ref: string) => ({ state: 'present', path, ref, fingerprint: ref });
      return { path, conflicted: path !== clean, base: version('base'), current: version('target'), incoming: version('source'),
        merged: path === clean ? version('result') : undefined };
    });
    service.PrepareLocalMergeReview.mockResolvedValue({ id: 'draft', files });
    service.ApplyLocalMergeReview.mockResolvedValue({ state: 'applied' });
    await openReview();
    fireEvent.click(screen.getByRole('button', { name: controller }));
    await screen.findAllByText('Preview unavailable');
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    expect(merge()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: xml }));
    fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
    await act(async () => { fireEvent.click(merge()); });
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Merge' })); });
    expect(service.ApplyLocalMergeReview).toHaveBeenCalledExactlyOnceWith('/project', 'draft', [
      { path: controller, side: 'current' }, { path: xml, side: 'incoming' },
    ]);
  });

  it('clears local choices after an edit even when the new review has identical versions', async () => {
    const path = 'logic.txt';
    const version = (ref: string) => ({ state: 'present', path, ref, fingerprint: ref });
    const files = [{ path, conflicted: true, base: version('base'), current: version('target'), incoming: version('source') }];
    service.PrepareLocalMergeReview.mockResolvedValueOnce({ id: 'draft', worktreeId: 'original', files })
      .mockResolvedValueOnce({ id: 'fresh', worktreeId: 'original', files });
    const { rerender } = await openReview();
    fireEvent.click(screen.getByRole('button', { name: path }));
    fireEvent.click((await screen.findAllByRole('checkbox'))[0]);
    expect(merge()).toBeEnabled();
    service.GetLocalMergeReviewStatus.mockResolvedValueOnce({ state: 'stale', reason: 'dirty' });
    repo.repoStatus.hasChanges = true;
    await act(async () => { rerender(<LocalMergeReview {...props} />); });
    expect(screen.getByText(/Previous choices were cleared/)).toBeVisible();
    expect(merge()).toBeDisabled();
    repo.repoStatus.hasChanges = false;
    await act(async () => { rerender(<LocalMergeReview {...props} />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh review' })); });
    expect(service.GetLocalMergeReviewStatus).toHaveBeenLastCalledWith('/project', 'fresh');
    expect(screen.getAllByRole('checkbox')[0]).not.toBeChecked();
    expect(merge()).toBeDisabled();
    expect(service.ApplyLocalMergeReview).not.toHaveBeenCalled();
  });

  it.each(['reopen', 'switch branch'])('gates a saved draft until a fresh check after %s', async action => {
    const { rerender } = await openReview();
    expect(merge()).toBeEnabled();
    let finish!: (status: { state: string }) => void;
    service.GetLocalMergeReviewStatus.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    if (action === 'reopen') rerender(<LocalMergeReview {...props} repoPath={null} />);
    else repo.repoStatus.branch = 'new-branch';
    await act(async () => rerender(<LocalMergeReview {...props} />));
    expect(service.GetLocalMergeReviewStatus).toHaveBeenCalledTimes(2);
    expect(merge()).toBeDisabled();
    expect(service.PrepareLocalMergeReview).toHaveBeenCalledTimes(1);
    await act(async () => finish({ state: 'stale' }));
    expect(screen.getByRole('button', { name: 'Refresh review' })).toBeVisible();
    expect(merge()).toBeDisabled();
  });

  it('ignores a delayed branch lookup after leaving and refreshing the same target again', async () => {
    service.GetLocalMergeReviewStatus.mockResolvedValueOnce({ state: 'stale' });
    await openReview();
    let finish!: (result: { sourceBranch: string; targets: string[] }) => void;
    service.GetLocalMergeBranches.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh review' }));
    const select = screen.getByRole('combobox', { name: 'Target branch' });
    service.PrepareLocalMergeReview.mockResolvedValueOnce({ id: 'release-review', files: [] });
    await act(async () => { fireEvent.change(select, { target: { value: 'release' } }); });
    await act(async () => { fireEvent.change(select, { target: { value: 'main' } }); });
    service.PrepareLocalMergeReview.mockResolvedValueOnce({ id: 'fresh-main', files: [] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh review' })); });
    expect(merge()).toBeEnabled();
    await act(async () => finish({ sourceBranch: 'checked-out', targets: ['main', 'release'] }));
    expect(service.PrepareLocalMergeReview).toHaveBeenCalledTimes(3);
    expect(service.GetLocalMergeReviewStatus).toHaveBeenLastCalledWith('/project', 'fresh-main');
    expect(merge()).toBeEnabled();
  });

  it('rediscovers the checkout when refreshing a failed initial capture', async () => {
    service.PrepareLocalMergeReview.mockResolvedValueOnce({ id: '', status: { error: 'The checkout changed.' } });
    await openReview();
    const refresh = screen.getByRole('button', { name: 'Refresh review' });
    expect(merge()).toBeDisabled();
    service.GetLocalMergeBranches.mockResolvedValue({ sourceBranch: 'new-branch', targets: ['release'] });
    await act(async () => { fireEvent.click(refresh); });
    expect(merge()).toBeEnabled();
    expect(service.PrepareLocalMergeReview).toHaveBeenLastCalledWith('/project', 'new-branch', 'release');
    expect(screen.getByRole('combobox', { name: 'Target branch' })).toHaveValue('release');
  });

  it('reconciles a lost save reply when the completed draft is reopened', async () => {
    const { rerender } = await openReview();
    service.ApplyLocalMergeReview.mockRejectedValueOnce(new Error('lost reply'));
    await act(async () => { fireEvent.click(merge()); });
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Merge' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not confirm');
    rerender(<LocalMergeReview {...props} repoPath={null} />);
    service.GetLocalMergeReviewStatus.mockResolvedValueOnce({ state: 'applied', message: 'Merge saved on main.' });
    await act(async () => rerender(<LocalMergeReview {...props} />));
    expect(props.onBack).toHaveBeenCalledTimes(1);
    expect(repo.refreshBranches).toHaveBeenCalledTimes(1);
    expect(repo.refreshAll).toHaveBeenCalledTimes(1);
    rerender(<LocalMergeReview {...props} repoPath={null} />);
    service.PrepareLocalMergeReview.mockResolvedValueOnce({ id: 'next', files: [] });
    await act(async () => rerender(<LocalMergeReview {...props} />));
    expect(service.PrepareLocalMergeReview).toHaveBeenCalledTimes(2);
    expect(service.ApplyLocalMergeReview).toHaveBeenCalledTimes(1);
    expect(merge()).toBeEnabled();
  });

  it('checks again after 10 seconds and when the engineer returns, one check at a time', async () => {
    vi.useFakeTimers();
    try {
      const { unmount } = await openReview();
      const checks = service.GetLocalMergeReviewStatus;
      expect(checks).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
      expect(checks).toHaveBeenCalledTimes(1);
      let finish!: (status: object) => void;
      checks.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(checks).toHaveBeenCalledTimes(2);

      await act(async () => { finish({ state: 'blocked', message: 'Save your changes first.' }); });
      expect(merge()).toBeDisabled();
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(checks).toHaveBeenCalledTimes(3);
      expect(merge()).toBeEnabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
      expect(checks).toHaveBeenCalledTimes(3);
      unmount();
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(checks).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for a verified ACD and saves it with the merge', async () => {
    service.PlanLocalMergeRebuild.mockResolvedValue({ success: true, tree: 'merged', projects: [{ project: 'Line.ACD', inGit: true, mentions: [], unchecked: [] }] });
    builder.BuildACD.mockResolvedValue({ success: true, unchecked: [] });
    builder.OpenBuiltACD.mockResolvedValue({ success: true });
    service.ApplyLocalMergeReview.mockResolvedValue({ state: 'applied' });
    await openReview();
    await act(async () => { fireEvent.click(merge()); });
    const press = (name: string) => act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name })); });
    await press('Rebuild ACD');
    expect(builder.BuildACD).toHaveBeenCalledExactlyOnceWith('/project', 'merged', 'Line.ACD', expect.any(String));
    await press('Open copy in Studio 5000');
    expect(service.ApplyLocalMergeReview).not.toHaveBeenCalled();
    await press('Yes, I verified it');
    expect(service.ApplyLocalMergeReview).toHaveBeenCalledExactlyOnceWith('/project', 'draft', [], 'Line.ACD');
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it('still merges when the projects cannot be checked', async () => {
    service.PlanLocalMergeRebuild.mockRejectedValue(new Error('lost reply'));
    service.ApplyLocalMergeReview.mockResolvedValue({ state: 'applied' });
    await openReview();
    await act(async () => { fireEvent.click(merge()); });
    expect(within(screen.getByRole('alertdialog')).getByRole('status')).toHaveTextContent('Could not check whether a project needs a new ACD');
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Merge' })); });
    expect(service.ApplyLocalMergeReview).toHaveBeenCalledExactlyOnceWith('/project', 'draft', []);
  });
});
