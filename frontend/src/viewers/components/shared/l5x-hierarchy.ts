import type { NormalizedController, NormalizedTag } from 'ladder-visualizer';
import type { OrganizerNode } from './l5x-organizer-model';

const folder = (key: string, label: string, children: OrganizerNode[], notice?: string): OrganizerNode =>
  ({ key, label, children, icon: 'folder', defaultExpanded: true, notice });

/** Resolve only unambiguous acyclic parents. Every unresolved entity remains reachable. */
export function nestOrganizerNodes(nodes: OrganizerNode[], parents: Array<number | undefined>, unresolved: Set<number>): OrganizerNode[] {
  const safe = parents.map((parent, index) => {
    const seen = new Set([index]);
    let cursor = parent;
    while (cursor !== undefined) {
      if (seen.has(cursor)) { unresolved.add(index); return undefined; }
      seen.add(cursor);
      cursor = parents[cursor];
    }
    return parent;
  });
  const copies = nodes.map(node => ({ ...node, children: [...(node.children ?? [])] }));
  const roots: OrganizerNode[] = [];
  const orphans: OrganizerNode[] = [];
  copies.forEach((node, index) => {
    if (unresolved.has(index)) orphans.push({ ...node, notice: 'The exported parent could not be resolved. Inspect this entry for details.' });
    else if (safe[index] !== undefined) copies[safe[index]!].children.push(node);
    else roots.push(node);
  });
  if (orphans.length) roots.push(folder('unresolved', 'Unresolved relationships', orphans));
  return roots;
}

export function logicalNodes(controller: NormalizedController, programs: OrganizerNode[]): OrganizerNode[] {
  const unresolved = new Set<number>();
  const parents = controller.programs.map((program, index) => {
    if (program.parentUid === undefined) return undefined;
    const matches = controller.programs.flatMap((candidate, candidateIndex) => candidate.uid === program.parentUid ? [candidateIndex] : []);
    if (matches.length !== 1 || controller.programs[matches[0]].useAsFolder === false) { unresolved.add(index); return undefined; }
    return matches[0];
  });
  return nestOrganizerNodes(programs, parents, unresolved);
}

export function motionNodes(tags: NormalizedTag[]): OrganizerNode[] {
  const configuration = (tag: NormalizedTag, name: string) => tag.data?.flatMap(data => data.values)
    .filter(value => value.kind === 'configuration' && value.elementName === name) ?? [];
  const groups = tags.filter(tag => tag.dataType.toUpperCase() === 'MOTION_GROUP' || configuration(tag, 'MotionGroupParameters').length);
  const axes = tags.filter(tag => /^AXIS_|^COORDINATE_SYSTEM$/i.test(tag.dataType)
    || configuration(tag, 'AxisParameters').length || configuration(tag, 'CoordinateSystemParameters').length);
  const leaf = (tag: NormalizedTag): OrganizerNode => ({ key: JSON.stringify(['motion', tag.name, tags.filter(candidate => candidate.name === tag.name).length > 1 ? tags.indexOf(tag) : null]), label: tag.name,
    icon: 'tags', data: { type: 'tag', name: tag.name } });
  const nodes = groups.map(tag => ({ ...leaf(tag), children: [] as OrganizerNode[] }));
  const ungrouped: OrganizerNode[] = [];
  const unresolved: OrganizerNode[] = [];
  for (const tag of axes) {
    const references = [...configuration(tag, 'AxisParameters'), ...configuration(tag, 'CoordinateSystemParameters')]
      .flatMap(value => {
        const reference = value.kind === 'configuration' ? value.attributes[value.elementName === 'CoordinateSystemParameters' ? 'MotionGroupInstance' : 'MotionGroup'] : undefined;
        return reference === undefined ? [] : [reference.trim().toLowerCase()];
      });
    const unique = [...new Set(references)];
    const matches = unique.length === 1 ? groups.flatMap((group, index) => group.name.toLowerCase() === unique[0] ? [index] : []) : [];
    if (unique.length === 1 && unique[0] === '') ungrouped.push(leaf(tag));
    else if (matches.length === 1) nodes[matches[0]].children.push(leaf(tag));
    else unresolved.push({ ...leaf(tag), notice: unique.length ? 'The exported motion group could not be resolved.' : 'Motion group membership was not supplied.' });
  }
  return [...nodes, folder('ungrouped-axes', 'Ungrouped Axes', ungrouped, ungrouped.length ? undefined : 'No explicitly ungrouped axes in this export.'),
    ...(unresolved.length ? [folder('unresolved-axes', 'Unresolved Axes', unresolved)] : [])];
}

export function ioNodes(controller: NormalizedController): OrganizerNode[] {
  const modules = controller.modules;
  const unresolved = new Set<number>();
  const parents = modules.map((module, index) => {
    if (!module.parentModuleName) return undefined;
    const matches = modules.flatMap((parent, parentIndex) => parent.name === module.parentModuleName ? [parentIndex] : []);
    // Rockwell's local processor points to its own chassis port.
    if (matches.length === 1 && matches[0] === index && module.category === 'Processor'
      && module.ports.some(port => port.busSize !== undefined && port.id === module.parentPortId)) return undefined;
    if (matches.length !== 1) { unresolved.add(index); return undefined; }
    return matches[0];
  });
  const nodes: OrganizerNode[] = modules.map((module, index) => ({
    key: JSON.stringify(['module', module.name, modules.filter(candidate => candidate.name === module.name).length > 1 ? index : null]),
    label: `${module.slot !== undefined ? `[${module.slot}] ` : ''}${module.catalogNumber ? `${module.catalogNumber} ` : ''}${module.name === 'Local' && module.category === 'Processor' ? controller.name : module.name}`,
    icon: 'module', data: { type: 'metadata', target: { kind: 'module', name: module.name } },
  }));
  const nested = nestOrganizerNodes(nodes, parents, unresolved);
  const byKey = new Map(modules.map((module, index) => [nodes[index].key, module]));
  const withPorts = (node: OrganizerNode): OrganizerNode => {
    const children = node.children?.map(withPorts) ?? [];
    const module = byKey.get(node.key);
    const buses = module?.ports.filter(port => port.busSize !== undefined && ['ICP', 'Backplane', 'PointIO'].includes(port.type)) ?? [];
    if (!module || !buses.length) return { ...node, children };
    const rest = [...children];
    const ports = buses.map(port => {
      const members = rest.filter(child => byKey.get(child.key)?.parentPortId === port.id);
      for (const child of members) rest.splice(rest.indexOf(child), 1);
      members.sort((left, right) => (byKey.get(left.key)?.slot ?? Infinity) - (byKey.get(right.key)?.slot ?? Infinity));
      const label = `${port.type === 'PointIO' ? 'Point I/O' : 'Backplane'} (${port.busSize} slots)`;
      return folder(`${node.key}:port:${port.id}`, label, members);
    });
    const ownBus = ports[buses.findIndex(port => port.id === module.parentPortId)];
    if (module.category === 'Processor' && module.parentModuleName === module.name && ownBus && !unresolved.has(modules.indexOf(module))) {
      ownBus.children!.unshift({ ...node, children: rest });
      ownBus.children!.sort((left, right) => (byKey.get(left.key)?.slot ?? Infinity) - (byKey.get(right.key)?.slot ?? Infinity));
      return ports.length === 1 ? ownBus : folder(`${node.key}:buses`, 'Backplanes', ports);
    }
    return { ...node, children: [...rest, ...ports] };
  };
  return nested.map(withPorts);
}
