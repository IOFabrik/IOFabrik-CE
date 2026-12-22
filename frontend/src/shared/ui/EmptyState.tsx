/**
 * EmptyState - Placeholder when nothing is selected.
 * Reusable across different views.
 */
import { memo } from 'react';
import { VIEWS, type ViewType } from '../constants';

const VIEW_HINTS: Record<string, string> = {
  [VIEWS.EXPLORER]: 'Browse your project files',
};

interface EmptyStateProps {
  activeView?: ViewType;
  customMessage?: string;
}

function EmptyState({ activeView, customMessage }: EmptyStateProps) {
  return (
    <div className="flex-1 flex items-center justify-center">
      <div className="text-center text-theme-muted px-4">
        <p className="text-base">{customMessage || 'Select an item from the sidebar'}</p>
        <p className="text-sm mt-1 text-theme-secondary">{activeView ? VIEW_HINTS[activeView] : ''}</p>
      </div>
    </div>
  );
}

export default memo(EmptyState);
