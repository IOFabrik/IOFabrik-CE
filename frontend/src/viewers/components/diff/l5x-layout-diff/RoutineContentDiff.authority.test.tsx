import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { diffControllers } from 'ladder-visualizer';
import { ACDComparisonCapture } from '../../../../../bindings/iofabrik/services/models';
import { capture, revision, routinePath, stPath } from '../acd-comparison-fixtures.test-support';
import { openCapturedACDComparison } from '../complete-acd-reference.test-support';
import { controller, routineXml } from './routine-fixtures.test-support';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { RoutineDiffInspector } from './RoutineDiffInspector';

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => vi.unstubAllGlobals());

it('shows authoritative FBD field records and real sheet numbers beside complete original bodies', async () => {
  const previous = controller('program', routineXml('FBD'));
  const current = controller('program', routineXml('FBD').replace('X="20"', 'X="80"'));
  const model = buildL5XDiffLayoutViewModel({ oldController: previous, newController: current, diff: diffControllers(previous, current) });
  const entity = Object.values(model.entitiesByTabId).find(item => item.kind === 'routine');
  if (!entity || entity.kind !== 'routine') throw new Error('Expected actual FBD routine comparison');
  const supplied = entity.routineDiff.fbdDiff!;
  expect(supplied.sheets[0].elements[0].propertyChanges).toContainEqual(expect.objectContaining({ property: 'position.x', oldValue: '20', newValue: '80' }));
  const view = render(<RoutineDiffInspector entity={entity} isDarkMode={false} />);
  const direct = within(screen.getByRole('region', { name: 'Direct FBD changes' }));
  expect(direct.getByText('position.x')).toBeVisible();
  expect(direct.getByText('Sheet 1')).toBeVisible();
  expect(direct.queryByText(/old-0-new-0/)).not.toBeInTheDocument();
  const oldBody = within(screen.getByRole('region', { name: 'Previous version routine' }));
  const newBody = within(screen.getByRole('region', { name: 'Current version routine' }));
  const oldSheet = await oldBody.findByRole('tab', { name: 'Sheet 2' });
  expect(oldBody.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Sheet 1', 'Sheet 2']);
  fireEvent.click(oldSheet);
  view.rerender(<RoutineDiffInspector entity={entity} isDarkMode />);
  expect(oldSheet).toHaveAttribute('aria-selected', 'true');
  expect(newBody.getByRole('tab', { name: 'Sheet 1' })).toHaveAttribute('aria-selected', 'true');
  expect(entity.routineDiff.fbdDiff).toBe(supplied);
});

it('keeps a sibling ST body edit neutral when the descriptor record only changes its description', async () => {
  const descriptor = (description: string) => `<Routine Name="Logic" Type="ST"><Description>${description}</Description><STContent/></Routine>`;
  const comparison = await openCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, undefined, { [routinePath]: descriptor('Before') }),
    revision(2, undefined, { [routinePath]: descriptor('After') }), [routinePath, stPath],
  )), new AbortController().signal);
  const subject = comparison.subjects.find(item => item.record.file.path.endsWith(routinePath))!;
  const previous = comparison.previous.preview!.parseResult.data!.resources.find(resource => resource.kind === 'controller')!.data;
  const current = comparison.current.preview!.parseResult.data!.resources.find(resource => resource.kind === 'controller')!.data;
  const model = buildL5XDiffLayoutViewModel({ oldController: previous, newController: current, diff: subject.scoped!.typed! });
  const entity = Object.values(model.entitiesByTabId).find(item => item.kind === 'routine');
  if (!entity || entity.kind !== 'routine') throw new Error('Expected the actual descriptor routine record');
  expect(entity.routineDiff.propertyChanges).toContainEqual(expect.objectContaining({ property: 'description', oldValue: 'Before', newValue: 'After' }));
  expect(entity.routineDiff.stDiff).toBeUndefined();
  render(<RoutineDiffInspector entity={entity} isDarkMode={false} />);
  expect(screen.queryByRole('table', { name: 'Structured Text comparison' })).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Previous version' })).toHaveTextContent('Value := 1;');
  expect(screen.getByRole('region', { name: 'Current version' })).toHaveTextContent('Value := 2;');
});

it('keeps complete unchanged RLL body context visible beside a direct header edit', () => {
  const previous = controller('program', routineXml('RLL').replace('<RLLContent>', '<Description>Before</Description><RLLContent>'));
  const current = controller('program', routineXml('RLL').replace('<RLLContent>', '<Description>After</Description><RLLContent>'));
  const model = buildL5XDiffLayoutViewModel({ oldController: previous, newController: current, diff: diffControllers(previous, current) });
  const entity = Object.values(model.entitiesByTabId).find(item => item.kind === 'routine');
  if (!entity || entity.kind !== 'routine') throw new Error('Expected actual RLL header comparison');
  expect(entity.routineDiff.rungDiffs ?? []).toEqual([]);
  render(<RoutineDiffInspector entity={entity} isDarkMode={false} />);
  expect(screen.getByRole('region', { name: 'Previous version' })).toHaveTextContent('Previous version (RLL)');
  expect(screen.getByRole('region', { name: 'Current version' })).toHaveTextContent('Current version (RLL)');
});
