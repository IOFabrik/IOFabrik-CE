import { matchByKey, valuesEqual, type NormalizedDecoratedTagValue, type NormalizedTag, type NormalizedTagData } from 'ladder-visualizer';
import type { Declaration } from '../../file/l5x/DeclarationView';

type Tag = Declaration | NormalizedTag;
export interface TagPair {
  previous?: Tag;
  current?: Tag;
  collection?: string;
  previousUsage?: string;
  currentUsage?: string;
}
type Cells = Record<string, unknown>;
interface Node { cells: Cells; branch: boolean }
export interface TagChange {
  path: string;
  pair: TagPair;
  previous?: Cells;
  current?: Cells;
  fields: string[];
}

export function pairDeclarations(previous: readonly Tag[] = [], current: readonly Tag[] = []): TagPair[] {
  const matches = matchByKey([...previous], [...current], tag => tag.name);
  return [
    ...matches.matched.filter(({ oldItem, newItem }) => !valuesEqual(oldItem, newItem))
      .map(({ oldItem, newItem }) => ({ previous: oldItem, current: newItem })),
    ...matches.added.map(tag => ({ current: tag })),
    ...matches.removed.map(tag => ({ previous: tag })),
  ];
}

function snapshot(tag: Tag, usage?: string) {
  const nodes = new Map<string, Node>();
  function node(path: string) {
    let entry = nodes.get(path);
    if (!entry) {
      entry = { cells: {}, branch: false };
      nodes.set(path, entry);
    }
    return entry;
  }
  function child(parent: string, suffix: string) {
    node(parent).branch = true;
    return parent + suffix;
  }
  // Walk exported members and indices. Declared array extents alone do not supply values.
  function decorated(value: NormalizedDecoratedTagValue, parent: string) {
    const path = 'name' in value && value.name ? child(parent, '.' + value.name) : parent;
    const cells = node(path).cells;
    if ('dataType' in value && value.dataType !== undefined) cells.dataType = value.dataType;
    if ('radix' in value && value.radix !== undefined) cells.radix = value.radix;
    switch (value.kind) {
      case 'atomic':
        Object.assign(cells, { value: value.value, forceValue: value.forceValue });
        break;
      case 'structure':
        value.members.forEach(member => decorated(member, path));
        break;
      case 'array':
        cells.dimensions = value.dimensions;
        for (const element of value.elements) {
          const indexed = child(path, '[' + element.index.join(',') + ']');
          Object.assign(node(indexed).cells, { dataType: value.dataType, value: element.value, forceValue: element.forceValue });
          element.structures.forEach(structure => decorated(structure, indexed));
        }
        break;
      case 'configuration':
        for (const [name, attribute] of Object.entries(value.attributes)) {
          node(child(path, '.' + value.elementName + '.@' + name)).cells.value = attribute;
        }
        break;
      case 'alarm':
        Object.assign(cells, { alarmType: value.alarmType, alarmClass: value.alarmClass, hmiCommand: value.hmiCommand, messages: value.messages });
        for (const [name, parameter] of Object.entries(value.parameters)) node(child(path, '.' + name)).cells.value = parameter;
        break;
    }
  }
  function plain(value: unknown, path: string) {
    if (value !== null && typeof value === 'object') {
      for (const [key, member] of Object.entries(value)) {
        plain(member, child(path, Array.isArray(value) ? '[' + key + ']' : '.' + key));
      }
    } else node(path).cells.value = value;
  }

  const { name, comments, ...metadata } = tag;
  const root = node(name);
  const data: NormalizedTagData | NormalizedTagData[] | undefined = 'data' in tag ? tag.data : 'defaultData' in tag ? tag.defaultData : undefined;
  const representations = Array.isArray(data) ? data : data ? [data] : [];
  const values = representations.flatMap(rep => rep.values);
  const fallback = 'value' in tag ? tag.value : 'defaultValue' in tag ? tag.defaultValue : undefined;
  const raw = representations.filter(rep => rep.text !== undefined);
  if (values.length) {
    values.forEach(value => decorated(value, name));
  } else if (raw.length) {
    const primary = raw.find(rep => rep.format === 'String') ?? raw.find(rep => rep.format === 'L5K') ?? raw[0];
    root.cells.value = primary.text;
    root.cells.format = primary.format ?? 'Raw';
  } else {
    plain(fallback, name);
  }
  // The declaration is authoritative for its own type and style, even when the payload differs.
  for (const [key, value] of Object.entries(metadata)) {
    if (value !== undefined && !['data', 'defaultData', 'value', 'defaultValue', 'forceData'].includes(key)) root.cells[key] = value;
  }
  if (usage !== undefined) root.cells.usage = usage;
  if ('forceData' in tag && tag.forceData?.length) {
    root.cells.forceValue = tag.forceData.length === 1 ? tag.forceData[0].value : tag.forceData;
  }
  const hasChildren = nodes.size > 1;
  for (const comment of comments ?? []) {
    const operand = comment.operand ?? '';
    const path = operand ? child(name, /^[.\[]/.test(operand) ? operand : '.' + operand) : name;
    const cells = node(path).cells;
    cells.comments = [...(cells.comments as unknown[] ?? []), comment];
  }
  return { nodes, raw, hasChildren, unresolved: !values.length && (raw.length > 0 || fallback === undefined) };
}

export function tagChanges(pair: TagPair): TagChange[] {
  if (!pair.previous && !pair.current) return [];
  const before = pair.previous && snapshot(pair.previous, pair.previousUsage);
  const after = pair.current && snapshot(pair.current, pair.currentUsage);
  const name = (pair.current ?? pair.previous)!.name;
  const changes: TagChange[] = [];
  // A raw payload cannot prove that a member visible only on the other side was added or removed.
  const unresolved = before && after && ((before.unresolved && after.hasChildren) || (after.unresolved && before.hasChildren));
  const paths = unresolved ? [name] : new Set([...(after?.nodes.keys() ?? []), ...(before?.nodes.keys() ?? [])]);
  for (const path of paths) {
    const oldNode = before?.nodes.get(path);
    const newNode = after?.nodes.get(path);
    if ((!oldNode && newNode?.branch) || (!newNode && oldNode?.branch)) continue;
    const previous = oldNode?.cells;
    const current = newNode?.cells;
    if (unresolved) {
      if (previous && !before?.unresolved) previous.value = 'Structured data';
      if (current && !after?.unresolved) current.value = 'Structured data';
    }
    const fields = [...new Set([...Object.keys(previous ?? {}), ...Object.keys(current ?? {})])]
      .filter(key => !valuesEqual(previous?.[key], current?.[key]));
    if (fields.length || !previous || !current) changes.push({ path, pair, previous, current, fields });
  }
  // Alternative serializations often repeat decorated values. Show raw-only changes once.
  if (before && after && !valuesEqual(before.raw, after.raw) && !changes.some(change => change.path !== name || change.fields.includes('value'))) {
    let root = changes.find(change => change.path === name);
    if (!root) {
      root = { path: name, pair, previous: before.nodes.get(name)!.cells, current: after.nodes.get(name)!.cells, fields: [] };
      changes.push(root);
    }
    const rawText = (data: NormalizedTagData[]) => data.map(rep => (rep.format ?? 'Raw') + ': ' + rep.text);
    root.previous!.sourceData = rawText(before.raw);
    root.current!.sourceData = rawText(after.raw);
    root.fields.push('sourceData');
  }
  return changes;
}
