import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, revision, routinePath, stPath } from './acd-comparison-fixtures.test-support';
import { openBoundedCapturedACDComparison } from './bounded-acd-comparison';

const limit = 150_000_000;

// Keep one real, unchanged ST body for both revisions. Encode whole base64 groups
// so the fixture never needs a second 150 MB buffer for the decoded text.
function sidecar(size: number) {
  const block = Buffer.alloc(3_000_000, ' ');
  const count = Math.floor(size / block.length);
  const tail = block.subarray(0, size % block.length);
  const hash = createHash('sha256');
  for (let i = 0; i < count; i++) hash.update(block);
  return {
    sha256: hash.update(tail).digest('hex'),
    contentBase64: block.toString('base64').repeat(count) + tail.toString('base64'),
  };
}

it.skipIf(process.env.IOFABRIK_VIEWER_QUALIFICATION !== '1')(
  'compares captures with a 150 MB file plus companions', async ({ onTestFinished }) => {
    const spare = sidecar(limit);
    function padded(value: number) {
      const side = revision(value, undefined, {
        [routinePath.replace('Logic.xml', 'Spare.xml')]: '<Routine Name="Spare" Type="ST"><STContent/></Routine>',
      });
      const manifestFile = side.files.find(file => file.path === 'manifest.json')!;
      const manifest = JSON.parse(Buffer.from(manifestFile.contentBase64, 'base64').toString());
      const entry = { path: stPath.replace('Logic.st', 'Spare.st'), sizeBytes: limit, sha256: spare.sha256 };
      manifest.files.push(entry);
      side.files.push({ path: entry.path, size: entry.sizeBytes, contentBase64: spare.contentBase64 });
      const bytes = Buffer.from(JSON.stringify(manifest));
      manifestFile.contentBase64 = bytes.toString('base64');
      manifestFile.size = bytes.length;
      side.manifestSha256 = createHash('sha256').update(bytes).digest('hex');
      expect(Buffer.byteLength(spare.contentBase64, 'base64')).toBe(entry.sizeBytes);
      return side;
    }

    const decode = vi.spyOn(globalThis, 'atob');
    onTestFinished(() => { decode.mockRestore(); });
    const input = capture(padded(1), padded(2), [stPath]);
    const pair = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(input), new AbortController().signal, 'bytes');
    try {
      expect(pair.bounded.previous.state).toBe('present');
      expect(pair.bounded.current.state).toBe('present');
      expect(pair.bounded.current.items.some(item => item.kind === 'routine' && item.name === 'Spare')).toBe(true);
      const detail = await pair.bounded.resolve(pair.subjects[0].id);
      expect(detail.state).toBe('changed');
      expect(detail.entries[0].routineDiff?.stDiff).toMatchObject({ oldText: 'Value := 1;\n', newText: 'Value := 2;\n' });
      // The inventory includes Spare, but Pretty only needs the selected routine and metadata.
      expect(decode).toHaveBeenCalled();
      expect(decode.mock.calls.reduce((sum, [chunk]) => sum + chunk.length, 0)).toBeLessThan(1_000_000);
    } finally { pair.dispose(); }
  }, 60_000,
);
