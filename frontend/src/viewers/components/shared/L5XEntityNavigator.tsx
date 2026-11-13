import { memo, useMemo, type ReactNode } from 'react';
import { Boxes, Clock, Code, Cpu, FileCode, Folder, FolderOpen, Network, Tags } from 'lucide-react';
import { ChangeCountBadge, type NormalizedController, type PlcDocument } from 'ladder-visualizer';
import { cn } from '../../../shared/utils/misc';
import { generateTabId, type TabData } from '../file/l5x/useTabs';
import { PlcNavigationTree } from './PlcNavigationTree';
import { buildOrganizerTree, organizerSelectionId, organizerTabTitle, type OrganizerNode } from './l5x-organizer-model';

const icons = { controller: Cpu, task: Clock, program: Folder, aoi: Boxes, type: Code, module: Network, tags: Tags, routine: FileCode, folder: Folder };
const getSelectionId = (node: OrganizerNode) => node.selectionId ?? (node.data ? generateTabId(node.data) : undefined);
const getIcon = (node: OrganizerNode, expanded: boolean) => node.icon === 'folder' && expanded ? FolderOpen : icons[node.icon];
const renderChange = (node: OrganizerNode) => node.change && <span className={cn('ml-auto flex shrink-0 items-center gap-1',
  node.change.kind === 'added' ? 'text-theme-added' : node.change.kind === 'removed' ? 'text-theme-removed' : 'text-theme-modified')}>
  <span>{node.change.kind === 'mixed' ? 'Mixed' : node.change.kind[0].toUpperCase() + node.change.kind.slice(1)}</span>
  <ChangeCountBadge count={node.change.count} label={`changed entries in ${node.accessibleLabel ?? node.label}`} />
</span>;

function L5XEntityNavigator({ controller, activeTabData, onOpen, ambiguousProgramUids, document }: {
  controller: NormalizedController;
  document?: PlcDocument;
  ambiguousProgramUids?: ReadonlySet<string>;
  activeTabData?: TabData | null;
  onOpen: (data: TabData, title: string) => void;
}) {
  const tree = useMemo(() => buildOrganizerTree(controller, ambiguousProgramUids, document), [controller, ambiguousProgramUids, document]);
  return <L5XNavigationTree tree={tree} selectedId={organizerSelectionId(controller, activeTabData, ambiguousProgramUids)}
    onSelect={node => { if (node.data) onOpen(node.data, organizerTabTitle(node.data)); }} />;
}

/** Rockwell presentation adapter shared by L5X files, comparisons and ACD previews. */
export const L5XNavigationTree = memo(function L5XNavigationTree(props: {
  tree: OrganizerNode[]; selectedId?: string | null; onSelect: (node: OrganizerNode) => void;
  toolbar?: ReactNode; label?: string; searchLabel?: string;
}) {
  return <PlcNavigationTree {...props} getSelectionId={getSelectionId} getIcon={getIcon} renderDecoration={renderChange} />;
});

export default memo(L5XEntityNavigator);
