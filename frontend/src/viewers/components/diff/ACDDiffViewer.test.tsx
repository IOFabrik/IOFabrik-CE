import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareBoundedPreviewComparison, type BoundedPreviewDetail } from 'ladder-visualizer';
import { DiffRenderer } from '../shared/DiffRenderer';
import { ACDComparisonCapture, ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { resolveDiffViewer } from '../../registry/diff-registry';
import { buildChangeRequestDiffRequest, buildCommitDiffRequest, buildMergeReviewDiffRequest, buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { brokenPath, capture, capturedFixturePatch, contentRoot, descriptorPath, revision, routinePath, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { downloadCapturedOriginal } from './captured-download.test-support';
import { moduleConnectionSource, rpiConnection } from './connection-rpi.test-support';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn(), cancel: vi.fn() }));
const layout = vi.hoisted(() => ({ developerModeEnabled: false, theme: 'light' }));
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
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => layout }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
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
  layout.developerModeEnabled = false;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  bridge.capture.mockImplementation(() => Object.assign(Promise.resolve(capture()), { cancel: bridge.cancel }));
});

describe('bounded captured ACD comparison', () => {
  it('compares a changed ST sidecar when its routine descriptor exceeds 10 MiB on both sides', async () => {
    const descriptor = `<Routine Name="Logic" Type="ST"><STContent/><!--${'x'.repeat(10 * 1024 * 1024)}--></Routine>`;
    const side = (value: number) => revision(value, undefined, { [routinePath]: descriptor });
    const pair = ACDComparisonCapture.createFrom(capture(side(1), side(2), [stPath]));
    open({ ...working(), repoPath: null, capture: { kind: 'acd', value: pair } });
    const table = await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 15_000 });
    expect(table).toHaveTextContent('Value := 1;');
    expect(table).toHaveTextContent('Value := 2;');
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledWith(expect.objectContaining({
      resourceLimits: { maxSourceBytes: 150_000_000, maxFiles: 10_000 },
    }));
    expect(bridge.capture).not.toHaveBeenCalled();
  });

  it('uses the normal Pretty and Raw views for a supplied capture', async () => {
    open({ ...working(`Projects/Plant.preview/${stPath}`), repoPath: null,
      capture: { kind: 'acd', value: ACDComparisonCapture.createFrom(capture()) } });
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 10000 })).toHaveTextContent('Value := 2;');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await screen.findByRole('navigation', { name: 'Captured preview files' })).toBeVisible();
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(stPath);
    expect(bridge.capture).not.toHaveBeenCalled();
    expect(bridge.other).not.toHaveBeenCalled();
  });

  it('projects program properties for a supplied review and clears them when switching to an offline fixture', async () => {
    const side = (value: number) => revision(value, undefined, {
      [descriptorPath]: `<Program Name="P" Disabled="${value === 2}"><Description>Version ${value}</Description><Routines/></Program>`,
    });
    const pair = ACDComparisonCapture.createFrom(capture(side(1), side(2), [descriptorPath]));
    const request = { ...working(pair.files[0].path), repoPath: null };
    const view = open({ ...request, capture: { kind: 'acd', value: pair } });
    expect(await screen.findByRole('region', { name: 'Current description' })).toHaveTextContent('Version 2');
    expect(screen.getByRole('region', { name: 'Previous description' })).toHaveTextContent('Version 1');
    view.rerender(<DiffRenderer {...request} capture={{ kind: 'acd', value: pair, readMode: 'bytes' }} />);
    expect(screen.queryByRole('region', { name: 'Current description' })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Pretty is unavailable' })).toBeVisible();
    expect(bridge.capture).not.toHaveBeenCalled();
    expect(bridge.other).not.toHaveBeenCalled();
  });

  it('keeps an explicit Windows physical file ahead of earlier supported project changes', async () => {
    bridge.capture.mockResolvedValueOnce(capture(revision(1), revision(2), [tagPath, stPath]));
    open(working(`Projects/Plant.preview/${stPath}`.replace(/\//g, '\\')));
    await screen.findByRole('navigation', { name: 'Changed project entries' }, { timeout: 10000 });
    expect(await screen.findByRole('tab', { name: 'Logic' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(stPath);
  });

  it.each(['project', 'explicit Logic.st'])('opens the first supported change for %s instead of an earlier source-only file', async route => {
    const source = '<Tag Name="Value" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="1"/></Data></Tag>';
    const pair = capture(revision(1, undefined, { [tagPath]: source }), revision(2, undefined, { [tagPath]: source + '\n' }), [tagPath, stPath]);
    bridge.capture.mockResolvedValueOnce(pair);
    open(working(route === 'project' ? 'Projects/Plant.ACD' : `Projects/Plant.preview/${stPath}`));
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: /^Logic/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps a project with only source changes accessible in Raw without opening unrelated context', async () => {
    const source = '<Tag Name="Value" TagType="Base" DataType="DINT"/>';
    const pair = capture(revision(1, undefined, { [tagPath]: source }), revision(2, undefined, { [tagPath]: source + '\n' }), [tagPath]);
    bridge.capture.mockResolvedValueOnce(pair);
    open(working('Projects/Plant.ACD'));
    expect(await screen.findByRole('heading', { name: 'Pretty is unavailable' })).toBeVisible();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(tagPath);
    expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(new TextEncoder().encode(source + '\n')));
  });

  it.each(['stable', 'changed', 'unsupplied'] as const)('retains selected program description context during a Disabled edit, %s', async mode => {
    const source = (current: boolean) => `<Program Name="P" Disabled="${current}">${mode === 'unsupplied' ? ''
      : `<Description>${mode === 'stable' ? 'Supplied program context' : current ? 'Current program context' : 'Previous program context'}</Description>`}<Routines/></Program>`;
    const pair = capture(revision(1, undefined, { [descriptorPath]: source(false) }),
      revision(2, undefined, { [descriptorPath]: source(true) }), [descriptorPath]);
    bridge.capture.mockResolvedValueOnce(pair);
    open(working(pair.files[0].path));
    await screen.findByRole('region', { name: 'Captured PLC comparison details' }, { timeout: 10000 });
    if (mode === 'unsupplied') {
      expect(screen.queryByRole('region', { name: 'Previous description' })).not.toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Current description' })).not.toBeInTheDocument();
    } else {
      for (const side of ['Previous', 'Current']) {
        const description = await screen.findByRole('region', { name: `${side} description` });
        expect(description).toHaveTextContent(mode === 'stable' ? 'Supplied program context' : `${side} program context`);
        if (mode === 'stable') expect(description.querySelector('[class*="added"], [class*="removed"]')).not.toBeInTheDocument();
      }
    }
    expect(bridge.capture).toHaveBeenCalledOnce();
    expect(bridge.other).not.toHaveBeenCalled();
  });

  it.each([false, true])('shows each captured module port in its own revision, changed=%s', async changed => {
    layout.developerModeEnabled = changed;
    const path = `${contentRoot}/Modules/Bridge.xml`;
    const port = (id: string, type: string, address: string, upstream: string) =>
      `<Port Id="${id}" Type="${type}" Address="${address}" Upstream="${upstream}"/>`;
    const module = (ports: string) => `<Module Name="Bridge" CatalogNumber="1756-CNB" ParentModule="Local" ParentModPortId="1"><Ports>${ports}</Ports></Module>`;
    const previous = module(port('1', 'ICP', '1', 'true') + port('2', 'ControlNet', '5', 'false'));
    const current = changed ? module(port('2', 'ControlNet', '15', 'false') + port('1', 'ICP', '1', 'true')) : previous;
    const pair = capture(revision(1, undefined, { [path]: previous }), revision(2, undefined, { [path]: current }), changed ? [path] : [stPath]);
    bridge.capture.mockResolvedValueOnce(pair);
    open(working(pair.files[0].path));
    const search = await screen.findByRole('textbox', { name: 'Find changed entry' });
    if (!changed) fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
    fireEvent.change(search, { target: { value: 'Bridge' } });
    fireEvent.click(await screen.findByRole('button', { name: /1756-CNB Bridge/ }));
    for (const [side, address] of [['Previous version', '5'], ['Current version', changed ? '15' : '5']]) {
      const ports = within(await screen.findByRole('region', { name: `${side} module ports` }));
      const selected = within(ports.getByRole('region', { name: `${side} Port 2 exported properties` }));
      for (const row of ['Id 2', 'Type ControlNet', `Address ${address}`, 'Upstream false'])
        expect(selected.getByRole('row', { name: row })).toBeVisible();
      expect(selected.getByText(path)).toBeVisible();
      expect(selected.queryByText(/\/Module\[1\]/)).not.toBeInTheDocument();
      expect(within(ports.getByRole('region', { name: `${side} Port 1 exported properties` })).getByRole('row', { name: 'Address 1' })).toBeVisible();
    }
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    if (changed) {
      expect(screen.getByRole('button', { name: 'Download current original' }).parentElement).toHaveTextContent(path);
      expect(Array.from(await downloadCapturedOriginal('previous'))).toEqual(Array.from(new TextEncoder().encode(previous)));
      expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(new TextEncoder().encode(current)));
    } else {
      expect(screen.getByRole('button', { name: 'Raw' })).toHaveAttribute('aria-pressed', 'true');
    }
    expect(bridge.capture).toHaveBeenCalledOnce();
    expect(bridge.other).not.toHaveBeenCalled();
  });

  it('opens captured connection RPI once with both values and preserves each exact original', async () => {
    const path = `${contentRoot}/Modules/Device.xml`;
    const previous = moduleConnectionSource(rpiConnection(11111));
    const current = moduleConnectionSource(rpiConnection(22222));
    bridge.capture.mockImplementation(() => Object.assign(Promise.resolve(capture(
      revision(1, undefined, { [path]: previous }), revision(2, undefined, { [path]: current }), [path],
    )), { cancel: bridge.cancel }));
    open(working(`Projects/Plant.preview/${path}`));
    const comparison = within(await screen.findByRole('region', { name: 'Connection RPI comparison' }, { timeout: 10000 }));
    expect(comparison.getByRole('table', { name: 'Previous version connections' })).toHaveTextContent('11,111 microseconds');
    expect(comparison.getByRole('table', { name: 'Current version connections' })).toHaveTextContent('22,222 microseconds');
    expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(Array.from(await downloadCapturedOriginal('previous'))).toEqual(Array.from(new TextEncoder().encode(previous)));
    expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(new TextEncoder().encode(current)));
    expect(bridge.capture).toHaveBeenCalledOnce();
    expect(bridge.other).not.toHaveBeenCalled();
  });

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
  });

  it('shows fatal parser errors outside Developer Mode and preserves original sources', async () => {
    const path = `${contentRoot}/Tags/OverBudget.xml`;
    const body = (value: number) => `<Tag Name="OverBudget" DataType="DINT"><Data>${'<Element/>'.repeat(300_001)}<Value>${value}</Value></Data></Tag>`;
    const pair = capture(revision(1, undefined, { [path]: body(1) }), revision(2, undefined, { [path]: body(2) }), [path]);
    bridge.capture.mockResolvedValueOnce(pair);
    open(working(pair.files[0].path));
    const previous = await screen.findByRole('region', { name: 'Previous version parser errors' });
    expect(within(previous).getByText('XML_NODE_LIMIT_EXCEEDED')).toBeVisible();
    expect(previous).toHaveTextContent(/300,000.*element|element.*300,000/);
    expect(within(previous).getByText(path)).toBeVisible();
    // The shared detail job stops at the actual previous-side failure. It must not
    // manufacture a duplicate current-side error for work that was never reached.
    expect(screen.queryByRole('region', { name: 'Current version parser errors' })).not.toBeInTheDocument();
    expect(screen.queryByText('No supported direct field changes.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await screen.findByRole('group', { name: 'Previous original' })).toHaveTextContent('OverBudget');
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent('OverBudget');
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
    expect(await screen.findByRole('group', { name: 'Current original' })).toHaveTextContent('Projects/Plant.preview/' + stPath);
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();
  });

  it('keeps Raw on captured changed files after an unchanged context detail exceeds its parsing limit', async () => {
    const path = `${contentRoot}/Tags/HugeContext.xml`;
    const source = `<Tag Name="HugeContext" TagType="Base" DataType="DINT"><Data>${'<Element/>'.repeat(300_001)}<Value>42</Value></Data></Tag>`;
    const pair = capture(revision(1, undefined, { [path]: source }), revision(2, undefined, { [path]: source }), [stPath]);
    bridge.capture.mockResolvedValueOnce(pair); open();
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
    await selectControllerTag('HugeContext');
    expect(await screen.findByRole('region', { name: 'Previous version parser errors' }))
      .toHaveTextContent('XML_NODE_LIMIT_EXCEEDED');
    expect(screen.queryByRole('table', { name: 'Declaration changes' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent('Projects/Plant.preview/' + stPath);
    expect(within(screen.getByRole('navigation', { name: 'Captured preview files' })).queryByRole('button', { name: /HugeContext/ })).not.toBeInTheDocument();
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
    expect(await within(screen.getByRole('region', { name: 'Captured file comparison' })).findByText('Previous authored note')).toBeVisible();
    expect(await within(screen.getByRole('region', { name: 'Captured file comparison' })).findByText('Current authored note')).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('keeps each physical file scoped when its descriptor and sidecar change together', async () => {
    const descriptor = (description: string) => `<Routine Name="Logic" Type="ST"><Description><![CDATA[${description}]]></Description><STContent/></Routine>`;
    const pair = capture(revision(1, undefined, { [routinePath]: descriptor('Previous description') }),
      revision(2, undefined, { [routinePath]: descriptor('Current description') }), [routinePath, stPath]);
    const request = working(pair.files[0].path);
    bridge.capture.mockResolvedValueOnce(pair);
    const view = open(request);
    const entry = await screen.findByRole('region', { name: 'PLC entry comparison' });
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    expect(screen.queryByText('Properties', { selector: 'summary' })).not.toBeInTheDocument();
    layout.developerModeEnabled = true;
    view.rerender(<DiffRenderer {...request} loadingLabel="Loading comparison…" />);
    fireEvent.click(await screen.findByText('Properties', { selector: 'summary' }));
    await waitFor(() => {
      expect(entry).toHaveTextContent('Previous description');
      expect(entry).toHaveTextContent('Current description');
    });
    expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const original = screen.getByRole('region', { name: 'Captured file comparison' });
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
    expect(await within(screen.getByRole('region', { name: 'Captured file comparison' })).findByText('Value := 1;')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Captured file comparison' })).getByText('Value := 2;')).toBeVisible();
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
    await screen.findByRole('table', { name: 'Member changes' });
    expect(screen.getByRole('tab', { name: 'Controller Tags' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('/repo/Projects/Plant.ACD')).toBeVisible();
    const refs = surface === 'working' ? { kind: 'working', oldRef: '', newRef: '' }
      : surface === 'history' ? { kind: 'commit', oldRef: 'parent', newRef: 'tip' }
        : surface === 'merge' ? { kind: 'refs', oldRef: 'target', newRef: 'source' } : { kind: 'refs', oldRef: 'base', newRef: 'head' };
    expect(bridge.capture).toHaveBeenCalledWith('/repo', { ...refs, path: 'Projects/Plant.ACD', oldPath: '', status: 'modified', watchLeaseId: 'fixture-watch' });
    expect(bridge.other).not.toHaveBeenCalled();
  });

  it.each(['merged', 'invalid', 'stale'])('opens Pretty for merged files and refuses other unverified files: %s', async status => {
    const pair = ACDComparisonCapture.createFrom(capture(revision(1), { ...revision(2), status }, [stPath]));
    open({ ...working(), repoPath: null, capture: { kind: 'acd', value: pair } });
    if (status === 'merged') {
      expect(await screen.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Value := 2;');
    } else {
      expect(await screen.findByRole('button', { name: 'View Raw Diff' })).toBeVisible();
      expect(screen.getByText(/^Current version:/)).toBeVisible();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    }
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
    expect(await within(screen.getByRole('region', { name: 'Captured file comparison' })).findByText('Value := 2;')).toBeVisible();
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
    expect(screen.getByRole('group', { name: 'Previous original' })).toHaveTextContent(pair.files[0].oldPath);
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(pair.files[0].path);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Tasks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Program P / Logic' }));
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await screen.findByRole('group', { name: 'Previous original' })).toHaveTextContent(`Before/Plant.preview/${stPath}`);
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(`After/Plant.preview/${stPath}`);
    expect(screen.getByRole('group', { name: 'Previous original' })).not.toHaveTextContent('After/Plant.preview/');
  });

  /** A project that moved from Before to After, with the records Git gives for the preview files of both versions. */
  const movedCapture = (previous: ReturnType<typeof revision>, current: ReturnType<typeof revision>) => {
    const paths = (side: typeof previous) => side.files.map(file => file.path).filter(path => path.startsWith(contentRoot));
    const removed = paths(previous).filter(path => !paths(current).includes(path));
    const pair = capture(previous, current, [...paths(current), ...removed]);
    pair.fileDiffs.forEach((record, position) => {
      const path = [...paths(current), ...removed][position];
      const oldFile = `${previous.previewPath}/${path}`, newFile = `${current.previewPath}/${path}`;
      const original = previous.files.find(file => file.path === path);
      if (removed.includes(path)) Object.assign(record.file, { path: oldFile, status: 'deleted' });
      else Object.assign(record.file, original ? { status: 'renamed', oldPath: oldFile } : { status: 'added' });
      Object.assign(record.fileDiff, record.file);
      record.newRevision.path = record.file.path;
      record.oldRevision = { ...record.oldRevision, path: original ? oldFile : newFile, state: original ? 'present' : 'absent',
        content: original ? Buffer.from(original.contentBase64, 'base64').toString('utf8') : '' };
    });
    return pair;
  };
  const openMoved = (pair: ReturnType<typeof capture>) => {
    bridge.capture.mockResolvedValueOnce(pair);
    open(buildCommitDiffRequest({ repoPath: '/repo', filePath: 'After/Plant.ACD', oldPath: 'Before/Plant.ACD', fileStatus: 'renamed', commitHash: 'tip', parentHash: 'parent' }));
  };

  it('shows a project that only moved without reporting changes', async () => {
    openMoved(movedCapture(revision(1, 'Before/Plant.ACD'), revision(1, 'After/Plant.ACD')));
    expect(await screen.findByRole('button', { name: 'Show unchanged context' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Pretty is unavailable' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^(Added|Removed|Modified)$/)).not.toBeInTheDocument();
  });

  it.each(['Added', 'Removed'])('reports a tag that was %s when the project moved', async label => {
    const extra = { [`${contentRoot}/Tags/Extra.xml`]: '<Tag Name="Extra" TagType="Base" DataType="DINT"/>' };
    openMoved(movedCapture(revision(1, 'Before/Plant.ACD', label === 'Removed' ? extra : {}), revision(1, 'After/Plant.ACD', label === 'Added' ? extra : {})));
    await screen.findByRole('button', { name: 'Show unchanged context' });
    await selectControllerTag('Extra');
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(screen.queryByText(/paths do not belong to both/)).not.toBeInTheDocument();
  });

  it.each([1, 2])('compares a moved project with its own files when Git pairs them with a twin project (value %i)', async value => {
    const pair = movedCapture(revision(1, 'Before/Plant.ACD'), revision(value, 'After/Plant.ACD'));
    pair.fileDiffs = pair.fileDiffs.flatMap(record => {
      const twin = (path: string) => path.replace('Plant.preview', 'Twin.preview');
      const { oldPath, path } = record.file;
      return [{ ...record, file: { ...record.file, oldPath: twin(oldPath) }, oldRevision: { ...record.oldRevision, path: twin(oldPath) } },
        { ...record, file: { ...record.file, path: twin(path) }, newRevision: { ...record.newRevision, path: twin(path) } }];
    });
    openMoved(pair);
    expect(await screen.findByRole('button', { name: 'Show unchanged context' })).toBeVisible();
    if (value === 1) { expect(screen.queryByText(/^(Added|Removed|Modified)$/)).not.toBeInTheDocument(); return; }
    selectRoutine();
    const table = await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(table).toHaveTextContent('Value := 1;'); expect(table).toHaveTextContent('Value := 2;');
    expect(screen.queryByText(/^(Added|Removed)$/)).not.toBeInTheDocument();
  });

  it('explains two unavailable previews of a moved project', async () => {
    const pair = movedCapture(revision(1, 'Before/Plant.ACD', { [brokenPath]: '<Tag/>' }), revision(1, 'After/Plant.ACD'));
    const deleted = pair.fileDiffs[pair.fileDiffs.length - 1], path = `After/Plant.preview/${brokenPath}`;
    pair.fileDiffs.push({ ...deleted, file: { ...deleted.file, path, status: 'added' },
      oldRevision: { ...deleted.newRevision, path }, newRevision: { ...deleted.oldRevision, path } });
    for (const side of [pair.oldRevision, pair.newRevision]) Object.assign(side, { status: 'invalid', files: [] });
    openMoved(pair);
    expect(await screen.findByText(/Previous version:.*do not match the manifest/)).toBeVisible();
    expect(screen.getByText(/Current version:.*do not match the manifest/)).toBeVisible();
  });

  it('compares a file of a moved project that Git reports as added, and keeps the Git record in Raw', async () => {
    const pair = capture(revision(1, 'Before/Plant.ACD'), revision(2, 'After/Plant.ACD'), [stPath]);
    pair.files[0].status = 'added'; pair.fileDiffs[0].oldRevision.state = 'absent';
    bridge.capture.mockResolvedValueOnce(pair); open(working(pair.files[0].path));
    const table = await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(table).toHaveTextContent('Value := 1;'); expect(table).toHaveTextContent('Value := 2;');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('group', { name: 'Previous original' })).toHaveTextContent('Absent in this version');
    expect(screen.getByRole('group', { name: 'Previous original' })).not.toHaveTextContent('Value := 1;');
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
    expect(await within(screen.getByRole('region', { name: 'Captured file comparison' })).findByText('<Tag')).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledTimes(2); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('preserves a captured zero-byte body as an empty original instead of absence', async () => {
    bridge.capture.mockResolvedValueOnce(capture(revision(1), revision(2, undefined, { [stPath]: '' }), [stPath]));
    open(); await screen.findByRole('region', { name: 'PLC entry comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const current = screen.getByRole('group', { name: 'Current original' });
    expect(await within(current).findByText('Captured empty file')).toBeVisible();
    expect(within(current).getByRole('button', { name: 'Download current original' })).toBeEnabled();
    expect(current).not.toHaveTextContent('Absent in this version');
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
    const current = screen.getByRole('group', { name: 'Current original' });
    expect(await within(current).findByText('Captured original')).toBeVisible();
    expect(within(current).getByRole('button', { name: 'Download current original' })).toBeEnabled();
    expect(current).not.toHaveTextContent('\ufffd');
    expect(await downloadCapturedOriginal('current')).toEqual(Uint8Array.from([255, 0, 1]));
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('compares a moved project although another project was at its new path, and offers that original in Raw', async () => {
    // The same physical current-root path can belong to an older, different source generation.
    const pair = capture(revision(1, 'Before/Plant.ACD'), revision(2, 'After/Plant.ACD'), [stPath]);
    pair.fileDiffs[0].oldRevision.state = 'unavailable';
    pair.fileDiffs[0].oldRevision.content = '';
    pair.fileDiffs[0].oldContentBase64 = '/wAB';
    pair.fileDiffs[0].fileDiff.hasError = true;
    pair.fileDiffs[0].fileDiff.error = 'This source uses an unsupported text encoding.';
    bridge.capture.mockResolvedValueOnce(pair);
    open(working(pair.files[0].path));
    const table = await screen.findByRole('table', { name: 'Structured Text comparison' });
    expect(table).toHaveTextContent('Value := 1;'); expect(table).toHaveTextContent('Value := 2;');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const previous = screen.getByRole('group', { name: 'Previous original' });
    expect(await within(previous).findByText('Captured original')).toBeVisible();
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
  it('opens Raw directly before any selected Pretty model finishes loading', async () => {
    vi.mocked(prepareBoundedPreviewComparison).mockImplementationOnce(async options => {
      const actual = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
      const comparison = await actual.prepareBoundedPreviewComparison(options);
      return { ...comparison, resolve: () => new Promise<BoundedPreviewDetail>(() => {}) };
    });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const raw = await screen.findByRole('region', { name: 'Captured file comparison' });
    expect(raw).toHaveTextContent('Value := 1;'); expect(raw).toHaveTextContent('Value := 2;');
    expect(screen.queryByText('Loading captured source counterparts…')).not.toBeInTheDocument();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('preserves independent Raw selection when Pretty chooses another PLC entry', async () => {
    open();
    await screen.findByRole('table', { name: 'Structured Text comparison' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select captured file Projects/Plant.preview/' + tagPath }));
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(tagPath);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    await selectControllerTag('Value');
    selectRoutine();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(tagPath);
    expect(screen.getByRole('button', { name: 'Select captured file Projects/Plant.preview/' + tagPath })).toHaveAttribute('aria-pressed', 'true');
  });

  it('uses explicit View Raw Diff recovery to select a failed Pretty file', async () => {
    const input = capture(revision(1, undefined, { [brokenPath]: '<Tag Name="Broken"/>' }),
      revision(2, undefined, { [brokenPath]: '<Tag' }), [stPath, brokenPath]);
    bridge.capture.mockResolvedValueOnce(input);
    open(working(input.files[1].path));
    await screen.findByRole('heading', { name: 'Pretty is unavailable' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select captured file Projects/Plant.preview/' + stPath }));
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.click(await screen.findByRole('button', { name: 'View Raw Diff' }));
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(brokenPath);
    expect(screen.getByRole('button', { name: 'Select captured file Projects/Plant.preview/' + brokenPath })).toHaveAttribute('aria-pressed', 'true');
    expect(bridge.other).not.toHaveBeenCalled();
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
      record.fileDiff.rawDiff = capturedFixturePatch(record.oldRevision.content, record.newRevision.content, record.file.path);
    }
    bridge.capture.mockResolvedValueOnce(input);
    open();
    expect(await screen.findByText(added ? 'Added project' : 'Removed project')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Pretty is unavailable' })).not.toBeInTheDocument();
    const organizer = within(screen.getByRole('navigation', { name: 'Changed project entries' }));
    expect(organizer.getAllByText(added ? 'Added' : 'Removed').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const available = screen.getByRole('region', { name: 'Captured file comparison' });
    expect(await within(available).findByText(added ? 'Value := 2;' : 'Value := 1;')).toBeVisible();
    expect(available).not.toHaveTextContent(added ? 'Value := 1;' : 'Value := 2;');
    const absent = screen.getByRole('group', { name: `${added ? 'Previous' : 'Current'} original` });
    expect(absent).toHaveTextContent('Absent in this version');
    expect(within(absent).getByRole('button', { name: /Download/ })).toBeDisabled();
    expect(Array.from(await downloadCapturedOriginal(added ? 'current' : 'previous'))).toEqual(Array.from(new TextEncoder().encode(added ? 'Value := 2;\n' : 'Value := 1;\n')));
  });

});
