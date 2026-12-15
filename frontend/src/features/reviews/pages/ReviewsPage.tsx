import { memo, useCallback, useEffect, useMemo, useState, type Ref } from 'react';
import { AlertCircle, ArrowLeft, ChevronRight, ExternalLink, Files, Github, GitPullRequest, Loader2, RefreshCw, Search } from 'lucide-react';

import { Badge, Button, Input, Select, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../../shared/ui';
import Skeleton from '../../../shared/ui/Skeleton';
import { ICON_SIZES } from '../../../shared/constants';
import { useLayout, useRepo } from '../../../context';
import { groupACDPreviewChanges } from '../../../domain/repo/preview-changes';
import { openExternalUrl } from '../../../shared/runtime/browser';
import GitHubDeviceFlowModal from '../../auth/components/GitHubDeviceFlowModal';
import { useGitHubDeviceFlow } from '../../auth/hooks/useGitHubDeviceFlow';
import type { GitHubChangeRequest } from '../../../domain/repo/context/RepoContext.types';
import ChangeRequestPreview from '../components/ChangeRequestPreview';
import CreateChangeRequestDialog from '../components/CreateChangeRequestDialog';
import {
  changeRequestDescriptionExcerpt,
  changeRequestErrorCopy,
  changeRequestFileSummaryText,
  changeRequestOverviewStatus,
  mergeReadinessLabel,
  reviewStatusDetail,
  reviewStatusFromDecision,
  reviewStatusLabel,
} from '../lib/change-request-presentation';

function ReviewsPage(): JSX.Element {
  const { sidebarCollapsed, setSidebarCollapsed, showChangeRequestPreviewFiles } = useLayout();
  const [deviceFlowError, setDeviceFlowError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [authorFilter, setAuthorFilter] = useState('all');
  const [reviewFilter, setReviewFilter] = useState('all');
  const [sortOrder, setSortOrder] = useState('updated');
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const {
    repoPath,
    repoStatus,
    changeRequests,
    changeRequestViewerLogin,
    changeRequestsMayHaveMore,
    isLoadingChangeRequests,
    changeRequestError,
    loadChangeRequests,
    selectedChangeRequest,
    selectedChangeRequestFilePath,
    changeRequestFiles,
    changeRequestTotalFiles,
    isChangeRequestFilesTruncated,
    isLoadingChangeRequestDetail,
    changeRequestDetailError,
    changeRequestSnapshot,
    changeRequestMerge,
    isPreparingChangeRequestSnapshot,
    changeRequestSnapshotError,
    changeRequestStale,
    changeRequestCheckFailed,
    changeRequestRefreshFailed,
    isRefreshingChangeRequest,
    checkChangeRequestUpdates,
    selectChangeRequest,
    selectChangeRequestFile,
    returnToChangeRequestOverview,
    installRequiredPackages,
    isInstallingPackages,
  } = useRepo();
  const {
    deviceFlow,
    startDeviceFlow,
    closeDeviceFlow,
    handleDeviceFlowOpenChange,
  } = useGitHubDeviceFlow({ onStartError: setDeviceFlowError });
  const handleDeviceFlowComplete = useCallback((): void => {
    closeDeviceFlow();
    void loadChangeRequests();
  }, [closeDeviceFlow, loadChangeRequests]);

  useEffect(() => {
    void loadChangeRequests();
    // Returning from another view need not produce a window focus event.
    void checkChangeRequestUpdates();
  }, [loadChangeRequests, checkChangeRequestUpdates]);

  const filteredRequests = useMemo(() => {
    const normalizedQuery = searchTerm.trim().toLocaleLowerCase();
    const normalizedViewerLogin = changeRequestViewerLogin.toLocaleLowerCase();
    const matchesSearch = (request: GitHubChangeRequest): boolean => {
      if (!normalizedQuery) return true;
      return [request.title, String(request.number), request.author.login, request.headRefName, request.baseRefName]
        .some((value) => value.toLocaleLowerCase().includes(normalizedQuery));
    };

    return changeRequests
      .filter((request) => {
        const reviewStatus = reviewStatusFromDecision(request.reviewDecision);
        const isMine = request.author.login.toLocaleLowerCase() === normalizedViewerLogin;
        return matchesSearch(request)
          && (authorFilter === 'all' || (authorFilter === 'mine' ? isMine : !isMine))
          && (reviewFilter === 'all' || reviewStatus === reviewFilter);
      })
      .sort((left, right) => {
        if (sortOrder === 'created') return Date.parse(right.createdAt) - Date.parse(left.createdAt);
        if (sortOrder === 'number') return right.number - left.number;
        return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
      });
  }, [authorFilter, changeRequestViewerLogin, changeRequests, reviewFilter, searchTerm, sortOrder]);

  const { ordinaryFiles } = useMemo(
    () => groupACDPreviewChanges(changeRequestFiles, (file) => file.previousPath, isChangeRequestFilesTruncated),
    [changeRequestFiles, isChangeRequestFilesTruncated],
  );
  const selectableFiles = showChangeRequestPreviewFiles ? changeRequestFiles : ordinaryFiles;
  const selectedChangeRequestFile = selectableFiles.find((file) => file.path === selectedChangeRequestFilePath);
  const requestNumber = selectedChangeRequest?.number;
  const snapshot = changeRequestSnapshot?.number === requestNumber ? changeRequestSnapshot : null;
  const requestState = selectedChangeRequest?.state?.toUpperCase();
  const finished = requestState === 'CLOSED' || requestState === 'MERGED';

  // A stale or failed snapshot is recovered by reloading the request, which
  // refreshes the head OID before fetching the refs again.
  const handleRetryPreview = useCallback((): void => {
    if (requestNumber === undefined) return;
    void selectChangeRequest(requestNumber, selectedChangeRequestFile?.path);
  }, [requestNumber, selectChangeRequest, selectedChangeRequestFile?.path]);

  const browseChangedFiles = useCallback((): void => {
    if (sidebarCollapsed) {
      setSidebarCollapsed(false);
    }
    requestAnimationFrame(() => document.getElementById('change-request-changed-files')?.focus({ preventScroll: true }));
  }, [sidebarCollapsed, setSidebarCollapsed]);

  const currentBranch = repoStatus?.branch ?? '';
  const canCreateChangeRequest = Boolean(currentBranch);
  const createDisabledReason = 'Switch to a branch to open a Change Request.';

  if (changeRequestError && !selectedChangeRequest && !isLoadingChangeRequestDetail && !changeRequestDetailError) {
    const copy = changeRequestErrorCopy(changeRequestError.code);
    return (
      <div className="flex h-full items-center justify-center p-6">
        <section className="w-full max-w-xl border border-theme-default bg-theme-surface p-6">
          <div className="flex items-start gap-3">
            <AlertCircle size={ICON_SIZES.md} className="mt-0.5 shrink-0 text-amber-400" />
            <div>
              <h1 className="text-lg font-medium text-theme-primary">{copy.title}</h1>
              <p className="mt-2 text-sm leading-6 text-theme-muted">{copy.detail}</p>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            {changeRequestError.code === 'gh_unavailable' && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void installRequiredPackages()}
                loading={isInstallingPackages}
                disabled={isInstallingPackages}
              >
                <Github size={ICON_SIZES.sm} />
                Check supporting tools
              </Button>
            )}
            {changeRequestError.code === 'auth_required' && (
              <Button variant="secondary" size="sm" onClick={() => void startDeviceFlow()}>
                <Github size={ICON_SIZES.sm} />
                Connect GitHub
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => void loadChangeRequests()} disabled={isLoadingChangeRequests}>
              <RefreshCw size={ICON_SIZES.sm} />
              Try again
            </Button>
          </div>
            {deviceFlowError && <p className="mt-3 text-sm text-red-400">{deviceFlowError}</p>}
        </section>
          <GitHubDeviceFlowModal
            open={deviceFlow.isOpen}
            userCode={deviceFlow.userCode}
            verificationUrl={deviceFlow.verificationUrl}
            onComplete={handleDeviceFlowComplete}
            onOpenChange={handleDeviceFlowOpenChange}
          />
      </div>
    );
  }

  if (!selectedChangeRequest && changeRequestDetailError) {
    const copy = changeRequestErrorCopy(changeRequestDetailError.code);
    return (
      <div className="flex h-full items-center justify-center p-6" data-testid="change-request-detail-error">
        <section className="w-full max-w-xl border border-theme-default bg-theme-surface p-6">
          <div className="flex items-start gap-3">
            <AlertCircle size={ICON_SIZES.md} className="mt-0.5 shrink-0 text-amber-400" />
            <div>
              <h1 role="alert" className="text-lg font-medium text-theme-primary">{copy.title}</h1>
              <p className="mt-2 text-sm leading-6 text-theme-muted">{copy.detail}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" className="mt-5" onClick={returnToChangeRequestOverview}>
            <ArrowLeft size={ICON_SIZES.sm} />
            Back to Change Requests
          </Button>
        </section>
      </div>
    );
  }

  if (!selectedChangeRequest && isLoadingChangeRequestDetail) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-theme-muted" data-testid="change-request-detail-loading">
        <Loader2 size={ICON_SIZES.sm} className="animate-spin" />
        Opening Change Request
      </div>
    );
  }

  let fileSummary: string;
  if (changeRequestDetailError) {
    fileSummary = `Changed files could not be loaded. ${changeRequestErrorCopy(changeRequestDetailError.code).detail}`;
  } else if (isLoadingChangeRequestDetail) {
    fileSummary = 'Checking which project files changed';
  } else if (isChangeRequestFilesTruncated) {
    fileSummary = `GitHub returned ${changeRequestFiles.length} of ${changeRequestTotalFiles} changed files. Open on GitHub to see the full list.`;
  } else {
    const previewCount = changeRequestFiles.length - ordinaryFiles.length;
    fileSummary = changeRequestFileSummaryText(ordinaryFiles);
    if (previewCount > 0) {
      const previewState = showChangeRequestPreviewFiles ? 'grouped under project files' : 'hidden';
      fileSummary += ` · ${previewCount} ACD preview ${previewCount === 1 ? 'file' : 'files'} ${previewState}`;
    }
  }

  return (
    <div className="h-full min-h-0">
      {!selectedChangeRequest ? (
        <div className="flex h-full min-h-0 flex-col p-5">
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-theme-default bg-theme-surface p-6">
            <div className="relative min-w-56 flex-1">
              <Search size={ICON_SIZES.sm} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-theme-muted" />
              <Input
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="Search Change Requests"
                aria-label="Search Change Requests"
                className="pl-9"
              />
            </div>
            <Select
              value={authorFilter}
              onValueChange={setAuthorFilter}
              options={[
                { value: 'all', label: 'All authors' },
                { value: 'mine', label: 'Your requests' },
                { value: 'team', label: 'Team requests' },
              ]}
              className="w-40"
            />
            <Select
              value={reviewFilter}
              onValueChange={setReviewFilter}
              options={[
                { value: 'all', label: 'All review states' },
                { value: 'approved', label: 'Approved' },
                { value: 'changes-requested', label: 'Changes requested' },
                { value: 'pending', label: 'Review pending' },
                { value: 'unavailable', label: 'Review unavailable' },
              ]}
              className="w-44"
            />
            <Select
              value={sortOrder}
              onValueChange={setSortOrder}
              options={[
                { value: 'updated', label: 'Recently updated' },
                { value: 'created', label: 'Recently created' },
                { value: 'number', label: 'Request number' },
              ]}
              className="w-40"
            />
            <Button
              variant="ghost"
              size="icon"
              aria-label="Refresh Change Requests"
              title="Refresh Change Requests"
              onClick={() => void loadChangeRequests()}
              disabled={isLoadingChangeRequests}
            >
              <RefreshCw size={ICON_SIZES.sm} className={isLoadingChangeRequests ? 'animate-spin motion-reduce:animate-none' : ''} />
            </Button>
            <span title={!canCreateChangeRequest ? createDisabledReason : undefined}>
              <Button
                variant="default"
                onClick={() => setIsCreateDialogOpen(true)}
                disabled={!canCreateChangeRequest}
              >
                <GitPullRequest size={ICON_SIZES.sm} />
                Create Change Request
              </Button>
            </span>
          </div>

          {isLoadingChangeRequests && <span role="status" className="sr-only">Loading Change Requests</span>}
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-theme-default bg-theme-surface p-6">
            <Table className="bg-theme-surface" aria-busy={isLoadingChangeRequests}>
              <ChangeRequestTableHeader />
              <TableBody>
                {isLoadingChangeRequests && changeRequests.length === 0 ? ['w-3/4', 'w-2/3', 'w-5/6', 'w-1/2', 'w-2/3'].map((width, index) => (
                  <TableRow key={index} aria-hidden="true">
                    <TableCell className="min-w-64"><Skeleton className={`h-4 ${width}`} /></TableCell>
                    <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-36" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-24 rounded-full" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                  </TableRow>
                )) : filteredRequests.length === 0 ? (
                  <TableRow><TableCell colSpan={5} className="py-10 text-center text-theme-muted">No Change Requests match the current search and filters.</TableCell></TableRow>
                ) : filteredRequests.map((request) => <ChangeRequestRow key={request.number} request={request} onSelect={selectChangeRequest} />)}
              </TableBody>
            </Table>
          </div>
          {changeRequestsMayHaveMore && <p className="pt-3 text-xs text-theme-muted">Showing the first 100 open Change Requests. Additional requests are available on GitHub.</p>}
        </div>
      ) : (
        <div className="flex h-full min-h-0 flex-col" data-testid="change-request-detail">
          <ChangeRequestHeader
            request={selectedChangeRequest}
            selectedFilePath={selectedChangeRequestFile?.path ?? null}
            headOid={snapshot?.headOid}
            targetOid={snapshot?.baseTipOid}
            refreshing={isRefreshingChangeRequest}
            onRefresh={!finished && !isLoadingChangeRequestDetail && !isPreparingChangeRequestSnapshot
              && (!snapshot || changeRequestMerge) ? handleRetryPreview : undefined}
            onBack={selectedChangeRequestFile ? () => selectChangeRequestFile(null) : returnToChangeRequestOverview}
          />
          {(changeRequestStale || changeRequestRefreshFailed || changeRequestCheckFailed || finished || (changeRequestSnapshotError && !selectedChangeRequestFile)) && (
            <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-theme-default px-5 py-2 text-sm text-theme-secondary">
              {finished && <span>{requestState === 'MERGED' ? 'Merged' : 'Closed'} on GitHub. This review shows the captured revisions.</span>}
              {changeRequestStale && !finished && <span>Out of date. A branch changed since this review opened.</span>}
              {changeRequestRefreshFailed && <span>Refresh failed. Showing the previous review.</span>}
              {changeRequestCheckFailed && <>
                <span>Couldn’t check for updates.</span>
                <Button size="sm" variant="ghost" onClick={() => void checkChangeRequestUpdates()}>Retry</Button>
              </>}
              {changeRequestSnapshotError && !selectedChangeRequestFile && !changeRequestStale && (
                <span>{changeRequestErrorCopy(changeRequestSnapshotError.code).detail}</span>
              )}
            </div>
          )}
          {selectedChangeRequestFile ? (
            <div className="min-h-0 flex-1" data-testid="change-request-viewer">
              <ChangeRequestPreview
                key={JSON.stringify([
                  repoPath, requestNumber, selectedChangeRequestFile.path, selectedChangeRequestFile.previousPath,
                ])}
                repoPath={repoPath}
                file={selectedChangeRequestFile}
                snapshot={snapshot}
                isPreparingSnapshot={isPreparingChangeRequestSnapshot}
                snapshotError={changeRequestSnapshotError}
                request={selectedChangeRequest}
                merge={changeRequestMerge}
                onRetry={handleRetryPreview}
              />
            </div>
          ) : (
            <ChangeRequestOverview
              request={selectedChangeRequest}
              summaryText={fileSummary}
              onBrowseFiles={selectableFiles.length > 0 ? browseChangedFiles : undefined}
            />
          )}
        </div>
      )}
      {currentBranch && (
        <CreateChangeRequestDialog
          open={isCreateDialogOpen}
          onOpenChange={setIsCreateDialogOpen}
          sourceBranch={currentBranch}
        />
      )}
    </div>
  );
}

function ChangeRequestHeader({
  request,
  selectedFilePath,
  headOid,
  targetOid,
  refreshing,
  onRefresh,
  onBack,
}: {
  request: GitHubChangeRequest;
  selectedFilePath: string | null;
  headOid?: string;
  targetOid?: string;
  refreshing: boolean;
  onRefresh?: () => void;
  onBack: () => void;
}): JSX.Element {
  const backLabel = selectedFilePath ? 'Back to overview' : 'Back to Change Requests';

  return (
    <header className="shrink-0 border-b border-theme-default px-5 py-3" data-testid="change-request-header">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size={selectedFilePath ? 'sm' : 'icon'}
          aria-label={backLabel}
          title={backLabel}
          onClick={onBack}
        >
          <ArrowLeft size={ICON_SIZES.sm} aria-hidden="true" />
          {selectedFilePath && <span className="hidden sm:inline">Overview</span>}
        </Button>
        <h1
          className={`min-w-0 flex-1 text-base font-semibold text-theme-primary ${selectedFilePath ? 'truncate' : 'line-clamp-2 break-words'}`}
          title={request.title || 'Untitled Change Request'}
        >
          {request.title || 'Untitled Change Request'}
        </h1>
        <span className="shrink-0 text-sm text-theme-muted">#{request.number}</span>
        {onRefresh && (
          <Button variant="ghost" size="sm" aria-label="Refresh review" title="Refresh review"
            disabled={refreshing} loading={refreshing} onClick={onRefresh}>
            <RefreshCw size={ICON_SIZES.sm} aria-hidden="true" />
            <span className="hidden lg:inline">Refresh review</span>
          </Button>
        )}
        {request.url && (
          <Button
            variant="ghost"
            size="sm"
            aria-label="Open on GitHub"
            title="Open on GitHub"
            onClick={() => void openExternalUrl(request.url)}
          >
            <ExternalLink size={ICON_SIZES.sm} aria-hidden="true" />
            <span className="hidden sm:inline">Open on GitHub</span>
          </Button>
        )}
      </div>
      {selectedFilePath && request.headRefName && request.baseRefName && (
        <p className="mt-1 break-all px-2 text-xs text-theme-secondary">
          <code>{request.headRefName}</code> to <code>{request.baseRefName}</code>
          {targetOid && <span title={targetOid}> at <code>{targetOid.slice(0, 7)}</code></span>}
        </p>
      )}
      {selectedFilePath && (
        <div className="mt-1 flex min-w-0 items-center gap-x-3 px-2 text-xs">
          <span className="min-w-0 flex-1 truncate font-mono text-theme-primary" title={selectedFilePath}>
            {selectedFilePath}
          </span>
          {headOid && <span className="shrink-0 text-theme-muted" title={headOid}>Revision <code>{headOid.slice(0, 7)}</code></span>}
        </div>
      )}
    </header>
  );
}

function ChangeRequestOverview({
  request,
  summaryText,
  onBrowseFiles,
}: {
  request: GitHubChangeRequest;
  summaryText: string;
  onBrowseFiles?: () => void;
}): JSX.Element {
  const reviewStatus = reviewStatusFromDecision(request.reviewDecision);
  const mergeState = request.isDraft ? 'DRAFT' : request.mergeStateStatus?.toUpperCase();
  const requestState = request.state?.toUpperCase();
  const status = changeRequestOverviewStatus(requestState, reviewStatus, mergeState);
  const mergeReadiness = requestState === 'MERGED' || requestState === 'CLOSED'
    ? status
    : mergeReadinessLabel(mergeState) ?? 'Not available';
  const description = request.body?.trim();
  const excerpt = changeRequestDescriptionExcerpt(description);
  const reviewers = (request.reviewers ?? [])
    .map((reviewer) => reviewer.name || reviewer.login)
    .filter(Boolean)
    .join(', ');

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5" data-testid="change-request-overview">
      <div className="max-w-3xl space-y-4">
        {excerpt && <p className="line-clamp-2 break-words text-sm leading-6 text-theme-secondary">{excerpt}</p>}
        <section className="flex flex-wrap items-center justify-between gap-3" aria-labelledby="change-request-status">
          <div className="min-w-0 flex-1 basis-52">
            <h2 id="change-request-status" className="text-sm font-semibold text-theme-primary">{status}</h2>
            <p role="status" className="mt-1 text-sm leading-6 text-theme-secondary" data-testid="change-request-file-summary">
              {summaryText}
            </p>
          </div>
          {onBrowseFiles && (
            <Button size="sm" onClick={onBrowseFiles}>
              <Files size={ICON_SIZES.sm} aria-hidden="true" />
              Browse changed files
            </Button>
          )}
        </section>
        <details className="group border-t border-theme-default pt-4">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded text-sm font-medium text-theme-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-theme-primary [&::-webkit-details-marker]:hidden">
            <ChevronRight size={ICON_SIZES.sm} className="group-open:rotate-90" aria-hidden="true" />
            Request details
          </summary>
          <dl className="mt-3 space-y-3 text-sm text-theme-secondary">
            {description && (
              <div>
                <dt className="font-medium text-theme-primary">Description</dt>
                <dd className="whitespace-pre-wrap break-words leading-6">{request.body}</dd>
              </div>
            )}
            <div>
              <dt className="font-medium text-theme-primary">Branches</dt>
              <dd className="break-words">
                <code>{request.headRefName || 'Unknown source branch'}</code>
                {' to '}
                <code>{request.baseRefName || 'Unknown target branch'}</code>
              </dd>
            </div>
            <div>
              <dt className="font-medium text-theme-primary">Review status</dt>
              <dd>{reviewStatusDetail(reviewStatus)}</dd>
            </div>
            <div>
              <dt className="font-medium text-theme-primary">Merge readiness</dt>
              <dd>{mergeReadiness}</dd>
            </div>
            <div>
              <dt className="font-medium text-theme-primary">Author</dt>
              <dd>{request.author?.login || 'Unknown author'}</dd>
            </div>
            <div>
              <dt className="font-medium text-theme-primary">Requested reviewers</dt>
              <dd>{reviewers || 'No reviewers requested'}</dd>
            </div>
          </dl>
        </details>
      </div>
    </div>
  );
}

export function ChangeRequestTableHeader(): JSX.Element {
  return (
    <TableHeader className="sticky top-0 bg-theme-surface">
      <TableRow className="hover:bg-theme-surface">
        <TableHead>Change Request</TableHead>
        <TableHead>Author</TableHead>
        <TableHead>Branch</TableHead>
        <TableHead>Review</TableHead>
        <TableHead>Updated</TableHead>
      </TableRow>
    </TableHeader>
  );
}

export function ChangeRequestRow({ request, onSelect, buttonRef }: {
  request: GitHubChangeRequest;
  onSelect: (number: number) => void | Promise<void>;
  buttonRef?: Ref<HTMLButtonElement>;
}): JSX.Element {
  const reviewStatus = reviewStatusFromDecision(request.reviewDecision);
  const updatedAt = Number.isNaN(Date.parse(request.updatedAt))
    ? 'Recently'
    : new Date(request.updatedAt).toLocaleDateString();

  return (
    <TableRow>
      <TableCell className="min-w-64"><button ref={buttonRef} type="button" className="text-left text-theme-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-theme-primary" onClick={() => void onSelect(request.number)}>{request.title || 'Untitled Change Request'} <span className="text-theme-muted">#{request.number}</span></button></TableCell>
      <TableCell>{request.author.login || 'Unknown author'}</TableCell>
      <TableCell className="font-mono text-xs text-theme-secondary">{request.headRefName} to {request.baseRefName}</TableCell>
      <TableCell><Badge variant={reviewStatus === 'approved' ? 'success' : reviewStatus === 'changes-requested' ? 'warning' : 'outline'}>{reviewStatusLabel(reviewStatus)}</Badge></TableCell>
      <TableCell className="whitespace-nowrap text-theme-muted">{updatedAt}</TableCell>
    </TableRow>
  );
}

export default memo(ReviewsPage);
