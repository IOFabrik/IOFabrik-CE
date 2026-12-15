import { ReadACDComparisonField } from '../../../../bindings/iofabrik/services/gitservice';
import type { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';

/** Reassemble only sealed capture fields, before either viewer can inspect the pair. */
export async function receiveACDComparison(capture: ACDComparisonCapture, signal: AbortSignal) {
  const { transferId, transferFields } = capture;
  if (!transferId) return capture;
  try {
    if (!transferFields?.length) throw new Error('Empty comparison transfer');
    const pair = structuredClone(capture);
    // Same field order as acdComparisonTransfers.prepare in Go.
    const fields: ((text: string) => void)[] = [];
    for (const revision of [pair.oldRevision, pair.newRevision]) {
      for (const file of revision.files) fields.push(value => { file.contentBase64 = value; });
    }
    for (const diff of pair.fileDiffs) {
      fields.push(value => { diff.oldContentBase64 = value; }, value => { diff.newContentBase64 = value; },
        value => { diff.oldRevision.content = value; }, value => { diff.newRevision.content = value; },
        value => { diff.fileDiff.rawDiff = value; });
    }
    let last = -1;
    for (const index of transferFields) {
      signal.throwIfAborted();
      if (!Number.isSafeInteger(index) || index <= last || index >= fields.length) throw new Error('Invalid comparison transfer');
      const value = await ReadACDComparisonField(transferId, index).cancelOn(signal);
      signal.throwIfAborted();
      if (!value) throw new Error('Missing comparison field');
      fields[index](value.startsWith('!') ? value.slice(1) : value);
      last = index;
    }
    delete pair.transferId;
    delete pair.transferFields;
    return pair;
  } catch (error) {
    void ReadACDComparisonField(transferId, -1).catch(() => {});
    throw error;
  }
}
