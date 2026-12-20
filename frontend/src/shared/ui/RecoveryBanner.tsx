import { memo, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { ICON_SIZES } from '../constants';
import { useRepo } from '../../context';
import { Button } from './button';
import BranchModal from '../../widgets/layout/BranchModal';
import { useIntegrationSession } from '../../features/integration';

function RecoveryBanner() {
  const { mergeState, operationInProgress } = useRepo();
  const { session, reviewOpen, readError, refresh } = useIntegrationSession();
  const [branchModalOpen, setBranchModalOpen] = useState(false);

  if (readError && !reviewOpen) return <div role="alert" className="flex items-center justify-between gap-2 border-b border-shell-divider px-4 py-2 text-sm">
    {readError}
    <Button size="sm" variant="secondary" onClick={() => void refresh()}>Refresh review</Button>
  </div>;

  if (!mergeState?.stuckType) return null;
  if (mergeState.stuckType === 'locked') {
    if (operationInProgress) return null;
    return <p role="status" className="border-b border-shell-divider bg-theme-elevated px-4 py-2 text-sm text-theme-primary">
      {mergeState.userMessage || 'This project is locked. Wait for the other operation to finish, then refresh.'}
    </p>;
  }
  if (session) return null;
  if (mergeState.stuckType !== 'detached') {
    return <p role="status" className="border-b border-shell-divider bg-theme-elevated px-4 py-2 text-sm text-theme-primary">
      {mergeState.userMessage || 'Finish or cancel it in the tool where it started.'}
    </p>;
  }

  return (
    <div className="flex items-center gap-3 border-b border-shell-divider bg-theme-elevated px-4 py-2">
      <GitBranch size={ICON_SIZES.sm} aria-hidden="true" />
      <p className="flex-1 text-sm">This project is not on a branch. Create a branch to save your work.</p>
      <Button onClick={() => setBranchModalOpen(true)} disabled={operationInProgress} variant="outline" size="sm">
        Create Branch
      </Button>
      <BranchModal open={branchModalOpen} onOpenChange={setBranchModalOpen} />
    </div>
  );
}

export default memo(RecoveryBanner);
