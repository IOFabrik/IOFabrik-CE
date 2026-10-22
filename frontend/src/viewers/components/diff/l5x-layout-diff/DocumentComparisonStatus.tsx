import { memo } from 'react';
import type { DocumentDiff } from 'ladder-visualizer';
import { Button } from '../../../../shared/ui/button';

/** Source evidence stays visible independently of typed changes and their totals. */
export const DocumentComparisonStatus = memo(function DocumentComparisonStatus({ comparison, onShowRaw, onRetry }: {
  comparison: DocumentDiff;
  onShowRaw?: () => void;
  onRetry?: () => void;
}) {
  const labels = { identical: 'Original source text is identical', different: 'Original source text differs',
    unavailable: 'Original source comparison is unavailable' };
  return <section aria-label="Comparison coverage" className="shrink-0 border-b border-shell-divider px-3 py-2 text-xs text-theme-secondary">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="font-medium text-theme-primary">{labels[comparison.source.status]}</p>
      <div className="flex gap-2">
        {comparison.source.status === 'unavailable' && onRetry && <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button>}
        {onShowRaw && <Button size="sm" variant="ghost" onClick={onShowRaw}>Inspect original source</Button>}
      </div>
    </div>
    <p>Structured comparison covers supported fields. Use Raw to inspect the original text, including content without a structured comparison.</p>
    <details>
      <summary className="cursor-pointer py-1">Comparison limits</summary>
      <ul className="max-h-40 space-y-1 overflow-auto break-words">
        {comparison.coverage.limits.map((limit, index) => <li key={index}>
          {limit.revision && <span className="font-medium">{limit.revision === 'previous' ? 'Previous version' : 'Current version'}: </span>}
          {limit.message}
        </li>)}
      </ul>
    </details>
  </section>;
});
