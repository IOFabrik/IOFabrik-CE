import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PublishToCloudModal from './PublishToCloudModal';

describe('PublishToCloudModal', () => {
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
    expect(screen.queryByRole('button', { name: 'Publish to Cloud' })).not.toBeInTheDocument();
  });

});
