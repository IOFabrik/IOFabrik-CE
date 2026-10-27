import { findL5XSourceElement } from '../../shared/l5x-document';
import { memo } from 'react';
import { AttributeTable, type PlcDocument } from 'ladder-visualizer';

export interface SourceDocuments {
  oldDocument?: PlcDocument;
  newDocument?: PlcDocument;
}

/** Objects are paired by the existing entity diff, never by XML occurrence paths. */
export const SourceAttributeComparison = memo(function SourceAttributeComparison({
  oldDocument, newDocument, oldValue, newValue,
}: SourceDocuments & { oldValue?: object; newValue?: object }) {
  const previous = oldValue && findL5XSourceElement(oldDocument, oldValue);
  const current = newValue && findL5XSourceElement(newDocument, newValue);
  if ((oldValue && !previous) || (newValue && !current)) return <p className="text-xs text-theme-secondary">
    Exported attributes are unavailable for one or both selections. View Raw to inspect the source.
  </p>;
  if (!previous && !current) return null;
  const descriptions = [
    { label: 'Previous description', value: oldValue && 'description' in oldValue ? oldValue.description : undefined },
    { label: 'Current description', value: newValue && 'description' in newValue ? newValue.description : undefined },
  ];
  return <section aria-label="Exported property comparison" className="space-y-2">
    <h3 className="text-xs font-semibold">Exported properties</h3>
    <div className="h-80"><AttributeTable previousAttributes={previous?.attributes}
      attributes={current?.attributes} compare label="Exported property changes" className="l5x-attribute-table" /></div>
    {descriptions.some(side => typeof side.value === 'string') && <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      {descriptions.map(side => <section key={side.label} aria-label={side.label} className="min-w-0 text-xs">
        <h4 className="font-semibold">{side.label}</h4>
        <p className="whitespace-pre-wrap break-words">{typeof side.value === 'string' ? side.value : 'Not supplied'}</p>
      </section>)}
    </div>}
  </section>;
});
