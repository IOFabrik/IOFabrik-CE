import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { maxCachedViewerBytes } from '../../registry/viewer-cache';
import ImageDiffViewer from './ImageDiffViewer';
import PDFDiffViewer from './PDFDiffViewer';

const { load, parsePdf, compare } = vi.hoisted(() => ({ load: vi.fn(), parsePdf: vi.fn(), compare: vi.fn() }));
vi.mock('./diff-side-loaders', () => ({
  loadBinarySide: load,
  serializeDiffSide: (side: { ref: string; path: string }) => side.ref + ':' + side.path,
}));
vi.mock('./pdf-diff-utils', () => ({ loadPdfFromBase64: parsePdf, comparePages: compare }));

function history(filePath: string) {
  return { repoPath: '/repo', filePath, oldSide: { kind: 'ref', ref: 'a', path: filePath },
    newSide: { kind: 'ref', ref: 'b', path: filePath } } as const;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each([true, false])('releases PDF documents only for uncached pairs (large = %s)', async large => {
  const file = large ? 'large.pdf' : 'small.pdf';
  const destroy = vi.fn(async () => {});
  load.mockResolvedValue({ base64Data: 'YQ==', size: large ? maxCachedViewerBytes + 1 : 1 });
  parsePdf.mockImplementation(async () => ({ numPages: 0, destroy }));
  for (let i = 0; i < 2; i++) {
    const view = render(<PDFDiffViewer {...history(file)} />);
    await screen.findByText(file);
    view.unmount();
  }
  expect(parsePdf).toHaveBeenCalledTimes(large ? 4 : 2);
  expect(destroy).toHaveBeenCalledTimes(large ? 4 : 0);
});

it('skips the image cache when tiny inputs produce a large rendered difference', async () => {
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
  compare.mockReturnValue({ oldDataUrl: null, newDataUrl: null, diffDataUrl: 'data:image/png;base64,' + 'A'.repeat(2 * maxCachedViewerBytes),
    diffPixelCount: 1, totalPixels: 1, isEqual: false });
  for (let i = 0; i < 2; i++) {
    const view = render(<ImageDiffViewer {...history('panel.png')} />);
    await screen.findByText('panel.png');
    view.unmount();
  }
  expect(compare).toHaveBeenCalledTimes(2);
});
