import { memo, useCallback } from 'react';
import { useLayout, useRepo } from '../../../context';
import { Button } from '../../../shared/ui';
import { VIEWS } from '../../../shared/constants';

const TIPS = {
  edit: ['Edit your project', 'Open these same files in Logix Designer and save your edits there. Return here to review what changed.'],
  review: ['Review your changes', 'Open a changed file to review it before saving. Save Changes records all current project changes as a local snapshot.'],
  save: ['Save a local snapshot', 'When you have reviewed your changes, use Save Changes and describe what you changed. This saves locally; it does not upload your work.'],
  share: ['Share saved work', 'Sync gets shared updates and sends your saved work to the project remote. If files need a decision, review them before continuing.'],
  collaborate: ['Work with your team', 'Branches keep a piece of work separate. After sharing a branch, create a Change Request from Reviews when you want your team to review it.'],
} as const;

function WorkflowTip(): JSX.Element | null {
  const { repoInfo, repoStatus, commits, hasRemote, projectDefaultBranch } = useRepo();
  const { activeView, activeExplorerTab, explorerTabs, onboardingStatus, onboardingTipsSeen, updateOnboarding } = useLayout();
  const reviewing = explorerTabs.some(tab => tab.id === activeExplorerTab && tab.type === 'diff');
  const key = repoStatus?.hasChanges ? (reviewing ? 'save' : 'review')
    : hasRemote && (repoStatus?.ahead || 0) > 0 ? 'share'
    : hasRemote && repoStatus?.branch && projectDefaultBranch?.effectiveBranch && repoStatus.branch !== projectDefaultBranch.effectiveBranch ? 'collaborate'
    : 'edit';
  const acknowledge = useCallback(() => updateOnboarding('active', key), [key, updateOnboarding]);
  const dismiss = useCallback(() => updateOnboarding('paused'), [updateOnboarding]);
  if (activeView !== VIEWS.EXPLORER || onboardingStatus !== 'active' || !repoInfo?.isRepo) return null;
  const showTip = commits.length > 0 && !onboardingTipsSeen.includes(key);
  const [title, detail] = TIPS[key];
  return <div className="h-24 shrink-0 overflow-y-auto border-b border-theme-default bg-theme-surface" data-testid="workflow-guidance-slot">
    {showTip && <aside aria-label="Workflow guidance" className="px-4 py-3 flex items-start gap-4">
      <div className="min-w-0 flex-1"><p className="text-sm font-medium">{title}</p><p className="text-xs text-theme-secondary mt-1">{detail}</p></div>
      <Button size="sm" variant="secondary" className="shrink-0" onClick={acknowledge}>Got it</Button>
      <Button size="sm" variant="ghost" className="shrink-0" onClick={dismiss}>Hide guidance</Button>
    </aside>}
  </div>;
}

export default memo(WorkflowTip);
