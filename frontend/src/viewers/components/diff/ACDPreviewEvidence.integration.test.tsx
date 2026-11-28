import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { capture, contentRoot, revision, stPath, tagPath } from './acd-comparison-fixtures.test-support';
import { openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { ACDBoundedDetails } from './ACDBoundedDetails';
import { ACDOriginalSource } from './ACDOriginalSource';
import { downloadCapturedOriginal } from './captured-download.test-support';

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(
      ...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
}));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

const tag = (body: string) => `<Tag Name="Value" TagType="Base" DataType="DINT">${body}</Tag>`;
const dataType = (body: string) => '<DataType Name="Packet" Family="NoFamily" Class="User"><Members>'
  + `<Member Name="Field" DataType="DINT">${body}</Member></Members></DataType>`;
const cases = [
  { name: 'tag description', path: tagPath, before: tag('<Description>Known</Description>'),
    after: tag('<Description><VendorText>opaque</VendorText></Description>') },
  { name: 'tag comments', path: tagPath, before: tag('<Comments><Comment Operand=".0">Known</Comment></Comments>'),
    after: tag('<Comments><VendorComment>opaque</VendorComment></Comments>') },
  { name: 'datatype member description', path: `${contentRoot}/DataTypes/Packet.xml`,
    before: dataType('<Description>Known</Description>'),
    after: dataType('<Description><VendorText>opaque</VendorText></Description>') },
];

it.each(cases)('keeps unsupported $name unavailable while retaining Raw and healthy subjects', async input => {
  // Controlled transport fixture: host verification is mocked; the installed
  // public library and the application's captured comparison/renderers are real.
  const delivered = ACDComparisonCapture.createFrom(capture(
    revision(1, undefined, { [input.path]: input.before }),
    revision(2, undefined, { [input.path]: input.after }), [input.path, stPath],
  ));
  const pair = await openBoundedCapturedACDComparison(delivered, new AbortController().signal);
  try {
    const [blocked, healthy] = pair.subjects;
    expect(blocked.summary?.state).toBe('unavailable');
    const detail = await pair.bounded.resolve(blocked.id);
    expect(detail.state).toBe('unavailable');
    expect(detail.entries.flatMap(entry => entry.changes)).toEqual([]);
    const diagnostics = [...detail.diagnostics, ...detail.entries.flatMap(entry => entry.current?.declaration?.diagnostics ?? [])];
    expect(diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ path: input.path })]));

    const showRaw = vi.fn();
    const view = render(<ACDBoundedDetails detail={detail} isDarkMode={false} onShowRaw={showRaw} />);
    expect(screen.getByText('A structured view is unavailable for this selection.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'View Raw Diff' }));
    expect(showRaw).toHaveBeenCalledOnce();

    const original = pair.rawSubjects.find(subject => subject.record.file.path.endsWith('/' + input.path))!;
    expect(original).toBeDefined();
    view.rerender(<ACDOriginalSource comparison={pair} selectedId={original.id} onSelect={() => {}} repoPath="/controlled" />);
    expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(new TextEncoder().encode(input.after)));
    view.unmount();

    expect(healthy.summary?.state).toBe('changed');
    expect((await pair.bounded.resolve(healthy.id)).state).toBe('changed');
  } finally { pair.dispose(); }
});
