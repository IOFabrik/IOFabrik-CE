import type { ACDComparisonCapture, ACDComparisonFileDiff } from '../../../../bindings/iofabrik/services/models';
import { isACDPreviewSourceName } from '../../../domain/repo/preview-path';

/** Paths here select a viewer. Backend capture separately validates repository ownership. */
export function acdComparisonPath(path: string): { previewRoot?: string; relative?: string } | undefined {
  const normalized = path.replace(/\\/g, '/'), parts = normalized.split('/');
  if (parts.some(part => part === '..' || part === '.' || part.toLowerCase() === '.git') || normalized.includes('\0')) return;
  const index = parts.findIndex(part => /\.preview$/i.test(part));
  if (index < 0) return isACDPreviewSourceName(parts[parts.length - 1] ?? '') ? {} : undefined;
  if (!isACDPreviewSourceName(parts[index].replace(/\.preview$/i, '.ACD')) || index === parts.length - 1) return;
  const relative = parts.slice(index + 1).join('/');
  if (!relative.startsWith('RSLogix5000Content/')) return;
  if (parts[parts.length - 1]?.toLowerCase() === '.gitattributes') return;
  return { previewRoot: parts.slice(0, index + 1).join('/'), relative };
}

export function relativePreviewPath(fullPath: string, previewRoot: string): string | undefined {
  // Keep the exact captured spelling and root. Another root's same-relative file is not this source.
  const prefix = `${previewRoot}/`;
  return fullPath.startsWith(prefix) ? fullPath.slice(prefix.length) : undefined;
}

const metadataFile = (path: string | undefined) => path?.toLowerCase() === 'manifest.json' || path?.split('/').pop()?.toLowerCase() === '.gitattributes';

/** Raw lists physical preview changes, excluding the binary project and preview metadata. */
export function acdRawPaths(capture: ACDComparisonCapture, record: ACDComparisonFileDiff) {
  const oldPath = relativePreviewPath(record.oldRevision.path, capture.oldRevision.previewPath);
  const path = relativePreviewPath(record.newRevision.path, capture.newRevision.previewPath);
  const content = (value: string | undefined) => value?.startsWith('RSLogix5000Content/') && !metadataFile(value);
  if (metadataFile(path) || !path && metadataFile(oldPath) || !content(path) && !content(oldPath)) return;
  return { oldPath, path };
}
