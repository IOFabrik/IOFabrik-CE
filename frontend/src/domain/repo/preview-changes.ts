import type { GitHubChangeRequestFile } from './context/RepoContext.types';
import { isACDPreviewSourcePath } from './preview-path';

interface PreviewGroup<T> {
  root: string;
  files: T[];
}

function previewRoot(path: string | undefined): string | undefined {
  if (path && isACDPreviewSourcePath(path)) return `${path.slice(0, -4)}.preview`;
  return undefined;
}

// Match acdpair.Owned. A Change Request can include unrelated work in the same folder.
function isGeneratedPreview(relative: string): boolean {
  return relative === 'manifest.json' || relative === '.gitattributes' || relative.startsWith('RSLogix5000Content/');
}

export function groupChangeRequestPreviews(files: GitHubChangeRequestFile[], isPartial = false) {
  return groupACDPreviewChanges(files, (file) => file.previousPath, isPartial, isGeneratedPreview);
}

export function groupACDPreviewChanges<T extends { path: string; status: string }>(
  files: T[],
  readPreviousPath: (file: T) => string | undefined,
  isPartial = false,
  owns?: (relative: string) => boolean,
) {
  const previewsByACD = new Map<string, PreviewGroup<T>>();
  const ordinaryFiles: T[] = [];

  // A missing entry in a partial list could make a preview association ambiguous.
  if (isPartial) return { ordinaryFiles: files, previewsByACD };

  const acdByPreviewRoot = new Map<string, string | null>();
  for (const file of files) {
    const root = previewRoot(file.path);
    const previousPath = readPreviousPath(file);
    if (root) {
      const eligible = !previousPath && (file.status === 'added' || file.status === 'modified' || file.status === 'untracked');
      acdByPreviewRoot.set(root, eligible && !acdByPreviewRoot.has(root) ? file.path : null);
    }
    const previousRoot = previewRoot(previousPath);
    if (previousRoot) acdByPreviewRoot.set(previousRoot, null);
  }

  for (const file of files) {
    let grouped = false;
    for (let slash = file.path.indexOf('/'); slash !== -1; slash = file.path.indexOf('/', slash + 1)) {
      const root = file.path.slice(0, slash);
      const owner = acdByPreviewRoot.get(root);
      if (!owner) continue;

      // Keep moves across preview boundaries visible in the ordinary file list.
      const previousPath = readPreviousPath(file);
      if (previousPath ? !previousPath.startsWith(`${root}/`) : file.status === 'renamed') break;
      if (owns && (!owns(file.path.slice(slash + 1)) || (previousPath && !owns(previousPath.slice(slash + 1))))) break;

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
