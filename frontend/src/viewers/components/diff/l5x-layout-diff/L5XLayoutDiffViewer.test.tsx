import { readFileSync } from 'node:fs';
import { useCallback, useState, type ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { diffDocuments, type DocumentDiff } from 'ladder-visualizer';
import type { DiffSide } from '../../../registry/diff-registry';
import { loadTextSide } from '../diff-side-loaders';
import L5XLayoutDiffViewer, { clearL5XLayoutDiffCache } from './L5XLayoutDiffViewer';
import { clearCachedL5XDiffTabState } from './useDiffTabs';
import L5XModeViewer from '../../shared/L5XModeViewer';
import { DocumentComparisonStatus } from './DocumentComparisonStatus';

const layout = vi.hoisted(() => ({ theme: 'light', developerModeEnabled: true }));
vi.mock('../../../../context/LayoutContext', () => ({ useLayout: () => layout }));
vi.mock('../diff-side-loaders', async importOriginal => ({
  ...await importOriginal<typeof import('../diff-side-loaders')>(), loadTextSide: vi.fn(),
}));
vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return { ...actual, diffDocuments: vi.fn(actual.diffDocuments) };
});
vi.mock('./RoutineDiffInspector', () => ({
  RoutineDiffInspector: ({ entity }: { entity: { newRoutine?: { rungs: Array<{ raw: string }> }; oldRoutine?: { rungs: Array<{ raw: string }> } } }) =>
    <div>{(entity.newRoutine ?? entity.oldRoutine)?.rungs[0]?.raw}</div>,
}));
vi.mock('../../shared/L5XProjectOrganizer', () => ({ default: () => <div>Changed items</div> }));

const fixture = (name: string) => readFileSync(`src/viewers/components/shared/__fixtures__/l5x/${name}.L5X`, 'utf8');
const source = fixture('controller-rll-v35');
const oldSide: DiffSide = { kind: 'ref', ref: 'before', path: 'Main.L5X' };
const newSide: DiffSide = { kind: 'working', absolutePath: '/repo/Main.L5X', path: 'Main.L5X' };
const props = { repoPath: '/repo', filePath: 'Main.L5X', oldSide, newSide, fileStatus: 'modified' };
const notices = (label: string) => screen.getByRole('region', { name: `${label} parser status` });

function DiffViewer(props: ComponentProps<typeof L5XLayoutDiffViewer>): JSX.Element {
  const [comparison, setComparison] = useState<DocumentDiff | null>(null);
  const [retry, setRetry] = useState(0);
  const onComparison = useCallback((next: DocumentDiff | null) => setComparison(next), []);
  return <L5XModeViewer filePath={props.filePath} raw={<p>Raw comparison</p>}
    footerContent={comparison && <DocumentComparisonStatus comparison={comparison} onRetry={() => setRetry(value => value + 1)} />}
    pretty={(_onShowRaw, onParserNoticesChange) => (
      <L5XLayoutDiffViewer {...props} reloadToken={(props.reloadToken ?? 0) + retry} onComparison={onComparison} onParserNoticesChange={onParserNoticesChange} />
    )} />;
}

function expectNoticeSummary(label: string): void {
  expect(within(notices(label)).getByText(new RegExp(`${label}: \\d+ parser notices?`))).toBeInTheDocument();
}

describe('L5X document diff loading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    layout.developerModeEnabled = true;
    clearL5XLayoutDiffCache();
    clearCachedL5XDiffTabState('/repo|Main.L5X');
    vi.mocked(loadTextSide).mockResolvedValue(source);
  });

  it('keeps each side’s diagnostics and source locations separate, and does not compare a failed side', async () => {
    vi.mocked(loadTextSide)
      .mockResolvedValueOnce(fixture('document-envelope-v35'))
      .mockResolvedValueOnce(fixture('malformed-truncated-v35'));
    render(<DiffViewer {...props} />);
    await screen.findByText(/A structured comparison is unavailable/);
    await screen.findByRole('region', { name: 'Previous version parser status' });
    expectNoticeSummary('Previous version');
    expectNoticeSummary('Current version');
    expect(notices('Previous version')).not.toHaveTextContent('Error:');
    expect(notices('Current version')).toHaveTextContent('Error:');
    expect(notices('Current version')).toHaveTextContent(/Line \d+, column \d+/);
    expect(vi.mocked(diffDocuments).mock.results[0].value.typed).toBeUndefined();
    expect(screen.queryByText('Some content is available only in Raw')).not.toBeInTheDocument();
    expect(screen.queryByText('Cannot parse L5X file')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'View Raw' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(screen.getByText('Raw comparison')).toBeInTheDocument();
  });

  it.each(['added', 'deleted'])('represents the absent side of a %s file without reading or parsing it', async status => {
    const missing: DiffSide = { kind: 'missing', path: 'Main.L5X' };
    render(<DiffViewer {...props} fileStatus={status}
      oldSide={status === 'added' ? missing : oldSide} newSide={status === 'deleted' ? missing : newSide} />);
    await screen.findByText('Changed items');
    expect(screen.queryByRole('region', { name: `${status === 'added' ? 'Previous version' : 'Current version'} parser status` })).not.toBeInTheDocument();
    expect(screen.queryByText('File absent')).not.toBeInTheDocument();
    expect(loadTextSide).toHaveBeenCalledTimes(1);
    expect(diffDocuments).toHaveBeenCalledOnce();
    const [before, after] = vi.mocked(diffDocuments).mock.calls[0];
    expect((status === 'added' ? before : after).state).toBe('absent');
    expect((status === 'added' ? after : before).state).toBe('present');
    expect(vi.mocked(diffDocuments).mock.results[0].value.typed?.programs.length).toBeGreaterThan(0);
  });

  it('retains encoded targets in each cached result and avoids a misleading empty comparison', async () => {
    vi.mocked(loadTextSide).mockResolvedValue(fixture('document-encoded-v35'));
    const view = render(<DiffViewer {...props} />);
    await screen.findByText(/A structured comparison is unavailable/);
    expectNoticeSummary('Previous version');
    expect(notices('Previous version')).toHaveTextContent('Notice:');
    expectNoticeSummary('Current version');
    view.unmount();
    render(<DiffViewer {...props} />);
    await screen.findByText(/A structured comparison is unavailable/);
    expect(loadTextSide).toHaveBeenCalledTimes(2);
    expect(diffDocuments).toHaveBeenCalledOnce();
    expect(vi.mocked(diffDocuments).mock.results[0].value.typed).toBeUndefined();
  });

  it('shows parser notices only while Developer Mode is enabled without reloading the comparison', async () => {
    layout.developerModeEnabled = false;
    vi.mocked(loadTextSide).mockResolvedValue(fixture('document-encoded-v35'));
    const view = render(<DiffViewer {...props} />);
    await screen.findByText(/A structured comparison is unavailable/);
    expect(screen.queryByRole('region', { name: 'Previous version parser status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Current version parser status' })).not.toBeInTheDocument();
    expect(screen.queryByText(/parser notices?/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View Raw' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'report observed bugs here' })).toBeInTheDocument();

    layout.developerModeEnabled = true;
    view.rerender(<DiffViewer {...props} />);
    await waitFor(() => expectNoticeSummary('Previous version'));
    expectNoticeSummary('Current version');

    layout.developerModeEnabled = false;
    view.rerender(<DiffViewer {...props} />);
    expect(screen.queryByRole('region', { name: 'Previous version parser status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Current version parser status' })).not.toBeInTheDocument();
    expect(loadTextSide).toHaveBeenCalledTimes(2);
    expect(diffDocuments).toHaveBeenCalledOnce();
  });

  it('reloads both sides and preserves the active routine selection', async () => {
    const changed = source.replace('OTE(ProgramReady)', 'OTE(UpdatedOutput)');
    vi.mocked(loadTextSide).mockResolvedValueOnce(source).mockResolvedValueOnce(changed);
    const view = render(<DiffViewer {...props} />);
    await screen.findByText(/OTE\(UpdatedOutput\)/);
    const revised = source.replace('OTE(ProgramReady)', 'OTE(ReloadedOutput)');
    vi.mocked(loadTextSide).mockResolvedValueOnce(source).mockResolvedValueOnce(revised);
    view.rerender(<DiffViewer {...props} reloadToken={1} />);
    await screen.findByText(/OTE\(ReloadedOutput\)/);
    expect(loadTextSide).toHaveBeenCalledTimes(4);
    expect(diffDocuments).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/OTE\(UpdatedOutput\)/)).not.toBeInTheDocument();
  });

  it('reuses the previous document across comparisons without borrowing its datatype catalog', async () => {
    vi.mocked(loadTextSide).mockResolvedValueOnce(fixture('datatype-v35')).mockResolvedValueOnce(source);
    const view = render(<DiffViewer {...props} />);
    await screen.findByText('Changed items');
    view.unmount();
    vi.mocked(loadTextSide).mockResolvedValueOnce(fixture('document-envelope-v35'));
    render(<DiffViewer {...props} newSide={{ kind: 'ref', ref: 'after', path: 'Main.L5X' }} />);
    await waitFor(() => expect(diffDocuments).toHaveBeenCalledTimes(2));
    expect(loadTextSide).toHaveBeenCalledTimes(3);
    const result = vi.mocked(diffDocuments).mock.results[1].value;
    expect(result.typed?.dataTypes.length).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: 'Previous version parser status' })?.textContent ?? '').not.toContain('FixtureOwner');
    expectNoticeSummary('Current version');
  });

  it('drops a stale pending comparison when the request changes', async () => {
    let resolveOld!: (content: string) => void;
    vi.mocked(loadTextSide).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const view = render(<DiffViewer {...props} />);
    view.rerender(<DiffViewer {...props} oldSide={{ ...oldSide, ref: 'different' } as DiffSide} />);
    await screen.findByText(/No changes in supported comparisons/);
    await act(async () => resolveOld(fixture('malformed-truncated-v35')));
    expect(diffDocuments).toHaveBeenCalledOnce();
    expect(screen.queryByRole('region', { name: 'Previous version parser status' })?.textContent ?? '').not.toContain('Error:');
    expect(screen.queryByText('Supported content loaded')).not.toBeInTheDocument();
    expect(screen.queryByText('Cannot parse L5X file')).not.toBeInTheDocument();
  });

  it('keeps a failed formerly present read unavailable rather than fabricating a deletion', async () => {
    vi.mocked(loadTextSide).mockResolvedValueOnce(null).mockResolvedValueOnce(fixture('document-envelope-v35'));
    render(<DiffViewer {...props} />);
    await screen.findByText(/A structured comparison is unavailable/);
    expect(screen.queryByRole('region', { name: 'Previous version parser status' })).not.toBeInTheDocument();
    expectNoticeSummary('Current version');
    const result = vi.mocked(diffDocuments).mock.results[0].value;
    expect(result.typed).toBeUndefined();
    expect(result.oldRevision.state).toBe('unavailable');
    expect(screen.getByRole('region', { name: 'Comparison coverage' })).toHaveTextContent('Original source comparison is unavailable');
  });

  it('shows a recovery message for read errors and retries the same comparison', async () => {
    vi.mocked(loadTextSide).mockRejectedValueOnce(new Error('fatal: raw backend failure'));
    render(<DiffViewer {...props} />);
    await screen.findByText(/A structured comparison is unavailable/);
    expect(screen.queryByText(/raw backend failure/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(/No changes in supported comparisons/);
    expect(loadTextSide).toHaveBeenLastCalledWith('/repo', newSide);
  });
});
