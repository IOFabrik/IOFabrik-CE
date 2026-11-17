import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { CaptureACDComparison } from '../../../../bindings/iofabrik/services/gitservice';
import { ICON_SIZES } from '../../../shared/constants';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import type { DiffRenderRequest } from '../../registry/diff-registry';
import PlcModeViewer from '../shared/PlcModeViewer';
import PlcViewerShell from '../shared/PlcViewerShell';
import { fileComparisonRequest } from './comparison-request';
import { buildCapturedACDNavigation, openCapturedACDComparison, type CapturedACDComparison } from './acd-comparison';
import { ACDSubjectComparison } from './ACDSubjectComparison';
import { ACDOriginalSource } from './ACDOriginalSource';
import { L5XDiffNavigator } from './l5x-layout-diff/L5XDiffNavigator';
import { NavigationComparisonInspector } from './l5x-layout-diff/NavigationComparisonInspector';
import { useDiffTabs } from './l5x-layout-diff/useDiffTabs';
import { useLayout } from '../../../context/LayoutContext';
import type { OrganizerNode } from '../shared/l5x-organizer-model';
import type { TabData } from '../file/l5x/useTabs';
import type { L5XDiffNavigationEntity, L5XDiffTabDescriptor } from './l5x-layout-diff/types';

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
  const { theme } = useLayout();
  const normalized = fileComparisonRequest(request);
  const captureRequest = useMemo(() => normalized,
    [normalized.kind, normalized.path, normalized.oldPath, normalized.oldRef, normalized.newRef, normalized.status]);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<{ comparison?: CapturedACDComparison; error?: string }>({});
  const { tabs, activeTabId, openTab, closeTab, selectTab, pruneTabs } = useDiffTabs();
  const [showNavigator, setShowNavigator] = useState(true);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setState({}); pruneTabs(new Set());
    if (!request.repoPath || !captureRequest.kind) { setState({ error: captureError }); return; }
    let pending: ReturnType<typeof CaptureACDComparison> | undefined = CaptureACDComparison(request.repoPath, captureRequest);
    void pending.then(capture => {
      pending = undefined;
      return openCapturedACDComparison(capture, controller.signal);
    }).then(comparison => {
      if (cancelled) return;
      setState({ comparison });
    }).catch(() => {
      pending = undefined;
      controller.abort();
      if (!cancelled) setState({ error: captureError });
    });
    return () => { cancelled = true; controller.abort(); pending?.cancel(); };
  }, [request.repoPath, request.filePath, captureRequest, refresh, pruneTabs]);
  const comparison = state.comparison;
  const navigation = useMemo(() => comparison ? buildCapturedACDNavigation(comparison) : undefined, [comparison]);
  const fileTabs = useMemo(() => comparison?.subjects.map<L5XDiffTabDescriptor>(subject => ({
    id: subject.id, semanticId: subject.id, kind: 'navigation',
    title: subject.record.file.path.split('/').pop() ?? subject.record.file.path,
  })) ?? [], [comparison]);
  const initialized = useRef<CapturedACDComparison>();
  useEffect(() => {
    if (!comparison || initialized.current === comparison) return;
    initialized.current = comparison;
    const initial = comparison.subjects.find(subject => subject.record.file.path === request.filePath || subject.record.file.oldPath === request.filePath)
      ?? comparison.subjects[0];
    const tab = fileTabs.find(tab => tab.id === initial?.id);
    if (tab) openTab(tab);
  }, [comparison, fileTabs, openTab, request.filePath]);
  const select = useCallback((id: string) => {
    const tab = fileTabs.find(tab => tab.id === id) ?? navigation?.entitiesByTabId[id]?.tab;
    if (tab) openTab(tab);
  }, [fileTabs, navigation, openTab]);
  const openData = useCallback((data: TabData, _title: string, original?: object, side?: 'old' | 'new') => {
    const candidates = original && side ? navigation?.selectionIdsFor(side, original) ?? [] : [];
    const matches = Object.values(navigation?.entitiesByTabId ?? {}).filter((entity): entity is L5XDiffNavigationEntity => entity.kind === 'navigation')
      .filter(entity => {
        if (!original || !side) return entity.oldSelection?.data === data || entity.newSelection?.data === data;
        if (!candidates.includes(entity.tab.id)) return false;
        const selection = side === 'old' ? entity.oldSelection : entity.newSelection;
        return selection?.data.type === data.type && (data.type !== 'data-type'
          || selection.data.type === 'data-type' && (selection.data.view ?? 'other') === (data.view ?? 'other'));
      });
    if (matches.length === 1) select(matches[0].tab.id);
  }, [navigation, select]);
  const tree = useMemo<OrganizerNode[]>(() => [{ key: 'changed-files', label: 'Changed files', icon: 'folder', defaultExpanded: true,
    children: comparison?.subjects.map(subject => ({ key: subject.id, selectionId: subject.id,
      label: subject.record.file.path, accessibleLabel: `Select file ${subject.record.file.path}`, icon: 'routine',
      change: { kind: subject.record.file.status === 'added' ? 'added' : ['deleted', 'removed'].includes(subject.record.file.status) ? 'removed' : 'modified' },
    })) ?? [],
  }, ...(navigation?.navigationTree ?? [])], [comparison, navigation]);
  const subject = comparison?.subjects.find(subject => subject.id === activeTabId);
  const activeEntity = activeTabId ? navigation?.entitiesByTabId[activeTabId] : undefined;
  const selection = activeEntity?.kind === 'navigation' ? activeEntity : undefined;
  const isDarkMode = theme === 'dark' || theme === 'system' && document.documentElement.classList.contains('dark');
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
      navigator={<L5XDiffNavigator tree={tree} activeTabId={activeTabId} onSelect={select} />}
      tabs={tabs} tabsLabel="PLC comparisons" activeTabId={activeTabId} onTabSelect={selectTab} onTabClose={closeTab}>
      {tabs.map(tab => {
        const item = comparison.subjects.find(subject => subject.id === tab.id);
        const entity = navigation?.entitiesByTabId[tab.id];
        const owners = (navigation?.subjectSelectionIds.get(tab.id) ?? []).flatMap(id => {
          const owner = navigation?.entitiesByTabId[id]; return owner?.kind === 'navigation' ? [owner] : [];
        });
        return <div key={tab.id} hidden={activeTabId !== tab.id} className="h-full min-h-0">
          {item ? <ACDSubjectComparison subject={item} entities={owners} onOpen={select} onOpenData={openData} />
            : entity?.kind === 'navigation' ? <NavigationComparisonInspector entity={entity} isDarkMode={isDarkMode} onOpen={openData} /> : null}
        </div>;
      })}
      {!tabs.length && <p className="p-4 text-sm text-theme-secondary">{comparison.subjects.length
        ? 'Select a changed preview file.' : 'No changed preview files were captured for this project. The ACD source remains a binary file.'}</p>}
    </PlcViewerShell> : pending}
    raw={comparison && (subject || selection) ? <ACDOriginalSource comparison={comparison} subject={subject} selection={selection} repoPath={request.repoPath ?? ''} />
      : comparison ? <p className="p-4 text-sm text-theme-secondary">Select a captured preview file to inspect its original sources.</p> : pending}
  />;
}

function ACDDiffViewer(request: DiffRenderRequest) {
  const identity = JSON.stringify([request.repoPath, fileComparisonRequest(request)]);
  return <ACDDiffSession key={identity} {...request} />;
}
export default memo(ACDDiffViewer);
