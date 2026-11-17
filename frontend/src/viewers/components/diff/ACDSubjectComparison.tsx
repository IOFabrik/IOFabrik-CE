import { memo, useCallback } from 'react';
import { useLayout } from '../../../context/LayoutContext';
import { Button } from '../../../shared/ui/button';
import { NavigationComparisonInspector } from './l5x-layout-diff/NavigationComparisonInspector';
import type { L5XDiffNavigationEntity } from './l5x-layout-diff/types';
import type { CapturedACDSubject } from './acd-comparison';
import type { TabData } from '../file/l5x/useTabs';

function entryLocation(entity: L5XDiffNavigationEntity): string {
  const side = entity.oldSelection && entity.newSelection ? 'Previous and current versions'
    : entity.newSelection ? 'Current version' : 'Previous version';
  const selection = entity.newSelection ?? entity.oldSelection;
  return [side, selection?.origins[0]?.filePath, selection?.sourcePath].filter(Boolean).join(' · ');
}

/** A physical Git subject keeps its notice and every exact owning PLC destination. */
export const ACDSubjectComparison = memo(function ACDSubjectComparison({ subject, entities, onOpen, onOpenData }: {
  subject: CapturedACDSubject;
  entities: readonly L5XDiffNavigationEntity[];
  onOpen: (id: string) => void;
  onOpenData: (data: TabData, title: string, original?: object, side?: 'old' | 'new') => void;
}) {
  const { theme } = useLayout();
  const entity = entities.find(entry => entry.changes.length) ?? entities[0];
  const problem = subject.problem ?? (subject.scoped?.state === 'unavailable'
    ? 'This file comparison is unavailable. Use Raw to inspect its captured original files.' : undefined);
  const open = useCallback((id: string) => onOpen(id), [onOpen]);
  return <section aria-label="PLC file comparison" className="flex h-full min-h-0 flex-col overflow-hidden text-theme-primary">
    <div className="shrink-0 space-y-2 border-b border-theme-default p-3 text-xs">
      <h2 className="break-all font-semibold">{subject.record.file.path}</h2>
      {problem ? <p role="status" className="text-theme-secondary">{problem}</p>
        : <p className="text-theme-secondary">{subject.scoped?.state === 'changed' ? 'Supported changes are available.'
          : subject.scoped?.state === 'source-only' ? 'Original source differs. No supported direct field changes were established.' : 'No supported direct field changes.'}</p>}
      {subject.scoped?.correspondence.length ? <p role="status" className="text-theme-secondary">Some entries have uncertain counterparts. Inspect each original occurrence or use Raw.</p> : null}
      {entities.length > 1 && <div aria-label="Owning PLC entries" className="flex flex-wrap gap-1">
        {entities.map(entry => <Button key={entry.tab.id} variant="ghost" size="sm" className="h-auto max-w-full whitespace-normal text-left text-xs"
          onClick={() => open(entry.tab.id)} aria-label={`Open ${entry.tab.title} · ${entryLocation(entry)}`}>
          <span>{entry.tab.title}{entry.tab.subtitle ? ` (${entry.tab.subtitle})` : ''}<span className="block break-all text-theme-secondary">{entryLocation(entry)}</span></span>
        </Button>)}
      </div>}
    </div>
    <div className="min-h-0 flex-1 overflow-auto">
      {entity ? <NavigationComparisonInspector entity={entity} isDarkMode={theme === 'dark'
        || theme === 'system' && document.documentElement.classList.contains('dark')} onOpen={onOpenData} />
        : <p className="p-4 text-sm text-theme-secondary">A structured view is unavailable for this file. Use Raw to inspect its captured original bytes.</p>}
    </div>
  </section>;
});
