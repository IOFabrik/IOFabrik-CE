import { useCallback, useEffect, useMemo, useState } from 'react';

import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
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

export function PairedReviewDiff({ pairs, mode, selection, onSelect, onChangeMode, onAvailability }: {
  pairs: ReviewComparison[];
  mode: PlcDisplayMode;
  selection?: string | null;
  onSelect: (id: string | null) => void;
  onChangeMode: (mode: PlcDisplayMode) => void;
  onAvailability: (pending: boolean, rawRequired: boolean, rawOpened: boolean) => void;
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
  const onLinkedSelect = useCallback((id: string, label?: string) => {
    if (label) openTab({ id, semanticId: id, kind: 'navigation', title: label });
    onSelect(id);
  }, [onSelect, openTab]);
  const selectedNode = active ? entries.find(node => node.selectionId === active) : undefined;

  useEffect(() => {
    if (active && selectedNode && !tabs.some(tab => tab.id === active)) {
      openTab({ id: active, semanticId: active, kind: 'navigation', title: selectedNode.label });
    }
  }, [active, openTab, selectedNode, tabs]);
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
    tabs={tabs} tabsLabel="PLC comparisons" activeTabId={active} onTabSelect={onSelect} onTabClose={id => {
      closeTab(id);
      if (id === active) {
        const remaining = tabs.filter(tab => tab.id !== id);
        onSelect(remaining[remaining.length - 1]?.id ?? null);
      }
    }}>
    <div aria-label="File comparisons" className="h-full space-y-3 overflow-auto bg-theme-elevated p-3">
      {pairs.map(pair => <PlcReviewPane key={pair.side} pair={pair} mode={mode} selection={active}
        onSelect={onLinkedSelect} onChangeMode={onChangeMode} report={report} />)}
    </div>
  </PlcViewerShell>;
}

function PlcReviewPane({ pair, mode, selection, onSelect, onChangeMode, report }: {
  pair: ReviewComparison;
  mode: PlcDisplayMode;
  selection: string | null;
  onSelect: (id: string, label?: string) => void;
  onChangeMode: (mode: PlcDisplayMode) => void;
  report: (side: ReviewSide, next: PanelState) => void;
}): JSX.Element {
  const onTreeChange = useCallback((tree: readonly OrganizerNode[]) => report(pair.side, { tree }), [pair.side, report]);
  const onPrettyStateChange = useCallback((pretty: PlcComparisonState) => report(pair.side, { pretty }), [pair.side, report]);
  const onRawOpened = useCallback(() => report(pair.side, { rawOpened: true }), [pair.side, report]);
  return <section aria-label={`${pair.heading} · ${pair.branch}`}
    className={`flex min-w-0 flex-col overflow-hidden rounded border border-theme-default bg-theme-surface ${mode === 'raw' ? 'h-[max(19rem,55vh)]' : 'h-[max(28rem,42vh)]'}`}>
    <header className="shrink-0 border-b border-theme-default px-3 py-2">
      <h3 className="text-sm font-medium">{pair.heading}</h3>
      <p className="mt-0.5 truncate font-mono text-xs text-theme-muted" title={pair.branch}>{pair.branch}</p>
    </header>
    <div className="min-h-0 flex-1">
      <DiffRenderer {...pair.request} displayMode={mode} onDisplayModeChange={onChangeMode}
        sharedPlcNavigation={{ selection, onSelect, onTreeChange }} onPrettyStateChange={onPrettyStateChange} onRawOpened={onRawOpened} />
    </div>
  </section>;
}
