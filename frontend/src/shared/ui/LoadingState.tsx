/**
 * LoadingState - Shows while loading diff/commit data.
 */
import { memo } from 'react';
import PreviewLoadingProgress from './PreviewLoadingProgress';

interface LoadingStateProps {
  message?: string;
  showProgress?: boolean;
}

function LoadingState({ message = 'Loading...', showProgress }: LoadingStateProps) {
  return (
    <div className="flex-1 flex items-center justify-center">
      {showProgress
        ? <PreviewLoadingProgress label={message} className="text-theme-muted text-sm" />
        : <div className="text-theme-muted text-sm">{message}</div>}
    </div>
  );
}

export default memo(LoadingState);
