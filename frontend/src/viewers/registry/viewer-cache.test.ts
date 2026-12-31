import { afterEach, expect, it, vi } from 'vitest';
import { cachedParse, clearViewerCache, maxCachedViewerBytes } from './viewer-cache';

afterEach(clearViewerCache);
const parse = vi.fn((source: string) => ({ source }));

it('parses only a source that is new', () => {
  const first = cachedParse('/a.L5X', 'one', parse);
  expect(cachedParse('/a.L5X', 'one', parse)).toBe(first);
  expect(cachedParse('/a.L5X', 'two', parse)).toEqual({ source: 'two' });
  expect(cachedParse('/b.L5X', 'one', parse)).not.toBe(first);
  expect(parse).toHaveBeenCalledTimes(3);
});

it('keeps the documents of the five files that were opened last', () => {
  const documents = ['1', '2', '3', '4', '5'].map(name => cachedParse(name, name, parse));
  expect(cachedParse('1', '1', parse)).toBe(documents[0]);
  cachedParse('6', '6', parse);
  expect(cachedParse('1', '1', parse)).toBe(documents[0]);
  expect(cachedParse('2', '2', parse)).not.toBe(documents[1]);
});

it('does not keep a large document or its smaller predecessor', () => {
  const small = cachedParse('/a.L5X', 'small', parse);
  const large = 'x'.repeat(maxCachedViewerBytes + 1);
  expect(cachedParse('/a.L5X', large, parse)).not.toBe(cachedParse('/a.L5X', large, parse));
  expect(cachedParse('/a.L5X', 'small', parse)).not.toBe(small);
});
