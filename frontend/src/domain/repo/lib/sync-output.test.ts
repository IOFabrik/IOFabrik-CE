import { describe, expect, it } from 'vitest';
import { createSyncOutput, formatSyncOutput } from './sync-output';

describe('Sync log output', () => {
  it('keeps the latest carriage-return progress frame without growing a paragraph', () => {
    const updates = Array.from({ length: 100 }, (_, index) => `Updating files: ${index + 1}%\r`).join('');
    expect(formatSyncOutput(`Starting\n${updates}`)).toBe('Starting\nUpdating files: 100%');
  });

  it('preserves Windows newlines, final partial lines, and completed progress lines', () => {
    expect(formatSyncOutput('first\r\n10%\r100%\r\nlast partial')).toBe('first\n100%\nlast partial');
  });

  it('removes terminal formatting from the read-only view', () => {
    expect(formatSyncOutput('\x1b[31mfatal:\x1b[0m unavailable\x1b[K')).toBe('fatal: unavailable');
  });

  it('handles progress rewrites and Windows newlines split across live chunks', () => {
    const append = createSyncOutput();
    expect(append('Starting\r')).toBe('Starting');
    expect(append('\nUpdating files: 10%\r')).toBe('Starting\nUpdating files: 10%');
    expect(append('Updating files: 20%\r')).toBe('Starting\nUpdating files: 20%');
    expect(append('\nfinal partial')).toBe('Starting\nUpdating files: 20%\nfinal partial');
  });

  it('preserves progress rewrites when terminal erase codes follow the return', () => {
    const append = createSyncOutput();
    expect(append('10%\r\x1b[K')).toBe('10%');
    expect(append('20%\r')).toBe('20%');
    append('\x1b[');
    expect(append('K30%\r')).toBe('30%');
  });
});
