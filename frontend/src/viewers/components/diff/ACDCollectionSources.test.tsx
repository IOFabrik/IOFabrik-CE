import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, descriptorPath, revision, tagPath } from './acd-comparison-fixtures.test-support';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison } from './bounded-acd-comparison';

vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

it.each(['controller-tags', 'program-declarations'] as const)('keeps %s metadata distinct while Raw retains the physical changed files', async type => {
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
  expect(pair.rawSubjects.map(subject => subject.record.file.path)).toEqual([
    `Projects/Plant.preview/${tagPath}`, `Projects/Plant.preview/${programTag}`,
  ]);
  pair.dispose();
});
