import { memo, useMemo, useState } from 'react';
import { Button } from '../../../../shared/ui/button';
import { L5XNavigationTree } from '../../shared/L5XEntityNavigator';
import type { OrganizerNode } from '../../shared/l5x-organizer-model';
import { changedOrganizerTree } from './comparison-organizer';

export const L5XDiffNavigator = memo(function L5XDiffNavigator({ tree, activeTabId, onSelect }: {
  tree: OrganizerNode[]; activeTabId: string | null; onSelect: (tabId: string) => void;
}) {
  const [showContext, setShowContext] = useState(false);
  const visible = useMemo(() => showContext ? tree : changedOrganizerTree(tree), [tree, showContext]);
  return <L5XNavigationTree tree={visible} selectedId={activeTabId} label="Changed project entries" searchLabel="Find changed entry"
    onSelect={node => { if (node.selectionId) onSelect(node.selectionId); }}
    toolbar={<div className="shrink-0 px-2 pt-2"><Button variant="ghost" size="sm" className="w-full justify-start text-xs"
      aria-pressed={showContext} onClick={() => setShowContext(value => !value)}>Show unchanged context</Button></div>} />;
});
