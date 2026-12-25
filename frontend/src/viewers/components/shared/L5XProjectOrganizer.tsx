import { memo, type ReactNode } from 'react';
import { cn } from '../../../shared/utils/misc';

/** App heading above a project tree, shared by file and diff viewers. */
function L5XProjectOrganizer({ children, className }: { children: ReactNode; className?: string }): JSX.Element {
  return (
    <div className={cn('flex min-h-0 flex-col overflow-hidden bg-theme-surface', className)}>
      <h2 className="shrink-0 border-b border-shell-divider px-3 py-2 text-sm font-semibold text-theme-primary">
        Project Organizer
      </h2>
      {children}
    </div>
  );
}

export default memo(L5XProjectOrganizer);
