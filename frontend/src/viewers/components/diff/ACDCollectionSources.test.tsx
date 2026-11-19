import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, descriptorPath, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { ACDOriginalSource } from './ACDOriginalSource';

vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

it.each(['controller-tags', 'program-declarations'] as const)('shows actual contained tag originals for %s without borrowing other collection sources', async type => {
  const programTag = `${contentRoot}/Programs/P/Tags/Local.xml`;
  const nativeTag = (value: number) => `<Tag Name="Local" TagType="Base" DataType="DINT"><Description>Local ${value}</Description></Tag>`;
  const pair = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', { [programTag]: nativeTag(1) }),
    revision(2, 'Projects/Plant.ACD', { [programTag]: nativeTag(2) }), [tagPath, programTag],
  )), new AbortController().signal);
  const navigation = buildBoundedCapturedACDNavigation(pair);
  const collection = [...navigation.selections.values()].find(entry => entry.collection?.side === 'current'
    && entry.title === (type === 'controller-tags' ? 'Controller Tags' : 'P Parameters and Local Tags'))!;
  expect(collection).toBeDefined();
  const selectedPath = type === 'controller-tags' ? tagPath : programTag;
  const otherPath = type === 'controller-tags' ? programTag : tagPath;
  expect(collection.collection!.items.some(item => item.path === selectedPath)).toBe(true);
  expect(collection.collection!.items.some(item => item.path === otherPath)).toBe(false);
  const owner = pair.bounded.current.items.find(item => item.kind === (type === 'controller-tags' ? 'controller' : 'program'))!;
  expect(owner.path).not.toBe(selectedPath);
  if (type === 'program-declarations') expect(owner.path).toBe(descriptorPath);
  render(<ACDOriginalSource comparison={pair} selection={collection} repoPath="/controlled" />);
  for (const label of ['Previous version', 'Current version']) {
    const source = within(screen.getByRole('region', { name: `${label} original source` }));
    expect(source.getByText(`Projects/Plant.preview/${selectedPath}`)).toBeVisible();
    expect(source.queryByText(`Projects/Plant.preview/${otherPath}`)).not.toBeInTheDocument();
    expect(source.queryByText(`Projects/Plant.preview/${stPath}`)).not.toBeInTheDocument();
    expect(await source.findByText(/^<Tag /)).toBeVisible();
  }
});
