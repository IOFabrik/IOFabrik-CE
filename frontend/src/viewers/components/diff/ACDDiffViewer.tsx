import { memo, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { CaptureACDComparison } from '../../../../bindings/iofabrik/services/gitservice';
import { ICON_SIZES } from '../../../shared/constants';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import type { DiffRenderRequest } from '../../registry/diff-registry';
import PlcModeViewer from '../shared/PlcModeViewer';
import PlcViewerShell from '../shared/PlcViewerShell';
import { fileComparisonRequest } from './comparison-request';
import { openCapturedACDComparison, type CapturedACDComparison } from './acd-comparison';
import { ACDSubjectComparison } from './ACDSubjectComparison';
import { ACDOriginalSource } from './ACDOriginalSource';

const captureError = 'Cannot load the comparison. Check that the project files are available, then refresh to try again.';
const failures: Record<string, string> = {
  missing: 'No generated preview was found for this version of the ACD.',
  stale: 'The preview belongs to a different version of this ACD.',
  untrusted: 'The preview has no trusted publisher signature.',
  invalid: 'The preview files do not match the signed manifest.',
  oversized: 'The preview exceeds the supported size or file limit.',
  unsafe: 'The preview contains an unsafe path or file.',
  changed: 'The ACD or preview changed while it was being read. Refresh to try again.',
  unreadable: 'The ACD or preview could not be read. Download the project files, then refresh.',
};

function ACDDiffSession(request: DiffRenderRequest) {
  const normalized = fileComparisonRequest(request);
  const captureRequest = useMemo(() => normalized,
    [normalized.kind, normalized.path, normalized.oldPath, normalized.oldRef, normalized.newRef, normalized.status]);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<{ comparison?: CapturedACDComparison; error?: string }>({});
  const [opened, setOpened] = useState<string[]>([]);
  const [active, setActive] = useState<string>();
  const [showNavigator, setShowNavigator] = useState(true);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setState({}); setOpened([]); setActive(undefined);
    if (!request.repoPath || !captureRequest.kind) { setState({ error: captureError }); return; }
    let pending: ReturnType<typeof CaptureACDComparison> | undefined = CaptureACDComparison(request.repoPath, captureRequest);
    void pending.then(capture => {
      pending = undefined;
      return openCapturedACDComparison(capture, controller.signal);
    }).then(comparison => {
      if (cancelled) return;
      setState({ comparison });
      const initial = comparison.subjects.find(subject => subject.record.file.path === request.filePath || subject.record.file.oldPath === request.filePath)
        ?? comparison.subjects[0];
      if (initial) { setOpened([initial.id]); setActive(initial.id); }
    }).catch(() => {
      pending = undefined;
      controller.abort();
      if (!cancelled) setState({ error: captureError });
    });
    return () => { cancelled = true; controller.abort(); pending?.cancel(); };
  }, [request.repoPath, request.filePath, captureRequest, refresh]);
  const comparison = state.comparison;
  const subject = comparison?.subjects.find(subject => subject.id === active);
  const select = (id: string) => { setOpened(current => current.includes(id) ? current : [...current, id]); setActive(id); };
  const close = (id: string) => {
    const remaining = opened.filter(item => item !== id); setOpened(remaining);
    if (active === id) setActive(remaining[remaining.length - 1]);
  };
  const pending = state.error ? <p role="status" className="p-4 text-sm text-theme-secondary">{state.error}</p>
    : <LoadingState message="Loading complete comparison…" />;
  const notice = comparison && (['previous', 'current'] as const).flatMap(side => {
    const revision = comparison[side].metadata;
    if (revision.state === 'present' && revision.status === 'verified') return [];
    const label = side === 'previous' ? 'Previous version' : 'Current version';
    const message = revision.state === 'absent' ? 'This project is absent in the captured version.' : failures[revision.status] ?? 'The project context is unavailable. Use Raw to inspect captured files.';
    return [<p key={side}>{label}: {message}{side === 'current' && captureRequest.kind === 'working' && ['missing', 'stale'].includes(revision.status)
      ? ' Generate preview for the current ACD, then refresh this comparison.' : ''}</p>];
  });
  const absolutePath = request.newSide?.kind === 'working' ? request.newSide.absolutePath
    : request.oldSide?.kind === 'working' ? request.oldSide.absolutePath
      : /^(?:[a-z]:[\\/]|[\\/])/i.test(request.filePath) ? request.filePath
        : `${request.repoPath?.replace(/[\\/]+$/, '') ?? ''}/${request.filePath}`;
  return <PlcModeViewer filePath={absolutePath}
    actions={<Button variant="ghost" size="sm" aria-label="Refresh comparison" onClick={() => setRefresh(value => value + 1)}><RefreshCw size={ICON_SIZES.sm} /></Button>}
    notice={notice?.length ? <div role="status" className="shrink-0 border-b border-theme-default p-3 text-sm text-theme-secondary">{notice}</div> : undefined}
    pretty={comparison ? <PlcViewerShell showNavigator={showNavigator} onToggleNavigator={() => setShowNavigator(value => !value)}
      navigator={<nav aria-label="Changed preview files" className="min-h-0 overflow-auto p-2">
        {comparison.subjects.map(item => <Button key={item.id} size="sm" variant={item.id === active ? 'secondary' : 'ghost'}
          aria-label={`Select file ${item.record.file.path}`} onClick={() => select(item.id)} className="mb-1 h-auto w-full justify-start whitespace-normal break-all text-left text-xs">
          {item.record.file.path}
        </Button>)}
      </nav>}
      tabs={opened.flatMap(id => { const item = comparison.subjects.find(subject => subject.id === id); return item ? [{ id, title: item.record.file.path.split('/').pop() ?? item.record.file.path }] : []; })}
      tabsLabel="PLC comparisons" activeTabId={active ?? null} onTabSelect={select} onTabClose={close}>
      {opened.map(id => { const item = comparison.subjects.find(subject => subject.id === id); return item && <div key={id} hidden={active !== id} className="h-full min-h-0">
        <ACDSubjectComparison comparison={comparison} subject={item} />
      </div>; })}
      {!opened.length && <p className="p-4 text-sm text-theme-secondary">{comparison.subjects.length
        ? 'Select a changed preview file.' : 'No changed preview files were captured for this project. The ACD source remains a binary file.'}</p>}
    </PlcViewerShell> : pending}
    raw={comparison && subject ? <ACDOriginalSource comparison={comparison} subject={subject} repoPath={request.repoPath ?? ''} />
      : comparison ? <p className="p-4 text-sm text-theme-secondary">Select a captured preview file to inspect its original sources.</p> : pending}
  />;
}

function ACDDiffViewer(request: DiffRenderRequest) {
  const identity = JSON.stringify([request.repoPath, fileComparisonRequest(request)]);
  return <ACDDiffSession key={identity} {...request} />;
}
export default memo(ACDDiffViewer);
