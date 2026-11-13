import { lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRepo } from '../../../../context';
import { Button } from '../../../../shared/ui/button';
import LoadingState from '../../../../shared/ui/LoadingState';
import type { DiffRenderRequest } from '../../../registry/diff-registry';
import L5XModeViewer from '../../shared/L5XModeViewer';
import { L5XNavigationTree } from '../../shared/L5XEntityNavigator';
import type { OrganizerNode } from '../../shared/l5x-organizer-model';
import CapturedOriginals, { type OriginalOption, type OriginalSelection } from './CapturedOriginals';
import SelectedRoutineComparison from './SelectedRoutineComparison';
import ComparisonItemSelection from './ComparisonItemSelection';
import { buildRoutinePairs, captureMessages, hasIntegrityFailure, integrityMessage, normalizeCapturePath } from './model';
import { useACDComparison } from './useACDComparison';
import { buildDeclarationPairs } from './declaration-model';
import { buildPropertyPairs } from './property-model';
import { applyACDNavigationSummaries, buildACDNavigation } from './navigation';
import { useComparisonDetail, useComparisonScan } from './useComparisonScan';
import type { ComparisonSummary } from './comparison-session';

const SelectedDeclarationComparison = lazy(() => import('./SelectedDeclarationComparison'));
const SelectedPropertyComparison = lazy(() => import('./SelectedPropertyComparison'));
const emptySummaries: ReadonlyMap<string, ComparisonSummary> = new Map();
const hidePairedAnnotations = (nodes: OrganizerNode[]): OrganizerNode[] => nodes.map(node => ({ ...node, change: undefined, statusLabel: undefined,
  notice: node.selectionId ? 'Refresh required' : node.notice, children: node.children ? hidePairedAnnotations(node.children) : undefined }));
const projectOriginal = (path: string) => path.startsWith('RSLogix5000Content/') && /\.(xml|st)$/i.test(path);

/** Navigation uses metadata first; a single job compares all supported indexed content. */
function ACDPreviewDiffViewer(request: DiffRenderRequest) {
  const { repoPath, ldsdkEnabled, operationInProgress, generatePreview, previewNotification } = useRepo();
  const { comparison, checking, invalidate, outdated, markOutdated } = useACDComparison(request);
  const { session, state } = useComparisonScan(comparison);
  const summaries = state?.summaries ?? emptySummaries;
  const [selection, setSelection] = useState<{ destinationId: string; pairId: string }>();
  const [showContext, setShowContext] = useState(false);
  const historical = request.textDiffSource?.kind === 'commit';
  const working = historical ? undefined : request.newSide?.kind === 'working' ? request.newSide : request.oldSide?.kind === 'working' ? request.oldSide : undefined;
  const sameRepo = !!request.repoPath && normalizeCapturePath(request.repoPath) === normalizeCapturePath(repoPath ?? '');
  const publicationId = working && (previewNotification?.published || previewNotification?.status === 'success')
    && normalizeCapturePath(previewNotification.repoPath) === normalizeCapturePath(request.repoPath ?? '')
    && normalizeCapturePath(previewNotification.filePath) === normalizeCapturePath(working.absolutePath)
    ? previewNotification.operationId : undefined;
  const lastPublication = useRef(publicationId);
  useEffect(() => {
    if (!publicationId || publicationId === lastPublication.current) return;
    lastPublication.current = publicationId;
    markOutdated('A new preview was generated. Refresh the viewer to compare it.');
  }, [publicationId, markOutdated]);
  const routines = useMemo(() => buildRoutinePairs(comparison?.previous.index, comparison?.current.index), [comparison]);
  const declarations = useMemo(() => buildDeclarationPairs(comparison?.previous.index, comparison?.current.index), [comparison]);
  const properties = useMemo(() => buildPropertyPairs(comparison?.previous.index, comparison?.current.index), [comparison]);
  const complete = state?.phase === 'complete';
  const metadataNavigation = useMemo(() => comparison ? buildACDNavigation(comparison, {}, {
    complete, showUnchanged: true,
  }) : undefined, [comparison, complete]);
  const navigation = useMemo(() => {
    if (!metadataNavigation) return;
    const result = applyACDNavigationSummaries(metadataNavigation, Object.fromEntries(summaries), {
      complete, showUnchanged: showContext || !!outdated,
    });
    return outdated ? { ...result, tree: hidePairedAnnotations(result.tree) } : result;
  }, [metadataNavigation, summaries, complete, showContext, outdated]);
  const destination = selection ? navigation?.destinations.get(selection.destinationId) : undefined;
  const selectedRoutine = destination?.kind === 'routine' ? routines.find(pair => pair.id === selection?.pairId) : undefined;
  const selectedDeclaration = destination?.kind === 'declarations' ? declarations.find(pair => pair.id === selection?.pairId) : undefined;
  const selectedProperty = destination?.kind === 'property' ? properties.find(pair => pair.id === selection?.pairId) : undefined;
  const selectedItem = selectedRoutine ?? selectedDeclaration ?? selectedProperty;
  const { detail, settled } = useComparisonDetail(session, outdated ? undefined : selectedItem?.id);
  const selectedSummary = selectedItem ? summaries.get(selectedItem.id) : undefined;
  const originalSelection = useMemo((): OriginalSelection => {
    if (selectedItem) {
      const previous = selectedItem.previous?.sourcePath ?? selectedItem.current?.sourcePath;
      const current = selectedItem.current?.sourcePath ?? selectedItem.previous?.sourcePath;
      return { previous: comparison?.previous.snapshot.files.some(file => file.path === previous) ? previous : undefined,
        current: comparison?.current.snapshot.files.some(file => file.path === current) ? current : undefined };
    }
    const path = comparison?.current.snapshot.files.find(file => projectOriginal(file.path))?.path
      ?? comparison?.previous.snapshot.files.find(file => projectOriginal(file.path))?.path;
    return { previous: path, current: path };
  }, [selectedItem, comparison]);
  const originalOptions = useMemo((): OriginalOption[] | undefined => {
    if (!comparison) return;
    if (!selectedItem) return [...new Set([...comparison.previous.snapshot.files, ...comparison.current.snapshot.files]
      .map(file => file.path).filter(projectOriginal))].map(path => ({ id: path, label: path, selection: { previous: path, current: path } }));
    if (!selectedRoutine) return;
    const paths = new Set([selectedRoutine.previous, selectedRoutine.current].flatMap(entry => entry
      ? entry.structuredTextSources?.map(source => source.path) ?? (entry.structuredTextPath ? [entry.structuredTextPath] : []) : []));
    return [{ id: 'descriptor', label: 'Routine XML', selection: originalSelection }, ...[...paths].map(path => ({
      id: path, label: path.split('/').pop() ?? path,
      selection: { previous: comparison.previous.snapshot.files.some(file => file.path === path) ? path : undefined,
        current: comparison.current.snapshot.files.some(file => file.path === path) ? path : undefined },
    }))];
  }, [selectedRoutine, selectedItem, originalSelection, comparison]);
  const [inlineOriginal, setInlineOriginal] = useState<{ key: string; sourceId: string; deferRead?: boolean }>();
  const selectedKey = comparison && selectedItem ? JSON.stringify([comparison.key, selectedItem.id]) : undefined;
  const showOriginal = useCallback(() => {
    if (selectedKey) setInlineOriginal({ key: selectedKey, sourceId: 'descriptor' });
  }, [selectedKey]);
  // Only the currently opened item can choose its changed source. Background results never select an item.
  useEffect(() => {
    if (!selectedKey || !selectedSummary?.available || selectedSummary.changed || !selectedSummary.sourceChanged || !detail || outdated) return;
    const changed = originalOptions?.find(option => {
      const previous = comparison?.previous.snapshot.files.find(file => file.path === option.selection.previous);
      const current = comparison?.current.snapshot.files.find(file => file.path === option.selection.current);
      return previous?.path !== current?.path || previous?.sha256 !== current?.sha256;
    });
    setInlineOriginal({ key: selectedKey, sourceId: changed?.id ?? 'descriptor', deferRead: !!(selectedDeclaration || selectedProperty) });
  }, [selectedKey, selectedSummary, originalOptions, comparison, detail, outdated, selectedDeclaration, selectedProperty]);
  const inline = !!selectedKey && inlineOriginal?.key === selectedKey;
  const selectNode = useCallback((node: OrganizerNode) => {
    const next = node.selectionId ? navigation?.destinations.get(node.selectionId) : undefined;
    if (!next?.pairIds.length) return;
    setInlineOriginal(undefined);
    setSelection({ destinationId: next.id, pairId: next.pairIds.find(id => {
      const summary = summaries.get(id);
      return summary && (!summary.available || summary.changed || summary.sourceChanged);
    }) ?? next.pairIds[0] });
  }, [navigation, summaries]);
  const selectItem = useCallback((pairId: string) => {
    setInlineOriginal(undefined);
    setSelection(previous => previous ? { ...previous, pairId } : previous);
  }, []);
  const collection = useMemo(() => destination?.kind === 'declarations' ? declarations.filter(pair => destination.pairIds.includes(pair.id)) : [], [destination, declarations]);
  const propertyDefinitions = useMemo(() => destination?.kind === 'property' && destination.pairIds.length > 1
    ? properties.filter(pair => destination.pairIds.includes(pair.id)).map(pair => ({ id: pair.id,
      name: `${!pair.current ? 'Previous version: ' : !pair.previous ? 'Current version: ' : ''}${pair.current?.sourcePath ?? pair.previous?.sourcePath ?? pair.name}` })) : [], [destination, properties]);
  const messages = comparison ? [...new Set([comparison.previous, comparison.current].flatMap(side => [
    ...(historical && side === comparison.previous && side.side.kind === 'missing' ? ['This snapshot has no parent.']
      : side.snapshot.status !== 'verified' ? [captureMessages[side.snapshot.status] ?? 'The preview is unavailable.'] : []),
    ...(side.parseFailure ? [side.parseFailure] : []),
    ...(side.index?.diagnostics.map(diagnostic => diagnostic.message) ?? []),
  ]))] : [];
  const integrity = !!comparison && [comparison.previous, comparison.current].some(side => hasIntegrityFailure(side.snapshot.status));
  const outdatedContent = <p role="status" className="p-4 text-sm text-theme-secondary">Comparison stopped. {outdated}</p>;
  const notice = outdated || (!checking && (integrity || messages.length)) ? <div role="status" className="max-h-36 shrink-0 overflow-auto border-b border-theme-default px-3 py-2 text-xs text-theme-secondary">
    {outdated ? <p>{outdated}</p> : <>{integrity && <p className="font-medium text-theme-primary">{integrityMessage}</p>}
      {messages.map(message => <p key={message}>{message}</p>)}</>}
  </div> : undefined;
  const content = checking ? <LoadingState message="Checking ACD previews…" /> : !comparison ? <p className="p-4 text-sm text-theme-secondary">{outdated || 'Select two ACD versions to compare.'}</p> :
    <div className="flex h-full min-h-0 overflow-hidden">
      <aside className="flex w-72 shrink-0 flex-col border-r border-theme-default bg-theme-surface">
        <L5XNavigationTree tree={navigation?.tree ?? []} selectedId={selection?.destinationId} onSelect={selectNode}
          label="ACD comparison entries" searchLabel="Find preview entry" toolbar={<div className="shrink-0 px-2 pt-2">
            <Button variant="ghost" size="sm" className="w-full justify-start text-xs" aria-pressed={showContext}
              disabled={state?.phase !== 'complete'} onClick={() => setShowContext(value => !value)}>Show unchanged context</Button>
          </div>} />
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {outdated ? outdatedContent : <>
          {!!collection.length && <ComparisonItemSelection pairs={collection} summaries={summaries} selectedId={selectedDeclaration?.id} onSelect={selectItem} />}
          {!!propertyDefinitions.length && <ComparisonItemSelection pairs={propertyDefinitions} summaries={summaries} selectedId={selectedProperty?.id}
            onSelect={selectItem} label="Property definitions in this entry" />}
          {selectedSummary?.available && !selectedSummary.changed && inline && <p role="status" className="shrink-0 border-b border-theme-default p-3 text-xs text-theme-secondary">0 supported changes. Source changed. Inspect the changed original source.</p>}
          {selectedItem && settled && !detail && !inline ? <div className="space-y-3 p-4 text-sm text-theme-secondary"><p>Comparison unavailable for this item. Other supported items continue.</p><Button size="sm" variant="secondary" onClick={showOriginal}>View original</Button></div> : inline ? <CapturedOriginals key={JSON.stringify([comparison.key, originalSelection])} comparison={comparison}
            selection={originalSelection} options={originalOptions} initialSourceId={inlineOriginal?.sourceId} deferRead={inlineOriginal?.deferRead} />
            : selectedProperty ? <SelectedPropertyComparison comparison={comparison} pair={selectedProperty} loaded={detail?.family === 'property' ? detail.loaded : undefined} showOriginal={showOriginal} />
              : selectedDeclaration ? <SelectedDeclarationComparison comparison={comparison} pair={selectedDeclaration} loaded={detail?.family === 'declaration' ? detail.loaded : undefined} showOriginal={showOriginal} />
                : selectedRoutine ? <SelectedRoutineComparison pair={selectedRoutine} loaded={detail?.family === 'routine' ? detail.loaded : undefined} showOriginal={showOriginal} />
                  : <div className="flex h-full items-center justify-center p-6 text-sm text-theme-secondary"><p>{state?.total
                    ? 'Select a project entry. Supported items are compared automatically.' : 'Structured comparison is unavailable. Use Raw to inspect captured project originals.'}</p></div>}
        </>}
      </div>
    </div>;
  const compared = [...summaries.values()].filter(summary => summary.available).length;
  const unavailable = [...summaries.values()].filter(summary => !summary.available).length;
  const partial = unavailable > 0 || !!comparison && [comparison.previous, comparison.current].some(side =>
    side.snapshot.status !== 'verified' || !side.index?.available || !!side.index.diagnostics.length);
  const routineCount = routines.filter(pair => summaries.has(pair.id)).length;
  const declarationCount = declarations.filter(pair => summaries.has(pair.id)).length;
  const propertyCount = properties.filter(pair => summaries.has(pair.id)).length;
  const actions = <>
    <Button size="sm" variant="ghost" onClick={invalidate}>Refresh</Button>
    {working && sameRepo && ldsdkEnabled && <Button size="sm" variant="secondary" disabled={operationInProgress || previewNotification?.status === 'running'}
      onClick={() => void generatePreview(working.absolutePath)}>Generate preview</Button>}
  </>;
  return <L5XModeViewer filePath={working?.absolutePath ?? request.filePath} canOpenInDefaultApp={!historical} actions={actions} notice={notice} pretty={content}
    raw={outdated ? outdatedContent : checking ? <LoadingState message="Checking ACD previews…" /> : comparison ? <CapturedOriginals key={JSON.stringify([comparison.key, originalSelection])}
      comparison={comparison} selection={originalSelection} options={originalOptions} initialSourceId={inline ? inlineOriginal?.sourceId : originalOptions?.[0]?.id} /> : null}
    footerContent={outdated ? <span>Comparison stopped. Refresh required. Current ACD coverage only.</span> : <span>{routineCount} of {routines.length} routines inspected. {declarationCount} of {declarations.length} declarations inspected. {propertyCount} of {properties.length} property items inspected. {state?.completed ?? 0} of {state?.total ?? 0} indexed items inspected. {compared} compared. {state?.phase === 'complete' ? partial ? `Scan complete with partial coverage. ${unavailable} unavailable.` : 'Scan complete.' : 'Comparing supported items…'} Current ACD coverage only.</span>} />;
}
export default memo(ACDPreviewDiffViewer);
