import type { CancellablePromise } from '@wailsio/runtime';

// Wails reports a backend failure after cancellation on a separate promise.
// The wrapper points back to the original call, even after its caller unwinds.
const previewReads = new WeakMap<Promise<unknown>, AbortSignal>();

export function bindPreviewRead<T>(call: CancellablePromise<T>, signal: AbortSignal) {
  previewReads.set(call, signal);
  return call.cancelOn(signal);
}

export function isCancelledPreviewRead(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'CancelledRejectionError'
    && 'promise' in reason && reason.promise instanceof Promise
    && previewReads.get(reason.promise)?.aborted === true
    && 'cause' in reason && reason.cause instanceof Error && reason.cause.name === 'RuntimeError';
}
