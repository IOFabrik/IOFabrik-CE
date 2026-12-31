import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadTextFile } from '../../../../bindings/iofabrik/services/filesystemservice';
import { parseDocumentString } from 'ladder-visualizer';
import { clearViewerCache, maxCachedViewerBytes } from '../../registry/viewer-cache';
import { clearAllTabStates } from './l5x/useTabs';
import L5XFileViewer from './L5XFileViewer';
import { openExternalUrl } from '../../../shared/runtime/browser';

vi.mock('../../../shared/runtime/browser', () => ({ openExternalUrl: vi.fn() }));
const layout = vi.hoisted(() => ({ developerModeEnabled: false }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => layout }));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ ReadTextFile: vi.fn() }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../shared/ViewerHeader', () => ({ ViewerHeader: ({ extraContent }: { extraContent: React.ReactNode }) => <div>{extraContent}</div> }));
vi.mock('../shared/L5XEntityNavigator', () => ({ default: ({ controller }: { controller: { name: string } }) => <div>{controller.name} navigation</div> }));
vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return { ...actual, parseDocumentString: vi.fn(actual.parseDocumentString) };
});
const fixture = (name: string) => readFileSync(`src/viewers/components/shared/__fixtures__/l5x/${name}.L5X`, 'utf8');
const filePath = '/repo/Main.L5X';

describe('L5X file document results', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    layout.developerModeEnabled = false;
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    clearViewerCache();
    clearAllTabStates();
    vi.clearAllMocks();
  });

  it.each([
    ['controller-rll-v35', 'complete'],
    ['document-envelope-v35', 'partial'],
    ['document-encoded-v35', 'partial'],
    ['malformed-truncated-v35', 'failed'],
  ])('parses the complete %s result once for the same source', async (name, status) => {
    vi.mocked(ReadTextFile).mockResolvedValue({ success: true, content: fixture(name) });
    const view = render(<L5XFileViewer filePath={filePath} />);
    expect(screen.getByText(/This viewer is intended for reference only/)).toBeVisible();
    await waitFor(() => expect(vi.mocked(parseDocumentString).mock.results[0]?.value).toHaveProperty('status', status));
    expect(screen.queryByText(/Some content needs source inspection|vendor-specific content/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'report observed bugs here' })).toHaveLength(1);
    expect(parseDocumentString).toHaveBeenCalledTimes(1);
    view.unmount();
    render(<L5XFileViewer filePath={filePath} />);
    await waitFor(() => expect(screen.queryByText(/^Loading/)).not.toBeInTheDocument());
    expect(ReadTextFile).toHaveBeenCalledTimes(2);
    expect(parseDocumentString).toHaveBeenCalledTimes(1);
  });

  it('displays a large controller without retaining its parsed model after unmount', async () => {
    const content = fixture('controller-rll-v35').replace('<Controller ', `<!--${'x'.repeat(maxCachedViewerBytes)}--><Controller `);
    vi.mocked(ReadTextFile).mockResolvedValue({ success: true, content });
    const view = render(<L5XFileViewer filePath={filePath} />);
    await screen.findByText('FixtureController navigation');
    view.unmount();
    render(<L5XFileViewer filePath={filePath} />);
    await screen.findByText('FixtureController navigation');
    expect(parseDocumentString).toHaveBeenCalledTimes(2);
  });

  it('keeps encoded source reachable without presenting an empty project as the export target', async () => {
    const content = fixture('document-encoded-v35');
    vi.mocked(ReadTextFile).mockResolvedValue({ success: true, content });
    render(<L5XFileViewer filePath={filePath} />);
    await screen.findByRole('heading', { name: 'Secret payload' });
    expect(screen.getByText(/Decoded visualization and semantic operations are unavailable/)).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: 'View Raw' })[0]);
    const textBox = await screen.findByRole('textbox', { name: 'File content' });
    expect(EditorView.findFromDOM(textBox)!.state.sliceDoc()).toBe(content);
    expect(screen.getByRole('button', { name: 'Raw' })).toHaveAttribute('aria-pressed', 'true');
    const reportLink = screen.getByRole('link', { name: 'report observed bugs here' });
    expect(reportLink).toBeVisible();
    expect(reportLink).toHaveAttribute('href', 'https://github.com/orgs/IOFabrik/discussions');
    fireEvent.click(reportLink);
    expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/orgs/IOFabrik/discussions');
  });

  it('names hidden edits, damaged rungs and unknown access without Developer Mode', async () => {
    const rungs = Array.from({ length: 12 }, (_, number) => `<Rung Number="${number}" Type="N"><Text><![CDATA[XIC(Start)7OTE(Run);]]></Text></Rung>`).join('');
    const content = `<RSLogix5000Content SoftwareRevision="35.01" TargetType="Routine" TargetName="Logic"><Controller Name="C">
      <Tags><Tag Name="Start" TagType="Base" DataType="BOOL" ExternalAccess="Sometimes"/></Tags>
      <Programs><Program Name="P"><Routines><Routine Use="Target" Name="Logic" Type="RLL">
        <RLLContent OnlineEditType="PendingEdits"/><RLLContent OnlineEditType="Original">${rungs}</RLLContent>
      </Routine></Routines></Program></Programs></Controller></RSLogix5000Content>`;
    vi.mocked(ReadTextFile).mockResolvedValue({ success: true, content });
    render(<L5XFileViewer filePath={filePath} />);
    expect(await screen.findByText('This routine has online edits. These bodies are not shown: PendingEdits. Use Raw to inspect them.')).toBeVisible();
    expect(screen.getByText('These rungs cannot be read completely: 0, 1, 2, 3, 4, 5, 6, 7, 8, 9 and 2 more. Use Raw to inspect the original.')).toBeVisible();
    fireEvent.click(screen.getByText('14 parser notices'));
    const footer = screen.getByText('14 parser notices').closest('footer')!;
    expect(footer).toHaveTextContent('Tag Start has the unknown external access "Sometimes".');
    expect(footer).toHaveTextContent('These bodies are not shown: PendingEdits.');
    expect(footer).toHaveTextContent('rung 11 cannot be read completely.');
    expect(footer).not.toHaveTextContent('vendor-specific content');
  });

  it('keeps developer notices in the footer and opens source records from Raw without reparsing', async () => {
    layout.developerModeEnabled = true;
    vi.mocked(ReadTextFile).mockResolvedValue({ success: true, content: fixture('document-envelope-v35') });
    render(<L5XFileViewer filePath={filePath} />);
    const summary = await screen.findByText(/\d+ parser notices?/);
    const footer = summary.closest('footer');
    expect(within(footer!).getByRole('button', { name: 'View Raw' })).toBeVisible();
    fireEvent.click(summary);
    fireEvent.click(within(footer!).getByRole('button', { name: 'View Raw' }));
    await screen.findByRole('textbox', { name: 'File content' });
    const inspect = screen.getAllByRole('button', { name: 'Inspect source record' })[0];
    expect(footer).toContainElement(inspect);
    expect(inspect).toBeVisible();
    fireEvent.click(inspect);
    expect(screen.getByRole('button', { name: 'Pretty' })).toHaveAttribute('aria-pressed', 'true');
    expect(parseDocumentString).toHaveBeenCalledTimes(1);
  });
});
