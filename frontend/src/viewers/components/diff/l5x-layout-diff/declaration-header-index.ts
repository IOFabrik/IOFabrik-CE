import type { PlcDocument, PlcSourceElement } from 'ladder-visualizer';

/** Index exported declaration headers by original owner/object identity, without visiting value mappings. */
export function declarationHeaderIndex(document?: PlcDocument) {
  const result = new WeakMap<object, Readonly<Record<string, string>>>();
  const paths = new Map(document?.sourceElements?.map(element => [element.sourcePath, element]));
  const children = new Map<string, PlcSourceElement[]>();
  for (const element of document?.sourceElements ?? []) if (element.parentPath) {
    const peers = children.get(element.parentPath) ?? [];
    peers.push(element); children.set(element.parentPath, peers);
  }
  for (const resource of document?.resources ?? []) {
    const header = paths.get(resource.sourcePath);
    if (header) result.set(resource.data, header.attributes);
    const collections = resource.kind === 'controller' ? [['Tags', resource.data.tags] as const]
      : resource.kind === 'program' ? [['Tags', resource.data.tags], ['LocalTags', resource.data.localTags ?? []], ['Parameters', resource.data.parameters ?? []]] as const
        : resource.kind === 'aoi' ? [['LocalTags', resource.data.localTags], ['Parameters', resource.data.parameters]] as const : [];
    for (const [name, declarations] of collections) {
      const containers = (children.get(resource.sourcePath) ?? []).filter(element => element.name === name);
      const headers = new Map<string, PlcSourceElement[]>();
      for (const container of containers) for (const element of children.get(container.sourcePath) ?? []) {
        const key = element.attributes.Name;
        if (key !== undefined) {
          const peers = headers.get(key) ?? []; peers.push(element); headers.set(key, peers);
        }
      }
      for (const declaration of declarations) {
        const uid = 'uid' in declaration ? declaration.uid : undefined;
        const matches = (headers.get(declaration.name) ?? []).filter(element => uid === undefined || element.attributes.UId === uid);
        if (matches.length === 1) result.set(declaration, matches[0].attributes);
      }
    }
  }
  return result;
}
