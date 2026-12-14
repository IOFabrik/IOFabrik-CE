import { memo, useMemo, useState, type ReactNode } from 'react';
import {
  AttributeTable, ComparisonPropertyGrid, SourceAttributeInspector, TagTable, createEmptyInstructionRegistry,
  type BoundedPreviewDetail, type BoundedPreviewDetailEntry, type BoundedPreviewValue,
  type PreviewDiagnostic, type NormalizedTag,
} from 'ladder-visualizer';
import { L5XRoutineViewer } from '../file/l5x/L5XRoutineViewer';
import { DeclarationDetails } from '../file/l5x/DeclarationView';
import { DataTypeTable, type DataTypeTableProps } from '../file/l5x/DataTypeTable';
import OrderedItems from '../file/l5x/OrderedItems';
import { ACDParserStatus } from './ACDParserStatus';
import { RoutineDiffInspector } from './l5x-layout-diff/RoutineDiffInspector';
import { SelectedTagChanges } from './l5x-layout-diff/TagChangeTable';
import { ResolvedSourceAttributeComparison, RevisionDescriptions } from './l5x-layout-diff/SourceAttributeComparison';
import { TaskScheduleComparison } from './l5x-layout-diff/TaskScheduleComparison';
import { ModuleSourceDetails } from './l5x-layout-diff/ModuleSourceDetails';
import { ConnectionRpiComparison } from './l5x-layout-diff/ConnectionRpiComparison';
import { routineBodyNotice } from './l5x-layout-diff/routine-body-availability';
import { DataTypeMemberChanges } from './l5x-layout-diff/EntityDiffInspector';
import { PlcProblemState } from '../shared/PlcProblemState';
import { PropertiesDisclosure } from '../shared/PropertiesDisclosure';
import type { L5XDiffRoutineEntity, RoutineComparisonViewProps } from './l5x-layout-diff/types';

const diagnosticKey = (issue: PreviewDiagnostic) => JSON.stringify([issue.code, issue.path, issue.message]);
const resultOf = (value?: BoundedPreviewValue) => value?.declaration ?? value?.properties ?? value?.routine;
const modelOf = (value?: BoundedPreviewValue) => value?.declaration?.model ?? value?.properties?.model;
const supported = (value?: BoundedPreviewValue) => !!(modelOf(value) || value?.routine?.routine);
const descriptionOf = (value?: BoundedPreviewValue) => modelOf(value)?.value.description ?? value?.routine?.routine?.description;

function ExportedAttributes({ entry, compare, renderContextActions }: { entry: BoundedPreviewDetailEntry; compare: boolean } & Pick<ContextViews, 'renderContextActions'>) {
  const previous = resultOf(entry.previous), current = resultOf(entry.current);
  const oldRoot = previous?.sourceElements?.find(element => element.sourcePath === previous.sourceElementPath);
  const newRoot = current?.sourceElements?.find(element => element.sourcePath === current.sourceElementPath);
  const oldAttributes = entry.previous?.item.selection.type === 'protected' ? entry.previous.item.selection.attributes : oldRoot?.attributes;
  const newAttributes = entry.current?.item.selection.type === 'protected' ? entry.current.item.selection.attributes : newRoot?.attributes;
  return <section aria-label="Captured exported attributes" className="min-w-0 space-y-3 text-xs text-theme-primary">
    <ResolvedSourceAttributeComparison previousAttributes={oldAttributes} attributes={newAttributes}
      previousDescription={descriptionOf(entry.previous)} description={descriptionOf(entry.current)}
      compare={compare && (!entry.previous || !!oldAttributes) && (!entry.current || !!newAttributes)} />
    <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
      {[{ side: 'previous' as const, label: 'Previous version', value: entry.previous, result: previous, attributes: oldAttributes },
        { side: 'current' as const, label: 'Current version', value: entry.current, result: current, attributes: newAttributes }].map(side =>
        <section key={side.label} aria-label={`${side.label} exported attributes`} className="min-w-0 space-y-1">
          <h4 className="font-semibold">{side.label}</h4>
          {!compare && side.value?.properties?.model?.kind === 'module' && renderContextActions?.(side.value, side.side)}
          {side.attributes && side.value?.properties?.model?.kind === 'module'
            ? <ModuleSourceDetails module={side.value.properties.model.value} label={side.label}
              sourceElements={side.result?.sourceElements} initialPath={side.result?.sourceElementPath}
              sourceLocation={side.value.properties.sourcePath ?? side.value.item.path} />
            : side.attributes && side.result?.sourceElements && side.result.sourceElementPath
            ? <div className="h-64"><SourceAttributeInspector pinName tableOnly sourceElements={side.result?.sourceElements}
              initialPath={side.result?.sourceElementPath} className="l5x-attribute-table" /></div>
            : side.attributes ? <div className="h-64"><AttributeTable attributes={side.attributes} pinName label={`${side.label} exported properties`} /></div>
              : <p className="text-theme-secondary">{side.value
                ? 'Exported attributes are unavailable. Use Raw to inspect the captured source.'
                : compare ? 'Not present in this version.' : 'No corresponding selection is available.'}</p>}
        </section>)}
    </div>
  </section>;
}

function SideDiagnostics({ label, value, showDeveloperDetails }: { label: string; value?: BoundedPreviewValue; showDeveloperDetails: boolean }) {
  const diagnostics = resultOf(value)?.diagnostics ?? [];
  if (!diagnostics.length) return null;
  if (!supported(value)) return <ACDParserStatus label={label} diagnostics={diagnostics} />;
  if (!showDeveloperDetails) return null;
  return <details className="text-xs text-theme-secondary">
    <summary>{label} notices</summary>
    <ul className="max-h-32 space-y-1 overflow-auto">{diagnostics.slice(0, 20).map((issue, index) => <li key={index}>
      <code>{issue.code}</code><p>{issue.message}</p>{issue.path && <p className="break-all">{issue.path}</p>}
    </li>)}</ul>
  </details>;
}

function ExportedAttributeDetails({ entry, compare, initiallyOpen, bounded, renderContextActions }: {
  entry: BoundedPreviewDetailEntry; compare: boolean; initiallyOpen: boolean; bounded?: boolean;
} & Pick<ContextViews, 'renderContextActions'>) {
  const [open, setOpen] = useState(initiallyOpen);
  return <details className={bounded ? 'max-h-[40%] shrink-0 overflow-auto' : undefined} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-xs text-theme-secondary">Exported attributes</summary>
    {open && <ExportedAttributes entry={entry} compare={compare} renderContextActions={renderContextActions} />}
  </details>;
}

const SelectedRoutine = memo(function SelectedRoutine({ entry, isDarkMode, compare, compact, renderContextActions, ...view }: {
  entry: BoundedPreviewDetailEntry; isDarkMode: boolean; compare: boolean; compact: boolean;
} & RoutineComparisonViewProps & Pick<ContextViews, 'renderContextActions'>) {
  const entity = useMemo<L5XDiffRoutineEntity | undefined>(() => {
    const previous = entry.previous?.routine, current = entry.current?.routine;
    const selection = entry.current?.item.selection.type === 'routine' ? entry.current.item.selection
      : entry.previous?.item.selection.type === 'routine' ? entry.previous.item.selection : undefined;
    const routine = current?.routine ?? previous?.routine;
    if (!compare || !entry.routineDiff || !selection || !routine) return undefined;
    return {
      kind: 'routine', semanticId: selection.entry.id, navigatorItemId: selection.entry.id,
      tab: { id: selection.entry.id, semanticId: selection.entry.id, kind: 'routine', title: routine.name,
        subtitle: `${selection.owner.kind === 'program' ? 'Program' : 'AOI'} ${selection.owner.name}` },
      changeKind: entry.routineDiff.kind, ownerKind: selection.owner.kind, ownerName: selection.owner.name,
      routineName: routine.name, routineType: routine.type,
      oldRoutine: previous?.routine, newRoutine: current?.routine,
      oldInstructionContext: previous?.instructionContext ?? { instructionRegistry: createEmptyInstructionRegistry() },
      newInstructionContext: current?.instructionContext ?? { instructionRegistry: createEmptyInstructionRegistry() },
      routineDiff: entry.routineDiff, changedRungNumbers: entry.routineDiff.rungDiffs?.map(rung => rung.rungNumber) ?? [],
    };
  }, [entry, compare]);
  if (entity) return <div className={compact ? 'min-h-40 flex-1' : 'h-[36rem] min-h-0'}>
    <RoutineDiffInspector entity={entity} isDarkMode={isDarkMode} compact={compact} {...view} />
  </div>;
  return <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
    {[{ side: 'previous' as const, label: 'Previous version', captured: entry.previous, value: entry.previous?.routine }, { side: 'current' as const, label: 'Current version', captured: entry.current, value: entry.current?.routine }].map(side => {
      const bodyDocument = side.value?.comparisonDocument;
      const notice = side.value?.routine && routineBodyNotice(side.value.routine,
        bodyDocument?.sourceElements ?? side.value.sourceElements, bodyDocument?.targetIds[0] ?? side.value.sourceElementPath);
      return <section key={side.label} aria-label={`${side.label} routine source`} className="min-w-0">
        <h4 className="text-xs font-semibold">{side.label}</h4>
        {!compare && side.captured && renderContextActions?.(side.captured, side.side)}
        {notice ? <p role="status" className="text-xs text-theme-secondary">{notice}</p> : side.value?.routine ? <div className="h-96"><L5XRoutineViewer routine={side.value.routine} instructionContext={side.value.instructionContext}
          fbdSheetIndex={view.fbdSheetIndexes?.[side.side]} onFbdSheetIndexChange={index => view.onFbdSheetIndexChange?.(side.side, index)} /></div>
          : <p className="text-xs text-theme-secondary">This routine could not be displayed. Use Raw to inspect the captured source.</p>}
      </section>;
    })}
  </div>;
});

export type ACDContextTagAction = (value: BoundedPreviewValue, side: 'previous' | 'current', tag: NormalizedTag) => void;

interface ContextViews {
  onTagSelect?: ACDContextTagAction;
  renderContextActions?: (value: BoundedPreviewValue, side: 'previous' | 'current') => ReactNode;
  dataTypeNavigation?: (value: BoundedPreviewValue, side: 'previous' | 'current') => Pick<DataTypeTableProps, 'allDataTypes' | 'onDataTypeSelect' | 'referenceNotice'>;
  renderScheduledProgram?: (value: BoundedPreviewValue, side: 'previous' | 'current', name: string) => ReactNode;
}

function CapturedContextValues({ entry, fill, renderContextActions, dataTypeNavigation, renderScheduledProgram, onTagSelect }: { entry: BoundedPreviewDetailEntry; fill?: boolean } & ContextViews) {
  if (entry.previous?.routine || entry.current?.routine
    || entry.previous?.properties?.model?.kind === 'module' || entry.current?.properties?.model?.kind === 'module') return null;
  return <div className={fill ? 'grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-4 overflow-hidden xl:grid-cols-2'
    : 'grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2'}>
    {[{ side: 'previous' as const, label: 'Previous version', value: entry.previous }, { side: 'current' as const, label: 'Current version', value: entry.current }].map(side => {
      const value = side.value, declaration = value?.declaration, model = declaration?.model;
      const properties = side.value?.properties;
      const task = properties?.model?.kind === 'task' ? properties.model.value : undefined;
      return <section key={side.label} aria-label={`${side.label} captured context`} className={fill ? 'flex min-h-0 min-w-0 flex-col gap-2' : 'min-w-0 space-y-2'}>
        <h4 className="text-xs font-semibold">{side.label}</h4>
        {side.value && renderContextActions?.(side.value, side.side)}
        {model?.kind === 'tag' ? <div className="min-h-0 flex-1"><TagTable tags={[model.value]} dataTypes={declaration?.dataTypeCatalog}
          onTagSelect={value && onTagSelect ? tag => onTagSelect(value, side.side, tag) : undefined} /></div>
          : model?.kind === 'dataType' ? <DataTypeTable dataType={model.value} allDataTypes={[...declaration?.dataTypeCatalog ?? []]}
            {...(side.value && dataTypeNavigation?.(side.value, side.side))} />
            : model ? <DeclarationDetails declaration={model.value} catalog={[...declaration?.dataTypeCatalog ?? []]}
              sourceElements={declaration?.sourceElements} sourcePath={declaration?.sourceElementPath} />
              : properties?.sourceElements && properties.sourceElementPath ? <div className="h-64">
                <SourceAttributeInspector sourceElements={properties.sourceElements} initialPath={properties.sourceElementPath} pinName tableOnly />
              </div> : <p className="text-xs text-theme-secondary">This context has no supported selected details. Use Raw to inspect its captured source.</p>}
        {task && (properties?.sourceElements?.some(element => element.name === 'ScheduledPrograms' && element.parentPath === properties.sourceElementPath)
          ? <OrderedItems items={task.scheduledProgramNames} label="Scheduled programs"
            summary={name => side.value && renderScheduledProgram ? renderScheduledProgram(side.value, side.side, name) : name} />
          : <p role="status" className="text-xs text-theme-secondary">Schedule not supplied. Use Raw to inspect the captured task.</p>)}
      </section>;
    })}
  </div>;
}

/** Selected models and projection-local attributes belong only to this captured detail pair. */
export const ACDBoundedDetails = memo(function ACDBoundedDetails({ detail, isDarkMode, showDeveloperDetails = false, compact = false, onShowRaw, renderContextActions, dataTypeNavigation, renderScheduledProgram, onTagSelect, ...view }: {
  detail: BoundedPreviewDetail; isDarkMode: boolean; showDeveloperDetails?: boolean; compact?: boolean; onShowRaw?: () => void;
} & RoutineComparisonViewProps & ContextViews) {
  const sideIssues = new Set(detail.entries.flatMap(entry => [...resultOf(entry.previous)?.diagnostics ?? [], ...resultOf(entry.current)?.diagnostics ?? []]).map(diagnosticKey));
  const diagnostics = detail.diagnostics.filter(issue => !sideIssues.has(diagnosticKey(issue)));
  const groupedDiagnostics = [
    { label: 'Previous version', issues: diagnostics.filter(issue => 'revision' in issue && issue.revision === 'previous') },
    { label: 'Current version', issues: diagnostics.filter(issue => 'revision' in issue && issue.revision === 'current') },
    { label: 'Comparison', issues: diagnostics.filter(issue => !('revision' in issue) || issue.revision !== 'previous' && issue.revision !== 'current') },
  ];
  if (detail.state === 'unavailable') return <PlcProblemState onShowRaw={onShowRaw} rawLabel="View Raw Diff">
    <p>A structured view is unavailable for this selection.</p>
    {groupedDiagnostics.map(group => group.issues.length > 0
      ? <ACDParserStatus key={group.label} label={group.label} diagnostics={group.issues} /> : null)}
    {detail.entries.map((entry, index) => <div key={index}>
      <SideDiagnostics label="Previous version" value={entry.previous} showDeveloperDetails={showDeveloperDetails} />
      <SideDiagnostics label="Current version" value={entry.current} showDeveloperDetails={showDeveloperDetails} />
    </div>)}
  </PlcProblemState>;
  const declarationView = detail.entries.length === 1 && [detail.entries[0].previous, detail.entries[0].current]
    .some(value => value?.declaration?.model && value.declaration.model.kind !== 'dataType'
      && (detail.state !== 'context' || value.declaration.model.kind === 'tag'));
  const compactRoutine = compact && detail.entries.length === 1
    && Boolean(detail.entries[0].previous?.routine || detail.entries[0].current?.routine);
  return <section aria-label="Captured PLC comparison details" className={compactRoutine
    ? 'flex h-full min-h-0 flex-col overflow-auto p-2 text-theme-primary' : declarationView
    ? 'flex h-full min-h-0 min-w-0 flex-col gap-3 overflow-hidden p-4 text-theme-primary'
    : 'h-full min-w-0 space-y-4 overflow-auto p-4 text-theme-primary'}>
    {detail.state === 'source-only' && <p role="status" className="text-xs text-theme-secondary">The captured source differs. No supported PLC field changes were established.</p>}
    {detail.state === 'context' && <p role="status" className="text-xs text-theme-secondary">Captured project context. This entry has no direct file comparison in this review.</p>}
    {detail.entries.map((entry, index) => {
      const previous = entry.previous?.declaration?.model, current = entry.current?.declaration?.model;
      const canCompare = detail.state !== 'context';
      const previousTag = previous?.kind !== 'dataType' ? previous?.value : undefined;
      const currentTag = current?.kind !== 'dataType' ? current?.value : undefined;
      const declarationPair = previousTag || currentTag;
      const propertyChanges = entry.changes.filter(change => change.property !== 'description');
      const previousDeclaration = entry.previous?.item.selection.type === 'declaration' ? entry.previous.item.selection.entry : undefined;
      const currentDeclaration = entry.current?.item.selection.type === 'declaration' ? entry.current.item.selection.entry : undefined;
      const declaration = currentDeclaration ?? previousDeclaration;
      const protectedContent = entry.previous?.item.kind === 'protected' || entry.current?.item.kind === 'protected';
      const previousProperties = entry.previous?.properties?.model, currentProperties = entry.current?.properties?.model;
      const previousTask = previousProperties?.kind === 'task' ? previousProperties.value : undefined;
      const currentTask = currentProperties?.kind === 'task' ? currentProperties.value : undefined;
      const taskPair = previousTask || currentTask;
      const previousModule = previousProperties?.kind === 'module' ? previousProperties.value : undefined;
      const currentModule = currentProperties?.kind === 'module' ? currentProperties.value : undefined;
      const connectionComparison = canCompare && Boolean(previousModule && currentModule
        && entry.changes.some(change => change.property === 'connections')
        || entry.changeKind === 'added' && currentModule || entry.changeKind === 'removed' && previousModule);
      const changes = propertyChanges.filter(change => !(taskPair && change.property === 'scheduledProgramNames')
        && !(connectionComparison && change.property === 'connections'));
      const routinePair = !!(entry.previous?.routine || entry.current?.routine);
      const dedicatedProperties = canCompare && Boolean(declarationPair || routinePair);
      return <section key={index} className={compactRoutine ? 'flex min-h-40 min-w-0 flex-1 flex-col gap-1'
        : declarationView ? 'flex min-h-0 min-w-0 flex-1 flex-col gap-3' : 'min-w-0 space-y-3'}>
        {!compactRoutine && <h3 className="text-sm font-semibold">{entry.current?.item.name ?? entry.previous?.item.name}</h3>}
        <SideDiagnostics label="Previous version" value={entry.previous} showDeveloperDetails={showDeveloperDetails} />
        <SideDiagnostics label="Current version" value={entry.current} showDeveloperDetails={showDeveloperDetails} />
        {protectedContent && <p role="status" className="text-sm text-theme-secondary">Protected PLC content is available only as captured source. Use Raw to inspect its original bytes.</p>}
        {canCompare && !protectedContent && !declarationPair && changes.length > 0 && <ComparisonPropertyGrid rows={changes} />}
        {canCompare && taskPair && <TaskScheduleComparison previous={previousTask} current={currentTask} />}
        {connectionComparison && <ConnectionRpiComparison previous={previousModule?.connections} current={currentModule?.connections} />}
        {canCompare && <DataTypeMemberChanges memberDiffs={entry.dataTypeDiff?.memberDiffs} />}
        {canCompare && declarationPair && <SelectedTagChanges showUsage={declaration?.scope === 'program'}
          pair={{ previous: previousTag, current: currentTag,
            collection: declaration?.scope === 'program' ? declaration.kind === 'parameter' ? 'Parameter' : declaration.kind === 'localTag' ? 'Local tag' : 'Tag' : undefined,
            previousUsage: previousDeclaration?.attributes.Usage, currentUsage: currentDeclaration?.attributes.Usage }}
          showSourceProperties={showDeveloperDetails} sourceComparison={<ExportedAttributes entry={entry} compare />} />}
        {detail.state === 'context' && <CapturedContextValues entry={entry} fill={declarationView}
          renderContextActions={renderContextActions} dataTypeNavigation={dataTypeNavigation} renderScheduledProgram={renderScheduledProgram} onTagSelect={onTagSelect} />}
        {canCompare && entry.dataTypeDiff && <details className="text-xs text-theme-secondary">
          <summary className="cursor-pointer">Revision context</summary>
          <CapturedContextValues entry={entry}
            renderContextActions={renderContextActions} dataTypeNavigation={dataTypeNavigation} renderScheduledProgram={renderScheduledProgram} onTagSelect={onTagSelect} />
        </details>}
        {showDeveloperDetails && canCompare && routinePair && <PropertiesDisclosure><ExportedAttributes entry={entry} compare /></PropertiesDisclosure>}
        {routinePair && <SelectedRoutine entry={entry} isDarkMode={isDarkMode} compare={canCompare} compact={compactRoutine}
          renderContextActions={renderContextActions} {...view} />}
        {canCompare && !dedicatedProperties && !showDeveloperDetails && <RevisionDescriptions
          previousDescription={descriptionOf(entry.previous)} description={descriptionOf(entry.current)} />}
        {!dedicatedProperties && (!canCompare || showDeveloperDetails) && <ExportedAttributeDetails entry={entry} compare={canCompare} bounded={declarationView} renderContextActions={renderContextActions}
          initiallyOpen={(detail.state !== 'context' || entry.previous?.properties?.model?.kind === 'module'
            || entry.current?.properties?.model?.kind === 'module') && !declarationPair && !entry.previous?.routine && !entry.current?.routine} />}
      </section>;
    })}
  </section>;
});
