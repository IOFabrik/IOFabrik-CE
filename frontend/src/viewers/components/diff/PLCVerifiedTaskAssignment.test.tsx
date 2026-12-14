import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { contentRoot } from './acd-comparison-fixtures.test-support';
import { assertExactPlcRaw, findPlcEntries, plcBridge, plcDocument, plcFormats, renderPairedPlc, type PairedPlcFixture } from './plc-comparison-transport.test-support';

const taskA = `${contentRoot}/Tasks/A.xml`, taskB = `${contentRoot}/Tasks/B.xml`;
const programName = 'TaskMoveProgram';
const programPath = `${contentRoot}/Programs/${programName}/${programName}.xml`;
const scheduled = `<ScheduledProgram Name="${programName}"/>`;
const task = (name: string, programs: string) => `<Task Name="${name}" Type="CONTINUOUS"><ScheduledPrograms>${programs}</ScheduledPrograms></Task>`;
const program = (name: string) => `<Program Name="${programName}" ExecutingTaskName="${name}"><Tags/><Parameters/><LocalTags/><Routines/></Program>`;
const moveFixture = (control?: 'conflicting' | 'ambiguous' | 'case-ambiguous' | 'unavailable', side: 'previous' | 'current' = 'previous'): PairedPlcFixture => {
  const previousFiles: Record<string, string> = { [programPath]: program('A'), [taskA]: task('A', scheduled), [taskB]: task('B', '') };
  const currentFiles: Record<string, string> = { [programPath]: program('B'), [taskA]: task('A', ''), [taskB]: task('B', scheduled) };
  if (control) {
    const files = side === 'previous' ? previousFiles : currentFiles;
    const assignedPath = side === 'previous' ? taskA : taskB, otherPath = side === 'previous' ? taskB : taskA;
    const assignedName = side === 'previous' ? 'A' : 'B', otherName = side === 'previous' ? 'B' : 'A';
    if (control === 'conflicting') { files[assignedPath] = task(assignedName, ''); files[otherPath] = task(otherName, scheduled); }
    else if (control === 'case-ambiguous') files[assignedPath] = task(assignedName, scheduled + `<ScheduledProgram Name="${programName.toLowerCase()}"/>`);
    else files[assignedPath] = task(assignedName, control === 'ambiguous' ? scheduled + scheduled : '<ScheduledProgram/>');
  }
  const document = (files: Record<string, string>) => plcDocument(`<Tasks>${files[taskA]}${files[taskB]}</Tasks><Programs>${files[programPath]}</Programs>`);
  return { previousFiles, currentFiles, previousL5X: document(previousFiles), currentL5X: document(currentFiles),
    subjects: Object.keys(previousFiles).filter(path => previousFiles[path] !== currentFiles[path]) };
};

it.each(plcFormats)('shows the verified task move once in schedules through the %s viewer', async format => {
  const fixture = moveFixture();
  renderPairedPlc(format, fixture, 'verified-task-move', { developerModeEnabled: format === 'ACD' });
  for (const [name, before, after] of [['A', programName, 'No entries'], ['B', 'No entries', programName]]) {
    fireEvent.click((await findPlcEntries(name))[0]);
    const table = await screen.findByRole('table', { name: 'Scheduled program order' });
    const cells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell');
    expect(cells[0]).toHaveTextContent(before);
    expect(cells[1]).toHaveTextContent(after);
  }
  const programs = await findPlcEntries(programName, true);
  for (const entry of programs) expect(within(entry).queryByText('Modified')).not.toBeInTheDocument();
  fireEvent.click(programs[0]);
  if (format === 'ACD') {
    await screen.findByText('The captured source differs. No supported PLC field changes were established.');
    expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
    const evidence = within(await screen.findByRole('table', { name: 'Exported property changes' }));
    expect(evidence.getByRole('row', { name: 'ExecutingTaskName modified A B' })).toBeVisible();
  } else {
    await screen.findByText(/Context only\. No change was reported by supported comparisons for this entry/);
    expect(screen.queryByRole('table', { name: 'Exported property changes' })).not.toBeInTheDocument();
  }
  if (format === 'ACD') expect(plcBridge.project.mock.calls.some(([, request]) => request.kind === 'declaration')).toBe(false);
  await assertExactPlcRaw(format, fixture, programPath);
}, 15_000);

const controls = [
  ...plcFormats.flatMap(format => (['previous', 'current'] as const).flatMap(side =>
    (['conflicting', 'ambiguous', 'unavailable'] as const).map(control => ({ format, side, control })))),
  ...plcFormats.map(format => ({ format, side: 'previous' as const, control: 'case-ambiguous' as const })),
];

it.each(controls)('retains the program assignment field with $side $control schedule evidence through $format', async ({ format, side, control }) => {
  const fixture = moveFixture(control, side);
  renderPairedPlc(format, fixture, `${side}-${control}-task-assignment`, { developerModeEnabled: format === 'ACD' });
  const programs = await findPlcEntries(programName);
  expect(programs.some(entry => within(entry).queryByText('Modified'))).toBe(true);
  fireEvent.click(programs[0]);
  const evidence = within(await screen.findByRole('table', { name: 'Exported property changes' }));
  expect(evidence.getByRole('row', { name: 'ExecutingTaskName modified A B' })).toBeVisible();
  if (format === 'ACD') {
    const supported = within(screen.getByRole('table', { name: 'Property comparison' }));
    expect(supported.getByRole('row', { name: 'executingTaskName A B' })).toBeVisible();
  }
  await assertExactPlcRaw(format, fixture, programPath);
}, 15_000);
