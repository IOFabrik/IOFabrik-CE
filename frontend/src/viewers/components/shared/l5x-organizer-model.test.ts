import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildOrganizerTree, type OrganizerNode } from './l5x-organizer-model';
import { navigationDocument, navigationSource } from './l5x-navigation.test-support';
import { ioNodes, logicalNodes } from './l5x-hierarchy';

const flatten = (nodes: OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);

describe('Studio 5000 organizer hierarchy', () => {
  it.each(['navigation', 'aoi-v35'])('keeps tag and parameter collections as selectable leaves for %s', fixture => {
    const source = fixture === 'navigation' ? navigationSource()
      : readFileSync('src/viewers/components/shared/__fixtures__/l5x/aoi-v35.L5X', 'utf8');
    const { controller, document } = navigationDocument(source);
    const nodes = flatten(buildOrganizerTree(controller, undefined, document));
    const kinds = new Set(['controller-tags', 'program-declarations', 'aoi-parameters', 'aoi-local-tags']);
    const collections = nodes.filter(node => node.data && kinds.has(node.data.type));
    expect(collections.length).toBeGreaterThan(0);
    expect(collections.every(node => !node.children?.length)).toBe(true);
  });

  it('matches section order and program children while keeping Trends a folder only', () => {
    const { controller, document } = navigationDocument();
    const tree = buildOrganizerTree(controller, undefined, document);
    expect(tree.map(node => node.label)).toEqual(['Controller Navigation', 'Tasks', 'Motion Groups', 'Assets', 'Logical Model', 'I/O Configuration']);
    expect(tree[3].children?.map(node => node.label)).toEqual(['Add-On Instructions', 'Data Types', 'Trends']);
    const program = tree[1].children![0].children![0];
    expect(program.label).toBe('MainProgram');
    expect(program.children?.map(node => node.label)).toEqual(['Parameters and Local Tags', 'a1_MainRoutine']);
    const trends = tree[3].children![2];
    expect(trends.data).toBeUndefined();
    expect(trends.children?.[0].data).toMatchObject({ type: 'trend', name: 'Speed' });
  });

  it('uses exported motion membership and separates unavailable membership from explicitly ungrouped axes', () => {
    const { controller } = navigationDocument();
    const motion = buildOrganizerTree(controller)[2];
    expect(motion.children?.map(node => [node.label, node.children?.map(child => child.label)])).toEqual([
      ['MotionGroup', ['AxisX']], ['Ungrouped Axes', ['FreeAxis']], ['Unresolved Axes', ['UnknownAxis']],
    ]);
  });

  it('uses program UIDs for Logical Model and keeps cycles and missing parents reachable', () => {
    const { controller } = navigationDocument();
    const programs = buildOrganizerTree(controller)[4].children!;
    expect(programs[0].label).toBe('Folder');
    expect(programs[0].children?.some(node => node.label === 'MainProgram')).toBe(true);
    controller.programs[0].parentUid = '20';
    controller.programs[1].useAsFolder = true;
    const cycles = logicalNodes(controller.programs, controller.programs.map(program => ({ key: program.name, label: program.name, icon: 'program' })));
    expect(cycles[0].label).toBe('Unresolved relationships');
    expect(cycles[0].children).toHaveLength(2);
    controller.programs[1].parentUid = 'missing';
    expect(flatten(logicalNodes(controller.programs, controller.programs.map(program => ({ key: program.name, label: program.name, icon: 'program' })))).filter(node => node.icon === 'program')).toHaveLength(2);
  });

  it('resolves coordinate systems using their exported MotionGroupInstance', () => {
    const source = navigationSource().replace('DataType="AXIS_VIRTUAL"', 'DataType="coordinate_system"')
      .replace('Format="Axis"><AxisParameters MotionGroup="MotionGroup"', 'Format="CoordinateSystem"><CoordinateSystemParameters MotionGroupInstance=" motiongroup "');
    const { controller } = navigationDocument(source);
    expect(buildOrganizerTree(controller)[2].children?.[0].children?.map(node => node.label)).toContain('AxisX');
  });

  it('builds the exported backplane with controller and module slots and retains orphan modules', () => {
    const { controller } = navigationDocument();
    const io = ioNodes(controller);
    expect(io[0].label).toBe('Backplane (17 slots)');
    expect(io[0].children?.map(node => node.label)).toEqual(['[0] 1756-L73 Navigation', '[2] 1756-IB16 InputCard']);
    controller.modules[1].parentModuleName = 'Missing';
    expect(ioNodes(controller).find(node => node.label === 'Unresolved relationships')?.children?.[0].label).toContain('InputCard');
  });

  it('keeps the canonical bus owner original while its processor remains a bus child at slot zero', () => {
    const { controller } = navigationDocument();
    const io = ioNodes(controller);
    expect(io[0].value).toBe(controller.modules[0]);
    expect(io[0].children?.find(node => node.value === controller.modules[0])?.label).toMatch(/^\[0\]/);
  });

  it('uses the declared UDT original when catalog provenance has copied its metadata', () => {
    const { controller, document } = navigationDocument(navigationSource().replace('<DataTypes/>', '<DataTypes><DataType Name="T" Family="NoFamily" Class="User"><Members><Member Name="Value" DataType="DINT" Dimension="0"/></Members></DataType></DataTypes>')
      .replace('Name="MotionGroup" DataType="MOTION_GROUP"', 'Name="MotionGroup" DataType="T"'));
    const declared = controller.dataTypes[0];
    expect(controller.dataTypeCatalog?.find(type => type.name === 'T')).not.toBe(declared);
    const node = flatten(buildOrganizerTree(controller, undefined, document)).find(node => node.data?.type === 'data-type' && node.data.dataTypeName === 'T');
    expect(node?.value).toBe(declared);
  });

  it('distinguishes absent collections from exported empty collections', () => {
    const { controller, document } = navigationDocument();
    const tree = buildOrganizerTree(controller, undefined, document);
    expect(tree[3].children![0].notice).toBe('No entries in this export.');
    document.sourceElements = document.sourceElements?.filter(element => element.name !== 'AddOnInstructionDefinitions');
    expect(buildOrganizerTree(controller, undefined, document)[3].children![0].notice).toBe('Not included in this export.');
    document.sourceElements = document.sourceElements?.filter(element => element.name !== 'Tasks');
    expect(buildOrganizerTree(controller, undefined, document)[1].notice).toBe('Not included in this export.');
  });

  it('retains cyclic I/O references and does not guess a processor backplane from an unresolved port', () => {
    const { controller } = navigationDocument();
    controller.modules[0].parentPortId = 99;
    expect(ioNodes(controller)[0].label).toBe('Unresolved relationships');
    controller.modules[0].parentModuleName = 'InputCard';
    const tree = ioNodes(controller);
    expect(tree[0].label).toBe('Unresolved relationships');
    expect(flatten(tree).filter(node => node.data?.type === 'metadata')).toHaveLength(2);
  });

  it.each(['program-rll-v35', 'routine-rll-v35', 'rung-rll-v35', 'datatype-v35', 'aoi-v35', 'module-v35', 'tags-v35'])(
    'focuses %s on its target instead of empty full-project sections', fixture => {
      const { controller, document } = navigationDocument(readFileSync(`src/viewers/components/shared/__fixtures__/l5x/${fixture}.L5X`, 'utf8'));
      const tree = buildOrganizerTree(controller, undefined, document);
      expect(tree.length).toBeGreaterThan(0);
      expect(tree.some(node => node.key === 'motion-groups')).toBe(false);
      expect(flatten(tree).some(node => !!node.data)).toBe(true);
    });

  it.each(['Routine', 'Rung'])('keeps AOI-owned %s export targets reachable', targetType => {
    const source = readFileSync('src/viewers/components/shared/__fixtures__/l5x/aoi-v35.L5X', 'utf8')
      .replace('TargetName="FixtureAOI" TargetType="AddOnInstructionDefinition"', `TargetName="Logic" TargetType="${targetType}"`)
      .replace('<Routine Name="Logic"', '<Routine Use="Target" Name="Logic"')
      .replace('<Rung Number="0"', '<Rung Use="Target" Number="0"');
    const { controller, document } = navigationDocument(source);
    const nodes = flatten(buildOrganizerTree(controller, undefined, document));
    expect(nodes.filter(node => node.data?.type === 'aoi-routine').map(node => node.label)).toEqual(['Logic']);
    expect(nodes.some(node => node.key === 'motion-groups')).toBe(false);
  });
});

it('keeps an unnamed motion group original separate from unresolved named references', () => {
  const { controller, document } = navigationDocument(navigationSource().replace('Name="MotionGroup" DataType="MOTION_GROUP"', 'DataType="MOTION_GROUP"'));
  const group = controller.tags.find(tag => tag.dataType === 'MOTION_GROUP')!;
  expect(group.name).toBeUndefined();
  const motion = buildOrganizerTree(controller, undefined, document).find(node => node.label === 'Motion Groups')!;
  expect(motion.children!.find(node => node.value === group)?.label).toMatch(/^Unnamed entry/);
  const unresolved = motion.children!.find(node => node.label === 'Unresolved Axes')!;
  expect(unresolved.children!.some(node => node.value === controller.tags.find(tag => tag.name === 'AxisX'))).toBe(true);
});
