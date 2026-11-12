import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  indexExplodedPreview,
  type ExplodedPreviewIndex,
  type ExplodedPreviewOwner,
  type ExplodedPreviewRoutineEntry,
  type VerifiedExplodedPreviewSource,
} from 'ladder-visualizer';
import {
  GetWorkingCopyACDPreviewRevision,
  ReadWorkingCopyACDPreview,
  ReadWorkingCopyACDPreviewFile,
  ReadWorkingCopyACDPreviewXMLHeader,
  ReadWorkingCopyACDPreviewXMLMetadata,
  ReadWorkingCopyACDPreviewXMLSchema,
  ReleaseWorkingCopyACDPreview,
} from '../../../../bindings/iofabrik/services/filesystemservice';
import type { ACDPreviewFile, ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../bindings/iofabrik/services/models';
import { useRepo } from '../../../context';
import { getACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { onEvent } from '../../../shared/runtime/events';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import type { ViewerProps } from '../../registry/viewer-registry';
import { L5XNavigationTree } from '../shared/L5XEntityNavigator';
import L5XModeViewer from '../shared/L5XModeViewer';
import L5XProjectOrganizer from '../shared/L5XProjectOrganizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';
import { getPathFileName } from '../shared/path-utils';
import CodeMirrorTextViewer from '../text/CodeMirrorTextViewer';
import ACDSelectedRoutine from './ACDSelectedRoutine';

type PreviewContent = {
  files: ACDPreviewFile[];
  source?: VerifiedExplodedPreviewSource;
  index?: ExplodedPreviewIndex;
  reason?: string;
  recovery?: string;
};

const captureFailures = {
  missing: 'No generated preview was found for this ACD.',
  'source-missing': 'The ACD is missing from this snapshot.',
  unavailable: 'The saved ACD or preview files are unavailable offline.',
  stale: 'The preview belongs to a different version of this ACD.',
  untrusted: 'The preview has no trusted publisher signature.',
  invalid: 'The preview files do not match the signed manifest.',
  oversized: 'The preview exceeds the limit of 2,048 files or 10 MiB.',
  unsafe: 'The preview contains an unsafe path or file.',
  changed: 'The ACD or preview changed while it was being read.',
  unreadable: 'The ACD or preview could not be read.',
  busy: 'Too many ACD previews are open. Close a preview and try again.',
  '': 'The ACD or preview could not be read.',
} satisfies Record<Exclude<ACDPreviewStatus, ACDPreviewStatus.ACDPreviewVerified>, string>;

const normalizeWindowsPath = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

function decodeBytes(base64: string) {
  return Uint8Array.from(atob(base64), byte => byte.charCodeAt(0));
}

function createSource(project: string, acd: string, snapshot: ACDPreviewSnapshot, signal: AbortSignal): VerifiedExplodedPreviewSource {
  return {
    entries: snapshot.files.map(file => ({ path: file.path, sizeBytes: file.size })),
    async readBytes(path, { offset, length }) {
      return decodeBytes(await ReadWorkingCopyACDPreviewFile(project, acd, snapshot.snapshotId, path, offset, length).cancelOn(signal));
    },
    async readXmlHeader(path, maxBytes) {
      return decodeBytes(await ReadWorkingCopyACDPreviewXMLHeader(project, acd, snapshot.snapshotId, path, maxBytes).cancelOn(signal));
    },
    async readXmlMetadata(path, selectedPaths, maxBytes) {
      return decodeBytes(await ReadWorkingCopyACDPreviewXMLMetadata(project, acd, snapshot.snapshotId, path, [...selectedPaths], maxBytes).cancelOn(signal));
    },
    async readXmlSchema(path, maxBytes) {
      return decodeBytes(await ReadWorkingCopyACDPreviewXMLSchema(project, acd, snapshot.snapshotId, path, maxBytes).cancelOn(signal));
    },
  };
}

function PreviewRawFile({ file, source, children }: {
  file: ACDPreviewFile;
  source: VerifiedExplodedPreviewSource;
  children: ReactNode;
}) {
  const [result, setResult] = useState<{ bytes: Uint8Array } | { error: true }>();
  useEffect(() => {
    let current = true;
    void source.readBytes(file.path, { offset: 0, length: file.size }).then(bytes => {
      if (current) setResult({ bytes });
    }, () => {
      if (current) setResult({ error: true });
    });
    return () => { current = false; };
  }, [file, source]);

  const bytes = result && 'bytes' in result ? result.bytes : undefined;
  const text = useMemo(() => {
    if (!bytes) return;
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    try {
      const decoded = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
      if (!decoded.includes('\0')) return decoded;
    } catch {
      // Keep the original bytes available for files the text viewer cannot decode.
    }
  }, [bytes]);

  function downloadOriginal() {
    if (!bytes) return;
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = getPathFileName(file.path);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 border-b border-theme-default bg-viewer-header px-3 py-2">
        {children}
        <Button size="sm" variant="secondary" className="shrink-0" disabled={!bytes} onClick={downloadOriginal}>Download original</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {!result && <LoadingState message="Loading original…" />}
        {result && !bytes && <p role="status" className="p-4 text-sm text-theme-secondary">The original file could not be read. Close and reopen the preview to capture it again.</p>}
        {bytes && (text === undefined
          ? <p className="p-4 text-sm text-theme-secondary">Download this file to inspect its original bytes.</p>
          : <CodeMirrorTextViewer content={text} />)}
      </div>
    </div>
  );
}

function PreviewRaw({ content, path, onSelect }: { content?: PreviewContent; path: string; onSelect: (path: string) => void }) {
  const selectId = useId();
  const selected = content?.files.find(file => file.path === path) ?? content?.files[0];
  if (!selected || !content?.source) return <p className="p-4 text-sm text-theme-secondary">No captured preview files to inspect.</p>;

  return (
    <PreviewRawFile key={selected.path} file={selected} source={content.source}>
      <label htmlFor={selectId} className="shrink-0 text-xs text-theme-secondary">Preview file</label>
      <select id={selectId} value={selected.path} onChange={event => onSelect(event.target.value)}
        className="min-w-0 flex-1 rounded border border-theme-default bg-theme-surface px-2 py-1 text-sm text-theme-primary">
        {content.files.map(file => <option key={file.path} value={file.path}>{file.path}</option>)}
      </select>
    </PreviewRawFile>
  );
}

function ownerNode(owner: ExplodedPreviewOwner): OrganizerNode {
  return {
    key: owner.sourcePath, label: owner.name, icon: owner.kind,
    children: owner.routines.map(routine => ({
      key: routine.id, label: routine.name, icon: 'routine', selectionId: routine.id,
    })),
  };
}

function PreviewOrganizer({ index, selected, onSelect, children }: {
  index: ExplodedPreviewIndex;
  selected?: ExplodedPreviewRoutineEntry;
  onSelect: (routine: ExplodedPreviewRoutineEntry) => void;
  children: ReactNode;
}) {
  const { tree, routines } = useMemo(() => {
    const programs = new Map(index.programs.map(owner => [owner.name.toUpperCase(), ownerNode(owner)]));
    const tree: OrganizerNode[] = [
      { key: 'controller', label: index.controllerName ? `Controller ${index.controllerName}` : 'Controller', icon: 'controller' },
      { key: 'tasks', label: 'Tasks', icon: 'folder', defaultExpanded: true, children: [
        ...index.tasks.map(task => ({
          key: task.sourcePath, label: task.name, icon: 'task' as const, defaultExpanded: true,
          children: [...new Set(task.scheduledPrograms.map(name => name.toUpperCase()))].flatMap(name => programs.get(name) ?? []),
        })),
        { key: 'unscheduled', label: 'Unscheduled', icon: 'folder', defaultExpanded: true, children: index.unscheduledPrograms.map(ownerNode) },
      ] },
      { key: 'aois', label: 'Add-On Instructions', icon: 'folder', defaultExpanded: true, children: index.aois.map(ownerNode) },
    ];
    return { tree, routines: new Map([...index.programs, ...index.aois].flatMap(owner => owner.routines.map(routine => [routine.id, routine]))) };
  }, [index]);

  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      <L5XProjectOrganizer programs={[]} className="w-64 shrink-0 border-r border-shell-divider">
        <L5XNavigationTree tree={tree} selectedId={selected?.id} onSelect={node => {
          const routine = routines.get(node.key);
          if (routine) onSelect(routine);
        }} />
      </L5XProjectOrganizer>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
    </div>
  );
}

function CheckingPreview() {
  return <div className="flex h-full"><LoadingState message="Checking preview…" /></div>;
}

function PreviewPanel({ filePath, content, eligible, canRegenerate, regenerating, generate, retry }: {
  filePath: string;
  content?: PreviewContent;
  eligible: boolean;
  canRegenerate: boolean;
  regenerating: boolean;
  generate: () => void;
  retry: () => void;
}) {
  const [selected, setSelected] = useState<ExplodedPreviewRoutineEntry>();
  const [rawPath, setRawPath] = useState('');
  const reason = eligible ? content?.reason : captureFailures.unsafe;
  const recoveryActions = (
    <div className="flex flex-wrap justify-center gap-2 pt-2">
      {canRegenerate && <Button onClick={generate} disabled={regenerating}>Generate Preview</Button>}
      {eligible && <Button variant="secondary" onClick={retry}>Retry</Button>}
    </div>
  );
  const problem = reason && (
    <div className="flex h-full min-h-0 overflow-auto p-6">
      <div role="status" className="m-auto w-full max-w-md shrink-0 space-y-2 text-center text-sm text-theme-secondary">
        <p className="font-medium text-theme-primary">Cannot open ACD preview</p>
        <p>{reason}</p>
        {!!content?.files.length && <p>Use Raw to inspect the captured files.</p>}
        {content?.recovery && <p>{content.recovery}</p>}
        {recoveryActions}
      </div>
    </div>
  );

  return (
    <L5XModeViewer filePath={filePath}
      actions={canRegenerate && !reason && (
        <Button size="sm" variant="secondary" onClick={generate} disabled={regenerating}>
          Generate preview
        </Button>
      )}
      pretty={showRaw => {
        if (reason) return problem;
        if (!content?.index || !content.source) return <CheckingPreview />;
        return <PreviewOrganizer index={content.index} selected={selected} onSelect={routine => {
          setSelected(routine);
          setRawPath(routine.structuredTextPath ?? routine.sourcePath);
        }}>
          {selected
            ? <ACDSelectedRoutine key={selected.id} index={content.index} source={content.source} selection={selected} showRaw={showRaw} />
            : <p className="p-4 text-sm text-theme-secondary">Select a routine in the Project Organizer.</p>}
        </PreviewOrganizer>;
      }}
      raw={content || reason ? (
        reason && !content?.files.length ? problem : (
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            {reason && <div role="status" className="shrink-0 border-b border-theme-default p-3 text-center text-sm text-theme-secondary">
              <p>{reason}</p>
              {recoveryActions}
            </div>}
            <div className="min-h-0 flex-1 overflow-hidden">
              <PreviewRaw content={content} path={rawPath} onSelect={setRawPath} />
            </div>
          </div>
        )
      ) : <CheckingPreview />}
      footerContent={!!content?.index?.diagnostics.length && (
        <details>
          <summary>Preview notices</summary>
          <ul>{content.index.diagnostics.map((diagnostic, index) =>
            <li key={index}>{diagnostic.path} · {diagnostic.message}</li>)}</ul>
        </details>
      )}
    />
  );
}

function ACDPreviewViewer({ filePath }: ViewerProps) {
  const { repoPath, ldsdkEnabled, operationInProgress, generatePreview, previewNotification } = useRepo();
  const acdPath = getACDPreviewSourcePath(filePath, repoPath);
  const absolutePath = normalizeWindowsPath(filePath);
  const previewPath = absolutePath.replace(/\.acd$/, '.preview');
  const [refresh, setRefresh] = useState(0);
  const requestKey = JSON.stringify([repoPath, filePath, refresh]);
  const [loaded, setLoaded] = useState<{ key: string; content: PreviewContent }>();
  const active = useRef<AbortController>();
  const invalidate = useCallback(() => {
    active.current?.abort();
    setRefresh(version => version + 1);
  }, []);

  const publicationId = (previewNotification?.published || previewNotification?.status === 'success')
    && normalizeWindowsPath(previewNotification.repoPath) === normalizeWindowsPath(repoPath ?? '')
    && normalizeWindowsPath(previewNotification.filePath) === absolutePath
    ? previewNotification.operationId : undefined;
  const lastPublication = useRef(publicationId);
  useEffect(() => {
    if (!publicationId || publicationId === lastPublication.current) return;
    lastPublication.current = publicationId;
    invalidate();
  }, [publicationId, invalidate]);

  useEffect(() => {
    if (!repoPath || !acdPath) return;
    const getRevision = () => GetWorkingCopyACDPreviewRevision(repoPath, acdPath);
    const release = (id: string) => {
      if (id) void ReleaseWorkingCopyACDPreview(repoPath, acdPath, id).catch(() => {});
    };
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const save = (content: PreviewContent) => {
      if (!signal.aborted) setLoaded({ key: requestKey, content });
    };

    let snapshotId = '';
    let baseline: string | undefined;
    let timer: number;
    async function poll() {
      try {
        const before = baseline;
        const observed = await getRevision().cancelOn(signal);
        if (!signal.aborted && before === baseline) {
          if (baseline !== undefined && observed !== baseline) invalidate();
          else baseline = observed;
        }
      } catch {
        // A later poll or an explicit Retry can recover the connection.
      } finally {
        if (!signal.aborted) timer = window.setTimeout(poll, 2000);
      }
    }

    const unsubscribe = onEvent('files-changed', ({ data }: { data?: { path?: string; eventType?: string } }) => {
      if (!data?.path) return;
      const changed = normalizeWindowsPath(data.path);
      if (changed === absolutePath || changed === previewPath || changed.startsWith(previewPath + '/')
        || ((data.eventType === 'rename' || data.eventType === 'remove') && absolutePath.startsWith(changed + '/'))) {
        invalidate();
      }
    });

    const load = async () => {
      const project = repoPath;
      const acd = acdPath;
      try {
        // Let the capture return its handle even if the viewer closes first.
        const snapshot = await ReadWorkingCopyACDPreview(project, acd);
        if (signal.aborted) {
          release(snapshot.snapshotId);
          return;
        }
        snapshotId = snapshot.snapshotId;
        baseline = snapshot.revision || baseline;
        const files = snapshot.files;
        const source = snapshotId ? createSource(project, acd, snapshot, signal) : undefined;
        if (snapshot.status !== 'verified' || !source) {
          const recovery = snapshot.status === 'changed' || snapshot.status === 'unreadable'
            ? 'Check that the project files are accessible, then try again.'
            : snapshot.status === 'oversized' || snapshot.status === 'unsafe'
              ? 'Use Open in Default App to inspect the ACD.'
              : undefined;
          save({ files, source, reason: snapshot.status === 'verified' ? captureFailures.unreadable : captureFailures[snapshot.status], recovery });
          return;
        }
        try {
          const index = await indexExplodedPreview(source, { signal });
          save({ files, source, index, reason: index.available ? undefined : 'This preview uses an unsupported layout.' });
        } catch {
          save({ files, source, reason: 'The preview metadata could not be read.' });
        }
      } catch {
        save({ files: [], reason: captureFailures.unreadable });
      }
    };

    void load();
    timer = window.setTimeout(poll, 2000);
    return () => {
      unsubscribe();
      controller.abort();
      window.clearTimeout(timer);
      release(snapshotId);
    };
  }, [repoPath, acdPath, requestKey, absolutePath, previewPath, invalidate]);

  return <PreviewPanel key={requestKey} filePath={filePath} content={loaded?.key === requestKey ? loaded.content : undefined}
    eligible={!!acdPath} canRegenerate={!!(ldsdkEnabled && acdPath)}
    regenerating={operationInProgress || previewNotification?.status === 'running'}
    generate={() => void generatePreview(filePath)} retry={invalidate} />;
}

export default memo(ACDPreviewViewer);
