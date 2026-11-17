import DeclarationView from '../../file/l5x/DeclarationView';
import ProgramDeclarations from '../../file/l5x/ProgramDeclarations';
import { TagChangeTable } from './TagChangeTable';
import { memo, useMemo } from 'react';
import { createInstructionContextFromController, ModuleInfoTable, TagTable, type PlcDocument, type NormalizedController } from 'ladder-visualizer';
import MetadataInspector from '../../file/l5x/MetadataInspector';
import ControllerCollections, { TrendDetails } from '../../file/l5x/ControllerCollections';
import { L5XRoutineViewer } from '../../file/l5x/L5XRoutineViewer';
import { DataTypeTable } from '../../file/l5x/DataTypeTable';
import type { TabData } from '../../file/l5x/useTabs';
import { EntityDiffInspector } from './EntityDiffInspector';
import { SourceAttributeComparison } from './SourceAttributeComparison';
import { RoutineDiffInspector } from './RoutineDiffInspector';
import { declarationProgram, ProgramDeclarationComparison } from './ProgramDeclarationComparison';
import type { L5XDiffNavigationEntity } from './types';

function contextRoutine(controller: NormalizedController, data?: TabData) {
  const owners = data?.type === 'aoi-routine' ? controller.aois.filter(aoi => aoi.name === data.aoiName) : [];
  const routines = data?.type === 'routine' ? declarationProgram(controller, data)?.routines
    : owners.length === 1 ? owners[0].routines : undefined;
  const matches = data && 'routineName' in data ? routines?.filter(routine => routine.name === data.routineName) ?? [] : [];
  return matches.length === 1 ? matches[0] : undefined;
}

export function isFbdNavigation(entity: L5XDiffNavigationEntity): boolean {
  return contextRoutine(entity.oldController, entity.oldData)?.type === 'FBD'
    || contextRoutine(entity.newController, entity.newData)?.type === 'FBD';
}

function ContextDetails({ controller, data, onOpen, document }: {
  controller: NormalizedController; data?: TabData; document?: PlcDocument; onOpen: (data: TabData, title: string) => void;
}) {
  const catalog = controller.dataTypeCatalog ?? controller.dataTypes;
  const instructionContext = useMemo(() => data?.type === 'routine' || data?.type === 'aoi-routine'
    ? createInstructionContextFromController(controller) : undefined, [controller, data?.type]);
  if (!data) return <p className="text-xs text-theme-secondary">No viewable entry in this revision.</p>;
  switch (data.type) {
    case 'metadata': return <MetadataInspector document={document} controller={controller} target={data.target} onOpen={onOpen} />;
    case 'data-type': {
      if (data.view !== 'table') return <MetadataInspector document={document} controller={controller} target={{ kind: 'data-type', name: data.dataTypeName }} onOpen={onOpen} />;
      const matches = catalog.filter(type => type.name === data.dataTypeName);
      return matches.length === 1 ? <div className="h-96"><DataTypeTable dataType={matches[0]} allDataTypes={catalog}
        onDataTypeSelect={type => onOpen({ type: 'data-type', dataTypeName: type.name, view: 'table' }, type.name)} /></div>
        : <p>This data type is missing or ambiguous. Select another entry in the Project Organizer.</p>;
    }
    case 'program-declarations': {
      const program = declarationProgram(controller, data);
      return program ? <ProgramDeclarations program={program} document={document} catalog={catalog} onOpen={onOpen} />
        : <p>This program is missing or ambiguous.</p>;
    }
    case 'aoi-parameters':
    case 'aoi-local-tags': {
      const matches = controller.aois.filter(aoi => aoi.name === data.aoiName);
      if (matches.length !== 1) return <p>This instruction is missing or ambiguous.</p>;
      const declarations = data.type === 'aoi-parameters' ? matches[0].parameters : matches[0].localTags;
      return <DeclarationView document={document} declarations={declarations} catalog={catalog} onOpen={onOpen} />;
    }
    case 'module': {
      const modules = controller.modules.filter(module => module.name === data.moduleName);
      return modules.length === 1 ? <ModuleInfoTable document={document} module={modules[0]} tableOnly pinName className="l5x-attribute-table" />
        : <p>This module is missing or ambiguous. Select another entry in the Project Organizer.</p>;
    }
    case 'controller-tags': return <TagTable tags={controller.tags} dataTypes={catalog} />;
    case 'tag': return <MetadataInspector document={document} controller={controller} target={{ kind: 'tag', name: data.name }} onOpen={onOpen} />;
    case 'watch-lists': return <ControllerCollections controller={controller} type="watch-lists" document={document} />;
    case 'trend': {
      const matches = controller.trends?.filter(trend => data.uid === undefined ? trend.name === data.name : trend.uid === data.uid) ?? [];
      return matches.length === 1 ? <TrendDetails trend={matches[0]} document={document} /> : <p>This trend is missing or ambiguous.</p>;
    }
    case 'routine':
    case 'aoi-routine': {
      const routine = contextRoutine(controller, data);
      return routine ? <div className="h-96"><L5XRoutineViewer document={document} routine={routine} instructionContext={instructionContext} /></div> : <p>This routine is missing or ambiguous.</p>;
    }
    default: return <p className="text-xs text-theme-secondary">Use the available source views to inspect this entry.</p>;
  }
}

export const NavigationComparisonInspector = memo(function NavigationComparisonInspector({ entity, isDarkMode, onOpen }: {
  entity: L5XDiffNavigationEntity; isDarkMode: boolean; onOpen: (data: TabData, title: string) => void;
}) {
  const data = entity.newData ?? entity.oldData;
  if (entity.changes.length && data?.type === 'program-declarations') return <ProgramDeclarationComparison entity={entity} />;
  if (entity.changes.length && (data?.type === 'aoi-parameters' || data?.type === 'aoi-local-tags')) {
    const change = entity.changes.find(entry => entry.kind === 'metadata' && entry.aoiDiff?.name === data.aoiName);
    const diff = change?.kind === 'metadata' ? change.aoiDiff : undefined;
    const parameters = data.type === 'aoi-parameters';
    return <div className="h-full overflow-auto p-4"><TagChangeTable title={parameters ? 'AOI parameter changes' : 'AOI local tag changes'}
      pairs={parameters ? (diff?.parameterDiffs ?? []).map(item => ({ previous: item.oldParameter, current: item.newParameter }))
        : (diff?.localTagDiffs ?? []).map(item => ({ previous: item.oldTag, current: item.newTag }))}
      oldDocument={entity.oldDocument} newDocument={entity.newDocument} /></div>;
  }
  if (entity.changes.length) return <div className="h-full min-h-0 overflow-auto">
    {entity.changes.map(change => <div key={change.tab.id} className={entity.changes.length === 1 ? 'h-full min-h-0' : 'min-h-96 border-b border-shell-divider'}>
      {change.kind === 'routine' ? <div className="flex h-full min-h-0 flex-col">
        <details className="shrink-0 border-b border-theme-default p-3 text-xs text-theme-primary"><summary className="cursor-pointer">Properties</summary>
          <SourceAttributeComparison oldDocument={entity.oldDocument} newDocument={entity.newDocument} oldValue={change.oldRoutine} newValue={change.newRoutine} />
        </details><div className="min-h-0 flex-1"><RoutineDiffInspector entity={change} isDarkMode={isDarkMode} /></div>
      </div> : <EntityDiffInspector entity={change} oldDocument={entity.oldDocument} newDocument={entity.newDocument} />}
    </div>)}
  </div>;
  return <section className="h-full space-y-3 overflow-auto p-4 text-theme-primary" aria-label={`${entity.tab.title} context`}>
    <h2 className="text-sm font-semibold">{entity.tab.title}</h2>
    <p className="text-xs text-theme-secondary">Context only. No change was reported by supported comparisons for this entry; some exported fields may not be compared.</p>
    <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
      {[{ label: 'Previous version', controller: entity.oldController, data: entity.oldData, document: entity.oldDocument },
        { label: 'Current version', controller: entity.newController, data: entity.newData, document: entity.newDocument }].map(side =>
        <section className="min-w-0 space-y-2" key={side.label} aria-label={side.label}>
          <h3 className="text-xs font-semibold">{side.label}</h3>
          <ContextDetails document={side.document} controller={side.controller} data={side.data} onOpen={onOpen} />
        </section>)}
    </div>
  </section>;
});
