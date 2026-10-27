import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { diffControllers } from 'ladder-visualizer';
import { describe, expect, it, vi } from 'vitest';
import { navigationDocument, navigationSource } from '../../shared/l5x-navigation.test-support';
import type { OrganizerNode } from '../../shared/l5x-organizer-model';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { changedOrganizerTree, withComparisonOrganizer } from './comparison-organizer';
import { L5XDiffNavigator } from './L5XDiffNavigator';
import { comparisonDeclarationRows } from './ProgramDeclarationComparison';
import type { L5XDiffNavigationEntity } from './types';

const flatten = (nodes: OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
function compare(before = navigationSource(), after = navigationSource('9')) {
  const old = navigationDocument(before);
  const current = navigationDocument(after);
  const model = buildL5XDiffLayoutViewModel({ oldController: old.controller, newController: current.controller, diff: diffControllers(old.controller, current.controller) });
  return { base: model, model: withComparisonOrganizer(model, old.document, current.document) };
}

describe('shared comparison hierarchy', () => {
  it('shows changed entries plus their ancestors, with optional unchanged context and working selection', () => {
    const { model } = compare();
    const select = vi.fn();
    render(<L5XDiffNavigator tree={model.navigationTree!} activeTabId={null} onSelect={select} />);
    expect(screen.getByRole('button', { name: 'Tasks' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'MainTask' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Assets' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Parameters and Local Tags' }));
    const selected = model.entitiesByTabId[select.mock.calls[0][0]];
    expect(selected.kind).toBe('navigation');
    fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
    expect(screen.getByRole('button', { name: 'Assets' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Document' })).not.toBeInTheDocument();
  });

  it('preserves ordinary/local/parameter distinctions and only uses reported comparison results', () => {
    const { model } = compare();
    const entry = Object.values(model.entitiesByTabId).find((entity): entity is L5XDiffNavigationEntity => entity.kind === 'navigation' && entity.newData?.type === 'program-declarations' && entity.newData.programName === 'MainProgram')!;
    const rows = comparisonDeclarationRows(entry);
    expect(rows).toHaveLength(3);
    expect(rows.map(row => row.change)).toEqual(['modified', undefined, undefined]);
    expect(rows[0].previous?.value).toMatchObject({ value: 7 });
    expect(rows[0].current?.value).toMatchObject({ value: 9 });
  });

  it('keeps removed routines and their previous task ancestors with original-side data', () => {
    const { model } = compare(navigationSource(), navigationSource().replace(/<Routines>[\s\S]*?<\/Routines>/, '<Routines/>'));
    const node = flatten(changedOrganizerTree(model.navigationTree!)).find(node => node.data?.type === 'routine')!;
    expect(node.change?.kind).toBe('removed');
    const entity = model.entitiesByTabId[node.selectionId!] as L5XDiffNavigationEntity;
    expect(entity.oldData?.type).toBe('routine');
    expect(entity.newData).toBeUndefined();
    expect(entity.changes[0]).toMatchObject({ kind: 'routine', oldRoutine: { name: 'a1_MainRoutine' }, newRoutine: undefined });
  });

  it('keeps every supported comparison reachable when tasks, declarations, routines, and modules change', () => {
    const { base, model } = compare(navigationSource(), navigationSource('0').replace('1756-IB16', '1756-IB32').replace('OTE(Shared)', 'XIC(Shared)').replace('Type="CONTINUOUS"', 'Type="PERIODIC" Rate="50"'));
    const reachable = new Set(Object.values(model.entitiesByTabId).flatMap(entity => entity.kind === 'navigation' ? entity.changes.map(change => change.tab.id) : []));
    expect(Object.keys(base.entitiesByTabId).filter(id => !reachable.has(id))).toEqual([]);
  });

  it('does not invent changes for trend-only source changes', () => {
    const { model } = compare(navigationSource(), navigationSource().replace('Name="Speed"', 'Name="Velocity"'));
    expect(changedOrganizerTree(model.navigationTree!)).toEqual([]);
    expect(model.initialTabId).toBeNull();
    expect(flatten(model.navigationTree!).filter(node => node.data?.type === 'trend').map(node => node.label)).toEqual(['Velocity', 'Speed']);
  });

  it('does not pair a removed program with a surviving program that shared its UID', () => {
    const before = navigationSource().replace('Name="Folder" UId="10"', 'Name="Folder" UId="20"');
    const after = before.replace(/<Program Name="MainProgram"[\s\S]*?<\/Program>/, '');
    const { model } = compare(before, after);
    const entries = Object.values(model.entitiesByTabId).filter((entity): entity is L5XDiffNavigationEntity => entity.kind === 'navigation');
    const removed = entries.find(entity => entity.oldData?.type === 'program-declarations' && entity.oldData.programName === 'MainProgram')!;
    expect(removed.newData).toBeUndefined();
    expect(comparisonDeclarationRows(removed).every(row => row.current === undefined)).toBe(true);
  });

  it('retains separately reported program removals and additions after a UID-preserving rename', () => {
    const { model } = compare(navigationSource(), navigationSource().replace(/Name="MainProgram"/g, 'Name="RenamedProgram"'));
    const nodes = flatten(changedOrganizerTree(model.navigationTree!)).filter(node => node.data?.type === 'program-declarations');
    expect(new Set(nodes.map(node => node.selectionId)).size).toBe(2);
    for (const node of nodes) {
      const entity = model.entitiesByTabId[node.selectionId!] as L5XDiffNavigationEntity;
      expect(comparisonDeclarationRows(entity).map(row => row.change)).toEqual([node.change!.kind, node.change!.kind, node.change!.kind]);
      expect(Boolean(entity.oldData)).not.toBe(Boolean(entity.newData));
    }
  });

  it('retains supported context changes in component export comparisons', () => {
    const before = readFileSync('src/viewers/components/shared/__fixtures__/l5x/program-rll-v35.L5X', 'utf8')
      .replace('</Controller>', '<Tags><Tag Name="ContextTag" TagType="Base" DataType="BOOL" /></Tags><DataTypes><DataType Name="Dependency" Family="NoFamily" Class="User"><Members><Member Name="Value" DataType="BOOL" Dimension="0" Radix="Decimal" Hidden="false" /></Members></DataType></DataTypes></Controller>');
    const after = before.replace(/DataType="BOOL"/g, 'DataType="DINT"');
    const { base, model } = compare(before, after);
    const nodes = flatten(changedOrganizerTree(model.navigationTree!));
    const reachable = new Set(nodes.flatMap(node => node.selectionId
      ? (model.entitiesByTabId[node.selectionId] as L5XDiffNavigationEntity).changes.map(change => change.tab.id) : []));
    expect(base.entitiesByTabId['tab:controller-tags']).toBeDefined();
    expect(base.entitiesByTabId['tab:metadata:data-type:Dependency']).toBeDefined();
    expect(Object.keys(base.entitiesByTabId).filter(id => !reachable.has(id))).toEqual([]);
    expect(model.initialTabId).not.toBeNull();
    const select = vi.fn();
    render(<L5XDiffNavigator tree={model.navigationTree!} activeTabId={model.initialTabId} onSelect={select} />);
    fireEvent.click(screen.getByRole('button', { name: 'Controller Tags' }));
    expect(select).toHaveBeenCalledWith(nodes.find(node => node.data?.type === 'controller-tags')!.selectionId);
    expect(screen.getByRole('button', { name: 'Dependency' })).toBeVisible();
  });
});
