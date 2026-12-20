import { fireEvent, render, screen, within } from '@testing-library/react';
import { createContext, useContext } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ActivityBar, { ActivityBarNavigation } from './ActivityBar';

const openExternalUrlMock = vi.hoisted(() => vi.fn());

const layoutMock = vi.hoisted(() => ({
  activeView: 'explorer',
  layoutReady: true,
  setActiveView: vi.fn(),
  sidebarCollapsed: false,
  setSidebarCollapsed: vi.fn(),
  developerModeEnabled: false,
}));

const repoMock = vi.hoisted(() => ({
  repoInfo: { isRepo: true },
  repoStatus: { hasChanges: false },
  projectOpening: { status: 'ready', path: '/tmp/project', error: null },
}));

const LayoutTestContext = createContext<typeof layoutMock | null>(null);

vi.mock('../../context', () => ({
  useAuth: () => ({ isAuthenticated: false }),
  useLayout: () => useContext(LayoutTestContext) ?? layoutMock,
  useRepo: () => repoMock,
}));

vi.mock('../../shared/runtime/browser', () => ({
  openExternalUrl: openExternalUrlMock,
}));

vi.mock('../../../bindings/iofabrik/services/appupdateservice', () => ({ GetCurrentVersion: async () => '0.1.0' }));

describe('ActivityBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    layoutMock.developerModeEnabled = false;
    layoutMock.activeView = 'explorer';
    layoutMock.sidebarCollapsed = false;
    repoMock.projectOpening.status = 'ready';
  });

  it('opens app settings without navigating away while a project loads', async () => {
    repoMock.projectOpening.status = 'loading';
    render(<ActivityBar />);

    expect(screen.getByRole('button', { name: 'Reviews' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Repository Settings' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Home' })).toBeEnabled();
    fireEvent.keyDown(screen.getByRole('button', { name: 'App settings' }), { key: 'ArrowDown' });
    expect(await screen.findByRole('menu')).toBeVisible();
    expect(layoutMock.setActiveView).not.toHaveBeenCalled();
    expect(layoutMock.setSidebarCollapsed).not.toHaveBeenCalled();
  });

  it('keeps app settings out of restricted navigation', () => {
    render(<ActivityBarNavigation isGitRepo views={['explorer', 'reviews']} />);
    expect(screen.queryByRole('button', { name: 'App settings' })).not.toBeInTheDocument();
  });

  it('uses the same Reviews button to hide and show changed files', () => {
    const renderState = (activeView: string, sidebarCollapsed: boolean) => (
      <LayoutTestContext.Provider value={{ ...layoutMock, activeView, sidebarCollapsed }}>
        <ActivityBar />
      </LayoutTestContext.Provider>
    );
    const { rerender } = render(renderState('explorer', false));
    const reviewsButton = screen.getByRole('button', { name: 'Reviews' });

    rerender(renderState('reviews', false));
    expect(screen.getByRole('button', { name: 'Hide changed files', expanded: true })).toBe(reviewsButton);
    expect(reviewsButton).toHaveAttribute('title', 'Hide changed files');
    reviewsButton.focus();
    fireEvent.click(reviewsButton);
    expect(layoutMock.setSidebarCollapsed).toHaveBeenNthCalledWith(1, true);

    rerender(renderState('reviews', true));
    expect(screen.getByRole('button', { name: 'Show changed files', expanded: false })).toBe(reviewsButton);
    expect(reviewsButton).toHaveAttribute('title', 'Show changed files');
    expect(reviewsButton).toHaveFocus();
    fireEvent.click(reviewsButton);
    expect(layoutMock.setSidebarCollapsed).toHaveBeenNthCalledWith(2, false);
  });

  it('shows Debug Logs only when Developer Mode is enabled', () => {
    const { unmount } = render(<ActivityBar />);

    expect(screen.queryByRole('button', { name: 'Debug Logs' })).not.toBeInTheDocument();

    layoutMock.developerModeEnabled = true;
    unmount();
    render(<ActivityBar />);

    expect(screen.getByRole('button', { name: 'Debug Logs' })).toBeInTheDocument();
  });

  it('opens the resources modal from the book icon and exposes all resource options', async () => {
    render(<ActivityBar />);

    fireEvent.click(screen.getByRole('button', { name: 'Resources' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Documentation/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Community Forum/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /User onboarding/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Guided tour/ })).not.toBeInTheDocument();
  });

  it.each(['explorer', 'getting-started'])('opens existing onboarding from Resources while viewing %s', async (activeView) => {
    layoutMock.activeView = activeView;
    layoutMock.sidebarCollapsed = true;
    render(<ActivityBar />);

    const navigation = within(screen.getByRole('navigation'));
    expect(navigation.queryByRole('button', { name: /Getting started|User onboarding/i })).not.toBeInTheDocument();
    fireEvent.click(navigation.getByRole('button', { name: 'Resources' }));
    fireEvent.click(await screen.findByRole('button', { name: /User onboarding/ }));

    expect(layoutMock.setActiveView).toHaveBeenCalledWith('getting-started');
    expect(layoutMock.setSidebarCollapsed).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(openExternalUrlMock).not.toHaveBeenCalled();
  });

  it('closes the resources modal from its Close button', async () => {
    render(<ActivityBar />);

    fireEvent.click(screen.getByRole('button', { name: 'Resources' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    ['Documentation', 'https://iofabrik.com/docs/'],
    ['Community Forum', 'https://github.com/orgs/IOFabrik/discussions'],
  ])('opens %s externally', async (optionName, expectedUrl) => {
    render(<ActivityBar />);

    fireEvent.click(screen.getByRole('button', { name: 'Resources' }));
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(optionName) }));

    expect(openExternalUrlMock).toHaveBeenCalledWith(expectedUrl);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
