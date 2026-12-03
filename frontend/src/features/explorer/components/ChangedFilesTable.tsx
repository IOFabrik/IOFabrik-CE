import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronDown, ChevronRight, Undo2 } from 'lucide-react';
import type { FileStatus } from '../../../context';
import { groupACDPreviewChanges } from '../../../domain/repo/preview-changes';
import { FILE_STATUS } from '../../../shared/constants';
import { Button, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../../shared/ui';
import { ICON_STYLES, STATUS_CONFIG } from '../../../shared/utils/gitHelpers';
import { supportsDiff } from '../../../shared/constants/file-utils';

interface Props {
  files: FileStatus[];
  showPreviewChanges: boolean;
  repoPath?: string;
  onOpenDiff: (file: FileStatus) => void;
  onDiscardFile: (file: FileStatus) => Promise<void>;
  onDiscardAll: () => void;
  disabled: boolean;
  selectedPaths?: string[];
  onToggleFile?: (path: string) => void;
}

type ChangedFileTableRow =
  | { key: string; file: FileStatus; isPreview?: boolean }
  | { key: string; ownerPath: string; count: number; expanded: boolean };

function relativeFilePath(path: string, repoPath?: string): string {
  const normalized = path.replace(/\\/g, '/');
  const root = repoPath?.replace(/\\/g, '/').replace(/\/$/, '');
  if (root && normalized.toLowerCase().startsWith(`${root.toLowerCase()}/`))
    return normalized.slice(root.length + 1);
  if (/^(\/|[A-Za-z]:\/)/.test(normalized)) return normalized.split('/').pop() || '';
  return normalized;
}

const ChangedFileRow = memo(function ChangedFileRow({
  file,
  repoPath,
  onOpenDiff,
  onDiscardFile,
  disabled,
  index,
  selected,
  onToggleFile,
  isPreview,
}: Pick<Props, 'repoPath' | 'onOpenDiff' | 'onDiscardFile' | 'disabled' | 'onToggleFile'> & {
  file: FileStatus;
  index: number;
  selected: boolean;
  isPreview?: boolean;
}): JSX.Element {
  const config = STATUS_CONFIG[file.status] || STATUS_CONFIG[FILE_STATUS.MODIFIED];
  const relativePath = relativeFilePath(file.path, repoPath);
  const slash = relativePath.lastIndexOf('/');
  const folder = slash < 0 ? '.\\' : `.\\${relativePath.slice(0, slash).replace(/\//g, '\\')}\\`;
  const name = relativePath.slice(slash + 1) || file.name;
  const open = useCallback(() => onOpenDiff(file), [file, onOpenDiff]);
  const discard = useCallback(() => {
    void onDiscardFile(file);
  }, [file, onDiscardFile]);
  return (
    <TableRow className="group h-12 border-0" aria-rowindex={index + 2}>
      {onToggleFile && <TableCell className="px-2 py-0">
        <input type="checkbox" checked={selected} onChange={() => onToggleFile(file.path)} disabled={disabled}
          aria-label={`Include ${relativePath} in Save`} className="h-4 w-4 rounded border-theme-default" />
      </TableCell>}
      <TableCell className="min-w-0 p-0">
        <Button
          variant="ghost"
          disabled={!supportsDiff(file.path)}
          onClick={open}
          title={`View changes: ${relativePath}`}
          aria-label={`View changes: ${relativePath}`}
          className={`h-12 w-full min-w-0 justify-start text-left font-normal ${isPreview ? 'pl-7 pr-2' : 'px-2'}`}
        >
          <span className="min-w-0">
            <span className="block truncate text-sm text-theme-primary">{name}</span>
            <span className="block truncate text-xs text-theme-muted" title={folder}>
              {folder}
            </span>
          </span>
        </Button>
      </TableCell>
      <TableCell
        data-status={file.status}
        className="px-1 py-0 text-xs text-theme-muted data-[status=added]:text-theme-added data-[status=deleted]:text-theme-removed data-[status=modified]:text-theme-modified data-[status=renamed]:text-theme-modified"
      >
        <span title={config.label}>{config.label}</span>
      </TableCell>
      <TableCell className="p-0">
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-red-500/10 hover:text-theme-error disabled:opacity-40"
          onClick={discard}
          disabled={disabled}
          aria-label={`Discard changes: ${relativePath}`}
          title={`Discard changes: ${relativePath}`}
        >
          <Undo2 style={ICON_STYLES.xs} />
        </Button>
      </TableCell>
    </TableRow>
  );
});

function ChangedFilesTable({
  files,
  showPreviewChanges,
  repoPath,
  onOpenDiff,
  onDiscardFile,
  onDiscardAll,
  disabled,
  selectedPaths,
  onToggleFile,
}: Props): JSX.Element {
  const scroll = useRef<HTMLDivElement>(null);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const toggleGroup = useCallback((path: string): void => {
    setExpandedGroups((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }, []);
  const { ordinaryFiles, previewsByACD } = useMemo(
    () => groupACDPreviewChanges(files, (file) => file.oldPath),
    [files],
  );
  const hiddenCount = showPreviewChanges ? 0 : files.length - ordinaryFiles.length;
  const rows = useMemo(() => {
    const result: ChangedFileTableRow[] = [];
    for (const file of ordinaryFiles) {
      result.push({ key: `file:${file.path}`, file });
      if (!showPreviewChanges) continue;

      const group = previewsByACD.get(file.path);
      if (!group) continue;

      const expanded = expandedGroups.has(file.path);
      result.push({ key: `preview:${file.path}`, ownerPath: file.path, count: group.files.length, expanded });
      if (expanded) {
        for (const preview of group.files) {
          result.push({ key: `file:${preview.path}`, file: preview, isPreview: true });
        }
      }
    }
    return result;
  }, [ordinaryFiles, previewsByACD, showPreviewChanges, expandedGroups]);
  const columnCount = onToggleFile ? 4 : 3;
  // Use the expanded size so opening a group keeps its disclosure button mounted.
  const virtual = files.length + (showPreviewChanges ? previewsByACD.size : 0) > 50;
  const getItemKey = useCallback((index: number) => rows[index].key, [rows]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getItemKey,
    getScrollElement: () => scroll.current,
    estimateSize: () => 48,
    overscan: 8,
    enabled: virtual,
    scrollMargin: 28,
  });
  const items = virtualizer.getVirtualItems();
  const visible = virtual
    ? items.map(({ index }) => ({ row: rows[index], index }))
    : rows.map((row, index) => ({ row, index }));
  const paddingTop = virtual && items.length ? Math.max(0, items[0].start - 28) : 0;
  const paddingBottom = virtual
    ? Math.max(0, virtualizer.getTotalSize() - (items[items.length - 1]?.end ?? 28) + 28)
    : 0;
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Changed files">
      <header className="flex shrink-0 items-center justify-between px-3 py-1">
        <div className="text-xs text-theme-muted">
          <span>Changed files ({files.length})</span>
          {hiddenCount > 0 && (
            <p>{hiddenCount} ACD preview {hiddenCount === 1 ? 'file' : 'files'} hidden.</p>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={onDiscardAll}
          disabled={disabled}
          title="Discard all changes"
          aria-label="Discard all changes"
        >
          <Undo2 style={ICON_STYLES.xs} />
        </Button>
      </header>
      <div
        ref={scroll}
        className="min-h-0 flex-1 overflow-y-auto px-1"
        data-testid="changed-files-scroll"
      >
        <table
          className="w-full table-fixed text-sm"
          aria-label="Changed files"
          aria-rowcount={rows.length + 1}
        >
          <colgroup>
            {onToggleFile && <col style={{ width: 32 }} />}
            <col />
            <col style={{ width: 68 }} />
            <col style={{ width: 32 }} />
          </colgroup>
          <TableHeader className="sticky top-0 z-10 bg-theme-surface">
            <TableRow className="border-0">
              {onToggleFile && <TableHead className="h-7 px-2 text-xs"><span className="sr-only">Include in Save</span></TableHead>}
              <TableHead className="h-7 px-2 text-xs">File</TableHead>
              <TableHead className="h-7 px-1 text-xs">Change</TableHead>
              <TableHead className="h-7 p-0">
                <span className="sr-only">Discard</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {paddingTop > 0 && (
              <tr aria-hidden="true">
                <td colSpan={columnCount} style={{ height: paddingTop, padding: 0 }} />
              </tr>
            )}
            {visible.map(({ row, index }) => {
              if ('file' in row) {
                return (
                  <ChangedFileRow
                    key={row.key}
                    file={row.file}
                    index={index}
                    isPreview={row.isPreview}
                    selected={selectedPaths?.includes(row.file.path) ?? false}
                    onToggleFile={onToggleFile}
                    repoPath={repoPath}
                    onOpenDiff={onOpenDiff}
                    onDiscardFile={onDiscardFile}
                    disabled={disabled}
                  />
                );
              }

              const Chevron = row.expanded ? ChevronDown : ChevronRight;
              const label = `ACD preview changes (${row.count})`;
              return (
                <TableRow key={row.key} className="h-12 border-0" aria-rowindex={index + 2}>
                  <TableCell colSpan={columnCount} className={onToggleFile ? 'py-0 pl-10 pr-2' : 'px-2 py-0'}>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => toggleGroup(row.ownerPath)}
                      aria-expanded={row.expanded}
                      aria-label={`${label} for ${row.ownerPath}`}
                      className="w-full justify-start gap-1.5 px-2 text-xs font-normal text-theme-muted"
                    >
                      <Chevron style={ICON_STYLES.xs} aria-hidden="true" />
                      <span className="truncate">{label}</span>
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
            {paddingBottom > 0 && (
              <tr aria-hidden="true">
                <td colSpan={columnCount} style={{ height: paddingBottom, padding: 0 }} />
              </tr>
            )}
          </TableBody>
        </table>
      </div>
    </section>
  );
}

export default memo(ChangedFilesTable);
