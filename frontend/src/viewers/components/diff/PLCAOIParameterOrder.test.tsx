import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { contentRoot } from './acd-comparison-fixtures.test-support';
import { assertExactPlcRaw, findPlcEntries, plcBridge, plcDocument, plcFormats, renderPairedPlc, type PairedPlcFixture } from './plc-comparison-transport.test-support';

const path = `${contentRoot}/AddOnInstructionDefinitions/Calc/Calc.xml`;
const parameter = (name: string) => `<Parameter Name="${name}" DataType="DINT" Usage="Input"><DefaultData Format="L5K"><![CDATA[42]]></DefaultData></Parameter>`;
const definition = (parameters: string) => `<AddOnInstructionDefinition Name="Calc"><Parameters>${parameters}</Parameters><LocalTags/><Routines/></AddOnInstructionDefinition>`;
const orderFixture = (previous = parameter('Zulu') + parameter('Alpha'), current = parameter('Alpha') + parameter('Zulu')): PairedPlcFixture => {
  const previousFiles = { [path]: definition(previous) }, currentFiles = { [path]: definition(current) };
  return { previousFiles, currentFiles, previousL5X: plcDocument(`<AddOnInstructionDefinitions>${previousFiles[path]}</AddOnInstructionDefinitions>`),
    currentL5X: plcDocument(`<AddOnInstructionDefinitions>${currentFiles[path]}</AddOnInstructionDefinitions>`), subjects: [path] };
};

it.each(plcFormats)('marks the AOI definition for an order-only edit while leaving parameter values neutral through %s', async format => {
  const fixture = orderFixture();
  renderPairedPlc(format, fixture, 'aoi-parameter-order');
  const entries = await findPlcEntries('Calc');
  expect(entries.some(entry => within(entry).queryByText('Modified'))).toBe(true);
  plcBridge.project.mockClear();
  fireEvent.click(entries[0]);
  if (format === 'ACD') {
    const table = await screen.findByRole('table', { name: 'Property comparison' });
    const cells = within(within(table).getByRole('row', { name: /parameterOrder/ })).getAllByRole('cell');
    expect(within(cells[0]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Zulu', 'Alpha']);
    expect(within(cells[1]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Alpha', 'Zulu']);
    expect(plcBridge.project.mock.calls.some(([, request]) => request.kind === 'declaration')).toBe(false);
  } else await screen.findByRole('region', { name: 'AOI declaration changes' });
  expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument();
  const parameters = await findPlcEntries('Parameters', true);
  for (const entry of parameters) expect(within(entry).queryByText('Modified')).not.toBeInTheDocument();
  plcBridge.project.mockClear();
  fireEvent.click(parameters[0]);
  const expand = await screen.findAllByRole('button', { name: 'Expand Zulu' });
  if (format === 'ACD') expect(plcBridge.project.mock.calls.some(([, request]) => request.kind === 'declaration')).toBe(false);
  fireEvent.click(expand[0]);
  if (format === 'ACD') await screen.findByText('No tag or declaration changes.');
  else await screen.findByRole('region', { name: 'Default representations' });
  expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument();
  // Select the definition again so Raw must choose its captured source after leaving the declaration table.
  fireEvent.click((await findPlcEntries('Calc'))[0]);
  if (format === 'ACD') await screen.findByRole('table', { name: 'Property comparison' });
  else await screen.findByRole('region', { name: 'AOI declaration changes' });
  await assertExactPlcRaw(format, fixture, path);
}, 15_000);

it.each(plcFormats)('does not infer parameter order from equal duplicate-name sets through %s', async format => {
  const fixture = orderFixture(parameter('Zulu') + parameter('Alpha') + parameter('Zulu'), parameter('Alpha') + parameter('Zulu') + parameter('Zulu'));
  renderPairedPlc(format, fixture, 'duplicate-aoi-parameter-order');
  const entries = await findPlcEntries('Calc', true);
  for (const entry of entries) expect(within(entry).queryByText('Modified')).not.toBeInTheDocument();
  fireEvent.click(entries[0]);
  if (format === 'ACD') await screen.findByText('The captured source differs. No supported PLC field changes were established.');
  else await screen.findByText(/Context only\. No change was reported by supported comparisons for this entry/);
  expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
  expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument();
  await assertExactPlcRaw(format, fixture, path);
}, 15_000);

it.each(plcFormats)('does not infer parameter order from case-ambiguous names through %s', async format => {
  const fixture = orderFixture(parameter('Command') + parameter('command'), parameter('command') + parameter('Command'));
  renderPairedPlc(format, fixture, 'case-ambiguous-aoi-parameter-order');
  const entries = await findPlcEntries('Calc', true);
  for (const entry of entries) expect(within(entry).queryByText('Modified')).not.toBeInTheDocument();
  fireEvent.click(entries[0]);
  if (format === 'ACD') await screen.findByText('The captured source differs. No supported PLC field changes were established.');
  else await screen.findByText(/Context only\. No change was reported by supported comparisons for this entry/);
  expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
  expect(screen.queryByRole('row', { name: /parameterOrder/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument();
  await assertExactPlcRaw(format, fixture, path);
}, 15_000);

it.each(['previous', 'current'] as const)('keeps %s unavailable ACD parameter headers from proving an order edit', async side => {
  const unavailable = '<EncodedData/>', available = parameter('Alpha') + parameter('Zulu');
  const fixture = orderFixture(side === 'previous' ? unavailable : available, side === 'current' ? unavailable : available);
  // Match the strict backend's refusal rather than allowing this test DOM projection to erase unsupported headers.
  plcBridge.project.mockImplementation((contentBase64: string, request: { kind: string }) => {
    if (request.kind === 'metadata' && Buffer.from(contentBase64, 'base64').toString('utf8').includes(unavailable))
      throw new Error('PREVIEW_PROJECTION_UNAVAILABLE: Captured declaration headers are unavailable.');
  });
  renderPairedPlc('ACD', fixture, `${side}-unavailable-aoi-parameter-order`);
  const entries = await findPlcEntries('Calc', true);
  for (const entry of entries) expect(within(entry).queryByText('Modified')).not.toBeInTheDocument();
  fireEvent.click(entries[0]);
  await screen.findByText('A structured view is unavailable for this selection.');
  expect(plcBridge.project.mock.results.some(result => result.type === 'throw')).toBe(true);
  expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
  await assertExactPlcRaw('ACD', fixture, path);
}, 15_000);
