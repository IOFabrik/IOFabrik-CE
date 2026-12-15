export function decodedLength(base64: string) {
  return base64.length / 4 * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
}

/** Decode the requested original bytes without an intermediate array of characters. */
export function decodeBytes(base64: string, offset = 0, length = decodedLength(base64) - offset) {
  const bytes = new Uint8Array(length);
  const end = Math.ceil((offset + length) / 3) * 4;
  const block = 1024 * 1024; // Whole base64 groups, even for large files.
  let written = 0;
  let skip = offset % 3;
  for (let start = Math.floor(offset / 3) * 4; start < end; start += block) {
    const decoded = atob(base64.slice(start, Math.min(end, start + block)));
    for (let i = skip; i < decoded.length && written < length; i++) bytes[written++] = decoded.charCodeAt(i);
    skip = 0;
  }
  if (written !== length) throw new Error('Incomplete file content');
  return bytes;
}
