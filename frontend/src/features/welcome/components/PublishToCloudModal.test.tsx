import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PublishToCloudModal from './PublishToCloudModal';

describe('PublishToCloudModal', () => {
  it('explains that setup creates an empty repository and Sync shares the work', async () => {
    const create = vi.fn().mockResolvedValue(undefined);
    render(
      <PublishToCloudModal
        open
        repoPath="/tmp/controller"
        onOpenChange={vi.fn()}
        ghAuthStatus={{ loggedIn: true, username: 'operator' }}
        onLoadOrganizations={async () => ({ success: true, username: 'operator', organizations: [] })}
        onPublishToGitHub={create}
      />,
    );

    expect(screen.getByText(/creates an empty repository.*Choose Sync/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'operator (personal)' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create GitHub repository' }));
    expect(create).toHaveBeenCalledExactlyOnceWith('controller', true, 'operator');
  });

  it('shows only the connect action when GitHub is not connected', () => {
    const onConnectGitHub = vi.fn();

    render(
      <PublishToCloudModal
        open
        onOpenChange={vi.fn()}
        onConnectGitHub={onConnectGitHub}
        ghAuthStatus={{ loggedIn: false, username: '' }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub' }));

    expect(onConnectGitHub).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create GitHub repository' })).not.toBeInTheDocument();
  });

  it('starts each project with the personal owner after publishing to an organization', async () => {
    const onPublishToGitHub = vi.fn().mockResolvedValue(undefined);
    const props = {
      onOpenChange: vi.fn(),
      onPublishToGitHub,
      onLoadOrganizations: vi.fn().mockResolvedValue({
        success: true,
        username: 'operator',
        organizations: [{ login: 'team', name: 'Team Automation' }],
      }),
      ghAuthStatus: { loggedIn: true, username: 'operator' },
    };
    const { rerender } = render(<PublishToCloudModal {...props} open repoPath="/projects/first" />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'operator (personal)' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'operator (personal)' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Team Automation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create GitHub repository' }));
    expect(onPublishToGitHub).toHaveBeenLastCalledWith('first', true, 'team');
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));

    rerender(<PublishToCloudModal {...props} open={false} repoPath="/projects/first" />);
    rerender(<PublishToCloudModal {...props} open repoPath="/projects/second" />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'operator (personal)' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create GitHub repository' }));
    expect(onPublishToGitHub).toHaveBeenLastCalledWith('second', true, 'operator');
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledTimes(2));
  });

  it('drops the previous account owner when the GitHub account changes', async () => {
    const onPublishToGitHub = vi.fn().mockResolvedValue(undefined);
    const props = {
      onOpenChange: vi.fn(),
      onPublishToGitHub,
      onLoadOrganizations: vi.fn()
        .mockResolvedValueOnce({ success: true, username: 'first', organizations: [{ login: 'team', name: 'Team Automation' }] })
        .mockResolvedValueOnce({ success: true, username: 'second', organizations: [] }),
    };
    const { rerender } = render(<PublishToCloudModal {...props} open ghAuthStatus={{ loggedIn: true, username: 'first' }} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'first (personal)' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'first (personal)' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Team Automation' }));

    rerender(<PublishToCloudModal {...props} open ghAuthStatus={{ loggedIn: true, username: 'second' }} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'second (personal)' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create GitHub repository' }));
    expect(onPublishToGitHub).toHaveBeenCalledWith('my-repo', true, 'second');
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  });

  it('requires a new owner choice when the selected organization disappears', async () => {
    const onPublishToGitHub = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();
    const ghAuthStatus = { loggedIn: true, username: 'operator' };
    const loadOwners = vi.fn().mockResolvedValue({
      success: true,
      username: 'operator',
      organizations: [{ login: 'team', name: 'Team Automation' }],
    });
    const { rerender } = render(
      <PublishToCloudModal open {...{ onOpenChange, onPublishToGitHub, ghAuthStatus }} onLoadOrganizations={loadOwners} />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'operator (personal)' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'operator (personal)' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Team Automation' }));

    const loadUpdatedOwners = vi.fn().mockResolvedValue({ success: true, username: 'operator', organizations: [] });
    rerender(
      <PublishToCloudModal open {...{ onOpenChange, onPublishToGitHub, ghAuthStatus }} onLoadOrganizations={loadUpdatedOwners} />,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose an owner' })).toBeEnabled());
    const publish = screen.getByRole('button', { name: 'Create GitHub repository' });
    expect(publish).toBeDisabled();
    fireEvent.click(publish);
    expect(onPublishToGitHub).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Choose an owner' }));
    fireEvent.click(await screen.findByRole('button', { name: 'operator (personal)' }));
    fireEvent.click(publish);
    expect(onPublishToGitHub).toHaveBeenCalledWith('my-repo', true, 'operator');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
