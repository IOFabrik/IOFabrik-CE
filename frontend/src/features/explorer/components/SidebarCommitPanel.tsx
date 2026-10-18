/**
 * SidebarCommitPanel - Compact commit form for sidebar.
 * Shows commit message input, action buttons, and changed files list.
 * Clicking on changed files opens a diff tab.
 */
import { memo, useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { type ExplorerTab } from '../../../shared/constants';
import { useLayout, useRepo } from '../../../context';
import { Button } from '../../../shared/ui';
import AutoGrowTextarea from '../../../shared/ui/AutoGrowTextarea';
import ChangedFilesTable from './ChangedFilesTable';
import LFSAutoTrackModal from './LFSAutoTrackModal';
import RewindConfirmModal from '../../../widgets/layout/RewindConfirmModal';
import { GetUserProfile } from '../../../../bindings/iofabrik/services/settingsservice';
import type { FileStatus } from '../../../context';
import { useLfsAutoTrackBeforeSave } from '../hooks/useLfsAutoTrackBeforeSave';
import MainBranchSaveChoiceModal, { type MainBranchSaveChoice } from './MainBranchSaveChoiceModal';
import { useIntegrationSession } from '../../integration';

const rememberedSaveChoices = new Map<string, { branch: string; choice: MainBranchSaveChoice }>();

// ============================================================================
// Types
// ============================================================================

interface SidebarCommitPanelProps {
  changedFiles: FileStatus[];
  onCommit: (message: string, force?: boolean, paths?: string[]) => Promise<boolean>;
  onBranchAndCommit: (branchName: string, message: string, paths?: string[]) => Promise<boolean>;
  onRewind: () => Promise<boolean>;
  onDiscardFile: (filePath: string) => Promise<boolean>;
  currentBranch: string;
  repoPath?: string;
  isCommitting: boolean;
  isRewinding: boolean;
  operationInProgress?: boolean;
  isFirstSave?: boolean;
}

function SidebarCommitPanel({
  changedFiles,
  onCommit,
  onBranchAndCommit,
  onRewind,
  onDiscardFile,
  currentBranch,
  repoPath,
  isCommitting,
  isRewinding,
  operationInProgress = false,
  isFirstSave = false,
}: SidebarCommitPanelProps): JSX.Element {
  const { openExplorerTab, openExplorerMergeModal } = useLayout();
  const { ghAuthStatus, projectDefaultBranch, refreshProjectDefaultBranch, operationLabel } = useRepo();
  const effectiveDefaultBranch = projectDefaultBranch?.identity === 'known' ? projectDefaultBranch.effectiveBranch : '';
  const [isPreparingSave, setIsPreparingSave] = useState(false);
  const preparingSave = useRef(false);
  const activeSaveContext = useRef({ repoPath, currentBranch });
  if (activeSaveContext.current.repoPath !== repoPath || activeSaveContext.current.currentBranch !== currentBranch) {
    activeSaveContext.current = { repoPath, currentBranch };
  }
  const {
    enabled: updateWorkflowEnabled,
    isBusy: isUpdateBusy,
    isSaveBlocked,
    startUpdate,
    updateDisabledReason,
    refresh: refreshUpdate,
  } = useIntegrationSession();
  const [message, setMessage] = useState('');
  const [checkForConflicts, setCheckForConflicts] = useState(false);
  const [showRewindModal, setShowRewindModal] = useState(false);
  const [showMainBranchChoiceModal, setShowMainBranchChoiceModal] = useState(false);
  const [choiceDefaultBranch, setChoiceDefaultBranch] = useState('');
  const [choiceCurrentBranch, setChoiceCurrentBranch] = useState('');
  const [choiceProject, setChoiceProject] = useState(repoPath);
  const [mainBranchChoice, setMainBranchChoice] = useState<MainBranchSaveChoice>('branch-and-save');
  const [rememberChoiceForSession, setRememberChoiceForSession] = useState(false);
  const [isDiscardingFile, setIsDiscardingFile] = useState(false);
  const [defaultBranchName, setDefaultBranchName] = useState('');
  const [excludedFiles, setExcludedFiles] = useState<Set<string>>(new Set());
  useEffect(() => setExcludedFiles(new Set()), [repoPath, currentBranch]);
  const selectedFiles = useMemo(() => changedFiles.filter(file => !excludedFiles.has(file.saveGroup || file.path)), [changedFiles, excludedFiles]);
  const savePaths = useMemo(() => selectedFiles.map(file => file.path), [selectedFiles]);
  const toggleSaveFile = useCallback((path: string) => {
    const key = changedFiles.find(file => file.path === path)?.saveGroup || path;
    setExcludedFiles(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, [changedFiles]);

  useEffect(() => {
    // A reopened project's status may arrive before its default. Wait for a
    // validated result before treating the saved preference as obsolete.
    if (repoPath && projectDefaultBranch && rememberedSaveChoices.get(repoPath)?.branch !== effectiveDefaultBranch) {
      rememberedSaveChoices.delete(repoPath);
    }
    if (showMainBranchChoiceModal && (choiceProject !== repoPath || currentBranch !== choiceCurrentBranch)) {
      setShowMainBranchChoiceModal(false);
    }
  }, [repoPath, projectDefaultBranch, effectiveDefaultBranch, currentBranch, choiceCurrentBranch, choiceProject, showMainBranchChoiceModal]);

  const {
    modalOpen: showAutoTrackModal,
    candidates: autoTrackCandidates,
    selectedFilePaths: selectedAutoTrackFiles,
    isApplying: isApplyingAutoTrack,
    runBeforeSave,
    toggleCandidate,
    toggleSelectAll,
    cancelModal,
    confirmAndContinue,
  } = useLfsAutoTrackBeforeSave({
    repoPath,
    changedFiles: selectedFiles,
  });

  // Fetch user profile for default branch name
  useEffect(() => {
    const fetchDefaults = async (): Promise<void> => {
      try {
        const profile = await GetUserProfile(repoPath || '');
        const usernameSource = ghAuthStatus?.username || profile?.email || profile?.name || 'user';
        const sanitizedUsername = usernameSource
          .toLowerCase()
          .replace(/@.*/, '')
          .replace(/[^a-z0-9._-]/g, '-');
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        const hh = String(now.getHours()).padStart(2, '0');
        const ss = String(now.getSeconds()).padStart(2, '0');
        const defaultName = `@${sanitizedUsername}-${yyyy}${mm}${dd}-${hh}${ss}`;
        setDefaultBranchName(defaultName);
      } catch {
        setDefaultBranchName(`@user-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-00-00`);
      }
    };
    fetchDefaults();
  }, [repoPath, ghAuthStatus?.username]);

  const executeSaveChoice = useCallback(async (choice: MainBranchSaveChoice, additionalPaths: string[] = []): Promise<boolean> => {
    if (!message.trim() || savePaths.length === 0) return false;

    const paths = [...new Set([...savePaths, ...additionalPaths])];
    if (choice === 'branch-and-save') {
      return onBranchAndCommit(defaultBranchName, message, paths);
    }
    return onCommit(message, false, paths);
  }, [defaultBranchName, message, onBranchAndCommit, onCommit, savePaths]);

  const handleSuccessfulFeatureSave = useCallback((shouldCheckForConflicts: boolean): void => {
    setMessage('');
    if (!updateWorkflowEnabled) {
      return;
    }
    if (!shouldCheckForConflicts) {
      void refreshUpdate();
      return;
    }

    void startUpdate().then((snapshot) => {
      if (snapshot?.state === 'needs-decisions') {
        openExplorerMergeModal();
      }
    });
  }, [openExplorerMergeModal, refreshUpdate, startUpdate, updateWorkflowEnabled]);

  const handleSave = useCallback(async (): Promise<void> => {
    if (!message.trim() || savePaths.length === 0 || preparingSave.current) return;
    preparingSave.current = true;
    setIsPreparingSave(true);
    const saveContext = activeSaveContext.current;
    try {
      const identity = await refreshProjectDefaultBranch();
      if (activeSaveContext.current !== saveContext) return;
      const selectedDefault = identity?.identity === 'known' ? identity.effectiveBranch : '';

      const isMainBranch = currentBranch === selectedDefault;

      if (!currentBranch || currentBranch === 'HEAD' || (selectedDefault && (!isMainBranch || isFirstSave))) {
        const shouldCheckForConflicts = checkForConflicts && !updateDisabledReason;
        setCheckForConflicts(false);
        await runBeforeSave(
          (additionalPaths) => activeSaveContext.current === saveContext ? executeSaveChoice('save-on-main', additionalPaths) : Promise.resolve(false),
          () => {
            if (isMainBranch || !selectedDefault) setMessage('');
            else handleSuccessfulFeatureSave(shouldCheckForConflicts);
          },
        );
        return;
      }

      const remembered = repoPath ? rememberedSaveChoices.get(repoPath) : undefined;
      if (selectedDefault && remembered?.branch === selectedDefault) {
        const rememberedChoice = remembered.choice;
        await runBeforeSave(
          (additionalPaths) => activeSaveContext.current === saveContext ? executeSaveChoice(rememberedChoice, additionalPaths) : Promise.resolve(false),
          () => setMessage(''),
        );
        return;
      }

      setMainBranchChoice('branch-and-save');
      setChoiceDefaultBranch(selectedDefault);
      setChoiceCurrentBranch(currentBranch);
      setChoiceProject(repoPath);
      setRememberChoiceForSession(false);
      setShowMainBranchChoiceModal(true);
    } finally {
      preparingSave.current = false;
      setIsPreparingSave(false);
    }
  }, [checkForConflicts, updateDisabledReason, currentBranch, refreshProjectDefaultBranch, executeSaveChoice, handleSuccessfulFeatureSave, isFirstSave, message, onCommit, repoPath, runBeforeSave, savePaths]);

  const handleConfirmMainBranchSaveChoice = useCallback(async (): Promise<void> => {
    if (preparingSave.current) return;
    preparingSave.current = true;
    setIsPreparingSave(true);
    const saveContext = activeSaveContext.current;
    try {
      if (choiceProject !== repoPath || choiceCurrentBranch !== currentBranch) return;
      const identity = await refreshProjectDefaultBranch();
      if (activeSaveContext.current !== saveContext) return;
      const selectedDefault = identity?.identity === 'known' ? identity.effectiveBranch : '';
      await runBeforeSave(
        (additionalPaths) => activeSaveContext.current === saveContext ? executeSaveChoice(mainBranchChoice, additionalPaths) : Promise.resolve(false),
        () => {
          if (choiceDefaultBranch && selectedDefault === choiceDefaultBranch && rememberChoiceForSession && repoPath) {
            rememberedSaveChoices.set(repoPath, { branch: selectedDefault, choice: mainBranchChoice });
          }
          setMessage('');
          setShowMainBranchChoiceModal(false);
        },
      );
    } finally {
      preparingSave.current = false;
      setIsPreparingSave(false);
    }
  }, [choiceDefaultBranch, choiceProject, choiceCurrentBranch, currentBranch, refreshProjectDefaultBranch, executeSaveChoice, mainBranchChoice, rememberChoiceForSession, repoPath, runBeforeSave]);

  const handleRewindConfirm = useCallback(async (): Promise<void> => {
    const success = await onRewind();
    if (success) {
      setShowRewindModal(false);
    }
  }, [onRewind]);

  const handleDiscardSingleFile = useCallback(async (file: FileStatus): Promise<void> => {
    if (isDiscardingFile || isCommitting || isRewinding) return;

    setIsDiscardingFile(true);
    try {
      await onDiscardFile(file.path);
    } finally {
      setIsDiscardingFile(false);
    }
  }, [isCommitting, isDiscardingFile, isRewinding, onDiscardFile]);

  /**
    * Open a diff tab for a changed file (text diff or specialized visual diff).
   * Creates an explorer tab showing working tree changes (HEAD vs current).
   */
  const handleOpenDiff = useCallback((file: FileStatus): void => {
    if (!repoPath) return;

    const absolutePath = repoPath + '/' + file.path;
    const fileName = file.path.split('/').pop() || file.path;

    const tab: ExplorerTab = {
      id: `diff-working-${file.path}`,
      title: `${fileName} (Working Changes)`,
      filePath: absolutePath,
      type: 'diff',
      diffContext: {
        type: 'working',
        relativePath: file.path,
        absolutePath,
        status: file.status,
      },
    };

    openExplorerTab(tab);
  }, [repoPath, openExplorerTab]);

  const saveControlsDisabled = isPreparingSave || isCommitting || operationInProgress || isUpdateBusy || isSaveBlocked;

  return (
    <div className="flex min-h-0 flex-col h-full">
      {/* Header section */}
      <div className="shrink-0 p-3 space-y-2">
        <p className="text-theme-secondary text-sm leading-5">
          Careful! You have unsaved changes.
        </p>

        {/* Commit message */}
        <AutoGrowTextarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Describe changes..."
          aria-label="Describe changes"
          disabled={saveControlsDisabled}
          className="text-sm"
        />

        {/* Action buttons */}
        <div className="flex gap-2">
          <Button
            onClick={handleSave}
            disabled={!message.trim() || savePaths.length === 0 || isDiscardingFile || saveControlsDisabled}
            loading={isPreparingSave || isCommitting}
            size="sm"
            variant="default"
            className="flex-1"
          >
            Save Changes
          </Button>
        </div>
        {isCommitting && <p role="status" className="text-xs text-theme-secondary">{operationLabel || 'Saving changes…'}</p>}
        {updateWorkflowEnabled && (!effectiveDefaultBranch || currentBranch !== effectiveDefaultBranch) && (
          <label title={updateDisabledReason} className="flex items-center gap-2 text-xs text-theme-secondary">
            <input
              type="checkbox"
              checked={checkForConflicts && !updateDisabledReason}
              onChange={(event) => setCheckForConflicts(event.target.checked)}
              disabled={saveControlsDisabled || showAutoTrackModal || isApplyingAutoTrack || Boolean(updateDisabledReason)}
              className="h-4 w-4 rounded border-theme-default"
            />
            <span>Check for conflicts</span>
          </label>
        )}
      </div>

      {/* Changed files list */}
      <ChangedFilesTable
        files={changedFiles}
        selectedPaths={savePaths}
        onToggleFile={toggleSaveFile}
        repoPath={repoPath}
        onOpenDiff={handleOpenDiff}
        onDiscardFile={handleDiscardSingleFile}
        onDiscardAll={() => setShowRewindModal(true)}
        disabled={isDiscardingFile || isRewinding || saveControlsDisabled || showMainBranchChoiceModal || showAutoTrackModal}
      />

      {/* Modals */}
      <RewindConfirmModal
        open={showRewindModal}
        onOpenChange={setShowRewindModal}
        onConfirm={handleRewindConfirm}
        isLoading={isRewinding}
      />

      <MainBranchSaveChoiceModal
        open={showMainBranchChoiceModal && !isCommitting}
        onOpenChange={(open) => {
          if (!open && !preparingSave.current) {
            setShowMainBranchChoiceModal(false);
          }
        }}
        currentBranch={choiceCurrentBranch}
        defaultKnown={Boolean(choiceDefaultBranch)}
        mainBranchChoice={mainBranchChoice}
        onChoiceChange={setMainBranchChoice}
        defaultBranchName={defaultBranchName}
        rememberChoiceForSession={rememberChoiceForSession}
        onToggleRememberChoice={() => setRememberChoiceForSession((prev) => !prev)}
        isCommitting={isPreparingSave || isCommitting}
        canConfirm={!!message.trim() && savePaths.length > 0}
        onConfirm={handleConfirmMainBranchSaveChoice}
      />

      <LFSAutoTrackModal
        open={showAutoTrackModal}
        candidates={autoTrackCandidates}
        selectedFilePaths={selectedAutoTrackFiles}
        isApplying={isApplyingAutoTrack}
        onOpenChange={(open) => {
          if (!open) {
            cancelModal();
          }
        }}
        onToggleFile={toggleCandidate}
        onToggleSelectAll={toggleSelectAll}
        onConfirm={confirmAndContinue}
      />
    </div>
  );
}

export default memo(SidebarCommitPanel);
