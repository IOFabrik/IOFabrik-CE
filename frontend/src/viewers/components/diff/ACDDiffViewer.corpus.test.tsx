import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareExplodedPreviews, openExplodedPreview } from 'ladder-visualizer';
import type { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildCommitDiffRequest, buildMergeReviewDiffRequest, buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { capturedOriginal, openCapturedACDComparison } from './acd-comparison';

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
interface CorpusCase {
  name: string; repoPath: string;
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
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe.skipIf(!corpusPath)('actual captured ACD pairs through the installed public package', () => {
  it.each(cases)('$name retains the complete independent byte oracle and exposes only captured Git subjects', async oracle => {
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

    const st = comparison.subjects.find(subject => /\.st$/i.test(subject.record.file.path) && subject.scoped?.state === 'changed');
    if (st) {
      fireEvent.click(screen.getByRole('button', { name: `Select file ${st.record.file.path}` }));
      const table = await screen.findByRole('table', { name: 'Structured Text comparison' });
      for (const side of ['previous', 'current'] as const) {
        const bytes = capturedOriginal(comparison, st, side)!;
        const lines = new TextDecoder().decode(bytes).split(/\r?\n/);
        const codes = Array.from(table.querySelectorAll(`td[data-side="${side}"] code[data-line-number]`));
        expect(codes.length).toBe(lines.length);
        expect(sha256(codes.map(code => code.textContent ?? '').join('\n'))).toBe(sha256(lines.join('\n')));
        // The exploded producer numbers generated native Lines from zero; physical source lookup stays one-based.
        expect(codes.map(code => Number(code.getAttribute('data-line-number')))).toEqual(lines.map((_, index) => index));
      }
      // The working oracle has a distinct staged middle; displayed current bytes must remain the working capture.
      const relative = st.record.file.path.slice(capture.newRevision.previewPath.length + 1);
      const staged = oracle.stagedFiles?.find(file => file.path === relative);
      if (staged) expect(sha256(capturedOriginal(comparison, st, 'current')!)).not.toBe(staged.sha256);
      fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
      const current = await within(screen.getByRole('region', { name: 'Current version original source' })).findByText((_, element) => element?.tagName === 'PRE');
      expect(sha256(current.textContent ?? '')).toBe(sha256(capturedOriginal(comparison, st, 'current')!));
    }
    if (oracle.name.includes('fbd')) {
      // This committed pair changes an AOI parameter direction. Its FBD users are context, not direct routine changes.
      const scoped = comparison.subjects[0].scoped?.typed;
      expect(scoped?.aois.some(aoi => (aoi.parameterDiffs?.length ?? 0) > 0)).toBe(true);
      expect(scoped?.aois.flatMap(aoi => aoi.routineDiffs ?? [])).toHaveLength(0);
      expect(scoped?.programs.flatMap(program => program.routineDiffs)).toHaveLength(0);
      const controller = comparison.current.preview?.parseResult.data?.resources.find(resource => resource.kind === 'controller')?.data;
      expect(controller && [...controller.programs, ...controller.aois].flatMap(owner => owner.routines).some(routine => routine.type === 'FBD')).toBe(true);
      expect(screen.queryByRole('region', { name: 'Direct FBD changes' })).not.toBeInTheDocument();
    }
    if (oracle.oldStatus === 'missing') expect(screen.getByText(/Previous version:.*No generated preview/)).toBeVisible();
    if (oracle.newStatus === 'stale') expect(screen.getByText(/Current version:.*different version/)).toBeVisible();
    expect(bridge.capture).toHaveBeenCalledOnce(); expect(bridge.other).not.toHaveBeenCalled();
    expect(openExplodedPreview).toHaveBeenCalledTimes(opens);
    view.unmount();
  }, 30_000);
});
