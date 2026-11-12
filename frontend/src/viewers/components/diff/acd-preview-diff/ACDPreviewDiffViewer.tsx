import { lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRepo } from '../../../../context';
import { Button } from '../../../../shared/ui/button';
import LoadingState from '../../../../shared/ui/LoadingState';
import type { DiffRenderRequest } from '../../../registry/diff-registry';
import L5XModeViewer from '../../shared/L5XModeViewer';
import { L5XNavigationTree } from '../../shared/L5XEntityNavigator';
import type { OrganizerNode } from '../../shared/l5x-organizer-model';
import CapturedOriginals, { type OriginalOption, type OriginalSelection } from './CapturedOriginals';
import SelectedRoutineComparison, { type RoutineOutcome } from './SelectedRoutineComparison';
import { buildFileGroups, buildRoutinePairs, captureMessages, hasIntegrityFailure, integrityMessage, normalizeCapturePath } from './model';
import { useACDComparison } from './useACDComparison';
import { buildDeclarationPairs, declarationLabel } from './declaration-model';
import { buildPropertyPairs, propertyLabel } from './property-model';

const SelectedDeclarationComparison = lazy(() => import('./SelectedDeclarationComparison'));
const SelectedPropertyComparison = lazy(() => import('./SelectedPropertyComparison'));
type Selection = { kind: 'routine' | 'declaration' | 'property'; id: string } | { kind: 'original'; path: string };

/** Each comparison owns immutable captures; selecting a routine loads only that routine. */
function ACDPreviewDiffViewer(request: DiffRenderRequest) {
  const { repoPath, ldsdkEnabled, operationInProgress, generatePreview, previewNotification } = useRepo();
  const { comparison, checking, invalidate } = useACDComparison(request);
  const [selection, setSelection] = useState<Selection>();
  const [outcomes, setOutcomes] = useState<{ key: string; entries: Record<string, RoutineOutcome> }>();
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
    invalidate();
  }, [publicationId, invalidate]);
  const routines = useMemo(() => buildRoutinePairs(comparison?.previous.index, comparison?.current.index), [comparison]);
  const declarations = useMemo(() => buildDeclarationPairs(comparison?.previous.index, comparison?.current.index), [comparison]);
  const properties = useMemo(() => buildPropertyPairs(comparison?.previous.index, comparison?.current.index), [comparison]);
  const groups = useMemo(() => buildFileGroups(comparison?.previous.snapshot, comparison?.current.snapshot), [comparison]);
  const inspected = outcomes?.key === comparison?.key ? outcomes?.entries ?? {} : {};
  const selectedRoutine = selection?.kind === 'routine' ? routines.find(pair => pair.id === selection.id) : undefined;
  const selectedDeclaration = selection?.kind === 'declaration' ? declarations.find(pair => pair.id === selection.id) : undefined;
  const selectedProperty = selection?.kind === 'property' ? properties.find(pair => pair.id === selection.id) : undefined;
  const selectedItem = selectedRoutine ?? selectedDeclaration ?? selectedProperty;
  const originalSelection = useMemo((): OriginalSelection => {
    if (selectedItem) {
      const previous = selectedItem.previous?.sourcePath ?? selectedItem.current?.sourcePath;
      const current = selectedItem.current?.sourcePath ?? selectedItem.previous?.sourcePath;
      return { previous: comparison?.previous.snapshot.files.some(file => file.path === previous) ? previous : undefined,
        current: comparison?.current.snapshot.files.some(file => file.path === current) ? current : undefined };
    }
    const path = selection?.kind === 'original' ? selection.path : groups.originals[0]?.path ?? groups.metadata[0]?.path
      ?? comparison?.current.snapshot.files[0]?.path ?? comparison?.previous.snapshot.files[0]?.path;
    return { previous: path, current: path };
  }, [selectedItem, selection, groups, comparison]);
  const originalOptions = useMemo((): OriginalOption[] | undefined => {
    if (!selectedRoutine) return;
    const paths = new Set([selectedRoutine.previous, selectedRoutine.current].flatMap(entry => entry
      ? entry.structuredTextSources?.map(source => source.path) ?? (entry.structuredTextPath ? [entry.structuredTextPath] : []) : []));
    return [{ id: 'descriptor', label: 'Routine XML', selection: originalSelection }, ...[...paths].map(path => ({
      id: path, label: path.split('/').pop() ?? path,
      selection: { previous: comparison?.previous.snapshot.files.some(file => file.path === path) ? path : undefined,
        current: comparison?.current.snapshot.files.some(file => file.path === path) ? path : undefined },
    }))];
  }, [selectedRoutine, originalSelection, comparison]);
  const [inlineOriginal, setInlineOriginal] = useState<{ key: string; sourceId: string; deferRead?: boolean }>();
  const showOriginal = useCallback(() => {
    if (comparison && selectedItem) setInlineOriginal({ key: JSON.stringify([comparison.key, selectedItem.id]), sourceId: 'descriptor' });
  }, [comparison, selectedItem]);
  const showChangedOriginal = useCallback(() => {
    if (!comparison || !selectedItem) return;
    const changed = originalOptions?.find(option => {
      const previous = comparison.previous.snapshot.files.find(file => file.path === option.selection.previous);
      const current = comparison.current.snapshot.files.find(file => file.path === option.selection.current);
      return previous?.path !== current?.path || previous?.sha256 !== current?.sha256;
    });
    setInlineOriginal({ key: JSON.stringify([comparison.key, selectedItem.id]), sourceId: changed?.id ?? 'descriptor', deferRead: !!(selectedDeclaration || selectedProperty) });
  }, [comparison, selectedItem, originalOptions, selectedDeclaration, selectedProperty]);
  const onInspected = useCallback((key: string, id: string, outcome: RoutineOutcome) => {
    setOutcomes(previous => ({ key, entries: { ...(previous?.key === key ? previous.entries : {}), [id]: outcome } }));
  }, []);
  const inline = !!comparison && !!selectedItem && inlineOriginal?.key === JSON.stringify([comparison.key, selectedItem.id]);
  const selectNode = useCallback((node: OrganizerNode) => {
    if (!node.selectionId) return;
    setInlineOriginal(undefined);
    setSelection(node.key.startsWith('routine:') ? { kind: 'routine', id: node.selectionId }
      : node.key.startsWith('declaration:') ? { kind: 'declaration', id: node.selectionId }
        : node.key.startsWith('property:') ? { kind: 'property', id: node.selectionId } : { kind: 'original', path: node.selectionId });
  }, []);
  const tree = useMemo((): OrganizerNode[] => [
    { key: 'supported', label: 'Supported project changes', icon: 'folder', defaultExpanded: true,
      children: [...routines.map((pair): OrganizerNode => ({ key: `routine:${pair.id}`, selectionId: pair.id, label: `${pair.ownerName} / ${pair.name} · ${inspected[pair.id]
        ? inspected[pair.id].available ? inspected[pair.id].changed ? 'Changed' : '0 supported changes' : 'Comparison unavailable' : 'Not compared'}`,
      accessibleLabel: `${pair.ownerKind === 'program' ? 'Program' : 'AOI'} ${pair.ownerName} / ${pair.name}`, icon: 'routine',
      notice: pair.ambiguous ? 'Duplicate routine identity. Inspect the original source.' : undefined })),
      ...declarations.map((pair): OrganizerNode => ({ key: `declaration:${pair.id}`, selectionId: pair.id,
        label: `${declarationLabel(pair)} · ${inspected[pair.id] ? inspected[pair.id].available
          ? inspected[pair.id].changed ? 'Changed' : '0 supported changes' : 'Comparison unavailable' : 'Not compared'}`,
        accessibleLabel: declarationLabel(pair), icon: pair.kind === 'dataType' ? 'type' : 'tags',
        notice: pair.ambiguous ? 'Declaration owner or identity is ambiguous. Inspect the original source.'
          : pair.previous?.moduleTag || pair.current?.moduleTag ? 'Module-generated tag comparison is unavailable. Inspect the original source.' : undefined,
      })),
      ...properties.map((pair): OrganizerNode => ({ key: `property:${pair.id}`, selectionId: pair.id,
        label: `${propertyLabel(pair)} · ${inspected[pair.id] ? inspected[pair.id].available
          ? inspected[pair.id].changed ? 'Changed' : '0 supported changes' : 'Comparison unavailable' : 'Not compared'}`,
        accessibleLabel: propertyLabel(pair), icon: pair.kind === 'controller' ? 'controller' : pair.kind === 'program' ? 'program'
          : pair.kind === 'aoi' ? 'aoi' : pair.kind === 'task' ? 'task' : 'module',
        notice: pair.ambiguous ? 'Property identity is unavailable or ambiguous. Inspect the captured original.' : undefined,
      }))] },
    { key: 'originals', label: 'Original XML and ST', icon: 'folder', defaultExpanded: false,
      children: groups.originals.map(file => ({ key: `original:${file.path}`, selectionId: file.path, label: file.path, icon: 'routine',
        notice: file.change === 'unavailable' ? 'File comparison unavailable.' : undefined,
        change: file.change === 'unavailable' ? undefined : { kind: file.change, count: 1 } })) },
    { key: 'metadata', label: 'Manifest and generator files', icon: 'folder', defaultExpanded: false,
      children: groups.metadata.map(file => ({ key: `metadata:${file.path}`, selectionId: file.path, label: file.path, icon: 'routine',
        notice: file.change === 'unavailable' ? 'File comparison unavailable.' : undefined,
        change: file.change === 'unavailable' ? undefined : { kind: file.change, count: 1 } })) },
  ], [routines, declarations, properties, groups, inspected]);
  const messages = comparison ? [...new Set([comparison.previous, comparison.current].flatMap(side => [
    ...(historical && side === comparison.previous && side.side.kind === 'missing' ? ['This snapshot has no parent.']
      : side.snapshot.status !== 'verified' ? [captureMessages[side.snapshot.status] ?? 'The preview is unavailable.'] : []),
    ...(side.parseFailure ? [side.parseFailure] : []),
    ...(side.index?.diagnostics.map(diagnostic => diagnostic.message) ?? []),
  ]))] : [];
  const integrity = !!comparison && [comparison.previous, comparison.current].some(side => hasIntegrityFailure(side.snapshot.status));
  const selectedOutcome = selectedItem ? inspected[selectedItem.id] : undefined;
  const notice = !checking && (integrity || messages.length) ? <div role="status" className="max-h-36 shrink-0 overflow-auto border-b border-theme-default px-3 py-2 text-xs text-theme-secondary">
    {integrity && <p className="font-medium text-theme-primary">{integrityMessage}</p>}
    {messages.map(message => <p key={message}>{message}</p>)}
  </div> : undefined;
  const content = checking ? <LoadingState message="Checking ACD previews…" /> : !comparison ? <p className="p-4 text-sm text-theme-secondary">Select two ACD versions to compare.</p> :
    <div className="flex h-full min-h-0 overflow-hidden">
      <aside className="flex w-72 shrink-0 flex-col border-r border-theme-default bg-theme-surface">
        <L5XNavigationTree tree={tree} selectedId={selection && selection.kind !== 'original' ? selection.id : selection?.path} onSelect={selectNode}
          label="ACD comparison entries" searchLabel="Find preview entry" />
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {selectedOutcome?.available && !selectedOutcome.changed && inline && <p role="status" className="shrink-0 border-b border-theme-default p-3 text-xs text-theme-secondary">{selectedProperty
          ? '0 supported changes in these properties.' : `0 supported changes in this ${selectedDeclaration ? 'declaration' : 'routine'}.`} Inspect the changed original source.</p>}
        {selection?.kind === 'original' || inline ? <CapturedOriginals key={JSON.stringify([comparison.key, originalSelection])} comparison={comparison}
          selection={originalSelection} options={originalOptions} initialSourceId={inline ? inlineOriginal?.sourceId : undefined} deferRead={inline ? inlineOriginal?.deferRead : undefined} />
          : selectedProperty ? <SelectedPropertyComparison key={JSON.stringify([comparison.key, selectedProperty.id])} comparison={comparison} pair={selectedProperty}
            showOriginal={showOriginal} showChangedOriginal={showChangedOriginal} onInspected={onInspected} />
          : selectedDeclaration ? <SelectedDeclarationComparison key={JSON.stringify([comparison.key, selectedDeclaration.id])} comparison={comparison} pair={selectedDeclaration}
            showOriginal={showOriginal} showChangedOriginal={showChangedOriginal} onInspected={onInspected} />
          : selectedRoutine ? <SelectedRoutineComparison key={JSON.stringify([comparison.key, selectedRoutine.id])} comparison={comparison} pair={selectedRoutine}
            showOriginal={showOriginal} showChangedOriginal={showChangedOriginal} onInspected={onInspected} />
            : <div className="flex h-full items-center justify-center p-6 text-sm text-theme-secondary"><p>{routines.length || declarations.length || properties.length
              ? 'Select an item to compare. Other items remain Not compared.' : 'Structured comparison is unavailable. Use Raw to inspect captured originals.'}</p></div>}
      </div>
    </div>;
  const count = Object.keys(inspected).length, compared = Object.values(inspected).filter(outcome => outcome.available).length;
  const routineCount = routines.filter(pair => inspected[pair.id]).length, declarationCount = declarations.filter(pair => inspected[pair.id]).length;
  const propertyCount = properties.filter(pair => inspected[pair.id]).length;
  const actions = <>
    <Button size="sm" variant="ghost" onClick={invalidate}>Retry</Button>
    {working && sameRepo && ldsdkEnabled && <Button size="sm" variant="secondary" disabled={operationInProgress || previewNotification?.status === 'running'}
      onClick={() => void generatePreview(working.absolutePath)}>Generate preview</Button>}
  </>;
  return <L5XModeViewer filePath={working?.absolutePath ?? request.filePath} canOpenInDefaultApp={!historical} actions={actions} notice={notice} pretty={content}
    raw={checking ? <LoadingState message="Checking ACD previews…" /> : comparison ? <CapturedOriginals key={JSON.stringify([comparison.key, originalSelection])}
      comparison={comparison} selection={originalSelection} options={originalOptions} initialSourceId={inline ? inlineOriginal?.sourceId : undefined} /> : null}
    footerContent={<span>{routineCount} of {routines.length} routines inspected. {declarationCount} of {declarations.length} declarations inspected. {propertyCount} of {properties.length} property items inspected. {count} of {routines.length + declarations.length + properties.length} indexed items inspected. {compared} compared. Uninspected items are Not compared.</span>} />;
}
export default memo(ACDPreviewDiffViewer);
