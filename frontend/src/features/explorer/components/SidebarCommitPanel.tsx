/**
 * SidebarCommitPanel - Compact commit form for sidebar.
 * Shows commit message input, action buttons, and changed files list.
 * Clicking on changed files opens a diff tab.
 */
import { memo, useState, useCallback, useEffect, useId, useLayoutEffect, useRef, useMemo } from 'react';
import { FILE_STATUS, type ExplorerTab } from '../../../shared/constants';
import { useLayout, useRepo } from '../../../context';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button,
} from '../../../shared/ui';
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
const descriptionsBeforeMerge = new Map<string, string>();

// ============================================================================
// Types
// ============================================================================

interface SidebarCommitPanelProps {
  changedFiles: FileStatus[];
  onCommit: (message: string, force?: boolean, paths?: string[]) => Promise<boolean>;
  onBranchAndCommit: (branchName: string, message: string, paths?: string[]) => Promise<boolean>;
  onRewind: () => Promise<boolean>;
  onDiscardFile: (filePath: string) => Promise<boolean>;
  onOpenMerge?: () => void;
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
  onOpenMerge,
  currentBranch,
  repoPath,
  isCommitting,
  isRewinding,
  operationInProgress = false,
  isFirstSave = false,
}: SidebarCommitPanelProps): JSX.Element {
  const { openExplorerTab, showChangeRequestPreviewFiles } = useLayout();
  const { ghAuthStatus, gitIdentityRevision, projectDefaultBranch, refreshProjectDefaultBranch, operationLabel, excludedSavePaths, toggleSavePath } = useRepo();
  const effectiveDefaultBranch = projectDefaultBranch?.identity === 'known' ? projectDefaultBranch.effectiveBranch : '';
  const [isPreparingSave, setIsPreparingSave] = useState(false);
  const preparingSave = useRef(false);
  const activeSaveContext = useRef({ repoPath, currentBranch });
  if (activeSaveContext.current.repoPath !== repoPath || activeSaveContext.current.currentBranch !== currentBranch) {
    activeSaveContext.current = { repoPath, currentBranch };
  }
  const {
    isBusy: isSyncReviewBusy,
    isSaveBlocked,
    refresh: refreshSyncReview,
  } = useIntegrationSession();
  const [message, setMessage] = useState('');
  const [pendingDiscard, setPendingDiscard] = useState<FileStatus | null>(null);
  const discardId = useId();
  const discardDialog = useRef<HTMLDivElement>(null);
  const deletesFile = pendingDiscard?.status === FILE_STATUS.UNTRACKED;
  // The comparison can show a new or renamed path that Git still treats as untracked.
  const mayDeleteFile = pendingDiscard?.status === FILE_STATUS.ADDED || pendingDiscard?.status === FILE_STATUS.RENAMED;
  const discardLabel = deletesFile ? 'Delete file' : 'Discard changes';
  const descriptionKey = JSON.stringify([repoPath, currentBranch]);
  const restoredKey = useRef<string>();
  useLayoutEffect(() => {
    if (restoredKey.current === descriptionKey) return;
    restoredKey.current = descriptionKey;
    setPendingDiscard(null);
    setMessage(descriptionsBeforeMerge.get(descriptionKey) ?? '');
    descriptionsBeforeMerge.delete(descriptionKey);
  }, [descriptionKey]);
  const [showRewindModal, setShowRewindModal] = useState(false);
  const [showMainBranchChoiceModal, setShowMainBranchChoiceModal] = useState(false);
  const [choiceDefaultBranch, setChoiceDefaultBranch] = useState('');
  const [choiceCurrentBranch, setChoiceCurrentBranch] = useState('');
  const [choiceProject, setChoiceProject] = useState(repoPath);
  const [mainBranchChoice, setMainBranchChoice] = useState<MainBranchSaveChoice>('branch-and-save');
  const [rememberChoiceForSession, setRememberChoiceForSession] = useState(false);
  const [isDiscardingFile, setIsDiscardingFile] = useState(false);
  const discardInFlight = useRef(false);
  const [defaultBranchName, setDefaultBranchName] = useState('');
  const selectedFiles = useMemo(() => changedFiles.filter(file => !excludedSavePaths.has(file.path)), [changedFiles, excludedSavePaths]);
  const savePaths = useMemo(() => selectedFiles.map(file => file.path), [selectedFiles]);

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
    let current = true;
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
        if (current) setDefaultBranchName(defaultName);
      } catch {
        if (current) setDefaultBranchName(`@user-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-00-00`);
      }
    };
    fetchDefaults();
    return () => { current = false; };
  }, [repoPath, ghAuthStatus?.username, gitIdentityRevision]);

  const executeSaveChoice = useCallback(async (choice: MainBranchSaveChoice, additionalPaths: string[] = []): Promise<boolean> => {
    if (!message.trim() || savePaths.length === 0) return false;

    const paths = [...new Set([...savePaths, ...additionalPaths])];
    if (choice === 'branch-and-save') {
      return onBranchAndCommit(defaultBranchName, message, paths);
    }
    return onCommit(message, false, paths);
  }, [defaultBranchName, message, onBranchAndCommit, onCommit, savePaths]);

  const handleSuccessfulSave = useCallback((): void => {
    setMessage('');
    void refreshSyncReview();
  }, [refreshSyncReview]);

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
        await runBeforeSave(
          (additionalPaths) => activeSaveContext.current === saveContext ? executeSaveChoice('save-on-main', additionalPaths) : Promise.resolve(false),
          handleSuccessfulSave,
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
  }, [currentBranch, refreshProjectDefaultBranch, executeSaveChoice, handleSuccessfulSave, isFirstSave, message, repoPath, runBeforeSave, savePaths]);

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

  const saveControlsDisabled = isPreparingSave || isCommitting || operationInProgress || isSyncReviewBusy || isSaveBlocked;
  const discardDisabled = isDiscardingFile || isRewinding || saveControlsDisabled || showMainBranchChoiceModal || showAutoTrackModal;
  // Keep the dialog's focus restoration intact while its buttons are disabled.
  const closeDiscard = useCallback(() => {
    if (!discardInFlight.current) setPendingDiscard(null);
  }, []);

  useEffect(() => {
    if (pendingDiscard && !changedFiles.some(file => file.path === pendingDiscard.path && file.status === pendingDiscard.status)) {
      setPendingDiscard(null);
    }
  }, [changedFiles, pendingDiscard]);

  const handleDiscardConfirm = useCallback(async (): Promise<void> => {
    if (!pendingDiscard || discardDisabled || discardInFlight.current) return;

    discardInFlight.current = true;
    discardDialog.current?.focus();
    setIsDiscardingFile(true);
    try {
      await onDiscardFile(pendingDiscard.path);
    } finally {
      discardInFlight.current = false;
      setIsDiscardingFile(false);
    }
  }, [pendingDiscard, discardDisabled, onDiscardFile]);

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
        {onOpenMerge && <Button
          onClick={() => {
            if (message) descriptionsBeforeMerge.set(descriptionKey, message);
            onOpenMerge();
          }}
          disabled={operationInProgress || isSyncReviewBusy || isPreparingSave || isCommitting}
          size="sm"
          variant="secondary"
          className="w-full"
        >
          Merge into another branch
        </Button>}
      </div>

      {/* Changed files list */}
      <ChangedFilesTable
        files={changedFiles}
        showPreviewChanges={showChangeRequestPreviewFiles}
        selectedPaths={savePaths}
        onToggleFile={toggleSavePath}
        repoPath={repoPath}
        onOpenDiff={handleOpenDiff}
        onDiscardFile={setPendingDiscard}
        onDiscardAll={() => setShowRewindModal(true)}
        disabled={discardDisabled}
      />

      {/* Modals */}
      {pendingDiscard && (
        <AlertDialog open onOpenChange={closeDiscard}>
          <AlertDialogContent
            ref={discardDialog}
            size="sm"
            aria-labelledby={discardId}
            aria-describedby={`${discardId}-description`}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <AlertDialogHeader>
              <AlertDialogTitle id={discardId}>{discardLabel}?</AlertDialogTitle>
              <AlertDialogDescription id={`${discardId}-description`} className="max-h-[50vh] overflow-y-auto">
                {deletesFile ? 'This will permanently delete ' : 'This will discard unsaved changes to '}
                <strong className="whitespace-pre-wrap [overflow-wrap:anywhere]">{pendingDiscard.path}</strong>.{' '}
                {mayDeleteFile && 'If Git doesn’t track this file, IOFabrik will permanently delete it. '}
                This cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isDiscardingFile}>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleDiscardConfirm} loading={isDiscardingFile} disabled={discardDisabled}>
                {discardLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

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
