import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Cpu, Info } from 'lucide-react';

import { ICON_SIZES } from '../../../shared/constants';
import { Badge, Button } from '../../../shared/ui';
import LoadingState from '../../../shared/ui/LoadingState';
import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
import { PlcModeActions } from '../../../viewers/components/shared/PlcModeViewer';
import ViewerHeader from '../../../viewers/components/shared/ViewerHeader';
import { parseL5XDocument } from '../../../viewers/components/shared/l5x-document';
import type { ACDRoutineSelection, L5XRoutineSelection, PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import { PairedReviewDiff, ReviewComparisonProblem } from './PairedReviewDiff';
import { makeReviewACDRevision } from './review-acd-capture';
import { captureReviewComparisons, reviewDiffRequests, type ReviewComparison } from './review-diff-request';
import { canChooseReviewSide, savedFileMode, type ReviewFile, type ReviewSession, type ReviewSide, type ReviewVersion, type ReviewView } from './review-state';

const modeNames: Record<string, string> = { '100644': 'Regular file', '100755': 'Executable file', '120000': 'Symbolic link', '160000': 'Submodule' };

function modeTransition(from?: string, to?: string) {
  return from && to && from !== to ? `${modeNames[from]} → ${modeNames[to]}` : undefined;
}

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
  const currentMode = savedFileMode(file.current);
  const resultMode = savedFileMode(file.conflicted ? file.incoming : merged);
  const modeChange = modeTransition(currentMode, resultMode);
  const modeOnly = modeChange && file.current.state === 'present' && merged?.state === 'present'
    && file.current.fingerprint.split(':')[1] === merged.fingerprint.split(':')[1];
  const showMerged = view.comparison === 'merged' && merged !== undefined;
  const repoPath = session.evidence?.repoPath;
  const pinnedPairs = useMemo(() => repoPath ? undefined : reviewDiffRequests(file, subject), [file, repoPath, subject]);
  const [captureAttempt, setCaptureAttempt] = useState(0);
  const [captured, setCaptured] = useState<{ file: ReviewFile; pairs: ReviewComparison[] }>();
  const capturedPairs = captured?.file === file ? captured.pairs : undefined;
  useEffect(() => {
    if (!repoPath) return;
    const controller = new AbortController();
    void captureReviewComparisons(repoPath, file, subject, controller.signal).then(pairs => {
      if (!controller.signal.aborted) setCaptured({ file, pairs });
    });
    return () => controller.abort();
  }, [captureAttempt, file, repoPath, subject]);
  const retryCapture = repoPath ? () => setCaptureAttempt(value => value + 1) : undefined;
  const [retriedComparison, setRetriedComparison] = useState<{ pinned: ReviewComparison[]; pairs: ReviewComparison[] }>();
  const pairs = capturedPairs ?? (retriedComparison && retriedComparison.pinned === pinnedPairs ? retriedComparison.pairs : pinnedPairs);
  // An unchanged controller blob says nothing about its generated preview files.
  const capture = pairs?.[0]?.request.capture;
  const showModeOnly = modeOnly && (file.format !== 'acd'
    || capture?.kind === 'acd' && capture.value.fileDiffs.every(record => record.file.path === file.path));
  const retryTextComparison = pinnedPairs && file.format === 'text'
    ? () => setRetriedComparison({ pinned: pinnedPairs, pairs: reviewDiffRequests(file, subject) }) : retryCapture;
  const [readiness, setReadiness] = useState<{ pairs: ReviewComparison[]; pending: boolean }>();
  const waitingForPretty = readiness?.pairs !== pairs || readiness?.pending !== false;
  const pairedPlc = file.conflicted && isPlc;
  const onChangeMode = useCallback((mode: PlcDisplayMode) => onView({ mode }), [onView]);
  const onSelect = useCallback((selection: string | null, selectionTitle?: string) => onView({ selection, selectionTitle }), [onView]);
  const routineSelection = isPlc && !file.conflicted ? { id: view.selection ?? undefined, onSelect } : undefined;
  const onAvailability = useCallback((pending: boolean, rawRequired: boolean, rawOpened: boolean) => {
    if (!pairs) return;
    setReadiness(previous => previous?.pairs === pairs && previous.pending === pending ? previous : { pairs, pending });
    if (rawRequired !== view.rawRequired || rawOpened && !view.rawOpened) {
      onView({ rawRequired, rawOpened: view.rawOpened || rawOpened });
    }
  }, [onView, pairs, view.rawOpened, view.rawRequired]);
  const mediaViewerHasHeader = pairs && file.format === 'binary' && !file.conflicted && !pairs[0].error;
  const fileLabel = file.previousPath && !file.conflicted ? `${file.previousPath} → ${file.path}` : file.path;
  const choiceSaved = !subject.readOnly && Boolean(session.choices[file.id]);
  const previewConflicts = showMerged && subject.readOnly
    ? session.evidence?.files.filter(item => item.conflicted).length ?? 0 : 0;
  const sharedTextError = pairs && !repoPath && file.format === 'text' && file.conflicted
    && Boolean(pairs[0].error) && pairs.every(pair => pair.error === pairs[0].error);
  const renderComparisonHeader = (pair: ReviewComparison): JSX.Element => {
    const version = file[pair.side];
    const pathDescription = version.state === 'absent' ? 'This version deletes the file.'
      : version.state === 'unavailable' ? 'This version could not be verified.'
      : pair.request.oldPath ? `${pair.request.oldPath} → ${pair.request.filePath}`
      : file.previousPath && file.conflicted ? `Modified ${pair.request.filePath}` : undefined;
    const mode = savedFileMode(version);
    const label = modeChange && mode ? modeNames[mode] : modeTransition(savedFileMode(file.base), mode);
    const description = [pathDescription, label].filter(Boolean).join(' · ');
    const headingId = `review-version-heading-${pair.side}`;
    const descriptionId = `review-version-description-${pair.side}`;
    const disabled = session.checking || session.stale || pairedPlc && waitingForPretty && !view.rawOpened
      || !canChooseReviewSide(file, pair.side, view.rawOpened, view.rawRequired);
    return <>
      <header className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-theme-base px-3 py-2 text-theme-primary">
        <h3 id={headingId} className="min-w-0 break-all text-sm font-medium">{pair.heading}</h3>
        {file.conflicted && (
          <label className="flex items-center gap-2 whitespace-nowrap rounded-md bg-viewer-header px-2.5 py-1.5 text-xs has-[:disabled]:text-theme-muted">
            <input type="checkbox" checked={session.choices[file.id] === pair.side} disabled={disabled}
              aria-describedby={description ? `${headingId} ${descriptionId}` : headingId}
              onChange={event => onChoose(pair.side, event.currentTarget.checked)}
              className="h-4 w-4 shrink-0 rounded border-theme-default" />
            Keep this version
          </label>
        )}
      </header>
      {description && <p id={descriptionId} className="shrink-0 break-words px-3 py-2 text-xs text-theme-secondary">{description}</p>}
    </>;
  };

  return <div className="flex min-h-0 flex-1 flex-col">
    {!mediaViewerHasHeader && <ViewerHeader filePath={fileLabel} icon={isPlc ? Cpu : undefined} showOpenInDefaultApp={false} extraContent={
      <>
        {merged && <div role="group" aria-label="Review comparison" className="flex shrink-0 gap-1">
          <Button size="sm" variant={!showMerged ? 'secondary' : 'ghost'} aria-pressed={!showMerged} onClick={() => onView({ comparison: 'diff' })}>Diff</Button>
          <Button size="sm" variant={showMerged ? 'secondary' : 'ghost'} aria-pressed={showMerged} onClick={() => onView({ comparison: 'merged' })}>Merged Preview</Button>
        </div>}
        {file.conflicted && <Badge variant={choiceSaved ? 'success' : 'warning'}>{choiceSaved ? 'Choice saved' : 'Conflict'}</Badge>}
      </>
    } />}
    {merged && modeChange && <p className="shrink-0 border-b border-shell-divider px-4 py-2 text-sm text-theme-primary">{modeChange}</p>}
    {previewConflicts > 0 && <p role="status" className="flex shrink-0 items-center gap-2 border-b border-shell-divider bg-viewer-header px-4 py-2 text-xs text-theme-secondary">
      <Info size={ICON_SIZES.sm} aria-hidden="true" />
      {previewConflicts === 1 ? 'Preview available for this file. 1 other file has a conflict.'
        : `Preview available for this file. ${previewConflicts} other files have conflicts.`}
    </p>}
    {isPlc && !pairedPlc && <div className="flex shrink-0 justify-end border-b border-theme-default bg-viewer-header px-4 py-1">
      <PlcModeActions mode={view.mode} onChange={onChangeMode} />
    </div>}
    <div className="min-h-0 flex-1">
      {!pairs ? <LoadingState message="Loading comparison…" />
        : showMerged ? <MergedReviewPreview file={file} version={merged} livePair={repoPath ? pairs[0] : undefined}
          mode={view.mode} onChangeMode={onChangeMode} routineSelection={routineSelection} onRetry={retryCapture} />
        : showModeOnly ? <p className="p-4 text-sm text-theme-secondary">The file contents are unchanged.</p>
        : pairedPlc ? <PairedReviewDiff key={session.evidence?.revision} pairs={pairs} mode={view.mode} selection={view.selection}
          selectionTitle={view.selectionTitle} onSelect={onSelect}
          onChangeMode={onChangeMode} onAvailability={onAvailability} renderHeader={renderComparisonHeader} onRetry={retryCapture} />
          : sharedTextError ? <div aria-label="File comparisons" className="flex h-full flex-col overflow-auto">
            {pairs.map(pair => <section key={pair.side} aria-label={pair.heading}>{renderComparisonHeader(pair)}</section>)}
            <div className="m-auto p-4 text-center">
              <h2 className="text-sm font-semibold">Cannot load the comparison</h2>
              <ReviewDiffPane pair={pairs[0]} mode={view.mode} onChangeMode={onChangeMode} onRetry={retryTextComparison} />
              {pairs.every(pair => file[pair.side].state !== 'unavailable') && <p className="text-xs text-theme-secondary">
                Both file versions are verified. You can still choose which one to keep.
              </p>}
            </div>
          </div>
          : file.conflicted ? <div aria-label="File comparisons" className="grid h-full auto-rows-[minmax(9.5rem,1fr)] gap-4 overflow-auto bg-viewer-header p-4">
            {pairs.map(pair => <section key={pair.side} aria-label={pair.heading} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md bg-theme-surface">
              {renderComparisonHeader(pair)}
              <div className="min-h-0 flex-1">
                <ReviewDiffPane pair={pair} mode={view.mode} onChangeMode={onChangeMode} onRetry={retryTextComparison} />
              </div>
            </section>)}
          </div> : <ReviewDiffPane pair={pairs[0]} mode={view.mode} onChangeMode={onChangeMode}
            routineSelection={routineSelection} onRetry={retryTextComparison} />}
    </div>
  </div>;
}

function ReviewDiffPane({ pair, mode, onChangeMode, routineSelection, onRetry }: {
  pair: ReviewComparison;
  mode: PlcDisplayMode;
  onChangeMode: (mode: PlcDisplayMode) => void;
  routineSelection?: ACDRoutineSelection | L5XRoutineSelection;
  onRetry?: () => void;
}): JSX.Element {
  if (pair.error && !pair.request.fileDiff && !pair.request.capture && !pair.request.binary) {
    return <ReviewComparisonProblem message={pair.error} onRetry={onRetry} />;
  }
  if (pair.error && pair.request.binary) {
    const change = pair.request.fileStatus === 'renamed' ? 'Renamed and modified binary file. ' : 'Modified binary file. ';
    return <p role="status" className="px-3 py-2 text-sm text-theme-secondary">
      {pair.request.newSide?.kind === 'captured-binary' && change}{pair.error}
    </p>;
  }
  return <DiffRenderer {...pair.request} displayMode={mode} onDisplayModeChange={onChangeMode}
    acdRoutineSelection={pair.request.capture?.kind === 'acd' ? routineSelection : undefined}
    l5xRoutineSelection={pair.request.capture?.kind === 'l5x' ? routineSelection : undefined} onRetryTextDiff={onRetry} />;
}

function MergedReviewPreview({ file, version, livePair, mode, onChangeMode, routineSelection, onRetry }: {
  file: ReviewFile;
  version: ReviewVersion;
  livePair?: ReviewComparison;
  mode: PlcDisplayMode;
  onChangeMode: (mode: PlcDisplayMode) => void;
  routineSelection?: ACDRoutineSelection | L5XRoutineSelection;
  onRetry?: () => void;
}): JSX.Element {
  const liveCapture = livePair?.request.capture;
  const acd = useMemo(() => liveCapture?.kind === 'acd' ? liveCapture.value.newRevision
    : !livePair && file.format === 'acd' && version.state === 'present' ? makeReviewACDRevision(file.path, version) : undefined,
  [file, liveCapture, livePair, version]);
  const text = livePair ? livePair.resultContent : version.state === 'present' ? version.content : undefined;
  const document = useMemo(() => file.format === 'l5x' && text !== undefined ? parseL5XDocument(text) : null, [file.format, text]);
  let content;
  if (version.state !== 'present') {
    content = <p role="status" className="p-4 text-sm text-theme-secondary">{version.state === 'absent' ? 'The merged result removes this file.' : version.error}</p>;
  } else if (acd) {
    content = <CapturedACDPreview filePath={file.path} revision={acd} mode={mode} onDisplayModeChange={onChangeMode} routineSelection={routineSelection} />;
  } else if (document && mode === 'pretty') {
    content = <L5XDocumentViewer filePath={file.path} documentResult={document} openFirstRoutine
      routineSelection={routineSelection} onShowRaw={() => onChangeMode('raw')} />;
  } else if (text !== undefined) {
    content = <CodeMirrorTextViewer content={text} />;
  } else if (livePair?.error && file.format !== 'binary') {
    content = <ReviewComparisonProblem message={livePair.error} onRetry={onRetry} />;
  } else {
    content = <p className="p-4 text-sm text-theme-secondary">The merged file content is unavailable.</p>;
  }
  return <section aria-label="Merged Preview" className="h-full min-h-0 overflow-hidden">
    <Suspense fallback={<LoadingState message="Loading merged preview…" />}>{content}</Suspense>
  </section>;
}
