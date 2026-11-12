import { describe, expect, it } from 'vitest';
import { getACDPreviewSourcePath } from './preview-path';

describe('ACD preview paths at repository roots', () => {
  it.each([
    ['C:/', 'C://Controller.ACD'],
    ['D:\\', 'D:\\/Controller.ACD'],
    ['C:/Project/', 'C:/Project//Controller.ACD'],
    ['/repo/', '/repo//Controller.ACD'],
    ['/', '//Controller.ACD'],
    ['\\\\server\\share\\', '\\\\server\\share\\/Controller.ACD'],
  ])('retains the relative ACD path under %s', (project, absolute) => {
    expect(getACDPreviewSourcePath(absolute, project)).toBe('Controller.ACD');
  });

  it.each([
    '/repo/folder//Controller.ACD', '/repo/../Controller.ACD', '/repo/Controller.preview/Other.ACD',
    '/repository/Controller.ACD', '/repo/Controller.bak.ACD',
  ])('retains existing path exclusions for %s', absolute => {
    expect(getACDPreviewSourcePath(absolute, '/repo/')).toBeUndefined();
  });
});
