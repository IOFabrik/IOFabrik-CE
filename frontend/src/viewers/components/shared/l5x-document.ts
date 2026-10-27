import {
  parseDocumentString,
  findSourceElement,
  type PlcSourceElement,
  type NormalizedController,
  type ParseResult,
  type ParseStatus,
  type PlcDocument,
} from 'ladder-visualizer';

/** Keeps the public document, diagnostics and rendering context from one parse. */
export interface L5XDocumentResult extends ParseResult<PlcDocument> {
  status: ParseStatus;
  controller: NormalizedController | null;
}

export function parseL5XDocument(content: string): L5XDocumentResult {
  return toL5XDocumentResult(parseDocumentString(content, 'l5x'));
}

/** Adapt the result owned by a document comparison without parsing it again. */
export function toL5XDocumentResult(result: ParseResult<PlcDocument>): L5XDocumentResult {
  const resource = result.data?.resources.find(item => item.kind === 'controller');
  return {
    ...result,
    status: result.success && result.data ? result.status ?? 'complete' : 'failed',
    controller: resource?.kind === 'controller' ? resource.data : null,
  };
}

/** An encoded target can have context resources without a normalized target. */
export function hasEncodedOnlyTargets(result: L5XDocumentResult): boolean {
  const document = result.data;
  return Boolean(document?.targetIds.length &&
    document.targetIds.every(id => document.encodedData.some(item => item.sourcePath === id)));
}

/** Some declaration collections have source headers but no package field mappings.
 * Resolve within their original owner/container, never across revisions or by a global name search.
 */
export function findL5XSourceElement(document: PlcDocument | undefined, value: object): PlcSourceElement | undefined {
  const mapped = findSourceElement(document, value);
  if (mapped || !document?.sourceElements || !('name' in value) || typeof value.name !== 'string') return mapped;
  for (const resource of document.resources) {
    for (const [field, items] of Object.entries(resource.data)) {
      if (!Array.isArray(items) || !items.includes(value)) continue;
      const containers = document.sourceElements.filter(element => element.parentPath === resource.sourcePath
        && element.name.toLowerCase() === field.toLowerCase());
      const matches = document.sourceElements.filter(element => element.attributes.Name === value.name
        && containers.some(container => container.sourcePath === element.parentPath));
      if (matches.length === 1) return matches[0];
    }
  }
  return undefined;
}
