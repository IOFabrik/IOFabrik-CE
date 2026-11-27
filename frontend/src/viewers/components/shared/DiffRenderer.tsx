import { memo, Suspense, useMemo } from 'react';
import { Loader2 } from 'lucide-react';

import { ICON_SIZES } from '../../../shared/constants';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import PreviewLoadingProgress from '../../../shared/ui/PreviewLoadingProgress';
import { resolveDiffViewer, type DiffRenderRequest } from '../../registry/diff-registry';
import { ensureBuiltInDiffViewersRegistered } from '../../registry/diff-builtins';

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

function DiffRendererInner(props: DiffRendererProps): JSX.Element {
  ensureBuiltInDiffViewersRegistered();

  const viewer = useMemo(() => resolveDiffViewer(props), [props]);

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
