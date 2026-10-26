import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CheckCircle, XCircle } from "lucide-react";
import { ICON_SIZES } from "../constants";
import { Button } from "./button";
import { BlockingDialog, DialogContent, DialogTitle } from "./dialog";
import Spinner from "./Spinner";

const SYNC_MESSAGES = [
  "Getting your project in sync…",
  "Bringing the latest work together…",
  "A little teamwork behind the scenes…",
  "Still syncing. View logs for the details.",
];

interface ProgressModalProps {
  open: boolean;
  operationId: string;
  logs: string;
  result?: { success: boolean };
  onClose: () => void;
}

/** A blocking sync summary with optional live diagnostics. Key by operationId. */
function ProgressModal({ open, operationId, logs, result, onClose }: ProgressModalProps) {
  const [messageIndex, setMessageIndex] = useState(0);
  const [logsVisible, setLogsVisible] = useState(false);
  const retainSuccess = useRef(false);
  const followLogs = useRef(true);
  const logsRef = useRef<HTMLPreElement>(null);
  const titleId = useId();
  const logsId = `${titleId}-logs`;
  const running = result === undefined;

  useEffect(() => {
    setMessageIndex(0);
    setLogsVisible(false);
    retainSuccess.current = false;
    followLogs.current = true;
  }, [open, operationId]);

  useEffect(() => {
    if (!open || !running) return;

    const timer = setInterval(() => {
      setMessageIndex((index) => (index + 1) % SYNC_MESSAGES.length);
    }, 4000);
    return () => clearInterval(timer);
  }, [open, operationId, running]);

  useEffect(() => {
    if (!open || !result?.success) return;

    // Once a completed log is being read, hiding it must not dismiss the result.
    if (logsVisible) retainSuccess.current = true;
    if (retainSuccess.current) return;

    const timer = setTimeout(onClose, 800);
    return () => clearTimeout(timer);
  }, [open, operationId, result?.success, logsVisible, onClose]);

  useLayoutEffect(() => {
    if (open && logsVisible && followLogs.current && logsRef.current) {
      logsRef.current.scrollTop = logsRef.current.scrollHeight;
    }
  }, [open, logs, logsVisible]);

  const toggleLogs = useCallback(() => setLogsVisible((visible) => !visible), []);
  const trackLogScroll = useCallback(() => {
    const panel = logsRef.current;
    if (panel) {
      followLogs.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight <= 24;
    }
  }, []);

  const title = running ? "Syncing…" : result.success ? "Sync complete" : "Sync couldn’t finish";

  return (
    <BlockingDialog open={open}>
      <DialogContent
        size="md"
        overlayTone="emphasized"
        aria-labelledby={titleId}
        className="flex max-h-[calc(100dvh-2rem)] min-h-0 min-w-0 flex-col gap-4 overflow-y-auto p-6 shadow-2xl"
      >
        <div className="flex shrink-0 items-center gap-3">
          {running ? (
            <Spinner size={ICON_SIZES.md} className="shrink-0" />
          ) : result.success ? (
            <CheckCircle size={ICON_SIZES.md} className="shrink-0 text-green-600 dark:text-green-400" aria-hidden="true" />
          ) : (
            <XCircle size={ICON_SIZES.md} className="shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
          )}
          <DialogTitle id={titleId}>{title}</DialogTitle>
        </div>

        <p className="shrink-0 text-sm text-theme-secondary">
          {running
            ? SYNC_MESSAGES[messageIndex]
            : result.success
              ? "Your project is in sync."
              : "View logs for details."}
        </p>

        <pre
          ref={logsRef}
          id={logsId}
          role="region"
          aria-label="Sync logs"
          hidden={!logsVisible}
          tabIndex={logsVisible ? 0 : -1}
          onScroll={trackLogScroll}
          className="max-h-[min(50dvh,20rem)] min-h-0 min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-md bg-theme-muted p-3 font-mono text-xs text-theme-primary [overflow-wrap:anywhere]"
        >
          {logs || "Waiting for progress…"}
        </pre>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" onClick={toggleLogs} aria-expanded={logsVisible} aria-controls={logsId}>
            {logsVisible ? "Hide logs" : "View logs"}
          </Button>
          {!running && <Button onClick={onClose}>Close</Button>}
        </div>
      </DialogContent>
    </BlockingDialog>
  );
}

export default memo(ProgressModal);
