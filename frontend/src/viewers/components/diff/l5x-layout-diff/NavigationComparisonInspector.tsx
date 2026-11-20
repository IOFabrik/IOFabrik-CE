import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { createInstructionContextFromController, findSourceElement, SourceAttributeInspector, TagTable,
  type NormalizedAOI, type NormalizedDataType, type NormalizedModule, type NormalizedProgram,
  type NormalizedRoutine, type NormalizedTag, type NormalizedTask, type NormalizedTrend, type PlcDocument } from 'ladder-visualizer';
import { Button } from '../../../../shared/ui/button';
import DeclarationView from '../../file/l5x/DeclarationView';
import ProgramDeclarations from '../../file/l5x/ProgramDeclarations';
import ControllerCollections, { TrendDetails } from '../../file/l5x/ControllerCollections';
import OrderedItems from '../../file/l5x/OrderedItems';
import { L5XRoutineViewer } from '../../file/l5x/L5XRoutineViewer';
import { DataTypeTable } from '../../file/l5x/DataTypeTable';
import { dataTypeNameKey, findReferencedDataType } from '../../file/l5x/data-type-reference';
import type { TabData } from '../../file/l5x/useTabs';
import { EntityDiffInspector } from './EntityDiffInspector';
import { SourceAttributeComparison } from './SourceAttributeComparison';
import { RoutineDiffInspector } from './RoutineDiffInspector';
import { ProgramDeclarationComparison } from './ProgramDeclarationComparison';
import { TagChangeTable } from './TagChangeTable';
import { ModuleSourceDetails } from './ModuleSourceDetails';
import type { L5XComparisonContext, L5XComparisonSelection, L5XDiffNavigationEntity } from './types';

type Side = 'old' | 'new';
type OpenView = (data: TabData, title: string, original?: object, side?: Side) => void;
type AvailableContext = Extract<L5XComparisonContext, { state: 'available' }>;
const unique = <T,>(values: readonly T[]) => values.length === 1 ? values[0] : undefined;

export function isFbdNavigation(entity: L5XDiffNavigationEntity): boolean {
  return [entity.oldSelection, entity.newSelection].some(selection => selection
    && ['routine', 'aoi-routine'].includes(selection.data.type) && (selection.value as NormalizedRoutine).type === 'FBD');
}

const SourceLocation = memo(function SourceLocation({ selection, context, label }: {
  selection?: L5XComparisonSelection; context: L5XComparisonContext; label: string;
}) {
  if (!selection) return null;
  const locations = [...new Set(selection.origins.map(origin => origin.filePath))];
  const availability = context.state === 'available' ? context.preview?.availability.filter(file =>
    locations.includes(file.path) && file.state !== 'available') ?? [] : [];
  return <section aria-label={`${label} source location`} className="min-w-0 space-y-1 text-xs text-theme-secondary">
    <h3 className="font-semibold">{label}</h3>
    {locations.map(path => <p key={path} className="break-all">{path}</p>)}
    {selection.sourcePath && <p className="break-all">{selection.sourcePath}</p>}
    {availability.map(file => <section key={file.path} role="status" aria-label={`${label} ${file.path} availability`}>
      <p>{file.state === 'partial' ? 'Some exported details are unavailable. Supported content remains inspectable.'
        : 'Structured content is unavailable for this source. Use Raw to inspect it.'}</p>
      <ul className="max-h-32 overflow-auto">{file.diagnostics.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
    </section>)}
  </section>;
});

const RoutineContext = memo(function RoutineContext({ document, routine, instructionContext }: {
  document?: PlcDocument; routine: NormalizedRoutine;
  instructionContext?: ReturnType<typeof createInstructionContextFromController>;
}) {
  const notice = useMemo(() => {
    if (!['ST', 'RLL', 'FBD'].includes(routine.type)) return undefined;
    const unavailable = 'This routine body is unavailable in this view. Use Raw to inspect its original source.';
    if (!document) return unavailable;
    const resource = unique(document.resources.filter(item => item.kind === 'routine' && item.data === routine));
    const source = resource && unique(document.sourceElements?.filter(item => item.name === 'Routine' && item.sourcePath === resource.sourcePath) ?? []);
    const bodies = source ? document.sourceElements?.filter(item => item.parentPath === source.sourcePath
      && ['STContent', 'RLLContent', 'FBDContent'].includes(item.name)) ?? [] : [];
    // Normalized ST/RLL content combines edit bodies. Only the library's changed
    // routine records expose independent bodies, so context must retain Raw recovery.
    if (bodies.length > 1) return 'Separate routine edit body views are unavailable here. Use Raw to inspect each original body.';
    if (bodies.length !== 1 || bodies[0].name !== `${routine.type}Content`
      || routine.type === 'FBD' && Object.prototype.hasOwnProperty.call(bodies[0].attributes, 'OnlineEditType')) {
      return unavailable;
    }
    return undefined;
  }, [document, routine]);
  return notice ? <p role="status" className="p-3 text-xs text-theme-secondary">{notice}</p>
    : <L5XRoutineViewer document={document} routine={routine} instructionContext={instructionContext} />;
});

/** All detail values are the selected originals. Symbolic related links require a unique target in this revision. */
const ContextDetails = memo(function ContextDetails({ context, selection, side, label, onOpen }: {
  context: AvailableContext; selection: L5XComparisonSelection; side: Side; label: string; onOpen: OpenView;
}) {
  const { controller } = context;
  const document = context.document ?? context.preview?.parseResult.data;
  const { data, value } = selection;
  const catalog = useMemo(() => {
    const declared = new Set(controller.dataTypes.map(type => dataTypeNameKey(type.name)));
    return [...controller.dataTypes, ...(controller.dataTypeCatalog ?? []).filter(type => !declared.has(dataTypeNameKey(type.name)))];
  }, [controller]);
  const [missingTarget, setMissingTarget] = useState(false);
  const instructionContext = useMemo(() => data.type === 'routine' || data.type === 'aoi-routine'
    ? createInstructionContextFromController(controller) : undefined, [controller, data.type]);
  const open = useCallback((data: TabData, title: string, original?: object) => {
    // Existing declaration views supply a source datatype reference by name, not an object.
    const target = original ?? (data.type === 'data-type' ? findReferencedDataType(catalog, data.dataTypeName) : undefined);
    if (!target) { setMissingTarget(true); return; }
    setMissingTarget(false); onOpen(data, title, target, side);
  }, [catalog, onOpen, side]);
  const link = (text: string, data: TabData, original?: object, key = text): ReactNode => original
    ? <Button key={key} variant="ghost" size="sm" className="h-auto max-w-full whitespace-normal text-left text-xs"
      onClick={() => open(data, text, original)}>{text}</Button>
    : <p key={key} className="text-xs text-theme-secondary">{text}: The related entry is missing or ambiguous.</p>;
  const properties = <div className="h-[28rem] min-h-0"><SourceAttributeInspector document={document} value={value} tableOnly pinName className="l5x-attribute-table" /></div>;
  let details: ReactNode;
  switch (data.type) {
    case 'metadata': {
      const links: ReactNode[] = [];
      if (data.target.kind === 'module') {
        const module = value as NormalizedModule;
        const parents = controller.modules.filter(candidate => module.parentModuleName !== undefined
          ? candidate.name === module.parentModuleName : candidate.id === module.parentId);
        if (module.parentModuleName !== undefined || module.parentId !== undefined) links.push(link('Parent module',
          { type: 'metadata', target: { kind: 'module', name: module.parentModuleName ?? '' } }, unique(parents)));
        links.push(link('Module configuration', { type: 'module', moduleName: module.name, moduleId: module.id }, module));
        for (const name of new Set(module.connections.flatMap(connection => [connection.inputDataType, connection.outputDataType]))) {
          if (name) links.push(link(`Data type: ${name}`, { type: 'data-type', dataTypeName: name }, findReferencedDataType(catalog, name)));
        }
        details = <><ModuleSourceDetails module={module} document={document} label={label} /><div className="flex flex-wrap gap-1">{links}</div></>;
        break;
      }
      if (data.target.kind === 'task') {
        const task = value as NormalizedTask;
        details = <>{properties}<OrderedItems items={task.scheduledProgramNames} label="Program schedule" summary={name => link(`Program: ${name}`,
          { type: 'metadata', target: { kind: 'program', name } }, unique(controller.programs.filter(program => program.name === name)))} /></>;
        break;
      }
      if (data.target.kind === 'controller') {
        links.push(link('Controller Tags', { type: 'controller-tags' }, controller));
        links.push(link('Quick Watch Lists', { type: 'watch-lists' }, controller));
      }
      if (data.target.kind === 'program') {
        const program = value as NormalizedProgram;
        const identity = { programIndex: controller.programs.indexOf(program), programName: program.name };
        links.push(link('Parameters and Local Tags', { type: 'program-declarations', ...identity }, program));
        for (const [label, name] of [['Main routine', program.mainRoutineName], ['Pre-state routine', program.preStateRoutineName], ['Fault routine', program.faultRoutineName]]) {
          if (!name) continue;
          const routine = unique(program.routines.filter(item => item.name === name));
          links.push(link(`${label}: ${name}`, { type: 'routine', ...identity,
            routineIndex: routine ? program.routines.indexOf(routine) : -1, routineName: name }, routine));
        }
        if (program.executingTaskName !== undefined) links.push(link(`Executing task: ${program.executingTaskName}`,
          { type: 'metadata', target: { kind: 'task', name: program.executingTaskName } }, unique((controller.tasks ?? []).filter(task => task.name === program.executingTaskName))));
        if (program.parentUid !== undefined) {
          const parent = unique(controller.programs.filter(candidate => candidate.uid === program.parentUid));
          links.push(link(`Parent UID: ${program.parentUid}`, { type: 'metadata', target: { kind: 'program', name: parent?.name ?? '', uid: program.parentUid } }, parent));
        }
      }
      if (data.target.kind === 'aoi') {
        const aoi = value as NormalizedAOI;
        links.push(link('Parameters', { type: 'aoi-parameters', aoiName: aoi.name }, aoi));
        links.push(link('Local Tags', { type: 'aoi-local-tags', aoiName: aoi.name }, aoi));
        for (const [routineIndex, routine] of aoi.routines.entries()) {
          const occurrence = aoi.routines.filter(candidate => candidate.name === routine.name).length > 1
            ? ` · ${findSourceElement(document, routine)?.sourcePath ?? 'Original occurrence unavailable'}` : '';
          links.push(link(`Routine: ${routine.name}${occurrence}`,
            { type: 'aoi-routine', aoiName: aoi.name, routineIndex, routineName: routine.name }, routine, `routine:${routineIndex}`));
        }
      }
      if (data.target.kind === 'data-type') links.push(link('Member structure', { type: 'data-type', dataTypeName: (value as NormalizedDataType).name, view: 'table' }, value));
      details = <>{properties}<nav aria-label="Related views" className="flex flex-wrap gap-1">{links}</nav></>;
      break;
    }
    case 'data-type': {
      const type = value as NormalizedDataType;
      details = data.view === 'table' ? <div className="h-96"><DataTypeTable dataType={type} allDataTypes={catalog}
        onDataTypeSelect={target => open({ type: 'data-type', dataTypeName: target.name, view: 'table' }, target.name, target)} /></div>
        : <>{properties}{link('Member structure', { ...data, view: 'table' }, type)}</>;
      break;
    }
    case 'program-declarations': details = <ProgramDeclarations program={value as NormalizedProgram} document={document} catalog={catalog} onOpen={open} />; break;
    case 'aoi-parameters':
    case 'aoi-local-tags': {
      const aoi = value as NormalizedAOI;
      details = <DeclarationView document={document} declarations={data.type === 'aoi-parameters' ? aoi.parameters : aoi.localTags} catalog={catalog} onOpen={open} />;
      break;
    }
    case 'module': details = <ModuleSourceDetails document={document} module={value as NormalizedModule} label={label} />; break;
    case 'controller-tags': details = <TagTable tags={controller.tags} dataTypes={catalog}
      onTagSelect={tag => open({ type: 'tag', name: tag.name }, tag.name, tag)} />; break;
    case 'tag': details = <>{properties}<TagTable tags={[value as NormalizedTag]} dataTypes={catalog} /></>; break;
    case 'watch-lists': details = <ControllerCollections controller={controller} type="watch-lists" document={document} />; break;
    case 'trend': details = <TrendDetails trend={value as NormalizedTrend} document={document} />; break;
    case 'routine':
    case 'aoi-routine': details = <div className="h-96"><RoutineContext document={document} routine={value as NormalizedRoutine} instructionContext={instructionContext} /></div>; break;
    default: details = properties;
  }
  const collection = ['controller-tags', 'program-declarations', 'aoi-parameters', 'aoi-local-tags'].includes(data.type);
  return <>{missingTarget && <p role="status" className="text-xs text-theme-secondary">This related entry has no reliable original target. Select it in the Project Organizer.</p>}
    {collection ? <div className="h-[32rem] min-h-0 min-w-0">{details}</div> : details}</>;
});

const ContextSide = memo(function ContextSide({ context, selection, side, label, onOpen }: {
  context: L5XComparisonContext; selection?: L5XComparisonSelection; side: Side; label: string; onOpen: OpenView;
}) {
  return <section className="min-w-0 space-y-2" aria-label={label}>
    <h3 className="text-xs font-semibold">{label}</h3>
    {context.state === 'unavailable' ? <p className="text-xs text-theme-secondary">{context.reason}</p>
      : context.state === 'absent' ? <p className="text-xs text-theme-secondary">This project is absent in this revision.</p>
        : selection ? <ContextDetails context={context} selection={selection} side={side} label={label} onOpen={onOpen} />
          : <p className="text-xs text-theme-secondary">No reliable counterpart was established in this revision. Use Raw to inspect its captured sources.</p>}
  </section>;
});

export const NavigationComparisonInspector = memo(function NavigationComparisonInspector({ entity, isDarkMode, onOpen }: {
  entity: L5XDiffNavigationEntity; isDarkMode: boolean; onOpen: OpenView;
}) {
  const data = entity.newSelection?.data ?? entity.oldSelection?.data;
  const oldDocument = entity.oldContext.state === 'available' ? entity.oldContext.document ?? entity.oldContext.preview?.parseResult.data : undefined;
  const newDocument = entity.newContext.state === 'available' ? entity.newContext.document ?? entity.newContext.preview?.parseResult.data : undefined;
  let details: ReactNode;
  if (entity.changes.length && data?.type === 'program-declarations') details = <ProgramDeclarationComparison entity={entity} />;
  else if (entity.changes.length && (data?.type === 'aoi-parameters' || data?.type === 'aoi-local-tags')) {
    const changes = entity.changes.filter(entry => entry.kind === 'metadata');
    const parameters = data.type === 'aoi-parameters';
    details = <div className="h-full min-h-0 overflow-hidden p-4"><TagChangeTable title={parameters ? 'AOI parameter changes' : 'AOI local tag changes'}
      pairs={changes.flatMap(change => parameters ? (change.aoiDiff?.parameterDiffs ?? []).map(item => ({ previous: item.oldParameter, current: item.newParameter }))
        : (change.aoiDiff?.localTagDiffs ?? []).map(item => ({ previous: item.oldTag, current: item.newTag })))}
      oldDocument={oldDocument} newDocument={newDocument} /></div>;
  } else if (entity.changes.length) details = <div className="h-full min-h-0 overflow-auto">
    {entity.changes.map(change => <div key={change.tab.id} className={entity.changes.length === 1 ? 'h-full min-h-0' : 'min-h-96 border-b border-shell-divider'}>
      {change.kind === 'routine' ? <div className="flex h-full min-h-0 flex-col">
        <details className="shrink-0 border-b border-theme-default p-3 text-xs text-theme-primary"><summary className="cursor-pointer">Properties</summary>
          <SourceAttributeComparison oldDocument={oldDocument} newDocument={newDocument} oldValue={change.oldRoutine} newValue={change.newRoutine} />
        </details><div className="min-h-0 flex-1"><RoutineDiffInspector entity={change} isDarkMode={isDarkMode} /></div>
      </div> : <EntityDiffInspector entity={change} oldDocument={oldDocument} newDocument={newDocument} />}
    </div>)}
  </div>;
  else details = <section className="h-full space-y-3 overflow-auto p-4 text-theme-primary" aria-label={`${entity.tab.title} context`}>
    <h2 className="text-sm font-semibold">{entity.tab.title}</h2>
    <p className="text-xs text-theme-secondary">Context only. No change was reported by supported comparisons for this entry; some exported fields may not be compared.</p>
    <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
      <ContextSide context={entity.oldContext} selection={entity.oldSelection} side="old" label="Previous version" onOpen={onOpen} />
      <ContextSide context={entity.newContext} selection={entity.newSelection} side="new" label="Current version" onOpen={onOpen} />
    </div>
  </section>;
  return <div className="flex h-full min-h-0 flex-col overflow-hidden">
    <div className="grid shrink-0 grid-cols-1 gap-2 border-b border-theme-default p-3 xl:grid-cols-2">
      <SourceLocation selection={entity.oldSelection} context={entity.oldContext} label="Previous version" />
      <SourceLocation selection={entity.newSelection} context={entity.newContext} label="Current version" />
    </div>
    {entity.pairing === 'uncertain' && <p role="status" className="shrink-0 p-3 text-xs text-theme-secondary">This occurrence has no reliable counterpart. Inspect each original occurrence or use Raw.</p>}
    <div className="min-h-0 flex-1">{details}</div>
  </div>;
});
