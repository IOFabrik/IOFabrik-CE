import { useCallback, useEffect, useState } from 'react';
import type { OutOfDateACD } from '../../../../bindings/iofabrik/services/models';
import { GetOutOfDateACDs } from '../services/repo-commands';

const none: readonly OutOfDateACD[] = [];

/** Tracks the ACD files that do not contain the saved project files, and the one that the engineer is rebuilding. */
export function useOutOfDateACDs(repoPath: string | null, status: unknown) {
  const [checked, setChecked] = useState<{ repoPath: string; acds: readonly OutOfDateACD[] }>();
  useEffect(() => {
    if (!repoPath || !status) return;
    let active = true;
    void GetOutOfDateACDs(repoPath).then(acds => {
      if (!active) return;
      // Keep the same list when nothing changed, so file rows do not render again.
      setChecked(previous => previous?.repoPath === repoPath && JSON.stringify(previous.acds) === JSON.stringify(acds)
        ? previous : { repoPath, acds });
    }).catch(() => {}); // Keep the last result. The next refresh checks again.
    return () => { active = false; };
  }, [repoPath, status]);
  const [rebuilding, setRebuilding] = useState<{ repoPath: string | null; project: string }>();
  const rebuildACD = useCallback((project: string | null) => setRebuilding(project ? { repoPath, project } : undefined), [repoPath]);
  return {
    outOfDateACDs: checked && checked.repoPath === repoPath ? checked.acds : none,
    rebuildingACD: rebuilding && rebuilding.repoPath === repoPath ? rebuilding.project : null,
    rebuildACD,
  };
}
