import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ReviewPlcComparison, type ReviewPlcPair, type ReviewPlcRevision } from '../../../viewers/components/diff/ReviewPlcComparison';
import { reviewAcdPreview } from './review-acd-fixtures';
import type { prepareBoundedPreviewComparison } from 'ladder-visualizer';

const acd = vi.hoisted(() => ({ prepare: vi.fn<(pair: string) => void>(), resolve: vi.fn<(pair: string, entry: string) => void>(), rejectNext: '' }));

vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ theme: 'light' }) }));
vi.mock('ladder-visualizer', async importOriginal => {
  const native = await importOriginal<Record<string, unknown> & { prepareBoundedPreviewComparison: typeof prepareBoundedPreviewComparison }>();
  return { ...native, async prepareBoundedPreviewComparison(input: Parameters<typeof prepareBoundedPreviewComparison>[0]) {
    acd.prepare(input.identity);
    const comparison = await native.prepareBoundedPreviewComparison(input);
    return { ...comparison, async resolve(id: string, signal?: AbortSignal) {
      acd.resolve(input.identity, id);
      if (acd.rejectNext === input.identity) {
        acd.rejectNext = '';
        throw new Error('Captured detail read failed');
      }
      return comparison.resolve(id, signal);
    } };
  } };
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  acd.prepare.mockClear();
  acd.resolve.mockClear();
  acd.rejectNext = '';
});

function CapturedReview({ format, comparisons, onShowRaw, onPrepared }: {
  format: 'acd' | 'l5x';
  comparisons: ReviewPlcPair[];
  onShowRaw?: () => void;
  onPrepared?: (unavailablePairIds: readonly string[]) => void;
}) {
  const [routine, setRoutine] = useState<string | null>(null);
  return <ReviewPlcComparison format={format} comparisons={comparisons} selectedRoutine={routine} onSelectRoutine={setRoutine}
    onShowRaw={onShowRaw} onPrepared={onPrepared} />;
}

const l5xRoutine = (name: string, lines: string[]) => `<Routine Name="${name}" Type="ST"><STContent>${lines.map((line, index) => `<Line Number="${index}">${line}</Line>`).join('')}</STContent></Routine>`;
const revision = (format: 'acd' | 'l5x', logic: number, interlocks?: number, alarm = 1): ReviewPlcRevision => {
  const logicLines = [`Speed := ${logic};`, `Alarm := ${alarm};`];
  const interlockSource = interlocks === undefined ? undefined : `Limit := ${interlocks};`;
  return format === 'acd' ? { state: 'present', previewFiles: reviewAcdPreview(`${logicLines.join('\n')}\n`, interlockSource && `${interlockSource}\n`) }
    : { state: 'present', content: `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="34.01" TargetType="Controller" TargetName="LineController"><Controller Name="LineController"><Programs><Program Name="MainProgram" MainRoutineName="Logic"><Routines>${l5xRoutine('Logic', logicLines)}${interlockSource ? l5xRoutine('Interlocks', [interlockSource]) : ''}</Routines></Program></Programs></Controller></RSLogix5000Content>` };
};

it.each(['acd', 'l5x'] as const)('uses the captured Base for both %s comparisons and changes both through one organizer', async format => {
  const before = revision(format, 10, 100);
  const comparisons: ReviewPlcPair[] = [
    { id: 'current', label: 'Base to Current', before, after: revision(format, 11, 101, 2) },
    { id: 'incoming', label: 'Base to Incoming', before, after: revision(format, 12, 102, 2) },
  ];
  render(<CapturedReview format={format} comparisons={comparisons} />);

  const organizer = await screen.findByRole('navigation', { name: 'Changed project entries' });
  const current = within(screen.getByRole('region', { name: 'Base to Current' }));
  const incoming = within(screen.getByRole('region', { name: 'Base to Incoming' }));
  const search = screen.getByRole('textbox', { name: 'Find changed entry' });
  fireEvent.change(search, { target: { value: 'Logic' } });
  fireEvent.click((await within(organizer).findAllByRole('button', { name: 'Program MainProgram / Logic' }))[0]);
  expect(await current.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Speed := 10;');
  expect(current.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Speed := 11;');
  expect(await incoming.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Speed := 10;');
  expect(incoming.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Speed := 12;');
  for (const comparison of [current, incoming]) {
    expect(comparison.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent(/Alarm := 1;.*Alarm := 2;/);
  }

  fireEvent.change(search, { target: { value: 'Interlocks' } });
  fireEvent.click((await within(organizer).findAllByRole('button', { name: 'Program MainProgram / Interlocks' }))[0]);
  expect(await current.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Limit := 101;');
  expect(await incoming.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Limit := 102;');
});

it.each(['acd', 'l5x'] as const)('shows a branch-only %s entry without replacing its selection in the other comparison', async format => {
  const before = revision(format, 10);
  render(<CapturedReview format={format} comparisons={[
    { id: 'current', label: 'Base to Current', before, after: revision(format, 11, 101) },
    { id: 'incoming', label: 'Base to Incoming', before, after: revision(format, 12) },
  ]} />);

  const organizer = await screen.findByRole('navigation', { name: 'Changed project entries' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Interlocks' } });
  fireEvent.click((await within(organizer).findAllByRole('button', { name: 'Program MainProgram / Interlocks' }))[0]);
  const current = screen.getByRole('region', { name: 'Base to Current' });
  const incoming = screen.getByRole('region', { name: 'Base to Incoming' });
  await waitFor(() => expect(current).toHaveTextContent('Limit := 101;'));
  expect(incoming).toHaveTextContent('The selected entry is absent from this comparison.');
});

it('shows only the captured result for a clean ACD Merged Preview', async () => {
  const before = revision('acd', 10, 100);
  render(<CapturedReview format="acd" comparisons={[
    { id: 'result', label: 'Merged Preview', before, after: revision('acd', 13, 103), showResult: true },
  ]} />);

  const organizer = await screen.findByRole('navigation', { name: 'Merged project entries' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Find an entry' }), { target: { value: 'Logic' } });
  fireEvent.click((await within(organizer).findAllByRole('button', { name: 'Logic' }))[0]);
  const preview = screen.getByRole('region', { name: 'Merged Preview' });
  await waitFor(() => expect(preview).toHaveTextContent('Speed := 13;'));
  expect(preview).not.toHaveTextContent('Speed := 10;');
  expect(within(preview).queryByRole('table', { name: 'Structured Text comparison' })).toBeNull();
});

it('reports a selected ACD detail failure and retries only that detail', async () => {
  const before = revision('acd', 10);
  const onPrepared = vi.fn(), onShowRaw = vi.fn();
  acd.rejectNext = 'incoming';
  render(<CapturedReview format="acd" onPrepared={onPrepared} onShowRaw={onShowRaw} comparisons={[
    { id: 'current', label: 'Base to Current', before, after: revision('acd', 11) },
    { id: 'incoming', label: 'Base to Incoming', before, after: revision('acd', 12), allowRaw: true },
  ]} />);

  const current = within(screen.getByRole('region', { name: 'Base to Current' }));
  const incoming = within(screen.getByRole('region', { name: 'Base to Incoming' }));
  const retry = await incoming.findByRole('button', { name: 'Retry comparison' });
  expect(incoming.getByRole('button', { name: 'View Raw Diff' })).toBeVisible();
  expect(onPrepared).toHaveBeenLastCalledWith(['incoming']);
  const currentDetails = await current.findByRole('table', { name: 'Structured Text comparison' });
  fireEvent.click(retry);

  expect(await incoming.findByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Speed := 12;');
  expect(current.getByRole('table', { name: 'Structured Text comparison' })).toBe(currentDetails);
  expect(acd.prepare.mock.calls).toEqual([['current'], ['incoming']]);
  const [first, second] = acd.resolve.mock.calls.filter(([pair]) => pair === 'incoming');
  expect(first).toEqual(second);
  expect(acd.resolve.mock.calls.filter(([pair]) => pair === 'current')).toHaveLength(1);
  expect(onPrepared).toHaveBeenLastCalledWith([]);
});

it('retries an unavailable ACD preview without introducing Raw in that card', async () => {
  const before = revision('acd', 10);
  const onPrepared = vi.fn();
  render(<CapturedReview format="acd" onPrepared={onPrepared} onShowRaw={vi.fn()} comparisons={[
    { id: 'current', label: 'Base to Current', before, after: revision('acd', 11) },
    { id: 'incoming', label: 'Base to Incoming', before, after: { state: 'present', content: 'Captured original' },
      failureMessage: 'The captured preview is unavailable.', allowRaw: false },
  ]} />);

  const current = within(screen.getByRole('region', { name: 'Base to Current' }));
  const incoming = within(screen.getByRole('region', { name: 'Base to Incoming' }));
  const retry = await incoming.findByRole('button', { name: 'Retry comparison' });
  expect(incoming.getByText('The captured preview is unavailable.')).toBeVisible();
  expect(incoming.queryByRole('button', { name: 'View Raw Diff' })).toBeNull();
  const currentDetails = await current.findByRole('table', { name: 'Structured Text comparison' });
  fireEvent.click(retry);

  await waitFor(() => expect(incoming.getByRole('button', { name: 'Retry comparison' })).toBeEnabled());
  expect(acd.prepare.mock.calls).toEqual([['current'], ['incoming'], ['incoming']]);
  expect(current.getByRole('table', { name: 'Structured Text comparison' })).toBe(currentDetails);
  expect(onPrepared).toHaveBeenLastCalledWith(['incoming']);
});
