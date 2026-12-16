import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadReviewFixture, reviewSubjects } from './review-fixtures';
import { canChooseReviewSide, initialReviewState, reviewReducer, type ReviewState } from './review-state';

function subject(id: string) {
  const found = reviewSubjects.find(candidate => candidate.id === id);
  if (!found) throw new Error(`Unknown fixture: ${id}`);
  return found;
}

function current(state: ReviewState) {
  const session = state.activeSubjectId ? state.sessions[state.activeSubjectId] : undefined;
  if (!session) throw new Error('No review is open');
  return session;
}

function fixture(id: string, refresh = 0) {
  const pending = loadReviewFixture(id, refresh);
  vi.runAllTimers();
  return pending;
}

async function open(id: string, previous = initialReviewState) {
  const state = reviewReducer(previous, { type: 'open', subject: subject(id) });
  const started = reviewReducer(state, { type: 'start', subjectId: id, attempt: 1 });
  const evidence = await fixture(id);
  return reviewReducer(started, { type: 'succeeded', subjectId: id, attempt: 1, evidence });
}

describe('shared review prototype', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps choices and Raw acknowledgment only within the same checkout', async () => {
    const subjectId = 'merge-main';
    const evidence = await fixture(subjectId);
    let state = reviewReducer(initialReviewState, { type: 'open', subject: subject(subjectId) });
    function refresh(attempt: number, worktreeId: string) {
      state = reviewReducer(state, { type: 'start', subjectId, attempt });
      state = reviewReducer(state, { type: 'succeeded', subjectId, attempt,
        evidence: { ...evidence, revision: String(attempt), worktreeId } });
    }
    refresh(1, 'original');
    state = reviewReducer(state, { type: 'select-file', fileId: 'settings' });
    state = reviewReducer(state, { type: 'set-view', view: { rawOpened: true, mode: 'raw' } });
    state = reviewReducer(state, { type: 'choose', side: 'current', checked: true });
    refresh(2, 'original');
    expect(current(state).choices.settings).toBe('current');
    expect(current(state).view.rawOpened).toBe(true);
    refresh(3, 'replacement');
    expect(current(state).choices.settings).toBeUndefined();
    expect(current(state).view.rawOpened).toBe(false);
  });

  it('keeps task evidence and choices independent and discards late results after switching tasks', async () => {
    let state = await open('merge-main');
    state = reviewReducer(state, { type: 'select-file', fileId: 'settings' });
    state = reviewReducer(state, { type: 'choose', side: 'current', checked: true });
    const mainEvidence = current(state).evidence;
    state = reviewReducer(state, { type: 'start', subjectId: 'merge-main', attempt: 2 });
    state = await open('merge-release', state);
    state = reviewReducer(state, { type: 'select-file', fileId: 'settings' });
    expect(current(state).choices.settings).toBeUndefined();
    state = reviewReducer(state, { type: 'choose', side: 'incoming', checked: true });
    expect(current(state).subject.currentBranch).toBe('release/line-1');
    state = await open('change-request-315', state);
    state = reviewReducer(state, { type: 'select-file', fileId: 'request-guard' });
    state = reviewReducer(state, { type: 'choose', side: 'incoming', checked: true });

    expect(current(state).subject.currentBranch).toBe('integration');
    expect(current(state).choices).toEqual({ 'request-guard': 'incoming' });

    const replacement = await fixture('merge-main', 2);
    const late = { type: 'succeeded' as const, subjectId: 'merge-main', attempt: 2, evidence: replacement };
    expect(reviewReducer(state, late)).toBe(state);
    state = reviewReducer(state, { type: 'open', subject: subject('merge-main') });
    expect(reviewReducer(state, late)).toBe(state);
    expect(current(state)).toMatchObject({
      subject: { currentBranch: 'main' },
      selectedFileId: 'settings',
      choices: { settings: 'current' },
    });
    expect(current(state).evidence).toBe(mainEvidence);
    expect(state.sessions['merge-release']?.choices).toEqual({ settings: 'incoming' });
  });

  it('clears canceled Sync decisions without letting a late capture replace a reopened review', async () => {
    const id = 'sync-mixer';
    let state = await open(id);
    state = reviewReducer(state, { type: 'select-file', fileId: 'settings' });
    state = reviewReducer(state, { type: 'choose', side: 'current', checked: true });
    state = reviewReducer(state, { type: 'start', subjectId: id, attempt: 2 });
    state = reviewReducer(state, { type: 'discard', subjectId: id });
    state = reviewReducer(state, { type: 'open', subject: subject(id) });
    expect(current(state)).toMatchObject({ attempt: 2, choices: {}, selectedFileId: null });
    state = reviewReducer(state, { type: 'start', subjectId: id, attempt: 3 });
    const evidence = await fixture(id);
    expect(reviewReducer(state, { type: 'succeeded', subjectId: id, attempt: 2, evidence })).toBe(state);
    state = reviewReducer(state, { type: 'succeeded', subjectId: id, attempt: 3, evidence });
    expect(current(state).evidence).toBe(evidence);
  });

  it('records a single reversible L5X preference in a Change Request review', async () => {
    let state = await open('change-request-315');
    state = reviewReducer(state, { type: 'select-file', fileId: 'request-interlocks' });
    expect(current(state).subject.readOnly).toBe(true);
    state = reviewReducer(state, { type: 'choose', side: 'incoming', checked: true });
    state = reviewReducer(state, { type: 'choose', side: 'current', checked: true });
    expect(current(state).choices).toEqual({ 'request-interlocks': 'current' });
    expect(reviewReducer(state, { type: 'choose', side: 'incoming', checked: false })).toBe(state);
    state = reviewReducer(state, { type: 'choose', side: 'current', checked: false });
    expect(current(state).choices).toEqual({});
  });

  it('treats Git paths that match Object properties as file names', async () => {
    const id = 'merge-main';
    const evidence = await fixture(id);
    const clean = { ...evidence.files.find(file => file.id === 'mixer')!, id: 'constructor', path: 'constructor' };
    const conflict = { ...evidence.files.find(file => file.id === 'settings')!, id: '__proto__', path: '__proto__' };
    const captured = { ...evidence, files: [clean, conflict] };
    let state = reviewReducer(initialReviewState, { type: 'open', subject: subject(id) });
    state = reviewReducer(state, { type: 'start', subjectId: id, attempt: 1 });
    state = reviewReducer(state, { type: 'succeeded', subjectId: id, attempt: 1, evidence: captured });
    expect(current(state).choices[clean.id]).toBeUndefined();
    expect(current(state).choices[conflict.id]).toBeUndefined();

    state = reviewReducer(state, { type: 'select-file', fileId: conflict.id });
    state = reviewReducer(state, { type: 'choose', side: 'incoming', checked: true });
    expect(current(state).choices[conflict.id]).toBe('incoming');
    state = reviewReducer(state, { type: 'choose', side: 'incoming', checked: false });
    expect(current(state).choices[conflict.id]).toBeUndefined();
  });

  it('keeps stale evidence and the active view after failure, then replaces evidence and rechecks inputs together', async () => {
    const id = 'merge-main';
    let state = await open(id);
    state = reviewReducer(state, { type: 'select-file', fileId: 'settings' });
    state = reviewReducer(state, { type: 'choose', side: 'current', checked: true });
    state = reviewReducer(state, { type: 'select-file', fileId: 'interlocks' });
    state = reviewReducer(state, { type: 'choose', side: 'incoming', checked: true });
    state = reviewReducer(state, { type: 'set-view', view: { mode: 'raw', selection: 'Main', rawOpened: true } });
    const before = current(state);

    state = reviewReducer(state, { type: 'mark-stale' });
    state = reviewReducer(state, { type: 'start', subjectId: id, attempt: 2 });
    await expect(fixture(id, 1)).rejects.toThrow('Could not refresh the review.');
    state = reviewReducer(state, { type: 'failed', subjectId: id, attempt: 2, error: 'Could not refresh the review.' });
    expect(current(state)).toMatchObject({ stale: true, selectedFileId: 'interlocks' });
    expect(current(state).evidence).toBe(before.evidence);
    expect(current(state).view).toBe(before.view);
    expect(current(state).choices).toBe(before.choices);
    expect(reviewReducer(state, { type: 'choose', side: 'current', checked: true })).toBe(state);

    state = reviewReducer(state, { type: 'start', subjectId: id, attempt: 3 });
    const evidence = await fixture(id, 2);
    state = reviewReducer(state, { type: 'succeeded', subjectId: id, attempt: 3, evidence });
    expect(current(state).evidence).toBe(evidence);
    expect(current(state)).toMatchObject({
      stale: false,
      selectedFileId: 'interlocks',
      choices: { settings: 'current' },
      view: { mode: 'raw', selection: 'Main', rawOpened: false },
    });
    expect(current(state).choices.interlocks).toBeUndefined();
    expect(evidence.files.find(file => file.id === 'mixer')?.merged)
      .not.toEqual(before.evidence?.files.find(file => file.id === 'mixer')?.merged);
  });

  it('rejects a capture overtaken by a branch change and keeps Merged Preview pinned', async () => {
    const id = 'merge-main';
    let state = await open(id);
    state = reviewReducer(state, { type: 'select-file', fileId: 'mixer' });
    state = reviewReducer(state, { type: 'set-view', view: { comparison: 'merged', selection: 'Logic' } });
    const previous = current(state);
    state = reviewReducer(state, { type: 'start', subjectId: id, attempt: 2 });
    state = reviewReducer(state, { type: 'mark-stale' });
    const evidence = await fixture(id, 2);

    expect(reviewReducer(state, { type: 'succeeded', subjectId: id, attempt: 2, evidence })).toBe(state);
    expect(current(state)).toMatchObject({ stale: true, selectedFileId: 'mixer' });
    expect(current(state).evidence).toBe(previous.evidence);
    expect(current(state).view).toBe(previous.view);
  });

  it('keeps a pinned revision stale across targets and permits its explicit refresh to finish', async () => {
    const id = 'merge-main';
    let state = await open(id);
    const revision = current(state).evidence!.revision;
    state = reviewReducer(state, { type: 'mark-stale', revision });
    state = await open('merge-release', state);
    expect(reviewReducer(state, { type: 'mark-stale', revision })).toBe(state);
    state = reviewReducer(state, { type: 'open', subject: subject(id) });
    expect(current(state).stale).toBe(true);

    state = reviewReducer(state, { type: 'start', subjectId: id, attempt: 2 });
    state = reviewReducer(state, { type: 'mark-stale', revision });
    expect(current(state).checking).toBe(true);
    const evidence = await fixture(id, 2);
    state = reviewReducer(state, { type: 'succeeded', subjectId: id, attempt: 2, evidence });
    expect(current(state)).toMatchObject({ evidence, stale: false });
  });

  it('requires opening Raw after Pretty fails and verifies each selectable version independently', async () => {
    let state = await open('merge-main');
    state = reviewReducer(state, { type: 'select-file', fileId: 'guard-pretty-fallback' });
    expect(reviewReducer(state, { type: 'choose', side: 'current', checked: true })).toBe(state);
    state = reviewReducer(state, { type: 'set-view', view: { mode: 'raw' } });
    expect(reviewReducer(state, { type: 'choose', side: 'incoming', checked: true })).toBe(state);
    state = reviewReducer(state, { type: 'set-view', view: { rawOpened: true, mode: 'pretty' } });
    state = reviewReducer(state, { type: 'choose', side: 'incoming', checked: true });
    expect(current(state).choices['guard-pretty-fallback']).toBe('incoming');

    const file = (id: string) => {
      const found = current(state).evidence?.files.find(candidate => candidate.id === id);
      if (!found) throw new Error(`Unknown fixture file: ${id}`);
      return found;
    };

    expect(canChooseReviewSide(file('interlocks-partial'), 'current', false)).toBe(true);
    expect(canChooseReviewSide(file('interlocks-partial'), 'incoming', true)).toBe(false);
    expect(canChooseReviewSide(file('unreadable-base'), 'current', false)).toBe(true);
    expect(canChooseReviewSide(file('total-error'), 'current', true)).toBe(false);
    expect(canChooseReviewSide(file('legacy-start'), 'incoming', false)).toBe(true);
    expect(canChooseReviewSide(file('panel-art'), 'current', false)).toBe(false);
    expect(canChooseReviewSide(file('captured-panel-settings'), 'current', false)).toBe(true);
    expect(canChooseReviewSide(file('captured-panel-settings'), 'incoming', false)).toBe(true);
    expect(file('legacy-start').incoming.state).toBe('absent');
    expect(file('shift-notes').base.state).toBe('absent');
    expect(file('unreadable-base').base.state).toBe('unavailable');

    state = reviewReducer(state, { type: 'select-file', fileId: 'guard' });
    const dynamicFailure = { type: 'set-view' as const, view: { rawRequired: true }, subjectId: 'merge-main', file: file('guard') };
    expect(reviewReducer(state, { ...dynamicFailure, file: file('guard-pretty-fallback') })).toBe(state);
    state = reviewReducer(state, dynamicFailure);
    expect(reviewReducer(state, { type: 'choose', side: 'current', checked: true })).toBe(state);
    state = reviewReducer(state, { ...dynamicFailure, view: { rawOpened: true } });
    state = reviewReducer(state, { type: 'choose', side: 'current', checked: true });
    expect(current(state).choices.guard).toBe('current');
  });
});
