import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ generate: vi.fn(), outOfDate: vi.fn(), rebuilt: vi.fn(), onEvent: vi.fn(), unsubscribe: vi.fn() }));
vi.mock('../services/repo-commands', () => ({ GeneratePreview: mocks.generate, GetOutOfDateACDs: mocks.outOfDate, FindRebuiltACD: mocks.rebuilt }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: mocks.onEvent }));
import { usePreviewGeneration } from './usePreviewGeneration';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('preview generation lifecycle', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.onEvent.mockReturnValue(mocks.unsubscribe); mocks.outOfDate.mockResolvedValue([]); mocks.rebuilt.mockResolvedValue(''); });

  it('tracks generation through refresh, filters events, and prevents duplicate SDK requests', async () => {
    const backend = deferred<{ success: boolean }>();
    const refresh = deferred<void>();
    mocks.generate.mockImplementation(() => {
      expect(mocks.onEvent).toHaveBeenCalled();
      return backend.promise;
    });
    const { result } = renderHook(() => usePreviewGeneration('C:\\Project', () => refresh.promise));
    let task!: Promise<boolean>;
    await act(async () => { task = result.current.generatePreview('C:\\Project\\Controller.ACD'); });
    expect(result.current.previewNotification?.status).toBe('running');
    const event = mocks.onEvent.mock.calls[0][1];
    act(() => event({ data: { operationId: 'different', message: 'Wrong operation' } }));
    expect(result.current.previewNotification?.message).not.toBe('Wrong operation');
    act(() => event({ data: { operationId: mocks.generate.mock.calls[0][2], message: 'Exporting the copied project…' } }));
    expect(result.current.previewNotification?.message).toBe('Exporting the copied project…');
    act(() => result.current.dismissPreviewNotification());
    expect(result.current.previewNotification).not.toBeNull();
    await act(async () => { expect(await result.current.generatePreview('Other.ACD')).toBe(false); });
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    await act(async () => { backend.resolve({ success: true }); });
    expect(result.current.previewNotification?.message).toBe('Refreshing project files…');
    expect(result.current.previewNotification?.published).toBe(true);
    await act(async () => { refresh.resolve(); expect(await task).toBe(true); });
    expect(result.current.previewNotification?.status).toBe('success');
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it.each(['result', 'exception', 'refresh'])('retains a dismissible failure after a %s failure', async kind => {
    mocks.generate.mockImplementation(async () => {
      if (kind === 'exception') throw new Error('internal details');
      return { success: kind === 'refresh', error: 'Choose another ACD and try again.' };
    });
    const refresh = vi.fn(async () => { if (kind === 'refresh') throw new Error('refresh failed'); });
    const { result } = renderHook(() => usePreviewGeneration('/Project', refresh));
    await act(async () => { expect(await result.current.generatePreview('/Project/Controller.ACD')).toBe(false); });
    expect(result.current.previewNotification?.status).toBe('error');
    expect(result.current.previewNotification?.published).toBe(kind === 'refresh');
    expect(result.current.previewNotification?.message).not.toContain('internal details');
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    act(() => result.current.dismissPreviewNotification());
    expect(result.current.previewNotification).toBeNull();
  });

  it('changes nothing on an out-of-date ACD until the engineer confirms', async () => {
    const acd = { project: 'Lines/Filler.ACD', files: ['RSLogix5000Content/Tags/Speed.xml'] };
    mocks.outOfDate.mockResolvedValue([acd]);
    mocks.generate.mockResolvedValue({ success: true });
    const { result, rerender } = renderHook(({ project }) => usePreviewGeneration(project, async () => {}), { initialProps: { project: 'C:\\Project' } });
    const file = 'C:\\Project\\Lines\\filler.acd';
    let task!: Promise<boolean>;
    const start = () => act(async () => { task = result.current.generatePreview(file); });
    await start();
    expect(result.current.previewWarning?.acd).toBe(acd);
    expect(result.current.previewNotification).toBeNull();
    await act(async () => { result.current.previewWarning?.answer(false); expect(await task).toBe(false); });
    expect(result.current.previewWarning).toBeNull();
    await start();
    rerender({ project: 'C:\\Other' });
    await act(async () => { expect(await task).toBe(false); });
    rerender({ project: 'C:\\Project' });
    expect(mocks.generate).not.toHaveBeenCalled();
    await start();
    await act(async () => { result.current.previewWarning?.answer(true); expect(await task).toBe(true); });
    expect(mocks.generate).toHaveBeenCalledExactlyOnceWith('C:\\Project', file, expect.any(String));
  });

  it('starts nothing for a project that was closed during the check', async () => {
    const check = deferred<object[]>();
    mocks.outOfDate.mockReturnValueOnce(check.promise);
    mocks.generate.mockResolvedValue({ success: true });
    const { result, rerender } = renderHook(({ project }) => usePreviewGeneration(project, async () => {}), { initialProps: { project: '/Project' } });
    let task!: Promise<boolean>;
    await act(async () => { task = result.current.generatePreview('/Project/Controller.ACD'); });
    rerender({ project: '/Other' });
    await act(async () => { expect(await task).toBe(false); });
    await act(async () => { check.resolve([{ project: 'Controller.ACD', files: [] }]); });
    expect(result.current.previewWarning).toBeNull();
    expect(mocks.generate).not.toHaveBeenCalled();
    await act(async () => { expect(await result.current.generatePreview('/Other/Controller.ACD')).toBe(true); });
  });

  it('asks before the original ACD replaces the files of a rebuilt ACD', async () => {
    mocks.rebuilt.mockResolvedValue('Filler-rebuilt.ACD');
    const { result } = renderHook(() => usePreviewGeneration('C:\\Project', async () => {}));
    let task!: Promise<boolean>;
    await act(async () => { task = result.current.generatePreview('C:\\Project\\Lines\\Filler.ACD'); });
    expect(mocks.rebuilt).toHaveBeenCalledExactlyOnceWith('C:\\Project', 'Lines/Filler.ACD');
    expect(result.current.previewWarning?.rebuilt).toBe('Filler-rebuilt.ACD');
    await act(async () => { result.current.previewWarning?.answer(false); expect(await task).toBe(false); });
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it.each(['outOfDate', 'rebuilt'] as const)('asks before it replaces files that could not be checked: %s', async check => {
    mocks[check].mockRejectedValue(new Error('timed out'));
    const { result } = renderHook(() => usePreviewGeneration('/Project', async () => {}));
    let task!: Promise<boolean>;
    await act(async () => { task = result.current.generatePreview('/Project/Controller.ACD'); });
    expect(result.current.previewWarning).toEqual({ answer: expect.any(Function) });
    await act(async () => { result.current.previewWarning?.answer(false); expect(await task).toBe(false); });
    expect(mocks.generate).not.toHaveBeenCalled();
  });
});
