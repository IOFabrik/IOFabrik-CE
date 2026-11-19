import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { LayoutProvider, useLayout } from '../../../context/LayoutContext';
import { EXPLORER_PREVIEWS_INVALIDATED_EVENT } from '../../../shared/runtime/explorer-preview-events';
import ExplorerPage from './ExplorerPage';

const mocks = vi.hoisted(() => ({
  capture: vi.fn(),
  release: vi.fn(),
  check: vi.fn(),
  other: vi.fn(),
  show: vi.fn(),
}));

vi.mock('../../../domain/repo/context/RepoContext', () => ({
  useRepo: () => ({
    repoPath: '/repo',
    graphCommits: [],
    branches: null,
    repoStatus: { branch: 'main' },
    repoInfo: { isRepo: true, path: '/repo' },
    hasRemote: true,
    revertCommit: mocks.other,
    restoreFileAtCommit: mocks.other,
    operationInProgress: false,
  }),
}));
vi.mock('../../../../bindings/iofabrik/services/settingsservice', () => ({
  GetAppSettings: vi.fn(async () => ({ onboardingStatus: 'paused' })),
  SaveAppSettings: vi.fn(),
}));
vi.mock('../../../shared/hooks/useWindowSize', () => ({
  useWindowSize: () => ({ shouldCollapseSidebar: () => false }),
}));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ShowCommit: mocks.show,
  DiffCommitFileRaw: vi.fn(async () => ({
    path: 'Controller.L5X', status: 'modified', binary: false, hasError: false, rawDiff: '',
  })),
  CaptureFileComparison: mocks.capture,
  CaptureACDComparison: mocks.other,
  DiffWorkingRaw: mocks.other,
  DiffMergeReviewFileRaw: mocks.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({
    leaseId: 'historical-review', state: 'watching', revision: '1', identity: 'identity', error: '',
  })),
  CheckComparisonWatch: mocks.check,
  ReleaseComparisonWatch: mocks.release,
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: mocks.other }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../../../viewers/components/text/CodeMirrorTextViewer', () => ({
  default: ({ content }: { content: string }) => <pre>{content}</pre>,
}));
vi.mock('../components/SimpleFileBrowser', () => ({ default: () => null }));
vi.mock('../components/ExplorerTabsBar', () => ({ default: () => null }));
vi.mock('../components/ProjectSetupBanner', () => ({ default: () => null }));
vi.mock('../../welcome/pages', () => ({
  RecentProjectsPage: () => null,
  NewProjectPage: () => null,
  CloneProjectPage: () => null,
  OpenFolderPage: () => null,
}));
vi.mock('../../auth/hooks/useGitHubDeviceFlow', () => ({
  useGitHubDeviceFlow: () => ({
    deviceFlow: { isOpen: false },
    startDeviceFlow: vi.fn(),
    closeDeviceFlow: vi.fn(),
    handleDeviceFlowOpenChange: vi.fn(),
  }),
}));
vi.mock('../../auth/components/GitHubDeviceFlowModal', () => ({ default: () => null }));

const source = (n: number) => `<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs><Program Name="P"><Routines><Routine Name="Logic" Type="ST"><STContent><Line Number="9"><![CDATA[Value := ${n};]]></Line></STContent></Routine></Routines></Program></Programs></Controller></RSLogix5000Content>`;
let layout: ReturnType<typeof useLayout>;

function App() {
  const value = useLayout();
  useEffect(() => { layout = value; }, [value]);
  return <ExplorerPage />;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  mocks.show.mockResolvedValue({
    hash: 'saved-tip',
    shortHash: 'saved',
    message: 'Controlled snapshot',
    author: 'Author',
    date: '2026-11-17T00:00:00Z',
    relativeDate: 'today',
    parentHashes: ['saved-parent'],
    files: [{ path: 'Controller.L5X', status: 'modified', additions: 1, deletions: 1 }],
    stats: { filesChanged: 1, additions: 1, deletions: 1 },
  });
  mocks.release.mockResolvedValue({ success: true });
  mocks.check.mockResolvedValue({
    leaseId: 'historical-review', state: 'watching', revision: '1', identity: 'identity', error: '',
  });
  mocks.capture.mockResolvedValue(FileComparisonCapture.createFrom({
    identity: 'pair-A',
    oldRevision: {
      state: 'present', sourceKind: 'file', content: source(1),
      path: 'Controller.L5X', revision: 'saved-parent', error: '',
    },
    newRevision: {
      state: 'present', sourceKind: 'file', content: source(2),
      path: 'Controller.L5X', revision: 'saved-tip', error: '',
    },
    files: [{ path: 'Controller.L5X', status: 'modified' }],
    fileDiff: {
      path: 'Controller.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '',
    },
    watchBaseline: { leaseId: 'historical-review', revision: '1', identity: 'identity' },
    hasError: false,
    error: '',
  }));
});

afterEach(() => vi.unstubAllGlobals());

it('retains a loaded historical PLC review inside its actual Explorer commit tab during repository invalidation', async () => {
  render(<LayoutProvider><App /></LayoutProvider>);
  await waitFor(() => expect(layout?.layoutReady).toBe(true));
  act(() => layout.openExplorerTab({
    id: 'snapshot-tab', type: 'commit', title: 'Snapshot', commitContext: { commitHash: 'saved-tip' },
  }));
  fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
  const loaded = await screen.findByRole('table', { name: 'Structured Text comparison' });
  expect(loaded).toHaveTextContent('Value := 2;');
  expect(mocks.capture).toHaveBeenCalledOnce();
  act(() => window.dispatchEvent(new CustomEvent(EXPLORER_PREVIEWS_INVALIDATED_EVENT, {
    detail: { repoPath: '/repo' },
  })));
  expect(layout.explorerTabs.map(tab => tab.id)).toContain('snapshot-tab');
  expect(loaded).toBeVisible();
  expect(mocks.capture).toHaveBeenCalledOnce();
  expect(mocks.release).not.toHaveBeenCalled();
});

it('keeps ordinary Explorer commit tabs on their existing invalidation path when no PLC review is mounted', async () => {
  render(<LayoutProvider><App /></LayoutProvider>);
  await waitFor(() => expect(layout?.layoutReady).toBe(true));
  act(() => layout.openExplorerTab({
    id: 'snapshot-tab', type: 'commit', title: 'Snapshot', commitContext: { commitHash: 'saved-tip' },
  }));
  await screen.findByRole('button', { name: 'Preview' });
  act(() => window.dispatchEvent(new CustomEvent(EXPLORER_PREVIEWS_INVALIDATED_EVENT, {
    detail: { repoPath: '/repo' },
  })));
  expect(layout.explorerTabs.map(tab => tab.id)).not.toContain('snapshot-tab');
  expect(mocks.capture).not.toHaveBeenCalled();
});

it('forwards actual commit-tab activation and releases the PLC registration after Back', async () => {
  render(<LayoutProvider><App /></LayoutProvider>);
  await waitFor(() => expect(layout?.layoutReady).toBe(true));
  act(() => layout.openExplorerTab({
    id: 'snapshot-tab', type: 'commit', title: 'Snapshot', commitContext: { commitHash: 'saved-tip' },
  }));
  fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
  await screen.findByRole('table', { name: 'Structured Text comparison' });
  expect(mocks.check).toHaveBeenCalledOnce();
  act(() => layout.setActiveExplorerTab('file-browser'));
  act(() => window.dispatchEvent(new Event('focus')));
  expect(mocks.check).toHaveBeenCalledOnce();
  act(() => layout.setActiveExplorerTab('snapshot-tab'));
  await waitFor(() => expect(mocks.check).toHaveBeenCalledTimes(2));
  expect(mocks.capture).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Back to commit' }));
  await screen.findByRole('button', { name: 'Preview' });
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith('historical-review');
  act(() => window.dispatchEvent(new CustomEvent(EXPLORER_PREVIEWS_INVALIDATED_EVENT, {
    detail: { repoPath: '/repo' },
  })));
  expect(layout.explorerTabs.map(tab => tab.id)).not.toContain('snapshot-tab');
});
