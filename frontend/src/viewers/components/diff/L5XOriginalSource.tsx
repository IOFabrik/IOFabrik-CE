import { lazy, memo, Suspense, useEffect, useState, type ReactNode } from 'react';
import type { DocumentDiff } from 'ladder-visualizer';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';

const CodeMirrorTextViewer = lazy(() => import('../text/CodeMirrorTextViewer'));

function SourceOpened({ onOpened }: { onOpened: () => void }): null {
  useEffect(() => { onOpened(); }, [onOpened]);
  return null;
}

/** Inspect the exact revisions used by Pretty, alongside the existing Git text diff. */
export const L5XOriginalSource = memo(function L5XOriginalSource({ comparison, patch, onRawOpened }: {
  comparison: DocumentDiff;
  patch: ReactNode;
  onRawOpened?: () => void;
}) {
  const [mode, setMode] = useState<'original' | 'patch'>('original');
  const canOpen = comparison.oldRevision.state !== 'unavailable' && comparison.newRevision.state !== 'unavailable';
  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-shell-divider px-3 py-2 text-xs text-theme-secondary">
      <div role="group" aria-label="Source display mode" className="flex gap-1">
        <Button size="sm" variant={mode === 'original' ? 'secondary' : 'ghost'} aria-pressed={mode === 'original'} onClick={() => setMode('original')}>Original text</Button>
        <Button size="sm" variant={mode === 'patch' ? 'secondary' : 'ghost'} aria-pressed={mode === 'patch'} onClick={() => setMode('patch')}>Text diff</Button>
      </div>
      <p>{comparison.source.status === 'different' ? 'Original source text differs.'
        : comparison.source.status === 'identical' ? 'Original source text is identical.' : 'One or both revisions are unavailable.'}
        {' '}Source differences include content outside supported structured comparisons.</p>
    </div>
    <Suspense fallback={<LoadingState message="Loading original source…" />}>
      {mode === 'patch' ? <div className="min-h-0 flex-1">{patch}</div>
      : <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-2 xl:grid-cols-2 xl:grid-rows-1">
        {[{ label: 'Previous version', revision: comparison.oldRevision },
          { label: 'Current version', revision: comparison.newRevision }].map(({ label, revision }) =>
          <section key={label} aria-label={`${label} original source`} className="flex min-h-0 min-w-0 flex-col overflow-hidden border-r border-shell-divider">
            <h3 className="shrink-0 border-b border-shell-divider px-3 py-2 text-xs font-semibold text-theme-primary">{label}</h3>
            {revision.state === 'present'
              ? <div className="min-h-0 flex-1"><CodeMirrorTextViewer content={revision.source} /></div>
              : <p className="p-4 text-sm text-theme-secondary">{revision.state === 'absent'
                ? 'File absent in this revision.' : `This revision is unavailable. ${revision.reason}`}</p>}
          </section>)}
      </div>}
      {canOpen && onRawOpened && <SourceOpened onOpened={onRawOpened} />}
    </Suspense>
  </div>;
});
