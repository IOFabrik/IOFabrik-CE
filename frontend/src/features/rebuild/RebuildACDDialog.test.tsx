import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RebuildACDDialog } from './RebuildACDDialog';

const mocks = vi.hoisted(() => ({ BuildACD: vi.fn(), OpenBuiltACD: vi.fn(), onEvent: vi.fn(), windows: vi.fn() }));
vi.mock('../../../bindings/iofabrik/services/previewgenerationservice', () => ({ BuildACD: mocks.BuildACD, OpenBuiltACD: mocks.OpenBuiltACD }));
vi.mock('../../context', () => ({ useRepo: () => ({ ldsdkEnabled: true }) }));
vi.mock('../../shared/runtime/events', () => ({ onEvent: mocks.onEvent }));
vi.mock('../../shared/runtime/window', () => ({ isWindowsDesktop: mocks.windows }));

const project = { project: 'Lines/Filler.ACD', inGit: true, mentions: [], unchecked: [] };
const onSave = vi.fn();
const onClose = vi.fn();
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

function show(projects: object[] = [project], props: object = {}) {
  return render(<RebuildACDDialog repoPath="/project" plan={{ success: true, tree: 'merged', projects } as never} reason="Both branches changed this project."
    skip={{ label: 'Merge without ACD', note: () => 'main keeps its ACD.' }} closeLabel="Back to review" saving={false}
    onSave={onSave} onClose={onClose} {...props} />);
}

describe('rebuild an ACD', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.windows.mockReturnValue(true);
    mocks.onEvent.mockReturnValue(() => {});
    mocks.OpenBuiltACD.mockResolvedValue({ success: true });
    mocks.BuildACD.mockResolvedValue({ success: true, unchecked: [] });
  });

  it('shows progress for its own build and requires the copy to be opened', async () => {
    let finish!: (result: object) => void;
    let report!: (event: object) => void;
    mocks.BuildACD.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    mocks.onEvent.mockImplementation((_name, handler) => { report = handler; return () => {}; });
    show();
    await press('Rebuild ACD');
    const operationId = mocks.BuildACD.mock.calls[0][3];
    act(() => report({ data: { operationId: 'another', message: 'Unrelated preview' } }));
    act(() => report({ data: { operationId, message: 'Building the ACD with Logix Designer…' } }));
    expect(screen.getByRole('status')).toHaveTextContent('Building the ACD with Logix Designer…');
    // The build goes on, so closing the dialog would only hide it.
    fireEvent.keyDown(document, { key: 'Escape' });
    await press('Back to review');
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish({ success: true, unchecked: ['safetyLock', 'RSLogix5000Content/Programs/Main.xml'] }));
    expect(screen.getByText('Not fully verified')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Back to review' })).toBeEnabled();
    expect(screen.getByText('Safety lock and safety signature')).toBeVisible();
    expect(screen.getByText('Programs/Main.xml')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Yes, I verified it' })).toBeDisabled();
    mocks.OpenBuiltACD.mockResolvedValueOnce({ success: false, error: 'Studio 5000 could not open the copy.' });
    await press('Open copy in Studio 5000');
    expect(screen.getByRole('alert')).toHaveTextContent('could not open the copy');
    expect(screen.getByRole('button', { name: 'Yes, I verified it' })).toBeDisabled();
    await press('Open copy in Studio 5000');
    await press('Yes, I verified it');
    expect(onSave).toHaveBeenCalledExactlyOnceWith(['Lines/Filler.ACD']);
  });

  it('offers no file after a failed build and still continues without the ACD', async () => {
    mocks.BuildACD.mockResolvedValue({ success: false, error: 'The new ACD does not match the merged files.', differences: ['RSLogix5000Content/Tags/Speed.xml'] });
    show();
    await press('Rebuild ACD');
    expect(screen.getByText('The new ACD does not match the merged files.')).toBeVisible();
    expect(screen.getByText('Tags/Speed.xml')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open copy in Studio 5000' })).toBeNull();
    await press('Merge without ACD');
    expect(onSave).toHaveBeenCalledExactlyOnceWith([]);
  });

  it('builds and confirms several projects one at a time', async () => {
    show([project, { ...project, project: 'Lines/Capper.ACD' }, { ...project, project: 'Lines/Labeler.ACD' }]);
    await press('Merge without ACD');
    for (const name of ['Capper', 'Labeler']) {
      expect(screen.getByRole('heading')).toHaveTextContent(`Rebuild ${name}.ACD?`);
      expect(onSave).not.toHaveBeenCalled();
      await press('Rebuild ACD');
      expect(mocks.BuildACD).toHaveBeenLastCalledWith('/project', 'merged', `Lines/${name}.ACD`, expect.any(String));
      await press('Open copy in Studio 5000');
      await press('Yes, I verified it');
    }
    expect(onSave).toHaveBeenCalledExactlyOnceWith(['Lines/Capper.ACD', 'Lines/Labeler.ACD']);
  });

  it('explains why a project cannot be rebuilt here', () => {
    const { unmount } = show([{ ...project, blocked: 'The preview of Filler.ACD on main does not match its ACD.' }]);
    expect(screen.getByRole('status')).toHaveTextContent('does not match its ACD');
    expect(screen.queryByRole('button', { name: 'Rebuild ACD' })).toBeNull();
    unmount();
    mocks.windows.mockReturnValue(false);
    show();
    expect(screen.getByRole('status')).toHaveTextContent('requires Windows');
    expect(screen.queryByRole('button', { name: 'Rebuild ACD' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Merge without ACD' })).toBeEnabled();
  });

  it('warns about deleted names and stops when the review changes', async () => {
    const mentions = [{ name: 'OldTimer', files: ['Programs/Main/Routine.xml'] }];
    const { rerender } = show([{ ...project, mentions }]);
    expect(screen.getByRole('listitem')).toHaveTextContent('OldTimer in Programs/Main/Routine.xml');
    await press('Rebuild ACD');
    expect(screen.getByText('Verified')).toBeVisible();
    expect(screen.getByRole('listitem')).toHaveTextContent('OldTimer in Programs/Main/Routine.xml');
    await press('Open copy in Studio 5000');
    rerender(<RebuildACDDialog repoPath="/project" plan={{ success: true, tree: 'merged', projects: [project] } as never} reason=""
      skip={{ label: 'Merge without ACD', note: () => '' }} closeLabel="Back to review" saving={false}
      blockedReason="Refresh the review before applying changes." onSave={onSave} onClose={onClose} />);
    expect(screen.getByRole('button', { name: 'Yes, I verified it' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Merge without ACD' })).toBeDisabled();
    await press('Back to review');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
