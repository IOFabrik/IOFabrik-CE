import { EditorView } from '@codemirror/view';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { FileComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { resolveDiffViewer } from '../../registry/diff-registry';
import { DiffRenderer } from '../shared/DiffRenderer';
import { capture, capturedFixturePatch, revision } from './acd-comparison-fixtures.test-support';
import { downloadCapturedOriginal } from './captured-download.test-support';

export const plcFormats = ['ACD', 'L5X'] as const;
export type PlcFormat = typeof plcFormats[number];
export interface PairedPlcFixture {
  previousFiles: Record<string, string>;
  currentFiles: Record<string, string>;
  previousL5X: string;
  currentL5X: string;
  subjects: string[];
}

/** Only immutable transport and backend verification are mocked. Parsing and views use the installed library. */
const plcBridge = vi.hoisted(() => ({ acd: vi.fn(), l5x: vi.fn(), project: vi.fn(), other: vi.fn() }));
const plcLayout = vi.hoisted(() => ({ developerModeEnabled: false, theme: 'light' }));
export { plcBridge };
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureACDComparison: plcBridge.acd, CaptureFileComparison: plcBridge.l5x,
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    plcBridge.project(...args);
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  ReadFileAtRevisionLarge: plcBridge.other, DiffWorkingRaw: plcBridge.other,
  DiffCommitFileRaw: plcBridge.other, DiffMergeReviewFileRaw: plcBridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  OpenFile: plcBridge.other, ReadTextFile: plcBridge.other, ReadWorkingCopyACDPreview: plcBridge.other,
  ReadWorkingCopyACDPreviewFile: plcBridge.other, ReadWorkingCopyACDPreviewXMLHeader: plcBridge.other,
  ReadWorkingCopyACDPreviewXMLMetadata: plcBridge.other, ReadWorkingCopyACDPreviewXMLDeclaration: plcBridge.other,
  ReadWorkingCopyACDPreviewXMLProperties: plcBridge.other, ReadWorkingCopyACDPreviewXMLSchema: plcBridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ generatePreview: vi.fn(), previewNotification: null, operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => plcLayout }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  plcBridge.project.mockReset();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(cleanup);

export const plcDocument = (body: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="34.01" TargetName="C" TargetType="Controller" ContainsContext="false"><Controller Name="C">${body}</Controller></RSLogix5000Content>`;

export function renderPairedPlc(format: PlcFormat, fixture: PairedPlcFixture, scenario: string, { developerModeEnabled = false } = {}) {
  plcLayout.developerModeEnabled = developerModeEnabled;
  const acd = format === 'ACD';
  const captured = capture(revision(1, undefined, fixture.previousFiles), revision(1, undefined, fixture.currentFiles), fixture.subjects);
  const filePath = acd ? captured.files[0].path : 'Projects/Plant.L5X';
  if (acd) plcBridge.acd.mockResolvedValueOnce(captured);
  else plcBridge.l5x.mockResolvedValueOnce(FileComparisonCapture.createFrom({
    identity: `paired-plc:${scenario}`,
    oldRevision: { state: 'present', sourceKind: 'file', content: fixture.previousL5X, path: filePath, revision: 'previous', error: '' },
    newRevision: { state: 'present', sourceKind: 'file', content: fixture.currentL5X, path: filePath, revision: 'current', error: '' },
    files: [{ path: filePath, name: 'Plant.L5X', status: 'modified' }],
    fileDiff: { path: filePath, status: 'modified', rawDiff: capturedFixturePatch(fixture.previousL5X, fixture.currentL5X, filePath), binary: false, hasError: false, error: '' },
    hasError: false, error: '',
  }));
  const repoPath = `/repo/${scenario}/${format}`;
  const request = buildWorkingTreeDiffRequest({ repoPath, filePath, absoluteFilePath: `${repoPath}/${filePath}`, fileStatus: 'modified' });
  expect(resolveDiffViewer(request)?.id).toBe(acd ? 'acd' : 'l5x');
  render(<DiffRenderer {...request} />);
}

export async function findPlcEntries(name: string, showContext = false) {
  const search = await screen.findByRole('textbox', { name: 'Find changed entry' }, { timeout: 10_000 });
  if (showContext) {
    const context = screen.getByRole('button', { name: 'Show unchanged context' });
    if (context.getAttribute('aria-pressed') !== 'true') fireEvent.click(context);
  }
  fireEvent.change(search, { target: { value: name } });
  return within(screen.getByRole('navigation', { name: 'Changed project entries' })).findAllByRole('button', { name });
}

export async function assertExactPlcRaw(format: PlcFormat, fixture: PairedPlcFixture, path: string) {
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  if (format === 'ACD') {
    const download = await screen.findByRole('button', { name: 'Download current original' });
    expect(download.parentElement).toHaveTextContent(path);
    expect(new TextDecoder().decode(await downloadCapturedOriginal('previous'))).toBe(fixture.previousFiles[path]);
    expect(new TextDecoder().decode(await downloadCapturedOriginal('current'))).toBe(fixture.currentFiles[path]);
    expect(plcBridge.acd).toHaveBeenCalledOnce();
    expect(plcBridge.l5x).not.toHaveBeenCalled();
  } else {
    for (const [label, source] of [['Previous version', fixture.previousL5X], ['Current version', fixture.currentL5X]]) {
      const editor = await within(screen.getByRole('region', { name: `${label} original source` })).findByRole('textbox', { name: 'File content' });
      expect(EditorView.findFromDOM(editor)!.state.sliceDoc()).toBe(source);
    }
    expect(plcBridge.l5x).toHaveBeenCalledOnce();
    expect(plcBridge.acd).not.toHaveBeenCalled();
  }
  expect(plcBridge.other).not.toHaveBeenCalled();
}
