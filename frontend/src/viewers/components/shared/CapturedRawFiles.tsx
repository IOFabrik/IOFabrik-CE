import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, FileText, Folder, FolderOpen } from 'lucide-react';
import { FILE_STATUS_COLORS, ICON_SIZES, type FileStatusType } from '../../../shared/constants';
import { Button } from '../../../shared/ui/button';
import { PlcNavigationTree } from './PlcNavigationTree';
import { getPathFileName } from './path-utils';

export interface CapturedRawFile {
  id: string;
  path: string;
  status?: string;
}

interface RawNode {
  key: string;
  label: string;
  children?: RawNode[];
  defaultExpanded?: boolean;
  accessibleLabel?: string;
  file?: CapturedRawFile;
}

function fileTree(files: readonly CapturedRawFile[]): RawNode[] {
  const roots: RawNode[] = [], folders = new Map<string, RawNode>();
  for (const file of files) {
    const parts = file.path.split('/');
    let children = roots;
    for (let index = 0; index < parts.length - 1; index++) {
      const key = parts.slice(0, index + 1).join('/');
      let folder = folders.get(key);
      if (!folder) {
        folder = { key, label: parts[index], children: [], defaultExpanded: true };
        folders.set(key, folder); children.push(folder);
      }
      children = folder.children!;
    }
    children.push({ key: file.id, label: parts[parts.length - 1], file, accessibleLabel: 'Select captured file ' + file.path });
  }
  const sort = (nodes: RawNode[]) => {
    nodes.sort((a, b) => Number(!!b.children) - Number(!!a.children) || a.label.localeCompare(b.label));
    nodes.forEach(node => { if (node.children) sort(node.children); });
  };
  sort(roots);
  return roots;
}

const selectionId = (node: RawNode) => node.file?.id;
const icon = (node: RawNode, expanded: boolean) => node.children ? expanded ? FolderOpen : Folder : FileText;
export const capturedRawStatusLabel = (status: string) => status === 'deleted' || status === 'removed' ? 'Removed'
  : status === 'added' || status === 'untracked' ? 'Added' : status === 'renamed' ? 'Renamed' : status === 'copied' ? 'Copied' : 'Modified';
const decoration = (node: RawNode) => node.file?.status && <span className={'ml-auto shrink-0 ' + (FILE_STATUS_COLORS[
  (node.file.status === 'removed' ? 'deleted' : node.file.status) as FileStatusType] ?? FILE_STATUS_COLORS.modified)}>
  {capturedRawStatusLabel(node.file.status)}
</span>;

/** Captured physical paths drive this tree independently of structured PLC selections. */
export const CapturedRawFiles = memo(function CapturedRawFiles({ files, selectedId, onSelect, children }: {
  files: readonly CapturedRawFile[];
  selectedId?: string;
  onSelect: (id: string) => void;
  children: ReactNode;
}) {
  const tree = useMemo(() => fileTree(files), [files]);
  const [showNavigator, setShowNavigator] = useState(true);
  const select = useCallback((node: RawNode) => { if (node.file) onSelect(node.file.id); }, [onSelect]);
  const toggle = useCallback(() => setShowNavigator(value => !value), []);
  const Chevron = showNavigator ? ChevronLeft : ChevronRight;
  return <div className="flex h-full min-h-0 min-w-0 overflow-hidden bg-theme-surface">
    {showNavigator && <div className="flex min-h-0 w-64 max-w-[45%] shrink-0 flex-col overflow-hidden">
      <PlcNavigationTree tree={tree} selectedId={selectedId} onSelect={select} getSelectionId={selectionId}
        getIcon={icon} renderDecoration={decoration} label="Captured preview files" searchLabel="Find captured file" />
    </div>}
    <Button variant="ghost" className="h-auto w-5 shrink-0 rounded-none border-r border-shell-divider p-0"
      aria-label={showNavigator ? 'Hide file navigator' : 'Show file navigator'} aria-expanded={showNavigator} onClick={toggle}>
      <Chevron size={ICON_SIZES.xs} />
    </Button>
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
  </div>;
});

/** Download the captured bytes without text decoding or newline conversion. */
export const OriginalDownload = memo(function OriginalDownload({ path, bytes, label = 'Download original' }: {
  path: string;
  bytes?: Uint8Array;
  label?: string;
}) {
  const download = useCallback(() => {
    if (bytes === undefined) return;
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/octet-stream' }));
    const link = document.createElement('a'); link.href = url; link.download = getPathFileName(path); link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }, [bytes, path]);
  return <Button size="sm" variant="secondary" className="shrink-0" disabled={bytes === undefined} onClick={download}>{label}</Button>;
});
