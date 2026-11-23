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
