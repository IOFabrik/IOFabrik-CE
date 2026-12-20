import { describe, expect, it } from 'vitest';
import type { GitHubChangeRequest, GitHubChangeRequestFile } from '../context/RepoContext.types';
import { idle, reviewModel, reviewReducer } from './change-request-state';

const request = {
  number: 42, state: 'OPEN', headRefName: 'mixer', baseRefName: 'main', headRefOid: 'head', baseRefOid: 'target',
} as GitHubChangeRequest;
const path = 'Mixer.L5X';
const file = (name: string, status = 'modified', previousPath?: string): GitHubChangeRequestFile =>
  ({ path: name, status, previousPath, additions: 1, deletions: 1 });
const inventory = (files: GitHubChangeRequestFile[]) => ({ files, totalFiles: files.length, isTruncated: false });
const snapshot = {
  number: 42, handle: 'first', headRef: 'refs/head', baseRef: 'refs/base',
  headOid: 'head', baseOid: 'base', baseTipOid: 'target',
};
const evidence = { request, snapshot, inventory: inventory([file(path)]) };
const merge = {
  files: [{ path, merged: { state: 'present', path, ref: 'ref', fingerprint: 'blob' } }], conflictCount: 0,
};
const view = { mode: 'raw', merged: true, routine: 'Main', routineTitle: 'Main Routine' } as const;
const loading = reviewReducer(idle, { type: 'open', request });
const ready = reviewReducer(loading, { type: 'ready', evidence, merge });
const selected = reviewReducer(ready, { type: 'select', path });
const reviewing = reviewReducer(selected, { type: 'present', changes: view });
const refreshing = reviewReducer(reviewing, { type: 'refresh' });

describe('Change Request file selection', () => {
  const renamed = file('Renamed.L5X', 'renamed', path);
  it.each([
    { reason: 'prefers the exact path over a rename', files: [renamed, file(path)], expected: path },
    { reason: 'follows a unique rename', files: [renamed], expected: renamed.path },
    { reason: 'follows an explicit case-only rename', files: [file('mixer.L5X', 'renamed', path)], expected: 'mixer.L5X' },
    { reason: 'rejects ambiguous renames', files: [renamed, file('Other.L5X', 'renamed', path)], expected: null },
    { reason: 'ignores copies', files: [file('Copy.L5X', 'copied', path)], expected: null },
    { reason: 'matches paths case-sensitively', files: [file('mixer.L5X')], expected: null },
    { reason: 'matches rename sources case-sensitively', files: [file('Other.L5X', 'renamed', 'mixer.L5X')], expected: null },
  ])('$reason on refresh and retry', ({ files, expected }) => {
    const updated = { ...evidence, inventory: inventory(files) };
    const refreshed = reviewReducer(refreshing, { type: 'ready', evidence: updated, merge });
    const retried = reviewReducer(loading, { type: 'listed', inventory: updated.inventory, restore: path });
    expect(refreshed.path).toBe(expected);
    expect(retried.path).toBe(expected);
    if (!expected) expect(refreshed.view).toEqual(idle.view);
    else if (expected !== path) expect(refreshed.view.routine).toBeUndefined();
  });

  it('retains the presentation across a new handle for the same document', () => {
    const updated = { ...evidence, snapshot: { ...snapshot, handle: 'next' } };
    expect(reviewReducer(refreshing, { type: 'ready', evidence: updated, merge }).view).toEqual(view);
  });

  it.each([
    { oid: 'headOid', tip: 'headRefOid' }, { oid: 'baseTipOid', tip: 'baseRefOid' }, { oid: 'baseOid', tip: null },
  ])('clears the routine but keeps available modes when $oid changes', ({ oid, tip }) => {
    const updated = {
      ...evidence, snapshot: { ...snapshot, [oid]: 'next' }, request: tip ? { ...request, [tip]: 'next' } : request,
    };
    const next = reviewReducer(refreshing, { type: 'ready', evidence: updated, merge });
    expect(next.view).toEqual({ mode: 'raw', merged: true });
  });

  it('keeps the paired PLC mode and routine when a renamed conflict refreshes at the same tips', () => {
    const renamed = 'logic.txt';
    const version = (ref: string, path: string) => ({ ref, path, state: 'present', fingerprint: ref });
    const conflict = {
      path: renamed, status: 'renamed', conflicted: true,
      base: version('base', path), current: version('target', path), incoming: version('head', renamed),
    };
    const pair = { files: [{ path: renamed, conflict }], conflictCount: 1 };
    const captured = { ...evidence, inventory: inventory([file(renamed, 'renamed', path)]) };
    const opened = reviewReducer(refreshing, { type: 'ready', evidence: captured, merge: pair });
    const changes = { ...view, merged: false };
    const chosen = reviewReducer(opened, { type: 'present', changes });
    const next = { ...captured, snapshot: { ...snapshot, handle: 'new' } };
    expect(reviewReducer(chosen, { type: 'ready', evidence: next, merge: pair }).view).toEqual(changes);
    const unavailable = { ...conflict, base: { ...conflict.base, state: 'unavailable' } };
    const fallback = { ...pair, files: [{ path: renamed, conflict: unavailable }] };
    expect(reviewReducer(chosen, { type: 'ready', evidence: next, merge: fallback }).view).toEqual(idle.view);
  });

  it('resets Raw and the routine after a rename to a non-PLC file', () => {
    const updated = { ...evidence, inventory: inventory([file('Mixer.txt', 'renamed', path)]) };
    const next = reviewReducer(refreshing, { type: 'ready', evidence: updated, merge: null });
    expect(next.path).toBe('Mixer.txt');
    expect(next.view).toEqual(idle.view);
  });

  it('leaves merged preview when the selected file no longer has a result', () => {
    const conflict = { files: [{ path, previewConflict: true }], conflictCount: 1 };
    const next = reviewReducer(refreshing, { type: 'ready', evidence, merge: conflict });
    expect(next.view).toMatchObject({ mode: 'raw', merged: false });
    expect(reviewReducer(next, { type: 'select', path: null }).view).toEqual(idle.view);
  });
});

describe('Change Request freshness', () => {
  it('updates live decisions only for matching tips and keeps captured identity intact', () => {
    const live = { ...request, title: 'Updated', reviewDecision: 'CHANGES_REQUESTED', isDraft: true,
      mergeStateStatus: 'BLOCKED', reviewers: [], updatedAt: '2026-12-15' };
    const current = reviewReducer(reviewing, { type: 'checked', latest: live });
    const model = reviewModel(current);
    expect(model.selectedChangeRequest).toMatchObject({
      reviewDecision: 'CHANGES_REQUESTED', isDraft: true, mergeStateStatus: 'BLOCKED', reviewers: [],
    });
    expect(model.selectedChangeRequest?.title).toBe(request.title);
    expect(model.changeRequestSnapshot).toBe(snapshot);
    const moved = reviewReducer(current, { type: 'checked', latest: { ...live, headRefOid: 'other', reviewDecision: 'APPROVED' } });
    expect(reviewModel(moved).selectedChangeRequest?.reviewDecision).toBe('CHANGES_REQUESTED');
  });

  it('resolves an incomplete check on the next complete check', () => {
    const partial = reviewReducer(reviewing, { type: 'checked', latest: { ...request, baseRefOid: '' } });
    expect(reviewModel(partial)).toMatchObject({ freshness: 'unknown', changeRequestCheckFailed: true });
    const checked = reviewReducer(partial, { type: 'checked', latest: request });
    expect(reviewModel(checked)).toMatchObject({ freshness: 'current', changeRequestCheckFailed: false });
  });

  it('keeps known movement stale through missing and subsequently matching checks', () => {
    const latest = { ...request, headRefOid: '', baseRefOid: 'moved' };
    const moved = reviewReducer(reviewing, { type: 'checked', latest });
    expect(reviewModel(moved)).toMatchObject({ freshness: 'outdated', changeRequestCheckFailed: false });
    const offline = reviewReducer(moved, { type: 'checked', latest: null });
    expect(reviewModel(offline)).toMatchObject({ freshness: 'outdated', changeRequestCheckFailed: true });
    const checked = reviewReducer(offline, { type: 'checked', latest: request });
    expect(reviewModel(checked)).toMatchObject({ freshness: 'outdated', changeRequestCheckFailed: false });
  });

  it.each(['MERGED', 'CLOSED'])('shows %s without replacing captured content', state => {
    const latest = { ...request, state, headRefOid: '' };
    const checked = reviewReducer(refreshing, { type: 'checked', latest });
    expect(checked).toMatchObject({ request, status: state, refresh: 'idle', checkFailed: false });
    const model = reviewModel(checked);
    expect(model.selectedChangeRequest).toEqual({ ...request, state });
    expect(model.changeRequestSnapshot).toBe(snapshot);
    expect(model.changeRequestFiles).toBe(evidence.inventory.files);
    expect(model.changeRequestMerge).toBe(merge);
  });

  it('discards an inconsistent initial list but keeps the last captured review on a stale refresh', () => {
    const listed = reviewReducer(loading, { type: 'listed', inventory: evidence.inventory, restore: path });
    const failure = { type: 'failure', error: { code: 'snapshot_stale' } } as const;
    expect(reviewModel(reviewReducer(listed, failure))).toMatchObject({
      phase: 'failed', changeRequestStale: true, changeRequestFiles: [], selectedChangeRequestFilePath: null,
      changeRequestSnapshotError: failure.error,
    });
    const failed = reviewReducer(refreshing, failure);
    expect(failed).toMatchObject({ phase: 'ready', refresh: 'failed', freshness: 'outdated', path, view, snapshot, merge });
    expect(reviewReducer(failed, { type: 'close' })).toEqual(idle);
  });
});
