import { act, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import Model3DViewer from './Model3DViewer';

const { read, listeners } = vi.hoisted(() => ({ read: vi.fn(), listeners: new Set<(event: unknown) => void>() }));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ ReadFileBase64: read }));
vi.mock('../../../shared/runtime/events', () => ({
  onEvent: (_name: string, handler: (event: unknown) => void) => {
    listeners.add(handler);
    return () => listeners.delete(handler);
  },
}));
// Like the library, a destroyed view leaves its canvas in the page.
vi.mock('online-3d-viewer', () => ({
  EmbeddedViewer: class {
    canvas = document.createElement('canvas');
    constructor(parent: HTMLElement) { parent.appendChild(this.canvas); }
    LoadModelFromFileList() {}
    Resize() {}
    Destroy() {}
  },
  RGBColor: class {},
  RGBAColor: class {},
}));

it('shows only the new view after the file changed', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  read.mockResolvedValue({ success: true, data: 'YQ==', size: 1 });
  const { container } = render(<Model3DViewer filePath="/repo/Pump.step" />);
  await waitFor(() => expect(container.querySelectorAll('canvas')).toHaveLength(1));
  const before = container.querySelector('canvas')!;

  await act(async () => {
    for (const listener of [...listeners]) listener({ data: { path: '/repo/Pump.step', eventType: 'write' } });
  });
  await waitFor(() => expect(before.isConnected).toBe(false));
  await waitFor(() => expect(container.querySelectorAll('canvas')).toHaveLength(1));
  expect(read).toHaveBeenCalledTimes(2);
});
