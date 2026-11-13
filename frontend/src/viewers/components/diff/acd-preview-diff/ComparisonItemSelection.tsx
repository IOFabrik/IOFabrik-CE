import { memo, useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Button } from '../../../../shared/ui/button';
import type { ComparisonSummary } from './comparison-session';

/** Collection destinations keep their L5X scope while details load one item at a time. */
function ComparisonItemSelection({ pairs, summaries, selectedId, onSelect, label = 'Declarations in this collection' }: {
  pairs: { id: string; name: string }[]; label?: string; summaries: ReadonlyMap<string, ComparisonSummary>; selectedId?: string;
  onSelect: (id: string) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({ count: pairs.length, getScrollElement: () => scroll.current,
    getItemKey: index => pairs[index].id, estimateSize: () => 32, overscan: 5 });
  const rows = useMemo(() => pairs.map(pair => ({ pair, summary: summaries.get(pair.id) })), [pairs, summaries]);
  const visible = pairs.length > 50 ? virtualizer.getVirtualItems().map(item => ({ ...rows[item.index], start: item.start }))
    : rows.map(row => ({ ...row, start: undefined }));
  return <div ref={scroll} className="max-h-48 shrink-0 overflow-auto border-b border-theme-default" role="group" aria-label={label}>
    <div className="relative" style={pairs.length > 50 ? { height: virtualizer.getTotalSize() } : undefined}>
      {visible.map(({ pair, summary, start }) => <Button key={pair.id} size="sm" variant={selectedId === pair.id ? 'secondary' : 'ghost'}
        aria-pressed={selectedId === pair.id} aria-label={pair.name} onClick={() => onSelect(pair.id)}
        className={`flex h-8 w-full justify-between text-xs ${start !== undefined ? 'absolute left-0 top-0' : ''}`}
        style={start !== undefined ? { transform: `translateY(${start}px)` } : undefined}>
        <span className="truncate">{pair.name}</span>
        <span className="shrink-0 text-theme-secondary">{!summary ? 'Pending' : !summary.available ? 'Unavailable'
          : summary.changed ? 'Changed' : summary.sourceChanged ? 'Source changed' : 'Unchanged'}</span>
      </Button>)}
    </div>
  </div>;
}
export default memo(ComparisonItemSelection);
