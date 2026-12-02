import { describe, expect, it } from 'vitest';

import {
  changeRequestDescriptionExcerpt,
  changeRequestFileStatusLabel,
  changeRequestFileSummaryText,
  changeRequestOverviewStatus,
  mergeReadinessLabel,
  reviewStatusDetail,
  reviewStatusFromDecision,
  reviewStatusLabel,
} from './change-request-presentation';

describe('change request presentation', () => {
  it('preserves missing review decisions as unavailable', () => {
    expect(reviewStatusFromDecision('')).toBe('unavailable');
    expect(reviewStatusFromDecision(null)).toBe('unavailable');
    expect(reviewStatusFromDecision(undefined)).toBe('unavailable');
    expect(reviewStatusLabel('unavailable')).toBe('Not available');
    expect(reviewStatusDetail('unavailable')).toBe('Review status not available yet.');
  });

  it('never leaks raw GitHub merge state enums to users', () => {
    expect(mergeReadinessLabel('CLEAN')).toBe('Ready to merge on GitHub');
    expect(mergeReadinessLabel('DIRTY')).toBe('Conflicts must be resolved before merging');
    expect(mergeReadinessLabel('')).toBeUndefined();
    expect(mergeReadinessLabel(undefined)).toBeUndefined();
  });

  it.each([
    ['CLOSED', 'approved', 'CLEAN', 'Closed'],
    ['MERGED', 'approved', 'CLEAN', 'Merged'],
    ['OPEN', 'pending', 'DRAFT', 'Draft'],
    ['OPEN', 'changes-requested', 'BLOCKED', 'Changes requested'],
    ['OPEN', 'approved', 'DIRTY', 'Files have conflicts'],
    ['OPEN', 'pending', 'BEHIND', 'Needs the latest changes from the target branch'],
    ['OPEN', 'pending', 'BLOCKED', 'Review needed'],
    ['OPEN', 'approved', 'BLOCKED', 'Merge blocked on GitHub'],
    ['OPEN', 'approved', 'UNSTABLE', 'Some GitHub checks have yet to pass'],
    ['OPEN', 'approved', 'HAS_HOOKS', 'GitHub applies additional rules during merge'],
    ['OPEN', 'unavailable', 'CLEAN', 'Ready to merge on GitHub'],
    ['OPEN', 'approved', 'UNKNOWN', 'Approved'],
    ['OPEN', 'unavailable', undefined, 'Review status not available yet.'],
  ] as const)('shows a grounded status for %s / %s / %s', (state, review, merge, expected) => {
    expect(changeRequestOverviewStatus(state, review, merge)).toBe(expected);
  });

  it('uses the first prose paragraph after template instructions and images', () => {
    expect(changeRequestDescriptionExcerpt([
      '<!-- Describe the work -->',
      '## Summary',
      '![Before](preview.png)',
      '[![Build](badge.svg)](checks)',
      '',
      'Add a mixer interlock.',
      '',
      'Update the commissioning checklist.',
    ].join('\n'))).toBe('Add a mixer interlock.');
    expect(changeRequestDescriptionExcerpt('## Add a mixer interlock')).toBe('Add a mixer interlock');
    expect(changeRequestDescriptionExcerpt('<!-- Describe the work -->\n![Before](preview.png)')).toBeUndefined();
  });

  it('counts ACD project files separately from other files', () => {
    const files = [
      { path: 'logic/Blend.acd', status: 'modified', additions: 0, deletions: 0 },
      { path: 'logic/Cell.ACD', status: 'modified', additions: 0, deletions: 0 },
      { path: 'logic/Mixer.L5X', status: 'modified', additions: 1, deletions: 0 },
      { path: 'logic/Pump.L5K', status: 'modified', additions: 1, deletions: 0 },
      { path: 'hmi/screen.json', status: 'modified', additions: 1, deletions: 0 },
      { path: 'drawings/frame.step', status: 'modified', additions: 1, deletions: 0 },
      { path: 'notes/release.txt', status: 'modified', additions: 1, deletions: 0 },
      { path: 'notes/L5X', status: 'modified', additions: 1, deletions: 0 },
    ];

    expect(changeRequestFileSummaryText(files)).toBe('2 ACD project files, 6 other files');
    expect(changeRequestFileSummaryText(files.slice(2, 3))).toBe('1 file changed');
    expect(changeRequestFileStatusLabel('renamed')).toBe('Renamed');
  });
});
