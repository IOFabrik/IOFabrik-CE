import { memo, useMemo } from 'react';
import { CapturedRawFiles, OriginalDownload, capturedRawStatusLabel } from '../shared/CapturedRawFiles';
import TextDiffViewer from './TextDiffViewer';
import { capturedOriginal, type CapturedACDComparison, type CapturedACDSubject } from './acd-comparison';

const physicalPath = (subject: CapturedACDSubject) => subject.record.file.status === 'deleted' || subject.record.file.status === 'removed'
  ? subject.record.oldRevision.path : subject.record.newRevision.path;

const CapturedFileDiff = memo(function CapturedFileDiff({ comparison, subject, repoPath }: {
  comparison: CapturedACDComparison; subject: CapturedACDSubject; repoPath: string;
}) {
  const previous = useMemo(() => capturedOriginal(comparison, subject, 'previous'), [comparison, subject]);
  const current = useMemo(() => capturedOriginal(comparison, subject, 'current'), [comparison, subject]);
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
        fileStatus={subject.record.file.status} fileDiff={subject.record.fileDiff} showHeader={false} />
    </div>
  </section>;
});

export const ACDOriginalSource = memo(function ACDOriginalSource({ comparison, selectedId, onSelect, repoPath }: {
  comparison: CapturedACDComparison; selectedId?: string; onSelect: (id: string) => void; repoPath: string;
}) {
  const files = useMemo(() => comparison.rawSubjects.map(subject => ({ id: subject.id, path: physicalPath(subject), status: subject.record.file.status })), [comparison]);
  const selected = comparison.rawSubjects.find(subject => subject.id === selectedId) ?? comparison.rawSubjects[0];
  const unavailable = comparison.previous.metadata.state === 'unavailable' || comparison.current.metadata.state === 'unavailable'
    || comparison.previous.metadata.status !== 'verified' && comparison.previous.metadata.state !== 'absent'
    || comparison.current.metadata.status !== 'verified' && comparison.current.metadata.state !== 'absent';
  if (!selected) return <div role="status" className="flex h-full items-center justify-center p-6 text-center text-sm text-theme-secondary">
    {unavailable ? 'Captured preview files are unavailable. Refresh after the project files are available.' : 'No changed preview files were captured for this project.'}
  </div>;
  return <CapturedRawFiles files={files} selectedId={selected.id} onSelect={onSelect}>
    <CapturedFileDiff key={`${comparison.identity}:${selected.id}`} comparison={comparison} subject={selected} repoPath={repoPath} />
  </CapturedRawFiles>;
});
