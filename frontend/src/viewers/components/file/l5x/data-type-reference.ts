import type { NormalizedDataType } from 'ladder-visualizer';

export const dataTypeNameKey = (name: string) => name.trim().toUpperCase();

/** Return the actual catalog object only when the exported reference is unambiguous. */
export function findReferencedDataType(catalog: readonly NormalizedDataType[], name: string | undefined): NormalizedDataType | undefined {
  if (!name) return;
  const matches = catalog.filter(type => dataTypeNameKey(type.name) === dataTypeNameKey(name));
  return matches.length === 1 ? matches[0] : undefined;
}
