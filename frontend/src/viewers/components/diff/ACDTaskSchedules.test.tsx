import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, contentRoot, revision } from './acd-comparison-fixtures.test-support';
import { downloadCapturedOriginal } from './captured-download.test-support';

const bridge = vi.hoisted(() => ({ acd: vi.fn(), file: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  CaptureACDComparison: bridge.acd, CaptureFileComparison: bridge.file,
  ReadFileAtRevisionLarge: bridge.other, DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  OpenFile: vi.fn(), ReadTextFile: bridge.other, ReadWorkingCopyACDPreview: bridge.other,
  ReadWorkingCopyACDPreviewFile: bridge.other, ReadWorkingCopyACDPreviewXMLHeader: bridge.other,
  ReadWorkingCopyACDPreviewXMLMetadata: bridge.other, ReadWorkingCopyACDPreviewXMLDeclaration: bridge.other,
  ReadWorkingCopyACDPreviewXMLProperties: bridge.other, ReadWorkingCopyACDPreviewXMLSchema: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ generatePreview: vi.fn(), previewNotification: null, operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));

const taskPath = `${contentRoot}/Tasks/Cycle.xml`;
const task = (names: readonly string[]) => `<Task Name="Cycle" Type="PERIODIC" Rate="10000"><ScheduledPrograms>${names.map(name => `<ScheduledProgram Name="${name}"/>`).join('')}</ScheduledPrograms></Task>`;
const document = (taskXml: string) => `<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Tasks>${taskXml}</Tasks></Controller></RSLogix5000Content>`;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

describe('selected task schedule comparison through the normal viewer', () => {
  it.each((['L5X', 'ACD'] as const).flatMap(format => (['reordered', 'added', 'removed'] as const).map(change => ({ format, change }))))(
    'shows ordered $change task schedules in $format Pretty', async ({ format, change }) => {
      const previous = change === 'added' ? undefined : task(['P', 'P2']);
      const current = change === 'removed' ? undefined : task(['P2', 'P']);
      const acd = capture(revision(1, undefined, previous ? { [taskPath]: previous } : {}),
        revision(2, undefined, current ? { [taskPath]: current } : {}), [taskPath]);
      if (change !== 'reordered') {
        acd.files[0].status = change === 'added' ? 'added' : 'deleted';
        acd.fileDiffs[0].fileDiff.status = acd.files[0].status;
      }
      bridge.acd.mockResolvedValue(acd);
      const path = format === 'ACD' ? acd.files[0].path : 'Task.L5X';
      bridge.file.mockResolvedValue({ identity: `${format}-${change}`,
        oldRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: document(previous ?? ''), path, revision: 'old', error: '' },
        newRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: document(current ?? ''), path, revision: 'new', error: '' },
        files: [], fileDiff: { path, status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '',
      });
      render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: path,
        absoluteFilePath: `/repo/${path}`, fileStatus: acd.files[0].status })} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Cycle' }, { timeout: 10000 }));
      const schedule = await screen.findByRole('table', { name: 'Scheduled program order' }, { timeout: 10000 });
      const cells = within(schedule).getAllByRole('cell');
      if (previous) expect(within(cells[0]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['P', 'P2']);
      else expect(cells[0]).toHaveTextContent('Not present');
      if (current) expect(within(cells[1]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['P2', 'P']);
      else expect(cells[1]).toHaveTextContent('Not present');
      if (change === 'reordered') expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
      expect(screen.queryByText('scheduledProgramNames')).not.toBeInTheDocument();
      if (format === 'ACD') {
        fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
        const raw = await screen.findByRole('group', { name: current ? 'Current original' : 'Previous original' });
        expect(raw).toHaveTextContent(taskPath);
        expect(new TextDecoder().decode(await downloadCapturedOriginal(current ? 'current' : 'previous'))).toBe(current ?? previous!);
        expect(bridge.acd).toHaveBeenCalledOnce();
        expect(bridge.file).not.toHaveBeenCalled();
      } else expect(bridge.file).toHaveBeenCalledOnce();
      expect(bridge.other).not.toHaveBeenCalled();
    });
});
