import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeBytes as capturedByteRange } from '../shared/base64-bytes';
import { capturedACDSource, ComparisonMetadata } from './captured-acd-source';
import { revision, tagPath } from './acd-comparison-fixtures.test-support';
import { ACDComparisonRevision } from '../../../../bindings/iofabrik/services/models';

const bridge = vi.hoisted(() => ({ project: vi.fn(), chunk: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: bridge.project, ProjectCapturedACDPreviewXMLChunk: bridge.chunk,
}));

const preparedHeader = '\uFEFF<?xml version="1.0" encoding="utf-8"?>\r\n<!-- λ -->\r\n<Tag Name="温度" DataType="DINT">';
const preparedBytes = Buffer.from(preparedHeader);
function preparedRevision(header = preparedHeader) {
  const captured = ACDComparisonRevision.createFrom(revision(2, undefined, { [tagPath]: `${header}<Data>23</Data></Tag>` }));
  captured.files.find(file => file.path === tagPath)!.xmlHeaderEnd = Buffer.byteLength(header);
  return captured;
}

beforeEach(() => vi.clearAllMocks());

describe('immutable captured preview source', () => {
  it.each([false, true])('sends large projections in ordered base64 groups and abandons cancelled uploads (cancel=%s)', async cancel => {
    const controller = new AbortController();
    const captured = preparedRevision();
    const file = captured.files.find(file => file.path === tagPath)!;
    const chunkSize = 16 * 1024 * 1024;
    file.contentBase64 = 'A'.repeat(chunkSize) + 'AQ==';
    file.size = chunkSize / 4 * 3 + 1;
    const source = capturedACDSource(captured, controller.signal);
    let resolveStart!: (id: string) => void;
    const firstCall = new Promise<string>(resolve => { resolveStart = resolve; });
    const cancelStart = vi.fn(() => Promise.reject(new DOMException('Cancelled', 'AbortError')));
    bridge.chunk.mockImplementation((id: string, _offset: number, chunk: string, final: boolean) => {
      if (!chunk) return Promise.resolve('');
      if (!id) return Object.assign(firstCall, { cancelOn: cancelStart });
      return { cancelOn: async () => final ? 'Ag==' : 'upload' };
    });
    const projected = source.source.readXmlSchema!(tagPath, 1024);
    if (cancel) controller.abort();
    resolveStart('upload');
    if (cancel) await expect(projected).rejects.toMatchObject({ name: 'AbortError' });
    else expect(await projected).toEqual(new Uint8Array([2]));
    expect(bridge.project).not.toHaveBeenCalled();
    expect(cancelStart).not.toHaveBeenCalled();
    expect(bridge.chunk).toHaveBeenCalledTimes(2);
    const first = bridge.chunk.mock.calls[0];
    expect(first[0]).toBe('');
    expect(first[1]).toBe(0);
    expect(first[2].length).toBe(chunkSize);
    expect(first[3]).toBe(false);
    expect(bridge.chunk).toHaveBeenLastCalledWith('upload', chunkSize, cancel ? '' : 'AQ==', !cancel,
      expect.objectContaining({ kind: 'schema', maxBytes: 1024 }));
    source.dispose();
  });

  it('shares only identical metadata requests and keeps caller-owned bytes and cancellation separate', async () => {
    const metadata = new ComparisonMetadata();
    const signal = new AbortController().signal;
    const source = (n: number) => capturedACDSource(ACDComparisonRevision.createFrom(revision(n)), signal, 'projected', metadata).source;
    const old = source(1), same = source(1), changed = source(2);
    const paths = ['Data', 'Description'];
    bridge.project.mockReturnValue({ cancelOn: async () => btoa('record') });
    const first = await old.readXmlMetadata!(tagPath, paths, 128);
    first[0] = 0;
    const second = await same.readXmlMetadata!(tagPath, [...paths], 128);
    expect(new TextDecoder().decode(second)).toBe('record');
    const controller = new AbortController();
    const cancelled = same.withSignal!(controller.signal);
    controller.abort();
    await expect(cancelled.readXmlMetadata!(tagPath, paths, 128)).rejects.toMatchObject({ name: 'AbortError' });
    expect(bridge.project).toHaveBeenCalledTimes(1);

    // Only the value deep in the document changed. The header and length are identical.
    await changed.readXmlMetadata!(tagPath, paths, 128);
    await same.readXmlMetadata!(tagPath, [...paths].reverse(), 128);
    await same.readXmlMetadata!(tagPath, paths, 64);
    expect(bridge.project).toHaveBeenCalledTimes(4);
    metadata.dispose();
    await same.readXmlMetadata!(tagPath, paths, 128);
    await same.readXmlMetadata!(tagPath, paths, 128);
    expect(bridge.project).toHaveBeenCalledTimes(6);
  });

  it('retries failed projections and falls back to fresh reads when the metadata budget is full', async () => {
    const metadata = new ComparisonMetadata();
    const { source } = capturedACDSource(preparedRevision(), new AbortController().signal, 'projected', metadata);
    const limit = 256 * 1024;
    bridge.project.mockReturnValueOnce({ cancelOn: async () => { throw new Error('unavailable'); } });
    const result = btoa('a'.repeat(limit));
    bridge.project.mockReturnValue({ cancelOn: async () => result });
    const read = (path: string) => source.readXmlMetadata!(tagPath, [path], limit);
    await expect(read('A')).rejects.toThrow('unavailable');
    for (const path of ['A', 'B', 'C', 'D', 'D', 'A']) expect((await read(path)).byteLength).toBe(limit);
    expect(bridge.project).toHaveBeenCalledTimes(6);
    metadata.dispose();
  });

  it('returns exact requested bytes across base64 boundaries and UTF-8 characters', () => {
    const bytes = Buffer.from('Tag: λ\r\n<value>123</value>');
    for (let offset = 0; offset <= bytes.length; offset++) for (let length = 0; length <= bytes.length - offset; length++) {
      expect(capturedByteRange(bytes.toString('base64'), offset, length)).toEqual(new Uint8Array(bytes.subarray(offset, offset + length)));
    }
  });

  it('keeps original bytes independent of callers and later transport mutations', async () => {
    const captured = ACDComparisonRevision.createFrom(revision(2));
    const source = capturedACDSource(captured, new AbortController().signal);
    const original = source.original(`${captured.previewPath}/${tagPath}`)!;
    original[0] = 0;
    captured.files.find(file => file.path === tagPath)!.contentBase64 = '';
    expect(source.original(`${captured.previewPath}/${tagPath}`)![0]).toBe('<'.charCodeAt(0));
    await expect(source.source.readBytes(tagPath, { offset: -1, length: 1 })).rejects.toThrow('Invalid captured byte range');
    source.dispose();
    expect(source.original(`${captured.previewPath}/${tagPath}`)).toBeUndefined();
  });

  it('reads the exact prepared BOM, CRLF, and UTF-8 header without a bridge call', async () => {
    const source = capturedACDSource(preparedRevision(), new AbortController().signal);
    expect(await source.source.readXmlHeader!(tagPath, preparedBytes.length)).toEqual(new Uint8Array(preparedBytes));
    expect(await source.source.readXmlHeader!(tagPath, 16 * 1024)).toEqual(new Uint8Array(preparedBytes));
    expect(bridge.project).not.toHaveBeenCalled();
    source.dispose();
  });

  it('freezes the prepared offset and returns fresh header bytes for each caller', async () => {
    const captured = preparedRevision();
    const file = captured.files.find(file => file.path === tagPath)!;
    const source = capturedACDSource(captured, new AbortController().signal);
    const first = await source.source.readXmlHeader!(tagPath, 1024);
    first[0] = 0;
    file.xmlHeaderEnd = 1;
    file.contentBase64 = '';
    file.size = 0;
    const second = await source.source.readXmlHeader!(tagPath, 1024);
    expect(second).not.toBe(first);
    expect(second).toEqual(new Uint8Array(preparedBytes));
    expect(await source.source.readBytes(tagPath, { offset: 0, length: preparedBytes.length })).toEqual(second);
    expect(source.original(`${captured.previewPath}/${tagPath}`)!.subarray(0, preparedBytes.length)).toEqual(second);
    expect(bridge.project).not.toHaveBeenCalled();
    source.dispose();
  });

  it.each([-1, 0, 0.5, preparedBytes.length - 1, 16 * 1024 + 1, NaN, Infinity])(
    'rejects the prepared header byte limit %s locally', async limit => {
      const source = capturedACDSource(preparedRevision(), new AbortController().signal);
      await expect(source.source.readXmlHeader!(tagPath, limit)).rejects.toThrow(
        'PREVIEW_PROJECTION_LIMIT_EXCEEDED: The requested structure exceeds the projection size limit. Use Raw to inspect its original bytes.');
      expect(bridge.project).not.toHaveBeenCalled();
      source.dispose();
    });

  it.each(['selected', 'capture', 'disposed'] as const)('rejects prepared headers after %s cancellation', async cancellation => {
    const capture = new AbortController(), selected = new AbortController();
    const source = capturedACDSource(preparedRevision(), capture.signal);
    const bound = source.source.withSignal!(selected.signal);
    if (cancellation === 'selected') selected.abort();
    else if (cancellation === 'capture') capture.abort();
    else source.dispose();
    await expect(bound.readXmlHeader!(tagPath, 1024)).rejects.toMatchObject({ name: 'AbortError' });
    if (cancellation === 'selected') {
      expect(capture.signal.aborted).toBe(false);
      expect(await source.source.readXmlHeader!(tagPath, 1024)).toEqual(new Uint8Array(preparedBytes));
    }
    expect(bridge.project).not.toHaveBeenCalled();
    source.dispose();
  });

  it('rechecks selected cancellation after decoding a prepared header', async () => {
    const selected = new AbortController();
    const source = capturedACDSource(preparedRevision(), new AbortController().signal);
    const decode = globalThis.atob;
    const decoding = vi.spyOn(globalThis, 'atob').mockImplementation(base64 => {
      const result = decode(base64);
      selected.abort();
      return result;
    });
    try {
      await expect(source.source.withSignal!(selected.signal).readXmlHeader!(tagPath, 1024)).rejects.toMatchObject({ name: 'AbortError' });
      expect(bridge.project).not.toHaveBeenCalled();
    } finally {
      decoding.mockRestore();
      source.dispose();
    }
  });

  it('keeps non-header projections on the immutable-byte bridge for prepared files', async () => {
    const captured = preparedRevision();
    const file = captured.files.find(file => file.path === tagPath)!;
    const originalBase64 = file.contentBase64;
    const source = capturedACDSource(captured, new AbortController().signal);
    file.contentBase64 = '';
    const schema = '<Tag><Data/></Tag>';
    bridge.project.mockReturnValue({ cancelOn: vi.fn(async () => Buffer.from(schema).toString('base64')) });
    expect(new TextDecoder().decode(await source.source.readXmlSchema!(tagPath, 1024))).toBe(schema);
    expect(bridge.project).toHaveBeenCalledExactlyOnceWith(originalBase64, expect.objectContaining({ kind: 'schema', maxBytes: 1024 }));
    source.dispose();
  });

  it.each([undefined, 0])('projects only the selected immutable file when its offset is %s and cancels against the capture lifetime', async offset => {
    const controller = new AbortController();
    const captured = ACDComparisonRevision.createFrom(revision(2));
    captured.files.find(file => file.path === tagPath)!.xmlHeaderEnd = offset;
    const source = capturedACDSource(captured, controller.signal);
    const header = '<Tag Name="Value" DataType="DINT"/>';
    const cancelOn = vi.fn(async (_signal: AbortSignal) => Buffer.from(header).toString('base64'));
    bridge.project.mockReturnValue({ cancelOn });
    expect(new TextDecoder().decode(await source.source.readXmlHeader!(tagPath, 1024))).toBe(header);
    expect(bridge.project).toHaveBeenLastCalledWith(captured.files.find(file => file.path === tagPath)!.contentBase64,
      expect.objectContaining({ kind: 'header', maxBytes: 1024 }));
    const boundSignal = cancelOn.mock.calls[0][0] as AbortSignal;
    expect(boundSignal.aborted).toBe(false);
    controller.abort();
    expect(boundSignal.aborted).toBe(true);
    await expect(source.source.readXmlHeader!(tagPath, 1024)).rejects.toMatchObject({ name: 'AbortError' });
    source.dispose();
  });

  it.each(['INVALID_XML', 'PARSE_TIMEOUT', 'PREVIEW_PROJECTION_LIMIT_EXCEEDED'])(
    'preserves the %s bridge failure for an unprepared header', async code => {
      const source = capturedACDSource(ACDComparisonRevision.createFrom(revision(2)), new AbortController().signal);
      const failure = new Error(`${code}: captured projection rejected`);
      bridge.project.mockReturnValue({ cancelOn: vi.fn(async () => { throw failure; }) });
      await expect(source.source.readXmlHeader!(tagPath, 1024)).rejects.toBe(failure);
      expect(bridge.project).toHaveBeenCalledOnce();
      source.dispose();
    });

  it('binds selected projection cancellation without aborting its immutable capture', async () => {
    const captured = ACDComparisonRevision.createFrom(revision(2));
    const captureController = new AbortController(), selected = new AbortController();
    const source = capturedACDSource(captured, captureController.signal);
    const cancelOn = vi.fn(async (_signal: AbortSignal) => Buffer.from('<Tag Name="Value"/>').toString('base64'));
    bridge.project.mockReturnValue({ cancelOn });
    await source.source.withSignal!(selected.signal).readXmlHeader!(tagPath, 1024);
    const boundSignal = cancelOn.mock.calls[0][0];
    selected.abort();
    expect(boundSignal.aborted).toBe(true);
    expect(captureController.signal.aborted).toBe(false);
    expect(source.original(`${captured.previewPath}/${tagPath}`)).toBeDefined();
    source.dispose();
  });

  it('rejects duplicate paths and incorrect byte sizes before exposing a source', () => {
    const duplicate = ACDComparisonRevision.createFrom(revision(2));
    duplicate.files.push(duplicate.files[0]);
    expect(() => capturedACDSource(duplicate, new AbortController().signal)).toThrow('Invalid captured preview transport');
    const wrongSize = ACDComparisonRevision.createFrom(revision(2));
    wrongSize.files[0].size++;
    expect(() => capturedACDSource(wrongSize, new AbortController().signal)).toThrow('Invalid captured preview transport');
  });

  it.each([-1, 1.5, NaN, Infinity, null, '4', true, {}])('rejects malformed prepared header offsets %s', offset => {
    const captured = preparedRevision();
    Object.assign(captured.files.find(file => file.path === tagPath)!, { xmlHeaderEnd: offset });
    expect(() => capturedACDSource(captured, new AbortController().signal)).toThrow('Invalid captured preview transport');
    expect(bridge.project).not.toHaveBeenCalled();
  });

  it('rejects prepared offsets beyond the captured file or the header size limit', () => {
    const pastFile = preparedRevision();
    const file = pastFile.files.find(entry => entry.path === tagPath)!;
    file.xmlHeaderEnd = file.size + 1;
    expect(() => capturedACDSource(pastFile, new AbortController().signal)).toThrow('Invalid captured preview transport');
    const oversized = preparedRevision(`<Tag Note="${'x'.repeat(16 * 1024)}">`);
    expect(() => capturedACDSource(oversized, new AbortController().signal)).toThrow('Invalid captured preview transport');
    expect(bridge.project).not.toHaveBeenCalled();
  });
});
