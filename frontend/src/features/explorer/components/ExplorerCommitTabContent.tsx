import { memo, useCallback, useEffect, useState } from 'react';
import { ShowCommit } from '../../../../bindings/iofabrik/services/gitservice';
import { useRepo, type CommitDetail } from '../../../context';
import { useIntegrationSession } from '../../integration';
import LoadingState from '../../../shared/ui/LoadingState';
import CommitOverviewPanel from '../../history/components/CommitOverviewPanel';

interface ExplorerCommitTabContentProps {
  commitHash: string;
  reviewTabId?: string;
  isActive?: boolean;
}

function ExplorerCommitTabContent({ commitHash, reviewTabId, isActive }: ExplorerCommitTabContentProps): JSX.Element {
  const {
    repoPath,
    graphCommits,
    branches,
    repoStatus,
    repoInfo,
    restoreFileAtCommit,
    operationInProgress,
  } = useRepo();
  const { startRestore, isSaveBlocked } = useIntegrationSession();
  const [commit, setCommit] = useState<CommitDetail | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const loadCommit = async (): Promise<void> => {
      if (!repoPath || !commitHash) {
        setCommit(null);
        setLoadError('No repository open');
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      setLoadError(null);
      setSelectedFilePath(null);

      try {
        const detail = await ShowCommit(repoPath, commitHash);
        if (cancelled) {
          return;
        }

        if (detail.hasError) {
          setCommit(null);
          setLoadError(detail.error || 'Failed to load commit');
          return;
        }

        setCommit(detail as CommitDetail);
      } catch (err) {
        if (cancelled) {
          return;
        }

        const error = err as Error;
        setCommit(null);
        setLoadError(error.message || 'Failed to load commit');
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    loadCommit();

    return () => {
      cancelled = true;
    };
  }, [repoPath, commitHash]);

  const handleBackToCommit = useCallback((): void => {
    setSelectedFilePath(null);
  }, []);

  if (isLoading) {
    return <LoadingState />;
  }

  if (!commit || loadError) {
    return (
      <div className="h-full flex items-center justify-center px-6 text-center">
        <div>
          <p className="text-theme-primary text-sm font-medium">Unable to load snapshot</p>
          <p className="text-theme-muted text-sm mt-1">{loadError || 'This commit is no longer available.'}</p>
        </div>
      </div>
    );
  }

  return (
    <CommitOverviewPanel
      reviewTabId={reviewTabId}
      isActive={isActive}
      repoPath={repoPath}
      commit={commit}
      graphCommits={graphCommits}
      branches={branches}
      repoStatus={repoStatus}
      repoInfo={repoInfo}
      selectedFilePath={selectedFilePath}
      onSelectFile={setSelectedFilePath}
      onBackToCommit={handleBackToCommit}
      onRestoreCommit={startRestore}
      onRestoreFile={restoreFileAtCommit}
      operationInProgress={operationInProgress || isSaveBlocked}
    />
  );
}

export default memo(ExplorerCommitTabContent);
