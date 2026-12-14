import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayoutProvider } from '../../../context';
import ReviewFixtureShell from './ReviewFixtureShell';

function openFixtureShell(): void {
  render(<LayoutProvider readPersistedSettings={false}><ReviewFixtureShell /></LayoutProvider>);
}

describe('fixture task entry in the app shell', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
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
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    const target = screen.getByRole('combobox', { name: 'Target branch' });
    expect(target).toHaveValue('main');
    fireEvent.change(target, { target: { value: 'release/line-1' } });
    const workspace = screen.getByRole('region', { name: 'Review merge into release/line-1' });
    expect(within(workspace).getByRole('heading', { name: 'Change summary' })).toBeVisible();
    expect(await within(workspace).findByText('release/line-1')).toBeInTheDocument();
    expect(within(workspace).queryByRole('button', { name: 'Merge' })).not.toBeInTheDocument();
    fireEvent.click(within(workspace).getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Merge' })).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    expect(screen.getByRole('combobox', { name: 'Target branch' })).toHaveValue('release/line-1');
  });

  it('replaces the empty Reviews sidebar when a request opens and restores row focus on Back', async () => {
    openFixtureShell();
    fireEvent.click(screen.getByRole('button', { name: 'Reviews' }));
    expect(screen.getByText('No review selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Guard refresh #315' }));
    const workspace = screen.getByRole('region', { name: 'Guard refresh' });
    expect(await within(workspace).findByText('integration')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open on GitHub' })).toBeInTheDocument();
    expect(within(workspace).queryByRole('link', { name: 'Open on GitHub' })).not.toBeInTheDocument();
    expect(screen.queryByText('No review selected')).not.toBeInTheDocument();
    fireEvent.click(within(workspace).getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guard refresh #315' })).toHaveFocus());
  });

  it('keeps returned files and the GitHub handoff visible for an incomplete request', async () => {
    openFixtureShell();
    fireEvent.click(screen.getByRole('button', { name: 'Reviews' }));
    fireEvent.click(screen.getByRole('button', { name: 'Startup checks #316' }));
    expect(await screen.findByText('GitHub returned 3 of 4 changed files. Open on GitHub to see the full list.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'logic/Startup.ACD' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open on GitHub' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Startup checks #316' })).toHaveFocus());
  });

  it('associates each L5X Change Request checkbox with its branch and records at most one preference', async () => {
    openFixtureShell();
    fireEvent.click(screen.getByRole('button', { name: 'Reviews' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guard refresh #315' }));
    fireEvent.click(await screen.findByRole('button', { name: 'logic/GuardInterlocks.L5X' }));
    const workspace = screen.getByRole('region', { name: 'Guard refresh' });
    const integrationPanel = within(workspace).getByRole('region', { name: 'Changes from integration' });
    const incomingPanel = within(workspace).getByRole('region', { name: 'Changes from guard-refresh' });
    const integration = within(integrationPanel).getByRole('checkbox', { name: 'Keep this version' });
    const incoming = within(incomingPanel).getByRole('checkbox', { name: 'Keep this version' });
    expect(integration).toHaveAccessibleDescription('Changes from integration');
    expect(incoming).toHaveAccessibleDescription('Changes from guard-refresh');
    await waitFor(() => {
      expect(integration).toBeEnabled();
      expect(incoming).toBeEnabled();
    }, { timeout: 5000 });
    expect(integration).not.toBeChecked();
    expect(incoming).not.toBeChecked();

    fireEvent.click(integration);
    expect(integration).toBeChecked();
    expect(incoming).not.toBeChecked();
    expect(within(workspace).getByText('2 conflicts')).toBeVisible();
    fireEvent.click(incoming);
    expect(integration).not.toBeChecked();
    expect(incoming).toBeChecked();
    fireEvent.click(incoming);
    expect(integration).not.toBeChecked();
    expect(incoming).not.toBeChecked();
    const browse = screen.queryByRole('button', { name: 'Browse changed files' });
    if (browse) fireEvent.click(browse);
    expect(screen.getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute('href', 'https://github.com/IOFabrik/IOFabrik-CE/pulls');
    expect(within(workspace).queryByRole('button', { name: 'Merge' })).not.toBeInTheDocument();
  });

  it('starts in ordinary mode and can enable Developer Mode for review diagnostics', () => {
    openFixtureShell();
    const developerMode = screen.getByRole('switch', { name: 'Developer Mode' });
    expect(developerMode).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(developerMode);
    expect(developerMode).toHaveAttribute('aria-checked', 'true');
  });

  it('opens and restores a labeled data type members tab in the paired L5X review', async () => {
    openFixtureShell();
    fireEvent.click(screen.getByRole('button', { name: 'Reviews' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guard refresh #315' }));
    fireEvent.click(await screen.findByRole('button', { name: 'logic/GuardInterlocks.L5X' }));

    const organizer = await screen.findByRole('navigation', { name: 'Changed project entries' });
    fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'FixtureState' } });
    fireEvent.click((await within(organizer).findAllByRole('button', { name: 'FixtureState' }))[0]);

    fireEvent.click(screen.getAllByRole('button', { name: 'Member structure' })[0]);
    const tabs = screen.getByRole('tablist', { name: 'PLC comparisons' });
    const membersName = /FixtureState members/;
    const members = within(tabs).getByRole('tab', { name: membersName });
    expect(members).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(within(members).getByRole('button', { name: 'Close tab' }));
    expect(within(tabs).getByRole('tab', { name: /^FixtureState(?: Close tab)?$/ })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getAllByRole('button', { name: 'Member structure' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Back to summary' }));
    const browse = screen.queryByRole('button', { name: 'Browse changed files' });
    if (browse) fireEvent.click(browse);
    fireEvent.click(screen.getByRole('button', { name: 'logic/GuardInterlocks.L5X' }));

    const restoredTabs = await screen.findByRole('tablist', { name: 'PLC comparisons' });
    const restored = within(restoredTabs).getByRole('tab', { name: membersName });
    expect(restored).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(within(restored).getByRole('button', { name: 'Close tab' }));
    expect(screen.queryByRole('tab', { name: membersName })).not.toBeInTheDocument();
  });

  it('keeps Sync in a dialog and opens recovery from Home', async () => {
    openFixtureShell();
    const sync = screen.getByRole('button', { name: 'Sync Changes' });
    fireEvent.click(sync);
    const syncDialog = screen.getByRole('dialog', { name: 'Sync mixer-controls' });
    fireEvent.click(within(syncDialog).getByRole('button', { name: 'Cancel Sync' }));
    const confirmation = screen.getByRole('alertdialog', { name: 'Cancel Sync?' });
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel Sync' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sync Changes' })).toHaveFocus());
    expect(screen.getByText('Sync canceled. Your local branch was restored.')).toBeVisible();
  });

  it('keeps recovery choices on Back, and stops offering recovery after confirmed cancellation', async () => {
    openFixtureShell();
    const resolve = screen.getByRole('button', { name: 'Resume merge' });
    fireEvent.click(resolve);
    const recoveryWorkspace = screen.getByRole('region', { name: 'Resume the mixer merge' });
    await within(recoveryWorkspace).findByRole('heading', { name: 'Startup.ACD' });
    const browse = within(recoveryWorkspace).queryByRole('button', { name: 'Browse changed files' });
    if (browse) fireEvent.click(browse);
    expect(screen.getByRole('button', { name: 'settings/mixer.ini' })).toHaveAccessibleDescription('Choice saved');
    fireEvent.click(within(recoveryWorkspace).getByRole('button', { name: 'Back to summary' }));
    fireEvent.click(within(recoveryWorkspace).getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resume merge' })).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Resume merge' }));
    const reopened = screen.getByRole('region', { name: 'Resume the mixer merge' });
    await within(reopened).findByRole('heading', { name: 'Startup.ACD' });
    const reopenBrowse = within(reopened).queryByRole('button', { name: 'Browse changed files' });
    if (reopenBrowse) fireEvent.click(reopenBrowse);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel merge' }));
    const confirmation = screen.getByRole('alertdialog', { name: 'Cancel merge?' });
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel merge' }));
    expect(await screen.findByText('Merge canceled. main is back to its pre-merge state.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume merge' })).not.toBeInTheDocument();
  });
});
