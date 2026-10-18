import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  GetProjectDefaultBranch,
  RefreshProjectDefaultBranch,
  SetProjectDefaultBranch,
  ClearProjectDefaultFallback,
} from '../../../../bindings/iofabrik/services/repositorysettingsservice';
import type { ProjectDefaultBranchResult } from '../../../../bindings/iofabrik/services/models';

export interface ProjectDefaultBranchPrompt {
  repoPath: string;
  originIdentity: string;
  choices: string[];
  effectiveBranch: string;
}

interface RepositorySession { path: string | null }
interface PendingSelection {
  session: RepositorySession;
  repoPath: string;
  originIdentity: string;
}

// State belongs to RepoContext. The session identity rejects late responses,
// including closing and reopening the same folder while a request is pending.
export function useProjectDefaultBranch(repoPath: string | null, sessionRef: MutableRefObject<RepositorySession>) {
  const [projectDefaultBranch, setProjectDefaultBranch] = useState<ProjectDefaultBranchResult | null>(null);
  const [projectDefaultBranchPrompt, setPrompt] = useState<ProjectDefaultBranchPrompt | null>(null);
  const [projectDefaultBranchError, setError] = useState('');
  const [isLoadingProjectDefaultBranch, setLoading] = useState(false);
  const [isSavingProjectDefaultBranch, setSaving] = useState(false);
  const pending = useRef<PendingSelection | null>(null);
  const loadingRequest = useRef(0);
  const selectionRequest = useRef(0);

  const cancelProjectDefaultBranchSelection = useCallback(() => {
    selectionRequest.current += 1;
    pending.current = null;
    setPrompt(null);
    setError('');
  }, []);

  const clearProjectDefaultBranch = useCallback(() => {
    loadingRequest.current += 1;
    cancelProjectDefaultBranchSelection();
    setProjectDefaultBranch(null);
    setLoading(false);
    setSaving(false);
  }, [cancelProjectDefaultBranchSelection]);

  useEffect(() => {
    clearProjectDefaultBranch();
    return () => { selectionRequest.current += 1; pending.current = null; };
  }, [repoPath, clearProjectDefaultBranch]);

  const refreshProjectDefaultBranch = useCallback(async (discover = false, pathOverride?: string): Promise<ProjectDefaultBranchResult | null> => {
    const session = sessionRef.current;
    const path = pathOverride || repoPath;
    if (!path || (!pathOverride && session.path !== path)) return null;
    const request = ++loadingRequest.current;
    setLoading(true);
    try {
      const result = await (discover ? RefreshProjectDefaultBranch(path) : GetProjectDefaultBranch(path));
      if (session !== sessionRef.current) return null;
      // A newer refresh may own the displayed state, but this invocation still
      // returns its locally validated result to the caller.
      if (request === loadingRequest.current && session.path === path) setProjectDefaultBranch(result);
      return result;
    } catch {
      if (session === sessionRef.current && request === loadingRequest.current) {
        if (session.path === path) setProjectDefaultBranch(null);
        setError('The default branch could not be checked. Try refreshing the project.');
      }
      return null;
    } finally {
      if (session === sessionRef.current && request === loadingRequest.current) setLoading(false);
    }
  }, [repoPath, sessionRef]);

  // Settings owns this dialog. No operation waits for or resumes from it.
  const chooseProjectDefaultBranch = useCallback(async (): Promise<void> => {
    const session = sessionRef.current;
    if (!repoPath || session.path !== repoPath) return;
    const request = ++selectionRequest.current;
    const result = await refreshProjectDefaultBranch();
    if (!result || session !== sessionRef.current || request !== selectionRequest.current || result.source === 'github') return;
    pending.current = { session, repoPath, originIdentity: result.originIdentity };
    setError('');
    setPrompt({ repoPath, originIdentity: result.originIdentity, choices: result.choices, effectiveBranch: result.fallbackBranch });
  }, [repoPath, sessionRef, refreshProjectDefaultBranch]);

  const submitProjectDefaultBranch = useCallback(async (branch: string): Promise<boolean> => {
    const selection = pending.current;
    if (!selection || selection.session !== sessionRef.current) return false;
    setSaving(true);
    setError('');
    try {
      const saved = await SetProjectDefaultBranch(selection.repoPath, branch, selection.originIdentity);
      if (selection !== pending.current || selection.session !== sessionRef.current) return false;
      if (!saved.success) {
        setError(saved.error || 'The default branch could not be saved. Try again.');
        return false;
      }
      const result = await refreshProjectDefaultBranch(false, selection.repoPath);
      if (selection !== pending.current || selection.session !== sessionRef.current) return false;
      if (result?.identity !== 'known') {
        setError('The selected branch is unavailable. Refresh and choose another branch.');
        return false;
      }
      pending.current = null;
      setPrompt(null);
      return true;
    } catch {
      if (selection === pending.current && selection.session === sessionRef.current) {
        setError('The default branch could not be saved. Try again.');
      }
      return false;
    } finally {
      if (selection.session === sessionRef.current) setSaving(false);
    }
  }, [sessionRef, refreshProjectDefaultBranch]);

  const clearProjectDefaultFallback = useCallback(async (): Promise<boolean> => {
    const session = sessionRef.current;
    if (!repoPath || session.path !== repoPath || !projectDefaultBranch) return false;
    setSaving(true);
    setError('');
    try {
      const result = await ClearProjectDefaultFallback(repoPath, projectDefaultBranch.originIdentity);
      if (session !== sessionRef.current) return false;
      if (!result.success) setError(result.error || 'The fallback could not be cleared. Try again.');
      await refreshProjectDefaultBranch();
      return result.success;
    } catch {
      if (session === sessionRef.current) setError('The fallback could not be cleared. Try again.');
      return false;
    } finally {
      if (session === sessionRef.current) setSaving(false);
    }
  }, [repoPath, sessionRef, refreshProjectDefaultBranch, projectDefaultBranch]);

  return useMemo(() => ({
    projectDefaultBranch, projectDefaultBranchPrompt, projectDefaultBranchError,
    isLoadingProjectDefaultBranch, isSavingProjectDefaultBranch,
    refreshProjectDefaultBranch, chooseProjectDefaultBranch,
    submitProjectDefaultBranch, cancelProjectDefaultBranchSelection, clearProjectDefaultFallback,
    clearProjectDefaultBranch,
  }), [projectDefaultBranch, projectDefaultBranchPrompt, projectDefaultBranchError,
    isLoadingProjectDefaultBranch, isSavingProjectDefaultBranch,
    refreshProjectDefaultBranch, chooseProjectDefaultBranch,
    submitProjectDefaultBranch, cancelProjectDefaultBranchSelection, clearProjectDefaultFallback,
    clearProjectDefaultBranch]);
}
