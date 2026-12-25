import { useEffect, useState } from 'react';
import {
  loadExplodedPreviewRoutine, SourceAttributeInspector,
  type ExplodedPreviewIndex,
  type ExplodedPreviewRoutineEntry,
  type ExplodedPreviewRoutineResult,
} from 'ladder-visualizer';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import { namesOmittedContent } from '../shared/content-warnings';
import { plcParserOptions } from '../shared/plc-parser-options';
import { L5XRoutineViewer } from './l5x/L5XRoutineViewer';
import { MetadataPropertyList } from './l5x/MetadataInspector';
import type { CapturedACDSource } from './acd-source';

export default function ACDSelectedRoutine({ index, source, selection, showRaw, fbdSheetIndex, onFbdSheetIndexChange }: {
  index: ExplodedPreviewIndex;
  source: CapturedACDSource;
  selection: ExplodedPreviewRoutineEntry;
  showRaw: () => void;
  fbdSheetIndex?: number;
  onFbdSheetIndexChange?: (sheetIndex: number) => void;
}) {
  const renderable = selection.type === 'RLL' || selection.type === 'ST' || selection.type === 'FBD';
  const [loaded, setLoaded] = useState<{
    index: ExplodedPreviewIndex; source: CapturedACDSource; id: string; result: ExplodedPreviewRoutineResult | 'unreadable';
  }>();
  const result = loaded?.index === index && loaded.source === source && loaded.id === selection.id ? loaded.result : undefined;
  // The routine below names the content that it leaves out.
  const diagnostics = !result || result === 'unreadable' ? []
    : result.routine ? result.diagnostics.filter(issue => !namesOmittedContent(issue)) : result.diagnostics;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const selectedSource = source.withSignal?.(signal) ?? source;
    void loadExplodedPreviewRoutine(selectedSource, index, selection.id, { ...plcParserOptions, signal }).then(routine => {
      if (!signal.aborted) setLoaded({ index, source, id: selection.id, result: routine });
    }, () => {
      if (!signal.aborted) setLoaded({ index, source, id: selection.id, result: 'unreadable' });
    });
    return () => controller.abort();
  }, [index, source, selection.id, renderable]);

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-theme-default px-3 py-2">
        <h3 className="min-w-0 truncate text-sm font-semibold text-theme-primary">{selection.name}</h3>
        <Button size="sm" variant="secondary" className="shrink-0" onClick={showRaw}>View original</Button>
      </div>
      {!renderable && <p className="p-4 text-sm text-theme-secondary">Graphical preview is unavailable for {selection.type} routines.</p>}
      {!result ? (
        <LoadingState message="Loading routine…" />
      ) : (
        <>
          {(result === 'unreadable' || (!result.routine && renderable)) && (
            <p role="status" className="p-4 text-sm text-theme-secondary">The routine could not be displayed. Use Raw to inspect the original.</p>
          )}
          {!!diagnostics.length && (
            <div role="status" className="max-h-24 shrink-0 overflow-auto border-b border-theme-default px-3 py-2 text-xs text-theme-secondary">
              <ul className="list-disc space-y-1 pl-4">
                {diagnostics.map((diagnostic, index) => <li key={index}>{diagnostic.message}</li>)}
              </ul>
            </div>
          )}
          {renderable && result !== 'unreadable' && result.routine?.description !== undefined && (
            <div className="max-h-32 shrink-0 overflow-auto px-3 py-2">
              <MetadataPropertyList fields={[{ label: 'Description', value: result.routine.description }]} />
            </div>
          )}
          {result !== 'unreadable' && result.sourceElements && result.sourceElementPath && (
            <details className="shrink-0 border-b border-theme-default px-3 py-2 text-xs text-theme-secondary">
              <summary>Routine properties</summary>
              <div className="h-80"><SourceAttributeInspector pinName sourceElements={result.sourceElements} initialPath={result.sourceElementPath} /></div>
            </details>
          )}
          {result !== 'unreadable' && result.routine && (
            <div className="min-h-0 flex-1 overflow-hidden">
              <L5XRoutineViewer routine={result.routine}
                fbdSheetIndex={fbdSheetIndex} onFbdSheetIndexChange={onFbdSheetIndexChange} />
            </div>
          )}
        </>
      )}
    </>
  );
}
