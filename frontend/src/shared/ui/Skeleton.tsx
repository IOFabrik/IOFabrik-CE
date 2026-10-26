import { memo } from 'react';
import { cn } from '../utils/misc';

/** Decorative placeholder; its containing loading region supplies the announcement. */
function Skeleton({ className }: { className?: string }): JSX.Element {
  return <div aria-hidden="true" className={cn('skeleton rounded', className)} />;
}

export default memo(Skeleton);
