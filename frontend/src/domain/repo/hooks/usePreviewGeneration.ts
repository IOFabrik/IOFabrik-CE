import { useCallback, useEffect, useRef, useState } from 'react';
import type { OutOfDateACD } from '../../../../bindings/iofabrik/services/models';
import { findOutOfDateACD, getACDPreviewSourcePath } from '../preview-path';
import { FindRebuiltACD, GeneratePreview, GetOutOfDateACDs } from '../services/repo-commands';
import { onEvent } from '../../../shared/runtime/events';

export interface PreviewNotificationState {
  operationId: string;
  startedAt: number;
  filePath: string;
  repoPath: string;
  status: 'running' | 'success' | 'error';
  message: string;
  published?: boolean;
}

/**
 * Asks before the content of an ACD replaces project files that it may not contain.
 * Without `acd` and `rebuilt` the check failed, so the ACD can be out of date.
 */
export interface PreviewWarning {
  acd?: OutOfDateACD;
  /** The rebuilt ACD beside this one that the project files belong to. */
  rebuilt?: string;
  answer: (confirmed: boolean) => void;
}

export function usePreviewGeneration(repoPath: string | null, refreshAll: () => Promise<void>) {
  const [previewNotification, setPreviewNotification] = useState<PreviewNotificationState | null>(null);
  const [previewWarning, setPreviewWarning] = useState<PreviewWarning | null>(null);
  const previewRunningRef = useRef(false);
  const pendingAnswer = useRef<(confirmed: boolean) => void>();
  useEffect(() => () => pendingAnswer.current?.(false), [repoPath]);
  const dismissPreviewNotification = useCallback(() => {
    setPreviewNotification(current => current?.status === 'running' ? current : null);
  }, []);

  const generatePreview = useCallback(async (filePath: string): Promise<boolean> => {
    if (!repoPath || previewRunningRef.current) return false;
    previewRunningRef.current = true;
    // Closing the project answers no, also while the check still runs.
    const confirmed = await new Promise<boolean>(resolve => {
      pendingAnswer.current = resolve;
      // Ask the backend now, because the displayed mark can be older than the last save.
      void Promise.all([
        GetOutOfDateACDs(repoPath), FindRebuiltACD(repoPath, getACDPreviewSourcePath(filePath, repoPath) ?? ''),
      ]).then(([acds, rebuilt]) => ({ acd: findOutOfDateACD(acds, filePath, repoPath), rebuilt }), () => null).then(found => {
        if (pendingAnswer.current !== resolve) return;
        if (found && !found.acd && !found.rebuilt) resolve(true);
        else setPreviewWarning({ ...found, answer: resolve });
      });
    });
    pendingAnswer.current = undefined;
    setPreviewWarning(null);
    if (!confirmed) {
      previewRunningRef.current = false;
      return false;
    }
    const operationId = crypto.randomUUID();
    const initial: PreviewNotificationState = {
      operationId, startedAt: Date.now(), repoPath, filePath, status: 'running', message: 'Checking the project and preview tools…',
    };
    setPreviewNotification(initial);
    // Subscribe before invoking the backend, including fast validation failures.
    const unsubscribe = onEvent('preview-progress', ({ data }: { data: { operationId: string; message?: string } }) => {
      if (data.operationId !== operationId || !data.message) return;
      setPreviewNotification(current => current?.operationId === operationId && current.status === 'running'
        ? { ...current, message: data.message! } : current);
    });
    let success = false;
    let message = 'The preview did not finish. Select Generate preview to try again.';
    try {
      const generated = await GeneratePreview(repoPath, filePath, operationId);
      success = generated.success;
      message = success ? 'The preview is ready.' : generated.error || 'Check the selected ACD and try generating the preview again.';
    } catch {
      // The backend did not return a result. Keep the retry guidance.
    } finally {
      unsubscribe();
      const published = success;
      setPreviewNotification(current => current ? { ...current, published, message: 'Refreshing project files…' } : current);
      try {
        await refreshAll();
      } catch {
        message = success ? 'The preview was generated, but the project could not refresh. Refresh the project to see it.' : message;
        success = false;
      }
      previewRunningRef.current = false;
      setPreviewNotification({ ...initial, published, status: success ? 'success' : 'error', message });
    }
    return success;
  }, [repoPath, refreshAll]);

  return { previewNotification, dismissPreviewNotification, generatePreview, previewWarning };
}
