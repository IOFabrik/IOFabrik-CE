import { memo, useCallback, type MouseEvent, type ReactNode } from 'react';
import { COMMUNITY_FORUM_URL } from '../../../shared/constants';
import { openExternalUrl } from '../../../shared/runtime/browser';
import { Button } from '../../../shared/ui/button';

function PlcBetaNotice({ onShowRaw, children }: { onShowRaw?: () => void; children?: ReactNode }): JSX.Element {
  const reportBug = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openExternalUrl(COMMUNITY_FORUM_URL);
  }, []);

  return (
    <footer className="shrink-0 border-t border-theme-default bg-theme-surface px-4 py-2 text-xs text-theme-secondary">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="min-w-0 flex-1">
          <strong className="text-theme-primary">Beta:</strong> This viewer is intended for reference only. Please{' '}
          <a href={COMMUNITY_FORUM_URL} onClick={reportBug} className="underline hover:text-theme-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-accent">
            report observed bugs here
          </a>.
        </p>
        {onShowRaw && <Button size="sm" variant="ghost" onClick={onShowRaw}>View Raw</Button>}
      </div>
      {children}
    </footer>
  );
}

export default memo(PlcBetaNotice);
