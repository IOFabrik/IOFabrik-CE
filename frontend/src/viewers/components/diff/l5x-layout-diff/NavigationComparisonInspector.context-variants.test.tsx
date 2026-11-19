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

it.each(cases)('uses Raw for $owner $language context edit bodies in the $side revision', ({ owner, language, side }) => {
  const { entity } = context(owner, language, content(language, 'CurrentOnly', 'Current') + content(language, 'PendingOnly', 'PendingEdits'), side);
  render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={vi.fn()} />);
  const view = within(screen.getByRole('region', { name: side === 'old' ? 'Previous version' : 'Current version' }));
  expect(view.getByRole('status')).toHaveTextContent(/edit bod.*unavailable.*Raw/i);
  expect(view.queryByText(/CurrentOnly|PendingOnly/)).not.toBeInTheDocument();
});

it.each(cases)('offers Raw for duplicate $owner $language edit labels in the $side revision', ({ owner, language, side }) => {
  const { entity, result } = context(owner, language, content(language, 'CurrentOnly', 'Current') + content(language, 'PendingOnly', 'Current'), side);
  expect(result.coverage.limits.some(limit => limit.code === 'UNAVAILABLE_ROUTINE_CONTENT')).toBe(true);
  render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={vi.fn()} />);
  const view = within(screen.getByRole('region', { name: side === 'old' ? 'Previous version' : 'Current version' }));
  expect(view.getByRole('status')).toHaveTextContent(/edit bod.*unavailable.*Raw/i);
  expect(view.queryByRole('combobox')).not.toBeInTheDocument();
  expect(view.queryByText(/CurrentOnly|PendingOnly/)).not.toBeInTheDocument();
});

it.each((['program', 'aoi'] as const).flatMap(owner => (['marked', 'multiple'] as const).map(variant => ({ owner, variant }))))
  ('offers Raw for unsupported $owner FBD $variant edit bodies', ({ owner, variant }) => {
    const { entity, document } = context(owner, 'FBD', content('FBD', 'CurrentOnly'));
    // The pinned parser cannot normalize FBD edit variants. Controlled public
    // source records verify recovery without inventing independent FBD bodies.
    const body = document.sourceElements!.find(element => element.name === 'FBDContent')!;
    if (variant === 'marked') body.attributes.OnlineEditType = 'Current';
    else document.sourceElements!.push({ ...body, sourcePath: body.sourcePath.replace(/FBDContent\[1\]$/, 'FBDContent[2]') });
    render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={vi.fn()} />);
    const view = within(screen.getByRole('region', { name: 'Current version' }));
    expect(view.getByRole('status')).toHaveTextContent(/bod.*unavailable.*Raw/i);
    expect(view.queryByRole('combobox')).not.toBeInTheDocument();
    expect(view.queryByRole('tablist', { name: 'Function block diagram sheets' })).not.toBeInTheDocument();
  });

it('preserves absent and empty labels without merging their bodies', () => {
  const { entity } = context('program', 'ST', content('ST', 'UnmarkedOnly') + content('ST', 'EmptyOnly', ''));
  render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={vi.fn()} />);
  const view = within(screen.getByRole('region', { name: 'Current version' }));
  expect(view.getByRole('status')).toHaveTextContent(/edit bod.*unavailable.*Raw/i);
  expect(view.queryByText(/UnmarkedOnly|EmptyOnly/)).not.toBeInTheDocument();
});

it.each((['program', 'aoi'] as const).flatMap(owner => (['ST', 'RLL', 'FBD'] as const).map(language => ({ owner, language }))))(
  'retains ordinary single-body $owner $language context', ({ owner, language }) => {
    const { entity } = context(owner, language, content(language, 'SingleOnly'));
    render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={vi.fn()} />);
    const view = within(screen.getByRole('region', { name: 'Current version' }));
    expect(view.queryByText(/body.*unavailable.*Raw/i)).not.toBeInTheDocument();
    expect(view.getByText('Properties')).toBeVisible();
    if (language === 'FBD') expect(view.getByRole('tablist', { name: 'Function block diagram sheets' })).toBeVisible();
    else expect(view.getAllByText(/SingleOnly/).length).toBeGreaterThan(0);
  });

it('offers Raw when routine body source ownership is unavailable', () => {
  const { entity, document } = context('program', 'ST', content('ST', 'CurrentOnly', 'Current') + content('ST', 'PendingOnly', 'PendingEdits'));
  document.sourceElements = document.sourceElements?.filter(element => element.name !== 'Routine');
  render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={vi.fn()} />);
  const view = within(screen.getByRole('region', { name: 'Current version' }));
  expect(view.getByRole('status')).toHaveTextContent(/body.*unavailable.*Raw/i);
  expect(view.queryByText(/CurrentOnly|PendingOnly/)).not.toBeInTheDocument();
});

it.each((['program', 'aoi'] as const).flatMap(owner => (['ST', 'RLL', 'FBD'] as const).map(language => ({ owner, language }))))(
  'offers Raw for $owner $language context without a source document', ({ owner, language }) => {
    const { entity } = context(owner, language, content(language, 'UnverifiedOnly'));
    if (entity.newContext.state !== 'available') throw new Error('Expected current context');
    entity.newContext = { state: 'available', controller: entity.newContext.controller };
    render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={vi.fn()} />);
    const view = within(screen.getByRole('region', { name: 'Current version' }));
    expect(view.getByRole('status')).toHaveTextContent(/body.*unavailable.*Raw/i);
    expect(view.queryByText(/UnverifiedOnly/)).not.toBeInTheDocument();
    expect(view.queryByRole('tablist', { name: 'Function block diagram sheets' })).not.toBeInTheDocument();
  });
