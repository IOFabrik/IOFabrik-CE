import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ChangedFilesTable from './ChangedFilesTable';
import type { FileStatus } from '../../../context';

const file: FileStatus = {
  path: 'C:\\projects\\line\\logic\\valve.L5X',
  name: 'valve.L5X',
  status: 'modified',
};

vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-virtual')>();
  return {
    ...actual,
    useVirtualizer: (options: Parameters<typeof actual.useVirtualizer>[0]) => actual.useVirtualizer({
      ...options,
      observeElementRect: (_instance, callback) => {
        callback({ width: 400, height: 480 });
        return () => {};
      },
    }),
  };
});

function setup(disabled = false, files = [file], showPreviewChanges = false) {
  const callbacks = {
    onOpenDiff: vi.fn(),
    onDiscardFile: vi.fn().mockResolvedValue(undefined),
    onDiscardAll: vi.fn(),
  };
  render(
    <ChangedFilesTable
      files={files}
      showPreviewChanges={showPreviewChanges}
      repoPath="C:/projects/line"
      disabled={disabled}
      {...callbacks}
    />
  );
  return callbacks;
}

describe('changed files table', () => {
  it('shows repository-relative folders and retains review/discard actions', () => {
    const callbacks = setup();
    expect(screen.getByRole('table', { name: 'Changed files' })).toBeInTheDocument();
    expect(screen.getByText('.\\logic\\')).toBeInTheDocument();
    expect(screen.queryByText(/C:\\projects/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View changes: logic/valve.L5X' }));
    expect(callbacks.onOpenDiff).toHaveBeenCalledWith(file);
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes: logic/valve.L5X' }));
    expect(callbacks.onDiscardFile).toHaveBeenCalledWith(file);
    fireEvent.click(screen.getByRole('button', { name: 'Discard all changes' }));
    expect(callbacks.onDiscardAll).toHaveBeenCalledTimes(1);
  });
  it('keeps review available but disables destructive actions during operations', () => {
    setup(true);
    expect(screen.getByRole('button', { name: 'View changes: logic/valve.L5X' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Discard changes: logic/valve.L5X' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard all changes' })).toBeDisabled();
  });

  it('virtualizes expanded preview rows and keeps their file actions', () => {
    const acd: FileStatus = { path: 'line/Mixer.ACD', name: 'Mixer.ACD', status: 'modified' };
    const previews: FileStatus[] = Array.from({ length: 52 }, (_, index) => {
      const name = `Program${index}.xml`;
      return { path: `line/Mixer.preview/${name}`, name, status: 'modified' };
    });
    const callbacks = setup(false, [acd, ...previews], true);
    const table = screen.getByRole('table', { name: 'Changed files' });
    const group = screen.getByRole('button', { name: 'ACD preview changes (52) for line/Mixer.ACD' });
    expect(group).toHaveAttribute('aria-expanded', 'false');
    expect(table).toHaveAttribute('aria-rowcount', '3');

    group.focus();
    fireEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'true');
    expect(group).toHaveFocus();
    expect(table).toHaveAttribute('aria-rowcount', '55');
    fireEvent.click(screen.getByRole('button', { name: `View changes: ${previews[0].path}` }));
    fireEvent.click(screen.getByRole('button', { name: `Discard changes: ${previews[0].path}` }));
    expect(callbacks.onOpenDiff).toHaveBeenCalledWith(previews[0]);
    expect(callbacks.onDiscardFile).toHaveBeenCalledWith(previews[0]);
    expect(screen.queryByRole('button', { name: `View changes: ${previews[51].path}` })).not.toBeInTheDocument();

    fireEvent.click(group);
    expect(table).toHaveAttribute('aria-rowcount', '3');
    expect(screen.queryByRole('button', { name: `View changes: ${previews[0].path}` })).not.toBeInTheDocument();
  });
});
