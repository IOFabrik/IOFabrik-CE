import { useCallback, useEffect, useRef, useState } from 'react';
import { indexExplodedPreview, type ExplodedPreviewIndex, type VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import {
  GetGitACDPreviewRevision, GetWorkingCopyACDPreviewRevision, ReadGitACDPreview, ReadWorkingCopyACDPreview,
  ReleaseWorkingCopyACDPreview,
} from '../../../../../bindings/iofabrik/services/filesystemservice';
import { ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../../bindings/iofabrik/services/models';
import { onEvent } from '../../../../shared/runtime/events';
import type { DiffRenderRequest, DiffSide } from '../../../registry/diff-registry';
import { isTransientCaptureStatus, normalizeCapturePath } from './model';
import { capturedSource } from './source';

export interface CapturedSide {
  side: DiffSide;
  snapshot: ACDPreviewSnapshot;
  source?: VerifiedExplodedPreviewSource;
  index?: ExplodedPreviewIndex;
  parseFailure?: string;
}

export interface CapturedComparison {
  key: string;
  previous: CapturedSide;
  current: CapturedSide;
  /** Aborts capture reads and comparison work when inputs change or this pair closes. */
  signal?: AbortSignal;
}

function pause(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, delay);
    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });
}

/** Own captures independently of component renders and release even late arrivals. */
export function useACDComparison(request: DiffRenderRequest) {
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{ requestKey: string; comparison: CapturedComparison }>();
  const [stopped, setStopped] = useState<{ requestKey: string; reason: string }>();
  const active = useRef<{ controller: AbortController; stop: (reason: string) => void }>();
  const observedRevisions = useRef<{ key: string; previous?: string; current?: string }>({ key: '' });
  const pairIdentity = JSON.stringify([request.repoPath, request.oldSide, request.newSide, request.textDiffSource]);
  const requestKey = JSON.stringify([pairIdentity, refresh]);
  const invalidate = useCallback(() => {
    active.current?.controller.abort();
    setRefresh(value => value + 1);
  }, []);
  const markOutdated = useCallback((reason: string) => active.current?.stop(reason), []);

  useEffect(() => {
    const project = request.repoPath;
    const previous = request.oldSide, current = request.newSide;
    if (!project || !previous || !current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const owned = new Map<string, string>();
    const baseline = new Map<'previous' | 'current', string>();
    if (observedRevisions.current.key !== pairIdentity) observedRevisions.current = { key: pairIdentity };
    const observedPair = observedRevisions.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = () => {};
    const release = (acd: string, id: string) => {
      owned.delete(id);
      if (id) void ReleaseWorkingCopyACDPreview(project, acd, id).catch(() => {});
    };
    const releaseAll = () => { for (const [id, acd] of owned) release(acd, id); };
    const stop = (reason: string) => {
      if (signal.aborted) return;
      // Retain metadata for navigation, but invalidate every paired result and read.
      setStopped({ requestKey, reason });
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe();
      releaseAll();
    };
    active.current = { controller, stop };
    const changedMessage = (side: DiffSide) => side.kind === 'ref'
      ? 'The saved version changed. Comparison stopped. Refresh to compare the latest versions.'
      : 'The ACD or its preview changed. Comparison stopped. Refresh to compare the latest versions.';
    const readSide = async (side: DiffSide): Promise<CapturedSide> => {
      if (side.kind === 'missing') return { side, snapshot: new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewSourceMissing, sourcePath: side.path }) };
      let snapshot: ACDPreviewSnapshot;
      try {
        // Cancellation cannot hide a newly allocated handle from its owner.
        snapshot = await (side.kind === 'ref' ? ReadGitACDPreview(project, side.path, side.ref) : ReadWorkingCopyACDPreview(project, side.path));
      } catch {
        snapshot = new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewUnreadable, sourcePath: side.path });
      }
      if (snapshot.snapshotId) {
        if (signal.aborted) release(side.path, snapshot.snapshotId);
        else owned.set(snapshot.snapshotId, side.path);
      }
      return { side, snapshot };
    };
    const indexSide = async (captured: CapturedSide) => {
      if (signal.aborted || !captured.snapshot.snapshotId) return captured;
      captured.source = capturedSource(project, captured.side.path, captured.snapshot, signal);
      if (captured.snapshot.status !== 'verified') return captured;
      try {
        captured.index = await indexExplodedPreview(captured.source, { signal });
        if (!captured.index.available) captured.parseFailure = 'This preview uses an unsupported layout.';
      } catch {
        captured.parseFailure = 'The preview metadata could not be read.';
      }
      return captured;
    };
    const load = async () => {
      for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
        const [oldCapture, newCapture] = await Promise.all([readSide(previous), readSide(current)]);
        if (signal.aborted) return;
        if ([oldCapture, newCapture].some(capture => capture.snapshot.status === 'changed')) {
          stop('The ACD or its preview changed while being read. Comparison stopped. Refresh to compare the latest versions.');
          return;
        }
        if (attempt < 2 && [oldCapture, newCapture].some(capture => isTransientCaptureStatus(capture.snapshot.status))) {
          releaseAll();
          await pause(100 * (attempt + 1), signal);
          continue;
        }
        for (const [name, capture] of [['previous', oldCapture], ['current', newCapture]] as const) {
          if (capture.side.kind === 'missing') continue;
          const unavailableIdentity = capture.side.kind === 'ref'
            ? capture.snapshot.status === 'unsafe' ? 'unsafe' : 'unavailable' : capture.snapshot.status;
          const capturedRevision = capture.snapshot.revision || observedPair[name] || unavailableIdentity;
          const observed = baseline.get(name);
          if (observed !== undefined && capturedRevision !== observed) {
            stop(changedMessage(capture.side));
            return;
          }
          baseline.set(name, capturedRevision);
        }
        const [before, after] = await Promise.all([indexSide(oldCapture), indexSide(newCapture)]);
        if (!signal.aborted) setLoaded({ requestKey, comparison: {
          key: JSON.stringify([before.snapshot.snapshotId, before.snapshot.revision, after.snapshot.snapshotId, after.snapshot.revision]),
          previous: before, current: after, signal,
        } });
        return;
      }
    };
    const poll = async () => {
      try {
        await Promise.all(([['previous', previous], ['current', current]] as const).map(async ([name, side]) => {
          if (side.kind === 'missing') return;
          const before = baseline.get(name);
          const observed = await (side.kind === 'ref' ? GetGitACDPreviewRevision(project, side.ref)
            : GetWorkingCopyACDPreviewRevision(project, side.path)).cancelOn(signal);
          if (!signal.aborted && baseline.get(name) === before) {
            observedPair[name] = observed;
            if (before !== undefined && observed !== before) stop(changedMessage(side));
            else baseline.set(name, observed);
          }
        }));
      } catch {
        // A later metadata poll or the explicit Refresh action can recover a bridge failure.
      } finally {
        if (!signal.aborted) timer = setTimeout(poll, 2000);
      }
    };
    const working = request.textDiffSource?.kind === 'working'
      ? [previous, current].filter((side): side is Extract<DiffSide, { kind: 'working' }> => side.kind === 'working') : [];
    unsubscribe = working.length ? onEvent('files-changed', ({ data }: { data?: { path?: string; eventType?: string } }) => {
      if (!data?.path) return;
      const changed = normalizeCapturePath(data.path);
      for (const side of working) {
        const acd = normalizeCapturePath(side.absolutePath), preview = acd.replace(/\.acd$/, '.preview');
        if (changed === preview || changed.startsWith(preview + '/')) {
          stop('The ACD preview changed. Comparison stopped. Refresh to compare the latest versions.');
          return;
        }
        if (changed === acd) {
          stop('The ACD changed. Comparison stopped. Refresh to compare the latest versions.');
          return;
        }
        if ((data.eventType === 'remove' || data.eventType === 'rename') && acd.startsWith(changed + '/')) {
          stop('The folder containing the ACD changed. Comparison stopped. Refresh to compare the latest versions.');
          return;
        }
      }
    }) : () => {};
    void load();
    if (working.length || request.textDiffSource?.kind === 'working') timer = setTimeout(poll, 2000);
    return () => { controller.abort(); unsubscribe(); if (timer !== undefined) clearTimeout(timer); releaseAll(); };
  }, [requestKey]);

  const outdated = stopped?.requestKey === requestKey ? stopped.reason : undefined;
  return { comparison: loaded?.requestKey === requestKey ? loaded.comparison : undefined,
    checking: !!(request.repoPath && request.oldSide && request.newSide) && !outdated && loaded?.requestKey !== requestKey,
    outdated, markOutdated, invalidate };
}
