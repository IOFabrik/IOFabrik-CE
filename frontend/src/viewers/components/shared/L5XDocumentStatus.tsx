import { memo, useMemo } from 'react';
import type { ParseLocation } from 'ladder-visualizer';
import { useLayout } from '../../../context/LayoutContext';
import { Button } from '../../../shared/ui/button';
import { findLocationRecord, type DocumentRecord } from '../file/l5x/document-model';
import type { TabData } from '../file/l5x/useTabs';
import { namesOmittedContent } from './content-warnings';
import type { L5XDocumentResult } from './l5x-document';

const LISTED_NOTICES = 100;

function locationLabel(location?: ParseLocation): string {
  if (!location) return '';
  return [location.line === undefined ? '' : `Line ${location.line}`,
    location.column === undefined ? '' : `column ${location.column}`,
    location.offset === undefined ? '' : `offset ${location.offset}`,
    location.path].filter(Boolean).join(', ');
}

/** Source locations are shown for inspection, never used as comparison keys. */
function L5XDocumentStatus({ result, label, records, onOpen }: {
  result: L5XDocumentResult | null;
  label?: string;
  records?: DocumentRecord[];
  onOpen?: (data: TabData, title: string) => void;
}): JSX.Element | null {
  const { developerModeEnabled } = useLayout();
  const diagnostics = useMemo(() => [
    ...(developerModeEnabled && result?.errors || []).map(issue => ({ ...issue, severity: 'Error' })),
    ...(result?.warnings ?? []).filter(issue => developerModeEnabled || namesOmittedContent(issue)).map(issue => ({ ...issue, severity: 'Notice' })),
  ], [result, developerModeEnabled]);

  if (diagnostics.length === 0) return null;

  return (
    <section aria-label={label ? `${label} parser status` : 'L5X parser status'}
      className="text-xs text-theme-secondary">
      <details open={result?.status === 'failed'}>
        <summary className="cursor-pointer py-1">{label && `${label}: `}{diagnostics.length} parser {diagnostics.length === 1 ? 'notice' : 'notices'}</summary>
        <ul className="max-h-48 space-y-2 overflow-auto break-words py-1">
          {diagnostics.slice(0, LISTED_NOTICES).map((issue, index) => (
            <li key={index}>
              <p>{issue.severity}: {issue.message}</p>
              {issue.location && <p className="text-theme-muted">{locationLabel(issue.location)}</p>}
              {onOpen && (() => {
                const record = findLocationRecord(records ?? [], issue.location?.path);
                return record && <Button size="sm" variant="ghost"
                  onClick={() => onOpen({ type: 'document', selection: record.selection }, record.title)}>Inspect source record</Button>;
              })()}
            </li>
          ))}
        </ul>
        {diagnostics.length > LISTED_NOTICES && <p>{diagnostics.length - LISTED_NOTICES} more notices are not listed.</p>}
      </details>
    </section>
  );
}

export default memo(L5XDocumentStatus);
