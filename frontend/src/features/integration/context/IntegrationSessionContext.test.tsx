import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ConflictQueueEntry,
  IntegrationSessionSnapshot,
  OperationResult,
  SessionConflictSnapshot,
} from '../../../../bindings/iofabrik/services/models';
import { IntegrationSessionProvider, useIntegrationSession } from './IntegrationSessionContext';
import type { InitialProjectData } from '../../../domain/repo/context/RepoContext.types';

const { repoStore, repoRefresh, bindings, eventBus } = vi.hoisted(() => ({
  repoStore: { current: { repoPath: '/repo' } as { repoPath: string; initialProjectData?: InitialProjectData } },
  repoRefresh: vi.fn(),
  bindings: {
    ListSessions: vi.fn(),
    GetSessionConflicts: vi.fn(),
    GetSessionConflictResolutionData: vi.fn(),
    ShareSession: vi.fn(),
    FinishSession: vi.fn(),
    CancelSession: vi.fn(),
    ResolveSessionConflictWithContent: vi.fn(),
    ResolveSessionConflictWithDecisions: vi.fn(),
    ResolveSessionConflictWithSide: vi.fn(),
  },
  eventBus: { handlers: new Map<string, (event: { data: unknown }) => void>() },
}));

vi.mock('../../../context', () => ({
  useRepo: () => ({ ...repoStore.current, refreshAll: repoRefresh }),
}));

vi.mock('../../../../bindings/iofabrik/services/integrationsessionservice', () => bindings);

vi.mock('../../../shared/runtime/events', () => ({
  onEvent: (name: string, handler: (event: { data: unknown }) => void) => {
    eventBus.handlers.set(name, handler);
    return () => eventBus.handlers.delete(name);
  },
}));

function session(state: string, sessionId = 'abc'): IntegrationSessionSnapshot {
  return new IntegrationSessionSnapshot({ sessionId, state, updateKind: 'default-sync', targetBranch: 'main', active: true });
}

function conflicts(
  scannedAt: number,
  paths: string[],
  sessionId = 'abc',
): SessionConflictSnapshot {
  return new SessionConflictSnapshot({
    sessionId,
    scannedAt,
    entries: paths.map((path) => new ConflictQueueEntry({ path })),
  });
}

function Probe(): JSX.Element {
  const { session: current, entries, isSaveBlocked } = useIntegrationSession();
  return (
    <div>
      <span data-testid="state">{current?.state ?? ''}</span>
      <span data-testid="paths">{entries.map((entry) => entry.path).join(',')}</span>
      <span data-testid="save-blocked">{String(isSaveBlocked)}</span>
    </div>
  );
}

async function renderProvider(): Promise<void> {
  await act(async () => {
    render(
      <IntegrationSessionProvider>
        <Probe />
      </IntegrationSessionProvider>,
    );
  });
}

describe('IntegrationSessionProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventBus.handlers.clear();
    repoStore.current = { repoPath: '/repo' };
    bindings.ListSessions.mockResolvedValue([session('needs-decisions')]);
    bindings.GetSessionConflicts.mockResolvedValue(conflicts(10, ['a.txt']));
    bindings.GetSessionConflictResolutionData.mockResolvedValue({
      success: true,
      path: 'a.txt',
      eligible: true,
      base: { present: true },
      current: { present: true },
      incoming: { present: true },
      regions: [],
      hasFinalNewline: true,
    });
    bindings.ShareSession.mockResolvedValue(new OperationResult({ success: true }));
    bindings.FinishSession.mockResolvedValue(new OperationResult({ success: true }));
    bindings.CancelSession.mockResolvedValue(new OperationResult({ success: true }));
    bindings.ResolveSessionConflictWithContent.mockResolvedValue(new OperationResult({ success: true }));
    bindings.ResolveSessionConflictWithDecisions.mockResolvedValue(new OperationResult({ success: true }));
    bindings.ResolveSessionConflictWithSide.mockResolvedValue(new OperationResult({ success: true }));
  });
  it('adopts the live review and the files it is asking about', async () => {
    await renderProvider();

    expect(bindings.ListSessions).toHaveBeenCalledWith('/repo');
    expect(screen.getByTestId('state')).toHaveTextContent('needs-decisions');
    expect(screen.getByTestId('paths')).toHaveTextContent('a.txt');
  });

  it('uses the opening snapshot immediately while rechecking recovery after subscribing', async () => {
    bindings.ListSessions.mockReturnValue(new Promise(() => {}));
    repoStore.current = {
      repoPath: '/repo',
      initialProjectData: {
        path: '/repo', files: [], session: session('needs-decisions'), conflicts: conflicts(10, ['ready.ACD']),
      },
    };
    await renderProvider();
    expect(screen.getByTestId('state')).toHaveTextContent('needs-decisions');
    expect(screen.getByTestId('paths')).toHaveTextContent('ready.ACD');
    expect(screen.getByTestId('save-blocked')).toHaveTextContent('true');
    expect(bindings.ListSessions).toHaveBeenCalledExactlyOnceWith('/repo');
    expect(bindings.GetSessionConflicts).not.toHaveBeenCalled();
  });

  it('keeps newer recovery state when an unrelated repository context render reuses the opening snapshot', async () => {
    bindings.ListSessions.mockReturnValue(new Promise(() => {}));
    repoStore.current = {
      repoPath: '/repo',
      initialProjectData: {
        path: '/repo', files: [], session: session('needs-decisions'), conflicts: conflicts(10, ['ready.ACD']),
      },
    };
    const view = render(<IntegrationSessionProvider><Probe /></IntegrationSessionProvider>);
    await act(async () => {
      eventBus.handlers.get('integrationSession:changed')?.({ data: session('ready') });
    });
    expect(screen.getByTestId('state')).toHaveTextContent('ready');

    repoStore.current = { ...repoStore.current };
    view.rerender(<IntegrationSessionProvider><Probe /></IntegrationSessionProvider>);
    expect(screen.getByTestId('state')).toHaveTextContent('ready');
    expect(screen.getByTestId('paths')).toHaveTextContent('');
    expect(bindings.ListSessions).toHaveBeenCalledTimes(1);
  });

  it('discovers recovery migrated after the opening snapshot but before subscription', async () => {
    repoStore.current = {
      repoPath: '/repo',
      initialProjectData: { path: '/repo', files: [], session: null, conflicts: null },
    };
    bindings.ListSessions.mockImplementation(async () => {
      expect(eventBus.handlers.has('integrationSession:changed')).toBe(true);
      return [session('needs-decisions')];
    });
    await renderProvider();
    expect(screen.getByTestId('state')).toHaveTextContent('needs-decisions');
    expect(screen.getByTestId('paths')).toHaveTextContent('a.txt');
    expect(screen.getByTestId('save-blocked')).toHaveTextContent('true');
  });

  it('keeps a newer session event when the post-subscription read finishes late', async () => {
    repoStore.current = {
      repoPath: '/repo',
      initialProjectData: {
        path: '/repo', files: [], session: session('needs-decisions'), conflicts: conflicts(10, ['ready.ACD']),
      },
    };
    let finishReading!: (value: IntegrationSessionSnapshot[]) => void;
    bindings.ListSessions.mockReturnValue(new Promise(resolve => { finishReading = resolve; }));
    await renderProvider();
    await act(async () => {
      eventBus.handlers.get('integrationSession:changed')?.({ data: session('ready') });
      finishReading([session('needs-decisions')]);
    });
    expect(screen.getByTestId('state')).toHaveTextContent('ready');
    expect(screen.getByTestId('paths')).toHaveTextContent('');
  });

  it('ignores retired feature Update records without blocking Save', async () => {
    bindings.ListSessions.mockResolvedValue([
      new IntegrationSessionSnapshot({ sessionId: 'old-update', updateKind: 'feature-update', state: 'needs-decisions', active: true }),
    ]);
    await renderProvider();
    expect(screen.getByTestId('state')).toHaveTextContent('');
    expect(screen.getByTestId('save-blocked')).toHaveTextContent('false');
    expect(bindings.GetSessionConflicts).not.toHaveBeenCalled();
  });

  it('adopts a recovery published after asynchronous startup migration', async () => {
    bindings.ListSessions.mockResolvedValue([]);
    await renderProvider();
    const recovered = new IntegrationSessionSnapshot({
      sessionId: 'recovery', updateKind: 'merge-recovery', state: 'needs-decisions', active: true,
      sourceBranch: 'feature', targetBranch: 'main',
    });
    bindings.ListSessions.mockResolvedValue([recovered]);
    bindings.GetSessionConflicts.mockResolvedValue(conflicts(11, ['second.txt'], 'recovery'));
    await act(async () => { eventBus.handlers.get('integrationSession:changed')?.({ data: recovered }); });
    expect(screen.getByTestId('state')).toHaveTextContent('needs-decisions');
    expect(screen.getByTestId('paths')).toHaveTextContent('second.txt');
    expect(screen.getByTestId('save-blocked')).toHaveTextContent('true');
  });

  it('finishes a staged recovery locally and refreshes the project', async () => {
    bindings.ListSessions.mockResolvedValue([new IntegrationSessionSnapshot({
      sessionId: 'recovery', updateKind: 'merge-recovery', state: 'ready', active: true,
    })]);
    function FinishAction(): JSX.Element {
      const { finishRecovery } = useIntegrationSession();
      return <button onClick={() => void finishRecovery()}>Finish merge</button>;
    }
    await act(async () => { render(<IntegrationSessionProvider><Probe /><FinishAction /></IntegrationSessionProvider>); });
    expect(screen.getByTestId('save-blocked')).toHaveTextContent('true');
    bindings.FinishSession.mockImplementation(async () => {
      bindings.ListSessions.mockResolvedValue([]);
      return new OperationResult({ success: true });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Finish merge' })); });
    expect(bindings.FinishSession).toHaveBeenCalledExactlyOnceWith('recovery');
    expect(bindings.ShareSession).not.toHaveBeenCalled();
    expect(repoRefresh).toHaveBeenCalledOnce();
    expect(screen.getByTestId('state')).toBeEmptyDOMElement();
    expect(screen.getByTestId('save-blocked')).toHaveTextContent('false');
  });

  it('ignores a review that is already over', async () => {
    bindings.ListSessions.mockResolvedValue([session('shared'), session('cancelled', 'def')]);
    await renderProvider();

    expect(screen.getByTestId('state')).toHaveTextContent('');
    expect(bindings.GetSessionConflicts).not.toHaveBeenCalled();
  });

  it('hides an updated session whose completed revision is no longer current', async () => {
    bindings.ListSessions.mockResolvedValue([
      new IntegrationSessionSnapshot({
        sessionId: 'abc',
        state: 'updated',
        active: false,
      }),
    ]);

    await renderProvider();

    expect(screen.getByTestId('state')).toHaveTextContent('');
  });

  it('keeps Save Changes blocked while a failed interrupted Sync needs recovery', async () => {
    bindings.ListSessions.mockResolvedValue([session('failed')]);

    await renderProvider();

    expect(screen.getByTestId('state')).toHaveTextContent('failed');
    expect(screen.getByTestId('save-blocked')).toHaveTextContent('true');
  });

  it('routes session state to the newly opened project', async () => {
    bindings.ListSessions.mockImplementation(async (repoPath: string) => (
      repoPath === '/other'
        ? [session('updated', 'def')]
        : [session('needs-decisions', 'abc')]
    ));

    let rendered: ReturnType<typeof render>;
    await act(async () => {
      rendered = render(
        <IntegrationSessionProvider>
          <Probe />
        </IntegrationSessionProvider>,
      );
    });
    expect(screen.getByTestId('state')).toHaveTextContent('needs-decisions');

    repoStore.current = { repoPath: '/other' };
    await act(async () => {
      rendered.rerender(
        <IntegrationSessionProvider>
          <Probe />
        </IntegrationSessionProvider>,
      );
    });

    expect(bindings.ListSessions).toHaveBeenLastCalledWith('/other');
    expect(screen.getByTestId('state')).toHaveTextContent('updated');

    await act(async () => {
      eventBus.handlers.get('integrationSession:conflicts')?.({ data: conflicts(30, ['old.txt'], 'abc') });
    });
    expect(screen.getByTestId('paths')).toHaveTextContent('');
  });

  it('drops an old project response that finishes after project switching', async () => {
    let resolveOldProject: ((sessions: IntegrationSessionSnapshot[]) => void) | undefined;
    bindings.ListSessions.mockImplementation((repoPath: string) => {
      if (repoPath === '/repo') {
        return new Promise<IntegrationSessionSnapshot[]>((resolve) => {
          resolveOldProject = resolve;
        });
      }
      return Promise.resolve([session('updated', 'def')]);
    });

    let rendered: ReturnType<typeof render>;
    await act(async () => {
      rendered = render(
        <IntegrationSessionProvider>
          <Probe />
        </IntegrationSessionProvider>,
      );
    });

    repoStore.current = { repoPath: '/other' };
    await act(async () => {
      rendered.rerender(
        <IntegrationSessionProvider>
          <Probe />
        </IntegrationSessionProvider>,
      );
    });
    expect(screen.getByTestId('state')).toHaveTextContent('updated');

    await act(async () => {
      resolveOldProject?.([session('needs-decisions', 'abc')]);
    });

    expect(screen.getByTestId('state')).toHaveTextContent('updated');
    expect(screen.getByTestId('paths')).toHaveTextContent('');
  });

  it('does not let an old project action clear or act on the new project session', async () => {
    let resolveOldShare: ((result: OperationResult) => void) | undefined;
    bindings.ListSessions.mockImplementation(async (repoPath: string) => (
      repoPath === '/other'
        ? [session('updated', 'def')]
        : [session('updated', 'abc')]
    ));
    bindings.ShareSession.mockImplementation((sessionId: string) => {
      if (sessionId === 'abc') {
        return new Promise<OperationResult>((resolve) => {
          resolveOldShare = resolve;
        });
      }
      return Promise.resolve(new OperationResult({ success: true }));
    });

    function ShareAction(): JSX.Element {
      const { continueSync } = useIntegrationSession();
      return <button type="button" onClick={() => void continueSync()}>share current</button>;
    }

    let rendered: ReturnType<typeof render>;
    await act(async () => {
      rendered = render(
        <IntegrationSessionProvider>
          <Probe />
          <ShareAction />
        </IntegrationSessionProvider>,
      );
    });
    fireEvent.click(screen.getByText('share current'));

    repoStore.current = { repoPath: '/other' };
    await act(async () => {
      rendered.rerender(
        <IntegrationSessionProvider>
          <Probe />
          <ShareAction />
        </IntegrationSessionProvider>,
      );
    });
    expect(screen.getByTestId('state')).toHaveTextContent('updated');

    await act(async () => {
      resolveOldShare?.(new OperationResult({ success: true }));
    });
    expect(screen.getByTestId('state')).toHaveTextContent('updated');

    fireEvent.click(screen.getByText('share current'));
    await act(async () => {});
    expect(bindings.ShareSession).toHaveBeenNthCalledWith(1, 'abc');
    expect(bindings.ShareSession).toHaveBeenNthCalledWith(2, 'def');
  });

  it('applies newer scans and drops stale ones and those for another review', async () => {
    await renderProvider();

    await act(async () => {
      eventBus.handlers.get('integrationSession:conflicts')?.({ data: conflicts(20, ['b.txt']) });
    });
    expect(screen.getByTestId('paths')).toHaveTextContent('b.txt');

    await act(async () => {
      eventBus.handlers.get('integrationSession:conflicts')?.({ data: conflicts(15, ['old.txt']) });
    });
    expect(screen.getByTestId('paths')).toHaveTextContent('b.txt');

    await act(async () => {
      eventBus.handlers.get('integrationSession:conflicts')?.({ data: conflicts(30, ['other.txt'], 'zzz') });
    });
    expect(screen.getByTestId('paths')).toHaveTextContent('b.txt');
  });

  it('re-reads when a state change arrives for a review it does not know', async () => {
    await renderProvider();
    bindings.ListSessions.mockResolvedValue([session('updated', 'def')]);

    await act(async () => {
      eventBus.handlers.get('integrationSession:changed')?.({ data: session('updated', 'def') });
    });

    expect(screen.getByTestId('state')).toHaveTextContent('updated');
    expect(screen.getByTestId('paths')).toHaveTextContent('');
  });

  it('continues and cancels the Sync it is showing', async () => {
    function Actions(): JSX.Element {
      const { continueSync, cancelSync } = useIntegrationSession();
      return (
        <div>
          <button type="button" onClick={() => void continueSync()}>share</button>
          <button type="button" onClick={() => void cancelSync()}>cancel</button>
        </div>
      );
    }

    await act(async () => {
      render(
        <IntegrationSessionProvider>
          <Actions />
        </IntegrationSessionProvider>,
      );
    });

    await act(async () => {
      screen.getByText('share').click();
    });
    expect(bindings.ShareSession).toHaveBeenCalledWith('abc');
    expect(repoRefresh).toHaveBeenCalledTimes(1);

    await act(async () => {
      screen.getByText('cancel').click();
    });
    expect(bindings.CancelSession).toHaveBeenCalledWith('abc');
  });

  it('loads and resolves conflict files through the active session', async () => {
    function Actions(): JSX.Element {
      const {
        loadConflictResolutionData,
        resolveConflictWithDecisions,
        resolveConflictWithContent,
        resolveConflictWithSide,
      } = useIntegrationSession();
      return (
        <div>
          <button type="button" onClick={() => void loadConflictResolutionData('a.txt')}>load</button>
          <button
            type="button"
            onClick={() => void resolveConflictWithDecisions('a.txt', 'token', {
              region: { mode: 'block', side: 'current' },
            })}
          >
            decide
          </button>
          <button
            type="button"
            onClick={() => void resolveConflictWithContent('a.txt', 'token', 'resolved')}
          >
            compose
          </button>
          <button type="button" onClick={() => void resolveConflictWithSide('a.txt', 'mine')}>side</button>
        </div>
      );
    }

    await act(async () => {
      render(
        <IntegrationSessionProvider>
          <Actions />
        </IntegrationSessionProvider>,
      );
    });

    await act(async () => {
      screen.getByText('load').click();
      screen.getByText('decide').click();
      screen.getByText('compose').click();
      screen.getByText('side').click();
    });

    expect(bindings.GetSessionConflictResolutionData).toHaveBeenCalledWith('abc', 'a.txt');
    expect(bindings.ResolveSessionConflictWithDecisions).toHaveBeenCalledWith(
      'abc',
      'a.txt',
      'token',
      [{ regionId: 'region', mode: 'block', side: 'current' }],
    );
    expect(bindings.ResolveSessionConflictWithContent).toHaveBeenCalledWith(
      'abc',
      'a.txt',
      'token',
      'resolved',
    );
    expect(bindings.ResolveSessionConflictWithSide).toHaveBeenCalledWith('abc', 'a.txt', 'mine');
  });
});
