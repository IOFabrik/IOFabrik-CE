import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import L5XLayoutDiffViewer from './L5XLayoutDiffViewer';
import { clearCachedL5XDiffTabState } from './useDiffTabs';
import type { DocumentRevisionInput } from 'ladder-visualizer';
import { sourceXml } from './routine-fixtures.test-support';

const state = vi.hoisted(() => ({ theme: 'light' }));
vi.mock('../../../../context/LayoutContext', () => ({ useLayout: () => ({ theme: state.theme }) }));
let oldInput: DocumentRevisionInput;
let newInput: DocumentRevisionInput;
function setSources(previous: string, current = previous): void {
  oldInput = { state: 'present', source: previous };
  newInput = { state: 'present', source: current };
}
const props = { get oldInput() { return oldInput; }, get newInput() { return newInput; }, repoPath: '/repo', filePath: 'Entities.L5X', fileStatus: 'modified',
  oldSide: { kind: 'ref' as const, ref: 'before', path: 'Entities.L5X' },
  newSide: { kind: 'working' as const, absolutePath: '/repo/Entities.L5X', path: 'Entities.L5X' } };
const source = (current: boolean, catalog = 'OldDevice') => sourceXml('program', '')
  .replace('<Program Name="Shared">', `<Program Name="Shared" Disabled="${current}">`)
  .replace('</Controller>', `<Modules><Module Name="Device" CatalogNumber="${catalog}" Inhibited="${current}" MajorFault="false" SafetyEnabled="false"><Ports /></Module></Modules></Controller>`);

beforeEach(() => {
  state.theme = 'light';
  clearCachedL5XDiffTabState('/repo|Entities.L5X');
  setSources(source(false), source(true, 'NewDevice'));
});

it('navigates property-only changes, preserves active metadata through theme, reload and reopen, and prunes removed entries', async () => {
  const view = render(<L5XLayoutDiffViewer {...props} />);
  const program = await screen.findByRole('button', { name: 'Shared' });
  await waitFor(() => expect(program).toHaveAttribute('aria-pressed', 'true'));
  expect(screen.getByRole('row', { name: 'Disabled modified false true' })).toBeVisible();
  const module = screen.getByRole('button', { name: 'NewDevice Device' });
  fireEvent.click(module);
  expect(screen.getByRole('region', { name: 'Device Module comparison' })).toHaveTextContent('NewDevice');
  expect(screen.getByRole('button', { name: 'OldDevice Device' })).toHaveAttribute('aria-pressed', 'true');
  state.theme = 'dark';
  view.rerender(<L5XLayoutDiffViewer {...props} />);
  expect(module).toHaveAttribute('aria-pressed', 'true');
  setSources(source(false), source(true, 'ReloadedDevice'));
  view.rerender(<L5XLayoutDiffViewer {...props} />);
  await screen.findByRole('row', { name: 'CatalogNumber modified OldDevice ReloadedDevice' });
  expect(screen.getByRole('button', { name: 'ReloadedDevice Device' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'OldDevice Device' })).toHaveAttribute('aria-pressed', 'true');
  view.unmount();
  const reopened = render(<L5XLayoutDiffViewer {...props} />);
  await screen.findByRole('row', { name: 'CatalogNumber modified OldDevice ReloadedDevice' });
  setSources(source(false), source(true));
  reopened.rerender(<L5XLayoutDiffViewer {...props} />);
  await screen.findByRole('row', { name: 'Inhibited modified false true' });
  // Remove the module change while retaining program metadata.
  setSources(source(false), source(false).replace('Disabled="false"', 'Disabled="true"'));
  reopened.rerender(<L5XLayoutDiffViewer {...props} />);
  // The module no longer has a proved comparison destination. Prune it instead of pairing unchanged names.
  const fallback = await screen.findByRole('region', { name: 'Shared Program comparison' });
  expect(within(fallback).getByRole('row', { name: 'Disabled modified false true' })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole('tab', { name: /Device/ })).not.toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'Shared' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('button', { name: /^(NewDevice|ReloadedDevice|OldDevice) Device$/ })).not.toBeInTheDocument();
});
