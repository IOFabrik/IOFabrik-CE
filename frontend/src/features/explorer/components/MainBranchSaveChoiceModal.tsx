import { memo } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../../shared/ui';

export type MainBranchSaveChoice = 'branch-and-save' | 'save-on-main';

interface MainBranchSaveChoiceModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentBranch: string;
  defaultKnown: boolean;
  mainBranchChoice: MainBranchSaveChoice;
  onChoiceChange: (choice: MainBranchSaveChoice) => void;
  defaultBranchName: string;
  rememberChoiceForSession: boolean;
  onToggleRememberChoice: () => void;
  isCommitting: boolean;
  canConfirm: boolean;
  onConfirm: () => Promise<void>;
}

function MainBranchSaveChoiceModal({
  open,
  onOpenChange,
  currentBranch,
  defaultKnown,
  mainBranchChoice,
  onChoiceChange,
  rememberChoiceForSession,
  onToggleRememberChoice,
  isCommitting,
  canConfirm,
  onConfirm,
}: MainBranchSaveChoiceModalProps): JSX.Element {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange} closeOnEscape={!isCommitting}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{defaultKnown ? 'Save on the default branch?' : 'Where do you want to save?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {defaultKnown ? `You are currently on ${currentBranch}. Choose how you want to save these changes.` : `The project's default branch is unknown. Save on ${currentBranch}, or keep this work on a new branch. This choice applies only to this Save.`}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="px-6 pb-4 space-y-3">
          <label className="flex items-start gap-2 p-2 rounded hover:bg-theme-elevated cursor-pointer">
            <input
              type="radio"
              name="main-branch-save-choice"
              checked={mainBranchChoice === 'branch-and-save'}
              onChange={() => onChoiceChange('branch-and-save')}
              className="mt-0.5"
            />
            <div>
              <div className="text-sm text-theme-primary">{defaultKnown ? '(recommended) Branch and save' : 'Save on a new work branch'}</div>
              <div className="text-xs text-theme-muted">{defaultKnown ? 'Keeps shared work stable while your team reviews and tests changes before merging.' : 'Creates a new branch and saves your changes there.'}</div>
            </div>
          </label>

          <label className="flex items-start gap-2 p-2 rounded hover:bg-theme-elevated cursor-pointer">
            <input
              type="radio"
              name="main-branch-save-choice"
              checked={mainBranchChoice === 'save-on-main'}
              onChange={() => onChoiceChange('save-on-main')}
              className="mt-0.5"
            />
            <div>
              <div className="text-sm text-theme-primary">{defaultKnown ? `Save on ${currentBranch}` : 'Save here'}</div>
              <div className="text-xs text-theme-muted">{defaultKnown ? `Saves directly to ${currentBranch}. Risk: mistakes go straight to your team’s shared history and are harder to undo.` : `Saves on the current branch, ${currentBranch}.`}</div>
            </div>
          </label>

          {defaultKnown && <label className="flex items-center gap-2 px-2 py-2 rounded border border-theme-default text-sm text-theme-muted hover:bg-theme-elevated cursor-pointer">
            <input
              type="checkbox"
              checked={rememberChoiceForSession}
              onChange={onToggleRememberChoice}
            />
            <span>Remember my choice for this session</span>
          </label>}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={isCommitting}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="default"
            disabled={isCommitting || !canConfirm}
            onClick={(event) => {
              // The save callback closes this dialog only after a successful Save.
              event.preventDefault();
              return onConfirm();
            }}
          >
            Confirm
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default memo(MainBranchSaveChoiceModal);
