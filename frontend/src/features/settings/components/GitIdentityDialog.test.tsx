import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import GitIdentityDialog from './GitIdentityDialog';

const service = vi.hoisted(() => ({ GetUserProfile: vi.fn(), saveGitIdentity: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/settingsservice', () => service);
vi.mock('../../../context', () => ({ useRepo: () => service }));

describe('GitIdentityDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    service.GetUserProfile.mockResolvedValue({ name: 'Alex', email: 'alex@example.org' });
  });

  it('loads the global identity and writes valid changes only on explicit save', async () => {
    const close = vi.fn();
    let finish!: (value: object) => void;
    service.saveGitIdentity.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    render(<GitIdentityDialog onClose={close} />);
    const name = await screen.findByLabelText('Name');
    expect(service.GetUserProfile).toHaveBeenCalledWith('');
    expect(name).toHaveValue('Alex');
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save).toBeDisabled();
    fireEvent.change(name, { target: { value: '  ' } });
    expect(save).toBeDisabled();
    fireEvent.change(name, { target: { value: '  Blake  ' } });
    const email = screen.getByLabelText('Email');
    fireEvent.change(email, { target: { value: 'invalid' } });
    fireEvent.click(save);
    expect(service.saveGitIdentity).not.toHaveBeenCalled();
    fireEvent.change(email, { target: { value: 'blake@example.org' } });
    fireEvent.click(save);
    expect(service.saveGitIdentity).toHaveBeenCalledWith('', { name: 'Blake', email: 'blake@example.org' });
    expect(save).toBeDisabled();
    expect(name).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await act(async () => { finish({ success: true }); });
    expect(close).toHaveBeenCalledOnce();
  });

  it('moves focus from Cancel to Name once the identity loads', async () => {
    let load!: (value: object) => void;
    service.GetUserProfile.mockReturnValue(new Promise((resolve) => { load = resolve; }));
    render(<GitIdentityDialog onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());
    await act(async () => { load({ name: 'Alex', email: 'alex@example.org' }); });
    expect(screen.getByLabelText('Name')).toHaveFocus();
  });

  it('keeps unsaved edits through Escape and discards them only after confirmation', async () => {
    const close = vi.fn();
    const view = render(<GitIdentityDialog onClose={close} />);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Blake' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Discard identity edits?');
    const discard = screen.getByRole('button', { name: 'Discard edits' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep editing' })).toHaveFocus());
    discard.focus();
    view.rerender(<GitIdentityDialog onClose={close} />);
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    expect(discard).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Blake');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(close).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard edits' })); });
    expect(close).toHaveBeenCalledOnce();
    expect(service.saveGitIdentity).not.toHaveBeenCalled();
  });

  it('offers retry on failed loads and keeps the draft after failed writes', async () => {
    service.GetUserProfile.mockRejectedValueOnce(new Error('private data'));
    service.saveGitIdentity.mockResolvedValueOnce({ success: false, error: 'private data' }).mockResolvedValueOnce({ success: true });
    const close = vi.fn();
    render(<GitIdentityDialog onClose={close} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your Git identity');
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Blake' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save your Git identity. Your name may have changed.');
    expect(screen.queryByText(/private data/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Blake');
    expect(close).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Alex' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Any changes already saved to Git will remain.');
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(service.saveGitIdentity).toHaveBeenLastCalledWith('', { name: 'Alex', email: 'alex@example.org' });
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
  });
});
