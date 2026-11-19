import { describe, expect, it, vi } from 'vitest';
import { capturedACDSource, capturedByteRange } from './captured-acd-source';
import { revision, tagPath } from './acd-comparison-fixtures.test-support';
import { ACDComparisonRevision } from '../../../../bindings/iofabrik/services/models';

const bridge = vi.hoisted(() => ({ project: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ ProjectCapturedACDPreviewXML: bridge.project }));

describe('immutable captured preview source', () => {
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

  it('projects only the selected immutable file and cancels against the capture lifetime', async () => {
    const controller = new AbortController();
    const captured = ACDComparisonRevision.createFrom(revision(2));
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
});
