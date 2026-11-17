import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, descriptorPath, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { buildCapturedACDNavigation, openCapturedACDComparison } from './acd-comparison';
import { ACDOriginalSource } from './ACDOriginalSource';

vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));

it.each(['controller-tags', 'program-declarations'] as const)('shows actual contained tag originals for %s without borrowing other collection sources', async type => {
  const programTag = `${contentRoot}/Programs/P/Tags/Local.xml`;
  const nativeTag = (value: number) => `<Tag Name="Local" TagType="Base" DataType="DINT"><Description>Local ${value}</Description></Tag>`;
  const pair = await openCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', { [programTag]: nativeTag(1) }),
    revision(2, 'Projects/Plant.ACD', { [programTag]: nativeTag(2) }), [tagPath, programTag],
  )), new AbortController().signal);
  const navigation = buildCapturedACDNavigation(pair);
  const collection = Object.values(navigation.entitiesByTabId).find(entry => entry.newSelection?.data.type === type)!;
  expect(collection).toBeDefined();
  const selectedPath = type === 'controller-tags' ? tagPath : programTag;
  const otherPath = type === 'controller-tags' ? programTag : tagPath;
  const selected = collection.newSelection!;
  const owner = navigation.selectionIdsFor('new', selected.value).map(id => navigation.entitiesByTabId[id])
    .find(entry => entry.newSelection?.data.type === 'metadata')!;
  expect(owner.newSelection!.origins.some(origin => origin.filePath === selectedPath)).toBe(false);
  if (type === 'program-declarations') expect(owner.newSelection!.origins.some(origin => origin.filePath === descriptorPath)).toBe(true);
  render(<ACDOriginalSource comparison={pair} selection={collection} repoPath="/controlled" />);
  for (const label of ['Previous version', 'Current version']) {
    const source = within(screen.getByRole('region', { name: `${label} original source` }));
    expect(source.getByText(`Projects/Plant.preview/${selectedPath}`)).toBeVisible();
    expect(source.queryByText(`Projects/Plant.preview/${otherPath}`)).not.toBeInTheDocument();
    expect(source.queryByText(`Projects/Plant.preview/${stPath}`)).not.toBeInTheDocument();
  }
});
