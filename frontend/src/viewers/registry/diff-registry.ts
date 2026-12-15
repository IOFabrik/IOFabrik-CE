import type { ComponentType, LazyExoticComponent } from 'react';
import type { ACDComparisonCapture, FileComparisonCapture } from '../../../bindings/iofabrik/services/models';
import type { OrganizerNode } from '../components/shared/l5x-organizer-model';

export type PlcDisplayMode = 'pretty' | 'raw';
export type PlcComparisonState = 'loading' | 'ready' | 'unavailable';

/** A workspace can own navigation for two comparisons of the same captured file. */
export interface SharedPlcNavigation {
  selection: string | null;
  onSelect: (id: string, label?: string) => void;
  onTreeChange: (tree: readonly OrganizerNode[]) => void;
}

/** Keeps the routine selected across an ACD comparison and a captured file preview. */
export interface ACDRoutineSelection {
  id?: string;
  onSelect: (id: string) => void;
}

/** Keeps the organizer routine selected in an L5X comparison and its merged preview. */
export interface L5XRoutineSelection {
  id?: string;
  onSelect: (id: string) => void;
}

export interface BinarySidePayload {
  readonly base64Data: string;
  readonly mimeType?: string;
  readonly size?: number;
}

export type DiffSide =
  | { kind: 'ref'; ref: string; path: string }
  | { kind: 'working'; absolutePath: string; path: string }
  | { kind: 'captured-binary'; path: string; identity: string; payload: BinarySidePayload }
  | { kind: 'missing'; path: string };

// Retain the comparison even when one file side is missing (add/delete).
export type TextDiffSource =
  | { kind: 'working' }
  | { kind: 'commit'; commit: string }
  | { kind: 'refs'; oldRef: string; newRef: string; exactCommits?: true };

export interface DiffRenderRequest {
  capture?: { kind: 'acd'; value: ACDComparisonCapture; readMode?: 'bytes' } | { kind: 'l5x'; value: FileComparisonCapture };
  displayMode?: PlcDisplayMode;
  onDisplayModeChange?: (mode: PlcDisplayMode) => void;
  sharedPlcNavigation?: SharedPlcNavigation;
  acdRoutineSelection?: ACDRoutineSelection;
  l5xRoutineSelection?: L5XRoutineSelection;
  onPrettyStateChange?: (state: PlcComparisonState) => void;
  onRawOpened?: () => void;
  /** Outer review ownership and activation; standalone comparisons are active by default. */
  reviewTabId?: string;
  isActive?: boolean;
  /** Skip shared content retention for comparisons owned by a single review. */
  cacheContents?: boolean;
  textDiffSource?: TextDiffSource;
  onRetryTextDiff?: () => void;
  repoPath?: string | null;
  filePath: string;
  oldSide?: DiffSide;
  newSide?: DiffSide;
  oldPath?: string;
  fileStatus?: string;
  fileDiff?: unknown;
  binary?: boolean;
  showHeader?: boolean;
}

export interface DiffViewerConfig {
  id: string;
  name: string;
  description?: string;
  component: ComponentType<DiffRenderRequest> | LazyExoticComponent<ComponentType<DiffRenderRequest>>;
  canHandle: (request: DiffRenderRequest) => boolean;
  priority?: number;
  builtIn?: boolean;
}

interface RegisteredDiffViewer extends DiffViewerConfig {
  _priority: number;
  _order: number;
}

let diffViewers: RegisteredDiffViewer[] = [];
let registrationCounter = 0;

export function registerDiffViewer(config: DiffViewerConfig): void {
  if (diffViewers.some((viewer) => viewer.id === config.id)) {
    throw new Error(`Diff viewer with id "${config.id}" is already registered`);
  }

  diffViewers.push({
    ...config,
    _priority: config.priority ?? 0,
    _order: registrationCounter++,
  });

  diffViewers.sort((a, b) => {
    if (a._priority === b._priority) {
      return a._order - b._order;
    }
    return b._priority - a._priority;
  });
}

export function resolveDiffViewer(request: DiffRenderRequest): DiffViewerConfig | undefined {
  return diffViewers.find((viewer) => viewer.canHandle(request));
}

export function getDiffViewerById(id: string): DiffViewerConfig | undefined {
  return diffViewers.find((viewer) => viewer.id === id);
}

export function getAllDiffViewers(): readonly DiffViewerConfig[] {
  return [...diffViewers];
}

export function clearDiffViewers(): void {
  diffViewers = [];
  registrationCounter = 0;
}
