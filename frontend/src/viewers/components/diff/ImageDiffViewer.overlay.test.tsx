import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ImageDiffViewer from './ImageDiffViewer';

const { load, compare } = vi.hoisted(() => ({ load: vi.fn(), compare: vi.fn() }));
vi.mock('./diff-side-loaders', () => ({
  loadBinarySide: load,
  serializeDiffSide: (side: { ref: string; path: string }) => side.ref + ':' + side.path,
}));
vi.mock('./pdf-diff-utils', () => ({ comparePages: compare }));

const oldUrl = 'data:image/png;base64,b2xk';
const newUrl = 'data:image/png;base64,bmV3';

beforeEach(() => {
  localStorage.setItem('image-diff-mode', 'overlay');
  vi.stubGlobal('Image', class {
    width = 1;
    height = 1;
    onload?: () => void;
    set src(_value: string) { this.onload?.(); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), getImageData: () => ({}),
  } as unknown as CanvasRenderingContext2D);
  load.mockResolvedValue({ base64Data: 'YQ==', size: 1 });
  compare.mockReturnValue({
    oldDataUrl: oldUrl, newDataUrl: newUrl, diffDataUrl: null,
    diffPixelCount: 1, totalPixels: 1, isEqual: false,
  });
});

afterEach(() => {
  localStorage.removeItem('image-diff-mode');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Returns the images that are not clipped away at `percent` from the left. */
function imagesAt(container: HTMLElement, percent: number): string[][] {
  return Array.from(container.querySelectorAll('img')).filter(image => {
    const clip = image.style.clipPath;
    const inset = /^inset\(0(?:px)? ([\d.]+)(?:%|px)? 0(?:px)? ([\d.]+)(?:%|px)?\)$/.exec(clip);
    if (!inset) throw new Error(`Unexpected clip path: ${clip}`);
    return percent > Number(inset[2]) && percent < 100 - Number(inset[1]);
  }).map(image => [image.src, image.alt]);
}

function dragTo(container: HTMLElement, percent: number) {
  const slider = container.querySelector<HTMLElement>('.cursor-col-resize')!;
  const area = slider.parentElement!;
  slider.setPointerCapture = vi.fn();
  vi.spyOn(area, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 100 } as DOMRect);
  fireEvent.pointerDown(slider);
  const move = createEvent.pointerMove(area);
  Object.defineProperty(move, 'clientX', { value: percent });
  fireEvent(area, move);
  fireEvent.pointerUp(area);
}

it.each([10, 50, 90])('shows only the old image left of the slider and only the new image right of it at %s percent', async position => {
  const side = (ref: string) => ({ kind: 'ref', ref, path: 'panel.png' }) as const;
  const { container } = render(
    <ImageDiffViewer repoPath="/repo" filePath="panel.png" oldSide={side('a')} newSide={side('b')} cacheContents={false} />,
  );
  await screen.findByAltText('Before');

  dragTo(container, position);

  expect(container.querySelector<HTMLElement>('.cursor-col-resize')!.style.left).toBe(`${position}%`);
  // Exactly one image per side: a second one would show through transparent areas.
  expect(imagesAt(container, position - 5)).toEqual([[oldUrl, 'Before']]);
  expect(imagesAt(container, position + 5)).toEqual([[newUrl, 'After']]);
});
