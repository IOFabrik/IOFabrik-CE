import type { ReviewFile, ReviewVersion } from './review-state';

const handshake = (timeout: number): ReviewVersion => ({
  state: 'present', fingerprint: `handshake-${timeout}`,
  content: `[hmi_handshake]\nack_timeout_ms = ${timeout}\nretry_limit = 3\n`,
});

function panelSettings(version: number): ReviewVersion {
  const bytes = String.fromCharCode(0x49, 0x4f, 0, version);
  return {
    state: 'present', fingerprint: `panel-settings-${version}`,
    binary: { base64Data: btoa(bytes), mimeType: 'application/octet-stream', size: bytes.length },
  };
}

export const galleryEdgeFiles: readonly ReviewFile[] = [
  {
    id: 'handshake-rename',
    path: 'notes/handshake-timing.txt',
    previousPath: 'notes/hmi-handshake.txt',
    branchPaths: { incoming: 'notes/hmi-handshake.txt' },
    format: 'text',
    status: 'renamed',
    conflicted: true,
    base: handshake(1000),
    current: handshake(1500),
    incoming: handshake(2000),
  },
  {
    id: 'captured-panel-settings',
    path: 'panel/Mixer Settings.bin',
    branchPaths: { incoming: 'panel/Line 1 Mixer Settings.bin' },
    format: 'binary',
    status: 'modified',
    conflicted: true,
    base: panelSettings(1),
    current: panelSettings(2),
    incoming: panelSettings(3),
    comparisons: {
      current: { rawError: 'A content comparison is unavailable.' },
      incoming: { rawError: 'A content comparison is unavailable.' },
    },
  },
];
