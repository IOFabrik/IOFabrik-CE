import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison } from './bounded-acd-comparison';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

it('keeps an exported alias without a DataType in complete project navigation', async () => {
  // Controlled native shape from the compatible AB ST_GearChange alias export.
  const path = `${contentRoot}/Tags/input_0.xml`;
  const source = '<Tag Name="input_0" TagType="Alias" AliasFor="Local:0:I.Data.0" ExternalAccess="Read/Write" />';
  const pair = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', { [path]: source }),
    revision(2, 'Projects/Plant.ACD', { [path]: source }), [stPath],
  )), new AbortController().signal);
  const alias = pair.bounded.current.items.find(item => item.kind === 'tag' && item.name === 'input_0')!;
  expect(alias.path).toBe(path);
  const navigation = buildBoundedCapturedACDNavigation(pair);
  expect(navigation.selections.has(alias.id)).toBe(false);
  expect([...navigation.selections.values()].some(selection => selection.collection?.items.includes(alias))).toBe(true);
  const selected = (await pair.bounded.resolve(alias.id)).entries[0].current!;
  expect(selected.item).toBe(alias);
  expect(selected.declaration?.sourcePath).toBe(path);
  const model = selected.declaration?.model;
  if (model?.kind !== 'tag') throw new Error('Missing selected alias model');
  expect(model.value.aliasFor).toBe('Local:0:I.Data.0');
  expect(model.value.dataType).toBeUndefined();
  const routine = pair.bounded.current.items.find(item => item.kind === 'routine')!;
  expect(navigation.selections.get(routine.id)?.current).toBe(routine);
});
