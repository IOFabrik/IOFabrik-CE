/**
 * ImageViewer - Displays image files with zoom, pan, and rotate support.
 *
 * Uses react-photo-view for fullscreen preview with gestures, and
 * Go backend ReadFileBase64 to load images as data URLs (since file://
 * URLs are not available in Wails webviews).
 *
 * Features:
 * - Loads images via backend base64 encoding (works in Wails webview)
 * - Inline preview with checkerboard transparency background
 * - Click to open fullscreen viewer with:
 *   - Pinch/scroll zoom
 *   - Pan/drag
 *   - Rotate (90° increments)
 *   - Zoom in/out buttons
 * - Displays image dimensions and file size
 * - Loading and error states
 * - Caches loaded data URLs to avoid redundant backend calls
 * - Auto-refreshes when files change on disk (via files-changed event)
 */
import { memo, useState, useMemo, useEffect } from 'react';
import { PhotoProvider, PhotoView } from 'react-photo-view';
import {
  AlertCircle,
  Loader2,
  ZoomIn,
  ZoomOut,
  RotateCw,
  Minimize,
} from 'lucide-react';
import { ICON_SIZES } from '../../../shared/constants';
import { ReadFileBase64 } from '../../../../bindings/iofabrik/services/filesystemservice';
import type { MediaViewerProps } from '../../registry/viewer-registry';
import { useFileChange } from '../../../shared/runtime/file-changes';
import { formatFileSize, CHECKERBOARD_STYLE, ToolbarIcon } from './image-utils';
import { getPathFileName } from '../shared/path-utils';

// ---------------------------------------------------------------------------
// ImageViewer Component
// ---------------------------------------------------------------------------

function ImageViewer({ filePath, captured }: MediaViewerProps): JSX.Element {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [fileSize, setFileSize] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Counter to force re-fetch when files change on disk
  const [refreshCounter, setRefreshCounter] = useState(0);
  useFileChange(captured ? undefined : filePath, () => setRefreshCounter((c) => c + 1));

  const fileName = useMemo(() => getPathFileName(filePath), [filePath]);

  // -----------------------------------------------------------------------
  // Load image from backend
  // -----------------------------------------------------------------------

  useEffect(() => {
    let current = true;
    setIsLoading(true);
    setError(null);

    const read = captured ? Promise.resolve(captured) : ReadFileBase64(filePath);
    read
      .then((result) => {
        if (!current) return;

        if (!result.success) {
          setError(result.error || 'Failed to load image');
          setIsLoading(false);
          return;
        }

        const url = `data:${result.mimeType};base64,${result.data}`;
        setDataUrl(url);
        setFileSize(result.size ?? 0);

        // Decode to get natural dimensions
        const img = new Image();
        img.onload = () => {
          if (!current) return;
          setDimensions({ width: img.naturalWidth, height: img.naturalHeight });
          setIsLoading(false);
        };
        img.onerror = () => {
          if (!current) return;
          setError('Image data is corrupted or unsupported.');
          setIsLoading(false);
        };
        img.src = url;
      })
      .catch((err) => {
        if (!current) return;
        setError(`Failed to read file: ${err?.message || err}`);
        setIsLoading(false);
      });

    return () => {
      current = false;
    };
  }, [captured, filePath, refreshCounter]);

  // -----------------------------------------------------------------------
  // Error state
  // -----------------------------------------------------------------------

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-theme-secondary gap-3">
        <AlertCircle size={ICON_SIZES.lg} className="text-theme-error" />
        <div className="text-center max-w-md">
          <p className="text-theme-primary font-medium mb-1">Cannot display image</p>
          <p className="text-sm">{error}</p>
          <p className="text-xs text-theme-muted mt-2">{fileName}</p>
        </div>
      </div>
    );
  }

  // -----------------------------------------------------------------------
  // Loading state
  // -----------------------------------------------------------------------

  if (isLoading || !dataUrl) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <Loader2 size={ICON_SIZES.lg} className="animate-spin text-theme-secondary" />
        <span className="text-sm text-theme-muted">Loading {fileName}…</span>
      </div>
    );
  }

  // -----------------------------------------------------------------------
  // Loaded – render preview + fullscreen viewer
  // -----------------------------------------------------------------------

  const metaParts: string[] = [];
  if (dimensions) metaParts.push(`${dimensions.width} × ${dimensions.height}`);
  if (fileSize != null) metaParts.push(formatFileSize(fileSize));

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Metadata bar */}
      {metaParts.length > 0 && (
        <div className="flex items-center justify-between px-4 py-1.5 bg-viewer-header border-b border-theme-default text-xs text-theme-muted shrink-0">
          <span>{metaParts.join('  •  ')}</span>
          <span className="text-theme-secondary">Click image to preview</span>
        </div>
      )}

      {/* Image display area */}
      <div className="flex-1 overflow-auto flex items-center justify-center p-6">
        <PhotoProvider
          maskOpacity={0.92}
          toolbarRender={({ scale, onScale, rotate, onRotate }) => (
            <>
              <ToolbarIcon onClick={() => onScale(scale + 0.5)} title="Zoom in">
                <ZoomIn size={18} />
              </ToolbarIcon>
              <ToolbarIcon onClick={() => onScale(scale - 0.5)} title="Zoom out">
                <ZoomOut size={18} />
              </ToolbarIcon>
              <ToolbarIcon onClick={() => onScale(1)} title="Actual size">
                <Minimize size={18} />
              </ToolbarIcon>
              <ToolbarIcon onClick={() => onRotate(rotate + 90)} title="Rotate 90°">
                <RotateCw size={18} />
              </ToolbarIcon>
            </>
          )}
        >
          <PhotoView src={dataUrl}>
            {/* Inline clickable preview */}
            <div
              className="relative cursor-zoom-in rounded-md overflow-hidden border border-theme-default shadow-lg"
              style={CHECKERBOARD_STYLE}
            >
              <img
                src={dataUrl}
                alt={fileName}
                className="max-w-full max-h-[calc(100vh-220px)] object-contain block"
                style={{
                  imageRendering:
                    dimensions && dimensions.width < 200 ? 'pixelated' : 'auto',
                }}
                draggable={false}
              />
            </div>
          </PhotoView>
        </PhotoProvider>
      </div>
    </div>
  );
}

export default memo(ImageViewer);
