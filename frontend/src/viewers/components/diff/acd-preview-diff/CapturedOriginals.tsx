import { lazy, memo, Suspense, useEffect, useMemo, useState } from 'react';
import { Button } from '../../../../shared/ui/button';
import LoadingState from '../../../../shared/ui/LoadingState';
import { captureMessages } from './model';
import type { CapturedComparison, CapturedSide } from './useACDComparison';

const CodeMirrorTextViewer = lazy(() => import('../../text/CodeMirrorTextViewer'));
const DiffViewer = lazy(() => import('../../../../features/explorer/components/DiffViewer'));
export interface OriginalSelection { previous?: string; current?: string }
export interface OriginalOption { id: string; label: string; selection: OriginalSelection }
interface Original { bytes: Uint8Array; text?: string }

function decodeOriginal(bytes: Uint8Array): string | undefined {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes('\0') ? undefined : text;
  } catch { return undefined; }
}

function useOriginal(side: CapturedSide, path?: string) {
  const [loaded, setLoaded] = useState<{ key: string; original?: Original; error?: string }>();
  const key = JSON.stringify([side.snapshot.snapshotId, path]);
  const file = side.snapshot.files.find(file => file.path === path);
  useEffect(() => {
    if (!path || !file || !side.source) return;
    let active = true;
    void side.source.readBytes(path, { offset: 0, length: file.size }).then(bytes => {
      if (active) setLoaded({ key, original: { bytes, text: decodeOriginal(bytes) } });
    }, () => { if (active) setLoaded({ key, error: 'The captured original could not be read. Retry to capture this version again.' }); });
    return () => { active = false; };
  }, [key, path, file, side.source]);
  return loaded?.key === key ? loaded : undefined;
}

/** A bounded replacement hunk compares only bytes already owned by these captures. */
function capturedPatch(previous: string, current: string): string {
  const lines = (text: string) => text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const oldLines = lines(previous), newLines = lines(current);
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
    && oldLines[oldLines.length - suffix - 1] === newLines[newLines.length - suffix - 1]) suffix++;
  const start = Math.max(0, prefix - 3);
  const oldEnd = Math.min(oldLines.length, oldLines.length - suffix + 3);
  const newEnd = Math.min(newLines.length, newLines.length - suffix + 3);
  const content = [
    ...oldLines.slice(start, prefix).map(line => ' ' + line),
    ...oldLines.slice(prefix, oldLines.length - suffix).map(line => '-' + line),
    ...newLines.slice(prefix, newLines.length - suffix).map(line => '+' + line),
    ...oldLines.slice(oldLines.length - suffix, oldEnd).map(line => ' ' + line),
  ];
  return `diff --git a/captured b/captured\n--- a/captured\n+++ b/captured\n@@ -${oldLines.length ? start + 1 : 0},${oldEnd - start} +${newLines.length ? start + 1 : 0},${newEnd - start} @@\n${content.join('\n')}\n`;
}

function OriginalPane({ side, path, label, loaded }: {
  side: CapturedSide; path?: string; label: string; loaded: ReturnType<typeof useOriginal>;
}) {
  const file = side.snapshot.files.find(file => file.path === path);
  const download = () => {
    if (!loaded?.original) return;
    const url = URL.createObjectURL(new Blob([loaded.original.bytes as BlobPart]));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = path?.split('/').pop() ?? 'original'; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  return <section role="region" aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-theme-default px-3 py-2 text-xs">
      <div className="min-w-0"><p className="font-medium text-theme-primary">{label}</p><p className="truncate text-theme-secondary" title={path}>{path}</p>
        {file && <p className="text-theme-secondary">{side.snapshot.status === 'verified' ? 'Verified original' : 'Unverified original'}</p>}</div>
      <Button size="sm" variant="ghost" onClick={download} disabled={!loaded?.original}>Download</Button>
    </div>
    {!file || !side.source ? <p className="p-4 text-sm text-theme-secondary">{side.snapshot.status === 'verified'
      ? 'This original is absent from this verified preview.' : captureMessages[side.snapshot.status] ?? 'This original is unavailable.'}</p>
      : loaded?.error ? <p role="status" className="p-4 text-sm text-theme-secondary">{loaded.error}</p>
        : !loaded?.original ? <LoadingState message="Reading captured original…" />
          : loaded.original.text === undefined ? <p className="p-4 text-sm text-theme-secondary">This original is not readable text. Download it to inspect the exact bytes.</p>
            : <Suspense fallback={<LoadingState message="Opening original…" />}><CodeMirrorTextViewer content={loaded.original.text} /></Suspense>}
  </section>;
}

function CapturedOriginals({ comparison, selection, options, initialSourceId, deferRead }: {
  comparison: CapturedComparison; selection: OriginalSelection; options?: OriginalOption[]; initialSourceId?: string; deferRead?: boolean;
}) {
  const [mode, setMode] = useState<'original' | 'diff'>('original');
  const [sourceId, setSourceId] = useState(initialSourceId ?? 'descriptor');
  const [opened, setOpened] = useState(!deferRead);
  const readable = opened || !deferRead;
  const selected = options?.find(option => option.id === sourceId)?.selection ?? selection;
  const previous = useOriginal(comparison.previous, readable ? selected.previous : undefined), current = useOriginal(comparison.current, readable ? selected.current : undefined);
  const verified = comparison.previous.snapshot.status === 'verified' && comparison.current.snapshot.status === 'verified';
  const beforePresent = !!comparison.previous.snapshot.files.find(file => file.path === selected.previous);
  const afterPresent = !!comparison.current.snapshot.files.find(file => file.path === selected.current);
  const ready = (!beforePresent || !!previous?.original) && (!afterPresent || !!current?.original);
  const textReadable = (!beforePresent || previous?.original?.text !== undefined) && (!afterPresent || current?.original?.text !== undefined);
  const before = previous?.original?.text ?? '', after = current?.original?.text ?? '';
  const bounded = before.length + after.length <= 256 * 1024 && before.split('\n').length + after.split('\n').length <= 5000;
  const patch = useMemo(() => verified && ready && bounded && before !== after ? capturedPatch(before, after) : '', [verified, ready, bounded, before, after]);
  if (!readable) return <div className="space-y-3 p-4 text-sm text-theme-secondary">
    <p>This declaration's owning original changed. It may include values from other declarations.</p>
    <p className="break-all">{selected.previous} {selected.current !== selected.previous ? selected.current : ''}</p>
    <Button size="sm" variant="secondary" onClick={() => setOpened(true)}>Open owning originals</Button>
  </div>;
  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex shrink-0 gap-1 border-b border-theme-default px-3 py-1" role="group" aria-label="Original display">
      <Button size="sm" variant={mode === 'original' ? 'secondary' : 'ghost'} aria-pressed={mode === 'original'} onClick={() => setMode('original')}>Original text</Button>
      {verified && <Button size="sm" variant={mode === 'diff' ? 'secondary' : 'ghost'} aria-pressed={mode === 'diff'} onClick={() => setMode('diff')}>Text diff</Button>}
      {options && options.length > 1 && <select aria-label="Original source" value={sourceId} onChange={event => setSourceId(event.target.value)}
        className="ml-auto max-w-xs rounded border border-theme-default bg-theme-surface px-2 text-xs text-theme-primary">
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>}
    </div>
    {mode === 'diff' && verified ? previous?.error || current?.error ? <p role="status" className="p-4 text-sm text-theme-secondary">{previous?.error ?? current?.error}</p>
      : !ready ? <LoadingState message="Reading captured originals…" />
      : !bounded ? <p className="p-4 text-sm text-theme-secondary">This original is too large for Text diff. Use Original text or download each version.</p>
        : !textReadable ? <p className="p-4 text-sm text-theme-secondary">Text diff is unavailable for this encoding. Download the original bytes to inspect them.</p>
        : before === after ? <p className="p-4 text-sm text-theme-secondary">The selected originals have identical text.</p>
          : before.replace(/\r\n/g, '\n').replace(/\n$/, '') === after.replace(/\r\n/g, '\n').replace(/\n$/, '')
            ? <p className="p-4 text-sm text-theme-secondary">Line endings or the final newline differ. Original text preserves each version.</p>
          : <div className="min-h-0 flex-1 overflow-auto"><Suspense fallback={<LoadingState message="Opening text diff…" />}><DiffViewer showHeader={false}
            fileDiff={{ path: selected.current ?? selected.previous ?? 'captured', status: 'modified', rawDiff: patch }} /></Suspense></div>
      : <div className="flex min-h-0 flex-1 divide-x divide-theme-default">
        <OriginalPane side={comparison.previous} path={selected.previous} label="Previous version original" loaded={previous} />
        <OriginalPane side={comparison.current} path={selected.current} label="Current version original" loaded={current} />
      </div>}
  </div>;
}
export default memo(CapturedOriginals);
