import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ConfigurationTable, hasUnavailableOwnerDeclarations, loadExplodedPreviewDeclaration, loadExplodedPreviewProperties,
  ModuleInfoTable, SourceAttributeInspector, TagTable,
  type ExplodedPreviewDeclaration, type ExplodedPreviewDeclarationResult, type ExplodedPreviewIndex,
  type ExplodedPreviewPropertyEntry, type ExplodedPreviewPropertyResult, type NormalizedDataType,
} from 'ladder-visualizer';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import { PlcProblemState } from '../shared/PlcProblemState';
import { ACDParserStatus } from '../diff/ACDParserStatus';
import { DataTypeTable } from './l5x/DataTypeTable';
import { DataTypePanels } from './l5x/DataTypeView';
import { DeclarationDetails, DataRepresentations } from './l5x/DeclarationView';
import { MetadataPropertyList } from './l5x/MetadataInspector';
import { DeclarationCollection } from './l5x/ProgramDeclarations';
import OrderedItems from './l5x/OrderedItems';
import type { DataTypeViewMode, TabData } from './l5x/useTabs';
import type { CapturedACDSource } from './acd-source';
import { dataTypeNameKey } from './l5x/data-type-reference';

export type ACDContentSelection =
  | { readonly kind: 'declaration'; readonly entry: ExplodedPreviewDeclaration }
  | { readonly kind: 'properties'; readonly entry: ExplodedPreviewPropertyEntry }
  | { readonly kind: 'collection'; readonly scope: ExplodedPreviewDeclaration['scope']; readonly ownerPath: string;
    readonly kinds: readonly ExplodedPreviewDeclaration['kind'][]; readonly name: string; readonly entry?: never };

type EntitySelection = Exclude<ACDContentSelection, { kind: 'collection' }>;
type OpenSelection = (selection: ACDContentSelection) => void;

/** Resolve a captured semantic type only when the index identifies one actual definition. */
export function resolveACDDataType(index: ExplodedPreviewIndex, name: string | undefined, catalog: readonly NormalizedDataType[] = []) {
  if (!name) return undefined;
  const types = catalog.filter(type => dataTypeNameKey(type.name) === dataTypeNameKey(name));
  if (types.length > 1 || types.some(type => type.resolution === 'Conflict')) return undefined;
  const matches = (index.declarations ?? []).filter(entry => entry.kind === 'dataType' && entry.scope === 'controller'
    && dataTypeNameKey(entry.name) === dataTypeNameKey(name));
  return matches.length === 1 ? matches[0] : undefined;
}

type SelectedResult =
  | { kind: 'declaration'; value: ExplodedPreviewDeclarationResult }
  | { kind: 'properties'; value: ExplodedPreviewPropertyResult }
  | { kind: 'unreadable' };

function ExportedProperties({ result }: { result: ExplodedPreviewDeclarationResult | ExplodedPreviewPropertyResult }) {
  if (!result.sourceElements || !result.sourceElementPath) return <p className="text-sm text-theme-secondary">
    Exported attributes are unavailable for this selection. View the original to inspect its captured contents.
  </p>;
  return <div className="h-[28rem] min-h-0">
    <SourceAttributeInspector tableOnly pinName className="l5x-attribute-table"
      sourceElements={result.sourceElements} initialPath={result.sourceElementPath} />
  </div>;
}

function SelectedDeclaration({ result, index, onOpen }: { result: ExplodedPreviewDeclarationResult; index: ExplodedPreviewIndex; onOpen?: OpenSelection }) {
  const openType = useCallback((name: string) => {
    const entry = resolveACDDataType(index, name, result.dataTypeCatalog);
    if (entry) onOpen?.({ kind: 'declaration', entry });
  }, [index, onOpen, result]);
  const openView = useCallback((data: TabData) => {
    if (data.type === 'data-type') openType(data.dataTypeName);
  }, [openType]);
  const [typeView, setTypeView] = useState<DataTypeViewMode>('table');
  const model = result.model;
  const linkCatalog = useMemo(() => (result.dataTypeCatalog ?? []).filter(type => resolveACDDataType(index, type.name, result.dataTypeCatalog)), [index, result]);
  const referenceNotice = useCallback((name: string) => {
    if (resolveACDDataType(index, name, result.dataTypeCatalog)) return undefined;
    if (result.dataTypeCatalog?.some(type => dataTypeNameKey(type.name) === dataTypeNameKey(name) && type.resolution === 'Atomic')) return undefined;
    const definitions = (index.declarations ?? []).filter(entry => entry.kind === 'dataType' && dataTypeNameKey(entry.name) === dataTypeNameKey(name));
    return definitions.length > 1 || result.dataTypeCatalog?.some(type => dataTypeNameKey(type.name) === dataTypeNameKey(name) && type.resolution === 'Conflict')
      ? 'The exported type definition is ambiguous. View the original to inspect its type reference.'
      : 'The exported type definition is unavailable. View the original to inspect its type reference.';
  }, [index, result]);
  if (!model) return null;
  if (model.kind !== 'tag' && model.kind !== 'dataType') return <><DeclarationDetails
    declaration={model.value} catalog={[...(onOpen ? linkCatalog : result.dataTypeCatalog ?? [])]}
    sourceElements={result.sourceElements ?? []} sourcePath={result.sourceElementPath} onOpen={onOpen ? openView : undefined} />
    {onOpen && referenceNotice(model.value.dataType) && <p role="status" className="text-xs text-theme-secondary">{referenceNotice(model.value.dataType)}</p>}
  </>;
  if (model.kind === 'dataType') {
    const hasMemberDefinitions = model.value.members.length > 0 || model.value.resolution !== 'Declared'
      || result.sourceElements?.some(element => element.parentPath === result.sourceElementPath && element.name === 'Members');
    return <DataTypePanels name={model.value.name} view={typeView} onViewChange={setTypeView}
      table={hasMemberDefinitions ? <DataTypeTable dataType={model.value} allDataTypes={[...linkCatalog]}
        onDataTypeSelect={onOpen ? type => openType(type.name) : undefined} referenceNotice={referenceNotice} />
        : <p className="text-sm text-theme-secondary">Member definitions were not supplied. View the original to inspect the captured definition.</p>}
      other={<ExportedProperties result={result} />} />;
  }
  return <>
    <ExportedProperties result={result} />
    {model.value.data?.some(data => data.values.some(value => value.kind === 'configuration')) &&
      <ConfigurationTable pinName data={model.value.data} />}
    {onOpen && resolveACDDataType(index, model.value.dataType, result.dataTypeCatalog) &&
      <Button variant="ghost" size="sm" aria-label={`Open Data type: ${model.value.dataType}`}
        onClick={() => openType(model.value.dataType)}>Data type: {model.value.dataType}</Button>}
    {onOpen && model.value.dataType && !resolveACDDataType(index, model.value.dataType, result.dataTypeCatalog)
      && !result.dataTypeCatalog?.some(type => dataTypeNameKey(type.name) === dataTypeNameKey(model.value.dataType) && type.resolution === 'Atomic') &&
      <p role="status" className="text-xs text-theme-secondary">The data type {model.value.dataType} has no unambiguous exported definition. View the original to inspect its type reference.</p>}
    <div className="h-80"><TagTable tags={[model.value]} dataTypes={result.dataTypeCatalog} /></div>
    {model.value.value === undefined && !model.value.data?.length &&
      <p role="status" className="text-xs text-theme-secondary">Value not supplied. View the original to inspect the captured declaration.</p>}
    {!!model.value.data?.length && <DataRepresentations data={model.value.data} catalog={[...linkCatalog]}
      onOpen={onOpen ? openView : undefined} label="Tag data representations" />}
  </>;
}

function SelectedProperties({ result, index, onOpen }: { result: ExplodedPreviewPropertyResult; index: ExplodedPreviewIndex; onOpen?: OpenSelection }) {
  const model = result.model;
  const documentation = [{ label: 'Description', value: model?.value.description },
    ...(model?.kind === 'aoi' ? [{ label: 'Revision note', value: model.value.revisionNote }, { label: 'Additional help text', value: model.value.helpText }] : []),
  ].filter(field => field.value !== undefined);
  return <>
    {!!documentation.length && <MetadataPropertyList fields={documentation} />}
    {model?.kind === 'module' && result.sourceElements && result.sourceElementPath
      ? <div className="h-[28rem] min-h-0"><ModuleInfoTable tableOnly pinName className="l5x-attribute-table"
        module={model.value} sourceElements={result.sourceElements} initialPath={result.sourceElementPath} /></div>
      : <ExportedProperties result={result} />}
    {model?.kind === 'task' && (result.sourceElements?.some(element => element.name === 'ScheduledPrograms' && element.parentPath === result.sourceElementPath)
      ? <OrderedItems items={model.value.scheduledProgramNames} label="Scheduled programs" summary={name => {
        const programs = (index.programs ?? []).filter(program => program.nameAvailable !== false && program.name.toUpperCase() === name.toUpperCase());
        const properties = programs.length === 1 ? (index.propertyEntries ?? []).filter(entry => entry.kind === 'program' && entry.sourcePath === programs[0].sourcePath) : [];
        return properties.length === 1 && onOpen
          ? <Button variant="ghost" size="sm" aria-label={`Open scheduled program ${name}`} onClick={() => onOpen({ kind: 'properties', entry: properties[0] })}>{name}</Button>
          : <span>{name} <span className="text-theme-secondary">Program properties unavailable or ambiguous.</span></span>;
      }} />
      : <p role="status" className="text-xs text-theme-secondary">Schedule not supplied. View the original to inspect the captured task.</p>)}
  </>;
}

function SelectedEntity({ index, source, selection, showRaw, onOpen }: {
  index: ExplodedPreviewIndex;
  source: CapturedACDSource;
  selection: EntitySelection;
  showRaw: (path?: string) => void;
  onOpen?: OpenSelection;
}) {
  const [loaded, setLoaded] = useState<{
    index: ExplodedPreviewIndex; source: CapturedACDSource; selection: EntitySelection; result: SelectedResult;
  }>();
  const result = loaded?.index === index && loaded.source === source && loaded.selection === selection ? loaded.result : undefined;
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    const save = (result: SelectedResult) => {
      if (!signal.aborted) setLoaded({ index, source, selection, result });
    };
    const load = async () => {
      try {
        const selectedSource = source.withSignal?.(signal) ?? source;
        if (selection.kind === 'declaration') save({ kind: 'declaration', value: await loadExplodedPreviewDeclaration(selectedSource, index, selection.entry, { signal }) });
        else save({ kind: 'properties', value: await loadExplodedPreviewProperties(selectedSource, index, selection.entry, { signal }) });
      } catch {
        save({ kind: 'unreadable' });
      }
    };
    void load();
    return () => controller.abort();
  }, [index, source, selection]);

  const dataType = result?.kind === 'declaration' && result.value.model?.kind === 'dataType';
  const failed = result && (result.kind === 'unreadable' || !result.value.model);
  return <div className="flex h-full min-h-0 flex-col overflow-hidden">
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-theme-default px-3 py-2">
      <h3 className="min-w-0 truncate text-sm font-semibold text-theme-primary">{selection.entry.name}</h3>
      {!failed && <Button size="sm" variant="secondary" className="shrink-0" onClick={() => showRaw(selection.entry.sourcePath)}>View original</Button>}
    </div>
    {!result ? <LoadingState message="Loading selected content…" /> : failed ? <PlcProblemState
      onShowRaw={() => showRaw(selection.entry.sourcePath)}>
      <p>
        The selected content could not be displayed. View the original to inspect its captured contents.
      </p>
      {result.kind !== 'unreadable' && <ACDParserStatus label="Current version" diagnostics={result.value.diagnostics} />}
    </PlcProblemState> : <div className={dataType ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'min-h-0 flex-1 space-y-4 overflow-auto p-4'}>
      {!!result.value.diagnostics.length && <div role="status" className="text-xs text-theme-secondary">
        <ul className="list-disc space-y-1 pl-4">{result.value.diagnostics.map((diagnostic, index) => <li key={index}>{diagnostic.message}</li>)}</ul>
      </div>}
      {result.kind === 'declaration' && <SelectedDeclaration result={result.value} index={index} onOpen={onOpen} />}
      {result.kind === 'properties' && result.value.model && <SelectedProperties result={result.value} index={index} onOpen={onOpen} />}
    </div>}
  </div>;
}

function ACDCollection({ index, source, selection, showRaw, onOpen, onSelectionChange }: {
  index: ExplodedPreviewIndex; source: CapturedACDSource;
  selection: Extract<ACDContentSelection, { kind: 'collection' }>; showRaw: (path?: string) => void; onOpen?: OpenSelection;
  onSelectionChange?: (path?: string) => void;
}) {
  const rows = useMemo(() => index.declarations.filter(entry => entry.scope === selection.scope
    && (entry.ownerPath ?? '') === selection.ownerPath && selection.kinds.includes(entry.kind)).map((entry, occurrence) => ({
      id: JSON.stringify([entry.sourcePath, entry.kind, entry.name, occurrence]), metadata: Object.values(entry.attributes),
      entry, selection: { kind: 'declaration' as const, entry }, name: entry.name, dataType: entry.dataType, usage: entry.attributes.Usage,
      collection: entry.kind === 'tag' ? 'Tags' : entry.kind === 'parameter' ? 'Parameters' : entry.kind === 'localTag' ? 'Local Tags' : 'Data Types',
      valueSummary: 'Inspect value',
    })), [index, selection]);
  const expanded = useCallback((row?: typeof rows[number]) => onSelectionChange?.(row?.entry.sourcePath), [onSelectionChange]);
  useEffect(() => () => onSelectionChange?.(undefined), [onSelectionChange]);
  const owners = [...index.programs, ...index.aois].filter(owner => owner.kind === selection.scope && owner.sourcePath === selection.ownerPath);
  const supplied = owners.length === 1 ? owners[0].declarationCollections : undefined;
  const unavailable = owners.length === 1 && hasUnavailableOwnerDeclarations(index, owners[0]);
  const collectionLabel = (kind: ExplodedPreviewDeclaration['kind']) => kind === 'tag' ? 'Tags' : kind === 'parameter' ? 'Parameters' : kind === 'localTag' ? 'Local Tags' : 'Data Types';
  const missingKinds = selection.kinds.filter(kind => !rows.some(row => row.entry.kind === kind));
  const original = selection.ownerPath || index.propertyEntries?.find(entry => entry.kind === 'controller')?.sourcePath;
  return <div className="flex h-full min-h-0 flex-col overflow-hidden">
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-theme-default px-3 py-2">
      <h3 className="min-w-0 truncate text-sm font-semibold text-theme-primary">{selection.name}</h3>
      {original && <Button size="sm" variant="secondary" onClick={() => showRaw(original)}>View collection original</Button>}
    </div>
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4">
      {unavailable && <p role="status" className="text-sm text-theme-secondary">Some declaration metadata is unavailable. View the owning original to inspect the captured collection.</p>}
      {rows.length > 0 && <DeclarationCollection rows={rows} label={selection.scope === 'program' ? 'Program declarations' : selection.name}
        onExpandedChange={expanded}
        searchLabel={selection.scope === 'aoi' ? 'Find AOI declaration' : undefined}>
        {row => <SelectedEntity index={index} source={source} selection={row.selection} showRaw={showRaw} onOpen={onOpen} />}
      </DeclarationCollection>}
      {missingKinds.map(kind => <p key={kind} role="status" className="text-sm text-theme-secondary">{collectionLabel(kind)}: {unavailable
        ? 'Unavailable. The indexed declarations may be incomplete.' : supplied === undefined
        ? 'Availability not supplied. View the owning original to inspect the captured collection.'
        : kind !== 'dataType' && supplied.includes(kind) ? 'Empty in the exported owner.' : 'Not supplied in the exported owner.'}</p>)}
    </div>
  </div>;
}

function ACDSelectedContent(props: {
  index: ExplodedPreviewIndex; source: CapturedACDSource; selection: ACDContentSelection;
  showRaw: (path?: string) => void; onOpen?: OpenSelection;
  onSelectionChange?: (path?: string) => void;
}) {
  return props.selection.kind === 'collection'
    ? <ACDCollection {...props} selection={props.selection} />
    : <SelectedEntity {...props} selection={props.selection} />;
}

export default memo(ACDSelectedContent);
