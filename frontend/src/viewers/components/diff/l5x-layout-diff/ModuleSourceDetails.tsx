import { memo, useMemo } from 'react';
import { findSourceElement, ModuleInfoTable, SourceAttributeInspector, type NormalizedModule, type PlcDocument, type PlcSourceElement } from 'ladder-visualizer';

/** Native port occurrences are inspected independently; an ID alone does not pair revisions. */
export const ModuleSourceDetails = memo(function ModuleSourceDetails({ module, document, sourceElements, initialPath, sourceLocation, label }: {
  module: NormalizedModule; document?: PlcDocument; sourceElements?: readonly PlcSourceElement[];
  initialPath?: string; sourceLocation?: string; label: string;
}) {
  const ports = useMemo(() => {
    const elements = sourceElements ?? document?.sourceElements;
    const rootPath = initialPath ?? findSourceElement(document, module)?.sourcePath;
    if (!rootPath) return [];
    const parents = new Set(elements?.filter(element => element.parentPath === rootPath && element.name === 'Ports')
      .map(element => element.sourcePath));
    return elements?.filter(element => element.name === 'Port' && parents.has(element.parentPath ?? '')) ?? [];
  }, [document, module, sourceElements, initialPath]);
  return <div className="min-w-0 space-y-3">
    <div className="h-80"><ModuleInfoTable document={document} sourceElements={sourceElements} initialPath={initialPath}
      module={module} tableOnly pinName className="l5x-attribute-table" /></div>
    {ports.length > 0 && <section aria-label={`${label} module ports`} className="space-y-3">
      <h4 className="text-xs font-semibold">Exported ports</h4>
      {ports.map(port => <section key={port.sourcePath} aria-label={`${label} Port ${port.attributes.Id ?? 'not supplied'} exported properties`} className="min-w-0 space-y-1">
        <p className="break-all font-mono text-xs text-theme-secondary">{sourceLocation ?? port.sourcePath}</p>
        <div className="h-60"><SourceAttributeInspector document={document} sourceElements={sourceElements}
          initialPath={port.sourcePath} tableOnly pinName className="l5x-attribute-table" /></div>
      </section>)}
    </section>}
  </div>;
});
