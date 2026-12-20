/**
 * EmptyState - Placeholder when nothing is selected.
 * Reusable across different views.
 */
import { memo } from 'react';

interface EmptyStateProps {
  customMessage: string;
}

function EmptyState({ customMessage }: EmptyStateProps) {
  return (
    <div className="flex-1 flex items-center justify-center">
      <p className="text-center text-theme-muted px-4 text-base">{customMessage}</p>
    </div>
  );
}

export default memo(EmptyState);
