import type { OutOfDateACD } from '../../../bindings/iofabrik/services/models';

export function isACDPreviewSourceName(name: string): boolean {
  return /^[^.\r\n]+\.acd$/i.test(name);
}

/** Match the portable repository paths accepted by preview generation. */
export function isACDPreviewSourcePath(relative: string): boolean {
  const parts = relative.split('/');
  const last = parts.length - 1;
  if (!isACDPreviewSourceName(parts[last]) || /[\\:\0\r\n\t<>"|?*]/.test(relative)) return false;

  return parts.every((part, index) => {
    const lower = part.toLowerCase();
    const stem = lower.split('.', 1)[0];
    return part !== ''
      && !/[. ]$/.test(part)
      && lower !== '.git'
      && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(stem)
      && (index === last || !lower.endsWith('.preview'));
  });
}

/** Match Explorer's disposable preview folders and keep the on-disk path spelling. */
export function getACDPreviewSourcePath(filePath: string, projectPath: string | null): string | undefined {
  if (!projectPath) return;
  const file = filePath.replace(/\\/g, '/');
  const root = projectPath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!file.toLowerCase().startsWith(root.toLowerCase() + '/')) return;
  const relative = file.slice(root.length + 1);
  if (isACDPreviewSourcePath(relative)) return relative;
}

export function findOutOfDateACD(acds: readonly OutOfDateACD[], filePath: string, projectPath: string | null): OutOfDateACD | undefined {
  const project = getACDPreviewSourcePath(filePath, projectPath)?.toLowerCase();
  return project ? acds.find(acd => acd.project.toLowerCase() === project) : undefined;
}
