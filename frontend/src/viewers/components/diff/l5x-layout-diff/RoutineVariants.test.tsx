import { fireEvent, render, screen, within } from '@testing-library/react';
import { diffDocuments, type NormalizedController } from 'ladder-visualizer';
import { expect, it } from 'vitest';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { RoutineContentDiff } from './RoutineContentDiff';
import { NavigationComparisonInspector } from './NavigationComparisonInspector';
import { withComparisonOrganizer } from './comparison-organizer';

// Controlled native/foreign and online-edit probes, not claimed as Studio exports.
const source = (body: string) => `<RSLogix5000Content TargetType="Controller" TargetName="C" SoftwareRevision="34.01"><Controller Name="C">${body}</Controller></RSLogix5000Content>`;
function compare(previous: string, current: string) {
  const result = diffDocuments({ state: 'present', source: source(previous) }, { state: 'present', source: source(current) });
  if (!result.typed) throw new Error('Expected a supported comparison');
  if (result.oldRevision.state !== 'present' || result.newRevision.state !== 'present') throw new Error('Expected both source revisions');
  const oldDocument = result.oldRevision.parseResult?.data;
  const newDocument = result.newRevision.parseResult?.data;
  const oldController = oldDocument?.resources.find(resource => resource.kind === 'controller')?.data as NormalizedController;
  const newController = newDocument?.resources.find(resource => resource.kind === 'controller')?.data as NormalizedController;
  const model = buildL5XDiffLayoutViewModel({ oldController, newController, diff: result.typed });
  return { result, model, oldDocument, newDocument };
}
const edits = (value: number, extra = '') => `<Programs><Program Name="P"><Routines><Routine Name="Logic" Type="ST"><STContent OnlineEditType="Current"><Line Number="7"><![CDATA[Output := 1;]]></Line></STContent><STContent OnlineEditType="PendingEdits"><Line Number="12"><![CDATA[Output := ${value};]]></Line></STContent>${extra}</Routine></Routines></Program></Programs>`;

it('selects exact ST edit bodies separately without flattening Current and PendingEdits', () => {
  const value = compare(edits(2), edits(3));
  const entity = Object.values(value.model.entitiesByTabId).find(item => item.kind === 'routine');
  if (!entity || entity.kind !== 'routine') throw new Error('Expected a routine comparison');
  render(<RoutineContentDiff entity={entity} />);
  const table = screen.getByRole('table', { name: 'Structured Text comparison' });
  expect(table).toHaveTextContent('Output := 2;');
  expect(table).toHaveTextContent('Output := 3;');
  expect(table).not.toHaveTextContent('Output := 1;');
  expect(table.querySelector('[data-side="previous"] code')).toHaveAttribute('data-line-number', '12');
  fireEvent.change(screen.getByRole('combobox', { name: 'Routine edit body' }), { target: { value: '0' } });
  const current = screen.getByRole('table', { name: 'Structured Text comparison' });
  expect(current).toHaveTextContent('Output := 1;');
  expect(current).not.toHaveTextContent('Output := 3;');
  expect(current.querySelector('[data-side="current"] code')).toHaveAttribute('data-line-number', '7');
});

it('shows Raw recovery for an unavailable body while retaining independently paired bodies', () => {
  const value = compare(edits(2), edits(3));
  const entity = Object.values(value.model.entitiesByTabId).find(item => item.kind === 'routine');
  if (!entity || entity.kind !== 'routine') throw new Error('Expected a routine comparison');
  // Controlled public-record input tests the caller's availability contract.
  // An ambiguous whole routine can also be omitted from the typed model entirely.
  entity.routineDiff.editComparisons = entity.routineDiff.editComparisons?.map(edit =>
    edit.onlineEditType === 'PendingEdits' ? { onlineEditType: edit.onlineEditType, state: 'unavailable' } : edit);
  render(<RoutineContentDiff entity={entity} />);
  const selector = screen.getByRole('combobox', { name: 'Routine edit body' });
  const options = within(selector).getAllByRole('option');
  expect(options).toHaveLength(2);
  fireEvent.change(selector, { target: { value: '1' } });
  expect(screen.getByText(/body comparison is unavailable.*Raw/i)).toBeVisible();
  expect(screen.queryByRole('table', { name: 'Structured Text comparison' })).not.toBeInTheDocument();
  fireEvent.change(selector, { target: { value: '0' } });
  expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Output := 1;');
});

it('uses reported AOI declaration records in organizer navigation and leaves foreign changes outside Pretty', () => {
  const definition = (type: string, usage: string) => `<AddOnInstructionDefinitions><AddOnInstructionDefinition Name="A"><Parameters><Parameter Name="Known" DataType="${type}" Usage="Input"/><Parameter xmlns="urn:foreign" Name="Foreign" DataType="DINT" Usage="${usage}"/></Parameters><Routines/></AddOnInstructionDefinition></AddOnInstructionDefinitions>`;
  const value = compare(definition('DINT', 'Input'), definition('REAL', 'Output'));
  expect(value.result.typed?.aois[0].parameterDiffs?.map(parameter => parameter.name)).toEqual(['Known']);
  const model = withComparisonOrganizer(value.model, value.oldDocument, value.newDocument);
  const entity = Object.values(model.entitiesByTabId).find(item => item.kind === 'navigation' && item.newData?.type === 'aoi-parameters');
  if (!entity || entity.kind !== 'navigation') throw new Error('Expected AOI declaration navigation');
  render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={() => {}} />);
  const table = screen.getByRole('table', { name: 'AOI parameter changes' });
  expect(table).toHaveTextContent('Known');
  expect(table).toHaveTextContent('DINT');
  expect(table).toHaveTextContent('REAL');
  expect(table).not.toHaveTextContent('Foreign');
});
