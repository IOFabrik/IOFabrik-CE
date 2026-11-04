import { matchByKey, valuesEqual, type NormalizedDecoratedTagValue, type NormalizedTag, type NormalizedTagData, type NormalizedTagComment } from 'ladder-visualizer';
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
      case 'alarm': {
        const element = { analog: 'AlarmAnalogParameters', digital: 'AlarmDigitalParameters', config: 'AlarmConfig' }[value.alarmType];
        const alarm = child(path, '.' + element);
        node(alarm);
        for (const [name, parameter] of Object.entries(value.parameters)) node(child(alarm, '.@' + name)).cells.value = parameter;
        if (value.alarmClass !== undefined) node(child(alarm, '.AlarmClass')).cells.value = value.alarmClass;
        if (value.hmiCommand !== undefined) node(child(alarm, '.HMICmd')).cells.value = value.hmiCommand;
        const occurrences = new Map<string, number>();
        for (const message of value.messages ?? []) {
          const key = JSON.stringify([message.id, message.type, message.language]);
          const occurrence = (occurrences.get(key) ?? 0) + 1;
          occurrences.set(key, occurrence);
          const suffix = '.Messages' + key + (occurrence === 1 ? '' : '#' + occurrence);
          node(child(alarm, suffix)).cells.value = message.text;
        }
        break;
      }
    }
  }
  function plain(value: unknown, path: string) {
    if (value !== null && typeof value === 'object') {
      node(path);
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
  const primary = values.length ? undefined : raw.find(rep => rep.format === 'String') ?? raw.find(rep => rep.format === 'L5K') ?? raw[0];
  if (values.length) {
    values.forEach(value => decorated(value, name));
  } else if (primary) {
    root.cells.value = primary.text;
    root.cells.format = primary.format ?? 'Raw';
    root.cells.length = primary.length;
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
    if (tag.forceData.length === 1) root.cells.forceFormat = tag.forceData[0].format;
  }
  const annotations = new Map<string, NormalizedTagComment[]>();
  for (const comment of comments ?? []) {
    const operand = comment.operand ?? '';
    const path = operand && !/^[.\[]/.test(operand) ? name + '.' + operand : name + operand;
    const entries = annotations.get(path) ?? [];
    entries.push(comment);
    annotations.set(path, entries);
  }
  const secondary = raw.filter(rep => rep !== primary).map(({ format, length, text }) => ({ format, length, text }));
  const headers = representations.filter(rep => rep.text === undefined).map(({ format, length }) => ({ format, length }));
  return { nodes, annotations, secondary, headers, values, unresolved: !values.length && (primary !== undefined || fallback === undefined) };
}

export function tagChanges(pair: TagPair): TagChange[] {
  if (!pair.previous && !pair.current) return [];
  const before = pair.previous && snapshot(pair.previous, pair.previousUsage);
  const after = pair.current && snapshot(pair.current, pair.currentUsage);
  const name = (pair.current ?? pair.previous)!.name;
  const changes: TagChange[] = [];
  if (before && after && !valuesEqual(before.headers, after.headers)) {
    before.nodes.get(name)!.cells.representations = before.headers;
    after.nodes.get(name)!.cells.representations = after.headers;
  }
  // A raw payload cannot prove that a member visible only on the other side was added or removed.
  const unresolved = before && after && ((before.unresolved && after.nodes.size > 1) || (after.unresolved && before.nodes.size > 1));
  const paths = new Set([
    ...(unresolved ? [name] : [...(after?.nodes.keys() ?? []), ...(before?.nodes.keys() ?? [])]),
    ...(after?.annotations.keys() ?? []), ...(before?.annotations.keys() ?? []),
  ]);
  const cellsAt = (side: typeof before, path: string) => {
    if (!side) return undefined;
    const payload = unresolved && path !== name ? undefined : side.nodes.get(path)?.cells;
    const comments = side.annotations.get(path);
    if (!payload && !comments) return undefined;
    const cells = { ...payload };
    if (comments) cells.comments = comments;
    if (unresolved && path === name && !side.unresolved) cells.value = 'Structured data';
    return cells;
  };
  for (const path of paths) {
    const previous = cellsAt(before, path);
    const current = cellsAt(after, path);
    if ((!previous && after?.nodes.get(path)?.branch) || (!current && before?.nodes.get(path)?.branch)) continue;
    const fields = [...new Set([...Object.keys(previous ?? {}), ...Object.keys(current ?? {})])]
      .filter(key => !valuesEqual(previous?.[key], current?.[key]));
    if (fields.length || !previous || !current) changes.push({ path, pair, previous, current, fields });
  }
  // A raw mirror often repeats a decorated edit. Independent changes to secondary
  // representations still matter when only a comment or declaration field changed.
  if (before && after && !valuesEqual(before.secondary, after.secondary) && valuesEqual(before.values, after.values)) {
    let root = changes.find(change => change.path === name);
    if (!root) {
      root = { path: name, pair, previous: cellsAt(before, name)!, current: cellsAt(after, name)!, fields: [] };
      changes.push(root);
    }
    root.previous!.sourceData = before.secondary;
    root.current!.sourceData = after.secondary;
    root.fields.push('sourceData');
  }
  return changes;
}
