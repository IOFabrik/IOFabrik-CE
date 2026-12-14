import { lazy, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

import { ICON_SIZES } from '../../../shared/constants';
import { Button } from '../../../shared/ui';
import DiffViewer from '../../explorer/components/DiffViewer';
import PlcModeViewer from '../../../viewers/components/shared/PlcModeViewer';
import ViewerHeader from '../../../viewers/components/shared/ViewerHeader';
import { canChooseReviewSide, type ReviewFile, type ReviewSession, type ReviewSide, type ReviewVersion, type ReviewView } from './review-state';

const ReviewPlcComparison = lazy(() => import('../../../viewers/components/diff/ReviewPlcComparison').then(module => ({ default: module.ReviewPlcComparison })));
const sides = ['current', 'incoming'] as const;

interface ReviewPair {
  id: ReviewSide | 'merged';
  label: string;
  before: ReviewVersion;
  after: ReviewVersion;
  prettyError?: string;
  rawError?: string;
}

interface ReviewFileViewerProps {
  file: ReviewFile;
  session: ReviewSession;
  onView: (view: Partial<ReviewView>) => void;
  onChoose: (side: ReviewSide) => void;
}

export function ReviewFileViewer({ file, session, onView, onChoose }: ReviewFileViewerProps): JSX.Element {
  const { subject, view } = session;
  const fileLabel = file.previousPath ? `${file.previousPath} → ${file.path}` : file.path;
  const format = file.format === 'acd' || file.format === 'l5x' ? file.format : undefined;
  const merged = file.conflicted ? undefined : file.merged;
  const showMerged = view.comparison === 'merged' && merged !== undefined;
  const branchLabels = { current: subject.currentBranch, incoming: subject.incomingBranch };
  const pairs = useMemo<ReviewPair[]>(() => showMerged ? [{
    id: 'merged', label: 'Merged Preview', before: { state: 'absent', fingerprint: '' }, after: merged,
  }] : (file.conflicted ? sides : ['incoming'] as const).map(side => ({
    id: side,
    label: file.conflicted
      ? side === 'current' ? `Base to Current · ${subject.currentBranch}` : `Base to Incoming · ${subject.incomingBranch}`
      : `Base to ${subject.incomingBranch}`,
    before: file.base,
    after: file[side],
    ...file.comparisons?.[side],
  })), [file, merged, showMerged, subject.currentBranch, subject.incomingBranch]);

  const selectMode = useCallback((mode: ReviewView['mode']): void => onView({ mode }), [onView]);
  const showRaw = useCallback(() => selectMode('raw'), [selectMode]);
  const selectRoutine = useCallback((selection: string) => onView({ selection }), [onView]);
  const renderError = useCallback((error: string, allowRaw: boolean): JSX.Element => (
    <ComparisonError error={error} onShowRaw={allowRaw ? showRaw : undefined} />
  ), [showRaw]);
  const plcPairs = useMemo(() => pairs.map(pair => {
    const error = comparisonError(file, pair, 'pretty');
    return { ...pair, before: showMerged ? file.base : pair.before, showResult: showMerged, fallback: error ? renderError(error, !comparisonError(file, pair, 'raw')) : undefined };
  }), [file, pairs, renderError, showMerged]);
  const [preparedPairs, setPreparedPairs] = useState<typeof plcPairs>();
  const onPrepared = useCallback((unavailableIds: readonly string[]) => {
    setPreparedPairs(plcPairs);
    if (file.conflicted) onView({ rawRequired: pairs.some(pair => unavailableIds.includes(pair.id) && !comparisonError(file, pair, 'raw')) });
  }, [file, onView, pairs, plcPairs]);
  const rawAvailable = pairs.some(pair => !comparisonError(file, pair, 'raw'));
  const waitingForPretty = Boolean(format && preparedPairs !== plcPairs && rawAvailable && !view.rawOpened);
  const modeButtons = (
    <div role="group" aria-label="File display mode" className="flex shrink-0 gap-1">
      {(['pretty', 'raw'] as const).map(mode => (
        <Button key={mode} size="sm" variant={view.mode === mode ? 'secondary' : 'ghost'} aria-pressed={view.mode === mode} onClick={() => selectMode(mode)}>
          {mode === 'pretty' ? 'Pretty' : 'Raw'}
        </Button>
      ))}
    </div>
  );
  const actions = merged === undefined ? null : (
    <div role="group" aria-label="Review comparison" className="flex shrink-0 gap-1">
      <Button size="sm" variant={!showMerged ? 'secondary' : 'ghost'} aria-pressed={!showMerged} onClick={() => onView({ comparison: 'diff' })}>Diff</Button>
      <Button size="sm" variant={showMerged ? 'secondary' : 'ghost'} aria-pressed={showMerged} onClick={() => onView({ comparison: 'merged' })}>Merged Preview</Button>
    </div>
  );

  const raw = (
    <PlainComparisons file={file} pairs={pairs} mode="raw" renderError={renderError} onReady={() => {
      if (file.conflicted && !view.rawOpened) onView({ rawOpened: true });
    }} />
  );
  const pretty = format ? (
    <ReviewPlcComparison
      format={format}
      comparisons={plcPairs}
      selectedRoutine={view.selection ?? null}
      onSelectRoutine={selectRoutine}
      onShowRaw={rawAvailable ? showRaw : undefined}
      onPrepared={onPrepared}
    />
  ) : <PlainComparisons file={file} pairs={pairs} mode="pretty" renderError={renderError} />;

  return (
    <div className="flex min-h-0 flex-1 flex-col" key={file.id}>
      <div className="min-h-0 flex-1">
        {format ? (
          <PlcModeViewer filePath={fileLabel} displayMode={view.mode} onDisplayModeChange={selectMode} showOpenInDefaultApp={false} actions={actions} pretty={pretty} raw={raw} />
        ) : (
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            <ViewerHeader filePath={fileLabel} showOpenInDefaultApp={false} extraContent={<>{actions}{file.format !== 'binary' && modeButtons}</>} />
            {view.mode === 'raw' ? raw : pretty}
          </div>
        )}
      </div>
      {file.conflicted && file.format !== 'binary' && !subject.readOnly && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-theme-default px-4 py-2">
          <p aria-live="polite" className="text-xs text-theme-muted">
            {session.choices[file.id] ? `Using ${session.choices[file.id] === 'current' ? 'Current' : 'Incoming'} for this file.` : 'Choose one version for the whole file.'}
          </p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Whole-file choices">
            {sides.map(side => {
              const label = side === 'current' ? 'Current' : 'Incoming';
              const verified = file[side].state !== 'unavailable';
              return (
                <Button key={side} size="sm" variant={session.choices[file.id] === side ? 'default' : 'outline'}
                  aria-pressed={session.choices[file.id] === side}
                  disabled={session.checking || session.stale || waitingForPretty || !canChooseReviewSide(file, side, view.rawOpened, view.rawRequired)}
                  title={verified ? branchLabels[side] : `${label} file version could not be verified`}
                  onClick={() => onChoose(side)}>
                  {file[side].state === 'absent' ? `Use ${label} deletion` : `Keep ${label} File`}
                </Button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function comparisonError(file: ReviewFile, pair: ReviewPair, mode: ReviewView['mode']): string | undefined {
  if (pair.before.state === 'unavailable') return pair.before.error;
  if (pair.after.state === 'unavailable') return pair.after.error;
  if (file.format === 'binary') return 'A content comparison is unavailable for this binary file.';
  return mode === 'pretty' ? pair.prettyError : pair.rawError;
}

function PlainComparisons({ file, pairs, mode, renderError, onReady }: {
  file: ReviewFile;
  pairs: ReviewPair[];
  mode: ReviewView['mode'];
  renderError: (error: string, allowRaw: boolean) => ReactNode;
  onReady?: () => void;
}): JSX.Element {
  // The fixture's source is already captured. A commit of these panels means
  // every available Raw comparison or its individual error has been shown.
  useEffect(() => onReady?.(), [onReady]);
  return (
    <div className="@container min-h-0 flex-1 overflow-auto">
      <div className={`grid min-h-full ${pairs.length > 1 ? 'divide-y divide-theme-default @min-[1000px]:grid-cols-2 @min-[1000px]:divide-x @min-[1000px]:divide-y-0' : ''}`}>
        {pairs.map(pair => {
          const error = comparisonError(file, pair, mode);
          const before = pair.before.state === 'present' ? pair.before.content ?? '' : '';
          const after = pair.after.state === 'present' ? pair.after.content ?? '' : '';
          return (
            <section key={pair.id} aria-label={pair.label} className="flex min-h-48 min-w-0 flex-col">
              <h3 className="border-b border-theme-default bg-viewer-header px-4 py-2 text-sm font-medium">{pair.label}</h3>
              {error ? renderError(error, mode === 'pretty' && !comparisonError(file, pair, 'raw')) : pair.id === 'merged' ? (
                <pre className="overflow-auto p-4 text-xs">{after}</pre>
              ) : (
                <DiffViewer showHeader={false} fileDiff={{
                  path: file.path, oldPath: file.previousPath,
                  status: pair.before.state === 'absent' ? 'added' : pair.after.state === 'absent' ? 'deleted' : file.previousPath ? 'renamed' : 'modified',
                  rawDiff: fixturePatch(before, after),
                }} />
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ComparisonError({ error, onShowRaw }: { error: string; onShowRaw?: () => void }): JSX.Element {
  const [retry, setRetry] = useState<'idle' | 'pending' | 'failed'>('idle');
  useEffect(() => {
    if (retry !== 'pending') return;
    const timer = window.setTimeout(() => setRetry('failed'), 300);
    return () => window.clearTimeout(timer);
  }, [retry]);

  return (
    <div className="p-4 text-sm">
      <p role="status" className="flex items-start gap-2 text-theme-muted">
        <AlertCircle size={ICON_SIZES.sm} className="mt-0.5 shrink-0 text-theme-error" />
        {retry === 'pending' ? 'Checking this comparison…' : error}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" loading={retry === 'pending'} onClick={() => setRetry('pending')}>
          <RefreshCw size={ICON_SIZES.xs} /> Retry comparison
        </Button>
        {onShowRaw && <Button size="sm" variant="secondary" onClick={onShowRaw}>View Raw Diff</Button>}
      </div>
      {retry === 'failed' && <p role="status" className="mt-2 text-xs text-theme-muted">The comparison is still unavailable.</p>}
    </div>
  );
}

function fixturePatch(before: string, after: string): string {
  if (before === after) return '';
  const oldLines = before ? before.replace(/\n$/, '').split('\n') : [];
  const newLines = after ? after.replace(/\n$/, '').split('\n') : [];
  let first = 0;
  while (first < oldLines.length && first < newLines.length && oldLines[first] === newLines[first]) first += 1;
  let last = 0;
  while (last < oldLines.length - first && last < newLines.length - first
    && oldLines[oldLines.length - 1 - last] === newLines[newLines.length - 1 - last]) last += 1;
  const oldCount = oldLines.length - first - last;
  const newCount = newLines.length - first - last;
  const context = Math.min(first, 3);
  const tail = Math.min(last, 3);
  const start = first - context;
  return [
    'diff --git a/captured b/captured', '--- a/captured', '+++ b/captured',
    `@@ -${oldCount + context + tail ? start + 1 : start},${oldCount + context + tail} +${newCount + context + tail ? start + 1 : start},${newCount + context + tail} @@`,
    ...oldLines.slice(start, first).map(line => ` ${line}`),
    ...oldLines.slice(first, first + oldCount).map(line => `-${line}`),
    ...newLines.slice(first, first + newCount).map(line => `+${line}`),
    ...oldLines.slice(first + oldCount, first + oldCount + tail).map(line => ` ${line}`),
    '',
  ].join('\n');
}
