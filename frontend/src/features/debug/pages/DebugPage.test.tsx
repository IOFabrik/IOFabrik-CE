import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LogEntry } from '../../../../bindings/iofabrik/services/models';

const debug = vi.hoisted(() => ({
  IsEnabled: vi.fn(), SetEnabled: vi.fn(), GetLogs: vi.fn(), ClearLogs: vi.fn(), ExportLogs: vi.fn(), GetStats: vi.fn(),
}));
const events = vi.hoisted(() => new Map<string, (event: { name: string; data: unknown }) => void>());
vi.mock('../../../../bindings/iofabrik/services/debugservice', () => debug);
vi.mock('../../../context', () => ({ useLayout: () => ({ debugSettingsBusy: false, setDebugSettingsBusy: vi.fn() }) }));
vi.mock('../../../shared/runtime/events', () => ({
  onEvent: (name: string, handler: (event: { name: string; data: unknown }) => void) => {
    events.set(name, handler);
    return () => events.delete(name);
  },
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { toast } from 'sonner';
import DebugPage from './DebugPage';

const entry = (id: number, message = `message ${id}`) => new LogEntry({ id, message, duration: -1 });
const arrive = (name: string, data: unknown) => act(() => events.get(name)!({ name, data }));
const shown = () => screen.queryAllByText(/^message \d+/).map(row => row.textContent);

describe('DebugPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    events.clear();
    debug.IsEnabled.mockResolvedValue(true);
    debug.GetStats.mockResolvedValue({ totalEntries: 1, totalErrors: 0 });
    debug.GetLogs.mockResolvedValue([]);
    debug.ClearLogs.mockResolvedValue(undefined);
  });

  it('shows new rows and the on or off state as the app reports them', async () => {
    await act(async () => { render(<DebugPage />); });
    arrive('debug:new-log', entry(1));
    expect(shown()).toEqual(['message 1']);
    arrive('debug:state-changed', false);
    expect(debug.SetEnabled).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('switch'));
    expect(debug.SetEnabled).toHaveBeenCalledWith(true);
  });

  it('joins stored rows with rows that arrive while they load', async () => {
    let finish!: (rows: LogEntry[]) => void;
    debug.GetLogs.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await act(async () => { render(<DebugPage />); });
    arrive('debug:new-log', entry(4));
    arrive('debug:new-log', entry(3));
    await act(async () => finish([entry(1), entry(2), entry(3)]));
    expect(shown()).toEqual(['message 1', 'message 2', 'message 3', 'message 4']);
  });

  it('does not bring back cleared rows with a late reply', async () => {
    let finish!: (rows: LogEntry[]) => void;
    debug.GetLogs.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue([entry(9)]);
    await act(async () => { render(<DebugPage />); });
    arrive('debug:new-log', entry(5));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /clear/i })); });
    await act(async () => finish([entry(1), entry(5)]));
    expect(shown()).toEqual(['message 9']);
  });

  it('keeps the rows when clearing fails, and says when only the reload failed', async () => {
    debug.GetLogs.mockResolvedValue([entry(1)]);
    await act(async () => { render(<DebugPage />); });
    debug.ClearLogs.mockRejectedValueOnce(new Error('bridge'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /clear/i })); });
    expect(shown()).toEqual(['message 1']);
    expect(toast.error).toHaveBeenLastCalledWith('Failed to clear logs');

    debug.GetLogs.mockRejectedValueOnce(new Error('bridge'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /clear/i })); });
    expect(shown()).toEqual([]);
    expect(toast.error).toHaveBeenLastCalledWith('Could not load debug logs. Try again.');
  });
});
