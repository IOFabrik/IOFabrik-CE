export function isACDPreviewSourceName(name: string): boolean {
  return /^[^.\r\n]+\.acd$/i.test(name);
}

/** Match Explorer's disposable preview folders and keep the on-disk path spelling. */
export function getACDPreviewSourcePath(filePath: string, projectPath: string | null): string | undefined {
  if (!projectPath) return;
  const file = filePath.replace(/\\/g, '/');
  const root = projectPath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!file.toLowerCase().startsWith(root.toLowerCase() + '/')) return;
  const relative = file.slice(root.length + 1).replace(/^\/+/, '');
  const parts = relative.split('/');
  const name = parts.pop() ?? '';
  const invalidParent = parts.some(part => {
    const lower = part.toLowerCase();
    return !part || lower === '.' || lower === '..' || lower === '.git' || lower.endsWith('.preview');
  });
  if (isACDPreviewSourceName(name) && !invalidParent) return relative;
}
