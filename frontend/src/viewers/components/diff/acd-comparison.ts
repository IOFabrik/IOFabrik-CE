import { compareExplodedPreviews, openExplodedPreview, type ExplodedPreviewRevision, type GitPreviewFileChange, type PreviewFileSubject } from 'ladder-visualizer';
import type { ACDComparisonCapture, ACDComparisonFileDiff, ACDComparisonRevision } from '../../../../bindings/iofabrik/services/models';
import { relativePreviewPath } from './acd-comparison-path';
import { buildL5XDiffLayoutViewModel } from './l5x-layout-diff/adapter';
import { buildComparisonOrganizer } from './l5x-layout-diff/comparison-organizer';
import type { L5XComparisonContext, L5XDiffChangeEntity } from './l5x-layout-diff/types';

export interface CapturedACDRevision {
  metadata: Omit<ACDComparisonRevision, 'files'>;
  preview?: ExplodedPreviewRevision;
  original(path: string): Uint8Array | undefined;
}
export interface CapturedACDSubject {
  id: string;
  record: ACDComparisonFileDiff;
  scoped?: PreviewFileSubject;
  problem?: string;
}
export interface CapturedACDComparison {
  identity: string;
  previous: CapturedACDRevision;
  current: CapturedACDRevision;
  subjects: readonly CapturedACDSubject[];
}

function decode(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), value => value.charCodeAt(0));
}

async function openRevision(revision: ACDComparisonRevision, signal: AbortSignal): Promise<CapturedACDRevision> {
  const { files, ...metadata } = revision;
  const bytes = new Map<string, Uint8Array>();
  for (const file of files) {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    const data = decode(file.contentBase64);
    if (bytes.has(file.path) || data.byteLength !== file.size) throw new Error('Invalid captured preview transport');
    bytes.set(file.path, data);
  }
  // Unavailable and absent contexts never become invented empty parser inputs.
  const preview = revision.state === 'present' && revision.status === 'verified'
    ? await openExplodedPreview({
      entries: files.map(file => ({ path: file.path, sizeBytes: file.size })),
      async readBytes(path) {
        const data = bytes.get(path);
        if (data === undefined) throw new Error('Captured preview file unavailable');
        return data;
      },
    }, { signal }) : undefined;
  // The public reader now owns immutable originals. Do not retain a duplicate delivery map.
  if (preview) bytes.clear();
  return {
    metadata, preview,
    original(path) {
      const relative = relativePreviewPath(path, metadata.previewPath);
      if (relative === undefined) return;
      return preview ? preview.readRaw(relative) : bytes.get(relative)?.slice();
    },
  };
}

const metadataFile = (path: string | undefined) => path?.toLowerCase() === 'manifest.json' || path?.split('/').pop()?.toLowerCase() === '.gitattributes';
const status = (value: string): GitPreviewFileChange['status'] | undefined => value === 'deleted' ? 'removed'
  : ['added', 'removed', 'modified', 'renamed', 'copied'].includes(value) ? value as GitPreviewFileChange['status'] : undefined;

/** Open the one complete captured pair and compute every Git subject before publishing the review. */
export async function openCapturedACDComparison(capture: ACDComparisonCapture, signal: AbortSignal): Promise<CapturedACDComparison> {
  if (capture.hasError) throw new Error('Captured comparison unavailable');
  const [previous, current] = await Promise.all([openRevision(capture.oldRevision, signal), openRevision(capture.newRevision, signal)]);
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  const entries = capture.fileDiffs.flatMap((record, index) => {
    const oldPath = relativePreviewPath(record.oldRevision.path, previous.metadata.previewPath);
    const path = relativePreviewPath(record.newRevision.path, current.metadata.previewPath);
    const contentFile = (value: string | undefined) => value?.startsWith('RSLogix5000Content/') && !metadataFile(value);
    if (metadataFile(path) || !path && metadataFile(oldPath) || !contentFile(path) && !contentFile(oldPath)) return [];
    const kind = status(record.file.status);
    const change = oldPath !== undefined && path !== undefined && kind ? {
      path, ...(oldPath !== path || record.file.oldPath ? { oldPath } : {}), status: kind,
    } : undefined;
    return [{ id: `${index}:${record.file.path}`, record, change }];
  });
  const changes = entries.flatMap(entry => entry.change ? [entry.change] : []);
  const comparison = previous.preview && current.preview && changes.length
    ? compareExplodedPreviews(previous.preview, current.preview, changes) : undefined;
  let position = 0;
  const subjects = entries.map(entry => {
    const scoped = entry.change ? comparison?.subjects[position++] : undefined;
    return { id: entry.id, record: entry.record, scoped,
      ...(!entry.change ? { problem: 'This file comparison is unavailable because its captured paths do not belong to both project contexts. Use Raw to inspect the original files.' }
        : !comparison ? { problem: 'A structured comparison is unavailable because a complete project context is missing. Use Raw to inspect the captured files.' } : {}),
    };
  });
  return { identity: capture.identity, previous, current, subjects };
}

export function capturedOriginal(comparison: CapturedACDComparison, subject: CapturedACDSubject, side: 'previous' | 'current'): Uint8Array | undefined {
  const record = side === 'previous' ? subject.record.oldRevision : subject.record.newRevision;
  if (record.state === 'absent') return;
  const original = comparison[side].original(record.path);
  if (original !== undefined) return original;
  // Only the backend's exact physical Git path supplies a fallback, including invalid UTF-8.
  const base64 = side === 'previous' ? subject.record.oldContentBase64 : subject.record.newContentBase64;
  return typeof base64 === 'string' && (base64 !== '' || record.state === 'present') ? decode(base64) : undefined;
}

function comparisonContext(side: CapturedACDRevision): L5XComparisonContext {
  if (side.metadata.state === 'absent') return { state: 'absent' };
  const document = side.preview?.parseResult.data;
  const controller = document?.resources.find(resource => resource.kind === 'controller')?.data;
  return controller ? { state: 'available', controller, document, preview: side.preview }
    : { state: 'unavailable', reason: 'The captured project context is unavailable. Use Raw to inspect the original files.' };
}

/** Organize already captured originals and comparison records without more parsing or comparison. */
export function buildCapturedACDNavigation(comparison: CapturedACDComparison) {
  const oldContext = comparisonContext(comparison.previous), newContext = comparisonContext(comparison.current);
  const subjectChanges = new Map<string, L5XDiffChangeEntity[]>(comparison.subjects.map(subject => {
    if (!subject.scoped?.typed) return [subject.id, []] as const;
    const model = buildL5XDiffLayoutViewModel({
      oldController: oldContext.state === 'available' ? oldContext.controller : undefined,
      newController: newContext.state === 'available' ? newContext.controller : undefined,
      diff: subject.scoped.typed, scope: subject.id,
    });
    return [subject.id, Object.values(model.entitiesByTabId).filter((entity): entity is L5XDiffChangeEntity => entity.kind !== 'navigation')] as const;
  }));
  const changes = [...subjectChanges.values()].flat();
  const organizer = buildComparisonOrganizer({ oldContext, newContext, changes,
    pairings: comparison.subjects.flatMap(subject => subject.scoped?.entries ?? []),
    correspondence: comparison.subjects.flatMap(subject => subject.scoped?.correspondence ?? []),
  });
  const subjectSelectionIds = new Map(comparison.subjects.map(subject => {
    const ids = new Set<string>();
    for (const [side, revision, path] of [
      ['old', comparison.previous, subject.record.oldRevision.path],
      ['new', comparison.current, subject.record.newRevision.path],
    ] as const) {
      const record = side === 'old' ? subject.record.oldRevision : subject.record.newRevision;
      // An absent physical Git side never borrows a same-relative file from another preview root.
      if (record.state === 'absent') continue;
      const relative = relativePreviewPath(path, revision.metadata.previewPath);
      if (relative === undefined) continue;
      const owners = revision.preview?.ownersOf(relative) ?? [];
      for (const owner of owners) for (const id of organizer.selectionIdsFor(side, owner.data)) ids.add(id);
      for (const routine of subject.scoped?.routines ?? []) {
        const original = side === 'old' ? routine.previous : routine.current;
        if (original) for (const id of organizer.selectionIdsFor(side, original.routine.data)) ids.add(id);
      }
    }
    return [subject.id, [...ids]] as const;
  }));
  const subjectEntities = new Map(comparison.subjects.map(subject => {
    const records = new Set((subjectChanges.get(subject.id) ?? []).map(change => change.tab));
    const entities = (subjectSelectionIds.get(subject.id) ?? []).map(id => organizer.entitiesByTabId[id])
      .filter(Boolean).map(entity => ({ ...entity, changes: entity.changes.filter(change => records.has(change.tab)) }));
    return [subject.id, entities] as const;
  }));
  return { ...organizer, subjectSelectionIds, subjectEntities };
}
