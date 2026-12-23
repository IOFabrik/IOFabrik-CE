import { useEffect, useState } from 'react';
import type { OutOfDateACD } from '../../../../bindings/iofabrik/services/models';
import { GetOutOfDateACDs } from '../services/repo-commands';

const none: readonly OutOfDateACD[] = [];

/** Lists the ACD files that do not contain the saved project files. Checks again after each status refresh. */
export function useOutOfDateACDs(repoPath: string | null, status: unknown): readonly OutOfDateACD[] {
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
  return checked && checked.repoPath === repoPath ? checked.acds : none;
}
