import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayoutProvider } from '../../../context';
import ReviewFixtureShell from './ReviewFixtureShell';

function openFixtureShell(): void {
  render(<LayoutProvider readPersistedSettings={false}><ReviewFixtureShell /></LayoutProvider>);
}

describe('fixture task entry in the app shell', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: false,
      media,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('starts on Home, uses the selected local target, and returns to the Merge task', async () => {
    openFixtureShell();
    fireEvent.click(screen.getByRole('button', { name: 'I am ready to merge' }));
    fireEvent.click(screen.getByRole('button', { name: 'main' }));
    fireEvent.click(screen.getByRole('button', { name: 'release/line-1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review files' }));
    const workspace = screen.getByRole('region', { name: 'Review merge into release/line-1' });
    expect(within(workspace).getByText('release/line-1')).toBeInTheDocument();
    fireEvent.click(within(workspace).getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review files' })).toHaveFocus());
    expect(screen.getByRole('button', { name: 'release/line-1' })).toBeInTheDocument();
  });

  it('replaces the empty Reviews sidebar when a request opens and restores row focus on Back', async () => {
    openFixtureShell();
    fireEvent.click(screen.getByRole('button', { name: 'Reviews' }));
    expect(screen.getByText('No review selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Guard refresh #315' }));
    const workspace = screen.getByRole('region', { name: 'Guard refresh' });
    expect(within(workspace).getByText('integration')).toBeInTheDocument();
    expect(within(workspace).getByRole('link', { name: 'Open on GitHub' })).toBeInTheDocument();
    expect(screen.queryByText('No review selected')).not.toBeInTheDocument();
    fireEvent.click(within(workspace).getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guard refresh #315' })).toHaveFocus());
  });

  it('uses the toolbar and recovery banner as task controls', async () => {
    openFixtureShell();
    const sync = screen.getByRole('button', { name: 'Sync Changes' });
    fireEvent.click(sync);
    const syncWorkspace = screen.getByRole('region', { name: 'Review mixer updates' });
    fireEvent.click(within(syncWorkspace).getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(sync).toHaveFocus());
    const resolve = screen.getByRole('button', { name: 'Resolve' });
    fireEvent.click(resolve);
    const recoveryWorkspace = screen.getByRole('region', { name: 'Resume the mixer merge' });
    fireEvent.click(within(recoveryWorkspace).getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(resolve).toHaveFocus());
  });
});
