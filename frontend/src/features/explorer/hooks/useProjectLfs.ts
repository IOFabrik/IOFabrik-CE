import { useEffect, useMemo, useRef, useState } from 'react';
import type { LFSLock } from '../../../../bindings/iofabrik/services/models';
import { LFSLocks, LFSLsFiles } from '../../../../bindings/iofabrik/services/lfsservice';

// The server lists the locks of the whole project, so a folder change within this time needs no new request.
const LOCKS_FRESH_MS = 30_000;

export interface FolderLfs {
  /** Names of the files in the folder that belong in Git LFS. */
  files: Set<string>;
  locks: Record<string, Pick<LFSLock, 'owner' | 'own'>>;
}

/**
 * Git LFS files and locks of one folder. Both lists cover the whole project and
 * stay on screen until a newer one arrives. A failed read keeps the last list.
 *
 * @param folder Path of the folder within the project, with "/" between its parts.
 * @param projectState Changes when the files of the project can have changed.
 * @param locksRevision Changes when the user changed a lock or asked for a refresh.
 */
export function useProjectLfs(repoPath: string | null, folder: string, projectState: unknown, locksRevision: number): FolderLfs {
  const [files, setFiles] = useState<{ repoPath: string; paths: string[] }>();
  const [locks, setLocks] = useState<{ repoPath: string; list: LFSLock[] }>();

  useEffect(() => {
    if (!repoPath) return;
    let current = true;
    LFSLsFiles(repoPath)
      .then(paths => { if (current) setFiles({ repoPath, paths: paths ?? [] }); })
      .catch(() => {}); // Git LFS can be missing. The files then have no badge.
    return () => { current = false; };
  }, [repoPath, projectState]);

  const lastRead = useRef({ key: '', time: 0 });
  useEffect(() => {
    if (!repoPath) return;
    const read = { key: JSON.stringify([repoPath, locksRevision]), time: Date.now() };
    if (read.key === lastRead.current.key && read.time - lastRead.current.time < LOCKS_FRESH_MS) return;
    lastRead.current = read;
    LFSLocks(repoPath)
      .then(list => { if (read === lastRead.current) setLocks({ repoPath, list: list ?? [] }); })
      .catch(() => { if (read === lastRead.current) lastRead.current = { ...read, time: 0 }; });
  }, [repoPath, folder, locksRevision]);

  return useMemo(() => {
    const nameInFolder = (path: string): string | undefined => {
      const end = path.lastIndexOf('/');
      return path.slice(0, Math.max(end, 0)) === folder ? path.slice(end + 1) : undefined;
    };
    const result: FolderLfs = { files: new Set(), locks: {} };
    for (const path of files?.repoPath === repoPath ? files!.paths : []) {
      const name = nameInFolder(path);
      if (name) result.files.add(name);
    }
    for (const lock of locks?.repoPath === repoPath ? locks!.list : []) {
      const name = nameInFolder(lock.path);
      if (name) result.locks[name] = { owner: lock.owner || 'another user', own: lock.own };
    }
    return result;
  }, [files, folder, locks, repoPath]);
}
