import { useCallback, useEffect, useRef, useState } from 'react';
import type { OutOfDateACD } from '../../../../bindings/iofabrik/services/models';
import { findOutOfDateACD } from '../preview-path';
import { GeneratePreview, GetOutOfDateACDs } from '../services/repo-commands';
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

/** Asks before the older content of an ACD replaces saved project files. */
export interface PreviewWarning {
  /** Null when the check failed, so the ACD can be out of date. */
  acd: OutOfDateACD | null;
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
    // Ask the backend now, because the displayed mark can be older than the last save.
    const acd = await GetOutOfDateACDs(repoPath).then(acds => findOutOfDateACD(acds, filePath, repoPath), () => null);
    if (acd !== undefined) {
      const confirmed = await new Promise<boolean>(resolve => {
        pendingAnswer.current = resolve;
        setPreviewWarning({ acd, answer: resolve });
      });
      pendingAnswer.current = undefined;
      setPreviewWarning(null);
      if (!confirmed) {
        previewRunningRef.current = false;
        return false;
      }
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
