import type { FileStatusType } from '../../../shared/constants';
import type { BinarySidePayload } from '../../../viewers/registry/diff-registry';

export type ReviewTask = 'merge' | 'change-request' | 'sync' | 'merge-recovery';
export type ReviewSide = 'current' | 'incoming';

export interface ReviewSubject {
  id: string;
  kind: ReviewTask;
  title: string;
  description: string;
  currentBranch: string;
  incomingBranch: string;
  actionLabel: string;
  readOnly: boolean;
  requestUrl?: string;
  request?: { number: number; author: string; reviewDecision: string; updatedAt: string };
}

export type ReviewVersion = (
  | { state: 'present'; fingerprint: string; content?: string; binary?: BinarySidePayload; previewFiles?: Readonly<Record<string, string>> }
  | { state: 'absent'; fingerprint: string }
  | { state: 'unavailable'; error: string }
) & { ref?: string; path?: string; mode?: string };

export interface ReviewComparisonAvailability {
  prettyError?: string;
  rawError?: string;
}

export interface ReviewFile {
  id: string;
  path: string;
  previousPath?: string;
  branchPaths?: Partial<Record<ReviewSide, string>>;
  format: 'acd' | 'l5x' | 'text' | 'binary';
  status: FileStatusType;
  conflicted: boolean;
  base: ReviewVersion;
  current: ReviewVersion;
  incoming: ReviewVersion;
  merged?: ReviewVersion;
  comparisons?: Partial<Record<ReviewSide, ReviewComparisonAvailability>>;
}

export interface ReviewEvidence {
  revision: string;
  worktreeId?: string;
  repoPath?: string;
  files: readonly ReviewFile[];
  totalFileCount?: number;
  recovery?: { selectedFileId: string; choices: ReviewSession['choices'] };
}

export interface ReviewView {
  comparison: 'diff' | 'merged';
  mode: 'pretty' | 'raw';
  selection?: string | null;
  selectionTitle?: string;
  rawOpened: boolean;
  rawRequired?: boolean;
}

export interface ReviewSession {
  subject: ReviewSubject;
  evidence?: ReviewEvidence;
  selectedFileId: string | null;
  choices: Partial<Record<string, ReviewSide>>;
  view: ReviewView;
  checking: boolean;
  stale: boolean;
  error?: string;
  attempt: number;
}

export interface ReviewState {
  activeSubjectId: string | null;
  sessions: Partial<Record<string, ReviewSession>>;
}

export type ReviewAction =
  | { type: 'open'; subject: ReviewSubject }
  | { type: 'close' }
  | { type: 'discard'; subjectId: string; revision?: string }
  | { type: 'select-file'; fileId: string | null }
  | { type: 'set-view'; view: Partial<ReviewView>; subjectId?: string; file?: ReviewFile }
  | { type: 'mark-stale'; revision?: string }
  | { type: 'start'; subjectId: string; attempt: number }
  | { type: 'succeeded'; subjectId: string; attempt: number; evidence: ReviewEvidence }
  | { type: 'failed'; subjectId: string; attempt: number; error: string }
  | { type: 'choose'; side: ReviewSide; checked: boolean; subjectId?: string; file?: ReviewFile };

const initialView: ReviewView = { comparison: 'diff', mode: 'pretty', rawOpened: false };
export const initialReviewState: ReviewState = { activeSubjectId: null, sessions: {} };

type FileModeVersion = { state: string; mode?: string } | null | undefined;
const modeNames: Record<string, string> = { '100644': 'Regular file', '100755': 'Executable file', '120000': 'Symbolic link', '160000': 'Submodule' };

export function fileModeLabel(version: FileModeVersion): string | undefined {
  return version?.state === 'present' && version.mode ? modeNames[version.mode] : undefined;
}

export function fileModeChange(before: FileModeVersion, after: FileModeVersion): string | undefined {
  const from = fileModeLabel(before);
  const to = fileModeLabel(after);
  return from && to && from !== to ? `${from} → ${to}` : undefined;
}

// Git paths are dictionary keys, including names defined on Object.prototype.
const newChoices = (): ReviewSession['choices'] => Object.create(null);

export function canChooseReviewSide(file: ReviewFile, side: ReviewSide, rawOpened: boolean, rawRequired?: boolean): boolean {
  const version = file[side];
  if (!file.conflicted || version.state === 'unavailable') return false;
  if (file.format === 'binary') return version.state === 'absent' || version.binary !== undefined || Boolean(version.ref && version.fingerprint);
  const needsRaw = rawRequired ?? Object.values(file.comparisons ?? {}).some(panel => panel.prettyError && !panel.rawError);
  return rawOpened || !needsRaw;
}

export function reviewReducer(state: ReviewState, action: ReviewAction): ReviewState {
  const session = state.activeSubjectId ? state.sessions[state.activeSubjectId] : undefined;
  if (action.type === 'open' || action.type === 'close') {
    const next = action.type === 'open' ? action.subject : null;
    if (state.activeSubjectId === (next?.id ?? null)) return state;
    const sessions = { ...state.sessions };
    if (session?.checking) sessions[session.subject.id] = { ...session, checking: false };
    if (next && !sessions[next.id]) {
      sessions[next.id] = {
        subject: next,
        selectedFileId: null,
        choices: newChoices(),
        view: initialView,
        checking: false,
        stale: false,
        attempt: 0,
      };
    }
    return { activeSubjectId: next?.id ?? null, sessions };
  }
  if (action.type === 'discard') {
    const discarded = state.sessions[action.subjectId];
    if (!discarded || action.revision && discarded.evidence?.revision !== action.revision) return state;
    return {
      activeSubjectId: state.activeSubjectId === action.subjectId ? null : state.activeSubjectId,
      sessions: {
        ...state.sessions,
        // Keep the attempt number so a late capture cannot publish into a reopened session.
        [action.subjectId]: {
          subject: discarded.subject, attempt: discarded.attempt, selectedFileId: null,
          choices: newChoices(), view: initialView, checking: false, stale: false,
        },
      },
    };
  }
  if (!session) return state;

  const update = (next: ReviewSession): ReviewState => ({
    ...state,
    sessions: { ...state.sessions, [session.subject.id]: next },
  });
  const file = session.evidence?.files.find(candidate => candidate.id === session.selectedFileId);

  switch (action.type) {
    case 'select-file':
      if (action.fileId === session.selectedFileId) return state;
      if (action.fileId && !session.evidence?.files.some(candidate => candidate.id === action.fileId)) return state;
      return update({ ...session, selectedFileId: action.fileId, view: initialView });
    case 'set-view':
      if ((action.subjectId && action.subjectId !== session.subject.id) || (action.file && action.file !== file)) return state;
      return update({ ...session, view: { ...session.view, ...action.view } });
    case 'mark-stale':
      return session.evidence && !session.stale && (!action.revision || action.revision === session.evidence.revision)
        ? update({ ...session, stale: true, checking: Boolean(action.revision && session.checking),
          choices: session.subject.kind === 'merge' ? newChoices() : session.choices }) : state;
    case 'start':
      if (action.subjectId !== session.subject.id || action.attempt <= session.attempt) return state;
      return update({ ...session, attempt: action.attempt, checking: true, error: undefined });
    case 'succeeded': {
      if (!session.checking || action.subjectId !== session.subject.id || action.attempt !== session.attempt) return state;
      const sameCheckout = session.evidence?.worktreeId === action.evidence.worktreeId;
      // Each local merge preparation starts a new review, even for identical files.
      const reuseInputs = sameCheckout && session.subject.kind !== 'merge';
      const previousFiles = new Map(reuseInputs ? session.evidence?.files.map(previous => [previous.id, previous]) : []);
      const restored = session.evidence ? undefined : action.evidence.recovery;
      const choices = newChoices();
      for (const next of action.evidence.files) {
        const choice = restored?.choices[next.id] ?? session.choices[next.id];
        if ((choice === 'current' || choice === 'incoming')
          && (restored ? canChooseReviewSide(next, choice, false) : sameInputs(previousFiles.get(next.id), next))) {
          choices[next.id] = choice;
        }
      }
      const selection = action.evidence.files.find(next => next.id === (session.selectedFileId ?? restored?.selectedFileId));
      const inputsUnchanged = reuseInputs && selection !== undefined && sameInputs(file, selection);
      return update({
        ...session,
        evidence: action.evidence,
        selectedFileId: selection?.id ?? null,
        choices,
        view: sameCheckout && selection ? {
          ...session.view,
          rawOpened: inputsUnchanged && session.view.rawOpened,
          rawRequired: inputsUnchanged ? session.view.rawRequired : undefined,
        } : initialView,
        checking: false,
        stale: false,
        error: undefined,
      });
    }
    case 'failed':
      if (!session.checking || action.subjectId !== session.subject.id || action.attempt !== session.attempt) return state;
      return update({ ...session, stale: Boolean(session.evidence), checking: false, error: action.error });
    case 'choose': {
      if (!file || (action.subjectId && action.subjectId !== session.subject.id) || (action.file && action.file !== file)
        || session.checking || session.stale
        || !canChooseReviewSide(file, action.side, session.view.rawOpened, session.view.rawRequired)) return state;
      const selected = session.choices[file.id] === action.side;
      if (selected === action.checked) return state;
      const choices = Object.assign(newChoices(), session.choices);
      if (action.checked) choices[file.id] = action.side;
      else delete choices[file.id];
      return update({ ...session, choices });
    }
  }
}

function sameInputs(previous: ReviewFile | undefined, next: ReviewFile): boolean {
  return Boolean(previous?.conflicted && next.conflicted && previous.path === next.path
    && previous.previousPath === next.previousPath && previous.status === next.status
    && previous.branchPaths?.current === next.branchPaths?.current && previous.branchPaths?.incoming === next.branchPaths?.incoming
    // A controller's generated files may change without changing its own blob.
    && (next.format !== 'acd' || (previous.current.ref === next.current.ref && previous.incoming.ref === next.incoming.ref))
    && sameVersion(previous.base, next.base)
    && sameVersion(previous.current, next.current)
    && sameVersion(previous.incoming, next.incoming));
}

function sameVersion(first: ReviewVersion, second: ReviewVersion): boolean {
  return first.state !== 'unavailable' && second.state !== 'unavailable'
    && first.state === second.state && first.path === second.path && first.mode === second.mode && first.fingerprint === second.fingerprint;
}
