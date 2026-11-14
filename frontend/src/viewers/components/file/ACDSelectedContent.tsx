import { memo, useEffect, useState } from 'react';
import {
  ConfigurationTable, loadExplodedPreviewDeclaration, loadExplodedPreviewProperties,
  ModuleInfoTable, SourceAttributeInspector, TagTable,
  type ExplodedPreviewDeclaration, type ExplodedPreviewDeclarationResult, type ExplodedPreviewIndex,
  type ExplodedPreviewPropertyEntry, type ExplodedPreviewPropertyResult, type VerifiedExplodedPreviewSource,
} from 'ladder-visualizer';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import { DataTypeTable } from './l5x/DataTypeTable';
import { DeclarationDetails } from './l5x/DeclarationView';
import { MetadataPropertyList } from './l5x/MetadataInspector';

export type ACDContentSelection =
  | { readonly kind: 'declaration'; readonly entry: ExplodedPreviewDeclaration }
  | { readonly kind: 'properties'; readonly entry: ExplodedPreviewPropertyEntry };

type SelectedResult =
  | { kind: 'declaration'; value: ExplodedPreviewDeclarationResult }
  | { kind: 'properties'; value: ExplodedPreviewPropertyResult }
  | { kind: 'unreadable' };

function ExportedProperties({ result }: { result: ExplodedPreviewDeclarationResult | ExplodedPreviewPropertyResult }) {
  if (!result.sourceElements || !result.sourceElementPath) return <p className="text-sm text-theme-secondary">
    Exported attributes are unavailable for this selection. View the original to inspect its captured contents.
  </p>;
  return <div className="h-[28rem] min-h-0">
    <SourceAttributeInspector pinName className="l5x-attribute-table"
      sourceElements={result.sourceElements} initialPath={result.sourceElementPath} />
  </div>;
}

function SelectedDeclaration({ result }: { result: ExplodedPreviewDeclarationResult }) {
  const model = result.model;
  if (!model) return null;
  if (model.kind !== 'tag' && model.kind !== 'dataType') return <DeclarationDetails
    declaration={model.value} catalog={[...(result.dataTypeCatalog ?? [])]}
    sourceElements={result.sourceElements ?? []} sourcePath={result.sourceElementPath} browseExportedAttributes />;
  if (model.kind === 'dataType') {
    const hasMemberDefinitions = model.value.members.length > 0 || model.value.resolution !== 'Declared'
      || result.sourceElements?.some(element => element.parentPath === result.sourceElementPath && element.name === 'Members');
    return <>
      <ExportedProperties result={result} />
      {hasMemberDefinitions ? <div className="min-h-48"><DataTypeTable dataType={model.value} allDataTypes={[...(result.dataTypeCatalog ?? [])]} /></div>
        : <p className="text-sm text-theme-secondary">Member definitions were not supplied. View the original to inspect the captured definition.</p>}
    </>;
  }
  return <>
    <ExportedProperties result={result} />
    {model.value.data?.some(data => data.values.some(value => value.kind === 'configuration')) &&
      <ConfigurationTable pinName data={model.value.data} />}
    <TagTable tags={[model.value]} dataTypes={result.dataTypeCatalog} />
  </>;
}

function SelectedProperties({ result }: { result: ExplodedPreviewPropertyResult }) {
  const model = result.model;
  const documentation = [{ label: 'Description', value: model?.value.description },
    ...(model?.kind === 'aoi' ? [{ label: 'Revision note', value: model.value.revisionNote }, { label: 'Additional help text', value: model.value.helpText }] : []),
  ].filter(field => field.value !== undefined);
  return <>
    {!!documentation.length && <MetadataPropertyList fields={documentation} />}
    {model?.kind === 'module' && result.sourceElements && result.sourceElementPath
      ? <div className="h-[28rem] min-h-0"><ModuleInfoTable pinName className="l5x-attribute-table"
        module={model.value} sourceElements={result.sourceElements} initialPath={result.sourceElementPath} /></div>
      : <ExportedProperties result={result} />}
  </>;
}

function ACDSelectedContent({ index, source, selection, showRaw }: {
  index: ExplodedPreviewIndex;
  source: VerifiedExplodedPreviewSource;
  selection: ACDContentSelection;
  showRaw: () => void;
}) {
  const [loaded, setLoaded] = useState<{
    index: ExplodedPreviewIndex; source: VerifiedExplodedPreviewSource; selection: ACDContentSelection; result: SelectedResult;
  }>();
  const result = loaded?.index === index && loaded.source === source && loaded.selection === selection ? loaded.result : undefined;
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    const save = (result: SelectedResult) => {
      if (!signal.aborted) setLoaded({ index, source, selection, result });
    };
    const load = async () => {
      try {
        if (selection.kind === 'declaration') save({ kind: 'declaration', value: await loadExplodedPreviewDeclaration(source, index, selection.entry, { signal }) });
        else save({ kind: 'properties', value: await loadExplodedPreviewProperties(source, index, selection.entry, { signal }) });
      } catch {
        save({ kind: 'unreadable' });
      }
    };
    void load();
    return () => controller.abort();
  }, [index, source, selection]);

  return <div className="flex h-full min-h-0 flex-col overflow-hidden">
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-theme-default px-3 py-2">
      <h3 className="min-w-0 truncate text-sm font-semibold text-theme-primary">{selection.entry.name}</h3>
      <Button size="sm" variant="secondary" className="shrink-0" onClick={showRaw}>View original</Button>
    </div>
    {!result ? <LoadingState message="Loading selected content…" /> : <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
      {(result.kind === 'unreadable' || !result.value.model) && <p role="status" className="text-sm text-theme-secondary">
        The selected content could not be displayed. View the original to inspect its captured contents.
      </p>}
      {result.kind !== 'unreadable' && !!result.value.diagnostics.length && <div role="status" className="text-xs text-theme-secondary">
        <ul className="list-disc space-y-1 pl-4">{result.value.diagnostics.map((diagnostic, index) => <li key={index}>{diagnostic.message}</li>)}</ul>
      </div>}
      {result.kind === 'declaration' && <SelectedDeclaration result={result.value} />}
      {result.kind === 'properties' && result.value.model && <SelectedProperties result={result.value} />}
    </div>}
  </div>;
}

export default memo(ACDSelectedContent);
