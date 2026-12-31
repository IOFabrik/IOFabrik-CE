import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const { onEvent, stop } = vi.hoisted(() => ({ onEvent: vi.fn(), stop: vi.fn() }));
vi.mock('./events', () => ({ onEvent }));
import { changedFile, useFileChange } from './file-changes';

beforeEach(() => {
  vi.clearAllMocks();
  onEvent.mockReturnValue(stop);
});

it.each(['create', 'write', 'rename', 'remove'])('names the file of a %s event', eventType => {
  expect(changedFile({ data: { path: 'C:\\repo\\Main.L5X', eventType } })).toBe('C:/repo/Main.L5X');
  expect(changedFile({ data: { path: 'C:\\repo\\Main', eventType, isDir: true } })).toBeUndefined();
});

it('ignores other events', () => {
  expect(changedFile({ data: { path: '/repo/Main.L5X', eventType: 'chmod' } })).toBeUndefined();
  expect(changedFile({})).toBeUndefined();
});

it('listens once and calls the latest handler for its file only', () => {
  const first = vi.fn(), latest = vi.fn();
  const view = renderHook(({ path, handler }: { path?: string; handler: () => void }) => useFileChange(path, handler),
    { initialProps: { path: 'C:\\repo\\Main.L5X' as string | undefined, handler: first } });
  view.rerender({ path: 'C:\\repo\\Main.L5X', handler: latest });
  expect(onEvent).toHaveBeenCalledExactlyOnceWith('files-changed', expect.any(Function));
  const notify = onEvent.mock.calls[0][1];
  act(() => {
    notify({ data: { path: 'c:/Repo/Main.L5X', eventType: 'write' } });
    notify({ data: { path: 'C:/repo/Other.L5X', eventType: 'write' } });
  });
  expect(latest).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  view.rerender({ path: undefined, handler: latest });
  expect(stop).toHaveBeenCalledOnce();
  expect(onEvent).toHaveBeenCalledOnce();
});
