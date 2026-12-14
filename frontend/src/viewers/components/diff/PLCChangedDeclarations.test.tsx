import { EditorView } from '@codemirror/view';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { resolveDiffViewer } from '../../registry/diff-registry';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, capturedFixturePatch, revision } from './acd-comparison-fixtures.test-support';
import { declarationCollectionFixture, declarationCollectionScenarios } from './declaration-comparison-fixtures.test-support';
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
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  OpenFile: bridge.other, ReadTextFile: bridge.other, ReadWorkingCopyACDPreview: bridge.other,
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(cleanup);

const scenarios = declarationCollectionScenarios.flatMap(scenario => (['ACD', 'L5X'] as const).map(format => ({ ...scenario, format })));

it.each(scenarios)('shows only Tag10 through the $format viewer for one edit in $label', async scenario => {
  const fixture = declarationCollectionFixture(scenario);
  const acd = scenario.format === 'ACD';
  const captured = capture(revision(1, undefined, fixture.previousFiles), revision(1, undefined, fixture.currentFiles), [fixture.path]);
  const filePath = acd ? captured.files[0].path : 'Projects/Plant.L5X';
  if (acd) bridge.acd.mockResolvedValueOnce(captured);
  else bridge.l5x.mockResolvedValueOnce(FileComparisonCapture.createFrom({
    identity: `paired-declarations:${scenario.label}`,
    oldRevision: { state: 'present', sourceKind: 'file', content: fixture.previousL5X, path: filePath, revision: 'previous', error: '' },
    newRevision: { state: 'present', sourceKind: 'file', content: fixture.currentL5X, path: filePath, revision: 'current', error: '' },
    files: [{ path: filePath, name: 'Plant.L5X', status: 'modified' }],
    fileDiff: { path: filePath, status: 'modified', rawDiff: capturedFixturePatch(fixture.previousL5X, fixture.currentL5X, filePath), binary: false, hasError: false, error: '' },
    hasError: false, error: '',
  }));
  const request = buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath, absoluteFilePath: `/repo/${filePath}`, fileStatus: 'modified' });
  expect(resolveDiffViewer(request)?.id).toBe(acd ? 'acd' : 'l5x');
  render(<DiffRenderer {...request} />);
  const navigator = await screen.findByRole('textbox', { name: 'Find changed entry' }, { timeout: 10_000 });
  fireEvent.change(navigator, { target: { value: fixture.collectionLabel } });
  const navigationLabel = acd && scenario.scope !== 'controller'
    ? new RegExp(`^(?:${scenario.scope === 'program' ? 'P' : 'Calc'} )?${fixture.collectionLabel}$`) : fixture.collectionLabel;
  const navigation = within(screen.getByRole('navigation', { name: 'Changed project entries' }));
  fireEvent.click((await navigation.findAllByRole('button', { name: navigationLabel }))[0]);
  const search = await screen.findByRole('searchbox', { name: acd ? 'Find a declaration' : 'Filter tag changes' });
  expect(screen.getAllByRole('button', { name: /^(Expand|Collapse) Tag10$/ }).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: /^(Expand|Collapse) Tag20$/ })).not.toBeInTheDocument();
  fireEvent.change(search, { target: { value: 'Tag20' } });
  expect(screen.queryByRole('button', { name: /^(Expand|Collapse) Tag10$/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^(Expand|Collapse) Tag20$/ })).not.toBeInTheDocument();
  fireEvent.change(search, { target: { value: 'Tag10' } });
  const expand = screen.queryAllByRole('button', { name: 'Expand Tag10' })[0];
  if (expand) fireEvent.click(expand);
  const values = within(await screen.findByRole('table', { name: 'Member changes' }));
  expect(values.getByRole('row', { name: /Previous.*Tag10.*DINT/ })).toBeVisible();
  expect(values.getByRole('row', { name: /Current.*Tag10.*REAL/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  if (acd) {
    const download = await screen.findByRole('button', { name: 'Download current original' });
    expect(download.parentElement).toHaveTextContent(fixture.path);
    expect(new TextDecoder().decode(await downloadCapturedOriginal('previous'))).toBe(fixture.previousFiles[fixture.path]);
    expect(new TextDecoder().decode(await downloadCapturedOriginal('current'))).toBe(fixture.currentFiles[fixture.path]);
    expect(bridge.acd).toHaveBeenCalledOnce();
    expect(bridge.l5x).not.toHaveBeenCalled();
  } else {
    for (const [label, source] of [['Previous version', fixture.previousL5X], ['Current version', fixture.currentL5X]]) {
      const editor = await within(screen.getByRole('region', { name: `${label} original source` })).findByRole('textbox', { name: 'File content' });
      expect(EditorView.findFromDOM(editor)!.state.sliceDoc()).toBe(source);
    }
    expect(bridge.l5x).toHaveBeenCalledOnce();
    expect(bridge.acd).not.toHaveBeenCalled();
  }
  expect(bridge.other).not.toHaveBeenCalled();
}, 15_000);
