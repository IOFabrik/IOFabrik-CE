import { createHash, webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewNotificationState } from '../../../domain/repo/hooks/usePreviewGeneration';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  revision: vi.fn(),
  generate: vi.fn(),
  notification: null as PreviewNotificationState | null,
  subscribers: new Set<() => void>(),
  sdkEnabled: false,
  events: new Set<(event: { data: { path: string; eventType: string } }) => void>(),
}));

vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  GetWorkingCopyACDPreviewRevision: (...args: unknown[]) => {
    const result = mocks.revision(...args);
    return { cancelOn: () => result };
  },
  ReadWorkingCopyACDPreview: (...args: unknown[]) => {
    const result = mocks.read(...args);
    return { cancelOn: (signal: AbortSignal) => {
      if (result.cancel) signal.addEventListener('abort', result.cancel, { once: true });
      return result;
    } };
  },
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
      operationInProgress: false,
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
const originalST = 'Count := 9;\r\n';
const originalXML = '<Routine Name="Sequence" Type="RLL"><RLLContent/></Routine>\r\n';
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
    [root + '/Programs/P/P.xml']: '<Program Name="P" MainRoutineName="Logic"><Routines/></Program>',
    [routines + 'Logic.xml']: '<Routine Name="Logic" Type="ST"><STContent/></Routine>',
    [routines + 'Logic.st']: originalST,
    [routines + 'Sequence.xml']: originalXML,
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

describe('Explorer ACD preview', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    mocks.sdkEnabled = false;
    mocks.notification = null;
    mocks.revision.mockResolvedValue('first');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('browses the verified controller offline and opens the exact ST and XML for the selected routines', async () => {
    mocks.read.mockResolvedValue(fixture());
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
      expect(screen.getByLabelText('Original content').textContent).toBe(text);
      fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
      fireEvent.click(within(screen.getByRole('tab', { selected: true })).getByTitle('Close tab'));
    }
  });

  it.each([
    ['stale', 'The preview belongs to a different version of this ACD.'],
    ['untrusted', 'The preview has no trusted publisher signature.'],
    ['unreadable', 'The ACD or preview could not be read.'],
  ])('shows %s with recovery and any captured files', async (status, reason) => {
    mocks.sdkEnabled = true;
    mocks.read.mockResolvedValue({ status, revision: 'first', files: [original('manifest.json', '{"captured":true}')] });
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByText(reason)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Controller Fixture/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
    expect(mocks.generate).toHaveBeenCalledWith(acdPath);
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByLabelText('Original content').textContent).toBe('{"captured":true}');
    expect(screen.getByText(reason)).toBeVisible();
  });

  it('keeps the original from an unsupported layout', async () => {
    const path = root + '/FutureCollection/Item.xml';
    mocks.read.mockResolvedValue(fixture({ [path]: '<Future/>' }));
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByText('This preview uses an unsupported layout.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Controller Fixture' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Preview file' }), { target: { value: path } });
    expect(screen.getByLabelText('Original content').textContent).toBe('<Future/>');
  });

  it('keeps Raw when the app window has no Web Crypto', async () => {
    vi.stubGlobal('crypto', {});
    mocks.read.mockResolvedValue(fixture());
    render(<ACDPreviewViewer filePath={acdPath} />);
    expect(await screen.findByText('This app window cannot check the preview file hashes.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.getByRole('combobox', { name: 'Preview file' })).toHaveValue('manifest.json');
  });

  it('discards a superseded load when a nested preview file changes', async () => {
    let finish: (snapshot: ReturnType<typeof fixture>) => void = () => {};
    const cancel = vi.fn();
    mocks.read.mockReturnValueOnce(Object.assign(new Promise(resolve => { finish = resolve; }), { cancel }));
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
    expect(cancel).toHaveBeenCalledOnce();
    await act(async () => finish(fixture()));
    expect(screen.queryByRole('button', { name: 'Controller Fixture' })).not.toBeInTheDocument();
  });

  it('reloads after generation publishes even when project refresh fails', async () => {
    mocks.read.mockResolvedValueOnce({ status: 'missing', revision: 'first', files: [] }).mockResolvedValue(fixture());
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
