import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { NormalizedProgram, NormalizedTag } from 'ladder-visualizer';
import { navigationDocument, navigationSource } from '../../shared/l5x-navigation.test-support';
import ProgramDeclarations, { programDeclarationRows } from './ProgramDeclarations';

it('reads value summaries only for mounted rows while searching all normalized header metadata', () => {
  const visited = new Set<number>();
  const program: NormalizedProgram = { name: 'Main', routines: [], localTags: [], parameters: [], tags: Array.from({ length: 600 }, (_, index): NormalizedTag => ({
    name: `Tag${index}`, tagType: 'Alias', aliasFor: index === 599 ? 'RemoteTarget' : 'Other', dataType: 'DINT', scope: 'Program', programName: 'Main',
    get value() { visited.add(index); return 100000 + index; },
  })) };
  render(<ProgramDeclarations program={program} catalog={[]} />);
  expect(visited.size).toBeLessThan(40);
  expect(visited.has(599)).toBe(false);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find program declaration' }), { target: { value: 'RemoteTarget' } });
  expect(screen.getByRole('button', { name: 'Expand Tag599' })).toBeVisible();
  expect(visited.has(500)).toBe(false);
  visited.clear();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find program declaration' }), { target: { value: '100599' } });
  expect(screen.queryByRole('button', { name: 'Expand Tag599' })).not.toBeInTheDocument();
  expect(visited.size).toBe(0);
});

it('preserves equal declaration names and exported Usage cells without a Usage dropdown', () => {
  const { controller, document } = navigationDocument();
  const program = controller.programs[1];
  const rows = programDeclarationRows(program, document);
  expect(rows.map(row => [row.kind, row.usage])).toEqual([['tag', 'Input'], ['local', 'Local'], ['parameter', 'Output']]);
  expect(rows[0].value).toBe(program.tags[0]);
  render(<ProgramDeclarations program={program} document={document} catalog={controller.dataTypes} />);
  const table = () => within(screen.getByRole('table', { name: 'Parameters and Local Tags' }));
  expect(table().getAllByRole('button', { name: 'Expand Shared' })).toHaveLength(3);
  expect(table().getByRole('row', { name: /Shared DINT Input 7/ })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'All usages' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find program declaration' }), { target: { value: 'Local' } });
  const local = table().getByRole('row', { name: /Shared DINT Local 0/ });
  fireEvent.click(within(local).getByRole('button', { name: 'Expand Shared' }));
  expect(screen.getByRole('row', { name: 'Usage Local' })).toBeVisible();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find program declaration' }), { target: { value: 'absent' } });
  expect(table().queryAllByRole('button', { expanded: true })).toHaveLength(0);
});

it('preserves every exported Usage string, including missing, empty and future values', () => {
  const usages = ['Input', 'Output', 'InOut', 'Public', 'Local', 'Static', 'Normal', 'NULL', 'VendorUsage', '', undefined];
  const declarations = usages.map((usage, index) => `<Tag Name="Role${index}" DataType="DINT" TagType="Base"${usage === undefined ? '' : ` Usage="${usage}"`}/>`).join('');
  const { controller, document } = navigationDocument(navigationSource().replace('<Tags><Tag Name="Shared"', `<Tags>${declarations}<Tag Name="Shared"`));
  const rows = programDeclarationRows(controller.programs[1], document);
  expect(rows.slice(0, usages.length).map(row => row.usage)).toEqual(usages);
});
