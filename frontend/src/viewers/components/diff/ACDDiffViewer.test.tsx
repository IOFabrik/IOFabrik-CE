import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareBoundedPreviewComparison } from 'ladder-visualizer';
import { DiffRenderer } from '../shared/DiffRenderer';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { resolveDiffViewer } from '../../registry/diff-registry';
import { buildChangeRequestDiffRequest, buildCommitDiffRequest, buildMergeReviewDiffRequest, buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { brokenPath, capture, contentRoot, revision, routinePath, stPath, tagPath } from './acd-comparison-fixtures.test-support';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn(), cancel: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.other, ReadFileAtRevisionLarge: bridge.other,
  DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  OpenFile: vi.fn(), ReadTextFile: bridge.other, ReadWorkingCopyACDPreview: bridge.other,
  ReadWorkingCopyACDPreviewFile: bridge.other, ReadWorkingCopyACDPreviewXMLHeader: bridge.other,
  ReadWorkingCopyACDPreviewXMLMetadata: bridge.other, ReadWorkingCopyACDPreviewXMLDeclaration: bridge.other,
  ReadWorkingCopyACDPreviewXMLProperties: bridge.other, ReadWorkingCopyACDPreviewXMLSchema: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ generatePreview: vi.fn(), previewNotification: null, operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));
vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return { ...actual, prepareBoundedPreviewComparison: vi.fn(actual.prepareBoundedPreviewComparison) };
});

const working = (filePath = `Projects/Plant.preview/${stPath}`) => buildWorkingTreeDiffRequest({
  repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified',
});
function open(request = working()) {
  // Before this feature, the real public routing sends these subjects to ordinary text/binary fallback.
  expect(resolveDiffViewer(request)?.id).toBe('acd');
  return render(<DiffRenderer {...request} />);
}
async function selectControllerTag(name: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Controller Tags' } });
  fireEvent.click(screen.getByRole('button', { name: 'Controller Tags' }));
  fireEvent.change(await screen.findByRole('searchbox', { name: 'Find a declaration' }), { target: { value: name } });
  const expand = screen.queryByRole('button', { name: `Expand ${name}` });
  if (expand) fireEvent.click(expand);
}
function selectRoutine(name = 'Logic') {
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: name } });
  fireEvent.click(screen.getAllByRole('button', { name: `Program P / ${name}` })[0]);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  bridge.capture.mockImplementation(() => Object.assign(Promise.resolve(capture()), { cancel: bridge.cancel }));
});

describe('bounded captured ACD comparison', () => {
  it('routes footer View Raw to the active declaration or routine while ordinary Raw keeps its selection', async () => {
    open();
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    await selectControllerTag('Value');
    await screen.findByRole('region', { name: 'Captured PLC comparison details' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect((await screen.findByRole('button', { name: 'Download current original' })).parentElement).toHaveTextContent(stPath);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(screen.getByRole('button', { name: 'Download current original' }).parentElement).toHaveTextContent(tagPath);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    selectRoutine();
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('button', { name: 'Download current original' }).parentElement).toHaveTextContent(tagPath);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(screen.getByRole('button', { name: 'Download current original' }).parentElement).toHaveTextContent(stPath);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    await selectControllerTag('Value');
    fireEvent.click(screen.getAllByRole('button', { name: 'Collapse Value' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(screen.getByRole('button', { name: 'Download current original' }).parentElement).toHaveTextContent(stPath);
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  }, 15_000);

  it('shows fatal parser errors outside Developer Mode and preserves original sources', async () => {
    const path = `${contentRoot}/Tags/OverBudget.xml`;
    const body = (value: number) => `<Tag Name="OverBudget" DataType="DINT"><Data>${'<Element/>'.repeat(100_001)}<Value>${value}</Value></Data></Tag>`;
    const pair = capture(revision(1, undefined, { [path]: body(1) }), revision(2, undefined, { [path]: body(2) }), [path]);
    bridge.capture.mockResolvedValueOnce(pair);
    open(working(pair.files[0].path));
    const previous = await screen.findByRole('region', { name: 'Previous version parser errors' }, { timeout: 3000 });
    expect(within(previous).getByText('XML_NODE_LIMIT_EXCEEDED')).toBeVisible();
    expect(previous).toHaveTextContent(/100,000.*element|element.*100,000/);
    expect(within(previous).getByText(path)).toBeVisible();
    // The shared detail job stops at the actual previous-side failure. It must not
    // manufacture a duplicate current-side error for work that was never reached.
    expect(screen.queryByRole('region', { name: 'Current version parser errors' })).not.toBeInTheDocument();
    expect(screen.queryByText('No supported direct field changes.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await screen.findByRole('region', { name: 'Previous version original source' })).toHaveTextContent('OverBudget');
    expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent('OverBudget');
  });

  it('uses the shared organizer for changed files and unchanged project context without navigation reads', async () => {
    open();
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(screen.queryByRole('button', { name: 'Changed files' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Select file / })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'PLC entry' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Unscheduled' } });
    expect(screen.getByRole('button', { name: 'P' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'P' }));
    expect(screen.getByRole('tab', { name: /P/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(await screen.findByRole('region', { name: 'Current version original source' }))
      .findByText('Projects/Plant.preview/' + stPath)).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();
  });

  it('retains both proven originals after an unchanged context detail exceeds its parsing limit', async () => {
    const path = `${contentRoot}/Tags/HugeContext.xml`;
    const source = `<Tag Name="HugeContext" TagType="Base" DataType="DINT"><Data>${'<Element/>'.repeat(100_001)}<Value>42</Value></Data></Tag>`;
    const pair = capture(revision(1, undefined, { [path]: source }), revision(2, undefined, { [path]: source }), [stPath]);
    bridge.capture.mockResolvedValueOnce(pair); open();
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
    await selectControllerTag('HugeContext');
    expect(await screen.findByRole('region', { name: 'Previous version parser errors' }, { timeout: 3000 }))
      .toHaveTextContent('XML_NODE_LIMIT_EXCEEDED');
    expect(screen.queryByRole('table', { name: 'Declaration changes' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Previous version original source' })).findByText('Value := 1;')).toBeVisible();
    expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByText('Value := 2;')).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();
  });

  it('keeps an unknown ContentRoot extension reachable in Pretty and exact Raw', async () => {
    const path = `${contentRoot}/authored.notes`;
    const pair = capture(revision(1, undefined, { [path]: 'Previous authored note' }),
      revision(2, undefined, { [path]: 'Current authored note' }), [path]);
    bridge.capture.mockResolvedValueOnce(pair); open(working(pair.files[0].path));
    expect(await screen.findByRole('heading', { name: 'Pretty is unavailable' })).toBeVisible();
    expect(screen.getByText('A structured view could not be built for these captured changes.')).toBeVisible();
    expect(screen.queryByRole('button', { name: `Select file ${pair.files[0].path}` })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Previous version original source' })).findByText('Previous authored note')).toBeVisible();
    expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByText('Current authored note')).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('keeps each physical file scoped when its descriptor and sidecar change together', async () => {
    const descriptor = (description: string) => `<Routine Name="Logic" Type="ST"><Description><![CDATA[${description}]]></Description><STContent/></Routine>`;
    const pair = capture(revision(1, undefined, { [routinePath]: descriptor('Previous description') }),
      revision(2, undefined, { [routinePath]: descriptor('Current description') }), [routinePath, stPath]);
    bridge.capture.mockResolvedValueOnce(pair); open(working(pair.files[0].path));
    const entry = await screen.findByRole('region', { name: 'PLC entry comparison' });
    await waitFor(() => {
      expect(entry).toHaveTextContent('Previous description');
      expect(entry).toHaveTextContent('Current description');
    });
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const original = screen.getByRole('region', { name: 'Current version original source' });
    expect(await within(original).findByText(descriptor('Current description'))).toBeVisible();
    expect(original).not.toHaveTextContent('Value := 2;');
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();
  });

  it('captures complete contexts once and projects selected Pretty details from those bytes', async () => {
    open();
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 1;');
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();

    await selectControllerTag('Value');
    expect(await screen.findByRole('region', { name: 'Captured PLC comparison details' })).toHaveTextContent('Value');
    selectRoutine();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Previous version original source' })).findByText('Value := 1;')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Current version original source' })).getByText('Value := 2;')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();
  });

  it.each(['working', 'history', 'merge', 'change request'])('preserves the captured request pair for %s', async surface => {
    const base = { repoPath: '/repo', filePath: 'Projects/Plant.ACD', fileStatus: 'modified', binary: true };
    const request = surface === 'working' ? buildWorkingTreeDiffRequest({ ...base, absoluteFilePath: '/repo/Projects/Plant.ACD' })
      : surface === 'history' ? buildCommitDiffRequest({ ...base, commitHash: 'tip', parentHash: 'parent' })
        : surface === 'merge' ? buildMergeReviewDiffRequest({ ...base, targetRef: 'target', sourceRef: 'source' })
          : buildChangeRequestDiffRequest({ ...base, baseRef: 'base', headRef: 'head' });
    open(request);
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(screen.getByText('/repo/Projects/Plant.ACD')).toBeVisible();
    const refs = surface === 'working' ? { kind: 'working', oldRef: '', newRef: '' }
      : surface === 'history' ? { kind: 'commit', oldRef: 'parent', newRef: 'tip' }
        : surface === 'merge' ? { kind: 'refs', oldRef: 'target', newRef: 'source' } : { kind: 'refs', oldRef: 'base', newRef: 'head' };
    expect(bridge.capture).toHaveBeenCalledWith('/repo', { ...refs, path: 'Projects/Plant.ACD', oldPath: '', status: 'modified', watchLeaseId: 'fixture-watch' });
    expect(bridge.other).not.toHaveBeenCalled();
  });

  it('keeps missing historical context unavailable without opening an invented empty preview', async () => {
    const pair = capture(); pair.oldRevision = { ...pair.oldRevision, state: 'unavailable', status: 'missing', files: [], error: 'private raw backend diagnostic' };
    bridge.capture.mockResolvedValueOnce(pair);
    open();
    expect(await screen.findByText(/Previous version:.*No generated preview/)).toBeVisible();
    expect(screen.queryByText(/private raw backend diagnostic/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pretty is unavailable' })).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Structured Text comparison' })).not.toBeInTheDocument();
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledWith(expect.objectContaining({ previous: expect.objectContaining({ state: 'unavailable' }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByText('Value := 2;')).toBeVisible();
  });

  it.each(['renamed', 'copied'])('maps exact Git paths through independent preview roots for %s files', async status => {
    const pair = capture(revision(1, 'Before/Plant.ACD'), revision(2, 'After/Plant.ACD'), [stPath]);
    pair.files[0] = { ...pair.files[0], status, oldPath: `Before/Plant.preview/${stPath}` };
    pair.fileDiffs[0] = { ...pair.fileDiffs[0], file: pair.files[0],
      oldRevision: { ...pair.fileDiffs[0].oldRevision, state: 'present', path: pair.files[0].oldPath, content: 'Value := 1;\n' } };
    bridge.capture.mockResolvedValueOnce(pair);
    open(buildMergeReviewDiffRequest({ repoPath: '/repo', filePath: pair.files[0].path, oldPath: pair.files[0].oldPath,
      fileStatus: status, targetRef: 'before', sourceRef: 'after' }));
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledWith(expect.objectContaining({ files: [{ path: stPath, oldPath: stPath, status }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('region', { name: 'Previous version original source' })).toHaveTextContent(pair.files[0].oldPath);
    expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent(pair.files[0].path);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Tasks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Program P / Logic' }));
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await screen.findByRole('region', { name: 'Previous version original source' })).toHaveTextContent(`Before/Plant.preview/${stPath}`);
    expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent(`After/Plant.preview/${stPath}`);
    expect(screen.getByRole('region', { name: 'Previous version original source' })).not.toHaveTextContent('After/Plant.preview/');
  });

  it('does not borrow another root same-relative file for an added physical Git subject', async () => {
    const pair = capture(revision(1, 'Before/Plant.ACD'), revision(2, 'After/Plant.ACD'), [stPath]);
    pair.files[0].status = 'added'; pair.fileDiffs[0].oldRevision.state = 'absent';
    bridge.capture.mockResolvedValueOnce(pair); open(working(pair.files[0].path));
    expect(await screen.findByRole('heading', { name: 'Pretty is unavailable' })).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Structured Text comparison' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('region', { name: 'Previous version original source' })).toHaveTextContent('File absent');
    expect(screen.getByRole('region', { name: 'Previous version original source' })).not.toHaveTextContent('Value := 1;');
  });

  it('keeps an independently healthy ST subject Pretty beside a malformed captured file', async () => {
    const pair = capture(revision(1, undefined, { [brokenPath]: '<Tag Name="Broken" DataType="DINT"/>' }),
      revision(2, undefined, { [brokenPath]: '<Tag' }), [stPath, brokenPath]);
    bridge.capture.mockResolvedValueOnce(pair); const view = open();
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    view.unmount();
    bridge.capture.mockResolvedValueOnce(pair); open(working(pair.files[1].path));
    expect(await screen.findByRole('heading', { name: 'Pretty is unavailable' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByText('<Tag')).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledTimes(2); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('preserves a captured zero-byte body as an empty original instead of absence', async () => {
    bridge.capture.mockResolvedValueOnce(capture(revision(1), revision(2, undefined, { [stPath]: '' }), [stPath]));
    open(); await screen.findByRole('region', { name: 'PLC entry comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const current = screen.getByRole('region', { name: 'Current version original source' });
    expect(await within(current).findByText('Captured empty file.')).toBeVisible();
    expect(within(current).getByRole('button', { name: 'Download current original' })).toBeEnabled();
    expect(current).not.toHaveTextContent('File absent');
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('offers exact invalid UTF-8 originals without silently replacing their bytes with text', async () => {
    const pair = capture();
    const file = pair.newRevision.files.find(file => file.path === stPath)!;
    file.contentBase64 = '/wAB'; file.size = 3;
    pair.fileDiffs[0].newContentBase64 = '/wAB';
    pair.fileDiffs[0].newRevision.state = 'unavailable';
    pair.fileDiffs[0].newRevision.content = '';
    pair.fileDiffs[0].fileDiff.hasError = true;
    bridge.capture.mockResolvedValueOnce(pair);
    open(); await screen.findByRole('region', { name: 'PLC entry comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const current = screen.getByRole('region', { name: 'Current version original source' });
    expect(await within(current).findByText('Download this file to inspect its original bytes.')).toBeVisible();
    expect(within(current).getByRole('button', { name: 'Download current original' })).toBeEnabled();
    expect(current).not.toHaveTextContent('\ufffd');
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('offers delivered non-text originals outside the verified previous context without inventing Pretty', async () => {
    // The same physical current-root path can belong to an older, different source generation.
    const pair = capture(revision(1, 'Before/Plant.ACD'), revision(2, 'After/Plant.ACD'), [stPath]);
    pair.fileDiffs[0].oldRevision.state = 'unavailable';
    pair.fileDiffs[0].oldRevision.content = '';
    pair.fileDiffs[0].oldContentBase64 = '/wAB';
    pair.fileDiffs[0].fileDiff.hasError = true;
    pair.fileDiffs[0].fileDiff.error = 'This source uses an unsupported text encoding.';
    bridge.capture.mockResolvedValueOnce(pair);
    open(working(pair.files[0].path));
    expect(await screen.findByRole('heading', { name: 'Pretty is unavailable' })).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Structured Text comparison' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const previous = screen.getByRole('region', { name: 'Previous version original source' });
    expect(await within(previous).findByText('Download this file to inspect its original bytes.')).toBeVisible();
    expect(within(previous).getByRole('button', { name: 'Download previous original' })).toBeEnabled();
    expect(previous).toHaveTextContent(`After/Plant.preview/${stPath}`);
    expect(previous).not.toHaveTextContent('\ufffd');
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('shows direct sheet and element properties from the scoped FBD result with complete side context', async () => {
    const path = `${contentRoot}/Programs/P/Routines/Blocks.xml`;
    const routine = (changed: boolean) => `<Routine Name="Blocks" Type="FBD"><FBDContent SheetSize="A4" SheetOrientation="Landscape"><Sheet Number="1" Name="${changed ? 'CurrentSheet' : 'PreviousSheet'}"><IRef ID="0" X="10" Y="20" Operand="${changed ? 'NewInput' : 'OldInput'}"/><ORef ID="1" X="100" Y="20" Operand="Value"/><Wire FromID="0" ToID="1"/></Sheet></FBDContent></Routine>`;
    const pair = capture(revision(1, undefined, { [path]: routine(false) }), revision(2, undefined, { [path]: routine(true) }), [path]);
    bridge.capture.mockResolvedValueOnce(pair); open(working(pair.files[0].path));
    const changes = await screen.findByRole('region', { name: 'Direct FBD changes' });
    expect(changes).toHaveTextContent('PreviousSheet'); expect(changes).toHaveTextContent('CurrentSheet');
    expect(changes).toHaveTextContent('OldInput'); expect(changes).toHaveTextContent('NewInput');
    expect(screen.getByRole('region', { name: 'Previous version routine' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Current version routine' })).toBeVisible();

  });

  it('restores the FBD sheet after releasing an inactive detail and keeps it mounted through Raw', async () => {
    const path = `${contentRoot}/Programs/P/Routines/Blocks.xml`;
    const routine = (operand: string) => `<Routine Name="Blocks" Type="FBD"><FBDContent SheetSize="A4" SheetOrientation="Landscape"><Sheet Number="1"><IRef ID="0" X="10" Y="20" Operand="First"/></Sheet><Sheet Number="2"><IRef ID="1" X="10" Y="20" Operand="${operand}"/></Sheet></FBDContent></Routine>`;
    const pair = capture(revision(1, undefined, { [path]: routine('PreviousInput') }),
      revision(2, undefined, { [path]: routine('CurrentInput') }), [path, stPath]);
    bridge.capture.mockResolvedValueOnce(pair); open(working(pair.files[0].path));
    const current = await screen.findByRole('region', { name: 'Current version routine' });
    fireEvent.click(within(current).getByRole('tab', { name: 'Sheet 2' }));
    const diagram = current.querySelector('.fbd-diagram');
    expect(diagram).toHaveAttribute('data-sheet-number', '2');
    selectRoutine();
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toBeVisible();
    expect(current).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Blocks' }), { key: 'Enter' });
    const restored = await screen.findByRole('region', { name: 'Current version routine' });
    const restoredDiagram = restored.querySelector('.fbd-diagram');
    expect(restoredDiagram).not.toBe(diagram);
    expect(restoredDiagram).toHaveAttribute('data-sheet-number', '2');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(restored.querySelector('.fbd-diagram')).toBe(restoredDiagram);
    expect(within(restored).getByRole('tab', { name: 'Sheet 2' })).toHaveAttribute('aria-selected', 'true');
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();
  });

  it('cancels a closed capture and rejects its late completion', async () => {
    let finish!: (value: ReturnType<typeof capture>) => void;
    bridge.capture.mockImplementationOnce(() => Object.assign(new Promise(resolve => { finish = resolve; }), { cancel: bridge.cancel }));
    const view = open(); await waitFor(() => expect(bridge.capture).toHaveBeenCalledOnce()); view.unmount(); expect(bridge.cancel).toHaveBeenCalledOnce();
    await act(async () => finish(capture()));
    expect(prepareBoundedPreviewComparison).not.toHaveBeenCalled();
  });

  it('releases the settled capture before closing an already opened comparison', async () => {
    const view = open(); await screen.findByRole('table', { name: 'Structured Text comparison' });
    view.unmount(); expect(bridge.cancel).not.toHaveBeenCalled();
  });

  it('uses the shared exact edit-body selection without flattening the other captured bodies', async () => {
    // Both bodies belong to this exact physical subject. Separate sidecars remain separate Git subjects.
    const descriptor = (value: number) => `<Routine Name="Logic" Type="ST"><STContent OnlineEditType="Original"><Line Number="0"><![CDATA[OriginalValue := ${value};]]></Line></STContent><STContent OnlineEditType="Pending"><Line Number="0"><![CDATA[PendingValue := 30;]]></Line></STContent></Routine>`;
    const pair = capture(revision(1, undefined, { [routinePath]: descriptor(10) }),
      revision(1, undefined, { [routinePath]: descriptor(20) }), [routinePath]);
    bridge.capture.mockResolvedValueOnce(pair); open(working(pair.files[0].path));
    const table = await screen.findByRole('table', { name: 'Structured Text comparison' });
    const select = screen.getByRole('combobox', { name: 'Routine edit body' });
    expect(select).toHaveValue((screen.getByRole('option', { name: 'Original' }) as HTMLOptionElement).value);
    expect(table).toHaveTextContent('OriginalValue := 10;'); expect(table).toHaveTextContent('OriginalValue := 20;');
    expect(table).not.toHaveTextContent('PendingValue');
    fireEvent.change(select, { target: { value: (screen.getByRole('option', { name: 'Pending' }) as HTMLOptionElement).value } });
    const pending = screen.getByRole('region', { name: 'Program P / Logic comparison' });
    expect(pending).toHaveTextContent('PendingValue := 30;');
    expect(pending).not.toHaveTextContent('OriginalValue');
    expect(within(pending).queryByRole('table', { name: 'Structured Text comparison' })).not.toBeInTheDocument();
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();
  });

  it('shows a retry after capture failure without exposing technical errors or reading another patch', async () => {
    bridge.capture.mockRejectedValueOnce(new Error('fatal: secret repository diagnostic'));
    open(); expect(await screen.findByText(/Cannot load the comparison/)).toBeVisible();
    expect(screen.queryByText(/secret repository diagnostic/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(bridge.capture).toHaveBeenCalledTimes(2); expect(bridge.other).not.toHaveBeenCalled();
  });
  it.each(['added', 'removed'] as const)('shows available contents for a genuinely %s project', async change => {
    const input = capture();
    const added = change === 'added';
    if (added) input.oldRevision = { ...input.oldRevision, state: 'absent', sourceKind: ComparisonSourceKind.ComparisonSourceAbsent, status: 'missing', files: [] };
    else input.newRevision = { ...input.newRevision, state: 'absent', sourceKind: ComparisonSourceKind.ComparisonSourceAbsent, status: 'missing', files: [] };
    for (const record of input.fileDiffs) {
      record.file.status = added ? 'added' : 'deleted';
      record.fileDiff.status = record.file.status;
      const absent = added ? record.oldRevision : record.newRevision;
      absent.state = 'absent'; absent.sourceKind = ComparisonSourceKind.ComparisonSourceAbsent; absent.content = '';
      if (added) record.oldContentBase64 = ''; else record.newContentBase64 = '';
    }
    bridge.capture.mockResolvedValueOnce(input);
    open();
    expect(await screen.findByText(added ? 'Added project' : 'Removed project')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Pretty is unavailable' })).not.toBeInTheDocument();
    const organizer = within(screen.getByRole('navigation', { name: 'Changed project entries' }));
    expect(organizer.getAllByText(added ? 'Added' : 'Removed').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const available = screen.getByRole('region', { name: `${added ? 'Current' : 'Previous'} version original source` });
    expect(await within(available).findByText(added ? 'Value := 2;' : 'Value := 1;')).toBeVisible();
    expect(screen.getByRole('region', { name: `${added ? 'Previous' : 'Current'} version original source` })).toHaveTextContent('File absent');
  });

});
