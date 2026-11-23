import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DiffRenderer } from '../shared/DiffRenderer';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
import { openBoundedCapturedACDComparison } from './bounded-acd-comparison';
import { ACDBoundedDetails } from './ACDBoundedDetails';
import { downloadCapturedOriginal } from './captured-download.test-support';
import { capture, contentRoot, revision, routinePath, stPath, tagPath } from './acd-comparison-fixtures.test-support';

const bridge = vi.hoisted(() => ({ capture: vi.fn(), other: vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  ProjectCapturedACDPreviewXML: (...args: unknown[]) => {
    const pending = import('./captured-projection.test-support').then(module => module.projectCapturedXMLFixture(...args as Parameters<typeof module.projectCapturedXMLFixture>));
    return Object.assign(pending, { cancelOn: () => pending });
  },
  CaptureACDComparison: bridge.capture, CaptureFileComparison: bridge.other,
}));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'context-watch', state: 'unavailable' })),
  CheckComparisonWatch: vi.fn(async () => ({ state: 'unavailable' })), ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../domain/repo/context/RepoContext', () => ({ useRepo: () => ({ operationInProgress: false, ldsdkEnabled: false }) }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'light' }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

const cases = (['program', 'aoi'] as const).flatMap(owner => (['ST', 'RLL', 'FBD'] as const)
  .flatMap(language => [false, true].map(multiple => ({ owner, language, multiple, descriptorOnly: false }))));
cases.push(...(['program', 'aoi'] as const).flatMap(owner => [false, true]
  .map(multiple => ({ owner, language: 'ST' as const, multiple, descriptorOnly: true }))));

it('opens exact captured Raw originals for a neutral multi-body routine source change', async () => {
  const previous = '<Routine Name="Logic" Type="RLL"><RLLContent><Rung Number="0" Type="N"><Text>OTE(CurrentOnly);</Text></Rung></RLLContent><RLLContent><Rung Number="0" Type="N"><Text>OTE(PendingOnly);</Text></Rung></RLLContent></Routine>';
  const current = `\n${previous}\n`;
  const pair = capture(revision(1, undefined, { [routinePath]: previous, [stPath]: 'unchanged\n' }),
    revision(2, undefined, { [routinePath]: current, [stPath]: 'unchanged\n' }), [routinePath]);
  bridge.capture.mockResolvedValue(pair);
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: pair.files[0].path,
    absoluteFilePath: `/repo/${pair.files[0].path}`, fileStatus: 'modified' })} />);
  const details = await screen.findByRole('region', { name: 'PLC entry comparison' }, { timeout: 10000 });
  await within(details).findAllByText(/Separate routine edit body views are unavailable|A structured view is unavailable/, {}, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  expect(await screen.findByRole('button', { name: 'Download current original' })).toBeVisible();
  expect(Array.from(await downloadCapturedOriginal('previous'))).toEqual(Array.from(new TextEncoder().encode(previous)));
  expect(Array.from(await downloadCapturedOriginal('current'))).toEqual(Array.from(new TextEncoder().encode(current)));
  expect(bridge.capture).toHaveBeenCalledOnce();
  expect(bridge.other).not.toHaveBeenCalled();
});

it('retains neutral RLL edit bodies in captured originals while refusing their combined apparent context', async () => {
  const source = '<Routine Name="Logic" Type="RLL"><RLLContent><Rung Number="0" Type="N"><Text>OTE(CurrentOnly);</Text></Rung></RLLContent><RLLContent><Rung Number="0" Type="N"><Text>OTE(PendingOnly);</Text></Rung></RLLContent></Routine>';
  const extra = { [routinePath]: source, [stPath]: 'unchanged\n' };
  const comparison = await openBoundedCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
    revision(1, undefined, extra), revision(2, undefined, extra), [tagPath],
  )), new AbortController().signal);
  try {
    const item = comparison.bounded.current.items.find(item => item.kind === 'routine' && item.name === 'Logic')!;
    const detail = await comparison.bounded.resolve(item.id);
    const routine = detail.entries[0].current?.routine?.routine;
    expect(routine?.rungs?.map(rung => rung.raw).join(' ')).toContain('CurrentOnly');
    expect(routine?.rungs?.map(rung => rung.raw).join(' ')).toContain('PendingOnly');
    for (const side of [comparison.previous, comparison.current]) {
      expect(new TextDecoder().decode(side.original(`Projects/Plant.preview/${routinePath}`))).toBe(source);
    }
    render(<ACDBoundedDetails detail={detail} isDarkMode={false} />);
    expect(screen.getAllByText(/Separate routine edit body views are unavailable/)).toHaveLength(2);
    for (const side of ['Previous', 'Current']) {
      expect(screen.getByRole('region', { name: `${side} version routine source` })).not.toHaveTextContent(/CurrentOnly|PendingOnly/);
    }
  } finally { comparison.dispose(); }
});

it.each(cases)('preserves $owner $language context body boundaries, multiple=$multiple, descriptorOnly=$descriptorOnly', async ({ owner, language, multiple, descriptorOnly }) => {
  const body = (name: string) => language === 'ST' ? `<STContent><Line Number="0">${name} := 1;</Line></STContent>`
    : language === 'RLL' ? `<RLLContent><Rung Number="0" Type="N"><Text>OTE(${name});</Text></Rung></RLLContent>`
      : `<FBDContent><Sheet Number="1"><IRef ID="1" X="0" Y="0" Operand="${name}"/></Sheet></FBDContent>`;
  const path = owner === 'program' ? routinePath : `${contentRoot}/AddOnInstructionDefinitions/Calc/Routines/Logic.xml`;
  const source = descriptorOnly ? '<Routine Name="Logic" Type="ST"/>'
    : `<Routine Name="Logic" Type="${language}">${owner === 'program' && language === 'ST' && !multiple
      ? '<STContent/>' : body('CurrentOnly') + (multiple ? body('PendingOnly') : '')}</Routine>`;
  const extra = { [path]: source, [stPath]: 'CurrentOnly := 1;\n', ...(owner === 'aoi' ? {
    [`${contentRoot}/AddOnInstructionDefinitions/Calc/Calc.xml`]: '<AddOnInstructionDefinition Name="Calc" Revision="1.0"><Parameters/><LocalTags/><Routines/></AddOnInstructionDefinition>',
    ...(descriptorOnly ? { [path.replace(/\.xml$/, '.st')]: 'CurrentOnly := 1;\n' } : {}),
  } : {}), ...(descriptorOnly && multiple ? { [path.replace(/\.xml$/, '.Pending.st')]: 'PendingOnly := 1;\n' } : {}) };
  const currentExtra = Object.fromEntries(Object.entries(extra).map(([file, content]) => [file, `${content}\n`]));
  bridge.capture.mockResolvedValue(capture(revision(1, undefined, extra), revision(2, undefined, currentExtra), [tagPath]));
  render(<DiffRenderer {...buildWorkingTreeDiffRequest({ repoPath: '/repo', filePath: `Projects/Plant.preview/${tagPath}`,
    absoluteFilePath: `/repo/Projects/Plant.preview/${tagPath}`, fileStatus: 'modified' })} />);
  await screen.findByRole('table', { name: 'Member changes' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Show unchanged context' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find changed entry' }), { target: { value: 'Logic' } });
  fireEvent.click(screen.getAllByRole('button', { name: owner === 'program' ? 'Program P / Logic' : 'AOI Calc / Logic' })[0]);
  if (multiple) {
    const details = await screen.findByRole('region', { name: 'PLC entry comparison' });
    expect((await within(details).findAllByText(/Separate routine edit body views are unavailable|A structured view is unavailable/, {}, { timeout: 10000 })).length).toBeGreaterThan(0);
    for (const side of ['Previous', 'Current']) {
      const source = within(details).queryByRole('region', { name: `${side} version routine source` });
      if (source) expect(source).not.toHaveTextContent(/CurrentOnly|PendingOnly/);
    }
  } else {
    const side = await screen.findByRole('region', { name: 'Current version routine source' }, { timeout: 10000 });
    expect(side).not.toHaveTextContent(/body.*unavailable/i);
    if (language === 'FBD') expect(within(side).getByRole('tablist', { name: 'Function block diagram sheets' })).toBeVisible();
    else expect(side).toHaveTextContent('CurrentOnly');
  }
  fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
  const original = await screen.findByRole('button', { name: 'Download current original' });
  const rawPath = language === 'ST' && (owner === 'program' || descriptorOnly) && !(descriptorOnly && multiple)
    ? path.replace(/\.xml$/, '.st') : path;
  expect(original.parentElement).toHaveTextContent(rawPath);
  expect(original.parentElement).not.toHaveTextContent(tagPath);
  expect(Array.from(await downloadCapturedOriginal('current')))
    .toEqual(Array.from(new TextEncoder().encode(currentExtra[rawPath])));
  expect(bridge.other).not.toHaveBeenCalled();
});
