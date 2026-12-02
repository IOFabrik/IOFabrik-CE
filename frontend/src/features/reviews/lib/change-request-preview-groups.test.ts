import { describe, expect, it } from 'vitest';
import type { GitHubChangeRequestFile } from '../../../domain/repo/context/RepoContext.types';
import { groupChangeRequestPreviewFiles } from './change-request-preview-groups';

function change(path: string, status = 'modified', previousPath?: string): GitHubChangeRequestFile {
  return { path, status, previousPath, additions: 0, deletions: 0 };
}

describe('groupChangeRequestPreviewFiles', () => {
  it('matches exact sibling paths and leaves moves across preview boundaries visible', () => {
    const acd = change('Plant/Mixer.aCd');
    const retained = change('Plant/Mixer.preview/project/file.xml', 'removed');
    const renamed = change('Plant/Mixer.preview/project/new.xml', 'renamed', 'Plant/Mixer.preview/project/old.xml');
    const movedIn = change('Plant/Mixer.preview/project/moved.xml', 'renamed', 'Plant/moved.xml');
    const other = change('Another/Mixer.preview/project/file.xml');
    const similar = change('Plant/Mixer.preview.backup/project/file.xml');

    const { ordinaryFiles, previewsByACD } = groupChangeRequestPreviewFiles(
      [retained, acd, movedIn, other, renamed, similar], false,
    );

    expect(ordinaryFiles).toEqual([acd, movedIn, other, similar]);
    expect(previewsByACD.get(acd.path)).toEqual({ root: 'Plant/Mixer.preview', files: [retained, renamed] });
  });

  it.each([
    ['deleted source', [change('Mixer.ACD', 'removed')], false],
    ['renamed source', [change('Mixer.ACD', 'renamed', 'Old.ACD')], false],
    ['renamed away source', [change('Mixer.ACD', 'added'), change('Other.ACD', 'renamed', 'Mixer.acd')], false],
    ['ambiguous case variants', [change('Mixer.ACD'), change('Mixer.acd')], false],
    ['partial list', [change('Mixer.ACD')], true],
  ] as const)('leaves previews visible with a %s', (_description, candidates, isPartial) => {
    const files = [...candidates, change('Mixer.preview/project/file.xml')];
    expect(groupChangeRequestPreviewFiles(files, isPartial)).toEqual({ ordinaryFiles: files, previewsByACD: new Map() });
  });

  it.each([
    'Plant/Mixer.Backup', 'Plant/', 'Plant/CON', 'Plant:East/Mixer', 'Plant /Mixer', 'Plant\t/Mixer',
  ])('leaves previews visible for the unsupported ACD path %j', (stem) => {
    const files = [change(`${stem}.ACD`), change(`${stem}.preview/notes.txt`)];
    expect(groupChangeRequestPreviewFiles(files, false)).toEqual({ ordinaryFiles: files, previewsByACD: new Map() });
  });
});
