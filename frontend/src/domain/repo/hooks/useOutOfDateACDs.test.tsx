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
  const first = result.current;
  expect(first).toEqual(acds);
  await act(async () => rerender({ project: '/one', status: {} }));
  expect(result.current).toBe(first);
  mocks.outOfDate.mockResolvedValue([]);
  await act(async () => rerender({ project: '/one', status: {} }));
  expect(result.current).toEqual([]);
  mocks.outOfDate.mockResolvedValue(acds);
  await act(async () => rerender({ project: '/one', status: {} }));
  mocks.outOfDate.mockReturnValue(new Promise(() => {}));
  rerender({ project: '/two', status: {} });
  expect(result.current).toEqual([]);
});
