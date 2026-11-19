import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diffControllers, type NormalizedController, type NormalizedRoutineType } from 'ladder-visualizer';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { RoutineDiffInspector } from './RoutineDiffInspector';
import { controller, routineXml } from './routine-fixtures.test-support';
import type { L5XDiffRoutineEntity, RoutineOwnerKind } from './types';

function entity(before: NormalizedController, after: NormalizedController): L5XDiffRoutineEntity {
  const model = buildL5XDiffLayoutViewModel({ oldController: before, newController: after, diff: diffControllers(before, after) });
  const routine = Object.values(model.entitiesByTabId).find(item => item.kind === 'routine');
  if (!routine || routine.kind !== 'routine') throw new Error('Expected routine diff');
  return routine;
}

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => vi.unstubAllGlobals());

for (const owner of ['program', 'aoi'] as RoutineOwnerKind[]) describe(`${owner} routine presentation`, () => {
  it('shares highlighted ST lines with exact source numbers and no excerpt reads', () => {
    const routine = entity(controller(owner, routineXml('ST')), controller(owner, routineXml('ST', 'new')));
    routine.oldRoutine!.stContent = [{ number: 7, text: 'Supplied := OldValue;' }, { number: 12, text: '' }];
    routine.newRoutine!.stContent = [{ number: 8, text: 'Supplied := NewValue;' }, { number: 13, text: '' }];
    render(<RoutineDiffInspector entity={routine} isDarkMode={false} />);
    const comparison = screen.getByRole('table', { name: 'Structured Text comparison' });
    expect(comparison.querySelector('[data-side="previous"] code[data-line-number="7"]')).toHaveTextContent('Supplied := OldValue;');
    expect(comparison.querySelector('[data-side="current"] code[data-line-number="8"]')).toHaveTextContent('Supplied := NewValue;');
    expect(comparison.querySelector('[data-side="previous"] code[data-line-number="12"]')).toHaveTextContent('');
    expect(comparison.querySelector('.st-operator')).toBeInTheDocument();
    expect(screen.queryByText('Output := 1;')).not.toBeInTheDocument();
  });

  it.each(['added', 'removed'] as const)('distinguishes an absent %s ST side from an empty routine', kind => {
    const old = controller(owner, kind === 'added' ? '' : routineXml('ST'));
    const newer = controller(owner, kind === 'removed' ? '' : routineXml('ST', 'new'));
    render(<RoutineDiffInspector entity={entity(old, newer)} isDarkMode={false} />);
    const comparison = screen.getByRole('table', { name: 'Structured Text comparison' });
    expect(within(comparison).getByText('Not present')).toBeInTheDocument();
    expect(comparison).toHaveTextContent(kind === 'added' ? 'Output := 2;' : 'Output := 1;');
  });

  it('renders direct FBD records and preserves independent full source sheets', () => {
    const routine = entity(controller(owner, routineXml('FBD')), controller(owner, routineXml('FBD', 'new')));
    const view = render(<RoutineDiffInspector entity={routine} isDarkMode={false} />);
    expect(screen.getByText('Logic changes')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Direct FBD changes' })).toHaveTextContent('operand');
    const previous = within(screen.getByRole('region', { name: 'Previous version routine' }));
    const current = within(screen.getByRole('region', { name: 'Current version routine' }));
    const sheet = previous.getByRole('tab', { name: 'Sheet 2' });
    fireEvent.click(sheet);
    view.rerender(<RoutineDiffInspector entity={routine} isDarkMode />);
    expect(sheet).toHaveAttribute('aria-selected', 'true');
    expect(current.getByRole('tab', { name: 'Sheet 1' })).toHaveAttribute('aria-selected', 'true');
    expect(view.container.querySelector('.fbd-diff')).not.toBeInTheDocument();
  });

  it.each(['added', 'removed'] as const)('renders the available %s FBD version and its sheet context', kind => {
    const old = controller(owner, kind === 'added' ? '' : routineXml('FBD'));
    const newer = controller(owner, kind === 'removed' ? '' : routineXml('FBD', 'new'));
    render(<RoutineDiffInspector entity={entity(old, newer)} isDarkMode={false} />);
    const available = within(screen.getByRole('region', { name: `${kind === 'added' ? 'Current' : 'Previous'} version routine` }));
    expect(available.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getByRole('region', { name: `${kind === 'added' ? 'Previous' : 'Current'} version routine` })).toHaveTextContent('Routine absent in this version.');
  });

  it.each([['ST', 'FBD'], ['FBD', 'ST'], ['ST', 'RLL'], ['RLL', 'ST'], ['RLL', 'FBD'], ['FBD', 'RLL']] as const)
   ('shows both source types for %s to %s transitions', (oldType: NormalizedRoutineType, newType: NormalizedRoutineType) => {
      render(<RoutineDiffInspector entity={entity(controller(owner, routineXml(oldType)), controller(owner, routineXml(newType, 'new')))} isDarkMode={false} />);
      expect(within(screen.getByRole('region', { name: 'Previous version' })).getByText(`Previous version (${oldType})`)).toBeInTheDocument();
      expect(within(screen.getByRole('region', { name: 'Current version' })).getByText(`Current version (${newType})`)).toBeInTheDocument();
      expect(screen.queryByText(/No changed rung lines/)).not.toBeInTheDocument();
    });
});

it('reports presentation-only FBD changes from the supplied comparison', () => {
  const old = controller('program', routineXml('FBD'));
  const newer = structuredClone(old);
  newer.programs[0].routines[0].fbd!.sheets[0].elements[0].position!.x = '80';
  render(<RoutineDiffInspector entity={entity(old, newer)} isDarkMode={false} />);
  expect(screen.getByText('Presentation changes')).toBeInTheDocument();
});

it.each(['missing', 'duplicate'] as const)('keeps %s FBD source identities unpaired and exposes incomplete/unknown diagnostics', identity => {
  const old = controller('aoi', routineXml('FBD'));
  const newer = structuredClone(old);
  for (const side of [old, newer]) {
    const sheet = side.aois[0].routines[0].fbd!.sheets[0];
    if (identity === 'missing') delete sheet.elements[0].id;
    else sheet.elements.push(structuredClone(sheet.elements[0]));
  }
  const routine = entity(old, newer);
  expect(routine.routineDiff.fbdDiff?.complete).toBe(false);
  render(<RoutineDiffInspector entity={routine} isDarkMode={false} />);
  expect(screen.getByText(/Comparison incomplete. Unpaired items do not establish additions or removals/)).toBeInTheDocument();
  expect(screen.getByText(/Unknown changes/)).toBeInTheDocument();
  expect(screen.getAllByText(/ambiguous|missing/i).length).toBeGreaterThan(0);
});

it('surfaces selected-sheet layout diagnostics without replacing the FBD comparison', () => {
  const old = controller('program', routineXml('FBD'));
  const newer = controller('program', routineXml('FBD', 'new'));
  newer.programs[0].routines[0].fbd!.sheets[0].connections[0].to.elementId = 'missing';
  render(<RoutineDiffInspector entity={entity(old, newer)} isDarkMode={false} />);
  expect(screen.getAllByText(/missing/i).length).toBeGreaterThan(0);
  expect(screen.getByRole('region', { name: 'Previous version routine' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'Current version routine' })).toBeVisible();
});
