import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationSessionSnapshot, SessionReview } from '../../../../bindings/iofabrik/services/models';
import SessionConflictResolver from './SessionConflictResolver';
import { IntegrationSessionProvider, useIntegrationSession } from '../context/IntegrationSessionContext';

const api = vi.hoisted(() => ({
  GetProjectSession: vi.fn(), SaveSessionChoice: vi.fn(), CaptureFileComparison: vi.fn(), ReadChangeRequestMedia: vi.fn(),
  FinishSession: vi.fn(), CancelSession: vi.fn(), ShareSession: vi.fn(), CaptureACDComparison: vi.fn(),
  PlanSessionRebuild: vi.fn(), FinishRebuiltSession: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/integrationsessionservice', () => api);
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => api);
vi.mock('../../../../bindings/iofabrik/services/previewgenerationservice', () => ({
  BuildACD: async () => ({ success: true, unchecked: [] }), OpenBuiltACD: async () => ({ success: true }),
}));
vi.mock('../../../shared/runtime/window', async original => ({ ...await original<object>(), isWindowsDesktop: () => true }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => () => {} }));
vi.mock('../../../context', () => ({
  useRepo: () => ({ repoPath: '/project', ldsdkEnabled: true, refreshAll: async () => {} }),
  useLayout: () => ({ sidebarCollapsed: false, setSidebarCollapsed: vi.fn() }),
}));
vi.mock('../../../viewers/components/shared/DiffRenderer', () => ({
  DiffRenderer: ({ fileDiff, displayMode, onRawOpened, capture }: {
    capture?: { kind: string; value: { fileDiffs: { file: { path: string } }[] } };
    fileDiff?: { rawDiff: string }; displayMode?: string; onRawOpened?: () => void;
  }) => capture?.kind === 'acd' ? <p>{displayMode} {capture.value.fileDiffs[0].file.path}</p>
    : displayMode === 'raw' ? <button onClick={onRawOpened}>Read raw</button> : <p>{fileDiff?.rawDiff}</p>,
}));
vi.mock('../../../viewers/components/text/CodeMirrorTextViewer', () => ({
  default: ({ content }: { content: string }) => <pre>{content}</pre>,
}));

const side = (ref: string) => ({ state: 'present', ref, path: '', fingerprint: ref, mode: '100644' });
const shared = { path: 'a.txt', conflicted: true, base: side('base'), current: side('one'), incoming: side('two') };
const clean = { ...shared, conflicted: false, path: 'clean.txt', merged: side('tree') };
const review = { revision: 'stamp', selectedPath: 'a.txt', files: [shared, clean], draft: true };

function snapshot(data: Partial<SessionReview>, updateKind = 'default-sync') {
  const review = new SessionReview(data);
  const outstanding = review.files.filter(item => item.conflicted && !item.choice).length;
  const session = new IntegrationSessionSnapshot({
    sessionId: 'abc', updateKind, state: outstanding ? 'needs-decisions' : 'ready',
    review, outstanding, canChoose: review.draft && !review.error,
    canFinish: !review.error && !review.restoreOnly && outstanding === 0,
    cancelAction: review.ended ? 'ended' : review.draft ? 'draft' : review.error ? '' : 'restore',
    sourceBranch: 'release', targetBranch: 'release', upstream: 'company/release',
    shareDestination: updateKind === 'restore' ? '' : 'company/release',
  });
  api.GetProjectSession.mockResolvedValue(session);
  return session;
}

function Resolver() {
  const { session } = useIntegrationSession();
  return session && <SessionConflictResolver session={session} renderShell={(sidebar, main) => <>{sidebar}{main}</>} />;
}

function display() {
  render(<IntegrationSessionProvider><Resolver /></IntegrationSessionProvider>);
}

describe('Session file review', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    snapshot(review);
    api.SaveSessionChoice.mockImplementation(async (_id, _revision, path, choice) => {
      snapshot({ ...review, selectedPath: path, files: review.files.map(file =>
        file.path === path && choice !== 'select' ? { ...file, choice } : file) });
      return { success: true };
    });
    api.CaptureFileComparison.mockImplementation((_repo, request) => ({
      cancelOn: () => Promise.resolve({
        oldRevision: { state: 'present', path: request.oldPath, content: request.oldRef },
        newRevision: { state: 'present', path: request.path, content: request.newRef === 'tree' ? 'Local and shared edits' : request.newRef },
        fileDiff: { rawDiff: request.oldRef + ' to ' + request.newRef },
      }),
    }));
    api.FinishSession.mockResolvedValue({ success: true, message: 'Saved' });
    api.CancelSession.mockResolvedValue({ success: true, message: 'Restored' });
    api.PlanSessionRebuild.mockResolvedValue({ success: true, tree: 'merged', projects: [] });
  });

  it('uses the same base twice and persists reversible choices before an explicit local save', async () => {
    display();
    expect(await screen.findByText('base to one')).toBeInTheDocument();
    expect(screen.getByText('base to two')).toBeInTheDocument();
    expect(screen.getByText('Changes from company/release')).toBeInTheDocument();
    expect(api.CaptureFileComparison.mock.calls.map(call => call[1])).toEqual([
      expect.objectContaining({ kind: 'local-merge', oldRef: 'base', newRef: 'one' }),
      expect.objectContaining({ kind: 'local-merge', oldRef: 'base', newRef: 'two' }),
    ]);
    expect(screen.queryByRole('button', { name: 'Merged Preview' })).not.toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save locally' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    await waitFor(() => expect(save).toBeEnabled());
    expect(api.SaveSessionChoice).toHaveBeenCalledWith('abc', 'stamp', 'a.txt', 'incoming', '');
    expect(api.FinishSession).not.toHaveBeenCalled();
    fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
    await waitFor(() => expect(api.SaveSessionChoice).toHaveBeenLastCalledWith('abc', 'stamp', 'a.txt', '', 'incoming'));
    await waitFor(() => expect(save).toBeDisabled());
    fireEvent.click((await screen.findAllByRole('checkbox'))[0]);
    await waitFor(() => expect(save).toBeEnabled());
    await act(async () => { fireEvent.click(save); });
    expect(api.FinishSession).toHaveBeenCalledExactlyOnceWith('abc', 'current');
  });

  it('rechecks a lost choice reply and restores the saved decision without replaying it', async () => {
    api.SaveSessionChoice.mockImplementationOnce(async () => {
      snapshot({ ...review, files: [{ ...shared, choice: 'incoming' }, clean] });
      throw new Error('reply lost');
    });
    display();
    fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save locally' })).toBeEnabled());
    expect((await screen.findAllByRole('checkbox'))[1]).toBeChecked();
    expect(api.GetProjectSession).toHaveBeenCalledTimes(2);
    expect(api.SaveSessionChoice).toHaveBeenCalledOnce();
    expect(api.FinishSession).not.toHaveBeenCalled();
  });

  it.each(['default-sync', 'restore'])('keeps controller and XML choices independent in %s', async kind => {
    const controller = { ...shared, path: 'Mixer.ACD', choice: 'current' };
    const xml = { ...shared, path: 'Mixer.preview/RSLogix5000Content/A.xml' };
    const other = { ...clean, path: 'Mixer.preview/RSLogix5000Content/B.xml' };
    const draft = { ...review, selectedPath: xml.path, files: [controller, xml, other] };
    snapshot(draft, kind);
    api.SaveSessionChoice.mockImplementationOnce(async () => {
      snapshot({ ...draft, files: [controller, { ...xml, choice: 'incoming' }, other] }, kind);
      return { success: true };
    });
    display();
    const save = await screen.findByRole('button', { name: kind === 'restore' ? 'Save restore' : 'Save locally' });
    expect(save).toBeDisabled();
    expect(screen.getByTitle(controller.path)).toHaveTextContent('Choice saved');
    expect(screen.getByTitle(xml.path)).toHaveTextContent('Conflict');
    expect(screen.getByTitle(other.path)).not.toHaveTextContent('Conflict');
    fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
    await waitFor(() => expect(save).toBeEnabled());
    expect(api.SaveSessionChoice).toHaveBeenCalledExactlyOnceWith('abc', 'stamp', xml.path, 'incoming', '');
    await act(async () => { fireEvent.click(save); });
    expect(api.FinishSession).toHaveBeenCalledExactlyOnceWith('abc', 'current', 'incoming');
  });

  it('waits for the ACD decision before it saves a Sync without conflicts', async () => {
    const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    const merged = { ...clean, path: 'Mixer.preview/RSLogix5000Content/A.xml' };
    snapshot({ ...review, selectedPath: merged.path, files: [merged] });
    const rebuild = { success: true, tree: 'merged', projects: [{ project: 'Mixer.ACD', inGit: true, mentions: [], unchecked: [] }] };
    api.PlanSessionRebuild.mockResolvedValue(rebuild);
    api.FinishRebuiltSession.mockResolvedValueOnce({ success: false, error: 'Mixer.ACD is open in another program.' })
      .mockResolvedValueOnce({ success: true, message: 'Saved' });
    display();
    await screen.findByRole('button', { name: 'Save locally' });
    await press('Save locally');
    expect(api.PlanSessionRebuild).toHaveBeenCalledExactlyOnceWith('abc');
    expect(screen.getByRole('button', { name: 'Merge without ACD' })).toBeEnabled();
    expect(api.FinishSession).not.toHaveBeenCalled();
    await press('Rebuild ACD');
    await press('Open copy in Studio 5000');
    await press('Yes, I verified it');
    expect(within(screen.getByRole('alertdialog')).getByRole('alert')).toHaveTextContent('open in another program');
    await press('Yes, I verified it');
    expect(api.FinishRebuiltSession).toHaveBeenLastCalledWith('abc', ['Mixer.ACD']);
    expect(api.FinishRebuiltSession).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await press('Save locally');
    await press('Merge without ACD');
    expect(api.FinishSession).toHaveBeenCalledExactlyOnceWith('abc');
  });

  it('still saves when the projects cannot be checked', async () => {
    const merged = { ...clean, path: 'Mixer.preview/RSLogix5000Content/A.xml' };
    snapshot({ ...review, selectedPath: merged.path, files: [merged] });
    api.PlanSessionRebuild.mockResolvedValue({ success: false, tree: 'merged', error: 'The merged projects could not be checked.' });
    display();
    const save = await screen.findByRole('button', { name: 'Save locally' });
    const answer = async (name: string) => {
      await act(async () => { fireEvent.click(save); });
      const dialog = within(screen.getByRole('alertdialog'));
      expect(dialog.getByText(/The merged projects could not be checked/)).toBeVisible();
      await act(async () => { fireEvent.click(dialog.getByRole('button', { name })); });
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    };
    await answer('Keep reviewing');
    expect(api.FinishSession).not.toHaveBeenCalled();
    await answer('Save locally');
    expect(api.FinishSession).toHaveBeenCalledExactlyOnceWith('abc');
  });

  it('offers no save when the review itself cannot be read', async () => {
    const merged = { ...clean, path: 'Mixer.preview/RSLogix5000Content/A.xml' };
    snapshot({ ...review, selectedPath: merged.path, files: [merged] });
    api.PlanSessionRebuild.mockResolvedValue({ success: false, tree: '', error: 'The project changed outside this review.' });
    display();
    const save = await screen.findByRole('button', { name: 'Save locally' });
    await act(async () => { fireEvent.click(save); });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(await screen.findByText('The project changed outside this review.')).toBeVisible();
    expect(api.FinishSession).not.toHaveBeenCalled();
  });

  it('asks about the ACD when the shared branch changed only that file', async () => {
    const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    const acd = { ...clean, path: 'Mixer.ACD' };
    snapshot({ ...review, selectedPath: acd.path, files: [acd] });
    const blocked = 'Mixer.ACD on origin/main does not match its project files.';
    api.PlanSessionRebuild.mockResolvedValue({ success: true, tree: 'merged', projects: [{ project: 'Mixer.ACD', inGit: true, blocked, mentions: [], unchecked: [] }] });
    display();
    await screen.findByRole('button', { name: 'Save locally' });
    await press('Save locally');
    expect(api.FinishSession).not.toHaveBeenCalled();
    expect(within(screen.getByRole('alertdialog')).getByText(blocked)).toBeVisible();
  });

  it('closes the ACD decision when a stopped save already fixed its files', async () => {
    const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    const merged = { ...clean, path: 'Mixer.preview/RSLogix5000Content/A.xml' };
    const files = { ...review, selectedPath: merged.path, files: [merged] };
    snapshot(files);
    api.PlanSessionRebuild.mockResolvedValueOnce({ success: true, tree: 'merged', projects: [{ project: 'Mixer.ACD', inGit: true, mentions: [], unchecked: [] }] });
    api.FinishSession.mockImplementationOnce(async () => {
      snapshot(files).hasResult = true;
      return { success: false, error: 'A project check stopped Sync.' };
    });
    display();
    await screen.findByRole('button', { name: 'Save locally' });
    await press('Save locally');
    await press('Merge without ACD');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('A project check stopped Sync.');
    await press('Save locally');
    expect(api.FinishSession).toHaveBeenCalledTimes(2);
  });

  it('blocks saving until an unconfirmed choice can be checked', async () => {
    display();
    await screen.findByText('base to one');
    api.SaveSessionChoice.mockRejectedValueOnce(new Error('reply lost'));
    api.GetProjectSession.mockRejectedValueOnce(new Error('read failed'));
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the project review');
    expect(screen.getByRole('button', { name: 'Save locally' })).toBeDisabled();
    (await screen.findAllByRole('checkbox')).forEach(box => expect(box).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Refresh review' }));
    expect(api.GetProjectSession).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect((await screen.findAllByRole('checkbox'))[1]).toBeEnabled();
    expect(api.SaveSessionChoice).toHaveBeenCalledOnce();
  });

  it('restores the selected clean file, previews the prepared result and confirms cancellation', async () => {
    snapshot({ ...review, selectedPath: 'clean.txt', files: [{ ...shared, choice: 'current' }, review.files[1]] });
    display();
    await screen.findByText('one to tree');
    expect(api.CaptureFileComparison).toHaveBeenCalledExactlyOnceWith('/project',
      expect.objectContaining({ kind: 'local-merge', oldRef: 'one', newRef: 'tree', path: 'clean.txt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    expect(await screen.findByText('Local and shared edits')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save locally' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));
    expect(api.CancelSession).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel Sync' }));
    expect(api.CancelSession).toHaveBeenCalledWith('abc', 'draft', 'current');
    expect(api.FinishSession).not.toHaveBeenCalled();
  });

  it('asks for one explicit local save even for a clean restore', async () => {
    snapshot({ ...review, selectedPath: clean.path, files: [clean] }, 'restore');
    display();
    await screen.findByText('one to tree');
    expect(screen.queryByText(/Share with/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel restore' })).toBeEnabled();
    expect(api.FinishSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save restore' }));
    expect(api.FinishSession).toHaveBeenCalledExactlyOnceWith('abc');
    expect(api.ShareSession).not.toHaveBeenCalled();
  });

  it('offers only cancellation if restoring the original files was interrupted', async () => {
    snapshot({ files: [], restoreOnly: true }, 'restore');
    display();
    expect(await screen.findByText(/Cancellation stopped/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save restore' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel restore' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel restore' }));
    expect(api.CancelSession).toHaveBeenCalledWith('abc', 'restore');
  });

  it('only offers confirmed restoration after an interrupted fast-forward', async () => {
    snapshot({ files: [], restoreOnly: true });
    display();
    expect(await screen.findByText(/Sync stopped while updating files/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save locally' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));
    expect(api.CancelSession).not.toHaveBeenCalled();
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText(/Restore release to its state/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel Sync' }));
    expect(api.CancelSession).toHaveBeenCalledWith('abc', 'restore');
    expect(api.FinishSession).not.toHaveBeenCalled();
  });

  it('identifies differing executable permissions even for identical content', async () => {
    snapshot({ ...review, files: [{ ...shared,
      current: { ...shared.current, mode: '100644' }, incoming: { ...shared.current, mode: '100755' },
    }] });
    display();
    const current = await screen.findByRole('region', { name: 'Changes from release' });
    const incoming = screen.getByRole('region', { name: 'Changes from company/release' });
    expect(within(current).getByText('Regular file')).toBeInTheDocument();
    expect(within(incoming).getByText('Executable file')).toBeInTheDocument();
  });

  it('keeps regenerated preview changes visible when only the controller permissions changed', async () => {
    const path = 'Pump.ACD';
    const file = { ...clean, path, merged: { ...clean.merged, fingerprint: clean.current.fingerprint, mode: '100755' } };
    snapshot({ ...review, selectedPath: path, files: [file] }, 'restore');
    const preview = { previewPath: 'Pump.preview' };
    const xml = { path: 'Pump.preview/RSLogix5000Content/Controller.xml', state: 'present' };
    api.CaptureACDComparison.mockReturnValue({ cancelOn: async () => ({
      oldRevision: preview, newRevision: preview,
      fileDiffs: [{ file: { path: xml.path }, oldRevision: xml, newRevision: xml, fileDiff: {} }],
    }) });
    display();
    expect(await screen.findByText('Regular file → Executable file')).toBeVisible();
    expect(await screen.findByText(`pretty ${xml.path}`)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByText(`raw ${xml.path}`)).toBeVisible();
  });

  it.each(['merged', 'verified'])('marks only merged project files that no ACD contains: %s', async status => {
    const path = 'Pump.preview/RSLogix5000Content/Tags/Speed.xml';
    snapshot({ ...review, selectedPath: path, files: [{ ...clean, path }] });
    const preview = { previewPath: 'Pump.preview', state: 'present', status: 'verified', error: '' };
    const xml = { path, state: 'present' };
    api.CaptureACDComparison.mockReturnValue({ cancelOn: async () => ({
      oldRevision: preview, newRevision: { ...preview, status, error: status === 'merged' ? 'Not checked against an ACD yet.' : '' },
      fileDiffs: [{ file: { path }, oldRevision: xml, newRevision: xml, fileDiff: {} }],
    }) });
    display();
    expect(await screen.findByText(`pretty ${path}`)).toBeVisible();
    expect(screen.queryAllByText('Not checked against an ACD yet.')).toHaveLength(status === 'merged' ? 1 : 0);
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.queryAllByText('Not checked against an ACD yet.')).toHaveLength(status === 'merged' ? 1 : 0);
  });

  it('requires a separate Raw review when refresh switches PLC files', async () => {
    const files = ['A.L5X', 'B.L5X'].map(path => ({ ...shared, path }));
    snapshot({ ...review, selectedPath: 'A.L5X', files });
    display();
    fireEvent.click(await screen.findByRole('button', { name: 'Raw' }));
    screen.getAllByRole('button', { name: 'Read raw' }).forEach(button => fireEvent.click(button));
    await waitFor(() => expect(screen.getAllByRole('checkbox')[0]).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    snapshot({ ...review, selectedPath: 'B.L5X', files });
    fireEvent.focus(window);
    await screen.findByRole('button', { name: /B.L5X/, current: true });
    const boxes = await screen.findAllByRole('checkbox');
    boxes.forEach(box => expect(box).toBeDisabled());
  });

  it('captures each side of a rename at its original path', async () => {
    const renamed = { ...shared, path: 'new.txt', base: { ...shared.base, path: 'old.txt' },
      current: { ...shared.current, path: 'new.txt' }, incoming: { ...shared.incoming, path: 'old.txt' } };
    snapshot({ ...review, selectedPath: 'new.txt', files: [renamed] });
    display();
    expect(await screen.findByText('old.txt → new.txt')).toBeInTheDocument();
    expect(screen.getByText('Modified old.txt')).toBeInTheDocument();
    expect(api.CaptureFileComparison.mock.calls.map(call => call[1])).toEqual([
      expect.objectContaining({ oldPath: 'old.txt', path: 'new.txt', status: 'renamed' }),
      expect.objectContaining({ oldPath: 'old.txt', path: 'old.txt', status: 'modified' }),
    ]);
  });

  it('uses the captured media versions for an image and disables an unavailable side', async () => {
    const file = { ...shared, path: 'panel.png', incoming: { ...shared.incoming, state: 'unavailable' } };
    snapshot({ ...review, selectedPath: file.path, files: [file] });
    api.ReadChangeRequestMedia.mockResolvedValue({ success: true, mimeType: 'image/png', data: 'YQ==', size: 1 });
    display();
    const [current, incoming] = await screen.findAllByRole('checkbox');
    expect(api.ReadChangeRequestMedia.mock.calls).toEqual([
      ['/project', 'base', 'panel.png'], ['/project', 'one', 'panel.png'],
    ]);
    expect(api.CaptureFileComparison).not.toHaveBeenCalled();
    expect(current).toBeEnabled();
    expect(incoming).toBeDisabled();
  });

  it('blocks draft cancellation if a save has started in another window', async () => {
    snapshot({ ...review, draft: true, error: 'Shared changes moved' });
    display();
    await screen.findByText('base to one');
    expect(screen.getByRole('button', { name: 'Save locally' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));
    const dialog = within(screen.getByRole('alertdialog'));
    snapshot({ ...review, draft: false });
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText('Shared changes moved')).not.toBeInTheDocument());
    expect(dialog.getByText(/Your project files and saved work will stay as they are/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel Sync' }));
    expect(api.CancelSession).not.toHaveBeenCalled();
    expect(dialog.getByRole('button', { name: 'Cancel Sync' })).toBeDisabled();
    expect(api.FinishSession).not.toHaveBeenCalled();
  });

  it('keeps the choices shown when the cancellation dialog opened across a refresh', async () => {
    snapshot({ ...review, draft: true, files: [{ ...shared, choice: 'current' }] });
    display();
    await screen.findByText('base to one');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));
    snapshot({ ...review, draft: true, files: [{ ...shared, choice: 'incoming' }] });
    api.CancelSession.mockResolvedValue({ success: false, error: 'The file choices changed.' });
    fireEvent.focus(window);
    await waitFor(() => expect(screen.getAllByRole('checkbox', { hidden: true })[1]).toBeChecked());
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel Sync' }));
    expect(api.CancelSession).toHaveBeenCalledWith('abc', 'draft', 'current');
    expect(await screen.findByText('The file choices changed.')).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')[1]).toBeChecked();
  });

  it('shows evidence but prevents writes after an external edit', async () => {
    snapshot({ ...review, draft: false, error: 'Project changed' });
    display();
    await screen.findByText('base to one');
    expect(screen.getByRole('alert')).toHaveTextContent('Project changed');
    expect(screen.getAllByRole('checkbox').every(box => box.hasAttribute('disabled'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel Sync' })).toBeDisabled();
    fireEvent.click(screen.getByText('clean.txt'));
    await screen.findByText('one to tree');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(api.SaveSessionChoice).not.toHaveBeenCalled();
  });
  it('keeps cancellation available when a fetch invalidates an interrupted save', async () => {
    const state = snapshot({ ...review, draft: false, error: 'Cancel this Sync and start a new one.' });
    state.cancelAction = 'restore';
    state.hasResult = true;
    display();
    expect(await screen.findByRole('alert')).toHaveTextContent('Cancel this Sync');
    expect(screen.getByRole('button', { name: 'Save locally' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel Sync' })).toBeEnabled();
    expect(screen.queryByText(/Retry saving/)).not.toBeInTheDocument();
  });

  it('offers only a metadata close when the original working copy was removed', async () => {
    snapshot({ files: [], ended: true, error: 'The original working copy was removed.' });
    display();
    expect(await screen.findByRole('alert')).toHaveTextContent('The original working copy was removed.');
    expect(screen.queryByRole('button', { name: 'Save locally' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close ended review' }));
    expect(api.CancelSession).toHaveBeenCalledWith('abc', 'ended');
    expect(api.CaptureFileComparison).not.toHaveBeenCalled();
  });

  it('can dismiss an ended merge without offering another abort or save', async () => {
    snapshot({ ...review, error: 'Project changed', ended: true });
    display();
    fireEvent.click(await screen.findByRole('button', { name: 'Close ended review' }));
    expect(api.CancelSession).toHaveBeenCalledWith('abc', 'ended');
    expect(api.FinishSession).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Cancel Sync' })).not.toBeInTheDocument();
  });
  it('keeps verified choices available for a binary L5X without a raw comparison', async () => {
    snapshot({ ...review, selectedPath: 'Pump.L5X', files: [{ ...shared, path: 'Pump.L5X' }] });
    api.CaptureFileComparison.mockImplementation(() => ({
      cancelOn: () => Promise.resolve({
        oldRevision: { state: 'present', binary: { success: false } },
        newRevision: { state: 'present', binary: { success: false } },
        fileDiff: { binary: true, hasError: false },
      }),
    }));
    display();
    const boxes = await screen.findAllByRole('checkbox');
    await waitFor(() => expect(boxes.every(box => !box.hasAttribute('disabled'))).toBe(true));
    expect(boxes).toHaveLength(2);
  });
});
