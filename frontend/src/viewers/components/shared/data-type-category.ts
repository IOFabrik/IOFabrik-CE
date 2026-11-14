export const DATA_TYPE_CATEGORIES = [
  ['UserDefined', 'User Defined'], ['String', 'Strings'], ['AddOnDefined', 'Add-On Defined'],
  ['Predefined', 'Predefined'], ['ModuleDefined', 'Module Defined'],
] as const;

/** The production Rockwell categories apply to both indexed and loaded definitions. */
export function dataTypeCategory(type: { category?: string; family?: string; class?: string }): string {
  return type.category ?? (type.family === 'StringFamily' ? 'String'
    : type.class === 'AddOnDefined' ? 'AddOnDefined' : type.class === 'ModuleDefined' ? 'ModuleDefined'
      : type.class === 'User' ? 'UserDefined' : 'Predefined');
}
