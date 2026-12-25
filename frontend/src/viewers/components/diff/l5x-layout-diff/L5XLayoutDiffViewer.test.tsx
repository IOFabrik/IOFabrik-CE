import { readFileSync } from 'node:fs';
import { useMemo } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { diffDocuments, type DocumentRevisionInput } from 'ladder-visualizer';
import L5XLayoutDiffViewer from './L5XLayoutDiffViewer';
import { clearCachedL5XDiffTabState } from './useDiffTabs';
import PlcModeViewer from '../../shared/PlcModeViewer';
import { DocumentComparisonStatus } from './DocumentComparisonStatus';

const layout = vi.hoisted(() => ({ developerModeEnabled: true, listeners: new Set<() => void>() }));
vi.mock('../../../../context/LayoutContext', async () => {
  const { useSyncExternalStore } = await import('react');
  return { useLayout: () => ({ theme: 'light', developerModeEnabled: useSyncExternalStore(
    listener => { layout.listeners.add(listener); return () => layout.listeners.delete(listener); },
    () => layout.developerModeEnabled) }) };
});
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
const present = (source: string): DocumentRevisionInput => ({ state: 'present', source });
const inputs = (previous = source, current = previous) => ({ oldInput: present(previous), newInput: present(current) });
const props = { repoPath: '/repo', filePath: 'Main.L5X', fileStatus: 'modified' };
const notices = (label: string) => screen.getByRole('region', { name: `${label} parser status` });

function DiffViewer(props: { oldInput: DocumentRevisionInput; newInput: DocumentRevisionInput; filePath: string; fileStatus?: string; repoPath?: string }): JSX.Element {
  const comparison = useMemo(() => diffDocuments(props.oldInput, props.newInput), [props.oldInput, props.newInput]);
  return <PlcModeViewer filePath={props.filePath} raw={<p>Raw comparison</p>}
    footerContent={<DocumentComparisonStatus comparison={comparison} />}
    pretty={(_onShowRaw, onParserNoticesChange) => (
      <L5XLayoutDiffViewer comparison={comparison} captureIdentity={JSON.stringify([props.oldInput, props.newInput])}
        onParserNoticesChange={onParserNoticesChange} />
    )} />;
}

function expectNoticeSummary(label: string): void {
  expect(within(notices(label)).getByText(new RegExp(`${label}: \\d+ parser notices?`))).toBeInTheDocument();
}

describe('L5X captured document comparison', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    layout.developerModeEnabled = true;
    clearCachedL5XDiffTabState('/repo|Main.L5X');
  });

  it('keeps each side’s diagnostics and original locations separate without comparing a failed side', async () => {
    render(<DiffViewer {...props} {...inputs(fixture('document-envelope-v35'), fixture('malformed-truncated-v35'))} />);
    await screen.findByText(/A structured comparison is unavailable/);
    expectNoticeSummary('Previous version');
    expectNoticeSummary('Current version');
    expect(notices('Previous version')).not.toHaveTextContent('Error:');
    expect(notices('Current version')).toHaveTextContent('Error:');
    expect(notices('Current version')).toHaveTextContent(/Line \d+, column \d+/);
    expect(vi.mocked(diffDocuments).mock.results[0].value.typed).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(screen.getByText('Raw comparison')).toBeInTheDocument();
  });

  it.each(['added', 'deleted'])('compares only proven absence for a %s file', async status => {
    render(<DiffViewer {...props} fileStatus={status}
      oldInput={status === 'added' ? { state: 'absent' } : present(source)}
      newInput={status === 'deleted' ? { state: 'absent' } : present(source)} />);
    await screen.findByText('Changed items');
    expect(screen.queryByRole('region', { name: `${status === 'added' ? 'Previous version' : 'Current version'} parser status` })).not.toBeInTheDocument();
    expect(diffDocuments).toHaveBeenCalledOnce();
    const [before, after] = vi.mocked(diffDocuments).mock.calls[0];
    expect((status === 'added' ? before : after).state).toBe('absent');
    expect((status === 'added' ? after : before).state).toBe('present');
    expect(vi.mocked(diffDocuments).mock.results[0].value.typed?.programs.length).toBeGreaterThan(0);
  });

  it('retains encoded targets after reopen without keeping a global document cache', async () => {
    const captured = inputs(fixture('document-encoded-v35'));
    const view = render(<DiffViewer {...props} {...captured} />);
    await screen.findByText(/A structured comparison is unavailable/);
    expectNoticeSummary('Previous version');
    expect(notices('Previous version')).toHaveTextContent('Notice:');
    expectNoticeSummary('Current version');
    view.unmount();
    render(<DiffViewer {...props} {...captured} />);
    await screen.findByText(/A structured comparison is unavailable/);
    expect(diffDocuments).toHaveBeenCalledTimes(2);
    expect(vi.mocked(diffDocuments).mock.results[1].value.typed).toBeUndefined();
  });

  it('toggles parser notices without redoing the captured comparison', async () => {
    layout.developerModeEnabled = false;
    const captured = inputs(fixture('document-envelope-v35'));
    render(<DiffViewer {...props} {...captured} />);
    await screen.findByText(/No changes in supported comparisons/);
    for (const label of ['Previous version', 'Current version']) {
      expect(notices(label)).toHaveTextContent('Program First routine Main has online edits. These bodies are not shown');
      expect(notices(label)).not.toHaveTextContent('vendor-specific content');
    }
    act(() => { layout.developerModeEnabled = true; layout.listeners.forEach(listener => listener()); });
    expectNoticeSummary('Previous version');
    expectNoticeSummary('Current version');
    expect(notices('Current version')).toHaveTextContent('vendor-specific content');
    expect(diffDocuments).toHaveBeenCalledOnce();
  });

  it('replaces captured inputs together while preserving the active routine', async () => {
    const changed = source.replace('OTE(ProgramReady)', 'OTE(UpdatedOutput)');
    const view = render(<DiffViewer {...props} {...inputs(source, changed)} />);
    await screen.findByText(/OTE\(UpdatedOutput\)/);
    const revised = source.replace('OTE(ProgramReady)', 'OTE(ReloadedOutput)');
    view.rerender(<DiffViewer {...props} {...inputs(source, revised)} />);
    await screen.findByText(/OTE\(ReloadedOutput\)/);
    expect(diffDocuments).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/OTE\(UpdatedOutput\)/)).not.toBeInTheDocument();
  });

  it('keeps each captured datatype catalog and parser notices with its own revision', async () => {
    render(<DiffViewer {...props} {...inputs(fixture('datatype-v35'), fixture('document-envelope-v35'))} />);
    await waitFor(() => expect(diffDocuments).toHaveBeenCalledOnce());
    expect(screen.queryByRole('region', { name: 'Previous version parser status' })?.textContent ?? '').not.toContain('FixtureOwner');
    expectNoticeSummary('Current version');
    const [previous, current] = vi.mocked(diffDocuments).mock.calls[0];
    expect(previous).toEqual(present(fixture('datatype-v35')));
    expect(current).toEqual(present(fixture('document-envelope-v35')));
  });

  it('keeps an unavailable formerly present side from fabricating additions or removals', async () => {
    render(<DiffViewer {...props} oldInput={{ state: 'unavailable', reason: 'Reload to try again.' }} newInput={present(fixture('document-envelope-v35'))} />);
    await screen.findByText(/A structured comparison is unavailable/);
    expect(screen.queryByRole('region', { name: 'Previous version parser status' })).not.toBeInTheDocument();
    expectNoticeSummary('Current version');
    const result = vi.mocked(diffDocuments).mock.results[0].value;
    expect(result.typed).toBeUndefined();
    expect(result.oldRevision.state).toBe('unavailable');
    expect(screen.getByRole('region', { name: 'Comparison coverage' })).toHaveTextContent('Original source comparison is unavailable');
  });

  it('keeps present-empty text distinct from absent text', async () => {
    render(<DiffViewer {...props} oldInput={present('')} newInput={{ state: 'absent' }} />);
    await screen.findByText(/A structured comparison is unavailable/);
    const result = vi.mocked(diffDocuments).mock.results[0].value;
    expect(result.oldRevision.state).toBe('present');
    expect(result.newRevision.state).toBe('absent');
    expect(result.oldRevision).toMatchObject({ state: 'present', source: '' });
  });
});
