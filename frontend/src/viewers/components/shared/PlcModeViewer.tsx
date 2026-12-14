import { memo, Suspense, useCallback, useState, type ReactNode } from 'react';
import { Cpu } from 'lucide-react';
import { useLayout } from '../../../context/LayoutContext';
import LoadingState from '../../../shared/ui/LoadingState';
import { Button } from '../../../shared/ui/button';
import { ViewerHeader } from './ViewerHeader';
import ViewerErrorBoundary from './ViewerErrorBoundary';
import PlcBetaNotice from './PlcBetaNotice';

interface PlcModeViewerProps {
  filePath: string;
  showOpenInDefaultApp?: boolean;
  displayMode?: 'pretty' | 'raw';
  onDisplayModeChange?: (mode: 'pretty' | 'raw') => void;
  showLoadingProgress?: boolean;
  pretty: ReactNode | ((onShowRaw: () => void, onParserNoticesChange: (notices: ReactNode) => void, onShowPretty: () => void) => ReactNode);
  raw: ReactNode;
  actions?: ReactNode;
  notice?: ReactNode;
  footerContent?: ReactNode;
  onViewRaw?: (selectRaw: () => void) => void;
}

/** Owns presentation selection; the individual viewers only render their content. */
function PlcModeViewer({ filePath, showOpenInDefaultApp, displayMode, onDisplayModeChange, showLoadingProgress, pretty, raw, actions, notice, footerContent, onViewRaw }: PlcModeViewerProps): JSX.Element {
  const { developerModeEnabled } = useLayout();
  const [parserNotices, setParserNotices] = useState<ReactNode>(null);
  const [localMode, setLocalMode] = useState<'pretty' | 'raw'>('pretty');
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
      <ViewerHeader filePath={filePath} icon={Cpu} showOpenInDefaultApp={showOpenInDefaultApp} extraContent={(
        <>
          {actions}
          <div role="group" aria-label="File display mode" className="flex shrink-0 gap-1">
            <Button size="sm" variant={mode === 'pretty' ? 'secondary' : 'ghost'} aria-pressed={mode === 'pretty'} onClick={selectPretty}>Pretty</Button>
            <Button size="sm" variant={mode === 'raw' ? 'secondary' : 'ghost'} aria-pressed={mode === 'raw'} onClick={selectRaw}>Raw</Button>
          </div>
        </>
      )} />
      {notice}
      {/* Keep structured navigation and sheet selections while inspecting source. */}
      <div className="min-h-0 flex-1 overflow-hidden" hidden={mode !== 'pretty'}>
        <ViewerErrorBoundary filePath={filePath}>
          <Suspense fallback={<LoadingState message="Loading viewer…" showProgress={showLoadingProgress} />}>{typeof pretty === 'function' ? pretty(selectRaw, setParserNotices, selectPretty) : pretty}</Suspense>
        </ViewerErrorBoundary>
      </div>
      {mode === 'raw' && (
        <div className="min-h-0 flex-1 overflow-hidden">
          <ViewerErrorBoundary filePath={filePath}>{raw}</ViewerErrorBoundary>
        </div>
      )}
      <PlcBetaNotice onShowRaw={mode === 'pretty' ? viewRaw : undefined}>
        {footerContent}
        {developerModeEnabled && parserNotices}
      </PlcBetaNotice>
    </div>
  );
}

export default memo(PlcModeViewer);
