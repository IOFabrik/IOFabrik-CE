import { CancellablePromise } from '@wailsio/runtime';
import { describe, expect, it, vi } from 'vitest';

import { CaptureACDComparison, CaptureFileComparison, ReadChangeRequestMedia } from '../../../../bindings/iofabrik/services/gitservice';
import { ACDComparisonCapture, ACDComparisonFileDiff, ComparisonRevision, FileComparisonCapture, RawDiffResult } from '../../../../bindings/iofabrik/services/models';
import '../../../viewers/registry/diff-builtins';
import { resolveDiffViewer } from '../../../viewers/registry/diff-registry';
import { binaryReviewFiles } from './review-binary-fixtures';
import { captureReviewComparisons, reviewDiffRequests } from './review-diff-request';
import { galleryEdgeFiles } from './review-gallery-edge-fixtures';
import type { ReviewFile, ReviewSubject } from './review-state';

vi.mock('../../../../bindings/iofabrik/services/gitservice', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../bindings/iofabrik/services/gitservice')>(),
  CaptureFileComparison: vi.fn(),
  CaptureACDComparison: vi.fn(),
  ReadChangeRequestMedia: vi.fn(),
}));

const subject: ReviewSubject = {
  id: 'mixer-review',
  kind: 'merge',
  title: 'Review mixer changes',
  description: 'Check the mixer before merging.',
  currentBranch: 'main',
  incomingBranch: 'mixer-controls',
  actionLabel: 'Merge',
  readOnly: false,
};

const textFile: ReviewFile = {
  id: 'mixer-settings',
  path: 'settings/mixer.ini',
  format: 'text',
  status: 'modified',
  conflicted: true,
  base: { state: 'present', fingerprint: 'settings-base', content: 'speed=100\nmode=auto\nhandshake=off\n' },
  current: { state: 'present', fingerprint: 'settings-current', content: 'speed=120\nmode=auto\nhandshake=on\n' },
  incoming: { state: 'present', fingerprint: 'settings-incoming', content: 'speed=180\nmode=auto\nhandshake=on\n' },
};

const l5xFile: ReviewFile = {
  ...textFile,
  id: 'mixer-controller',
  path: 'logic/Mixer.L5X',
  format: 'l5x',
  base: { state: 'present', fingerprint: 'logic-base', content: '<Controller Name="Mixer" />\n' },
  current: { state: 'present', fingerprint: 'logic-current', content: '<Controller Name="PrimaryMixer" />\n' },
  incoming: { state: 'present', fingerprint: 'logic-incoming', content: '<Controller Name="ReserveMixer" />\n' },
};

describe('review diff requests', () => {
  it('shows branch-specific and shared edits in both captured text comparisons', () => {
    const [current, incoming] = reviewDiffRequests(textFile, subject);
    expect([current.heading, incoming.heading]).toEqual(['Changes from main', 'Changes from mixer-controls']);
    for (const [comparison, speed] of [[current, '120'], [incoming, '180']] as const) {
      expect(resolveDiffViewer(comparison.request)?.id).toBe('text');
      expect(comparison.request.repoPath).toBeUndefined();
      const patch = comparison.request.fileDiff;
      expect(patch).toBeInstanceOf(RawDiffResult);
      expect((patch as RawDiffResult).rawDiff).toContain(`-speed=100\n+speed=${speed}\n`);
      expect((patch as RawDiffResult).rawDiff).toContain('-handshake=off\n+handshake=on\n');
    }
  });

  it('uses the captured path on each branch of a rename conflict', () => {
    const [renamed] = galleryEdgeFiles;
    const [current, incoming] = reviewDiffRequests(renamed, subject);

    expect(current.request).toMatchObject({
      filePath: 'notes/handshake-timing.txt', oldPath: 'notes/hmi-handshake.txt', fileStatus: 'renamed',
    });
    expect(incoming.request).toMatchObject({
      filePath: 'notes/hmi-handshake.txt', oldPath: undefined, fileStatus: 'modified',
    });
    expect((current.request.fileDiff as RawDiffResult).rawDiff).toContain('-ack_timeout_ms = 1000\n+ack_timeout_ms = 1500');
    expect((incoming.request.fileDiff as RawDiffResult).rawDiff).toContain('-ack_timeout_ms = 1000\n+ack_timeout_ms = 2000');
  });

  it('preserves both binary captures when no content comparison is available', () => {
    const [, binary] = galleryEdgeFiles;
    const [current, incoming] = reviewDiffRequests(binary, subject);

    expect(current.request).toMatchObject({
      fileStatus: 'modified', newSide: { kind: 'captured-binary', identity: 'panel-settings-2' },
    });
    expect(incoming.request).toMatchObject({
      fileStatus: 'renamed', newSide: { kind: 'captured-binary', identity: 'panel-settings-3' },
    });
    expect([current, incoming].map(side => side.rawAvailable)).toEqual([false, false]);
    expect([current, incoming].map(side => side.error)).toEqual([
      'A content comparison is unavailable.', 'A content comparison is unavailable.',
    ]);
  });

  it.each(binaryReviewFiles)('routes $path using its captured bytes', (file) => {
    const [comparison] = reviewDiffRequests(file, subject);
    const { request } = comparison;
    const viewerId = file.path.endsWith('.pdf') ? 'pdf' : 'image';
    expect(resolveDiffViewer(request)?.id).toBe(viewerId);
    expect(request.oldSide).toMatchObject({ kind: 'captured-binary', path: file.path, identity: `${file.id}-base` });
    expect(request.newSide).toMatchObject({ kind: 'captured-binary', path: file.path, identity: `${file.id}-incoming` });
    if (request.oldSide?.kind !== 'captured-binary' || request.newSide?.kind !== 'captured-binary') {
      throw new Error('Both fixture versions must supply binary bytes.');
    }
    const signature = viewerId === 'pdf' ? '%PDF-' : '\x89PNG\r\n\x1a\n';
    expect(atob(request.oldSide.payload.base64Data).startsWith(signature)).toBe(true);
    expect(atob(request.newSide.payload.base64Data).startsWith(signature)).toBe(true);
    expect(request.oldSide.payload.base64Data === request.newSide.payload.base64Data).toBe(false);
  });

  it('uses the same immutable Base for both native L5X comparisons and gives them distinct identities', () => {
    const [current, incoming] = reviewDiffRequests(l5xFile, subject);
    expect(resolveDiffViewer(current.request)?.id).toBe('l5x');
    expect(resolveDiffViewer(incoming.request)?.id).toBe('l5x');
    const currentCapture = current.request.capture;
    const incomingCapture = incoming.request.capture;
    if (currentCapture?.kind !== 'l5x' || incomingCapture?.kind !== 'l5x') {
      throw new Error('Both review sides must use captured L5X comparisons.');
    }
    expect(currentCapture.value.oldRevision).toEqual(incomingCapture.value.oldRevision);
    expect(currentCapture.value.oldRevision).toMatchObject({ revision: 'logic-base', content: '<Controller Name="Mixer" />\n' });
    expect(currentCapture.value.newRevision.revision).toBe('logic-current');
    expect(incomingCapture.value.newRevision.revision).toBe('logic-incoming');
    expect(currentCapture.value.identity).not.toBe(incomingCapture.value.identity);
  });

  it('keeps confirmed absence separate from unavailable captured versions', () => {
    const [current, incoming] = reviewDiffRequests({
      ...l5xFile,
      current: { state: 'absent', fingerprint: 'confirmed-deletion' },
      incoming: { state: 'unavailable', error: 'Could not read the captured version.' },
    }, subject);

    expect(current.rawAvailable).toBe(true);
    expect(current.request).toMatchObject({
      fileStatus: 'deleted',
      capture: { kind: 'l5x', value: { newRevision: { state: 'absent', revision: 'confirmed-deletion' }, fileDiff: { hasError: false } } },
    });
    expect(incoming.rawAvailable).toBe(false);
    expect(incoming.request.capture).toMatchObject({
      kind: 'l5x',
      value: { newRevision: { state: 'unavailable' }, fileDiff: { hasError: true, error: 'Could not read the captured version.' } },
    });
  });

  it('lets the native image viewer render a deletion while blocking the unavailable side', () => {
    const [image] = binaryReviewFiles;
    const [deleted, unavailable] = reviewDiffRequests({
      ...image,
      conflicted: true,
      current: { state: 'absent', fingerprint: 'confirmed-deletion' },
      incoming: { state: 'unavailable', error: 'Could not read the captured image.' },
    }, subject);

    expect(resolveDiffViewer(deleted.request)?.id).toBe('image');
    expect(deleted.request.newSide).toEqual({ kind: 'missing', path: image.path });
    expect(deleted.error).toBeUndefined();
    expect(unavailable.request.newSide).toBeUndefined();
    expect(unavailable.error).toBe('Could not read the captured image.');
  });
});

it.each([
  ['Controller.ACD', false],
  ['Controller.preview/manifest.json', false],
  ['Controller.preview/RSLogix5000Content/.gitattributes', false],
  ['Controller.preview/RSLogix5000Content/Controller.xml', true],
] as const)('requires Raw for %s only if the viewer offers that comparison', async (path, readable) => {
  const capture = new ACDComparisonCapture();
  capture.oldRevision.previewPath = capture.newRevision.previewPath = 'Controller.preview';
  const revision = new ComparisonRevision({ path, state: 'present' });
  capture.fileDiffs = [new ACDComparisonFileDiff({
    oldRevision: revision, newRevision: revision,
    fileDiff: new RawDiffResult({ binary: path.endsWith('.ACD') }),
  })];
  vi.mocked(CaptureACDComparison).mockImplementation(() => CancellablePromise.resolve(capture));
  const version = (ref: string) => ({ state: 'present' as const, fingerprint: ref, ref, path: 'Controller.ACD' });
  const pairs = await captureReviewComparisons('/project', {
    ...textFile, format: 'acd', path: 'Controller.ACD', base: version('base'), current: version('target'), incoming: version('source'),
  }, subject, new AbortController().signal);
  expect(pairs.map(pair => pair.rawAvailable)).toEqual([readable, readable]);
});

it.each([
  ['merge', false, 'source'],
  ['sync', false, 'source'],
  ['merge', true, undefined],
  ['merge-recovery', false, undefined],
  ['change-request', false, undefined],
] as const)('identifies an open merge only for its merged result: %s, conflicted=%s', async (kind, conflicted, mergedFrom) => {
  const capture = vi.mocked(CaptureACDComparison);
  capture.mockClear();
  capture.mockImplementation(() => CancellablePromise.resolve(new ACDComparisonCapture()));
  const path = 'Mixer.preview/RSLogix5000Content/Controller.xml';
  const version = (ref: string) => ({ state: 'present' as const, fingerprint: ref, ref, path });
  await captureReviewComparisons('/project', {
    ...textFile, format: 'acd', path, conflicted, base: version('base'), current: version('target'), incoming: version('source'),
    merged: conflicted ? undefined : version('result'),
  }, { ...subject, kind }, new AbortController().signal);
  expect(capture.mock.calls.map(([, request]) => request.mergedFrom)).toEqual(conflicted ? [undefined, undefined] : [mergedFrom]);
});

it('keeps both captured L5X conflict panels in the PLC viewer after a file extension change', async () => {
  const version = (ref: string, path: string) => ({ state: 'present' as const, fingerprint: ref, ref, path });
  vi.mocked(CaptureFileComparison).mockImplementation(() => CancellablePromise.resolve(new FileComparisonCapture({
    oldRevision: new ComparisonRevision({ state: 'present' }), newRevision: new ComparisonRevision({ state: 'present' }),
  })));
  const pairs = await captureReviewComparisons('/project', {
    ...l5xFile, base: version('base', 'logic.L5X'), current: version('target', 'logic.L5X'), incoming: version('source', 'logic.txt'),
  }, subject, new AbortController().signal);
  expect(pairs.map(pair => resolveDiffViewer(pair.request)?.id)).toEqual(['l5x', 'l5x']);
});

it('requests the pinned L5X bytes again after an unavailable revision is restored', async () => {
  const version = (ref: string) => ({ state: 'present' as const, fingerprint: ref, ref, path: 'logic.L5X' });
  const capture = vi.mocked(CaptureFileComparison);
  capture.mockClear();
  capture.mockImplementationOnce(() => CancellablePromise.resolve(new FileComparisonCapture({
    newRevision: new ComparisonRevision({ state: 'unavailable', error: 'The saved file is missing.' }),
    fileDiff: new RawDiffResult({ hasError: true }),
  }))).mockImplementation(() => CancellablePromise.resolve(new FileComparisonCapture({
    newRevision: new ComparisonRevision({ state: 'present', content: '<Controller />' }),
  })));
  const load = () => captureReviewComparisons('/project', {
    ...l5xFile, conflicted: false, current: version('target'), merged: version('result'),
  }, subject, new AbortController().signal);
  const [unavailable] = await load();
  expect(unavailable.error).toBe('The saved file is missing.');
  expect(unavailable.request.capture).toBeUndefined();
  const [restored] = await load();
  expect(restored.request.capture?.kind).toBe('l5x');
  expect(restored.resultContent).toBe('<Controller />');
  expect(capture.mock.calls[1]).toEqual(capture.mock.calls[0]);
});

it.each(binaryReviewFiles)('routes live $path conflicts and deletions using only captured bytes', async (file) => {
  const viewer = file.path.endsWith('.pdf') ? 'pdf' : 'image';
  const present = (ref: string) => ({ state: 'present' as const, fingerprint: ref, ref, path: file.path });
  const media = vi.mocked(ReadChangeRequestMedia);
  media.mockClear();
  media.mockImplementation((_repo, ref) => {
    const version = ref === 'base' ? file.base : file.incoming;
    if (version.state !== 'present' || !version.binary) throw new Error('Expected binary fixture data.');
    const { base64Data, mimeType, size } = version.binary;
    return CancellablePromise.resolve({ success: true, data: base64Data, mimeType, size });
  });
  const [deleted, changed] = await captureReviewComparisons('/project', {
    ...file, conflicted: true, base: present('base'), incoming: present('source'),
    current: { state: 'absent', fingerprint: 'absent', ref: 'target', path: file.path },
  }, subject, new AbortController().signal);
  expect(resolveDiffViewer(changed.request)?.id).toBe(viewer);
  expect(resolveDiffViewer(deleted.request)?.id).toBe(viewer);
  expect(changed.request.oldSide).toMatchObject({ kind: 'captured-binary', identity: 'base' });
  expect(changed.request.newSide).toMatchObject({ kind: 'captured-binary', identity: 'source' });
  expect(deleted.request.newSide).toEqual({ kind: 'missing', path: file.path });
  expect(changed.request.repoPath).toBeUndefined();
  expect(media).not.toHaveBeenCalledWith('/project', 'target', file.path);
  expect(media).toHaveBeenCalledWith('/project', 'source', file.path);
});

it('preserves mode-only Diff from a captured Change Request with bare commit IDs', async () => {
  const rawDiff = 'diff --git a/build.sh b/build.sh\nold mode 100644\nnew mode 100755\n';
  vi.mocked(CaptureFileComparison).mockImplementation(() => CancellablePromise.resolve(new FileComparisonCapture({
    fileDiff: new RawDiffResult({ rawDiff }),
  })));
  const [pair] = await captureReviewComparisons('/project', {
    ...textFile, path: 'build.sh', status: 'modified', conflicted: false,
    current: { state: 'present', fingerprint: 'base', ref: 'base' },
    incoming: { state: 'present', fingerprint: 'head', ref: 'head' },
  }, { ...subject, kind: 'change-request' }, new AbortController().signal);
  expect(pair.request.fileDiff).toMatchObject({ rawDiff });
});

it('uses one pinned Base for conflict panels and the prepared result for the clean diff', async () => {
  const capture = vi.mocked(CaptureFileComparison);
  capture.mockClear();
  capture.mockImplementation(() => CancellablePromise.resolve(new FileComparisonCapture({
    fileDiff: new RawDiffResult({ rawDiff: 'exact Git patch' }),
    newRevision: new ComparisonRevision({ state: 'present', content: 'saved result' }),
  })));
  const base = { ...textFile.base, ref: 'base-commit', path: 'old.ini' };
  const current = { ...textFile.current, ref: 'target-commit', path: 'target.ini' };
  const incoming = { ...textFile.incoming, ref: 'source-commit', path: 'old.ini' };
  const merged = { ...textFile.current, ref: 'result-tree', path: 'merged.ini' };
  const signal = new AbortController().signal;

  const conflict = await captureReviewComparisons('/project', { ...textFile, base, current, incoming }, subject, signal);
  expect(conflict.map(side => side.heading)).toEqual(['Changes from main', 'Changes from mixer-controls']);
  const [clean] = await captureReviewComparisons('/project', { ...textFile, base, current, incoming, merged, conflicted: false }, subject, signal);
  expect(clean).toMatchObject({ resultContent: 'saved result', request: { fileDiff: { rawDiff: 'exact Git patch' } } });

  const deleted = { state: 'absent' as const, fingerprint: 'absent', ref: current.ref, path: 'target.ini' };
  await captureReviewComparisons('/project', { ...textFile, base, current: deleted, incoming }, subject, signal);

  expect(capture.mock.calls).toEqual([
    ['/project', { kind: 'local-merge', oldRef: 'base-commit', newRef: 'target-commit', oldPath: 'old.ini', path: 'target.ini', status: 'renamed' }],
    ['/project', { kind: 'local-merge', oldRef: 'base-commit', newRef: 'source-commit', oldPath: 'old.ini', path: 'old.ini', status: 'modified' }],
    ['/project', { kind: 'local-merge', oldRef: 'target-commit', newRef: 'result-tree', oldPath: 'target.ini', path: 'merged.ini', status: 'renamed' }],
    ['/project', { kind: 'local-merge', oldRef: 'base-commit', newRef: 'target-commit', oldPath: 'old.ini', path: 'old.ini', status: 'deleted' }],
    ['/project', { kind: 'local-merge', oldRef: 'base-commit', newRef: 'source-commit', oldPath: 'old.ini', path: 'old.ini', status: 'modified' }],
  ]);
});
