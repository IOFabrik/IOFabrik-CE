/**
 * L5XViewer - Displays Rockwell Automation L5X ladder logic files.
 * 
 * Features:
 * - Multi-tab interface for viewing different content types
 * - Ladder diagrams with virtualized rendering (RLL routines)
 * - Structured Text viewer (ST routines)
 * - Program navigation tree with full item selection
 * - Tag tables (controller and program-level)
 * - Controller information
 * - Data type structure viewer
 * - AOI parameters and local tags
 * - Module information
 * - Parsed data caching for tab persistence
 * 
 * Supports both light and dark themes via CSS custom properties.
 */
import { memo, useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, type ReactNode } from 'react';
import { Cpu, AlertCircle } from 'lucide-react';
import { ReadTextFile } from '../../../../bindings/iofabrik/services/filesystemservice';
import { ICON_SIZES } from '../../../shared/constants';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import PreviewLoadingProgress from '../../../shared/ui/PreviewLoadingProgress';
import { onEvent } from '../../../shared/runtime/events';
import type { L5XRoutineSelection } from '../../registry/diff-registry';
import type { ViewerProps } from '../../registry/viewer-registry';
import { canCacheViewerText, invalidateCachedContent, useCachedContent } from '../../registry/viewer-cache';
import { getPathFileName } from '../shared/path-utils';
import L5XProjectOrganizer from '../shared/L5XProjectOrganizer';
import PlcViewerShell from '../shared/PlcViewerShell';
import { organizerSelectionId } from '../shared/l5x-organizer-model';
import L5XDocumentStatus from '../shared/L5XDocumentStatus';
import { parseL5XDocument, type L5XDocumentResult } from '../shared/l5x-document';

// Import ladder-visualizer components and parsers
import {
  TagTable,
  ControllerInfo,
  ModuleInfoTable,
  registerAOIsFromController,
  clearAOIs,
  type NormalizedDataType,
  type NormalizedTag,
  type NormalizedController,
} from 'ladder-visualizer';

// Import local tab components
import { useTabs, type TabData } from './l5x';
import { normalizeTabData } from './l5x/useTabs';
import DataTypeView from './l5x/DataTypeView';
import { L5XRoutineViewer } from './l5x/L5XRoutineViewer';
import MetadataInspector from './l5x/MetadataInspector';
import DocumentInspector from './l5x/DocumentInspector';
import { buildDocumentRecords } from './l5x/document-model';
import DeclarationView from './l5x/DeclarationView';
import ControllerCollections, { TrendDetails } from './l5x/ControllerCollections';
import ProgramDeclarations from './l5x/ProgramDeclarations';
import EmptyState from '../../../shared/ui/EmptyState';
import { Button } from '../../../shared/ui/button';
import { findProgram, programIdentity } from './l5x/program-identity';
import { useLayout } from '../../../context/LayoutContext';

function resolveProgram(controller: NormalizedController, data: { programIndex: number; programName?: string; programUid?: string; programUidAmbiguous?: boolean }, ambiguousProgramUids: ReadonlySet<string>) {
  return findProgram(controller.programs, { uid: data.programUid, name: data.programName, index: data.programIndex, ambiguousUid: data.programUidAmbiguous }, ambiguousProgramUids);
}

type RoutineTabData = Extract<TabData, { type: 'routine' | 'aoi-routine' }>;

function reviewRoutineTabs(controller: NormalizedController, ambiguousProgramUids: ReadonlySet<string>) {
  const routines = new Map<string, RoutineTabData | null>();
  const add = (data: RoutineTabData): void => {
    const id = organizerSelectionId(controller, data, ambiguousProgramUids);
    if (id) routines.set(id, routines.has(id) ? null : data);
  };
  controller.programs.forEach((program, programIndex) => {
    const identity = programIdentity(controller.programs, program, ambiguousProgramUids);
    program.routines.forEach((routine, routineIndex) => add({ type: 'routine', programIndex, programName: program.name,
      programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid, routineIndex, routineName: routine.name }));
  });
  controller.aois.forEach(aoi => aoi.routines.forEach((routine, routineIndex) => add({
    type: 'aoi-routine', aoiName: aoi.name, routineIndex, routineName: routine.name,
  })));
  return routines;
}

// Note: ladder-visualizer CSS is imported via index.css to work with Vite's CSS handling

// ============================================================================
// Types
// ============================================================================

// ============================================================================
// L5XViewer Component
// ============================================================================

interface L5XViewActions {
  onShowRaw?: () => void;
  onParserNoticesChange?: (notices: ReactNode) => void;
  onShowPretty?: () => void;
}

/**
 * L5XViewer - Displays Rockwell Automation L5X ladder logic files.
 * Part of the multi-viewer architecture.
 * Uses cached parsed data to persist across tab switches.
 */
function L5XViewer({ filePath, ...actions }: ViewerProps & L5XViewActions): JSX.Element {
  const [refreshCounter, setRefreshCounter] = useState(0);

  const normalizedFilePath = useMemo(() => filePath.replace(/\\/g, '/'), [filePath]);

  useEffect(() => {
    const handleFilesChanged = (event: {
      data?: {
        path?: string;
        eventType?: string;
        isDir?: boolean;
      };
    }) => {
      const changedPath = event.data?.path?.replace(/\\/g, '/');
      const eventType = event.data?.eventType;
      const isDir = event.data?.isDir;

      if (!changedPath || isDir) return;
      if (eventType !== 'write' && eventType !== 'rename' && eventType !== 'remove') return;

      const samePath =
        changedPath === normalizedFilePath ||
        changedPath.toLowerCase() === normalizedFilePath.toLowerCase();

      if (!samePath) return;

      invalidateCachedContent(filePath);
      invalidateCachedContent(`l5x:${filePath}`);
      setRefreshCounter((current) => current + 1);
    };

    const unsubscribe = onEvent('files-changed', handleFilesChanged);

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [filePath, normalizedFilePath]);

  // Loader function for cached content - parses L5X file
  const loadAndParseFile = useCallback(async (skipCache: () => void): Promise<L5XDocumentResult> => {
    const result = await ReadTextFile(filePath);
    
    if (!result.success) {
      throw new Error(result.tooLarge
        ? 'This file exceeds the viewer size limit. Open it in the default app to inspect it.'
        : 'Cannot read this file. Check that it is available, then reopen it.');
    }

    const source = result.content || '';
    if (!canCacheViewerText(source)) skipCache();
    return parseL5XDocument(source);
  }, [filePath]);

  // Use cached content - persists across tab/view switches
  const { data: documentResult, error, isLoading } = useCachedContent<L5XDocumentResult>(
    `l5x:${filePath}`,
    loadAndParseFile,
    [refreshCounter]
  );
  return <L5XDocumentViewer filePath={filePath} documentResult={documentResult}
    isLoading={isLoading} error={error} {...actions} />;
}

interface L5XDocumentViewerProps extends L5XViewActions {
  filePath: string;
  documentResult: L5XDocumentResult | null;
  isLoading?: boolean;
  error?: string | null;
  openFirstRoutine?: boolean;
  routineSelection?: L5XRoutineSelection;
}

/** Displays a parsed controller or export regardless of its storage format. */
export const L5XDocumentViewer = memo(function L5XDocumentViewer({
  filePath, documentResult, isLoading, error, openFirstRoutine, routineSelection, onShowRaw, onParserNoticesChange, onShowPretty,
}: L5XDocumentViewerProps): JSX.Element {
  const { developerModeEnabled } = useLayout();
  // Keep visibility with the document owner through loading and error renders.
  const [showNavigator, setShowNavigator] = useState(true);
  const toggleNavigator = useCallback(() => setShowNavigator(current => !current), []);
  const [fbdSheetIndices, setFbdSheetIndices] = useState<Record<string, number>>({});
  const normalizedFilePath = filePath.replace(/\\/g, '/');

  // Tab management - internal to L5X viewer, cached by filePath
  const document = documentResult?.data;
  const initializedFile = useRef<string | null>(null);
  const controller = documentResult?.controller ?? null;
  const rememberRoutine = Boolean(routineSelection);
  const { tabs, activeTabId, openTab, closeTab, selectTab, ambiguousProgramUids } = useTabs(rememberRoutine ? undefined : filePath, controller?.programs);
  const reviewRoutines = useMemo(() => rememberRoutine && controller ? reviewRoutineTabs(controller, ambiguousProgramUids) : undefined,
    [rememberRoutine, controller, ambiguousProgramUids]);
  const requestedRoutine = routineSelection?.id;
  const reportRoutine = routineSelection?.onSelect;
  const documentRecords = useMemo(() => document ? buildDocumentRecords(document, ambiguousProgramUids) : [], [document, ambiguousProgramUids]);

  // Register AOIs when controller data is available (from cache or fresh load)
  useEffect(() => {
    clearAOIs();
    if (controller) {
      // Re-register AOIs - needed for proper parameter labels
      registerAOIsFromController(controller);
    }
  }, [controller]);

  // ============================================================================
  // Navigator Event Handlers
  // ============================================================================

  const handleOpen = useCallback((data: TabData, title: string) => {
    data = normalizeTabData(data);
    const selectionId = controller ? organizerSelectionId(controller, data, ambiguousProgramUids) : undefined;
    const existing = selectionId && tabs.find(tab => tab.type === data.type &&
      organizerSelectionId(controller!, tab.data, ambiguousProgramUids) === selectionId);
    openTab(data, data.type === 'data-type' ? data.dataTypeName : title, existing ? existing.id : undefined);
    onShowPretty?.();
  }, [controller, ambiguousProgramUids, tabs, openTab, onShowPretty]);

  useEffect(() => {
    onParserNoticesChange?.(!isLoading && !error && documentResult
      ? <L5XDocumentStatus result={documentResult} records={documentRecords} onOpen={handleOpen} /> : null);
    return () => onParserNoticesChange?.(null);
  }, [onParserNoticesChange, documentResult, documentRecords, handleOpen, isLoading, error]);

  // Restore once, before a click in the newly mounted organizer can open another tab.
  useLayoutEffect(() => {
    if (!document || initializedFile.current === filePath) return;
    initializedFile.current = filePath;
    if (tabs.length) return;
    const restored = requestedRoutine ? reviewRoutines?.get(requestedRoutine) : undefined;
    if (restored?.routineName) {
      openTab(restored, restored.routineName);
      return;
    }
    if (openFirstRoutine && controller) {
      const programIndex = controller.programs.findIndex(program => program.routines.length > 0);
      const program = controller.programs[programIndex];
      if (program) {
        const routine = program.routines[0];
        const identity = programIdentity(controller.programs, program, ambiguousProgramUids);
        openTab({ type: 'routine', programIndex, programName: program.name, programUid: identity.uid,
          programUidAmbiguous: identity.ambiguousUid, routineIndex: 0, routineName: routine.name }, routine.name);
        return;
      }
    }
    if (document.source.targetType === 'Controller') return;
    const target = documentRecords.find(record => record.group === 'Targets');
    openTab({ type: 'document', selection: target?.selection ?? { kind: 'source' } }, target?.title ?? 'Document');
  }, [ambiguousProgramUids, controller, document, documentRecords, filePath, openFirstRoutine, requestedRoutine, reviewRoutines, tabs.length, openTab]);

  const handleDataTypeSelect = useCallback((dataType: NormalizedDataType) => {
    handleOpen(
      { type: 'data-type', dataTypeName: dataType.name },
      dataType.name
    );
  }, [handleOpen]);

  const handleTagSelect = useCallback((tag: NormalizedTag) => {
    const program = controller?.programs.find(owner => owner.tags.includes(tag));
    const identity = program && controller ? programIdentity(controller.programs, program, ambiguousProgramUids) : undefined;
    handleOpen({ type: 'metadata', target: { kind: 'tag', name: tag.name,
      programName: program?.name, programUid: identity?.uid, ambiguousUid: identity?.ambiguousUid } }, `${tag.name} Properties`);
  }, [controller, ambiguousProgramUids, handleOpen]);

  const activeTabData = useMemo(() => {
    if (!activeTabId) return null;
    const tab = tabs.find(t => t.id === activeTabId);
    return tab?.data || null;
  }, [activeTabId, tabs]);

  useEffect(() => {
    if (!controller || !reportRoutine || activeTabData?.type !== 'routine' && activeTabData?.type !== 'aoi-routine') return;
    const id = organizerSelectionId(controller, activeTabData, ambiguousProgramUids);
    if (id && reviewRoutines?.get(id)) reportRoutine(id);
  }, [activeTabData, ambiguousProgramUids, controller, reportRoutine, reviewRoutines]);

  // ============================================================================
  // Tab Content Rendering
  // ============================================================================

  const renderTabContent = useCallback((tabData: TabData, isActive: boolean, tabId: string) => {
    if (tabData.type === 'document') return document ? <div key={tabId} hidden={!isActive} aria-hidden={!isActive}
      className={`flex h-full min-h-0 min-w-0 flex-col ${isActive ? '' : 'hidden'}`}>
      <DocumentInspector document={document} records={documentRecords} controller={controller} selection={tabData.selection}
        onOpen={handleOpen} onShowRaw={onShowRaw}
        fbdSheetIndex={fbdSheetIndices[`${normalizedFilePath}:${tabId}`] ?? 0}
        onFbdSheetIndexChange={index => setFbdSheetIndices(current => ({ ...current, [`${normalizedFilePath}:${tabId}`]: index }))} />
    </div> : null;
    if (!controller) return null;

    const containerClass = `flex-1 flex flex-col overflow-hidden h-full ${isActive ? '' : 'hidden'}`;
    const ladderContentClass = 'flex-1 overflow-hidden';
    const dataTypes = controller.dataTypeCatalog ?? controller.dataTypes;

    switch (tabData.type) {
      case 'program-declarations': {
        const program = resolveProgram(controller, tabData, ambiguousProgramUids);
        return <div key={tabId} className={containerClass}><section className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4 text-theme-primary">
          <h2 className="shrink-0 text-sm font-semibold">{program?.name ?? tabData.programName} Parameters and Local Tags</h2>
          {program ? <ProgramDeclarations program={program} document={document} catalog={dataTypes} onOpen={handleOpen} onTagSelect={handleTagSelect} />
            : <EmptyState customMessage="This program is no longer in the file or its identity is ambiguous. Select another item in the Project Organizer." />}
        </section></div>;
      }
      case 'trend': {
        const matches = controller.trends?.filter(trend => tabData.uid !== undefined ? trend.uid === tabData.uid : trend.name === tabData.name) ?? [];
        const trend = matches.length === 1 ? matches[0] : undefined;
        return <div key={tabId} className={containerClass}><section className="min-h-0 flex-1 space-y-3 overflow-auto p-4 text-theme-primary">
          <h2 className="text-sm font-semibold">{trend?.name ?? tabData.name}</h2>
          {trend ? <TrendDetails trend={trend} document={document} /> : <EmptyState customMessage="This trend is missing or ambiguous. Select another trend in the Project Organizer." />}
        </section></div>;
      }
      case 'tag': {
        return <div key={tabId} className={containerClass}><div className="min-h-0 flex-1 overflow-auto">
          <MetadataInspector document={document} controller={controller} target={{ kind: 'tag', name: tabData.name }} onOpen={handleOpen} onShowRaw={onShowRaw} />
        </div></div>;
      }
      case 'metadata':
        return <div key={tabId} className={containerClass}>
          <div className="min-h-0 flex-1 overflow-auto">
            <MetadataInspector document={document} controller={controller} target={tabData.target} onOpen={handleOpen} onShowRaw={onShowRaw} ambiguousProgramUids={ambiguousProgramUids} />
          </div>
        </div>;
      case 'controller-tags':
        return (
          <div key="controller-tags" className={containerClass}>
            <div className="min-h-0 flex-1 overflow-hidden p-4">
              <TagTable tags={controller.tags} dataTypes={dataTypes} onTagSelect={handleTagSelect} />
            </div>
          </div>
        );

      case 'program-tags': {
        const program = resolveProgram(controller, tabData, ambiguousProgramUids);
        const tags = program?.tags ?? [];
        return (
          <div key={tabId} className={containerClass}>
            <div className="min-h-0 flex-1 overflow-hidden p-4">
              {!program ? <p className="text-center text-theme-secondary py-10">This program is no longer in the file. Select another item in the Project Organizer.</p> : tags.length > 0 ? (
                <TagTable tags={tags} dataTypes={dataTypes} onTagSelect={handleTagSelect} />
              ) : (
                <p className="text-center text-theme-secondary py-10">No program-specific tags defined</p>
              )}
            </div>
          </div>
        );
      }

      case 'controller-info':
        return (
          <div key="controller-info" className={containerClass}>
            <div className="flex-1 overflow-auto p-4">
              <ControllerInfo document={document} controller={controller} tableOnly pinName className="l5x-attribute-table" />
            </div>
          </div>
        );

      case 'data-type': {
        return <div key={tabId} className={containerClass}>
          <DataTypeView document={document} controller={controller} dataTypeName={tabData.dataTypeName} view={tabData.view}
            onViewChange={view => openTab({ ...tabData, view }, tabData.dataTypeName, tabId)}
            onDataTypeSelect={handleDataTypeSelect} onOpen={handleOpen} onShowRaw={onShowRaw} />
        </div>;
      }

      case 'program-local-tags':
      case 'program-parameters':
      case 'aoi-parameters':
      case 'aoi-local-tags': {
        const aois = 'aoiName' in tabData ? controller.aois.filter(aoi => aoi.name === tabData.aoiName) : undefined;
        const owner = 'programIndex' in tabData ? resolveProgram(controller, tabData, ambiguousProgramUids)
          : aois?.length === 1 ? aois[0] : undefined;
        const parameters = tabData.type === 'program-parameters' || tabData.type === 'aoi-parameters';
        const declarations = owner && (parameters ? owner.parameters : owner.localTags);
        return <div key={tabId} className={containerClass}><section className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4 text-theme-primary"
          aria-label="Declaration view">
          <h2 className="break-words text-sm font-semibold">{owner?.name} {parameters ? 'Parameters' : 'Local Tags'}</h2>
          {!owner ? <>
            <EmptyState customMessage="This owner is missing or ambiguous. Select another item in the Project Organizer." />
            {onShowRaw && <Button variant="ghost" size="sm" onClick={onShowRaw}>View Raw</Button>}
          </> : !declarations?.length ? <EmptyState customMessage="No declarations in this collection. Select another item in the Project Organizer." />
            : <DeclarationView document={document} declarations={declarations} catalog={dataTypes} onOpen={handleOpen} />}
        </section></div>;
      }

      case 'trends':
      case 'watch-lists': {
        const count = tabData.type === 'trends' ? controller.trends?.length : controller.quickWatchLists?.length;
        return <div key={tabId} className={containerClass}><section className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-theme-primary">
          <h2 className="break-words text-sm font-semibold">{controller.name} {tabData.type === 'trends' ? 'Trends' : 'Quick Watch Lists'}</h2>
          {!count ? <EmptyState customMessage="No entries in this collection. Select another item in the Project Organizer." />
            : <ControllerCollections document={document} controller={controller} type={tabData.type} />}
        </section></div>;
      }

      case 'aoi-routine': {
        const aoi = controller.aois.find(a => a.name === tabData.aoiName);
        const routine = tabData.routineName !== undefined ? aoi?.routines.find(item => item.name === tabData.routineName) : aoi?.routines[tabData.routineIndex];
        const routineKey = `${normalizedFilePath}:${tabId}`;
        if (aoi && routine) {
          return (
            <div key={tabId} className={containerClass}>
              <div className={ladderContentClass}>
                <L5XRoutineViewer
                  document={document}
                  routine={routine}
                  fbdSheetIndex={fbdSheetIndices[routineKey] ?? 0}
                  onFbdSheetIndexChange={(sheetIndex) => {
                    setFbdSheetIndices((current) => ({ ...current, [routineKey]: sheetIndex }));
                  }}
                />
              </div>
            </div>
          );
        }
        return (
          <div key={tabId} className={containerClass}>
            <p className="text-center text-theme-secondary py-10">AOI routine not found</p>
          </div>
        );
      }

      case 'routine': {
        const program = resolveProgram(controller, tabData, ambiguousProgramUids);
        const routine = tabData.routineName !== undefined ? program?.routines.find(item => item.name === tabData.routineName) : program?.routines[tabData.routineIndex];
        const routineKey = `${normalizedFilePath}:${tabId}`;
        if (routine) {
          return (
            <div key={tabId} className={containerClass}>
              <div className={ladderContentClass}>
                <L5XRoutineViewer
                  document={document}
                  routine={routine}
                  fbdSheetIndex={fbdSheetIndices[routineKey] ?? 0}
                  onFbdSheetIndexChange={(sheetIndex) => {
                    setFbdSheetIndices((current) => ({ ...current, [routineKey]: sheetIndex }));
                  }}
                />
              </div>
            </div>
          );
        }
        return (
          <div key={tabId} className={containerClass}>
            <p className="text-center text-theme-secondary py-10">Routine not found</p>
          </div>
        );
      }

      case 'module': {
        const module = controller.modules.find(m => m.name === tabData.moduleName);
        if (module) {
          return (
            <div key={tabId} className={containerClass}>
              <div className="flex-1 overflow-auto p-4">
                <ModuleInfoTable document={document} module={module} tableOnly pinName className="l5x-attribute-table" />
              </div>
            </div>
          );
        }
        return (
          <div key={tabId} className={containerClass}>
            <p className="text-center text-theme-secondary py-10">Module not found</p>
          </div>
        );
      }

      default:
        return null;
    }
  }, [document, documentRecords, controller, ambiguousProgramUids, fbdSheetIndices, handleTagSelect, handleDataTypeSelect, normalizedFilePath, handleOpen, onShowRaw, openTab]);

  // ============================================================================
  // Main Content Rendering
  // ============================================================================

  const renderMainContent = () => {

    if (tabs.length === 0) {
      return (
        <div className="flex flex-col items-center justify-center h-full text-theme-secondary gap-2 bg-theme-surface">
          <p className="text-theme-primary font-medium">No Content Selected</p>
          <p className="text-sm">Select an item from the navigation panel to view its contents</p>
        </div>
      );
    }

    // Render all tabs (keeping inactive ones mounted but hidden)
    return (
      <>
        {tabs.map(tab => renderTabContent(tab.data, tab.id === activeTabId, tab.id))}
      </>
    );
  };

  // ============================================================================
  // Render States
  // ============================================================================

  // Loading state
  if (isLoading) {
    const fileName = getPathFileName(filePath);
    const label = `Parsing ${fileName}...`;
    return (
      <div className="flex items-center justify-center h-full text-theme-secondary">
        {isPreviewProgressFile(filePath) ? <PreviewLoadingProgress label={label} /> : (
          <div className="animate-pulse flex items-center gap-2">
            <Cpu size={ICON_SIZES.md} />
            <span>{label}</span>
          </div>
        )}
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-theme-secondary gap-3">
        <AlertCircle size={ICON_SIZES.lg} className="text-theme-error" />
        <div className="text-center">
          <p className="text-theme-primary font-medium mb-1">Cannot load L5X file</p>
          <p className="text-sm">{error}</p>
        </div>
      </div>
    );
  }

  if (!document || documentResult?.status === 'failed') {
    return (
      <div className="flex h-full flex-col bg-theme-surface text-theme-secondary">
        {documentResult?.status === 'failed' ? (
          <div className="p-4 text-sm">
            <p className="text-theme-error">Cannot parse L5X file</p>
            <p>Use Raw to inspect the file, or export it again from Studio 5000.</p>
          </div>
        ) : (
          <p className="p-4 text-sm">No structured view is available for this export target. Use Raw to inspect the file.</p>
        )}
      </div>
    );
  }

  // ============================================================================
  // Main Render
  // ============================================================================

  return (
    <PlcViewerShell tabs={tabs} activeTabId={activeTabId} onTabSelect={selectTab} onTabClose={closeTab}
      showNavigator={showNavigator} onToggleNavigator={toggleNavigator}
      tabsLabel="L5X views" navigator={<>
        {controller && <L5XProjectOrganizer
          controller={controller}
          document={document}
          programs={controller.programs}
          onOpen={handleOpen}
          activeTabData={activeTabData}
          ambiguousProgramUids={ambiguousProgramUids}
          className="flex-1"
        />}
        {developerModeEnabled && <div className="mt-auto shrink-0 border-t border-shell-divider p-2" role="group" aria-label="Developer navigation">
          <Button size="sm" variant="ghost" className="w-full justify-start"
            onClick={() => openTab({ type: 'document', selection: { kind: 'source' } }, 'Document')}>Document</Button>
        </div>}
      </>}>
      {renderMainContent()}
    </PlcViewerShell>
  );
});

export default memo(L5XViewer);
