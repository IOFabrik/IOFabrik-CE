import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ACDDiffViewer from './ACDDiffViewer';
import { DiffRenderer } from '../shared/DiffRenderer';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { AcquireComparisonWatch, CheckComparisonWatch, ReleaseComparisonWatch } from '../../../../bindings/iofabrik/services/filewatcherservice';
import { buildWorkingTreeDiffRequest, buildCommitDiffRequest } from '../../registry/diff-request-adapters';
import { capture, capturedFixturePatch, contentRoot, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { EXPLORER_PREVIEWS_INVALIDATED_EVENT } from '../../../shared/runtime/explorer-preview-events';

const bridge = vi.hoisted(() => ({ windowsDesktop: true, capture: vi.fn(), projection: vi.fn(), other: vi.fn(), generate: vi.fn(), changed: false,
  repo: { previewNotification: null as null | { operationId: string; repoPath: string; filePath: string; published: boolean; status: string; message: string },
    operationInProgress: false, ldsdkEnabled: false } }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    bridge.projection(...args);
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  CaptureACDComparison: bridge.capture,
  CaptureFileComparison: bridge.other, DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: bridge.other, ReadTextFile: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'watching', revision: '1', identity: 'fixture-id', error: '', changed: false })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'watching', revision: '1', identity: 'fixture-id', error: '', changed: bridge.changed })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ ...bridge.repo, generatePreview: bridge.generate }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../../../shared/runtime/window', () => ({ isWindowsDesktop: () => bridge.windowsDesktop }));

const request = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: `Projects/Plant.preview/${stPath}`,
  absoluteFilePath: `/repo/Projects/Plant.preview/${stPath}`, fileStatus: 'modified' });
const pair = (identity: string, previous: number, current: number, paths = [stPath, tagPath]) =>
  ({ ...capture(revision(previous), revision(current), paths), identity,
    watchBaseline: { leaseId: 'fixture-watch', revision: '1', identity: 'fixture-id' } });

function sourcePair(identity: string, previousSource: string, currentSource: string) {
  return { ...pair(identity, 1, 2, []), oldRevision: revision(1, previousSource), newRevision: revision(2, currentSource),
    files: [{ path: currentSource, oldPath: previousSource === currentSource ? '' : previousSource,
      name: currentSource.split('/').pop()!, status: previousSource === currentSource ? 'modified' : 'renamed' }] };
}

function physicalPair(identity: string, previousSource: string, currentSource: string, status: string, localPath = stPath) {
  const previous = revision(1, previousSource, { [localPath]: 'Value := 1;\n' });
  const current = revision(2, currentSource, { [localPath]: 'Value := 2;\n' });
  const oldPath = `${previous.previewPath}/${localPath}`;
  const path = status === 'deleted' ? oldPath : `${current.previewPath}/${localPath}`;
  const file = { path, oldPath: status === 'renamed' ? oldPath : '', name: localPath.split('/').pop()!, status };
  const oldRevision = { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile,
    path: oldPath, revision: previous.revision, content: 'Value := 1;\n', error: '' };
  const newRevision = { state: status === 'deleted' ? 'absent' : 'present',
    sourceKind: status === 'deleted' ? ComparisonSourceKind.ComparisonSourceAbsent : ComparisonSourceKind.ComparisonSourceFile,
    path, revision: current.revision, content: status === 'deleted' ? '' : 'Value := 2;\n', error: '' };
  return { ...pair(identity, 1, 2, []), oldRevision: previous, newRevision: current, files: [file],
    fileDiffs: [{ file, oldRevision, newRevision,
      oldContentBase64: Buffer.from(oldRevision.content).toString('base64'),
      newContentBase64: Buffer.from(newRevision.content).toString('base64'),
      fileDiff: { path, oldPath: file.oldPath, status, rawDiff: capturedFixturePatch(oldRevision.content, newRevision.content, path, oldPath), binary: false, hasError: false, error: '' } }] };
}

function deferred() {
  let resolve!: (value: ReturnType<typeof pair>) => void, reject!: (error: Error) => void;
  const cancel = vi.fn();
  const promise = Object.assign(new Promise<ReturnType<typeof pair>>((done, fail) => { resolve = done; reject = fail; }), { cancel });
  return { promise, resolve, reject, cancel };
}
async function selectControllerTag(name: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Controller Tags' } });
  fireEvent.click(screen.getByRole('button', { name: 'Controller Tags' }));
  fireEvent.change(await screen.findByRole('searchbox', { name: 'Find a declaration' }), { target: { value: name } });
  const expand = screen.queryByRole('button', { name: `Expand ${name}` });
  if (expand) fireEvent.click(expand);
}
function selectRoutine() {
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Logic' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Program P / Logic' })[0]);
}
beforeEach(() => {
  vi.clearAllMocks(); bridge.changed = false; bridge.windowsDesktop = true; bridge.repo.previewNotification = null; bridge.repo.operationInProgress = false; bridge.repo.ldsdkEnabled = false;
  bridge.other.mockResolvedValue({ success: true, error: '' });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  bridge.capture.mockImplementation(() => Object.assign(Promise.resolve(pair('review-A', 1, 2)), { cancel: vi.fn() }));
});

describe('captured ACD review lifetime', () => {
  it('opens and refreshes a quiet working comparison without a second watch scan', async () => {
    render(<ACDDiffViewer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(AcquireComparisonWatch).toHaveBeenCalledOnce();
    expect(CheckComparisonWatch).not.toHaveBeenCalled();
    bridge.capture.mockResolvedValueOnce(pair('review-B', 3, 4));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 4;'));
    expect(AcquireComparisonWatch).toHaveBeenCalledTimes(2);
    expect(CheckComparisonWatch).not.toHaveBeenCalled();
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(CheckComparisonWatch).toHaveBeenCalledOnce());
    expect(bridge.capture).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a'.repeat(40), null, false], ['a'.repeat(64), 'b'.repeat(64), false],
    ['a'.repeat(40), 'main', true], ['HEAD', null, true], ['abcdef1', null, true],
  ] as const)('handles history watch ownership for %s against %s', async (commitHash, parentHash, watched) => {
    const history = buildCommitDiffRequest({ repoPath: '/repo', filePath: request.filePath, commitHash, parentHash, fileStatus: 'modified' });
    const view = render(<ACDDiffViewer {...history} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(bridge.capture.mock.calls[0][1].watchLeaseId).toBe(watched ? 'fixture-watch' : undefined);
    expect(AcquireComparisonWatch).toHaveBeenCalledTimes(watched ? 1 : 0);
    expect(screen.queryByText(/Changes cannot be monitored/)).not.toBeInTheDocument();
    act(() => window.dispatchEvent(new Event('focus')));
    expect(CheckComparisonWatch).toHaveBeenCalledTimes(watched ? 1 : 0);
    view.unmount();
    expect(ReleaseComparisonWatch).toHaveBeenCalledTimes(watched ? 1 : 0);
  });

  it('shows pane progress for an ACD file until the comparison opens', async () => {
    const pending = deferred();
    bridge.capture.mockReturnValueOnce(pending.promise);
    const filePath = 'Projects/Plant.ACD';
    render(<ACDDiffViewer {...buildWorkingTreeDiffRequest({
      repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified',
    })} />);

    expect(await screen.findByRole('progressbar', { name: 'Loading complete comparison…' })).toBeVisible();
    await act(async () => pending.resolve(sourcePair('review-A', filePath, filePath)));
    expect(await screen.findByRole('region', { name: 'PLC entry comparison' })).toBeVisible();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it.each(['review-A', 'review-B'])('scopes Pretty state to published identity %s while preserving independent Raw selection', async identity => {
    const next = deferred();
    render(<DiffRenderer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
    await selectControllerTag('Value');
    await screen.findByRole('region', { name: 'Captured PLC comparison details' });
    expect(screen.getByRole('tab', { name: 'Controller Tags' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.click(screen.getByRole('button', { name: `Select captured file Projects/Plant.preview/${tagPath}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(screen.getByRole('button', { name: 'Show unchanged context' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('tab', { name: 'Controller Tags' })).toHaveAttribute('aria-selected', 'true');
    bridge.changed = true;
    act(() => window.dispatchEvent(new Event('focus')));
    await screen.findByText(/This review is outdated/);
    bridge.capture.mockReturnValueOnce(next.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(bridge.capture).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Show unchanged context' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('tab', { name: 'Controller Tags' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/This review is outdated/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    bridge.changed = false;
    await act(async () => next.resolve(pair(identity, 1, 2)));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh comparison' })).toHaveAttribute('aria-busy', 'false'));
    expect(screen.getByRole('button', { name: 'Raw' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(tagPath);
    expect(screen.queryByText(/This review is outdated/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(screen.getByRole('button', { name: 'Show unchanged context' })).toHaveAttribute('aria-pressed', String(identity === 'review-A'));
    expect(screen.getByRole('tab', { name: identity === 'review-A' ? 'Controller Tags' : 'Logic' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tab')).toHaveLength(identity === 'review-A' ? 2 : 1);
  });

  it('keeps selected Pretty tabs and context after a failed Refresh through the normal diff route', async () => {
    render(<DiffRenderer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
    await selectControllerTag('Value');
    await screen.findByRole('region', { name: 'Captured PLC comparison details' });
    bridge.changed = true;
    act(() => window.dispatchEvent(new Event('focus')));
    await screen.findByText(/This review is outdated/);
    bridge.capture.mockRejectedValueOnce(new Error('Controlled capture failure'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await screen.findByText(/Could not refresh the comparison/);
    expect(screen.getByRole('button', { name: 'Show unchanged context' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('tab', { name: 'Controller Tags' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/This review is outdated/)).toBeVisible();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
  });

  it.each(['current', 'previous'])('marks an outside-context %s physical original outdated without recapturing', async side => {
    const report = physicalPair('cross-root-physical', 'Projects/Plant.ACD', 'Projects/Plant.ACD', 'renamed');
    const outside = `Other/Separate.preview/${stPath}`;
    const record = report.fileDiffs[0];
    if (side === 'current') {
      record.file.path = outside;
      record.newRevision.path = outside;
      record.fileDiff.path = outside;
    } else {
      record.file.oldPath = outside;
      record.oldRevision.path = outside;
      record.fileDiff.oldPath = outside;
    }
    bridge.capture.mockResolvedValueOnce(report);
    render(<ACDDiffViewer {...request} />);
    await screen.findByRole('heading', { name: 'Pretty is unavailable' });
    act(() => window.dispatchEvent(new CustomEvent(EXPLORER_PREVIEWS_INVALIDATED_EVENT,
      { detail: { repoPath: '/repo', relativePath: `${outside}.uncaptured` } })));
    expect(screen.queryByText(/This review is outdated/)).not.toBeInTheDocument();
    bridge.changed = true;
    act(() => window.dispatchEvent(new CustomEvent(EXPLORER_PREVIEWS_INVALIDATED_EVENT,
      { detail: { repoPath: '/repo', relativePath: outside } })));
    expect(await screen.findByText(/This review is outdated/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Captured file comparison' })).findByText('Value := 2;')).toBeVisible();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(bridge.capture).toHaveBeenCalledOnce();
    expect(bridge.generate).not.toHaveBeenCalled();
    expect(bridge.other).not.toHaveBeenCalled();
  });

  it('opens the captured current source and keeps that target through pending and failed Refresh', async () => {
    const next = deferred();
    bridge.capture.mockResolvedValueOnce(sourcePair('source-A', 'Projects/Old.ACD', 'Moved/Current.ACD'));
    const sourceRequest = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'Projects/Old.ACD',
      absoluteFilePath: '/repo/Projects/Old.ACD', fileStatus: 'modified' });
    render(<ACDDiffViewer {...sourceRequest} />);
    await screen.findByRole('region', { name: 'PLC entry comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(bridge.other).toHaveBeenLastCalledWith('/repo/Moved/Current.ACD');

    bridge.capture.mockReturnValueOnce(next.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(bridge.capture).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(bridge.other).toHaveBeenLastCalledWith('/repo/Moved/Current.ACD');
    await act(async () => next.reject(new Error('Controlled Refresh failure')));
    expect(await screen.findByText(/Could not refresh the comparison/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(bridge.other).toHaveBeenLastCalledWith('/repo/Moved/Current.ACD');

    bridge.capture.mockResolvedValueOnce(sourcePair('source-B', 'Projects/Old.ACD', 'Latest/Third.ACD'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await screen.findByText('/repo/Latest/Third.ACD');
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(bridge.other).toHaveBeenLastCalledWith('/repo/Latest/Third.ACD');
  });

  it.each([stPath, `${contentRoot}/authored.ACD`])('keeps deleted physical %s on its exact old path under a moved current project', async localPath => {
    const report = physicalPair('deleted-physical', 'Projects/Old.ACD', 'Moved/Current.ACD', 'deleted', localPath);
    // Both contexts retain their actual sidecar bytes. Only this old physical Git row is absent now.
    expect(Buffer.from(report.oldRevision.files.find(file => file.path === localPath)!.contentBase64, 'base64').toString('utf8')).toBe('Value := 1;\n');
    expect(Buffer.from(report.newRevision.files.find(file => file.path === localPath)!.contentBase64, 'base64').toString('utf8')).toBe('Value := 2;\n');
    bridge.capture.mockResolvedValueOnce(report);
    const deleted = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: `Projects/Old.preview/${localPath}`,
      absoluteFilePath: `/repo/Projects/Old.preview/${localPath}`, fileStatus: 'deleted' });
    render(<ACDDiffViewer {...deleted} />);
    await screen.findByRole('heading', { name: 'Pretty is unavailable' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Captured file comparison' })).findByText('Value := 1;')).toBeVisible();
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(/absent/i);
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(bridge.other).toHaveBeenCalledExactlyOnceWith(`/repo/Projects/Old.preview/${localPath}`);
  });

  it('follows only the explicit unique physical rename in the published capture', async () => {
    const next = deferred();
    bridge.capture.mockResolvedValueOnce(physicalPair('physical-A', 'Projects/Old.ACD', 'Projects/Old.ACD', 'modified'));
    const physical = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: `Projects/Old.preview/${stPath}`,
      absoluteFilePath: `/repo/Projects/Old.preview/${stPath}`, fileStatus: 'modified' });
    render(<ACDDiffViewer {...physical} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    bridge.capture.mockReturnValueOnce(next.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(bridge.capture).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(bridge.other).toHaveBeenLastCalledWith(`/repo/Projects/Old.preview/${stPath}`);
    await act(async () => next.resolve(physicalPair('physical-B', 'Projects/Old.ACD', 'Moved/Current.ACD', 'renamed')));
    await screen.findByText(`/repo/Moved/Current.preview/${stPath}`);
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(bridge.other).toHaveBeenLastCalledWith(`/repo/Moved/Current.preview/${stPath}`);
  });

  it('does not choose the first physical rename when captured records disagree about its destination', async () => {
    const report = physicalPair('ambiguous-physical', 'Projects/Old.ACD', 'Moved/Current.ACD', 'renamed');
    const otherLocalPath = `${contentRoot}/Programs/P/Routines/Other.st`;
    report.newRevision = revision(2, 'Moved/Current.ACD', { [otherLocalPath]: 'Value := 2;\n' });
    const otherPath = `Moved/Current.preview/${otherLocalPath}`;
    const first = report.fileDiffs[0];
    const otherFile = { ...first.file, path: otherPath, name: 'Other.st' };
    report.files.push(otherFile);
    report.fileDiffs.push({ ...first, file: otherFile, newRevision: { ...first.newRevision, path: otherPath },
      fileDiff: { ...first.fileDiff, path: otherPath } });
    bridge.capture.mockResolvedValueOnce(report);
    const physical = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: `Projects/Old.preview/${stPath}`,
      absoluteFilePath: `/repo/Projects/Old.preview/${stPath}`, fileStatus: 'modified' });
    render(<ACDDiffViewer {...physical} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(bridge.other).toHaveBeenCalledExactlyOnceWith(`/repo/Projects/Old.preview/${stPath}`);
  });

  it('preserves native absolute spelling for an unchanged captured working source', async () => {
    bridge.capture.mockResolvedValueOnce(sourcePair('native-source', 'Projects/Plant.ACD', 'Projects/Plant.ACD'));
    const native = buildWorkingTreeDiffRequest({ repoPath: 'C:\\Repo', filePath: 'Projects/Plant.ACD',
      absoluteFilePath: 'C:\\Repo\\Projects\\Plant.ACD', fileStatus: 'modified' });
    render(<ACDDiffViewer {...native} />);
    await screen.findByRole('region', { name: 'PLC entry comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Open in Default App' }));
    expect(bridge.other).toHaveBeenCalledExactlyOnceWith('C:\\Repo\\Projects\\Plant.ACD');
  });

  it('retains the loaded sources and changed files until a complete Refresh succeeds', async () => {
    const next = deferred();
    render(<ACDDiffViewer {...request} />);
    const previousTable = await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(previousTable).toHaveTextContent('Value := 2;');
    bridge.capture.mockReturnValueOnce(next.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    expect(previousTable).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Logic' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Captured file comparison' })).findByText('Value := 2;')).toBeVisible();
    await act(async () => next.resolve(pair('review-B', 3, 4, [tagPath])));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Captured file comparison' })).toHaveTextContent('Value="4"'));
    expect(screen.getByRole('region', { name: 'Captured file comparison' })).toHaveTextContent('Value="3"');
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(screen.queryByRole('tab', { name: 'Logic' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Controller Tags' })).toBeVisible();
    expect(await screen.findByRole('table', { name: 'Member changes' })).toHaveTextContent('Value');
    expect(bridge.capture).toHaveBeenCalledTimes(2); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('keeps selected details on the published capture across tab changes until explicit Refresh', async () => {
    const published = pair('frozen-selected-details', 1, 2);
    const originals = new Set([...published.oldRevision.files, ...published.newRevision.files].map(file => file.contentBase64));
    bridge.capture.mockResolvedValueOnce(published);
    render(<ACDDiffViewer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });

    // A new capture could now return newer files, but selecting another entry must
    // use immutable published originals rather than silently refreshing the review.
    bridge.capture.mockResolvedValue(pair('unpublished-current-files', 7, 8));
    bridge.other.mockRejectedValue(new Error('Filesystem and historical reads are forbidden after capture'));
    await selectControllerTag('Value');
    expect(await screen.findByRole('region', { name: 'Captured PLC comparison details' })).toHaveTextContent('Value');
    selectRoutine();
    const routine = await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(routine).toHaveTextContent('Value := 1;');
    expect(routine).toHaveTextContent('Value := 2;');
    expect(routine).not.toHaveTextContent('Value := 8;');
    expect(bridge.projection).toHaveBeenCalled();
    for (const [contentBase64] of bridge.projection.mock.calls) expect(originals.has(contentBase64)).toBe(true);
    expect(bridge.capture).toHaveBeenCalledOnce();
    expect(bridge.other).not.toHaveBeenCalled();
    expect(bridge.generate).not.toHaveBeenCalled();
  });

  it('keeps a failed Refresh review usable and outdated until an explicit retry', async () => {
    render(<ACDDiffViewer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    bridge.changed = true;
    act(() => window.dispatchEvent(new Event('focus')));
    await screen.findByText(/This review is outdated/);
    bridge.capture.mockRejectedValueOnce(new Error('private capture diagnostic'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    expect(await screen.findByText(/could not refresh/i)).toBeVisible();
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    expect(screen.getByText(/outdated/i)).toBeVisible();
    expect(screen.queryByText(/private capture diagnostic/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Captured file comparison' })).findByText('Value := 2;')).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledTimes(2);
  });

  it('rejects a canceled Refresh completion after a newer Refresh has succeeded', async () => {
    const obsolete = deferred();
    render(<ACDDiffViewer {...request} />);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    bridge.capture.mockReturnValueOnce(obsolete.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(bridge.capture).toHaveBeenCalledTimes(2));
    bridge.capture.mockResolvedValueOnce(pair('review-C', 5, 6));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 6;'));
    expect(obsolete.cancel).toHaveBeenCalledOnce();
    await act(async () => obsolete.resolve(pair('obsolete', 7, 8)));
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 6;');
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).not.toHaveTextContent('Value := 8;');
  });

  it.each([false, true])('verifies published preview bytes after project refresh fails, changed=%s', async changed => {
    let finish!: (success: boolean) => void;
    bridge.generate.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
    bridge.repo.ldsdkEnabled = true;
    const initial = pair('missing-working-preview', 1, 2);
    initial.newRevision = { ...initial.newRevision, status: 'missing', sourceKind: ComparisonSourceKind.ComparisonSourceFile };
    bridge.capture.mockResolvedValueOnce(initial);
    const view = render(<ACDDiffViewer {...request} />);
    const generate = await screen.findByRole('button', { name: 'Generate preview' });
    expect(screen.queryByText(/This review is outdated/)).not.toBeInTheDocument();
    fireEvent.click(generate); fireEvent.click(generate);
    expect(bridge.generate).toHaveBeenCalledExactlyOnceWith('/repo/Projects/Plant.ACD');
    await act(async () => finish(false));
    await waitFor(() => expect(generate).toBeEnabled());
    bridge.repo.previewNotification = { operationId: 'published', repoPath: '/repo', filePath: '/repo/Projects/Plant.ACD',
      published: true, status: 'error', message: 'The preview was generated, but the project could not refresh.' };
    bridge.changed = changed;
    view.rerender(<ACDDiffViewer {...request} isActive />);
    await act(async () => {});
    if (changed) expect(await screen.findByText(/This review is outdated/)).toBeVisible();
    else expect(screen.queryByText(/This review is outdated/)).not.toBeInTheDocument();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.generate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await waitFor(() => expect(bridge.capture).toHaveBeenCalledTimes(2));
    expect(bridge.generate).toHaveBeenCalledOnce();
  });

  it('offers current ACD recovery when the selected physical preview file is deleted', async () => {
    bridge.repo.ldsdkEnabled = true;
    const initial = pair('deleted-working-preview', 1, 2, [stPath]);
    initial.newRevision = { ...initial.newRevision, status: 'missing', files: [] };
    initial.files[0].status = 'deleted';
    initial.fileDiffs[0].file.status = 'deleted';
    initial.fileDiffs[0].fileDiff.status = 'deleted';
    initial.fileDiffs[0].newRevision = { ...initial.fileDiffs[0].newRevision, state: 'absent',
      sourceKind: ComparisonSourceKind.ComparisonSourceAbsent, content: '' };
    initial.fileDiffs[0].newContentBase64 = '';
    bridge.capture.mockResolvedValueOnce(initial);
    const deleted = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: `Projects/Plant.preview/${stPath}`,
      absoluteFilePath: `/repo/Projects/Plant.preview/${stPath}`, fileStatus: 'deleted' });
    render(<ACDDiffViewer {...deleted} />);
    const generate = await screen.findByRole('button', { name: 'Generate preview' });
    await act(async () => fireEvent.click(generate));
    expect(bridge.generate).toHaveBeenCalledExactlyOnceWith('/repo/Projects/Plant.ACD');
    expect(bridge.capture).toHaveBeenCalledOnce();
  });

  it.each([ComparisonSourceKind.ComparisonSourceLFSPointer, ComparisonSourceKind.ComparisonSourceUnavailable,
    ComparisonSourceKind.ComparisonSourceAbsent])('does not offer generation for typed %s source evidence', async sourceKind => {
    bridge.repo.ldsdkEnabled = true;
    const initial = pair('missing-source', 1, 2);
    initial.newRevision = { ...initial.newRevision, status: 'missing', sourceKind };
    bridge.capture.mockResolvedValueOnce(initial);
    render(<ACDDiffViewer {...request} />);
    await screen.findByRole('heading', { name: 'Pretty is unavailable' });
    expect(screen.queryByRole('button', { name: 'Generate preview' })).not.toBeInTheDocument();
    expect(bridge.generate).not.toHaveBeenCalled();
  });

  it('never generates a historical comparison source', async () => {
    bridge.repo.ldsdkEnabled = true;
    const initial = pair('historical', 1, 2);
    initial.newRevision = { ...initial.newRevision, status: 'missing', sourceKind: ComparisonSourceKind.ComparisonSourceFile };
    bridge.capture.mockResolvedValueOnce(initial);
    render(<ACDDiffViewer {...buildCommitDiffRequest({ repoPath: '/repo', filePath: 'Projects/Plant.ACD', commitHash: 'historical-tip', fileStatus: 'modified' })} />);
    await screen.findByRole('heading', { name: 'Pretty is unavailable' });
    expect(screen.queryByRole('button', { name: 'Generate preview' })).not.toBeInTheDocument();
    expect(bridge.generate).not.toHaveBeenCalled();
  });
  it('offers no SDK recovery outside the Windows desktop', async () => {
    bridge.windowsDesktop = false;
    bridge.repo.ldsdkEnabled = true;
    const input = pair('linux-missing-preview', 1, 2);
    input.newRevision = { ...input.newRevision, status: 'missing', files: [] };
    bridge.capture.mockResolvedValueOnce(input);
    render(<ACDDiffViewer {...request} />);
    expect(await screen.findByRole('heading', { name: 'Pretty is unavailable' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Generate preview' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View Raw Diff' })).toBeEnabled();
    expect(bridge.generate).not.toHaveBeenCalled();
  });

  it('does not offer current-working generation for an unavailable historical counterpart', async () => {
    bridge.repo.ldsdkEnabled = true;
    const input = pair('missing-historical-preview', 1, 2);
    input.oldRevision = { ...input.oldRevision, status: 'missing', state: 'unavailable', files: [] };
    bridge.capture.mockResolvedValueOnce(input);
    render(<ACDDiffViewer {...request} />);
    expect(await screen.findByText(/Previous version:.*No generated preview/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Generate preview' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Structured Text comparison' })).not.toBeInTheDocument();
    expect(bridge.generate).not.toHaveBeenCalled();
  });

});
