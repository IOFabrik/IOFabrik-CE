import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ACDComparisonCapture, ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { openBoundedCapturedACDComparison, type BoundedCapturedComparison } from './bounded-acd-comparison';
import { ACDOriginalSource } from './ACDOriginalSource';
import { downloadCapturedOriginal } from './captured-download.test-support';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

const open = (input = capture()) => openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(input), new AbortController().signal);
function ControlledRaw({ comparison }: { comparison: BoundedCapturedComparison }) {
  const [selectedId, setSelectedId] = useState<string>();
  return <ACDOriginalSource comparison={comparison} selectedId={selectedId} onSelect={setSelectedId} repoPath="/controlled" />;
}
const tree = () => within(screen.getByRole('navigation', { name: 'Captured preview files' }));

it('uses nested changed-file paths, one inline diff and independent physical selection', async () => {
  const path = contentRoot + '/Uninterpreted/notes.txt';
  const pair = await open(capture(revision(1, undefined, { [path]: 'Earlier note' }),
    revision(2, undefined, { [path]: 'Later note' }), [stPath, path]));
  const view = render(<ControlledRaw comparison={pair} />);
  expect(tree().getByRole('button', { name: 'Plant.preview' })).toBeVisible();
  expect(tree().getByRole('button', { name: 'Programs' })).toBeVisible();
  expect(tree().getByRole('button', { name: 'Routines' })).toBeVisible();
  expect(tree().queryByRole('button', { name: /Value.xml/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Original text' })).not.toBeInTheDocument();
  expect(view.container.querySelectorAll('.diff-table')).toHaveLength(1);
  fireEvent.click(tree().getByRole('button', { name: 'Select captured file Projects/Plant.preview/' + path }));
  expect(screen.getByRole('region', { name: 'Captured file comparison' })).toHaveTextContent('Earlier note');
  expect(screen.getByRole('region', { name: 'Captured file comparison' })).toHaveTextContent('Later note');
  expect(view.container.querySelectorAll('.diff-table')).toHaveLength(1);
  expect(screen.queryByRole('group', { name: 'Source display mode' })).not.toBeInTheDocument();
  view.unmount(); pair.dispose();
});

it('reads only selected originals even when many captured files can be searched', async () => {
  const files = Object.fromEntries(Array.from({ length: 64 }, (_, index) => [contentRoot + '/Notes/Extra' + index + '.txt', 'Original ' + index]));
  const pair = await open(capture(revision(1, undefined, files), revision(2, undefined, files), [stPath, ...Object.keys(files)]));
  const before = vi.spyOn(pair.previous, 'original'), after = vi.spyOn(pair.current, 'original');
  const view = render(<ControlledRaw comparison={pair} />);
  expect(before).toHaveBeenCalledOnce(); expect(after).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole('textbox', { name: 'Find captured file' }), { target: { value: 'Extra63.txt' } });
  fireEvent.click(tree().getByRole('button', { name: /Select captured file .*Extra63.txt/ }));
  expect(before).toHaveBeenCalledTimes(2); expect(after).toHaveBeenCalledTimes(2);
  expect(after).toHaveBeenLastCalledWith('Projects/Plant.preview/' + contentRoot + '/Notes/Extra63.txt');
  expect(screen.getAllByRole('region', { name: 'Captured file comparison' })).toHaveLength(1);
  view.unmount(); pair.dispose();
});

it.each(['added', 'deleted'] as const)('keeps %s files selectable with accurate original availability', async status => {
  const path = contentRoot + '/Notes/OneSide.txt';
  const pair = await open(capture(revision(1, undefined, status === 'deleted' ? { [path]: 'Removed body' } : {}),
    revision(2, undefined, status === 'added' ? { [path]: 'Added body' } : {}), [path]));
  pair.rawSubjects[0].record.file.status = status;
  const view = render(<ControlledRaw comparison={pair} />);
  const absent = within(screen.getByRole('group', { name: (status === 'added' ? 'Previous' : 'Current') + ' original' }));
  expect(absent.getByText('Absent in this version')).toBeVisible();
  expect(absent.getByRole('button')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Download ' + (status === 'added' ? 'current' : 'previous') + ' original' })).toBeEnabled();
  expect(tree().getByText(status === 'added' ? 'Added' : 'Removed')).toBeVisible();
  view.unmount(); pair.dispose();
});

it('lists a moved file once under its current path and shows both exact captured paths', async () => {
  const input = capture(revision(1, 'Before/Plant.ACD'), revision(2, 'After/Moved.ACD'), [stPath]);
  const record = input.fileDiffs[0];
  record.file.status = 'renamed'; record.file.oldPath = 'Before/Plant.preview/' + stPath;
  record.oldRevision.path = record.file.oldPath; record.oldRevision.state = 'present';
  const pair = await open(input);
  const view = render(<ControlledRaw comparison={pair} />);
  expect(tree().getByRole('button', { name: 'Select captured file ' + record.newRevision.path })).toBeVisible();
  expect(tree().queryByRole('button', { name: 'Before' })).not.toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Previous original' })).toHaveTextContent(record.oldRevision.path);
  expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(record.newRevision.path);
  view.unmount(); pair.dispose();
});

it.each([new Uint8Array(), new Uint8Array([0xff, 0, 1]), new Uint8Array([0xef, 0xbb, 0xbf, 65, 13, 10])])(
  'downloads exact captured bytes including empty, undecodable and BOM originals', async bytes => {
    const input = capture();
    const current = input.newRevision.files.find(file => file.path === stPath)!;
    current.contentBase64 = Buffer.from(bytes).toString('base64'); current.size = bytes.length;
    const pair = await open(input);
    const view = render(<ControlledRaw comparison={pair} />);
    expect(await downloadCapturedOriginal('current')).toEqual(bytes);
    expect(screen.getByRole('group', { name: 'Current original' })).not.toHaveTextContent('Absent');
    view.unmount(); pair.dispose();
  },
);

it('distinguishes a valid empty changed-file tree from unavailable captured data', async () => {
  const healthy = await open(capture(revision(1), revision(1), []));
  const view = render(<ControlledRaw comparison={healthy} />);
  expect(screen.getByRole('status')).toHaveTextContent('No changed preview files');
  view.unmount(); healthy.dispose();
  const input = capture(revision(1), revision(1), []);
  input.oldRevision = { ...input.oldRevision, state: 'unavailable', status: 'missing', files: [] };
  const missing = await open(input);
  render(<ControlledRaw comparison={missing} />);
  expect(screen.getByRole('status')).toHaveTextContent('Captured preview files are unavailable');
  expect(screen.queryByText('No changed preview files')).not.toBeInTheDocument();
  missing.dispose();
});

it('keeps an unavailable counterpart distinct from an added or removed physical file', async () => {
  const input = capture();
  input.oldRevision = { ...input.oldRevision, state: 'unavailable', status: 'missing', files: [] };
  input.fileDiffs[0].oldRevision.state = 'unavailable';
  input.fileDiffs[0].oldContentBase64 = '';
  input.fileDiffs[0].fileDiff.hasError = true;
  input.fileDiffs[0].fileDiff.error = 'This captured text comparison is unavailable.';
  const pair = await open(input);
  const view = render(<ControlledRaw comparison={pair} />);
  const previous = within(screen.getByRole('group', { name: 'Previous original' }));
  expect(previous.getByText('Original unavailable')).toBeVisible();
  expect(previous.getByRole('button', { name: 'Download previous original' })).toBeDisabled();
  expect(screen.getByRole('region', { name: 'Captured file comparison' })).not.toHaveTextContent('Absent in this version');
  expect(screen.queryByText('Removed')).not.toBeInTheDocument();
  expect(screen.queryByText('Added')).not.toBeInTheDocument();
  expect(screen.getByText('This captured text comparison is unavailable.')).toBeVisible();
  view.unmount(); pair.dispose();
});

it('keeps one selected file when refreshed context gains a physical comparison', async () => {
  const comparison = await open(capture());
  const path = 'Projects/Plant.preview/' + tagPath;
  const view = render(<ACDOriginalSource comparison={comparison} contextSource={{ side: 'current', path }}
    onSelect={vi.fn()} repoPath="/controlled" />);
  expect(tree().getAllByRole('button', { name: 'Select captured file ' + path })).toHaveLength(1);
  expect(screen.queryByRole('region', { name: 'Captured context original' })).not.toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(tagPath);
  expect(screen.getByRole('region', { name: 'Captured file comparison' })).toHaveTextContent('Modified');
  view.unmount(); comparison.dispose();
});

it.each([new Uint8Array(), new Uint8Array([0xff, 0, 1]), new Uint8Array([0xef, 0xbb, 0xbf, 65, 13, 10])])(
  'downloads unchanged context bytes without text conversion', async bytes => {
    const input = capture(revision(1), revision(2), [stPath]);
    const file = input.newRevision.files.find(file => file.path === tagPath)!;
    file.contentBase64 = Buffer.from(bytes).toString('base64'); file.size = bytes.length;
    const comparison = await open(input);
    const view = render(<ACDOriginalSource comparison={comparison}
      contextSource={{ side: 'current', path: 'Projects/Plant.preview/' + tagPath }} onSelect={vi.fn()} repoPath="/controlled" />);
    expect(await downloadCapturedOriginal('current')).toEqual(bytes);
    expect(screen.getByRole('region', { name: 'Captured context original' })).not.toHaveTextContent('Modified');
    view.unmount(); comparison.dispose();
  },
);

it('retains exact context when several copied Git subjects share its previous path', async () => {
  const copiedPath = contentRoot + '/Programs/P/Routines/Copy.st';
  const input = capture(revision(1), revision(2, undefined, { [copiedPath]: 'Copied := 2;\n' }), [stPath, copiedPath]);
  const copied = input.fileDiffs[1];
  copied.file.status = 'copied'; copied.file.oldPath = input.fileDiffs[0].oldRevision.path;
  copied.oldRevision = { ...input.fileDiffs[0].oldRevision };
  copied.oldContentBase64 = input.fileDiffs[0].oldContentBase64;
  const comparison = await open(input);
  const path = input.fileDiffs[0].oldRevision.path;
  const view = render(<ACDOriginalSource comparison={comparison} contextSource={{ side: 'previous', path }}
    onSelect={vi.fn()} repoPath="/controlled" />);
  expect(screen.getByRole('region', { name: 'Captured context original' })).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Captured file comparison' })).not.toBeInTheDocument();
  expect(Array.from(await downloadCapturedOriginal('previous'))).toEqual(Array.from(new TextEncoder().encode('Value := 1;\n')));
  view.unmount(); comparison.dispose();
});

it('keeps the captured context original when a physical record marks that revision absent', async () => {
  const input = capture();
  input.fileDiffs[0].file.status = 'added';
  input.fileDiffs[0].oldRevision.state = 'absent';
  input.fileDiffs[0].oldRevision.sourceKind = ComparisonSourceKind.ComparisonSourceAbsent;
  input.fileDiffs[0].oldRevision.content = '';
  input.fileDiffs[0].oldContentBase64 = '';
  const comparison = await open(input);
  const path = 'Projects/Plant.preview/' + stPath;
  const view = render(<ACDOriginalSource comparison={comparison} contextSource={{ side: 'previous', path }}
    onSelect={vi.fn()} repoPath="/controlled" />);
  const original = within(screen.getByRole('group', { name: 'Previous original' }));
  expect(original.getByRole('button', { name: 'Download previous original' })).toBeEnabled();
  expect(Array.from(await downloadCapturedOriginal('previous'))).toEqual(Array.from(new TextEncoder().encode('Value := 1;\n')));
  expect(screen.getByRole('region', { name: 'Captured context original' })).toBeVisible();
  view.unmount(); comparison.dispose();
});
