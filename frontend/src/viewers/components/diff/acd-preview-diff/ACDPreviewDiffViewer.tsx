import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

type Selection = { kind: 'routine'; id: string } | { kind: 'original'; path: string };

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
  const groups = useMemo(() => buildFileGroups(comparison?.previous.snapshot, comparison?.current.snapshot), [comparison]);
  const inspected = outcomes?.key === comparison?.key ? outcomes?.entries ?? {} : {};
  const selectedRoutine = selection?.kind === 'routine' ? routines.find(pair => pair.id === selection.id) : undefined;
  const originalSelection = useMemo((): OriginalSelection => {
    if (selectedRoutine) {
      const previous = selectedRoutine.previous?.sourcePath ?? selectedRoutine.current?.sourcePath;
      const current = selectedRoutine.current?.sourcePath ?? selectedRoutine.previous?.sourcePath;
      return { previous: comparison?.previous.snapshot.files.some(file => file.path === previous) ? previous : undefined,
        current: comparison?.current.snapshot.files.some(file => file.path === current) ? current : undefined };
    }
    const path = selection?.kind === 'original' ? selection.path : groups.originals[0]?.path ?? groups.metadata[0]?.path
      ?? comparison?.current.snapshot.files[0]?.path ?? comparison?.previous.snapshot.files[0]?.path;
    return { previous: path, current: path };
  }, [selectedRoutine, selection, groups, comparison]);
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
  const [inlineOriginal, setInlineOriginal] = useState<{ key: string; sourceId: string }>();
  const showOriginal = useCallback(() => {
    if (comparison && selectedRoutine) setInlineOriginal({ key: JSON.stringify([comparison.key, selectedRoutine.id]), sourceId: 'descriptor' });
  }, [comparison, selectedRoutine]);
  const showChangedOriginal = useCallback(() => {
    if (!comparison || !selectedRoutine) return;
    const changed = originalOptions?.find(option => {
      const previous = comparison.previous.snapshot.files.find(file => file.path === option.selection.previous);
      const current = comparison.current.snapshot.files.find(file => file.path === option.selection.current);
      return previous?.path !== current?.path || previous?.sha256 !== current?.sha256;
    });
    setInlineOriginal({ key: JSON.stringify([comparison.key, selectedRoutine.id]), sourceId: changed?.id ?? 'descriptor' });
  }, [comparison, selectedRoutine, originalOptions]);
  const onInspected = useCallback((key: string, id: string, outcome: RoutineOutcome) => {
    setOutcomes(previous => ({ key, entries: { ...(previous?.key === key ? previous.entries : {}), [id]: outcome } }));
  }, []);
  const inline = !!comparison && !!selectedRoutine && inlineOriginal?.key === JSON.stringify([comparison.key, selectedRoutine.id]);
  const selectNode = useCallback((node: OrganizerNode) => {
    if (!node.selectionId) return;
    setInlineOriginal(undefined);
    setSelection(node.key.startsWith('routine:') ? { kind: 'routine', id: node.selectionId } : { kind: 'original', path: node.selectionId });
  }, []);
  const tree = useMemo((): OrganizerNode[] => [
    { key: 'supported', label: 'Supported project changes', icon: 'folder', defaultExpanded: true,
      children: routines.map(pair => ({ key: `routine:${pair.id}`, selectionId: pair.id, label: `${pair.ownerName} / ${pair.name} · ${inspected[pair.id]
        ? inspected[pair.id].available ? inspected[pair.id].changed ? 'Changed' : '0 supported changes' : 'Comparison unavailable' : 'Not compared'}`,
      accessibleLabel: `${pair.ownerKind === 'program' ? 'Program' : 'AOI'} ${pair.ownerName} / ${pair.name}`, icon: 'routine',
      notice: pair.ambiguous ? 'Duplicate routine identity. Inspect the original source.' : undefined })) },
    { key: 'originals', label: 'Original XML and ST', icon: 'folder', defaultExpanded: false,
      children: groups.originals.map(file => ({ key: `original:${file.path}`, selectionId: file.path, label: file.path, icon: 'routine',
        notice: file.change === 'unavailable' ? 'File comparison unavailable.' : undefined,
        change: file.change === 'unavailable' ? undefined : { kind: file.change, count: 1 } })) },
    { key: 'metadata', label: 'Manifest and generator files', icon: 'folder', defaultExpanded: false,
      children: groups.metadata.map(file => ({ key: `metadata:${file.path}`, selectionId: file.path, label: file.path, icon: 'routine',
        notice: file.change === 'unavailable' ? 'File comparison unavailable.' : undefined,
        change: file.change === 'unavailable' ? undefined : { kind: file.change, count: 1 } })) },
  ], [routines, groups, inspected]);
  const messages = comparison ? [...new Set([comparison.previous, comparison.current].flatMap(side => [
    ...(historical && side === comparison.previous && side.side.kind === 'missing' ? ['This snapshot has no parent.']
      : side.snapshot.status !== 'verified' ? [captureMessages[side.snapshot.status] ?? 'The preview is unavailable.'] : []),
    ...(side.parseFailure ? [side.parseFailure] : []),
    ...(side.index?.diagnostics.map(diagnostic => diagnostic.message) ?? []),
  ]))] : [];
  const integrity = !!comparison && [comparison.previous, comparison.current].some(side => hasIntegrityFailure(side.snapshot.status));
  const selectedOutcome = selectedRoutine ? inspected[selectedRoutine.id] : undefined;
  const notice = !checking && (integrity || messages.length) ? <div role="status" className="max-h-36 shrink-0 overflow-auto border-b border-theme-default px-3 py-2 text-xs text-theme-secondary">
    {integrity && <p className="font-medium text-theme-primary">{integrityMessage}</p>}
    {messages.map(message => <p key={message}>{message}</p>)}
  </div> : undefined;
  const content = checking ? <LoadingState message="Checking ACD previews…" /> : !comparison ? <p className="p-4 text-sm text-theme-secondary">Select two ACD versions to compare.</p> :
    <div className="flex h-full min-h-0 overflow-hidden">
      <aside className="flex w-72 shrink-0 flex-col border-r border-theme-default bg-theme-surface">
        <L5XNavigationTree tree={tree} selectedId={selection?.kind === 'routine' ? selection.id : selection?.path} onSelect={selectNode}
          label="ACD comparison entries" searchLabel="Find preview entry" />
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {selectedOutcome?.available && !selectedOutcome.changed && inline && <p role="status" className="shrink-0 border-b border-theme-default p-3 text-xs text-theme-secondary">0 supported changes in this routine. Inspect the changed original source.</p>}
        {selection?.kind === 'original' || inline ? <CapturedOriginals key={JSON.stringify([comparison.key, originalSelection])} comparison={comparison}
          selection={originalSelection} options={originalOptions} initialSourceId={inline ? inlineOriginal?.sourceId : undefined} />
          : selectedRoutine ? <SelectedRoutineComparison key={JSON.stringify([comparison.key, selectedRoutine.id])} comparison={comparison} pair={selectedRoutine}
            showOriginal={showOriginal} showChangedOriginal={showChangedOriginal} onInspected={onInspected} />
            : <div className="flex h-full items-center justify-center p-6 text-sm text-theme-secondary"><p>{routines.length
              ? 'Select a routine to compare. Other routines remain Not compared.' : 'Structured routine comparison is unavailable. Use Raw to inspect captured originals.'}</p></div>}
      </div>
    </div>;
  const count = Object.keys(inspected).length, compared = Object.values(inspected).filter(outcome => outcome.available).length;
  const actions = <>
    <Button size="sm" variant="ghost" onClick={invalidate}>Retry</Button>
    {working && sameRepo && ldsdkEnabled && <Button size="sm" variant="secondary" disabled={operationInProgress || previewNotification?.status === 'running'}
      onClick={() => void generatePreview(working.absolutePath)}>Generate preview</Button>}
  </>;
  return <L5XModeViewer filePath={working?.absolutePath ?? request.filePath} canOpenInDefaultApp={!historical} actions={actions} notice={notice} pretty={content}
    raw={checking ? <LoadingState message="Checking ACD previews…" /> : comparison ? <CapturedOriginals key={JSON.stringify([comparison.key, originalSelection])}
      comparison={comparison} selection={originalSelection} options={originalOptions} initialSourceId={inline ? inlineOriginal?.sourceId : undefined} /> : null}
    footerContent={<span>{count} of {routines.length} routines inspected. {compared} compared. Uninspected items are Not compared.</span>} />;
}
export default memo(ACDPreviewDiffViewer);
