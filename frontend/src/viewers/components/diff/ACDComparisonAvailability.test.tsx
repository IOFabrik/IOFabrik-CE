import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { ACDBoundedDetails } from './ACDBoundedDetails';
import { ACDIndexedCollection } from './ACDIndexedCollection';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

it.each(['physical file', 'context entry', 'tag collection'] as const)('shows per-side %s notices only in Developer Mode', async view => {
  const tag = (description: string) => `<Tag Name="Value" TagType="Base" DataType="UnavailableUDT"><Description>${description}</Description></Tag>`;
  const pair = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', { [tagPath]: tag('Before') }),
    revision(2, 'Projects/Plant.ACD', { [tagPath]: tag('After') }), view === 'context entry' ? [stPath] : [tagPath, stPath],
  )), new AbortController().signal);
  const navigation = buildBoundedCapturedACDNavigation(pair);
  const item = pair.bounded.current.items.find(entry => entry.kind === 'tag' && entry.path === tagPath)!;
  const selectedId = view === 'physical file' ? pair.subjects[0].id : item.id;
  const detail = await pair.bounded.resolve(selectedId);
  expect(detail.state).toBe(view === 'context entry' ? 'context' : 'changed');
  const collection = [...navigation.selections.values()].find(entry => entry.collection?.side === 'current' && entry.title === 'Controller Tags')!;
  const viewer = (showDeveloperDetails: boolean) => view === 'tag collection'
    ? <ACDIndexedCollection selection={collection} comparison={pair} isDarkMode={false} showDeveloperDetails={showDeveloperDetails} />
    : <ACDBoundedDetails detail={detail} isDarkMode={false} showDeveloperDetails={showDeveloperDetails} />;
  const rendered = render(viewer(false));
  if (view === 'tag collection') {
    fireEvent.click(screen.getByRole('button', { name: 'Expand Value' }));
    await screen.findByRole('region', { name: 'Captured PLC comparison details' });
  }
  expect(screen.queryByText('Previous version notices')).not.toBeInTheDocument();
  expect(screen.queryByText('Current version notices')).not.toBeInTheDocument();
  rendered.rerender(viewer(true));

  for (const [label, value] of [['Previous version', detail.entries[0].previous], ['Current version', detail.entries[0].current]] as const) {
    expect(value?.declaration?.model?.kind).toBe('tag');
    const issue = value?.declaration?.diagnostics.find(issue => issue.code === 'PREVIEW_MISSING_TYPE_DEFINITION');
    expect(issue, `${label} must retain its unresolved type notice`).toBeDefined();
    expect(issue!.path).toBe(tagPath);
    expect(issue!.message).toContain('UnavailableUDT');
    const summary = screen.getByText(`${label} notices`);
    fireEvent.click(summary);
    expect(within(summary.closest('details')!).getByText(issue!.message)).toBeVisible();
    expect(summary.closest('details')).not.toHaveTextContent(stPath);
  }
  expect(screen.getAllByText('Before').some(element => !element.closest('details:not([open])'))).toBe(true);
  expect(screen.getAllByText('After').some(element => !element.closest('details:not([open])'))).toBe(true);
  rendered.rerender(viewer(false));
  expect(screen.queryByText('Previous version notices')).not.toBeInTheDocument();
  expect(screen.queryByText('Current version notices')).not.toBeInTheDocument();
});
