import { memo, useCallback, type MouseEvent } from 'react';
import { COMMUNITY_FORUM_URL } from '../../../shared/constants';
import { openExternalUrl } from '../../../shared/runtime/browser';

function L5XBetaNotice(): JSX.Element {
  const reportBug = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openExternalUrl(COMMUNITY_FORUM_URL);
  }, []);

  return (
    <p className="shrink-0 border-t border-theme-default bg-theme-surface px-4 py-2 text-xs text-theme-secondary">
      <strong className="text-theme-primary">Beta:</strong> This viewer is intended for reference only. Please{' '}
      <a href={COMMUNITY_FORUM_URL} onClick={reportBug} className="underline hover:text-theme-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">
        report observed bugs here
      </a>.
    </p>
  );
}

export default memo(L5XBetaNotice);
