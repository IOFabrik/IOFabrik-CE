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
  });

  it.each(['changed', 'added', 'removed'] as const)('shows %s message configuration attributes', kind => {
    const without = source.replace(/<Tag Name="Message".*?<\/Tag>/, '');
    const old = parseL5XDocument(kind === 'added' ? without : source);
    const current = parseL5XDocument(kind === 'removed' ? without : source.replace('FutureMessage="old"', 'FutureMessage="new"'));
    const model = buildL5XDiffLayoutViewModel({ oldController: old.controller!, newController: current.controller!,
      diff: diffControllers(old.controller!, current.controller!) });
    const entity = Object.values(model.entitiesByTabId).find(entity => entity.kind === 'controller-tags')!;
    render(<EntityDiffInspector entity={entity} oldDocument={old.data} newDocument={current.data} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Inspect changes for Message' })[0]);
    const configuration = screen.getByRole('region', { name: 'MessageParameters' });
    expect(configuration).toHaveTextContent(`FutureMessage${kind === 'changed' ? 'modified' : kind}`);
    expect(configuration).toHaveTextContent(kind === 'changed' ? 'oldnew' : kind === 'added' ? 'Not presentnew' : 'oldNot present');
  });

  it('does not turn unavailable headers or cloned objects into additions and removals', () => {
    const parsed = parseL5XDocument(source);
    const task = parsed.controller!.tasks![0];
    render(<SourceAttributeComparison oldDocument={parsed.data} newDocument={parsed.data} oldValue={{ ...task }} newValue={task} />);
    expect(screen.getByText(/Exported attributes are unavailable/)).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
