import { readFileSync } from 'node:fs';
import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, revision } from './acd-comparison-fixtures.test-support';
import { openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { capturedOriginal } from './acd-comparison';
import { tagChanges } from './l5x-layout-diff/tag-diff-rows';
import { ACDBoundedDetails } from './ACDBoundedDetails';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module =>
      module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

it('renders the controlled AHU07 preset edit once using the installed bounded selected models', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const previousBytes = new Uint8Array(readFileSync('src/viewers/components/diff/fixtures/ahu07-timer/previous.xml'));
  const previous = new TextDecoder('utf-8', { ignoreBOM: true }).decode(previousBytes);
  const current = previous.replace('[0,500,0]', '[0,200,0]').replace('Value="500"', 'Value="200"');
  expect(current).not.toBe(previous);
  const path = 'RSLogix5000Content/Tags/TIMER_Heartbeat.xml';
  const pair = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, undefined, { [path]: previous }), revision(2, undefined, { [path]: current }), [path],
  )), new AbortController().signal);
  try {
    const subject = pair.subjects.find(item => item.record.file.path.endsWith('/TIMER_Heartbeat.xml'))!;
    const detail = await pair.bounded.resolve(subject.id);
    const before = detail.entries[0].previous?.declaration?.model;
    const after = detail.entries[0].current?.declaration?.model;
    expect(before?.kind).toBe('tag');
    expect(after?.kind).toBe('tag');
    if (before?.kind !== 'tag' || after?.kind !== 'tag') throw new Error('Expected resolved timer models');
    expect(tagChanges({ previous: before.value, current: after.value })).toMatchObject([
      { path: 'TIMER_Heartbeat.PRE', previous: { dataType: 'DINT', value: '500' },
        current: { dataType: 'DINT', value: '200' }, fields: ['value'] },
    ]);
    render(<ACDBoundedDetails detail={detail} isDarkMode={false} />);
    const table = screen.getByRole('table', { name: 'Declaration changes' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Previous');
    expect(rows[0]).toHaveTextContent('TIMER_Heartbeat.PRE');
    expect(rows[0]).toHaveTextContent('500');
    expect(rows[1]).toHaveTextContent('Current');
    expect(rows[1]).toHaveTextContent('200');
    expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/TIMER_Heartbeat\.(ACC|EN|TT|DN)/);
    expect(document.querySelector('dt')).not.toBeInTheDocument();
    expect(Array.from(capturedOriginal(pair, subject, 'previous')!)).toEqual(Array.from(previousBytes));
    expect(Array.from(capturedOriginal(pair, subject, 'current')!)).toEqual(Array.from(new TextEncoder().encode(current)));
  } finally {
    pair.dispose();
    vi.unstubAllGlobals();
  }
});
