import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DiffSide } from '../../registry/diff-registry';
import { buildChangeRequestDiffRequest } from '../../registry/diff-request-adapters';
import { DiffRenderer } from '../shared/DiffRenderer';
import { loadBinarySide } from './diff-side-loaders';
import {
  clear3DDiffCacheForTests,
  has3DDiffCacheKeyForTests,
  invalidate3DDiffCacheForFile,
  invalidateWorkingTree3DDiffCache,
  makeCacheKey,
  prime3DDiffCacheForTests,
} from './Model3DDiffViewer';

vi.mock('./diff-side-loaders', async (importOriginal) => ({
  ...await importOriginal<typeof import('./diff-side-loaders')>(),
  loadBinarySide: vi.fn(),
}));

vi.mock('online-3d-viewer', () => ({
  EmbeddedViewer: class {
    LoadModelFromFileList() {}
    Destroy() {}
  },
  RGBColor: class {},
  RGBAColor: class {},
}));

describe('Model3DDiffViewer cache invalidation', () => {
  afterEach(() => {
    clear3DDiffCacheForTests();
    vi.unstubAllGlobals();
  });

  it('does not retain Change Request model bytes between revisions', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.mocked(loadBinarySide).mockResolvedValue({ base64Data: btoa('model bytes') });
    const filePath = 'Models/Pump.step';
    const baseRef = '1'.repeat(40);

    for (const headRef of ['2'.repeat(40), '3'.repeat(40)]) {
      const request = buildChangeRequestDiffRequest({ repoPath: '/repo', filePath, baseRef, headRef });
      const view = render(<DiffRenderer {...request} />);

      await screen.findByText('Pump.step');
      expect(loadBinarySide).toHaveBeenLastCalledWith('/repo', request.newSide);
      const key = makeCacheKey('/repo', request.oldSide!, request.newSide!);
      expect(has3DDiffCacheKeyForTests(key)).toBe(false);
      view.unmount();
    }
  });

  it('removes entries whose serialized snapshots include working-tree sides', () => {
    const workingOldSide: DiffSide = {
      kind: 'working',
      absolutePath: '/repo/Models/Pump.step',
      path: 'Models/Pump.step',
    };
    const refNewSide: DiffSide = {
      kind: 'ref',
      ref: 'HEAD',
      path: 'Models/Pump.step',
    };
    const commitOldSide: DiffSide = {
      kind: 'ref',
      ref: 'deadbeef',
      path: 'Models/Valve.step',
    };
    const commitNewSide: DiffSide = {
      kind: 'ref',
      ref: 'abc1234',
      path: 'Models/Valve.step',
    };

    const workingKey = prime3DDiffCacheForTests('/repo', workingOldSide, refNewSide);
    const commitKey = prime3DDiffCacheForTests('/repo', commitOldSide, commitNewSide);

    expect(workingKey).toBe(makeCacheKey('/repo', workingOldSide, refNewSide));
    expect(commitKey).toBe(makeCacheKey('/repo', commitOldSide, commitNewSide));

    invalidateWorkingTree3DDiffCache();

    expect(has3DDiffCacheKeyForTests(workingKey)).toBe(false);
    expect(has3DDiffCacheKeyForTests(commitKey)).toBe(true);
  });

  it('removes only the specified file entries under serialized cache keys', () => {
    const targetOldSide: DiffSide = {
      kind: 'ref',
      ref: 'HEAD',
      path: 'Models/Pump.step',
    };
    const targetNewSide: DiffSide = {
      kind: 'working',
      absolutePath: '/repo/Models/Pump.step',
      path: 'Models/Pump.step',
    };
    const otherOldSide: DiffSide = {
      kind: 'ref',
      ref: 'HEAD',
      path: 'Models/Valve.step',
    };
    const otherNewSide: DiffSide = {
      kind: 'working',
      absolutePath: '/repo/Models/Valve.step',
      path: 'Models/Valve.step',
    };

    const targetKey = prime3DDiffCacheForTests('/repo', targetOldSide, targetNewSide);
    const otherKey = prime3DDiffCacheForTests('/repo', otherOldSide, otherNewSide);
    const foreignRepoKey = prime3DDiffCacheForTests(
      '/other-repo',
      targetOldSide,
      {
        kind: 'working',
        absolutePath: '/other-repo/Models/Pump.step',
        path: 'Models/Pump.step',
      },
    );

    expect(targetKey).toBe(makeCacheKey('/repo', targetOldSide, targetNewSide));

    invalidate3DDiffCacheForFile('/repo', 'Models/Pump.step');

    expect(has3DDiffCacheKeyForTests(targetKey)).toBe(false);
    expect(has3DDiffCacheKeyForTests(otherKey)).toBe(true);
    expect(has3DDiffCacheKeyForTests(foreignRepoKey)).toBe(true);
  });
});
