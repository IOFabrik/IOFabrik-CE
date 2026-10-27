import { memo, useMemo } from 'react';
import { AttributeTable, SourceAttributeInspector, type PlcDocument } from 'ladder-visualizer';
import { findL5XSourceElement } from '../../shared/l5x-document';

/** Only the selected entity's table; navigation belongs to the Project Organizer. */
const ElementProperties = memo(function ElementProperties({ document, value }: { document?: PlcDocument; value: object }) {
  const element = useMemo(() => findL5XSourceElement(document, value), [document, value]);

  if (!document) return <SourceAttributeInspector value={value} className="l5x-attribute-table" />;
  if (!element) return <p className="text-xs text-theme-secondary">Exported attributes are unavailable for this selection.</p>;
  return <AttributeTable key={element.sourcePath} attributes={element.attributes}
    label={`${element.name}${element.attributes.Name ? `: ${element.attributes.Name}` : ''} attributes`} className="l5x-attribute-table" />;
});

export default ElementProperties;
