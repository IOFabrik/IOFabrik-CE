import { prepareBoundedPreviewComparison, type BoundedPreviewComparison, type BoundedPreviewItem,
  type BoundedPreviewRevisionInput, type BoundedPreviewSubject, type ChangeKind, type GitPreviewFileChange, type PreviewDiagnostic } from 'ladder-visualizer';
import type { ACDComparisonCapture, ACDComparisonFileDiff, ACDComparisonRevision } from '../../../../bindings/iofabrik/services/models';
import { buildACDOrganizer, type ACDBrowseSelection } from '../file/acd-organizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';
import { plcParserOptions } from '../shared/plc-parser-options';
import type { CapturedACDComparison, CapturedACDRevision, CapturedACDSubject } from './acd-comparison';
import { acdRawPaths } from './acd-comparison-path';
import { capturedACDSource, ComparisonMetadata } from './captured-acd-source';
import { receiveACDComparison } from './acd-comparison-transfer';
import { mergeOrganizerOccurrences } from '../shared/merge-organizer-occurrences';

export interface BoundedCapturedSubject extends CapturedACDSubject {
  readonly summary?: BoundedPreviewSubject;
}
export interface BoundedCapturedComparison extends CapturedACDComparison {
  readonly subjects: readonly BoundedCapturedSubject[];
  readonly bounded: BoundedPreviewComparison;
  dispose(): void;
}
export interface IndexedACDSelection {
  readonly id: string;
  readonly title: string;
  readonly contextSide?: 'previous' | 'current';
  readonly previous?: BoundedPreviewItem;
  readonly current?: BoundedPreviewItem;
  readonly collection?: { readonly side: 'previous' | 'current'; readonly items: readonly BoundedPreviewItem[];
    readonly counterpartItems?: readonly BoundedPreviewItem[]; readonly changes?: readonly IndexedACDDeclarationChange[] };
}
export interface IndexedACDDeclarationChange {
  readonly subjectId: string;
  readonly previous?: BoundedPreviewItem;
  readonly current?: BoundedPreviewItem;
  readonly kind: ChangeKind;
}

const gitStatus = (status: string): GitPreviewFileChange['status'] | undefined => status === 'deleted' ? 'removed'
  : ['added', 'removed', 'modified', 'renamed', 'copied'].includes(status) ? status as GitPreviewFileChange['status'] : undefined;

function unavailable(revision: ACDComparisonRevision): readonly PreviewDiagnostic[] {
  return [{ code: 'PREVIEW_CONTEXT_UNAVAILABLE', path: revision.previewPath,
    message: revision.state === 'absent' ? 'This project is absent in the captured version.' : 'A verified generated preview is unavailable for this captured version. Use Raw to inspect its original files.' }];
}

/**
 * Relate Git records to the two project versions. Git pairs files by their contents, also across projects, so its pairs
 * do not identify the files of a project that moved. There, the path inside the preview does.
 */
function projectChanges(capture: ACDComparisonCapture) {
  const { oldRevision, newRevision } = capture;
  const before = new Set(oldRevision.files.map(file => file.path)), after = new Set(newRevision.files.map(file => file.path));
  const verified = oldRevision.status === 'verified' && newRevision.status === 'verified';
  const moved = oldRevision.previewPath !== newRevision.previewPath;
  const removed = new Set<string>();
  return (record: ACDComparisonFileDiff, oldPath?: string, path?: string): GitPreviewFileChange | undefined => {
    const status = gitStatus(record.file.status);
    if (verified && path !== undefined && oldPath !== path) {
      if (moved && before.has(path)) return { path, status: 'modified' };
      if (!before.has(path) && (oldPath === undefined || status === 'renamed' && after.has(oldPath))) return { path, status: 'added' };
    }
    if (verified && path === undefined && oldPath !== undefined && !after.has(oldPath) && !removed.has(oldPath)) {
      removed.add(oldPath);
      return { path: oldPath, status: 'removed' };
    }
    if (path === undefined || oldPath === undefined || !status || record.oldRevision.state === 'absent' && before.has(oldPath)
      || record.newRevision.state === 'absent' && after.has(path)) return;
    return { path, status, ...(oldPath !== path || record.file.oldPath ? { oldPath } : {}) };
  };
}

/** Prepare bounded Git subjects from delivered immutable bytes, never from current files. */
export async function openBoundedCapturedACDComparison(capture: ACDComparisonCapture, signal: AbortSignal,
  readMode: 'projected' | 'bytes' = 'projected'): Promise<BoundedCapturedComparison> {
  if (capture.hasError) throw new Error('Captured comparison unavailable');
  if (capture.transferId) capture = await receiveACDComparison(capture, signal);
  const metadata = new ComparisonMetadata();
  const before = capturedACDSource(capture.oldRevision, signal, readMode, metadata);
  const after = capturedACDSource(capture.newRevision, signal, readMode, metadata);
  const input = (revision: ACDComparisonRevision, source: typeof before): BoundedPreviewRevisionInput =>
    revision.state === 'absent' ? { state: 'absent' } : revision.state === 'present' && revision.status === 'verified'
      ? { state: 'present', source: source.source } : { state: 'unavailable', diagnostics: unavailable(revision) };
  const physical = capture.fileDiffs.flatMap((record, position) => {
    const paths = acdRawPaths(capture, record);
    return paths ? [{ record, position, ...paths }] : [];
  });
  // Raw membership comes from physical Git records, never supported semantic changes.
  const rawSubjects = physical.map(({ record }) => ({ id: JSON.stringify([record.oldRevision.path, record.newRevision.path]), record }));
  const changeFor = projectChanges(capture);
  const covered = new Set(physical.flatMap(({ path }) => path ?? []));
  const entries = physical.flatMap(({ record, position, oldPath, path }) => {
    const change = changeFor(record, oldPath, path);
    // The record of the current file already compares this previous file.
    return !change && path === undefined && oldPath !== undefined && covered.has(oldPath) ? [] : [{ record, position, change }];
  });
  try {
    const bounded = await prepareBoundedPreviewComparison({ identity: capture.identity, ...plcParserOptions,
      previous: input(capture.oldRevision, before), current: input(capture.newRevision, after),
      files: entries.flatMap(entry => entry.change ? [entry.change] : []), signal });
    let position = 0;
    const subjects = entries.map(entry => {
      const summary = entry.change ? bounded.subjects[position++] : undefined;
      return { id: summary?.id ?? `uncaptured:${entry.position}:${entry.record.file.path}`, record: entry.record, summary,
        ...(!entry.change ? { problem: 'This file comparison is unavailable because its paths do not belong to both captured project contexts. Use Raw to inspect its original files.' } : {}) };
    });
    const side = (revision: ACDComparisonRevision, source: typeof before): CapturedACDRevision => {
      const { files: _files, ...metadata } = revision;
      return { metadata, original: source.original };
    };
    return { identity: capture.identity, previous: side(capture.oldRevision, before),
      current: side(capture.newRevision, after), subjects, rawSubjects, bounded,
      dispose() { bounded.dispose(); before.dispose(); after.dispose(); } };
  } catch (error) { before.dispose(); after.dispose(); throw error; }
  finally { metadata.dispose(); }
}

function selectedItem(items: readonly BoundedPreviewItem[], selection: ACDBrowseSelection): BoundedPreviewItem | undefined {
  return items.find(item => selection.kind === 'routine' ? item.selection.type === 'routine' && item.selection.entry === selection.entry
    : selection.kind === 'declaration' ? item.selection.type === 'declaration' && item.selection.entry === selection.entry
      : selection.kind === 'properties' ? item.path === selection.entry.sourcePath && (item.selection.type === 'protected'
        || item.selection.type === 'properties' && item.selection.entry === selection.entry) : false);
}

/** The index supplies navigation. Only prepared supported changes decorate its nodes. */
export function buildBoundedCapturedACDNavigation(comparison: {
  bounded: BoundedPreviewComparison;
  subjects: readonly Pick<BoundedCapturedSubject, 'id' | 'summary'>[];
}) {
  const selections = new Map<string, IndexedACDSelection>();
  const items = new Map([...comparison.bounded.previous.items, ...comparison.bounded.current.items].map(item => [item.id, item]));
  const pairs: IndexedACDDeclarationChange[] = comparison.subjects.flatMap(subject => subject.summary?.itemChanges.map(pair => ({
    subjectId: subject.id, kind: pair.kind, previous: pair.previousId ? items.get(pair.previousId) : undefined,
    current: pair.currentId ? items.get(pair.currentId) : undefined,
  })) ?? []);
  const paired = new Map(pairs.flatMap(pair => pair.previous && pair.current && pair.previous.kind === pair.current.kind
    && ['program', 'module'].includes(pair.current.kind) ? [[pair.previous.id, pair] as const, [pair.current.id, pair] as const] : []));
  const changed = new Map(comparison.subjects.flatMap(subject => subject.summary?.itemChanges
    .flatMap(pair => [pair.previousId, pair.currentId].flatMap(id => id ? [[id, pair.kind] as const] : [])) ?? []));
  const build = (side: 'previous' | 'current') => {
    const revision = comparison.bounded[side];
    if (!revision.index) return [];
    const organizer = buildACDOrganizer(revision.index);
    const visit = (nodes: readonly OrganizerNode[]): OrganizerNode[] => nodes.map(node => {
      const selected = node.selectionId ? organizer.selections.get(node.selectionId) : undefined;
      const item = selected ? selectedItem(revision.items, selected.selection) : undefined;
      let selectionId: string | undefined;
      const pair = item && paired.get(item.id);
      if (item) {
        selectionId = pair?.current?.id ?? item.id;
        selections.set(selectionId, { id: selectionId, title: pair?.current?.name ?? item.name,
          ...(pair ? { previous: pair.previous, current: pair.current } : { [side]: item }) });
      } else if (selected?.selection.kind === 'collection') {
        const collection = selected.selection;
        selectionId = JSON.stringify([side, selected.id]);
        const items = revision.items.filter(candidate => candidate.selection.type === 'declaration'
          && candidate.selection.entry.scope === collection.scope && (candidate.ownerPath ?? '') === collection.ownerPath
          && collection.kinds.includes(candidate.selection.entry.kind));
        selections.set(selectionId, { id: selectionId, title: collection.name, collection: { side, items } });
      }
      const collectionChanges = selected?.selection.kind === 'collection'
        ? selections.get(selectionId ?? '')?.collection?.items.flatMap(candidate => changed.get(candidate.id) ?? []) ?? [] : [];
      const otherSide = side === 'current' ? 'previous' : 'current';
      const kind = selectionId && comparison.bounded[otherSide].state === 'absent' ? side === 'current' ? 'added' : 'removed'
        : item ? changed.get(item.id) : collectionChanges.length
        ? collectionChanges.every(change => change === collectionChanges[0]) ? collectionChanges[0] : 'mixed' as const : undefined;
      const routine = item?.selection.type === 'routine' ? item.selection : undefined;
      const accessibleLabel = routine ? `${routine.owner.kind === 'program' ? 'Program' : 'AOI'} ${routine.owner.name} / ${routine.entry.name}` : node.accessibleLabel;
      const key = pair ? JSON.stringify(['entry', selectionId]) : node.key;
      return { ...node, key, accessibleLabel, selectionId, children: visit(node.children ?? []), ...(kind ? { change: { kind } } : {}) };
    });
    const unavailablePaths = new Set(revision.diagnostics.filter(issue => issue.code === 'UNAVAILABLE_PREVIEW_ENTITY_IDENTITY').map(issue => issue.path));
    const unavailableEntries = revision.items.filter(item => item.selection.type === 'file' && unavailablePaths.has(item.path)).map(item => {
      const title = `Unnamed entry · ${item.path}`;
      selections.set(item.id, { id: item.id, title, [side]: item });
      return { key: item.id, selectionId: item.id, label: title, accessibleLabel: title, icon: 'tags' as const,
        notice: 'The exported name is unavailable. Use Raw to inspect this captured original.' };
    });
    return [...visit(organizer.tree), ...(unavailableEntries.length ? [{ key: 'unavailable-entries', label: 'Unavailable entries',
      icon: 'folder' as const, children: unavailableEntries }] : [])];
  };
  const navigationTree = mergeOrganizerOccurrences(build('current'), build('previous'), (current, old) => {
    const currentSelection = selections.get(current.selectionId ?? '');
    const oldSelection = selections.get(old.selectionId ?? '');
    if (currentSelection?.collection && oldSelection?.collection) selections.set(currentSelection.id, {
      ...currentSelection, collection: { ...currentSelection.collection, counterpartItems: oldSelection.collection.items },
    });
    current.change ??= old.change;
  });
  for (const [id, selection] of selections) {
    if (!selection.collection) continue;
    const membership = new Set([...selection.collection.items, ...selection.collection.counterpartItems ?? []].map(item => item.id));
    const changes = pairs.filter(pair => pair.previous && membership.has(pair.previous.id) || pair.current && membership.has(pair.current.id));
    selections.set(id, { ...selection, collection: { ...selection.collection, changes } });
  }
  return { navigationTree, selections, changedIds: new Set(changed.keys()) };
}

/** Use the Base entry identity to address the same selection across paired comparisons. */
export function buildSharedACDNavigation(comparison: BoundedCapturedComparison, navigation: ReturnType<typeof buildBoundedCapturedACDNavigation>) {
  const itemKey = ({ kind, path, name }: BoundedPreviewItem) => JSON.stringify([kind, path, name]);
  const before = new Map(comparison.bounded.previous.items.map(item => [item.id, itemKey(item)]));
  const baseKeys = new Set(before.values());
  const counterparts = new Map(comparison.subjects.flatMap(subject => subject.summary?.itemChanges.flatMap(change => {
    const key = change.previousId && before.get(change.previousId);
    return key && change.currentId ? [[change.currentId, key] as const] : [];
  }) ?? []));
  const ids = new Map<string, string>();
  const selections = new Map<string, IndexedACDSelection>();
  for (const selection of navigation.selections.values()) {
    const afterKey = selection.current && itemKey(selection.current);
    const baseKey = selection.previous ? itemKey(selection.previous)
      : selection.current && (counterparts.get(selection.current.id) ?? (afterKey && baseKeys.has(afterKey) ? afterKey : undefined));
    const key = selection.collection ? selection.id : JSON.stringify([baseKey ? 'base' : comparison.identity, baseKey ?? afterKey]);
    ids.set(selection.id, key);
    // Both sides may supply the same Base identity. Open the paired current entry when present.
    if (selection.current || !selections.has(key)) selections.set(key, selection);
  }
  const mapTree = (nodes: readonly OrganizerNode[]): OrganizerNode[] => nodes.map(node => {
    const selectionId = node.selectionId ? ids.get(node.selectionId) : undefined;
    return { ...node, key: selectionId ? JSON.stringify([selectionId, node.label]) : node.key,
      selectionId, children: node.children?.length ? mapTree(node.children) : node.children };
  });
  return { tree: mapTree(navigation.navigationTree), selections };
}
