import { describe, expect, it } from 'vitest';

import {
  changeRequestFileStatusLabel,
  changeRequestFileSummary,
  changeRequestFileSummaryText,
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
    expect(mergeReadinessLabel('')).toBe('Not available');
    expect(mergeReadinessLabel(undefined)).toBe('Not available');
  });

  it('counts project and export formats by extension', () => {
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

    expect(changeRequestFileSummary(files)).toEqual([
      { label: 'ACD project file', count: 2 },
      { label: 'L5X file', count: 1 },
      { label: 'L5K file', count: 1 },
      { label: 'HMI or configuration file', count: 1 },
      { label: 'drawing or media file', count: 1 },
      { label: 'other project file', count: 2 },
    ]);
    expect(changeRequestFileSummaryText(files)).toBe(
      '2 ACD project files, 1 L5X file, 1 L5K file, 1 HMI or configuration file, 1 drawing or media file, 2 other project files',
    );
    expect(changeRequestFileStatusLabel('renamed')).toBe('Renamed');
  });
});
