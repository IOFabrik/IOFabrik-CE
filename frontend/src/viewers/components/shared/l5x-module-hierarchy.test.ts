import type { NormalizedModule } from 'ladder-visualizer';
import { describe, expect, it } from 'vitest';
import { ioNodes } from './l5x-hierarchy';
import { navigationDocument } from './l5x-navigation.test-support';

const module = (name: string, extra: Partial<NormalizedModule> = {}): NormalizedModule => ({
  id: 0, name, inhibited: false, majorFault: false, safetyEnabled: false, ports: [], connections: [], ...extra,
});

describe('canonical module presentation', () => {
  it('keeps exported buses, numeric slot order, invalid-port children, and Point I/O', () => {
    const { controller } = navigationDocument();
    controller.modules = [
      module('Adapter', { ports: [{ id: 1, type: 'Backplane', address: '0', upstream: false, busSize: 17 }, { id: 2, type: 'PointIO', address: '0', upstream: false, busSize: 4 }] }),
      module('Slot10', { parentModuleName: 'Adapter', parentPortId: 1, slot: 10 }),
      module('Slot2', { parentModuleName: 'Adapter', parentPortId: 1, slot: 2 }),
      module('Point', { parentModuleName: 'Adapter', parentPortId: 2, slot: 1 }),
      module('UnknownPort', { parentModuleName: 'Adapter', parentPortId: 99 }),
    ];
    const tree = ioNodes(controller);
    expect(tree[0].label).toBe('Adapter');
    expect(tree[0].children?.map(node => [node.label, node.children?.map(child => child.label)])).toEqual([
      ['UnknownPort', []], ['Backplane (17 slots)', ['[2] Slot2', '[10] Slot10']], ['Point I/O (4 slots)', ['[1] Point']],
    ]);
  });

  it('keeps missing and ambiguous parents reachable without fabricating buses', () => {
    const { controller } = navigationDocument();
    controller.modules = [module('Same'), module('Same'), module('Ambiguous', { parentModuleName: 'Same' }),
      module('Missing', { parentModuleName: 'Absent' }), module('NoBus', { ports: [{ id: 1, type: 'Backplane', address: '0', upstream: false }] })];
    const tree = ioNodes(controller);
    expect(tree.map(node => node.label)).toEqual(['Same', 'Same', 'NoBus', 'Unresolved relationships']);
    expect(tree[tree.length - 1]?.children?.map(node => node.label)).toEqual(['Ambiguous', 'Missing']);
    expect(new Set(tree.map(node => node.key)).size).toBe(tree.length);
  });
});
