import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  repo: {} as Record<string, unknown>,
  layout: {} as Record<string, unknown>,
}));
vi.mock('../../context', () => ({ useRepo: () => mocks.repo, useLayout: () => mocks.layout }));
vi.mock('./view-registry', () => {
  const ExplorerPage = () => <section aria-label="File Browser" />;
  return { VIEW_REGISTRY: { explorer: ExplorerPage }, ExplorerPage };
});

import MainArea from './MainArea';

describe('main workspace guidance layout', () => {
  beforeEach(() => {
    mocks.repo = {
      repoInfo: { isRepo: true }, repoStatus: { hasChanges: true },
      commits: [{ hash: 'saved' }], hasRemote: false,
    };
    mocks.layout = {
      activeView: 'explorer', activeExplorerTab: 'files', explorerTabs: [],
      onboardingStatus: 'active', onboardingTipsSeen: ['review'], updateOnboarding: vi.fn(),
    };
  });

  it('does not reserve a blank region above files after guidance is acknowledged', () => {
    render(<MainArea />);
    expect(screen.queryByLabelText('Workflow guidance')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'File Browser' }).previousElementSibling).toBeNull();
  });

  it('has no blank region when the same project has paused guidance', () => {
    mocks.layout = { ...mocks.layout, onboardingStatus: 'paused' };
    render(<MainArea />);
    expect(screen.getByRole('region', { name: 'File Browser' }).previousElementSibling).toBeNull();
  });

  it('shows actual guidance above files when its tip has not been acknowledged', () => {
    mocks.layout = { ...mocks.layout, onboardingTipsSeen: [] };
    render(<MainArea />);
    expect(screen.getByRole('region', { name: 'File Browser' }).previousElementSibling)
      .toContainElement(screen.getByLabelText('Workflow guidance'));
  });

  it('does not add a blank region while the initial history is pending', () => {
    mocks.layout = { ...mocks.layout, onboardingTipsSeen: [] };
    mocks.repo = { ...mocks.repo, commits: [] };
    render(<MainArea />);
    expect(screen.queryByLabelText('Workflow guidance')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'File Browser' }).previousElementSibling).toBeNull();
  });
});
