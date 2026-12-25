import type { NormalizedDataType } from 'ladder-visualizer';

/** Studio 5000 compares names without regard to letter case. */
export const nameKey = (name: string) => name.trim().toUpperCase();

/** Return the actual catalog object only when the exported reference is unambiguous. */
export function findReferencedDataType(catalog: readonly NormalizedDataType[], name: string | undefined): NormalizedDataType | undefined {
  if (!name) return;
  const matches = catalog.filter(type => nameKey(type.name) === nameKey(name));
  return matches.length === 1 ? matches[0] : undefined;
}
