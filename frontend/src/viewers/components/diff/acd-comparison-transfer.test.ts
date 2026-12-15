import { beforeEach, expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture } from './acd-comparison-fixtures.test-support';
import { receiveACDComparison } from './acd-comparison-transfer';

const read = vi.hoisted(() => vi.fn());
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ ReadACDComparisonField: read }));
beforeEach(() => { read.mockReset(); });

function staged() {
  const pair = ACDComparisonCapture.createFrom(capture());
  const previous = pair.oldRevision.files, current = pair.newRevision.files;
  const start = previous.length + current.length;
  const indices = [1, previous.length, start, start + 1, start + 2, start + 3, start + 4];
  const originals = [previous[1].contentBase64, current[0].contentBase64];
  const record = pair.fileDiffs[0];
  const values = [...originals, record.oldContentBase64, record.newContentBase64, '!\uFEFFfirst', '!!second', record.fileDiff.rawDiff];
  pair.transferId = 'sealed';
  pair.transferFields = indices;
  previous[1].contentBase64 = current[0].contentBase64 = '';
  record.oldContentBase64 = record.newContentBase64 = record.oldRevision.content = record.newRevision.content = record.fileDiff.rawDiff = '';
  return { pair, indices, values };
}

it('assembles both inventories, physical fallbacks and patches only once across pinned remounts', async () => {
  const { pair, indices, values } = staged();
  const signal = new AbortController().signal;
  read.mockImplementation((_id: string, index: number) => ({ cancelOn: async () => values[indices.indexOf(index)] }));
  const result = await receiveACDComparison(pair, signal);
  expect(read.mock.calls).toEqual(indices.map(index => ['sealed', index]));
  expect(result.oldRevision.files[1].contentBase64).toBe(values[0]);
  expect(result.newRevision.files[0].contentBase64).toBe(values[1]);
  expect(result.fileDiffs[0]).toMatchObject({
    oldContentBase64: values[2], newContentBase64: values[3],
    oldRevision: { content: '\uFEFFfirst' }, newRevision: { content: '!second' }, fileDiff: { rawDiff: values[6] },
  });
  expect(result.transferId).toBeUndefined();
  expect(pair.oldRevision.files[1].contentBase64).toBe('');
  expect(await receiveACDComparison(result, signal)).toBe(result);
  expect(read).toHaveBeenCalledTimes(indices.length);
});

it('abandons a cancelled transfer without publishing a partial pair', async () => {
  const { pair, indices, values } = staged();
  const controller = new AbortController();
  read.mockImplementation((_id: string, index: number) => index === -1 ? Promise.resolve('') : {
    cancelOn: async () => { controller.abort(); return values[0]; },
  });
  await expect(receiveACDComparison(pair, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(read.mock.calls).toEqual([['sealed', indices[0]], ['sealed', -1]]);
  expect(pair.oldRevision.files[1].contentBase64).toBe('');
});
