import { memo, useMemo, useState } from 'react';
import { Button } from '../../../shared/ui/button';
import { Input } from '../../../shared/ui/input';
import type { IndexedACDSelection } from './bounded-acd-comparison';

/** Declaration collections show indexed headers; values load only after selection. */
export const ACDIndexedCollection = memo(function ACDIndexedCollection({ selection, onSelect }: {
  selection: IndexedACDSelection;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const items = useMemo(() => (selection.collection?.items ?? []).filter(item =>
    !query || item.name.toLowerCase().includes(query.toLowerCase())), [query, selection]);
  const last = Math.max(0, Math.ceil(items.length / 50) - 1), current = Math.min(page, last);
  return <section aria-label={selection.title} className="h-full space-y-3 overflow-auto p-4 text-sm text-theme-primary">
    <h3 className="font-semibold">{selection.title}</h3>
    <Input aria-label="Find a declaration" placeholder="Find a declaration" value={query}
      onChange={event => { setQuery(event.target.value); setPage(0); }} />
    <p className="text-xs text-theme-secondary">Select a declaration to inspect its captured values.</p>
    <ul>{items.slice(current * 50, (current + 1) * 50).map(item => <li key={item.id}>
      <Button variant="ghost" size="sm" onClick={() => onSelect(item.id)}>{item.name}</Button>
    </li>)}</ul>
    {!items.length && <p>No indexed declarations match. Use Raw to inspect the captured project files.</p>}
    {last > 0 && <div className="flex gap-2">
      <Button size="sm" disabled={!current} onClick={() => setPage(current - 1)}>Previous page</Button>
      <Button size="sm" disabled={current === last} onClick={() => setPage(current + 1)}>Next page</Button>
    </div>}
  </section>;
});
