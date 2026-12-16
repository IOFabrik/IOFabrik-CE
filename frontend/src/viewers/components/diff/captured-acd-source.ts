import type { VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import { ProjectCapturedACDPreviewXML } from '../../../../bindings/iofabrik/services/gitservice';
import { ACDPreviewXMLProjectionRequest, type ACDComparisonRevision } from '../../../../bindings/iofabrik/services/models';
import { relativePreviewPath } from './acd-comparison-path';

const maxBytes = 10 * 1024 * 1024;
const maxHeaderBytes = 16 * 1024;

/** Decode only a requested byte range, including ranges within a base64 group. */
export function capturedByteRange(base64: string, offset: number, length: number): Uint8Array {
  const first = Math.floor(offset / 3) * 4;
  const last = Math.ceil((offset + length) / 3) * 4;
  const bytes = Uint8Array.from(atob(base64.slice(first, last)), value => value.charCodeAt(0));
  return bytes.slice(offset % 3, offset % 3 + length);
}

/** Shared only while indexing one pair. Keep completed results, never a caller's pending request. */
export class ComparisonMetadata {
  private readonly entries = new Map<string, { content: string; bytes: Uint8Array }>();
  private remaining = 1024 * 1024;

  async read(key: string, content: string, load: () => Promise<Uint8Array>) {
    const cached = this.entries.get(key);
    if (cached?.content === content) return cached.bytes.slice();
    const bytes = await load();
    const cost = bytes.length + 2 * key.length;
    if (!cached && cost <= this.remaining) {
      this.remaining -= cost;
      this.entries.set(key, { content, bytes: bytes.slice() });
    }
    return bytes;
  }

  dispose() {
    this.remaining = 0;
    this.entries.clear();
  }
}

/** All reads and projections belong to these immutable delivered bytes. */
export function capturedACDSource(revision: ACDComparisonRevision, signal: AbortSignal,
  readMode: 'projected' | 'bytes' = 'projected', metadata?: ComparisonMetadata) {
  const previewPath = revision.previewPath;
  const lifetime = new AbortController();
  const captureSignal = AbortSignal.any([signal, lifetime.signal]);
  let total = 0;
  const files = new Map<string, Readonly<{ size: number; contentBase64: string; xmlHeaderEnd?: number }>>();
  for (const file of revision.files) {
    const padding = file.contentBase64.endsWith('==') ? 2 : file.contentBase64.endsWith('=') ? 1 : 0;
    const size = file.contentBase64.length / 4 * 3 - padding;
    if (files.has(file.path) || !Number.isSafeInteger(file.size) || file.size < 0 || size !== file.size
      || file.xmlHeaderEnd !== undefined && (!Number.isSafeInteger(file.xmlHeaderEnd) || file.xmlHeaderEnd < 0
        || file.xmlHeaderEnd > file.size || file.xmlHeaderEnd > maxHeaderBytes)
      || file.contentBase64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.contentBase64)) throw new Error('Invalid captured preview transport');
    total += file.size;
    if (total > maxBytes || files.size >= 2048) throw new Error('Captured preview exceeds its transport limit');
    files.set(file.path, Object.freeze({ size: file.size, contentBase64: file.contentBase64, xmlHeaderEnd: file.xmlHeaderEnd }));
  }
  const check = (activeSignal = captureSignal) => { if (activeSignal.aborted) throw new DOMException('Cancelled', 'AbortError'); };
  const fileAt = (path: string) => {
    check();
    const file = files.get(path);
    if (!file) throw new Error('Captured preview file unavailable');
    return file;
  };
  const project = async (path: string, kind: string, limit: number,
    fields: Partial<ACDPreviewXMLProjectionRequest> = {}, activeSignal = captureSignal) => {
    check(activeSignal);
    const file = fileAt(path);
    const pending = ProjectCapturedACDPreviewXML(file.contentBase64,
      new ACDPreviewXMLProjectionRequest({ kind, maxBytes: limit, ...fields }));
    const result = await pending.cancelOn(activeSignal);
    check(activeSignal);
    return capturedByteRange(result, 0, result.length / 4 * 3 - (result.endsWith('==') ? 2 : result.endsWith('=') ? 1 : 0));
  };
  const entries = [...files].map(([path, file]) => ({ path, sizeBytes: file.size }));
  const sourceFor = (activeSignal: AbortSignal): VerifiedExplodedPreviewSource => {
    const source: VerifiedExplodedPreviewSource = {
      withSignal: selectedSignal => sourceFor(AbortSignal.any([activeSignal, selectedSignal])),
      entries,
      async readBytes(path, range) {
        check(activeSignal);
        const file = fileAt(path);
        if (!Number.isSafeInteger(range.offset) || !Number.isSafeInteger(range.length) || range.offset < 0
          || range.length < 0 || range.offset + range.length > file.size) throw new Error('Invalid captured byte range');
        return capturedByteRange(file.contentBase64, range.offset, range.length);
      },
    };
    if (readMode === 'bytes') return source;
    return {
      ...source,
      async readXmlHeader(path, limit) {
        check(activeSignal);
        const file = fileAt(path);
        if (!file.xmlHeaderEnd) return project(path, 'header', limit, {}, activeSignal);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxHeaderBytes || limit < file.xmlHeaderEnd) {
          throw new Error('PREVIEW_PROJECTION_LIMIT_EXCEEDED: The requested structure exceeds the projection size limit. Use Raw to inspect its original bytes.');
        }
        const header = capturedByteRange(file.contentBase64, 0, file.xmlHeaderEnd);
        check(activeSignal);
        return header;
      },
      async readXmlMetadata(path, selectedPaths, limit) {
        check(activeSignal);
        const load = () => project(path, 'metadata', limit, { selectedPaths: [...selectedPaths] }, activeSignal);
        if (!metadata) return load();
        const key = JSON.stringify([path, selectedPaths, limit]);
        return metadata.read(key, fileAt(path).contentBase64, load);
      },
      readXmlSchema: (path, limit) => project(path, 'schema', limit, {}, activeSignal),
      readXmlDeclaration: (path, declarationKind, name, limit) => project(path, 'declaration', limit, { declarationKind, name }, activeSignal),
      readXmlDeclarationSchema: (path, declarationKind, name, limit) => project(path, 'declaration-schema', limit, { declarationKind, name }, activeSignal),
      readXmlProperties: (path, propertyKind, limit) => project(path, 'properties', limit, { propertyKind }, activeSignal),
    };
  };
  return {
    source: sourceFor(captureSignal),
    original(path: string) {
      const relative = relativePreviewPath(path, previewPath);
      const file = relative === undefined ? undefined : files.get(relative);
      return file ? capturedByteRange(file.contentBase64, 0, file.size) : undefined;
    },
    dispose() { lifetime.abort(); files.clear(); },
  };
}
