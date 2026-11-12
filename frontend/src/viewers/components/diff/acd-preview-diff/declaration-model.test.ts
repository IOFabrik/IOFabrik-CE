import { describe, expect, it } from 'vitest';
import type { ExplodedPreviewDeclaration, ExplodedPreviewIndex, ExplodedPreviewOwner } from 'ladder-visualizer';
import { buildDeclarationPairs, declarationLabel } from './declaration-model';

const owner = (kind: 'program' | 'aoi', name: string, sourcePath = `${kind}/${name}.xml`): ExplodedPreviewOwner =>
  ({ kind, name, sourcePath, routines: [] });
const declaration = (
  kind: ExplodedPreviewDeclaration['kind'], scope: ExplodedPreviewDeclaration['scope'], name: string,
  sourcePath: string, ownerPath?: string,
): ExplodedPreviewDeclaration => ({ kind, scope, name, sourcePath, ...(ownerPath ? { ownerPath } : {}), attributes: { Name: name } });
const index = (declarations: ExplodedPreviewDeclaration[], owners: ExplodedPreviewOwner[] = [], available = true): ExplodedPreviewIndex => ({
  available, declarations, programs: owners.filter(entry => entry.kind === 'program'), aois: owners.filter(entry => entry.kind === 'aoi'),
  tasks: [], unscheduledPrograms: [], diagnostics: [],
});

describe('selected declaration identities', () => {
  it('keeps same-named declarations distinct across controller, program, AOI and declaration kinds', () => {
    const program = owner('program', 'Shared'), aoi = owner('aoi', 'Shared');
    const entries = [
      declaration('tag', 'controller', 'Value', 'Tags/Value.xml'),
      declaration('tag', 'program', 'Value', 'Programs/Value.xml', program.sourcePath),
      declaration('parameter', 'program', 'Value', program.sourcePath, program.sourcePath),
      declaration('localTag', 'program', 'Value', program.sourcePath, program.sourcePath),
      declaration('parameter', 'aoi', 'Value', aoi.sourcePath, aoi.sourcePath),
      declaration('localTag', 'aoi', 'Value', aoi.sourcePath, aoi.sourcePath),
    ];
    const previous = index(entries, [program, aoi]);
    const pairs = buildDeclarationPairs(previous, index([...entries], [program, aoi]));
    expect(pairs).toHaveLength(entries.length);
    expect(new Set(pairs.map(pair => pair.id)).size).toBe(entries.length);
    expect(pairs.map(declarationLabel)).toEqual([
      'Controller / Tag Value', 'Program Shared / Tag Value', 'Program Shared / Parameter Value',
      'Program Shared / Local tag Value', 'AOI Shared / Parameter Value', 'AOI Shared / Local tag Value',
    ]);
    for (const [position, pair] of pairs.entries()) {
      expect(pair.previous).toBe(entries[position]);
      expect(pair.current).toBe(entries[position]);
      expect(pair.ambiguous).not.toBe(true);
    }
  });

  it('matches logical owner names across renamed physical owner and declaration files', () => {
    const previousOwner = owner('program', 'Pump', 'Old/Pump.xml');
    const currentOwner = owner('program', 'Pump', 'New/Pump.xml');
    const previous = declaration('parameter', 'program', 'Setpoint', previousOwner.sourcePath, previousOwner.sourcePath);
    const current = declaration('parameter', 'program', 'Setpoint', currentOwner.sourcePath, currentOwner.sourcePath);
    const pairs = buildDeclarationPairs(index([previous], [previousOwner]), index([current], [currentOwner]));
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ ownerName: 'Pump', previous, current });
    expect(pairs[0].ambiguous).not.toBe(true);
  });

  it('does not infer a rename when declaration names differ only by case', () => {
    const program = owner('program', 'Pump');
    const previous = declaration('tag', 'program', 'Value', 'old.xml', program.sourcePath);
    const current = declaration('tag', 'program', 'value', 'new.xml', program.sourcePath);
    const pairs = buildDeclarationPairs(index([previous], [program]), index([current], [program]));
    expect(pairs).toHaveLength(2);
    expect(pairs.map(pair => [pair.name, pair.previous, pair.current])).toEqual([
      ['Value', previous, undefined], ['value', undefined, current],
    ]);
  });

  it('keeps case-distinct owner names separate even when declaration names match', () => {
    const beforeOwner = owner('program', 'Pump'), afterOwner = owner('program', 'pump');
    const before = declaration('tag', 'program', 'Value', 'old.xml', beforeOwner.sourcePath);
    const after = declaration('tag', 'program', 'Value', 'new.xml', afterOwner.sourcePath);
    const pairs = buildDeclarationPairs(index([before], [beforeOwner]), index([after], [afterOwner]));
    expect(pairs.map(pair => [pair.ownerName, pair.previous?.sourcePath, pair.current?.sourcePath])).toEqual([
      ['Pump', 'old.xml', undefined], ['pump', undefined, 'new.xml'],
    ]);
  });

  it('retains duplicate declarations as ambiguous choices instead of silently matching one', () => {
    const program = owner('program', 'Pump');
    const first = declaration('tag', 'program', 'Value', 'first.xml', program.sourcePath);
    const second = declaration('tag', 'program', 'Value', 'second.xml', program.sourcePath);
    const pairs = buildDeclarationPairs(index([first, second], [program]));
    expect(pairs).toHaveLength(2);
    expect(pairs.every(pair => pair.ambiguous)).toBe(true);
    expect(pairs.map(pair => pair.previous)).toEqual([first, second]);
    expect(new Set(pairs.map(pair => pair.id)).size).toBe(2);
  });

  it('marks duplicate logical owners and ambiguous owner metadata unavailable for pairing', () => {
    const firstOwner = owner('program', 'Pump', 'first-owner.xml');
    const secondOwner = owner('program', 'Pump', 'second-owner.xml');
    const first = declaration('localTag', 'program', 'State', firstOwner.sourcePath, firstOwner.sourcePath);
    const second = declaration('localTag', 'program', 'State', secondOwner.sourcePath, secondOwner.sourcePath);
    const duplicateNames = buildDeclarationPairs(index([first, second], [firstOwner, secondOwner]));
    expect(duplicateNames).toHaveLength(2);
    expect(duplicateNames.every(pair => pair.ambiguous)).toBe(true);

    const ambiguousPath = buildDeclarationPairs(index([first], [firstOwner, { ...firstOwner, name: 'Other' }]));
    expect(ambiguousPath).toHaveLength(1);
    expect(ambiguousPath[0].ambiguous).toBe(true);
    expect(ambiguousPath[0].ownerName).toBeUndefined();
  });

  it('does not use a declaration inventory from an unavailable index', () => {
    const entry = declaration('tag', 'controller', 'Value', 'Tags/Value.xml');
    expect(buildDeclarationPairs(index([entry], [], false), index([entry], [], false))).toEqual([]);
    const pairs = buildDeclarationPairs(index([entry], [], false), index([entry]));
    expect(pairs).toHaveLength(1);
    expect(pairs[0].previous).toBeUndefined();
    expect(pairs[0].current).toBe(entry);
  });

  it('does not pair declarations from duplicate logical owner names when only one owner exports that declaration', () => {
    const first = owner('program', 'Pump', 'first.xml'), second = owner('program', 'Pump', 'second.xml');
    const before = declaration('localTag', 'program', 'State', first.sourcePath, first.sourcePath);
    const after = declaration('localTag', 'program', 'State', second.sourcePath, second.sourcePath);
    const pairs = buildDeclarationPairs(index([before], [first, second]), index([after], [first, second]));
    expect(pairs.every(pair => pair.ambiguous)).toBe(true);
  });
});
