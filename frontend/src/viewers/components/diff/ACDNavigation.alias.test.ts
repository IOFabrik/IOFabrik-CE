import { expect, it } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, stPath } from './acd-comparison-fixtures.test-support';
import { buildCapturedACDNavigation, openCapturedACDComparison } from './acd-comparison';

it('keeps an exported alias without a DataType in complete project navigation', async () => {
  // Controlled native shape from the compatible AB ST_GearChange alias export.
  const path = `${contentRoot}/Tags/input_0.xml`;
  const source = '<Tag Name="input_0" TagType="Alias" AliasFor="Local:0:I.Data.0" ExternalAccess="Read/Write" />';
  const pair = await openCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', { [path]: source }),
    revision(2, 'Projects/Plant.ACD', { [path]: source }), [stPath],
  )), new AbortController().signal);
  const controller = pair.current.preview!.parseResult.data!.resources.find(resource => resource.kind === 'controller')!.data;
  const alias = controller.tags.find(tag => tag.name === 'input_0')!;
  expect(alias.aliasFor).toBe('Local:0:I.Data.0');
  expect(alias.dataType).toBeUndefined();
  const navigation = buildCapturedACDNavigation(pair);
  const selected = navigation.selectionIdsFor('new', alias).map(id => navigation.entitiesByTabId[id].newSelection!)
    .find(selection => selection.data.type === 'tag')!;
  expect(selected.value).toBe(alias);
  expect(selected.origins.some(origin => origin.filePath === path)).toBe(true);
  const routine = controller.programs[0].routines[0];
  expect(navigation.selectionIdsFor('new', routine).length).toBeGreaterThan(0);
});
