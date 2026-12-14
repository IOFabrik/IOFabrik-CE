import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, ArrowLeft, ExternalLink, Files, GitBranch, Loader2, RefreshCw } from 'lucide-react';
import { System } from '@wailsio/runtime';

import { useLayout } from '../../../context';
import { ICON_SIZES } from '../../../shared/constants';
import { useWindowSize } from '../../../shared/hooks/useWindowSize';
import { openExternalUrl } from '../../../shared/runtime/browser';
import { Badge, Button, buttonVariants } from '../../../shared/ui';
import { buildChangedFileTree, ChangedFileTree } from '../components/ReviewsView';
import { ReviewFileViewer } from './ReviewFileViewer';
import { loadReviewFixture } from './review-fixtures';
import { initialReviewState, reviewReducer, type ReviewFile, type ReviewSession, type ReviewSide, type ReviewSubject, type ReviewView } from './review-state';

const emptyFiles: readonly ReviewFile[] = [];
const filesHeadingId = 'review-prototype-files';
const getFileRowId = (path: string): string => `review-prototype-file:${encodeURIComponent(path)}`;

interface ReviewPrototypeProps {
  subject: ReviewSubject | null;
  onBack: () => void;
  renderShell: (slots: { sidebar: ReactNode; main: ReactNode }) => ReactNode;
}

export function ReviewPrototype({ subject: review, onBack, renderShell }: ReviewPrototypeProps): ReactNode {
  const { setSidebarCollapsed } = useLayout();
  const { isCompactTopBar } = useWindowSize();
  const [state, dispatch] = useReducer(reviewReducer, initialReviewState);
  const [summaryFor, setSummaryFor] = useState<string>();
  const [focusRequest, setFocusRequest] = useState<{ index: number; path: string | undefined }>();
  const [applied, setApplied] = useState<{ revision: string; choices: ReviewSession['choices'] }>();
  const refreshAttempts = useRef(new Map<string, number>());
  const headingRef = useRef<HTMLHeadingElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const session = review && state.activeSubjectId === review.id ? state.sessions[review.id] : undefined;
  const files = session?.evidence?.files ?? emptyFiles;
  const file = files.find(item => item.id === session?.selectedFileId);
  const showingSummary = !file || summaryFor === review?.id;
  const plcVisible = !showingSummary && (file?.format === 'acd' || file?.format === 'l5x');

  useEffect(() => {
    setSummaryFor(undefined);
    dispatch(review ? { type: 'open', subject: review } : { type: 'close' });
  }, [review]);

  const load = useCallback((active: ReviewSession): void => {
    const subjectId = active.subject.id;
    const attempt = active.attempt + 1;
    const refresh = active.evidence ? (refreshAttempts.current.get(subjectId) ?? 0) + 1 : 0;
    refreshAttempts.current.set(subjectId, refresh);
    dispatch({ type: 'start', subjectId, attempt });
    void loadReviewFixture(subjectId, refresh).then(
      evidence => dispatch({ type: 'succeeded', subjectId, attempt, evidence }),
      (error: unknown) => dispatch({
        type: 'failed', subjectId, attempt,
        error: error instanceof Error ? error.message : 'Could not load the review. Try again.',
      }),
    );
  }, []);

  useEffect(() => {
    if (session && !session.evidence && !session.checking && !session.error) load(session);
  }, [session, load]);

  useEffect(() => {
    if (isCompactTopBar && plcVisible) setSidebarCollapsed(true);
  }, [file?.id, isCompactTopBar, plcVisible, setSidebarCollapsed]);

  useEffect(() => {
    if (!focusRequest) return;
    const frame = requestAnimationFrame(() => {
      const row = focusRequest.path && document.getElementById(getFileRowId(focusRequest.path));
      const destination = row || document.getElementById(filesHeadingId);
      destination?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);

  const browse = (): void => {
    setSidebarCollapsed(false);
    setFocusRequest(value => ({ index: (value?.index ?? 0) + 1, path: file?.path }));
  };
  const back = (): void => {
    if (showingSummary) {
      onBack();
      return;
    }
    setSummaryFor(review?.id);
    requestAnimationFrame(() => headingRef.current?.focus());
  };
  const selectFile = (path: string | null): void => {
    const next = files.find(item => item.path === path);
    if (!next) return;
    dispatch({ type: 'select-file', fileId: next.id });
    setSummaryFor(undefined);
    if (isCompactTopBar && (next.format === 'acd' || next.format === 'l5x')) {
      setSidebarCollapsed(true);
      requestAnimationFrame(() => backRef.current?.focus());
    }
  };
  const changeView = useCallback((view: Partial<ReviewView>) => {
    if (review && file) dispatch({ type: 'set-view', view, subjectId: review.id, file });
  }, [review, file]);
  const choose = useCallback((side: ReviewSide, checked: boolean) => {
    if (review && file) dispatch({ type: 'choose', side, checked, subjectId: review.id, file });
  }, [review, file]);

  if (!review) return renderShell({ sidebar: null, main: null });

  const stale = Boolean(session?.stale);
  const error = session?.error;
  const waiting = !session?.evidence && !error;
  const conflicts = files.filter(item => item.conflicted);
  const pending = conflicts.filter(item => !session?.choices[item.id]).length;
  const blockedConflict = conflicts.some(item => item.format === 'binary'
    || item.current.state === 'unavailable' && item.incoming.state === 'unavailable');
  const complete = Boolean(applied && applied.revision === session?.evidence?.revision && applied.choices === session?.choices);
  let blockedReason: string | undefined;
  if (!review.readOnly) {
    if (waiting || session?.checking) blockedReason = 'Checking changed files…';
    else if (stale) blockedReason = 'Refresh the review before applying changes.';
    else if (error) blockedReason = 'Retry the review before applying changes.';
    else if (blockedConflict) blockedReason = 'A file is blocked because no version is available to choose.';
    else if (pending) blockedReason = `${pending} ${pending === 1 ? 'file needs' : 'files need'} a choice.`;
  }

  return renderShell({
    sidebar: <ReviewSidebar key={review.id} subject={review} files={files} selectedPath={file?.path} choices={session?.choices} onSelect={selectFile} focusRequest={focusRequest?.index ?? 0} waiting={waiting} />,
    main: (
      <section aria-label={review.title} className="flex h-full min-h-0 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-theme-default px-4 py-2">
          <div className="flex flex-wrap gap-1">
            <Button ref={backRef} size="sm" variant="ghost" onClick={back}>
              <ArrowLeft size={ICON_SIZES.sm} aria-hidden="true" /> {showingSummary ? 'Back' : 'Back to summary'}
            </Button>
            <Button size="sm" variant="ghost" onClick={browse} disabled={!files.length}>
              <Files size={ICON_SIZES.sm} aria-hidden="true" /> Browse changed files
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {session?.evidence && !stale && !session.checking && (
              <Button size="sm" variant="ghost" onClick={() => dispatch({ type: 'mark-stale' })}>Simulate branch update</Button>
            )}
            {review.requestUrl ? (
              <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={review.requestUrl} target="_blank" rel="noreferrer"
                onClick={event => {
                  if (System.IsDesktop()) {
                    event.preventDefault();
                    void openExternalUrl(event.currentTarget.href);
                  }
                }}>
                <ExternalLink size={ICON_SIZES.sm} aria-hidden="true" /> {review.actionLabel}
              </a>
            ) : (
              <Button size="sm" disabled={Boolean(blockedReason) || complete} onClick={() => {
                if (session?.evidence) setApplied({ revision: session.evidence.revision, choices: session.choices });
              }}>{review.actionLabel}</Button>
            )}
          </div>
        </div>
        {(stale || error || blockedReason && !waiting || complete) && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-theme-default px-4 py-2 text-sm" role="status">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {stale && <Badge variant="warning">Out of date</Badge>}
              {error && <span className="text-theme-error">{error}</span>}
              {blockedReason && <span className="text-theme-muted">{blockedReason}</span>}
              {complete && <span className="text-theme-muted">Fixture review complete.</span>}
            </div>
            {(stale || error) && session && (
              <Button size="sm" variant="outline" loading={session.checking} onClick={() => load(session)}>
                <RefreshCw size={ICON_SIZES.sm} aria-hidden="true" /> Refresh review
              </Button>
            )}
          </div>
        )}
        {review.readOnly && file?.conflicted && !showingSummary && (
          <p className="shrink-0 border-b border-theme-default px-4 py-2 text-xs text-theme-muted">
            Selections stay in this review. Resolve conflicts on GitHub.
          </p>
        )}
        {showingSummary || !session ? (
          <div className="min-h-0 flex-1 overflow-auto p-5 sm:p-7">
            <h1 ref={headingRef} tabIndex={-1} className="text-xl font-semibold text-theme-primary">{review.title}</h1>
            <p className="mt-2 text-sm text-theme-muted">{review.description}</p>
            <dl className="mt-5 grid max-w-xl grid-cols-2 gap-3 border-y border-theme-default py-3 text-sm">
              {([['Current', review.currentBranch], ['Incoming', review.incomingBranch]] as const).map(([label, branch]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-xs text-theme-muted">{label}</dt>
                  <dd className="mt-1 flex items-center gap-1.5 break-all font-medium">
                    <GitBranch size={ICON_SIZES.sm} className="shrink-0 text-theme-muted" aria-hidden="true" /> {branch}
                  </dd>
                </div>
              ))}
            </dl>
            {waiting ? (
              <p className="mt-5 flex items-center gap-2 text-sm text-theme-muted">
                <Loader2 className="animate-spin" size={ICON_SIZES.sm} aria-hidden="true" /> Checking changed files…
              </p>
            ) : session?.evidence && (
              <p className="mt-5 text-sm text-theme-muted">
                {files.length} {files.length === 1 ? 'changed file' : 'changed files'}{conflicts.length > 0 && ` · ${conflicts.length} ${conflicts.length === 1 ? 'conflict' : 'conflicts'}`}
              </p>
            )}
          </div>
        ) : (
          <ReviewFileViewer key={`${review.id}/${file.id}`} file={file} session={session} onView={changeView} onChoose={choose} />
        )}
      </section>
    ),
  });
}

function ReviewSidebar({ subject, files, selectedPath, choices, onSelect, focusRequest, waiting }: {
  subject: ReviewSubject;
  files: readonly ReviewFile[];
  selectedPath: string | undefined;
  choices: ReviewSession['choices'] | undefined;
  onSelect: (path: string | null) => void;
  focusRequest: number;
  waiting: boolean;
}): JSX.Element {
  const tree = useMemo(() => buildChangedFileTree(files), [files]);
  const filesByPath = useMemo(() => new Map(files.map(file => [file.path, file])), [files]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-theme-default px-4 pb-3">
        <p className="text-sm font-medium">{subject.title}</p>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-xs">
          <dt className="text-theme-muted">Current</dt><dd className="min-w-0 truncate" title={subject.currentBranch}>{subject.currentBranch}</dd>
          <dt className="text-theme-muted">Incoming</dt><dd className="min-w-0 truncate" title={subject.incomingBranch}>{subject.incomingBranch}</dd>
        </dl>
      </div>
      <h3 id={filesHeadingId} tabIndex={-1} className="shrink-0 border-b border-theme-default px-4 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-theme-primary">
        Changed files {files.length > 0 && <span className="text-xs text-theme-muted">{files.length}</span>}
      </h3>
      <div className="min-h-0 flex-1 overflow-auto">
        <ChangedFileTree key={focusRequest} node={tree} selectedFilePath={selectedPath ?? null} onSelectFile={path => onSelect(path ?? selectedPath ?? null)} getFileId={getFileRowId}
          renderFileStatus={path => {
            const file = filesByPath.get(path);
            if (!file?.conflicted) return null;
            return !subject.readOnly && choices?.[file.id]
              ? <Badge variant="success" className="ml-auto shrink-0">Chosen</Badge>
              : <span className="ml-auto shrink-0 text-theme-warning" title="Conflict"><AlertCircle size={ICON_SIZES.sm} aria-label="Conflict" /></span>;
          }} />
        {!files.length && <p className="px-4 py-3 text-sm text-theme-muted">{waiting ? 'Checking files…' : 'No files to show.'}</p>}
      </div>
    </div>
  );
}
