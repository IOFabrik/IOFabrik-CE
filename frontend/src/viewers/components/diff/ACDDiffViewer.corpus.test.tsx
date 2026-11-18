import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareExplodedPreviews, findSourceElement, openExplodedPreview } from 'ladder-visualizer';
import type { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildCommitDiffRequest, buildMergeReviewDiffRequest, buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { capturedOriginal, openCapturedACDComparison, type CapturedACDComparison } from './acd-comparison';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ CaptureACDComparison: bridge.capture,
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
  return { ...actual, openExplodedPreview: vi.fn(actual.openExplodedPreview), compareExplodedPreviews: vi.fn(actual.compareExplodedPreviews) };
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
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function controller(comparison: CapturedACDComparison, side: 'previous' | 'current') {
  const document = comparison[side].preview?.parseResult.data;
  const value = document?.resources.find(resource => resource.kind === 'controller')?.data;
  expect(value !== undefined).toBe(true);
  return { document: document!, value: value! };
}
function subjectAt(comparison: CapturedACDComparison, path: string) {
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
async function assertStructuredText(comparison: CapturedACDComparison, expected: StructuredTextExpectation, oracle: CorpusCase) {
  const subject = subjectAt(comparison, expected.path);
  expect(subject.scoped?.state).toBe('changed');
  selectFile(expected.path);
  const table = await screen.findByRole('table', { name: 'Structured Text comparison' });
  for (const side of ['previous', 'current'] as const) {
    const bytes = capturedOriginal(comparison, subject, side)!;
    expect(sha256(bytes)).toBe(expected[side].rawSha256);
    const codes = Array.from(table.querySelectorAll(`td[data-side="${side}"] code[data-line-number]`));
    expect(codes.map(code => ({ number: Number(code.getAttribute('data-line-number')), text: code.textContent ?? '',
      sha256: sha256(code.textContent ?? '') }))).toEqual(expected[side].lines.map(({ number, text, sha256 }) => ({ number, text, sha256 })));
    expect(sha256(codes.map(code => code.textContent ?? '').join('\n'))).toBe(expected[side].normalizedLogicalSha256);
    const { value } = controller(comparison, side);
    const owner = (expected.ownerKind === 'program' ? value.programs : value.aois).find(owner => owner.name === expected.owner)!;
    const routine = owner.routines.find(routine => routine.name === expected.routine)!;
    expect(routine.stContent?.map(line => ({ number: line.number, text: line.text })))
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
    const comparison = await openCapturedACDComparison(capture, new AbortController().signal);
    expect(capture.hasError).toBe(false);
    const gitList = (files: ACDComparisonCapture['files']) => files.map(file => ({ ...file, oldPath: file.oldPath ?? '' }));
    expect(gitList(capture.files)).toEqual(gitList(oracle.gitFiles));
    for (const [side, prefix] of [['previous', 'old'], ['current', 'new']] as const) {
      const revision = comparison[side], files = oracle[`${prefix}Files`];
      expect(revision.metadata.status).toBe(oracle[`${prefix}Status`]);
      expect(revision.metadata.sourceSha256).toBe(oracle[`${prefix}SourceSha256`]);
      expect(revision.metadata.sourceSizeBytes).toBe(oracle[`${prefix}SourceSizeBytes`]);
      expect(revision.metadata.manifestSha256).toBe(oracle[`${prefix}ManifestSha256`]);
      expect(Boolean(revision.preview)).toBe(revision.metadata.state === 'present' && revision.metadata.status === 'verified');
      if (revision.preview) expect(Boolean(revision.preview.parseResult.data)).toBe(true);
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
    const opens = Number(capture.oldRevision.state === 'present' && capture.oldRevision.status === 'verified')
      + Number(capture.newRevision.state === 'present' && capture.newRevision.status === 'verified');
    expect(openExplodedPreview).toHaveBeenCalledTimes(opens);
    expect(compareExplodedPreviews).toHaveBeenCalledTimes(opens === 2 && comparison.subjects.length > 0 ? 1 : 0);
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
    expect(openExplodedPreview).toHaveBeenCalledTimes(opens);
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
        const changes = subject.scoped?.typed;
        const aoi = changes?.aois.find(aoi => aoi.name === expected.owner);
        const parameter = aoi?.parameterDiffs?.find(parameter => parameter.name === expected.parameter.name);
        expect(parameter?.oldParameter?.usage).toBe(expected.parameter.previous);
        expect(parameter?.newParameter?.usage).toBe(expected.parameter.current);
        expect(parameter?.propertyChanges?.map(({ property, oldValue, newValue }) => ({ property, oldValue, newValue })))
          .toEqual([{ property: 'usage', oldValue: expected.parameter.previous, newValue: expected.parameter.current }]);
        expect(changes?.aois.flatMap(aoi => aoi.routineDiffs ?? [])).toHaveLength(0);
        expect(changes?.programs.flatMap(program => program.routineDiffs)).toHaveLength(0);
        for (const [side, original] of [['previous', parameter?.oldParameter], ['current', parameter?.newParameter]] as const) {
          const parsed = controller(comparison, side);
          const definition = parsed.value.aois.find(aoi => aoi.name === expected.owner)!;
          expect(original === definition.parameters.find(parameter => parameter.name === expected.parameter.name)).toBe(true);
          expect(findSourceElement(parsed.document, original!)?.attributes.Name).toBe(expected.parameter.name);
          const routine = parsed.value.programs.find(program => program.name === expected.contextRoutine.owner)!.routines
            .find(routine => routine.name === expected.contextRoutine.name)!;
          expect(routine.type).toBe('FBD');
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
        const change = subject.scoped?.typed?.programs.find(program => program.name === fbd.owner)?.routineDiffs
          .find(routine => routine.name === fbd.routine)!;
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
        expect(subject.scoped?.typed?.aois.flatMap(aoi => aoi.parameterDiffs ?? []) ?? []).toHaveLength(0);
        for (const side of ['previous', 'current'] as const) {
          const parsed = controller(comparison, side), program = parsed.value.programs.find(program => program.name === fbd.owner)!;
          expect((side === 'previous' ? change.oldRoutine : change.newRoutine) === program.routines.find(routine => routine.name === fbd.routine)).toBe(true);
          const definition = parsed.value.aois.find(aoi => aoi.name === expected.definitionContext.owner)!;
          expect(definition.parameters.find(parameter => parameter.name === expected.definitionContext.parameter)?.usage)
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
        expect(comparison.previous.preview).toBeUndefined(); expect(comparison.current.preview !== undefined).toBe(true);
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
        expect(comparison.previous.preview !== undefined && comparison.current.preview !== undefined).toBe(true);
        expect(screen.getByText(/No changed preview files were captured/)).toBeVisible();
        break;
      case 'stale-working-source':
        expect(comparison.current.metadata.sourceSha256).toBe(expected.actualWorkingSourceSha256);
        expect(expected.actualWorkingSourceSha256).not.toBe(expected.manifestDeclaredSourceSha256);
        expect(comparison.previous.preview !== undefined).toBe(true); expect(comparison.current.preview).toBeUndefined();
        expect(comparison.subjects).toHaveLength(0);
        expect(screen.getByText(/Current version:.*different version/)).toBeVisible();
        break;
    }
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
    expect(openExplodedPreview).toHaveBeenCalledTimes(opens);
    view.unmount();
  }, 30_000);
});
