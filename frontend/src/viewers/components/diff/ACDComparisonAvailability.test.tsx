import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { buildCapturedACDNavigation, openCapturedACDComparison } from './acd-comparison';
import { ACDSubjectComparison } from './ACDSubjectComparison';
import { NavigationComparisonInspector } from './l5x-layout-diff/NavigationComparisonInspector';

vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ theme: 'light' }) }));

it.each(['physical file', 'context entry', 'tag collection'] as const)('keeps per-side missing definition notices beside supported %s details', async view => {
  const tag = (description: string) => `<Tag Name="Value" TagType="Base" DataType="UnavailableUDT"><Description>${description}</Description></Tag>`;
  const pair = await openCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, 'Projects/Plant.ACD', { [tagPath]: tag('Before') }),
    revision(2, 'Projects/Plant.ACD', { [tagPath]: tag('After') }), [tagPath, stPath],
  )), new AbortController().signal);
  const navigation = buildCapturedACDNavigation(pair);
  const subject = pair.subjects[0];
  const entries = navigation.subjectEntities.get(subject.id)!;
  expect(subject.scoped?.state).toBe('changed');
  const entity = entries[0];
  render(view === 'physical file'
    ? <ACDSubjectComparison subject={subject} entities={entries} onOpen={vi.fn()} onOpenData={vi.fn()} />
    : <NavigationComparisonInspector entity={view === 'context entry' ? { ...entity, changes: [] }
      : Object.values(navigation.entitiesByTabId).find(candidate => candidate.newSelection?.data.type === 'controller-tags')!}
      isDarkMode={false} onOpen={vi.fn()} />);

  for (const [label, revision] of [['Previous version', pair.previous], ['Current version', pair.current]] as const) {
    const availability = revision.preview!.availability.find(file => file.path === tagPath)!;
    expect(availability.state).toBe('partial');
    const issue = availability.diagnostics.find(issue => issue.code === 'PREVIEW_MISSING_TYPE_DEFINITION')!;
    expect(issue.message).toContain('UnavailableUDT');
    expect(within(screen.getByRole('status', { name: `${label} ${tagPath} availability` })).getByText(issue.message)).toBeVisible();
  }
  expect(screen.getByText('Before')).toBeVisible();
  expect(screen.getByText('After')).toBeVisible();
  expect(screen.queryByRole('status', { name: new RegExp(stPath) })).not.toBeInTheDocument();
});
