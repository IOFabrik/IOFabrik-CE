/**
 * Vitest test setup file.
 * Runs before each test file.
 */
import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';

// Viewers load on demand. Their first load can take over a second on a busy machine.
configure({ asyncUtilTimeout: 10_000 });

// jsdom has no text layout. These APIs support CodeMirror behavioral tests,
// not viewport measurements or performance evidence.
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}
// jsdom has no layout. Give the installed virtual table a viewport while keeping
// unrelated layout tests and explicit per-element geometry overrides intact.
const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() {
  if (this.hasAttribute('data-continuous-viewport')) return 360;
  if (this.tagName === 'TBODY' && this.closest('[data-continuous-viewport]')) return this.children.length * 34;
  return originalHeight?.get?.call(this) ?? 0;
} });
Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() {
  return this.hasAttribute('data-continuous-viewport') ? 800 : originalWidth?.get?.call(this) ?? 0;
} });
