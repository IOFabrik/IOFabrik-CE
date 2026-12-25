import {
  diffDocuments,
  parseDocumentString,
  type DocumentRevisionInput,
  type NormalizedController,
  type ParseResult,
  type ParseStatus,
  type PlcDocument,
} from 'ladder-visualizer';
import { plcParserOptions } from './plc-parser-options';

/** Keeps the public document, diagnostics and rendering context from one parse. */
export interface L5XDocumentResult extends ParseResult<PlcDocument> {
  status: ParseStatus;
  controller: NormalizedController | null;
}

export function parseL5XDocument(content: string): L5XDocumentResult {
  return toL5XDocumentResult(parseDocumentString(content, 'l5x', plcParserOptions));
}

export function diffL5XDocuments(previous: DocumentRevisionInput, current: DocumentRevisionInput) {
  return diffDocuments(previous, current, plcParserOptions);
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
