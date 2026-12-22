import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayoutProvider } from '../../../context/LayoutContext';
import AppSettingsMenu from './AppSettingsMenu';
import DebugPage from '../../debug/pages/DebugPage';

const settings = vi.hoisted(() => ({
  GetAppSettings: vi.fn(),
  SaveAppSettings: vi.fn(),
  GetDataLocations: vi.fn(),
  GetUserProfile: vi.fn(),
  SetShowChangeRequestPreviewFiles: vi.fn(),
}));
const debug = vi.hoisted(() => ({ IsEnabled: vi.fn(), SetEnabled: vi.fn(), GetStats: vi.fn(), GetLogs: vi.fn() }));
const updates = vi.hoisted(() => ({ GetCurrentVersion: vi.fn(), CheckForUpdates: vi.fn() }));
const auth = vi.hoisted(() => ({ isAuthenticated: false, logout: vi.fn() }));
const error = vi.hoisted(() => vi.fn());
const windows = vi.hoisted(() => vi.fn());

vi.mock('../../../../bindings/iofabrik/services/settingsservice', () => settings);
vi.mock('../../../../bindings/iofabrik/services/appupdateservice', () => updates);
vi.mock('../../../../bindings/iofabrik/services/debugservice', () => debug);
vi.mock('../../../shared/runtime/window', () => ({ isWindowsDesktop: windows }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => () => {} }));
vi.mock('sonner', () => ({ toast: { error } }));
vi.mock('../../../context', async () => ({
  ...await import('../../../context/LayoutContext'),
  useAuth: () => auth,
  useRepo: () => ({ ghAuthStatus: { loggedIn: true, username: 'operator' } }),
}));

const gear = () => screen.getByRole('button', { name: 'App settings' });
const developer = () => screen.getByRole('menuitemcheckbox', { name: 'Developer Mode' });

async function openMenu(developerModeEnabled = false) {
  settings.GetAppSettings.mockResolvedValue({ developerModeEnabled, onboardingStatus: 'paused' });
  render(<LayoutProvider><AppSettingsMenu /></LayoutProvider>);
  fireEvent.contextMenu(gear());
  await screen.findByText('IOFabrik v0.13.0-beta');
  await waitFor(() => expect(developer()).not.toHaveAttribute('aria-disabled'));
}

describe('App settings', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.isAuthenticated = false;
    updates.GetCurrentVersion.mockResolvedValue('v0.13.0-beta');
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('accepts click-only activation without toggling again after pointer activation', async () => {
    settings.GetAppSettings.mockResolvedValue({ onboardingStatus: 'paused' });
    render(<LayoutProvider><AppSettingsMenu /></LayoutProvider>);
    fireEvent.click(gear());
    expect(await screen.findByRole('menu')).toBeVisible();
    fireEvent.click(gear());
    await waitFor(() => expect(gear()).toHaveFocus());
    expect(gear()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.pointerDown(gear(), { button: 0, ctrlKey: false });
    fireEvent.click(gear(), { detail: 1 });
    expect(await screen.findByRole('menu')).toBeVisible();
  });

  it('opens from the keyboard, changes the persisted theme, and returns focus to the gear', async () => {
    settings.GetAppSettings.mockResolvedValue({ onboardingStatus: 'paused' });
    render(<LayoutProvider><AppSettingsMenu /></LayoutProvider>);
    expect(updates.GetCurrentVersion).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    const theme = await screen.findByRole('menuitem', { name: /Theme System/ });
    fireEvent.keyDown(theme, { key: 'ArrowRight' });
    expect(await screen.findByRole('menuitemradio', { name: 'System' })).toBeChecked();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.setItem).toHaveBeenCalledWith('iofabrik_theme', 'dark');
    await waitFor(() => expect(gear()).toHaveFocus());
    fireEvent.keyDown(gear(), { key: ',', metaKey: true });
    fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(gear()).toHaveFocus());
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('applies the theme for this session if storage is unavailable', async () => {
    vi.mocked(localStorage.setItem).mockImplementation(() => { throw new Error('quota'); });
    await openMenu();
    fireEvent.keyDown(screen.getByRole('menuitem', { name: /Theme System/ }), { key: 'ArrowRight' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Dark' }));
    expect(document.documentElement).toHaveClass('dark');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('this session'));
  });

  it('keeps the previous preview choice on failure and stays open for retry', async () => {
    settings.SetShowChangeRequestPreviewFiles.mockRejectedValueOnce(new Error('disk'));
    await openMenu();
    const preview = screen.getByRole('menuitemcheckbox', { name: 'Show ACD preview changes' });
    fireEvent.click(preview);
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('ACD preview')));
    expect(preview).not.toBeChecked();
    fireEvent.click(preview);
    await waitFor(() => expect(preview).toBeChecked());
    expect(settings.SetShowChangeRequestPreviewFiles).toHaveBeenCalledWith(true);
    expect(screen.getByRole('menu')).toBeVisible();
  });

  it('loads data paths only on request after Developer Mode is saved', async () => {
    settings.GetDataLocations.mockResolvedValue({ logsDir: '/local/logs' });
    settings.SaveAppSettings.mockRejectedValueOnce(new Error('disk'));
    await openMenu();
    fireEvent.click(developer());
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('Developer Mode')));
    expect(developer()).not.toBeChecked();
    expect(screen.queryByText('Data paths…')).toBeNull();
    fireEvent.click(developer());
    const paths = await screen.findByText('Data paths…');
    expect(developer()).toBeChecked();
    expect(settings.GetDataLocations).not.toHaveBeenCalled();
    fireEvent.click(paths);
    expect(await screen.findByText('/local/logs')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(gear()).toHaveFocus());
  });

  it('keeps identity edits when an earlier logging check completes', async () => {
    let finish!: (enabled: boolean) => void;
    debug.IsEnabled.mockReturnValue(new Promise<boolean>(resolve => { finish = resolve; }));
    settings.GetUserProfile.mockResolvedValue({ name: 'Operator', email: 'operator@example.org' });
    await openMenu(true);
    fireEvent.click(developer());
    expect(screen.getByRole('menuitem', { name: 'Data paths…' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByText('Git identity…'));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'New name' } });
    await act(async () => finish(true));
    expect(screen.getByLabelText('Name')).toHaveValue('New name');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(settings.SaveAppSettings).not.toHaveBeenCalled();
  });

  it('blocks starting debug logging while Developer Mode is being disabled', async () => {
    settings.GetAppSettings.mockResolvedValue({ developerModeEnabled: true, onboardingStatus: 'paused' });
    debug.IsEnabled.mockResolvedValue(false);
    debug.GetStats.mockResolvedValue({ totalEntries: 0 });
    let finish!: () => void;
    settings.SaveAppSettings.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
    render(<LayoutProvider><AppSettingsMenu /><DebugPage /></LayoutProvider>);
    fireEvent.contextMenu(gear());
    await waitFor(() => expect(developer()).toBeChecked());
    fireEvent.click(developer());
    await waitFor(() => expect(settings.SaveAppSettings).toHaveBeenCalledOnce());
    fireEvent.keyDown(developer(), { key: 'Escape' });
    const logging = screen.getByRole('switch', { name: 'Toggle debug logging' });
    expect(logging).toBeDisabled();
    fireEvent.click(logging);
    expect(debug.SetEnabled).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(logging).toBeEnabled();
  });

  it('allows disabling Developer Mode while the debug log is loading', async () => {
    settings.GetAppSettings.mockResolvedValue({ developerModeEnabled: true, onboardingStatus: 'paused' });
    debug.IsEnabled.mockResolvedValueOnce(false).mockResolvedValue(true);
    debug.GetStats.mockResolvedValue({ totalEntries: 0 });
    let fail!: (reason: Error) => void;
    debug.GetLogs.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    // Let the page finish its initial logging check before starting a new session.
    await act(async () => { render(<LayoutProvider><AppSettingsMenu /><DebugPage /></LayoutProvider>); });
    const logging = screen.getByRole('switch', { name: 'Toggle debug logging' });
    fireEvent.click(logging);
    await waitFor(() => expect(debug.GetLogs).toHaveBeenCalledOnce());
    expect(logging).toBeEnabled();
    fireEvent.contextMenu(gear());
    fireEvent.click(developer());
    expect(await screen.findByText('Stop logging and disable')).toBeVisible();
    await act(async () => fail(new Error('read failed')));
    expect(error).toHaveBeenCalledWith('Could not load debug logs. Try again.');
    expect(logging).toBeChecked();
  });

  it('requires confirmation and a successful stop before disabling active logging', async () => {
    debug.IsEnabled.mockResolvedValue(true);
    debug.SetEnabled.mockRejectedValueOnce(new Error('busy'));
    await openMenu(true);
    fireEvent.click(developer());
    fireEvent.click(await screen.findByText('Keep Developer Mode on'));
    expect(debug.SetEnabled).not.toHaveBeenCalled();
    expect(settings.SaveAppSettings).not.toHaveBeenCalled();
    for (const attempt of [1, 2]) {
      fireEvent.contextMenu(gear());
      expect(developer()).toBeChecked();
      fireEvent.click(developer());
      fireEvent.click(await screen.findByText('Stop logging and disable'));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(debug.SetEnabled).toHaveBeenCalledWith(false);
      expect(settings.SaveAppSettings).toHaveBeenCalledTimes(attempt - 1);
    }
    expect(settings.SaveAppSettings).toHaveBeenCalledWith(expect.objectContaining({ developerModeEnabled: false }));
  });

  it('opens global identity and GitHub controls without exposing inactive accounts', async () => {
    settings.GetUserProfile.mockResolvedValue({ name: 'Operator', email: 'operator@example.org' });
    await openMenu();
    expect(screen.queryByText(/Sign out|Sign in|GitLab|Bitbucket/)).toBeNull();
    fireEvent.click(screen.getByText('Git identity…'));
    expect(await screen.findByDisplayValue('Operator')).toBeVisible();
    expect(settings.GetUserProfile).toHaveBeenCalledWith('');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(gear()).toHaveFocus());
    fireEvent.contextMenu(gear());
    fireEvent.click(screen.getByRole('menuitem', { name: /GitHub… Connected/ }));
    expect(await screen.findByText(/Connected as operator/)).toBeVisible();
  });

  it.each([
    [false, 'production', false],
    [true, 'development', false],
    [true, 'production', true],
  ] as const)('gates updates on Windows=%s and mode=%s', async (isWindows, mode, available) => {
    windows.mockReturnValue(isWindows);
    vi.stubEnv('MODE', mode);
    await openMenu();
    const check = screen.queryByText('Check for updates');
    expect(Boolean(check)).toBe(available);
    if (check) {
      updates.CheckForUpdates.mockRejectedValue(new Error('offline'));
      fireEvent.click(check);
      await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('internet connection')));
    }
  });

  it('offers sign-out for an active IOFabrik account', async () => {
    auth.isAuthenticated = true;
    auth.logout.mockResolvedValue({ success: true });
    await openMenu();
    fireEvent.click(screen.getByText('Sign out of IOFabrik'));
    await waitFor(() => expect(auth.logout).toHaveBeenCalledOnce());
  });
});
