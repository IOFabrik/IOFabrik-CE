import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  diffDocuments, indexExplodedPreview, prepareBoundedPreviewComparison, type BoundedPreviewComparison, type BoundedPreviewDetail,
  type BoundedPreviewItem, type BoundedPreviewRevisionInput, type DocumentRevisionInput, type GitPreviewFileChange,
  type VerifiedExplodedPreviewSource,
} from 'ladder-visualizer';
import { useLayout } from '../../../context/LayoutContext';
import LoadingState from '../../../shared/ui/LoadingState';
import { Button } from '../../../shared/ui/button';
import ACDSelectedContent from '../file/ACDSelectedContent';
import ACDSelectedRoutine from '../file/ACDSelectedRoutine';
import { acdBrowseEntry, buildACDOrganizer } from '../file/acd-organizer';
import { L5XNavigationTree } from '../shared/L5XEntityNavigator';
import L5XProjectOrganizer from '../shared/L5XProjectOrganizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';
import { ACDBoundedDetails } from './ACDBoundedDetails';
import { ACDIndexedCollection } from './ACDIndexedCollection';
import { buildBoundedCapturedACDNavigation, type IndexedACDSelection } from './bounded-acd-comparison';
import { L5XDiffNavigator } from './l5x-layout-diff/L5XDiffNavigator';
import { buildL5XComparisonView, RenderEntityDetails } from './l5x-layout-diff/L5XLayoutDiffViewer';
import type { L5XDiffNavigationEntity } from './l5x-layout-diff/types';

export type ReviewPlcRevision = { state: 'present'; content?: string; previewFiles?: Readonly<Record<string, string>> }
  | { state: 'absent' | 'unavailable' };

export interface ReviewPlcPair {
  id: string;
  label: string;
  before: ReviewPlcRevision;
  after: ReviewPlcRevision;
  showResult?: boolean;
  failureMessage?: string;
  allowRaw?: boolean;
}

type SelectEntry = (id: string) => void;
type EntryDetails = (isDarkMode: boolean, select: SelectEntry, showRaw: (() => void) | undefined, reportUnavailable: (unavailable: boolean) => void) => ReactNode;

interface PreparedPair {
  tree: OrganizerNode[];
  entries: Map<string, EntryDetails>;
  dispose?: () => void;
}

interface Preparation {
  comparisons: readonly ReviewPlcPair[];
  controller: AbortController;
  sources: Map<ReviewPlcRevision, VerifiedExplodedPreviewSource>;
  opened: PreparedPair[];
  retrying: Set<number>;
  views?: (PreparedPair | undefined)[];
}

function rewriteSelectionIds(nodes: OrganizerNode[], ids: ReadonlyMap<string, string>): OrganizerNode[] {
  return nodes.map(node => {
    const selectionId = node.selectionId ? ids.get(node.selectionId) : undefined;
    return { ...node, key: selectionId ? JSON.stringify([selectionId, node.label]) : node.key,
      selectionId, children: node.children && rewriteSelectionIds(node.children, ids) };
  });
}

function combineTrees(left: OrganizerNode[], right: OrganizerNode[]): OrganizerNode[] {
  const nodes = new Map(left.map(node => [node.key, node]));
  for (const node of right) {
    const previous = nodes.get(node.key);
    nodes.set(node.key, previous ? { ...previous, change: previous.change ?? node.change,
      children: combineTrees(previous.children ?? [], node.children ?? []) } : node);
  }
  return [...nodes.values()];
}

function l5xInput(revision: ReviewPlcRevision): DocumentRevisionInput {
  if (revision.state === 'absent') return { state: 'absent' };
  return revision.state === 'present' && revision.content !== undefined ? { state: 'present', source: revision.content }
    : { state: 'unavailable', reason: 'The captured L5X revision is unavailable.' };
}

function l5xSelectionKey(entity: L5XDiffNavigationEntity, pairId: string): string {
  const selection = entity.oldSelection ?? entity.newSelection;
  const data = selection?.data;
  const view = data?.type === 'metadata' ? data.target.kind : data?.type === 'data-type' ? data.view : undefined;
  return JSON.stringify([entity.oldSelection?.sourcePath ? 'base' : pairId, selection?.sourcePath ?? entity.tab.id, data?.type, view]);
}

function prepareL5X(pair: ReviewPlcPair): PreparedPair | undefined {
  const before = l5xInput(pair.before);
  const after = l5xInput(pair.after);
  if (before.state === 'unavailable' || after.state === 'unavailable') return;
  const { bundle, viewModel } = buildL5XComparisonView(diffDocuments(before, after));
  if (!viewModel) return;
  const ids = new Map(Object.values(viewModel.entitiesByTabId).map(entity => [entity.tab.id, l5xSelectionKey(entity, pair.id)]));
  const entries = new Map<string, EntryDetails>();
  for (const entity of Object.values(viewModel.entitiesByTabId)) {
    entries.set(ids.get(entity.tab.id)!, (isDarkMode, select) => <RenderEntityDetails entity={entity} isDarkMode={isDarkMode}
      oldDocument={bundle.oldDocument?.data} newDocument={bundle.newDocument?.data}
      onOpen={(data, _title, original, side) => {
        if (!original) return;
        const candidates = [...new Set((side ? [side] : ['old', 'new'] as const)
          .flatMap(revision => viewModel.selectionIdsFor(revision, original)))].filter(candidate => {
          const target = viewModel.entitiesByTabId[candidate];
          return [target.oldSelection, target.newSelection].some(selection => selection?.value === original
            && selection.data.type === data.type && (data.type !== 'data-type' || selection.data.type === 'data-type' && selection.data.view === data.view)
            && (data.type !== 'metadata' || selection.data.type === 'metadata' && selection.data.target.kind === data.target.kind));
        });
        if (candidates.length === 1) select(ids.get(candidates[0])!);
      }} />);
  }
  return { entries, tree: rewriteSelectionIds(viewModel.navigationTree, ids) };
}

function acdPreviewSource(files: Readonly<Record<string, string>>): VerifiedExplodedPreviewSource {
  const encoder = new TextEncoder();
  const bytes = new Map(Object.entries(files).map(([path, text]) => [path, encoder.encode(text)]));
  return {
    entries: [...bytes].map(([path, value]) => ({ path, sizeBytes: value.length })),
    async readBytes(path, { offset, length }) {
      const value = bytes.get(path);
      if (!value || offset < 0 || length < 0 || offset + length > value.length) throw new Error('Captured fixture bytes are unavailable.');
      return Uint8Array.from(value.subarray(offset, offset + length));
    },
  };
}

function acdInput(revision: ReviewPlcRevision, sources: Map<ReviewPlcRevision, VerifiedExplodedPreviewSource>): BoundedPreviewRevisionInput {
  if (revision.state === 'absent') return { state: 'absent' };
  if (revision.state !== 'present' || !revision.previewFiles) return { state: 'unavailable', diagnostics: [] };
  const source = sources.get(revision) ?? acdPreviewSource(revision.previewFiles);
  sources.set(revision, source);
  return { state: 'present', source };
}

function changedPreviewFiles(pair: ReviewPlcPair): GitPreviewFileChange[] {
  const before = pair.before.state === 'present' ? pair.before.previewFiles ?? {} : {};
  const after = pair.after.state === 'present' ? pair.after.previewFiles ?? {} : {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(path => before[path] === after[path] ? [] : [{
    path, status: before[path] === undefined ? 'added' : after[path] === undefined ? 'removed' : 'modified',
  }]);
}

function itemKey(item: Pick<BoundedPreviewItem, 'kind' | 'path' | 'name'>) {
  return JSON.stringify([item.kind, item.path, item.name]);
}

function ComparisonProblem({ message, retrying, onRetry, onShowRaw }: {
  message: string;
  retrying?: boolean;
  onRetry: () => void;
  onShowRaw?: () => void;
}) {
  return <div className="p-4 text-sm text-theme-secondary" role="status">
    <p>{message}</p>
    <div className="mt-2 flex flex-wrap gap-2">
      <Button variant="secondary" size="sm" disabled={retrying} onClick={onRetry}>
        {retrying ? 'Retrying comparison…' : 'Retry comparison'}
      </Button>
      {onShowRaw && <Button variant="secondary" size="sm" onClick={onShowRaw}>View Raw Diff</Button>}
    </div>
  </div>;
}

function ACDReviewEntry({ comparison, selection, isDarkMode, showRaw, reportUnavailable }: {
  comparison: BoundedPreviewComparison;
  selection: IndexedACDSelection;
  isDarkMode: boolean;
  showRaw?: () => void;
  reportUnavailable: (unavailable: boolean) => void;
}) {
  const id = selection.collection ? undefined : selection.current?.id ?? selection.previous?.id;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ comparison: BoundedPreviewComparison; id: string; attempt: number; value?: BoundedPreviewDetail }>();
  const detail = loaded?.comparison === comparison && loaded.id === id ? loaded : undefined;
  const reporter = useRef(reportUnavailable);
  reporter.current = reportUnavailable;
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const report = reporter.current;
    const settle = (value?: BoundedPreviewDetail) => {
      if (controller.signal.aborted) return;
      setLoaded({ comparison, id, attempt, value });
      report(!value || value.state === 'unavailable');
    };
    void comparison.resolve(id, controller.signal).then(value => settle(value), () => settle());
    return () => { controller.abort(); comparison.releaseDetail(); };
  }, [attempt, comparison, id]);
  if (selection.collection) return <ACDIndexedCollection selection={selection} isDarkMode={isDarkMode}
    comparison={{ bounded: comparison, identity: comparison.identity }} onShowRaw={showRaw} />;
  if (detail?.value && detail.value.state !== 'unavailable') return <ACDBoundedDetails detail={detail.value} isDarkMode={isDarkMode} onShowRaw={showRaw} />;
  if (detail) return <div className="flex h-full min-h-0 flex-col overflow-auto">
    <ComparisonProblem message="The selected PLC entry could not load." retrying={detail.attempt !== attempt}
      onRetry={() => setAttempt(value => value + 1)} onShowRaw={showRaw} />
    {detail.value && <div className="min-h-0 flex-1"><ACDBoundedDetails detail={detail.value} isDarkMode={isDarkMode} /></div>}
  </div>;
  return <LoadingState message="Loading captured PLC entry…" />;
}

async function prepareACDResult(pair: ReviewPlcPair, source: VerifiedExplodedPreviewSource, signal: AbortSignal): Promise<PreparedPair | undefined> {
  const index = await indexExplodedPreview(source, { signal });
  if (!index.available) return;
  const organizer = buildACDOrganizer(index);
  const ids = new Map<string, string>();
  const entries = new Map<string, EntryDetails>();
  for (const { id, selection } of organizer.selections.values()) {
    const path = selection.entry?.sourcePath;
    const inBase = path && pair.before.state === 'present' && pair.before.previewFiles?.[path] !== undefined;
    const key = selection.kind === 'collection' ? JSON.stringify(['current', id]) : JSON.stringify([inBase ? 'base' : pair.id,
      itemKey({ kind: selection.kind === 'routine' ? 'routine' : selection.entry.kind, path: selection.entry.sourcePath, name: selection.entry.name })]);
    ids.set(id, key);
    entries.set(key, (_darkMode, select, onShowRaw) => <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {selection.kind === 'routine'
        ? <ACDSelectedRoutine index={index} source={source} selection={selection.entry} showRaw={() => onShowRaw?.()} />
        : <ACDSelectedContent index={index} source={source} selection={selection} showRaw={() => onShowRaw?.()}
          onOpen={related => { const key = ids.get(acdBrowseEntry(index, related).id); if (key) select(key); }} />}
    </div>);
  }
  return { entries, tree: rewriteSelectionIds(organizer.tree, ids) };
}

async function prepareACD(pair: ReviewPlcPair, sources: Map<ReviewPlcRevision, VerifiedExplodedPreviewSource>, signal: AbortSignal): Promise<PreparedPair | undefined> {
  const current = acdInput(pair.after, sources);
  if (pair.showResult) return current.state === 'present' ? prepareACDResult(pair, current.source, signal) : undefined;
  const previous = acdInput(pair.before, sources);
  const bounded = await prepareBoundedPreviewComparison({ identity: pair.id, previous, current, files: changedPreviewFiles(pair), signal });
  if (bounded.previous.state === 'unavailable' || bounded.current.state === 'unavailable') {
    bounded.dispose();
    return;
  }
  const navigation = buildBoundedCapturedACDNavigation({ bounded, subjects: bounded.subjects.map(summary => ({ id: summary.id, summary })) });
  const previousIds = new Map(bounded.previous.items.map(item => [item.id, itemKey(item)]));
  const previousKeys = new Set(previousIds.values());
  const counterpartKeys = new Map(bounded.subjects.flatMap(subject => subject.itemChanges.flatMap(change => {
    const key = change.previousId && previousIds.get(change.previousId);
    return key && change.currentId ? [[change.currentId, key] as const] : [];
  })));
  const ids = new Map<string, string>();
  const entries = new Map<string, EntryDetails>();
  const selections = [...navigation.selections.values()].sort((left, right) => Number(!!left.current) - Number(!!right.current));
  for (const selection of selections) {
    const { current: after, previous: before, collection } = selection;
    const currentKey = after && itemKey(after);
    const baseKey = before ? itemKey(before) : after && (counterpartKeys.get(after.id) ?? (previousKeys.has(currentKey!) ? currentKey : undefined));
    const id = collection ? selection.id : JSON.stringify([baseKey ? 'base' : pair.id, baseKey ?? currentKey]);
    ids.set(selection.id, id);
    entries.set(id, (isDarkMode, _select, showRaw, reportUnavailable) => <ACDReviewEntry comparison={bounded} selection={selection}
      isDarkMode={isDarkMode} showRaw={showRaw} reportUnavailable={reportUnavailable} />);
  }
  return { entries, tree: rewriteSelectionIds(navigation.navigationTree, ids), dispose: () => bounded.dispose() };
}

function preferredEntry(tree: OrganizerNode[]): string | null {
  const nodes: OrganizerNode[] = tree.flatMap(function visit(node): OrganizerNode[] {
    return [node, ...(node.children?.flatMap(visit) ?? [])];
  });
  return (nodes.find(node => node.icon === 'routine' && node.change && node.selectionId)
    ?? nodes.find(node => node.change && node.selectionId)
    ?? nodes.find(node => node.icon === 'routine' && node.selectionId)
    ?? nodes.find(node => node.selectionId))?.selectionId ?? null;
}

async function preparePair(pair: ReviewPlcPair, format: 'acd' | 'l5x', preparation: Preparation) {
  try {
    const result = format === 'acd' ? await prepareACD(pair, preparation.sources, preparation.controller.signal) : prepareL5X(pair);
    if (result && preparation.controller.signal.aborted) result.dispose?.();
    else if (result) preparation.opened.push(result);
    return result;
  } catch { return undefined; }
}

export function ReviewPlcComparison({ format, comparisons, selectedRoutine, onSelectRoutine, onShowRaw, onPrepared }: {
  format: 'acd' | 'l5x';
  comparisons: readonly ReviewPlcPair[];
  selectedRoutine: string | null;
  onSelectRoutine: SelectEntry;
  onShowRaw?: () => void;
  onPrepared?: (unavailablePairIds: readonly string[]) => void;
}) {
  const { theme } = useLayout();
  const isDarkMode = theme === 'dark' || theme === 'system' && document.documentElement.classList.contains('dark');
  const [organizerOpen, setOrganizerOpen] = useState(true);
  const [prepared, setPrepared] = useState<{ comparisons: readonly ReviewPlcPair[]; views: (PreparedPair | undefined)[]; retrying: readonly number[] }>();
  const [entryFailures, setEntryFailures] = useState<Partial<Record<number, { view: PreparedPair; selection: string }>>>({});
  const preparation = useRef<Preparation>();
  const notifyPrepared = useRef(onPrepared);
  notifyPrepared.current = onPrepared;
  const lastReport = useRef<{ comparisons: readonly ReviewPlcPair[]; ids: readonly string[] }>();
  const publish = useCallback((run: Preparation, views: (PreparedPair | undefined)[]) => {
    if (run.controller.signal.aborted) return;
    run.views = views;
    setPrepared({ comparisons: run.comparisons, views, retrying: [...run.retrying] });
  }, []);
  useEffect(() => {
    const run: Preparation = { comparisons, controller: new AbortController(), sources: new Map(), opened: [], retrying: new Set() };
    preparation.current = run;
    setEntryFailures(previous => Object.keys(previous).length ? {} : previous);
    void Promise.all(comparisons.map(pair => preparePair(pair, format, run))).then(views => publish(run, views));
    return () => { run.controller.abort(); run.opened.forEach(view => view.dispose?.()); };
  }, [comparisons, format, publish]);
  const retryComparison = async (index: number) => {
    const run = preparation.current;
    if (run?.comparisons !== comparisons || !run.views || run.retrying.has(index)) return;
    run.retrying.add(index);
    publish(run, run.views);
    const value = await preparePair(comparisons[index], format, run);
    run.retrying.delete(index);
    publish(run, run.views.map((view, position) => position === index ? value : view));
  };
  const viewState = prepared?.comparisons === comparisons ? prepared : undefined;
  const views = viewState?.views;
  const tree = useMemo(() => views?.reduce<OrganizerNode[]>((current, view) => view ? combineTrees(current, view.tree) : current, []) ?? [], [views]);
  const active = selectedRoutine && views?.some(view => view?.entries.has(selectedRoutine)) ? selectedRoutine : preferredEntry(tree);
  useEffect(() => {
    if (active && active !== selectedRoutine) onSelectRoutine(active);
  }, [active, selectedRoutine, onSelectRoutine]);
  useEffect(() => {
    if (!views) return;
    const ids = comparisons.flatMap((pair, index) => {
      const failure = entryFailures[index];
      const unavailable = !views[index] || failure && failure.view === views[index] && failure.selection === active;
      return unavailable ? [pair.id] : [];
    });
    const last = lastReport.current;
    if (last?.comparisons === comparisons && ids.length === last.ids.length && ids.every((id, index) => id === last.ids[index])) return;
    lastReport.current = { comparisons, ids };
    notifyPrepared.current?.(ids);
  }, [active, comparisons, entryFailures, views]);

  const reportEntryUnavailable = (index: number, view: PreparedPair, selection: string, unavailable: boolean) => {
    setEntryFailures(previous => {
      const failure = previous[index];
      const matches = failure?.view === view && failure.selection === selection;
      if (unavailable) return matches ? previous : { ...previous, [index]: { view, selection } };
      if (!matches) return previous;
      const next = { ...previous };
      delete next[index];
      return next;
    });
  };

  return <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
    {tree.length > 0 && <div className="flex shrink-0 border-b border-shell-divider px-2 py-1">
      <Button size="sm" variant="ghost" aria-expanded={organizerOpen} aria-controls="review-project-organizer"
        onClick={() => setOrganizerOpen(open => !open)}>{organizerOpen ? 'Hide Project Organizer' : 'Show Project Organizer'}</Button>
    </div>}
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <aside id="review-project-organizer" hidden={!organizerOpen || tree.length === 0}
        className="w-56 max-w-[32%] shrink-0 border-r border-shell-divider">
        <L5XProjectOrganizer programs={[]} className="h-full">
          {comparisons[0]?.showResult
            ? <L5XNavigationTree tree={tree} selectedId={active} label="Merged project entries" searchLabel="Find an entry"
              onSelect={node => { if (node.selectionId) onSelectRoutine(node.selectionId); }} />
            : <L5XDiffNavigator tree={tree} activeTabId={active} onSelect={onSelectRoutine} />}
        </L5XProjectOrganizer>
      </aside>
      <div className="@container min-w-0 flex-1 overflow-auto">
        <div className={`grid min-h-full ${comparisons.length > 1 ? 'divide-y divide-shell-divider min-[1280px]:@min-[720px]:grid-cols-2 min-[1280px]:@min-[720px]:divide-x min-[1280px]:@min-[720px]:divide-y-0' : ''}`}>
          {comparisons.map((pair, index) => {
            const view = views?.[index];
            const entry = active ? view?.entries.get(active) : undefined;
            const retrying = viewState?.retrying.includes(index);
            const showRaw = pair.allowRaw === false ? undefined : onShowRaw;
            return <section key={pair.id} aria-label={pair.label} className="flex min-h-[20rem] min-w-0 flex-col">
              <h3 className="shrink-0 border-b border-shell-divider px-3 py-2 text-sm font-semibold text-theme-primary">{pair.label}</h3>
              <div key={active} className="min-h-0 min-w-0 flex-1">
                {entry && view && active ? entry(isDarkMode, onSelectRoutine, showRaw,
                  unavailable => reportEntryUnavailable(index, view, active, unavailable))
                  : !views ? <LoadingState message="Loading comparison…" />
                    : view ? <p className="p-4 text-sm text-theme-secondary" role="status">The selected entry is absent from this comparison.</p>
                      : <ComparisonProblem message={pair.failureMessage ?? 'A structured comparison could not be displayed.'} retrying={retrying}
                        onRetry={() => void retryComparison(index)} onShowRaw={showRaw} />}
              </div>
            </section>;
          })}
        </div>
      </div>
    </div>
  </div>;
}
