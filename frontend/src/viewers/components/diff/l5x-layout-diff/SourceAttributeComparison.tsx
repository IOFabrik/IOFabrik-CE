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
  if (!oldDocument && !newDocument) return null;
  const previous = oldValue && findSourceElement(oldDocument, oldValue);
  const current = newValue && findSourceElement(newDocument, newValue);
  if ((oldValue && !previous) || (newValue && !current)) return <p className="text-xs text-theme-secondary">
    Exported attributes are unavailable for one or both selections. View Raw to inspect the source.
  </p>;
  if (!previous && !current) return null;
  return <section aria-label="Exported property comparison" className="space-y-2">
    <h3 className="text-xs font-semibold">Exported properties</h3>
    <div className="h-80"><AttributeTable previousAttributes={previous?.attributes}
      attributes={current?.attributes} compare label="Exported property changes" /></div>
  </section>;
});
