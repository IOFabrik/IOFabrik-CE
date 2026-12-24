import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { toast } from 'sonner';
import {
  CancelSession, FinishRebuiltSession, FinishSession, GetProjectSession, PlanSessionRebuild, SaveSessionChoice, ShareSession, StartRestore,
} from '../../../../bindings/iofabrik/services/integrationsessionservice';
import { ACDRebuildPlan, type IntegrationSessionSnapshot, type OperationResult } from '../../../../bindings/iofabrik/services/models';
import { useRepo } from '../../../context';
import { reportClosedReview, showClosedReview } from '../../../domain/repo/lib/review-notice';
import { onEvent } from '../../../shared/runtime/events';
import { EXPLORER_PREVIEWS_INVALIDATED_EVENT } from '../../../shared/runtime/explorer-preview-events';

type CancelAction = 'draft' | 'restore' | 'saved' | 'without-acd' | 'ended';

interface IntegrationSessionContextValue {
  enabled: boolean;
  session: IntegrationSessionSnapshot | null;
  readError: string;
  isBusy: boolean;
  isSaveBlocked: boolean;
  continueSync: () => Promise<OperationResult | null>;
  /** Lists the projects that need a new ACD before the review is saved. */
  planRebuild: (...choices: string[]) => Promise<ACDRebuildPlan>;
  /** Also saves the ACDs that the engineer verified, if there are any. */
  finishReview: (choices: string[], verified?: string[]) => Promise<OperationResult | null>;
  cancelReview: (action: CancelAction, ...choices: string[]) => Promise<OperationResult | null>;
  saveChoice: (revision: string, path: string, choice: string, previous: string) => Promise<OperationResult | null>;
  startRestore: (commitHash: string) => Promise<boolean>;
  refresh: () => Promise<void>;
  reviewOpen: boolean;
  openReview: () => void;
  closeReview: () => void;
  sync: () => Promise<OperationResult | null>;
}

const NO_SESSION: IntegrationSessionContextValue = {
  enabled: false,
  session: null,
  readError: '',
  isBusy: false,
  isSaveBlocked: false,
  continueSync: async () => null,
  planRebuild: async () => new ACDRebuildPlan(),
  finishReview: async () => null,
  cancelReview: async () => null,
  saveChoice: async () => null,
  startRestore: async () => false,
  refresh: async () => {},
  reviewOpen: false,
  openReview: () => {},
  closeReview: () => {},
  sync: async () => null,
};

const IntegrationSessionContext = createContext<IntegrationSessionContextValue>(NO_SESSION);

export function IntegrationSessionProvider({ children }: { children: ReactNode }): JSX.Element {
  const { repoPath: project, repoInfo, refreshAll, initialProjectData, syncRepo, dismissSyncProgress } = useRepo();
  const repoPath = repoInfo?.isRepo === false ? null : project;
  const [session, setSession] = useState<IntegrationSessionSnapshot | null>(null);
  const [readError, setReadError] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [openId, setOpenId] = useState('');
  const current = useRef<IntegrationSessionSnapshot | null>(null);
  const generation = useRef(0);
  const owner = useRef(repoPath);
  const inFlight = useRef<object>();
  const openReview = useCallback(() => setOpenId(current.current?.sessionId || ''), []);
  const closeReview = useCallback(() => setOpenId(''), []);

  const install = useCallback((next: IntegrationSessionSnapshot | null) => {
    if (next && !next.sessionId && next.error) {
      setReadError(next.error);
      return;
    }
    if (current.current?.sessionId !== next?.sessionId) setOpenId('');
    current.current = next;
    setSession(next);
    setReadError('');
  }, []);

  useLayoutEffect(() => {
    owner.current = repoPath;
    generation.current++;
    inFlight.current = undefined;
    setIsBusy(false);
    install(null);
    if (initialProjectData?.path === repoPath) install(initialProjectData.session);
  }, [initialProjectData, repoPath, install]);

  // A read belongs to exactly one project and one refresh. An event is only
  // an invitation to read again, since another window may already have moved on.
  const refresh = useCallback(async () => {
    if (!repoPath || owner.current !== repoPath) return;
    const requested = ++generation.current;
    const previous = current.current;
    try {
      const next = await GetProjectSession(repoPath);
      // Closing a draft can trigger a newer, empty read before this reply arrives.
      if (owner.current === repoPath && (!current.current || current.current === previous)) reportClosedReview(next);
      if (requested !== generation.current) return;
      install(next.sessionId || next.error ? next : null);
    } catch {
      if (requested === generation.current) {
        setReadError('Could not confirm the project review. Refresh the review before continuing.');
      }
    }
  }, [repoPath, install]);

  useEffect(() => {
    if (!repoPath) return;
    const recheck = () => { if (!inFlight.current) void refresh(); };
    const unsubscribe = onEvent('integrationSession:changed', recheck);
    window.addEventListener('focus', recheck);
    recheck();
    return () => {
      window.removeEventListener('focus', recheck);
      unsubscribe();
    };
  }, [repoPath, refresh]);

  const run = useCallback(async (
    action: (id: string) => Promise<OperationResult>, changesProject: boolean,
  ): Promise<OperationResult | null> => {
    if (!repoPath || owner.current !== repoPath || session !== current.current || inFlight.current || readError) return null;
    const request = {};
    inFlight.current = request;
    generation.current++;
    setIsBusy(true);
    let result: OperationResult | null = null;
    try {
      result = await action(session?.sessionId || '').catch(() => null);
      if (inFlight.current !== request) return null;
      if (changesProject) {
        window.dispatchEvent(new CustomEvent(EXPLORER_PREVIEWS_INVALIDATED_EVENT, { detail: { repoPath } }));
        await refreshAll();
      }
      return result;
    } catch {
      return null;
    } finally {
      // A missing reply can follow a completed write. Never replay it.
      if (inFlight.current === request) {
        await refresh();
        if (inFlight.current === request) {
          if (session?.cancelAction === 'draft' && !current.current && result?.error && !result.success) {
            showClosedReview(result.error);
          }
          inFlight.current = undefined;
          setIsBusy(false);
        }
      }
    }
  }, [repoPath, session, refresh, refreshAll, readError]);

  const continueSync = useCallback(async () => session?.canShare ? run(ShareSession, true) : null, [session, run]);
  const sessionId = session?.sessionId ?? '';
  const planRebuild = useCallback((...choices: string[]): Promise<ACDRebuildPlan> =>
    Promise.resolve(PlanSessionRebuild(sessionId, ...choices)).catch(() => new ACDRebuildPlan({
      error: 'Could not check whether a project needs a new ACD. Refresh the review and try again.',
    })), [sessionId]);
  const finishReview = useCallback(async (choices: string[], verified: string[] = []) => session?.canFinish
    ? run(id => verified.length ? FinishRebuiltSession(id, verified, ...choices) : FinishSession(id, ...choices), true) : null, [session, run]);
  const cancelReview = useCallback(async (action: CancelAction, ...choices: string[]) =>
    session?.cancelAction === action || action === 'without-acd' && session?.unsavedAcds
      ? run(id => CancelSession(id, action, ...choices), true) : null, [session, run]);
  const saveChoice = useCallback(async (revision: string, path: string, choice: string, previous: string) =>
    session?.canChoose ? run(id => SaveSessionChoice(id, revision, path, choice, previous), false) : null, [session, run]);

  const startRestore = useCallback(async (commitHash: string) => {
    if (!repoPath || session) return false;
    const result = await run(() => StartRestore(repoPath, commitHash), false);
    if (owner.current !== repoPath) return false;
    if (result && !result.success) {
      toast.error(result.error || 'Could not open the restore. Refresh the project before trying again.');
      return false;
    }
    if (current.current?.updateKind === 'restore' && current.current.restoreOid === commitHash) {
      openReview();
      return true;
    }
    if (result?.success && !current.current) {
      toast.info(result.message);
      return true;
    }
    toast.error('Could not confirm the selected save. Refresh the project and check the open review.');
    return false;
  }, [repoPath, session, run, openReview]);

  const sync = useCallback(async (): Promise<OperationResult | null> => {
    if (session) {
      // Connecting an interrupted first publication still needs confirmation.
      if (session.canShare && session.destinationOid && !readError) {
        const result = await continueSync();
        if (!result?.success && current.current?.sessionId === session.sessionId) openReview();
        return result;
      }
      openReview();
      return null;
    }
    if (!repoPath || owner.current !== repoPath) return null;
    if (readError) {
      await refresh();
      return null;
    }
    const completed = await syncRepo().catch(() => false);
    await refresh();
    if (!completed && owner.current === repoPath && current.current) {
      dismissSyncProgress();
      openReview();
    }
    return null;
  }, [session, repoPath, readError, continueSync, openReview, syncRepo, dismissSyncProgress, refresh]);

  const value = useMemo<IntegrationSessionContextValue>(() => ({
    enabled: Boolean(repoPath),
    session,
    readError,
    isBusy,
    isSaveBlocked: Boolean(session?.blocksSave || readError || isBusy),
    reviewOpen: Boolean(openId && session?.sessionId === openId),
    openReview, closeReview, sync, startRestore, continueSync, planRebuild, finishReview, cancelReview, saveChoice, refresh,
  }), [repoPath, session, readError, isBusy, openId, openReview, closeReview, sync, startRestore, continueSync,
    planRebuild, finishReview, cancelReview, saveChoice, refresh]);

  return <IntegrationSessionContext.Provider value={value}>{children}</IntegrationSessionContext.Provider>;
}

export function useIntegrationSession(): IntegrationSessionContextValue {
  return useContext(IntegrationSessionContext);
}
