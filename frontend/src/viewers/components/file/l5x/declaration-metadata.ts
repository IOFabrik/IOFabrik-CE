import type { NormalizedTag } from 'ladder-visualizer';
import type { Declaration } from './DeclarationView';

const fields = ['name', 'dataType', 'description', 'radix', 'tagType', 'externalAccess', 'scope', 'programName',
  'usage', 'uid', 'parentUid', 'dataTypeUid', 'required', 'visible', 'constant', 'verified', 'canForce', 'aliasFor', 'dimensions'] as const;

/** Collection search uses headers only, independently of selected/default/member values. */
export function declarationMetadataValues(declaration: Declaration | NormalizedTag): readonly unknown[] {
  return fields.map(field => field in declaration ? declaration[field as keyof typeof declaration] : undefined);
}
