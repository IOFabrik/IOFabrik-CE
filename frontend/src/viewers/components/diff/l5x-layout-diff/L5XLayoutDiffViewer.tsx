import { memo, useState, useEffect, useMemo, useCallback, type ReactNode } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import {
  diffDocuments,
  type DocumentDiff,
  type DocumentRevisionInput,
  type NormalizedController,
} from 'ladder-visualizer';

import { useLayout } from '../../../../context/LayoutContext';
import { ICON_SIZES } from '../../../../shared/constants';
import { PlcTabBar } from '../../shared/PlcTabBar';
import { getPathFileName } from '../../shared/path-utils';
import L5XProjectOrganizer from '../../shared/L5XProjectOrganizer';
import L5XDocumentStatus from '../../shared/L5XDocumentStatus';
import { toL5XDocumentResult, type L5XDocumentResult } from '../../shared/l5x-document';
import type { DiffSide } from '../../../registry/diff-registry';
import { loadTextSide, serializeDiffSide } from '../diff-side-loaders';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { RoutineDiffInspector } from './RoutineDiffInspector';
import { L5XDiffNavigator } from './L5XDiffNavigator';
import { EntityDiffInspector } from './EntityDiffInspector';
import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';
import type { L5XDiffRenderableEntity } from './types';
import { useDiffTabs } from './useDiffTabs';
import { comparisonSelectionId, withComparisonOrganizer } from './comparison-organizer';
import { isFbdNavigation, NavigationComparisonInspector } from './NavigationComparisonInspector';
import type { TabData } from '../../file/l5x/useTabs';

interface CachedDocument {
  document: DocumentRevisionInput;
  timestamp: number;
}

interface CachedDiffBundle {
  comparison: DocumentDiff;
  diff: DocumentDiff['typed'] | null;
  oldDocument: L5XDocumentResult | null;
  newDocument: L5XDocumentResult | null;
  oldController: NormalizedController;
  newController: NormalizedController;
  timestamp: number;
}

interface LoadState {
  phase: 'idle' | 'loading-old' | 'loading-new' | 'parsing' | 'diffing' | 'done' | 'error';
  error?: string;
}

export interface L5XLayoutDiffViewerProps {
  repoPath: string;
  filePath: string;
  oldSide: DiffSide;
  newSide: DiffSide;
  reloadToken?: number;
  onComparison?: (comparison: DocumentDiff | null) => void;
  onParserNoticesChange?: (notices: ReactNode) => void;
  fileStatus: 'added' | 'modified' | 'deleted' | 'renamed' | string;
}

const documentCache = new Map<string, CachedDocument>();
const diffCache = new Map<string, CachedDiffBundle>();

const CACHE_MAX_AGE_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 20;

const emptyController: NormalizedController = {
  name: '',
  programs: [],
  tags: [],
  dataTypes: [],
  aois: [],
  modules: [],
  tasks: [],
  trends: [],
  quickWatchLists: [],
};

const PHASE_LABELS: Record<string, string> = {
  'loading-old': 'Loading previous version…',
  'loading-new': 'Loading current version…',
  parsing: 'Parsing L5X data…',
  diffing: 'Preparing comparison…',
};

function buildControllerCacheKey(repoPath: string, side: DiffSide): string {
  return `${repoPath}|${serializeDiffSide(side)}`;
}

function buildDiffCacheKey(repoPath: string, oldSide: DiffSide, newSide: DiffSide): string {
  return `${repoPath}|${serializeDiffSide(oldSide)}|${serializeDiffSide(newSide)}`;
}

function getCachedDocument(key: string): DocumentRevisionInput | undefined {
  const entry = documentCache.get(key);
  if (!entry) {
    return undefined;
  }
  if (Date.now() - entry.timestamp > CACHE_MAX_AGE_MS) {
    documentCache.delete(key);
    return undefined;
  }
  return entry.document;
}

function setCachedDocument(key: string, document: DocumentRevisionInput): void {
  if (documentCache.size >= MAX_CACHE_ENTRIES) {
    let oldestKey: string | undefined;
    let oldestTime = Infinity;
    for (const [candidateKey, candidateValue] of documentCache) {
      if (candidateValue.timestamp < oldestTime) {
        oldestTime = candidateValue.timestamp;
        oldestKey = candidateKey;
      }
    }
    if (oldestKey) {
      documentCache.delete(oldestKey);
    }
  }

  documentCache.set(key, { document, timestamp: Date.now() });
}

function getCachedDiffBundle(key: string): CachedDiffBundle | undefined {
  const entry = diffCache.get(key);
  if (!entry) {
    return undefined;
  }
  if (Date.now() - entry.timestamp > CACHE_MAX_AGE_MS) {
    diffCache.delete(key);
    return undefined;
  }
  return entry;
}

function setCachedDiffBundle(key: string, bundle: Omit<CachedDiffBundle, 'timestamp'>): void {
  if (diffCache.size >= MAX_CACHE_ENTRIES) {
    let oldestKey: string | undefined;
    let oldestTime = Infinity;
    for (const [candidateKey, candidateValue] of diffCache) {
      if (candidateValue.timestamp < oldestTime) {
        oldestTime = candidateValue.timestamp;
        oldestKey = candidateKey;
      }
    }
    if (oldestKey) {
      diffCache.delete(oldestKey);
    }
  }

  diffCache.set(key, { ...bundle, timestamp: Date.now() });
}

export function clearL5XLayoutDiffCache(): void {
  documentCache.clear();
  diffCache.clear();
}

function RenderEntityDetails({
  entity,
  isDarkMode,
  onOpen,
  ...documents
}: {
  entity: L5XDiffRenderableEntity;
  isDarkMode: boolean;
  onOpen: (data: TabData, title: string) => void;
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

function L5XLayoutDiffViewer({
  repoPath,
  filePath,
  oldSide,
  newSide,
  reloadToken = 0,
  onComparison,
  onParserNoticesChange,
}: L5XLayoutDiffViewerProps): JSX.Element {
  const { theme } = useLayout();
  const [loadState, setLoadState] = useState<LoadState>({ phase: 'idle' });
  const [bundle, setBundle] = useState<CachedDiffBundle | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [showNavigator, setShowNavigator] = useState(true);

  useEffect(() => {
    onParserNoticesChange?.(bundle && loadState.phase === 'done' ? <>
      <L5XDocumentStatus result={bundle.oldDocument} label="Previous version" />
      <L5XDocumentStatus result={bundle.newDocument} label="Current version" />
    </> : null);
    return () => onParserNoticesChange?.(null);
  }, [bundle, loadState.phase, onParserNoticesChange]);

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

  const cacheKeys = useMemo(() => ({
    oldController: buildControllerCacheKey(repoPath, oldSide),
    newController: buildControllerCacheKey(repoPath, newSide),
    diff: buildDiffCacheKey(repoPath, oldSide, newSide),
  }), [repoPath, oldSide, newSide]);
  const diffTabCacheKey = useMemo(() => `${repoPath}|${filePath}`, [repoPath, filePath]);
  const {
    tabs,
    activeTabId,
    openTab,
    closeTab,
    selectTab,
    pruneTabs,
  } = useDiffTabs(diffTabCacheKey);

  const handleRetry = useCallback(() => {
    setRetryCount((prev) => prev + 1);
  }, []);

  const handleReload = useCallback(() => {
    documentCache.delete(cacheKeys.oldController);
    documentCache.delete(cacheKeys.newController);
    diffCache.delete(cacheKeys.diff);
    setRetryCount((prev) => prev + 1);
  }, [cacheKeys]);

  useEffect(() => {
    if (reloadToken > 0) handleReload();
  }, [reloadToken, handleReload]);

  const toggleNavigator = useCallback(() => {
    setShowNavigator((previousState) => !previousState);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function run() {
      const cachedBundle = getCachedDiffBundle(cacheKeys.diff);
      if (cachedBundle) {
        setBundle(cachedBundle);
        onComparison?.(cachedBundle.comparison);
        setLoadState({ phase: 'done' });
        return;
      }

      try {
        setLoadState({ phase: 'loading-old' });
        setBundle(null);
        onComparison?.(null);

        const loadDocument = async (side: DiffSide, key: string): Promise<DocumentRevisionInput> => {
          if (side.kind === 'missing') return { state: 'absent' };
          const cached = getCachedDocument(key);
          if (cached) return cached;
          try {
            const content = await loadTextSide(repoPath, side);
            // Only the caller's explicit missing side establishes absence. A failed
            // read (including a formerly present file) cannot establish deletion.
            if (content === null) return { state: 'unavailable', reason: 'This revision could not be read. Reload to try again.' };
            const revision: DocumentRevisionInput = { state: 'present', source: content };
            if (!cancelled) setCachedDocument(key, revision);
            return revision;
          } catch (error) {
            if (error instanceof Error && error.message.includes('max 10MB')) throw error;
            return { state: 'unavailable', reason: 'This revision could not be read. Reload to try again.' };
          }
        };
        const oldInput = await loadDocument(oldSide, cacheKeys.oldController);
        if (cancelled) return;
        setLoadState({ phase: 'loading-new' });
        const newInput = await loadDocument(newSide, cacheKeys.newController);
        if (cancelled) return;
        setLoadState({ phase: 'diffing' });
        const comparison = diffDocuments(oldInput, newInput);
        const documentResult = (revision: DocumentDiff['oldRevision']) => revision.state === 'present'
          ? toL5XDocumentResult(revision.parseResult) : null;
        const oldDocument = documentResult(comparison.oldRevision);
        const newDocument = documentResult(comparison.newRevision);
        const resolvedOldController = oldDocument?.controller ?? emptyController;
        const resolvedNewController = newDocument?.controller ?? emptyController;
        const diff = comparison.typed ?? null;
        const nextBundle = {
          comparison,
          diff,
          oldDocument,
          newDocument,
          oldController: resolvedOldController,
          newController: resolvedNewController,
        };

        if (cancelled) return;

        setCachedDiffBundle(cacheKeys.diff, nextBundle);
        setBundle({ ...nextBundle, timestamp: Date.now() });
        onComparison?.(comparison);
        setLoadState({ phase: 'done' });
      } catch (error) {
        if (!cancelled) {
          const message = error instanceof Error ? error.message : String(error);
          console.error('[L5XLayoutDiffViewer] Error:', message);
          setBundle(null);
          onComparison?.(null);
          setLoadState({ phase: 'error', error: message.includes('max 10MB')
            ? 'This file exceeds the 10 MB text viewer limit. Open it in the default app to inspect it.'
            : 'Cannot load the comparison. Check that the files are available, then retry.' });
        }
      }
    }

    void run();

    return () => {
      cancelled = true;
    };
  }, [cacheKeys, newSide, oldSide, repoPath, retryCount, onComparison]);

  const viewModel = useMemo(() => {
    if (!bundle?.diff) {
      return null;
    }

    return withComparisonOrganizer(buildL5XDiffLayoutViewModel({
      oldController: bundle.oldController,
      newController: bundle.newController,
      diff: bundle.diff,
    }), bundle.oldDocument?.data ?? undefined, bundle.newDocument?.data ?? undefined);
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

  const handleOpenContext = useCallback((data: TabData) => handleOpenItem(comparisonSelectionId(data)), [handleOpenItem]);

  const activeEntity = activeTabId && viewModel ? viewModel.entitiesByTabId[activeTabId] : undefined;
  // Keep opened FBD comparisons mounted so library sheet, view and viewport state survives tab switches.
  const fbdEntities = useMemo(() => tabs.map(tab => viewModel?.entitiesByTabId[tab.id]).filter(
    (entity): entity is L5XDiffRenderableEntity => !!entity && (entity.kind === 'routine'
      ? entity.routineType === 'FBD' || entity.oldRoutine?.type === 'FBD'
      : entity.kind === 'navigation' && isFbdNavigation(entity)),
  ), [tabs, viewModel]);
  const activeFbd = fbdEntities.some(entity => entity.tab.id === activeTabId);

  if (loadState.phase !== 'done' && loadState.phase !== 'error') {
    const phaseLabel = PHASE_LABELS[loadState.phase] ?? 'Preparing…';
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-theme-secondary">
        <Loader2 size={ICON_SIZES.lg} className="animate-spin" />
        <div className="text-center">
          <p className="text-sm font-medium">{phaseLabel}</p>
          <p className="text-xs text-theme-muted mt-1">{getPathFileName(filePath)}</p>
        </div>
      </div>
    );
  }

  if (loadState.phase === 'error') {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4 text-theme-secondary">
        <AlertCircle size={ICON_SIZES.lg} className="text-theme-error" />
        <div className="text-center max-w-md">
          <p className="text-sm font-medium text-theme-primary mb-1">Cannot generate L5X diff</p>
          <p className="text-xs text-theme-muted mb-4">{loadState.error}</p>
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-theme-primary bg-theme-elevated border border-theme-default rounded-md hover:bg-theme-muted/30 transition-colors"
          >
            <RefreshCw size={ICON_SIZES.sm} />
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!viewModel || !bundle) {
    return (
      <div className="flex h-full flex-col bg-theme-surface text-theme-secondary">
        <p className="p-4 text-sm">A structured comparison is unavailable. Use Raw to inspect the changes.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0 bg-theme-surface">
      {viewModel.unsupportedChanges.otherRoutineCount > 0 && <p role="status" className="shrink-0 border-b border-shell-divider px-3 py-2 text-xs text-theme-secondary">
        {viewModel.unsupportedChanges.otherRoutineCount} routine comparisons are unsupported. Use Raw to inspect their source.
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
