import { memo, useId, useMemo, useState } from 'react';
import { SourceAttributeInspector, ConfigurationTable, findSourceElement, type PlcDocument, type NormalizedController } from 'ladder-visualizer';
import { Button } from '../../../../shared/ui/button';
import { Table, TableBody, TableCell, TableHead, TableRow } from '../../../../shared/ui/table';
import { resolveMetadataTarget, formatMetadataValue, metadataLinkTitle, type MetadataField, type MetadataTarget } from './metadata-model';
import type { TabData } from './useTabs';

/** Structured declaration values and document summaries, separate from exported XML headers. */
export const MetadataPropertyList = memo(function MetadataPropertyList({ fields, onOpen }: {
  fields: MetadataField[];
  onOpen?: (data: TabData, title: string) => void;
}) {
  return <Table className="table-grid table-fixed text-xs" aria-label="Metadata fields"><TableBody>
    {fields.map((field, index) => <TableRow key={index}>
      <TableHead scope="row" className="h-auto w-2/5 break-words px-3 py-2 align-top">{field.label}</TableHead>
      <TableCell className="whitespace-pre-wrap break-words px-3 py-2 align-top [overflow-wrap:anywhere]">
        {field.link && onOpen ? <Button type="button" variant="ghost" size="sm"
          className="h-auto max-w-full justify-start whitespace-pre-wrap break-words p-0 text-left text-accent-primary underline [overflow-wrap:anywhere]"
          aria-label={`Open ${field.label}: ${formatMetadataValue(field.value)}`}
          onClick={() => onOpen(field.link!, metadataLinkTitle(field.link!))}>{formatMetadataValue(field.value)}</Button>
          : formatMetadataValue(field.value)}
      </TableCell>
    </TableRow>)}
  </TableBody></Table>;
});

function MetadataInspector({ controller, document, target, onOpen, onShowRaw, ambiguousProgramUids }: {
  document?: PlcDocument;
  controller: NormalizedController;
  target: MetadataTarget;
  ambiguousProgramUids?: ReadonlySet<string>;
  onOpen?: (data: TabData, title: string) => void;
  onShowRaw?: () => void;
}) {
  const headingId = useId();
  const model = useMemo(() => resolveMetadataTarget(controller, target, ambiguousProgramUids), [controller, target, ambiguousProgramUids]);
  const [expandedLinks, setExpandedLinks] = useState<{ value: object; count: number }>();
  const visibleLinks = expandedLinks?.value === model?.value ? expandedLinks?.count ?? 50 : 50;
  if (!model) return <section className="p-4 text-sm text-theme-secondary" aria-label="Missing metadata entity">
    <p>This entity is no longer in the file. Select another item in the Project Organizer.</p>
    {onShowRaw && <Button variant="ghost" size="sm" onClick={onShowRaw}>View Raw</Button>}
  </section>;

  const referenceType = model.catalogType && model.catalogType.resolution !== 'Declared'
    && !findSourceElement(document, model.value);

  return <section aria-labelledby={headingId} className="min-w-0 space-y-4 p-4 text-theme-primary">
    <h2 id={headingId} className="break-words text-sm font-semibold">{model.title}</h2>
    {document && !referenceType && 'description' in model.value && typeof model.value.description === 'string' &&
      <p className="whitespace-pre-wrap break-words text-xs">{model.value.description}</p>}
    {model.configurationData?.some(data => data.values.some(value => value.kind === 'configuration')) &&
      <ConfigurationTable pinName data={model.configurationData} />}
    {referenceType && <p className="text-xs text-theme-secondary">Catalog definition ({model.catalogType?.resolution}). Exported declarations take precedence.</p>}
    <div className="h-[28rem] min-h-0"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" document={referenceType ? undefined : document} value={model.value} /></div>
    {!!model.links.length && onOpen && <nav aria-label={target.kind === 'task' ? 'Program schedule' : 'Related views'}
      className="flex max-h-64 flex-wrap items-start gap-2 overflow-auto text-xs">
      {model.links.slice(0, visibleLinks).map((item, index) => item.link ? <Button key={index} variant="ghost" size="sm"
        className="h-auto max-w-full whitespace-pre-wrap break-words text-left [overflow-wrap:anywhere]"
        aria-label={`Open ${item.label}: ${formatMetadataValue(item.value)}`}
        onClick={() => onOpen(item.link!, metadataLinkTitle(item.link!))}>{item.label}: {formatMetadataValue(item.value)}</Button>
        : <span key={index} className="p-2">{item.label}: {formatMetadataValue(item.value)}</span>)}
      {model.links.length > visibleLinks && <Button variant="ghost" size="sm"
        onClick={() => setExpandedLinks({ value: model.value, count: visibleLinks + 50 })}>Show next 50 links</Button>}
    </nav>}
  </section>;
}

export default memo(MetadataInspector);
