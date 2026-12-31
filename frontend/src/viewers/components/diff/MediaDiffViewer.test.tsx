import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiffRenderer } from '../shared/DiffRenderer';

const { load, parsePdf, compare, listeners } = vi.hoisted(() => ({
  load: vi.fn(), parsePdf: vi.fn(), compare: vi.fn(), listeners: new Set<(event: unknown) => void>(),
}));
vi.mock('./diff-side-loaders', async importOriginal => ({
  ...await importOriginal<typeof import('./diff-side-loaders')>(), loadBinarySide: load,
}));
vi.mock('./pdf-diff-utils', () => ({ loadPdfFromBase64: parsePdf, comparePages: compare }));
vi.mock('../../../shared/runtime/events', () => ({
  onEvent: (_name: string, handler: (event: unknown) => void) => {
    listeners.add(handler);
    return () => listeners.delete(handler);
  },
}));
vi.mock('online-3d-viewer', () => ({
  EmbeddedViewer: class { LoadModelFromFileList() {} Resize() {} Destroy() {} },
  RGBColor: class {},
  RGBAColor: class {},
}));

const destroy = vi.fn(async () => {});
const change = (path: string, eventType: string) => act(async () => {
  for (const listener of [...listeners]) listener({ data: { path, eventType } });
});

beforeEach(() => {
  load.mockResolvedValue({ base64Data: 'YQ==', size: 1 });
  parsePdf.mockImplementation(async () => ({ numPages: 0, destroy }));
  compare.mockReturnValue({ oldDataUrl: null, newDataUrl: null, diffDataUrl: null, diffPixelCount: 0, totalPixels: 1, isEqual: true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('Image', class {
    width = 1;
    height = 1;
    onload?: () => void;
    set src(_value: string) { this.onload?.(); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), getImageData: () => ({}),
  } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  // The stubs must outlive a viewer that is still loading.
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  listeners.clear();
});

describe.each(['Panel.png', 'Manual.pdf', 'Pump.step'])('comparison of %s', path => {
  const request = () => ({
    repoPath: '/repo', filePath: path,
    oldSide: { kind: 'ref', ref: 'HEAD', path } as const,
    newSide: { kind: 'working', path, absolutePath: `C:\\repo\\${path}` } as const,
  });

  it('reads the files when it opens and after a change, and not for an equal request', async () => {
    const view = render(<DiffRenderer {...request()} />);
    await screen.findByText(path);
    expect(load).toHaveBeenCalledTimes(2);

    view.rerender(<DiffRenderer {...request()} />);
    await change('C:/repo/Other.txt', 'write');
    expect(load).toHaveBeenCalledTimes(2);

    // A program that saves through a temporary file causes "create".
    await change(`c:/repo/${path}`, 'create');
    await waitFor(() => expect(load).toHaveBeenCalledTimes(4));

    view.unmount();
    expect(listeners.size).toBe(0);
    render(<DiffRenderer {...request()} />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(6));
  });
});

it('releases the PDF documents when the comparison closes', async () => {
  const side = (ref: string) => ({ kind: 'ref', ref, path: 'Manual.pdf' }) as const;
  const view = render(<DiffRenderer repoPath="/repo" filePath="Manual.pdf" oldSide={side('a')} newSide={side('b')} />);
  await waitFor(() => expect(parsePdf).toHaveBeenCalledTimes(2));
  await screen.findByText('Manual.pdf');
  view.unmount();
  expect(destroy).toHaveBeenCalledTimes(2);
});
