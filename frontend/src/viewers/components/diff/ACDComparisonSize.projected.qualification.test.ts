import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture, type ACDPreviewXMLProjectionRequest } from '../../../../bindings/iofabrik/services/models';
import { capture, descriptorPath, revision } from './acd-comparison-fixtures.test-support';
import { openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { projectCapturedXMLFixture } from './captured-projection.test-support';

const limit = 150_000_000;

const bridge = vi.hoisted(() => ({ send: vi.fn(), receive: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: Parameters<typeof projectCapturedXMLFixture>) => projectCapturedXMLFixture(...args),
  ProjectCapturedACDPreviewXMLChunk: bridge.send, ReadACDComparisonField: bridge.receive,
}));

it.skipIf(process.env.IOFABRIK_VIEWER_QUALIFICATION !== '1')(
  'compares two selected 150 MB XML originals through the field and projection bridges', async ({ onTestFinished }) => {
    const small = (value: number) => `<Program Name="P"><Description>Version ${value}</Description><Routines/></Program>`;
    const side = (value: number) => revision(value, undefined, { [descriptorPath]: small(value) });
    const pair = ACDComparisonCapture.createFrom(capture(side(1), side(2), [descriptorPath]));
    const fields = new Map<number, string>();
    const projections = new Map<string, string>();
    let offset = 0;
    for (const [i, revision] of [pair.oldRevision, pair.newRevision].entries()) {
      const index = revision.files.findIndex(file => file.path === descriptorPath);
      const file = revision.files[index];
      // Pad between elements, keeping complete base64 groups and exact manifest digests.
      const prefix = small(i + 1).replace('</Program>', '');
      const head = Buffer.from(prefix.padEnd(Math.ceil(prefix.length / 3) * 3));
      const end = Buffer.from('  </Program>');
      const count = limit - head.length - end.length;
      const hash = createHash('sha256').update(head);
      const block = Buffer.alloc(3_000_000, ' ');
      for (let left = count; left > 0; left -= block.length) hash.update(block.subarray(0, left));
      const digest = hash.update(end).digest('hex');
      projections.set(digest, file.contentBase64);
      fields.set(offset + index, head.toString('base64') + 'ICAg'.repeat(count / 3) + end.toString('base64'));
      offset += revision.files.length;
      file.size = limit;
      file.contentBase64 = '';
      const manifestFile = revision.files.find(item => item.path === 'manifest.json')!;
      const manifest = JSON.parse(Buffer.from(manifestFile.contentBase64, 'base64').toString());
      Object.assign(manifest.files.find((item: { path: string }) => item.path === descriptorPath), { sizeBytes: limit, sha256: digest });
      const bytes = Buffer.from(JSON.stringify(manifest));
      manifestFile.contentBase64 = bytes.toString('base64');
      manifestFile.size = bytes.length;
      revision.manifestSha256 = createHash('sha256').update(bytes).digest('hex');
    }
    pair.transferId = 'sealed';
    pair.transferFields = [...fields.keys()];
    const record = pair.fileDiffs[0];
    record.oldRevision.content = record.newRevision.content = record.oldContentBase64 = record.newContentBase64 = '';
    bridge.receive.mockImplementation((_id: string, field: number) => ({ cancelOn: async () => fields.get(field) }));
    let hash = createHash('sha256'), received = 0;
    const compared = new Set<string>();
    // Verify every uploaded byte before projecting the equivalent unpadded fixture.
    // Go's TestCapturedACDXMLProjectionChunkQualification exercises the native projector.
    bridge.send.mockImplementation((_id: string, start: number, chunk: string, final: boolean, request: ACDPreviewXMLProjectionRequest) => {
      expect(start).toBe(received);
      expect(chunk.length).toBeLessThanOrEqual(16 * 1024 * 1024);
      received += chunk.length;
      hash.update(chunk, 'base64');
      if (!final) {
        const pending = Promise.resolve('upload');
        return Object.assign(pending, { cancelOn: () => pending });
      }
      expect(received).toBe(200_000_000);
      const digest = hash.digest('hex');
      if (request.kind === 'properties') compared.add(digest);
      hash = createHash('sha256');
      received = 0;
      return projectCapturedXMLFixture(projections.get(digest)!, request);
    });
    onTestFinished(() => { bridge.send.mockReset(); bridge.receive.mockReset(); });
    const review = await openBoundedCapturedACDComparison(pair, new AbortController().signal);
    try {
      const detail = await review.bounded.resolve(review.subjects[0].id);
      expect(compared).toEqual(new Set(projections.keys()));
      expect(detail.state).toBe('changed');
      expect(detail.entries[0].changes).toContainEqual({ property: 'description', oldValue: 'Version 1', newValue: 'Version 2' });
    } finally { review.dispose(); }
  }, 90_000,
);
