import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
import { buildCapturedACDNavigation, openCapturedACDComparison } from './acd-comparison';
import { L5XDiffNavigator } from './l5x-layout-diff/L5XDiffNavigator';

// Controlled missing-name input; not evidence of a malformed Studio export.
it('keeps nameless original tag occurrences selectable while healthy-entry search remains usable', async () => {
  const paths = [`${contentRoot}/Tags/Unnamed.xml`, `${contentRoot}/Tags/Other.xml`];
  const files = Object.fromEntries(paths.map((path, index) => [path,
    `<Tag TagType="Base" DataType="DINT"><Description>Unknown identity ${index}</Description></Tag>`,
  ]));
  const pair = await openCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', files), revision(2, 'Projects/Plant.ACD', files), [stPath],
  )), new AbortController().signal);
  const originals = pair.current.preview!.parseResult.data!.resources.filter(resource => resource.kind === 'tag' && resource.data.name === undefined);
  expect(originals).toHaveLength(2);
  const navigation = buildCapturedACDNavigation(pair);
  for (const original of originals) {
    const entry = navigation.entitiesByTabId[navigation.selectionIdsFor('new', original.data)[0]];
    expect(entry.pairing).toBe('uncertain');
    expect(entry.newSelection!.value).toBe(original.data);
    expect(entry.newSelection!.origins.some(origin => paths.includes(origin.filePath))).toBe(true);
  }
  const select = vi.fn();
  render(<L5XDiffNavigator tree={navigation.navigationTree} activeTabId={null} onSelect={select} />);
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  const search = screen.getByRole('textbox', { name: 'Find changed entry' });
  fireEvent.change(search, { target: { value: 'Value' } });
  expect(screen.getAllByRole('button', { name: 'Value' }).length).toBeGreaterThan(0);
  fireEvent.change(search, { target: { value: 'Unnamed entry' } });
  for (const original of originals) {
    const buttons = screen.getAllByRole('button', { name: `Unnamed entry · ${original.sourcePath}` });
    fireEvent.click(buttons[0]);
    const selected = navigation.entitiesByTabId[select.mock.calls[select.mock.calls.length - 1][0]];
    expect([selected.oldSelection?.sourcePath, selected.newSelection?.sourcePath]).toContain(original.sourcePath);
  }
});
