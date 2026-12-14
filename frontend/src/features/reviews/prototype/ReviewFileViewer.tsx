import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { Cpu } from 'lucide-react';

import { Badge, Button } from '../../../shared/ui';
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
export function ReviewFileViewer({ file, session, onView, onChoose }: {
  file: ReviewFile;
  session: ReviewSession;
  onView: (view: Partial<ReviewView>) => void;
  onChoose: (side: ReviewSide, checked: boolean) => void;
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
  const renderComparisonHeader = (pair: ReviewComparison): JSX.Element => {
    const version = file[pair.side];
    const description = version.state === 'absent' ? 'This version deletes the file.'
      : version.state === 'unavailable' ? 'This version could not be verified.' : undefined;
    const headingId = `review-version-heading-${pair.side}`;
    const descriptionId = `review-version-description-${pair.side}`;
    const disabled = session.checking || session.stale || pairedPlc && waitingForPretty && !view.rawOpened
      || !canChooseReviewSide(file, pair.side, view.rawOpened, view.rawRequired);
    return <header className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-theme-base px-3 py-2 text-theme-primary">
      <h3 id={headingId} className="min-w-0 break-all text-sm font-medium">{pair.heading}</h3>
      {file.conflicted && file.format !== 'binary' &&
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <label className="flex items-center gap-2 whitespace-nowrap rounded-md bg-viewer-header px-2.5 py-1.5 has-[:disabled]:text-theme-muted">
            <input type="checkbox" checked={session.choices[file.id] === pair.side} disabled={disabled}
              aria-describedby={description ? `${headingId} ${descriptionId}` : headingId}
              onChange={event => onChoose(pair.side, event.currentTarget.checked)}
              className="h-4 w-4 shrink-0 rounded border-theme-default" />
            Keep this version
          </label>
          {description && <span id={descriptionId} className="text-theme-muted">{description}</span>}
        </div>}
    </header>;
  };

  return <div className="flex min-h-0 flex-1 flex-col">
    {!mediaViewerHasHeader && <ViewerHeader filePath={fileLabel} icon={isPlc ? Cpu : undefined} showOpenInDefaultApp={false} extraContent={
      <>
        {merged && <div role="group" aria-label="Review comparison" className="flex shrink-0 gap-1">
          <Button size="sm" variant={!showMerged ? 'secondary' : 'ghost'} aria-pressed={!showMerged} onClick={() => onView({ comparison: 'diff' })}>Diff</Button>
          <Button size="sm" variant={showMerged ? 'secondary' : 'ghost'} aria-pressed={showMerged} onClick={() => onView({ comparison: 'merged' })}>Merged Preview</Button>
        </div>}
        {file.conflicted && <Badge variant="warning">Conflict</Badge>}
      </>
    } />}
    {isPlc && !pairedPlc && <div className="flex shrink-0 justify-end border-b border-theme-default bg-viewer-header px-4 py-1">
      <PlcModeActions mode={view.mode} onChange={onChangeMode} />
    </div>}
    <div className="min-h-0 flex-1">
      {showMerged ? <MergedReviewPreview file={file} version={merged} mode={view.mode} onChangeMode={onChangeMode} />
        : pairedPlc ? <PairedReviewDiff key={session.evidence?.revision} pairs={pairs} mode={view.mode} selection={view.selection} onSelect={onSelect}
          onChangeMode={onChangeMode} onAvailability={onAvailability} renderHeader={renderComparisonHeader} />
          : file.conflicted ? <div aria-label="File comparisons" className="grid h-full auto-rows-[minmax(9.5rem,1fr)] gap-4 overflow-auto bg-viewer-header p-4">
            {pairs.map(pair => <section key={pair.side} aria-label={pair.heading} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md bg-theme-surface">
              {renderComparisonHeader(pair)}
              <div className="min-h-0 flex-1"><ReviewDiffPane pair={pair} mode={view.mode} onChangeMode={onChangeMode} /></div>
            </section>)}
          </div> : <ReviewDiffPane pair={pairs[0]} mode={view.mode} onChangeMode={onChangeMode} />}
    </div>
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
