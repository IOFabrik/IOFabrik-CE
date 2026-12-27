import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Call } from '@wailsio/runtime';
import { StrictMode } from 'react';
import { FileEntry } from '../../../../bindings/iofabrik/services/models';
import type { PreviewNotificationState } from '../../../domain/repo/hooks/usePreviewGeneration';
import type { InitialProjectData } from '../../../domain/repo/context/RepoContext.types';

const mocks = vi.hoisted(() => ({
  listDirectory: vi.fn(),
  openFile: vi.fn(),
  revealInFinder: vi.fn(),
  copyToClipboard: vi.fn(),
  moveToTrash: vi.fn(),
  getRemoteURL: vi.fn(),
  lfsLsFiles: vi.fn(),
  lfsLock: vi.fn(),
  lfsLocks: vi.fn(),
  lfsUnlock: vi.fn(),
  openExplorerTab: vi.fn(),
  syncRepo: vi.fn(),
  generatePreview: vi.fn(),
  operationBusy: false,
  reviewPending: false,
  previewNotification: null as PreviewNotificationState | null,
  ldsdkEnabled: true,
  outOfDateACDs: [] as Array<{ project: string; files: string[] }>,
  rebuildACD: vi.fn(),
  repoPath: '/projects/Line.1',
  isRepo: true,
  initialProjectData: null as InitialProjectData | null,
  projectWatcherReady: false,
  openExternalUrl: vi.fn(),
  toastInfo: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  backendCall: vi.fn(),
  repoStatus: { branch: 'main', hasUpstream: false, changedFiles: [] as Array<{ path: string; status: string }> },
}));

vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  ListDirectoryWithOptions: mocks.listDirectory,
  OpenFile: mocks.openFile,
  RevealInFinder: mocks.revealInFinder,
  CopyToClipboard: mocks.copyToClipboard,
  MoveToTrash: mocks.moveToTrash,
}));

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  GetRemoteURL: mocks.getRemoteURL,
}));

vi.mock('../../../../bindings/iofabrik/services/lfsservice', () => ({
  LFSLsFiles: mocks.lfsLsFiles,
  LFSLock: mocks.lfsLock,
  LFSLocks: mocks.lfsLocks,
  LFSUnlock: mocks.lfsUnlock,
}));

vi.mock('@wailsio/runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('@wailsio/runtime')>(),
  Call: { ByID: mocks.backendCall },
}));

vi.mock('../../integration', () => ({ useIntegrationSession: () => ({ isSaveBlocked: mocks.reviewPending }) }));
vi.mock('../../../context', () => ({
  useRepo: () => ({ projectDefaultBranch: { effectiveBranch: 'trunk' }, repoPath: mocks.repoPath, repoInfo: { isRepo: mocks.isRepo }, repoStatus: mocks.repoStatus, initialProjectData: mocks.initialProjectData, projectWatcherReady: mocks.projectWatcherReady, syncRepo: mocks.syncRepo, isSyncing: false, refreshProjectDefaultBranch: vi.fn(), generatePreview: mocks.generatePreview, operationInProgress: mocks.operationBusy, previewNotification: mocks.previewNotification, ldsdkEnabled: mocks.ldsdkEnabled, outOfDateACDs: mocks.outOfDateACDs, rebuildACD: mocks.rebuildACD }),
  useLayout: () => ({ openExplorerTab: mocks.openExplorerTab }),
}));

vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => () => {} }));
vi.mock('../../../shared/runtime/browser', () => ({ openExternalUrl: mocks.openExternalUrl }));
vi.mock('sonner', () => ({
  toast: { info: mocks.toastInfo, success: mocks.toastSuccess, error: mocks.toastError },
}));
vi.mock('../../../viewers/registry/viewer-registry', () => ({
  getViewerForFile: (name: string) => ({ id: name.endsWith('.txt') ? 'text' : /^[^.]+\.acd$/i.test(name) ? 'acd-preview' : 'unsupported' }),
}));

vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-virtual')>();
  return {
    ...actual,
    // jsdom has no layout. Give the real virtualizer a fixed viewport for interactions.
    useVirtualizer: (options: Parameters<typeof actual.useVirtualizer>[0]) => actual.useVirtualizer({
      ...options,
      observeElementRect: (_instance, callback) => {
        callback({ width: 1200, height: 800 });
        return () => {};
      },
    }),
  };
});

import SimpleFileBrowser from './SimpleFileBrowser';

type Layout = 'grid' | 'list';

function fileEntry(name: string, directory = '/projects/Line.1', isDirectory = false) {
  return new FileEntry({ name, path: `${directory}/${name}`, isDirectory, isHidden: name.startsWith('.') });
}

async function renderBrowser(layout: Layout, entries: FileEntry[], directory = '/projects/Line.1') {
  mocks.listDirectory.mockImplementation(async (_path: string, showHidden: boolean) => ({
    entries: entries.filter((entry) => showHidden || !entry.isHidden),
  }));
  const result = render(<SimpleFileBrowser repoPath={directory} />);
  await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalled());
  if (entries.some((entry) => entry.isHidden)) {
    fireEvent.click(screen.getByRole('button', { name: 'Show hidden files' }));
  }
  await screen.findByRole('table', { name: 'Files' });
  if (layout === 'grid') fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
  return result;
}

async function openFileMenu(layout: Layout, name: string) {
  const accessibleName = name.replace(/\s+/g, ' ').trim();
  const label = await screen.findByText(accessibleName);
  const trigger = label.closest(layout === 'grid' ? 'button' : '[role="row"]');
  expect(trigger).not.toBeNull();
  if (!trigger) throw new Error(`Missing ${layout} entry for ${name}`);
  fireEvent.contextMenu(trigger);
  return screen.findByRole('menuitem', { name: 'Generate preview' });
}

async function closeFileMenu() {
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
}

describe.each<Layout>(['grid', 'list'])('File browser in the %s layout', (layout) => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listDirectory.mockReset();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    mocks.repoStatus.changedFiles = [];
    mocks.operationBusy = false;
    mocks.reviewPending = false;
    mocks.previewNotification = null;
    mocks.ldsdkEnabled = true;
    mocks.repoPath = '/projects/Line.1';
    mocks.isRepo = true;
    mocks.initialProjectData = null;
    mocks.projectWatcherReady = false;
    mocks.generatePreview.mockResolvedValue(true);
    mocks.lfsLsFiles.mockResolvedValue([]);
    mocks.lfsLocks.mockResolvedValue([]);
    mocks.openFile.mockResolvedValue({ success: true });
    mocks.copyToClipboard.mockResolvedValue({ success: true });
    mocks.backendCall.mockRejectedValue(new Error('Unexpected backend call'));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the opening files immediately without rereading them while metadata is pending', () => {
    mocks.initialProjectData = {
      path: mocks.repoPath,
      files: [fileEntry('Controller.ACD')],
      session: null,
    };
    mocks.lfsLsFiles.mockReturnValue(new Promise(() => {}));
    mocks.lfsLocks.mockReturnValue(new Promise(() => {}));
    const view = render(<StrictMode><SimpleFileBrowser repoPath={mocks.repoPath} /></StrictMode>);
    if (layout === 'grid') fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));

    expect(screen.getByText('Controller.ACD')).toBeInTheDocument();
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    expect(screen.queryByText('This folder is empty')).not.toBeInTheDocument();
    expect(mocks.listDirectory).not.toHaveBeenCalled();

    mocks.operationBusy = true;
    view.rerender(<StrictMode><SimpleFileBrowser repoPath={mocks.repoPath} /></StrictMode>);
    expect(screen.getByText('Controller.ACD')).toBeInTheDocument();
    expect(mocks.listDirectory).not.toHaveBeenCalled();
  });

  it.each([false, true])('refreshes files missed before watcher attachment (already attached: %s)', async alreadyAttached => {
    mocks.initialProjectData = {
      path: mocks.repoPath, files: [fileEntry('Before.ACD')], session: null,
    };
    mocks.projectWatcherReady = alreadyAttached;
    let finishListing!: (value: { entries: FileEntry[] }) => void;
    mocks.listDirectory.mockReturnValueOnce(new Promise(resolve => { finishListing = resolve; }));
    const view = render(<SimpleFileBrowser repoPath={mocks.repoPath} />);
    if (layout === 'grid') fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(screen.getByText('Before.ACD')).toBeInTheDocument();
    if (!alreadyAttached) {
      expect(mocks.listDirectory).not.toHaveBeenCalled();
      mocks.projectWatcherReady = true;
      view.rerender(<SimpleFileBrowser repoPath={mocks.repoPath} />);
    }
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledExactlyOnceWith(mocks.repoPath, false));
    expect(screen.getByText('Before.ACD')).toBeInTheDocument();
    await act(async () => { finishListing({ entries: [fileEntry('After.ACD')] }); });
    expect(screen.getByText('After.ACD')).toBeInTheDocument();
    expect(screen.queryByText('Before.ACD')).not.toBeInTheDocument();
  });

  it('fetches folder navigation and revisits the root after consuming its opening files once', async () => {
    const folder = fileEntry('Programs', mocks.repoPath, true);
    const child = fileEntry('Child.txt', folder.path);
    mocks.initialProjectData = {
      path: mocks.repoPath, files: [folder], session: null,
    };
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      entries: path === folder.path ? [child] : [fileEntry('Fresh.txt')],
    }));
    render(<SimpleFileBrowser repoPath={mocks.repoPath} />);
    if (layout === 'grid') fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(mocks.listDirectory).not.toHaveBeenCalled();

    fireEvent.doubleClick(screen.getByText('Programs'));
    await screen.findByText('Child.txt');
    expect(mocks.listDirectory).toHaveBeenCalledExactlyOnceWith(folder.path, false);

    fireEvent.click(screen.getByTitle('Go to root'));
    await screen.findByText('Fresh.txt');
    expect(screen.queryByText('Programs')).not.toBeInTheDocument();
    expect(mocks.listDirectory.mock.calls).toEqual([[folder.path, false], [mocks.repoPath, false]]);
  });

  it('reads current files when returning from another view instead of replaying the opening snapshot', async () => {
    mocks.initialProjectData = {
      path: mocks.repoPath, files: [fileEntry('Original.ACD')], session: null,
    };
    const firstView = render(<SimpleFileBrowser repoPath={mocks.repoPath} />);
    if (layout === 'grid') fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(screen.getByText('Original.ACD')).toBeInTheDocument();
    expect(mocks.listDirectory).not.toHaveBeenCalled();
    firstView.unmount();

    mocks.listDirectory.mockResolvedValue({ entries: [fileEntry('Updated.ACD')] });
    render(<SimpleFileBrowser repoPath={mocks.repoPath} />);
    expect(screen.queryByText('Original.ACD')).not.toBeInTheDocument();
    await screen.findByText('Updated.ACD');
    if (layout === 'grid') fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(screen.getByText('Updated.ACD')).toBeInTheDocument();
    expect(mocks.listDirectory).toHaveBeenCalledExactlyOnceWith(mocks.repoPath, false);
  });

  it('uses backend visibility when toggling hidden files, navigating, and reloading', async () => {
    const directory = '/projects/Line.1';
    const hiddenFile = new FileEntry({ ...fileEntry('Hidden.txt'), isHidden: true });
    const hiddenFolder = new FileEntry({ ...fileEntry('Hidden folder', directory, true), isHidden: true });
    const child = fileEntry('Child.txt', hiddenFolder.path);
    mocks.listDirectory.mockImplementation(async (path: string, includeHidden: boolean) => ({
      entries: (path === directory ? [fileEntry('Visible.txt'), hiddenFile, hiddenFolder] : [child])
        .filter((entry) => includeHidden || !entry.isHidden),
    }));
    render(<SimpleFileBrowser repoPath={directory} />);
    await screen.findByText('Visible.txt');
    if (layout === 'grid') fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(mocks.listDirectory).toHaveBeenLastCalledWith(directory, false);
    expect(screen.queryByText(hiddenFile.name)).not.toBeInTheDocument();
    expect(screen.queryByText(hiddenFolder.name)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show hidden files' }));
    await screen.findByText(hiddenFile.name);
    expect(mocks.listDirectory).toHaveBeenLastCalledWith(directory, true);
    fireEvent.doubleClick(await screen.findByText(hiddenFolder.name));
    await screen.findByText(child.name);
    expect(mocks.listDirectory).toHaveBeenLastCalledWith(hiddenFolder.path, true);

    child.isHidden = true;
    fireEvent.click(screen.getByRole('button', { name: 'Hide hidden files' }));
    await waitFor(() => expect(screen.queryByText(child.name)).not.toBeInTheDocument());
    expect(mocks.listDirectory).toHaveBeenLastCalledWith(hiddenFolder.path, false);
    child.isHidden = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await screen.findByText(child.name);
    expect(mocks.listDirectory).toHaveBeenLastCalledWith(hiddenFolder.path, false);
  });

  it('marks only the ACD that does not contain the saved project files', async () => {
    mocks.outOfDateACDs = [{ project: 'Controller.ACD', files: ['RSLogix5000Content/Tags/Speed.xml'] }];
    try {
      await renderBrowser(layout, [fileEntry('Controller.ACD'), fileEntry('Other.ACD')]);
      const mark = await screen.findByText('Out of date: rebuild needed');
      expect(mark.closest(layout === 'grid' ? 'button' : '[role="row"]')).toHaveTextContent('Controller.ACD');
      await openFileMenu(layout, 'Controller.ACD');
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rebuild ACD' }));
      expect(mocks.rebuildACD).toHaveBeenLastCalledWith('Controller.ACD');
      await openFileMenu(layout, 'Other.ACD');
      expect(screen.queryByRole('menuitem', { name: 'Rebuild ACD' })).not.toBeInTheDocument();
    } finally {
      mocks.outOfDateACDs = [];
    }
  });

  it('hides LDSDK actions without an entitled license while retaining file actions', async () => {
    mocks.ldsdkEnabled = false;
    await renderBrowser(layout, [fileEntry('Controller.ACD')]);
    const label = await screen.findByText('Controller.ACD');
    fireEvent.contextMenu(label.closest('[data-testid]') || label);
    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Generate preview' })).not.toBeInTheDocument();
    expect(mocks.generatePreview).not.toHaveBeenCalled();
  });

  it.each([
    ['Controller.ACD', true],
    ['Controller.acd', true],
    ['Controller.AcD', true],
    ['Controller.BAK042.ACD', false],
    ['Controller.something.acd', false],
    ['Controller.acd.something', false],
    ['Controller.txt', false],
    ['Controller', false],
    ['.ACD', false],
    ['Controller..ACD', false],
    ['Controller.ACD\n', false],
  ])('checks %s when its menu opens (eligible: %s)', async (name, eligible) => {
    await renderBrowser(layout, [fileEntry(name)]);
    const item = await openFileMenu(layout, name);
    if (eligible) {
      expect(item).not.toHaveAttribute('aria-disabled', 'true');
    } else {
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveAttribute('data-disabled');
      fireEvent.click(item);
      expect(mocks.toastInfo).not.toHaveBeenCalled();
    }
  });

  it.each(['/projects/Line.1', 'C:\\Projects\\Line.1'])('uses the basename under %s', async (directory) => {
    mocks.repoPath = directory;
    await renderBrowser(layout, [fileEntry('Controller.ACD', directory)], directory);
    expect(await openFileMenu(layout, 'Controller.ACD')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it.each(['Controller.preview', 'Controller.PREVIEW/nested'])('disables generation inside %s', async (folder) => {
    await renderBrowser(layout, [fileEntry('Nested.ACD', `/projects/Line.1/${folder}`)]);
    expect(await openFileMenu(layout, 'Nested.ACD')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('menuitem', { name: /^Preview/ })).not.toBeInTheDocument();
    expect(mocks.generatePreview).not.toHaveBeenCalled();
  });

  it('allows generation when the repository root itself ends in .preview', async () => {
    const directory = '/projects/Line.preview';
    mocks.repoPath = directory;
    await renderBrowser(layout, [fileEntry('Controller.ACD', directory)], directory);
    expect(await openFileMenu(layout, 'Controller.ACD')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('updates eligibility when opening another file and reopening the first', async () => {
    await renderBrowser(layout, [fileEntry('Controller.ACD'), fileEntry('Controller.BAK042.ACD')]);
    expect(await openFileMenu(layout, 'Controller.ACD')).not.toHaveAttribute('aria-disabled', 'true');
    await closeFileMenu();
    expect(await openFileMenu(layout, 'Controller.BAK042.ACD')).toHaveAttribute('aria-disabled', 'true');
    await closeFileMenu();
    expect(await openFileMenu(layout, 'Controller.ACD')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps eligibility consistent after switching layouts', async () => {
    await renderBrowser(layout, [fileEntry('Controller.ACD'), fileEntry('Controller.BAK042.ACD')]);
    expect(await openFileMenu(layout, 'Controller.ACD')).not.toHaveAttribute('aria-disabled', 'true');
    await closeFileMenu();
    const nextLayout = layout === 'grid' ? 'list' : 'grid';
    fireEvent.click(screen.getByRole('button', { name: nextLayout === 'grid' ? 'Grid view' : 'List view' }));
    expect(await openFileMenu(nextLayout, 'Controller.BAK042.ACD')).toHaveAttribute('aria-disabled', 'true');
    await closeFileMenu();
    expect(await openFileMenu(nextLayout, 'Controller.ACD')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('allows eligible tracked, untracked, and ignored entries regardless of status or LFS tracking', async () => {
    mocks.repoStatus.changedFiles = [
      { path: 'Tracked.ACD', status: 'modified' },
      { path: 'Untracked.ACD', status: 'untracked' },
    ];
    // Ignored files are listed by the filesystem but absent from Git status.
    mocks.lfsLsFiles.mockResolvedValue(['Tracked.ACD']);
    await renderBrowser(layout, ['Tracked.ACD', 'Untracked.ACD', 'Ignored.ACD'].map((name) => fileEntry(name)));
    for (const name of ['Tracked.ACD', 'Untracked.ACD', 'Ignored.ACD']) {
      expect(await openFileMenu(layout, name)).not.toHaveAttribute('aria-disabled', 'true');
      await closeFileMenu();
    }
  });

  describe('Git LFS locks', () => {
    const folder = fileEntry('Line 2', '/projects/Line.1', true);
    const inFolder = (name: string) => fileEntry(name, folder.path);
    const open = async (name: string) => { fireEvent.doubleClick(await screen.findByText(name)); };

    async function renderProject() {
      mocks.listDirectory.mockImplementation(async (path: string) => ({
        entries: path === folder.path ? [inFolder('Mine.ACD'), inFolder('Plant.ACD')] : [folder, fileEntry('Plant.ACD')],
      }));
      render(<SimpleFileBrowser repoPath="/projects/Line.1" />);
      if (layout === 'grid') fireEvent.click(await screen.findByRole('button', { name: 'Grid view' }));
      await screen.findByText('Plant.ACD');
    }

    it('warns only about the file that somebody else has locked', async () => {
      mocks.lfsLocks.mockResolvedValue([
        { path: 'Line 2/Plant.ACD', owner: 'colleague', own: false },
        { path: 'Line 2/Mine.ACD', owner: 'colleague', own: true },
      ]);
      await renderProject();
      await open('Plant.ACD');
      expect(mocks.openFile).toHaveBeenLastCalledWith('/projects/Line.1/Plant.ACD');
      await open('Line 2');
      await open('Mine.ACD');
      expect(mocks.openFile).toHaveBeenLastCalledWith('/projects/Line.1/Line 2/Mine.ACD');
      await open('Plant.ACD');
      expect(await screen.findByText('File is locked')).toBeVisible();
      expect(mocks.openFile).toHaveBeenCalledTimes(2);
    });

    it('reads the project once for all folders and again after a refresh', async () => {
      await renderProject();
      await open('Line 2');
      await screen.findByText('Mine.ACD');
      expect(mocks.lfsLocks).toHaveBeenCalledOnce();
      expect(mocks.lfsLsFiles).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
      await waitFor(() => expect(mocks.lfsLocks).toHaveBeenCalledTimes(2));
    });

    it('does not ask in a folder without version control', async () => {
      mocks.isRepo = false;
      await renderBrowser('list', [fileEntry('Plant.ACD')]);
      expect(mocks.lfsLocks).not.toHaveBeenCalled();
      expect(mocks.lfsLsFiles).not.toHaveBeenCalled();
    });

    it('keeps the last locks when a read fails, and asks again', async () => {
      mocks.lfsLocks.mockResolvedValueOnce([{ path: 'Plant.ACD', owner: 'colleague', own: false }]).mockRejectedValue(new Error('offline'));
      await renderProject();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload' })); });
      await open('Plant.ACD');
      expect(await screen.findByText('File is locked')).toBeVisible();
      expect(mocks.openFile).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await open('Line 2');
      await waitFor(() => expect(mocks.lfsLocks).toHaveBeenCalledTimes(3));
    });
  });

  it.each([[true, 'feature/pump'], [false, 'trunk']])('copies a link to the folder (branch is shared: %s)', async (hasUpstream, branch) => {
    Object.assign(mocks.repoStatus, { branch: 'feature/pump', hasUpstream });
    mocks.getRemoteURL.mockResolvedValue('git@github.com:plant/line.git');
    const folder = fileEntry('Main folder', '/projects/Line.1', true);
    await renderBrowser(layout, [folder]);
    fireEvent.doubleClick(await screen.findByText('Main folder'));
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenLastCalledWith(folder.path, false));
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy Link' }));
    await waitFor(() => expect(mocks.copyToClipboard).toHaveBeenCalledWith(`https://github.com/plant/line/tree/${branch}/Main%20folder`));
  });

  it('generates the selected file and refreshes the browser without opening a viewer', async () => {
    await renderBrowser(layout, [fileEntry('Controller.ACD')]);
    await waitFor(() => {
      expect(mocks.lfsLsFiles).toHaveBeenCalled();
      expect(mocks.lfsLocks).toHaveBeenCalled();
    });
    vi.clearAllMocks();
    fireEvent.click(await openFileMenu(layout, 'Controller.ACD'));
    expect(mocks.generatePreview).toHaveBeenCalledExactlyOnceWith('/projects/Line.1/Controller.ACD');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await waitFor(() => expect(mocks.listDirectory).toHaveBeenCalled());
    for (const method of [
      Call.ByID,
      mocks.lfsLock, mocks.lfsUnlock, mocks.getRemoteURL, mocks.openFile, mocks.moveToTrash,
      mocks.revealInFinder, mocks.copyToClipboard, mocks.openExplorerTab, mocks.syncRepo, mocks.openExternalUrl,
    ]) {
      expect(method).not.toHaveBeenCalled();
    }
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it.each(['operation', 'review'])('blocks writes during a pending %s', async blocker => {
    mocks.operationBusy = blocker === 'operation';
    mocks.reviewPending = blocker === 'review';
    await renderBrowser(layout, [fileEntry('Controller.ACD')]);
    const item = await openFileMenu(layout, 'Controller.ACD');
    expect(item).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(item);
    expect(mocks.generatePreview).not.toHaveBeenCalled();
    for (const name of ['Move to Trash', 'Lock File (LFS)', 'Unlock File (LFS)', 'Force Unlock (LFS)']) {
      expect(screen.getByRole('menuitem', { name: new RegExp(name.replace(/[()]/g, '\\$&')) })).toHaveAttribute('aria-disabled', 'true');
    }
    expect(screen.getByRole('menuitem', { name: /^Open/ })).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Copy Name' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps file deletion available while a preview runs and prevents another generation request', async () => {
    mocks.moveToTrash.mockResolvedValue({ success: true });
    mocks.previewNotification = {
      operationId: 'preview', startedAt: Date.now(), repoPath: mocks.repoPath,
      filePath: `${mocks.repoPath}/Controller.ACD`, status: 'running', message: 'Exporting…',
    };
    await renderBrowser(layout, [fileEntry('Controller.ACD')]);
    const item = await openFileMenu(layout, 'Controller.ACD');
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: /^Move to Trash/ })).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('menuitem', { name: /^Move to Trash/ }));
    await waitFor(() => expect(mocks.moveToTrash).toHaveBeenCalledExactlyOnceWith('/projects/Line.1/Controller.ACD'));
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith("Moved 'Controller.ACD' to trash"));
    expect(mocks.generatePreview).not.toHaveBeenCalled();
  });

  it('does not offer generation for a directory named Controller.ACD', async () => {
    await renderBrowser(layout, [fileEntry('Controller.ACD', '/projects/Line.1', true)]);
    const trigger = layout === 'grid'
      ? await screen.findByRole('button', { name: 'Controller.ACD' })
      : await screen.findByRole('row', { name: /Controller\.ACD/ });
    fireEvent.contextMenu(trigger);
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: 'Generate preview' })).not.toBeInTheDocument();
  });

  it('previews an ACD explicitly and keeps Open and double-click in the default app', async () => {
    const file = fileEntry('Controller.ACD');
    await renderBrowser(layout, [file]);
    await openFileMenu(layout, file.name);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Preview/ }));
    expect(mocks.openExplorerTab).toHaveBeenCalledWith(expect.objectContaining({ filePath: file.path, viewerId: 'acd-preview' }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await openFileMenu(layout, file.name);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Open/ }));
    await waitFor(() => expect(mocks.openFile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    fireEvent.doubleClick(screen.getByText(file.name));
    await waitFor(() => expect(mocks.openFile).toHaveBeenCalledTimes(2));
    expect(mocks.openFile).toHaveBeenLastCalledWith(file.path);
    expect(mocks.openExplorerTab).toHaveBeenCalledTimes(1);
  });

  it('preserves Open, Preview, and Copy Name actions', async () => {
    const file = fileEntry('Notes.txt');
    await renderBrowser(layout, [file]);
    await openFileMenu(layout, file.name);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Open/ }));
    await waitFor(() => expect(mocks.openFile).toHaveBeenCalledWith(file.path));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await openFileMenu(layout, file.name);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Preview/ }));
    expect(mocks.openExplorerTab).toHaveBeenCalledWith(expect.objectContaining({ filePath: file.path, viewerId: 'text' }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await openFileMenu(layout, file.name);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Name' }));
    await waitFor(() => expect(mocks.copyToClipboard).toHaveBeenCalledWith(file.name));
  });
});
