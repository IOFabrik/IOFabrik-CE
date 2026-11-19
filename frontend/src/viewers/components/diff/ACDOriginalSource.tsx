import { lazy, memo, Suspense, useCallback, useMemo, useState } from 'react';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import { getPathFileName } from '../shared/path-utils';
import TextDiffViewer from './TextDiffViewer';
import { capturedOriginal, type CapturedACDComparison, type CapturedACDSubject } from './acd-comparison';
import type { IndexedACDSelection } from './bounded-acd-comparison';

const CodeMirrorTextViewer = lazy(() => import('../text/CodeMirrorTextViewer'));

interface OriginalFile { path: string; readBytes(): Uint8Array | undefined; sourcePaths: readonly string[] }

const OriginalFile = memo(function OriginalFile({ file, side }: { file: OriginalFile; side: 'previous' | 'current' }) {
  const bytes = useMemo(() => file.readBytes(), [file]);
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
  comparison: CapturedACDComparison; subject?: CapturedACDSubject; selection?: IndexedACDSelection; side: 'previous' | 'current';
}) {
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  const sources = useMemo(() => {
    const revision = comparison[side];
    if (subject) {
      const record = side === 'previous' ? subject.record.oldRevision : subject.record.newRevision;
      return { files: record.state === 'absent' ? [] : [{ path: record.path,
        readBytes: () => capturedOriginal(comparison, subject, side), sourcePaths: [] }],
      missing: record.state === 'absent' ? 'File absent in this revision.' : undefined };
    }
    if (selection?.kind === 'indexed') {
      if (selection.collection) {
        const items = selection.collection.side === side ? selection.collection.items : selection.collection.counterpartItems ?? [];
        const paths = [...new Set(items.map(item => item.path))];
        return { files: paths.map(path => {
          const physical = `${revision.metadata.previewPath}/${path}`;
          return { path: physical, readBytes: () => revision.original(physical), sourcePaths: [] };
        }), missing: paths.length ? undefined : revision.metadata.state === 'absent' ? 'This project is absent in this revision.'
          : 'No captured declaration originals were found for this collection in this version.' };
      }
      const item = selection[side];
      if (!item) return { files: [], missing: revision.metadata.state === 'absent' ? 'This project is absent in this revision.'
        : 'Select a captured declaration or file to inspect its original. No reliable counterpart was established for this selection.' };
      const paths = new Set([item.path]);
      if (item.selection.type === 'routine') {
        if (item.selection.entry.structuredTextPath) paths.add(item.selection.entry.structuredTextPath);
        item.selection.entry.structuredTextSources?.forEach(source => paths.add(source.path));
      }
      return { files: [...paths].map(path => ({ path: `${revision.metadata.previewPath}/${path}`,
        readBytes: () => revision.original(`${revision.metadata.previewPath}/${path}`), sourcePaths: [] })), missing: undefined };
    }
    return { files: [], missing: 'Select a captured entry to inspect its original files.' };
  }, [comparison, subject, selection, side]);
  const [selectedPath, setSelectedPath] = useState<string>();
  const selected = sources.files.find(file => file.path === selectedPath) ?? sources.files[0];
  return <section aria-label={`${label} original source`} className="flex min-h-0 min-w-0 flex-col overflow-auto border-r border-shell-divider">
    <h3 className="shrink-0 border-b border-theme-default p-3 text-xs font-semibold text-theme-primary">{label}</h3>
    {sources.files.length > 1 && <label className="shrink-0 space-y-1 border-b border-theme-default p-3 text-xs text-theme-secondary">
      <span>Captured original file</span>
      <select aria-label={`${label} original file`} value={selected?.path} onChange={event => setSelectedPath(event.target.value)}
        className="block w-full rounded border border-theme-default bg-theme-surface p-1 text-theme-primary">
        {sources.files.map(file => <option key={file.path} value={file.path}>{file.path}</option>)}
      </select>
    </label>}
    {selected && <OriginalFile key={selected.path} file={selected} side={side} />}
    {sources.missing && <p className="p-4 text-sm text-theme-secondary">{sources.missing}</p>}
  </section>;
}

export const ACDOriginalSource = memo(function ACDOriginalSource({ comparison, subject, selection, repoPath }: {
  comparison: CapturedACDComparison; subject?: CapturedACDSubject; selection?: IndexedACDSelection; repoPath: string;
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
