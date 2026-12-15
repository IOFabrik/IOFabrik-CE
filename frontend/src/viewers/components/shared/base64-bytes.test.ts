import { expect, it } from 'vitest';
import { decodeBytes } from './base64-bytes';

it('keeps bytes exact across base64 block boundaries and non-aligned offsets', () => {
  const block = 3 * 1024 * 1024 / 4;
  const source = Buffer.alloc(block + 5, 0xff);
  source.set([0, 1, 2, 3, 4], block - 2);
  const base64 = source.toString('base64');
  const bytes = decodeBytes(base64);
  expect(bytes.length).toBe(source.length);
  expect(bytes.slice(block - 2)).toEqual(new Uint8Array([0, 1, 2, 3, 4, 255, 255]));
  expect(decodeBytes(base64, 1, block + 1).slice(-4)).toEqual(new Uint8Array([0, 1, 2, 3]));
  expect(decodeBytes('').length).toBe(0);
});
