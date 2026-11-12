import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { DiffCommitFileRaw, ShowCommit } from '../../../../bindings/iofabrik/services/gitservice';
import { useRepo, type CommitDetail, type FileDiff } from '../../../context';
import LoadingState from '../../../shared/ui/LoadingState';
import { getACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { isWindowsDesktop } from '../../../shared/runtime/window';
import CommitOverviewPanel from '../../history/components/CommitOverviewPanel';

interface ExplorerCommitTabContentProps {
  commitHash: string;
}

function ExplorerCommitTabContent({ commitHash }: ExplorerCommitTabContentProps): JSX.Element {
  const {
    repoPath,
    graphCommits,
    branches,
    repoStatus,
    repoInfo,
    revertCommit,
    restoreFileAtCommit,
    operationInProgress,
  } = useRepo();
  const [commit, setCommit] = useState<CommitDetail | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [currentDiff, setCurrentDiff] = useState<FileDiff | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isDiffLoading, setIsDiffLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string>();
  const identity = JSON.stringify([repoPath, commitHash]);
  const diffRequest = useRef(0);

  useEffect(() => {
    let cancelled = false;
    diffRequest.current++;
    setIsDiffLoading(false);

    const loadCommit = async (): Promise<void> => {
      if (!repoPath || !commitHash) {
        setCommit(null);
        setLoadError('No repository open');
        setIsLoading(false);
        setLoadedFor(identity);
        return;
      }

      setIsLoading(true);
      setLoadError(null);
      setSelectedFilePath(null);
      setCurrentDiff(null);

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
          setLoadedFor(identity);
        }
      }
    };

    loadCommit();

    return () => {
      cancelled = true;
      diffRequest.current++;
    };
  }, [repoPath, commitHash, identity]);

  const handleSelectFile = useCallback(async (filePath: string): Promise<void> => {
    if (!repoPath || !commit) {
      return;
    }

    const requestNumber = ++diffRequest.current;
    setSelectedFilePath(filePath);
    setCurrentDiff(null);
    if (isWindowsDesktop() && getACDPreviewSourcePath(`${repoPath}/${filePath}`, repoPath)) {
      // ACD comparison captures raw Git objects through its own offline reader.
      setIsDiffLoading(false);
      return;
    }
    setIsDiffLoading(true);

    try {
      const diff = await DiffCommitFileRaw(repoPath, commit.hash, filePath);
      if (requestNumber === diffRequest.current) setCurrentDiff(diff as FileDiff);
    } catch (err) {
      const error = err as Error;
      if (requestNumber === diffRequest.current) setCurrentDiff({ hasError: true, error: error.message || 'Failed to load diff' } as FileDiff);
    } finally {
      if (requestNumber === diffRequest.current) setIsDiffLoading(false);
    }
  }, [repoPath, commit]);

  const handleBackToCommit = useCallback((): void => {
    diffRequest.current++;
    setSelectedFilePath(null);
    setCurrentDiff(null);
    setIsDiffLoading(false);
  }, []);

  if (isLoading || loadedFor !== identity) {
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
      repoPath={repoPath}
      commit={commit}
      graphCommits={graphCommits}
      branches={branches}
      repoStatus={repoStatus}
      repoInfo={repoInfo}
      selectedFilePath={selectedFilePath}
      currentDiff={currentDiff}
      isDiffLoading={isDiffLoading}
      onSelectFile={handleSelectFile}
      onBackToCommit={handleBackToCommit}
      onRestoreCommit={revertCommit}
      onRestoreFile={restoreFileAtCommit}
      operationInProgress={operationInProgress}
    />
  );
}

export default memo(ExplorerCommitTabContent);
