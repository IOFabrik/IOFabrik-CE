import { lazy, memo, Suspense, useCallback, useMemo, useState } from 'react';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import { getPathFileName } from '../shared/path-utils';
import TextDiffViewer from './TextDiffViewer';
import { capturedOriginal, type CapturedACDComparison, type CapturedACDSubject } from './acd-comparison';
import type { L5XDiffNavigationEntity } from './l5x-layout-diff/types';

const CodeMirrorTextViewer = lazy(() => import('../text/CodeMirrorTextViewer'));

interface OriginalFile { path: string; bytes?: Uint8Array; sourcePaths: readonly string[] }

const OriginalFile = memo(function OriginalFile({ file, side }: { file: OriginalFile; side: 'previous' | 'current' }) {
  const { bytes } = file;
  const text = useMemo(() => {
    if (bytes === undefined) return;
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { return; }
  }, [bytes]);
  const download = useCallback(() => {
    if (bytes === undefined) return;
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/octet-stream' }));
    const link = document.createElement('a'); link.href = url; link.download = getPathFileName(file.path); link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }, [bytes, file.path]);
  return <section className="flex min-h-72 min-w-0 flex-1 flex-col overflow-hidden">
    <div className="shrink-0 space-y-1 border-b border-theme-default p-3 text-xs text-theme-primary">
      <p className="break-all">{file.path}</p>
      {file.sourcePaths.map(path => <p key={path} className="break-all text-theme-secondary">{path}</p>)}
      <Button size="sm" variant="secondary" disabled={bytes === undefined} onClick={download}>Download {side} original</Button>
    </div>
    {bytes === undefined ? <p className="p-4 text-sm text-theme-secondary">This original file is unavailable. Refresh the comparison after the project files are available.</p>
      : text === undefined ? <p className="p-4 text-sm text-theme-secondary">Download this file to inspect its original bytes.</p>
        : <div className="min-h-0 flex-1">{bytes.byteLength === 0 && <p className="p-3 text-xs text-theme-secondary">Captured empty file.</p>}
          <Suspense fallback={<LoadingState message="Loading original source…" />}><CodeMirrorTextViewer content={text} /></Suspense>
        </div>}
  </section>;
});

function OriginalSide({ comparison, subject, selection, side }: {
  comparison: CapturedACDComparison; subject?: CapturedACDSubject; selection?: L5XDiffNavigationEntity; side: 'previous' | 'current';
}) {
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  const sources = useMemo(() => {
    const revision = comparison[side];
    if (subject) {
      const record = side === 'previous' ? subject.record.oldRevision : subject.record.newRevision;
      return { files: record.state === 'absent' ? [] : [{ path: record.path,
        bytes: capturedOriginal(comparison, subject, side), sourcePaths: [] }],
      missing: record.state === 'absent' ? 'File absent in this revision.' : undefined };
    }
    const entry = side === 'previous' ? selection?.oldSelection : selection?.newSelection;
    const context = side === 'previous' ? selection?.oldContext : selection?.newContext;
    if (context?.state === 'unavailable') return { files: [], missing: context.reason };
    if (!entry) return { files: [], missing: context?.state === 'absent'
      ? 'This project is absent in this revision.' : 'No reliable counterpart was established in this revision. Select an original occurrence in the Project Organizer.' };
    const origins = new Map<string, Set<string>>();
    for (const origin of entry.origins) {
      const paths = origins.get(origin.filePath) ?? new Set<string>();
      // Whole bodies can map every line to one sidecar. Its original bytes stay one source view.
      if (origin.sourcePath && (!paths.size || origin.logicalPath === entry.sourcePath)) paths.add(origin.sourcePath);
      origins.set(origin.filePath, paths);
    }
    return { files: [...origins].map(([path, paths]) => {
      const physical = `${revision.metadata.previewPath}/${path}`;
      return { path: physical, bytes: revision.original(physical), sourcePaths: [...paths] };
    }), missing: !origins.size ? 'An original source location is unavailable for this entry. Select its captured file in Changed files.' : undefined };
  }, [comparison, subject, selection, side]);
  return <section aria-label={`${label} original source`} className="flex min-h-0 min-w-0 flex-col overflow-auto border-r border-shell-divider">
    <h3 className="shrink-0 border-b border-theme-default p-3 text-xs font-semibold text-theme-primary">{label}</h3>
    {sources.files.map(file => <OriginalFile key={file.path} file={file} side={side} />)}
    {sources.missing && <p className="p-4 text-sm text-theme-secondary">{sources.missing}</p>}
  </section>;
}

export const ACDOriginalSource = memo(function ACDOriginalSource({ comparison, subject, selection, repoPath }: {
  comparison: CapturedACDComparison; subject?: CapturedACDSubject; selection?: L5XDiffNavigationEntity; repoPath: string;
}) {
  const [mode, setMode] = useState<'original' | 'patch'>('original');
  return <div className="flex h-full min-h-0 flex-col">
    {subject && <div role="group" aria-label="Source display mode" className="flex shrink-0 gap-1 border-b border-theme-default p-2">
      <Button size="sm" variant={mode === 'original' ? 'secondary' : 'ghost'} aria-pressed={mode === 'original'} onClick={() => setMode('original')}>Original text</Button>
      <Button size="sm" variant={mode === 'patch' ? 'secondary' : 'ghost'} aria-pressed={mode === 'patch'} onClick={() => setMode('patch')}>Text diff</Button>
    </div>}
    {mode === 'patch' && subject ? <div className="min-h-0 flex-1"><TextDiffViewer repoPath={repoPath} filePath={subject.record.file.path}
      fileDiff={subject.record.fileDiff} showHeader={false} /></div>
      : <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-2 xl:grid-cols-2 xl:grid-rows-1">
        <OriginalSide comparison={comparison} subject={subject} selection={selection} side="previous" />
        <OriginalSide comparison={comparison} subject={subject} selection={selection} side="current" />
      </div>}
  </div>;
});
