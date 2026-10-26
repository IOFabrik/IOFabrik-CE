import { memo, useEffect, useState } from 'react';
import { useLayout } from '../../context';
import { Button } from '../../shared/ui/button';
import Skeleton from '../../shared/ui/Skeleton';

interface Props {
  error: string | null;
  onRetry?: () => void;
  onChooseAnother: () => void;
}

function ProjectLoadingWorkspace({ error, onRetry, onChooseAnother }: Props): JSX.Element {
  const { sidebarCollapsed, sidebarWidth, timelineHeight } = useLayout();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 5000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <>
      {!sidebarCollapsed && (
        <aside
          aria-hidden="true"
          className="flex shrink-0 flex-col border-r border-shell-divider bg-theme-surface"
          style={{ width: sidebarWidth }}
        >
          {!error && <>
            <div className="px-4 py-4"><Skeleton className="h-5 w-20" /></div>
            <div className="min-h-0 flex-1 space-y-5 overflow-hidden p-4">
              <Skeleton className="mx-auto h-12 w-12 rounded-full" />
              <Skeleton className="mx-auto h-4 w-3/4" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-4 w-2/3" />
            </div>
            <div className="shrink-0 space-y-4 overflow-hidden border-t border-shell-divider p-4" style={{ height: timelineHeight, maxHeight: '40%' }}>
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-3 w-5/6" />
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="h-3 w-3/4" />
            </div>
          </>}
        </aside>
      )}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-theme-base" aria-busy={!error}>
        {error ? (
          <div className="flex flex-1 items-center justify-center p-8">
            <div role="alert" className="max-w-md space-y-4 text-center">
              <h1 className="text-lg font-semibold">Could not open project</h1>
              <p className="text-sm text-theme-secondary">{error}</p>
              <div className="flex flex-wrap justify-center gap-2">
                {onRetry && <Button onClick={onRetry}>Retry</Button>}
                <Button variant="secondary" onClick={onChooseAnother}>Choose another project</Button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex h-9 shrink-0 items-center border-b border-shell-divider px-4" aria-hidden="true">
              <Skeleton className="h-4 w-28" />
            </div>
            <div role="status" aria-label="Opening project" className="min-h-0 flex-1 overflow-hidden p-4">
              <span className="sr-only">Opening project…</span>
              <div aria-hidden="true" className="space-y-5">
                <Skeleton className="h-8 w-1/3" />
                {['w-2/3', 'w-1/2', 'w-3/4', 'w-2/5', 'w-3/5', 'w-1/3'].map(width => (
                  <div key={width} className="flex items-center gap-3">
                    <Skeleton className="h-4 w-4 shrink-0" />
                    <Skeleton className={`h-4 ${width}`} />
                  </div>
                ))}
              </div>
            </div>
            <div className="flex min-h-14 shrink-0 items-center justify-center gap-3 px-4 text-sm text-theme-muted" aria-live="polite">
              {slow && <>
                <span>Opening this project is taking a little longer.</span>
                <Button variant="secondary" size="sm" onClick={onChooseAnother}>Choose another project</Button>
              </>}
            </div>
          </>
        )}
      </main>
    </>
  );
}

export default memo(ProjectLoadingWorkspace);
