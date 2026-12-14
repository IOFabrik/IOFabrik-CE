import {
  ACDComparisonCapture,
  ACDComparisonRevision,
  ACDPreviewStatus,
  ComparisonSourceKind,
} from '../../../../bindings/iofabrik/services/models';
import { fixturePatch } from './review-patch';
import type { ReviewFile, ReviewVersion } from './review-state';

const emptyPreview: Readonly<Record<string, string>> = {};

function previewFiles(version: ReviewVersion): Readonly<Record<string, string>> {
  return version.state === 'present' ? version.previewFiles ?? emptyPreview : emptyPreview;
}

function sourceKind(state: ReviewVersion['state']): ComparisonSourceKind {
  if (state === 'present') return ComparisonSourceKind.ComparisonSourceFile;
  if (state === 'absent') return ComparisonSourceKind.ComparisonSourceAbsent;
  return ComparisonSourceKind.ComparisonSourceUnavailable;
}

export function makeReviewACDRevision(path: string, version: ReviewVersion): ACDComparisonRevision {
  const files = Object.entries(previewFiles(version)).map(([relativePath, content]) => {
    const bytes = new TextEncoder().encode(content);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { path: relativePath, size: bytes.length, contentBase64: btoa(binary) };
  });
  return new ACDComparisonRevision({
    state: version.state,
    sourceKind: sourceKind(version.state),
    sourcePath: path,
    previewPath: path.replace(/\.acd$/i, '.preview'),
    status: version.state === 'present' && version.previewFiles ? ACDPreviewStatus.ACDPreviewVerified : ACDPreviewStatus.ACDPreviewMissing,
    revision: version.state === 'unavailable' ? '' : version.fingerprint,
    error: version.state === 'unavailable' ? version.error : '',
    files,
  });
}

/** Use the native capture transport with the prototype's immutable fixture bytes. */
export function makeReviewACDCapture(file: ReviewFile, before: ReviewVersion, after: ReviewVersion, rawError?: string, prettyError?: string): ACDComparisonCapture {
  const oldRevision = makeReviewACDRevision(file.previousPath ?? file.path, before);
  const newRevision = makeReviewACDRevision(file.path, after);
  if (prettyError && newRevision.status === ACDPreviewStatus.ACDPreviewVerified) {
    newRevision.status = ACDPreviewStatus.ACDPreviewUnreadable;
    newRevision.error = prettyError;
  }
  const oldFiles = previewFiles(before);
  const newFiles = previewFiles(after);
  const error = rawError ?? (before.state === 'unavailable' ? before.error : after.state === 'unavailable' ? after.error : undefined);
  const hasRename = oldRevision.previewPath !== newRevision.previewPath;
  const paths = new Set([...Object.keys(oldFiles), ...Object.keys(newFiles)]);
  const fileDiffs = [...paths].flatMap(relativePath => {
    if (!relativePath.startsWith('RSLogix5000Content/')) return [];
    const previous = oldFiles[relativePath];
    const current = newFiles[relativePath];
    if (previous === current && !hasRename) return [];
    const oldPath = `${oldRevision.previewPath}/${relativePath}`;
    const newPath = `${newRevision.previewPath}/${relativePath}`;
    const status = previous === undefined ? 'added' : current === undefined ? 'deleted' : hasRename ? 'renamed' : 'modified';
    const path = status === 'deleted' ? oldPath : newPath;
    const record = { path, oldPath: hasRename ? oldPath : undefined, name: relativePath.split('/').pop() ?? relativePath, status };
    const oldState = previous !== undefined ? 'present' : before.state === 'unavailable' ? 'unavailable' : 'absent';
    const newState = current !== undefined ? 'present' : after.state === 'unavailable' ? 'unavailable' : 'absent';
    return [{
      file: record,
      oldRevision: { path: oldPath, state: oldState, sourceKind: sourceKind(oldState), revision: oldRevision.revision, content: '', error: '' },
      newRevision: { path: newPath, state: newState, sourceKind: sourceKind(newState), revision: newRevision.revision, content: '', error: '' },
      oldContentBase64: '',
      newContentBase64: '',
      fileDiff: {
        path, oldPath: record.oldPath, status, binary: false,
        rawDiff: error ? '' : fixturePatch(previous ?? '', current ?? ''),
        hasError: Boolean(error), error,
      },
    }];
  });
  return new ACDComparisonCapture({
    identity: JSON.stringify([oldRevision.sourcePath, oldRevision.revision, newRevision.sourcePath, newRevision.revision]),
    oldRevision, newRevision,
    files: fileDiffs.map(record => record.file),
    fileDiffs,
  });
}
