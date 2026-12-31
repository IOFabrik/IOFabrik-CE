import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const lfs = vi.hoisted(() => ({
  IsLFSInstalled: vi.fn(), IsLFSEnabled: vi.fn(), InitializeLFS: vi.fn(), GetPresetPatterns: vi.fn(),
  GetTrackedPatterns: vi.fn(), TrackPattern: vi.fn(), UntrackPattern: vi.fn(),
}));
vi.mock('../../../../bindings/iofabrik/services/lfsservice', () => lfs);
vi.mock('../../../context', () => ({ useRepo: vi.fn(), useLayout: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { toast } from 'sonner';
import { LargeFilesPanel } from './RepoSettingsPage';

describe('Large files settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    lfs.IsLFSInstalled.mockResolvedValue(true);
    lfs.IsLFSEnabled.mockResolvedValue({ enabled: false, hasError: false });
    lfs.GetPresetPatterns.mockResolvedValue([
      { pattern: '*.ACD', category: 'automation' },
      { pattern: '*.pdf', category: 'automation' },
    ]);
    lfs.GetTrackedPatterns.mockResolvedValue([]);
    lfs.InitializeLFS.mockResolvedValue({ success: true });
    lfs.TrackPattern.mockResolvedValue({ success: true });
  });

  it('names the file types that could not be tracked', async () => {
    lfs.TrackPattern.mockImplementation(async (_repo: string, pattern: string) => ({ success: pattern !== '*.pdf' }));
    await act(async () => { render(<LargeFilesPanel repoPath="/project" onUpdate={vi.fn()} />); });
    fireEvent.click(screen.getByRole('button', { name: '*.ACD' }));
    fireEvent.click(screen.getByRole('button', { name: '*.pdf' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Enable/ })); });
    expect(toast.error).toHaveBeenCalledWith('Git LFS could not track *.pdf. Add these file types again.');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    ['the project settings cannot be read', () => lfs.IsLFSEnabled.mockResolvedValueOnce({ enabled: false, hasError: true, error: 'open .gitattributes' })],
    ['the check fails', () => lfs.IsLFSInstalled.mockRejectedValueOnce(new Error('bridge'))],
  ])('offers another check when %s', async (_case, fail) => {
    fail();
    await act(async () => { render(<LargeFilesPanel repoPath="/project" onUpdate={vi.fn()} />); });
    expect(screen.getByText('Could not check Git LFS')).toBeInTheDocument();
    expect(screen.queryByText(/bridge|open \.gitattributes|Not Installed/)).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check Again' })); });
    expect(screen.getByText('Enable Large File Support')).toBeInTheDocument();
  });
});
