import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, FileCode2, Folder, Loader2 } from 'lucide-react';

import { ICON_SIZES } from '../../../shared/constants';
import { useLayout, useRepo } from '../../../context';
import { groupACDPreviewChanges } from '../../../domain/repo/preview-changes';
import { openExternalUrl } from '../../../shared/runtime/browser';
import { Badge, Button } from '../../../shared/ui';
import { changeRequestErrorCopy } from '../lib/change-request-presentation';

import type { GitHubChangeRequestFile } from '../../../domain/repo/context/RepoContext.types';

interface ChangedFileTreeNode {
  files: { path: string }[];
  folders: Map<string, ChangedFileTreeNode>;
}

export function buildChangedFileTree(files: readonly { path: string }[]): ChangedFileTreeNode {
  const root: ChangedFileTreeNode = { files: [], folders: new Map() };

  for (const file of files) {
    const segments = file.path.split('/').filter(Boolean);
    const fileName = segments.pop();
    if (!fileName) continue;

    let node = root;
    for (const segment of segments) {
      let folder = node.folders.get(segment);
      if (!folder) {
        folder = { files: [], folders: new Map() };
        node.folders.set(segment, folder);
      }
      node = folder;
    }
    node.files.push(file);
  }

  return root;
}

function ReviewsView(): JSX.Element {
  const { showChangeRequestPreviewFiles } = useLayout();
  const { repoPath, review } = useRepo();
  const {
    selectedChangeRequest,
    changeRequestFiles,
    changeRequestMerge,
    changeRequestTotalFiles,
    isLoadingChangeRequestDetail,
    changeRequestDetailError,
    isChangeRequestFilesTruncated,
    selectedChangeRequestFilePath,
  } = review.state;
  const { selectFile: selectChangeRequestFile } = review.actions;

  const { ordinaryFiles, previewsByACD } = useMemo(
    () => groupACDPreviewChanges(changeRequestFiles, (file) => file.previousPath, isChangeRequestFilesTruncated),
    [changeRequestFiles, isChangeRequestFilesTruncated],
  );
  const changedFileTree = useMemo(() => buildChangedFileTree(ordinaryFiles), [ordinaryFiles]);
  const results = useMemo(() => new Map(changeRequestMerge?.files.map(file => [file.path, file])), [changeRequestMerge]);
  const groupedPreviewCount = changeRequestFiles.length - ordinaryFiles.length;

  if (!selectedChangeRequest) {
    return <p className="px-3 py-4 text-sm leading-6 text-theme-muted">Select a Change Request to see its changed files.</p>;
  }

  const requestUrl = selectedChangeRequest.url;

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-theme-default px-3 py-3">
        <h3 id="change-request-changed-files" tabIndex={-1} className="rounded text-xs font-medium uppercase tracking-wide text-theme-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-theme-primary">
          Changed files
        </h3>
        {changeRequestFiles.length > 0 && (
          <p className="mt-1 text-xs text-theme-muted">
            {isChangeRequestFilesTruncated
              ? `Showing ${changeRequestFiles.length} of ${changeRequestTotalFiles}`
              : `${changeRequestFiles.length} ${changeRequestFiles.length === 1 ? 'file' : 'files'}`}
          </p>
        )}
        {!showChangeRequestPreviewFiles && groupedPreviewCount > 0 && (
          <p className="mt-1 text-xs text-theme-muted">
            {groupedPreviewCount} ACD preview {groupedPreviewCount === 1 ? 'file' : 'files'} hidden.
            {' '}Turn on <strong>Show ACD preview changes</strong> in Settings.
          </p>
        )}
      </div>

      {isLoadingChangeRequestDetail && (
        <div className="flex items-center gap-2 px-3 py-4 text-sm text-theme-muted">
          <Loader2 size={ICON_SIZES.sm} className="animate-spin" />
          Loading changed files
        </div>
      )}

      {changeRequestDetailError && (
        <p role="alert" className="px-3 py-4 text-sm leading-6 text-red-400">
          {changeRequestErrorCopy(changeRequestDetailError.code).detail}
        </p>
      )}

      {isChangeRequestFilesTruncated && (
        <div className="border-b border-theme-default px-3 py-3" data-testid="change-request-truncation-banner">
          <p className="text-xs leading-5 text-amber-400">
            GitHub returned a partial file list. Review the remaining files on GitHub.
          </p>
          {requestUrl && (
            <Button variant="ghost" size="sm" className="mt-2 w-full justify-start" onClick={() => void openExternalUrl(requestUrl)}>
              <ExternalLink size={ICON_SIZES.sm} />
              Open on GitHub
            </Button>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <ChangedFileTree
          key={JSON.stringify([repoPath, selectedChangeRequest.number])}
          node={changedFileTree}
          previewsByACD={showChangeRequestPreviewFiles ? previewsByACD : undefined}
          selectedFilePath={selectedChangeRequestFilePath}
          onSelectFile={selectChangeRequestFile}
          renderFileStatus={path => {
            const result = results.get(path);
            if (result?.conflict) return <Badge variant="warning">Conflict</Badge>;
            if (result?.previewConflict) return <Badge variant="warning">Preview conflict</Badge>;
          }}
        />
        {!isLoadingChangeRequestDetail && !changeRequestDetailError && changeRequestFiles.length === 0 && <p className="px-3 py-4 text-sm text-theme-muted">No changed files were returned by GitHub.</p>}
      </div>
    </div>
  );
}

const fileTreeRowClassName = 'flex w-full items-center gap-1.5 py-1.5 pr-3 text-left text-sm hover:bg-theme-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-theme-primary';

export function ChangedFileTree({
  node,
  previewsByACD,
  selectedFilePath,
  onSelectFile,
  getFileId,
  renderFileStatus,
}: {
  node: ChangedFileTreeNode;
  previewsByACD?: ReturnType<typeof groupACDPreviewChanges<GitHubChangeRequestFile>>['previewsByACD'];
  selectedFilePath: string | null;
  onSelectFile: (path: string | null) => void;
  getFileId?: (path: string) => string;
  renderFileStatus?: (path: string) => ReactNode;
}): JSX.Element {
  const [toggledRows, setToggledRows] = useState<ReadonlySet<string>>(() => new Set());
  const toggleRow = useCallback((id: string): void => {
    setToggledRows((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  function renderDisclosure(
    id: string, label: string, name: string, depth: number, initiallyExpanded: boolean, renderChildren: () => ReactNode,
  ): JSX.Element {
    const expanded = initiallyExpanded !== toggledRows.has(id);
    const Chevron = expanded ? ChevronDown : ChevronRight;
    return (
      <div key={id}>
        <button
          type="button"
          aria-label={label}
          aria-expanded={expanded}
          onClick={() => toggleRow(id)}
          className={fileTreeRowClassName}
          style={{ paddingLeft: `${12 + depth * 16}px` }}
        >
          <Chevron size={ICON_SIZES.xs} className="shrink-0 text-theme-muted" aria-hidden="true" />
          <Folder size={ICON_SIZES.sm} className="shrink-0 text-theme-muted" aria-hidden="true" />
          <span className="truncate text-theme-primary">{name}</span>
        </button>
        {expanded && renderChildren()}
      </div>
    );
  }

  function renderFile(file: { path: string }, depth: number, label = file.path.split('/').pop() || file.path): JSX.Element {
    return (
      <button
        key={file.path}
        id={getFileId?.(file.path)}
        type="button"
        aria-label={file.path}
        aria-current={selectedFilePath === file.path ? 'true' : undefined}
        onClick={() => onSelectFile(selectedFilePath === file.path ? null : file.path)}
        className={`${fileTreeRowClassName} aria-[current=true]:bg-theme-muted`}
        style={{ paddingLeft: `${30 + depth * 16}px` }}
      >
        <FileCode2 size={ICON_SIZES.xs} className="shrink-0 text-theme-muted" />
        <span title={label} className="truncate text-theme-primary">{label}</span>
        {renderFileStatus?.(file.path)}
      </button>
    );
  }

  function renderRows(level: ChangedFileTreeNode, depth: number, parentPath: string): JSX.Element {
    const folders = [...level.folders.entries()].sort(([left], [right]) => left.localeCompare(right));
    const files = [...level.files].sort((left, right) => left.path.localeCompare(right.path));

    return (
      <>
        {folders.map(([name, folder]) => {
          const path = parentPath ? `${parentPath}/${name}` : name;
          return renderDisclosure(`folder:${path}`, path, name, depth, true, () => renderRows(folder, depth + 1, path));
        })}
        {files.map((file) => {
          const previews = previewsByACD?.get(file.path);
          if (!previews) return renderFile(file, depth);

          const name = `ACD preview changes (${previews.files.length})`;
          return (
            <div key={file.path}>
              {renderFile(file, depth)}
              {renderDisclosure(`preview:${file.path}`, `${name} for ${file.path}`, name, depth + 1, false, () => (
                [...previews.files]
                  .sort((left, right) => left.path.localeCompare(right.path))
                  .map((preview) => renderFile(preview, depth + 2, preview.path.slice(previews.root.length + 1)))
              ))}
            </div>
          );
        })}
      </>
    );
  }

  return renderRows(node, 0, '');
}

export default memo(ReviewsView);
