import { describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ isWindows: false }));
vi.mock('../../shared/runtime/window', () => ({ isWindowsDesktop: () => platform.isWindows }));

import './builtins';
import { getViewerForFile } from './viewer-registry';

describe('builtins', () => {
  it.each(['Main.st', 'Main.ST'])('opens %s in the text viewer', (fileName) => {
    expect(getViewerForFile(fileName)?.id).toBe('text');
  });

  it('claims eligible ACDs on Windows only', () => {
    expect(getViewerForFile('Controller.ACD')?.id).toBe('unsupported');
    platform.isWindows = true;
    expect(getViewerForFile('Controller.ACD')?.id).toBe('acd-preview');
    expect(getViewerForFile('Controller.bak.ACD')?.id).toBe('unsupported');
  });
});
