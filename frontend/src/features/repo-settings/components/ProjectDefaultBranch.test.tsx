import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createContext, useContext, useRef } from 'react';
import {
  ProjectDefaultBranchAvailability, ProjectDefaultBranchMode, ProjectDefaultBranchResult,
  ProjectDefaultBranchIdentity, ProjectDefaultBranchSource, ProjectDefaultFallbackStatus,
} from '../../../../bindings/iofabrik/services/models';
import { useProjectDefaultBranch } from '../../../domain/repo/hooks/useProjectDefaultBranch';
import ProjectDefaultBranchCard from './ProjectDefaultBranchCard';
import ProjectDefaultBranchModal from '../../../widgets/layout/ProjectDefaultBranchModal';

const bindings = vi.hoisted(() => ({
  GetProjectDefaultBranch: vi.fn(), RefreshProjectDefaultBranch: vi.fn(),
  SetProjectDefaultBranch: vi.fn(), ClearProjectDefaultFallback: vi.fn(),
}));
vi.mock('../../../../bindings/iofabrik/services/repositorysettingsservice', () => bindings);
let api: ReturnType<typeof useProjectDefaultBranch>;
const testContext = createContext<ReturnType<typeof useProjectDefaultBranch> | null>(null);
vi.mock('../../../context', () => ({ useRepo: () => useContext(testContext)! }));

function result(branch = 'release/2026', manual = true): ProjectDefaultBranchResult {
  return new ProjectDefaultBranchResult({
    effectiveBranch: branch,
    identity: branch ? ProjectDefaultBranchIdentity.ProjectDefaultKnown : ProjectDefaultBranchIdentity.ProjectDefaultUnknown,
    source: !branch ? ProjectDefaultBranchSource.ProjectDefaultSourceNone : manual ? ProjectDefaultBranchSource.ProjectDefaultSourceFallback : ProjectDefaultBranchSource.ProjectDefaultSourceGitHub,
    fallbackBranch: manual ? branch : '',
    fallbackStatus: manual && branch ? ProjectDefaultFallbackStatus.ProjectDefaultFallbackAvailable : ProjectDefaultFallbackStatus.ProjectDefaultFallbackNone,
    hasLocalRef: !!branch,
    availability: branch ? ProjectDefaultBranchAvailability.ProjectDefaultReady : ProjectDefaultBranchAvailability.ProjectDefaultNeedsSelection,
    mode: manual ? ProjectDefaultBranchMode.ProjectDefaultManual : ProjectDefaultBranchMode.ProjectDefaultAutomatic,
    originIdentity: 'github:factory/project', originRepository: 'factory/project', lookupStatus: 'cached',
    choices: ['Release/2026', 'main', 'release/2026', 'trunk'],
  });
}

function Harness({ path = '/project-a' }: { path?: string }) {
  const session = useRef<{ path: string | null }>({ path });
  if (session.current.path !== path) session.current = { path };
  api = useProjectDefaultBranch(path, session);
  return <testContext.Provider value={api}><ProjectDefaultBranchCard /><ProjectDefaultBranchModal /></testContext.Provider>;
}

async function load(discover = false) {
  await act(async () => { await api.refreshProjectDefaultBranch(discover); });
}

async function choose(branch = 'trunk') {
  fireEvent.click(screen.getByRole('button', { name: 'Choose fallback' }));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'release/2026' }));
  fireEvent.click(screen.getByRole('button', { name: branch }));
}

beforeEach(() => {
  vi.clearAllMocks();
  bindings.GetProjectDefaultBranch.mockResolvedValue(result());
  bindings.RefreshProjectDefaultBranch.mockResolvedValue(result());
  bindings.SetProjectDefaultBranch.mockResolvedValue({ success: true });
  bindings.ClearProjectDefaultFallback.mockResolvedValue({ success: true });
});

describe('Project default branch Settings and chooser', () => {
  it('shows authoritative identity without an override and discovers only on refresh', async () => {
    bindings.GetProjectDefaultBranch.mockResolvedValue(result('release/2026', false));
    render(<Harness />);
    await load();
    expect(screen.getByText('release/2026', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('Source: GitHub')).toBeInTheDocument();
    expect(bindings.RefreshProjectDefaultBranch).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Choose fallback' })).not.toBeInTheDocument();
    bindings.RefreshProjectDefaultBranch.mockResolvedValue(result('trunk', true));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh default branch' }));
    await screen.findByText('trunk', { selector: 'strong' });
    expect(screen.getByText('Source: Local fallback')).toBeInTheDocument();
    expect(bindings.RefreshProjectDefaultBranch).toHaveBeenCalledWith('/project-a');
  });

  it('uses one explicit confirmation and retains exact-case branch names', async () => {
    render(<Harness />);
    await load();
    await choose('Release/2026');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByText(/GitHub.*automatically takes precedence/)).toBeInTheDocument();
    expect(bindings.SetProjectDefaultBranch).not.toHaveBeenCalled();
    bindings.GetProjectDefaultBranch.mockResolvedValue(result('Release/2026', true));
    fireEvent.click(screen.getByRole('button', { name: 'Use as fallback' }));
    await screen.findByText('Release/2026', { selector: 'strong' });
    expect(bindings.SetProjectDefaultBranch).toHaveBeenCalledExactlyOnceWith('/project-a', 'Release/2026', 'github:factory/project');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('cancels without changing the preference or resuming an action', async () => {
    render(<Harness />);
    await load();
    bindings.GetProjectDefaultBranch.mockResolvedValue(result(''));
    let requested!: Promise<string | null>;
    await act(async () => { requested = api.ensureProjectDefaultBranch(); });
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await requested).toBeNull();
    expect(bindings.SetProjectDefaultBranch).not.toHaveBeenCalled();
  });

  it('keeps the previous setting and confirmation visible after write failure', async () => {
    render(<Harness />);
    await load();
    await choose();
    bindings.SetProjectDefaultBranch.mockResolvedValue({ success: false, error: 'Personal settings could not be saved. Try again.' });
    fireEvent.click(screen.getByRole('button', { name: 'Use as fallback' }));
    await screen.findAllByRole('alert');
    expect(screen.getByText('release/2026', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('clears without a replacement and preserves the fallback on write failure', async () => {
    render(<Harness />);
    bindings.GetProjectDefaultBranch.mockResolvedValue(result('trunk'));
    await load();
    bindings.ClearProjectDefaultFallback.mockResolvedValue({ success: false, error: 'The fallback could not be cleared. Try again.' });
    fireEvent.click(screen.getByRole('button', { name: 'Clear fallback' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Source: Local fallback')).toBeInTheDocument();
    bindings.ClearProjectDefaultFallback.mockResolvedValue({ success: true });
    bindings.GetProjectDefaultBranch.mockResolvedValue(result(''));
    fireEvent.click(screen.getByRole('button', { name: 'Clear fallback' }));
    await screen.findByText('Unknown', { selector: 'strong' });
    expect(bindings.ClearProjectDefaultFallback).toHaveBeenCalledWith('/project-a', 'github:factory/project');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/Update and branch rename/)).toBeInTheDocument();
  });

  it('shows an unfetched GitHub identity and an inactive unavailable fallback', async () => {
    const state = result('remote-default', false);
    state.hasLocalRef = false;
    state.fallbackBranch = 'removed';
    state.fallbackStatus = ProjectDefaultFallbackStatus.ProjectDefaultFallbackUnavailable;
    bindings.GetProjectDefaultBranch.mockResolvedValue(state);
    render(<Harness />);
    await load();
    expect(screen.getByText('remote-default', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText(/commits are not available locally/)).toBeInTheDocument();
    expect(screen.getByText('Fallback: removed (unavailable)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose fallback' })).not.toBeInTheDocument();
  });

  it('resolves the waiting action once after successful confirmed selection', async () => {
    render(<Harness />);
    bindings.GetProjectDefaultBranch.mockResolvedValue(result(''));
    let requested!: Promise<string | null>;
    const resumed = vi.fn();
    await act(async () => { requested = api.ensureProjectDefaultBranch(); void requested.then(resumed); });
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Choose a branch' }));
    fireEvent.click(screen.getByRole('button', { name: 'trunk' }));
    bindings.GetProjectDefaultBranch.mockResolvedValue(result('trunk', true));
    fireEvent.click(screen.getByRole('button', { name: 'Use as fallback' }));
    await waitFor(() => expect(resumed).toHaveBeenCalledExactlyOnceWith('trunk'));
    expect(await requested).toBe('trunk');
  });

  it('cancels an old project’s chooser and ignores an old project’s lookup response', async () => {
    const view = render(<Harness />);
    await load();
    let requested!: Promise<string | null>;
    await act(async () => { requested = api.chooseProjectDefaultBranch(); });
    await screen.findByRole('dialog');
    view.rerender(<Harness path="/project-b" />);
    expect(await requested).toBeNull();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(bindings.SetProjectDefaultBranch).not.toHaveBeenCalled();
    let finish!: (value: ProjectDefaultBranchResult) => void;
    bindings.RefreshProjectDefaultBranch.mockReturnValue(new Promise(done => { finish = done; }));
    let oldLookup!: Promise<ProjectDefaultBranchResult | null>;
    act(() => { oldLookup = api.refreshProjectDefaultBranch(true); });
    view.rerender(<Harness path="/project-c" />);
    await act(async () => { finish(result('trunk')); await oldLookup; });
    expect(screen.queryByText('trunk', { selector: 'strong' })).not.toBeInTheDocument();
  });

  it('selects a default for a new project without replacing the open project’s displayed default', async () => {
    render(<Harness />);
    await load();
    bindings.GetProjectDefaultBranch.mockImplementation(async (path: string) => result(path === '/new-project' ? '' : 'release/2026'));
    let requested!: Promise<string | null>;
    await act(async () => { requested = api.ensureProjectDefaultBranch('/new-project'); });
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Choose a branch' }));
    fireEvent.click(screen.getByRole('button', { name: 'trunk' }));
    expect(bindings.SetProjectDefaultBranch).not.toHaveBeenCalled();
    bindings.GetProjectDefaultBranch.mockImplementation(async (path: string) => result(path === '/new-project' ? 'trunk' : 'release/2026'));
    fireEvent.click(screen.getByRole('button', { name: 'Use as fallback' }));
    await waitFor(() => expect(bindings.SetProjectDefaultBranch).toHaveBeenCalledWith('/new-project', 'trunk', 'github:factory/project'));
    expect(await requested).toBe('trunk');
    expect(api.projectDefaultBranch?.effectiveBranch).toBe('release/2026');
  });
  it('ignores a save response after switching projects', async () => {
    const view = render(<Harness />);
    await load();
    await choose();
    let finish!: (value: { success: boolean }) => void;
    bindings.SetProjectDefaultBranch.mockReturnValue(new Promise(done => { finish = done; }));
    fireEvent.click(screen.getByRole('button', { name: 'Use as fallback' }));
    await waitFor(() => expect(bindings.SetProjectDefaultBranch).toHaveBeenCalledWith('/project-a', 'trunk', 'github:factory/project'));
    view.rerender(<Harness path="/project-b" />);
    bindings.GetProjectDefaultBranch.mockResolvedValue(result('other-default', false));
    await load();
    await act(async () => { finish({ success: true }); });
    expect(screen.getByText('other-default', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not offer a fallback if discovery wins the race with opening Settings', async () => {
    render(<Harness />);
    await load();
    bindings.GetProjectDefaultBranch.mockResolvedValue(result('GitHubDefault', false));
    fireEvent.click(screen.getByRole('button', { name: 'Choose fallback' }));
    await screen.findByText('GitHubDefault', { selector: 'strong' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(bindings.SetProjectDefaultBranch).not.toHaveBeenCalled();
  });

});
