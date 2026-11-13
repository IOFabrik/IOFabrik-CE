import { memo, useMemo, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronDown, ChevronRight, Info, type LucideIcon } from 'lucide-react';
import { Button } from '../../../shared/ui/button';
import { Input } from '../../../shared/ui/input';
import { ICON_SIZES } from '../../../shared/constants';
import { cn } from '../../../shared/utils/misc';

/** Presentation fields only. The caller owns entity references and selection identity. */
interface NavigationEntry<Node> {
  key: string;
  label: string;
  children?: Node[];
  accessibleLabel?: string;
  defaultExpanded?: boolean;
  notice?: string;
}

interface Row<Node> { node: Node; depth: number; path: string; expanded: boolean }

interface PlcNavigationTreeProps<Node> {
  tree: Node[];
  selectedId?: string | null;
  onSelect: (node: Node) => void;
  getSelectionId: (node: Node) => string | undefined;
  getIcon: (node: Node, expanded: boolean) => LucideIcon;
  renderDecoration?: (node: Node) => ReactNode;
  toolbar?: ReactNode;
  label?: string;
  searchLabel?: string;
}

function NavigationTree<Node extends NavigationEntry<Node>>({
  tree, selectedId, onSelect, getSelectionId, getIcon, renderDecoration, toolbar,
  label = 'Project entries', searchLabel = 'Find organizer entry',
}: PlcNavigationTreeProps<Node>) {
  const [expansion, setExpansion] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const result: Row<Node>[] = [];
    const query = search.trim().toLowerCase();
    const matches = (node: Node): boolean => node.label.toLowerCase().includes(query)
      || !!node.children?.some(matches);
    const visit = (nodes: Node[], depth: number, parentPath: string, parentMatches = false) => nodes.forEach(node => {
      if (query && !parentMatches && !matches(node)) return;
      const path = JSON.stringify([parentPath, node.key]);
      const expanded = query !== '' || (expansion[path] ?? node.defaultExpanded ?? false);
      result.push({ node, depth, path, expanded });
      if (expanded && node.children) visit(node.children, depth + 1, path, parentMatches || node.label.toLowerCase().includes(query));
    });
    visit(tree, 0, '');
    return result;
  }, [tree, expansion, search]);
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => scrollRef.current,
    getItemKey: index => rows[index].path, estimateSize: () => 28, overscan: 8 });
  const visibleRows = rows.length > 50 ? virtualizer.getVirtualItems().map(item => ({ ...rows[item.index], start: item.start }))
    : rows.map(row => ({ ...row, start: undefined }));
  const toggle = (row: Row<Node>) => {
    setSearch('');
    setExpansion(current => ({ ...current, [row.path]: !row.expanded }));
  };

  return <div className="flex min-h-0 flex-1 flex-col text-xs text-theme-primary">
    {toolbar}
    <div className="shrink-0 px-2 py-2">
      <Input aria-label={searchLabel} placeholder="Find an entry" className="h-7 text-xs" value={search}
        onChange={event => { setSearch(event.target.value); if (scrollRef.current) scrollRef.current.scrollTop = 0; }} />
    </div>
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
      <nav aria-label={label} className="relative py-1" style={rows.length > 50 ? { height: virtualizer.getTotalSize() } : undefined}>
        {visibleRows.map(row => {
          const { node, depth, path, expanded } = row;
          const expandable = !!node.children?.length;
          const selectionId = getSelectionId(node);
          const selectable = selectionId !== undefined;
          const selected = selectable && selectionId === selectedId;
          const Icon = getIcon(node, expanded);
          const Chevron = expanded ? ChevronDown : ChevronRight;
          return <div key={path} className={cn('flex h-7 w-full items-center border-l-2',
            selected ? 'border-accent-primary bg-theme-muted' : 'border-transparent',
            row.start !== undefined && 'absolute left-0 top-0')}
            style={{ paddingLeft: depth * 16, transform: row.start !== undefined ? `translateY(${row.start}px)` : undefined }}>
            {expandable ? <Button type="button" variant="ghost" size="icon" className="h-6 w-6 shrink-0"
              aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.label}`} aria-expanded={expanded}
              onClick={() => toggle(row)}><Chevron size={ICON_SIZES.xs} /></Button> : <span className="w-6 shrink-0" />}
            <Button type="button" variant="ghost" size="sm" className="h-7 min-w-0 flex-1 justify-start gap-1.5 px-1 text-xs"
              title={node.notice ? `${node.label}: ${node.notice}` : node.label} aria-label={node.accessibleLabel ?? node.label} aria-pressed={selectable ? selected : undefined}
              aria-expanded={!selectable && expandable ? expanded : undefined} disabled={!selectable && !expandable}
              onClick={() => selectable ? onSelect(node) : toggle(row)}>
              <Icon size={ICON_SIZES.sm} className="shrink-0 text-theme-secondary" />
              <span className="truncate">{node.label}</span>
              {renderDecoration?.(node)}
              {node.notice && <span className="shrink-0 text-theme-muted" title={node.notice} aria-label={node.notice}><Info size={ICON_SIZES.xs} /></span>}
            </Button>
          </div>;
        })}
        {rows.length === 0 && <p className="px-3 py-2 text-theme-secondary">No matching entries. Try another name.</p>}
      </nav>
    </div>
  </div>;
}

export const PlcNavigationTree = memo(NavigationTree) as typeof NavigationTree;
