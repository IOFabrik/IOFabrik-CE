import { useSyncExternalStore } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ChangeRequestSnapshot,
  GitHubChangeRequest,
  GitHubChangeRequestError,
  GitHubChangeRequestFile,
} from '../../../domain/repo/context/RepoContext.types';

const { startDeviceFlow, loadChangeRequests, closeDeviceFlow, openExternalUrl, ensureFileContent } = vi.hoisted(() => ({
  startDeviceFlow: vi.fn(),
  loadChangeRequests: vi.fn(),
  closeDeviceFlow: vi.fn(),
  openExternalUrl: vi.fn(),
  ensureFileContent: vi.fn(),
}));

const repoState: {
  repoPath: string;
  repoStatus: { branch: string };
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
  isPreparingChangeRequestSnapshot: boolean;
  changeRequestSnapshotError: GitHubChangeRequestError | null;
  selectChangeRequest: ReturnType<typeof vi.fn>;
  returnToChangeRequestOverview: ReturnType<typeof vi.fn>;
  installRequiredPackages: ReturnType<typeof vi.fn>;
  isInstallingPackages: boolean;
} = {
  repoPath: '/tmp/plant-project',
  repoStatus: { branch: 'main' },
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
  isPreparingChangeRequestSnapshot: false,
  changeRequestSnapshotError: null,
  selectChangeRequest: vi.fn(),
  returnToChangeRequestOverview: vi.fn(),
  installRequiredPackages: vi.fn(),
  isInstallingPackages: false,
};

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

vi.mock('../../../viewers/components/shared/DiffRenderer', () => ({
  DiffRenderer: (props: { oldSide?: { ref?: string }; newSide?: { ref?: string } }) => (
    <div data-testid="diff-renderer" data-old-ref={props.oldSide?.ref} data-new-ref={props.newSide?.ref} />
  ),
}));

vi.mock('../../../context', () => ({
  useLayout: () => ({ showChangeRequestPreviewFiles }),
  useRepo: () => {
    useSyncExternalStore(subscribeToRepo, () => repoRevision);
    return repoState;
  },
}));

let showChangeRequestPreviewFiles = false;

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
    repoState.isPreparingChangeRequestSnapshot = false;
    repoState.changeRequestSnapshotError = null;
    ensureFileContent.mockResolvedValue({ comparable: true, errorCode: '' });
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

  it('keeps the viewer area empty until a changed file is selected', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = {
      number: 42,
      title: 'Update mixer sequence',
      body: 'Adds the requested mixer interlock.',
      url: 'https://github.com/iofabrik/plant-project/pull/42',
      author: { login: 'operator' },
      headRefName: 'work/mixer-interlock',
      baseRefName: 'main',
      reviewDecision: 'APPROVED',
      mergeStateStatus: 'CLEAN',
      reviewers: [{ login: 'reviewer', name: 'Review Engineer' }],
    } as GitHubChangeRequest;
    repoState.changeRequestFiles = [
      { path: 'logic/Mixer.L5X', status: 'modified', additions: 12, deletions: 4 },
      { path: 'hmi/panel.json', status: 'modified', additions: 3, deletions: 1 },
      { path: 'docs/notes.txt', status: 'added', additions: 5, deletions: 0 },
    ];

    render(<ReviewsPage />);

    expect(screen.getByTestId('change-request-header')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Collapse Change Request details' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('change-request-file-summary').closest('#change-request-details-42')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse Change Request details' }));

    expect(screen.getByRole('button', { name: 'Expand Change Request details' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('change-request-file-summary')).toBeVisible();
    expect(screen.getByText('Adds the requested mixer interlock.')).toBeVisible();
    expect(screen.getByText('operator')).toBeVisible();
    expect(screen.getByText('work/mixer-interlock to main')).toBeVisible();
    expect(screen.getByText('Review Engineer')).toBeVisible();
    expect(screen.getByText('Approved')).toBeVisible();
    expect(screen.getByTestId('change-request-viewer-empty')).toBeInTheDocument();
  });

  it('collapses details for a selected file and expands them again when it is cleared', () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = {
      number: 42,
      title: 'Update mixer sequence',
      author: { login: 'operator' },
    } as GitHubChangeRequest;

    repoState.changeRequestFiles = [{ path: 'logic/Mixer.L5X', status: 'modified', additions: 1, deletions: 1 }];
    const { rerender } = render(<ReviewsPage key="request-42-empty" />);
    expect(screen.getByRole('button', { name: 'Collapse Change Request details' })).toHaveAttribute('aria-expanded', 'true');

    repoState.selectedChangeRequestFilePath = 'logic/Mixer.L5X';
    rerender(<ReviewsPage key="request-42-file" />);

    expect(screen.getByRole('button', { name: 'Expand Change Request details' })).toHaveAttribute('aria-expanded', 'false');

    repoState.selectedChangeRequestFilePath = null;
    rerender(<ReviewsPage key="request-42-empty-again" />);

    expect(screen.getByRole('button', { name: 'Collapse Change Request details' })).toHaveAttribute('aria-expanded', 'true');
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

    expect(screen.getByTestId('change-request-file-summary')).toHaveTextContent(
      '2 ladder logic files, 1 HMI or configuration file',
    );
    expect(screen.getByText('Blocked by GitHub project rules')).toBeInTheDocument();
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
      'logic/Mixer.preview/Controller/Logic.xml',
      'logic/Mixer.preview/Controller/Tags.xml',
    ].map((path) => ({ path, status: 'modified', additions: 1, deletions: 1 }));

    render(<ReviewsPage />);

    expect(screen.getByTestId('change-request-file-summary')).toHaveTextContent(
      '1 other project file, 2 matching ACD preview files',
    );
  });

  it('hides the selected preview diff when matching preview changes are turned off', () => {
    const preview = 'logic/Mixer.preview/Controller/Logic.xml';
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
    expect(screen.getByTestId('change-request-viewer-empty')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Collapse Change Request details' })).toBeVisible();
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

    fireEvent.click(screen.getByRole('button', { name: 'Return to overview' }));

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

  it('renders the diff against the private snapshot refs once the file is comparable', async () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = { number: 42 } as GitHubChangeRequest;
    repoState.selectedChangeRequestFilePath = 'logic/Mixer.L5X';
    repoState.changeRequestFiles = [{ path: 'logic/Mixer.L5X', status: 'modified', additions: 1, deletions: 0 }];
    repoState.changeRequestSnapshot = {
      number: 42,
      headRef: 'refs/iofabrik/change-requests/42/head',
      baseRef: 'refs/iofabrik/change-requests/42/base',
      headOid: 'head-oid',
      baseOid: 'base-oid',
      baseTipOid: 'tip-oid',
    } as ChangeRequestSnapshot;

    render(<ReviewsPage />);

    expect(screen.getByRole('progressbar', { name: 'Preparing this file' })).toBeVisible();
    const renderer = await screen.findByTestId('diff-renderer');
    expect(screen.queryByRole('progressbar', { name: 'Preparing this file' })).not.toBeInTheDocument();
    expect(renderer).toHaveAttribute('data-old-ref', 'refs/iofabrik/change-requests/42/base');
    expect(renderer).toHaveAttribute('data-new-ref', 'refs/iofabrik/change-requests/42/head');
    expect(ensureFileContent).toHaveBeenCalledWith(
      '/tmp/plant-project',
      'refs/iofabrik/change-requests/42/base',
      'logic/Mixer.L5X',
      'refs/iofabrik/change-requests/42/head',
      'logic/Mixer.L5X',
    );
  });

  it('explains an unopenable file instead of mounting a viewer', async () => {
    repoState.changeRequestError = null;
    repoState.selectedChangeRequest = { number: 42, url: 'https://github.com/x/y/pull/42' } as GitHubChangeRequest;
    repoState.selectedChangeRequestFilePath = 'models/plant.step';
    repoState.changeRequestFiles = [{ path: 'models/plant.step', status: 'modified', additions: 0, deletions: 0 }];
    repoState.changeRequestSnapshot = {
      number: 42,
      headRef: 'refs/iofabrik/change-requests/42/head',
      baseRef: 'refs/iofabrik/change-requests/42/base',
    } as ChangeRequestSnapshot;
    ensureFileContent.mockResolvedValue({ comparable: false, errorCode: 'content_too_large' });

    render(<ReviewsPage />);

    expect(await screen.findByTestId('change-request-preview-problem')).toHaveTextContent('This file is too large to preview');
    expect(screen.queryByTestId('diff-renderer')).not.toBeInTheDocument();
  });
});
