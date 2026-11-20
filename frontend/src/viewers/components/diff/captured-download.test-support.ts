import { Blob as NodeBlob } from 'node:buffer';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, vi } from 'vitest';

/** Inspect the actual download payload rather than decoded editor text. */
export async function downloadCapturedOriginal(side: 'previous' | 'current'): Promise<Uint8Array> {
  const create = vi.fn((_blob: unknown) => 'blob:captured-original'), revoke = vi.fn();
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = revoke; });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    fireEvent.click(screen.getByRole('button', { name: `Download ${side} original` }));
    expect(create).toHaveBeenCalledOnce();
    const bytes = new Uint8Array(await (create.mock.calls[0][0] as NodeBlob).arrayBuffer());
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:captured-original'));
    return bytes;
  } finally { click.mockRestore(); }
}
