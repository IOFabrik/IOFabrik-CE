import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, revision, stPath } from './acd-comparison-fixtures.test-support';
import { buildCapturedACDNavigation, openCapturedACDComparison } from './acd-comparison';
import { ACDOriginalSource } from './ACDOriginalSource';

vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));

it.each(['old', 'new'] as const)('keeps an unpaired %s controller distinct from proven absence in Raw', async side => {
  const pair = await openCapturedACDComparison(
    ACDComparisonCapture.createFrom(capture(revision(1), revision(2), [stPath])), new AbortController().signal,
  );
  const previous = pair.previous.preview!.parseResult.data!.resources.find(resource => resource.kind === 'controller')!;
  const current = pair.current.preview!.parseResult.data!.resources.find(resource => resource.kind === 'controller')!;
  expect(previous.data.name).toBe('C');
  expect(current.data.name).toBe('C');
  const original = side === 'old' ? previous.data : current.data;
  const navigation = buildCapturedACDNavigation(pair);
  const entry = navigation.entitiesByTabId[navigation.selectionIdsFor(side, original)[0]];
  expect(entry.oldContext.state).toBe('available');
  expect(entry.newContext.state).toBe('available');
  expect((side === 'old' ? entry.oldSelection : entry.newSelection)?.value).toBe(original);
  expect(side === 'old' ? entry.newSelection : entry.oldSelection).toBeUndefined();

  render(<ACDOriginalSource comparison={pair} selection={entry} repoPath="/controlled" />);
  const opposite = within(screen.getByRole('region', {
    name: `${side === 'old' ? 'Current' : 'Previous'} version original source`,
  }));
  expect(opposite.queryByText('This entry is absent in this revision.')).not.toBeInTheDocument();
  expect(opposite.getByText(/No reliable counterpart/)).toBeVisible();
});
