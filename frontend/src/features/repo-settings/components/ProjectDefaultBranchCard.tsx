import { memo, useCallback } from 'react';
import { useRepo } from '../../../context';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../shared/ui';
import LoadingState from '../../../shared/ui/LoadingState';

function ProjectDefaultBranchCard(): JSX.Element {
  const {
    projectDefaultBranch: selection, projectDefaultBranchError,
    isLoadingProjectDefaultBranch, isSavingProjectDefaultBranch,
    chooseProjectDefaultBranch, refreshProjectDefaultBranch, clearProjectDefaultFallback,
  } = useRepo();
  const handleChoose = useCallback(() => { void chooseProjectDefaultBranch(); }, [chooseProjectDefaultBranch]);
  const handleRefresh = useCallback(() => { void refreshProjectDefaultBranch(true); }, [refreshProjectDefaultBranch]);
  const handleClear = useCallback(() => { void clearProjectDefaultFallback(); }, [clearProjectDefaultFallback]);
  const busy = isLoadingProjectDefaultBranch || isSavingProjectDefaultBranch;
  const github = selection?.source === 'github';

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>Default Branch</CardTitle>
        <CardDescription>
          GitHub&apos;s default takes precedence whenever it is known. A local fallback applies only when no GitHub default is known. This personal preference does not switch your active branch or change GitHub.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoadingProjectDefaultBranch && <LoadingState message="Checking default branch..." />}
        <p className="text-sm text-theme-primary">
          Default branch: <strong>{selection?.identity === 'known' ? selection.effectiveBranch : 'Unknown'}</strong>
        </p>
        <p className="text-sm text-theme-secondary">
          Source: {github ? 'GitHub' : selection?.source === 'fallback' ? 'Local fallback' : 'Not established'}
        </p>
        {github && !selection.hasLocalRef && <p className="text-sm text-theme-secondary">This default is identified, but its commits are not available locally. Fetch the project&apos;s branches before using it for an update or merge.</p>}
        {selection?.fallbackBranch && <p className="text-sm text-theme-secondary">
          Fallback: {selection.fallbackBranch}{selection.fallbackStatus === 'unavailable' ? ' (unavailable)' : github ? ' (inactive while GitHub’s default is known)' : ''}
        </p>}
        {!github && <p className="text-sm text-theme-secondary">Without an available fallback, the default is unknown. Update and branch rename, deletion, and automatic cleanup require a known default. Merge and Change Request targets need an explicit choice.</p>}
        {selection?.lookupMessage && <p className="text-sm text-theme-secondary">{selection.lookupMessage}</p>}
        {projectDefaultBranchError && <p role="alert" className="text-sm text-red-400">{projectDefaultBranchError}</p>}
        <div className="flex flex-wrap gap-2">
          {!github && <Button variant="secondary" onClick={handleChoose} disabled={busy || !selection}>Choose fallback</Button>}
          {selection?.fallbackBranch && <Button variant="secondary" onClick={handleClear} disabled={busy}>Clear fallback</Button>}
          <Button variant="ghost" onClick={handleRefresh} disabled={busy}>Refresh default branch</Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default memo(ProjectDefaultBranchCard);
