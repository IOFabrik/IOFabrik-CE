import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { Cpu } from 'lucide-react';

import { Button } from '../../../shared/ui';
import LoadingState from '../../../shared/ui/LoadingState';
import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
import { PlcModeActions } from '../../../viewers/components/shared/PlcModeViewer';
import { PlcProblemState } from '../../../viewers/components/shared/PlcProblemState';
import ViewerHeader from '../../../viewers/components/shared/ViewerHeader';
import { parseL5XDocument } from '../../../viewers/components/shared/l5x-document';
import type { PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import { PairedReviewDiff } from './PairedReviewDiff';
import { makeReviewACDRevision } from './review-acd-capture';
import { reviewDiffRequests, type ReviewComparison } from './review-diff-request';
import { canChooseReviewSide, type ReviewFile, type ReviewSession, type ReviewSide, type ReviewVersion, type ReviewView } from './review-state';

const CapturedACDPreview = lazy(() => import('../../../viewers/components/file/ACDPreviewViewer').then(module => ({ default: module.CapturedACDPreview })));
const L5XDocumentViewer = lazy(() => import('../../../viewers/components/file/L5XViewer').then(module => ({ default: module.L5XDocumentViewer })));
const CodeMirrorTextViewer = lazy(() => import('../../../viewers/components/text/CodeMirrorTextViewer'));
const sides = ['current', 'incoming'] as const;

export function ReviewFileViewer({ file, session, onView, onChoose }: {
  file: ReviewFile;
  session: ReviewSession;
  onView: (view: Partial<ReviewView>) => void;
  onChoose: (side: ReviewSide) => void;
}): JSX.Element {
  const { subject, view } = session;
  const isPlc = file.format === 'acd' || file.format === 'l5x';
  const merged = file.conflicted ? undefined : file.merged;
  const showMerged = view.comparison === 'merged' && merged !== undefined;
  const pairs = useMemo(() => reviewDiffRequests(file, subject), [file, subject]);
  const [readiness, setReadiness] = useState<{ pairs: ReviewComparison[]; pending: boolean }>();
  const waitingForPretty = readiness?.pairs !== pairs || readiness.pending;
  const pairedPlc = file.conflicted && isPlc;
  const onChangeMode = useCallback((mode: PlcDisplayMode) => onView({ mode }), [onView]);
  const onSelect = useCallback((selection: string | null) => onView({ selection }), [onView]);
  const onAvailability = useCallback((pending: boolean, rawRequired: boolean, rawOpened: boolean) => {
    setReadiness(previous => previous?.pairs === pairs && previous.pending === pending ? previous : { pairs, pending });
    if (rawRequired !== view.rawRequired || rawOpened && !view.rawOpened) {
      onView({ rawRequired, rawOpened: view.rawOpened || rawOpened });
    }
  }, [onView, pairs, view.rawOpened, view.rawRequired]);
  const mediaViewerHasHeader = file.format === 'binary' && !file.conflicted && !pairs[0].error;
  const fileLabel = file.previousPath ? `${file.previousPath} → ${file.path}` : file.path;

  return <div className="flex min-h-0 flex-1 flex-col">
    {!mediaViewerHasHeader && <ViewerHeader filePath={fileLabel} icon={isPlc ? Cpu : undefined} showOpenInDefaultApp={false} extraContent={
      <>
        {merged && <div role="group" aria-label="Review comparison" className="flex shrink-0 gap-1">
          <Button size="sm" variant={!showMerged ? 'secondary' : 'ghost'} aria-pressed={!showMerged} onClick={() => onView({ comparison: 'diff' })}>Diff</Button>
          <Button size="sm" variant={showMerged ? 'secondary' : 'ghost'} aria-pressed={showMerged} onClick={() => onView({ comparison: 'merged' })}>Merged Preview</Button>
        </div>}
        {isPlc && <PlcModeActions mode={view.mode} onChange={onChangeMode} />}
      </>
    } />}
    <div className="min-h-0 flex-1">
      {showMerged ? <MergedReviewPreview file={file} version={merged} mode={view.mode} onChangeMode={onChangeMode} />
        : pairedPlc ? <PairedReviewDiff key={session.evidence?.revision} pairs={pairs} mode={view.mode} selection={view.selection} onSelect={onSelect}
          onChangeMode={onChangeMode} onAvailability={onAvailability} />
          : file.conflicted ? <div aria-label="File comparisons" className="h-full divide-y divide-theme-default overflow-auto">
            {pairs.map(pair => <section key={pair.side} aria-label={`${pair.heading} · ${pair.branch}`} className="flex h-1/2 min-h-48 flex-col">
              <h3 className="shrink-0 border-b border-theme-default px-4 py-2 text-sm font-medium">{pair.heading} · {pair.branch}</h3>
              <div className="min-h-0 flex-1"><ReviewDiffPane pair={pair} mode={view.mode} onChangeMode={onChangeMode} /></div>
            </section>)}
          </div> : <ReviewDiffPane pair={pairs[0]} mode={view.mode} onChangeMode={onChangeMode} />}
    </div>
    {file.conflicted && file.format !== 'binary' && !subject.readOnly && (
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-theme-default px-4 py-2">
        <p aria-live="polite" className="text-xs text-theme-muted">
          {session.choices[file.id] ? `Using ${session.choices[file.id] === 'current' ? 'Current' : 'Incoming'} for this file.` : 'Choose one version for the whole file.'}
        </p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Whole-file choices">
          {sides.map(side => {
            const label = side === 'current' ? 'Current' : 'Incoming';
            const branch = side === 'current' ? subject.currentBranch : subject.incomingBranch;
            return <Button key={side} size="sm" variant={session.choices[file.id] === side ? 'default' : 'outline'}
              aria-pressed={session.choices[file.id] === side}
              disabled={session.checking || session.stale || pairedPlc && waitingForPretty && !view.rawOpened
                || !canChooseReviewSide(file, side, view.rawOpened, view.rawRequired)}
              title={file[side].state === 'unavailable' ? `${label} file version could not be verified` : branch}
              onClick={() => onChoose(side)}>
              {file[side].state === 'absent' ? `Use ${label} deletion` : `Keep ${label} File`}
            </Button>;
          })}
        </div>
      </div>
    )}
  </div>;
}

function ReviewDiffPane({ pair, mode, onChangeMode }: {
  pair: ReviewComparison;
  mode: PlcDisplayMode;
  onChangeMode: (mode: PlcDisplayMode) => void;
}): JSX.Element {
  if (pair.error && pair.request.binary) return <PlcProblemState><p>{pair.error}</p></PlcProblemState>;
  return <DiffRenderer {...pair.request} displayMode={mode} onDisplayModeChange={onChangeMode} />;
}

function MergedReviewPreview({ file, version, mode, onChangeMode }: {
  file: ReviewFile;
  version: ReviewVersion;
  mode: PlcDisplayMode;
  onChangeMode: (mode: PlcDisplayMode) => void;
}): JSX.Element {
  const acd = useMemo(() => file.format === 'acd' && version.state === 'present' ? makeReviewACDRevision(file.path, version) : undefined, [file, version]);
  const document = useMemo(() => file.format === 'l5x' && version.state === 'present' && version.content !== undefined
    ? parseL5XDocument(version.content) : null, [file, version]);
  let content;
  if (version.state !== 'present') {
    content = <p role="status" className="p-4 text-sm text-theme-secondary">{version.state === 'absent' ? 'The merged result removes this file.' : version.error}</p>;
  } else if (acd) {
    content = <CapturedACDPreview filePath={file.path} revision={acd} mode={mode} onDisplayModeChange={onChangeMode} />;
  } else if (document && mode === 'pretty') {
    content = <L5XDocumentViewer filePath={file.path} documentResult={document} openFirstRoutine onShowRaw={() => onChangeMode('raw')} />;
  } else if (version.content !== undefined) {
    content = <CodeMirrorTextViewer content={version.content} />;
  } else {
    content = <p className="p-4 text-sm text-theme-secondary">The merged file content is unavailable.</p>;
  }
  return <section aria-label="Merged Preview" className="h-full min-h-0 overflow-hidden">
    <Suspense fallback={<LoadingState message="Loading merged preview…" />}>{content}</Suspense>
  </section>;
}
