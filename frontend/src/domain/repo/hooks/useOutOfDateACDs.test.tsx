import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ outOfDate: vi.fn() }));
vi.mock('../services/repo-commands', () => ({ GetOutOfDateACDs: mocks.outOfDate }));
import { useOutOfDateACDs } from './useOutOfDateACDs';

beforeEach(() => { vi.resetAllMocks(); });

it('checks again after each status refresh and never shows another project', async () => {
  const acds = [{ project: 'Line.ACD', files: ['RSLogix5000Content/Tags/Speed.xml'] }];
  mocks.outOfDate.mockImplementation(async () => structuredClone(acds));
  const { result, rerender } = renderHook(({ project, status }) => useOutOfDateACDs(project, status), { initialProps: { project: '/one', status: {} } });
  await act(async () => {});
  const first = result.current.outOfDateACDs;
  expect(first).toEqual(acds);
  await act(async () => rerender({ project: '/one', status: {} }));
  expect(result.current.outOfDateACDs).toBe(first);
  mocks.outOfDate.mockResolvedValue([]);
  await act(async () => rerender({ project: '/one', status: {} }));
  expect(result.current.outOfDateACDs).toEqual([]);
  mocks.outOfDate.mockResolvedValue(acds);
  await act(async () => rerender({ project: '/one', status: {} }));
  mocks.outOfDate.mockReturnValue(new Promise(() => {}));
  rerender({ project: '/two', status: {} });
  expect(result.current.outOfDateACDs).toEqual([]);
});

it('stops offering a rebuild after the project changes', () => {
  mocks.outOfDate.mockReturnValue(new Promise(() => {}));
  const { result, rerender } = renderHook(({ project }) => useOutOfDateACDs(project, null), { initialProps: { project: '/one' } });
  act(() => result.current.rebuildACD('Line.ACD'));
  expect(result.current.rebuildingACD).toBe('Line.ACD');
  rerender({ project: '/two' });
  expect(result.current.rebuildingACD).toBeNull();
});
