import { useId } from 'react';
import { Progress } from './progress';

interface PreviewLoadingProgressProps {
  label: string;
  className?: string;
}

export default function PreviewLoadingProgress({ label, className }: PreviewLoadingProgressProps) {
  const labelId = useId();
  return (
    <div className="flex min-w-0 flex-col items-center gap-2">
      <span id={labelId} className={className}>{label}</span>
      <Progress indeterminate role="progressbar" aria-labelledby={labelId} className="h-1 w-36 max-w-full" />
    </div>
  );
}
