import { describe, expect, it } from 'vitest';

import './builtins';
import { getViewerForFile } from './viewer-registry';

describe('builtins', () => {
  it.each(['Main.st', 'Main.ST'])('opens %s in the text viewer', (fileName) => {
    expect(getViewerForFile(fileName)?.id).toBe('text');
  });
});
