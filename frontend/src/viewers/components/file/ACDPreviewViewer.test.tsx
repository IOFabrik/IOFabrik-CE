import { createHash, webcrypto } from 'node:crypto';
import { Call, CancellablePromise, CancelledRejectionError } from '@wailsio/runtime';
import { installStartupGuard } from '../../../app/startup/startupGuard';
import { StrictMode } from 'react';
import { Blob as NodeBlob } from 'node:buffer';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewNotificationState } from '../../../domain/repo/hooks/usePreviewGeneration';
// Authored redistributable fixture from ladder-visualizer's fbd-context/cases.json.
// Its README documents the sanitized topology and cross-scope reference cases.
import fbdContext from './__fixtures__/acd-fbd-context.json';

const mocks = vi.hoisted(() => ({
  outOfDate: [] as Array<{ project: string; files: string[] }>,
  rebuild: vi.fn(),
  read: vi.fn(),
  file: vi.fn(),
  header: vi.fn(),
  metadata: vi.fn(),
  schema: vi.fn(),
  declaration: vi.fn(),
  declarationSchema: vi.fn(),
  properties: vi.fn(),
  propertySignals: [] as AbortSignal[],
  declarationSignals: [] as AbortSignal[],
  fileSignals: [] as AbortSignal[],
  release: vi.fn(),
  revision: vi.fn(),
  generate: vi.fn(),
  notification: null as PreviewNotificationState | null,
  subscribers: new Set<() => void>(),
  sdkEnabled: false,
  busy: false,
  events: new Set<(event: { data: { path: string; eventType: string } }) => void>(),
}));

vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  GetWorkingCopyACDPreviewRevision: (...args: unknown[]) => {
    const result = mocks.revision(...args);
    return { cancelOn: () => result };
  },
  ReadWorkingCopyACDPreview: (...args: unknown[]) => mocks.read(...args),
  ReadWorkingCopyACDPreviewFile: (...args: unknown[]) => {
    const result = mocks.file(...args);
    return Object.assign(result, { cancelOn: (signal: AbortSignal) => { mocks.fileSignals.push(signal); return result; } });
  },
  ReadWorkingCopyACDPreviewXMLHeader: (...args: unknown[]) => {
    const result = mocks.header(...args);
    return Object.assign(result, { cancelOn: () => result });
  },
  ReadWorkingCopyACDPreviewXMLMetadata: (...args: unknown[]) => {
    const result = mocks.metadata(...args);
    if (result instanceof CancellablePromise) return result;
    return Object.assign(result, { cancelOn: () => result });
  },
  ReadWorkingCopyACDPreviewXMLSchema: (...args: unknown[]) => {
    const result = mocks.schema(...args);
    return Object.assign(result, { cancelOn: () => result });
  },
  ReadWorkingCopyACDPreviewXMLDeclaration: (...args: unknown[]) => {
    const result = mocks.declaration(...args);
    return Object.assign(result, { cancelOn: (signal: AbortSignal) => { mocks.declarationSignals.push(signal); return result; } });
  },
  ReadWorkingCopyACDPreviewXMLDeclarationSchema: (...args: unknown[]) => {
    const result = mocks.declarationSchema(...args);
    return Object.assign(result, { cancelOn: () => result });
  },
  ReadWorkingCopyACDPreviewXMLProperties: (...args: unknown[]) => {
    const result = mocks.properties(...args);
    return Object.assign(result, { cancelOn: (signal: AbortSignal) => { mocks.propertySignals.push(signal); return result; } });
  },
  ReleaseWorkingCopyACDPreview: (...args: unknown[]) => mocks.release(...args),
}));
vi.mock('../../../context', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (callback: () => void) => {
    mocks.subscribers.add(callback);
    return () => mocks.subscribers.delete(callback);
  };
  return {
    useRepo: () => ({
      repoPath: 'C:\\Project',
      ldsdkEnabled: mocks.sdkEnabled,
      operationInProgress: mocks.busy,
      generatePreview: mocks.generate,
      previewNotification: useSyncExternalStore(subscribe, () => mocks.notification),
      outOfDateACDs: mocks.outOfDate,
      rebuildACD: mocks.rebuild,
    }),
  };
});
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false }) }));
vi.mock('../../../shared/runtime/events', () => ({
  onEvent: (_name: string, callback: (event: { data: { path: string; eventType: string } }) => void) => {
    mocks.events.add(callback);
    return () => mocks.events.delete(callback);
  },
}));
vi.mock('../text/CodeMirrorTextViewer', () => ({
  default: ({ content }: { content: string }) => <pre aria-label="Original content">{content}</pre>,
}));

import ACDPreviewViewer from './ACDPreviewViewer';

const acdPath = 'C:\\Project\\Controls\\Fixture.ACD';
const root = 'RSLogix5000Content';
const skeleton = root + '/' + root + '.xml';
const routines = root + '/Programs/P/Routines/';
const aoiRoutines = root + '/AddOnInstructionDefinitions/Valve/Routines/';
const originalST = 'Count := 9;\r\n';
const aoiOriginalST = '/* ExportedComment */\r\nCommand := 1;\r\n';
const originalXML = '<Routine Name="Sequence" Type="RLL"><RLLContent><Rung Number="0" Type="N"><Text><![CDATA[CPT(Destination,MissingContact+1);]]></Text></Rung></RLLContent></Routine>\r\n';
const original = (path: string, text: string) => ({
  path,
  size: Buffer.byteLength(text),
  dataBase64: Buffer.from(text).toString('base64'),
});
const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
// Tasks and Logical Model intentionally expose the same semantic destination.
const firstOrganizerEntry = (name: string) => within(screen.getByRole('navigation', { name: 'Project entries' })).getAllByRole('button', { name })[0];

async function openDeclaration(label: string) {
  const match = /^(Controller|Program (.+?)|AOI (.+?)) (tag|parameter|local tag) (.+)$/.exec(label);
  if (!match) throw new Error(`Unknown declaration label: ${label}`);
  const [, scope, program, aoi, kind, name] = match;
  const collection = scope === 'Controller' ? 'Controller Tags' : program ? 'Parameters and Local Tags'
    : kind === 'parameter' ? 'Parameters' : kind === 'local tag' ? 'Local Tags' : 'Tags';
  fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: program || aoi || collection } });
  fireEvent.click(firstOrganizerEntry(collection));
  const tableName = program ? 'Parameters and Local Tags' : aoi ? `${aoi} ${collection}` : collection;
  const table = within(await screen.findByRole('table', { name: tableName }));
  if (!table.queryByRole('button', { name: `Collapse ${name}` })) fireEvent.click(table.getByRole('button', { name: `Expand ${name}` }));
}

function fixture(extra: Record<string, string> = {}) {
  const options = 'schema_version: 2\nserialization_format: Xml\nxml_attribute_per_line: false\nomit_export_date: true\nunsafe_skip_dependency_check: false\n';
  const files = {
    '.gitattributes': '* -text\n',
    [root + '/export-options.yaml']: options,
    [skeleton]: '<RSLogix5000Content TargetName="Fixture" TargetType="Controller" SoftwareRevision="34.01"><Controller Name="Fixture"><Programs/></Controller></RSLogix5000Content>',
    [root + '/Tasks/MainTask.xml']: '<Task Name="MainTask" Type="CONTINUOUS"><ScheduledPrograms><ScheduledProgram Name="P"/></ScheduledPrograms></Task>',
    [root + '/Programs/P/P.xml']: '<Program Name="P" MainRoutineName="Logic"><Routines/></Program>',
    [root + '/AddOnInstructionDefinitions/Valve/Valve.xml']: '<AddOnInstructionDefinition Name="Valve"><Routines/></AddOnInstructionDefinition>',
    [routines + 'Logic.xml']: '<Routine Name="Logic" Type="ST"><STContent/></Routine>',
    [routines + 'Logic.st']: originalST,
    [routines + 'Sequence.xml']: originalXML,
    [aoiRoutines + 'Logic.xml']: '<Routine Name="Logic" Type="ST"><STContent/></Routine>',
    [aoiRoutines + 'Logic.st']: aoiOriginalST,
    ...extra,
  };
  const manifest = JSON.stringify({
    schemaVersion: 2,
    source: { path: 'Controls/Fixture.ACD', sha256: sha256(''), sizeBytes: 0 },
    generator: {
      helperVersion: 'test',
      vendorRevision: '923a9675a53637515c8a5088ff7eed41a9b3eb82',
      formatVersion: 2,
      configurationSha256: sha256(options),
    },
    files: Object.entries(files).map(([path, text]) => ({ path, sizeBytes: Buffer.byteLength(text), sha256: sha256(text) })),
  });
  // The Go service separately verifies the manifest and ACD bytes.
  return {
    status: 'verified',
    revision: 'first',
    files: [original('manifest.json', manifest), ...Object.entries(files).map(([path, text]) => original(path, text))],
  };
}

function capture(data: ReturnType<typeof fixture>, snapshotId = 'snapshot') {
  const readFile = (path: string, offset: number, length: number) => {
    const original = data.files.find(file => file.path === path);
    if (!original) throw new Error('Unknown captured file');
    return Buffer.from(original.dataBase64, 'base64').subarray(offset, offset + length).toString('base64');
  };
  mocks.file.mockImplementation(async (_project, _acd, _snapshot, path, offset, length) => readFile(path, offset, length));
  mocks.header.mockImplementation(async (_project, _acd, _snapshot, path, limit) => {
    const prefix = Buffer.from(readFile(path, 0, limit), 'base64').toString('utf8');
    const header = /^<[\w:.-]+(?:[^"'<>]|"[^"]*"|'[^']*')*>/.exec(prefix)?.[0];
    if (!header) throw new Error('Unreadable fixture header');
    return Buffer.from(header).toString('base64');
  });
  mocks.schema.mockImplementation(async (_project, _acd, _snapshot, path, limit) => readFile(path, 0, limit));
  const xml = (path: string) => new DOMParser().parseFromString(Buffer.from(
    data.files.find(file => file.path === path)!.dataBase64, 'base64').toString(), 'text/xml').documentElement;
  const serialize = (element: Element, limit: number) => {
    const text = new XMLSerializer().serializeToString(element);
    if (Buffer.byteLength(text) > limit) throw new Error('Projection exceeds bound');
    return Buffer.from(text).toString('base64');
  };
  mocks.metadata.mockImplementation(async (_project, _acd, _snapshot, path, selectedPaths: string[], limit) => {
    const original = xml(path);
    const project = (element: Element, current = ''): Element => {
      const copy = element.cloneNode(false) as Element;
      for (const child of element.children) {
        const childPath = current ? current + '/' + child.tagName : child.tagName;
        if (selectedPaths.some(selected => selected === childPath || selected.startsWith(childPath + '/'))) {
          copy.appendChild(project(child, childPath));
        }
      }
      return copy;
    };
    return serialize(project(original), limit);
  });
  const projectDeclaration = (path: string, kind: string, name: string) => {
    const element = xml(path), tag = kind === 'tag' ? 'Tag' : kind === 'localTag' ? 'LocalTag' : 'Parameter';
    if (element.tagName === tag) return element;
    const wrapper = tag === 'Tag' ? 'Tags' : tag === 'LocalTag' ? 'LocalTags' : 'Parameters';
    const matches = [...element.children].filter(child => child.tagName === wrapper).flatMap(child => [...child.children])
      .filter(child => child.tagName === tag && child.getAttribute('Name')?.toUpperCase() === name.toUpperCase());
    if (matches.length !== 1) throw new Error('Missing or ambiguous declaration');
    const owner = element.cloneNode(false) as Element;
    const collection = element.ownerDocument.createElement(wrapper);
    collection.appendChild(matches[0].cloneNode(true));
    owner.appendChild(collection);
    return owner;
  };
  mocks.declaration.mockImplementation(async (_project, _acd, _snapshot, path, kind, name, limit) =>
    serialize(projectDeclaration(path, kind, name), limit));
  mocks.declarationSchema.mockImplementation(async (_project, _acd, _snapshot, path, kind, name, limit) => {
    const element = projectDeclaration(path, kind, name);
    const prune = (node: Element) => {
      node.removeAttribute('Value');
      node.removeAttribute('ForceValue');
      for (const child of [...node.childNodes]) {
        if (child.nodeType !== Node.ELEMENT_NODE || (child as Element).tagName === 'Element') child.remove();
        else prune(child as Element);
      }
    };
    prune(element);
    return serialize(element, limit);
  });
  mocks.properties.mockImplementation(async (_project, _acd, _snapshot, path, kind, limit) => {
    const element = xml(path);
    const allowed: Record<string, string[]> = {
      controller: ['Controller', 'Description'],
      program: ['Description'], aoi: ['Description', 'RevisionNote', 'AdditionalHelpText'],
      task: ['Description', 'EventInfo', 'ScheduledPrograms', 'ScheduledProgram'],
      module: ['Description', 'EKey', 'Ports', 'Port', 'Bus', 'Communications', 'Connections', 'Connection', 'InputTag', 'OutputTag'],
    };
    const prune = (node: Element) => [...node.children].forEach(child => {
      if (!allowed[kind].includes(child.tagName)) child.remove();
      else prune(child);
    });
    prune(element);
    return serialize(element, limit);
  });
  return { ...data, snapshotId, files: data.files.map(({ path, size }) => ({ path, size })) };
}

describe('Explorer ACD preview', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    mocks.propertySignals.length = 0;
    mocks.declarationSignals.length = 0;
    mocks.fileSignals.length = 0;
    mocks.sdkEnabled = false;
    mocks.busy = false;
    mocks.notification = null;
    mocks.revision.mockResolvedValue('first');
    mocks.release.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens controller, task and program properties in reusable common-shell tabs with independent expansion', async () => {
    mocks.read.mockResolvedValue(capture(fixture()));
    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Controller Fixture' }));
    expect(await screen.findByRole('tab', { name: 'Controller Properties' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('row', { name: 'Name Fixture' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse MainTask' }));
    expect(screen.getByRole('tab', { name: 'Controller Properties' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'MainTask' }));
    expect(await screen.findByRole('tab', { name: 'MainTask Properties' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('row', { name: 'Type CONTINUOUS' })).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Open scheduled program P' }));
    expect(await screen.findByRole('tab', { name: 'P Properties' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('row', { name: 'MainRoutineName Logic' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Controller Fixture' }));
    expect(screen.getAllByRole('tab', { name: 'Controller Properties' })).toHaveLength(1);
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Hide navigator' }));
    expect(screen.queryByRole('textbox', { name: 'Find organizer entry' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show navigator' }));
    expect(screen.getByRole('textbox', { name: 'Find organizer entry' })).toBeVisible();
  });

  it('loads properties with live request scopes under the application StrictMode', async () => {
    mocks.read.mockResolvedValue(capture(fixture()));
    const view = render(<StrictMode><ACDPreviewViewer filePath={acdPath} /></StrictMode>);
    fireEvent.click(await screen.findByRole('button', { name: 'Controller Fixture' }));
    expect(await screen.findByRole('row', { name: 'Name Fixture' })).toBeVisible();
    expect(mocks.propertySignals.some(signal => !signal.aborted)).toBe(true);
    view.unmount();
    expect(mocks.propertySignals.every(signal => signal.aborted)).toBe(true);
  });

  it('reuses one program properties tab across task and logical model occurrences', async () => {
    mocks.read.mockResolvedValue(capture(fixture()));
    render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller Fixture' });
    fireEvent.click(screen.getByRole('button', { name: 'P' }));
    expect(await screen.findByRole('tab', { name: 'P Properties' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Logical Model' }));
    const programs = screen.getAllByRole('button', { name: 'P' });
    expect(programs).toHaveLength(2);
    fireEvent.click(programs[1]);
    expect(screen.getAllByRole('tab', { name: 'P Properties' })).toHaveLength(1);
    expect(mocks.properties.mock.calls.filter(call => call[4] === 'program')).toHaveLength(1);
  });

  it('resolves padded schedule names through the same program identity as the organizer', async () => {
    mocks.read.mockResolvedValue(capture(fixture({
      [root + '/Tasks/MainTask.xml']: '<Task Name="MainTask" Type="CONTINUOUS"><ScheduledPrograms><ScheduledProgram Name=" p "/></ScheduledPrograms></Task>',
    })));
    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'MainTask' }));
    fireEvent.click(await screen.findByRole('button', { name: /Open scheduled program.*p/i }));
    expect(await screen.findByRole('tab', { name: 'P Properties' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(firstOrganizerEntry('P'));
    expect(screen.getAllByRole('tab', { name: 'P Properties' })).toHaveLength(1);
  });

  it('cannot revive a closed properties tab with a delayed result and keeps another tab usable', async () => {
    mocks.read.mockResolvedValue(capture(fixture()));
    const properties = mocks.properties.getMockImplementation()!;
    let finish: (value: string) => void = () => {};
    mocks.properties.mockImplementation((...args) => args[4] === 'controller'
      ? new Promise(resolve => { finish = resolve; }) : properties(...args));
    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Controller Fixture' }));
    const controller = await screen.findByRole('tab', { name: 'Controller Properties' });
    await waitFor(() => expect(mocks.properties).toHaveBeenCalled());
    fireEvent.click(within(controller).getByRole('button', { name: 'Close tab' }));
    expect(mocks.propertySignals[0].aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'MainTask' }));
    expect(await screen.findByRole('row', { name: 'Type CONTINUOUS' })).toBeVisible();
    await act(async () => finish(await properties('C:\\Project', 'Controls/Fixture.ACD', 'snapshot', skeleton, 'controller', 8 << 20)));
    expect(screen.queryByRole('tab', { name: 'Controller Properties' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'MainTask Properties' })).toHaveAttribute('aria-selected', 'true');
    expect(mocks.propertySignals[mocks.propertySignals.length - 1].aborted).toBe(false);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it('keeps two viewer sessions isolated and releases each exact capture on close', async () => {
    const data = fixture();
    mocks.read.mockResolvedValueOnce(capture(data, 'first-session')).mockResolvedValueOnce(capture(data, 'second-session'));
    const first = render(<ACDPreviewViewer filePath={acdPath} />);
    const second = render(<ACDPreviewViewer filePath={'C:\\Project\\Other.ACD'} />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Controller Fixture' })).toHaveLength(2));
    fireEvent.click(within(first.container).getByRole('button', { name: 'Controller Fixture' }));
    expect(await within(first.container).findByRole('tab', { name: 'Controller Properties' })).toBeVisible();
    expect(within(second.container).queryByRole('tab')).not.toBeInTheDocument();
    first.unmount();
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'first-session');
    expect(mocks.release.mock.calls.some(call => call[2] === 'second-session')).toBe(false);
    second.unmount();
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Other.ACD', 'second-session');
  });

  it.each([
    ['Controller Fixture', skeleton],
    ['MainTask', root + '/Tasks/MainTask.xml'],
    ['P', root + '/Programs/P/P.xml'],
    ['Valve', root + '/AddOnInstructionDefinitions/Valve/Valve.xml'],
    ['Controller tag Counter', root + '/Tags/Counter.xml'],
    ['Program P tag Counter', root + '/Programs/P/Tags/Counter.xml'],
    ['Program P parameter Speed', root + '/Programs/P/P.xml'],
    ['AOI Valve local tag State', root + '/AddOnInstructionDefinitions/Valve/Valve.xml'],
    ['Packet', root + '/DataTypes/Packet.xml'],
    ['1756-EN2T Drive', root + '/Modules/Drive.xml'],
  ])('selects %s offline and opens its captured owner original', async (label, path) => {
    const data = fixture({
      [root + '/Tags/Counter.xml']: '<Tag Name="Counter" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Radix="Decimal" Value="42"/></Data></Tag>',
      [root + '/Programs/P/Tags/Counter.xml']: '<Tag Name="Counter" TagType="Base" DataType="BOOL"><Data Format="Decorated"><DataValue DataType="BOOL" Radix="Decimal" Value="1"/></Data></Tag>',
      [root + '/Programs/P/P.xml']: '<Program Name="P" MainRoutineName="Logic"><Parameters><Parameter Name="Speed" DataType="REAL" Usage="Input"><DefaultData Format="Decorated"><DataValue DataType="REAL" Radix="Float" Value="2.5"/></DefaultData></Parameter></Parameters><Routines/></Program>',
      [root + '/AddOnInstructionDefinitions/Valve/Valve.xml']: '<AddOnInstructionDefinition Name="Valve"><LocalTags><LocalTag Name="State" DataType="DINT"><DefaultData Format="Decorated"><DataValue DataType="DINT" Radix="Decimal" Value="7"/></DefaultData></LocalTag></LocalTags><Routines/></AddOnInstructionDefinition>',
      [root + '/DataTypes/Packet.xml']: '<DataType Name="Packet" Family="NoFamily" Class="User"><Members><Member Name="Enabled" DataType="BOOL" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write"/></Members></DataType>',
      [root + '/Modules/Drive.xml']: '<Module Name="Drive" CatalogNumber="1756-EN2T"><Ports><Port Id="1" Address="3"><Bus Size="17"/></Port></Ports></Module>',
    });
    mocks.read.mockResolvedValue(capture(data));
    render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller Fixture' });
    if (/^(Controller|Program |AOI ).* (tag|parameter|local tag) /.test(label)) await openDeclaration(label);
    else {
      fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: label.split(' ').slice(-1)[0] } });
      fireEvent.click(firstOrganizerEntry(label));
    }
    expect(await screen.findByRole('button', { name: 'View original' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (path) })).toHaveAttribute('aria-pressed', 'true');
    expect((await screen.findByLabelText('Original content')).textContent).toBe(Buffer.from(data.files.find(file => file.path === path)!.dataBase64, 'base64').toString());
  });

  it('renders actual FBD sheets, scoped block ports and referenced AOIs without unrelated values', async () => {
    const programPath = root + '/Programs/ProcessSimulation/Routines/MainFBD.xml';
    const scopedBlock = root + '/Programs/ProcessSimulation/Tags/SharedBlock.xml';
    const aoiOwner = root + '/AddOnInstructionDefinitions/ZValve/ZValve.xml';
    const extra: Record<string, string> = { ...fbdContext,
      [programPath]: fbdContext[programPath as keyof typeof fbdContext].replace('</FBDContent>',
        '<Sheet Number="2"><IRef ID="200" X="20" Y="20" Operand="FlowInput"/><ORef ID="201" X="200" Y="20" Operand="FinalOutput"/><Wire FromID="200" ToID="201"/></Sheet></FBDContent>'),
      [scopedBlock]: fbdContext[scopedBlock as keyof typeof fbdContext].replace('Value="0"', 'Value="private-program-value"'),
      [aoiOwner]: fbdContext[aoiOwner as keyof typeof fbdContext].replace('</LocalTags>',
        '<LocalTag Name="UnrelatedDefault" DataType="DINT"><DefaultData><![CDATA[' + 'unrelated-private-value'.repeat(20000) + ']]></DefaultData></LocalTag></LocalTags>'),
    };
    mocks.read.mockResolvedValue(capture(fixture(extra)));
    const { container } = render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller AuthoredFBD' });
    expect(mocks.declarationSchema).not.toHaveBeenCalled();
    expect(mocks.file.mock.calls.some(call => String(call[3]).includes('/Routines/'))).toBe(false);
    fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: 'ProcessSimulation' } });
    fireEvent.click(firstOrganizerEntry('MainFBD'));
    expect(await screen.findByRole('tab', { name: 'Sheet 1' })).toHaveAttribute('aria-selected', 'true');
    const sheet = screen.getByRole('tabpanel', { name: 'Sheet 1' });
    expect(sheet).toHaveTextContent('4 elements and 2 connections.');
    expect(sheet.querySelector('.fbd-instruction-title[aria-label="ADD"]')).not.toBeNull();
    expect(sheet.querySelector('.fbd-instruction-title[aria-label="ValveAOI"]')).not.toBeNull();
    expect(sheet.querySelector('[data-port-id="SourceA"][data-port-direction="input"]')).not.toBeNull();
    expect(sheet.querySelector('[data-port-id="Running"][data-port-direction="output"]')).not.toBeNull();
    expect(sheet.querySelector('[data-port-id="WrongControllerInput"]')).toBeNull();
    expect(sheet.querySelector('[data-port-id="HiddenStatus"]')).toBeNull();
    expect(mocks.declarationSchema).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'snapshot', scopedBlock, 'tag', 'SharedBlock', 256 << 10);
    expect(mocks.file.mock.calls.some(call => call[3] === aoiOwner || call[3] === scopedBlock
      || call[3] === root + '/Tags/SharedBlock.xml' || call[3] === root + '/Programs/Other/Tags/SharedBlock.xml')).toBe(false);
    const projected = await Promise.all([...mocks.metadata.mock.results, ...mocks.declarationSchema.mock.results].map(result => result.value));
    expect(projected.map(value => Buffer.from(value, 'base64').toString()).join('')).not.toMatch(/private-program-value|unrelated-private-value/);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Sheet 1' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Sheet 2' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Sheet 2' })).toHaveTextContent('2 elements and 1 connections.');
    expect(container.querySelector('.fbd-diagram')).toHaveAttribute('data-sheet-number', '2');
    expect(screen.getByRole('tab', { name: 'Sheet 2' })).toHaveFocus();
    expect(mocks.file.mock.calls.filter(call => call[3] === programPath)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    await screen.findByLabelText('Original content');
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    expect(screen.getByRole('tab', { name: 'Sheet 2' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Controller AuthoredFBD' }));
    fireEvent.click(screen.getByRole('tab', { name: 'MainFBD' }));
    expect(screen.getByRole('tab', { name: 'Sheet 2' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: 'ValveAOI' } });
    fireEvent.click(firstOrganizerEntry('Logic'));
    const aoiSheet = await screen.findByRole('tabpanel', { name: 'Sheet 1' });
    expect(aoiSheet.querySelector('.fbd-instruction-title[aria-label="SRTP"]')).not.toBeNull();
    expect(aoiSheet.querySelector('[data-port-id="LocalIn"][data-port-direction="input"]')).not.toBeNull();
    expect(aoiSheet.querySelector('[data-port-id="SourceA"]')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'MainFBD' }));
    expect(screen.getByRole('tab', { name: 'Sheet 2' })).toHaveAttribute('aria-selected', 'true');
    // One selected render plus the explicitly requested original. Tab switches reuse the render.
    expect(mocks.file.mock.calls.filter(call => call[3] === programPath)).toHaveLength(2);
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it('keeps FBD unavailable-context diagnostics, another sheet and original inspection usable', async () => {
    const path = root + '/Programs/ProcessSimulation/Routines/MainFBD.xml';
    const data = fixture({ ...fbdContext,
      [path]: fbdContext[path as keyof typeof fbdContext].replace('</FBDContent>', '<Sheet Number="2"><IRef ID="100" X="20" Y="20" Operand="FlowInput"/></Sheet></FBDContent>'),
    });
    mocks.read.mockResolvedValue(capture(data));
    mocks.declarationSchema.mockRejectedValue(new Error('unavailable captured schema'));
    render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller AuthoredFBD' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: 'ProcessSimulation' } });
    fireEvent.click(firstOrganizerEntry('MainFBD'));
    expect(await screen.findByRole('tab', { name: 'Sheet 1' })).toBeVisible();
    expect(screen.getAllByRole('status').some(status => /schema|metadata|unavailable/i.test(status.textContent ?? ''))).toBe(true);
    expect(screen.getByRole('tabpanel', { name: 'Sheet 1' }).querySelectorAll('.fbd-element-placeholder')).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Sheet 2' }));
    expect(screen.getByRole('tabpanel', { name: 'Sheet 2' })).toHaveTextContent('1 elements and 0 connections.');
    expect(mocks.file.mock.calls.some(call => String(call[3]).includes('/Tags/'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (path) })).toHaveAttribute('aria-pressed', 'true');
    expect((await screen.findByLabelText('Original content')).textContent).toBe(Buffer.from(data.files.find(file => file.path === path)!.dataBase64, 'base64').toString());
  });

  it('navigates exported motion groups and unresolved members and loads configuration only when selected', async () => {
    const data = fixture({
      [root + '/Tags/Motion.xml']: '<Tag Name="Motion" TagType="Base" DataType="MOTION_GROUP"><Data Format="MotionGroup"><MotionGroupParameters CoarseUpdatePeriod="010.0"/></Data></Tag>',
      [root + '/Tags/Axis.xml']: '<Tag Name="Axis" TagType="Base" DataType="AXIS_VIRTUAL"><Data Format="Axis"><AxisParameters MotionGroup="Motion" MaxSpeed="010.0"/></Data></Tag>',
      [root + '/Tags/FreeAxis.xml']: '<Tag Name="FreeAxis" TagType="Base" DataType="AXIS_VIRTUAL"><Data Format="Axis"><AxisParameters MotionGroup=""/></Data></Tag>',
      [root + '/Tags/Orphan.xml']: '<Tag Name="Orphan" TagType="Base" DataType="COORDINATE_SYSTEM"><Data Format="CoordinateSystem"><CoordinateSystemParameters MotionGroupInstance="Missing" DimensionCount="3"/></Data></Tag>',
    });
    mocks.read.mockResolvedValue(capture(data));
    render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller Fixture' });
    expect(mocks.file.mock.calls.some(call => String(call[3]).includes('/Tags/'))).toBe(false);
    fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: 'Motion Groups' } });
    expect(screen.getByRole('button', { name: 'Motion axis Axis' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ungrouped Axes' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Unresolved Motion Members' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Motion axis Axis' }));
    expect(await screen.findByRole('region', { name: 'AxisParameters' })).toHaveTextContent('MaxSpeed010.0');
    expect(mocks.file.mock.calls.filter(call => String(call[3]).includes('/Tags/')).map(call => call[3])).toEqual([root + '/Tags/Axis.xml']);
    fireEvent.click(screen.getByRole('button', { name: 'Motion coordinate system Orphan' }));
    expect(await screen.findByRole('region', { name: 'CoordinateSystemParameters' })).toHaveTextContent('MotionGroupInstanceMissing');
    expect(screen.getByRole('button', { name: 'Motion coordinate system Orphan' }).title).toMatch(/missing or has more than one match/);
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (root + '/Tags/Orphan.xml') })).toHaveAttribute('aria-pressed', 'true');
    expect((await screen.findByLabelText('Original content')).textContent).toContain('MotionGroupInstance="Missing"');
  });

  it('selects same-named controller and program declarations without accepting a late result from another scope', async () => {
    const owner = root + '/Programs/P/P.xml';
    const data = fixture({
      [root + '/Tags/Same.xml']: '<Tag Name="Same" TagType="Base" DataType="DINT" ScopeMarker="controller"><Data Format="Decorated"><DataValue DataType="DINT" Value="11"/></Data></Tag>',
      [owner]: '<Program Name="P"><Tags><Tag Name="Same" TagType="Base" DataType="DINT" ScopeMarker="program"><Data Format="Decorated"><DataValue DataType="DINT" Value="22"/></Data></Tag></Tags><Routines/></Program>',
    });
    mocks.read.mockResolvedValue(capture(data));
    const project = mocks.declaration.getMockImplementation()!;
    let finish: (value: string) => void = () => {};
    mocks.declaration.mockImplementation((...args) => args[3] === owner ? new Promise(resolve => { finish = resolve; }) : project(...args));
    render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller Fixture' });
    await openDeclaration('Controller tag Same');
    expect(await screen.findByRole('row', { name: 'ScopeMarker controller' })).toBeVisible();
    await openDeclaration('Program P tag Same');
    await waitFor(() => expect(mocks.declaration).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'snapshot', owner, 'tag', 'Same', 8 << 20));
    expect(screen.queryByRole('row', { name: 'ScopeMarker controller' })).not.toBeInTheDocument();
    await openDeclaration('Controller tag Same');
    expect(await screen.findByRole('row', { name: 'ScopeMarker controller' })).toBeVisible();
    const late = await project('C:\\Project', 'Controls/Fixture.ACD', 'snapshot', owner, 'tag', 'Same', 8 << 20);
    await act(async () => finish(late));
    expect(screen.queryByRole('row', { name: 'ScopeMarker program' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Controller Tags' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Controller tag Same' })).not.toBeInTheDocument();
  });

  it('releases a replaced capture and rejects its late selected declaration', async () => {
    const owner = root + '/Programs/P/P.xml';
    const data = fixture({ [owner]: '<Program Name="P"><Parameters><Parameter Name="Demand" DataType="DINT" Usage="Input" OldCaptureMarker="old"/></Parameters><Routines/></Program>' });
    mocks.read.mockResolvedValueOnce(capture(data, 'old')).mockImplementation(async () => capture(fixture(), 'new'));
    const project = mocks.declaration.getMockImplementation()!;
    let finish: (value: string) => void = () => {};
    mocks.declaration.mockImplementation((...args) => args[2] === 'old' ? new Promise(resolve => { finish = resolve; }) : project(...args));
    const { unmount } = render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller Fixture' });
    await openDeclaration('Program P parameter Demand');
    await waitFor(() => expect(mocks.declaration).toHaveBeenCalled());
    act(() => {
      mocks.notification = { status: 'success', published: true, repoPath: 'C:\\Project', filePath: acdPath,
        startedAt: 0, operationId: 'new-declarations', message: '' };
      mocks.subscribers.forEach(notify => notify());
    });
    await waitFor(() => expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'old'));
    await screen.findByRole('button', { name: 'Controller Fixture' });
    const late = await project('C:\\Project', 'Controls/Fixture.ACD', 'old', owner, 'parameter', 'Demand', 8 << 20);
    await act(async () => finish(late));
    expect(screen.queryByRole('row', { name: 'OldCaptureMarker old' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View original' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'P Parameters and Local Tags' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Collapse Demand' })).not.toBeInTheDocument();
    expect(screen.getByText('Parameters: Not supplied in the exported owner.')).toBeVisible();
    unmount();
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'new');
    expect(mocks.release.mock.calls.filter(call => call[2] === 'old')).toHaveLength(1);
  });

  it.each(['routine', 'properties', 'declaration'] as const)('cancels only a closed %s selection and rejects its late completion', async family => {
    const path = root + '/Programs/P/P.xml';
    mocks.read.mockResolvedValue(capture(fixture({ [path]: '<Program Name="P"><Parameters><Parameter Name="Demand" DataType="DINT" Usage="Input"/></Parameters><Routines/></Program>' })));
    const read = family === 'routine' ? mocks.file : family === 'properties' ? mocks.properties : mocks.declaration;
    const project = read.getMockImplementation()!;
    const target = family === 'routine' ? routines + 'Logic.st' : family === 'properties' ? root + '/Tasks/MainTask.xml' : path;
    let finish!: (value: string) => void;
    let pendingArgs: unknown[] = [];
    read.mockImplementation((...args) => args[3] === target ? new Promise(resolve => { finish = resolve; pendingArgs = args; }) : project(...args));
    const view = render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Controller Fixture' }));
    expect(await screen.findByRole('row', { name: 'Name Fixture' })).toBeVisible();
    if (family === 'routine') fireEvent.click(screen.getByRole('button', { name: 'Expand P' }));
    else if (family === 'declaration') await openDeclaration('Program P parameter Demand');
    if (family !== 'declaration') fireEvent.click(firstOrganizerEntry(family === 'routine' ? 'Logic' : 'MainTask'));
    await waitFor(() => expect(pendingArgs.length).toBeGreaterThan(0));
    const signals = family === 'routine' ? mocks.fileSignals : family === 'properties' ? mocks.propertySignals : mocks.declarationSignals;
    const signal = signals[signals.length - 1]!;
    expect(signal.aborted).toBe(false);
    const tabName = family === 'routine' ? 'Logic' : family === 'properties' ? 'MainTask Properties' : 'P Parameters and Local Tags';
    fireEvent.click(within(screen.getByRole('tab', { name: tabName })).getByRole('button', { name: 'Close tab' }));
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole('tab', { name: 'Controller Properties' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('row', { name: 'Name Fixture' })).toBeVisible();
    await act(async () => finish(await project(...pendingArgs)));
    expect(screen.queryByRole('tab', { name: tabName })).not.toBeInTheDocument();
    expect(mocks.release).not.toHaveBeenCalled();
    view.unmount();
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'snapshot');
  });

  it('downloads the exact captured owning bytes rather than serialized declaration XML', async () => {
    const owner = root + '/Programs/P/P.xml';
    const text = '<Program Name="P" ExportedMarker=" exact &amp; text ">\r\n<!-- température -->\r\n<Tags><Tag Name="Same" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="3"/></Data></Tag></Tags><Routines/>\r\n</Program>\r\n';
    mocks.read.mockResolvedValue(capture(fixture({ [owner]: text })));
    render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller Fixture' });
    await openDeclaration('Program P tag Same');
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (owner) })).toHaveAttribute('aria-pressed', 'true');
    expect((await screen.findByLabelText('Original content')).textContent).toBe(text);
    const create = vi.fn((_blob: unknown) => 'blob:captured-original'), revoke = vi.fn();
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = revoke; });
    const downloads: HTMLAnchorElement[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this); });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Download original' }));
      expect(create).toHaveBeenCalledOnce();
      const blob = create.mock.calls[0][0] as NodeBlob;
      expect(Buffer.from(await blob.arrayBuffer())).toEqual(Buffer.from(text));
      expect(downloads[0].download).toBe('P.xml');
      await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:captured-original'));
    } finally {
      click.mockRestore();
    }
  });

  it('requests compact owner metadata without transferring a large inline default', async () => {
    const ownerPath = root + '/AddOnInstructionDefinitions/Valve/Valve.xml';
    const metadata = '<AddOnInstructionDefinition Name="ActualValve"><LocalTags><LocalTag Name="Counter" DataType="DINT"></LocalTag><LocalTag Name="After" DataType="BOOL"/></LocalTags></AddOnInstructionDefinition>';
    const descriptor = metadata.replace('</LocalTag>', '<DefaultData>' + 'opaque'.repeat(70000) + '</DefaultData></LocalTag>');
    const data = fixture({ [ownerPath]: descriptor });
    mocks.read.mockResolvedValue(capture(data));
    const readMetadata = mocks.metadata.getMockImplementation()!;
    mocks.metadata.mockImplementation(async (...args) => args[3] === ownerPath
      ? Buffer.from(metadata).toString('base64') : readMetadata(...args));

    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByRole('button', { name: 'ActualValve' })).toBeVisible();
    expect(mocks.metadata).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'snapshot', ownerPath,
      ['Tags/Tag', 'Parameters/Parameter', 'LocalTags/LocalTag'], 256 << 10);
    expect(mocks.file.mock.calls.some(call => call[3] === ownerPath)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Expand ActualValve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(aoiOriginalST);
  });

  it('routes footer View Raw to the active captured routine while ordinary Raw keeps its selection', async () => {
    mocks.read.mockResolvedValue(capture(fixture()));
    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sequence' }));
    fireEvent.click(await screen.findByRole('button', { name: 'View original' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalXML);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    await screen.findByRole('button', { name: 'View original' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalXML);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalST);
    expect(mocks.read).toHaveBeenCalledOnce();
  });

  it('routes footer View Raw to the expanded declaration in a multi-file captured collection', async () => {
    const selected = '<Tag Name="Selected" TagType="Base" DataType="DINT"><Data Format="L5K"><![CDATA[42]]></Data></Tag>';
    mocks.read.mockResolvedValue(capture(fixture({
      [root + '/Tags/A_First.xml']: '<Tag Name="First" TagType="Base" DataType="DINT"/>',
      [root + '/Tags/Z_Selected.xml']: selected,
    })));
    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    fireEvent.click(await screen.findByRole('button', { name: 'View original' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalST);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    await openDeclaration('Controller tag Selected');
    await screen.findByRole('button', { name: 'View original' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalST);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find program declaration' }), { target: { value: 'First' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Collapse Selected' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalST);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find program declaration' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Expand Selected' }));
    await screen.findByRole('button', { name: 'View original' });
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(selected);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Collapse Selected' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(selected);
    expect(mocks.read).toHaveBeenCalledOnce();
  });

  it.each(['Pending', 'Original', ''])('opens the exact %s ST sidecar for a selected routine', async variant => {
    const sidecar = routines + 'Logic.' + variant + '.st';
    const text = 'Count := 42;\r\n';
    const data = fixture({
      [routines + 'Logic.xml']: `<Routine Name="Logic" Type="ST"><STContent OnlineEditType="${variant}"/></Routine>`,
      [sidecar]: text,
    });
    data.files = data.files.filter(file => file.path !== routines + 'Logic.st');
    mocks.read.mockResolvedValue(capture(data));
    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
    expect(mocks.file.mock.calls.some(call => String(call[3]).endsWith('.st'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (sidecar) })).toHaveAttribute('aria-pressed', 'true');
    expect((await screen.findByLabelText('Original content')).textContent).toBe(text);
  });

  it.each(['FBD', 'SFC'])('opens %s in Raw without transferring unrelated tag bodies', async type => {
    const descriptorPath = routines + 'Diagram.xml';
    const descriptor = `<Routine Name="Diagram" Type="${type}"><${type}Content/></Routine>\r\n`;
    const unrelated = root + '/Tags/Large.xml';
    const data = fixture({
      [descriptorPath]: descriptor,
      [unrelated]: '<Tag Name="Large" DataType="DINT"><Data>' + '0'.repeat(2 << 20) + '</Data></Tag>',
    });
    mocks.read.mockResolvedValue(capture(data));

    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'MainTask' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Valve' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Expand P' }));
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }));
    if (type === 'SFC') expect(await screen.findByText(/graphical preview is unavailable/i)).toBeVisible();
    else await waitFor(() => expect(screen.queryByText('Loading routine…')).not.toBeInTheDocument());
    expect(mocks.header.mock.calls.some(call => call[3] === unrelated)).toBe(true);
    expect(mocks.file.mock.calls.some(call => call[3] === unrelated)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(descriptor);
    expect(mocks.file).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'snapshot', descriptorPath, 0, Buffer.byteLength(descriptor));
  });

  it('renders the original ST body, names the online edit and keeps each original available in Raw', async () => {
    const originalPath = routines + 'Logic.Original.st';
    const pendingPath = routines + 'Logic.Pending.st';
    const original = 'OriginalCounter := 1;\r\n';
    const pending = 'PendingCounter := 2;\r\n';
    const descriptor = '<Routine Name="Logic" Type="ST"><STContent OnlineEditType="Original"/><STContent OnlineEditType="Pending"/></Routine>';
    const data = fixture({
      [routines + 'Logic.xml']: descriptor,
      [originalPath]: original,
      [pendingPath]: pending,
    });
    data.files = data.files.filter(file => file.path !== routines + 'Logic.st');
    mocks.read.mockResolvedValue(capture(data));
    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    expect(await screen.findByText('OriginalCounter', { exact: true })).toBeVisible();
    expect(screen.getByText('This routine has online edits. These bodies are not shown: Pending. Use Raw to inspect them.')).toBeVisible();
    expect(screen.queryByText(/Routine Logic has online edits/)).not.toBeInTheDocument();
    expect(screen.queryByText('PendingCounter', { exact: true })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (routines + 'Logic.xml') })).toHaveAttribute('aria-pressed', 'true');
    for (const [path, text] of [[originalPath, original], [pendingPath, pending]]) {
      fireEvent.click(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (path) }));
      expect((await screen.findByLabelText('Original content')).textContent).toBe(text);
    }
  });

  it('loads referenced module schemas for I/O and ordinary tags without transferring values', async () => {
    const modulePath = root + '/Modules/SchemaDrive.xml';
    const open = '<Module Name="SchemaDrive"><Communications><Connections><Connection Name="Read"><InputTag ExternalAccess="Read/Write"><Data Format="Decorated"><Structure DataType="AB:SchemaDrive:I:0">';
    const close = '</Structure></Data></InputTag></Connection></Connections></Communications></Module>';
    const member = '<ArrayMember Name="Data" DataType="INT" Dimensions="20000">';
    const schema = open + member + '</ArrayMember>' + close;
    const metadata = open + close;
    const elements = Array.from({ length: 20000 }, (_, index) => `<Element Index="${index}" Value="123"/>`).join('');
    const original = open + member + elements + '</ArrayMember>' + close;
    const data = fixture({
      [modulePath]: original,
      [routines + 'Logic.xml']: '<Routine Name="Logic" Type="RLL"><RLLContent><Rung Number="0" Type="N"><Text><![CDATA[XIC(SchemaDrive:I.Data[0].0)XIC(Buffer.Data[1].0)OTE(Ready);]]></Text></Rung></RLLContent></Routine>',
      [root + '/Programs/P/Tags/Ready.xml']: '<Tag Name="Ready" DataType="BOOL" TagType="Base"/>',
      [root + '/Tags/Buffer.xml']: '<Tag Name="Buffer" DataType="AB:SchemaDrive:I:0" TagType="Base"/>',
    });
    mocks.read.mockResolvedValue(capture(data));
    const readMetadata = mocks.metadata.getMockImplementation()!;
    mocks.metadata.mockImplementation(async (...args) => args[3] === modulePath
      ? Buffer.from(metadata).toString('base64') : readMetadata(...args));
    mocks.schema.mockResolvedValue(Buffer.from(schema).toString('base64'));
    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
    expect(mocks.schema).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    await waitFor(() => expect(mocks.schema).toHaveBeenCalledWith(
      'C:\\Project', 'Controls/Fixture.ACD', 'snapshot', modulePath, 256 << 10,
    ));
    await waitFor(() => expect(screen.queryByText('Loading routine…')).not.toBeInTheDocument());
    expect(mocks.schema).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Could not resolve (?:SchemaDrive|Buffer)/)).not.toBeInTheDocument();
    expect(mocks.file.mock.calls.some(call => call[3] === root + '/Tags/Buffer.xml')).toBe(false);
    expect(screen.queryByText(/The routine could not be displayed/)).not.toBeInTheDocument();
    expect(mocks.file.mock.calls.some(call => call[3] === modulePath)).toBe(false);
  });

  it('ignores an ST body arriving after the user selects another routine', async () => {
    const data = fixture();
    mocks.read.mockResolvedValue(capture(data));
    const read = mocks.file.getMockImplementation()!;
    let completeST: (value: string) => void = () => {};
    mocks.file.mockImplementation((...args) => args[3] === routines + 'Logic.st'
      ? new Promise(resolve => { completeST = resolve; }) : read(...args));

    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    await waitFor(() => expect(mocks.file).toHaveBeenCalledWith(
      'C:\\Project', 'Controls/Fixture.ACD', 'snapshot', routines + 'Logic.st', 0, Buffer.byteLength(originalST),
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Sequence' }));
    await act(async () => completeST(Buffer.from(originalST).toString('base64')));
    expect(screen.getByRole('button', { name: 'Sequence' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Count := 9;')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(await screen.findByRole('button', { name: 'Select captured file Fixture.preview/' + routines + 'Sequence.xml' })).toHaveAttribute('aria-pressed', 'true');
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalXML);
  });

  it('renders selected program and AOI routines and keeps unresolved operands visible', async () => {
    const aoiLadder = '<Routine Name="Coil" Type="RLL"><RLLContent><Rung Number="0" Type="N"><Text><![CDATA[XIC(AOISensor);]]></Text></Rung></RLLContent></Routine>';
    const unrelated = root + '/Tags/Large.xml';
    const data = fixture({
      [aoiRoutines + 'Coil.xml']: aoiLadder,
      [unrelated]: '<Tag Name="Large" DataType="DINT"><Data>' + '0'.repeat(2 << 20) + '</Data></Tag>',
    });
    mocks.read.mockResolvedValue(capture(data));

    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    expect(await screen.findByText('Count', { exact: true })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Sequence' }));
    expect(await screen.findByText('Could not resolve MissingContact in this routine.')).toBeVisible();
    expect(screen.queryByText('The routine could not be displayed.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand Valve' }));
    const sameNameRoutines = screen.getAllByRole('button', { name: 'Logic' });
    expect(sameNameRoutines).toHaveLength(2);
    fireEvent.click(sameNameRoutines[1]);
    expect(await screen.findByText('Command', { exact: true })).toBeVisible();
    expect(screen.queryByText('Could not resolve ExportedComment in this routine.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (aoiRoutines + 'Logic.st') })).toHaveAttribute('aria-pressed', 'true');
    expect((await screen.findByLabelText('Original content')).textContent).toBe(aoiOriginalST);

    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Coil' }));
    expect(await screen.findByText('Could not resolve AOISensor in this routine.')).toBeVisible();
    expect(mocks.header.mock.calls.some(call => call[3] === unrelated)).toBe(true);
    expect(mocks.file.mock.calls.some(call => call[3] === unrelated)).toBe(false);
  });

  it('cannot restore a routine result from the snapshot that regeneration replaced', async () => {
    const data = fixture();
    const replacement = fixture({ [routines + 'Logic.st']: 'NewCount := 42;\r\n' });
    mocks.read.mockResolvedValueOnce(capture(data, 'old')).mockImplementation(async () => capture(replacement, 'new'));
    const read = mocks.file.getMockImplementation()!;
    let complete: (value: string) => void = () => {};
    mocks.file.mockImplementation((...args) => args[2] === 'old' && args[3] === routines + 'Logic.st'
      ? new Promise(resolve => { complete = resolve; }) : read(...args));

    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    await waitFor(() => expect(mocks.file).toHaveBeenCalledWith(
      'C:\\Project', 'Controls/Fixture.ACD', 'old', routines + 'Logic.st', 0, Buffer.byteLength(originalST),
    ));
    act(() => {
      mocks.notification = { status: 'success', published: true, repoPath: 'C:\\Project',
        filePath: acdPath, startedAt: 0, operationId: 'replaced', message: '' };
      mocks.subscribers.forEach(notify => notify());
    });
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    await act(async () => complete(Buffer.from(originalST).toString('base64')));
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    expect(await screen.findByText('NewCount', { exact: true })).toBeVisible();
    expect(screen.queryByText('Count', { exact: true })).not.toBeInTheDocument();
  });

  it('browses the verified controller offline and opens the exact ST and XML for the selected routines', async () => {
    mocks.read.mockResolvedValue(capture(fixture()));
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    expect(mocks.read).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD');
    expect(screen.queryByRole('button', { name: 'Generate preview' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand P' }));
    for (const [routine, file, text] of [
      ['Logic', 'Logic.st', originalST],
      ['Sequence', 'Sequence.xml', originalXML],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: routine }));
      fireEvent.click(screen.getByRole('button', { name: 'View original' }));
      expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (routines + file) })).toHaveAttribute('aria-pressed', 'true');
      expect((await screen.findByLabelText('Original content')).textContent).toBe(text);
      fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    }
  });

  it.each([
    ['stale', 'The preview belongs to a different version of this ACD.'],
    ['invalid', 'The preview files do not match the manifest.'],
    ['unreadable', 'The ACD or preview could not be read.'],
  ])('shows %s with recovery and any captured files', async (status, reason) => {
    mocks.sdkEnabled = true;
    mocks.read.mockResolvedValue(capture({ status, revision: 'first', files: [original('manifest.json', '{"captured":true}')] }));
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByText(reason)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Controller Fixture/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Generate Preview' }));
    expect(mocks.generate).toHaveBeenCalledWith(acdPath);
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe('{"captured":true}');
    expect(within(screen.getByRole('status')).getByText(reason)).toBeVisible();
  });

  it('explains an ACD that is out of date after a merge', async () => {
    mocks.outOfDate = [{ project: 'Controls/Fixture.ACD', files: [skeleton] }];
    try {
      mocks.read.mockResolvedValue(capture({ status: 'invalid', revision: 'first', files: [original('manifest.json', '{}')] }));
      render(<ACDPreviewViewer filePath={acdPath} />);
      expect(await screen.findByText(/^Out of date: rebuild needed\./)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Rebuild ACD' }));
      expect(mocks.rebuild).toHaveBeenCalledExactlyOnceWith('Controls/Fixture.ACD');
    } finally {
      mocks.outOfDate = [];
    }
  });

  it('offers primary generation and secondary Retry in the recovery panel', async () => {
    mocks.sdkEnabled = true;
    mocks.read.mockResolvedValueOnce({ status: 'missing', revision: 'first', files: [] })
      .mockResolvedValue(capture(fixture()));
    render(<ACDPreviewViewer filePath={acdPath} />);
    const panel = await screen.findByRole('status');
    const generate = within(panel).getByRole('button', { name: 'Generate Preview' });
    const retry = within(panel).getByRole('button', { name: 'Retry' });
    expect(generate).toHaveClass('bg-theme-action');
    expect(retry).toHaveClass('bg-theme-muted');
    fireEvent.click(generate);
    expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(acdPath);
    expect(mocks.read).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
  });

  it('keeps recovery available in Raw when there are no captured files', async () => {
    mocks.sdkEnabled = true;
    mocks.read.mockResolvedValue({ status: 'missing', revision: 'first', files: [] });
    render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByText('Cannot open ACD preview');
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const panel = screen.getByRole('status');
    expect(within(panel).getByText('Cannot open ACD preview')).toBeVisible();
    fireEvent.click(within(panel).getByRole('button', { name: 'Generate Preview' }));
    expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(acdPath);
  });

  it('disables generation while another operation is running', async () => {
    mocks.sdkEnabled = true;
    mocks.busy = true;
    mocks.read.mockResolvedValue({ status: 'missing', revision: 'first', files: [] });
    render(<ACDPreviewViewer filePath={acdPath} />);
    const panel = await screen.findByRole('status');
    const generate = within(panel).getByRole('button', { name: 'Generate Preview' });
    expect(generate).toBeDisabled();
    fireEvent.click(generate);
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(within(panel).getByRole('button', { name: 'Retry' })).toBeEnabled();
  });

  it('keeps Retry available when generation is unavailable', async () => {
    mocks.read.mockResolvedValue({ status: 'missing', revision: 'first', files: [] });
    render(<ACDPreviewViewer filePath={acdPath} />);
    const panel = await screen.findByRole('status');
    expect(within(panel).queryByRole('button', { name: /generate preview/i })).not.toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Retry' })).toBeEnabled();
  });

  it('keeps the original from an unsupported layout version', async () => {
    const path = root + '/export-options.yaml';
    mocks.read.mockResolvedValue(capture(fixture({ [path]: 'schema_version: 3\n' })));
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByText('This preview uses an unsupported layout.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Controller Fixture' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (path) }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe('schema_version: 3\n');
  });

  it('opens the project around an unsupported file and keeps its original', async () => {
    const path = root + '/FutureCollection/Item.xml';
    mocks.read.mockResolvedValue(capture(fixture({ [path]: '<Future/>' })));
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    fireEvent.click(screen.getByText('Preview notices'));
    expect(screen.getByText(path + ' · The entry is outside the supported v2 XML split layout.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + (path) }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe('<Future/>');
  });

  it('opens the verified Organizer and Raw when the app window has no Web Crypto', async () => {
    vi.stubGlobal('crypto', {});
    mocks.read.mockResolvedValue(capture(fixture()));
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + ('manifest.json') })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByLabelText('Original content')).toBeVisible();
  });

  it('discards a superseded load when a nested preview file changes', async () => {
    let finish: (snapshot: ReturnType<typeof capture>) => void = () => {};
    mocks.read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    mocks.read.mockResolvedValue({ status: 'stale', revision: 'next', files: [] });
    render(<ACDPreviewViewer filePath={acdPath} />);
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    act(() => {
      for (const listener of mocks.events) listener({ data: {
        path: 'c:/project/controls/FIXTURE.preview/' + routines + 'Logic.st',
        eventType: 'write',
      } });
    });
    expect(await screen.findByText('The preview belongs to a different version of this ACD.')).toBeVisible();
    await act(async () => finish(capture(fixture(), 'discarded')));
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'discarded');
    expect(screen.queryByRole('button', { name: 'Controller Fixture' })).not.toBeInTheDocument();
  });

  it('keeps the regenerated preview open when an interrupted metadata read reports a late error', async () => {
    mocks.sdkEnabled = true;
    const data = fixture();
    mocks.read.mockResolvedValueOnce({ status: 'stale', revision: 'expired', files: [] })
      .mockResolvedValueOnce(capture(data, 'interrupted'))
      .mockResolvedValue(capture(data, 'current'));
    const pending = CancellablePromise.withResolvers<string>();
    pending.oncancelled = vi.fn();
    mocks.metadata.mockReturnValueOnce(pending.promise);
    const guard = installStartupGuard({ logger: { error: vi.fn() } });
    // jsdom does not dispatch browser rejection events for late Wails replies.
    const report = (call: CancellablePromise<string>) => {
      const error = new Call.RuntimeError('the preview metadata XML could not be read');
      const reason = new CancelledRejectionError(call, error);
      const event = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    try {
      render(<ACDPreviewViewer filePath={acdPath} />);
      await screen.findByText('The preview belongs to a different version of this ACD.');
      fireEvent.click(screen.getByRole('button', { name: 'Generate Preview' }));
      expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(acdPath);
      act(() => {
        for (const listener of mocks.events) listener({ data: {
          path: 'C:\\Project\\Controls\\Fixture.preview', eventType: 'create',
        } });
      });
      await waitFor(() => expect(mocks.metadata).toHaveBeenCalled());
      act(() => {
        mocks.notification = { status: 'success', published: true, repoPath: 'C:\\Project',
          filePath: acdPath, startedAt: 0, operationId: 'published', message: '' };
        mocks.subscribers.forEach(notify => notify());
      });
      expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
      expect(pending.oncancelled).toHaveBeenCalledOnce();
      expect(mocks.release).toHaveBeenCalledExactlyOnceWith('C:\\Project', 'Controls/Fixture.ACD', 'interrupted');
      expect(report(pending.promise)).toBe(true);
      expect(guard.getIssues()).toEqual([]);

      // An identical failure from another operation must still reach recovery.
      expect(report(CancellablePromise.withResolvers<string>().promise)).toBe(false);
      expect(guard.getIssues()).toHaveLength(1);
    } finally {
      guard.cleanup();
    }
  });

  it('reloads after generation publishes even when project refresh fails', async () => {
    mocks.read.mockResolvedValueOnce({ status: 'missing', revision: 'first', files: [] }).mockResolvedValue(capture(fixture()));
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByText('No generated preview was found for this ACD.')).toBeVisible();
    act(() => {
      mocks.notification = { status: 'error', published: true, repoPath: 'C:\\Project',
        filePath: acdPath, startedAt: 0, operationId: 'published', message: '' };
      mocks.subscribers.forEach(notify => notify());
    });
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    act(() => {
      mocks.notification = null;
      mocks.subscribers.forEach(notify => notify());
    });
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it('re-resolves open tabs after regeneration and resets Pretty while rejecting obsolete content', async () => {
    let finish: (snapshot: ReturnType<typeof capture>) => void = () => {};
    mocks.read.mockResolvedValueOnce(capture(fixture(), 'old'))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<ACDPreviewViewer filePath={acdPath} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(await screen.findByLabelText('Original content')).toBeVisible();

    act(() => {
      mocks.notification = { status: 'success', published: true, repoPath: 'C:\\Project',
        filePath: acdPath, startedAt: 0, operationId: 'replacement', message: '' };
      mocks.subscribers.forEach(notify => notify());
    });
    const progress = await screen.findByRole('progressbar', { name: 'Checking preview…' });
    expect(progress).toBeVisible();
    expect(progress).not.toHaveAttribute('aria-valuenow');
    expect(screen.queryByLabelText('Original content')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Controller Fixture' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pretty' })).toHaveAttribute('aria-pressed', 'true');
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'old');
    await act(async () => finish(capture(fixture({ [routines + 'Logic.st']: 'NewCount := 42;\r\n' }), 'new')));
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: 'Logic' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('NewCount', { exact: true })).toBeVisible();
  });

  it('reloads when an unobserved disk change advances the captured revision', async () => {
    vi.useFakeTimers();
    mocks.read.mockResolvedValueOnce({ status: 'missing', revision: 'captured', files: [] })
      .mockResolvedValue({ status: 'invalid', revision: 'next', files: [] });
    mocks.revision.mockResolvedValueOnce('captured').mockResolvedValue('next');
    render(<ACDPreviewViewer filePath={acdPath} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(mocks.read).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(within(screen.getByRole('status')).getByText('The preview files do not match the manifest.')).toBeVisible();
  });
  it('keeps Raw file selection independent of Pretty and mounts only its selected original', async () => {
    const data = fixture();
    mocks.read.mockResolvedValue(capture(data));
    const view = render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller Fixture' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const raw = within(screen.getByRole('navigation', { name: 'Captured preview files' }));
    expect(raw.getByRole('button', { name: 'Fixture.preview' })).toBeVisible();
    expect(raw.getByRole('button', { name: 'Programs' })).toBeVisible();
    expect(raw.getByRole('button', { name: 'Select captured file Fixture.preview/.gitattributes' })).toBeVisible();
    fireEvent.click(raw.getByRole('button', { name: 'Select captured file Fixture.preview/' + routines + 'Sequence.xml' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalXML);
    expect(view.container.querySelectorAll('[aria-label="Original content"]')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand P' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logic' }));
    await screen.findByRole('button', { name: 'View original' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + routines + 'Sequence.xml' })).toHaveAttribute('aria-pressed', 'true');
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalXML);
    expect(screen.queryByRole('combobox', { name: 'Preview file' })).not.toBeInTheDocument();
  });

  it('cancels the prior selected Raw read and ignores its late completion', async () => {
    const data = fixture();
    mocks.read.mockResolvedValue(capture(data));
    const read = mocks.file.getMockImplementation()!;
    let finish: (value: string) => void = () => {};
    mocks.file.mockImplementation((...args) => args[3] === routines + 'Sequence.xml'
      ? new Promise(resolve => { finish = resolve; }) : read(...args));
    render(<ACDPreviewViewer filePath={acdPath} />);
    await screen.findByRole('button', { name: 'Controller Fixture' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + routines + 'Sequence.xml' }));
    const signal = mocks.fileSignals[mocks.fileSignals.length - 1];
    expect(signal.aborted).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Select captured file Fixture.preview/' + routines + 'Logic.st' }));
    expect(signal.aborted).toBe(true);
    expect((await screen.findByLabelText('Original content')).textContent).toBe(originalST);
    await act(async () => finish(Buffer.from(originalXML).toString('base64')));
    expect(screen.getByLabelText('Original content').textContent).toBe(originalST);
  });

});
