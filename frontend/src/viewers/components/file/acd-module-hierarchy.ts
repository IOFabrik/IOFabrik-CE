import { buildModuleHierarchy, type ExplodedPreviewIndex, type ExplodedPreviewPropertyEntry, type ModuleHierarchyNode } from 'ladder-visualizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';

/** Present the canonical hierarchy while keeping each selection on its captured physical definition. */
export function acdModuleNodes(index: ExplodedPreviewIndex,
  select: (entry: ExplodedPreviewPropertyEntry, node: OrganizerNode) => OrganizerNode): OrganizerNode[] {
  const entries = (index.propertyEntries ?? []).filter(entry => entry.kind === 'module');
  const byModule = new Map(entries.flatMap(entry => entry.moduleTopology ? [[entry.moduleTopology, entry] as const] : []));
  const folder = (key: string, label: string, children: OrganizerNode[]): OrganizerNode => ({ key, label, children, icon: 'folder', defaultExpanded: true });
  const present = (node: ModuleHierarchyNode): OrganizerNode => {
    const children = node.children.map(present);
    if (node.kind === 'unresolved') return folder('acd:unresolved-modules', 'Unresolved relationships', children);
    const entry = byModule.get(node.module)!;
    const key = JSON.stringify(['module', entry.sourcePath]);
    if (node.kind === 'bus') return folder(`${key}:port:${node.port.id}`,
      `${node.port.type === 'PointIO' ? 'Point I/O' : 'Backplane'} (${node.port.busSize} slots)`, children);
    if (node.kind === 'buses') return folder(`${key}:buses`, 'Backplanes', children);
    const module = node.module;
    return select(entry, {
      key, label: `${module.slot !== undefined ? `[${module.slot}] ` : ''}${module.catalogNumber ? `${module.catalogNumber} ` : ''}${module.name === 'Local' && module.category === 'Processor' ? index.controllerName ?? module.name : module.name}`,
      icon: 'module', children,
      ...(node.unresolved ? { notice: 'The exported parent could not be resolved. Inspect this entry for details.' } : {}),
    });
  };
  const unavailable = entries.filter(entry => !entry.moduleTopology).map(entry => select(entry, {
    key: JSON.stringify(['module', entry.sourcePath]), label: entry.name, icon: 'module',
    notice: 'Module relationships are unavailable. View the original to inspect the captured definition.',
  }));
  return [...buildModuleHierarchy([...byModule.keys()]).map(present),
    ...(unavailable.length ? [folder('acd:unavailable-modules', 'Unavailable module relationships', unavailable)] : [])];
}
