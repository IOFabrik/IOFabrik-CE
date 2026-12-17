import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import L5XLayoutDiffViewer from './L5XLayoutDiffViewer';
import { clearCachedL5XDiffTabState } from './useDiffTabs';
import { diffDocuments, type DocumentDiff } from 'ladder-visualizer';
import L5XDiffViewer from '../L5XDiffViewer';
import { L5XDocumentViewer } from '../../file/L5XViewer';
import { parseL5XDocument } from '../../shared/l5x-document';
import { ComparisonSourceKind } from '../../../../../bindings/iofabrik/services/models';
import { connectionDocument, moduleConnectionSource, rpiConnection } from '../connection-rpi.test-support';
import { CaptureFileComparison } from '../../../../../bindings/iofabrik/services/gitservice';
vi.mock('../../../../../bindings/iofabrik/services/gitservice', () => ({ CaptureFileComparison: vi.fn(), DiffCommitFileRaw: vi.fn(), DiffMergeReviewFileRaw: vi.fn(), DiffWorkingRaw: vi.fn() }));
import { EditorView } from '@codemirror/view';

vi.mock('../../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../../../../context/LayoutContext', () => ({ useLayout: () => ({ theme: 'light' }) }));

let comparison: DocumentDiff;
let captureSequence = 0;
function setSources(previous: string, current = previous): void {
  comparison = diffDocuments({ state: 'present', source: previous }, { state: 'present', source: current });
  captureSequence++;
  vi.mocked(CaptureFileComparison).mockResolvedValue({ identity: 'fixture',
    oldRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: previous, path: 'Test.L5X', revision: 'old', error: '' },
    newRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: current, path: 'Test.L5X', revision: 'new', error: '' },
    files: [], fileDiff: { path: 'Test.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' },
    hasError: false, error: '',
  } as Awaited<ReturnType<typeof CaptureFileComparison>>);
}
const props = { get comparison() { return comparison; }, get captureIdentity() { return `${captureSequence}`; }, repoPath: '/comparison', filePath: 'Test.L5X', fileStatus: 'modified',
  oldSide: { kind: 'ref' as const, ref: 'before', path: 'Test.L5X' },
  newSide: { kind: 'working' as const, absolutePath: '/comparison/Test.L5X', path: 'Test.L5X' } };
const document = (content: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetName="Controller" TargetType="Controller" ContainsContext="false"><Controller Use="Target" Name="Controller">${content}</Controller></RSLogix5000Content>`;
// Controlled schema probes test presentation; these are not claimed as Studio export evidence.
const taskSource = (current: boolean) => document(`<Tasks><Task Name="Periodic" Type="PERIODIC" Rate="${current ? 50 : 100}" Priority="${current ? 12 : 10}" Watchdog="500" InhibitTask="false" DisableUpdateOutputs="false"><ScheduledPrograms>${(current ? ['Second', 'First'] : ['First', 'Second']).map(name => `<ScheduledProgram Name="${name}" />`).join('')}</ScheduledPrograms></Task></Tasks><Programs><Program Name="First" /><Program Name="Second" /></Programs>`);
const parameters = readFileSync('src/viewers/components/shared/__fixtures__/l5x/program-parameters-v35.L5X', 'utf8');

beforeEach(() => {
  vi.mocked(CaptureFileComparison).mockClear();
  clearCachedL5XDiffTabState('/comparison|Test.L5X');
  setSources('');
});

function routineSource(first: number, second: number) {
  const program = (owner: string, value: number) => `<Program Name="${owner}"><Routines><Routine Name="Flow" Type="ST"><STContent><Line Number="0"><![CDATA[${owner}Value := ${value};]]></Line></STContent></Routine></Routines></Program>`;
  return document(`<Programs>${program('FirstOwner', first)}${program('SecondOwner', second)}</Programs>`);
}

it('keeps a routine selected as soon as the comparison navigator mounts', () => {
  setSources(routineSource(11, 21), routineSource(12, 22));
  function Review() {
    const [id, onSelect] = useState<string>();
    // Click before passive effects run, without depending on import timing.
    useLayoutEffect(() => {
      screen.getByRole('button', { name: 'Program SecondOwner / Flow' }).click();
    }, []);
    return <L5XLayoutDiffViewer {...props} routineSelection={{ id, onSelect }} />;
  }
  render(<Review />);
  expect(screen.getByRole('region', { name: 'Program SecondOwner / Flow comparison' })).toBeVisible();
});

it('keeps a program selected as soon as the merged preview navigator mounts', () => {
  const merged = parseL5XDocument(routineSource(12, 22));
  function Review() {
    const [id, onSelect] = useState<string>();
    useLayoutEffect(() => {
      screen.getByRole('button', { name: 'SecondOwner' }).click();
    }, []);
    return <L5XDocumentViewer filePath="Test.L5X" documentResult={merged} openFirstRoutine routineSelection={{ id, onSelect }} />;
  }
  render(<Review />);
  expect(screen.getByRole('button', { name: 'SecondOwner' })).toHaveAttribute('aria-pressed', 'true');
});

it('retains the exact owner of the selected routine between a diff and merged preview', async () => {
  const merged = parseL5XDocument(routineSource(12, 22));
  setSources(routineSource(11, 21), routineSource(12, 22));

  function Review() {
    const [preview, setPreview] = useState(false);
    const [id, onSelect] = useState<string>();
    const routineSelection = { id, onSelect };
    return <>
      <button onClick={() => setPreview(!preview)}>{preview ? 'Diff' : 'Merged Preview'}</button>
      {preview ? <L5XDocumentViewer filePath="Test.L5X" documentResult={merged} openFirstRoutine routineSelection={routineSelection} />
        : <L5XDiffViewer {...props} l5xRoutineSelection={routineSelection} />}
    </>;
  }

  const view = render(<Review />);
  fireEvent.click(await screen.findByRole('button', { name: 'Program SecondOwner / Flow' }));
  expect(screen.getByRole('region', { name: 'Program SecondOwner / Flow comparison' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
  await waitFor(() => expect(view.container).toHaveTextContent('SecondOwnerValue := 22;'));

  fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: 'FirstOwner' } });
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Project entries' })).getAllByRole('button', { name: 'Flow' })[0]);
  expect(view.container).toHaveTextContent('FirstOwnerValue := 12;');
  fireEvent.click(screen.getByRole('button', { name: 'Diff' }));
  expect(await screen.findByRole('region', { name: 'Program FirstOwner / Flow comparison' })).toBeVisible();
});

it('opens native module ports from both revisions through the captured L5X viewer', async () => {
  const port = (id: string, type: string, address: string, upstream: string) =>
    `<Port Id="${id}" Type="${type}" Address="${address}" Upstream="${upstream}"/>`;
  const module = (ports: string) => document(`<Modules><Module Name="Bridge" CatalogNumber="1756-CNB" ParentModule="Local" ParentModPortId="1"><Ports>${ports}</Ports></Module></Modules>`);
  setSources(module(port('1', 'ICP', '1', 'true') + port('2', 'ControlNet', '5', 'false')),
    module(port('2', 'ControlNet', '15', 'false') + port('1', 'ICP', '1', 'true')));
  render(<L5XDiffViewer {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: /1756-CNB Bridge/ }));
  for (const [side, address] of [['Previous version', '5'], ['Current version', '15']]) {
    const selected = within(screen.getByRole('region', { name: `${side} Port 2 exported properties` }));
    for (const row of ['Id 2', 'Type ControlNet', `Address ${address}`, 'Upstream false'])
      expect(selected.getByRole('row', { name: row })).toBeVisible();
  }
  expect(CaptureFileComparison).toHaveBeenCalledOnce();
});

it('opens changed connection RPI with both values and units through the normal L5X viewer', async () => {
  const previous = connectionDocument(moduleConnectionSource(rpiConnection(11111)));
  const current = connectionDocument(moduleConnectionSource(rpiConnection(22222)));
  setSources(previous, current);
  render(<L5XDiffViewer {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: '1756-EN2T Device' }));
  const comparison = within(screen.getByRole('region', { name: 'Connection RPI comparison' }));
  expect(comparison.getByRole('table', { name: 'Previous version connections' })).toHaveTextContent('11,111 microseconds');
  expect(comparison.getByRole('table', { name: 'Current version connections' })).toHaveTextContent('22,222 microseconds');
  fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
  const before = await within(screen.getByRole('region', { name: 'Previous version original source' })).findByRole('textbox', { name: 'File content' });
  const after = within(screen.getByRole('region', { name: 'Current version original source' })).getByRole('textbox', { name: 'File content' });
  expect(EditorView.findFromDOM(before)!.state.sliceDoc()).toBe(previous);
  expect(EditorView.findFromDOM(after)!.state.sliceDoc()).toBe(current);
  expect(CaptureFileComparison).toHaveBeenCalled();
});

it('opens task-only settings and schedules without comparison totals', async () => {
  setSources(taskSource(false), taskSource(true));
  render(<L5XLayoutDiffViewer {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Periodic' }));
  const fields = within(screen.getByRole('table', { name: 'Exported property changes' }));
  expect(fields.getByRole('row', { name: 'Priority modified 10 12' })).toBeVisible();
  expect(fields.getByRole('row', { name: 'Rate modified 100 50' })).toBeVisible();
  const sequences = within(screen.getByRole('table', { name: 'Scheduled program order' })).getAllByRole('list');
  expect(within(sequences[0]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['First', 'Second']);
  expect(within(sequences[1]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Second', 'First']);
  expect(screen.queryByRole('img', { name: /changed entries/ })).not.toBeInTheDocument();
  expect(screen.queryByText('1 changed')).not.toBeInTheDocument();
});

it('shows exact parameter defaults without comparison badges', async () => {
  setSources(parameters, parameters.replace('Value="7"', 'Value="0"'));
  render(<L5XLayoutDiffViewer {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Parameters and Local Tags' }));
  const table = within(screen.getByRole('table', { name: 'Member changes' }));
  expect(table.getAllByRole('row')).toHaveLength(3);
  expect(table.getByRole('row', { name: /Previous.*Recipe\[0,0\].*7/ })).toBeVisible();
  expect(table.getByRole('row', { name: /Current.*Recipe\[0,0\].*0/ })).toBeVisible();
  expect(screen.queryByRole('img', { name: /changed entries/ })).not.toBeInTheDocument();
});

it('opens the changed AOI local declaration from the organizer at its exact array index', async () => {
  const before = readFileSync('src/viewers/components/shared/__fixtures__/l5x/aoi-defaults-v17.L5X', 'utf8');
  const after = before.replace('Index="[1]" Value="0"', 'Index="[1]" Value="42"');
  setSources(before, after);
  render(<L5XLayoutDiffViewer {...props} />);
  const nav = await screen.findByRole('navigation', { name: 'Changed project entries' });
  fireEvent.click(await within(nav).findByRole('button', { name: 'Local Tags' }));
  const table = within(screen.getByRole('table', { name: 'Member changes' }));
  expect(table.getAllByRole('row')).toHaveLength(3);
  expect(table.getByRole('row', { name: /Previous.*CurrentTS\[1\].*0/ })).toBeVisible();
  expect(table.getByRole('row', { name: /Current.*CurrentTS\[1\].*42/ })).toBeVisible();
  expect(table.queryByText('CurrentTS', { exact: true })).not.toBeInTheDocument();
});

it('preserves comparator-reported removals and additions even when a renamed parameter retains its UID', async () => {
  setSources(parameters, parameters.replace('Name="Recipe"', 'Name="NewRecipe"'));
  render(<L5XLayoutDiffViewer {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Parameters and Local Tags' }));
  const table = within(screen.getByRole('table', { name: 'Program declaration changes' }));
  fireEvent.click(table.getByRole('button', { name: 'Expand NewRecipe' }));
  expect(within(table.getByRole('table', { name: 'Member changes' })).getByRole('row', { name: /Current.*NewRecipe\[0,0\].*InOut/ })).toBeVisible();
  fireEvent.click(table.getByRole('button', { name: 'Expand Recipe' }));
  expect(within(table.getByRole('table', { name: 'Member changes' })).getByRole('row', { name: /Previous.*Recipe\[0,0\].*InOut/ })).toBeVisible();
  expect(screen.queryByRole('img', { name: /changed entries/ })).not.toBeInTheDocument();
});

it('keeps source-only changes and their exact original revisions visible with zero typed changes', async () => {
  const previous = document('<Security Code="before" />');
  const current = previous.replace('before', 'after') + '\r\n';
  setSources(previous, current);
  render(<L5XDiffViewer {...props} />);
  await screen.findByText(/No changes in supported comparisons\./);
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
  setSources(previous, current);
  render(<L5XDiffViewer {...props} />);
  await screen.findByRole('button', { name: 'Periodic' });
  expect(screen.getByRole('region', { name: 'Comparison coverage' })).toHaveTextContent('Original source text differs');
  const footer = screen.getByRole('contentinfo');
  expect(within(footer).getByRole('region', { name: 'Comparison coverage' })).toBeVisible();
  expect(screen.queryByText(/parser notices?/)).not.toBeInTheDocument();
  fireEvent.click(within(footer).getByRole('button', { name: 'View Raw' }));
  expect(await within(screen.getByRole('region', { name: 'Current version original source' })).findByRole('textbox', { name: 'File content' })).toHaveAttribute('aria-readonly', 'true');
});

it('opens reported context changes from component exports', async () => {
  const previous = readFileSync('src/viewers/components/shared/__fixtures__/l5x/program-rll-v35.L5X', 'utf8')
    .replace('</Controller>', '<Tags><Tag Name="ContextTag" TagType="Base" DataType="BOOL" /></Tags></Controller>');
  setSources(previous, previous.replace('Name="ContextTag" TagType="Base" DataType="BOOL"', 'Name="ContextTag" TagType="Base" DataType="DINT"'));
  render(<L5XLayoutDiffViewer {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Controller Tags' }));
  expect(screen.getByRole('region', { name: 'Controller Tags comparison' })).toHaveTextContent('ContextTag');
  expect(screen.queryByText(/No changes in supported comparisons\./)).not.toBeInTheDocument();
});

it('opens module configuration links from unchanged context on both revisions', async () => {
  const source = readFileSync('src/viewers/components/shared/__fixtures__/l5x/module-v35.L5X', 'utf8');
  setSources(source);
  render(<L5XLayoutDiffViewer {...props} />);
  await screen.findByText(/No changes in supported comparisons\./);
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  // No changed record proves a pair. Exercise both exact originals independently.
  const modules = screen.getAllByRole('button', { name: /1756-IB16 FixtureModule$/ });
  expect(modules).toHaveLength(2);
  const visited = new Set<string>();
  for (const module of modules) {
    fireEvent.click(module);
    const context = screen.getByRole('region', { name: /FixtureModule context$/ });
    const links = within(context).getAllByRole('button', { name: 'Module configuration' });
    expect(links).toHaveLength(1);
    const side = ['Previous version', 'Current version'].find(label => within(context).getByRole('region', { name: label }).contains(links[0]))!;
    visited.add(side);
    fireEvent.click(links[0]);
    const configuration = screen.getByRole('region', { name: /FixtureModule configuration context$/ });
    expect(within(within(configuration).getByRole('region', { name: side })).getByRole('row', { name: 'CatalogNumber 1756-IB16' })).toBeVisible();
    const other = within(configuration).getByRole('region', { name: side === 'Previous version' ? 'Current version' : 'Previous version' });
    expect(other).toHaveTextContent('No reliable counterpart was established');
    expect(within(other).queryByRole('row', { name: 'CatalogNumber 1756-IB16' })).not.toBeInTheDocument();
  }
  expect([...visited].sort()).toEqual(['Current version', 'Previous version']);
});

it('opens unchanged datatype members and their nested types from either revision', async () => {
  const source = readFileSync('src/viewers/components/shared/__fixtures__/l5x/datatype-v35.L5X', 'utf8')
    .replace('DataType="REAL"', 'DataType="Nested"')
    .replace('</DataTypes>', '<DataType Name="Nested" Family="NoFamily" Class="User"><Members><Member Name="Value" DataType="DINT" Dimension="0" Radix="Decimal" Hidden="false" /></Members></DataType></DataTypes>');
  setSources(source);
  render(<L5XLayoutDiffViewer {...props} />);
  await screen.findByText(/No changes in supported comparisons\./);
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'FixtureType' } });
  const types = screen.getAllByRole('button', { name: 'FixtureType' });
  expect(types).toHaveLength(2);
  const visited = new Set<string>();
  for (const type of types) {
    fireEvent.click(type);
    const context = screen.getByRole('region', { name: 'FixtureType context' });
    const links = within(context).getAllByRole('button', { name: 'Member structure' });
    expect(links).toHaveLength(1);
    const side = ['Previous version', 'Current version'].find(label => within(context).getByRole('region', { name: label }).contains(links[0]))!;
    const opposite = side === 'Previous version' ? 'Current version' : 'Previous version';
    visited.add(side);
    fireEvent.click(links[0]);
    const members = screen.getByRole('region', { name: 'FixtureType members context' });
    const selected = within(members).getByRole('region', { name: side });
    expect(within(selected).getByRole('row', { name: 'Setpoint Nested —' })).toBeVisible();
    expect(within(members).getByRole('region', { name: opposite })).toHaveTextContent('No reliable counterpart was established');
    fireEvent.click(within(selected).getByRole('button', { name: 'Open Nested' }));
    const nested = screen.getByRole('region', { name: 'Nested members context' });
    expect(within(within(nested).getByRole('region', { name: side })).getByRole('row', { name: 'Value DINT —' })).toBeVisible();
    expect(within(nested).getByRole('region', { name: opposite })).toHaveTextContent('No reliable counterpart was established');
  }
  expect([...visited].sort()).toEqual(['Current version', 'Previous version']);
});

it('preserves insertion correspondence from the new package instead of cascading rung changes', async () => {
  const rung = (number: number, operand: string) => `<Rung Number="${number}" Type="N"><Text><![CDATA[XIC(${operand})OTE(Output);]]></Text></Rung>`;
  const program = (rungs: string) => document(`<Programs><Program Name="Main"><Routines><Routine Name="Logic" Type="RLL"><RLLContent>${rungs}</RLLContent></Routine></Routines></Program></Programs>`);
  setSources(program(rung(0, 'Original')), program(rung(0, 'Inserted') + rung(1, 'Original')));
  render(<L5XLayoutDiffViewer {...props} />);
  await screen.findByRole('button', { name: 'Program Main / Logic' });
  const result = comparison;
  const edits = result?.typed?.programs[0].routineDiffs[0].rungDiffs;
  expect(edits?.map(edit => [edit.kind, edit.oldRung?.raw, edit.newRung?.raw])).toEqual([
    ['added', undefined, 'XIC(Inserted)OTE(Output);'],
  ]);
});
