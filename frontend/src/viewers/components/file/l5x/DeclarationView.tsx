import { SourceAttributeInspector, ConfigurationTable, type PlcDocument } from 'ladder-visualizer';
import { memo, useMemo, useState } from 'react';
import type {
  AOILocalTag, AOIParameter, NormalizedController, NormalizedDecoratedTagValue,
  NormalizedProgramLocalTag, NormalizedProgramParameter, NormalizedTagComment, NormalizedTagData, PlcSourceElement,
} from 'ladder-visualizer';
import { MetadataPropertyList } from './MetadataInspector';
import { formatMetadataDimensions, formatMetadataValue, type MetadataField } from './metadata-model';
import type { TabData } from './useTabs';
import OrderedItems from './OrderedItems';
import { Button } from '../../../../shared/ui/button';
import { Input } from '../../../../shared/ui/input';
import { findReferencedDataType } from './data-type-reference';

export type Declaration = AOIParameter | AOILocalTag | NormalizedProgramLocalTag | NormalizedProgramParameter;
type OpenView = (data: TabData, title: string) => void;
type Catalog = NormalizedController['dataTypes'];

const DecoratedValue = memo(function DecoratedValue({ value, catalog, onOpen }: {
  value: NormalizedDecoratedTagValue; catalog: Catalog; onOpen?: OpenView;
}) {
  if (value.kind === 'configuration') return <ConfigurationTable pinName data={[{ values: [value] }]} />;
  const referencedType = value.kind === 'alarm' ? undefined : findReferencedDataType(catalog, value.dataType);
  const fields: MetadataField[] = value.kind === 'alarm'
    ? [{ label: 'Alarm type', value: value.alarmType }, { label: 'Alarm class', value: value.alarmClass },
      { label: 'HMI command', value: value.hmiCommand }]
    : [{ label: 'Name', value: value.name }, { label: 'Data type', value: value.dataType,
      link: referencedType ? { type: 'data-type', dataTypeName: referencedType.name } : undefined },
    ...('radix' in value ? [{ label: 'Radix', value: value.radix }] : [])];
  if (value.kind === 'atomic') fields.push({ label: 'Value', value: value.value }, { label: 'Force value', value: value.forceValue });
  if (value.kind === 'array') fields.push({ label: 'Dimensions', value: formatMetadataDimensions(value.dimensions) });
  return <>
    <MetadataPropertyList fields={fields} onOpen={onOpen} />
    {value.kind === 'structure' && <DecoratedValues values={value.members} catalog={catalog} onOpen={onOpen} label="Members" />}
    {value.kind === 'array' && <OrderedItems items={value.elements} label="Array elements"
      summary={element => `[${element.index.join(',')}]${element.value !== undefined ? ` = ${formatMetadataValue(element.value)}` : ''}`}>
      {element => <>
        <MetadataPropertyList fields={[{ label: 'Value', value: element.value }, { label: 'Force value', value: element.forceValue }]} onOpen={onOpen} />
        <DecoratedValues values={element.structures} catalog={catalog} onOpen={onOpen} label="Structures" />
      </>}
    </OrderedItems>}
    {value.kind === 'alarm' && <>
      <OrderedItems items={Object.entries(value.parameters)} label="Alarm parameters" summary={([name]) => name}>
        {([name, parameter]) => <MetadataPropertyList fields={[{ label: name, value: parameter }]} onOpen={onOpen} />}
      </OrderedItems>
      <OrderedItems items={value.messages ?? []} label="Alarm messages" summary={message => formatMetadataValue(message.text)}>
        {message => <MetadataPropertyList fields={Object.entries(message).map(([label, entry]) => ({ label, value: entry }))} onOpen={onOpen} />}
      </OrderedItems>
    </>}
  </>;
});

export const DecoratedValues = memo(function DecoratedValues({ values, catalog, onOpen, label }: {
  values: NormalizedDecoratedTagValue[]; catalog: Catalog; onOpen?: OpenView; label: string;
}) {
  return <OrderedItems items={values} label={label} summary={value => value.kind === 'configuration' ? value.elementName : value.kind === 'alarm' ? `${value.alarmType} alarm`
    : `${value.name ?? value.dataType ?? value.kind}${value.kind === 'atomic' ? ` = ${formatMetadataValue(value.value)}` : ''}`}>
    {value => <DecoratedValue value={value} catalog={catalog} onOpen={onOpen} />}
  </OrderedItems>;
});

const DeclarationComments = memo(function DeclarationComments({ comments, onOpen }: { comments?: NormalizedTagComment[]; onOpen?: OpenView }) {
  if (comments === undefined) return <p className="text-xs text-theme-secondary">Comments: Not supplied</p>;
  return <OrderedItems items={comments} label="Operand comments" summary={comment => `Operand: ${formatMetadataValue(comment.operand)}`}>
    {comment => <>
      <MetadataPropertyList fields={[{ label: 'Operand', value: comment.operand }, { label: 'Unused', value: comment.unused }]} onOpen={onOpen} />
      <OrderedItems items={comment.values} label="Comment values" summary={text => formatMetadataValue(text)}>
        {text => <p className="whitespace-pre-wrap break-words text-xs">{formatMetadataValue(text)}</p>}
      </OrderedItems>
      <OrderedItems items={comment.localizedTexts} label="Localized comments" summary={text => formatMetadataValue(text.language)}>
        {text => <MetadataPropertyList fields={[{ label: 'Language', value: text.language }, { label: 'Text', value: text.text }]} onOpen={onOpen} />}
      </OrderedItems>
    </>}
  </OrderedItems>;
});

/** Preserve each exported value representation through the same detail presentation. */
export const DataRepresentations = memo(function DataRepresentations({ data, catalog, onOpen, label = 'Default representations' }: {
  data: readonly NormalizedTagData[]; catalog: Catalog; onOpen?: OpenView; label?: string;
}) {
  return <OrderedItems items={data} label={label} summary={entry => formatMetadataValue(entry.format)}>
    {entry => <>
      <MetadataPropertyList fields={[{ label: 'Format', value: entry.format }, { label: 'Length', value: entry.length }]} onOpen={onOpen} />
      {entry.text !== undefined && <section aria-label={label === 'Default representations' ? 'Source default text' : 'Source value text'}>
        <h4 className="mb-2 text-xs font-medium">Source text</h4>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-theme-elevated p-3 text-xs [overflow-wrap:anywhere]">{formatMetadataValue(entry.text)}</pre>
      </section>}
      <DecoratedValues values={entry.values} catalog={catalog} onOpen={onOpen} label="Decorated values" />
    </>}
  </OrderedItems>;
});

export const DeclarationDetails = memo(function DeclarationDetails({ declaration, catalog, onOpen, document, sourcePath, sourceElements, browseExportedAttributes = false }: {
  declaration: Declaration; catalog: Catalog; onOpen?: OpenView; document?: PlcDocument; sourcePath?: string;
  sourceElements?: readonly PlcSourceElement[]; browseExportedAttributes?: boolean;
}) {
  const defaults: NormalizedTagData[] | undefined = useMemo(() => declaration.defaultData === undefined ? undefined
    : Array.isArray(declaration.defaultData) ? declaration.defaultData : [declaration.defaultData], [declaration]);
  const referencedType = findReferencedDataType(catalog, declaration.dataType);
  return <>
    <div className="h-80"><SourceAttributeInspector tableOnly={!browseExportedAttributes} pinName className="l5x-attribute-table"
      document={document} sourceElements={sourceElements} value={declaration} initialPath={sourcePath} /></div>
    {(document || sourceElements) && declaration.description !== undefined &&
      <MetadataPropertyList fields={[{ label: 'Description', value: declaration.description }]} />}
    {onOpen && referencedType &&
      <Button variant="ghost" size="sm" aria-label={`Open Data type: ${declaration.dataType}`}
        onClick={() => onOpen({ type: 'data-type', dataTypeName: referencedType.name }, referencedType.name)}>Data type: {declaration.dataType}</Button>}
    <h3 className="text-xs font-semibold">Comments</h3>
    <DeclarationComments comments={declaration.comments} onOpen={onOpen} />
    <h3 className="text-xs font-semibold">Defaults</h3>
    {defaults === undefined ? <MetadataPropertyList fields={[{ label: 'Default value', value: 'defaultValue' in declaration ? declaration.defaultValue : undefined }]} onOpen={onOpen} />
      : <DataRepresentations data={defaults} catalog={catalog} onOpen={onOpen} />}
  </>;
});

function DeclarationView({ declarations, catalog, onOpen, document }: {
  declarations: readonly Declaration[]; catalog: Catalog; onOpen?: OpenView; document?: PlcDocument;
}) {
  const [search, setSearch] = useState('');
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? declarations.filter(declaration => [declaration.name, declaration.dataType,
      'usage' in declaration ? declaration.usage : ''].some(value => value.toLowerCase().includes(query))) : declarations;
  }, [declarations, search]);
  return <div className="space-y-3">
    <Input aria-label="Filter declarations" placeholder="Filter by name, type, or usage" className="h-8 text-xs"
      value={search} onChange={event => setSearch(event.target.value)} />
    {filtered.length === 0 && search && <p className="text-xs text-theme-secondary">No matching declarations. Try another name, type, or usage.</p>}
    <OrderedItems items={filtered} label="Declarations" summary={declaration => <span className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
    <span className="font-medium">{declaration.name}</span>{' '}
    <span className="text-theme-secondary">{declaration.dataType}</span>
    {'usage' in declaration && <>{' '}<span className="text-theme-secondary">{declaration.usage}</span></>}
  </span>}>
    {declaration => <DeclarationDetails document={document} declaration={declaration} catalog={catalog} onOpen={onOpen} />}
  </OrderedItems></div>;
}

export default memo(DeclarationView);
