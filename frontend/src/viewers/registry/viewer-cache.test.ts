import { afterEach, describe, expect, it } from 'vitest';
import { canCacheViewerMedia, clearViewerCache, getCachedContent, maxCachedViewerBytes, setCachedContent } from './viewer-cache';

describe('viewer cache admission', () => {
  afterEach(clearViewerCache);

  it('evicts a previous text entry when a refresh exceeds the UTF-8 byte budget', () => {
    const text = 'é'.repeat(maxCachedViewerBytes / 2);
    setCachedContent('notes.txt', text);
    expect(getCachedContent('notes.txt')).toBe(text);
    setCachedContent('notes.txt', text + '!');
    expect(getCachedContent('notes.txt')).toBeUndefined();
  });

  it('keeps ordinary media and skips large payloads even when file size is missing', () => {
    expect(canCacheViewerMedia({ size: maxCachedViewerBytes, data: 'YWJj' })).toBe(true);
    expect(canCacheViewerMedia({ size: maxCachedViewerBytes + 1 })).toBe(false);
    expect(canCacheViewerMedia({ data: 'A'.repeat(2 * maxCachedViewerBytes) })).toBe(false);
  });
});
