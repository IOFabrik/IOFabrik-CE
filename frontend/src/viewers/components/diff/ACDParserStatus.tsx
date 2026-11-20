import { memo } from 'react';
import type { PreviewDiagnostic } from 'ladder-visualizer';

/** Fatal parser errors remain visible independently of publisher verification. */
export const ACDParserStatus = memo(function ACDParserStatus({ label, diagnostics }: {
  label: string;
  diagnostics: readonly PreviewDiagnostic[];
}) {
  const issues = [...new Map(diagnostics.map(issue => [JSON.stringify([issue.code, issue.path, issue.message]), issue])).values()];
  if (!issues.length) return null;
  return <section aria-label={`${label} parser errors`} className="space-y-1 break-words">
    <p>{label}: {issues.some(issue => issue.code === 'XML_NODE_LIMIT_EXCEEDED')
      ? 'Pretty could not load this content within its parsing limit. PLC changes could not be evaluated. Raw remains available.'
      : 'Pretty could not load this content. Use Raw to inspect the captured files.'}</p>
    <details open>
      <summary>Parser error details</summary>
      <ul className="max-h-48 space-y-2 overflow-auto">
        {issues.slice(0, 20).map((issue, index) => <li key={index}>
          {label === 'Comparison' && 'revision' in issue && (issue.revision === 'previous' || issue.revision === 'current')
            && <p>{issue.revision === 'previous' ? 'Previous version' : 'Current version'}</p>}
          <code>{issue.code}</code>
          <p>{issue.message}</p>
          {issue.path && <p>{issue.path}</p>}
        </li>)}
      </ul>
      {issues.length > 20 && <p>More parser errors are available in the remaining project entries.</p>}
    </details>
  </section>;
});
