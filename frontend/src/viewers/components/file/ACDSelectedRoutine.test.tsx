import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExplodedPreviewIndex, VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import ACDSelectedRoutine from './ACDSelectedRoutine';

const load = vi.hoisted(() => vi.fn());
vi.mock('ladder-visualizer', async importOriginal => ({
  ...await importOriginal<typeof import('ladder-visualizer')>(),
  loadExplodedPreviewRoutine: (...args: unknown[]) => load(...args),
}));
vi.mock('./l5x/L5XRoutineViewer', () => ({ L5XRoutineViewer: () => <div>Selected routine body</div> }));

const index = { available: true } as ExplodedPreviewIndex;
const source: VerifiedExplodedPreviewSource = { entries: [], readBytes: vi.fn() };
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('selected ACD routine descriptions', () => {
  it.each(['RLL', 'ST', 'FBD'] as const)('displays the existing normalized %s description', async type => {
    const actual = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    const description = `  ${type} routine description & exact\nnext line  `;
    const body = type === 'RLL' ? '<RLLContent/>' : type === 'ST' ? '<STContent><Line Number="0">Value := 1;</Line></STContent>'
      : '<FBDContent><Sheet Number="1"/></FBDContent>';
    const xml = `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="34.01" TargetName="Controller" TargetType="Controller"><Controller Name="Controller"><Programs><Program Name="Main"><Routines><Routine Name="Logic" Type="${type}"><Description><![CDATA[${description}]]></Description>${body}</Routine></Routines></Program></Programs></Controller></RSLogix5000Content>`;
    const routine = actual.parseString(xml, 'l5x').data?.programs[0].routines[0];
    expect(routine?.description).toBe(description);
    load.mockResolvedValue({ routine, diagnostics: [] });
    render(<ACDSelectedRoutine index={index} source={source} selection={{ id: 'routine.xml', sourcePath: 'routine.xml', name: 'Logic', type }} showRaw={vi.fn()} />);
    expect(await screen.findByText(description, { normalizer: value => value })).toBeVisible();
    expect(screen.getByText('Selected routine body')).toBeVisible();
    expect(source.readBytes).not.toHaveBeenCalled();
  });

  it('keeps unsupported routines limited to available headers and original inspection', async () => {
    load.mockResolvedValue({ diagnostics: [], sourceElements: [{ name: 'Routine', sourcePath: '/Routine', attributes: { Name: 'Chart', Type: 'SFC' } }], sourceElementPath: '/Routine' });
    render(<ACDSelectedRoutine index={index} source={source} selection={{ id: 'chart.xml', sourcePath: 'chart.xml', name: 'Chart', type: 'SFC' }} showRaw={vi.fn()} />);
    expect(await screen.findByText('Routine properties')).toBeVisible();
    expect(screen.getByText('Graphical preview is unavailable for SFC routines.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'View original' })).toBeVisible();
    expect(screen.queryByText('Selected routine body')).not.toBeInTheDocument();
    expect(source.readBytes).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'])('hides the old source immediately and ignores its late %s after replacement', async outcome => {
    const routine = { name: 'Logic', type: 'ST', description: 'old captured description' };
    load.mockResolvedValueOnce({ routine, diagnostics: [] });
    const selection = { id: 'routine.xml', sourcePath: 'routine.xml', name: 'Logic', type: 'ST' as const };
    const view = render(<ACDSelectedRoutine index={index} source={source} selection={selection} showRaw={vi.fn()} />);
    expect(await screen.findByText('old captured description')).toBeVisible();
    let finish!: (value: unknown) => void;
    let fail!: (reason: unknown) => void;
    load.mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
    const replacement = { ...source };
    view.rerender(<ACDSelectedRoutine index={index} source={replacement} selection={selection} showRaw={vi.fn()} />);
    expect(screen.queryByText('old captured description')).not.toBeInTheDocument();
    expect(screen.getByText('Loading routine…')).toBeVisible();
    view.unmount();
    await act(async () => {
      if (outcome === 'success') finish({ routine, diagnostics: [] });
      else fail(new Error('discarded old request'));
    });
    expect(screen.queryByText('Selected routine body')).not.toBeInTheDocument();
    expect(load.mock.calls[1][3].signal.aborted).toBe(true);
  });
});
