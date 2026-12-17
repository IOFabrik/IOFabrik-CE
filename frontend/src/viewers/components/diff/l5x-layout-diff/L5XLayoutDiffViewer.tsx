import { memo, useState, useEffect, useLayoutEffect, useMemo, useCallback, type ReactNode, type ComponentProps } from 'react';
import {
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  type DocumentDiff,
  type NormalizedController,
} from 'ladder-visualizer';

import { useLayout } from '../../../../context/LayoutContext';
import { ICON_SIZES } from '../../../../shared/constants';
import { PlcTabBar } from '../../shared/PlcTabBar';
import { PropertiesDisclosure } from '../../shared/PropertiesDisclosure';
import L5XProjectOrganizer from '../../shared/L5XProjectOrganizer';
import L5XDocumentStatus from '../../shared/L5XDocumentStatus';
import { toL5XDocumentResult, type L5XDocumentResult } from '../../shared/l5x-document';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { RoutineDiffInspector } from './RoutineDiffInspector';
import { L5XDiffNavigator } from './L5XDiffNavigator';
import { EntityDiffInspector } from './EntityDiffInspector';
import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';
import type { L5XComparisonContext, L5XDiffNavigationEntity, L5XDiffRenderableEntity } from './types';
import { useDiffTabs } from './useDiffTabs';
import { buildComparisonOrganizer } from './comparison-organizer';
import { isFbdNavigation, NavigationComparisonInspector } from './NavigationComparisonInspector';
import type { L5XRoutineSelection, PlcComparisonState, SharedPlcNavigation } from '../../../registry/diff-registry';
import { organizerSelectionId, type OrganizerNode } from '../../shared/l5x-organizer-model';
import { PlcProblemState } from '../../shared/PlcProblemState';
import { Button } from '../../../../shared/ui/button';

type ComparisonOpenView = ComponentProps<typeof NavigationComparisonInspector>['onOpen'];

interface DiffBundle {
  comparison: DocumentDiff;
  diff: DocumentDiff['typed'] | null;
  oldDocument: L5XDocumentResult | null;
  newDocument: L5XDocumentResult | null;
  oldController?: NormalizedController;
  newController?: NormalizedController;
}

export interface L5XLayoutDiffViewerProps {
  comparison: DocumentDiff;
  captureIdentity: string;
  onParserNoticesChange?: (notices: ReactNode) => void;
  sharedNavigation?: SharedPlcNavigation;
  routineSelection?: L5XRoutineSelection;
  onPrettyStateChange?: (state: PlcComparisonState) => void;
  onShowRaw?: () => void;
  onRetry?: () => void;
}

function comparisonContext(revision: DocumentDiff['oldRevision'], result: L5XDocumentResult | null): L5XComparisonContext {
  if (revision.state === 'absent') return { state: 'absent' };
  if (result?.controller) return { state: 'available', controller: result.controller, document: result.data };
  return { state: 'unavailable', reason: revision.state === 'unavailable' ? revision.reason : 'This version has no supported project context. Use Raw to inspect its source.' };
}

function RenderEntityDetails({
  entity,
  isDarkMode,
  onOpen,
  compact,
  showDeveloperDetails,
  ...documents
}: {
  entity: L5XDiffRenderableEntity;
  isDarkMode: boolean;
  onOpen: ComparisonOpenView;
  compact: boolean;
  showDeveloperDetails: boolean;
} & SourceDocuments): JSX.Element {
  if (entity.kind === 'navigation') return <NavigationComparisonInspector entity={entity} isDarkMode={isDarkMode} onOpen={onOpen}
    compact={compact} showDeveloperDetails={showDeveloperDetails} />;
  if (entity.kind === 'routine') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {(!compact || showDeveloperDetails) && <PropertiesDisclosure>
          <div className={compact ? 'max-h-32 overflow-auto' : undefined}>
            <SourceAttributeComparison {...documents} oldValue={entity.oldRoutine} newValue={entity.newRoutine} />
          </div>
        </PropertiesDisclosure>}
        <div className="min-h-0 flex-1"><RoutineDiffInspector entity={entity} isDarkMode={isDarkMode} compact={compact} /></div>
      </div>
    );
  }

  return <EntityDiffInspector entity={entity} {...documents} />;
}

function buildL5XComparisonView(comparison: DocumentDiff) {
  const documentResult = (revision: DocumentDiff['oldRevision']) => revision.state === 'present'
    ? toL5XDocumentResult(revision.parseResult) : null;
  const oldDocument = documentResult(comparison.oldRevision), newDocument = documentResult(comparison.newRevision);
  const bundle: DiffBundle = { comparison, diff: comparison.typed ?? null, oldDocument, newDocument,
    oldController: oldDocument?.controller ?? undefined, newController: newDocument?.controller ?? undefined };
  if (!bundle.diff) return { bundle, viewModel: null };
  const model = buildL5XDiffLayoutViewModel({ oldController: bundle.oldController, newController: bundle.newController, diff: bundle.diff });
  const organizer = buildComparisonOrganizer({
    oldContext: comparisonContext(comparison.oldRevision, oldDocument),
    newContext: comparisonContext(comparison.newRevision, newDocument),
    changes: Object.values(model.entitiesByTabId).filter(entity => entity.kind !== 'navigation'),
    correspondence: model.diff.correspondence,
  });
  return { bundle, viewModel: { ...model, ...organizer } };
}

function L5XLayoutDiffViewer({ comparison, captureIdentity, onParserNoticesChange, sharedNavigation, routineSelection,
  onPrettyStateChange, onShowRaw, onRetry }: L5XLayoutDiffViewerProps): JSX.Element {
  const { theme, developerModeEnabled } = useLayout();
  const { bundle, viewModel } = useMemo(() => buildL5XComparisonView(comparison), [comparison]);
  const [showNavigator, setShowNavigator] = useState(true);
  const isShared = Boolean(sharedNavigation);
  const onTreeChange = sharedNavigation?.onTreeChange;
  const onSharedSelect = sharedNavigation?.onSelect;
  const sharedModel = useMemo(() => {
    if (!isShared || !viewModel) return;
    const sharedToNative = new Map<string, string>();
    const nativeToShared = new Map<string, string>();
    for (const entity of Object.values(viewModel.entitiesByTabId)) {
      const selected = entity.oldSelection ?? entity.newSelection;
      const data = selected?.data;
      const variant = data?.type === 'metadata' ? data.target.kind : data?.type === 'data-type' ? data.view : undefined;
      const key = JSON.stringify([entity.oldSelection?.sourcePath ? 'base' : captureIdentity,
        selected?.sourcePath ?? entity.tab.id, data?.type, variant]);
      sharedToNative.set(key, entity.tab.id);
      nativeToShared.set(entity.tab.id, key);
    }
    function sharedTree(nodes: readonly OrganizerNode[]): OrganizerNode[] {
      return nodes.map(node => {
        const selectionId = node.selectionId ? nativeToShared.get(node.selectionId) : undefined;
        return { ...node, key: selectionId ? JSON.stringify([selectionId, node.label]) : node.key,
          selectionId, children: node.children && sharedTree(node.children) };
      });
    }
    return { sharedToNative, nativeToShared, tree: sharedTree(viewModel.navigationTree) };
  }, [captureIdentity, isShared, viewModel]);
  const linkedId = sharedNavigation?.selection ? sharedModel?.sharedToNative.get(sharedNavigation.selection) : undefined;
  const reportRoutine = routineSelection?.onSelect;
  const requestedRoutine = routineSelection?.id;
  const rememberRoutine = !isShared && Boolean(routineSelection);
  const routineTabs = useMemo(() => {
    if (!rememberRoutine || !viewModel) return [];
    return Object.values(viewModel.entitiesByTabId).flatMap(entity => {
      if (entity.pairing === 'uncertain') return [];
      const data = (entity.newSelection ?? entity.oldSelection)?.data;
      const controller = entity.newSelection ? bundle.newController : bundle.oldController;
      if (!controller || data?.type !== 'routine' && data?.type !== 'aoi-routine') return [];
      const id = organizerSelectionId(controller, data);
      return id ? [{ id, tab: entity.tab }] : [];
    });
  }, [bundle, rememberRoutine, viewModel]);

  useEffect(() => {
    onTreeChange?.(sharedModel?.tree ?? []);
  }, [onTreeChange, sharedModel]);
  useEffect(() => {
    onPrettyStateChange?.(viewModel && !viewModel.unsupportedChanges.hasUnsupportedRoutines ? 'ready' : 'unavailable');
  }, [onPrettyStateChange, viewModel]);

  useEffect(() => {
    onParserNoticesChange?.(bundle ? <>
      <L5XDocumentStatus result={bundle.oldDocument} label="Previous version" />
      <L5XDocumentStatus result={bundle.newDocument} label="Current version" />
    </> : null);
    return () => onParserNoticesChange?.(null);
  }, [bundle, onParserNoticesChange]);

  const isDarkMode = useMemo(() => {
    if (theme === 'dark') {
      return true;
    }
    if (theme === 'light') {
      return false;
    }
    if (typeof document !== 'undefined') {
      return document.documentElement.classList.contains('dark');
    }
    return false;
  }, [theme]);

  const {
    tabs,
    activeTabId,
    openTab,
    closeTab,
    selectTab,
    pruneTabs,
  } = useDiffTabs(rememberRoutine ? undefined : captureIdentity);

  const toggleNavigator = useCallback(() => {
    setShowNavigator((previousState) => !previousState);
  }, []);

  useEffect(() => {
    if (!viewModel) {
      return;
    }

    pruneTabs(new Set(viewModel.tabs.map((tab) => tab.id)));
  }, [pruneTabs, viewModel]);

  // Restore the tab before the navigator can accept a newer selection.
  useLayoutEffect(() => {
    if (isShared) {
      const linked = linkedId ? viewModel?.entitiesByTabId[linkedId] : undefined;
      if (linked && activeTabId !== linkedId) openTab(linked.tab);
      return;
    }
    if (!viewModel || (activeTabId && viewModel.entitiesByTabId[activeTabId])) return;
    const restored = requestedRoutine ? routineTabs.filter(routine => routine.id === requestedRoutine) : [];
    if (restored.length === 1) {
      openTab(restored[0].tab);
      return;
    }
    // Keep a surviving tab after refresh. A source-only change has no default entry.
    const retained = tabs.find(tab => viewModel.entitiesByTabId[tab.id]);
    const initial = viewModel.initialTabId && viewModel.entitiesByTabId[viewModel.initialTabId]?.tab;
    if (retained && (activeTabId || initial)) openTab(retained);
    else if (initial) openTab(initial);
  }, [activeTabId, isShared, linkedId, openTab, requestedRoutine, routineTabs, tabs, viewModel]);

  useEffect(() => {
    if (!reportRoutine) return;
    const routine = routineTabs.find(entry => entry.tab.id === activeTabId);
    if (routine && routineTabs.filter(entry => entry.id === routine.id).length === 1) reportRoutine(routine.id);
  }, [activeTabId, reportRoutine, routineTabs]);

  const handleOpenItem = useCallback((tabId: string) => {
    if (!viewModel) {
      return;
    }

    const entity = viewModel.entitiesByTabId[tabId];
    if (!entity) {
      return;
    }

    const key = sharedModel?.nativeToShared.get(tabId);
    if (key && onSharedSelect) onSharedSelect(key, entity.tab.title);
    else openTab(entity.tab);
  }, [onSharedSelect, openTab, sharedModel, viewModel]);

  const handleOpenContext = useCallback<ComparisonOpenView>((data, _title, original, side) => {
    if (!viewModel || !original) return;
    const candidates = [...new Set((side ? [side] : ['old', 'new'] as const).flatMap(revision => viewModel.selectionIdsFor(revision, original)))];
    const matching = candidates.filter(id => {
      const entity = viewModel.entitiesByTabId[id];
      if (entity?.kind !== 'navigation') return false;
      return [entity.oldSelection, entity.newSelection].some(selection => !!selection && selection.value === original
        && selection.data.type === data.type && (data.type !== 'data-type' || selection.data.type === 'data-type' && selection.data.view === data.view)
        && (data.type !== 'metadata' || selection.data.type === 'metadata' && selection.data.target.kind === data.target.kind));
    });
    if (matching.length === 1) handleOpenItem(matching[0]);
  }, [handleOpenItem, viewModel]);

  const renderedTabId = isShared ? linkedId : activeTabId;
  const activeEntity = renderedTabId && viewModel ? viewModel.entitiesByTabId[renderedTabId] : undefined;
  // Keep opened FBD comparisons mounted so library sheet, view and viewport state survives tab switches.
  const fbdEntities = useMemo(() => tabs.map(tab => viewModel?.entitiesByTabId[tab.id]).filter(
    (entity): entity is L5XDiffNavigationEntity => !!entity && isFbdNavigation(entity),
  ), [tabs, viewModel]);
  const activeFbd = fbdEntities.some(entity => entity.tab.id === renderedTabId);

  if (!viewModel || !bundle) {
    if (onRetry || onShowRaw) return <PlcProblemState onShowRaw={onShowRaw} rawLabel="View Raw Diff"
      actions={onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Retry comparison</Button>}>
      <p>A structured comparison is unavailable.</p>
    </PlcProblemState>;
    return (
      <div className="flex h-full flex-col bg-theme-surface text-theme-secondary">
        <p className="p-4 text-sm">A structured comparison is unavailable. Use Raw to inspect the changes.</p>
      </div>
    );
  }

  const comparisonContents = <div className="relative flex-1 min-h-0 overflow-hidden">
    {fbdEntities.map(entity => <div key={entity.tab.id} className={entity.tab.id === renderedTabId ? 'h-full' : 'hidden'}>
      <RenderEntityDetails entity={entity} isDarkMode={isDarkMode} onOpen={handleOpenContext} compact={isShared}
        showDeveloperDetails={developerModeEnabled} oldDocument={bundle.oldDocument?.data ?? undefined} newDocument={bundle.newDocument?.data ?? undefined} />
    </div>)}
    {activeFbd ? null : activeEntity ? (
      <RenderEntityDetails key={activeEntity.tab.id} entity={activeEntity} isDarkMode={isDarkMode} onOpen={handleOpenContext} compact={isShared}
        showDeveloperDetails={developerModeEnabled} oldDocument={bundle.oldDocument?.data ?? undefined} newDocument={bundle.newDocument?.data ?? undefined} />
    ) : (
      <div className="flex h-full items-center justify-center bg-theme-surface px-4 text-theme-secondary">
        {isShared && sharedNavigation?.selection ? 'The selected entry is absent from this comparison.'
          : viewModel.initialTabId ? 'Select an entry in the navigator.' : 'No changes in supported comparisons. Show unchanged context or use Raw to inspect other content.'}
      </div>
    )}
  </div>;

  return (
    <div className="flex flex-col h-full min-h-0 bg-theme-surface">
      {viewModel.unsupportedChanges.hasUnsupportedRoutines && <p role="status" className="shrink-0 border-b border-shell-divider px-3 py-2 text-xs text-theme-secondary">
        Some routine comparisons are unsupported. Use Raw to inspect their source.
      </p>}
      {isShared ? comparisonContents : <div className="flex-1 min-h-0 overflow-hidden">
          <div className="flex h-full min-h-0 overflow-hidden">
            {showNavigator ? (
              <aside className="w-72 min-h-0 overflow-hidden bg-theme-surface shrink-0">
                <L5XProjectOrganizer programs={[]} className="h-full border-0">
                  <L5XDiffNavigator tree={viewModel.navigationTree ?? []} activeTabId={activeTabId} onSelect={handleOpenItem} />
                </L5XProjectOrganizer>
              </aside>
            ) : null}

            <button
              type="button"
              onClick={toggleNavigator}
              className="w-6 border-r border-shell-divider bg-theme-surface hover:bg-theme-elevated transition-colors flex items-center justify-center shrink-0"
              title={showNavigator ? 'Hide navigator' : 'Show navigator'}
            >
              {showNavigator ? (
                <ChevronLeft size={ICON_SIZES.xs} className="text-theme-muted" />
              ) : (
                <ChevronRight size={ICON_SIZES.xs} className="text-theme-muted" />
              )}
            </button>

            <main className="flex h-full flex-1 min-h-0 flex-col overflow-hidden bg-theme-surface">
              <PlcTabBar label="L5X views"
                tabs={tabs.map((tab) => ({ id: tab.id, title: tab.subtitle ? `${tab.title} (${tab.subtitle})` : tab.title }))}
                activeTabId={activeTabId}
                onTabSelect={selectTab}
                onTabClose={closeTab}
              />

              {comparisonContents}
            </main>
          </div>
      </div>}
    </div>
  );
}

export default memo(L5XLayoutDiffViewer);
