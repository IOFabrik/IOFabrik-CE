import type {
  AOIDiff,
  DataTypeMemberDiff,
  ProgramLocalTagDiff,
  ChangeKind,
  InstructionContext,
  NormalizedAOI,
  L5XDiff,
  NormalizedController,
  NormalizedDataType,
  NormalizedProgram,
  NormalizedRoutine,
  NormalizedRoutineType,
  NormalizedTag,
  RoutineDiff,
  TagDiff,
  TaskDiff,
  ParameterDiff,
  ProgramDiff,
  PlcDocument,
  ExplodedPreviewRevision,
  PlcSourceOrigin,
  PropertyChange,
} from 'ladder-visualizer';
import type { OrganizerNode } from '../../shared/l5x-organizer-model';
import type { TabData } from '../../file/l5x/useTabs';

export type L5XDiffNavigatorSectionKind = 'routines' | 'controller-tags' | 'program-tags' | 'program-local-tags' | 'metadata' | 'task' | 'parameter';
export type L5XDiffTabKind = 'routine' | 'controller-tags' | 'program-tags' | 'program-local-tags' | 'metadata' | 'task' | 'parameter' | 'navigation';
export type L5XDiffAggregateChangeKind = ChangeKind | 'mixed';

export interface L5XDiffNavigatorItem {
  id: string;
  semanticId: string;
  tabId: string;
  kind: L5XDiffTabKind;
  title: string;
  description?: string;
  badge?: string;
  changeKind: L5XDiffAggregateChangeKind;
}

export interface L5XDiffNavigatorSection {
  id: string;
  kind: L5XDiffNavigatorSectionKind;
  title: string;
  items: L5XDiffNavigatorItem[];
}

export interface L5XDiffTabDescriptor {
  id: string;
  semanticId: string;
  kind: L5XDiffTabKind;
  title: string;
  subtitle?: string;
}

/** Small presentation state may survive when an inactive captured model is released. */
export interface RoutineComparisonViewProps {
  fbdSheetIndexes?: Readonly<Partial<Record<'previous' | 'current', number>>>;
  onFbdSheetIndexChange?: (side: 'previous' | 'current', sheetIndex: number) => void;
}

interface L5XDiffEntityBase {
  kind: L5XDiffTabKind;
  semanticId: string;
  navigatorItemId: string;
  tab: L5XDiffTabDescriptor;
}

export type RoutineOwnerKind = 'program' | 'aoi';
export type RoutineOwner = NormalizedProgram | NormalizedAOI;

export interface L5XDiffRoutineEntity extends L5XDiffEntityBase {
  kind: 'routine';
  changeKind: ChangeKind;
  ownerKind: RoutineOwnerKind;
  ownerName: string;
  routineName: string;
  routineType: NormalizedRoutineType;
  oldOwner?: RoutineOwner;
  newOwner?: RoutineOwner;
  oldInstructionContext: InstructionContext;
  newInstructionContext: InstructionContext;
  oldRoutine?: NormalizedRoutine;
  newRoutine?: NormalizedRoutine;
  routineDiff: RoutineDiff;
  changedRungNumbers: number[];
}

export interface L5XDiffControllerTagsEntity extends L5XDiffEntityBase {
  kind: 'controller-tags';
  changeKind: L5XDiffAggregateChangeKind;
  title: string;
  oldTags: NormalizedTag[];
  newTags: NormalizedTag[];
  oldDataTypes: readonly NormalizedDataType[];
  newDataTypes: readonly NormalizedDataType[];
  changedTagDiffs: TagDiff[];
}

export interface L5XDiffProgramTagsEntity extends L5XDiffEntityBase {
  kind: 'program-tags';
  changeKind: L5XDiffAggregateChangeKind;
  title: string;
  programName: string;
  oldProgram?: NormalizedProgram;
  newProgram?: NormalizedProgram;
  oldTags: NormalizedTag[];
  newTags: NormalizedTag[];
  oldDataTypes: readonly NormalizedDataType[];
  newDataTypes: readonly NormalizedDataType[];
  changedTagDiffs: TagDiff[];
}

export interface L5XDiffLocalTagsEntity extends L5XDiffEntityBase {
  kind: 'program-local-tags';
  programName: string;
  oldProgram?: NormalizedProgram;
  newProgram?: NormalizedProgram;
  changeKind: L5XDiffAggregateChangeKind;
  changedLocalTagDiffs: ProgramLocalTagDiff[];
  oldDataTypes: NormalizedDataType[];
  newDataTypes: NormalizedDataType[];
}

export interface L5XDiffMetadataEntity extends L5XDiffEntityBase {
  kind: 'metadata';
  changeKind: ChangeKind;
  target: { kind: 'controller' } | { kind: 'program' | 'aoi' | 'data-type'; name: string } | { kind: 'module'; name: string; moduleId?: number };
  oldController?: NormalizedController;
  newController?: NormalizedController;
  oldValue?: object;
  newValue?: object;
  propertyChanges?: readonly PropertyChange[];
  memberDiffs?: DataTypeMemberDiff[];
  aoiDiff?: AOIDiff;
  programDiff?: ProgramDiff;
}

export interface L5XDiffTaskEntity extends L5XDiffEntityBase {
  kind: 'task';
  changeKind: ChangeKind;
  taskDiff: TaskDiff;
}

export interface L5XDiffParameterEntity extends L5XDiffEntityBase {
  kind: 'parameter';
  changeKind: ChangeKind;
  programName: string;
  oldProgram?: NormalizedProgram;
  newProgram?: NormalizedProgram;
  parameterDiff: ParameterDiff;
}

export type L5XDiffChangeEntity =
  | L5XDiffRoutineEntity
  | L5XDiffControllerTagsEntity
  | L5XDiffProgramTagsEntity
  | L5XDiffLocalTagsEntity
  | L5XDiffTaskEntity
  | L5XDiffParameterEntity
  | L5XDiffMetadataEntity;

export type L5XComparisonContext =
  | { state: 'available'; controller: NormalizedController; document?: PlcDocument; preview?: ExplodedPreviewRevision }
  | { state: 'absent' }
  | { state: 'unavailable'; reason: string };

/** References belong to one original revision; occurrence paths never establish correspondence. */
export interface L5XComparisonSelection {
  data: TabData;
  value: object;
  owner?: object;
  sourcePath?: string;
  origins: readonly PlcSourceOrigin[];
}

export interface L5XDiffNavigationEntity extends L5XDiffEntityBase {
  kind: 'navigation';
  oldSelection?: L5XComparisonSelection;
  newSelection?: L5XComparisonSelection;
  oldContext: L5XComparisonContext;
  newContext: L5XComparisonContext;
  pairing: 'matched' | 'old-only' | 'new-only' | 'uncertain';
  changes: L5XDiffChangeEntity[];
}

export type L5XDiffRenderableEntity = L5XDiffChangeEntity | L5XDiffNavigationEntity;

export interface L5XDiffUnsupportedChanges {
  hasUnsupportedRoutines: boolean;
}

export interface L5XDiffLayoutViewModel {
  diff: L5XDiff;
  oldController?: NormalizedController;
  newController?: NormalizedController;
  navigatorSections: L5XDiffNavigatorSection[];
  navigationTree?: OrganizerNode[];
  tabs: L5XDiffTabDescriptor[];
  entitiesByTabId: Record<string, L5XDiffRenderableEntity>;
  initialTabId: string | null;
  unsupportedChanges: L5XDiffUnsupportedChanges;
}

export interface BuildL5XDiffLayoutViewModelInput {
  oldController?: NormalizedController;
  newController?: NormalizedController;
  diff: L5XDiff;
  /** Distinct physical Git subjects may report changes to the same owner. */
  scope?: string;
}
