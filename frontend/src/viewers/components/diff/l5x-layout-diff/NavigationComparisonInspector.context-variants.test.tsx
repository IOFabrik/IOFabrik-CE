import { render, screen, within } from '@testing-library/react';
import { diffDocuments } from 'ladder-visualizer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NavigationComparisonInspector } from './NavigationComparisonInspector';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { buildComparisonOrganizer } from './comparison-organizer';

// Expose the real ladder rows without depending on JSDOM viewport measurements.
vi.mock('@tanstack/react-virtual', () => ({ useVirtualizer: ({ count }: { count: number }) => ({
  getTotalSize: () => count * 300,
  getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 300 })),
  measureElement: () => {},
}) }));
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => vi.unstubAllGlobals());

type Owner = 'program' | 'aoi';
type Language = 'ST' | 'RLL' | 'FBD';
const cases = (['program', 'aoi'] as const).flatMap(owner => (['ST', 'RLL'] as const).flatMap(language =>
  (['old', 'new'] as const).map(side => ({ owner, language, side }))));
const content = (language: Language, name: string, label?: string) => {
  const attributes = label === undefined ? '' : ` OnlineEditType="${label}"`;
  if (language === 'ST') return `<STContent${attributes}><Line Number="7"><![CDATA[${name} := 1;]]></Line></STContent>`;
  if (language === 'RLL') return `<RLLContent${attributes}><Rung Number="7" Type="N"><Text><![CDATA[OTE(${name});]]></Text></Rung></RLLContent>`;
  return `<FBDContent${attributes}><Sheet Number="1"><IRef ID="1" X="0" Y="0" Operand="${name}" /></Sheet></FBDContent>`;
};

// Controlled XML probes, not claimed as Studio exports.
function context(owner: Owner, language: Language, body: string, side: 'old' | 'new' = 'new') {
  const routine = `<Routines><Routine Name="Logic" Type="${language}">${body}</Routine></Routines>`;
  const owned = owner === 'program' ? `<Programs><Program Name="P">${routine}</Program></Programs>`
    : `<AddOnInstructionDefinitions><AddOnInstructionDefinition Name="A" Revision="1.0">${routine}</AddOnInstructionDefinition></AddOnInstructionDefinitions>`;
  const source = (description: string) => `<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Description>${description}</Description>${owned}</Controller></RSLogix5000Content>`;
  const result = diffDocuments({ state: 'present', source: source('before') }, { state: 'present', source: source('after') });
  if (result.oldRevision.state !== 'present' || result.newRevision.state !== 'present' || !result.typed) throw new Error('Expected comparison');
  const oldDocument = result.oldRevision.parseResult.data!;
  const newDocument = result.newRevision.parseResult.data!;
  const oldController = oldDocument.resources.find(resource => resource.kind === 'controller')!.data;
  const newController = newDocument.resources.find(resource => resource.kind === 'controller')!.data;
  const model = buildL5XDiffLayoutViewModel({ oldController, newController, diff: result.typed });
  const organizer = buildComparisonOrganizer({ oldContext: { state: 'available', controller: oldController, document: oldDocument },
    newContext: { state: 'available', controller: newController, document: newDocument },
    changes: Object.values(model.entitiesByTabId).filter(item => item.kind !== 'navigation'), correspondence: result.typed.correspondence });
  const entity = Object.values(organizer.entitiesByTabId).find(item => {
    const selection = side === 'old' ? item.oldSelection : item.newSelection;
    return selection?.data.type === (owner === 'program' ? 'routine' : 'aoi-routine');
  });
  if (!entity) throw new Error('Expected unchanged routine context');
  expect(entity.changes).toEqual([]);
  return { entity, result, document: side === 'old' ? oldDocument : newDocument };
}

it.each(cases)('shows one $owner $language edit body and names the other in the $side revision', ({ owner, language, side }) => {
  const { entity } = context(owner, language, content(language, 'PendingOnly', 'PendingEdits') + content(language, 'OriginalOnly', 'Original'), side);
  render(<NavigationComparisonInspector entity={entity} onOpen={vi.fn()} />);
  const view = within(screen.getByRole('region', { name: side === 'old' ? 'Previous version' : 'Current version' }));
  expect(view.getByRole('status')).toHaveTextContent('This routine has online edits. These bodies are not shown: PendingEdits. Use Raw to inspect them.');
  expect(view.getAllByText(/OriginalOnly/).length).toBeGreaterThan(0);
  expect(view.queryByText(/PendingOnly/)).not.toBeInTheDocument();
});

it.each(cases)('names a second $owner $language body with the same edit label in the $side revision', ({ owner, language, side }) => {
  const { entity, result } = context(owner, language, content(language, 'CurrentOnly', 'Current') + content(language, 'PendingOnly', 'Current'), side);
  expect(result.coverage.limits.some(limit => limit.code === 'UNAVAILABLE_ROUTINE_CONTENT')).toBe(true);
  render(<NavigationComparisonInspector entity={entity} onOpen={vi.fn()} />);
  const view = within(screen.getByRole('region', { name: side === 'old' ? 'Previous version' : 'Current version' }));
  expect(view.getByRole('status')).toHaveTextContent('These bodies are not shown: Current. Use Raw');
  expect(view.queryByRole('combobox')).not.toBeInTheDocument();
  expect(view.getAllByText(/CurrentOnly/).length).toBeGreaterThan(0);
  expect(view.queryByText(/PendingOnly/)).not.toBeInTheDocument();
});

it.each((['program', 'aoi'] as const).flatMap(owner => (['marked', 'multiple'] as const).map(variant => ({ owner, variant }))))
  ('shows the diagram of $owner FBD $variant edit bodies', ({ owner, variant }) => {
    const { entity } = context(owner, 'FBD', content('FBD', 'CurrentOnly', 'Current') + (variant === 'multiple' ? content('FBD', 'PendingOnly', 'PendingEdits') : ''));
    render(<NavigationComparisonInspector entity={entity} onOpen={vi.fn()} />);
    const view = within(screen.getByRole('region', { name: 'Current version' }));
    expect(view.getByRole('tablist', { name: 'Function block diagram sheets' })).toBeVisible();
    if (variant === 'marked') expect(view.queryByText(/online edits/)).not.toBeInTheDocument();
    else expect(view.getByText(/These bodies are not shown: PendingEdits/)).toBeVisible();
  });

it('names a body with an empty label next to a body without one', () => {
  const { entity } = context('program', 'ST', content('ST', 'EmptyOnly', '') + content('ST', 'UnmarkedOnly'));
  render(<NavigationComparisonInspector entity={entity} onOpen={vi.fn()} />);
  const view = within(screen.getByRole('region', { name: 'Current version' }));
  expect(view.getByRole('status')).toHaveTextContent('These bodies are not shown: Empty edit label.');
  expect(view.getAllByText(/UnmarkedOnly/).length).toBeGreaterThan(0);
  expect(view.queryByText(/EmptyOnly/)).not.toBeInTheDocument();
});

it.each((['program', 'aoi'] as const).flatMap(owner => (['ST', 'RLL', 'FBD'] as const).map(language => ({ owner, language }))))(
  'retains ordinary single-body $owner $language context', ({ owner, language }) => {
    const { entity } = context(owner, language, content(language, 'SingleOnly'));
    render(<NavigationComparisonInspector entity={entity} onOpen={vi.fn()} />);
    const view = within(screen.getByRole('region', { name: 'Current version' }));
    expect(view.queryByText(/body.*unavailable.*Raw/i)).not.toBeInTheDocument();
    expect(view.getByText('Properties')).toBeVisible();
    if (language === 'FBD') expect(view.getByRole('tablist', { name: 'Function block diagram sheets' })).toBeVisible();
    else expect(view.getAllByText(/SingleOnly/).length).toBeGreaterThan(0);
  });

it('offers Raw when routine body source ownership is unavailable', () => {
  const { entity, document } = context('program', 'ST', content('ST', 'CurrentOnly', 'Current') + content('ST', 'PendingOnly', 'PendingEdits'));
  document.sourceElements = document.sourceElements?.filter(element => element.name !== 'Routine');
  render(<NavigationComparisonInspector entity={entity} onOpen={vi.fn()} />);
  const view = within(screen.getByRole('region', { name: 'Current version' }));
  expect(view.getByRole('status')).toHaveTextContent(/body.*unavailable.*Raw/i);
  expect(view.queryByText(/CurrentOnly|PendingOnly/)).not.toBeInTheDocument();
});

it.each((['program', 'aoi'] as const).flatMap(owner => (['ST', 'RLL', 'FBD'] as const).map(language => ({ owner, language }))))(
  'offers Raw for $owner $language context without a source document', ({ owner, language }) => {
    const { entity } = context(owner, language, content(language, 'UnverifiedOnly'));
    if (entity.newContext.state !== 'available') throw new Error('Expected current context');
    entity.newContext = { state: 'available', controller: entity.newContext.controller };
    render(<NavigationComparisonInspector entity={entity} onOpen={vi.fn()} />);
    const view = within(screen.getByRole('region', { name: 'Current version' }));
    expect(view.getByRole('status')).toHaveTextContent(/body.*unavailable.*Raw/i);
    expect(view.queryByText(/UnverifiedOnly/)).not.toBeInTheDocument();
    expect(view.queryByRole('tablist', { name: 'Function block diagram sheets' })).not.toBeInTheDocument();
  });
