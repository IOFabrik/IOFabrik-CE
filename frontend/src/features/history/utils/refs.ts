// Graph refs retain their namespace so a tag or another remote cannot stand
// in for the identified local/origin default. Preserve exact branch names.
export function branchNameFromRef(ref: string): string | null {
  if (ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length);
  if (ref.startsWith('refs/remotes/origin/')) return ref.slice('refs/remotes/origin/'.length);
  return null;
}

export function displayRefName(ref: string, defaultBranch = ''): string {
  const name = ref.replace(/^refs\/(heads|remotes|tags)\//, '');
  return `${name}${defaultBranch && branchNameFromRef(ref) === defaultBranch ? ' (default)' : ''}`;
}
