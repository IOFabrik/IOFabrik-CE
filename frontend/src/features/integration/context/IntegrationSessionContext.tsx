/** IntegrationSessionContext mirrors Sync for the open project. */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  CancelSession,
  FinishSession,
  GetSessionConflicts,
  ListSessions,
  ShareSession,
} from '../../../../bindings/iofabrik/services/integrationsessionservice';
import type {
  ConflictQueueEntry,
  IntegrationSessionSnapshot,
  OperationResult,
  SessionConflictSnapshot,
} from '../../../../bindings/iofabrik/services/models';
import { useRepo } from '../../../context';
import { onEvent } from '../../../shared/runtime/events';
import { isVisibleSession, SESSION_NEEDS_DECISIONS } from '../session-state';
export { SESSION_NEEDS_DECISIONS } from '../session-state';
type CancelAction = 'draft' | 'restore' | 'saved' | 'ended';

interface IntegrationSessionContextValue {
  /** True when the session path is the active source of conflict decisions. */
  enabled: boolean;
  /** The review for the open project, or null when there isn't one. */
  session: IntegrationSessionSnapshot | null;
  /** Files this review is asking about. Empty unless it needs decisions. */
  entries: ConflictQueueEntry[];
  /** Set when the last scan failed. */
  error: string | null;
  /** True while a Sync review action is running. */
  isBusy: boolean;
  /** True while saving would interfere with the interrupted Sync. */
  isSaveBlocked: boolean;
  /** Finish sharing the resolved Sync result after confirmation. */
  continueSync: () => Promise<OperationResult | null>;
  /** Apply every choice and save the merge locally. */
  saveSyncReview: (...choices: string[]) => Promise<OperationResult | null>;
  /** Restore an unfinished merge, or close a completed Sync review and keep its saved work. */
  cancelSync: (action: CancelAction, ...choices: string[]) => Promise<OperationResult | null>;
  /** Re-read the review and its files from the backend. */
  refresh: () => Promise<void>;
  reviewOpen: boolean;
  openReview: () => void;
  closeReview: () => void;
  sync: () => Promise<OperationResult | null>;
}

const EMPTY_ENTRIES: ConflictQueueEntry[] = [];

/**
 * Without a provider there is no review, so surfaces that read this render
 * nothing rather than crashing the view that hosts them.
 */
const NO_SESSION: IntegrationSessionContextValue = {
  enabled: false,
  session: null,
  entries: EMPTY_ENTRIES,
  error: null,
  isBusy: false,
  isSaveBlocked: false,
  continueSync: async () => null,
  saveSyncReview: async () => null,
  cancelSync: async () => null,
  refresh: async () => {},
  reviewOpen: false,
  openReview: () => {},
  closeReview: () => {},
  sync: async () => null,
};

const IntegrationSessionContext = createContext<IntegrationSessionContextValue>(NO_SESSION);

interface IntegrationSessionProviderProps {
  children: ReactNode;
}

export function IntegrationSessionProvider({ children }: IntegrationSessionProviderProps): JSX.Element {
  const { repoPath, refreshAll, initialProjectData, syncRepo, dismissSyncProgress } = useRepo();
  const enabled = Boolean(repoPath);

  const [session, setSession] = useState<IntegrationSessionSnapshot | null>(null);
  const [conflicts, setConflicts] = useState<SessionConflictSnapshot | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [openId, setOpenId] = useState('');
  const inFlight = useRef('');
  const openReview = useCallback(() => setOpenId(sessionIdRef.current), []);
  const closeReview = useCallback(() => setOpenId(''), []);

  // Event handlers need the session identity as it is now, not as it was when
  // the handler was created.
  const sessionIdRef = useRef('');
  const scannedAtRef = useRef(0);
  const activeRepoPathRef = useRef('');
  const latestRepoPathRef = useRef(repoPath);
  const refreshGenerationRef = useRef(0);
  latestRepoPathRef.current = repoPath;

  const applySession = useCallback((
    incoming: IntegrationSessionSnapshot | null,
    ownerRepoPath = '',
  ): void => {
    const current = incoming && isVisibleSession(incoming) ? incoming : null;

    if (current?.sessionId !== sessionIdRef.current) {
      setOpenId('');
      sessionIdRef.current = current?.sessionId ?? '';
      scannedAtRef.current = 0;
      setConflicts(null);
    }
    activeRepoPathRef.current = current ? ownerRepoPath : '';
    setSession(current);
  }, []);

  /**
   * Applies a scan if it belongs to the review we are showing and is newer than
   * the one already held, which drops late and duplicated events without
   * needing to know which call or event produced them.
   */
  const applyConflicts = useCallback((incoming: SessionConflictSnapshot | null): void => {
    if (!incoming?.sessionId || incoming.sessionId !== sessionIdRef.current) {
      return;
    }
    if (incoming.scannedAt <= scannedAtRef.current) {
      return;
    }
    scannedAtRef.current = incoming.scannedAt;
    setConflicts(incoming);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (latestRepoPathRef.current !== repoPath) {
      return;
    }
    const generation = ++refreshGenerationRef.current;
    if (!enabled || !repoPath) {
      applySession(null);
      return;
    }
    const requestedRepoPath = repoPath;
    if (activeRepoPathRef.current && activeRepoPathRef.current !== requestedRepoPath) {
      applySession(null);
    }

    try {
      const sessions = await ListSessions(repoPath);
      if (generation !== refreshGenerationRef.current || latestRepoPathRef.current !== requestedRepoPath) {
        return;
      }
      const current = sessions.find(isVisibleSession) ?? null;
      applySession(current, requestedRepoPath);

      if (current?.state === SESSION_NEEDS_DECISIONS) {
        const incoming = await GetSessionConflicts(current.sessionId);
        if (generation === refreshGenerationRef.current && latestRepoPathRef.current === requestedRepoPath) {
          applyConflicts(incoming);
        }
      }
    } catch {
      // The backend holds the authoritative state and any error worth showing
      // arrives on a snapshot, so a failed read needs no local handling.
    }
  }, [enabled, repoPath, applySession, applyConflicts]);

  useLayoutEffect(() => {
    setIsBusy(false);
    refreshGenerationRef.current += 1;
    if (initialProjectData?.path === repoPath) {
      // Install the already-read recovery before the first project paint.
      applySession(initialProjectData.session, repoPath ?? '');
      applyConflicts(initialProjectData.conflicts);
    } else {
      applySession(null);
    }
  }, [initialProjectData, repoPath, refresh, applySession, applyConflicts]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const unsubscribe = onEvent(
      'integrationSession:changed',
      (event: { data: IntegrationSessionSnapshot }) => {
        if (latestRepoPathRef.current !== repoPath) {
          return;
        }
        // A snapshot for a review we don't know about means a new one was
        // prepared, so re-read rather than guessing it belongs to this project.
        if (
          activeRepoPathRef.current === repoPath
          && event.data?.sessionId
          && event.data.sessionId === sessionIdRef.current
        ) {
          // An event is newer than a read started before it arrived.
          refreshGenerationRef.current += 1;
          applySession(event.data, repoPath);
          return;
        }
        void refresh();
      },
    );
    // A Sync can change between the opening read and subscribing.
    // Keep the snapshot visible while closing that observation gap.
    void refresh();
    // Other windows can finish or close the review without a local event.
    const recheck = () => { if (!inFlight.current) void refresh(); };
    window.addEventListener('focus', recheck);
    return () => {
      window.removeEventListener('focus', recheck);
      unsubscribe();
    };
  }, [enabled, repoPath, applySession, refresh]);

  const runSessionAction = useCallback(
    async (action: (sessionId: string) => Promise<OperationResult>): Promise<OperationResult | null> => {
      const sessionId = sessionIdRef.current;
      if (!sessionId || sessionId !== session?.sessionId || activeRepoPathRef.current !== repoPath || inFlight.current === sessionId) {
        return null;
      }

      inFlight.current = sessionId;
      setIsBusy(true);
      try {
        // A missing reply can follow a completed save, abort or publication.
        // Re-read both the project and its session without replaying the action.
        const result = await action(sessionId).catch(() => null);
        if ((!result || result.success) && latestRepoPathRef.current === repoPath) {
          await refreshAll();
        }
        return result;
      } catch {
        return null;
      } finally {
        if (inFlight.current === sessionId) inFlight.current = '';
        if (latestRepoPathRef.current === repoPath && !inFlight.current) {
          setIsBusy(false);
        }
        await refresh();
      }
    },
    [repoPath, refresh, refreshAll, session?.sessionId],
  );

  const continueSync = useCallback(() => runSessionAction(ShareSession), [runSessionAction]);

  const sync = useCallback(async (): Promise<OperationResult | null> => {
    if (session) {
      if (session.updateKind !== 'default-sync') return null;
      // Only a previously tracked branch has a reviewed remote revision.
      // Reconnecting an interrupted first publication needs confirmation.
      if (session.state === 'updated' && session.shareDestination && session.destinationOid) {
        const result = await continueSync();
        if (!result?.success && sessionIdRef.current === session.sessionId) openReview();
        return result;
      }
      openReview();
      return null;
    }
    const project = latestRepoPathRef.current;
    if (!await syncRepo() && project && project === latestRepoPathRef.current) {
      await refresh();
      if (project === latestRepoPathRef.current && sessionIdRef.current) {
        // The retained review owns the error and retry from here.
        dismissSyncProgress();
        openReview();
      }
    }
    return null;
  }, [session, continueSync, openReview, syncRepo, dismissSyncProgress, refresh]);

  const cancelSync = useCallback(
    (action: CancelAction, ...choices: string[]) => runSessionAction(id => CancelSession(id, action, ...choices)),
    [runSessionAction],
  );

  const saveSyncReview = useCallback(
    (...choices: string[]) => runSessionAction(id => FinishSession(id, ...choices)),
    [runSessionAction],
  );

  const value = useMemo<IntegrationSessionContextValue>(() => {
    const needsDecisions = session?.state === SESSION_NEEDS_DECISIONS;

    return {
      enabled,
      session,
      entries: needsDecisions && conflicts ? conflicts.entries : EMPTY_ENTRIES,
      error: conflicts?.error ? conflicts.error : null,
      isBusy,
      isSaveBlocked: Boolean(session),
      reviewOpen: Boolean(openId && session?.sessionId === openId),
      openReview,
      closeReview,
      sync,
      continueSync,
      saveSyncReview,
      cancelSync,
      refresh,
    };
  }, [
    enabled,
    session,
    conflicts,
    openId, openReview, closeReview, sync,
    isBusy,
    continueSync,
    saveSyncReview,
    cancelSync,
    refresh,
  ]);

  return (
    <IntegrationSessionContext.Provider value={value}>
      {children}
    </IntegrationSessionContext.Provider>
  );
}

export function useIntegrationSession(): IntegrationSessionContextValue {
  return useContext(IntegrationSessionContext);
}
