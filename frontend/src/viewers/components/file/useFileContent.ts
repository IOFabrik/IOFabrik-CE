import { useEffect, useState } from 'react';
import { useFileChange } from '../../../shared/runtime/file-changes';

interface FileContent<T> {
  data: T | null;
  error: string | null;
  isLoading: boolean;
}

/**
 * Reads a file for a viewer, and again when it changes on disk. The old content
 * stays until the new one is ready. Define the load function outside the component.
 */
export function useFileContent<T>(filePath: string, load: (filePath: string) => Promise<T>): FileContent<T> {
  const [state, setState] = useState<FileContent<T> & { filePath?: string }>({ data: null, error: null, isLoading: true });
  const [change, setChange] = useState(0);
  useFileChange(filePath, () => setChange(count => count + 1));

  useEffect(() => {
    let current = true;
    const finish = (data: T | null, error: string | null) => { if (current) setState({ filePath, data, error, isLoading: false }); };
    setState(shown => ({ filePath, data: shown.filePath === filePath ? shown.data : null, error: null, isLoading: true }));
    load(filePath).then(data => finish(data, null),
      error => finish(null, error instanceof Error ? error.message : 'Failed to load content'));
    return () => { current = false; };
  }, [filePath, load, change]);

  return state;
}
