import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LayoutProvider } from '../../../context';
import { ReviewWorkspace } from './ReviewWorkspace';
import { ReviewFileViewer } from './ReviewFileViewer';
import type { ReviewFile, ReviewSession, ReviewSubject } from './review-state';

describe('shared review apply', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('distinguishes identical files with different permissions in conflict choices and clean results', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const file: ReviewFile = {
      id: 'build.sh', path: 'build.sh', status: 'added', conflicted: true, format: 'text',
      base: { state: 'absent', fingerprint: 'absent' },
      current: { state: 'present', content: 'echo ready', fingerprint: '100644:1234' },
      incoming: { state: 'present', content: 'echo ready', fingerprint: '100755:1234' },
    };
    const session: ReviewSession = {
      subject: { id: 'merge', kind: 'merge', title: 'Merge', description: '', currentBranch: 'main', incomingBranch: 'work', actionLabel: 'Merge', readOnly: false },
      choices: {}, selectedFileId: file.id, view: { comparison: 'diff', mode: 'pretty', rawOpened: false }, checking: false, stale: false, attempt: 1,
    };
    const viewer = (file: ReviewFile) => <LayoutProvider readPersistedSettings={false}>
      <ReviewFileViewer file={file} session={session} onView={vi.fn()} onChoose={vi.fn()} />
    </LayoutProvider>;
    const { rerender } = render(viewer(file));
    const choices = screen.getAllByRole('checkbox', { name: 'Keep this version' });
    expect(choices[0]).toHaveAccessibleDescription('Changes from main Regular file');
    expect(choices[1]).toHaveAccessibleDescription('Changes from work Executable file');
    // Identical pixels cannot show the only change on the surviving side.
    const binary = { base64Data: 'YWJj', mimeType: 'image/png', size: 3 };
    const image = (version: ReviewFile['current']) => version.state === 'present' ? { ...version, binary } : version;
    rerender(viewer({
      ...file, path: 'panel.png', status: 'modified', format: 'binary',
      base: image(file.current), current: image(file.incoming), incoming: file.base,
    }));
    const sides = screen.getAllByRole('checkbox', { name: 'Keep this version' });
    expect(sides[0]).toHaveAccessibleDescription('Changes from main Regular file → Executable file');
    expect(sides[1]).toHaveAccessibleDescription('Changes from work This version deletes the file.');
    rerender(viewer({ ...file, status: 'modified', conflicted: false, base: file.current, merged: file.incoming }));
    expect(screen.getByText('Regular file → Executable file')).toBeVisible();
    expect(screen.getByText('The file contents are unchanged.')).toBeVisible();
  });

  it('uses one final confirmation, prevents duplicate saves, and preserves the review after a failed save', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: false,
      media,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const subject: ReviewSubject = {
      id: 'local-merge',
      kind: 'merge',
      title: 'Review merge into main',
      description: 'Review the saved changes.',
      currentBranch: 'main',
      incomingBranch: 'local-branch',
      actionLabel: 'Merge',
      readOnly: false,
    };
    const evidence = { revision: 'pinned-review', files: [] };
    let rejectApply: ((error: Error) => void) | undefined;
    const onApply = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectApply = reject; }));
    const onReviewRevisionChange = vi.fn();
    render(<LayoutProvider readPersistedSettings={false}>
      <ReviewWorkspace subject={subject} onBack={vi.fn()} loadEvidence={async () => evidence}
        onApply={onApply} onReviewRevisionChange={onReviewRevisionChange}
        renderShell={({ sidebar, main }) => <>{sidebar}{main}</>} />
    </LayoutProvider>);

    await waitFor(() => expect(onReviewRevisionChange).toHaveBeenLastCalledWith(subject.id, evidence.revision));
    const merge = screen.getByRole('button', { name: 'Merge' });
    expect(merge).toBeEnabled();
    fireEvent.click(merge);
    const confirmation = screen.getByRole('alertdialog', { name: 'Merge into main?' });
    expect(within(confirmation).getByText('Save the reviewed changes from local-branch as one local commit.')).toBeVisible();
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Back to review' }));
    expect(onApply).not.toHaveBeenCalled();

    fireEvent.click(merge);
    const confirm = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Merge' });
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ evidence, choices: {} }));

    rejectApply?.(new Error('Save failed.'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Save failed.');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('region', { name: subject.title })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Merge' })).toBeEnabled();
  });
});
