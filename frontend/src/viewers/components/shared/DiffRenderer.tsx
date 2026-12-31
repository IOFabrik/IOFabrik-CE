import { memo, Suspense, useRef } from 'react';
import { Loader2 } from 'lucide-react';

import { ICON_SIZES } from '../../../shared/constants';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import PreviewLoadingProgress from '../../../shared/ui/PreviewLoadingProgress';
import { resolveDiffViewer, type DiffRenderRequest } from '../../registry/diff-registry';
import { ensureBuiltInDiffViewersRegistered } from '../../registry/diff-builtins';
import { serializeDiffSide } from '../diff/diff-side-loaders';

interface DiffRendererProps extends DiffRenderRequest {
  loadingLabel?: string;
}

interface DiffLoadingFallbackProps {
  label: string;
  showProgress: boolean;
}

function DiffLoadingFallback({ label, showProgress }: DiffLoadingFallbackProps): JSX.Element {
  return (
    <div className="flex items-center justify-center h-full gap-2 text-theme-secondary">
      {showProgress ? <PreviewLoadingProgress label={label} className="text-sm" /> : (
        <>
          <Loader2 size={ICON_SIZES.md} className="animate-spin" />
          <span className="text-sm">{label}</span>
        </>
      )}
    </div>
  );
}

function MissingViewerFallback(): JSX.Element {
  return (
    <div className="h-64 flex items-center justify-center text-theme-muted text-sm">
      Unable to resolve diff renderer for this file
    </div>
  );
}

/** Returns the first object with this content, so that a viewer does not load the same comparison again. */
function useSameContent<T>(value: T, content: string): T {
  const known = useRef({ content, value });
  if (known.current.content !== content) known.current = { content, value };
  return known.current.value;
}

function DiffRendererInner(request: DiffRendererProps): JSX.Element {
  ensureBuiltInDiffViewersRegistered();

  const props = {
    ...request,
    oldSide: useSameContent(request.oldSide, serializeDiffSide(request.oldSide)),
    newSide: useSameContent(request.newSide, serializeDiffSide(request.newSide)),
    textDiffSource: useSameContent(request.textDiffSource, JSON.stringify(request.textDiffSource) ?? ''),
  };

  const viewer = resolveDiffViewer(props);

  if (!viewer) {
    return <MissingViewerFallback />;
  }

  const ViewerComponent = viewer.component;
  const loadingLabel = props.loadingLabel ?? `Loading ${viewer.name?.toLowerCase() ?? 'diff viewer'}…`;

  return (
    <Suspense fallback={<DiffLoadingFallback label={loadingLabel} showProgress={isPreviewProgressFile(props.filePath)} />}>
      <ViewerComponent {...props} />
    </Suspense>
  );
}

export const DiffRenderer = memo(DiffRendererInner);
