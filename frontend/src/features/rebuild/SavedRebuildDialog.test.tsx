import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { SavedRebuildDialog } from './SavedRebuildDialog';

const mocks = vi.hoisted(() => ({
  plan: vi.fn(), save: vi.fn(), success: vi.fn(), error: vi.fn(),
  repo: { repoPath: '/project', rebuildingACD: 'Lines/Filler.ACD' as string | null, repoStatus: {}, ldsdkEnabled: true, rebuildACD: vi.fn(), refreshAll: vi.fn() },
}));
vi.mock('../../../bindings/iofabrik/services/gitservice', () => ({ PlanSavedRebuild: mocks.plan, SaveRebuiltACD: mocks.save }));
vi.mock('../../../bindings/iofabrik/services/previewgenerationservice', () => ({
  BuildACD: async () => ({ success: true, unchecked: [] }), OpenBuiltACD: async () => ({ success: true }),
}));
vi.mock('../../context', () => ({ useRepo: () => mocks.repo }));
vi.mock('../../shared/runtime/events', () => ({ onEvent: () => () => {} }));
vi.mock('../../shared/runtime/window', () => ({ isWindowsDesktop: () => true }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));

const plan = { success: true, tree: 'merged', projects: [{ project: 'Lines/Filler.ACD', inGit: true, mentions: [], unchecked: ['missingFiles', 'newerACD'] }] };
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const verify = async () => {
  await press('Rebuild ACD');
  await press('Open copy in Studio 5000');
};

beforeEach(() => {
  mocks.plan.mockReset().mockResolvedValue(plan);
  mocks.save.mockReset();
  mocks.repo.rebuildACD.mockReset();
  mocks.repo.repoStatus = {};
});

it('saves the verified ACD and keeps the window open after a failed save', async () => {
  await act(async () => { render(<SavedRebuildDialog />); });
  await verify();
  expect(screen.getByText('Not fully verified')).toBeVisible();
  expect(screen.getByText(/cannot prove that no file is missing/)).toBeVisible();
  expect(screen.getByText(/does not contain its latest changes/)).toBeVisible();
  mocks.save.mockResolvedValueOnce({ success: false, error: 'Close it in Studio 5000, then try again.' });
  await press('Yes, I verified it');
  expect(screen.getByRole('alert')).toHaveTextContent('Close it in Studio 5000');
  expect(mocks.repo.rebuildACD).not.toHaveBeenCalled();
  mocks.save.mockResolvedValueOnce({ success: true, message: 'Rebuilt Filler.ACD saved.' });
  await press('Yes, I verified it');
  expect(mocks.save).toHaveBeenLastCalledWith('/project', 'merged', 'Lines/Filler.ACD');
  expect(mocks.success).toHaveBeenCalledWith('Rebuilt Filler.ACD saved.');
  expect(mocks.repo.rebuildACD).toHaveBeenCalledWith(null);
});

it('marks the built ACD as outdated when the project changes', async () => {
  const view = render(<SavedRebuildDialog />);
  await act(async () => {});
  await verify();
  mocks.plan.mockResolvedValue({ ...plan, tree: 'changed' });
  mocks.repo.repoStatus = {};
  await act(async () => { view.rerender(<SavedRebuildDialog />); });
  expect(screen.getByText(/this ACD is outdated/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Yes, I verified it' })).toBeDisabled();
});

it('checks the project again after a failed save', async () => {
  const view = render(<SavedRebuildDialog />);
  await act(async () => {});
  await verify();
  // The save changes project files, and the check that follows finds the project in use.
  let finish = (_: unknown): void => {};
  mocks.save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await press('Yes, I verified it');
  mocks.plan.mockResolvedValueOnce({ success: false, error: 'Another operation is using this project.' });
  mocks.repo.repoStatus = {};
  await act(async () => { view.rerender(<SavedRebuildDialog />); });
  let answer = (_: unknown): void => {};
  mocks.plan.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  await act(async () => { finish({ success: false, error: 'Close Filler.ACD in all programs.' }); });
  expect(screen.getByRole('alert')).toHaveTextContent('Close Filler.ACD in all programs.');
  expect(screen.queryByText(/Another operation/)).not.toBeInTheDocument();
  await act(async () => { answer({ success: false, error: 'Save or discard your changes.' }); });
  expect(screen.getByText('Save or discard your changes.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Yes, I verified it' })).toBeDisabled();
});

it('opens although the project refreshes during the check', async () => {
  const answers: Array<(value: object) => void> = [];
  mocks.plan.mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
  const view = render(<SavedRebuildDialog />);
  const refresh = () => { mocks.repo.repoStatus = {}; return act(async () => { view.rerender(<SavedRebuildDialog />); }); };
  await refresh();
  await refresh();
  expect(answers).toHaveLength(1);
  await act(async () => { answers[0](plan); });
  expect(screen.getByRole('button', { name: 'Rebuild ACD' })).toBeVisible();
  // The refreshes during the first check still need one more check.
  expect(answers).toHaveLength(2);
  await act(async () => { answers[1]({ ...plan, tree: 'changed' }); });
  expect(screen.getByText(/this ACD is outdated/)).toBeVisible();
  expect(answers).toHaveLength(2);
});

it('explains why a rebuild cannot start', async () => {
  mocks.plan.mockResolvedValue({ success: false, error: 'Save or discard your changes.' });
  await act(async () => { render(<SavedRebuildDialog />); });
  expect(mocks.error).toHaveBeenCalledWith('Save or discard your changes.');
  expect(mocks.repo.rebuildACD).toHaveBeenCalledWith(null);
});
