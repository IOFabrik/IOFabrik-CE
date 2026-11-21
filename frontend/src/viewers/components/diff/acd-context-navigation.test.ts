import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { acdContextDetail } from './acd-context-navigation';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

it.each(['previous', 'current'] as const)('opens only the selected %s captured declaration despite ambiguous counterparts', async side => {
  const extra = { [`${contentRoot}/Tags/Duplicate.xml`]: '<Tag Name="Value" TagType="Base" DataType="DINT"><Data Format="L5K"><![CDATA[99]]></Data></Tag>' };
  const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1), revision(2, undefined, extra), [stPath],
  )), new AbortController().signal);
  const item = comparison.bounded[side].items.find(item => item.path === tagPath)!;
  const detail = await comparison.bounded.resolve(item.id);
  expect(detail.state).toBe('unavailable');
  const context = acdContextDetail(detail, side, item.id);
  expect(context.state).toBe('context');
  expect(context.entries).toHaveLength(1);
  expect(context.entries[0][side]?.item).toBe(item);
  expect(context.entries[0][side]?.declaration?.model?.kind).toBe('tag');
  expect(context.entries[0][side === 'previous' ? 'current' : 'previous']).toBeUndefined();
  comparison.dispose();
});

it('keeps a selected context unavailable when its own captured model cannot be loaded', async () => {
  const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1), revision(2, undefined, { [tagPath]: '<Tag Name="Value" DataType="DINT"><' }), [stPath],
  )), new AbortController().signal);
  const item = comparison.bounded.current.items.find(item => item.path === tagPath)!;
  const detail = await comparison.bounded.resolve(item.id);
  const context = acdContextDetail(detail, 'current', item.id);
  expect(context.state).toBe('unavailable');
  comparison.dispose();
});
