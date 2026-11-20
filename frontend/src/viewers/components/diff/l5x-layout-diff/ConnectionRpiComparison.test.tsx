import { render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { diffControllers } from 'ladder-visualizer';
import { parseL5XDocument } from '../../shared/l5x-document';
import { connectionDocument, moduleConnectionSource, rpiConnection } from '../connection-rpi.test-support';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { EntityDiffInspector } from './EntityDiffInspector';

function show(previous?: string, current?: string) {
  const before = parseL5XDocument(connectionDocument(previous ?? ''));
  const after = parseL5XDocument(connectionDocument(current ?? ''));
  const view = buildL5XDiffLayoutViewModel({ oldController: before.controller!, newController: after.controller!,
    diff: diffControllers(before.controller!, after.controller!) });
  const entity = Object.values(view.entitiesByTabId).find(item => item.kind === 'metadata' && item.target.kind === 'module');
  if (entity?.kind !== 'metadata') throw new Error('Expected a compared module');
  render(<EntityDiffInspector entity={entity} oldDocument={before.data} newDocument={after.data} />);
  return within(screen.getByRole('region', { name: 'Connection RPI comparison' }));
}

it('keeps duplicate and reordered connections in independent revision tables without inferred pairs', () => {
  const comparison = show(moduleConnectionSource(rpiConnection(11111, 'Same') + rpiConnection(33333, 'Same')),
    moduleConnectionSource(rpiConnection(33333, 'Same') + rpiConnection(22222, 'Same')));
  const rows = (side: string) => within(comparison.getByRole('table', { name: `${side} version connections` }))
    .getAllByRole('row').slice(1).map(row => row.textContent);
  expect(rows('Previous')).toEqual(['Same11,111 microsecondsInputInputRecordOutputRecordfalse', 'Same33,333 microsecondsInputInputRecordOutputRecordfalse']);
  expect(rows('Current')).toEqual(['Same33,333 microsecondsInputInputRecordOutputRecordfalse', 'Same22,222 microsecondsInputInputRecordOutputRecordfalse']);
  expect(comparison.queryByText(/added|removed|modified|unchanged/i)).not.toBeInTheDocument();
});

it('retains every normalized connection field when other settings change alongside RPI', () => {
  const comparison = show(moduleConnectionSource(rpiConnection(11111)), moduleConnectionSource(rpiConnection(22222)
    .replace('Name="Main"', 'Name="Renamed"').replace('Type="Input"', 'Type="Output"')
    .replace('Unicast="false"', 'Unicast="true"').replace('InputRecord', 'NewInput').replace('OutputRecord', 'NewOutput')));
  expect(comparison.getByRole('table', { name: 'Previous version connections' })).toHaveTextContent('Main11,111 microsecondsInputInputRecordOutputRecordfalse');
  expect(comparison.getByRole('table', { name: 'Current version connections' })).toHaveTextContent('Renamed22,222 microsecondsOutputNewInputNewOutputtrue');
});

it.each(['added', 'removed'] as const)('distinguishes an absent module from a supplied connection without RPI when %s', kind => {
  const module = moduleConnectionSource('<Connection Name="NoRpi"/>');
  const comparison = show(kind === 'added' ? undefined : module, kind === 'removed' ? undefined : module);
  const absent = kind === 'added' ? 'Previous' : 'Current';
  const present = kind === 'added' ? 'Current' : 'Previous';
  expect(comparison.getByRole('region', { name: `${absent} version connection settings` })).toHaveTextContent('Not present in this version.');
  expect(within(comparison.getByRole('table', { name: `${present} version connections` })).getAllByRole('cell')[1]).toHaveTextContent('Not supplied');
});

it('keeps an exported zero RPI distinct from a missing connection list', () => {
  const comparison = show(moduleConnectionSource(''), moduleConnectionSource(rpiConnection(0)));
  expect(comparison.getByRole('region', { name: 'Previous version connection settings' })).toHaveTextContent('No connections supplied.');
  expect(comparison.getByRole('table', { name: 'Current version connections' })).toHaveTextContent('0 microseconds');
});

it('preserves empty connection settings separately from settings that were not supplied', () => {
  const comparison = show(moduleConnectionSource('<Connection Name="Main" RPI="11111" Type=""/>'),
    moduleConnectionSource('<Connection Name="Main" RPI="22222"/>'));
  const cells = (side: string) => within(comparison.getByRole('table', { name: `${side} version connections` })).getAllByRole('cell');
  expect(cells('Previous')[2]).toHaveTextContent('Empty');
  expect(cells('Current')[2]).toHaveTextContent('Not supplied');
});
