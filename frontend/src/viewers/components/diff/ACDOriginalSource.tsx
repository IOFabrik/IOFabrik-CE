import { lazy, memo, Suspense, useEffect, useMemo } from 'react';
import { CapturedRawFiles, OriginalDownload, capturedRawStatusLabel } from '../shared/CapturedRawFiles';
import TextDiffViewer from './TextDiffViewer';
import LoadingState from '../../../shared/ui/LoadingState';
import { capturedOriginal, type CapturedACDComparison, type CapturedACDSubject, type CapturedACDContextSource } from './acd-comparison';

const CodeMirrorTextViewer = lazy(() => import('../text/CodeMirrorTextViewer'));

const physicalPath = (subject: CapturedACDSubject) => subject.record.file.status === 'deleted' || subject.record.file.status === 'removed'
  ? subject.record.oldRevision.path : subject.record.newRevision.path;

const CapturedFileDiff = memo(function CapturedFileDiff({ comparison, subject, repoPath, onRawOpened, onRetry }: {
  comparison: CapturedACDComparison; subject: CapturedACDSubject; repoPath: string; onRawOpened?: () => void; onRetry?: () => void;
}) {
  const previous = useMemo(() => capturedOriginal(comparison, subject, 'previous'), [comparison, subject]);
  const current = useMemo(() => capturedOriginal(comparison, subject, 'current'), [comparison, subject]);
  useEffect(() => {
    if (!subject.record.fileDiff.hasError && (previous !== undefined || subject.record.oldRevision.state === 'absent')
      && (current !== undefined || subject.record.newRevision.state === 'absent')) onRawOpened?.();
  }, [current, onRawOpened, previous, subject]);
  return <section aria-label="Captured file comparison" className="flex h-full min-h-0 flex-col overflow-hidden">
    <div className="shrink-0 space-y-2 border-b border-theme-default p-3 text-xs text-theme-primary">
      <p className="font-semibold">{capturedRawStatusLabel(subject.record.file.status)}</p>
      {(['previous', 'current'] as const).map(side => {
        const revision = side === 'previous' ? subject.record.oldRevision : subject.record.newRevision;
        const bytes = side === 'previous' ? previous : current;
        const label = side === 'previous' ? 'Previous' : 'Current';
        return <div key={side} role="group" aria-label={label + ' original'} className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 break-all">{label}: {revision.path}</p>
          <span>{revision.state === 'absent' ? 'Absent in this version' : bytes === undefined ? 'Original unavailable' : bytes.byteLength === 0 ? 'Captured empty file' : 'Captured original'}</span>
          <OriginalDownload path={revision.path} bytes={bytes} label={'Download ' + side + ' original'} />
        </div>;
      })}
    </div>
    <div className="min-h-0 flex-1">
      <TextDiffViewer repoPath={repoPath} filePath={subject.record.file.path} oldPath={subject.record.file.oldPath}
        fileStatus={subject.record.file.status} fileDiff={subject.record.fileDiff} onRetry={onRetry} showHeader={false} />
    </div>
  </section>;
});

/** A context target uses its captured original without inventing a Git change. */
const CapturedContextOriginal = memo(function CapturedContextOriginal({ comparison, source }: {
  comparison: CapturedACDComparison; source: CapturedACDContextSource;
}) {
  const bytes = useMemo(() => comparison[source.side].original(source.path), [comparison, source]);
  const text = useMemo(() => {
    if (bytes === undefined) return;
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { return; }
  }, [bytes]);
  const label = source.side === 'previous' ? 'Previous' : 'Current';
  return <section aria-label="Captured context original" className="flex h-full min-h-0 flex-col overflow-hidden">
    <div className="shrink-0 space-y-2 border-b border-theme-default p-3 text-xs text-theme-primary">
      <p>This captured context file has no direct comparison in this review.</p>
      <div role="group" aria-label={`${label} original`} className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 break-all">{label}: {source.path}</p>
        <span>{bytes === undefined ? 'Original unavailable' : bytes.byteLength === 0 ? 'Captured empty file' : 'Captured original'}</span>
        <OriginalDownload path={source.path} bytes={bytes} label={`Download ${source.side} original`} />
      </div>
    </div>
    <div className="min-h-0 flex-1">{text === undefined
      ? <p className="p-4 text-sm text-theme-secondary">{bytes === undefined
        ? 'This file is unavailable in the captured version. Refresh to try again.'
        : 'This file cannot be displayed as text. Download its captured original.'}</p>
      : <Suspense fallback={<LoadingState message="Loading original source…" />}><CodeMirrorTextViewer content={text} /></Suspense>}
    </div>
  </section>;
});

export const ACDOriginalSource = memo(function ACDOriginalSource({ comparison, selectedId, contextSource, onSelect, repoPath, onRawOpened, onRetry }: {
  comparison: CapturedACDComparison; selectedId?: string; contextSource?: CapturedACDContextSource; onSelect: (id: string) => void;
  repoPath: string; onRawOpened?: () => void; onRetry?: () => void;
}) {
  const contextSubjects = contextSource ? comparison.rawSubjects.filter(subject => {
    const revision = contextSource.side === 'previous' ? subject.record.oldRevision : subject.record.newRevision;
    return revision.state === 'present' && revision.path === contextSource.path;
  }) : [];
  const contextSubject = contextSubjects.length === 1 ? contextSubjects[0] : undefined;
  const source = contextSubject ? undefined : contextSource;
  const contextId = source && JSON.stringify(['context', source.side, source.path]);
  const files = useMemo(() => [...comparison.rawSubjects.map(subject => ({ id: subject.id, path: physicalPath(subject), status: subject.record.file.status })),
    ...source && contextId ? [{ id: contextId, path: source.path }] : []], [comparison, source, contextId]);
  const selected = contextSubject || comparison.rawSubjects.find(subject => subject.id === selectedId) || comparison.rawSubjects[0];
  const unavailable = comparison.previous.metadata.state === 'unavailable' || comparison.current.metadata.state === 'unavailable'
    || comparison.previous.metadata.status !== 'verified' && comparison.previous.metadata.state !== 'absent'
    || comparison.current.metadata.status !== 'verified' && comparison.current.metadata.state !== 'absent';
  if (!selected && !source) return <div role="status" className="flex h-full items-center justify-center p-6 text-center text-sm text-theme-secondary">
    {unavailable ? 'Captured preview files are unavailable. Refresh after the project files are available.' : 'No changed preview files were captured for this project.'}
  </div>;
  return <CapturedRawFiles files={files} selectedId={contextId ?? selected?.id} onSelect={id => { if (id !== contextId) onSelect(id); }}>
    {source ? <CapturedContextOriginal comparison={comparison} source={source} />
      : selected && <CapturedFileDiff key={`${comparison.identity}:${selected.id}`} comparison={comparison} subject={selected} repoPath={repoPath}
        onRawOpened={onRawOpened} onRetry={onRetry} />}
  </CapturedRawFiles>;
});
