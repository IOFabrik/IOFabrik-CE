import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, descriptorPath, revision, stPath } from './acd-comparison-fixtures.test-support';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { ACDIndexedCollection } from './ACDIndexedCollection';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

it.each(['previous', 'current'] as const)('keeps a %s context collection unexpanded without an explicit initial target', async side => {
  const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1), revision(2), [stPath],
  )), new AbortController().signal);
  const resolve = vi.fn(comparison.bounded.resolve);
  const tracked = { ...comparison, bounded: { ...comparison.bounded, resolve } };
  const collection = [...buildBoundedCapturedACDNavigation(comparison).selections.values()]
    .find(selection => selection.collection?.side === side && selection.title === 'Controller Tags')!;
  const selection = { ...collection, contextSide: side, collection: { side, items: collection.collection!.items } };
  const view = render(<ACDIndexedCollection selection={selection} comparison={tracked} isDarkMode={false} />);
  expect(screen.getByRole('button', { name: 'Expand Value' })).toBeVisible();
  expect(resolve).not.toHaveBeenCalled();
  view.unmount(); comparison.dispose();
});

it('opens both unchanged parameter defaults through the captured collection without claiming declaration changes', async () => {
  const owner = '<Program Name="P"><Parameters><Parameter Name="Demand" DataType="DINT" Usage="Input"><DefaultData Format="L5K"><![CDATA[42]]></DefaultData></Parameter></Parameters><Routines/></Program>';
  const extra = { [descriptorPath]: owner };
  const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', extra), revision(2, 'Projects/Plant.ACD', extra), [stPath],
  )), new AbortController().signal);
  const resolve = vi.fn(comparison.bounded.resolve);
  const tracked = { ...comparison, bounded: { ...comparison.bounded, resolve } };
  const item = comparison.bounded.current.items.find(item => item.name === 'Demand')!;
  const collection = [...buildBoundedCapturedACDNavigation(comparison).selections.values()]
    .find(selection => selection.collection?.side === 'current' && selection.collection.items.includes(item))!;
  const view = render(<ACDIndexedCollection selection={collection} comparison={tracked} isDarkMode={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Expand Demand' }));
  await screen.findByText('Captured project context. This entry has no direct file comparison in this review.');
  const detail = await resolve.mock.results[0].value;
  expect(detail.state).toBe('context');
  expect([detail.entries[0].previous?.declaration?.model?.kind, detail.entries[0].current?.declaration?.model?.kind])
    .toEqual(['programParameter', 'programParameter']);
  for (const label of ['Previous version', 'Current version']) {
    const side = within(screen.getByRole('region', { name: `${label} captured context` }));
    fireEvent.click(within(side.getByRole('region', { name: 'Default representations' })).getByRole('button', { name: /L5K/ }));
    expect(side.getByRole('region', { name: 'Source default text' })).toHaveTextContent('Source text42');
    expect(side.getByRole('row', { name: 'Usage Input' })).toBeVisible();
  }
  expect(screen.queryByRole('table', { name: 'Declaration changes' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Demand' }));
  expect(screen.queryByRole('region', { name: 'Previous version captured context' })).not.toBeInTheDocument();
  expect(resolve).toHaveBeenCalledOnce();
  view.unmount(); comparison.dispose();
});

it('searches either revision of changed declarations and retains only one expanded model across scrolling', async () => {
  const tags = (old: boolean) => Object.fromEntries(Array.from({ length: 600 }, (_, index) => [
    `${contentRoot}/Tags/Tag${index}.xml`, `<Tag Name="Tag${index}" TagType="Base" DataType="${old && index === 599 ? 'OldOnlyType' : 'DINT'}"><Data Format="L5K"><![CDATA[${index}]]></Data></Tag>`,
  ]));
  const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', tags(true)), revision(2, 'Projects/Plant.ACD', tags(false)),
    [`${contentRoot}/Tags/Tag599.xml`],
  )), new AbortController().signal);
  const resolve = vi.fn(comparison.bounded.resolve), release = vi.fn(comparison.bounded.releaseDetail);
  const tracked = { ...comparison, bounded: { ...comparison.bounded, resolve, releaseDetail: release } };
  const collection = [...buildBoundedCapturedACDNavigation(comparison).selections.values()]
    .find(selection => selection.collection?.side === 'current' && selection.title === 'Controller Tags')!;
  const selected = vi.fn();
  const view = render(<ACDIndexedCollection selection={collection} comparison={tracked} isDarkMode={false} onSelectionChange={selected} />);
  expect(resolve).not.toHaveBeenCalled();
  expect(screen.getAllByRole('button', { expanded: false }).length).toBeLessThan(40);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a declaration' }), { target: { value: 'OldOnlyType' } });
  fireEvent.click(screen.getByRole('button', { name: 'Expand Tag599' }));
  await waitFor(() => expect(screen.getAllByRole('table', { name: 'Member changes' })).toHaveLength(1));
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(selected).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Tag599', path: `${contentRoot}/Tags/Tag599.xml` }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a declaration' }), { target: { value: '' } });
  const viewport = view.container.querySelector<HTMLDivElement>('[data-continuous-viewport]')!;
  fireEvent.scroll(viewport, { target: { scrollTop: 300 * 34 } });
  expect(screen.getAllByRole('table', { name: 'Member changes' })).toHaveLength(1);
  expect(resolve).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a declaration' }), { target: { value: 'Tag0' } });
  await waitFor(() => expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument());
  expect(release).toHaveBeenCalled();
  expect(selected).toHaveBeenLastCalledWith(undefined);
  view.unmount(); comparison.dispose();
});

it('retains expanded source identity across Refresh and loads the replacement capture model', async () => {
  const prepare = async (previous: number, current: number) => openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom({
    ...capture(revision(previous), revision(current)), identity: `refresh-pair-${current}`,
  }), new AbortController().signal);
  const first = await prepare(1, 2), second = await prepare(2, 3);
  const collection = (value: typeof first) => [...buildBoundedCapturedACDNavigation(value).selections.values()]
    .find(selection => selection.collection?.side === 'current' && selection.title === 'Controller Tags')!;
  const firstItem = first.bounded.current.items.find(item => item.name === 'Value')!;
  const selected = vi.fn();
  const view = render(<ACDIndexedCollection selection={collection(first)} comparison={first} isDarkMode={false} initialExpandedId={firstItem.id} onSelectionChange={selected} />);
  await screen.findByRole('table', { name: 'Member changes' });
  expect(screen.getAllByRole('button', { name: 'Collapse Value' })[0]).toBeInTheDocument();
  view.rerender(<ACDIndexedCollection selection={collection(second)} comparison={second} isDarkMode={false} onSelectionChange={selected} />);
  await waitFor(() => expect(screen.getByRole('table', { name: 'Member changes' })).toHaveTextContent('3'));
  expect(screen.getAllByRole('button', { name: 'Collapse Value' })[0]).toBeInTheDocument();
  expect(selected).toHaveBeenLastCalledWith(second.bounded.current.items.find(item => item.name === 'Value'));
  fireEvent.click(screen.getAllByRole('button', { name: 'Collapse Value' })[0]);
  expect(selected).toHaveBeenLastCalledWith(undefined);
  view.unmount(); first.dispose(); second.dispose();
});

it('opens equal-name program declarations once with their own collection, Usage and captured source', async () => {
  const owner = (value: number, usage: string) => `<Program Name="P"><Tags><Tag Name="Shared" TagType="Base" DataType="DINT"><Data Format="L5K">${value}</Data></Tag></Tags>
    <Parameters><Parameter Name="Shared" DataType="DINT" Usage="${usage}"><DefaultData Format="L5K">${value + 10}</DefaultData></Parameter></Parameters>
    <LocalTags><LocalTag Name="Shared" DataType="DINT"><DefaultData Format="L5K">${value + 20}</DefaultData></LocalTag></LocalTags><Routines/></Program>`;
  const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, undefined, { [descriptorPath]: owner(101, 'Input') }),
    revision(2, undefined, { [descriptorPath]: owner(202, 'Output') }), [descriptorPath],
  )), new AbortController().signal);
  const resolve = vi.fn(comparison.bounded.resolve), release = vi.fn(comparison.bounded.releaseDetail);
  const tracked = { ...comparison, bounded: { ...comparison.bounded, resolve, releaseDetail: release } };
  const collection = [...buildBoundedCapturedACDNavigation(comparison).selections.values()]
    .find(selection => selection.collection?.side === 'current' && selection.title === 'P Parameters and Local Tags')!;
  const selected = vi.fn();
  const view = render(<ACDIndexedCollection selection={collection} comparison={tracked} isDarkMode={false} onSelectionChange={selected} />);
  expect(resolve).not.toHaveBeenCalled();
  const expected = { tag: ['Tag', '101', '202'], parameter: ['Parameter', '111', '212'], localTag: ['Local tag', '121', '222'] };
  const buttons = screen.getAllByRole('button', { name: 'Expand Shared' });
  expect(buttons).toHaveLength(3);
  for (let index = 0; index < 3; index++) {
    fireEvent.click(buttons[index]);
    const table = await screen.findByRole('table', { name: 'Member changes' });
    expect(screen.getAllByRole('table', { name: 'Member changes' })).toHaveLength(1);
    expect(screen.queryByRole('table', { name: 'Declaration changes' })).not.toBeInTheDocument();
    const item = selected.mock.calls[selected.mock.calls.length - 1][0];
    const kind = item.selection.entry.kind as keyof typeof expected;
    const [collectionLabel, previous, current] = expected[kind];
    expect(table).toHaveTextContent(collectionLabel);
    expect(table).toHaveTextContent(previous);
    expect(table).toHaveTextContent(current);
    if (kind === 'parameter') {
      const rows = within(table).getAllByRole('row').slice(1);
      expect(rows[0]).toHaveTextContent('Input');
      expect(rows[1]).toHaveTextContent('Output');
    }
    expect(item.path).toBe(descriptorPath);
    expect(resolve).toHaveBeenCalledTimes(index + 1);
    // Leave the active row expanded so opening another equal-name row must release it.
  }
  expect(new Set(resolve.mock.calls.map(call => call[0])).size).toBe(3);
  expect(resolve.mock.calls.slice(0, -1).every(call => call[1]?.aborted)).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Shared' }));
  expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument();
  expect(resolve.mock.calls[resolve.mock.calls.length - 1][1]?.aborted).toBe(true);
  expect(release).toHaveBeenCalled();
  expect(selected).toHaveBeenLastCalledWith(undefined);
  view.unmount(); comparison.dispose();
});
