import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { diffControllers } from 'ladder-visualizer';
import { parseL5XDocument } from '../../shared/l5x-document';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { EntityDiffInspector } from './EntityDiffInspector';
import { SourceAttributeComparison } from './SourceAttributeComparison';

const source = readFileSync('src/viewers/components/shared/__fixtures__/l5x/properties-catalog.L5X', 'utf8');

describe('exported configuration comparisons', () => {
  it.each([true, false])('retains stable supplied task descriptions without change colors, supplied=%s', supplied => {
    const task = (rate: number) => `<RSLogix5000Content SoftwareRevision="35.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Tasks><Task Name="T" Type="PERIODIC" Rate="${rate}">${supplied ? '<Description>Stable task context</Description>' : ''}</Task></Tasks></Controller></RSLogix5000Content>`;
    const old = parseL5XDocument(task(10)), current = parseL5XDocument(task(20));
    render(<SourceAttributeComparison oldDocument={old.data} newDocument={current.data}
      oldValue={old.controller!.tasks[0]} newValue={current.controller!.tasks[0]} />);
    if (supplied) {
      for (const side of ['Previous', 'Current']) {
        const description = screen.getByRole('region', { name: `${side} description` });
        expect(description).toHaveTextContent('Stable task context');
        expect(description.querySelector('[class*="added"], [class*="removed"]')).not.toBeInTheDocument();
      }
    } else expect(screen.queryByRole('region', { name: 'Current description' })).not.toBeInTheDocument();
  });

  it('renders exact task strings and unknown fields using the paired task objects', () => {
    const old = parseL5XDocument(source);
    const current = parseL5XDocument(source.replace('Rate="010.0"', 'Rate="020.0"').replace('FutureTask="task-value"', 'FutureTask="changed"'));
    const model = buildL5XDiffLayoutViewModel({ oldController: old.controller!, newController: current.controller!,
      diff: diffControllers(old.controller!, current.controller!) });
    const entity = Object.values(model.entitiesByTabId).find(entity => entity.kind === 'task')!;
    render(<EntityDiffInspector entity={entity} oldDocument={old.data} newDocument={current.data} />);
    const table = within(screen.getByRole('table', { name: 'Exported property changes' }));
    expect(table.getByRole('row', { name: 'Rate modified 010.0 020.0' })).toBeVisible();
    expect(table.getByRole('row', { name: 'FutureTask modified task-value changed' })).toBeVisible();
    fireEvent.click(table.getByRole('columnheader', { name: /Current/ }));
    expect(table.getAllByRole('row')[1]).toHaveTextContent('NameunchangedCycleCycle');
  });

  it.each(['changed', 'added', 'removed'] as const)('shows %s message configuration attributes', kind => {
    const without = source.replace(/<Tag Name="Message".*?<\/Tag>/, '');
    const old = parseL5XDocument(kind === 'added' ? without : source);
    const current = parseL5XDocument(kind === 'removed' ? without : source.replace('FutureMessage="old"', 'FutureMessage="new"'));
    const model = buildL5XDiffLayoutViewModel({ oldController: old.controller!, newController: current.controller!,
      diff: diffControllers(old.controller!, current.controller!) });
    const entity = Object.values(model.entitiesByTabId).find(entity => entity.kind === 'controller-tags')!;
    render(<EntityDiffInspector entity={entity} oldDocument={old.data} newDocument={current.data} />);
    const table = within(screen.getByRole('table', { name: 'Member changes' }));
    const rows = table.getAllByRole('row').filter(row => row.textContent?.includes('Message.MessageParameters.@FutureMessage'));
    expect(rows).toHaveLength(kind === 'changed' ? 2 : 1);
    if (kind !== 'added') expect(rows[0]).toHaveTextContent(/Previous.*old/);
    if (kind !== 'removed') expect(rows[rows.length - 1]).toHaveTextContent(/Current.*new/);
  });

  it('compares datatype member attributes while retaining the original member objects', () => {
    const old = parseL5XDocument(source);
    const current = parseL5XDocument(source.replace('Dimension="3"', 'Dimension="4"'));
    const model = buildL5XDiffLayoutViewModel({ oldController: old.controller!, newController: current.controller!,
      diff: diffControllers(old.controller!, current.controller!) });
    const entity = Object.values(model.entitiesByTabId).find(entity => entity.kind === 'metadata' && entity.target.kind === 'data-type');
    if (!entity || entity.kind !== 'metadata') throw new Error('Expected datatype comparison');
    render(<EntityDiffInspector entity={entity} oldDocument={old.data} newDocument={current.data} />);
    fireEvent.click(screen.getByRole('button', { name: /Words: Modified/ }));
    expect(within(screen.getByRole('region', { name: 'Changed members' })).getByRole('row', { name: 'Dimension modified 3 4' })).toBeVisible();
  });

  it('preserves description text separately from exported header attributes', () => {
    const old = parseL5XDocument(source.replace('<Tags>', '<Description><![CDATA[Before]]></Description><Tags>'));
    const current = parseL5XDocument(source.replace('<Tags>', '<Description><![CDATA[After]]></Description><Tags>'));
    render(<SourceAttributeComparison oldDocument={old.data} newDocument={current.data} oldValue={old.controller!} newValue={current.controller!} />);
    expect(screen.getByRole('region', { name: 'Previous description' })).toHaveTextContent('Before');
    expect(screen.getByRole('region', { name: 'Current description' })).toHaveTextContent('After');
    expect(screen.getAllByRole('table')).toHaveLength(1);
  });

  it('resolves unmapped declarations within their own program after reordering', () => {
    const program = (name: string, marker: string) => `<Program Name="${name}"><Parameters><Parameter Name="Shared" Usage="Input" DataType="DINT" FutureParameter="${marker}" /></Parameters></Program>`;
    const wrap = (programs: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs>${programs}</Programs></Controller></RSLogix5000Content>`;
    const old = parseL5XDocument(wrap(program('A', 'old') + program('B', 'unrelated')));
    const current = parseL5XDocument(wrap(program('B', 'unrelated') + program('RenamedA', 'new')));
    render(<SourceAttributeComparison oldDocument={old.data} newDocument={current.data}
      oldValue={old.controller!.programs[0].parameters[0]} newValue={current.controller!.programs[1].parameters[0]} />);
    expect(screen.getByRole('row', { name: 'FutureParameter modified old new' })).toBeVisible();
    expect(screen.queryByText('unrelated')).not.toBeInTheDocument();
  });

  it('leaves duplicate declaration names unavailable instead of selecting an arbitrary header', () => {
    const source = `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Programs><Program Name="A"><Parameters><Parameter Name="Shared" Usage="Input" DataType="DINT" /><Parameter Name="Shared" Usage="Input" DataType="BOOL" /></Parameters></Program></Programs></Controller></RSLogix5000Content>`;
    const parsed = parseL5XDocument(source);
    render(<SourceAttributeComparison oldDocument={parsed.data} newDocument={parsed.data}
      oldValue={parsed.controller!.programs[0].parameters[0]} newValue={parsed.controller!.programs[0].parameters[0]} />);
    expect(screen.getByText(/Exported attributes are unavailable/)).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('does not turn unavailable headers or cloned objects into additions and removals', () => {
    const parsed = parseL5XDocument(source);
    const task = parsed.controller!.tasks![0];
    render(<SourceAttributeComparison oldDocument={parsed.data} newDocument={parsed.data} oldValue={{ ...task }} newValue={task} />);
    expect(screen.getByText(/Exported attributes are unavailable/)).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
