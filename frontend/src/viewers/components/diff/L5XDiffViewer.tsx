import { lazy, memo, useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { DocumentDiff, DocumentRevisionInput } from 'ladder-visualizer';
import { CaptureFileComparison } from '../../../../bindings/iofabrik/services/gitservice';
import type { ComparisonRevision, FileComparisonCapture, FileComparisonRequest } from '../../../../bindings/iofabrik/services/models';
import { ICON_SIZES } from '../../../shared/constants';
import LoadingState from '../../../shared/ui/LoadingState';
import { Button } from '../../../shared/ui/button';
import { onEvent } from '../../../shared/runtime/events';
import type { DiffRenderRequest } from '../../registry/diff-registry';
import PlcModeViewer from '../shared/PlcModeViewer';
import TextDiffViewer from './TextDiffViewer';
import { serializeDiffSide } from './diff-side-loaders';
import { L5XOriginalSource } from './L5XOriginalSource';
import { DocumentComparisonStatus } from './l5x-layout-diff/DocumentComparisonStatus';

const L5XLayoutDiffViewer = lazy(() => import('./l5x-layout-diff/L5XLayoutDiffViewer'));
const CAPTURE_ERROR = 'Cannot load the comparison. Check that the files are available, then reload to try again.';
const TEXT_LIMIT_REASON = 'This file exceeds the 10 MB text viewer limit. Open it in the default app to inspect it.';
const DOWNLOAD_REASON = "This file's content is unavailable. Download the project files, then reload.";

function documentInput(revision: ComparisonRevision): DocumentRevisionInput {
  if (revision.state === 'present') return { state: 'present', source: revision.content };
  if (revision.state === 'absent') return { state: 'absent' };
  return { state: 'unavailable', reason: revision.error === TEXT_LIMIT_REASON || revision.error === DOWNLOAD_REASON
    ? revision.error : 'This revision could not be read. Reload to try again.' };
}

interface CapturedPair {
  capture: FileComparisonCapture;
  oldInput: DocumentRevisionInput;
  newInput: DocumentRevisionInput;
}

function L5XDiffSession(request: DiffRenderRequest): JSX.Element {
  const { repoPath, filePath, oldSide, newSide, textDiffSource } = request;
  const [reloadToken, setReloadToken] = useState(0);
  const [state, setState] = useState<{ pair?: CapturedPair; error?: string }>({});
  const [comparison, setComparison] = useState<DocumentDiff | null>(null);
  const reload = useCallback(() => setReloadToken(value => value + 1), []);

  const kind = textDiffSource?.kind ?? (newSide?.kind === 'working' ? 'working'
    : oldSide?.kind === 'ref' && newSide?.kind === 'ref' ? 'refs' : newSide?.kind === 'ref' ? 'commit' : '');
  const currentRef = textDiffSource?.kind === 'commit' ? textDiffSource.commit
    : textDiffSource?.kind === 'refs' ? textDiffSource.newRef : newSide?.kind === 'ref' ? newSide.ref : '';
  const previousRef = textDiffSource?.kind === 'refs' ? textDiffSource.oldRef : oldSide?.kind === 'ref' ? oldSide.ref : '';
  // Let the backend establish the first parent, including proven absence for a root commit.
  const oldRef = kind === 'working' || (kind === 'commit' && previousRef === `${currentRef}^`) ? '' : previousRef;
  const newRef = kind === 'working' ? '' : currentRef;
  const oldPath = request.oldPath ?? (oldSide && oldSide.path !== filePath ? oldSide.path : '');
  const status = request.fileStatus ?? '';
  const captureRequest = useMemo<FileComparisonRequest>(() => ({ kind, path: filePath, oldPath, oldRef, newRef, status }), [kind, filePath, oldPath, oldRef, newRef, status]);

  useEffect(() => {
    let cancelled = false;
    setState({});
    setComparison(null);
    if (!repoPath || !captureRequest.kind) {
      setState({ error: CAPTURE_ERROR });
      return;
    }
    const pending = CaptureFileComparison(repoPath, captureRequest);
    void pending.then(capture => {
      if (cancelled) return;
      if (capture.hasError) {
        setState({ error: CAPTURE_ERROR });
        return;
      }
      setState({ pair: { capture, oldInput: documentInput(capture.oldRevision), newInput: documentInput(capture.newRevision) } });
    }).catch(() => {
      if (!cancelled) setState({ error: CAPTURE_ERROR });
    });
    return () => {
      cancelled = true;
      pending.cancel?.();
    };
  }, [repoPath, captureRequest, reloadToken]);

  useEffect(() => onEvent('files-changed', (event: {
    data?: { path?: string; eventType?: string; isDir?: boolean };
  }) => {
    const changed = event.data;
    if (changed?.isDir || !changed?.path || !['write', 'rename', 'remove'].includes(changed.eventType ?? '')) return;
    const path = changed.path.replace(/\\/g, '/').toLowerCase();
    if ([oldSide, newSide].some(side => side?.kind === 'working' && side.absolutePath.replace(/\\/g, '/').toLowerCase() === path)) reload();
  }), [oldSide, newSide, reload]);

  const absolutePath = newSide?.kind === 'working' ? newSide.absolutePath
    : oldSide?.kind === 'working' ? oldSide.absolutePath
    : /^(?:[a-z]:[\\/]|[\\/])/i.test(filePath) ? filePath
    : `${repoPath?.replace(/[\\/]+$/, '') ?? ''}/${filePath}`;
  const pair = state.pair;
  const pendingContent = state.error ? <div className="p-4 text-sm text-theme-secondary" role="status">{state.error}</div>
    : <LoadingState message="Loading comparison…" />;
  const unavailable = pair ? [{ label: 'Previous version', input: pair.oldInput }, { label: 'Current version', input: pair.newInput }]
    .flatMap(({ label, input }) => input.state === 'unavailable' ? [{ label, reason: input.reason }] : []) : [];
  const raw = pair ? <TextDiffViewer repoPath={repoPath ?? ''} filePath={pair.capture.fileDiff.path}
    fileStatus={pair.capture.fileDiff.status} oldPath={pair.capture.fileDiff.oldPath}
    fileDiff={pair.capture.fileDiff.hasError ? { ...pair.capture.fileDiff, error: unavailable[0]?.reason ?? CAPTURE_ERROR } : pair.capture.fileDiff}
    showHeader={false} /> : pendingContent;

  return (
    <PlcModeViewer
      filePath={absolutePath}
      notice={unavailable.length > 0 && <div className="shrink-0 border-b border-theme-default p-3 text-sm text-theme-secondary" role="status">
        {unavailable.map(({ label, reason }) => <p key={label}>{label}: {reason}</p>)}
      </div>}
      actions={<Button variant="ghost" size="sm" aria-label="Reload diff" onClick={reload}><RefreshCw size={ICON_SIZES.sm} /></Button>}
      footerContent={comparison && <DocumentComparisonStatus comparison={comparison} onRetry={reload} />}
      pretty={(_onShowRaw, onParserNoticesChange) => pair ? (
        <L5XLayoutDiffViewer repoPath={repoPath ?? ''} filePath={filePath}
          oldInput={pair.oldInput} newInput={pair.newInput}
          fileStatus={pair.capture.fileDiff.status} onParserNoticesChange={onParserNoticesChange}
          onComparison={setComparison} onReload={reload}
        />
      ) : pendingContent}
      raw={comparison ? <L5XOriginalSource comparison={comparison} patch={raw} /> : raw}
    />
  );
}

function L5XDiffViewer(request: DiffRenderRequest): JSX.Element {
  const identity = `${request.repoPath}|${request.filePath}|${serializeDiffSide(request.oldSide)}|${serializeDiffSide(request.newSide)}|${JSON.stringify(request.textDiffSource)}`;
  return <L5XDiffSession key={identity} {...request} />;
}

export default memo(L5XDiffViewer);
