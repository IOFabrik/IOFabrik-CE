import { afterEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ windows: true }));
vi.mock('../../shared/runtime/window', () => ({ isWindowsDesktop: () => platform.windows }));

import './diff-builtins';
import { resolveDiffViewer } from './diff-registry';

describe('diff-builtins', () => {
  afterEach(() => { platform.windows = true; });

  it.each(['C:/', 'D:\\', 'C:/Project/'])('routes ACD comparisons at repository root %s', repoPath => {
    expect(resolveDiffViewer({
      textDiffSource: { kind: 'working' }, repoPath, filePath: 'Controller.ACD', binary: true,
      oldSide: { kind: 'ref', ref: 'HEAD', path: 'Controller.ACD' },
      newSide: { kind: 'working', path: 'Controller.ACD', absolutePath: `${repoPath}/Controller.ACD` },
    })?.id).toBe('acd-preview');
  });

  it('routes eligible Working Changes ACD rows to selected preview comparison on Windows', () => {
    expect(resolveDiffViewer({
      textDiffSource: { kind: 'working' }, repoPath: 'C:/Project', filePath: 'Line.1/Controller.ACD', binary: true,
      oldSide: { kind: 'ref', ref: 'HEAD', path: 'Old/Controller.ACD' },
      newSide: { kind: 'working', path: 'Line.1/Controller.ACD', absolutePath: 'C:/Project/Line.1/Controller.ACD' },
    })?.id).toBe('acd-preview');
  });

  it('routes History ACD captures on Windows while keeping other platforms outside the route', () => {
    const request = { textDiffSource: { kind: 'commit' as const, commit: 'selected-oid' }, repoPath: 'C:/Project', filePath: 'Plant.ACD', binary: true,
      oldSide: { kind: 'ref' as const, ref: 'parent-oid', path: 'Old/Plant.ACD' }, newSide: { kind: 'ref' as const, ref: 'selected-oid', path: 'Plant.ACD' } };
    expect(resolveDiffViewer(request)?.id).toBe('acd-preview');
    platform.windows = false;
    expect(resolveDiffViewer(request)?.id).toBe('binary-fallback');
  });

  it('keeps other platforms, invalid mixed History sides, and Change Requests outside the ACD comparison route', () => {
    const request = {
      textDiffSource: { kind: 'working' as const }, repoPath: 'C:/Project', filePath: 'Controller.ACD', binary: true,
      oldSide: { kind: 'ref' as const, ref: 'HEAD', path: 'Controller.ACD' },
      newSide: { kind: 'working' as const, path: 'Controller.ACD', absolutePath: 'C:/Project/Controller.ACD' },
    };
    platform.windows = false;
    expect(resolveDiffViewer(request)?.id).toBe('binary-fallback');
    platform.windows = true;
    expect(resolveDiffViewer({ ...request, textDiffSource: { kind: 'commit', commit: 'abc' } })?.id).toBe('binary-fallback');
    expect(resolveDiffViewer({ ...request, textDiffSource: { kind: 'refs', oldRef: 'base', newRef: 'head' } })?.id).toBe('binary-fallback');
  });

  it.each(['Controller.bak.ACD', 'Controller.preview/manifest.json', 'Controller.preview/Embedded.ACD'])('keeps %s in ordinary file comparison', filePath => {
    expect(resolveDiffViewer({ textDiffSource: { kind: 'working' }, repoPath: 'C:/Project', filePath,
      oldSide: { kind: 'ref', ref: 'HEAD', path: filePath },
      newSide: { kind: 'working', path: filePath, absolutePath: `C:/Project/${filePath}` },
    })?.id).toBe('text');
    expect(resolveDiffViewer({ textDiffSource: { kind: 'commit', commit: 'selected-oid' }, repoPath: 'C:/Project', filePath,
      oldSide: { kind: 'ref', ref: 'parent-oid', path: filePath }, newSide: { kind: 'ref', ref: 'selected-oid', path: filePath },
    })?.id).toBe('text');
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
