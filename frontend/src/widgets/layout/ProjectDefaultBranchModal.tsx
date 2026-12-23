import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useRepo } from '../../context';
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Label, Select,
} from '../../shared/ui';
import EmptyState from '../../shared/ui/EmptyState';

function ProjectDefaultBranchModal(): JSX.Element | null {
  const {
    projectDefaultBranchPrompt: prompt, projectDefaultBranchError,
    isSavingProjectDefaultBranch, submitProjectDefaultBranch, cancelProjectDefaultBranchSelection,
  } = useRepo();
  const [branch, setBranch] = useState('');
  useEffect(() => {
    setBranch(prompt?.effectiveBranch || '');
  }, [prompt]);
  const options = useMemo(() => (prompt?.choices || []).map(name => ({ value: name, label: name })), [prompt]);
  const handleClose = useCallback((open: boolean) => {
    if (!open && !isSavingProjectDefaultBranch) cancelProjectDefaultBranchSelection();
  }, [isSavingProjectDefaultBranch, cancelProjectDefaultBranchSelection]);
  const handleConfirm = useCallback(() => { void submitProjectDefaultBranch(branch); }, [branch, submitProjectDefaultBranch]);
  if (!prompt) return null;

  return (
    <Dialog open onOpenChange={handleClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Choose fallback</DialogTitle>
          <DialogDescription>Use this branch as your personal fallback when GitHub&apos;s default is unknown. GitHub&apos;s default automatically takes precedence when discovered. Your active branch and GitHub settings stay the same.</DialogDescription>
        </DialogHeader>
        <div className="px-6 space-y-3">
          {options.length > 0 ? <>
            <Label>Fallback branch</Label>
            <Select value={branch} onValueChange={setBranch} options={options} placeholder="Choose a branch" />
          </> : <EmptyState customMessage="No available branches. Get the project's branches, then refresh and try again." />}
        </div>
        {projectDefaultBranchError && <p role="alert" className="px-6 text-sm text-theme-error">{projectDefaultBranchError}</p>}
        <DialogFooter>
          <Button variant="secondary" disabled={isSavingProjectDefaultBranch} onClick={cancelProjectDefaultBranchSelection}>Cancel</Button>
          <Button disabled={isSavingProjectDefaultBranch || !branch || !prompt.choices.includes(branch)} onClick={handleConfirm}>{isSavingProjectDefaultBranch ? 'Saving...' : 'Use as fallback'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default memo(ProjectDefaultBranchModal);
