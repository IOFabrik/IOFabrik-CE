import { describe, expect, it } from 'vitest';

import './diff-builtins';
import { resolveDiffViewer } from './diff-registry';

describe('diff-builtins', () => {
  it.each([
    'Projects/Plant.ACD',
    'Projects/Plant.preview/RSLogix5000Content/Programs/P/Routines/Logic.xml',
    'Projects/Plant.preview/RSLogix5000Content/Programs/P/Routines/Logic.st',
    'Projects/Plant.preview/RSLogix5000Content/export-options.yaml',
    'Projects/Plant.preview/RSLogix5000Content/Trends/Future.json',
    'Projects/Plant.preview/RSLogix5000Content/Future.bin',
    'Projects/Plant.preview/RSLogix5000Content/Future.ACD',
  ])('routes the selected ACD project subject %s through complete preview context', filePath => {
    expect(resolveDiffViewer({ repoPath: '/repo', filePath, binary: filePath.endsWith('.ACD'),
      textDiffSource: { kind: 'working' } })?.id).toBe('acd');
  });

  it.each([
    'Projects/Plant.preview/manifest.json',
    'Projects/Plant.preview/.gitattributes',
    'Projects/Plant.preview/RSLogix5000Content/Programs/.gitattributes',
    'Projects/Plant.preview/RSLogix5000Content/.GITATTRIBUTES',
    'Projects/Plant.bak.ACD',
    'Docs/Controller.xml',
    'Projects/Plant.preview/README.txt',
    'Projects/Plant.preview/notes.xml',
    'Projects/Plant.preview/RSLogix5000ContentSibling/notes.xml',
    '../Plant.preview/RSLogix5000Content/Tags/T.xml',
  ])('keeps metadata and ordinary files on their text path: %s', filePath => {
    expect(resolveDiffViewer({ repoPath: '/repo', filePath, textDiffSource: { kind: 'working' } })?.id).toBe('text');
  });

  it('resolves the unified L5X viewer for merge-review snapshot diffs', () => {
    const viewer = resolveDiffViewer({
      repoPath: '/repo',
      filePath: 'Programs/Main.L5X',
      oldSide: { kind: 'ref', ref: 'origin/main', path: 'Programs/Main.L5X' },
      newSide: { kind: 'ref', ref: 'feature/plc', path: 'Programs/Main.L5X' },
      fileStatus: 'modified',
    });

    expect(viewer?.id).toBe('l5x');
  });

  it('resolves the unified L5X viewer for working-tree snapshot diffs', () => {
    const viewer = resolveDiffViewer({
      repoPath: '/repo',
      filePath: 'Programs/Main.L5X',
      oldSide: { kind: 'ref', ref: 'HEAD', path: 'Programs/Main.L5X' },
      newSide: {
        kind: 'working',
        absolutePath: '/repo/Programs/Main.L5X',
        path: 'Programs/Main.L5X',
      },
      fileStatus: 'modified',
    });

    expect(viewer?.id).toBe('l5x');
  });

  it('resolves the image viewer for merge-review snapshot diffs', () => {
    const viewer = resolveDiffViewer({
      repoPath: '/repo',
      filePath: 'Screenshots/HMI.png',
      oldSide: { kind: 'ref', ref: 'origin/main', path: 'Screenshots/HMI.png' },
      newSide: { kind: 'ref', ref: 'feature/panel', path: 'Screenshots/HMI.png' },
      fileStatus: 'modified',
      binary: true,
    });

    expect(viewer?.id).toBe('image');
  });

  it.each([
    ['Projects/Plant.preview/images/diagram.png', 'image'],
    ['Projects/Plant.preview/documents/manual.pdf', 'pdf'],
    ['Projects/Plant.preview/models/part.step', 'model-3d'],
    ['Projects/Plant.preview/unowned/backup.ACD', 'binary-fallback'],
  ])('keeps non-generated preview sibling %s on its ordinary viewer', (filePath, viewer) => {
    expect(resolveDiffViewer({ repoPath: '/repo', filePath, binary: true,
      textDiffSource: { kind: 'working' } })?.id).toBe(viewer);
  });

  it('resolves the PDF viewer for merge-review snapshot diffs', () => {
    const viewer = resolveDiffViewer({
      repoPath: '/repo',
      filePath: 'Manuals/Recipe.pdf',
      oldSide: { kind: 'ref', ref: 'origin/main', path: 'Manuals/Recipe.pdf' },
      newSide: { kind: 'ref', ref: 'feature/docs', path: 'Manuals/Recipe.pdf' },
      fileStatus: 'modified',
      binary: true,
    });

    expect(viewer?.id).toBe('pdf');
  });

  it.each([
    ['Screenshots/Mixer.png', 'image'],
    ['Docs/Mixer.pdf', 'pdf'],
    ['Models/Mixer.step', 'model-3d'],
  ])('routes captured binary bytes to the %s viewer without a repository', (filePath, viewerId) => {
    const oldSide = { kind: 'captured-binary', path: filePath, identity: 'base', payload: { base64Data: 'ZmFrZQ==' } } as const;
    const newSide = { ...oldSide, identity: 'incoming' };
    const missing = { kind: 'missing', path: filePath } as const;
    const request = { filePath, oldSide, newSide, binary: true };

    expect(resolveDiffViewer(request)?.id).toBe(viewerId);
    expect(resolveDiffViewer({ ...request, oldSide: missing })?.id).toBe(viewerId);
    expect(resolveDiffViewer({ ...request, newSide: missing })?.id).toBe(viewerId);
    expect(resolveDiffViewer({ ...request, newSide: { kind: 'ref', path: filePath, ref: 'branch' } })?.id).toBe('binary-fallback');
  });

  it('resolves the 3D model viewer for working-tree snapshot diffs', () => {
    const viewer = resolveDiffViewer({
      repoPath: '/repo',
      filePath: 'Models/Fixture.step',
      oldSide: { kind: 'ref', ref: 'HEAD', path: 'Models/Fixture.step' },
      newSide: {
        kind: 'working',
        absolutePath: '/repo/Models/Fixture.step',
        path: 'Models/Fixture.step',
      },
      fileStatus: 'modified',
      binary: true,
    });

    expect(viewer?.id).toBe('model-3d');
  });

  it('resolves the text viewer without legacy mode metadata', () => {
    const viewer = resolveDiffViewer({
      repoPath: '/repo',
      filePath: 'Docs/notes.txt',
      oldSide: { kind: 'ref', ref: 'HEAD', path: 'Docs/notes.txt' },
      newSide: {
        kind: 'working',
        absolutePath: '/repo/Docs/notes.txt',
        path: 'Docs/notes.txt',
      },
      fileStatus: 'modified',
    });

    expect(viewer?.id).toBe('text');
  });
});
