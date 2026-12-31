/** Larger files are parsed again when their viewer opens again. */
export const maxCachedViewerBytes = 4 * 1024 * 1024;
const MAX_DOCUMENTS = 5;

const documents = new Map<string, { source: string; value: unknown }>();

/**
 * Returns the parsed document of this file, and parses only a source that is new.
 * Viewers read the source each time, so a document can never be out of date.
 */
export function cachedParse<T>(filePath: string, source: string, parse: (source: string) => T): T {
  const known = documents.get(filePath);
  documents.delete(filePath);
  const value = known?.source === source ? known.value as T : parse(source);
  if (source.length <= maxCachedViewerBytes) {
    documents.set(filePath, { source, value });
    if (documents.size > MAX_DOCUMENTS) documents.delete(documents.keys().next().value!);
  }
  return value;
}

export function clearViewerCache(): void {
  documents.clear();
}
