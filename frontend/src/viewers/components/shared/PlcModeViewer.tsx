import { memo, Suspense, useCallback, useState, type ReactNode } from 'react';
import { Cpu } from 'lucide-react';
import { useLayout } from '../../../context/LayoutContext';
import LoadingState from '../../../shared/ui/LoadingState';
import { Button } from '../../../shared/ui/button';
import { ViewerHeader } from './ViewerHeader';
import ViewerErrorBoundary from './ViewerErrorBoundary';
import PlcBetaNotice from './PlcBetaNotice';
import type { PlcDisplayMode } from '../../registry/diff-registry';

interface PlcModeViewerProps {
  filePath: string;
  showHeader?: boolean;
  showOpenInDefaultApp?: boolean;
  displayMode?: PlcDisplayMode;
  onDisplayModeChange?: (mode: PlcDisplayMode) => void;
  onPrettyError?: () => void;
  showLoadingProgress?: boolean;
  pretty: ReactNode | ((onShowRaw: () => void, onParserNoticesChange: (notices: ReactNode) => void, onShowPretty: () => void) => ReactNode);
  raw: ReactNode;
  actions?: ReactNode;
  notice?: ReactNode;
  footerContent?: ReactNode;
  onViewRaw?: (selectRaw: () => void) => void;
}

export function PlcModeActions({ mode, onChange }: { mode: PlcDisplayMode; onChange: (mode: PlcDisplayMode) => void }): JSX.Element {
  return <div role="group" aria-label="File display mode" className="flex shrink-0 gap-1">
    <Button size="sm" variant={mode === 'pretty' ? 'secondary' : 'ghost'} aria-pressed={mode === 'pretty'} onClick={() => onChange('pretty')}>Pretty</Button>
    <Button size="sm" variant={mode === 'raw' ? 'secondary' : 'ghost'} aria-pressed={mode === 'raw'} onClick={() => onChange('raw')}>Raw</Button>
  </div>;
}

/** Owns presentation selection; the individual viewers only render their content. */
function PlcModeViewer({ filePath, showHeader = true, showOpenInDefaultApp, displayMode, onDisplayModeChange, onPrettyError, showLoadingProgress, pretty, raw, actions, notice, footerContent, onViewRaw }: PlcModeViewerProps): JSX.Element {
  const { developerModeEnabled } = useLayout();
  const [parserNotices, setParserNotices] = useState<ReactNode>(null);
  const [localMode, setLocalMode] = useState<PlcDisplayMode>('pretty');
  const mode = displayMode ?? localMode;
  const setMode = useCallback((next: 'pretty' | 'raw') => {
    if (displayMode === undefined) setLocalMode(next);
    onDisplayModeChange?.(next);
  }, [displayMode, onDisplayModeChange]);
  const selectPretty = useCallback(() => setMode('pretty'), [setMode]);
  const selectRaw = useCallback(() => setMode('raw'), [setMode]);
  const viewRaw = useCallback(() => onViewRaw ? onViewRaw(selectRaw) : selectRaw(), [onViewRaw, selectRaw]);
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {showHeader && <ViewerHeader filePath={filePath} icon={Cpu} showOpenInDefaultApp={showOpenInDefaultApp} extraContent={(
        <>
          {actions}
          <PlcModeActions mode={mode} onChange={setMode} />
        </>
      )} />}
      {notice}
      {/* Keep structured navigation and sheet selections while inspecting source. */}
      <div className="min-h-0 flex-1 overflow-hidden" hidden={mode !== 'pretty'}>
        <ViewerErrorBoundary filePath={filePath} onError={onPrettyError}>
          <Suspense fallback={<LoadingState message="Loading viewer…" showProgress={showLoadingProgress} />}>{typeof pretty === 'function' ? pretty(selectRaw, setParserNotices, selectPretty) : pretty}</Suspense>
        </ViewerErrorBoundary>
      </div>
      {mode === 'raw' && (
        <div className="min-h-0 flex-1 overflow-hidden">
          <ViewerErrorBoundary filePath={filePath}>{raw}</ViewerErrorBoundary>
        </div>
      )}
      {showHeader && <PlcBetaNotice onShowRaw={mode === 'pretty' ? viewRaw : undefined}>
        {footerContent}
        {developerModeEnabled && parserNotices}
      </PlcBetaNotice>}
    </div>
  );
}

export default memo(PlcModeViewer);
