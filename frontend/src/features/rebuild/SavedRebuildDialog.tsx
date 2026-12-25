import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ACDRebuildPlan } from '../../../bindings/iofabrik/services/models';
import { PlanSavedRebuild, SaveRebuiltACD } from '../../../bindings/iofabrik/services/gitservice';
import { useRepo } from '../../context';
import { RebuildACDDialog } from './RebuildACDDialog';

const unavailable = 'The project files could not be checked. Refresh the project and try again.';

/** Rebuilds an ACD that is out of date after a merge was already saved. */
export function SavedRebuildDialog(): JSX.Element | null {
  const { repoPath, rebuildingACD } = useRepo();
  return repoPath && rebuildingACD ? <SavedRebuild key={repoPath + '\0' + rebuildingACD} repoPath={repoPath} project={rebuildingACD} /> : null;
}

function SavedRebuild({ repoPath, project }: { repoPath: string; project: string }): JSX.Element | null {
  const { repoStatus, rebuildACD, refreshAll } = useRepo();
  const [plan, setPlan] = useState<ACDRebuildPlan>();
  const [checked, setChecked] = useState<{ status: unknown; failures: number; plan: ACDRebuildPlan }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [failures, setFailures] = useState(0);
  const checking = useRef(false);

  // Plan again after each status refresh, so a changed project is reported before the engineer saves.
  // One check runs at a time and always counts, because refreshes can arrive faster than a check ends.
  // A failed save needs a new check too: a check during the save only finds that the project is in use.
  useEffect(() => {
    if (checking.current || checked?.status === repoStatus && checked.failures === failures) return;
    checking.current = true;
    void PlanSavedRebuild(repoPath, project).catch(() => ({ success: false, error: unavailable }) as ACDRebuildPlan).then(next => {
      checking.current = false;
      setChecked({ status: repoStatus, failures, plan: next });
      if (next.success) setPlan(first => first ?? next);
    });
  }, [repoPath, project, repoStatus, failures, checked]);

  const cannotStart = !plan && checked ? checked.plan.error || unavailable : undefined;
  useEffect(() => {
    if (!cannotStart) return;
    toast.error(cannotStart);
    rebuildACD(null);
  }, [cannotStart, rebuildACD]);

  if (!plan || !checked) return null;
  const blockedReason = checked.failures !== failures ? undefined : !checked.plan.success ? checked.plan.error || unavailable : checked.plan.tree === plan.tree ? undefined
    : 'The project changed, so this ACD is outdated. Close this window, then select Rebuild ACD again.';

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(undefined);
    const result = await SaveRebuiltACD(repoPath, plan.tree, project)
      .catch(() => ({ success: false, message: '', error: 'IOFabrik could not confirm whether the new ACD was saved. Check History before you try again.' }));
    if (result.success) {
      toast.success(result.message);
      rebuildACD(null);
    } else {
      setSaving(false);
      setError(result.error);
      setFailures(count => count + 1);
    }
    await refreshAll();
  };

  return <RebuildACDDialog repoPath={repoPath} plan={plan}
    reason="This ACD does not contain all of the saved project files. IOFabrik can build a new ACD from these files. Nothing is saved until you confirm the new ACD."
    closeLabel="Close" saving={saving} blockedReason={blockedReason} error={error}
    onSave={() => void save()} onClose={() => rebuildACD(null)} />;
}
