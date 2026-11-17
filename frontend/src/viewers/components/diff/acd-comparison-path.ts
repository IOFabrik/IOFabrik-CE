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
