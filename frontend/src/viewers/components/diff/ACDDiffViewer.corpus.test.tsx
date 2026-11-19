import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareExplodedPreviews, openExplodedPreview, prepareBoundedPreviewComparison } from 'ladder-visualizer';
import type { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildCommitDiffRequest, buildMergeReviewDiffRequest, buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { capturedOriginal } from './acd-comparison';
import { openBoundedCapturedACDComparison, type BoundedCapturedComparison } from './bounded-acd-comparison';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (base64: string, request: import('../../../../bindings/iofabrik/services/models').ACDPreviewXMLProjectionRequest) => {
    const pending = import('./captured-projection.test-support').then(({ projectCapturedXMLFixture }) => projectCapturedXMLFixture(base64, request));
    return Object.assign(pending, { cancelOn: () => pending });
  }, CaptureACDComparison: bridge.capture,
  CaptureFileComparison: bridge.other, DiffWorkingRaw: bridge.other, DiffCommitFileRaw: bridge.other, DiffMergeReviewFileRaw: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ OpenFile: bridge.other,
  ReadTextFile: bridge.other, ReadWorkingCopyACDPreview: bridge.other, ReadWorkingCopyACDPreviewFile: bridge.other }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ generatePreview: vi.fn(), previewNotification: null, operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));
vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return { ...actual, prepareBoundedPreviewComparison: vi.fn(actual.prepareBoundedPreviewComparison), openExplodedPreview: vi.fn(actual.openExplodedPreview), compareExplodedPreviews: vi.fn(actual.compareExplodedPreviews) };
});

interface OracleFile { path: string; size: number; sha256: string }
interface SourceLines {
  rawSha256: string; normalizedLogicalSha256: string;
  lines: Array<{ number: number; text: string; sha256: string }>;
}
interface StructuredTextExpectation {
  path: string; relativePath: string; ownerKind: 'program' | 'aoi'; owner: string; routine: string;
  previous: SourceLines; current: SourceLines;
}
interface DefinitionContext {
  path: string; owner: string; parameter: string; previousUsage: string; currentUsage: string;
  previousSha256: string; currentSha256: string;
}
type CorpusExpectation =
  | { kind: 'structured-text'; structuredText: StructuredTextExpectation; commentSourceLines: number[] }
  | { kind: 'aoi-definition-context'; subjectPath: string; owner: string;
      parameter: { name: string; previous: string; current: string };
      contextRoutine: { owner: string; name: string; path: string; previousSha256: string; currentSha256: string } }
  | { kind: 'direct-fbd-and-structured-text'; structuredText: StructuredTextExpectation; definitionContext: DefinitionContext;
      directFBD: { subjectPath: string; owner: string; routine: string; sheetNumber: string; elementId: string;
        publicProperty: string; previous: string; current: string; category: string; unchangedY: string } }
  | { kind: 'historical-preview-unavailable'; currentOriginal: { path: string; sha256: string; sizeBytes: number } }
  | { kind: 'identical-snapshots'; sameExplicitCommit: string }
  | { kind: 'stale-working-source'; actualWorkingSourceSha256: string; manifestDeclaredSourceSha256: string };
interface CorpusCase {
  name: string; repoPath: string; expectation: CorpusExpectation;
  origin: { repository: string; commit: string; softwareRevision: string };
  request: { kind: 'working' | 'commit' | 'refs'; path: string; oldRef?: string; newRef?: string };
  oldStatus: string; newStatus: string;
  oldSourceSha256: string; newSourceSha256: string;
  oldSourceSizeBytes: number; newSourceSizeBytes: number;
  oldManifestSha256: string; newManifestSha256: string;
  oldFiles: OracleFile[]; newFiles: OracleFile[];
  gitFiles: ACDComparisonCapture['files'];
  stagedFiles?: OracleFile[];
}

// The external Go query captures and independently prepared Git/byte oracles never enter the repository.
const corpusPath = process.env.IOFABRIK_ACD_COMPARISON_CORPUS;
const cases: CorpusCase[] = corpusPath ? JSON.parse(readFileSync(corpusPath, 'utf8')) : [];
if (process.env.IOFABRIK_REQUIRE_PLC_CORPUS === '1' && (!corpusPath || cases.length === 0)) {
  throw new Error('Required ACD corpus manifest is missing or empty.');
}
const supportedKinds = ['structured-text', 'aoi-definition-context', 'direct-fbd-and-structured-text',
  'historical-preview-unavailable', 'identical-snapshots', 'stale-working-source'];
if (corpusPath && cases.some(row => !supportedKinds.includes(row.expectation?.kind) || !row.origin?.repository)) {
  throw new Error('Every ACD case requires explicit semantic expectations and inspected origin metadata.');
}
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const ownedComparisons = new Set<BoundedCapturedComparison>();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); for (const comparison of ownedComparisons) comparison.dispose(); ownedComparisons.clear(); vi.unstubAllGlobals(); });

function subjectAt(comparison: BoundedCapturedComparison, path: string) {
  const matches = comparison.subjects.filter(subject => subject.record.file.path === path);
  expect(matches).toHaveLength(1);
  return matches[0];
}
function selectFile(path: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
  // The real project tree virtualizes long native inventories. Search the exact physical path first.
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: path } });
  fireEvent.click(screen.getByRole('button', { name: `Select file ${path}` }));
}
async function assertStructuredText(comparison: BoundedCapturedComparison, expected: StructuredTextExpectation, oracle: CorpusCase) {
  const subject = subjectAt(comparison, expected.path);
  expect(subject.summary?.state).toBe('changed');
  const detail = await comparison.bounded.resolve(subject.id);
  const entry = detail.entries.find(entry => entry.previous?.routine || entry.current?.routine)!;
  selectFile(expected.path);
  const table = await screen.findByRole('table', { name: 'Structured Text comparison' });
  for (const side of ['previous', 'current'] as const) {
    const bytes = capturedOriginal(comparison, subject, side)!;
    expect(sha256(bytes)).toBe(expected[side].rawSha256);
    const codes = Array.from(table.querySelectorAll(`td[data-side="${side}"] code[data-line-number]`));
    expect(codes.map(code => ({ number: Number(code.getAttribute('data-line-number')), text: code.textContent ?? '',
      sha256: sha256(code.textContent ?? '') }))).toEqual(expected[side].lines.map(({ number, text, sha256 }) => ({ number, text, sha256 })));
    expect(sha256(codes.map(code => code.textContent ?? '').join('\n'))).toBe(expected[side].normalizedLogicalSha256);
    const selected = entry[side]!;
    expect(selected.item.selection.type).toBe('routine');
    if (selected.item.selection.type !== 'routine') throw new Error('Missing selected routine identity');
    expect(selected.item.selection.owner.kind).toBe(expected.ownerKind);
    expect(selected.item.selection.owner.name).toBe(expected.owner);
    expect(selected.item.selection.entry.name).toBe(expected.routine);
    expect(comparison.bounded[side].items).toContain(selected.item);
    expect(selected.routine?.sourcePath).toBe(selected.item.path);
    expect(selected.routine?.structuredTextSources?.some(source => source.path === expected.relativePath)).toBe(true);
    expect(selected.routine?.routine?.stContent?.map(line => ({ number: line.number, text: line.text })))
      .toEqual(expected[side].lines.map(({ number, text }) => ({ number, text })));
  }
  const staged = oracle.stagedFiles?.find(file => file.path === expected.relativePath);
  if (staged) expect(expected.current.rawSha256).not.toBe(staged.sha256);
  fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
  for (const side of ['previous', 'current'] as const) {
    const region = screen.getByRole('region', { name: `${side === 'previous' ? 'Previous' : 'Current'} version original source` });
    const original = await within(region).findByText((_, element) => element?.tagName === 'PRE');
    expect(sha256(original.textContent ?? '')).toBe(expected[side].rawSha256);
  }
}

describe.skipIf(!corpusPath)('actual captured ACD pairs through the installed public package', () => {
  it.each(cases)('retains the complete independent byte oracle and exposes only captured Git subjects for ACD corpus case %#', async oracle => {
    const capture: ACDComparisonCapture = JSON.parse(readFileSync(join(dirname(corpusPath!), 'captures', `${oracle.name}.json`), 'utf8'));
    const comparison = await openBoundedCapturedACDComparison(capture, new AbortController().signal);
    ownedComparisons.add(comparison);
    expect(capture.hasError).toBe(false);
    const gitList = (files: ACDComparisonCapture['files']) => files.map(file => ({ ...file, oldPath: file.oldPath ?? '' }));
    expect(gitList(capture.files)).toEqual(gitList(oracle.gitFiles));
    for (const [side, prefix] of [['previous', 'old'], ['current', 'new']] as const) {
      const revision = comparison[side], files = oracle[`${prefix}Files`];
      expect(revision.metadata.status).toBe(oracle[`${prefix}Status`]);
      expect(revision.metadata.sourceSha256).toBe(oracle[`${prefix}SourceSha256`]);
      expect(revision.metadata.sourceSizeBytes).toBe(oracle[`${prefix}SourceSizeBytes`]);
      expect(revision.metadata.manifestSha256).toBe(oracle[`${prefix}ManifestSha256`]);
      expect(comparison.bounded[side].state === 'present').toBe(revision.metadata.state === 'present' && revision.metadata.status === 'verified');
      if (comparison.bounded[side].state === 'present') expect(comparison.bounded[side].index?.available).toBe(true);
      const capturedFiles = capture[prefix === 'old' ? 'oldRevision' : 'newRevision'].files
        .map(file => ({ path: file.path, size: file.size, sha256: sha256(Buffer.from(file.contentBase64, 'base64')) }));
      const byPath = (left: OracleFile, right: OracleFile) => left.path.localeCompare(right.path);
      expect(capturedFiles.sort(byPath)).toEqual([...files].sort(byPath));
      for (const file of files) {
        const original = revision.original(`${revision.metadata.previewPath}/${file.path}`);
        expect(original?.byteLength).toBe(file.size);
        expect(original && sha256(original)).toBe(file.sha256);
      }
    }
    expect(comparison.subjects.every(subject => capture.fileDiffs.some(record => record.file.path === subject.record.file.path))).toBe(true);
    expect(comparison.subjects.every(subject => !/\/(?:manifest\.json|\.gitattributes)$/i.test(subject.record.file.path))).toBe(true);
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();
    expect(openExplodedPreview).not.toHaveBeenCalled();
    expect(compareExplodedPreviews).not.toHaveBeenCalled();
    for (const subject of comparison.subjects) for (const side of ['previous', 'current'] as const) {
      const record = side === 'previous' ? subject.record.oldRevision : subject.record.newRevision;
      const original = capturedOriginal(comparison, subject, side);
      if (record.state === 'absent') expect(original).toBeUndefined();
    }

    // Render the production router with the exact frozen Go response. Only the transport is modeled.
    vi.clearAllMocks(); bridge.capture.mockResolvedValueOnce(capture);
    const { kind, path, oldRef = '', newRef = '' } = oracle.request;
    const base = { repoPath: oracle.repoPath, filePath: path, fileStatus: 'modified', binary: true };
    const request = kind === 'working' ? buildWorkingTreeDiffRequest({ ...base, absoluteFilePath: `${oracle.repoPath}/${path}` })
      : kind === 'commit' ? buildCommitDiffRequest({ ...base, commitHash: newRef, ...(oldRef ? { parentHash: oldRef } : {}) })
        : buildMergeReviewDiffRequest({ ...base, targetRef: oldRef, sourceRef: newRef });
    const view = render(<DiffRenderer {...request} />);
    if (comparison.subjects.length) await screen.findByRole('region', { name: 'PLC file comparison' });
    else await screen.findByText(/No changed preview files were captured/);
    expect(prepareBoundedPreviewComparison).toHaveBeenCalledOnce();
    expect(openExplodedPreview).not.toHaveBeenCalled(); expect(compareExplodedPreviews).not.toHaveBeenCalled();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();

    const expected = oracle.expectation;
    switch (expected.kind) {
      case 'structured-text': {
        await assertStructuredText(comparison, expected.structuredText, oracle);
        fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
        const table = screen.getByRole('table', { name: 'Structured Text comparison' });
        for (const number of expected.commentSourceLines) {
          expect(table.querySelector(`td[data-side="current"] code[data-line-number="${number}"] .st-comment`) !== null).toBe(true);
        }
        break;
      }
      case 'aoi-definition-context': {
        const subject = subjectAt(comparison, expected.subjectPath);
        expect(subject.summary?.state).toBe('changed');
        const detail = await comparison.bounded.resolve(subject.id);
        const parameter = detail.entries.find(entry => (entry.current ?? entry.previous)?.item.name === expected.parameter.name
          && (entry.current ?? entry.previous)?.item.kind === 'parameter')!;
        expect(parameter.changes.map(({ property, oldValue, newValue }) => ({ property, oldValue, newValue })))
          .toEqual([{ property: 'usage', oldValue: expected.parameter.previous, newValue: expected.parameter.current }]);
        expect(detail.entries.flatMap(entry => entry.routineDiff ? [entry.routineDiff] : [])).toHaveLength(0);
        for (const side of ['previous', 'current'] as const) {
          const selected = parameter[side]!;
          expect(comparison.bounded[side].items).toContain(selected.item);
          expect(selected.item.selection.type).toBe('declaration');
          if (selected.item.selection.type !== 'declaration' || selected.declaration?.model?.kind !== 'aoiParameter') throw new Error('Missing selected AOI parameter');
          expect(selected.item.selection.entry.scope).toBe('aoi');
          expect(selected.declaration.declaration).toBe(selected.item.selection.entry);
          expect(selected.declaration.ownerName).toBe(expected.owner);
          expect(selected.declaration.model.value.usage).toBe(side === 'previous' ? expected.parameter.previous : expected.parameter.current);
          const root = selected.declaration.sourceElements?.find(element => element.sourcePath === selected.declaration!.sourceElementPath);
          expect(root?.attributes.Name).toBe(expected.parameter.name);
          expect(selected.declaration.sourceIndexComplete).toBe(false);
          const routine = comparison.bounded[side].items.find(item => item.selection.type === 'routine'
            && item.selection.owner.name === expected.contextRoutine.owner && item.name === expected.contextRoutine.name)!;
          expect(routine.selection.type === 'routine' && routine.selection.entry.type).toBe('FBD');
          expect(sha256(comparison[side].original(expected.contextRoutine.path)!))
            .toBe(side === 'previous' ? expected.contextRoutine.previousSha256 : expected.contextRoutine.currentSha256);
        }
        expect(expected.contextRoutine.previousSha256).toBe(expected.contextRoutine.currentSha256);
        expect(screen.queryByRole('region', { name: 'Direct FBD changes' })).not.toBeInTheDocument();
        break;
      }
      case 'direct-fbd-and-structured-text': {
        await assertStructuredText(comparison, expected.structuredText, oracle);
        const fbd = expected.directFBD, subject = subjectAt(comparison, fbd.subjectPath);
        expect(subject.summary?.state).toBe('changed');
        const detail = await comparison.bounded.resolve(subject.id);
        const entry = detail.entries.find(entry => entry.routineDiff?.name === fbd.routine)!;
        const change = entry.routineDiff!;
        const direct = change.fbdDiff!;
        expect(direct.oldBody === change.oldRoutine?.fbd).toBe(true);
        expect(direct.newBody === change.newRoutine?.fbd).toBe(true);
        const rows = [...direct.propertyChanges, ...direct.sheets.flatMap(sheet => [
          ...sheet.propertyChanges, ...[...sheet.elements, ...sheet.connections, ...sheet.attachments].flatMap(item => item.propertyChanges),
        ])];
        expect(rows.map(({ property, oldValue, newValue, category }) => ({ property, oldValue, newValue, category })))
          .toEqual([{ property: fbd.publicProperty, oldValue: fbd.previous, newValue: fbd.current, category: fbd.category }]);
        const sheet = direct.sheets.find(sheet => String(sheet.oldValue?.number.value) === fbd.sheetNumber)!;
        const element = sheet.elements.find(element => element.oldValue?.kind !== 'placeholder' && element.oldValue?.id === fbd.elementId)!;
        expect(element.oldValue?.kind !== 'placeholder' && element.oldValue?.position.y).toBe(fbd.unchangedY);
        expect(element.newValue?.kind !== 'placeholder' && element.newValue?.position.y).toBe(fbd.unchangedY);
        expect(detail.entries.every(entry => !entry.previous?.declaration && !entry.current?.declaration)).toBe(true);
        for (const side of ['previous', 'current'] as const) {
          const selected = entry[side]!;
          expect(comparison.bounded[side].items).toContain(selected.item);
          expect(selected.item.selection.type === 'routine' && selected.item.selection.owner.name).toBe(fbd.owner);
          expect((side === 'previous' ? change.oldRoutine : change.newRoutine)).toBe(selected.routine?.routine);
          const parameterItem = comparison.bounded[side].items.find(item => item.kind === 'parameter'
            && item.name === expected.definitionContext.parameter && item.selection.type === 'declaration'
            && item.selection.entry.scope === 'aoi'
            && comparison.bounded[side].index!.aois.some(owner => owner.name === expected.definitionContext.owner && owner.sourcePath === item.ownerPath))!;
          const parameterDetail = await comparison.bounded.resolve(parameterItem.id);
          const parameter = parameterDetail.entries.find(candidate => candidate[side]?.item === parameterItem)?.[side];
          expect(parameter?.declaration?.model?.kind).toBe('aoiParameter');
          if (parameter?.declaration?.model?.kind !== 'aoiParameter') throw new Error('Missing captured AOI parameter context');
          expect(parameter.declaration.model.value.usage)
            .toBe(side === 'previous' ? expected.definitionContext.previousUsage : expected.definitionContext.currentUsage);
          expect(sha256(comparison[side].original(expected.definitionContext.path)!))
            .toBe(side === 'previous' ? expected.definitionContext.previousSha256 : expected.definitionContext.currentSha256);
        }
        expect(expected.definitionContext.previousSha256).toBe(expected.definitionContext.currentSha256);
        selectFile(fbd.subjectPath);
        const grid = await screen.findByRole('region', { name: 'Direct FBD changes' });
        expect(grid).toHaveTextContent(fbd.publicProperty); expect(grid).toHaveTextContent(fbd.previous); expect(grid).toHaveTextContent(fbd.current);
        expect(grid).not.toHaveTextContent(expected.definitionContext.parameter);
        expect(screen.queryByRole('region', { name: 'FBD revision comparison' })).not.toBeInTheDocument();
        for (const label of ['Previous', 'Current']) {
          const routine = screen.getByRole('region', { name: `${label} version routine` });
          expect(routine.querySelector(`[data-element-id="${fbd.elementId}"] [data-port-id="${expected.definitionContext.parameter}"][data-port-direction="input"]`) !== null).toBe(true);
        }
        break;
      }
      case 'historical-preview-unavailable': {
        expect(comparison.bounded.previous.state).toBe('unavailable'); expect(comparison.bounded.current.state).toBe('present');
        expect(screen.getByText(/Previous version:.*No generated preview/)).toBeVisible();
        const subject = subjectAt(comparison, expected.currentOriginal.path);
        selectFile(expected.currentOriginal.path);
        expect(screen.queryByRole('table', { name: 'Structured Text comparison' })).not.toBeInTheDocument();
        expect(capturedOriginal(comparison, subject, 'previous')).toBeUndefined();
        expect(sha256(capturedOriginal(comparison, subject, 'current')!)).toBe(expected.currentOriginal.sha256);
        fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
        const source = await within(screen.getByRole('region', { name: 'Current version original source' }))
          .findByText((_, element) => element?.tagName === 'PRE');
        expect(sha256(source.textContent ?? '')).toBe(expected.currentOriginal.sha256);
        expect(screen.getByRole('region', { name: 'Previous version original source' }).querySelector('pre')).toBeNull();
        break;
      }
      case 'identical-snapshots':
        expect(oracle.request.oldRef).toBe(expected.sameExplicitCommit); expect(oracle.request.newRef).toBe(expected.sameExplicitCommit);
        expect(oracle.oldFiles).toEqual(oracle.newFiles); expect(comparison.subjects).toHaveLength(0);
        expect(comparison.bounded.previous.state).toBe('present'); expect(comparison.bounded.current.state).toBe('present');
        expect(screen.getByText(/No changed preview files were captured/)).toBeVisible();
        break;
      case 'stale-working-source':
        expect(comparison.current.metadata.sourceSha256).toBe(expected.actualWorkingSourceSha256);
        expect(expected.actualWorkingSourceSha256).not.toBe(expected.manifestDeclaredSourceSha256);
        expect(comparison.bounded.previous.state).toBe('present'); expect(comparison.bounded.current.state).toBe('unavailable');
        expect(comparison.subjects).toHaveLength(0);
        expect(screen.getByText(/Current version:.*different version/)).toBeVisible();
        break;
    }
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
    expect(openExplodedPreview).not.toHaveBeenCalled(); expect(compareExplodedPreviews).not.toHaveBeenCalled();
    view.unmount(); comparison.dispose(); ownedComparisons.delete(comparison);
  }, 30_000);
});
