import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildMergeReviewDiffRequest } from '../../registry/diff-request-adapters';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison, type BoundedCapturedComparison } from './bounded-acd-comparison';

// Opt in with an external manifest. Private source bodies, values and names
// belong to that external corpus; no private fixture bytes are committed here.
const manifestPath = process.env.IOFABRIK_PLC_NAV_CORPUS;
const json = <T,>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
interface Fixture {
  repoPath: string; capturePath: string;
  request: { path: string; oldRef: string; newRef: string };
}
interface Target { fixture: string; side: 'old' | 'new'; kind: string; name: string; path: string }
interface Plan {
  captures: Record<string, Fixture>; targets: Target[];
  expected: { modules: { module: string; path: string; oldValue: string; newValue: string; unchangedOtherPort: { value: string } } };
}
const plan = manifestPath ? json<Plan>(manifestPath) : undefined;
const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (base64: string, request: import('../../../../bindings/iofabrik/services/models').ACDPreviewXMLProjectionRequest) => {
    const pending = import('./captured-projection.test-support').then(({ projectCapturedXMLFixture }) => projectCapturedXMLFixture(base64, request));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.other, ReadFileAtRevisionLarge: bridge.other,
  DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other,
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

const opened = new Map<string, Promise<BoundedCapturedComparison>>();
function fixture(key: string) { return plan!.captures[key]; }
function capture(key: string) { return json<ACDComparisonCapture>(fixture(key).capturePath); }
function comparison(key: string) {
  if (!opened.has(key)) opened.set(key, openBoundedCapturedACDComparison(capture(key), new AbortController().signal));
  return opened.get(key)!;
}
beforeEach(() => {
  vi.clearAllMocks();
  // jsdom has no layout observer. This enables component behavior only;
  // actual diagram geometry and viewport state require Chromium evidence.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); opened.clear(); vi.unstubAllGlobals(); });

describe.skipIf(!plan)('real captured PLC navigation, opt-in external corpus', () => {
  describe.each([...new Set(plan?.targets.map(target => target.fixture) ?? [])])('native original fixture %#', key => {
    it('keeps exact native originals and physical origins across all seven layers and private context', async () => {
      const pair = await comparison(key);
      const selections = [...buildBoundedCapturedACDNavigation(pair).selections.values()];
      for (const target of plan!.targets.filter(target => target.fixture === key)) {
        const side = target.side === 'old' ? 'previous' : 'current';
        const kind = target.kind === 'data-type' ? 'dataType' : target.kind;
        const matches = pair.bounded[side].items.filter(item => item.kind === kind && item.name === target.name
          && (item.selection.type !== 'declaration' || item.selection.entry.scope === 'controller'));
        expect(matches).toHaveLength(1);
        expect(matches[0].path).toBe(target.path);
        expect(selections.some(selection => selection[side] === matches[0] || selection.collection?.items.includes(matches[0])
          || selection.collection?.counterpartItems?.includes(matches[0]))).toBe(true);
      }
    });
  });

  it('opens the real ACD organizer and unchanged context through production routing with one capture', async () => {
    const input = fixture('modules');
    bridge.capture.mockResolvedValue(capture('modules'));
    render(<DiffRenderer {...buildMergeReviewDiffRequest({ repoPath: input.repoPath, filePath: input.request.path,
      targetRef: input.request.oldRef, sourceRef: input.request.newRef, fileStatus: 'modified', binary: true })} />);
    expect(await screen.findByRole('region', { name: 'PLC entry comparison' })).toBeVisible();
    const toggle = screen.getByRole('button', { name: 'Show unchanged context' });
    fireEvent.click(toggle);
    const organizer = screen.getByRole('navigation', { name: 'Changed project entries' });
    const moduleButtons = within(organizer).getAllByRole('button', { name: new RegExp(plan!.expected.modules.module) })
      .filter(button => button.hasAttribute('aria-pressed'));
    expect(moduleButtons.length).toBeGreaterThan(0);
    expect(moduleButtons[0]).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('group', { name: 'Previous original' })).toHaveTextContent(plan!.expected.modules.path);
    expect(screen.getByRole('group', { name: 'Current original' })).toHaveTextContent(plan!.expected.modules.path);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });

  it('browses both exact nested native port addresses independently on each captured side', async () => {
    const input = fixture('modules'), expected = plan!.expected.modules;
    bridge.capture.mockResolvedValue(capture('modules'));
    render(<DiffRenderer {...buildMergeReviewDiffRequest({ repoPath: input.repoPath, filePath: input.request.path,
      targetRef: input.request.oldRef, sourceRef: input.request.newRef, fileStatus: 'modified', binary: true })} />);
    await screen.findByRole('region', { name: 'PLC entry comparison' });
    // The attributes view contains the selected table. Nested physical source
    // remains inspectable through the exact captured originals in Raw.
    expect(screen.queryByRole('textbox', { name: 'Find exported element' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    for (const [side, address] of [['Previous', expected.oldValue], ['Current', expected.newValue]] as const) {
      const original = screen.getByRole('region', { name: `${side} version original source` });
      const source = await within(original).findByText((_, element) => element?.tagName === 'PRE');
      const xml = new DOMParser().parseFromString(source.textContent ?? '', 'text/xml');
      for (const [id, value] of [[1, expected.unchangedOtherPort.value], [2, address]] as const) {
        const port = [...xml.querySelectorAll('Port')].find(port => (port.getAttribute('Id') ?? port.getAttribute('ID')) === String(id));
        expect(port).toBeDefined();
        expect(port!.getAttribute('Address')).toBe(value);
      }
    }
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
  });
});
