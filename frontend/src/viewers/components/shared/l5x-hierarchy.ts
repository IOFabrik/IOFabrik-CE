import { buildModuleHierarchy, type ModuleHierarchyNode, type NormalizedController, type NormalizedModule, type NormalizedTag } from 'ladder-visualizer';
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

export function logicalNodes(programs: readonly { uid?: string; parentUid?: string; useAsFolder?: boolean }[], nodes: OrganizerNode[]): OrganizerNode[] {
  const unresolved = new Set<number>();
  const parents = programs.map((program, index) => {
    if (program.parentUid === undefined) return undefined;
    const matches = programs.flatMap((candidate, candidateIndex) => candidate.uid === program.parentUid ? [candidateIndex] : []);
    if (matches.length !== 1 || programs[matches[0]].useAsFolder === false) { unresolved.add(index); return undefined; }
    return matches[0];
  });
  return nestOrganizerNodes(nodes, parents, unresolved);
}

export function motionNodes(tags: NormalizedTag[]): OrganizerNode[] {
  const configuration = (tag: NormalizedTag, name: string) => tag.data?.flatMap(data => data.values)
    .filter(value => value.kind === 'configuration' && value.elementName === name) ?? [];
  const groups = tags.filter(tag => tag.dataType?.toUpperCase() === 'MOTION_GROUP' || configuration(tag, 'MotionGroupParameters').length);
  const axes = tags.filter(tag => typeof tag.dataType === 'string' && /^AXIS_|^COORDINATE_SYSTEM$/i.test(tag.dataType)
    || configuration(tag, 'AxisParameters').length || configuration(tag, 'CoordinateSystemParameters').length);
  const leaf = (tag: NormalizedTag): OrganizerNode => ({ key: JSON.stringify(['motion', tag.name, tags.filter(candidate => candidate.name === tag.name).length > 1 ? tags.indexOf(tag) : null]), label: tag.name,
    icon: 'tags', data: { type: 'tag', name: tag.name }, value: tag });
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
    const matches = unique.length === 1 ? groups.flatMap((group, index) => typeof group.name === 'string' && group.name.toLowerCase() === unique[0] ? [index] : []) : [];
    if (unique.length === 1 && unique[0] === '') ungrouped.push(leaf(tag));
    else if (matches.length === 1) nodes[matches[0]].children.push(leaf(tag));
    else unresolved.push({ ...leaf(tag), notice: unique.length ? 'The exported motion group could not be resolved.' : 'Motion group membership was not supplied.' });
  }
  return [...nodes, folder('ungrouped-axes', 'Ungrouped Axes', ungrouped, ungrouped.length ? undefined : 'No explicitly ungrouped axes in this export.'),
    ...(unresolved.length ? [folder('unresolved-axes', 'Unresolved Axes', unresolved)] : [])];
}

export function ioNodes(controller: NormalizedController): OrganizerNode[] {
  const moduleKey = (module: NormalizedModule) => JSON.stringify(['module', module.name,
    controller.modules.filter(candidate => candidate.name === module.name).length > 1 ? controller.modules.indexOf(module) : null]);
  const present = (node: ModuleHierarchyNode): OrganizerNode => {
    const children = node.children.map(present);
    if (node.kind === 'unresolved') return folder('unresolved', 'Unresolved relationships', children);
    const key = moduleKey(node.module);
    if (node.kind === 'bus') return { ...folder(`${key}:port:${node.port.id}`,
      `${node.port.type === 'PointIO' ? 'Point I/O' : 'Backplane'} (${node.port.busSize} slots)`, children), value: node.module, owner: controller };
    if (node.kind === 'buses') return { ...folder(`${key}:buses`, 'Backplanes', children), value: node.module, owner: controller };
    const module = node.module;
    return {
      key, label: `${module.slot !== undefined ? `[${module.slot}] ` : ''}${module.catalogNumber ? `${module.catalogNumber} ` : ''}${module.name === 'Local' && module.category === 'Processor' ? controller.name : module.name}`,
      icon: 'module', data: { type: 'metadata', target: { kind: 'module', name: module.name } }, value: module, owner: controller, children,
      ...(node.unresolved ? { notice: 'The exported parent could not be resolved. Inspect this entry for details.' } : {}),
    };
  };
  return buildModuleHierarchy(controller.modules).map(present);
}
