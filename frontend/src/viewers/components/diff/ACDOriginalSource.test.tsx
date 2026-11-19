import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { ACDOriginalSource } from './ACDOriginalSource';

vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

it.each(['old', 'new'] as const)('keeps an unpaired %s controller distinct from proven absence in Raw', async side => {
  const pair = await openBoundedCapturedACDComparison(
    ACDComparisonCapture.createFrom(capture(revision(1), revision(2), [stPath])), new AbortController().signal,
  );
  const previous = pair.bounded.previous.items.find(item => item.kind === 'controller')!;
  const current = pair.bounded.current.items.find(item => item.kind === 'controller')!;
  expect(previous.name).toBe('C');
  expect(current.name).toBe('C');
  const original = side === 'old' ? previous : current;
  const navigation = buildBoundedCapturedACDNavigation(pair);
  const entry = navigation.selections.get(original.id)!;
  expect(pair.bounded.previous.state).toBe('present');
  expect(pair.bounded.current.state).toBe('present');
  expect(side === 'old' ? entry.previous : entry.current).toBe(original);
  expect(side === 'old' ? entry.current : entry.previous).toBeUndefined();

  render(<ACDOriginalSource comparison={pair} selection={entry} repoPath="/controlled" />);
  const opposite = within(screen.getByRole('region', {
    name: `${side === 'old' ? 'Current' : 'Previous'} version original source`,
  }));
  expect(opposite.queryByText('This entry is absent in this revision.')).not.toBeInTheDocument();
  expect(opposite.getByText(/No reliable counterpart/)).toBeVisible();
  expect(await within(screen.getByRole('region', {
    name: `${side === 'old' ? 'Previous' : 'Current'} version original source`,
  })).findByText(/^<RSLogix5000Content/)).toBeVisible();
});

it('mounts only one original editor per side and reads another collection file only when selected', async () => {
  const files = Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`${contentRoot}/Tags/Extra${index}.xml`,
    `<Tag Name="Extra${index}" TagType="Base" DataType="DINT"><Description>Original ${index}</Description></Tag>`]));
  const pair = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, undefined, files), revision(2, undefined, files), [stPath],
  )), new AbortController().signal);
  const navigation = buildBoundedCapturedACDNavigation(pair);
  const collection = [...navigation.selections.values()].find(entry => entry.collection?.side === 'current' && entry.title === 'Controller Tags')!;
  expect(collection.collection!.items.length).toBeGreaterThan(60);
  const previousRead = vi.spyOn(pair.previous, 'original'), currentRead = vi.spyOn(pair.current, 'original');
  const view = render(<ACDOriginalSource comparison={pair} selection={collection} repoPath="/controlled" />);
  const current = within(screen.getByRole('region', { name: 'Current version original source' }));
  await current.findByText((_, element) => element?.tagName === 'PRE');
  expect(view.container.querySelectorAll('pre')).toHaveLength(2);
  expect(previousRead).toHaveBeenCalledOnce(); expect(currentRead).toHaveBeenCalledOnce();
  const path = `${pair.current.metadata.previewPath}/${contentRoot}/Tags/Extra63.xml`;
  fireEvent.change(current.getByRole('combobox', { name: 'Current version original file' }), { target: { value: path } });
  expect(await current.findByText(files[`${contentRoot}/Tags/Extra63.xml`])).toBeVisible();
  expect(view.container.querySelectorAll('pre')).toHaveLength(2);
  expect(currentRead).toHaveBeenCalledTimes(2); expect(currentRead).toHaveBeenLastCalledWith(path);
  expect(previousRead).toHaveBeenCalledOnce();
  view.unmount(); pair.dispose();
});
