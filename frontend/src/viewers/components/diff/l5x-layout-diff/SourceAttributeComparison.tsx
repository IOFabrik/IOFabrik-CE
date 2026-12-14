import { memo } from 'react';
import { AttributeTable, findSourceElement, type PlcDocument } from 'ladder-visualizer';

export interface SourceDocuments {
  oldDocument?: PlcDocument;
  newDocument?: PlcDocument;
}

/** Objects are paired by the existing entity diff, never by XML occurrence paths. */
export const SourceAttributeComparison = memo(function SourceAttributeComparison({
  oldDocument, newDocument, oldValue, newValue,
}: SourceDocuments & { oldValue?: object; newValue?: object }) {
  const previous = oldValue && findSourceElement(oldDocument, oldValue);
  const current = newValue && findSourceElement(newDocument, newValue);
  if ((oldValue && !previous) || (newValue && !current)) return <p className="text-xs text-theme-secondary">
    Exported attributes are unavailable for one or both selections. View Raw to inspect the source.
  </p>;
  if (!previous && !current) return null;
  return <ResolvedSourceAttributeComparison previousAttributes={previous?.attributes} attributes={current?.attributes}
    previousDescription={oldValue && 'description' in oldValue ? oldValue.description : undefined}
    description={newValue && 'description' in newValue ? newValue.description : undefined} />;
});

/** Display source attributes and loaded descriptions after each adapter resolves its own source identity. */
export const ResolvedSourceAttributeComparison = memo(function ResolvedSourceAttributeComparison({
  previousAttributes, attributes, previousDescription, description, compare = true,
}: {
  previousAttributes?: Record<string, string>; attributes?: Record<string, string>;
  previousDescription?: unknown; description?: unknown; compare?: boolean;
}) {
  return <section aria-label="Exported property comparison" className="space-y-2">
    {compare && (previousAttributes || attributes) && <>
      <h3 className="text-xs font-semibold">Exported properties</h3>
      <div className="h-80"><AttributeTable pinName previousAttributes={previousAttributes}
        attributes={attributes} compare label="Exported property changes" className="l5x-attribute-table" /></div>
    </>}
    <RevisionDescriptions previousDescription={previousDescription} description={description} />
  </section>;
});

export const RevisionDescriptions = memo(function RevisionDescriptions({ previousDescription, description }: {
  previousDescription?: unknown;
  description?: unknown;
}) {
  if (typeof previousDescription !== 'string' && typeof description !== 'string') return null;
  const descriptions = [
    { label: 'Previous description', value: previousDescription },
    { label: 'Current description', value: description },
  ];
  return <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
    {descriptions.map(side => <section key={side.label} aria-label={side.label} className="min-w-0 text-xs">
      <h4 className="font-semibold">{side.label}</h4>
      <p className="whitespace-pre-wrap break-words">{typeof side.value === 'string' ? side.value : 'Not supplied'}</p>
    </section>)}
  </div>;
});
