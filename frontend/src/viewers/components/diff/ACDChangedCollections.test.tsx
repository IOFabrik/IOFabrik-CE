import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { BoundedPreviewDetail, BoundedPreviewItem } from 'ladder-visualizer';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision } from './acd-comparison-fixtures.test-support';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison, type BoundedCapturedComparison } from './bounded-acd-comparison';
import { ACDIndexedCollection } from './ACDIndexedCollection';
import { aoiPath, declaration, declarationCollectionFixture, declarationCollectionScenarios, definition } from './declaration-comparison-fixtures.test-support';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

afterEach(cleanup);

async function prepare(previous: Record<string, string>, current: Record<string, string>, subjects: string[]) {
  return openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, undefined, previous), revision(1, undefined, current), subjects,
  )), new AbortController().signal);
}

function collectionFor(comparison: BoundedCapturedComparison, item: BoundedPreviewItem) {
  const selection = [...buildBoundedCapturedACDNavigation(comparison).selections.values()]
    .find(selection => selection.collection?.items.includes(item) || selection.collection?.counterpartItems?.includes(item));
  expect(selection, `${item.path} must have an indexed declaration collection`).toBeDefined();
  return selection!;
}

it.each(declarationCollectionScenarios)('shows and searches only Tag10 for one edit in $label', async scenario => {
  const fixture = declarationCollectionFixture(scenario), changedPath = fixture.path;
  const comparison = await prepare(fixture.previousFiles, fixture.currentFiles, [changedPath]);
  try {
    const item = comparison.bounded.current.items.find(item => item.name === 'Tag10' && item.kind === scenario.kind)!;
    const resolve = vi.fn(comparison.bounded.resolve), selected = vi.fn();
    const tracked = { ...comparison, bounded: { ...comparison.bounded, resolve } };
    const view = render(<ACDIndexedCollection selection={collectionFor(comparison, item)} comparison={tracked} isDarkMode={false} onSelectionChange={selected} />);
    expect(screen.getByRole('button', { name: 'Expand Tag10' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Expand Tag20' })).not.toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: 'Find a declaration' });
    fireEvent.change(search, { target: { value: 'Tag20' } });
    expect(screen.queryByRole('button', { name: 'Expand Tag10' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Expand Tag20' })).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'Tag10' } });
    expect(resolve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Tag10' }));
    await screen.findByRole('region', { name: 'Captured PLC comparison details' });
    expect(resolve).toHaveBeenCalledOnce();
    const detail = await resolve.mock.results[0].value;
    expect(detail.entries[0]).toMatchObject({ previous: { item: { path: changedPath } }, current: { item: { path: changedPath } }, changeKind: 'modified' });
    expect(selected).toHaveBeenLastCalledWith(item);
    expect(new TextDecoder().decode(comparison.current.original(`${comparison.current.metadata.previewPath}/${changedPath}`))).toBe(fixture.currentFiles[changedPath]);
    view.unmount();
  } finally { comparison.dispose(); }
});

it.each(['added', 'removed'] as const)('keeps only the applicable captured side when a declaration is %s', async kind => {
  const sibling = declaration('parameter', 'Tag20');
  const before = definition(sibling + (kind === 'removed' ? declaration('parameter', 'Tag10') : ''));
  const after = definition(sibling + (kind === 'added' ? declaration('parameter', 'Tag10') : ''));
  const comparison = await prepare({ [aoiPath]: before }, { [aoiPath]: after }, [aoiPath]);
  try {
    const side = kind === 'added' ? 'current' : 'previous';
    const item = comparison.bounded[side].items.find(item => item.name === 'Tag10')!;
    const resolve = vi.fn(comparison.bounded.resolve);
    render(<ACDIndexedCollection selection={collectionFor(comparison, item)} comparison={{ ...comparison, bounded: { ...comparison.bounded, resolve } }} isDarkMode={false} />);
    expect(screen.queryByRole('button', { name: 'Expand Tag20' })).not.toBeInTheDocument();
    expect(resolve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Tag10' }));
    await screen.findByRole('region', { name: 'Captured PLC comparison details' });
    const detail = await resolve.mock.results[0].value;
    expect(detail.entries[0].changeKind).toBe(kind);
    expect(detail.entries[0][side]?.item).toBe(item);
    expect(detail.entries[0][kind === 'added' ? 'previous' : 'current']).toBeUndefined();
  } finally { comparison.dispose(); }
});

it('keeps equal names in other owners and declaration collections as unchanged context', async () => {
  const otherPath = aoiPath.replaceAll('Calc', 'Other');
  const before = definition(declaration('parameter', 'Tag10'), declaration('localTag', 'Tag10'));
  const after = definition(declaration('parameter', 'Tag10', 'REAL'), declaration('localTag', 'Tag10'));
  const other = definition(declaration('parameter', 'Tag10'), '', 'Other');
  const comparison = await prepare({ [aoiPath]: before, [otherPath]: other }, { [aoiPath]: after, [otherPath]: other }, [aoiPath]);
  try {
    const selections = buildBoundedCapturedACDNavigation(comparison);
    const changed = comparison.bounded.current.items.find(item => item.name === 'Tag10' && item.path === aoiPath && item.kind === 'parameter')!;
    const sameOwner = comparison.bounded.current.items.find(item => item.name === 'Tag10' && item.path === aoiPath && item.kind === 'localTag')!;
    const otherOwner = comparison.bounded.current.items.find(item => item.name === 'Tag10' && item.path === otherPath && item.kind === 'parameter')!;
    const selectedCollections = [changed, sameOwner, otherOwner].map(item => collectionFor(comparison, item));
    expect(new Set(selectedCollections.map(selection => selection.id)).size).toBe(3);
    const pairs = comparison.subjects.flatMap(subject => subject.summary?.itemChanges ?? []);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].currentId).toBe(changed.id);
    for (const item of [sameOwner, otherOwner]) {
      const detail = await comparison.bounded.resolve(item.id);
      expect(detail.entries.every(entry => entry.changeKind === undefined)).toBe(true);
    }
    expect(selections.selections.size).toBeGreaterThan(3);
  } finally { comparison.dispose(); }
});

it('keeps an ambiguous counterpart inspectable in Raw without inventing a changed pair', async () => {
  const path = `${contentRoot}/Tags/Tag10.xml`, duplicate = `${contentRoot}/Tags/Duplicate.xml`;
  const old = declaration('tag', 'Tag10'), current = declaration('tag', 'Tag10', 'REAL');
  const comparison = await prepare({ [path]: old, [duplicate]: old }, { [path]: current, [duplicate]: old }, [path]);
  try {
    expect(comparison.subjects[0].summary).toMatchObject({ state: 'unavailable', itemChanges: [] });
    const item = comparison.bounded.current.items.find(item => item.path === path)!;
    const raw = vi.fn();
    render(<ACDIndexedCollection selection={collectionFor(comparison, item)} comparison={comparison} isDarkMode={false} initialExpandedId={item.id} onShowRaw={raw} />);
    fireEvent.click(await screen.findByRole('button', { name: 'View Raw Diff' }));
    expect(raw).toHaveBeenCalledWith(expect.objectContaining({ path }), undefined);
    expect(new TextDecoder().decode(comparison.current.original(`${comparison.current.metadata.previewPath}/${path}`))).toBe(current);
  } finally { comparison.dispose(); }
});

it('cancels and releases the previous expanded pair before opening another declaration', async () => {
  const before = definition(declaration('parameter', 'Tag10') + declaration('parameter', 'Tag20'));
  const after = definition(declaration('parameter', 'Tag10', 'REAL') + declaration('parameter', 'Tag20', 'BOOL'));
  const comparison = await prepare({ [aoiPath]: before }, { [aoiPath]: after }, [aoiPath]);
  try {
    const item = comparison.bounded.current.items.find(item => item.name === 'Tag10')!;
    const resolve = vi.fn((_id: string, _signal?: AbortSignal) => new Promise<BoundedPreviewDetail>(() => {}));
    const releaseDetail = vi.fn(comparison.bounded.releaseDetail);
    const view = render(<ACDIndexedCollection selection={collectionFor(comparison, item)} comparison={{ ...comparison, bounded: { ...comparison.bounded, resolve, releaseDetail } }} isDarkMode={false} />);
    expect(resolve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Tag10' }));
    await waitFor(() => expect(resolve).toHaveBeenCalledOnce());
    const previousSignal = resolve.mock.calls[0][1]!;
    expect(previousSignal.aborted).toBe(false);
    const released = releaseDetail.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Expand Tag20' }));
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
    expect(previousSignal.aborted).toBe(true);
    expect(releaseDetail.mock.calls.length).toBeGreaterThan(released);
    const currentSignal = resolve.mock.calls[1][1]!;
    view.unmount();
    expect(currentSignal.aborted).toBe(true);
  } finally { comparison.dispose(); }
});
