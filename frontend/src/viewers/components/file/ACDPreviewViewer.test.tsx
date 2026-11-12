import { createHash, webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewNotificationState } from '../../../domain/repo/hooks/usePreviewGeneration';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  file: vi.fn(),
  header: vi.fn(),
  metadata: vi.fn(),
  schema: vi.fn(),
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
    return Object.assign(result, { cancelOn: () => result });
  },
  ReadWorkingCopyACDPreviewXMLHeader: (...args: unknown[]) => {
    const result = mocks.header(...args);
    return Object.assign(result, { cancelOn: () => result });
  },
  ReadWorkingCopyACDPreviewXMLMetadata: (...args: unknown[]) => {
    const result = mocks.metadata(...args);
    return Object.assign(result, { cancelOn: () => result });
  },
  ReadWorkingCopyACDPreviewXMLSchema: (...args: unknown[]) => {
    const result = mocks.schema(...args);
    return Object.assign(result, { cancelOn: () => result });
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
  // The Go service separately verifies the publisher signature and ACD bytes.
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
  mocks.metadata.mockImplementation(async (_project, _acd, _snapshot, path, _paths, limit) => readFile(path, 0, limit));
  mocks.schema.mockImplementation(async (_project, _acd, _snapshot, path, limit) => readFile(path, 0, limit));
  return { ...data, snapshotId, files: data.files.map(({ path, size }) => ({ path, size })) };
}

describe('Explorer ACD preview', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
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
    expect(screen.getByRole('combobox', { name: 'Preview file' })).toHaveValue(sidecar);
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
    expect(await screen.findByText(/graphical preview is unavailable/i)).toBeVisible();
    expect(mocks.header.mock.calls.some(call => call[3] === unrelated)).toBe(true);
    expect(mocks.file.mock.calls.some(call => call[3] === unrelated)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect((await screen.findByLabelText('Original content')).textContent).toBe(descriptor);
    expect(mocks.file).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'snapshot', descriptorPath, 0, Buffer.byteLength(descriptor));
  });

  it('renders every ST online-edit body and keeps each original available in Raw', async () => {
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
    expect(await screen.findByText('PendingCounter', { exact: true })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(screen.getByRole('combobox', { name: 'Preview file' })).toHaveValue(routines + 'Logic.xml');
    for (const [path, text] of [[originalPath, original], [pendingPath, pending]]) {
      fireEvent.change(screen.getByRole('combobox', { name: 'Preview file' }), { target: { value: path } });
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
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await screen.findByRole('combobox', { name: 'Preview file' })).toHaveValue(routines + 'Sequence.xml');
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
    expect(screen.getByRole('combobox', { name: 'Preview file' })).toHaveValue(aoiRoutines + 'Logic.st');
    expect((await screen.findByLabelText('Original content')).textContent).toBe(aoiOriginalST);

    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Coil' }));
    expect(await screen.findByText('Could not resolve AOISensor in this routine.')).toBeVisible();
    expect(mocks.header.mock.calls.some(call => call[3] === unrelated)).toBe(true);
    expect(mocks.file.mock.calls.some(call => call[3] === unrelated)).toBe(false);
  });

  it('cannot restore a routine result from the snapshot that regeneration replaced', async () => {
    const data = fixture();
    mocks.read.mockResolvedValueOnce(capture(data, 'old')).mockResolvedValue(capture(data, 'new'));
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
    expect(screen.queryByRole('heading', { name: 'Logic' })).not.toBeInTheDocument();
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
      expect(screen.getByRole('combobox', { name: 'Preview file' })).toHaveValue(routines + file);
      expect((await screen.findByLabelText('Original content')).textContent).toBe(text);
      fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    }
  });

  it.each([
    ['stale', 'The preview belongs to a different version of this ACD.'],
    ['untrusted', 'The preview has no trusted publisher signature.'],
    ['source-missing', 'The ACD is missing from this snapshot.'],
    ['unavailable', 'The saved ACD or preview files are unavailable offline.'],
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

  it('offers primary generation and secondary Retry in the recovery panel', async () => {
    mocks.sdkEnabled = true;
    mocks.read.mockResolvedValueOnce({ status: 'missing', revision: 'first', files: [] })
      .mockResolvedValue(capture(fixture()));
    render(<ACDPreviewViewer filePath={acdPath} />);
    const panel = await screen.findByRole('status');
    const generate = within(panel).getByRole('button', { name: 'Generate Preview' });
    const retry = within(panel).getByRole('button', { name: 'Retry' });
    expect(generate).toHaveClass('bg-blue-600');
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

  it('keeps the original from an unsupported layout', async () => {
    const path = root + '/FutureCollection/Item.xml';
    mocks.read.mockResolvedValue(capture(fixture({ [path]: '<Future/>' })));
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByText('This preview uses an unsupported layout.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Controller Fixture' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Preview file' }), { target: { value: path } });
    expect((await screen.findByLabelText('Original content')).textContent).toBe('<Future/>');
  });

  it('opens the verified Organizer and Raw when the app window has no Web Crypto', async () => {
    vi.stubGlobal('crypto', {});
    mocks.read.mockResolvedValue(capture(fixture()));
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('combobox', { name: 'Preview file' })).toHaveValue('manifest.json');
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

  it('clears the routine and resets Pretty mode while checking a regenerated preview', async () => {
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
    expect(await screen.findByText('Checking preview…')).toBeVisible();
    expect(screen.queryByLabelText('Original content')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Controller Fixture' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pretty' })).toHaveAttribute('aria-pressed', 'true');
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'old');
    await act(async () => finish(capture(fixture(), 'new')));
    expect(await screen.findByRole('button', { name: 'Controller Fixture' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'View original' })).not.toBeInTheDocument();
  });

  it('reloads when an unobserved disk change advances the captured revision', async () => {
    vi.useFakeTimers();
    mocks.read.mockResolvedValueOnce({ status: 'missing', revision: 'captured', files: [] })
      .mockResolvedValue({ status: 'untrusted', revision: 'next', files: [] });
    mocks.revision.mockResolvedValueOnce('captured').mockResolvedValue('next');
    render(<ACDPreviewViewer filePath={acdPath} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(mocks.read).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(within(screen.getByRole('status')).getByText('The preview has no trusted publisher signature.')).toBeVisible();
  });
});
