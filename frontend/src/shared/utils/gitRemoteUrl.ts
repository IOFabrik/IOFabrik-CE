/**
 * Address of a repository in the browser, or an empty text if it has none.
 * It leaves out a user name or password that the remote URL contains.
 */
export function gitUrlToWebUrl(gitUrl: string): string {
  const address = gitUrl.trim().replace(/^[^@/\s]+@([^:/]+):(?!\/\/)\/?/, 'ssh://$1/');
  let url: URL;
  try { url = new URL(address); } catch { return ''; }
  const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
  if (url.protocol === 'ssh:') return `https://${url.hostname}${path}`;
  return /^https?:$/.test(url.protocol) ? url.origin + path : '';
}

/** Address of a folder on a branch. An empty folder is the top of the project. */
export function remoteFolderUrl(webUrl: string, branch: string, folder: string): string {
  const encode = (path: string) => path.split('/').map(encodeURIComponent).join('/');
  return folder ? `${webUrl}/tree/${encode(branch)}/${encode(folder)}` : webUrl;
}
