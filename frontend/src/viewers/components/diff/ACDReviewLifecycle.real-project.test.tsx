import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';

// Private native bodies and literal names belong only to the external corpus.
// The captures come from the actual Go query. Deferred bridge delivery is modeled.
const manifestPath = process.env.IOFABRIK_PLC_LIFECYCLE_CORPUS;
interface Scenario {
  key: string; repoPath: string; sourcePath: string; captureA: string; captureB: string;
  captureASha256: string; captureBSha256: string; selectedPath: string;
  rawASha256: string; rawBSha256: string; ownedPathsA: string[]; ownedPathsB: string[];
}
const json = <T,>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const scenarios = manifestPath ? json<{ cases: Scenario[] }>(manifestPath).cases : [];
const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (base64: string, request: import('../../../../bindings/iofabrik/services/models').ACDPreviewXMLProjectionRequest) => {
    const pending = import('./captured-projection.test-support').then(({ projectCapturedXMLFixture }) => projectCapturedXMLFixture(base64, request));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.other,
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

function captured(path: string, expectedHash: string): ACDComparisonCapture {
  const bytes = readFileSync(path);
  expect(hash(bytes), 'Capture report must match its independently recorded immutable bytes').toBe(expectedHash);
  return JSON.parse(bytes.toString('utf8')) as ACDComparisonCapture;
}
function pendingCapture() {
  let resolve!: (value: ACDComparisonCapture) => void;
  let reject!: (error: Error) => void;
  const promise = Object.assign(new Promise<ACDComparisonCapture>((yes, no) => { resolve = yes; reject = no; }), { cancel: vi.fn() });
  return { promise, resolve, reject };
}
function selectedEditor(): EditorView | undefined {
  const region = screen.queryByRole('region', { name: 'Current version original source' });
  const element = region?.querySelector('.cm-content');
  return element ? EditorView.findFromDOM(element as HTMLElement) ?? undefined : undefined;
}
function assertChangedFiles(paths: readonly string[]) {
  const navigator = screen.getByRole('navigation', { name: 'Changed project entries' });
  const buttons = within(navigator).getAllByRole('button').filter(button => button.getAttribute('aria-label')?.startsWith('Select file '));
  expect(buttons.map(button => button.getAttribute('aria-label')!.slice('Select file '.length))).toEqual(paths);
}
async function loaded(scenario: Scenario) {
  bridge.capture.mockResolvedValueOnce(captured(scenario.captureA, scenario.captureASha256));
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: scenario.repoPath,
    filePath: scenario.sourcePath, absoluteFilePath: `${scenario.repoPath}/${scenario.sourcePath}`,
    fileStatus: 'modified', binary: true })} />);
  await screen.findByRole('table', { name: 'Structured Text comparison' }, { timeout: 4000 });
  assertChangedFiles(scenario.ownedPathsA);
  fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
  await waitFor(() => expect(selectedEditor()).toBeDefined());
  expect(hash(selectedEditor()!.state.sliceDoc())).toBe(scenario.rawASha256);
  expect(screen.getByRole('region', { name: 'Current version original source' })).toHaveTextContent(scenario.selectedPath);
  expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  return selectedEditor()!;
}

beforeEach(() => {
  bridge.capture.mockReset(); bridge.other.mockReset();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!manifestPath)('Real-project frozen ACD review lifecycle', () => {
  for (const scenario of scenarios.length ? scenarios : [{ key: 'external corpus' } as Scenario]) {
    it(`${scenario.key}: characterizes exact captured A originals before any Refresh`, async () => {
      await loaded(scenario);
    });

    it(`${scenario.key}: retains A tree, Raw bytes and selected investigation until complete B publishes`, async () => {
      const editorA = await loaded(scenario), deferred = pendingCapture();
      editorA.dispatch({ selection: { anchor: 1, head: 4 } });
      bridge.capture.mockReturnValueOnce(deferred.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
      await waitFor(() => expect(bridge.capture).toHaveBeenCalledTimes(2));
      expect(selectedEditor() === editorA, 'Refresh must retain the mounted original-source investigation while B is pending').toBe(true);
      expect(editorA.state.selection.main.anchor).toBe(1); expect(editorA.state.selection.main.head).toBe(4);
      expect(hash(selectedEditor()!.state.sliceDoc())).toBe(scenario.rawASha256);
      fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
      assertChangedFiles(scenario.ownedPathsA);
      await act(async () => deferred.resolve(captured(scenario.captureB, scenario.captureBSha256)));
      await waitFor(() => assertChangedFiles(scenario.ownedPathsB));
      fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
      await waitFor(() => expect(selectedEditor()).toBeDefined());
      expect(hash(selectedEditor()!.state.sliceDoc())).toBe(scenario.rawBSha256);
      expect(bridge.capture).toHaveBeenCalledTimes(2); expect(bridge.other).not.toHaveBeenCalled();
    });

    it(`${scenario.key}: retains successful A and its original bytes after Refresh fails`, async () => {
      const editorA = await loaded(scenario), deferred = pendingCapture();
      bridge.capture.mockReturnValueOnce(deferred.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
      await waitFor(() => expect(bridge.capture).toHaveBeenCalledTimes(2));
      await act(async () => deferred.reject(new Error('Controlled capture failure')));
      expect(selectedEditor() === editorA, 'A failed Refresh must retain the last successful complete review').toBe(true);
      expect(hash(selectedEditor()!.state.sliceDoc())).toBe(scenario.rawASha256);
      expect(screen.getByText(/Could not refresh the comparison/)).toBeVisible();
      expect(bridge.capture).toHaveBeenCalledTimes(2); expect(bridge.other).not.toHaveBeenCalled();
    });
  }
});
