import { EditorView } from '@codemirror/view';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { resolveDiffViewer } from '../../registry/diff-registry';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, capturedFixturePatch, contentRoot, revision } from './acd-comparison-fixtures.test-support';
import { downloadCapturedOriginal } from './captured-download.test-support';

const bridge = vi.hoisted(() => ({ acd: vi.fn(), l5x: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureACDComparison: bridge.acd, CaptureFileComparison: bridge.l5x,
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  ReadFileAtRevisionLarge: bridge.other, DiffWorkingRaw: bridge.other,
  DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: bridge.other, ReadTextFile: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ generatePreview: vi.fn(), previewNotification: null, operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(cleanup);

const typePath = `${contentRoot}/DataTypes/Recipe.xml`;
const member = (name: string, dataType = 'DINT') => `<Member Name="${name}" DataType="${dataType}" Dimension="0"/>`;
const dataType = (members: string) => `<DataType Name="Recipe" Family="NoFamily" Class="User"><Members>${members}</Members></DataType>`;
const document = (type: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="34.01" TargetName="C" TargetType="Controller"><Controller Name="C"><DataTypes>${type}</DataTypes></Controller></RSLogix5000Content>`;

async function open(format: 'ACD' | 'L5X', previousType: string, currentType: string) {
  const acd = format === 'ACD';
  const previous = acd ? previousType : document(previousType), current = acd ? currentType : document(currentType);
  const captured = capture(revision(1, undefined, { [typePath]: previousType }), revision(1, undefined, { [typePath]: currentType }), [typePath]);
  const filePath = acd ? captured.files[0].path : 'Projects/Plant.L5X';
  if (acd) bridge.acd.mockResolvedValueOnce(captured);
  else bridge.l5x.mockResolvedValueOnce(FileComparisonCapture.createFrom({ identity: `datatype:${previous}:${current}`,
    oldRevision: { state: 'present', sourceKind: 'file', content: previous, path: filePath, revision: 'previous', error: '' },
    newRevision: { state: 'present', sourceKind: 'file', content: current, path: filePath, revision: 'current', error: '' },
    files: [{ path: filePath, name: 'Plant.L5X', status: 'modified' }],
    fileDiff: { path: filePath, status: 'modified', rawDiff: capturedFixturePatch(previous, current, filePath), binary: false, hasError: false, error: '' }, hasError: false, error: '',
  }));
  const request = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' });
  expect(resolveDiffViewer(request)?.id).toBe(acd ? 'acd' : 'l5x');
  render(<DiffRenderer {...request} />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Find changed entry' }, { timeout: 10_000 }), { target: { value: 'Recipe' } });
  const navigation = within(screen.getByRole('navigation', { name: 'Changed project entries' }));
  const selection = (await navigation.findAllByRole('button', { name: 'Recipe' }))[0];
  expect(selection).toHaveTextContent('Modified');
  fireEvent.click(selection);
  return { previous, current };
}

async function expectExactRaw(format: 'ACD' | 'L5X', previous: string, current: string) {
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  if (format === 'ACD') {
    expect((await screen.findByRole('button', { name: 'Download current original' })).parentElement).toHaveTextContent(typePath);
    expect(new TextDecoder().decode(await downloadCapturedOriginal('previous'))).toBe(previous);
    expect(new TextDecoder().decode(await downloadCapturedOriginal('current'))).toBe(current);
    expect(bridge.acd).toHaveBeenCalledOnce();
    expect(bridge.l5x).not.toHaveBeenCalled();
  } else {
    for (const [label, source] of [['Previous version', previous], ['Current version', current]]) {
      const editor = await within(screen.getByRole('region', { name: `${label} original source` })).findByRole('textbox', { name: 'File content' });
      expect(EditorView.findFromDOM(editor)!.state.sliceDoc()).toBe(source);
    }
    expect(bridge.l5x).toHaveBeenCalledOnce();
    expect(bridge.acd).not.toHaveBeenCalled();
  }
  expect(bridge.other).not.toHaveBeenCalled();
}

for (const format of ['ACD', 'L5X'] as const) {
  it(`shows only Recipe.Count as a changed member through the ${format} viewer and preserves complete originals`, async () => {
    const pair = await open(format, dataType(member('Count') + member('Stable', 'BOOL')), dataType(member('Count', 'REAL') + member('Stable', 'BOOL')));
    const changes = within(await screen.findByRole('region', { name: 'Changed members' }));
    expect(changes.queryByRole('button', { name: /Stable/ })).not.toBeInTheDocument();
    expect(changes.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(changes.getByRole('button', { name: /Count: Modified/ }));
    expect(screen.getByRole('region', { name: 'Previous member' })).toHaveTextContent('DINT');
    expect(screen.getByRole('region', { name: 'Current member' })).toHaveTextContent('REAL');
    if (format === 'ACD') {
      fireEvent.click(screen.getByText('Revision context', { selector: 'summary' }));
      for (const label of ['Previous version', 'Current version']) {
        const context = within(screen.getByRole('region', { name: `${label} captured context` }));
        expect(context.getByRole('row', { name: /Stable.*BOOL/ })).toBeVisible();
      }
    }
    await expectExactRaw(format, pair.previous, pair.current);
  }, 15_000);

  it(`marks an order-only datatype edit through the ${format} viewer without inventing member-value changes`, async () => {
    const pair = await open(format, dataType(member('Count') + member('Stable', 'BOOL')), dataType(member('Stable', 'BOOL') + member('Count')));
    if (format === 'ACD') {
      const fields = await screen.findByRole('table', { name: 'Property comparison' });
      expect(within(fields).getByRole('row', { name: /memberOrder/ })).toHaveTextContent('CountStableStableCount');
    }
    expect(screen.queryByRole('region', { name: 'Changed members' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument();
    await expectExactRaw(format, pair.previous, pair.current);
  }, 15_000);

  for (const kind of ['added', 'removed'] as const) {
    it(`shows a member ${kind} on only its captured side through the ${format} viewer`, async () => {
      const common = member('Count') + member('Stable', 'BOOL'), changed = member('Extra', 'REAL');
      const pair = await open(format, dataType(common + (kind === 'removed' ? changed : '')), dataType(common + (kind === 'added' ? changed : '')));
      const changes = within(await screen.findByRole('region', { name: 'Changed members' }));
      expect(changes.getAllByRole('button')).toHaveLength(1);
      fireEvent.click(changes.getByRole('button', { name: new RegExp(`Extra: ${kind === 'added' ? 'Added' : 'Removed'}`) }));
      expect(screen.getByRole('region', { name: kind === 'added' ? 'Current member' : 'Previous member' })).toHaveTextContent('Extra');
      expect(screen.getByRole('region', { name: kind === 'added' ? 'Previous member' : 'Current member' })).toHaveTextContent('Not present');
      await expectExactRaw(format, pair.previous, pair.current);
    }, 15_000);
  }
}
