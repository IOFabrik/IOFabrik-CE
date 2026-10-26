import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProgressModal from './progress-modal';

describe('sync progress modal', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('keeps keyboard focus on visible controls while logs are collapsed', () => {
    const { rerender } = render(<ProgressModal open operationId="sync" logs="Output" onClose={vi.fn()} />);
    act(() => vi.advanceTimersByTime(20));
    const toggle = screen.getByRole('button', { name: 'View logs' });
    expect(toggle).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(toggle).toHaveFocus();

    fireEvent.click(toggle);
    const logs = screen.getByRole('region', { name: 'Sync logs' });
    toggle.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(logs).toHaveFocus();
    toggle.focus();
    fireEvent.click(toggle);
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(toggle).toHaveFocus();

    rerender(<ProgressModal open operationId="sync" logs="Output" result={{ success: false }} onClose={vi.fn()} />);
    screen.getByRole('button', { name: 'Close' }).focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(toggle).toHaveFocus();
  });

  it('rotates the agreed messages every four seconds and stops on completion', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ProgressModal open operationId="sync" logs="" onClose={onClose} />);

    expect(screen.getByRole('dialog', { name: 'Syncing…' })).toBeInTheDocument();
    expect(screen.getByText('Getting your project in sync…')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(3999));
    expect(screen.getByText('Getting your project in sync…')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText('Bringing the latest work together…')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.getByText('A little teamwork behind the scenes…')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.getByText('Still syncing. View logs for the details.')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.getByText('Getting your project in sync…')).toBeInTheDocument();

    rerender(<ProgressModal open operationId="sync" logs="" result={{ success: false }} onClose={onClose} />);
    act(() => vi.advanceTimersByTime(12000));
    expect(screen.queryByText('Getting your project in sync…')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Sync couldn’t finish' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps diagnostics collapsed, preserves them while toggled, and blocks dismissal while running', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ProgressModal open operationId="sync" logs="Updating files: 1%" onClose={onClose} />);
    expect(screen.queryByRole('region', { name: 'Sync logs' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View logs' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();

    const dialog = screen.getByRole('dialog');
    const overlay = dialog.parentElement?.previousElementSibling as HTMLElement;
    fireEvent.click(overlay);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'View logs' }));
    expect(screen.getByRole('region', { name: 'Sync logs' })).toHaveTextContent('Updating files: 1%');
    rerender(<ProgressModal open operationId="sync" logs={'Updating files: 1%\nUpdating files: 2%'} onClose={onClose} />);
    expect(screen.getByRole('region', { name: 'Sync logs' })).toHaveTextContent('Updating files: 2%');
    fireEvent.click(screen.getByRole('button', { name: 'Hide logs' }));
    expect(screen.queryByRole('region', { name: 'Sync logs' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View logs' }));
    expect(screen.getByRole('region', { name: 'Sync logs' })).toHaveTextContent('Updating files: 1% Updating files: 2%');
  });

  it('follows live output at the bottom and lets the user read older output without jumping', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ProgressModal open operationId="sync" logs="First line" onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'View logs' }));
    const panel = screen.getByRole('region', { name: 'Sync logs' });
    // jsdom cannot lay out text; supply scroll extents to exercise the reader interaction.
    let contentHeight = 1000;
    Object.defineProperties(panel, {
      scrollHeight: { get: () => contentHeight },
      clientHeight: { value: 100 },
    });
    rerender(<ProgressModal open operationId="sync" logs={'First line\nSecond line'} onClose={onClose} />);
    expect(panel.scrollTop).toBe(1000);

    panel.scrollTop = 300;
    fireEvent.scroll(panel);
    contentHeight = 1100;
    rerender(<ProgressModal open operationId="sync" logs={'First line\nSecond line\nThird line'} onClose={onClose} />);
    expect(panel.scrollTop).toBe(300);
    fireEvent.click(screen.getByRole('button', { name: 'Hide logs' }));
    fireEvent.click(screen.getByRole('button', { name: 'View logs' }));
    expect(panel.scrollTop).toBe(300);

    panel.scrollTop = 1000;
    fireEvent.scroll(panel);
    contentHeight = 1200;
    rerender(<ProgressModal open operationId="sync" logs={'First line\nSecond line\nThird line\nFourth line'} onClose={onClose} />);
    expect(panel.scrollTop).toBe(1200);
  });

  it('auto-closes successful syncs after 800ms only when their logs are not being read', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ProgressModal open operationId="sync" logs="Done" onClose={onClose} />);
    rerender(<ProgressModal open operationId="sync" logs="Done" result={{ success: true }} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Sync complete' })).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(799));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('retains successful logs until Close even when the user subsequently hides them', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ProgressModal open operationId="sync" logs="Done" onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'View logs' }));
    rerender(<ProgressModal open operationId="sync" logs="Done" result={{ success: true }} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hide logs' }));
    act(() => vi.advanceTimersByTime(10000));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('retains a failure with collapsed diagnostics until the user closes it', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ProgressModal open operationId="sync" logs="fatal: connection refused" onClose={onClose} />);
    rerender(<ProgressModal open operationId="sync" logs="fatal: connection refused" result={{ success: false }} onClose={onClose} />);
    expect(screen.getByText('View logs for details.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Sync logs' })).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(10000));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'View logs' }));
    expect(screen.getByRole('region', { name: 'Sync logs' })).toHaveTextContent('fatal: connection refused');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('resets a new run and cancels the previous result dismissal', () => {
    const onClose = vi.fn();
    const { rerender, unmount } = render(<ProgressModal key="first" open operationId="first" logs="First sync" onClose={onClose} />);
    rerender(<ProgressModal key="first" open operationId="first" logs="First sync" result={{ success: true }} onClose={onClose} />);
    act(() => vi.advanceTimersByTime(400));
    rerender(<ProgressModal key="second" open operationId="second" logs="Second sync" onClose={onClose} />);
    expect(screen.queryByRole('region', { name: 'Sync logs' })).not.toBeInTheDocument();
    expect(screen.getByText('Getting your project in sync…')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(400));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'View logs' }));
    expect(screen.getByRole('region', { name: 'Sync logs' })).toHaveTextContent('Second sync');
    expect(screen.getByRole('region', { name: 'Sync logs' })).not.toHaveTextContent('First sync');
    unmount();
    act(() => vi.advanceTimersByTime(10000));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('cancels completion timers when closed externally', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ProgressModal open operationId="sync" logs="Done" result={{ success: true }} onClose={onClose} />);
    act(() => vi.advanceTimersByTime(400));
    rerender(<ProgressModal open={false} operationId="sync" logs="Done" result={{ success: true }} onClose={onClose} />);
    act(() => vi.advanceTimersByTime(10000));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
