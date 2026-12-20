import { act, render, waitFor } from '@testing-library/react';
import { useEffect, type JSX } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VIEWS } from '../shared/constants';
import { LayoutProvider, useLayout } from './LayoutContext';

const settingsServiceMock = vi.hoisted(() => ({
  GetAppSettings: vi.fn(),
  SaveAppSettings: vi.fn(),
  SetDeveloperModeEnabled: vi.fn(),
  SetShowChangeRequestPreviewFiles: vi.fn(),
}));

vi.mock('../../bindings/iofabrik/services/settingsservice', () => settingsServiceMock);

vi.mock('../shared/hooks/useWindowSize', () => ({
  useWindowSize: () => ({ shouldCollapseSidebar: () => false }),
}));

let layout: ReturnType<typeof useLayout> | null = null;

function LayoutProbe(): JSX.Element {
  const value = useLayout();

  useEffect(() => {
    layout = value;
  }, [value]);

  return <div data-testid="active-view">{value.activeView}</div>;
}

describe('LayoutContext Developer Mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    });
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    layout = null;
  });

  it('hydrates Developer Mode from persisted app settings', async () => {
    settingsServiceMock.GetAppSettings.mockResolvedValue({ developerModeEnabled: true });

    render(
      <LayoutProvider>
        <LayoutProbe />
      </LayoutProvider>,
    );

    await waitFor(() => {
      expect(layout?.developerModeEnabled).toBe(true);
    });
  });

  it('updates and restores the persisted ACD preview preference', async () => {
    let settings = { onboardingStatus: 'paused', showChangeRequestPreviewFiles: false };
    settingsServiceMock.GetAppSettings.mockImplementation(async () => ({ ...settings }));
    settingsServiceMock.SetShowChangeRequestPreviewFiles.mockImplementation(async (show: boolean) => {
      settings = { ...settings, showChangeRequestPreviewFiles: show };
    });

    const mounted = render(<LayoutProvider><LayoutProbe /></LayoutProvider>);
    await waitFor(() => expect(layout?.layoutReady).toBe(true));
    expect(layout?.showChangeRequestPreviewFiles).toBe(false);
    await act(async () => {
      await layout!.setShowChangeRequestPreviewFiles(true);
    });
    expect(settingsServiceMock.SetShowChangeRequestPreviewFiles).toHaveBeenCalledWith(true);
    expect(layout?.showChangeRequestPreviewFiles).toBe(true);

    mounted.unmount();
    render(<LayoutProvider><LayoutProbe /></LayoutProvider>);
    await waitFor(() => expect(layout?.showChangeRequestPreviewFiles).toBe(true));
  });

  it('keeps user-selected Repository Settings open when delayed startup preferences arrive', async () => {
    let resolveSettings!: (value: object) => void;
    settingsServiceMock.GetAppSettings.mockReturnValue(new Promise(resolve => { resolveSettings = resolve; }));
    render(<LayoutProvider><LayoutProbe /></LayoutProvider>);
    expect(layout?.layoutReady).toBe(false);
    act(() => { layout!.setActiveView(VIEWS.REPO_SETTINGS); });
    await act(async () => { resolveSettings({ onboardingStatus: '', timelineHeight: 224 }); });
    expect(layout?.layoutReady).toBe(true);
    expect(layout?.activeView).toBe(VIEWS.REPO_SETTINGS);
    expect(layout?.timelineHeight).toBe(224);
  });

  it('blocks Debug Logs navigation until Developer Mode is enabled', async () => {
    settingsServiceMock.GetAppSettings.mockResolvedValue({ developerModeEnabled: false, onboardingStatus: 'paused' });

    render(
      <LayoutProvider>
        <LayoutProbe />
      </LayoutProvider>,
    );

    await waitFor(() => {
      expect(layout).not.toBeNull();
    });

    act(() => {
      layout?.setActiveView(VIEWS.DEBUG);
    });
    expect(layout?.activeView).toBe(VIEWS.EXPLORER);

    await act(async () => {
      await layout!.setDeveloperModeEnabled(true);
    });
    act(() => {
      layout?.setActiveView(VIEWS.DEBUG);
    });
    expect(layout?.activeView).toBe(VIEWS.DEBUG);
    await act(async () => { await layout!.setDeveloperModeEnabled(false); });
    expect(layout?.activeView).toBe(VIEWS.EXPLORER);
  });

  it('saves Developer Mode alongside other settings and leaves the active project view alone', async () => {
    let settings = { developerModeEnabled: false, timelineHeight: 160, onboardingStatus: 'paused' };
    settingsServiceMock.GetAppSettings.mockImplementation(async () => ({ ...settings }));
    settingsServiceMock.SaveAppSettings.mockImplementation(async next => {
      settings = { ...next, developerModeEnabled: settings.developerModeEnabled };
    });
    settingsServiceMock.SetDeveloperModeEnabled.mockImplementation(async enabled => { settings.developerModeEnabled = enabled; });
    render(<LayoutProvider><LayoutProbe /></LayoutProvider>);
    await waitFor(() => expect(layout?.layoutReady).toBe(true));
    act(() => { layout!.setActiveView(VIEWS.REVIEWS); });
    await act(async () => {
      layout!.setTimelineHeight(240);
      await layout!.setDeveloperModeEnabled(true);
      await layout!.updateOnboarding('active');
    });
    expect(settingsServiceMock.SetDeveloperModeEnabled).toHaveBeenCalledWith(true);
    expect(settings).toMatchObject({ developerModeEnabled: true, timelineHeight: 240, onboardingStatus: 'active' });
    await act(async () => { await layout!.setDeveloperModeEnabled(false); });
    expect(layout?.activeView).toBe(VIEWS.REVIEWS);
  });

  it('persists the latest Timeline resize and restores it after restarting the layout', async () => {
    let settings = { theme: 'light', lastRepoPath: 'C:/plant', recentFolders: ['C:/plant'], developerModeEnabled: false, timelineHeight: 224 };
    settingsServiceMock.GetAppSettings.mockImplementation(async () => ({ ...settings }));
    settingsServiceMock.SaveAppSettings.mockImplementation(async (next) => { settings = next; });
    const mounted = render(<LayoutProvider><LayoutProbe /></LayoutProvider>);
    await waitFor(() => expect(layout?.timelineHeight).toBe(224));
    act(() => {
      layout?.setTimelineHeight(240, false);
    });
    expect(settingsServiceMock.SaveAppSettings).not.toHaveBeenCalled();
    act(() => {
      layout?.setTimelineHeight(240);
      layout?.setTimelineHeight(256);
    });
    await waitFor(() => expect(settings.timelineHeight).toBe(256));
    expect(settings).toMatchObject({ theme: 'light', lastRepoPath: 'C:/plant', recentFolders: ['C:/plant'], developerModeEnabled: false });
    mounted.unmount();
    render(<LayoutProvider><LayoutProbe /></LayoutProvider>);
    await waitFor(() => expect(layout?.timelineHeight).toBe(256));
  });
  it('offers first launch guidance and restores paused progress without replaying it', async () => {
    let settings = { onboardingStatus: '', onboardingTipsSeen: [] as string[], timelineHeight: 160 };
    settingsServiceMock.GetAppSettings.mockImplementation(async () => ({ ...settings }));
    settingsServiceMock.SaveAppSettings.mockImplementation(async next => { settings = next; });
    const first = render(<LayoutProvider><LayoutProbe /></LayoutProvider>);
    await waitFor(() => expect(layout?.activeView).toBe(VIEWS.GETTING_STARTED));
    await act(async () => {
      await layout!.updateOnboarding('active', 'review');
      await layout!.updateOnboarding('paused');
    });
    first.unmount();
    render(<LayoutProvider><LayoutProbe /></LayoutProvider>);
    await waitFor(() => expect(layout?.onboardingStatus).toBe('paused'));
    expect(layout?.activeView).toBe(VIEWS.EXPLORER);
    expect(layout?.onboardingTipsSeen).toEqual(['review']);
    await act(async () => { await layout!.updateOnboarding('active'); });
    expect(layout?.onboardingTipsSeen).toEqual(['review']);
  });

});
