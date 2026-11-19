import type { FileComparisonRequest } from '../../../../bindings/iofabrik/services/models';
import type { DiffRenderRequest } from '../../registry/diff-registry';

/** Preserve the captured-pair rules shared by L5X and complete ACD comparisons. */
export function fileComparisonRequest(request: DiffRenderRequest): FileComparisonRequest {
  const { filePath, oldSide, newSide, textDiffSource } = request;
  const kind = textDiffSource?.kind ?? (newSide?.kind === 'working' ? 'working'
    : oldSide?.kind === 'ref' && newSide?.kind === 'ref' ? 'refs' : newSide?.kind === 'ref' ? 'commit' : '');
  const currentRef = textDiffSource?.kind === 'commit' ? textDiffSource.commit
    : textDiffSource?.kind === 'refs' ? textDiffSource.newRef : newSide?.kind === 'ref' ? newSide.ref : '';
  const previousRef = textDiffSource?.kind === 'refs' ? textDiffSource.oldRef : oldSide?.kind === 'ref' ? oldSide.ref : '';
  return {
    kind, path: filePath,
    oldPath: request.oldPath ?? (oldSide && oldSide.path !== filePath ? oldSide.path : ''),
    oldRef: kind === 'working' || kind === 'commit' && previousRef === `${currentRef}^` ? '' : previousRef,
    newRef: kind === 'working' ? '' : currentRef,
    status: request.fileStatus ?? '',
  };
}
