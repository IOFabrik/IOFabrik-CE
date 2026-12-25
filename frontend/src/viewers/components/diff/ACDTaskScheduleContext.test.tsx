import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComparisonSourceKind } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, contentRoot, revision } from './acd-comparison-fixtures.test-support';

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
const task = (schedule: 'populated' | 'empty' | 'omitted') => `<Task Name="Cycle" Type="PERIODIC" Rate="10000">${schedule === 'omitted' ? '' : `<ScheduledPrograms>${schedule === 'populated' ? '<ScheduledProgram Name="P2"/><ScheduledProgram Name="P"/>' : ''}</ScheduledPrograms>`}</Task>`;
const document = (taskXml: string, description: string) => `<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Description>${description}</Description><Tasks>${taskXml}</Tasks></Controller></RSLogix5000Content>`;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

const cases = [
  ...(['populated', 'empty', 'omitted'] as const).map(schedule => ({ format: 'ACD' as const, schedule })),
  ...(['populated', 'empty'] as const).map(schedule => ({ format: 'L5X' as const, schedule })),
];

describe('unchanged task schedule context through the normal viewer', () => {
  it.each(cases)('shows $schedule schedule context in $format Pretty', async ({ format, schedule }) => {
    const xml = task(schedule);
    const acd = capture(revision(1, undefined, { [taskPath]: xml }), revision(2, undefined, { [taskPath]: xml }));
    bridge.acd.mockResolvedValue(acd);
    const path = format === 'ACD' ? acd.files[0].path : 'Context.L5X';
    bridge.file.mockResolvedValue({ identity: `${format}-${schedule}`,
      oldRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: document(xml, 'before'), path, revision: 'old', error: '' },
      newRevision: { state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile, content: document(xml, 'after'), path, revision: 'new', error: '' },
      files: [], fileDiff: { path, status: 'modified', rawDiff: '', binary: false, hasError: false, error: '' }, hasError: false, error: '',
    });
    render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: path,
      absoluteFilePath: `/repo/${path}`, fileStatus: 'modified' })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show unchanged context' }, { timeout: 10000 }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Cycle' } });
    const tasks = await screen.findAllByRole('button', { name: 'Cycle' }, { timeout: 10000 });
    if (format === 'ACD') fireEvent.click(tasks[0]);
    for (const side of ['Previous version', 'Current version']) {
      if (format === 'L5X') {
        // Unchanged L5X occurrences have no comparator pair. Inspect each original independently.
        const selected = screen.getAllByRole('button', { name: 'Cycle' }).find(button =>
          button.title.includes('Previous version') === (side === 'Previous version'));
        expect(selected).toBeDefined();
        fireEvent.click(selected!);
      }
      const pane = await screen.findByRole('region', { name: format === 'ACD' ? `${side} captured context` : side }, { timeout: 10000 });
      if (schedule === 'omitted') {
        expect(within(pane).getByText(/^Schedule not supplied/)).toHaveAttribute('role', 'status');
        expect(within(pane).queryByRole('region', { name: 'Scheduled programs' })).not.toBeInTheDocument();
      } else {
        const sequence = within(pane).getByRole('region', { name: format === 'ACD' ? 'Scheduled programs' : 'Program schedule' });
        if (schedule === 'empty') expect(sequence).toHaveTextContent('None');
        else {
          const rows = within(sequence).getAllByRole('row').slice(1);
          expect(rows).toHaveLength(2);
          expect(rows[0]).toHaveTextContent(/^1\.\s*(Program: )?P2/);
          expect(rows[1]).toHaveTextContent(/^2\.\s*(Program: )?P(?:$|:)/);
        }
        expect(pane).not.toHaveTextContent('Schedule not supplied');
      }
    }
    expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Scheduled program order' })).not.toBeInTheDocument();
    if (format === 'ACD') { expect(bridge.acd).toHaveBeenCalledOnce(); expect(bridge.file).not.toHaveBeenCalled(); }
    else expect(bridge.file).toHaveBeenCalledOnce();
    expect(bridge.other).not.toHaveBeenCalled();
  });
});
