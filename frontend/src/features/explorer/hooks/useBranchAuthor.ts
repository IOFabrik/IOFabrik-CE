import { useEffect, useState } from 'react';
import { useRepo } from '../../../context';
import { GetUserProfile } from '../../../../bindings/iofabrik/services/settingsservice';

export function useBranchAuthor(repoPath = '') {
  const { gitIdentityRevision } = useRepo();
  const [author, setAuthor] = useState('');
  useEffect(() => {
    let current = true;
    setAuthor('');
    void GetUserProfile(repoPath).then(profile => {
      if (current) setAuthor(profile.email || profile.name);
    }).catch(() => {
      // Branch suggestions can use their default name when Git is unavailable.
    });
    return () => { current = false; };
  }, [repoPath, gitIdentityRevision]);
  return author;
}
