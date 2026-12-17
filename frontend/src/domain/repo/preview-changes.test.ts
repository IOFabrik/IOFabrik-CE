import { describe, expect, it } from 'vitest';
import type { GitHubChangeRequestFile } from './context/RepoContext.types';
import { groupACDPreviewChanges, groupChangeRequestPreviews } from './preview-changes';

function change(path: string, status = 'modified', previousPath?: string): GitHubChangeRequestFile {
  return { path, status, previousPath, additions: 0, deletions: 0 };
}

it('groups only managed Change Request files and keeps moves from user files visible', () => {
  const acd = change('Plant/Mixer.ACD');
  const root = 'Plant/Mixer.preview';
  const managed = ['manifest.json', '.gitattributes', 'RSLogix5000Content/Logic.xml'].map(name => change(`${root}/${name}`));
  const notes = change(`${root}/notes.txt`);
  const moved = change(`${root}/RSLogix5000Content/moved.xml`, 'renamed', `${root}/original.xml`);
  const { ordinaryFiles, previewsByACD } = groupChangeRequestPreviews([acd, ...managed, notes, moved]);
  expect(ordinaryFiles).toEqual([acd, notes, moved]);
  expect(previewsByACD.get(acd.path)).toEqual({ root, files: managed });
});

describe('groupACDPreviewChanges', () => {
  it('matches exact sibling paths and leaves moves across preview boundaries visible', () => {
    const acd = change('Plant/Mixer.aCd');
    const retained = change('Plant/Mixer.preview/project/file.xml', 'removed');
    const renamed = change('Plant/Mixer.preview/project/new.xml', 'renamed', 'Plant/Mixer.preview/project/old.xml');
    const movedIn = change('Plant/Mixer.preview/project/moved.xml', 'renamed', 'Plant/moved.xml');
    const other = change('Another/Mixer.preview/project/file.xml');
    const similar = change('Plant/Mixer.preview.backup/project/file.xml');

    const { ordinaryFiles, previewsByACD } = groupACDPreviewChanges(
      [retained, acd, movedIn, other, renamed, similar], (file) => file.previousPath,
    );

    expect(ordinaryFiles).toEqual([acd, movedIn, other, similar]);
    expect(previewsByACD.get(acd.path)).toEqual({ root: 'Plant/Mixer.preview', files: [retained, renamed] });
  });

  it('groups same-named local projects separately, including untracked projects', () => {
    const east = { path: 'East/Mixer.ACD', status: 'untracked' };
    const eastPreview = { path: 'East/Mixer.preview/Controller/Logic.xml', status: 'untracked' };
    const west = { path: 'West/Mixer.ACD', status: 'modified' };
    const westPreview = { path: 'West/Mixer.preview/Controller/Logic.xml', status: 'modified' };
    const files = [westPreview, east, west, eastPreview];

    const { ordinaryFiles, previewsByACD } = groupACDPreviewChanges(files, () => undefined);

    expect(ordinaryFiles).toEqual([east, west]);
    expect(previewsByACD).toEqual(new Map([
      [east.path, { root: 'East/Mixer.preview', files: [eastPreview] }],
      [west.path, { root: 'West/Mixer.preview', files: [westPreview] }],
    ]));
  });

  it('uses the local rename source to keep ambiguous preview changes visible', () => {
    const acd = { path: 'Mixer.ACD', status: 'modified' };
    const within = { path: 'Mixer.preview/new.xml', status: 'renamed', oldPath: 'Mixer.preview/old.xml' };
    const movedIn = { path: 'Mixer.preview/moved-in.xml', status: 'renamed', oldPath: 'moved-in.xml' };
    const movedOut = { path: 'moved-out.xml', status: 'renamed', oldPath: 'Mixer.preview/moved-out.xml' };
    const unknown = { path: 'Mixer.preview/unknown.xml', status: 'renamed' };
    const files: { path: string; status: string; oldPath?: string }[] = [acd, within, movedIn, movedOut, unknown];

    const { ordinaryFiles, previewsByACD } = groupACDPreviewChanges(files, (file) => file.oldPath);

    expect(ordinaryFiles).toEqual([acd, movedIn, movedOut, unknown]);
    expect(previewsByACD.get(acd.path)).toEqual({ root: 'Mixer.preview', files: [within] });
  });

  it.each([
    ['deleted source', [change('Mixer.ACD', 'removed')], false],
    ['renamed source', [change('Mixer.ACD', 'renamed', 'Old.ACD')], false],
    ['renamed away source', [change('Mixer.ACD', 'added'), change('Other.ACD', 'renamed', 'Mixer.acd')], false],
    ['ambiguous case variants', [change('Mixer.ACD'), change('Mixer.acd')], false],
    ['partial list', [change('Mixer.ACD')], true],
  ] as const)('leaves previews visible with a %s', (_description, candidates, isPartial) => {
    const files = [...candidates, change('Mixer.preview/project/file.xml')];
    expect(groupACDPreviewChanges(files, (file) => file.previousPath, isPartial)).toEqual({ ordinaryFiles: files, previewsByACD: new Map() });
  });

  it.each([
    'Plant/Mixer.Backup', 'Plant/', 'Plant/CON', 'Plant:East/Mixer', 'Plant /Mixer', 'Plant\t/Mixer',
  ])('leaves previews visible for the unsupported ACD path %j', (stem) => {
    const files = [change(`${stem}.ACD`), change(`${stem}.preview/notes.txt`)];
    expect(groupACDPreviewChanges(files, (file) => file.previousPath)).toEqual({ ordinaryFiles: files, previewsByACD: new Map() });
  });
});
