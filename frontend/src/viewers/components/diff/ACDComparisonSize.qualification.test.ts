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
  'compares captures with a 150 MB file plus companions and isolates a single extra byte', async ({ onTestFinished }) => {
    const spare = sidecar(limit);
    const tooBig = sidecar(limit + 1);
    function padded(value: number, over: boolean) {
      const side = revision(value, undefined, {
        [routinePath.replace('Logic.xml', 'Spare.xml')]: '<Routine Name="Spare" Type="ST"><STContent/></Routine>',
      });
      const manifestFile = side.files.find(file => file.path === 'manifest.json')!;
      const manifest = JSON.parse(Buffer.from(manifestFile.contentBase64, 'base64').toString());
      const body = over ? tooBig : spare;
      const entry = { path: stPath.replace('Logic.st', 'Spare.st'), sizeBytes: limit + Number(over), sha256: body.sha256 };
      manifest.files.push(entry);
      side.files.push({ path: entry.path, size: entry.sizeBytes, contentBase64: body.contentBase64 });
      const bytes = Buffer.from(JSON.stringify(manifest));
      manifestFile.contentBase64 = bytes.toString('base64');
      manifestFile.size = bytes.length;
      side.manifestSha256 = createHash('sha256').update(bytes).digest('hex');
      expect(Buffer.byteLength(body.contentBase64, 'base64')).toBe(entry.sizeBytes);
      return side;
    }

    const decode = vi.spyOn(globalThis, 'atob');
    onTestFinished(() => { decode.mockRestore(); });
    for (const over of [undefined, 'previous', 'current'] as const) {
      const input = capture(padded(1, over === 'previous'), padded(2, over === 'current'), [stPath]);
      const pair = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(input), new AbortController().signal, 'bytes');
      try {
        for (const side of ['previous', 'current'] as const) {
          expect(pair.bounded[side].state).toBe(side === over ? 'unavailable' : 'present');
        }
        if (over) {
          expect(pair.bounded[over].diagnostics[0].code).toBe('PREVIEW_CAPTURE_LIMIT_EXCEEDED');
          expect(pair.subjects[0].summary?.state).toBe('unavailable');
          continue;
        }
        expect(pair.bounded.current.items.some(item => item.kind === 'routine' && item.name === 'Spare')).toBe(true);
        const detail = await pair.bounded.resolve(pair.subjects[0].id);
        expect(detail.state).toBe('changed');
        expect(detail.entries[0].routineDiff?.stDiff).toMatchObject({ oldText: 'Value := 1;\n', newText: 'Value := 2;\n' });
        // The inventory includes Spare, but Pretty only needs the selected routine and metadata.
        expect(decode).toHaveBeenCalled();
        expect(decode.mock.calls.reduce((sum, [chunk]) => sum + chunk.length, 0)).toBeLessThan(1_000_000);
      } finally { pair.dispose(); }
    }
  }, 60_000,
);
