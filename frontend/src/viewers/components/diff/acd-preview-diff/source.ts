import type { VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import {
  ReadWorkingCopyACDPreviewFile, ReadWorkingCopyACDPreviewXMLHeader, ReadWorkingCopyACDPreviewXMLMetadata,
  ReadWorkingCopyACDPreviewXMLSchema, ReadWorkingCopyACDPreviewXMLDeclarationSchema, ReadWorkingCopyACDPreviewXMLDeclaration, ReadWorkingCopyACDPreviewXMLProperties,
} from '../../../../../bindings/iofabrik/services/filesystemservice';
import type { ACDPreviewSnapshot } from '../../../../../bindings/iofabrik/services/models';

const decode = (value: string) => Uint8Array.from(atob(value), byte => byte.charCodeAt(0));

/** All operations retain the selected capture handle, including historical sources. */
export function capturedSource(project: string, acd: string, snapshot: ACDPreviewSnapshot, signal: AbortSignal): VerifiedExplodedPreviewSource {
  return {
    entries: snapshot.files.map(file => ({ path: file.path, sizeBytes: file.size })),
    async readBytes(path, { offset, length }) {
      return decode(await ReadWorkingCopyACDPreviewFile(project, acd, snapshot.snapshotId, path, offset, length).cancelOn(signal));
    },
    async readXmlHeader(path, maxBytes) {
      return decode(await ReadWorkingCopyACDPreviewXMLHeader(project, acd, snapshot.snapshotId, path, maxBytes).cancelOn(signal));
    },
    async readXmlMetadata(path, selectedPaths, maxBytes) {
      return decode(await ReadWorkingCopyACDPreviewXMLMetadata(project, acd, snapshot.snapshotId, path, [...selectedPaths], maxBytes).cancelOn(signal));
    },
    async readXmlSchema(path, maxBytes) {
      return decode(await ReadWorkingCopyACDPreviewXMLSchema(project, acd, snapshot.snapshotId, path, maxBytes).cancelOn(signal));
    },
    async readXmlDeclarationSchema(path, kind, name, maxBytes) {
      return decode(await ReadWorkingCopyACDPreviewXMLDeclarationSchema(project, acd, snapshot.snapshotId, path, kind, name, maxBytes).cancelOn(signal));
    },
    async readXmlDeclaration(path, kind, name, maxBytes) {
      return decode(await ReadWorkingCopyACDPreviewXMLDeclaration(project, acd, snapshot.snapshotId, path, kind, name, maxBytes).cancelOn(signal));
    },
    async readXmlProperties(path, kind, maxBytes) {
      return decode(await ReadWorkingCopyACDPreviewXMLProperties(project, acd, snapshot.snapshotId, path, kind, maxBytes).cancelOn(signal));
    },
  };
}
