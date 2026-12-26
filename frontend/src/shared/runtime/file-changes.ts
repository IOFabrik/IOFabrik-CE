import { useEffect, useRef } from 'react';
import { onEvent } from './events';

export interface FileChangeEvent {
  data?: { path?: string; eventType?: string; isDir?: boolean };
}

/** The file that changed on disk, with forward slashes. */
export function changedFile({ data }: FileChangeEvent): string | undefined {
  // Many programs save through a temporary file, which arrives as "create".
  return data?.path && !data.isDir && ['create', 'write', 'rename', 'remove'].includes(data.eventType ?? '')
    ? data.path.replace(/\\/g, '/') : undefined;
}

/** Calls the latest handler when this file changes on disk. */
export function useFileChange(absolutePath: string | undefined, onChange: () => void): void {
  const handler = useRef(onChange);
  handler.current = onChange;
  // Windows paths ignore letter case. A needless refresh on another system does no harm.
  const watched = absolutePath?.replace(/\\/g, '/').toLowerCase();
  useEffect(() => watched === undefined ? undefined : onEvent('files-changed', (event: FileChangeEvent) => {
    if (changedFile(event)?.toLowerCase() === watched) handler.current();
  }), [watched]);
}
