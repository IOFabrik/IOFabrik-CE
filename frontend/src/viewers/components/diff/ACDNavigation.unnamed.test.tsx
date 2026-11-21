import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { L5XDiffNavigator } from './l5x-layout-diff/L5XDiffNavigator';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

// Controlled missing-name input; not evidence of a malformed Studio export.
it('keeps nameless original tag occurrences selectable while healthy-entry search remains usable', async () => {
  const paths = [`${contentRoot}/Tags/Unnamed.xml`, `${contentRoot}/Tags/Other.xml`];
  const files = Object.fromEntries(paths.map((path, index) => [path,
    `<Tag TagType="Base" DataType="DINT"><Description>Unknown identity ${index}</Description></Tag>`,
  ]));
  const pair = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', files), revision(2, 'Projects/Plant.ACD', files), [stPath],
  )), new AbortController().signal);
  const originals = pair.bounded.current.items.filter(item => paths.includes(item.path));
  expect(originals).toHaveLength(2);
  expect(new Set(originals.map(item => item.id)).size).toBe(2);
  const navigation = buildBoundedCapturedACDNavigation(pair);
  for (const original of originals) {
    expect(original.selection.type).toBe('file');
    expect(pair.bounded.current.diagnostics).toContainEqual(expect.objectContaining({ code: 'UNAVAILABLE_PREVIEW_ENTITY_IDENTITY', path: original.path }));
    const entry = navigation.selections.get(original.id)!;
    expect(entry.current).toBe(original);
    expect(entry.previous).toBeUndefined();
    const detail = await pair.bounded.resolve(original.id);
    expect(detail.state).toBe('unavailable');
    expect(detail.entries).toHaveLength(1);
    expect(detail.entries.every(value => !value.previous && value.current?.item === original && !value.changeKind && !value.current.declaration)).toBe(true);
  }
  const select = vi.fn();
  render(<L5XDiffNavigator tree={navigation.navigationTree} activeTabId={null} onSelect={select} />);
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  const search = screen.getByRole('textbox', { name: 'Find changed entry' });
  fireEvent.change(search, { target: { value: 'Controller Tags' } });
  expect(screen.getAllByRole('button', { name: 'Controller Tags' }).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: 'Controller tag Value' })).not.toBeInTheDocument();
  fireEvent.change(search, { target: { value: 'Unnamed entry' } });
  for (const original of originals) {
    const buttons = screen.getAllByRole('button', { name: `Unnamed entry · ${original.path}` });
    fireEvent.click(buttons[0]);
    const selected = navigation.selections.get(select.mock.calls[select.mock.calls.length - 1][0])!;
    expect([selected.previous?.path, selected.current?.path]).toContain(original.path);
  }
});
