import { useMemo, useState, useSyncExternalStore } from 'react';
import { createReviewReads } from '../../../domain/repo/hooks/review-reads';
import type { ReviewPresentation } from '../../../domain/repo/hooks/change-request-state';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeRequestMerge } from '../../../../bindings/iofabrik/services/models';
import type {
  ChangeRequestSnapshot,
  GitHubChangeRequest,
  GitHubChangeRequestError,
  GitHubChangeRequestFile,
} from '../../../domain/repo/context/RepoContext.types';

const { startDeviceFlow, loadChangeRequests, closeDeviceFlow, openExternalUrl, ensureFileContent, captureFile, readMedia, captureACD, readACDField } = vi.hoisted(() => ({
  startDeviceFlow: vi.fn(),
  loadChangeRequests: vi.fn(),
  closeDeviceFlow: vi.fn(),
  openExternalUrl: vi.fn(),
  ensureFileContent: vi.fn(),
  captureFile: vi.fn(),
  readMedia: vi.fn(),
  captureACD: vi.fn(),
  readACDField: vi.fn(),
}));
const setSidebarCollapsed = vi.fn();
const { readDisk, loadModel } = vi.hoisted(() => ({ readDisk: vi.fn(), loadModel: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ ReadFileBase64: readDisk }));
vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: ({ file }: { file: string }) => <div data-testid="pdf" data-source={file} />,
  Page: () => null,
}));
vi.mock('online-3d-viewer', () => ({
  EmbeddedViewer: class { LoadModelFromFileList = loadModel; Destroy() {} },
  RGBColor: class {},
  RGBAColor: class {},
}));

const repoState: {
  repoPath: string;
  repoStatus: { branch: string };
  ghAuthStatus: { loggedIn: boolean } | null;
  changeRequests: GitHubChangeRequest[];
  changeRequestViewerLogin: string;
  changeRequestsMayHaveMore: boolean;
  isLoadingChangeRequests: boolean;
  changeRequestError: GitHubChangeRequestError | null;
  loadChangeRequests: typeof loadChangeRequests;
  selectedChangeRequest: GitHubChangeRequest | null;
  changeRequestFiles: GitHubChangeRequestFile[];
  changeRequestTotalFiles: number;
  isChangeRequestFilesTruncated: boolean;
  selectedChangeRequestFilePath: string | null;
  isLoadingChangeRequestDetail: boolean;
  changeRequestDetailError: GitHubChangeRequestError | null;
  changeRequestSnapshot: ChangeRequestSnapshot | null;
  changeRequestMerge?: ChangeRequestMerge;
  changeRequestStale?: boolean;
  changeRequestRefreshFailed?: boolean;
  changeRequestCheckFailed?: boolean;
  checkChangeRequestUpdates: ReturnType<typeof vi.fn<() => void>>;
  isPreparingChangeRequestSnapshot: boolean;
  changeRequestSnapshotError: GitHubChangeRequestError | null;
  selectChangeRequest: ReturnType<typeof vi.fn<(number?: number, path?: string | null) => void>>;
  selectChangeRequestFile: ReturnType<typeof vi.fn>;
  returnToChangeRequestOverview: ReturnType<typeof vi.fn>;
} = {
  repoPath: '/tmp/plant-project',
  repoStatus: { branch: 'main' },
  ghAuthStatus: null,
  changeRequests: [],
  changeRequestViewerLogin: 'current-user',
  changeRequestsMayHaveMore: false,
  isLoadingChangeRequests: false,
  changeRequestError: { code: 'auth_required' as const },
  loadChangeRequests,
  selectedChangeRequest: null,
  changeRequestFiles: [],
  changeRequestTotalFiles: 0,
  isChangeRequestFilesTruncated: false,
  selectedChangeRequestFilePath: null,
  isLoadingChangeRequestDetail: false,
  changeRequestDetailError: null,
  changeRequestSnapshot: null,
  checkChangeRequestUpdates: vi.fn(),
  isPreparingChangeRequestSnapshot: false,
  changeRequestSnapshotError: null,
  selectChangeRequest: vi.fn(),
  selectChangeRequestFile: vi.fn(),
  returnToChangeRequestOverview: vi.fn(),
};

const watch = () => { repoState.checkChangeRequestUpdates(); };
const repoListeners = new Set<() => void>();
let repoRevision = 0;
const subscribeToRepo = (listener: () => void): (() => void) => {
  repoListeners.add(listener);
  return () => { repoListeners.delete(listener); };
};
const updateRepo = (): void => act(() => {
  repoRevision += 1;
  repoListeners.forEach((listener) => listener());
});

vi.mock('../../../domain/repo/services/repo-commands', () => ({
  EnsureChangeRequestFileContent: (...args: unknown[]) => ensureFileContent(...args),
}));

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureFileComparison: (...args: unknown[]) => captureFile(...args),
  CaptureACDComparison: (...args: unknown[]) => captureACD(...args),
  ReadACDComparisonField: (...args: unknown[]) => {
    const pending = readACDField(...args);
    return Object.assign(pending, { cancelOn: () => pending });
  },
  ReadChangeRequestMedia: (...args: unknown[]) => readMedia(...args),
}));

vi.mock('../../../viewers/components/text/CodeMirrorTextViewer', () => ({
  default: ({ content }: { content: string }) => <pre>{content}</pre>,
}));

vi.mock('../../../viewers/components/file/ACDPreviewViewer', () => ({
  CapturedACDPreview: ({ revision }: { revision: { sourceSha256: string; files?: { contentBase64: string }[] } }) =>
    <div><span>{revision.sourceSha256}</span><span>{revision.files?.[0]?.contentBase64}</span></div>,
}));

vi.mock('../../../viewers/components/shared/DiffRenderer', () => ({
  DiffRenderer: (props: { capture?: { kind: string }; newSide?: { kind?: string }; fileDiff?: { rawDiff?: string; hasError?: boolean }; onRetryTextDiff?: () => void }) =>
    props.fileDiff?.hasError ? <button onClick={props.onRetryTextDiff}>Retry patch</button> : (
    <div data-testid="diff-renderer" data-side={props.newSide?.kind} data-capture={props.capture?.kind}>{props.fileDiff?.rawDiff}</div>
  ),
}));

vi.mock('../../../context', () => ({
  useLayout: () => ({ sidebarCollapsed, showChangeRequestPreviewFiles, setSidebarCollapsed }),
  useRepo: () => {
    useSyncExternalStore(subscribeToRepo, () => repoRevision);
    const { read } = useMemo(() => createReviewReads(() => {}), [repoState.changeRequestSnapshot?.handle]);
    const [view, setView] = useState<ReviewPresentation>({ mode: 'pretty', merged: false });
    return { ...repoState, review: {
      state: { ...repoState, view },
      actions: {
        open: repoState.selectChangeRequest, selectFile: repoState.selectChangeRequestFile,
        close: repoState.returnToChangeRequestOverview, check: repoState.checkChangeRequestUpdates, watch, read,
        refresh: () => repoState.selectChangeRequest(repoState.selectedChangeRequest?.number, repoState.selectedChangeRequestFilePath),
        present: (changes: Partial<ReviewPresentation>) => setView(old => ({ ...old, ...changes })),
      },
      capabilities: { canRefresh: !['CLOSED', 'MERGED'].includes(repoState.selectedChangeRequest?.state ?? '')
        && !repoState.isLoadingChangeRequestDetail && !repoState.isPreparingChangeRequestSnapshot
        && (!repoState.changeRequestSnapshot || !!repoState.changeRequestMerge) },
    } };
  },
}));

let showChangeRequestPreviewFiles = false;
let sidebarCollapsed = false;

vi.mock('../../../shared/runtime/browser', () => ({
  openExternalUrl: (url: string) => openExternalUrl(url),
}));

vi.mock('../../auth/hooks/useGitHubDeviceFlow', () => ({
  useGitHubDeviceFlow: () => ({
    deviceFlow: { isOpen: false, userCode: '', verificationUrl: '' },
    startDeviceFlow,
    closeDeviceFlow,
    handleDeviceFlowOpenChange: vi.fn(),
  }),
}));

vi.mock('../../auth/components/GitHubDeviceFlowModal', () => ({
  default: () => null,
}));

vi.mock('../components/CreateChangeRequestDialog', () => ({ default: ({ open }: { open: boolean }) => open ? <div data-testid="create-dialog" /> : null }));

import ReviewsPage from './ReviewsPage';
import ReviewsView from '../components/ReviewsView';

const mixerRequest: GitHubChangeRequest = {
  number: 42,
  title: 'Update mixer sequence',
  body: 'Adds the requested mixer interlock.',
  url: 'https://github.com/iofabrik/plant-project/pull/42',
  state: 'OPEN',
  isDraft: false,
  author: { login: 'operator' },
  headRefName: 'work/mixer-interlock',
  headRefOid: 'head-oid',
  baseRefName: 'main',
  baseRefOid: 'base-oid',
  reviewDecision: '',
  mergeStateStatus: 'CLEAN',
  isCrossRepository: false,
  createdAt: '2026-07-20T10:00:00Z',
  updatedAt: '2026-07-21T10:00:00Z',
  reviewers: [{ login: 'reviewer', name: 'Review Engineer' }],
};

describe('ReviewsPage', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each(['main', 'master', 'Release/2026', 'work'])('allows a request from branch %s', (branch) => {
    repoState.repoStatus = { branch };
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = null;
    render(<ReviewsPage />);
    const create = screen.getByRole('button', { name: 'Create Change Request' });
    expect(create).toBeEnabled();
    fireEvent.click(create);
    expect(screen.getByTestId('create-dialog')).toBeInTheDocument();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    showChangeRequestPreviewFiles = false;
    sidebarCollapsed = false;
    repoState.changeRequestError = { code: 'auth_required' };
    repoState.selectedChangeRequest = null;
    repoState.selectedChangeRequestFilePath = null;
    repoState.changeRequests = [];
    repoState.isLoadingChangeRequests = false;
    repoState.changeRequestFiles = [];
    repoState.changeRequestTotalFiles = 0;
    repoState.isChangeRequestFilesTruncated = false;
    repoState.isLoadingChangeRequestDetail = false;
    repoState.changeRequestDetailError = null;
    repoState.changeRequestSnapshot = null;
    repoState.changeRequestMerge = undefined;
    repoState.changeRequestStale = false;
    repoState.changeRequestRefreshFailed = false;
    repoState.changeRequestCheckFailed = false;
    repoState.isPreparingChangeRequestSnapshot = false;
    repoState.changeRequestSnapshotError = null;
    ensureFileContent.mockResolvedValue({ comparable: true, errorCode: '' });
    captureACD.mockResolvedValue({ fileDiffs: [] });
    captureFile.mockImplementation(async (_repo, { oldRef, newRef }) => ({
      oldRevision: { state: 'present', revision: oldRef }, newRevision: { state: 'present', revision: newRef },
      fileDiff: { rawDiff: `${oldRef} to ${newRef}` },
    }));
  });

  it('starts the shared GitHub device flow when authentication is required', () => {
    render(<ReviewsPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub' }));

    expect(startDeviceFlow).toHaveBeenCalledOnce();
  });

  it('keeps the table and filters available while the initial list loads', () => {
    repoState.changeRequestError = null;
    repoState.isLoadingChangeRequests = true;

    render(<ReviewsPage />);

    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Loading Change Requests');
    expect(screen.getByRole('textbox', { name: 'Search Change Requests' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Refresh Change Requests' })).toBeDisabled();
    expect(screen.getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual([
      'Change Request', 'Author', 'Branch', 'Review', 'Updated',
    ]);
    expect(screen.queryByText(/No Change Requests match/)).not.toBeInTheDocument();
  });

  it('replaces initial loading with the returned requests', () => {
    repoState.changeRequestError = null;
    repoState.isLoadingChangeRequests = true;
    render(<ReviewsPage />);

    repoState.changeRequests = [mixerRequest];
    repoState.isLoadingChangeRequests = false;
    updateRepo();

    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'false');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Update mixer sequence/ }));
    expect(repoState.selectChangeRequest).toHaveBeenCalledWith(42);
  });

  it('shows the empty state only after the list finishes loading', () => {
    repoState.changeRequestError = null;
    repoState.isLoadingChangeRequests = true;
    render(<ReviewsPage />);

    repoState.isLoadingChangeRequests = false;
    updateRepo();

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText(/No Change Requests match/)).toBeInTheDocument();
  });

  it('replaces loading with the existing recovery action when the request fails', () => {
    repoState.changeRequestError = null;
    repoState.isLoadingChangeRequests = true;
    render(<ReviewsPage />);

    repoState.isLoadingChangeRequests = false;
    repoState.changeRequestError = { code: 'auth_required' };
    updateRepo();

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub' }));
    expect(startDeviceFlow).toHaveBeenCalledOnce();
  });

  it('keeps cached requests and the current filter usable during refresh', () => {
    repoState.changeRequestError = null;
    repoState.changeRequests = [mixerRequest];
    render(<ReviewsPage />);
    const search = screen.getByRole('textbox', { name: 'Search Change Requests' });
    fireEvent.change(search, { target: { value: 'mixer' } });
    const request = screen.getByRole('button', { name: /Update mixer sequence/ });

    repoState.isLoadingChangeRequests = true;
    updateRepo();

    expect(search).toHaveValue('mixer');
    expect(screen.getByRole('status')).toHaveTextContent('Loading Change Requests');
    expect(screen.getByRole('button', { name: /Update mixer sequence/ })).toBe(request);
    fireEvent.click(request);
    expect(repoState.selectChangeRequest).toHaveBeenCalledWith(42);
  });

  it('filters the table locally and loads a selected Change Request', () => {
    repoState.changeRequestError = null;
    repoState.changeRequests = [mixerRequest];

    render(<ReviewsPage />);

    fireEvent.change(screen.getByRole('textbox', { name: 'Search Change Requests' }), { target: { value: 'mixer' } });
    fireEvent.click(screen.getByRole('button', { name: /Update mixer sequence/i }));

    expect(repoState.selectChangeRequest).toHaveBeenCalledWith(42);
  });

  it('leads with the author excerpt and review need, with full context on request', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = {
      ...mixerRequest,
      body: '<!-- Template instructions -->\n## Summary\nAdds the requested mixer interlock.\n\nUpdates the commissioning checklist.',
      reviewDecision: 'REVIEW_REQUIRED',
      mergeStateStatus: 'BLOCKED',
    };
    repoState.changeRequestFiles = [
      { path: 'logic/Mixer.L5X', status: 'modified', additions: 12, deletions: 4 },
      { path: 'hmi/panel.json', status: 'modified', additions: 3, deletions: 1 },
      { path: 'docs/notes.txt', status: 'added', additions: 5, deletions: 0 },
    ];

    render(<ReviewsPage />);

    expect(screen.getByRole('heading', { name: 'Update mixer sequence' })).toBeVisible();
    expect(screen.getByText('#42')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Review needed' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Browse changed files' })).toBeEnabled();
    expect(screen.getByText('Adds the requested mixer interlock.')).toBeVisible();
    expect(screen.getByText('work/mixer-interlock')).not.toBeVisible();
    expect(screen.getByText('Merge blocked on GitHub')).not.toBeVisible();
    expect(screen.queryByTestId('change-request-viewer')).not.toBeInTheDocument();
    expect(screen.getByTestId('change-request-file-summary')).toHaveTextContent('3 files changed');
    expect(screen.getByText(/Updates the commissioning checklist/)).not.toBeVisible();
    expect(screen.getByText('Review Engineer')).not.toBeVisible();

    fireEvent.click(screen.getByText('Request details'));

    expect(screen.getByText('work/mixer-interlock')).toBeVisible();
    expect(screen.getByText('Merge blocked on GitHub')).toBeVisible();
    expect(screen.getByText(/Updates the commissioning checklist/)).toBeVisible();
    expect(screen.getByText('operator')).toBeVisible();
    expect(screen.getByText('Requested reviewers')).toBeVisible();
    expect(screen.getByText('Review Engineer')).toBeVisible();
  });

  it.each([false, true])('focuses changed files and opens the sidebar only when collapsed (%s)', async (collapsed) => {
    sidebarCollapsed = collapsed;
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = mixerRequest;
    repoState.changeRequestFiles = [{ path: 'logic/Mixer.L5X', status: 'modified', additions: 1, deletions: 1 }];

    render(<><ReviewsView /><ReviewsPage /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Browse changed files' }));

    expect(setSidebarCollapsed.mock.calls).toEqual(collapsed ? [[false]] : []);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Changed files', level: 3 })).toHaveFocus());
  });

  it('returns from a selected file to its request overview', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = {
      number: 42,
      title: 'Update mixer sequence',
      author: { login: 'operator' },
    } as GitHubChangeRequest;

    repoState.changeRequestFiles = [{ path: 'logic/Mixer.L5X', status: 'modified', additions: 1, deletions: 1 }];
    render(<ReviewsPage />);
    expect(screen.getByRole('button', { name: 'Back to Change Requests' })).toBeVisible();

    repoState.selectedChangeRequestFilePath = 'logic/Mixer.L5X';
    updateRepo();
    expect(screen.getByTestId('change-request-header')).toHaveTextContent('logic/Mixer.L5X');
    expect(screen.queryByTestId('change-request-overview')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to overview' }));
    expect(repoState.selectChangeRequestFile).toHaveBeenCalledWith(null);
    expect(repoState.returnToChangeRequestOverview).not.toHaveBeenCalled();

    repoState.selectedChangeRequestFilePath = null;
    updateRepo();
    expect(screen.getByTestId('change-request-overview')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Update mixer sequence' })).toBeVisible();
  });

  it('summarises changed project files in plain language before any diff is opened', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = { number: 42, mergeStateStatus: 'BLOCKED' } as GitHubChangeRequest;
    repoState.changeRequestFiles = [
      { path: 'logic/Mixer.L5X', status: 'modified', additions: 12, deletions: 4 },
      { path: 'logic/Filler.L5X', status: 'modified', additions: 2, deletions: 0 },
      { path: 'hmi/panel.json', status: 'modified', additions: 3, deletions: 1 },
    ];

    render(<ReviewsPage />);

    expect(screen.getByTestId('change-request-file-summary')).toHaveTextContent('3 files changed');
    expect(screen.getByRole('heading', { name: 'Merge blocked on GitHub' })).toBeVisible();
    expect(screen.queryByText('BLOCKED')).not.toBeInTheDocument();
  });

  it('only reports an empty change set once the files finish loading', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = mixerRequest;
    repoState.isLoadingChangeRequestDetail = true;
    render(<ReviewsPage />);

    expect(screen.getByRole('status')).toHaveTextContent('Checking which project files changed');

    repoState.isLoadingChangeRequestDetail = false;
    updateRepo();

    expect(screen.getByRole('status')).toHaveTextContent('No project files changed.');
  });

  it('explains a file-list failure without reporting an empty change set', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = mixerRequest;
    repoState.changeRequestDetailError = { code: 'network_unavailable' };
    render(<ReviewsPage />);

    expect(screen.getByRole('status')).toHaveTextContent(
      'Changed files could not be loaded. Check your connection and try again.',
    );
    expect(screen.queryByText('No project files changed.')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: mixerRequest.title })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open on GitHub' })).toBeEnabled();
  });

  it('states the scope of a partial file list and lets the reviewer open GitHub', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = mixerRequest;
    repoState.changeRequestFiles = [{ path: 'logic/Mixer.L5X', status: 'modified', additions: 12, deletions: 4 }];
    repoState.changeRequestTotalFiles = 400;
    repoState.isChangeRequestFilesTruncated = true;
    render(<ReviewsPage />);

    expect(screen.getByRole('status')).toHaveTextContent(
      'GitHub returned 1 of 400 changed files. Open on GitHub to see the full list.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open on GitHub' }));
    expect(openExternalUrl).toHaveBeenCalledWith(mixerRequest.url);
  });

  it('counts matching ACD preview files separately in the overview', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = { number: 12, title: 'Update mixer' } as GitHubChangeRequest;
    repoState.changeRequestFiles = [
      'logic/Mixer.ACD',
      'notes/Mixer.txt',
      'logic/Mixer.preview/RSLogix5000Content/Logic.xml',
      'logic/Mixer.preview/RSLogix5000Content/Tags.xml',
    ].map((path) => ({ path, status: 'modified', additions: 1, deletions: 1 }));

    render(<ReviewsPage />);

    expect(screen.getByTestId('change-request-file-summary')).toHaveTextContent(
      '1 ACD project file, 1 other file · 2 ACD preview files hidden',
    );
    showChangeRequestPreviewFiles = true;
    updateRepo();
    expect(screen.getByTestId('change-request-file-summary')).toHaveTextContent(
      '1 ACD project file, 1 other file · 2 ACD preview files grouped under project files',
    );
  });

  it('hides the selected preview diff when matching preview changes are turned off', () => {
    const preview = 'logic/Mixer.preview/RSLogix5000Content/Logic.xml';
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = mixerRequest;
    repoState.changeRequestFiles = ['logic/Mixer.ACD', preview].map((path) => ({
      path, status: 'modified', additions: 1, deletions: 1,
    }));
    repoState.selectedChangeRequestFilePath = preview;
    showChangeRequestPreviewFiles = true;
    render(<ReviewsPage />);

    expect(screen.getByTestId('change-request-viewer')).toBeVisible();
    showChangeRequestPreviewFiles = false;
    updateRepo();

    expect(screen.queryByTestId('change-request-viewer')).not.toBeInTheDocument();
    expect(screen.getByTestId('change-request-overview')).toBeVisible();
  });

  it('opens the request on GitHub from the detail header', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = {
      number: 42,
      url: 'https://github.com/iofabrik/plant-project/pull/42',
    } as GitHubChangeRequest;

    render(<ReviewsPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/iofabrik/plant-project/pull/42');
  });

  it('reports a failed Change Request open instead of silently staying on the list', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = null;
    repoState.changeRequestDetailError = { code: 'permission_denied' };

    render(<ReviewsPage />);

    expect(screen.getByTestId('change-request-detail-error')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('GitHub did not grant access to this project');
    expect(screen.getByText(/ask an owner to check IOFabrik Desktop's access/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Change Requests' }));

    expect(repoState.returnToChangeRequestOverview).toHaveBeenCalledOnce();
  });

  it('shows progress while a Change Request is opening', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = null;
    repoState.isLoadingChangeRequestDetail = true;

    render(<ReviewsPage />);

    expect(screen.getByTestId('change-request-detail-loading')).toBeInTheDocument();
  });

  it.each([
    ['logic/Mixer.L5X', true],
    ['logic/Mixer.ACD', true],
    ['logic/Mixer.L5K', false],
    ['logic/Mixer.preview/RSLogix5000Content/Controller.xml', false],
  ])('reports snapshot progress for %s while the changed files download', (path, showBar) => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = { number: 42 } as GitHubChangeRequest;
    repoState.changeRequestFiles = [{ path, status: 'modified', additions: 1, deletions: 0 }];
    repoState.isPreparingChangeRequestSnapshot = true;

    render(<ReviewsPage />);
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    repoState.selectedChangeRequestFilePath = path;
    updateRepo();

    expect(screen.getByTestId('change-request-preview-preparing')).toBeInTheDocument();
    expect(screen.getByText('Downloading the changed files')).toBeVisible();
    const progress = screen.queryByRole('progressbar', { name: 'Downloading the changed files' });
    if (showBar) expect(progress).toBeVisible();
    else expect(progress).not.toBeInTheDocument();
    expect(screen.queryByTestId('diff-renderer')).not.toBeInTheDocument();
  });

  it('prepares and compares the exact snapshot commits', async () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = { number: 42 } as GitHubChangeRequest;
    repoState.selectedChangeRequestFilePath = 'logic/Mixer.L5X';
    repoState.changeRequestFiles = [{ path: 'logic/Mixer.L5X', status: 'modified', additions: 1, deletions: 0 }];
    repoState.changeRequestSnapshot = {
      handle: 'review', number: 42,
      headRef: 'refs/iofabrik/change-requests/42/head',
      baseRef: 'refs/iofabrik/change-requests/42/base',
      headOid: '93ddb727e149a1dbab7c385d012f95ff22c853ca',
      baseOid: 'base-oid',
      baseTipOid: 'tip-oid',
    } as ChangeRequestSnapshot;

    render(<ReviewsPage />);

    expect(screen.getByRole('progressbar', { name: 'Preparing this file' })).toBeVisible();
    await screen.findByTestId('diff-renderer');
    expect(screen.getByTitle('logic/Mixer.L5X')).toBeVisible();
    expect(screen.getByTitle('93ddb727e149a1dbab7c385d012f95ff22c853ca')).toHaveTextContent('Revision 93ddb72');
    expect(screen.queryByRole('progressbar', { name: 'Preparing this file' })).not.toBeInTheDocument();
    expect(captureFile).toHaveBeenCalledWith(repoState.repoPath, expect.objectContaining({
      kind: 'local-merge', oldRef: 'base-oid', newRef: '93ddb727e149a1dbab7c385d012f95ff22c853ca',
    }));
    expect(ensureFileContent).toHaveBeenCalledWith(
      '/tmp/plant-project',
      'base-oid',
      'logic/Mixer.L5X',
      '93ddb727e149a1dbab7c385d012f95ff22c853ca',
      'logic/Mixer.L5X',
    );
  });

  it('checks a new revision again even when its private refs and file path are unchanged', async () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = mixerRequest;
    repoState.selectedChangeRequestFilePath = 'logic/Mixer.L5X';
    repoState.changeRequestFiles = [{ path: 'logic/Mixer.L5X', status: 'modified', additions: 1, deletions: 0 }];
    const snapshot = {
      number: 42, headRef: 'request-head', baseRef: 'request-base',
      headOid: 'aaa1111', baseOid: 'bbb2222', baseTipOid: 'bbb2222',
    } as ChangeRequestSnapshot;
    repoState.changeRequestSnapshot = snapshot;
    render(<ReviewsPage />);
    await screen.findByTestId('diff-renderer');
    expect(captureFile).toHaveBeenLastCalledWith(repoState.repoPath, expect.objectContaining({ newRef: 'aaa1111' }));

    let finishCheck!: (result: { comparable: boolean; errorCode: string }) => void;
    ensureFileContent.mockImplementationOnce(() => new Promise((resolve) => { finishCheck = resolve; }));
    repoState.changeRequestSnapshot = { ...snapshot, headOid: 'ccc3333' };
    updateRepo();

    expect(screen.getByTestId('change-request-header')).toHaveTextContent('Revision ccc3333');
    expect(screen.queryByTestId('diff-renderer')).not.toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Preparing this file' })).toBeVisible();
    await waitFor(() => expect(ensureFileContent).toHaveBeenCalledTimes(2));
    await act(async () => finishCheck({ comparable: true, errorCode: '' }));
    expect(screen.getByTestId('diff-renderer')).toBeVisible();
    expect(captureFile).toHaveBeenLastCalledWith(repoState.repoPath, expect.objectContaining({ newRef: 'ccc3333' }));
    expect(ensureFileContent).toHaveBeenCalledTimes(2);
  });

  it('retries an outdated comparison for the selected file', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = mixerRequest;
    repoState.selectedChangeRequestFilePath = 'logic/Mixer.L5X';
    repoState.changeRequestFiles = [{ path: 'logic/Mixer.L5X', status: 'modified', additions: 1, deletions: 0 }];
    repoState.changeRequestSnapshotError = { code: 'snapshot_stale' };

    render(<ReviewsPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(repoState.selectChangeRequest).toHaveBeenCalledWith(42, 'logic/Mixer.L5X');
  });

  function openCapturedReview(path = 'logic.txt') {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = mixerRequest;
    repoState.selectedChangeRequestFilePath = path;
    repoState.changeRequestFiles = [{ path, status: 'modified', additions: 1, deletions: 1 }];
    repoState.changeRequestSnapshot = {
      handle: 'review', number: 42, baseOid: 'common', headOid: 'head', baseTipOid: 'target', headRef: 'source', baseRef: 'base',
    };
  }

  it('rechecks a retained review on return from Explorer without a window focus event', async () => {
    openCapturedReview();
    const first = render(<ReviewsPage />);
    await screen.findByTestId('diff-renderer');
    first.unmount();
    repoState.checkChangeRequestUpdates.mockClear();
    render(<ReviewsPage />);
    expect(repoState.checkChangeRequestUpdates).toHaveBeenCalledOnce();
    expect(await screen.findByTestId('diff-renderer')).toHaveTextContent('common to head');
  });

  it('retries a failed patch against the same capture without refreshing the request', async () => {
    openCapturedReview();
    captureFile.mockResolvedValueOnce({
      oldRevision: { state: 'present' }, newRevision: { state: 'present' },
      fileDiff: { hasError: true, error: 'Could not load patch' },
    });
    render(<ReviewsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry patch' }));
    expect(await screen.findByTestId('diff-renderer')).toHaveTextContent('common to head');
    expect(captureFile.mock.calls[0]).toEqual(captureFile.mock.calls[1]);
    expect(repoState.selectChangeRequest).not.toHaveBeenCalled();
  });

  it('uses the verified full-file capture for large text with a small patch', async () => {
    openCapturedReview('export.csv');
    ensureFileContent.mockResolvedValue({ comparable: true, oldSide: { size: 12_000_000 }, newSide: { size: 12_000_000 } });
    captureFile.mockResolvedValueOnce({
      oldRevision: { state: 'present' }, newRevision: { state: 'present' },
      fileDiff: { rawDiff: '-before\n+after\n' },
    });
    render(<ReviewsPage />);
    expect(await screen.findByTestId('diff-renderer')).toHaveTextContent('-before +after');
    expect(captureFile).toHaveBeenCalledWith(repoState.repoPath,
      expect.objectContaining({ path: 'export.csv', oldRef: 'common', newRef: 'head' }));
  });

  it('keeps Diff available while preparing, then shows the actual clean result with a partial list and another conflict', async () => {
    openCapturedReview();
    repoState.changeRequestTotalFiles = 12;
    repoState.isChangeRequestFilesTruncated = true;
    render(<><ReviewsView /><ReviewsPage /></>);
    expect(await screen.findByTestId('diff-renderer')).toHaveTextContent('common to head');
    expect(screen.getByRole('button', { name: 'Merged Preview' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Refresh review' })).not.toBeInTheDocument();
    const merged = { path: 'logic.txt', state: 'present', ref: 'result-tree', fingerprint: 'result' };
    repoState.changeRequestMerge = { files: [{ path: 'logic.txt', merged }], conflictCount: 1 };
    captureFile.mockResolvedValueOnce({
      oldRevision: { state: 'present' }, newRevision: { state: 'present', content: 'source plus target' }, fileDiff: { binary: false },
    });
    updateRepo();
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    expect(await screen.findByText('source plus target')).toBeVisible();
    expect(captureFile).toHaveBeenCalledWith(repoState.repoPath, expect.objectContaining({ oldRef: 'result-tree', newRef: 'result-tree' }));
    expect(screen.getByText('Showing 1 of 12')).toBeVisible();
    expect(screen.getByText(/Other files have conflicts/)).toBeVisible();
    repoState.changeRequestStale = true;
    repoState.changeRequestRefreshFailed = true;
    repoState.changeRequestError = { code: 'auth_required' };
    updateRepo();
    expect(screen.getByText(/Out of date/)).toBeVisible();
    expect(screen.getByText('source plus target')).toBeVisible();
    for (const id of ['change-request-header', 'change-request-truncation-banner']) {
      fireEvent.click(within(screen.getByTestId(id)).getByRole('button', { name: 'Open on GitHub' }));
    }
    expect(openExternalUrl.mock.calls).toEqual([[mixerRequest.url], [mixerRequest.url]]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh review' }));
    expect(repoState.selectChangeRequest).toHaveBeenCalledWith(42, 'logic.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Diff' }));
    expect(await screen.findByTestId('diff-renderer')).toHaveTextContent('common to head');
  });

  it('does not replace a refreshed preview with a late read of the same path', async () => {
    openCapturedReview();
    const prepared = (ref: string) => ({
      files: [{ path: 'logic.txt', merged: { path: 'logic.txt', state: 'present', ref, fingerprint: ref } }], conflictCount: 0,
    });
    const output = (content: string) => ({
      oldRevision: { state: 'present' }, newRevision: { state: 'present', content }, fileDiff: { binary: false },
    });
    repoState.changeRequestMerge = prepared('first-tree');
    render(<ReviewsPage />);
    await screen.findByTestId('diff-renderer');
    let finish!: (value: unknown) => void;
    captureFile.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    await waitFor(() => expect(captureFile).toHaveBeenCalledWith(repoState.repoPath,
      expect.objectContaining({ oldRef: 'first-tree', newRef: 'first-tree' })));

    repoState.changeRequestSnapshot = { ...repoState.changeRequestSnapshot!, handle: 'replacement', baseTipOid: 'later-target' };
    repoState.changeRequestMerge = prepared('next-tree');
    captureFile.mockResolvedValueOnce(output('new result'));
    updateRepo();
    expect(await screen.findByText('new result')).toBeVisible();
    await act(async () => { finish(output('retired result')); });
    expect(screen.queryByText('retired result')).not.toBeInTheDocument();
    expect(screen.getByText('new result')).toBeVisible();
    expect(captureFile).toHaveBeenLastCalledWith(repoState.repoPath,
      expect.objectContaining({ oldRef: 'next-tree', newRef: 'next-tree' }));
  });

  it('shows both branch comparisons against the same base with no local resolution controls', async () => {
    openCapturedReview();
    const version = (ref: string) => ({ state: 'present', ref, path: 'logic.txt', fingerprint: ref });
    repoState.changeRequestMerge = {
      conflictCount: 1, files: [{ path: 'logic.txt', conflict: {
        path: 'logic.txt', status: 'modified', conflicted: true,
        base: { ...version('common'), path: 'old[1].txt' }, current: { ...version('target'), path: 'left.txt' },
        incoming: version('head'),
      } }],
    };
    render(<><ReviewsView /><ReviewsPage /></>);
    const pairs = await screen.findAllByTestId('diff-renderer');
    expect(pairs.map(item => item.textContent)).toEqual(['common to target', 'common to head']);
    expect(captureFile.mock.calls.map(([, pair]) => pair)).toEqual([
      expect.objectContaining({ oldPath: 'old[1].txt', path: 'left.txt', status: 'renamed' }),
      expect.objectContaining({ oldPath: 'old[1].txt', path: 'logic.txt', status: 'renamed' }),
    ]);
    expect(screen.getByText('Changes from main')).toBeVisible();
    expect(screen.getByText('Changes from work/mixer-interlock')).toBeVisible();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Merged Preview' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open on GitHub' }));
    expect(openExternalUrl).toHaveBeenCalledWith(mixerRequest.url);
  });

  it('keeps one PLC comparison for both sides of a conflicted L5X rename', async () => {
    openCapturedReview();
    const version = (ref: string, path: string) => ({ state: 'present', ref, path, fingerprint: ref });
    repoState.changeRequestMerge = {
      conflictCount: 1, files: [{ path: 'logic.txt', conflict: {
        path: 'logic.txt', status: 'renamed', conflicted: true,
        base: { ...version('common', 'logic.L5X'), mode: '100644' },
        current: { ...version('target', 'logic.L5X'), mode: '100644' },
        incoming: { ...version('head', 'logic.txt'), mode: '100755' },
      } }],
    };
    render(<ReviewsPage />);
    const pairs = await screen.findAllByTestId('diff-renderer');
    expect(pairs.map(item => item.dataset.capture)).toEqual(['l5x', 'l5x']);
    expect(screen.getByRole('heading', { name: /Changes from main/ })).toHaveTextContent('Regular file');
    expect(screen.getByRole('heading', { name: /Changes from work\/mixer-interlock/ })).toHaveTextContent('Executable file');
    expect(screen.getByRole('button', { name: 'Raw' })).toBeVisible();
    expect(captureFile).toHaveBeenCalledWith(repoState.repoPath,
      expect.objectContaining({ oldPath: 'logic.L5X', path: 'logic.txt', oldRef: 'common', newRef: 'head' }));
  });

  it('keeps the captured request Diff when a conflict has no verified common base', async () => {
    openCapturedReview();
    render(<ReviewsPage />);
    expect(await screen.findByTestId('diff-renderer')).toHaveTextContent('common to head');
    const version = (ref: string) => ({ state: 'present', ref, path: 'logic.txt', fingerprint: ref });
    repoState.changeRequestMerge = {
      conflictCount: 1, files: [{ path: 'logic.txt', before: version('common'), after: version('head'), conflict: {
        path: 'logic.txt', status: 'modified', conflicted: true,
        base: { ...version(''), state: 'unavailable' }, current: version('target'), incoming: version('head'),
      } }],
    };
    updateRepo();
    expect(screen.getByTestId('diff-renderer')).toHaveTextContent('common to head');
    expect(screen.getByText(/could not verify a shared base/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Merged Preview' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open on GitHub' })).toBeEnabled();
    expect(captureFile).toHaveBeenCalledOnce();
  });

  it.each([
    ['Mixer.preview/notes.txt', false],
    ['Mixer.preview/manifest.json', true],
    ['Mixer.preview/RSLogix5000Content/Routine.xml', true],
  ] as const)('keeps a conflict in %s selectable when preview changes are hidden', async (path, previewConflict) => {
    openCapturedReview(path);
    const clean = 'Mixer.preview/.gitattributes';
    repoState.changeRequestFiles.push(
      { path: 'Mixer.ACD', status: 'modified', additions: 1, deletions: 1 },
      { path: clean, status: 'modified', additions: 1, deletions: 1 },
    );
    render(<><ReviewsView /><ReviewsPage /></>);
    const version = (ref: string) => ({ state: 'present', ref, path, fingerprint: ref });
    repoState.changeRequestMerge = {
      conflictCount: 1, files: [{ path: 'Mixer.ACD', previewConflict }, { path, conflict: {
        path, status: 'modified', conflicted: true,
        base: version('common'), current: version('target'), incoming: version('head'),
      } }],
    };
    updateRepo();
    const row = screen.getByRole('button', { name: path });
    expect(row).toHaveTextContent('Conflict');
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('button', { name: clean })).not.toBeInTheDocument();
    expect(screen.getByText(/1 ACD preview file hidden/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Mixer.ACD' })).toHaveTextContent(previewConflict ? 'Preview conflict' : /^Mixer\.ACD$/);
    expect(await screen.findAllByTestId('diff-renderer')).toHaveLength(2);
    showChangeRequestPreviewFiles = true;
    updateRepo();
    expect(screen.getByRole('button', { name: path })).toHaveTextContent('Conflict');
    expect(screen.getByRole('button', { name: 'ACD preview changes (1) for Mixer.ACD' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('flags hidden preview conflicts and explains the missing result without blocking Diff', async () => {
    openCapturedReview('Mixer.ACD');
    repoState.changeRequestFiles.push({ path: 'Mixer.preview/manifest.json', status: 'modified', additions: 1, deletions: 1 });
    repoState.changeRequestMerge = { conflictCount: 1, files: [{
      path: 'Mixer.ACD', previewConflict: true, merged: {
        path: 'Mixer.ACD', state: 'unavailable', ref: 'result', fingerprint: '', error: 'A required preview file has a conflict.',
      },
    }] };
    render(<><ReviewsView /><ReviewsPage /></>);
    expect(await screen.findByTestId('diff-renderer')).toBeVisible();
    expect(screen.getByText('Preview conflict')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    expect(screen.getByText('A required preview file has a conflict.')).toBeVisible();
    expect(captureFile).not.toHaveBeenCalled();
  });

  it('shows a mode-only image change when preparation finishes without restarting Diff', async () => {
    const path = 'panel.png';
    openCapturedReview(path);
    readMedia.mockResolvedValue({ success: true, data: 'YWJj', size: 3, mimeType: 'image/png' });
    render(<ReviewsPage />);
    const diff = await screen.findByTestId('diff-renderer');
    expect(screen.queryByText(/Executable file/)).not.toBeInTheDocument();
    const before = { path, state: 'present', ref: 'common', fingerprint: 'same', mode: '100644' };
    const after = { ...before, ref: 'head', mode: '100755' };
    repoState.changeRequestMerge = {
      conflictCount: 0, files: [{ path, before, after, merged: { ...after, ref: 'result-tree' } }],
    };
    updateRepo();
    expect(await screen.findByText('Regular file → Executable file')).toBeVisible();
    expect(screen.getByTestId('diff-renderer')).toBe(diff);
    expect(readMedia).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    expect(screen.getByText('Executable file')).toBeVisible();
    expect(screen.queryByText('Regular file → Executable file')).not.toBeInTheDocument();
  });

  it.each(['panel.png', 'valve.step', 'drawing.pdf'])('compares and previews verified media bytes for %s', async path => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('Image', class {
      onload?: () => void;
      set src(_url: string) { this.onload?.(); }
    });
    openCapturedReview(path);
    const merged = { path, state: 'present', ref: 'result-tree', fingerprint: 'result' };
    repoState.changeRequestMerge = {
      conflictCount: 0, files: [{ path, merged, contentRef: 'target', contentPath: 'old.png' }],
    };
    readMedia.mockResolvedValue({ success: true, data: 'YWJj', size: 3, mimeType: 'image/png' });
    render(<ReviewsPage />);
    expect(await screen.findByTestId('diff-renderer')).toHaveAttribute('data-side', 'captured-binary');
    expect(readMedia.mock.calls).toEqual([[repoState.repoPath, 'common', path], [repoState.repoPath, 'head', path]]);
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    if (path === 'panel.png') {
      expect(await screen.findByAltText(path)).toHaveAttribute('src', 'data:image/png;base64,YWJj');
    } else if (path === 'drawing.pdf') {
      expect(await screen.findByTestId('pdf')).toHaveAttribute('data-source', 'data:application/pdf;base64,YWJj');
    } else {
      await waitFor(() => expect(loadModel).toHaveBeenCalledWith([expect.objectContaining({ name: path, size: 3 })]));
    }
    expect(screen.queryByTestId('diff-renderer')).not.toBeInTheDocument();
    expect(readDisk).not.toHaveBeenCalled();
    expect(ensureFileContent).toHaveBeenLastCalledWith(repoState.repoPath, '', '', 'target', 'old.png');
    expect(readMedia).toHaveBeenLastCalledWith(repoState.repoPath, 'result-tree', path);
    expect(captureFile).not.toHaveBeenCalled();
  });

  it('marks a stale merged preview unavailable while keeping the clean controller result', async () => {
    const path = 'Mixer.ACD';
    openCapturedReview(path);
    repoState.changeRequestMerge = {
      conflictCount: 0, files: [{ path, merged: { path, state: 'present', ref: 'tree', fingerprint: 'result' } }],
    };
    render(<ReviewsPage />);
    expect(await screen.findByTestId('diff-renderer')).toBeVisible();
    const stale = { state: 'unavailable', status: 'stale', sourceSha256: 'stale-source', files: [] };
    captureACD.mockResolvedValueOnce({ fileDiffs: [], oldRevision: stale, newRevision: stale });
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    expect(await screen.findByText('Preview unavailable for this ACD.')).toBeVisible();
    expect(screen.queryByText('stale-source')).not.toBeInTheDocument();
    expect(screen.queryByText('Conflict')).not.toBeInTheDocument();
    expect(captureACD).toHaveBeenLastCalledWith(repoState.repoPath, expect.objectContaining({ oldRef: 'tree', newRef: 'tree' }));
  });

  it('uses the captured ACD identity and preview without downloading the original', async () => {
    const path = 'Mixer.ACD';
    openCapturedReview(path);
    ensureFileContent.mockResolvedValue({ comparable: false, errorCode: 'content_lfs_unavailable' });
    repoState.changeRequestMerge = {
      conflictCount: 0, files: [{ path, merged: { path, state: 'present', ref: 'tree', fingerprint: 'result' },
        contentRef: 'head', contentPath: path }],
    };
    render(<ReviewsPage />);
    expect(await screen.findByTestId('diff-renderer')).toBeVisible();
    const staged = { fileDiffs: [], oldRevision: { files: [] }, transferFields: [0],
      newRevision: { state: 'present', sourceSha256: 'verified-source', files: [{ contentBase64: '' }] } };
    captureACD.mockResolvedValueOnce({ ...staged, transferId: 'expired' }).mockResolvedValueOnce({ ...staged, transferId: 'merged' });
    readACDField.mockRejectedValueOnce(new Error('expired')).mockResolvedValueOnce('').mockResolvedValueOnce('YWJj');
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry comparison' }));
    expect(await screen.findByText('verified-source')).toBeVisible();
    expect(readACDField).toHaveBeenCalledWith('expired', -1);
    expect(screen.getByText('YWJj')).toBeVisible();
    expect(readACDField).toHaveBeenCalledWith('merged', 0);
    expect(captureACD).toHaveBeenLastCalledWith(repoState.repoPath, expect.objectContaining({ oldRef: 'tree', newRef: 'tree' }));
    expect(ensureFileContent).not.toHaveBeenCalled();
  });

  it('keeps a generated controller comparison mounted when only the request status changes', async () => {
    const path = 'Mixer.preview/RSLogix5000Content/Controller.xml';
    openCapturedReview(path);
    showChangeRequestPreviewFiles = true;
    render(<ReviewsPage />);
    expect(await screen.findByTestId('diff-renderer')).toBeVisible();
    expect(captureACD).toHaveBeenCalledWith(repoState.repoPath, expect.objectContaining({ path }));
    repoState.selectedChangeRequest = { ...mixerRequest, state: 'CLOSED' };
    updateRepo();
    expect(screen.getByText(/Closed on GitHub/)).toBeVisible();
    expect(screen.getByTestId('diff-renderer')).toBeVisible();
    expect(ensureFileContent).toHaveBeenCalledTimes(1);
  });

  it('previews the selected generated XML when its ACD project is unavailable', async () => {
    const path = 'Mixer.preview/RSLogix5000Content/Controller.xml';
    openCapturedReview(path);
    showChangeRequestPreviewFiles = true;
    const merged = { path, state: 'present', ref: 'tree', fingerprint: 'result' };
    repoState.changeRequestMerge = { conflictCount: 0, files: [{ path, merged }] };
    captureACD.mockResolvedValueOnce({ hasError: true, error: 'Project unavailable' });
    captureFile.mockResolvedValueOnce({
      oldRevision: { state: 'present' }, newRevision: { state: 'present', content: '<Controller />' }, fileDiff: {},
    });
    render(<ReviewsPage />);
    expect(await screen.findByText('Project unavailable')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    expect(await screen.findByText('<Controller />')).toBeVisible();
    expect(captureFile).toHaveBeenCalledWith(repoState.repoPath, expect.objectContaining({ path, newRef: 'tree' }));
    expect(captureACD).toHaveBeenCalledTimes(1);
  });

  it('keeps the GitHub handoff when a large file is missing from the local cache and cannot download', async () => {
    openCapturedReview('panel.png');
    ensureFileContent.mockResolvedValue({ comparable: false, errorCode: 'content_lfs_unavailable' });
    render(<ReviewsPage />);
    const problem = await screen.findByTestId('change-request-preview-problem');
    expect(problem).toHaveTextContent('This file has not finished downloading');
    fireEvent.click(within(problem).getByRole('button', { name: 'Open on GitHub' }));
    expect(openExternalUrl).toHaveBeenCalledWith(mixerRequest.url);
    expect(readMedia).not.toHaveBeenCalled();
  });

  it('explains an unopenable file instead of mounting a viewer', async () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = { number: 42, url: 'https://github.com/x/y/pull/42' } as GitHubChangeRequest;
    repoState.selectedChangeRequestFilePath = 'models/plant.step';
    repoState.changeRequestFiles = [{ path: 'models/plant.step', status: 'modified', additions: 0, deletions: 0 }];
    repoState.changeRequestSnapshot = {
      handle: 'review', number: 42,
      headRef: 'refs/iofabrik/change-requests/42/head',
      baseRef: 'refs/iofabrik/change-requests/42/base',
      headOid: 'head-oid',
      baseOid: 'base-oid',
    } as ChangeRequestSnapshot;
    ensureFileContent.mockResolvedValue({ comparable: false, errorCode: 'content_too_large' });

    render(<ReviewsPage />);

    expect(await screen.findByTestId('change-request-preview-problem')).toHaveTextContent('This file is too large to preview');
    expect(screen.queryByTestId('diff-renderer')).not.toBeInTheDocument();
  });
});
