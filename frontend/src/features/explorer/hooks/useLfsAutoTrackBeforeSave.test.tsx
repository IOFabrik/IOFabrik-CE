import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  GetTrackedPatterns: vi.fn(), TrackPattern: vi.fn(),
}));
vi.mock('../../../../bindings/iofabrik/services/lfsservice', () => mocks);
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useLfsAutoTrackBeforeSave } from './useLfsAutoTrackBeforeSave';
import LFSAutoTrackModal from '../components/LFSAutoTrackModal';

function DialogHarness({ save }: { save: () => Promise<boolean> }) {
  const flow = useLfsAutoTrackBeforeSave({
    repoPath: '/first', changedFiles: [{ path: 'Controller.ACD', name: 'Controller.ACD', status: 'untracked' }],
  });
  return <>
    <button onClick={() => void flow.runBeforeSave(save)}>Start Save</button>
    <LFSAutoTrackModal
      open={flow.modalOpen}
      candidates={flow.candidates}
      selectedFilePaths={flow.selectedFilePaths}
      isApplying={flow.isApplying}
      onOpenChange={open => { if (!open) flow.cancelModal(); }}
      onToggleFile={flow.toggleCandidate}
      onToggleSelectAll={flow.toggleSelectAll}
      onConfirm={flow.confirmAndContinue}
    />
  </>;
}

function harness() {
  return renderHook(({ repoPath }) => useLfsAutoTrackBeforeSave({
    repoPath, changedFiles: [{ path: 'Controller.ACD', name: 'Controller.ACD', status: 'untracked' }],
  }), { initialProps: { repoPath: '/first' } });
}

describe('Automatic file tracking before Save', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.GetTrackedPatterns.mockResolvedValue([]);
    mocks.TrackPattern.mockResolvedValue({ success: true });
  });

  it('prepares and confirms tracking without any default-selection dependency', async () => {
    const { result } = harness();
    const save = vi.fn().mockResolvedValue(true);
    await act(async () => { await result.current.runBeforeSave(save); });
    expect(result.current.modalOpen).toBe(true);
    await act(async () => { await Promise.all([result.current.confirmAndContinue(), result.current.confirmAndContinue()]); });
    expect(mocks.TrackPattern).toHaveBeenCalledExactlyOnceWith('/first', '*.acd');
    expect(save).toHaveBeenCalledExactlyOnceWith(['.gitattributes']);
  });

  it('cancels pending tracking and Save when switching projects', async () => {
    const { result, rerender } = harness();
    const save = vi.fn();
    await act(async () => { await result.current.runBeforeSave(save); });
    rerender({ repoPath: '/second' });
    await act(async () => { await result.current.confirmAndContinue(); });
    expect(result.current.modalOpen).toBe(false);
    expect(mocks.TrackPattern).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('does not reopen a cancelled request after pattern discovery finishes', async () => {
    let finish!: (value: string[]) => void;
    mocks.GetTrackedPatterns.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result } = harness();
    const save = vi.fn();
    let preparing!: Promise<void>;
    act(() => { preparing = result.current.runBeforeSave(save); });
    act(() => { result.current.cancelModal(); });
    await act(async () => { finish([]); await preparing; });
    expect(result.current.modalOpen).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps failed tracking retryable without saving', async () => {
    const { result } = harness();
    const save = vi.fn().mockResolvedValue(true);
    await act(async () => { await result.current.runBeforeSave(save); });
    mocks.TrackPattern.mockResolvedValueOnce({ success: false, error: 'Try again.' });
    await act(async () => { await result.current.confirmAndContinue(); });
    expect(result.current.modalOpen).toBe(true);
    expect(save).not.toHaveBeenCalled();
    await act(async () => { await result.current.confirmAndContinue(); });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('does not save after a project switch during an already-confirmed tracking write', async () => {
    const { result, rerender } = harness();
    const save = vi.fn().mockResolvedValue(true);
    await act(async () => { await result.current.runBeforeSave(save); });
    let finish!: (value: { success: boolean }) => void;
    mocks.TrackPattern.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let confirming!: Promise<void>;
    act(() => { confirming = result.current.confirmAndContinue(); });
    rerender({ repoPath: '/second' });
    await act(async () => { finish({ success: true }); await confirming; });
    expect(save).not.toHaveBeenCalled();
    expect(result.current.modalOpen).toBe(false);
  });

  it('saves once when the real dialog is confirmed twice', async () => {
    const save = vi.fn().mockResolvedValue(true);
    render(<DialogHarness save={save} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start Save' })); });
    let finish!: (value: { success: boolean }) => void;
    mocks.TrackPattern.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const confirm = screen.getByRole('button', { name: 'Remember & Save' });
    await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm); });
    await act(async () => { finish({ success: true }); });
    expect(mocks.TrackPattern).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('does not let an old tracking completion consume a replacement Save', async () => {
    const { result } = harness();
    const save = vi.fn().mockResolvedValue(true);
    await act(async () => { await result.current.runBeforeSave(save); });
    let finish!: (value: { success: boolean }) => void;
    mocks.TrackPattern.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let confirming!: Promise<void>;
    act(() => { confirming = result.current.confirmAndContinue(); });
    act(() => { result.current.cancelModal(); });
    await act(async () => { await result.current.runBeforeSave(save); });
    await act(async () => { finish({ success: true }); await confirming; });
    expect(result.current.modalOpen).toBe(true);
    expect(save).not.toHaveBeenCalled();
    await act(async () => { await result.current.confirmAndContinue(); });
    expect(save).toHaveBeenCalledTimes(1);
  });
});
