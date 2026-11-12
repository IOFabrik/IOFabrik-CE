import { describe, expect, it } from 'vitest';
import type { ExplodedPreviewIndex, ExplodedPreviewPropertyEntry } from 'ladder-visualizer';
import { buildPropertyPairs, propertyLabel } from './property-model';

const entry = (kind: ExplodedPreviewPropertyEntry['kind'], name: string, sourcePath = `${kind}/${name}.xml`): ExplodedPreviewPropertyEntry => ({ kind, name, sourcePath, attributes: { Name: name } });
const index = (propertyEntries: ExplodedPreviewPropertyEntry[] | undefined, available = true): ExplodedPreviewIndex => ({ available, propertyEntries,
  programs: [], aois: [], tasks: [], declarations: [], unscheduledPrograms: [], diagnostics: [] });

describe('selected property identities', () => {
  it('pairs controller definitions across logical name edits', () => {
    const previous = entry('controller', 'Before'), current = entry('controller', 'After');
    const pairs = buildPropertyPairs(index([previous]), index([current]));
    expect(pairs).toHaveLength(1);
    expect(pairs[0].previous).toBe(previous); expect(pairs[0].current).toBe(current);
    expect(propertyLabel(pairs[0])).toBe('Controller properties');
  });

  it('keeps same-named program, AOI, task and module definitions separate', () => {
    const entries = (['program', 'aoi', 'task', 'module'] as const).map(kind => entry(kind, 'Shared'));
    const pairs = buildPropertyPairs(index(entries), index(entries));
    expect(pairs).toHaveLength(4);
    expect(new Set(pairs.map(pair => pair.id)).size).toBe(4);
    expect(pairs.map(propertyLabel)).toEqual(['Program Shared properties', 'AOI Shared properties', 'Task Shared properties', 'Module Shared properties']);
  });

  it('retains exact names without inferring renames or case-insensitive identities', () => {
    const pairs = buildPropertyPairs(index([entry('program', 'Pump')]), index([entry('program', 'pump')]));
    expect(pairs).toHaveLength(2);
    expect(pairs.map(pair => [pair.previous?.name, pair.current?.name])).toEqual([['Pump', undefined], [undefined, 'pump']]);
  });

  it('pairs logical names while preserving renamed original paths', () => {
    const previous = entry('program', 'Pump', 'Old/Pump.xml'), current = entry('program', 'Pump', 'New/Pump.xml');
    const pairs = buildPropertyPairs(index([previous]), index([current]));
    expect(pairs).toHaveLength(1);
    expect(pairs[0].previous?.sourcePath).toBe('Old/Pump.xml'); expect(pairs[0].current?.sourcePath).toBe('New/Pump.xml');
  });

  it('marks unknown identity unavailable on its own side while retaining a healthy counterpart', () => {
    const previous = { ...entry('controller', 'Before'), attributes: {} }, current = entry('controller', 'After');
    const pairs = buildPropertyPairs(index([previous]), index([current]));
    expect(pairs[0].unavailablePrevious).toBe(true); expect(pairs[0].unavailableCurrent).toBe(false);
    expect(pairs[0].current).toBe(current);
  });

  it('keeps duplicate definitions unavailable instead of silently choosing one', () => {
    const first = entry('program', 'Pump', 'first.xml'), second = entry('program', 'Pump', 'second.xml');
    const pairs = buildPropertyPairs(index([first, second]), index([entry('program', 'Pump')]));
    expect(pairs).toHaveLength(2);
    expect(pairs.every(pair => pair.unavailablePrevious)).toBe(true);
    expect(pairs[0].unavailableCurrent).toBe(false);
  });

  it('does not accept multiple controllers as one property definition', () => {
    const pairs = buildPropertyPairs(index([entry('controller', 'One'), entry('controller', 'Two')]));
    expect(pairs).toHaveLength(2);
    expect(pairs.every(pair => pair.unavailablePrevious)).toBe(true);
  });

  it('does not fabricate entries for unavailable or older indexes', () => {
    expect(buildPropertyPairs(index(undefined), index(undefined))).toEqual([]);
    expect(buildPropertyPairs(index([entry('task', 'T')], false))).toEqual([]);
  });
});
