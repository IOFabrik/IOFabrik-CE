import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { prepareBoundedPreviewComparison } from 'ladder-visualizer';
import { ACDComparisonCapture, ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, contentRoot, descriptorPath, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { projectCapturedXMLFixture } from './captured-projection.test-support';
import { downloadCapturedOriginal } from './captured-download.test-support';
import { openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { acdScheduledProgramTarget } from './acd-context-navigation';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), file: vi.fn(), project: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.file,
  ProjectCapturedACDPreviewXML: (...args: Parameters<typeof projectCapturedXMLFixture>) => bridge.project(...args),
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: vi.fn(), ReadTextFile: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'related', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'related', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ generatePreview: vi.fn(), previewNotification: null, operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return { ...actual, prepareBoundedPreviewComparison: vi.fn(async (...args: Parameters<typeof actual.prepareBoundedPreviewComparison>) => {
    const comparison = await actual.prepareBoundedPreviewComparison(...args);
    return { ...comparison, resolve: vi.fn(comparison.resolve), releaseDetail: vi.fn(comparison.releaseDetail) };
  }) };
});

beforeEach(() => {
  vi.clearAllMocks();
  bridge.project.mockImplementation(projectCapturedXMLFixture);
});

const taskPath = `${contentRoot}/Tasks/Task.xml`;
const task = '<Task Name="Task" Type="CONTINUOUS"><ScheduledPrograms><ScheduledProgram Name="P"/><ScheduledProgram Name="Missing"/><ScheduledProgram Name="Duplicate"/></ScheduledPrograms></Task>';
const program = (value: number) => `<Program Name="P" Disabled="${value === 1}"><Tags/><Routines/></Program>`;
const extras = (value: number) => ({ [taskPath]: task, [descriptorPath]: program(value),
  [`${contentRoot}/Programs/duplicate-a/A.xml`]: '<Program Name="Duplicate"><Tags/><Routines/></Program>',
  [`${contentRoot}/Programs/duplicate-b/B.xml`]: '<Program Name="Duplicate"><Tags/><Routines/></Program>',
});

it.each(['previous', 'current'] as const)('opens a scheduled program in the %s capture while leaving missing and ambiguous names unavailable', async side => {
  const before = revision(1, undefined, extras(1)), after = revision(2, undefined, extras(2));
  bridge.capture.mockResolvedValue(capture(before, after, [stPath, descriptorPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  const view = render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Tasks' } });
  fireEvent.click(screen.getByRole('button', { name: 'Task' }));
  const label = side === 'previous' ? 'Previous version' : 'Current version';
  const context = await screen.findByRole('region', { name: `${label} captured context` });
  const openProgram = await within(context).findByRole('button', { name: 'Open scheduled program P' });
  expect(within(context).queryByRole('button', { name: 'Open scheduled program Missing' })).not.toBeInTheDocument();
  expect(within(context).queryByRole('button', { name: 'Open scheduled program Duplicate' })).not.toBeInTheDocument();
  expect(context).toHaveTextContent('Missing');
  expect(context).toHaveTextContent('Duplicate');
  expect(context).toHaveTextContent('Program properties unavailable or ambiguous.');
  fireEvent.click(openProgram);
  const selected = await screen.findByRole('region', { name: `${label} captured context` });
  await within(selected).findByRole('row', { name: `Disabled ${side === 'previous' ? 'true' : 'false'}` });
  expect(screen.getByRole('tab', { name: `P · ${label}` })).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: `${side === 'previous' ? 'Previous' : 'Current'} original` })).toHaveTextContent(descriptorPath);
  expect(Array.from(await downloadCapturedOriginal(side))).toEqual(Array.from(new TextEncoder().encode(program(side === 'previous' ? 1 : 2))));
  fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Task' }));
  fireEvent.click(await within(await screen.findByRole('region', { name: `${label} captured context` })).findByRole('button', { name: 'Open scheduled program P' }));
  expect(screen.getAllByRole('tab', { name: `P · ${label}` })).toHaveLength(1);
  const bounded: Awaited<ReturnType<typeof prepareBoundedPreviewComparison>> = await vi.mocked(prepareBoundedPreviewComparison).mock.results[0].value;
  expect(bounded.releaseDetail).toHaveBeenCalled();
  view.unmount();
  expect(vi.mocked(bounded.resolve).mock.calls.every(([, signal]) => signal?.aborted)).toBe(true);
  expect(bridge.other).not.toHaveBeenCalled();
});

it('keeps scheduled-program lookup working through the paired normal L5X route', async () => {
  const source = (value: number) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.00" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs>${program(value)}</Programs><Tasks>${task}</Tasks></Controller></RSLogix5000Content>`;
  const original = (value: number) => ({ state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, path: 'Tasks.L5X', revision: String(value), content: source(value), error: '' });
  bridge.file.mockResolvedValue({ identity: 'task-l5x', oldRevision: original(1), newRevision: original(2), files: [],
    fileDiff: { path: 'Tasks.L5X', status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '' });
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: 'Tasks.L5X', absoluteFilePath: '/repo/Tasks.L5X', fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Tasks' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Task' })[0]);
  fireEvent.click(within(screen.getByRole('region', { name: 'Task context' })).getAllByRole('button', { name: 'Program: P' })[0]);
  expect(screen.getByRole('tab', { name: 'P' })).toHaveAttribute('aria-selected', 'true');
  expect(bridge.file).toHaveBeenCalledOnce();
  expect(bridge.capture).not.toHaveBeenCalled();
});

it('opens the exact captured Raw source of an unchanged scheduled program', async () => {
  const unchanged = extras(1);
  bridge.capture.mockResolvedValue(capture(revision(1, undefined, unchanged), revision(2, undefined, unchanged), [stPath]));
  const filePath = `Projects/Plant.preview/${stPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Tasks' } });
  fireEvent.click(screen.getByRole('button', { name: 'Task' }));
  const taskContext = await screen.findByRole('region', { name: 'Current version captured context' });
  fireEvent.click(await within(taskContext).findByRole('button', { name: 'Open scheduled program P' }));
  await screen.findByRole('tab', { name: 'P · Current version' });
  const selected = await screen.findByRole('region', { name: 'Current version captured context' });
  await within(selected).findByRole('row', { name: 'Disabled true' });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(descriptorPath);
  expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(new TextEncoder().encode(program(1))));
  expect(bridge.other).not.toHaveBeenCalled();
});

it('looks up a unique scheduled program by name only within its captured task revision', async () => {
  const fixture = extras(1);
  const controller = new AbortController();
  const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, undefined, fixture), revision(2, undefined, fixture), [stPath],
  )), controller.signal);
  try {
    const item = comparison.bounded.previous.items.find(item => item.path === taskPath)!;
    const target = acdScheduledProgramTarget(comparison, 'previous', item, ' p ');
    expect(target?.previous?.path).toBe(descriptorPath);
    expect(target?.contextSide).toBe('previous');
    expect(acdScheduledProgramTarget(comparison, 'previous', item, 'Duplicate')).toBeUndefined();
    expect(acdScheduledProgramTarget(comparison, 'previous', item, 'Missing')).toBeUndefined();
    expect(acdScheduledProgramTarget(comparison, 'current', item, 'P')).toBeUndefined();
    expect(acdScheduledProgramTarget(comparison, 'previous', { ...item }, 'P')).toBeUndefined();
  } finally {
    controller.abort();
    comparison.dispose();
  }
});

it('opens the previous scheduled program even when its current name has duplicate definitions', async () => {
  const current = { ...extras(2), [`${contentRoot}/Programs/another/P.xml`]: program(2) };
  bridge.capture.mockResolvedValue(capture(revision(1, undefined, extras(1)), revision(2, undefined, current), [tagPath]));
  const filePath = `Projects/Plant.preview/${tagPath}`;
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }, { timeout: 10000 }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Tasks' } });
  fireEvent.click(screen.getByRole('button', { name: 'Task' }));
  const taskContext = await screen.findByRole('region', { name: 'Previous version captured context' });
  fireEvent.click(await within(taskContext).findByRole('button', { name: 'Open scheduled program P' }));
  await screen.findByRole('tab', { name: 'P · Previous version' });
  const selected = await screen.findByRole('region', { name: 'Previous version captured context' });
  await within(selected).findByRole('row', { name: 'Disabled true' });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(screen.getByRole('group', { name: 'Previous original' })).toHaveTextContent(descriptorPath);
  expect(Array.from(await downloadCapturedOriginal('previous'))).toEqual(Array.from(new TextEncoder().encode(program(1))));
});
