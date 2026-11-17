import { memo, useState, useEffect, useMemo, useCallback, type ReactNode, type ComponentProps } from 'react';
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
  ...documents
}: {
  entity: L5XDiffRenderableEntity;
  isDarkMode: boolean;
  onOpen: ComparisonOpenView;
} & SourceDocuments): JSX.Element {
  if (entity.kind === 'navigation') return <NavigationComparisonInspector entity={entity} isDarkMode={isDarkMode} onOpen={onOpen} />;
  if (entity.kind === 'routine') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <details className="shrink-0 border-b border-theme-default p-3 text-xs text-theme-primary">
          <summary className="cursor-pointer">Properties</summary>
          <SourceAttributeComparison {...documents} oldValue={entity.oldRoutine} newValue={entity.newRoutine} />
        </details>
        <div className="min-h-0 flex-1"><RoutineDiffInspector entity={entity} isDarkMode={isDarkMode} /></div>
      </div>
    );
  }

  return <EntityDiffInspector entity={entity} {...documents} />;
}

function L5XLayoutDiffViewer({ comparison, captureIdentity, onParserNoticesChange }: L5XLayoutDiffViewerProps): JSX.Element {
  const { theme } = useLayout();
  const bundle = useMemo<DiffBundle>(() => {
    const documentResult = (revision: DocumentDiff['oldRevision']) => revision.state === 'present'
      ? toL5XDocumentResult(revision.parseResult) : null;
    const oldDocument = documentResult(comparison.oldRevision), newDocument = documentResult(comparison.newRevision);
    return { comparison, diff: comparison.typed ?? null, oldDocument, newDocument,
      oldController: oldDocument?.controller ?? undefined, newController: newDocument?.controller ?? undefined };
  }, [comparison]);
  const [showNavigator, setShowNavigator] = useState(true);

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
  } = useDiffTabs(captureIdentity);

  const toggleNavigator = useCallback(() => {
    setShowNavigator((previousState) => !previousState);
  }, []);

  const viewModel = useMemo(() => {
    if (!bundle?.diff) {
      return null;
    }

    const model = buildL5XDiffLayoutViewModel({
      oldController: bundle.oldController,
      newController: bundle.newController,
      diff: bundle.diff,
    });
    const organizer = buildComparisonOrganizer({
      oldContext: comparisonContext(bundle.comparison.oldRevision, bundle.oldDocument),
      newContext: comparisonContext(bundle.comparison.newRevision, bundle.newDocument),
      changes: Object.values(model.entitiesByTabId).filter(entity => entity.kind !== 'navigation'),
      correspondence: model.diff.correspondence,
    });
    return { ...model, ...organizer };
  }, [bundle]);

  useEffect(() => {
    if (!viewModel) {
      return;
    }

    pruneTabs(new Set(viewModel.tabs.map((tab) => tab.id)));
  }, [pruneTabs, viewModel]);

  useEffect(() => {
    if (!viewModel || (activeTabId && viewModel.entitiesByTabId[activeTabId])) return;
    // A refreshed comparison may remove the active entry while other tabs remain.
    const fallback = tabs.find(tab => viewModel.entitiesByTabId[tab.id]) ?? viewModel.tabs[0];
    if (fallback && (activeTabId || viewModel.initialTabId)) openTab(fallback);
  }, [activeTabId, openTab, tabs, viewModel]);

  const handleOpenItem = useCallback((tabId: string) => {
    if (!viewModel) {
      return;
    }

    const entity = viewModel.entitiesByTabId[tabId];
    if (!entity) {
      return;
    }

    openTab(entity.tab);
  }, [openTab, viewModel]);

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

  const activeEntity = activeTabId && viewModel ? viewModel.entitiesByTabId[activeTabId] : undefined;
  // Keep opened FBD comparisons mounted so library sheet, view and viewport state survives tab switches.
  const fbdEntities = useMemo(() => tabs.map(tab => viewModel?.entitiesByTabId[tab.id]).filter(
    (entity): entity is L5XDiffNavigationEntity => !!entity && isFbdNavigation(entity),
  ), [tabs, viewModel]);
  const activeFbd = fbdEntities.some(entity => entity.tab.id === activeTabId);

  if (!viewModel || !bundle) {
    return (
      <div className="flex h-full flex-col bg-theme-surface text-theme-secondary">
        <p className="p-4 text-sm">A structured comparison is unavailable. Use Raw to inspect the changes.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0 bg-theme-surface">
      {viewModel.unsupportedChanges.hasUnsupportedRoutines && <p role="status" className="shrink-0 border-b border-shell-divider px-3 py-2 text-xs text-theme-secondary">
        Some routine comparisons are unsupported. Use Raw to inspect their source.
      </p>}
      <div className="flex-1 min-h-0 overflow-hidden">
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

              <div className="relative flex-1 min-h-0 overflow-hidden">
                {fbdEntities.map(entity => <div key={entity.tab.id} className={entity.tab.id === activeTabId ? 'h-full' : 'hidden'}>
                  <RenderEntityDetails entity={entity} isDarkMode={isDarkMode} onOpen={handleOpenContext} oldDocument={bundle.oldDocument?.data ?? undefined} newDocument={bundle.newDocument?.data ?? undefined} />
                </div>)}
                {activeFbd ? null : activeEntity ? (
                  <RenderEntityDetails key={activeEntity.tab.id} entity={activeEntity} isDarkMode={isDarkMode} onOpen={handleOpenContext} oldDocument={bundle.oldDocument?.data ?? undefined} newDocument={bundle.newDocument?.data ?? undefined} />
                ) : (
                  <div className="flex h-full items-center justify-center bg-theme-surface text-theme-secondary">
                    {viewModel.initialTabId ? 'Select an entry in the navigator.' : 'No changes in supported comparisons. Show unchanged context or use Raw to inspect other content.'}
                  </div>
                )}
              </div>
            </main>
          </div>
      </div>
    </div>
  );
}

export default memo(L5XLayoutDiffViewer);
