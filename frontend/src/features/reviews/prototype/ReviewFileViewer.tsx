import { lazy, useCallback, useEffect, useMemo, useState } from 'react';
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
  const plcPairs = useMemo(() => pairs.map(pair => ({
    ...pair,
    before: showMerged ? file.base : pair.before,
    showResult: showMerged,
    failureMessage: comparisonError(file, pair, 'pretty'),
    allowRaw: !comparisonError(file, pair, 'raw'),
  })), [file, pairs, showMerged]);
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
    <PlainComparisons file={file} pairs={pairs} mode="raw" onReady={() => {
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
  ) : <PlainComparisons file={file} pairs={pairs} mode="pretty" onShowRaw={showRaw} />;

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

function PlainComparisons({ file, pairs, mode, onShowRaw, onReady }: {
  file: ReviewFile;
  pairs: ReviewPair[];
  mode: ReviewView['mode'];
  onShowRaw?: () => void;
  onReady?: () => void;
}): JSX.Element {
  // The fixture's source is already captured. A commit of these panels means
  // every available Raw comparison or its individual error has been shown.
  useEffect(() => onReady?.(), [onReady]);
  return (
    <div className="@container h-full min-h-0 flex-1 overflow-auto">
      <div className={`grid min-h-full ${pairs.length > 1 ? 'divide-y divide-theme-default @min-[1000px]:grid-cols-2 @min-[1000px]:divide-x @min-[1000px]:divide-y-0' : ''}`}>
        {pairs.map(pair => <PlainComparison key={`${pair.id}:${mode}`} file={file} pair={pair} mode={mode} onShowRaw={onShowRaw} />)}
      </div>
    </div>
  );
}

function readPlainComparison(file: ReviewFile, pair: ReviewPair, mode: ReviewView['mode']) {
  const error = comparisonError(file, pair, mode);
  if (error) return { error };
  const before = pair.before.state === 'present' ? pair.before.content : '';
  const after = pair.after.state === 'present' ? pair.after.content : '';
  if (before === undefined || after === undefined) return { error: 'The captured comparison could not be read.' };
  const status = pair.before.state === 'absent' ? 'added' : pair.after.state === 'absent' ? 'deleted' : file.previousPath ? 'renamed' : 'modified';
  return { after, diff: { path: file.path, oldPath: file.previousPath, status, rawDiff: fixturePatch(before, after) } } as const;
}

function PlainComparison({ file, pair, mode, onShowRaw }: {
  file: ReviewFile;
  pair: ReviewPair;
  mode: ReviewView['mode'];
  onShowRaw?: () => void;
}): JSX.Element {
  const [retry, setRetry] = useState<{ pair: ReviewPair; result: ReturnType<typeof readPlainComparison> }>();
  const captured = useMemo(() => readPlainComparison(file, pair, mode), [file, pair, mode]);
  const result = retry?.pair === pair ? retry.result : captured;
  return (
    <section aria-label={pair.label} className="flex min-h-48 min-w-0 flex-col">
      <h3 className="border-b border-theme-default bg-viewer-header px-4 py-2 text-sm font-medium">{pair.label}</h3>
      {result.error ? (
        <div className="p-4 text-sm">
          <p role="status" className="flex items-start gap-2 text-theme-muted">
            <AlertCircle size={ICON_SIZES.sm} className="mt-0.5 shrink-0 text-theme-error" /> {result.error}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setRetry({ pair, result: readPlainComparison(file, pair, mode) })}>
              <RefreshCw size={ICON_SIZES.xs} /> Retry comparison
            </Button>
            {onShowRaw && !comparisonError(file, pair, 'raw') && <Button size="sm" variant="secondary" onClick={onShowRaw}>View Raw Diff</Button>}
          </div>
          {retry?.pair === pair && <p role="status" className="mt-2 text-xs text-theme-muted">The comparison is still unavailable.</p>}
        </div>
      ) : pair.id === 'merged' ? <pre className="overflow-auto p-4 text-xs">{result.after}</pre> : (
        <DiffViewer showHeader={false} fileDiff={result.diff} />
      )}
    </section>
  );
}

/** Produce one unified hunk from the small captured prototype fixtures. */
export function fixturePatch(before: string, after: string): string {
  if (before === after) return '';
  const oldLines = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const newLines = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const commonLengths = Array.from({ length: oldLines.length + 1 }, () => new Uint32Array(newLines.length + 1));
  for (let oldIndex = oldLines.length - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newLines.length - 1; newIndex >= 0; newIndex -= 1) {
      commonLengths[oldIndex][newIndex] = oldLines[oldIndex] === newLines[newIndex]
        ? 1 + commonLengths[oldIndex + 1][newIndex + 1]
        : Math.max(commonLengths[oldIndex + 1][newIndex], commonLengths[oldIndex][newIndex + 1]);
    }
  }

  const lines: { prefix: ' ' | '+' | '-'; content: string }[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldLines.length || newIndex < newLines.length) {
    if (oldLines[oldIndex] === newLines[newIndex]) {
      lines.push({ prefix: ' ', content: oldLines[oldIndex] });
      oldIndex += 1;
      newIndex += 1;
    } else if (oldIndex < oldLines.length && (newIndex === newLines.length
      || commonLengths[oldIndex + 1][newIndex] >= commonLengths[oldIndex][newIndex + 1])) {
      lines.push({ prefix: '-', content: oldLines[oldIndex] });
      oldIndex += 1;
    } else {
      lines.push({ prefix: '+', content: newLines[newIndex] });
      newIndex += 1;
    }
  }

  const first = lines.findIndex(line => line.prefix !== ' ');
  let end = lines.length;
  while (lines[end - 1]?.prefix === ' ') end -= 1;
  const start = Math.max(0, first - 3);
  const visible = lines.slice(start, end + 3);
  const oldCount = visible.filter(line => line.prefix !== '+').length;
  const newCount = visible.filter(line => line.prefix !== '-').length;
  return [
    'diff --git a/captured b/captured', '--- a/captured', '+++ b/captured',
    `@@ -${oldCount ? start + 1 : start},${oldCount} +${newCount ? start + 1 : start},${newCount} @@`,
    '',
  ].join('\n') + visible.map(({ prefix, content }) => content.endsWith('\n')
    ? prefix + content
    : `${prefix}${content}\n\\ No newline at end of file\n`).join('');
}
