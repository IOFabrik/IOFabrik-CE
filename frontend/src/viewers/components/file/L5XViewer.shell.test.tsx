import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadTextFile } from '../../../../bindings/iofabrik/services/filesystemservice';
import { clearViewerCache } from '../../registry/viewer-cache';
import { navigationSource } from '../shared/l5x-navigation.test-support';
import { clearAllTabStates } from './l5x/useTabs';
import L5XFileViewer from './L5XFileViewer';
import { L5XDocumentViewer } from './L5XViewer';
import { parseL5XDocument } from '../shared/l5x-document';

vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ ReadTextFile: vi.fn() }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../shared/ViewerHeader', () => ({ ViewerHeader: ({ extraContent }: { extraContent: React.ReactNode }) => <header>{extraContent}</header> }));

const navigation = () => within(screen.getByRole('navigation', { name: 'Project entries' }));
const tabs = () => within(screen.getByRole('tablist', { name: 'L5X views' }));
const click = (name: string) => fireEvent.click(navigation().getByRole('button', { name }));

describe('L5X shell acceptance', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    clearViewerCache();
    clearAllTabStates();
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.mocked(ReadTextFile).mockResolvedValue({ success: true, content: navigationSource() });
  });

  async function open() {
    render(<L5XFileViewer filePath="/repo/Shell.L5X" />);
    await screen.findByText('No Content Selected');
  }

  it('reuses one program tab through Tasks and Logical Model and separates expansion from selection', async () => {
    await open();
    click('MainProgram');
    expect(screen.getByRole('heading', { name: 'MainProgram Metadata' })).toBeVisible();
    click('Expand MainProgram');
    expect(navigation().getByRole('button', { name: 'Parameters and Local Tags' })).toBeVisible();
    expect(tabs().getAllByRole('tab')).toHaveLength(1);
    click('Collapse Tasks');
    click('Expand Logical Model');
    click('Expand Folder');
    click('MainProgram');
    expect(tabs().getAllByRole('tab')).toHaveLength(1);
    expect(navigation().getByRole('button', { name: 'MainProgram' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the exported backplane, slots and module selection in the existing organizer', async () => {
    await open();
    expect(navigation().getByRole('button', { name: 'Collapse Backplane (17 slots)' })).toBeVisible();
    const slot0 = navigation().getByRole('button', { name: '[0] 1756-L73 Navigation' });
    const slot2 = navigation().getByRole('button', { name: '[2] 1756-IB16 InputCard' });
    expect(slot0.compareDocumentPosition(slot2) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(slot2);
    expect(screen.getByRole('heading', { name: 'InputCard Metadata' })).toBeVisible();
    expect(slot2).toHaveAttribute('aria-pressed', 'true');
  });

  it('preserves search, selection and mounted declarations through Raw and navigator collapse', async () => {
    await open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: 'Parameters and Local Tags' } });
    fireEvent.click(navigation().getAllByRole('button', { name: 'Parameters and Local Tags' })[0]);
    const declaration = screen.getByRole('table', { name: 'Parameters and Local Tags' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    await screen.findByRole('textbox', { name: 'File content' });
    expect(declaration).toBeInTheDocument();
    expect(declaration).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(declaration).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Find organizer entry' })).toHaveValue('Parameters and Local Tags');
    fireEvent.click(screen.getByRole('button', { name: 'Hide navigator' }));
    expect(screen.queryByRole('navigation', { name: 'Project entries' })).not.toBeInTheDocument();
    expect(declaration).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show navigator' }));
    expect(navigation().getByRole('button', { name: 'MainProgram' })).toBeVisible();
    expect(tabs().getAllByRole('tab')).toHaveLength(1);
  });

  it('selects tabs with the keyboard and closes them without selecting the closed tab', async () => {
    await open();
    click('MainProgram');
    click('MainTask');
    const program = tabs().getByRole('tab', { name: /MainProgram Metadata/ });
    program.focus();
    fireEvent.keyDown(program, { key: 'Enter' });
    expect(program).toHaveAttribute('aria-selected', 'true');
    const task = tabs().getByRole('tab', { name: /MainTask Metadata/ });
    fireEvent.click(within(task).getByRole('button', { name: 'Close tab' }));
    expect(program).toHaveAttribute('aria-selected', 'true');
    fireEvent.mouseDown(program, { button: 1 });
    expect(screen.queryByRole('tablist', { name: 'L5X views' })).not.toBeInTheDocument();
    expect(screen.getByText('No Content Selected')).toBeVisible();
  });

  it('retains navigator visibility when the document refreshes through loading and failure states', () => {
    const documentResult = parseL5XDocument(navigationSource());
    const props = { filePath: '/repo/Shell.L5X', documentResult };
    const view = render(<L5XDocumentViewer {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hide navigator' }));
    view.rerender(<L5XDocumentViewer {...props} isLoading />);
    view.rerender(<L5XDocumentViewer {...props} error="Fixture refresh failed" />);
    view.rerender(<L5XDocumentViewer {...props} />);
    expect(screen.getByRole('button', { name: 'Show navigator' })).toBeVisible();
    expect(screen.queryByRole('navigation', { name: 'Project entries' })).not.toBeInTheDocument();
  });
});
