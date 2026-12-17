import { fireEvent, render, screen } from '@testing-library/react';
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
        ghInstalled
        ghAuthStatus={{ loggedIn: true, username: 'operator' }}
        onLoadOrganizations={async () => ({ success: true, username: 'operator', organizations: [] })}
        onPublishToGitHub={create}
      />,
    );

    expect(screen.getByText(/creates an empty repository.*Choose Sync/)).toBeInTheDocument();
    await screen.findByText('operator (personal)');
    fireEvent.click(screen.getByRole('button', { name: 'Create GitHub repository' }));
    expect(create).toHaveBeenCalledExactlyOnceWith('controller', true, '');
  });

  it('shows only the connect action when GitHub is not connected', () => {
    const onConnectGitHub = vi.fn();

    render(
      <PublishToCloudModal
        open
        onOpenChange={vi.fn()}
        onConnectGitHub={onConnectGitHub}
        ghInstalled
        ghAuthStatus={{ loggedIn: false, username: '' }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub' }));

    expect(onConnectGitHub).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create GitHub repository' })).not.toBeInTheDocument();
  });

  it('shows the tool check action instead of a disabled connect button when GitHub CLI is missing', () => {
    render(
      <PublishToCloudModal
        open
        onOpenChange={vi.fn()}
        onInstallRequiredPackages={vi.fn()}
        ghInstalled={false}
        ghAuthStatus={{ loggedIn: false, username: '' }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Check supporting tools' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect GitHub' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });
});