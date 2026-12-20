import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DebugPage from './DebugPage';

const debug = vi.hoisted(() => ({
  IsEnabled: vi.fn(), GetStats: vi.fn(), GetLogs: vi.fn(), ClearLogs: vi.fn(),
}));
vi.mock('../../../../bindings/iofabrik/services/debugservice', () => debug);
vi.mock('../../../context', () => ({
  useLayout: () => ({ debugSettingsBusy: false, setDebugSettingsBusy: vi.fn() }),
}));

// Use the pinned Wails dispatcher so the UI receives the same event shape as the desktop.
async function emit(name: string, data: unknown) {
  type Runtime = { dispatchWailsEvent(event: { name: string; data: unknown }): void };
  const runtime = (window as typeof window & { _wails: Runtime })._wails;
  await act(async () => runtime.dispatchWailsEvent({ name, data }));
}

describe('Debug Logs', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    debug.GetStats.mockResolvedValue({ totalEntries: 2 });
  });

  it('reflects logging changes and keeps live rows when delayed history overlaps them', async () => {
    debug.IsEnabled.mockResolvedValue(false);
    let finish!: (entries: object[]) => void;
    debug.GetLogs.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<DebugPage />);
    await screen.findByText('2 entries');
    const logging = screen.getByRole('switch', { name: 'Toggle debug logging' });
    await emit('debug:state-changed', true);
    expect(logging).toBeChecked();
    const entry = { id: 2, message: 'Overlapping entry' };
    await emit('debug:new-log', entry);
    await emit('debug:new-log', { id: 3, message: 'Latest entry' });
    expect(screen.getByText('Latest entry')).toBeVisible();
    await act(async () => finish([{ id: 1, message: 'History' }, entry]));
    await emit('debug:new-log', entry);
    expect(screen.getByText('History')).toBeVisible();
    expect(screen.getByText('Overlapping entry')).toBeVisible();
    expect(screen.getByText('Latest entry')).toBeVisible();
    await emit('debug:state-changed', false);
    expect(logging).not.toBeChecked();
    expect(debug.GetLogs).toHaveBeenCalledOnce();
  });

  it('ignores history fetched before the logs were cleared', async () => {
    debug.IsEnabled.mockResolvedValue(true);
    let finish!: (entries: object[]) => void;
    debug.GetLogs.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<DebugPage />);
    const clear = screen.getByRole('button', { name: 'Clear' });
    await waitFor(() => expect(clear).toBeEnabled());
    await act(async () => {
      fireEvent.click(clear);
      await Promise.resolve();
      finish([{ id: 1, message: 'Cleared entry' }]);
    });
    expect(clear).toBeDisabled();
    expect(debug.ClearLogs).toHaveBeenCalledOnce();
    expect(screen.queryByText('Cleared entry')).toBeNull();
  });
});
