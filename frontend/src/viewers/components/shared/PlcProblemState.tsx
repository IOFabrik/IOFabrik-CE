import { memo, type ReactNode } from 'react';
import { Button } from '../../../shared/ui/button';

/** Keep unavailable structured content and its supported recovery in the main area. */
export const PlcProblemState = memo(function PlcProblemState({ title = 'Pretty is unavailable', children, onShowRaw, rawLabel = 'View Raw', actions }: {
  title?: string;
  children: ReactNode;
  onShowRaw?: () => void;
  rawLabel?: string;
  actions?: ReactNode;
}) {
  return <div className="flex h-full min-h-0 overflow-auto p-6">
    <div role="status" className="m-auto w-full max-w-lg shrink-0 space-y-3 text-center text-sm text-theme-secondary">
      <h2 className="font-semibold text-theme-primary">{title}</h2>
      {children}
      {(onShowRaw || actions) && <div className="flex flex-wrap justify-center gap-2">
        {onShowRaw && <Button variant="secondary" size="sm" onClick={onShowRaw}>{rawLabel}</Button>}
        {actions}
      </div>}
    </div>
  </div>;
});
