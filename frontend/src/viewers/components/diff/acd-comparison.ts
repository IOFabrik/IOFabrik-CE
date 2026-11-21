import type { ACDComparisonFileDiff, ACDComparisonRevision } from '../../../../bindings/iofabrik/services/models';

export interface CapturedACDContextSource { side: 'previous' | 'current'; path: string }
export type ACDRawSelection = string | CapturedACDContextSource;

/** Immutable captured transport shared by Pretty and exact Raw views. */
export interface CapturedACDRevision {
  metadata: Omit<ACDComparisonRevision, 'files'>;
  original(path: string): Uint8Array | undefined;
}
export interface CapturedACDSubject {
  id: string;
  record: ACDComparisonFileDiff;
  problem?: string;
}
export interface CapturedACDComparison {
  identity: string;
  previous: CapturedACDRevision;
  current: CapturedACDRevision;
  subjects: readonly CapturedACDSubject[];
  rawSubjects: readonly CapturedACDSubject[];
}

function decode(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), value => value.charCodeAt(0));
}

export function capturedOriginal(comparison: Pick<CapturedACDComparison, 'previous' | 'current'>, subject: CapturedACDSubject, side: 'previous' | 'current'): Uint8Array | undefined {
  const record = side === 'previous' ? subject.record.oldRevision : subject.record.newRevision;
  if (record.state === 'absent') return;
  const original = comparison[side].original(record.path);
  if (original !== undefined) return original;
  // Only the backend's exact physical Git path supplies a fallback, including invalid UTF-8.
  const base64 = side === 'previous' ? subject.record.oldContentBase64 : subject.record.newContentBase64;
  return typeof base64 === 'string' && (base64 !== '' || record.state === 'present') ? decode(base64) : undefined;
}
