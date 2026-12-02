import type { GitHubChangeRequestFile } from '../../../domain/repo/context/RepoContext.types';
import { isACDPreviewSourceName } from '../../../domain/repo/preview-path';

interface PreviewGroup {
  root: string;
  files: GitHubChangeRequestFile[];
}

function previewRoot(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const folders = path.split('/');
  if (!isACDPreviewSourceName(folders.pop() ?? '')) return undefined;
  if (folders.some((folder) => folder.toLowerCase().endsWith('.preview'))) return undefined;
  return `${path.slice(0, -4)}.preview`;
}

export function groupChangeRequestPreviewFiles(files: GitHubChangeRequestFile[], isPartial: boolean) {
  const previewsByACD = new Map<string, PreviewGroup>();
  const ordinaryFiles: GitHubChangeRequestFile[] = [];

  // A missing entry in a partial list could make a preview association ambiguous.
  if (isPartial) return { ordinaryFiles: files, previewsByACD };

  const acdByPreviewRoot = new Map<string, string | null>();
  for (const file of files) {
    const root = previewRoot(file.path);
    if (root) {
      const eligible = !file.previousPath && (file.status === 'added' || file.status === 'modified');
      acdByPreviewRoot.set(root, eligible && !acdByPreviewRoot.has(root) ? file.path : null);
    }
    const previousRoot = previewRoot(file.previousPath);
    if (previousRoot) acdByPreviewRoot.set(previousRoot, null);
  }

  for (const file of files) {
    let grouped = false;
    for (let slash = file.path.indexOf('/'); slash !== -1; slash = file.path.indexOf('/', slash + 1)) {
      const root = file.path.slice(0, slash);
      const owner = acdByPreviewRoot.get(root);
      if (!owner) continue;

      // Keep moves across preview boundaries visible in the ordinary file list.
      if (file.previousPath ? !file.previousPath.startsWith(`${root}/`) : file.status === 'renamed') break;

      const group = previewsByACD.get(owner);
      if (group) group.files.push(file);
      else previewsByACD.set(owner, { root, files: [file] });
      grouped = true;
      break;
    }

    if (!grouped) ordinaryFiles.push(file);
  }

  return { ordinaryFiles, previewsByACD };
}
