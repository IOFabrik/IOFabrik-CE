import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ACDRebuildPlan } from '../../../bindings/iofabrik/services/models';
import { PlanSavedRebuild, SaveRebuiltACD } from '../../../bindings/iofabrik/services/gitservice';
import { useRepo } from '../../context';
import { RebuildACDDialog } from './RebuildACDDialog';

/** Rebuilds an ACD that is out of date after a merge was already saved. */
export function SavedRebuildDialog(): JSX.Element | null {
  const { repoPath, rebuildingACD } = useRepo();
  return repoPath && rebuildingACD ? <SavedRebuild key={repoPath + '\0' + rebuildingACD} repoPath={repoPath} project={rebuildingACD} /> : null;
}

function SavedRebuild({ repoPath, project }: { repoPath: string; project: string }): JSX.Element | null {
  const { repoStatus, rebuildACD, refreshAll } = useRepo();
  const [plan, setPlan] = useState<ACDRebuildPlan>();
  const [blockedReason, setBlockedReason] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const planned = useRef<ACDRebuildPlan>();

  // Plan again after each status refresh, so a changed project is reported before the engineer saves.
  useEffect(() => {
    let active = true;
    const unavailable = 'The project files could not be checked. Refresh the project and try again.';
    void PlanSavedRebuild(repoPath, project).catch(() => ({ success: false, error: unavailable }) as ACDRebuildPlan).then(next => {
      if (!active) return;
      if (!planned.current) {
        if (next.success) {
          planned.current = next;
          setPlan(next);
        } else {
          toast.error(next.error || unavailable);
          rebuildACD(null);
        }
        return;
      }
      setBlockedReason(!next.success ? next.error || unavailable : next.tree === planned.current.tree ? undefined
        : 'The project changed, so this ACD is outdated. Close this window, then select Rebuild ACD again.');
    });
    return () => { active = false; };
  }, [repoPath, project, repoStatus, rebuildACD]);

  if (!plan) return null;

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
    }
    await refreshAll();
  };

  return <RebuildACDDialog repoPath={repoPath} plan={plan}
    reason="This ACD does not contain all of the saved project files. IOFabrik can build a new ACD from these files. Nothing is saved until you confirm the new ACD."
    closeLabel="Close" saving={saving} blockedReason={blockedReason} error={error}
    onSave={() => void save()} onClose={() => rebuildACD(null)} />;
}
