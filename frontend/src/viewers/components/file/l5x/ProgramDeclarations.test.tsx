import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { navigationDocument, navigationSource } from '../../shared/l5x-navigation.test-support';
import ProgramDeclarations, { programDeclarationRows } from './ProgramDeclarations';

it('preserves ordinary tags, local declarations and parameters with equal names and filters exact exported Usage', () => {
  const { controller, document } = navigationDocument();
  const program = controller.programs[1];
  const rows = programDeclarationRows(program, document);
  expect(rows.map(row => [row.kind, row.usage])).toEqual([['tag', 'Input'], ['local', 'Local'], ['parameter', 'Output']]);
  expect(rows[0].value).toBe(program.tags[0]);
  render(<ProgramDeclarations program={program} document={document} catalog={controller.dataTypes} />);
  const table = () => within(screen.getByRole('table', { name: 'Program declarations' }));
  expect(table().getAllByRole('button')).toHaveLength(3);
  expect(table().getByRole('row', { name: /1. Shared DINT Input 7/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'All usages' }));
  fireEvent.click(screen.getByRole('button', { name: 'Local' }));
  expect(table().getAllByRole('button')).toHaveLength(1);
  expect(table().getByRole('row', { name: /Shared DINT Local 0/ })).toBeVisible();
  fireEvent.click(table().getByRole('button'));
  expect(screen.getByRole('row', { name: 'Usage Local' })).toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: 'Find program declaration' }), { target: { value: 'absent' } });
  expect(table().queryAllByRole('button')).toHaveLength(0);
});

it('preserves every exported Usage string, including missing, empty and future values', () => {
  const usages = ['Input', 'Output', 'InOut', 'Public', 'Local', 'Static', 'Normal', 'NULL', 'VendorUsage', '', undefined];
  const declarations = usages.map((usage, index) => `<Tag Name="Role${index}" DataType="DINT" TagType="Base"${usage === undefined ? '' : ` Usage="${usage}"`}/>`).join('');
  const { controller, document } = navigationDocument(navigationSource().replace('<Tags><Tag Name="Shared"', `<Tags>${declarations}<Tag Name="Shared"`));
  const rows = programDeclarationRows(controller.programs[1], document);
  expect(rows.slice(0, usages.length).map(row => row.usage)).toEqual(usages);
});
