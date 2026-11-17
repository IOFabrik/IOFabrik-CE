import { lazy, memo, Suspense, useMemo, useState } from 'react';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import { getPathFileName } from '../shared/path-utils';
import TextDiffViewer from './TextDiffViewer';
import { capturedOriginal, type CapturedACDComparison, type CapturedACDSubject } from './acd-comparison';

const CodeMirrorTextViewer = lazy(() => import('../text/CodeMirrorTextViewer'));

function OriginalSide({ comparison, subject, side }: { comparison: CapturedACDComparison; subject: CapturedACDSubject; side: 'previous' | 'current' }) {
  const record = side === 'previous' ? subject.record.oldRevision : subject.record.newRevision;
  const bytes = useMemo(() => capturedOriginal(comparison, subject, side), [comparison, subject, side]);
  const text = useMemo(() => {
    if (bytes === undefined) return;
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { return; }
  }, [bytes]);
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  const download = () => {
    if (bytes === undefined) return;
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/octet-stream' }));
    const link = document.createElement('a'); link.href = url; link.download = getPathFileName(record.path); link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  return <section aria-label={`${label} original source`} className="flex min-h-0 min-w-0 flex-col overflow-hidden border-r border-shell-divider">
    <div className="shrink-0 border-b border-theme-default p-3 text-xs text-theme-primary">
      <h3 className="font-semibold">{label}</h3><p className="break-all">{record.path}</p>
      <Button size="sm" variant="secondary" disabled={bytes === undefined} onClick={download}>Download {side} original</Button>
    </div>
    {bytes === undefined ? <p className="p-4 text-sm text-theme-secondary">{record.state === 'absent'
      ? 'File absent in this revision.' : 'This original file is unavailable. Refresh the comparison after the project files are available.'}</p>
      : text === undefined ? <p className="p-4 text-sm text-theme-secondary">Download this file to inspect its original bytes.</p>
        : <div className="min-h-0 flex-1">{bytes.byteLength === 0 && <p className="p-3 text-xs text-theme-secondary">Captured empty file.</p>}
          <Suspense fallback={<LoadingState message="Loading original source…" />}><CodeMirrorTextViewer content={text} /></Suspense>
        </div>}
  </section>;
}

export const ACDOriginalSource = memo(function ACDOriginalSource({ comparison, subject, repoPath }: {
  comparison: CapturedACDComparison; subject: CapturedACDSubject; repoPath: string;
}) {
  const [mode, setMode] = useState<'original' | 'patch'>('original');
  return <div className="flex h-full min-h-0 flex-col">
    <div role="group" aria-label="Source display mode" className="flex shrink-0 gap-1 border-b border-theme-default p-2">
      <Button size="sm" variant={mode === 'original' ? 'secondary' : 'ghost'} aria-pressed={mode === 'original'} onClick={() => setMode('original')}>Original text</Button>
      <Button size="sm" variant={mode === 'patch' ? 'secondary' : 'ghost'} aria-pressed={mode === 'patch'} onClick={() => setMode('patch')}>Text diff</Button>
    </div>
    {mode === 'patch' ? <div className="min-h-0 flex-1"><TextDiffViewer repoPath={repoPath} filePath={subject.record.file.path}
      fileDiff={subject.record.fileDiff} showHeader={false} /></div>
      : <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-2 xl:grid-cols-2 xl:grid-rows-1">
        <OriginalSide comparison={comparison} subject={subject} side="previous" /><OriginalSide comparison={comparison} subject={subject} side="current" />
      </div>}
  </div>;
});
