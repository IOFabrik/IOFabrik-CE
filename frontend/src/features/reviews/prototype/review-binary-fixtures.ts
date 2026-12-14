import hmiBase from './fixtures/mixer-hmi-base.png?inline';
import hmiIncoming from './fixtures/mixer-hmi-incoming.png?inline';
import inspectionBase from './fixtures/mixer-inspection-base.pdf?inline';
import inspectionIncoming from './fixtures/mixer-inspection-incoming.pdf?inline';

import type { ReviewFile, ReviewVersion } from './review-state';

function version(fingerprint: string, dataUrl: string, mimeType: string): ReviewVersion {
  const base64Data = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return { state: 'present', fingerprint, binary: { base64Data, mimeType, size: atob(base64Data).length } };
}

function changedBinaryFile(id: string, path: string, mimeType: string, baseData: string, incomingData: string): ReviewFile {
  const base = version(`${id}-base`, baseData, mimeType);
  return {
    id,
    path,
    format: 'binary',
    status: 'modified',
    conflicted: false,
    base,
    current: base,
    incoming: version(`${id}-incoming`, incomingData, mimeType),
  };
}

export const binaryReviewFiles: readonly ReviewFile[] = [
  changedBinaryFile('mixer-hmi', 'panel/Mixer HMI.png', 'image/png', hmiBase, hmiIncoming),
  changedBinaryFile('mixer-inspection', 'docs/Mixer Inspection.pdf', 'application/pdf', inspectionBase, inspectionIncoming),
];
