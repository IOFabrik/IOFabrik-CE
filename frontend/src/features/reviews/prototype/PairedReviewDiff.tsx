import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
import { PlcModeActions } from '../../../viewers/components/shared/PlcModeViewer';
import { Button } from '../../../shared/ui';
import { L5XDiffNavigator } from '../../../viewers/components/diff/l5x-layout-diff/L5XDiffNavigator';
import { useDiffTabs } from '../../../viewers/components/diff/l5x-layout-diff/useDiffTabs';
import L5XProjectOrganizer from '../../../viewers/components/shared/L5XProjectOrganizer';
import PlcViewerShell from '../../../viewers/components/shared/PlcViewerShell';
import type { OrganizerNode } from '../../../viewers/components/shared/l5x-organizer-model';
import type { PlcComparisonState, PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import type { ReviewComparison } from './review-diff-request';
import type { ReviewSide } from './review-state';

interface PanelState {
  tree?: readonly OrganizerNode[];
  pretty?: PlcComparisonState;
  rawOpened?: true;
}

function combineTrees(first: readonly OrganizerNode[], second: readonly OrganizerNode[]): OrganizerNode[] {
  const nodes = new Map(first.map(node => [node.key, node]));
  for (const node of second) {
    const previous = nodes.get(node.key);
    nodes.set(node.key, previous ? { ...previous, change: previous.change ?? node.change,
      children: combineTrees(previous.children ?? [], node.children ?? []) } : node);
  }
  return [...nodes.values()];
}

function organizerEntries(nodes: readonly OrganizerNode[]): OrganizerNode[] {
  return nodes.flatMap(node => [node, ...organizerEntries(node.children ?? [])]);
}

export function PairedReviewDiff({ pairs, mode, selection, selectionTitle, onSelect, onChangeMode, onAvailability, renderHeader, onRetry }: {
  pairs: ReviewComparison[];
  mode: PlcDisplayMode;
  selection?: string | null;
  selectionTitle?: string;
  onSelect: (id: string | null, title?: string) => void;
  onChangeMode: (mode: PlcDisplayMode) => void;
  onAvailability: (pending: boolean, rawRequired: boolean, rawOpened: boolean) => void;
  renderHeader: (pair: ReviewComparison) => ReactNode;
  onRetry?: () => void;
}): JSX.Element {
  const [navigatorOpen, setNavigatorOpen] = useState(true);
  const [panels, setPanels] = useState<Partial<Record<ReviewSide, PanelState>>>({});
  const report = useCallback((side: ReviewSide, next: PanelState) => {
    setPanels(current => {
      const state = current[side];
      if (state && Object.entries(next).every(([name, value]) => state[name as keyof PanelState] === value)) return current;
      return { ...current, [side]: { ...state, ...next } };
    });
  }, []);
  const currentTree = panels.current?.tree;
  const incomingTree = panels.incoming?.tree;
  const tree = useMemo(() => combineTrees(currentTree ?? [], incomingTree ?? []), [currentTree, incomingTree]);
  const entries = useMemo(() => organizerEntries(tree), [tree]);
  const first = entries.find(node => node.icon === 'routine' && node.change && node.selectionId)
    ?? entries.find(node => node.change && node.selectionId)
    ?? entries.find(node => node.selectionId);
  const active = selection === undefined ? first?.selectionId ?? null : selection;
  const { tabs, openTab, closeTab } = useDiffTabs();
  const selectedNode = active ? entries.find(node => node.selectionId === active) : undefined;
  const activeTitle = selectedNode?.label ?? selectionTitle;

  useEffect(() => {
    if (active && activeTitle && !tabs.some(tab => tab.id === active)) {
      openTab({ id: active, semanticId: active, kind: 'navigation', title: activeTitle });
    }
  }, [active, activeTitle, openTab, tabs]);
  useEffect(() => {
    if (selection === undefined && active) onSelect(active);
  }, [active, onSelect, selection]);
  useEffect(() => {
    const readable = pairs.filter(pair => pair.rawAvailable);
    const pending = readable.some(pair => !panels[pair.side]?.pretty || panels[pair.side]?.pretty === 'loading');
    const rawRequired = readable.some(pair => panels[pair.side]?.pretty === 'unavailable');
    const opened = mode === 'raw' && readable.length > 0 && readable.every(pair => panels[pair.side]?.rawOpened);
    onAvailability(pending, rawRequired, opened);
  }, [mode, onAvailability, pairs, panels]);

  return <PlcViewerShell navigator={<L5XProjectOrganizer programs={[]} className="h-full border-0">
    <L5XDiffNavigator tree={tree} activeTabId={active} onSelect={onSelect} />
  </L5XProjectOrganizer>}
    showNavigator={navigatorOpen} onToggleNavigator={() => setNavigatorOpen(open => !open)}
    tabs={tabs} tabsLabel="PLC comparisons" activeTabId={active}
    onTabSelect={id => onSelect(id, tabs.find(tab => tab.id === id)?.title)} onTabClose={id => {
      closeTab(id);
      if (id === active) {
        const remaining = tabs.filter(tab => tab.id !== id);
        const next = remaining[remaining.length - 1];
        onSelect(next?.id ?? null, next?.title);
      }
    }}>
    <div className="flex h-full min-h-0 flex-col bg-viewer-header">
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 px-4">
        <p className="min-w-0 truncate text-sm font-semibold">{activeTitle}</p>
        <PlcModeActions mode={mode} onChange={onChangeMode} />
      </div>
      <div aria-label="File comparisons" className={`grid min-h-0 flex-1 gap-4 overflow-auto px-4 pb-4
        ${mode === 'raw' ? 'auto-rows-[minmax(max(19rem,55vh),1fr)]' : 'auto-rows-[minmax(15rem,1fr)]'}`}>
        {pairs.map(pair => <PlcReviewPane key={pair.side} pair={pair} mode={mode} selection={active}
          onSelect={onSelect} onChangeMode={onChangeMode} report={report} header={renderHeader(pair)} onRetry={onRetry} />)}
      </div>
    </div>
  </PlcViewerShell>;
}

function PlcReviewPane({ pair, mode, selection, onSelect, onChangeMode, report, header, onRetry }: {
  pair: ReviewComparison;
  mode: PlcDisplayMode;
  selection: string | null;
  onSelect: (id: string, label?: string) => void;
  onChangeMode: (mode: PlcDisplayMode) => void;
  report: (side: ReviewSide, next: PanelState) => void;
  header: ReactNode;
  onRetry?: () => void;
}): JSX.Element {
  const onTreeChange = useCallback((tree: readonly OrganizerNode[]) => report(pair.side, { tree }), [pair.side, report]);
  const onPrettyStateChange = useCallback((pretty: PlcComparisonState) => report(pair.side, { pretty }), [pair.side, report]);
  const onRawOpened = useCallback(() => report(pair.side, { rawOpened: true }), [pair.side, report]);
  return <section aria-label={pair.heading}
    className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md bg-theme-surface">
    {header}
    <div className="min-h-0 flex-1">
      {pair.error ? <ReviewComparisonProblem message={pair.error} onRetry={onRetry} />
        : <DiffRenderer {...pair.request} displayMode={mode} onDisplayModeChange={onChangeMode}
          sharedPlcNavigation={{ selection, onSelect, onTreeChange }} onPrettyStateChange={onPrettyStateChange} onRawOpened={onRawOpened} />}
    </div>
  </section>;
}

export function ReviewComparisonProblem({ message, onRetry }: { message: string; onRetry?: () => void }): JSX.Element {
  return <div className="space-y-2 p-4 text-sm text-theme-secondary" role="status">
    <p>{message}</p>
    {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Retry comparison</Button>}
  </div>;
}
