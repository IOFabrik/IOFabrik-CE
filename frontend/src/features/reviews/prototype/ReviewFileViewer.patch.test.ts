import { parseDiff } from 'react-diff-view';
import { describe, expect, it } from 'vitest';

import { fixturePatch } from './ReviewFileViewer';

describe('fixture Raw comparison', () => {
  it('renders interior shared lines as context between separate edits', () => {
    const before = 'speed=100\ntimeout=20\nmode=hand\n';
    const after = 'speed=150\ntimeout=20\nmode=auto\n';
    const [file] = parseDiff(fixturePatch(before, after));

    expect(file.hunks[0].changes.map(({ type, content }) => [type, content])).toEqual([
      ['delete', 'speed=100'],
      ['insert', 'speed=150'],
      ['normal', 'timeout=20'],
      ['delete', 'mode=hand'],
      ['insert', 'mode=auto'],
    ]);
  });

  it('uses zero-length ranges for confirmed additions and deletions', () => {
    expect(fixturePatch('', 'ready\n')).toContain('@@ -0,0 +1,1 @@\n+ready\n');
    expect(fixturePatch('ready\n', '')).toContain('@@ -1,1 +0,0 @@\n-ready\n');
    expect(fixturePatch('ready\n', 'ready\n')).toBe('');
  });

  it('shows a change to the final newline', () => {
    expect(fixturePatch('ready', 'ready\n')).toContain('-ready\n\\ No newline at end of file\n+ready\n');
  });
});
