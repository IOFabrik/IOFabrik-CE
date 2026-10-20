import { describe, expect, it } from 'vitest';

import { computeGraphLayout } from './GitGraph';

describe('computeGraphLayout', () => {
  it('assigns a new color to a branch created from master', () => {
    const commits = [
      {
        hash: 'feature-tip',
        shortHash: 'feat2',
        message: 'Feature work 2',
        author: 'Tester',
        relativeDate: '1 hour ago',
        refs: ['refs/heads/feature/tank-logic'],
        parents: ['feature-base'],
      },
      {
        hash: 'feature-base',
        shortHash: 'feat1',
        message: 'Feature work 1',
        author: 'Tester',
        relativeDate: '2 hours ago',
        refs: [],
        parents: ['master-tip'],
      },
      {
        hash: 'master-tip',
        shortHash: 'main1',
        message: 'Master branch tip',
        author: 'Tester',
        relativeDate: '3 hours ago',
        refs: ['refs/heads/master'],
        parents: ['base'],
      },
      {
        hash: 'base',
        shortHash: 'base0',
        message: 'Shared history',
        author: 'Tester',
        relativeDate: '4 hours ago',
        refs: [],
        parents: [],
      },
    ];

    const { nodes } = computeGraphLayout(commits, 'master');

    const featureTip = nodes.find((node) => node.hash === 'feature-tip');
    const featureBase = nodes.find((node) => node.hash === 'feature-base');
    const masterTip = nodes.find((node) => node.hash === 'master-tip');
    const base = nodes.find((node) => node.hash === 'base');

    expect(featureTip).toBeDefined();
    expect(featureBase).toBeDefined();
    expect(masterTip).toBeDefined();
    expect(base).toBeDefined();

    expect(featureTip?.color).toBe(featureBase?.color);
    expect(featureTip?.color).not.toBe(masterTip?.color);
    expect(masterTip?.color).toBe(base?.color);
    expect(masterTip?.color).toBe('#3b82f6');
  });

  it('keeps linear master history on the primary color', () => {
    const commits = [
      {
        hash: 'master-head',
        shortHash: 'main2',
        message: 'Latest master commit',
        author: 'Tester',
        relativeDate: '1 hour ago',
        refs: ['refs/heads/master'],
        parents: ['master-parent'],
      },
      {
        hash: 'master-parent',
        shortHash: 'main1',
        message: 'Earlier master commit',
        author: 'Tester',
        relativeDate: '2 hours ago',
        refs: [],
        parents: [],
      },
    ];

    const { nodes } = computeGraphLayout(commits, 'master');

    expect(nodes.every((node) => node.color === '#3b82f6')).toBe(true);
  });

  it('does not reuse colors across visible branch refs', () => {
    const commits = [
      {
        hash: 'feature-a-head',
        shortHash: 'fa2',
        message: 'Feature A head',
        author: 'Tester',
        relativeDate: '1 hour ago',
        refs: ['refs/heads/feature/a'],
        parents: ['shared-base'],
      },
      {
        hash: 'feature-b-head',
        shortHash: 'fb2',
        message: 'Feature B head',
        author: 'Tester',
        relativeDate: '2 hours ago',
        refs: ['refs/heads/feature/b'],
        parents: ['shared-base'],
      },
      {
        hash: 'feature-c-head',
        shortHash: 'fc2',
        message: 'Feature C head',
        author: 'Tester',
        relativeDate: '3 hours ago',
        refs: ['refs/heads/feature/c'],
        parents: ['shared-base'],
      },
      {
        hash: 'main-head',
        shortHash: 'main2',
        message: 'Main head',
        author: 'Tester',
        relativeDate: '4 hours ago',
        refs: ['refs/heads/main'],
        parents: ['shared-base'],
      },
      {
        hash: 'shared-base',
        shortHash: 'base1',
        message: 'Shared base',
        author: 'Tester',
        relativeDate: '5 hours ago',
        refs: [],
        parents: [],
      },
    ];

    const { nodes } = computeGraphLayout(commits);

    const branchTipColors = nodes
      .filter((node) => node.refs.length > 0)
      .map((node) => node.color);

    expect(new Set(branchTipColors).size).toBe(branchTipColors.length);
  });
});
const commit = (hash: string, refs: string[], parents: string[] = []) => ({
  hash, shortHash: hash, message: hash, author: 'Tester', relativeDate: '1 hour ago', refs, parents,
});

describe('effective default emphasis', () => {
  const commits = [
    commit('decoy', ['refs/heads/main'], ['base']),
    commit('default', ['refs/heads/master', 'refs/heads/Release/2026', 'refs/remotes/origin/Release/2026'], ['base']),
    commit('case', ['refs/heads/release/2026'], ['base']),
    commit('base', []),
  ];
  it('prioritizes a custom default among other labels and preserves layout', () => {
    const known = computeGraphLayout(commits, 'Release/2026');
    const neutral = computeGraphLayout(commits);
    expect(known.nodes[1].color).toBe('#3b82f6');
    expect(known.nodes[0].color).not.toBe('#3b82f6');
    expect(known.nodes[2].color).not.toBe('#3b82f6');
    expect(known.nodes.map(({ hash, row, column }) => ({ hash, row, column })))
      .toEqual(neutral.nodes.map(({ hash, row, column }) => ({ hash, row, column })));
  });
  it('treats conventional names like any other ref when identity is unknown', () => {
    const conventional = computeGraphLayout([commit('tip', ['main']), commit('other', ['master'])]);
    const ordinary = computeGraphLayout([commit('tip', ['work']), commit('other', ['other'])]);
    expect(conventional.nodes.map(node => node.color)).toEqual(ordinary.nodes.map(node => node.color));
  });
  it('does not fabricate data or promote a tag/other remote for an absent default', () => {
    const loaded = [commit('tag', ['refs/tags/Release/2026']), commit('upstream', ['refs/remotes/upstream/Release/2026'])];
    const graph = computeGraphLayout(loaded, 'Release/2026');
    expect(graph).toEqual(computeGraphLayout(loaded));
    expect(graph.nodes).toHaveLength(2);
    expect(graph.connections).toHaveLength(0);
    expect(computeGraphLayout([], 'missing').nodes).toEqual([]);
  });
  it('preserves a local branch named origin/trunk and distinguishes it from a remote trunk', () => {
    const graph = computeGraphLayout([commit('local', ['refs/heads/origin/trunk']), commit('remote', ['refs/remotes/origin/trunk'])], 'origin/trunk');
    expect(graph.nodes[0].color).toBe('#3b82f6');
    expect(graph.nodes[1].color).not.toBe('#3b82f6');
  });
  it.each(['refs/tags/release', 'refs/remotes/upstream/release'])(
    'keeps the default branch named %s distinct from that full ref',
    (defaultBranch) => {
      const branch = commit('default', [`refs/heads/${defaultBranch}`]);
      const other = commit('other', [defaultBranch]);
      for (const commits of [[branch, other], [other, branch]]) {
        const { nodes } = computeGraphLayout(commits, defaultBranch);
        expect(nodes.find(node => node.hash === 'default')?.color).toBe('#3b82f6');
        expect(nodes.find(node => node.hash === 'other')?.color).not.toBe('#3b82f6');
      }
    },
  );
});
