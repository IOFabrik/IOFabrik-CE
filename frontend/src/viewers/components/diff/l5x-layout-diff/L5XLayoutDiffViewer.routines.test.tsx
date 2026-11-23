import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import L5XLayoutDiffViewer from './L5XLayoutDiffViewer';
import { clearCachedL5XDiffTabState } from './useDiffTabs';
import { diffDocuments, type DocumentDiff } from 'ladder-visualizer';
import { routineXml, sourceXml } from './routine-fixtures.test-support';

const state = vi.hoisted(() => ({ theme: 'light' }));
vi.mock('../../../../context/LayoutContext', () => ({ useLayout: () => ({ theme: state.theme }) }));
let comparison: DocumentDiff;
let captureSequence = 0;
function setSources(previous: string, current = previous): void {
  comparison = diffDocuments({ state: 'present', source: previous }, { state: 'present', source: current });
  captureSequence++;
}
const props = { get comparison() { return comparison; }, get captureIdentity() { return `${captureSequence}`; }, repoPath: '/repo', filePath: 'Routines.L5X', fileStatus: 'modified',
  oldSide: { kind: 'ref' as const, ref: 'before', path: 'Routines.L5X' },
  newSide: { kind: 'ref' as const, ref: 'after', path: 'Routines.L5X' } };
const source = (version: 'old' | 'new') => sourceXml('program', routineXml('ST', version))
  .replace('</Controller>', sourceXml('aoi', routineXml('FBD', version)).match(/<AddOnInstructionDefinitions>[\s\S]*<\/AddOnInstructionDefinitions>/)![0] + '</Controller>');

beforeEach(() => {
  state.theme = 'light';
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  clearCachedL5XDiffTabState('/repo|Routines.L5X');
  setSources(source('old'), source('new'));
});
afterEach(() => vi.unstubAllGlobals());

it('shows routine metadata changes when its RLL body is unavailable', async () => {
  const xml = (description: string) => sourceXml('program',
    `<Routine Name="Logic" Type="RLL"><Description><![CDATA[${description}]]></Description></Routine>`);
  setSources(xml('Old description'), xml('New description'));
  render(<L5XLayoutDiffViewer {...props} />);
  const comparison = await screen.findByRole('region', { name: 'Program Shared / Logic comparison' });
  expect(comparison).toHaveTextContent('Structured body comparison is unavailable');
  expect(screen.queryByText('Old description')).not.toBeInTheDocument();
  expect(screen.queryByText('New description')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Properties', { selector: 'summary' }));
  expect(await screen.findByRole('region', { name: 'Previous description' })).toHaveTextContent('Old description');
  expect(screen.getByRole('region', { name: 'Current description' })).toHaveTextContent('New description');
});

it('navigates same-name program/AOI routines and preserves independent FBD sheets across tabs and theme changes', async () => {
  const view = render(<L5XLayoutDiffViewer {...props} />);
  const program = await screen.findByRole('button', { name: 'Program Shared / Logic', pressed: true });
  const aoi = screen.getByRole('button', { name: 'AOI Shared / Logic' });
  expect(program).toHaveAttribute('aria-pressed', 'true');
  expect(aoi).toHaveTextContent('Modified');
  fireEvent.click(aoi);
  const previous = screen.getByRole('region', { name: 'Previous version routine' });
  const current = screen.getByRole('region', { name: 'Current version routine' });
  const secondSheet = within(previous).getByRole('tab', { name: 'Sheet 2' });
  fireEvent.click(secondSheet);
  expect(secondSheet).toHaveAttribute('aria-selected', 'true');
  expect(within(current).getByRole('tab', { name: 'Sheet 1' })).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(program);
  expect(screen.getByRole('region', { name: 'Program Shared / Logic comparison' })).toHaveTextContent('Output := 2;');
  fireEvent.click(aoi);
  expect(within(screen.getByRole('region', { name: 'Previous version routine' })).getByRole('tab', { name: 'Sheet 2' })).toBe(secondSheet);
  expect(secondSheet).toHaveAttribute('aria-selected', 'true');
  state.theme = 'dark';
  view.rerender(<L5XLayoutDiffViewer {...props} />);
  expect(secondSheet).toHaveAttribute('aria-selected', 'true');
  expect(within(screen.getByRole('region', { name: 'Current version routine' })).getByRole('tab', { name: 'Sheet 1' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByRole('img', { name: /changed entries/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Add-On Instructions' } });
  expect(screen.queryByRole('button', { name: 'Program Shared / Logic' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'AOI Shared / Logic' })).toBeInTheDocument();
});

it('retains added and deleted owner context without comparison badges', async () => {
  setSources(sourceXml('program', routineXml('ST'), 'DeletedOwner'), sourceXml('aoi', routineXml('FBD'), 'AddedOwner'));
  render(<L5XLayoutDiffViewer {...props} />);
  const removed = await screen.findByRole('button', { name: 'Program DeletedOwner / Logic' });
  const added = screen.getByRole('button', { name: 'AOI AddedOwner / Logic' });
  expect(removed).toHaveTextContent('Removed');
  expect(added).toHaveTextContent('Added');
  expect(within(removed).queryByRole('img', { name: /changed entries/ })).not.toBeInTheDocument();
  expect(within(added).queryByRole('img', { name: /changed entries/ })).not.toBeInTheDocument();
  fireEvent.click(added);
  expect(screen.getByRole('region', { name: 'AOI AddedOwner / Logic comparison' })).toHaveTextContent('Added');
});
