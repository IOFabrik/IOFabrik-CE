import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GitPullRequest } from 'lucide-react';
import { toast } from 'sonner';

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  Textarea,
  type SelectOption,
} from '../../../shared/ui';
import { ICON_SIZES, VIEWS } from '../../../shared/constants';
import { useLayout, useRepo } from '../../../context';
import type { GitHubChangeRequestBranch } from '../../../domain/repo/context/RepoContext.types';

interface CreateChangeRequestDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The current branch. Change Requests always originate from it. */
  sourceBranch: string;
}

/**
 * CreateChangeRequestDialog collects the title, description, and target branch
 * for a new Change Request. The source branch is fixed to the current branch.
 * On success it opens the created or existing request while its review loads.
 */
function CreateChangeRequestDialog({
  open,
  onOpenChange,
  sourceBranch,
}: CreateChangeRequestDialogProps): JSX.Element {
  const { setActiveView } = useLayout();
  const { repoPath, loadChangeRequestTargets, createChangeRequest, isCreatingChangeRequest, review: { actions: { open: selectChangeRequest } } } = useRepo();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [targetBranch, setTargetBranch] = useState('');
  const [branches, setBranches] = useState<GitHubChangeRequestBranch[]>([]);
  const [isLoadingTargets, setIsLoadingTargets] = useState(false);
  const [targetsError, setTargetsError] = useState<string | null>(null);

  const targetsRequest = useRef(0);
  const loadTargets = useCallback(async (suggestDefault = false): Promise<void> => {
    const request = ++targetsRequest.current;
    setIsLoadingTargets(true);
    setTargetsError(null);
    try {
      const result = await loadChangeRequestTargets();
      if (request !== targetsRequest.current) return;
      if (!result.success) {
        setTargetsError(result.error || 'Unable to load destinations. Refresh branches to try again.');
        return;
      }
      const available = (result.branches ?? []).filter((branch) => branch.name !== sourceBranch);
      setBranches(available);
      setTargetBranch((current) => {
        const candidate = suggestDefault ? result.defaultBranch : current;
        return available.some((branch) => branch.name === candidate) ? candidate : '';
      });
    } catch {
      if (request === targetsRequest.current) setTargetsError('Unable to load destinations. Refresh branches to try again.');
    } finally {
      if (request === targetsRequest.current) setIsLoadingTargets(false);
    }
  }, [loadChangeRequestTargets, sourceBranch]);

  // Default identity supplies one suggestion per form. Refreshing destinations
  // preserves the choice when still valid and never substitutes another branch.
  useEffect(() => {
    if (!open) return;
    setTitle('');
    setDescription('');
    setTargetBranch('');
    setBranches([]);
    void loadTargets(true);
    return () => { targetsRequest.current += 1; };
  }, [open, repoPath, loadTargets]);

  const targetOptions = useMemo((): SelectOption[] =>
    branches.map((branch) => ({
      value: branch.name,
      label: branch.isDefault ? `${branch.name} (default)` : branch.name,
    })), [branches]);

  const trimmedTitle = title.trim();
  const canSubmit = Boolean(trimmedTitle) && branches.some((branch) => branch.name === targetBranch)
    && targetBranch !== sourceBranch && !isLoadingTargets && !targetsError && !isCreatingChangeRequest;

  const handleSubmit = useCallback(async (): Promise<void> => {
    if (!canSubmit) return;

    const form = targetsRequest.current;
    const result = await createChangeRequest({
      sourceBranch,
      targetBranch,
      title: trimmedTitle,
      body: description.trim(),
    });
    if (form !== targetsRequest.current) return;

    if (result.success) {
      if (result.changeRequest?.number) void selectChangeRequest(result.changeRequest);
      toast.success(result.isDuplicate
        ? 'A Change Request already existed for this branch — opening it.'
        : 'Change Request created.');
      setActiveView(VIEWS.REVIEWS);
      onOpenChange(false);
      return;
    }

    if (result.errorCode === 'target_unavailable') {
      setTargetsError(result.error || 'The destination is unavailable. Refresh branches and choose a destination.');
    }
    toast.error(result.error || 'Unable to create the Change Request.');
  }, [canSubmit, trimmedTitle, targetBranch, sourceBranch, description, createChangeRequest, selectChangeRequest, setActiveView, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader className="border-b border-theme-default">
          <DialogTitle>Create Change Request</DialogTitle>
          <DialogDescription>
            Propose your changes for review before they are combined into another branch.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 py-4">
          <div>
            <Label className="text-xs text-theme-secondary">Title</Label>
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Summarize the changes"
              className="mt-1"
              disabled={isCreatingChangeRequest}
              autoFocus
            />
          </div>

          <div>
            <Label className="text-xs text-theme-secondary">Description (optional)</Label>
            <Textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Add context for reviewers"
              rows={4}
              className="mt-1"
              disabled={isCreatingChangeRequest}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label className="text-xs text-theme-secondary">From branch</Label>
              <Input value={sourceBranch} disabled className="mt-1" />
            </div>
            <div>
              <Label className="text-xs text-theme-secondary">Into branch</Label>
              <Select
                value={targetBranch}
                onValueChange={setTargetBranch}
                options={targetOptions}
                placeholder={isLoadingTargets ? 'Loading branches…' : 'Select a branch'}
                disabled={isLoadingTargets || isCreatingChangeRequest || targetOptions.length === 0}
                className="mt-1"
              />
            </div>
          </div>

          {targetsError && <p role="alert" className="text-sm text-theme-error">{targetsError}</p>}
          <Button variant="ghost" size="sm" onClick={() => void loadTargets()} disabled={isLoadingTargets || isCreatingChangeRequest}>Refresh branches</Button>
        </div>

        <DialogFooter className="border-t border-theme-default px-6 py-4">
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={isCreatingChangeRequest}>
            Cancel
          </Button>
          <Button
            variant="default"
            onClick={() => void handleSubmit()}
            disabled={!canSubmit}
            loading={isCreatingChangeRequest}
          >
            <GitPullRequest size={ICON_SIZES.sm} />
            Create Request
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default memo(CreateChangeRequestDialog);
