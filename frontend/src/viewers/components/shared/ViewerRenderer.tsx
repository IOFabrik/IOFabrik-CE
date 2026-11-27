/**
 * Viewer Components - Main exports for the multi-viewer system.
 * 
 * This module provides:
 * - ViewerRenderer: The main component that renders viewers with Suspense + ErrorBoundary
 * - ViewerHeader: Common header bar with file path and "Open in Default App" button
 * - ViewerErrorBoundary: Exported for custom error boundary usage
 * - Re-exports of types from viewer-registry
 */
import { memo, Suspense, type ReactElement } from 'react';
import { Loader2 } from 'lucide-react';
import ViewerErrorBoundary from './ViewerErrorBoundary';
import { ViewerHeader } from './ViewerHeader';
import { getPathFileName } from './path-utils';
import type { ViewerConfig, ViewerProps } from '../../registry/viewer-registry';
import { ICON_SIZES } from '../../../shared/constants';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import PreviewLoadingProgress from '../../../shared/ui/PreviewLoadingProgress';

// ============================================================================
// Loading Fallback
// ============================================================================

interface LoadingFallbackProps {
  fileName?: string;
  showProgress: boolean;
}

function LoadingFallback({ fileName, showProgress }: LoadingFallbackProps): ReactElement {
  const label = fileName ? `Loading viewer for ${fileName}...` : 'Loading viewer...';
  return (
    <div className="flex flex-col items-center justify-center h-full gap-3">
      {showProgress ? <PreviewLoadingProgress label={label} className="text-sm text-theme-muted" /> : (
        <>
          <Loader2 size={ICON_SIZES.lg} className="animate-spin text-theme-secondary" />
          <span className="text-sm text-theme-muted">{label}</span>
        </>
      )}
    </div>
  );
}

// ============================================================================
// ViewerRenderer
// ============================================================================

interface ViewerRendererProps {
  /** The viewer configuration to use */
  viewer: ViewerConfig;
  /** Path to the file to display */
  filePath: string;
  /** Optional content peek for advanced matching */
  contentPeek?: Uint8Array;
  /** Optional callback when viewer errors */
  onError?: (error: Error, errorInfo: React.ErrorInfo) => void;
  /** Whether to show the common header bar (default: true) */
  showHeader?: boolean;
}

/**
 * ViewerRenderer - Renders a viewer with Suspense and ErrorBoundary protection.
 * 
 * This component:
 * 1. Wraps the viewer in Suspense for lazy-loaded components
 * 2. Wraps in ErrorBoundary to catch crashes
 * 3. Adds a common header bar with file path and "Open in Default App" button
 * 4. Passes standard ViewerProps to the viewer component
 * 
 * @example
 * const viewer = getViewerForFile('readme.md');
 * if (viewer) {
 *   return <ViewerRenderer viewer={viewer} filePath="/path/to/readme.md" />;
 * }
 */
function ViewerRendererInner({ 
  viewer, 
  filePath, 
  contentPeek,
  onError,
  showHeader = true,
}: ViewerRendererProps): ReactElement {
  const ViewerComponent = viewer.component;
  const fileName = getPathFileName(filePath);
  
  const viewerProps: ViewerProps = {
    filePath,
    contentPeek,
  };

  // Don't show header if viewer manages its own, or if explicitly disabled
  const shouldShowHeader = showHeader && !viewer.managesOwnHeader;

  return (
    <ViewerErrorBoundary filePath={filePath} onError={onError}>
      <div className="h-full flex flex-col overflow-hidden">
        {shouldShowHeader && (
          <ViewerHeader 
            filePath={filePath} 
            icon={viewer.icon}
          />
        )}
        <div className="flex-1 overflow-hidden">
          <Suspense fallback={<LoadingFallback fileName={fileName} showProgress={isPreviewProgressFile(filePath)} />}>
            <ViewerComponent {...viewerProps} />
          </Suspense>
        </div>
      </div>
    </ViewerErrorBoundary>
  );
}

/**
 * Memoized ViewerRenderer - only re-renders when props change.
 */
export const ViewerRenderer = memo(ViewerRendererInner);

// ============================================================================
// Exports
// ============================================================================

// Export error boundary for custom use cases
export { default as ViewerErrorBoundary } from './ViewerErrorBoundary';

// Export header component for custom viewer layouts
export { ViewerHeader } from './ViewerHeader';
export type { ViewerHeaderProps } from './ViewerHeader';

// Export viewer components
export { default as TextViewer } from '../file/TextViewer';
export { default as TextDiffViewer } from '../diff/TextDiffViewer';
export { default as ImageViewer } from '../file/ImageViewer';
export { default as UnsupportedViewer } from '../file/UnsupportedViewer';
// PDFViewer is lazy-loaded via the registry, not eagerly exported

// Re-export types from viewer-registry for convenience
export type { ViewerProps, ViewerConfig } from '../../registry/viewer-registry';

// Re-export registry functions for components that need them
export { 
  getViewerForFile, 
  getViewerById, 
  getAllViewers,
  registerViewer,
} from '../../registry/viewer-registry';

// Re-export cache utilities for viewers that need them
export {
  useCachedContent,
  useMemoizedParse,
  getCachedContent,
  setCachedContent,
  invalidateCachedContent,
  clearViewerCache,
  getCacheStats,
} from '../../registry/viewer-cache';
