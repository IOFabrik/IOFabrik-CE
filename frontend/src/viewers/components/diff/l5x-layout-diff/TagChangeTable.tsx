import { Fragment, memo, useMemo, useState, type ReactNode } from 'react';
import { Button } from '../../../../shared/ui/button';
import { Input } from '../../../../shared/ui/input';
import { Select } from '../../../../shared/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../../../shared/ui/table';
import { formatMetadataValue } from '../../file/l5x/metadata-model';
import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';
import { tagChanges, type TagPair } from './tag-diff-rows';

const labels: Record<string, string> = {
  dataType: 'Data type', value: 'Value', forceValue: 'Force mask', radix: 'Style', sourceData: 'Source data',
  uid: 'UID', parentUid: 'Parent UID', dataTypeUid: 'Data type UID',
};
const label = (key: string) => labels[key] ?? (key[0].toUpperCase() + key.slice(1)).replace(/[a-z][A-Z]/g, letters => letters[0] + ' ' + letters[1].toLowerCase());
const pageSize = 50;

export const TagChangeTable = memo(function TagChangeTable({ pairs, title, filterUsage, sourceComparison, ...documents }: {
  pairs: readonly TagPair[]; title: string; filterUsage?: boolean; sourceComparison?: ReactNode;
} & SourceDocuments) {
  const changes = useMemo(() => pairs.flatMap(tagChanges), [pairs]);
  const [query, setQuery] = useState('');
  const [usage, setUsage] = useState('all');
  const [sort, setSort] = useState<'ascending' | 'descending' | 'none'>('none');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<TagPair>();
  const usageOptions = useMemo(() => [
    { value: 'all', label: 'All usages' },
    ...Array.from(new Set(pairs.flatMap(pair => [...(pair.previous ? [pair.previousUsage] : []), ...(pair.current ? [pair.currentUsage] : [])])))
      .map(value => ({ value: JSON.stringify([value]), label: formatMetadataValue(value) })),
  ], [pairs]);
  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    const matches = changes.filter(({ path, previous, current, pair }) => {
      if (usage !== 'all' && ![pair.previous && JSON.stringify([pair.previousUsage]), pair.current && JSON.stringify([pair.currentUsage])].includes(usage)) return false;
      return !text || [path, pair.collection, pair.previousUsage, pair.currentUsage, ...Object.values(previous ?? {}), ...Object.values(current ?? {})]
        .some(value => value !== undefined && formatMetadataValue(value).toLowerCase().includes(text));
    });
    if (sort !== 'none') matches.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }) * (sort === 'ascending' ? 1 : -1));
    return matches;
  }, [changes, query, usage, sort]);
  const columns = useMemo(() => [...new Set(['dataType', 'value', ...(filterUsage ? ['usage'] : []), ...filtered.flatMap(change => change.fields)])], [filtered, filterUsage]);
  const last = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const currentPage = Math.min(page, last);
  const visible = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  return <section aria-label={title} className="min-w-0 space-y-2 text-xs text-theme-primary">
    <h3 className="font-semibold">{title}</h3>
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label="Filter tag changes" placeholder="Filter tag changes" className="h-8 max-w-64 text-xs" value={query}
        onChange={event => { setQuery(event.target.value); setPage(0); }} />
      {filterUsage && <div role="group" aria-label="Filter by Usage"><Select value={usage}
        onValueChange={value => { setUsage(value); setPage(0); }} options={usageOptions} /></div>}
    </div>
    {filtered.length ? <div className="overflow-hidden rounded-md border border-shell-divider">
      <Table aria-label={title} className="table-grid text-xs">
        <TableHeader className="bg-theme-elevated [&_th]:text-theme-primary"><TableRow>
          <TableHead className="h-auto py-2">Revision</TableHead>
          <TableHead aria-sort={sort} className="h-auto py-2"><button onClick={() => { setSort(sort === 'ascending' ? 'descending' : 'ascending'); setPage(0); }}>
            Tag path{sort === 'ascending' ? ' ▲' : sort === 'descending' ? ' ▼' : ''}</button></TableHead>
          {columns.map(key => <TableHead key={key} className="h-auto whitespace-nowrap py-2">{label(key)}</TableHead>)}
        </TableRow></TableHeader>
        <TableBody>{visible.map((change, index) => <Fragment key={index}>
          {(['previous', 'current'] as const).map(side => {
            const cells = change[side];
            if (!cells) return null;
            const previous = side === 'previous';
            const display = { ...cells };
            if (filterUsage) display.usage = previous ? change.pair.previousUsage : change.pair.currentUsage;
            const owner = (change.pair.current ?? change.pair.previous)!.name;
            return <TableRow key={side} className={previous ? 'bg-theme-removed-subtle' : 'bg-theme-added-subtle'}>
              <TableCell className={'w-px whitespace-nowrap px-3 py-2 font-medium ' + (previous ? 'text-theme-removed' : 'text-theme-added')}>
                {previous ? '− Previous' : '+ Current'}</TableCell>
              <TableCell className="px-3 py-2">
                <button className="text-left hover:underline" aria-label={owner === change.path
                  ? 'Inspect changes for ' + owner : 'Inspect ' + owner + ' properties for ' + change.path}
                  onClick={() => setSelected(change.pair)}>{change.path}</button>
                {change.pair.collection && <small className="block text-theme-secondary">{change.pair.collection}</small>}
              </TableCell>
              {columns.map(key => <TableCell key={key} className={'whitespace-pre-wrap break-words px-3 py-2 ' +
                (change.fields.includes(key) ? 'font-semibold ' + (previous ? 'bg-theme-removed' : 'bg-theme-added') : '')}>
                {display[key] === undefined ? '—' : formatMetadataValue(display[key])}</TableCell>)}
            </TableRow>;
          })}
        </Fragment>)}</TableBody>
      </Table>
    </div> : <p className="text-theme-secondary">{changes.length ? 'No matching changes. Adjust the filters.' : 'No tag or declaration changes.'}</p>}
    {last > 0 && <div className="flex items-center gap-2">
      <Button size="sm" variant="ghost" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Previous page</Button>
      <span>Page {currentPage + 1} of {last + 1}</span>
      <Button size="sm" variant="ghost" disabled={currentPage === last} onClick={() => setPage(currentPage + 1)}>Next page</Button>
    </div>}
    {selected && visible.some(({ pair }) => pair.previous === selected.previous && pair.current === selected.current)
      && (sourceComparison !== undefined ? sourceComparison : <SourceAttributeComparison {...documents} oldValue={selected.previous} newValue={selected.current} />)}
  </section>;
});
