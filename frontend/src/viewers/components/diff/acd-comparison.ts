import { compareExplodedPreviews, openExplodedPreview, type ExplodedPreviewRevision, type GitPreviewFileChange, type PreviewFileSubject } from 'ladder-visualizer';
import type { ACDComparisonCapture, ACDComparisonFileDiff, ACDComparisonRevision } from '../../../../bindings/iofabrik/services/models';
import { relativePreviewPath } from './acd-comparison-path';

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
    if (metadataFile(path) || !path && metadataFile(oldPath) || oldPath === undefined && path === undefined) return [];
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
