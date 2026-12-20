/**
 * DiffViewer - Diff viewer using react-diff-view library.
 * Displays unified (single column) diff view.
 * Parses raw unified diff text from git.
 */
import { lazy, memo, Suspense, useMemo } from 'react';
import { parseDiff, Diff, Hunk, HunkData } from 'react-diff-view';
import 'react-diff-view/style/index.css';
import { cn } from '../../../shared/utils/misc';
import { DiffRenderer } from '../shared/DiffRenderer';
import type { DiffSide } from '../../registry/diff-registry';

const CodeMirrorTextViewer = lazy(() => import('../text/CodeMirrorTextViewer'));

// The table creates a DOM row per line. Large patches use the complete
// document in the viewport-based editor, including the Git header.
function fitsPatchTable(patch: string) {
  if (patch.length > 1_000_000) return false;
  let index = -1;
  for (let rows = 0; rows < 4000; rows++) {
    index = patch.indexOf('\n', index + 1);
    if (index < 0) return true;
  }
  return false;
}

interface FileDiff {
  path: string;
  oldPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  binary?: boolean;
  rawDiff?: string;
  hasError?: boolean;
  error?: string;
}

interface DiffHeaderProps {
  fileDiff: FileDiff;
}

/**
 * DiffHeader - File path and status header.
 */
function DiffHeader({ fileDiff }: DiffHeaderProps) {
  const statusColors: Record<string, string> = {
    added: 'text-theme-added',
    modified: 'text-theme-modified',
    deleted: 'text-theme-removed',
    renamed: 'text-theme-accent',
  };

  return (
    <div className="flex items-center justify-between px-4 py-2 bg-viewer-header border-b border-theme-default">
      <div className="flex items-center gap-3">
        <span className={cn('text-xs font-medium uppercase', statusColors[fileDiff.status] || 'text-theme-muted')}>
          {fileDiff.status}
        </span>
        <span className="text-sm text-theme-primary">
          {fileDiff.oldPath && fileDiff.oldPath !== fileDiff.path
            ? `${fileDiff.oldPath} → ${fileDiff.path}`
            : fileDiff.path}
        </span>
      </div>
    </div>
  );
}

interface DiffViewerProps {
  fileDiff?: FileDiff | null;
  showHeader?: boolean;
  /** Repo path — needed when rendering ImageDiffViewer for binary image files. */
  repoPath?: string;
  oldSide?: DiffSide;
  newSide?: DiffSide;
}

/**
 * DiffViewer - Main component for viewing file diffs.
 */
function DiffViewer({ fileDiff, showHeader = true, repoPath, oldSide, newSide }: DiffViewerProps) {
  // Parse the raw diff text using react-diff-view
  const files = useMemo(() => {
    if (!fileDiff?.rawDiff) return [];
    if (!fitsPatchTable(fileDiff.rawDiff)) return null;
    try {
      return parseDiff(fileDiff.rawDiff, { nearbySequences: 'zip' });
    } catch {
      return null;
    }
  }, [fileDiff?.rawDiff]);

  // Empty state - no diff selected
  if (!fileDiff) {
    return (
      <div className="flex items-center justify-center h-full text-theme-muted text-sm">
        Select a file to view changes
      </div>
    );
  }

  // Error state
  if (fileDiff.hasError) {
    return (
      <div className="flex items-center justify-center h-full text-theme-error text-sm">
        {fileDiff.error || 'Failed to load diff'}
      </div>
    );
  }

  // Binary file — route through shared diff registry/renderer
  if (fileDiff.binary) {
    const request = {
      repoPath: repoPath || null,
      filePath: fileDiff.path,
      oldSide,
      newSide,
      oldPath: fileDiff.oldPath,
      fileStatus: fileDiff.status,
      fileDiff: fileDiff as any,
      binary: true,
      showHeader,
    };

    return (
      <div className="flex flex-col h-full">
        <div className="flex-1 min-h-0">
          <DiffRenderer
            {...request}
            loadingLabel="Loading diff viewer…"
          />
        </div>
      </div>
    );
  }

  if (fileDiff.rawDiff && (!files || files.length !== 1 || !files[0]?.hunks?.length)) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {showHeader && <DiffHeader fileDiff={fileDiff} />}
        <div className="min-h-0 flex-1">
          <Suspense fallback={null}><CodeMirrorTextViewer content={fileDiff.rawDiff} /></Suspense>
        </div>
      </div>
    );
  }

  if (!files?.length) {
    return (
      <div className="flex flex-col h-full">
        {showHeader && <DiffHeader fileDiff={fileDiff} />}
        <div className="flex-1 flex items-center justify-center text-theme-muted text-sm">
          No changes to display
        </div>
      </div>
    );
  }

  // Get the first file (we're always viewing a single file diff)
  const file = files[0];

  return (
    <div className="diff-viewer-container flex flex-col h-full min-h-0">
      {showHeader && <DiffHeader fileDiff={fileDiff} />}
      <div className="flex-1 overflow-auto min-h-0">
        <Diff
          viewType="unified"
          diffType={file.type}
          hunks={file.hunks}
          className="diff-table"
        >
          {(hunks: HunkData[]) =>
            hunks.map((hunk) => (
              <Hunk key={hunk.content} hunk={hunk} />
            ))
          }
        </Diff>
      </div>
    </div>
  );
}

export default memo(DiffViewer);
