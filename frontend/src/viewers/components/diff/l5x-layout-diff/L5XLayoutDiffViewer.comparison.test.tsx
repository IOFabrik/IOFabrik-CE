import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DocumentDiff } from 'ladder-visualizer';
import L5XLayoutDiffViewer, { clearL5XLayoutDiffCache } from './L5XLayoutDiffViewer';
import { clearCachedL5XDiffTabState } from './useDiffTabs';
import { loadTextSide } from '../diff-side-loaders';
import L5XDiffViewer from '../L5XDiffViewer';
import { EditorView } from '@codemirror/view';

vi.mock('../../../../context/LayoutContext', () => ({ useLayout: () => ({ theme: 'light' }) }));
vi.mock('../diff-side-loaders', async original => ({ ...await original<typeof import('../diff-side-loaders')>(), loadTextSide: vi.fn() }));

const props = { repoPath: '/comparison', filePath: 'Test.L5X', fileStatus: 'modified',
  oldSide: { kind: 'ref' as const, ref: 'before', path: 'Test.L5X' },
  newSide: { kind: 'working' as const, absolutePath: '/comparison/Test.L5X', path: 'Test.L5X' } };
const document = (content: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetName="Controller" TargetType="Controller" ContainsContext="false"><Controller Use="Target" Name="Controller">${content}</Controller></RSLogix5000Content>`;
// Controlled schema probes test presentation; these are not claimed as Studio export evidence.
const taskSource = (current: boolean) => document(`<Tasks><Task Name="Periodic" Type="PERIODIC" Rate="${current ? 50 : 100}" Priority="${current ? 12 : 10}" Watchdog="500" InhibitTask="false" DisableUpdateOutputs="false"><ScheduledPrograms>${(current ? ['Second', 'First'] : ['First', 'Second']).map(name => `<ScheduledProgram Name="${name}" />`).join('')}</ScheduledPrograms></Task></Tasks><Programs><Program Name="First" /><Program Name="Second" /></Programs>`);
const parameters = readFileSync('src/viewers/components/shared/__fixtures__/l5x/program-parameters-v35.L5X', 'utf8');

beforeEach(() => {
  clearL5XLayoutDiffCache();
  clearCachedL5XDiffTabState('/comparison|Test.L5X');
  vi.mocked(loadTextSide).mockReset();
});

it('opens task-only settings and schedules with one accessible numeric group count', async () => {
  vi.mocked(loadTextSide).mockResolvedValueOnce(taskSource(false)).mockResolvedValueOnce(taskSource(true));
  render(<L5XLayoutDiffViewer {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Tasks / Periodic' }));
  const fields = within(screen.getByRole('table', { name: 'Exported property changes' }));
  expect(fields.getByRole('row', { name: 'Priority modified 10 12' })).toBeVisible();
  expect(fields.getByRole('row', { name: 'Rate modified 100 50' })).toBeVisible();
  const sequences = within(screen.getByRole('table', { name: 'Scheduled program order' })).getAllByRole('list');
  expect(within(sequences[0]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['First', 'Second']);
  expect(within(sequences[1]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Second', 'First']);
  expect(screen.getByRole('img', { name: '1 changed entries in Tasks' })).toHaveTextContent(/^1$/);
  expect(screen.queryByText('1 changed')).not.toBeInTheDocument();
});

it('shows exact parameter defaults and keeps parameter counts separate from their parent program', async () => {
  vi.mocked(loadTextSide).mockResolvedValueOnce(parameters).mockResolvedValueOnce(parameters.replace('Value="7"', 'Value="0"'));
  render(<L5XLayoutDiffViewer {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'ProgramParamsV35 Parameters / Recipe' }));
  expect(screen.getByRole('row', { name: 'Dimensions unchanged [2,3] [2,3]' })).toBeVisible();
  for (const [label, value] of [['Previous defaults', '7'], ['Current defaults', '0']]) {
    const side = within(screen.getByRole('region', { name: label }));
    fireEvent.click(side.getByRole('button', { name: '1. Recipe DINT InOut' }));
    fireEvent.click(side.getByRole('button', { name: '1. Decorated' }));
    fireEvent.click(side.getByRole('button', { name: '1. DINT' }));
    expect(side.getByRole('button', { name: `1. [0,0] = ${value}` })).toBeVisible();
  }
  expect(screen.getByRole('img', { name: '1 changed entries in ProgramParamsV35 Parameters' })).toHaveTextContent(/^1$/);
  expect(screen.getByRole('img', { name: '1 changed entries in Program Properties' })).toHaveTextContent(/^1$/);
  expect(screen.getByRole('region', { name: 'Recipe comparison' })).toHaveTextContent('Program ProgramParamsV35 / Parameter Recipe');
});

it('reports parameter renames as a removal and addition with explicit missing-side values', async () => {
  vi.mocked(loadTextSide).mockResolvedValueOnce(parameters).mockResolvedValueOnce(parameters.replace('Name="Recipe"', 'Name="NewRecipe"'));
  render(<L5XLayoutDiffViewer {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'ProgramParamsV35 Parameters / Recipe' }));
  expect(screen.getByRole('row', { name: 'Name removed Recipe Not present' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'ProgramParamsV35 Parameters / NewRecipe' }));
  expect(screen.getByRole('row', { name: 'Name added Not present NewRecipe' })).toBeVisible();
  expect(screen.getByRole('img', { name: '2 changed entries in ProgramParamsV35 Parameters' })).toHaveTextContent(/^2$/);
});

it('keeps source-only changes and their exact original revisions visible with zero typed changes', async () => {
  const previous = document('<Security Code="before" />');
  const current = previous.replace('before', 'after') + '\r\n';
  vi.mocked(loadTextSide).mockResolvedValueOnce(previous).mockResolvedValueOnce(current);
  render(<L5XDiffViewer {...props} />);
  await screen.findByText('No changes in supported comparisons');
  expect(screen.getByRole('region', { name: 'Comparison coverage' })).toHaveTextContent('Original source text differs');
  const footer = screen.getByRole('contentinfo');
  expect(within(footer).getByRole('region', { name: 'Comparison coverage' })).toBeVisible();
  expect(within(footer).getByRole('link', { name: 'report observed bugs here' })).toBeVisible();
  expect(screen.queryByText(/parser notices?/)).not.toBeInTheDocument();
  fireEvent.click(within(footer).getByRole('button', { name: 'View Raw' }));
  const before = await within(screen.getByRole('region', { name: 'Previous version original source' })).findByRole('textbox', { name: 'File content' });
  const after = within(screen.getByRole('region', { name: 'Current version original source' })).getByRole('textbox', { name: 'File content' });
  expect(EditorView.findFromDOM(before)!.state.sliceDoc()).toBe(previous);
  expect(EditorView.findFromDOM(after)!.state.sliceDoc()).toBe(current);
  expect(screen.getAllByRole('contentinfo')).toHaveLength(1);
});

it('retains source inspection alongside task changes and opaque content', async () => {
  const previous = taskSource(false).replace('</Controller>', '<Security Code="before" /></Controller>');
  const current = taskSource(true).replace('</Controller>', '<Security Code="after" /></Controller>');
  vi.mocked(loadTextSide).mockResolvedValueOnce(previous).mockResolvedValueOnce(current);
  render(<L5XDiffViewer {...props} />);
  await screen.findByRole('button', { name: 'Tasks / Periodic' });
  expect(screen.getByRole('region', { name: 'Comparison coverage' })).toHaveTextContent('Original source text differs');
  const footer = screen.getByRole('contentinfo');
  expect(within(footer).getByRole('region', { name: 'Comparison coverage' })).toBeVisible();
  expect(screen.queryByText(/parser notices?/)).not.toBeInTheDocument();
  fireEvent.click(within(footer).getByRole('button', { name: 'View Raw' }));
  expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByRole('textbox', { name: 'File content' })).toHaveAttribute('aria-readonly', 'true');
});

it('preserves insertion correspondence from the new package instead of cascading rung changes', async () => {
  const rung = (number: number, operand: string) => `<Rung Number="${number}" Type="N"><Text><![CDATA[XIC(${operand})OTE(Output);]]></Text></Rung>`;
  const program = (rungs: string) => document(`<Programs><Program Name="Main"><Routines><Routine Name="Logic" Type="RLL"><RLLContent>${rungs}</RLLContent></Routine></Routines></Program></Programs>`);
  vi.mocked(loadTextSide).mockResolvedValueOnce(program(rung(0, 'Original')))
    .mockResolvedValueOnce(program(rung(0, 'Inserted') + rung(1, 'Original')));
  const received = vi.fn<(comparison: DocumentDiff | null) => void>();
  render(<L5XLayoutDiffViewer {...props} onComparison={received} />);
  await screen.findByRole('button', { name: 'Program Main / Logic' });
  const result = received.mock.calls[received.mock.calls.length - 1]?.[0];
  expect(result?.typed?.programs[0].routineDiffs[0].summary).toEqual({ rungsAdded: 1, rungsRemoved: 0, rungsModified: 0 });
});
